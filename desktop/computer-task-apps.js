'use strict';

// 电脑任务启动 / 应用族（批次 4 第十五刀，全局第十五刀）：五个函数整段从 main.js 原样搬出，
// 函数体一字未动，只有自由标识符改成注入的 deps。
// 原位置：openComputerWebPage 806-859、openLocalComputerText 864-925、startAuthorizedComputerTask 935-994、
// initializeComputerTaskApplications 2560-2605、switchComputerApplication 2622-2695（均为改动前 main.js 行号）。
// 依赖全部惰性注入 —— 工厂创建时一个都不取值，取值发生在函数真正运行时；
// 51 个依赖里只有 activeComputerWebTask、computerNativeDialogDepth、activeComputerTargetCapture 在段内会被赋值，
// 所以这三个成对提供 getter/setter（写方仍是 main.js 模块作用域里那一个变量，单一所有权），其余 48 个只有 getter。
// 段内五个函数互不调用；它们要用的 createComputerResumeWait / startComputerAssist / pauseComputerAssist /
// cancelComputerAssist / captureComputerWindowObservation / inspectComputerTargetBinding 等由 main.js 的其它注入块提供，
// 位置在本模块注入块之后 —— 惰性 getter 让取值发生在调用时，因此不会撞上初始化顺序。
// recordComputerTextObservation / computerAppHost / helperPath / clearActiveComputerTargetCapture 仍留在 main.js，按需注入。
// 本模块不 require 任何东西。
function createComputerTaskApps(deps) {
async function initializeComputerTaskApplications(context) {
  const grant = context.authorization, members = grant?.taskApplications;
  if (!members) return true;
  // Same reason-code treatment as the single-window lease: report the first condition that
  // failed instead of a bare false (2026-10-14 two-app runs were undiagnosable).
  const fail = reason => { context.leaseFailure = reason; return false; };
  if (members.length !== 2 || !context.windowLease) return fail('apps_precondition');
  if (!(await deps.computerV2Entry.verifyGrant(grant)) || deps.activeComputerAssist !== context || context.cancelled) return fail('apps_precondition');
  const primary = members.find(row => row.ref === grant.activeAppRef);
  if (!primary || primary.window.id !== context.binding.sourceId || !deps.sameAppIdentity(primary.identity, context.binding.v2Identity)) return fail('apps_primary_mismatch');
  context.applicationScopes = new Map(); context.currentAppRef = primary.ref;
  context.applicationScopes.set(primary.ref, { ...primary, lease: context.windowLease, watch: context.leaseWatch });
  for (const member of members.filter(row => row !== primary)) {
    const handle = deps.parseWindowSourceHandle(member.window.id);
    const options = { targetHandle: handle, signal: grant.signal,
      scriptPath: deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-window-lease.ps1') : deps.path.join(__dirname, 'windows-window-lease.ps1') };
    const snapshot = await deps.readWindowLease(handle, member.identity.processId, options);
    const identity = await deps.readWindowAppIdentity(member.window.id, { signal: grant.signal,
      scriptPath: deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-app-identity.ps1') : deps.path.join(__dirname, 'windows-app-identity.ps1') });
    if (!snapshot.ok) return fail('apps_member_lease_unreadable');
    if (snapshot.root.handle !== handle || snapshot.target.handle !== handle) return fail('apps_member_window_mismatch');
    if (snapshot.ownerChain.length) return fail('apps_member_owned');
    if (!snapshot.root.visible) return fail('apps_member_invisible');
    if (!snapshot.root.enabled) return fail('apps_member_disabled');
    if (!deps.sameWindowTitle(snapshot.root.title, member.window.name)) return fail('apps_member_title_changed');
    if (deps.classifyComputerTarget({ label: snapshot.root.title }) === 'blocked') return fail('apps_member_target_blocked');
    if (!deps.sameAppIdentity(member.identity, identity)) return fail('apps_member_identity_changed');
    if (deps.activeComputerAssist !== context || context.cancelled) return fail('apps_precondition');
    if (!(await deps.computerV2Entry.verifyGrant(grant))) return fail('apps_precondition');
    if (deps.activeComputerAssist !== context || context.cancelled) return fail('apps_precondition');
    const lease = deps.createComputerWindowLease({ root: snapshot.root, identity, allowPopups: true,
      expiresAtMs: Math.min(grant.expiresAtMs, context.session.get().expiresAtMs) });
    if (!lease) return fail('apps_member_lease_create_failed');
    const scope = { ...member, lease, watch: null };
    context.applicationScopes.set(member.ref, scope); // Register before starting asynchronous watch/cleanup.
    scope.watch = deps.watchComputerApplicationLease(context, lease, { ...context.binding, sourceId: member.window.id,
      handle, processId: identity.processId, title: snapshot.root.title, ...snapshot.root });
    if (!(await scope.watch.ready)) return fail('apps_member_watch_not_ready');
    if (!lease.live()) return fail('apps_member_watch_not_ready');
    if (context.cancelled || deps.activeComputerAssist !== context) return fail('apps_precondition');
  }
  context.textFlow = deps.createComputerTextFlow({ scopes: context.applicationScopes,
    expiresAtMs: Math.min(grant.expiresAtMs, context.session.get().expiresAtMs) });
  const recorded = Boolean(context.textFlow?.record(context.currentAppRef, context.binding, context.session.get().generation));
  return recorded || fail('apps_text_flow_unavailable');
}

async function openComputerWebPage(task) {
  const readiness = deps.computerBrowserIsolation.status();
  if (!readiness.available) return { ok: false, code: 'browser_unavailable', error: readiness.message };
  const webTask = { current: task.current, progress: { steps: 0, maxSteps: task.request.maxSteps,
    createdAtMs: task.expiresAtMs - task.request.maxDurationSeconds * 1000, expiresAtMs: task.expiresAtMs,
    targetDisplayName: '批准网页（单帧只读）' } };
  deps.activeComputerWebTask = webTask;
  const nativeDialog = async callback => {
    deps.computerNativeDialogDepth++;
    try { return await callback(); } finally { deps.computerNativeDialogDepth = Math.max(0, deps.computerNativeDialogDepth - 1); }
  };
  const workflow = deps.createComputerBrowserWorkflow({
    preparePage: scope => deps.computerBrowserIsolation.preparePage(scope),
    confirmOpen: value => nativeDialog(async () => {
      const answer = await deps.dialog.showMessageBox(deps.mainWindow, { type: 'warning', title: '仅本机加载这一个网址',
        message: '允许在独立只读页面加载此网址吗？',
        detail: [`网址：${value.url}`, `任务：${value.request.task}`,
          '仅无登录、无脚本的静态网页和有限同源资源。不使用浏览器账号、Cookie、系统浏览器或默认网页关联。',
          '网址服务器仍会收到 GET 请求；此确认不允许截图上传给模型，加载后会另行询问。',
          '网址候选最多有效 60 秒且不超过原任务期限；过期或停止会撤销本次确认，不自动重新加载。',
          '加载、本机预览和单次模型回答共至少 3 步，选择与确认计入原任务时长。代理/DNS、页面或资源不兼容会停止，不切换直连或自动重试。'].join('\n\n'),
        buttons: ['取消', '仅本机加载'], defaultId: 0, cancelId: 0, noLink: true, signal: value.signal });
      return answer.response === 1;
    }),
    encodePreview: bytes => deps.encodeComputerObservation(deps.nativeImage.createFromBuffer(bytes), deps.nativeImage.createFromBuffer),
    showPreview: (observation, meta) => { if (!deps.computerTaskPreview.issue(observation, meta).active) throw Error('preview_denied'); },
    clearPreview: () => deps.computerTaskPreview.clear(),
    confirmObservation: value => nativeDialog(async () => {
      const answer = await deps.dialog.showMessageBox(deps.mainWindow, { type: 'warning', title: '单独批准这一张网页截图回传',
        message: '允许当前模型只读回答这个问题吗？',
        detail: [`网址：${value.url}`, `问题：${value.request.task}`,
          `接收方：${value.recipient.recipient}\n模型：${value.recipient.model}`,
          `范围：本机预览中当前可见区域的一张 ${value.width}×${value.height} 截图\n截图指纹：${value.imageDigest}`,
          `本次预览确认仅 ${Math.max(0, Math.ceil((value.previewExpiresAtMs - Date.now()) / 1000))} 秒内有效，过期自动关闭；可重新发起查看。`,
          '不上传 HTML、DOM、全文或其他窗口，不持续截图；不是完整页面。无点击、滚动、输入、登录、提交、下载或工具权限。',
          '预览过期或页面/配置变化就停止。截图和回答不写入聊天历史、附件库、长期记忆；结果显示在任务状态区。停止无法撤回已发给服务商的截图。'].join('\n\n'),
        buttons: ['取消，不回传', '允许这一次只读分析'], defaultId: 0, cancelId: 0, noLink: true, signal: value.signal });
      return answer.response === 1;
    }),
    analyze: (payload, signal) => deps.requestApi('/app/api/computer/start', { method: 'POST', body: JSON.stringify({ ...payload, expires_at_ms: task.expiresAtMs }),
      signal, timeoutMs: Math.max(1000, task.expiresAtMs - Date.now()) }),
    cancelModel: sessionId => deps.requestApi('/app/api/computer/cancel', { method: 'POST',
      body: JSON.stringify({ session_id: sessionId }), timeoutMs: 5000 }),
    publish: deps.publishComputerAssistStatus,
  });
  try {
    const result = await workflow({ ...task, consumeStep: () => {
      if (!task.consumeStep()) return false;
      webTask.progress.steps++; return true;
    } });
    deps.publishComputerAssistStatus(result.ok ? 'completed' : result.cancelled ? 'stopped' : 'failed', result.text || result.error);
    return result;
  } finally { if (deps.activeComputerWebTask === webTask) deps.activeComputerWebTask = null; }
}

async function openLocalComputerText(task) {
  // helperPath is module scope; see its declaration near the top of this file.
  const nativeDialog = async callback => {
    deps.computerNativeDialogDepth++;
    try { return await callback(); }
    finally { deps.computerNativeDialogDepth = Math.max(0, deps.computerNativeDialogDepth - 1); }
  };
  const workflow = deps.createComputerTextOpenWorkflow({
    chooseText: () => nativeDialog(async () => {
      const result = await deps.dialog.showOpenDialog(deps.mainWindow, { title: task.request?.resource === 'text-file-observe' ? '选择文本，稍后另行确认模型截图范围' : '仅本地打开文本，不发送给模型',
        properties: ['openFile'], filters: [{ name: 'UTF-8 文本（最多 1 MiB）', extensions: ['txt'] }] });
      return result.canceled || result.filePaths.length !== 1 ? null : result.filePaths[0];
    }),
    confirmText: value => nativeDialog(async () => {
      const { application, request, resource } = value;
      const answer = await deps.dialog.showMessageBox(deps.mainWindow, { type: 'warning', title: '批准这一次本地文本打开',
        signal: value.signal,
        message: '只打开选定文本并激活新窗口，交给你操作。',
        detail: [`备注：${request.task}`, `应用：${application.imagePath}\nSHA-256：${application.imageSha256}`,
          `文本：${resource.path}\n大小：${resource.bytes} 字节\nSHA-256：${resource.sha256}`,
          `原任务预算：${request.maxSteps} 步/${request.maxDurationSeconds} 秒；选择、确认及等待均计入原期限，打开与激活各占一步。`,
          '文件候选最多有效 60 秒且不超过原任务期限，过期或停止会撤销本次确认；请重新选择，不会自动重开。',
          '仅本机普通 UTF-8 .txt（最多 1 MiB）。新 Notepad++ 实例使用固定参数：不加载插件、不恢复会话、请求只读；只读不是不可修改的安全沙箱。',
          request.resource === 'text-file-observe'
            ? '本次批准只覆盖本地打开，尚不会截图或调用模型；核验新窗口后还须独立批准截图范围。不会输入、保存或改写文件。'
            : '本次不会截图、上传文本、调用模型、写入聊天/附件/长期记忆，亦不会在新窗口输入。此批准不授予持续操作或其他文件权限。',
          '取消、路径保护失败、窗口身份不明或结果不确定即停止，不自动重开。已经打开的新窗口不会因停止被关闭；请自行核对。',
          '需要可完整核验的文件路径及新窗口完整路径标题；不支持时拒绝，不改用系统文件关联、Shell 或提权。'].join('\n\n'),
        buttons: ['取消', '批准本次本地打开'], defaultId: 0, cancelId: 0, noLink: true });
      return answer.response === 1;
    }),
    confirmObservation: value => nativeDialog(async () => {
      const { selected, resource, request, recipient, expiresAtMs } = value;
      const answer = await deps.dialog.showMessageBox(deps.mainWindow, { type: 'warning', title: '单独确认文本窗口截图回传',
        signal: value.signal,
        message: '允许当前模型只读查看这个新文本窗口的截图吗？',
        detail: [`任务：${request.task}`, `文本：${resource.path}\n大小：${resource.bytes} 字节\nSHA-256：${resource.sha256}`,
          `应用：${selected.identity.imagePath}\nSHA-256：${selected.identity.imageSha256}\n目标窗口：${selected.snapshot.root.title}`,
          `接收方：${recipient.recipient}\n模型：${recipient.model}`,
          `原预算 ${request.maxSteps} 步/${request.maxDurationSeconds} 秒不重置，目前最多剩 ${Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000))} 秒；再次激活占原预算一步。`,
          '仅回传这个窗口当前可见区域的截图（可能含文件路径、标题和其他可见信息），不是上传文件全文。请确认其中没有不希望交给该模型服务商的数据。',
          '确认后先本机读取文档内容，仅计算指纹以核对选定文件；正文不会直接送给模型。实际只读状态或文档/窗口/前台/几何变化即停止。',
          '本任务仅允许截图与等待，不允许滚动、UIA 读取全文、点击、输入、快捷键、保存或切换应用。不写聊天历史、附件库或长期记忆；不能据截图声称读完整份长文件。',
          '停止撤销本次权限，但不会关闭已打开的新窗口。'].join('\n\n'),
        buttons: ['取消，不发送截图', '允许这一次只读查看'], defaultId: 0, cancelId: 0, noLink: true });
      return answer.response === 1;
    }),
    listWindows: async signal => {
      const result = await deps.computerAppHost('list', undefined, signal);
      if (!result.ok || deps.findBlockedWindowSource(result.windows, deps.preferences.screenBlockedWindowKeywords)) return null;
      return result.windows;
    },
    identity: (sourceId, signal) => deps.readWindowAppIdentity(sourceId, { signal, scriptPath: deps.helperPath('windows-app-identity.ps1') }),
    readLease: (window, identity, signal, foreground) => deps.readWindowLease(deps.parseWindowSourceHandle(window.id), identity.processId,
      { signal, scriptPath: deps.helperPath('windows-window-lease.ps1'), ...(foreground ? {} : { targetHandle: deps.parseWindowSourceHandle(window.id) }) }),
    readDocument: args => deps.readWindowsDocument(args, { scriptPath: deps.helperPath('windows-document-read.ps1') }),
    activate: (selected, signal, current) => current() && !signal.aborted
      ? deps.computerAppHost('activate', { sourceId: selected.window.id, identity: selected.identity }, signal) : { ok: false },
    hostOptions: { scriptPath: deps.helperPath('windows-resource-host.ps1') }, publish: deps.publishComputerAssistStatus,
  });
  return workflow(task);
}

async function startAuthorizedComputerTask(request, selected, grant, telemetry = null) {
  const lifecycle = deps.createComputerResourceLifecycle({ signal: grant.signal, expiresAtMs: grant.expiresAtMs,
    current: () => deps.computerV2Entry.isGrantCurrent(grant) && !deps.systemScreenLocked && !deps.quitting });
  let captured;
  let ownedCapture;
  try {
    if (!(await lifecycle.wait(() => deps.computerV2Entry.verifyGrant(grant)))) return { ok: false, error: '任务权限已失效，没有读取画面。' };
    const capture = () => lifecycle.wait(() => deps.captureComputerWindowObservation(selected.window.id, {
      expectedTitle: selected.window.name, expectedProcessId: selected.identity.processId,
      resourceGrant: grant, ...(grant.documentScope ? { requireForeground: true } : {}),
    }), value => { if (value?.observation) value.observation.dataUrl = ''; });
    captured = await (telemetry ? telemetry.measure('initialPreviewMs', capture) : capture());
    // 首帧必须来自前台目标窗口（安全设计）。用户此刻通常正在看工作台，目标不在前台——
    // 与其瞬间失败，不如明确提示"请切到目标窗口"并等待，最多 FIRST_FRAME_WAIT_MS。
    // 空图（窗口刚启动还没画出画面 / 被最小化）同样重试：这是常见时序，不该直接判失败。
    const retryableFirstFrame = status => status === 'target_not_foreground' || status === 'capture_failed';
    if (!captured.ok && retryableFirstFrame(captured.status)) {
      const firstFrameDeadline = Math.min(grant.expiresAtMs, Date.now() + deps.FIRST_FRAME_WAIT_MS);
      const appLabel = selected.app?.name || selected.window.name || '目标应用';
      let attempts = 0;
      while (Date.now() < firstFrameDeadline) {
        if (!(await lifecycle.wait(() => deps.computerV2Entry.verifyGrant(grant)))) break;
        attempts += 1;
        deps.publishComputerAssistStatus('resume_pending', captured.status === 'capture_failed'
          ? `「${appLabel}」的画面还没有就绪（窗口不要最小化）：正在等待重新取景（最多 ${Math.round(deps.FIRST_FRAME_WAIT_MS / 1000)} 秒）。`
          : `请切换到「${appLabel}」窗口并保持在前台；正在等待重新取景（最多 ${Math.round(deps.FIRST_FRAME_WAIT_MS / 1000)} 秒）。`);
        await deps.waitForComputerState(750, () => Date.now() < firstFrameDeadline);
        captured = await (telemetry ? telemetry.measure('initialPreviewMs', capture) : capture());
        if (captured.ok || !retryableFirstFrame(captured.status)) break;
      }
      if (!captured.ok) {
        deps.log('Computer first frame unavailable',
          `status=${captured.status}; attempts=${attempts}; windowTitle=${String(selected.window.name || '').slice(0, 40)}`);
      }
    }
    if (!captured.ok) return captured;
    if (!(await lifecycle.wait(() => deps.computerV2Entry.verifyGrant(grant)))) { captured.observation.dataUrl = ''; return { ok: false, error: '权限已变化，截图已丢弃。' }; }
    const identity = await lifecycle.wait(signal => deps.readWindowAppIdentity(selected.window.id, { signal,
      scriptPath: deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-app-identity.ps1')
        : deps.path.join(__dirname, 'windows-app-identity.ps1') }));
    if (!deps.sameAppIdentity(identity, selected.identity) || !deps.computerV2Entry.isGrantCurrent(grant)) {
      captured.observation.dataUrl = ''; return { ok: false, error: '实际应用身份已变化，没有开始任务。' };
    }
    deps.clearActiveComputerTargetCapture();
    const captureId = deps.crypto.randomBytes(18).toString('hex');
    ownedCapture = deps.activeComputerTargetCapture = { captureId, binding: Object.freeze({ ...captured.binding,
      v2Identity: identity, v2Grant: grant }), observation: captured.observation,
      expiresAtMs: Math.min(grant.expiresAtMs, Date.now() + 60000), consumed: false };
    const seconds = Math.floor((grant.expiresAtMs - Date.now()) / 1000);
    if (seconds < 1) { deps.clearActiveComputerTargetCapture(); return { ok: false, error: '任务准备已超时。' }; }
    return await deps.startComputerAssist({ captureId, task: request.task, maxSteps: request.maxSteps,
      maxDurationSeconds: seconds }, grant);
  } catch {
    return { ok: false, cancelled: true, error: '任务准备已停止或到期；没有继续截图或请求模型。' };
  } finally {
    lifecycle.dispose();
    if (captured?.observation) captured.observation.dataUrl = '';
    if (ownedCapture) deps.clearActiveComputerTargetCapture(ownedCapture);
  }
}

async function switchComputerApplication(context, appRef) {
  const scope = context.applicationScopes?.get(appRef);
  if (!scope || appRef === context.currentAppRef || !scope.lease.live() || context.leaseRenewing || context.manualPause) {
    return { ok: false, status: 'denied', error: '只能切换到本任务原生确认过的另一个应用，不能临时追加目标。' };
  }
  context.leaseRenewing = true;
  let activated = false, captured, lifecycle;
  try {
    if (!(await deps.pauseComputerAssist('application_switch')).ok || !context.session.beginResume()) throw new Error('pause');
    const generation = context.session.get().generation;
    lifecycle = deps.createComputerResumeWait(context, generation);
    const wait = lifecycle.wait;
    const current = () => deps.activeComputerAssist === context && !context.cancelled && !context.manualPause && !deps.systemScreenLocked && !deps.quitting
      && context.session.get().generation === generation && context.session.get().status === 'resume_pending'
      && [...context.applicationScopes.values()].every(row => row.lease.live()) && deps.computerV2Entry.isGrantCurrent(context.authorization);
    if (!current() || !(await wait(() => deps.computerV2Entry.verifyGrant(context.authorization)))) throw new Error('grant');
    const handle = scope.lease.root.handle;
    const options = { targetHandle: handle, signal: context.authorization.signal,
      scriptPath: deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-window-lease.ps1') : deps.path.join(__dirname, 'windows-window-lease.ps1') };
    const before = await wait(() => deps.readWindowLease(handle, scope.identity.processId, options));
    if (!current() || !before.ok || deps.windowKey(before.root) !== deps.windowKey(scope.lease.root)
        || before.target.handle !== handle || before.ownerChain.length || !before.root.visible || !before.root.enabled
        || deps.classifyComputerTarget({ label: before.root.title }) === 'blocked') throw new Error('target');
    const identity = await wait(signal => deps.readWindowAppIdentity(scope.window.id, { signal,
      scriptPath: deps.app.isPackaged ? deps.path.join(process.resourcesPath, 'desktop', 'windows-app-identity.ps1') : deps.path.join(__dirname, 'windows-app-identity.ps1') }));
    if (!current() || !deps.sameAppIdentity(scope.identity, identity)) throw new Error('identity');
    deps.computerOverlay.dispose(); deps.computerTaskPreview.clear();
    if (context.observation) context.observation.dataUrl = '';
    context.mapping = null; context.uiaSnapshotToken = ''; deps.desktopToolSnapshots.clear();
    deps.publishComputerAssistStatus('resume_pending', `正在切换已批准应用：${scope.app.name}；旧坐标已作废。`);
    // An activation may have happened even if its helper response is lost. Never retry.
    context.inputInFlight = true; context.activationUnverified = true; activated = true;
    const activation = await deps.computerAppHost('activate', { sourceId: scope.window.id, identity: scope.identity }, context.authorization.signal);
    context.inputInFlight = false;
    if (!current() || !activation?.ok) throw new Error('activation');
    const after = await wait(() => deps.readWindowLease(handle, scope.identity.processId, options));
    if (!current() || !after.ok || !after.target.enabled || !scope.lease.commit(after, identity).ok) throw new Error('frame');
    const provisional = Object.freeze({ ...context.binding, sourceId: scope.window.id, handle, processId: identity.processId,
      title: after.target.title, v2Identity: identity, v2Lease: scope.lease });
    captured = await wait(() => deps.captureComputerWindowObservation(scope.window.id, { leaseBinding: provisional,
      expectedProcessId: identity.processId, expectedTitle: after.target.title, requireForeground: true }),
      value => { if (value?.observation) value.observation.dataUrl = ''; });
    lifecycle.track(captured.observation);
    if (!current() || !captured.ok || !(await wait(() => deps.computerOverlay.start(captured.binding, context.session.get().expiresAtMs)))
        || !current() || !(await wait(() => deps.inspectComputerTargetBinding(captured.binding, { requireForeground: true }))).ok || !current()) throw new Error('capture');
    const response = await wait(signal => deps.requestApi('/app/api/computer/control', { method: 'POST', timeoutMs: 5000, signal,
      body: JSON.stringify({ session_id: context.sessionId, generation, operation: 'resume', reason: 'application_switch',
        app_ref: appRef, observation: captured.observation.dataUrl }) }));
    if (!response?.ok || !current() || !(await wait(() => deps.inspectComputerTargetBinding(captured.binding, { requireForeground: true }))).ok
        || !current() || !context.session.resume(deps.crypto.randomBytes(24).toString('hex'), generation, captured.binding.sourceId)) throw new Error('resume');
    context.windowLease = scope.lease; context.leaseWatch = scope.watch; context.currentAppRef = appRef;
    context.binding = captured.binding; context.mapping = captured.mapping; context.observation = captured.observation;
    context.observationToken = context.session.get().observationToken; context.observationCapturedAtMs = Date.now();
    context.pausePromise = null; context.pauseAcknowledged = false;
    // 切换已完成：新帧 / 新 generation / 新 binding，且上面两次 inspectComputerTargetBinding 都通过，
    // 「旧坐标、旧引用」已经不存在 —— 清掉 pauseComputerAssist 为'application_switch'置的恢复门闩。
    // 安全性不受影响：UIA 动作由 uiaSnapshotToken 单独把关（切换时已清空），
    // 不重新 computer_inspect_ui 就拿不到任何 ref；这里放开的是"新帧上的坐标/输入"。
    context.requiresFreshInputInspection = false;
    context.freshInspectionRefusals = 0;
    if (!deps.recordComputerTextObservation(context)) throw new Error('receipt');
    context.activationUnverified = false;
    deps.publishComputerAssistStatus('running', '已核验另一批准应用的新截图；仅在新一代继续。'); deps.publishComputerTaskPreview(context);
    return { ok: false, status: 'paused', stepConsumed: true };
  } catch {
    if (captured?.observation) captured.observation.dataUrl = '';
    if (deps.activeComputerAssist === context && !context.cancelled) {
      deps.stopComputerSessionForSafety(context, activated ? 'input_uncertain' : 'application_switch_rejected', '切换无法核实，已停止且不会重试。');
      void deps.cancelComputerAssist('application_switch_failed');
    }
    return { ok: false, status: activated ? 'uncertain' : 'blocked', uncertain: activated, error: '切换无法核实，已停止且不会重试。' };
  } finally { lifecycle?.dispose(); if (context.resumeWaitScope === lifecycle) context.resumeWaitScope = null;
    context.inputInFlight = false; context.leaseRenewing = false; }
}
  return {
    initializeComputerTaskApplications,
    openComputerWebPage,
    openLocalComputerText,
    startAuthorizedComputerTask,
    switchComputerApplication,
  };
}

module.exports = { createComputerTaskApps };
