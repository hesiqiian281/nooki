'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const { createComputerResourceAuthorizer, normalizeTextPath } = require('./computer-resource-authorization');
const { openAuthorizedTextResource } = require('./windows-resource-host');
const { sameAppIdentity } = require('./windows-app-identity');
const { parseWindowSourceHandle } = require('./windows-uia');
const { createComputerWindowLease, windowKey } = require('./computer-window-lease');
const { createComputerDocumentScope } = require('./computer-document-scope');
const { confirmComputerScope } = require('./computer-confirmation');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const token = () => crypto.randomBytes(24).toString('hex');
const sleep = (ms, signal) => new Promise(resolve => {
  function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done, { once: true }); if (signal?.aborted) done();
});
const fail = (code, uncertain = false) => ({ ok: false, code, uncertain,
  ...(code === 'cancelled' && !uncertain ? { cancelled: true } : {}),
  error: uncertain ? '文件可能已在新窗口打开，但核验未完成；已停止，不自动重试或关闭应用，请自行核对。'
    : code === 'cancelled' ? '本地打开已取消，没有继续操作。'
      : code === 'confirmation_expired' ? '本次文件确认已过期，没有打开文件；请重新选择并确认。'
        : code === 'resource_expired' ? '原任务期限已到，没有继续打开文件；请重新发起任务。'
      : code === 'text_invalid' ? '仅支持本机普通 UTF-8 .txt（最多 1 MiB，路径需可完整核验）；没有打开文件。'
        : '本地文本打开无法安全完成；路径保护、应用或权限核验未通过，没有自动重试。' });

// Private main-process workflow. Local opening remains separate from independently confirmed read-only observation.
function createComputerTextOpenWorkflow(hostDeps) {
  const now = hostDeps.now || Date.now;
  return async function openText({ application, request, recipient, policyRevision, expiresAtMs, signal: parentSignal,
    current, verifyTask: rawVerifyTask, consumeStep, continueObservation: rawContinueObservation, telemetry = null }) {
    let authorizer, opened, lease, documentScope, lifecycle, issued = false, declined = false, approvalFailure;
    // Preserve missing-dependency checks; only wrap functions that actually exist.
    const deps = { ...hostDeps };
    let signal = parentSignal;
    const observing = request?.resource === 'text-file-observe';
    const alive = () => !signal?.aborted && now() < expiresAtMs && current() === true;
    const pinsLive = () => alive() && opened?.live() === true;
    const observe = (stage, operation) => telemetry ? telemetry.measure(stage, operation) : operation();
    const measure = (stage, operation, releaseLate) => observe(stage, () => lifecycle.wait(operation, releaseLate));
    try {
      if (!alive() || path.win32.basename(application?.imagePath || '').toLowerCase() !== 'notepad++.exe'
          || !['text-file', 'text-file-observe'].includes(request?.resource) || request.maxSteps < (observing ? 4 : 2)
          || (observing && (typeof rawContinueObservation !== 'function' || typeof deps.confirmObservation !== 'function' || typeof deps.readDocument !== 'function'))
          || !['chooseText', 'confirmText', 'listWindows', 'identity', 'readLease', 'activate'].every(key => typeof deps[key] === 'function')) return fail('denied');
      lifecycle = createComputerResourceLifecycle({ ...hostDeps.lifecycleClock, signal: parentSignal, expiresAtMs, current, now });
      signal = lifecycle.signal;
      const phases = { chooseText: 'resourcePickerMs', inspectText: 'resourceInspectionMs',
        listWindows: 'resourceIdentityMs', identity: 'resourceIdentityMs', readLease: 'resourceIdentityMs',
        activate: 'activationMs', readDocument: 'documentScopeMs', inspectDocumentText: 'resourceInspectionMs' };
      for (const name of ['chooseText', 'inspectText', 'listWindows', 'identity', 'readLease', 'activate', 'readDocument', 'inspectDocumentText']) {
        if (typeof hostDeps[name] === 'function') deps[name] = (...args) => measure(phases[name], () => hostDeps[name](...args));
      }
      const verifyTask = (...args) => measure('resourceInspectionMs', () => rawVerifyTask(...args));
      const continueObservation = value => measure('resourceContinuationMs', () => rawContinueObservation(value));
      const wait = (ms, value) => lifecycle.wait(() => (hostDeps.sleep || sleep)(ms, value));
      const appRef = token(), preparationToken = token();
      const context = { appRef, generation: 0, snapshotToken: preparationToken, policyRevision, recipientRevision: recipient.revision };
      // snapshotToken here is a private preparation nonce, NOT a captured frame or coordinate permission.
      authorizer = createComputerResourceAuthorizer({ appRefs: [appRef], expiresAtMs, policyRevision,
        recipientRevision: recipient.revision, now, signal, inspectFile: deps.inspectText,
        getContext: () => ({ ...context, active: alive() }),
        confirm: async value => {
          if (!alive() || await verifyTask(application) !== true || !alive()) return false;
          let accepted;
          try { accepted = await measure('resourceConsentMs', () => confirmComputerScope(confirmationSignal =>
            deps.confirmText({ application, request, resource: value.resource, expiresAtMs: value.expiresAtMs, signal: confirmationSignal }),
          { ...hostDeps.confirmationClock, now, signal, expiresAtMs: value.expiresAtMs })); }
          catch (error) { approvalFailure = error?.message; throw error; }
          declined = accepted !== true;
          return accepted === true && alive();
        } });
      if (!authorizer) return fail('denied');
      deps.publish?.('resolving', observing ? '请选择文本；本地打开核验后，还须单独批准当前模型的截图范围。' : '请选择本地文本；只打开并交给你，不发送截图或调用模型。');
      const selectedPath = await deps.chooseText(signal);
      if (!alive() || !selectedPath) return fail('cancelled');
      const filePath = normalizeTextPath(selectedPath);
      // Native metadata reader bounds titles to 240 chars; refuse before launch instead of truncating identity.
      if (!filePath || filePath.length + ' - Notepad++ - WhaleResource-'.length + 48 > 240) return fail('text_invalid');
      const candidate = await lifecycle.wait(() => authorizer.prepareFile(filePath));
      if (!candidate || !alive()) return fail(alive() ? 'text_invalid' : 'cancelled');
      const authorizationFields = Object.freeze({ resourceRef: candidate.resourceRef, requestId: token(),
        appRef, generation: context.generation, snapshotToken: preparationToken });
      const grant = await lifecycle.wait(() => authorizer.authorize(authorizationFields));
      if (!grant || !alive()) return fail(!alive() || declined ? 'cancelled' : approvalFailure || 'approval_invalid');
      deps.publish?.('launching', '正在以固定只读请求打开选定文本；不自动重复启动。');
      issued = true; // A thrown host callback after this point cannot prove no launch occurred.
      opened = await measure('resourceOpenMs', () => (deps.openResource || openAuthorizedTextResource)({ authorizer, grant, fields: authorizationFields,
        application, expiresAtMs, signal, current: alive,
        verifyTask: target => target?.appRef === appRef && verifyTask(target), authorizeStep: consumeStep }, deps.hostOptions),
      late => late?.release?.());
      if (!opened?.ok) { issued = opened?.uncertain === true; return fail(issued ? 'uncertain' : opened?.status || opened?.code || 'denied', issued); }
      issued = true;
      if (!pinsLive() || !Number.isInteger(opened.processId) || opened.processId < 1
          || !/^\d{10,20}$/.test(opened.processStarted) || !/^WhaleResource-[a-f0-9]{48}$/.test(opened.titleMarker)) return fail('uncertain', true);
      const expectedIdentity = { ...application, processId: opened.processId, processStarted: opened.processStarted };
      const expectedTitle = `${filePath} - Notepad++ - ${opened.titleMarker}`;
      const titleMatches = title => typeof title === 'string' && title.toLowerCase() === expectedTitle.toLowerCase();
      const metadataMatches = (snapshot, identity, window) => snapshot?.ok === true
        && sameAppIdentity(identity, expectedIdentity) && snapshot.root.processId === opened.processId
        && snapshot.root.handle === parseWindowSourceHandle(window.id)
        && windowKey(snapshot.root) === windowKey(snapshot.target) && snapshot.ownerChain.length === 0
        && snapshot.root.className === 'Notepad++' && snapshot.root.visible === true && snapshot.root.enabled === true
        && snapshot.password === false && snapshot.truncated === false && titleMatches(snapshot.root.title) && titleMatches(snapshot.target.title);
      const deadline = Math.min(expiresAtMs, now() + 20000);
      let selected;
      // Metadata only, bounded. A returned PID is not sufficient; never follow an old instance or a popup.
      while (pinsLive() && now() < deadline) {
        const windows = await deps.listWindows(signal);
        if (!pinsLive() || !Array.isArray(windows) || windows.length > 100) return fail('uncertain', true);
        const candidates = windows.filter(row => row.processId === opened.processId);
        if (candidates.length > 1) return fail('uncertain', true);
        if (candidates.length === 1) {
          const window = candidates[0], identity = await deps.identity(window.id, signal);
          if (!pinsLive() || !sameAppIdentity(identity, expectedIdentity)) return fail('uncertain', true);
          const snapshot = await deps.readLease(window, identity, signal, false);
          if (!pinsLive() || !metadataMatches(snapshot, identity, window)) return fail('uncertain', true);
          selected = { app: application, window, identity, snapshot }; break;
        }
        await wait(Math.max(0, Math.min(250, deadline - now())), signal);
      }
      if (!selected || now() >= deadline || !pinsLive() || await verifyTask(application) !== true || !pinsLive()) return fail('uncertain', true);
      lease = createComputerWindowLease({ root: selected.snapshot.root, identity: selected.identity, expiresAtMs, now, allowPopups: false });
      if (!lease || !consumeStep() || !pinsLive()) return fail('uncertain', true);
      deps.publish?.('activating', observing ? '正在核验新文本窗口；尚未批准截图或请求模型。' : '正在激活已核验的新文本窗口；完成后交给你，模型不会继续操作。');
      const activated = await deps.activate(selected, signal, pinsLive);
      if (!activated?.ok || !pinsLive()) return fail('uncertain', true);
      // Re-read independent native metadata twice. Never issue coordinate/UIA proof from this local workflow.
      for (let index = 0; index < 2; index++) {
        const identity = await deps.identity(selected.window.id, signal);
        if (!pinsLive()) return fail('uncertain', true);
        const snapshot = await deps.readLease(selected.window, identity, signal, true);
        if (!pinsLive() || !metadataMatches(snapshot, identity, selected.window)
            || (index === 0 ? !lease.commit(snapshot, identity).ok : !lease.matches(snapshot, identity))) return fail('uncertain', true);
        selected.snapshot = snapshot;
      }
      if (await verifyTask(application) !== true || !pinsLive()) return fail('uncertain', true);
      if (observing) {
        // Local file approval is never screenshot consent. No buffer read/capture/model before this distinct native gate.
        const approved = await measure('observationConsentMs', () => confirmComputerScope(confirmationSignal =>
          deps.confirmObservation({ selected, resource: grant.row.resource, request, recipient, expiresAtMs, signal: confirmationSignal }),
        { ...hostDeps.confirmationClock, now, signal, expiresAtMs }));
        if (approved !== true) return { ok: false, cancelled: true, opened: true, modelContinue: false,
          error: '已取消只读查看；没有读取编辑区或发送截图。文本窗口已本地打开，不会自动关闭。' };
        if (!pinsLive() || await verifyTask(application) !== true || !pinsLive()) return fail('uncertain', true);
        if (!consumeStep() || !pinsLive() || !(await deps.activate(selected, signal, pinsLive))?.ok) return fail('uncertain', true);
        const afterIdentity = await deps.identity(selected.window.id, signal);
        const afterSnapshot = await deps.readLease(selected.window, afterIdentity, signal, true);
        if (!pinsLive() || !metadataMatches(afterSnapshot, afterIdentity, selected.window)
            || !lease.matches(afterSnapshot, afterIdentity)) return fail('uncertain', true);
        selected = { ...selected, identity: afterIdentity, snapshot: afterSnapshot };
        documentScope = await measure('documentScopeMs', () => createComputerDocumentScope({ selected, resource: grant.row.resource, expiresAtMs, signal,
          current: pinsLive, verifyTask, identity: deps.identity, readLease: deps.readLease, readDocument: deps.readDocument,
          ...(deps.inspectDocumentText ? { inspectText: deps.inspectDocumentText } : {}), now }), late => late?.invalidate?.());
        if (!documentScope || !pinsLive()) return fail('uncertain', true);
        const result = await continueObservation({ selected, documentScope });
        return { ...result, opened: true, modelContinue: true };
      }
      return { ok: true, localOnly: true, opened: true, modelContinue: false,
        text: '已核验并在新的 Notepad++ 窗口本地打开文本，交给你操作；未发送截图或调用模型。只读为应用请求，停止不会关闭新窗口。' };
    } catch (error) { return fail(issued ? 'uncertain' : ['cancelled', 'confirmation_expired', 'resource_expired'].includes(error?.message) ? error.message : 'denied', issued); }
    finally {
      const release = () => { documentScope?.invalidate(); lease?.invalidate(); authorizer?.revoke(); lifecycle?.dispose(); opened?.release?.(); };
      if (telemetry) await observe('resourceCleanupMs', release); else release();
    }
  };
}
module.exports = { createComputerTextOpenWorkflow };
