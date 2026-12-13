'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const { normalizeComputerTaskRequest } = require('./computer-task-protocol');
const { sameAppIdentity, canApproveApplication } = require('./windows-app-identity');
const { normalizeRecipient, normalizeAlias } = require('./computer-authorization-policy');
const { launchDescriptor } = require('./computer-app-catalog');
const { normalizeInstalledApps } = require('./windows-installed-apps');
const { createComputerTaskOnboarding } = require('./computer-task-onboarding');
const { createComputerAppDispatcher } = require('./computer-app-dispatcher');
const { waitForComputerPreparation, isComputerPreparationStop } = require('./computer-task-preparation');
const { normalizeComputerIntentRequest } = require('./computer-capabilities');
const { resolveComputerIntent } = require('./computer-intent-router');
const { openComputerBrowserURL } = require('./computer-browser-open');
const digest = text => crypto.createHash('sha256').update(text).digest('hex');
const error = (code, message) => ({ ok: false, code, error: message, ...(code === 'cancelled' ? { cancelled: true } : {}) });

// Only main-process dependency injection can approve applications or supply an executor.
function createComputerTaskEntry(deps) {
  const now = deps.now || Date.now;
  let pending = null, configurationRun = null, configEpoch = 0, discovering = false, configuring = false;
  const candidates = new Map(), choices = new Map();
  const retiredIntents = new Set();
  const dispatcher = createComputerAppDispatcher(deps);
  const onboarding = createComputerTaskOnboarding({ ...deps,
    entryBusy: () => Boolean(pending || configuring || discovering || deps.semanticBrowser?.isBusy()),
    discover: scope => discover(scope), configure: (ref, options, scope) => configure(ref, options, scope),
    candidate: ref => candidates.get(ref),
    cancelConfiguration: () => { configurationRun?.controller.abort(); candidates.clear(); },
    executePrepared: (request, scope) => start(request, scope) });
  function safe() { return !deps.unavailable(); }
  function isGrantCurrent(grant) {
    const policy = deps.readPolicy();
    return Boolean(grant && pending?.grant === grant && !pending.controller.signal.aborted
      && safe() && deps.enabled() && now() < grant.expiresAtMs
      && (!grant.documentScope || grant.documentScope.live() === true)
      && policy.revision === grant.policyRevision && policy.recipientRevision === grant.recipient.revision);
  }
  async function verifyGrant(grant) {
    if (!isGrantCurrent(grant)) return false;
    const run = pending;
    try {
      const recipient = normalizeRecipient(await run.wait(signal => deps.modelStatus(signal)));
      return Boolean(isGrantCurrent(grant) && recipient?.revision === grant.recipient.revision);
    } catch (error) { if (isComputerPreparationStop(error)) return false; throw error; }
  }
  function cancel() {
    const wasBusy = Boolean(pending || configuring || discovering || onboarding.isBusy() || deps.semanticBrowser?.isBusy());
    deps.semanticBrowser?.cancel();
    onboarding.cancel();
    configEpoch++; candidates.clear(); choices.clear();
    pending?.controller.abort(); configurationRun?.controller.abort(); return wasBusy;
  }
  // Configuration is not an execution grant. Its own fixed deadline must also
  // cover native consent and all post-consent rechecks before synchronous save.
  function beginConfiguration(expiresAtMs, preparationScope = null) {
    const run = { controller: new AbortController(), expiresAtMs, epoch: configEpoch,
      policyRevision: deps.readPolicy().revision };
    configurationRun = run;
    run.current = () => configurationRun === run && !run.controller.signal.aborted
      && configEpoch === run.epoch && safe() && now() < run.expiresAtMs
      && (!preparationScope || onboarding.owns(preparationScope))
      && deps.readPolicy().revision === run.policyRevision;
    run.wait = operation => waitForComputerPreparation(operation, { ...deps.preparationClock,
      controller: run.controller, expiresAtMs: run.expiresAtMs, current: run.current, now });
    return run;
  }
  function configurationStopped(run) {
    return error(now() >= run.expiresAtMs ? 'configuration_expired' : 'cancelled',
      now() >= run.expiresAtMs ? '授权配置已超时，没有保存权限；请重新选择。' : '授权配置已停止，没有保存权限。');
  }
  function configurationFailure(run, failure) {
    if (!isComputerPreparationStop(failure)) throw failure;
    return configurationStopped(run);
  }
  function finishConfiguration(run) {
    run.controller.abort();
    if (configurationRun === run) configurationRun = null;
    deps.onSettled?.();
  }
  async function discover(preparationScope = null) {
    if (!safe() || pending || configuring || discovering || deps.busy() || deps.semanticBrowser?.isBusy()
        || (onboarding.isBusy() && !onboarding.owns(preparationScope))) return error('busy', '正在运行或准备任务，暂时不能读取授权候选。');
    const run = beginConfiguration(Math.min(now() + 45000, preparationScope?.expiresAtMs || Infinity), preparationScope), found = new Map();
    discovering = true; candidates.clear();
    try {
      deps.onConfigurationStarted?.();
      const windows = await run.wait(signal => deps.listWindows(signal));
      if (!Array.isArray(windows) || windows.length > 20) return error('too_many_windows', '无法完整核验授权候选，请减少窗口后重新读取。');
      for (const window of windows) {
        const identity = await run.wait(signal => deps.identity(window.id, signal));
        if (!canApproveApplication(identity)) continue;
        const ref = crypto.randomBytes(24).toString('hex');
        const record = deps.record(identity); if (!record) continue;
        found.set(ref, { window: Object.freeze({ ...window }), identity: Object.freeze({ ...identity }), record,
          epoch: run.epoch, policyRevision: run.policyRevision, expires: run.expiresAtMs });
      }
      let installedUnavailable = false;
      if (deps.listInstalledApps) {
        const rows = await run.wait(signal => deps.listInstalledApps(signal));
        const installed = normalizeInstalledApps({ ok: true, apps: rows });
        installedUnavailable = !installed;
        if (installed) {
          const runningPaths = new Set([...found.values()].map(row => row.identity.imagePath.toLowerCase()));
          for (const row of installed) {
            if (runningPaths.has(row.imagePath.toLowerCase())) continue;
            found.set(crypto.randomBytes(24).toString('hex'), { kind: 'installed', catalog: row,
              epoch: run.epoch, policyRevision: run.policyRevision, expires: run.expiresAtMs });
          }
        }
      }
      if (!run.current()) return configurationStopped(run);
      // Publish only a complete current scan; partial or late candidates cannot
      // survive a failed/cancelled discovery or replace a subsequent scan.
      for (const [ref, row] of found) candidates.set(ref, row);
      return { ok: true, candidates: [...candidates].map(([ref, row]) => ({ ref,
        name: row.kind === 'installed' ? row.catalog.name : row.record.name,
        windowTitle: row.kind === 'installed' ? '本机发现的 exe，批准前需核验；不代表已经运行' : String(row.window.name || '').slice(0, 120),
        kind: row.kind === 'installed' ? 'installed' : 'running' })), installedUnavailable,
      message: `${installedUnavailable ? '已安装应用目录读取未完成，仅显示已核验运行窗口；可手动登记 exe。' : '只读发现运行窗口、App Paths 和无参数开始菜单快捷方式；不包含浏览器或商店应用。'}候选及核验确认共用本次读取起 45 秒期限；没有启动、截图或授权。` };
    } catch (failure) { return configurationFailure(run, failure); }
    finally { discovering = false; finishConfiguration(run); }
  }
  function approveForScope(identity, recipient, launch, preparationScope) {
    deps.approve(identity, recipient, launch);
    if (preparationScope) {
      preparationScope.approvedIdentity = Object.freeze({ ...identity });
      preparationScope.policyRevision = deps.readPolicy().revision;
    }
  }
  async function configure(ref, { allowLaunch = false, alias = '' } = {}, preparationScope = null) {
    alias = normalizeAlias(alias);
    if (alias === null || typeof allowLaunch !== 'boolean') return error('invalid_request', '应用别名或启动批准格式无效。');
    const candidate = typeof ref === 'string' && candidates.get(ref);
    if (!candidate || candidate.expires <= now() || candidate.epoch !== configEpoch
        || candidate.policyRevision !== deps.readPolicy().revision) return error('expired_choice', '授权候选已过期，请重新读取。');
    if (!safe() || pending || configuring || discovering || deps.busy() || deps.semanticBrowser?.isBusy()
        || (onboarding.isBusy() && !onboarding.owns(preparationScope))) return error('busy', '请先停止当前任务。');
    const run = beginConfiguration(Math.min(candidate.expires, preparationScope?.expiresAtMs || Infinity), preparationScope);
    const confirmationScope = { signal: run.controller.signal, expiresAtMs: run.expiresAtMs,
      ...(preparationScope ? { taskContinuation: Object.freeze({ task: preparationScope.request.task,
        maxSteps: preparationScope.request.maxSteps, maxDurationSeconds: preparationScope.request.maxDurationSeconds,
        // 独立预算：任务截止在执行时重新全额起算，确认卡显示预计值（此刻 + 全额时长），不再显示准备时刻的旧截止。
        expiresAtMs: now() + preparationScope.request.maxDurationSeconds * 1000 }) } : {}) };
    configuring = true; candidates.delete(ref);
    try {
      deps.onConfigurationStarted?.();
      if (candidate.kind === 'installed') {
        if (!allowLaunch) return error('launch_not_allowed', '该候选尚无运行窗口；需明确勾选未运行时启动并核对 exe 身份。');
        const file = await run.wait(signal => deps.inspectFile(candidate.catalog.imagePath, signal));
        const fileIdentity = file?.ok === true && file.identity;
        if (!fileIdentity || fileIdentity.imagePath?.toLowerCase() !== candidate.catalog.imagePath.toLowerCase())
          return error('invalid_image', '发现路径未通过实际 GUI exe 核验，没有登记。');
        const catalogAlias = normalizeAlias(candidate.catalog.name);
        const previousAlias = deps.readPolicy().apps?.find(row => sameAppIdentity(row, fileIdentity, false))?.alias;
        const identity = { ...fileIdentity, alias: alias || previousAlias || catalogAlias || '' };
        const record = deps.record(identity), launch = record && launchDescriptor(identity);
        const recipient = normalizeRecipient(await run.wait(signal => deps.modelStatus(signal)));
        if (!record || !launch) return error('invalid_image', '该应用不是允许直接无参数启动的普通 GUI exe。');
        if (!recipient) return error('model_unconfigured', '请先配置视觉模型与服务地址；没有登记应用。');
        if (preparationScope && recipient.revision !== preparationScope.recipient.revision) return error('scope_changed', '原任务截图接收方已变化，没有授权。');
        if ((await run.wait(() => deps.confirm(record, recipient, launch, confirmationScope))) !== true)
          return error('cancelled', '没有批准启动权限。');
        const after = await run.wait(signal => deps.inspectFile(candidate.catalog.imagePath, signal));
        const currentRecipient = normalizeRecipient(await run.wait(signal => deps.modelStatus(signal)));
        if (after?.ok !== true || !sameAppIdentity(identity, after.identity, false)
            || recipient.revision !== currentRecipient?.revision) return error('scope_changed', '应用文件或模型已变化，没有保存权限。');
        if (!run.current()) return configurationStopped(run);
        approveForScope(identity, recipient, launch, preparationScope); return { ok: true };
      }
      const identity = await run.wait(signal => deps.identity(candidate.window.id, signal));
      const recipient = normalizeRecipient(await run.wait(signal => deps.modelStatus(signal)));
      if (!recipient) return error('model_unconfigured', '请先配置视觉模型与服务地址；普通聊天在线不代表电脑协助可用。');
      if (preparationScope && recipient.revision !== preparationScope.recipient.revision) return error('scope_changed', '原任务截图接收方已变化，没有授权。');
      if (!sameAppIdentity(identity, candidate.identity)) return error('identity_changed', '应用进程或文件已变化，请重新选择。');
      const launch = allowLaunch ? launchDescriptor(identity) : null;
      if (allowLaunch && !launch) return error('launch_not_allowed', '该应用不允许登记启动权限。');
      if (launch) {
        const file = await run.wait(signal => deps.inspectFile?.(identity.imagePath, signal));
        if (file?.ok !== true || !sameAppIdentity(file.identity, identity, false)) return error('invalid_image', '应用文件不是可直接启动的普通 GUI 程序或文件已变化。');
      }
      const record = deps.record({ ...identity, alias });
      if (!record) return error('invalid_image', '应用身份不可授权，没有保存权限。');
      if ((await run.wait(() => deps.confirm(record, recipient, launch, confirmationScope))) !== true)
        return error('cancelled', '没有授予应用权限。');
      const after = await run.wait(signal => deps.identity(candidate.window.id, signal));
      if (launch) {
        const file = await run.wait(signal => deps.inspectFile(identity.imagePath, signal));
        if (file?.ok !== true || !sameAppIdentity(file.identity, identity, false)) return error('scope_changed', '确认后应用文件已变化，没有保存启动权限。');
      }
      const currentRecipient = normalizeRecipient(await run.wait(signal => deps.modelStatus(signal)));
      if (!sameAppIdentity(after, identity) || currentRecipient?.revision !== recipient.revision) return error('scope_changed', '应用或模型配置已变化，没有保存权限。');
      if (!run.current()) return configurationStopped(run);
      approveForScope({ ...identity, alias }, recipient, launch, preparationScope); return { ok: true };
    } catch (failure) { return configurationFailure(run, failure); }
    finally { configuring = false; finishConfiguration(run); }
  }
  async function registerFile({ alias = '' } = {}) {
    alias = normalizeAlias(alias); if (alias === null) return error('invalid_request', '应用别名格式无效。');
    if (!safe() || pending || configuring || discovering || deps.busy() || deps.semanticBrowser?.isBusy() || onboarding.isBusy()) return error('busy', '请先停止当前任务。');
    const run = beginConfiguration(now() + 120000);
    configuring = true;
    try {
      deps.onConfigurationStarted?.();
      const file = await run.wait(signal => deps.chooseFile?.(signal));
      if (!file) return error('cancelled', '未登记应用文件。');
      const inspected = await run.wait(signal => deps.inspectFile(file, signal));
      const record = inspected?.ok === true && deps.record({ ...inspected.identity, alias });
      const launch = record && launchDescriptor(inspected.identity);
      const recipient = normalizeRecipient(await run.wait(signal => deps.modelStatus(signal)));
      if (!record || !launch || !recipient) return error('invalid_image', '无法核验普通 GUI 应用或模型接收方，没有登记。');
      if ((await run.wait(signal => deps.confirm(record, recipient, launch, { signal, expiresAtMs: run.expiresAtMs }))) !== true)
        return error('cancelled', '没有批准启动权限。');
      const after = await run.wait(signal => deps.inspectFile(file, signal));
      const currentRecipient = normalizeRecipient(await run.wait(signal => deps.modelStatus(signal)));
      if (after?.ok !== true || !sameAppIdentity(inspected.identity, after?.identity, false)
          || recipient.revision !== currentRecipient?.revision) return error('scope_changed', '文件或模型配置已变化，没有保存权限。');
      if (!run.current()) return configurationStopped(run);
      deps.approve({ ...after.identity, alias }, recipient, launch); return { ok: true };
    } catch (failure) { return configurationFailure(run, failure); }
    finally { configuring = false; finishConfiguration(run); }
  }
  function revoke() {
    configEpoch++; cancel(); candidates.clear(); choices.clear(); deps.revoke();
    return { ok: true };
  }
  async function prepareTask(raw) {
    // Keep every legacy request on its original contract. Only V3 opts into routing.
    if (raw?.request?.protocolVersion !== 3) {
      if (raw?.request?.protocolVersion === 2 && typeof raw.request.task === 'string'
          && raw.request.task.length <= 1000) {
        const intent = resolveComputerIntent(raw.request.task);
        if (intent.code === 'qq_input_unsupported') return error(intent.code, intent.error);
      }
      if (raw?.request?.protocolVersion === 2 && /^[a-f0-9]{48}$/.test(raw.requestId || '')) {
        if (retiredIntents.has(raw.requestId)) return error('expired_preparation', '任务标识已使用或取消，不能跨协议重放。');
        if (retiredIntents.size >= 4096) return error('capacity', '任务标识额度已用完，请重启应用。');
        retiredIntents.add(raw.requestId);
      }
      return onboarding.prepare(raw);
    }
    if (!raw || Array.isArray(raw) || Object.keys(raw).some(key => !['requestId', 'request'].includes(key))
        || typeof raw.requestId !== 'string' || !/^[a-f0-9]{48}$/.test(raw.requestId))
      return error('invalid_request', '任务分流格式无效。');
    const normalized = normalizeComputerIntentRequest(raw.request);
    if (!normalized.ok) return normalized;
    if (retiredIntents.has(raw.requestId)) return error('expired_preparation', '任务标识已使用或取消，不能重放。');
    if (retiredIntents.size >= 4096) return error('capacity', '任务标识额度已用完，请重启应用。');
    retiredIntents.add(raw.requestId);
    if (pending || configuring || discovering || onboarding.isBusy() || deps.busy() || deps.semanticBrowser?.isBusy()) return error('busy', '已有任务正在运行或准备。');
    if (deps.routingEnabled?.() !== true) return error('feature_disabled', '任务分流已关闭；可在设置中启用，或使用原受限应用入口。');
    const request = normalized.request, intent = resolveComputerIntent(request.task);
    if (intent.kind === 'native-app') return onboarding.prepare({ requestId: raw.requestId, request });
    if (intent.kind === 'needs-information') return { ok: false, needsInformation: true, code: intent.code, error: intent.error };
    if ((deps.browserUnavailable || deps.unavailable)()) return error('not_ready', '工作台不可用或系统已锁屏，没有打开网址。');
    if (intent.kind === 'browser-semantic') {
      if (!deps.semanticBrowser) return error('browser_control_unavailable', '独立浏览器任务主机尚未接入，没有改用普通应用。');
      const run = { kind: 'browser-semantic', requestId: raw.requestId, controller: new AbortController(),
        expires: now() + request.maxDurationSeconds * 1000 };
      pending = run;
      const abort = () => deps.semanticBrowser.cancel();
      run.controller.signal.addEventListener('abort', abort, { once: true });
      let result;
      try {
        return result = await deps.semanticBrowser.run({ requestId: run.requestId, request, url: intent.url,
          ...(intent.formDraft ? { formDraft: true } : {}),
          ...(intent.siteRender ? { siteRender: true } : {}),
          ...(intent.siteObserve ? { siteObserve: true } : {}),
          ...(intent.siteInput ? { siteInput: true } : {}),
          ...(intent.siteSubmit ? { siteSubmit: true } : {}),
          ...(intent.search ? { search: intent.search } : {}), expiresAtMs: run.expires });
      } catch { return result = error('browser_task_stopped', '浏览器任务未核实，已停止，不自动重试。'); }
      finally {
        // Normal settlement must not look like a new user cancellation and
        // erase the host's finite source result. While awaiting, abort still
        // reaches the active host through this listener.
        run.controller.signal.removeEventListener('abort', abort); run.controller.abort();
        if (pending === run) pending = null;
        const pendingExit = result?.code === 'browser_cleanup_pending';
        deps.publish(result?.ok ? result.code === 'site_transaction_business_verified' ? 'business_verified'
          : result.code === 'web_search_results_read' ? 'search_results' : 'partial'
          : pendingExit ? deps.semanticBrowser.isBusy?.() === true ? 'stopping' : 'stopped'
          : result?.code === 'site_transaction_cancelled' ? 'cancelled'
          : result?.code === 'site_transaction_not_sent' ? 'stopped'
          : ['site_transaction_uncertain', 'site_input_uncertain', 'browser_cleanup_uncertain'].includes(result?.code) || result?.uncertain ? 'uncertain'
          : result?.cancelled ? 'stopped' : 'failed', result?.text || result?.error || '浏览器任务未完成。');
        deps.onSettled?.();
      }
    }
    const run = { kind: 'browser-open', requestId: raw.requestId, controller: new AbortController(),
      expires: now() + request.maxDurationSeconds * 1000, createdAtMs: now(), maxSteps: request.maxSteps,
      schedulingSteps: 0, openPending: false, mayHaveChangedWindow: false, returned: false };
    pending = run;
    const current = () => pending === run && !run.controller.signal.aborted && now() < run.expires
      && deps.routingEnabled?.() === true && !(deps.browserUnavailable || deps.unavailable)();
    const wait = operation => waitForComputerPreparation(operation, { ...deps.preparationClock,
      controller: run.controller, expiresAtMs: run.expires, current, now });
    let result;
    try {
      deps.onConfigurationStarted?.();
      return result = await openComputerBrowserURL({ request, url: intent.url, expiresAtMs: run.expires, current, wait,
        onStarted: () => { run.mayHaveChangedWindow = true; run.openPending = true; run.schedulingSteps = 1; },
        onSettled: () => { run.openPending = false;
          if (run.returned && pending === run) { pending = null; deps.onSettled?.(); } },
      }, deps);
    } catch (failure) {
      if (run.mayHaveChangedWindow) return result = { ok: false, uncertain: true, code: 'browser_open_uncertain',
        error: '打开请求可能已经发出；结果未核实，已停止且不自动重试，请自行查看浏览器。' };
      return result = error(isComputerPreparationStop(failure) && now() >= run.expires ? 'time_limit' : 'cancelled',
        '本次网址打开已取消、到期或不可用，没有投递打开请求。');
    } finally {
      try {
        deps.publish(result?.ok ? 'open_requested' : result?.uncertain ? 'uncertain' : result?.cancelled ? 'stopped' : 'failed',
          result?.text || result?.error || '网址任务已中断，没有自动重试。');
      } finally {
        run.returned = true; run.controller.abort();
        // openExternal is not abortable. Keep the shared task slot occupied until it settles.
        if (!run.openPending && pending === run) pending = null;
        deps.onSettled?.();
      }
    }
  }
  async function start(raw, continuation = null) {
    let telemetry;
    try {
      const result = await startInternal(raw, value => { telemetry = value; }, continuation);
      telemetry?.finish(result); return result;
    } catch (failure) { telemetry?.finish({ ok: false }); throw failure; }
  }
  async function startInternal(raw, setTelemetry, continuation = null) {
    const normalized = normalizeComputerTaskRequest(raw);
    if (!normalized.ok) return normalized;
    if (pending || configuring || discovering || deps.busy() || deps.semanticBrowser?.isBusy() || onboarding.isBusy()) return error('busy', '已有任务正在运行或准备。');
    if (!deps.enabled() || !safe()) return error('not_ready', '请先配置电脑协助授权，并保持工作台与机器人可用。');
    const request = normalized.request;
    if (continuation && (continuation.controller.signal.aborted || now() >= continuation.expiresAtMs))
      return error('time_limit', '原任务期限已到，没有继续执行。');
    // 这份 run 自己的 48 位不透明 id，寿命与 run 相同：准备阶段停止时宿主还没有任务 context
    // （sessionId 是 none），诊断行只有靠它才能把「为什么停」归到具体这一次请求上。
    const run = { runId: crypto.randomBytes(24).toString('hex'),
      controller: continuation?.controller || new AbortController(), grant: null, schedulingSteps: 0, mayHaveChangedWindow: false,
      stage: 'none', requestId: continuation?.requestId, expires: continuation?.expiresAtMs || now() + request.maxDurationSeconds * 1000 };
    pending = run;
    run.telemetry = deps.telemetry?.begin(); setTelemetry(run.telemetry);
    let timer = setTimeout(() => run.controller.abort(), Math.max(1, run.expires - now()));
    timer.unref?.();
    const current = () => pending === run && !run.controller.signal.aborted && safe() && now() < run.expires && deps.enabled();
    const wait = (operation, expiresAtMs = run.expires) => waitForComputerPreparation(operation, { ...deps.preparationClock,
      controller: run.controller, expiresAtMs: Math.min(run.expires, expiresAtMs), current, now });
    const observe = (stage, operation) => run.telemetry ? run.telemetry.measure(stage, operation) : operation();
    const measure = (stage, operation, expiresAtMs) => observe(stage, () => wait(operation, expiresAtMs));
    run.wait = operation => measure('recipientMs', operation);
    // 诊断只说「最后一次 publish 的 phase」，用来回答停在哪一步；发布内容与顺序不变。
    const publish = (stage, message) => { run.stage = stage; deps.publish(stage, message); };
    // 纯观测：准备停止时把「谁停的 / 回给渲染进程的码 / 窗口可能已变 / 停在哪一步」交给宿主日志。
    // 任何异常都不能改变返回给渲染进程的结果，所以整段吞掉。
    const reportPreparationStop = failure => {
      const reason = ['expired', 'aborted', 'scope_changed'].includes(failure.preparationReason)
        ? failure.preparationReason : 'unknown';
      const code = run.mayHaveChangedWindow ? 'preparation_uncertain'
        : failure.message === 'preparation_expired' ? 'time_limit' : 'cancelled';
      try { deps.logPreparationStop?.({ reason, code, mayHaveChangedWindow: run.mayHaveChangedWindow === true,
        stage: run.stage, requestId: run.requestId, runId: run.runId }); } catch { /* 观测不改判定 */ }
    };
    const readRecipient = async () => {
      try { return normalizeRecipient(await measure('recipientMs', signal => deps.modelStatus(signal))); }
      catch (error) { if (isComputerPreparationStop(error)) return null; throw error; }
    };
    try {
      // A resumed choice still belongs to the original run. Apply its deadline
      // BEFORE querying the backend; a slow recipient check cannot renew it.
      let resumedChoice;
      if (request.choiceRef) {
        resumedChoice = choices.get(request.choiceRef); choices.delete(request.choiceRef);
        if (!resumedChoice || resumedChoice.expires <= now() || resumedChoice.taskDigest !== digest(request.task)
            || resumedChoice.maxSteps !== request.maxSteps || resumedChoice.maxDurationSeconds !== request.maxDurationSeconds)
          return error('expired_choice', '目标选择已过期或预算已改变，请重新发送任务。');
        run.expires = Math.min(run.expires, resumedChoice.taskExpires || run.expires);
        run.requestId = resumedChoice.requestId;
        run.schedulingSteps = resumedChoice.schedulingSteps || 0;
        clearTimeout(timer);
        timer = setTimeout(() => run.controller.abort(), Math.max(0, run.expires - now()));
        timer.unref?.();
      }
      publish('resolving', '正在查找已允许的应用；尚未截取或上传画面。');
      const recipient = normalizeRecipient(await measure('recipientMs', signal => deps.modelStatus(signal)));
      const policy = deps.readPolicy();
      if (continuation && (policy.revision !== continuation.policyRevision || recipient?.revision !== continuation.recipientRevision
          || continuation.appIds.some(id => !policy.apps.some(app => app.id === id)))) return error('scope_changed', '原任务应用或接收方范围变化，没有执行。');
      if (request.resource === 'web-page-observe') {
        if (!recipient || !/^[a-f0-9]{48}$/.test(policy.revision)) return error('scope_changed', '请先启用电脑协助并配置视觉模型接收方。');
        if (request.maxSteps < 3) return error('step_limit', '网址加载、本机预览、一次模型分析至少需要 3 步。');
        if (typeof deps.openWebResource !== 'function') return error('resource_unavailable', '网页只读查看不可用。');
        const scopeCurrent = () => current() && deps.readPolicy().revision === policy.revision;
        const verifyTask = async () => {
          if (!scopeCurrent()) return false;
          const actual = await readRecipient();
          return scopeCurrent() && actual?.revision === recipient.revision;
        };
        return await observe('webResourceMs', () => deps.openWebResource({ request, recipient, policyRevision: policy.revision,
          telemetry: run.telemetry,
          expiresAtMs: run.expires, signal: run.controller.signal, current: scopeCurrent, verifyTask,
          consumeStep: () => { if (!scopeCurrent() || run.schedulingSteps >= request.maxSteps) return false; run.schedulingSteps++; return true; } }));
      }
      if (!recipient || !policy.apps.length || policy.recipientRevision !== recipient.revision) return error('scope_changed', '尚未授权应用，或模型接收方已变化；请重新配置权限。');
      if (!current()) return error('cancelled', '任务已取消或超时。');
      const preparedAppIds = continuation?.appIds || resumedChoice?.preparedAppIds;
      const matched = preparedAppIds ? policy.apps.filter(app => preparedAppIds.includes(app.id)) : policy.apps.filter(app => app.aliases.some(alias => {
        const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(/[a-z0-9]/i.test(alias) ? `(?<![a-z0-9])${escaped}(?![a-z0-9])` : escaped, 'i').test(request.task);
      }));
      if (['text-file', 'text-file-observe'].includes(request.resource)) {
        const observing = request.resource === 'text-file-observe';
        const apps = (matched.length ? matched : policy.apps)
          .filter(app => path.win32.basename(app.imagePath).toLowerCase() === 'notepad++.exe');
        if (apps.length !== 1 || matched.some(app => app.id !== apps[0]?.id)) return error('text_app_required', '本地文本打开需要唯一已批准的 Notepad++；不能改用其他应用。');
        if (request.maxSteps < (observing ? 4 : 2)) return error('step_limit', observing ? '打开、两次激活及模型续接至少需要 4 步。' : '打开与激活至少需要 2 步；没有打开文件。');
        if (typeof deps.openTextResource !== 'function') return error('resource_unavailable', '本地文本打开尚不可用。');
        const selectedApp = Object.freeze({ ...apps[0] });
        const scopeCurrent = () => current() && deps.readPolicy().revision === policy.revision
          && deps.readPolicy().recipientRevision === recipient.revision;
        const verifyTask = async target => {
          if (!scopeCurrent() || (target && (target.imagePath !== selectedApp.imagePath || target.imageSha256 !== selectedApp.imageSha256))) return false;
          const actualRecipient = await readRecipient();
          return scopeCurrent() && actualRecipient?.revision === recipient.revision
            && deps.readPolicy().apps.some(app => app.id === selectedApp.id && sameAppIdentity(app, selectedApp, false));
        };
        let continued = false;
        const continueObservation = async ({ selected, documentScope }) => {
          if (!observing || continued || !scopeCurrent()) return error('scope_changed', '本次只读续接已失效。');
          continued = true;
          if (documentScope?.kind !== 'text-observe' || typeof documentScope.check !== 'function'
              || typeof documentScope.live !== 'function' || typeof documentScope.permitsTool !== 'function'
              || selected?.app?.id !== selectedApp.id || !sameAppIdentity(selected.identity, selectedApp, false)
              || !(await verifyTask(selectedApp)) || !(await wait(() => documentScope.check())) || !scopeCurrent()) return error('scope_changed', '新文档证据已失效，没有取得截图。');
          const remaining = request.maxSteps - run.schedulingSteps;
          if (remaining < 1) return error('step_limit', '原任务已没有剩余步骤。');
          const grant = Object.freeze({ taskDigest: digest(request.task), policyRevision: policy.revision, recipient,
            sourceId: selected.window.id, identity: selected.identity, expiresAtMs: run.expires,
            maxSteps: remaining, schedulingSteps: run.schedulingSteps,
            createdAtMs: run.expires - request.maxDurationSeconds * 1000, maxDurationSeconds: request.maxDurationSeconds,
            signal: run.controller.signal, documentScope });
          run.grant = grant;
          if (!(await verifyGrant(grant))) return error('scope_changed', '截图接收方或原任务范围已变化。');
          return observe('executionMs', () => deps.execute(Object.freeze({ ...request, maxSteps: remaining }), selected, grant, run.telemetry));
        };
        return await observe('textResourceMs', () => deps.openTextResource({ application: selectedApp, request, recipient, policyRevision: policy.revision,
          telemetry: run.telemetry,
          expiresAtMs: run.expires, signal: run.controller.signal, current: scopeCurrent, verifyTask,
          ...(observing ? { continueObservation } : {}),
          consumeStep: () => { if (!scopeCurrent() || run.schedulingSteps >= request.maxSteps) return false; run.schedulingSteps++; return true; } }));
      }
      if (matched.length > 2) return error('multiple_apps', '本批同任务最多批准两个应用；请拆分任务。');
      if (!matched.length && /打开|启动|open\s|launch\s/i.test(request.task)) return error('target_not_allowed', '任务没有明确指向已允许的应用，请先批准目标应用。');
      const multipleApps = matched.length === 2;
      let apps = matched.length ? matched : policy.apps, choice, taskApplications = [];
      if (multipleApps && request.choiceRef) return error('expired_choice', '两应用任务须重新核验并确认本次范围，不能复用旧单窗选择。');
      if (request.choiceRef) {
        choice = resumedChoice;
        if (!choice || choice.expires <= now() || choice.taskDigest !== digest(request.task)
            || choice.policyRevision !== policy.revision || choice.recipientRevision !== recipient.revision
            || choice.maxSteps !== request.maxSteps || choice.maxDurationSeconds !== request.maxDurationSeconds) return error('expired_choice', '目标选择已过期或预算已改变，请重新发送任务。');
        if (choice.kind === 'app') apps = apps.filter(app => app.id === choice.appId);
        if (!apps.length) return error('scope_changed', '所选应用已不在许可范围。');
      }
      const scopeCurrent = () => current() && deps.readPolicy().revision === policy.revision;
      const consumeStep = () => { if (!scopeCurrent() || run.schedulingSteps >= request.maxSteps - 1) return false; run.schedulingSteps++; return true; };
      let found = await measure('resolveMs', () => dispatcher.find(apps, run.controller.signal, scopeCurrent));
      if (!found.ok) return found;
      let available = found.available;
      if (multipleApps) {
        const rows = apps.map(app => available.filter(row => row.app.id === app.id));
        if (rows.some(group => group.length !== 1)) return error('ambiguous_multi_target', '两应用任务暂需每个应用都有唯一运行窗口；请先打开并核对窗口。本批不会启动或猜测第二个目标。');
        if (typeof deps.confirmTaskScope !== 'function') return error('scope_unavailable', '两应用范围确认不可用，没有扩大任务权限。');
        const members = rows.map(group => group[0]);
        const firstAppId = await measure('scopeConfirmationMs', signal => deps.confirmTaskScope({ task: request.task, members, recipient,
          maxSteps: request.maxSteps, maxDurationSeconds: request.maxDurationSeconds, signal, expiresAtMs: run.expires }));
        if (!scopeCurrent() || !apps.some(app => app.id === firstAppId)) return error('cancelled', '未批准本次两应用范围。');
        if ((await readRecipient())?.revision !== recipient.revision || !scopeCurrent()) return error('scope_changed', '截图接收方或授权已变化。');
        const again = await measure('resolveMs', () => dispatcher.find(apps, run.controller.signal, scopeCurrent));
        if (!again.ok) return again;
        if (members.some(member => again.available.filter(row => row.app.id === member.app.id).length !== 1
            || !again.available.some(row => row.window.id === member.window.id && sameAppIdentity(row.identity, member.identity)))) return error('identity_changed', '确认期间应用窗口或实例变化，没有签发范围。');
        taskApplications = members.map(member => Object.freeze({ ref: crypto.randomBytes(24).toString('hex'),
          app: Object.freeze({ ...member.app }), identity: Object.freeze({ ...member.identity }), window: Object.freeze({ ...member.window }) }));
        available = again.available.filter(row => row.app.id === firstAppId);
        apps = apps.filter(app => app.id === firstAppId);
      }
      const issueChoices = (rows, kind) => {
        choices.clear();
        return rows.slice(0, 16).map(row => {
          const ref = crypto.randomBytes(24).toString('hex');
          choices.set(ref, { kind, appId: row.app.id, sourceId: row.window?.id, identity: row.identity,
            ...(preparedAppIds ? { preparedAppIds, requestId: continuation?.requestId || resumedChoice?.requestId } : {}),
            taskDigest: digest(request.task), policyRevision: policy.revision, recipientRevision: recipient.revision,
            taskExpires: run.expires, schedulingSteps: run.schedulingSteps,
            maxSteps: request.maxSteps, maxDurationSeconds: request.maxDurationSeconds,
            expires: Math.min(now() + 30000, run.expires) });
          return { ref, name: row.app.name, windowTitle: String(row.window?.name || '未运行，需已批准启动权限').slice(0, 120) };
        });
      };
      if (!available.length && !choice?.sourceId) {
        if (apps.length > 1) return { ...error('ambiguous_app', '没有唯一的运行目标，请选择本次已批准应用。'), choices: issueChoices(apps.map(app => ({ app })), 'app') };
        if (request.maxSteps - run.schedulingSteps < 3) return error('step_limit', '启动、激活及后续操作至少需要 3 步预算，没有启动应用。');
        const launchRecipient = await readRecipient();
        if (launchRecipient?.revision !== recipient.revision || !scopeCurrent()) return error('scope_changed', '接收方已变化，没有启动应用。');
        publish('launching', `正在启动已批准的 ${apps[0].name}；最多等待 20 秒，不重复启动。`);
        run.mayHaveChangedWindow = true;
        found = await measure('launchMs', () => dispatcher.launchAndWait(apps[0], { signal: run.controller.signal, current: scopeCurrent,
          expiresAtMs: run.expires, consumeStep }), now() + 20000);
        if (!found.ok) return found; available = found.available;
      }
      if (!current()) return error('cancelled', '任务已取消或超时。');
      let selected;
      if (choice?.sourceId) {
        selected = available.find(row => row.window.id === choice.sourceId && sameAppIdentity(row.identity, choice.identity));
        if (!selected) return error('identity_changed', '所选窗口实例已变化。');
      } else if (available.length === 1) selected = available[0];
      else if (available.length > 1) {
        const result = issueChoices(available, 'window');
        return { ...error('ambiguous_target', '有多个已允许窗口，请选择这一次任务的目标。'), choices: result };
      } else return error('app_not_running', '没有找到可核验的运行窗口。');
      if (deps.activate) {
        const beforeActivate = await readRecipient();
        if (beforeActivate?.revision !== recipient.revision || !scopeCurrent()) return error('scope_changed', '接收方或应用授权已变化，没有激活窗口。');
        if (!consumeStep()) return error('step_limit', '步骤预算不足，未激活目标。');
        publish('activating', `正在恢复并激活 ${selected.app.name}，之后重新核验画面。`);
        run.mayHaveChangedWindow = true;
        const activated = await measure('activationMs', signal => deps.activate(selected, signal, scopeCurrent));
        if (!scopeCurrent() || !activated?.ok) return error('activation_denied', '窗口激活未确认；没有输入或猜测坐标。');
        if (activated.window) selected = { ...selected, window: activated.window };
      }
      if (deps.readPolicy().revision !== policy.revision || !current()) return error('scope_changed', '授权已变化或任务已取消。');
      const grant = Object.freeze({ taskDigest: digest(request.task), policyRevision: policy.revision,
        recipient, sourceId: selected.window.id, identity: selected.identity, expiresAtMs: run.expires,
        maxSteps: request.maxSteps - run.schedulingSteps, schedulingSteps: run.schedulingSteps,
        createdAtMs: run.expires - request.maxDurationSeconds * 1000,
        maxDurationSeconds: request.maxDurationSeconds,
        ...(taskApplications.length ? { taskApplications: Object.freeze(taskApplications),
          activeAppRef: taskApplications.find(row => row.app.id === selected.app.id).ref } : {}),
        signal: run.controller.signal });
      run.grant = grant;
      if (!(await verifyGrant(grant))) return error('scope_changed', '任务授权已失效。');
      publish('resolving', `已匹配 ${selected.app.name}，正在自动核验并取得首帧。`);
      return await observe('executionMs', () => deps.execute(Object.freeze({ ...request, maxSteps: grant.maxSteps }), selected, grant, run.telemetry));
    } catch (failure) {
      if (!isComputerPreparationStop(failure)) throw failure;
      reportPreparationStop(failure);
      if (run.mayHaveChangedWindow) return { ok: false, code: 'preparation_uncertain', uncertain: true,
        error: '任务准备已停止，应用可能已启动或激活；结果未核实，没有继续截图或输入，不自动重试或关闭应用，请自行核对。' };
      return error(failure.message === 'preparation_expired' ? 'time_limit' : 'cancelled',
        failure.message === 'preparation_expired' ? '原任务准备期限已到，没有继续读取画面或输入；不会自动重试。' : '任务准备已停止，没有继续读取画面或输入。');
    } finally { clearTimeout(timer); if (pending === run) pending = null; deps.onSettled?.(); }
  }
  function cancelPreparation(requestId) {
    if (typeof requestId !== 'string' || !/^[a-f0-9]{48}$/.test(requestId)) return error('invalid_request', '取消标识无效。');
    if (!retiredIntents.has(requestId)) {
      if (retiredIntents.size >= 4096) return error('capacity', '任务取消标识额度已用完，请重启应用。');
      retiredIntents.add(requestId);
    }
    for (const [ref, row] of choices) if (row.requestId === requestId) choices.delete(ref);
    if (pending?.requestId === requestId) cancel();
    return onboarding.cancel(requestId);
  }
  return Object.freeze({ discover, configure, registerFile, revoke, start, cancel, isGrantCurrent, verifyGrant,
    prepareTask, answerPreparation: onboarding.answer, cancelPreparation,
    intentProgress: () => deps.semanticBrowser?.progress() || (pending?.kind === 'browser-open' ? { steps: pending.schedulingSteps, maxSteps: pending.maxSteps,
      createdAtMs: pending.createdAtMs, expiresAtMs: pending.expires, targetDisplayName: '系统默认浏览器（仅打开网址）' } : null),
    isBusy: () => Boolean(pending || configuring || discovering || onboarding.isBusy() || deps.semanticBrowser?.isBusy()) });
}
module.exports = { createComputerTaskEntry };
