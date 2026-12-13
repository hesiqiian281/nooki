'use strict';
const crypto = require('node:crypto');
const { normalizeWebResource, createComputerResourceAuthorizer } = require('./computer-resource-authorization');
const { createComputerBrowserScope } = require('./computer-browser-scope');
const { takeComputerBrowserPreview } = require('./computer-browser-observation');
const { MAX_OBSERVATION_BYTES } = require('./computer-observation');
const { PREVIEW_TTL_MS } = require('./computer-task-preview');
const { confirmComputerScope } = require('./computer-confirmation');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

// Main-only, single visible-frame question. Opening approval and screenshot
// upload approval are separate. Ordinary app grants/tools are never inherited.
function createComputerBrowserWorkflow(deps) {
  return async function openWebResource({ request, recipient, policyRevision, expiresAtMs, signal, current, verifyTask, consumeStep, telemetry = null }) {
    const url = normalizeWebResource(request.url), controller = new AbortController();
    let page, scope, authorizer, observation, unsubScope, approvalFailure, modelStarted = false, modelCancelled = false, succeeded = false;
    const sessionId = crypto.randomBytes(24).toString('hex');
    const alive = () => !controller.signal.aborted && !signal.aborted && Date.now() < expiresAtMs && current() === true;
    const cancelModel = () => { if (modelStarted && !modelCancelled) { modelCancelled = true;
      void Promise.resolve().then(() => deps.cancelModel?.(sessionId)).catch(() => {}); } };
    const abort = () => { controller.abort(); observation && (observation.dataUrl = ''); deps.clearPreview?.(); cancelModel(); };
    const timer = setTimeout(abort, Math.max(1, Math.min(600000, expiresAtMs - Date.now()))); timer.unref?.();
    signal.addEventListener('abort', abort, { once: true });
    const observe = (stage, operation) => telemetry ? telemetry.measure(stage, operation) : operation();
    const measure = (stage, operation, releaseLate) => observe(stage, () => wait(operation, releaseLate));
    async function wait(operation, releaseLate) {
      if (!alive()) throw Error('cancelled');
      let unsubscribe;
      const original = Promise.resolve().then(() => { if (!alive()) throw Error('cancelled'); return operation(); });
      if (releaseLate) void original.then(value => { if (!alive()) return releaseLate(value); }, () => {}).catch(() => {});
      try { return await Promise.race([original, new Promise((_, reject) => {
        const onAbort = () => reject(Error('cancelled'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        unsubscribe = () => controller.signal.removeEventListener('abort', onAbort);
        if (controller.signal.aborted) onAbort();
      })]); } finally { unsubscribe?.(); }
    }
    try {
      if (!url || request.resource !== 'web-page-observe' || !alive() || request.maxSteps < 3
          || !/^[a-f0-9]{48}$/.test(policyRevision)) throw Error('invalid_scope');
      const ref = crypto.randomBytes(24).toString('hex'), snapshotToken = crypto.randomBytes(24).toString('hex');
      authorizer = createComputerResourceAuthorizer({ appRefs: [ref], expiresAtMs, policyRevision, recipientRevision: recipient.revision,
        signal: controller.signal, getContext: () => ({ appRef: ref, generation: 0, snapshotToken,
          policyRevision, recipientRevision: recipient.revision, active: alive() }),
        confirm: async ({ resource, expiresAtMs: resourceExpiresAtMs }) => {
          try { return await measure('resourceConsentMs', () => confirmComputerScope(
            confirmationSignal => deps.confirmOpen({ url: resource.url, request, expiresAtMs: resourceExpiresAtMs, signal: confirmationSignal }),
            { ...deps.confirmationClock, signal: controller.signal, expiresAtMs: resourceExpiresAtMs })); }
          catch (error) { approvalFailure = error?.message; throw error; }
        },
      });
      if (!authorizer || await wait(verifyTask) !== true) throw Error('configuration_changed');
      deps.publish?.('resolving', '正在单独确认网址；尚未联网或发送截图。');
      const row = await wait(() => authorizer.prepareUrl(url)); if (!row) throw Error('url_denied');
      const fields = { resourceRef: row.resourceRef, requestId: crypto.randomBytes(24).toString('hex'), appRef: ref, generation: 0, snapshotToken };
      const grant = await wait(() => authorizer.authorize(fields)); if (!grant) throw Error(approvalFailure || 'approval_cancelled');
      scope = await wait(() => createComputerBrowserScope({ authorizer, grant, fields, expiresAtMs,
        signal: controller.signal, current: alive, verifyTask, consumeStep, readEvidence: async () => null }));
      if (!scope) throw Error('scope_denied');
      unsubScope = scope.onInvalidated(abort);
      deps.publish?.('running', '正在加载批准网址的只读静态页面；没有模型调用。');
      page = await measure('webLoadMs', () => deps.preparePage(scope), late => late?.close());
      if (!page || await wait(() => page.check()) !== true || !consumeStep()) throw Error('page_denied');
      const preview = await measure('webPreviewMs', () => page.preview(), late => late?.release());
      const taken = takeComputerBrowserPreview(preview, { scope }); if (!taken) throw Error('preview_denied');
      try { observation = deps.encodePreview(taken.body); } finally { taken.body.fill(0); preview.release(); }
      if (!observation || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(observation.dataUrl)
          || observation.dataUrl.length > MAX_OBSERVATION_BYTES * 4 / 3 + 64
          || !Number.isInteger(observation.imageWidth) || observation.imageWidth < 2 || observation.imageWidth > 1600
          || !Number.isInteger(observation.imageHeight) || observation.imageHeight < 2 || observation.imageHeight > 1200) throw Error('encoding_denied');
      const imageDigest = hash(observation.dataUrl), assetsDigest = taken.context.assets.manifestDigest;
      if (!alive() || await wait(verifyTask) !== true || await wait(() => page.check()) !== true) throw Error('configuration_changed');
      deps.publish?.('running', '本机画面已准备；请单独确认这张截图和模型接收方。');
      const displayExpiresAtMs = Math.min(preview.expiresAtMs, expiresAtMs, Date.now() + PREVIEW_TTL_MS);
      deps.showPreview?.(observation, { expiresAtMs: displayExpiresAtMs, step: 2 });
      const approved = await measure('observationConsentMs', () => confirmComputerScope(confirmationSignal => deps.confirmObservation({ url, request, recipient,
        width: observation.imageWidth, height: observation.imageHeight, imageDigest, expiresAtMs,
        previewExpiresAtMs: displayExpiresAtMs, signal: confirmationSignal }),
        { ...deps.confirmationClock, signal: controller.signal, expiresAtMs: displayExpiresAtMs }));
      if (approved !== true) throw Error('approval_cancelled');
      if (!alive() || Date.now() >= displayExpiresAtMs || hash(observation.dataUrl) !== imageDigest
          || await wait(verifyTask) !== true || await wait(() => page.check()) !== true
          || page.resourceSummary()?.manifestDigest !== assetsDigest || !consumeStep()) throw Error('upload_scope_changed');
      const seconds = Math.floor((expiresAtMs - Date.now()) / 1000); if (seconds < 1) throw Error('expired');
      // Exactly this JPEG, not the HTML/DOM/full page or a subsequent screenshot.
      // Backend receives zero tools in browser observation mode. No broker input.
      const payload = Object.freeze({ screenshot: observation.dataUrl, task: request.task,
        target_title: '已批准网页当前可见区域', session_id: sessionId, max_steps: 1,
        max_duration_seconds: seconds, observation_only: true, observation_source: 'browser',
        configuration_revision: recipient.revision });
      modelStarted = true;
      deps.publish?.('running', '正在只读分析这一张网页画面；没有点击、输入或持续截图权限。');
      const result = await measure('webAnalysisMs', () => deps.analyze(payload, controller.signal));
      if (!result?.ok || typeof result.text !== 'string' || result.text.length > 12000) throw Error('model_failed');
      if (!alive() || await wait(verifyTask) !== true || await wait(() => page.check()) !== true) throw Error('result_scope_changed');
      succeeded = true;
      return { ok: true, text: result.text, readOnly: true, observationSource: 'browser' };
    } catch (error) {
      try { deps.onFailure?.(error); } catch { /* Diagnostics cannot change cancellation/cleanup. */ }
      const reasons = { confirmation_expired: '本次确认的画面或原任务期限已过期，请重新发起查看',
        approval_cancelled: '你取消了本次确认', invalid_scope: '任务范围或原预算无效',
        configuration_changed: '模型接收方或原任务授权已变化', page_denied: '页面、代理/DNS或静态资源加载不兼容',
        preview_denied: '无法取得同一页面的有效预览', encoding_denied: '截图编码或大小无效',
        upload_scope_changed: '预览过期或上传范围已变化', model_failed: '只读模型请求失败或返回无效',
        result_scope_changed: '模型结果返回时页面或配置已变化', expired: '原任务已超时', cancelled: '任务已停止' };
      return { ok: false, ...(controller.signal.aborted || signal.aborted ? { cancelled: true } : {}),
        error: `网页只读查看已停止：${reasons[error?.message] || '授权或页面核验失败'}；没有输入，也不会自动重试。` };
    } finally {
      if (observation) observation.dataUrl = '';
      clearTimeout(timer);
      signal.removeEventListener('abort', abort); unsubScope?.(); authorizer?.revoke(); scope?.invalidate();
      deps.clearPreview?.();
      if (!succeeded) cancelModel();
      if (page) {
        let cleanup;
        try { cleanup = await observe('resourceCleanupMs', () => page.close()); } catch { /* Report incomplete cleanup below. */ }
        if (cleanup?.ok !== true) return { ok: false, error: '网页权限已撤销，但原生页面清理未能完整确认；本实例停止继续打开，不自动重试。' };
      }
    }
  };
}
module.exports = { createComputerBrowserWorkflow };
