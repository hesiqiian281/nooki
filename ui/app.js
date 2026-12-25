if (window.whaleDailyDsh || document.documentElement.hasAttribute('data-daily-dsh-candidate')) {
  document.documentElement.setAttribute('data-daily-dsh-candidate', '');
  // 分层：同一份 index.html 服务旧版外壳与日用通道。日用通道不需要旧版电脑协助区，
  // 在这里把它的节点摘掉，日用验收（verify.cjs:324 断言这些 id 必须为 0）与旧版外壳两不相碍。
  for (const id of ['computer-assist-status', 'computer-events-details', 'computer-observation-details']) {
    const node = document.getElementById(id);
    if (node) node.remove();
  }
  if (window.whaleDailyDsh && window.whaleDailyDshUi) {
    window.whaleDailyDshUi.mount(window.whaleDailyDsh);
  } else {
    document.getElementById('daily-dsh-status').textContent = 'DSH 安全入口未就绪，聊天未启动。';
  }
} else {
const pages = new Set(['chat', 'surf', 'computer', 'console', 'pet', 'screen', 'settings', 'memory', 'qq']);
const titles = { chat: '和鲸鱼娘聊聊', surf: '冲浪播报', computer: '操控电脑', console: '角色与模型', pet: '桌宠', screen: '电脑工具', settings: '应用设置', memory: '长期记忆', qq: 'QQ 与 NapCat' };
const state = { page: 'chat', baseUrl: '', busy: false, uploading: false, attachmentDeletions: 0, activeUploadId: '', uploadPhase: '', cancelRequestedUploadId: '', consoleLoaded: false, preferences: null, napcatBusy: false, napcatNeedsRestart: false, napcatTokenConfigured: null, napcatQrPollTimer: 0, napcatQrPollDeadline: 0, quote: null, surfShare: null, attachments: [], screenCaptureId: '', screenCaptureTimer: null, screenBusy: false, screenAnalyzeBusy: false, uiaBusy: false, uiaSnapshotId: '', uiaActionBusy: false, uiaTextRef: 0, computerCaptureId: '', computerCaptureTimer: null, computerBusy: false, computerRunning: false, computerStatus: 'idle', backgroundRefreshing: false, backgroundAvailable: false, backgroundTasks: [], backgroundStatuses: new Map(), backgroundScope: '' };
state.personaId = (() => { try { return localStorage.getItem('desktop-persona-id') || ''; } catch { return ''; } })();
state.personas = [];
state.pendingChat = (() => {
  try {
    const value = JSON.parse(sessionStorage.getItem('desktop-pending-chat') || 'null');
    return value && /^[A-Za-z0-9_-]{1,100}$/.test(value.requestId)
      && (value.personaId === '' || /^p_[a-f0-9]{8}$/.test(value.personaId)) ? value : null;
  } catch { return null; }
})();
const activePersonaName = () => state.personas.find((item) => item.id === state.personaId)?.name
  || (state.personaId ? '当前角色' : state.defaultPersonaName || '默认会话');
const { validateAttachmentCandidate } = window.whaleAttachmentPolicy;
const { inlineVideoMime } = window.whaleVideoPreviewPolicy;
const canPreviewVideo = (attachment) => Boolean(inlineVideoMime(attachment))
  && Number(attachment?.size) <= 20 * 1024 * 1024;
let speechPending = false;
let activeSpeech = null;
let composerResize = null;
const $ = (id) => document.getElementById(id);
// 主线外壳初始化：index.html 为日用 DSH 通道默认给输入框/发送按钮带了 disabled，主线模式下恢复可用与原 8000 字符上限。
if ($('chat-input')) { $('chat-input').disabled = false; $('chat-input').maxLength = 8000; }
if ($('send-button')) $('send-button').disabled = false;
state.sidebarOrder = window.whaleSidebarOrder?.install({ document, storage: localStorage });
const computerElement = window.whaleComputerWorkspace.mountComputerWorkspace(document);
const computerConversation = window.whaleComputerWorkspace.installConversation({ document });
state.screenMode = 'observe';
state.computerSeq = 0;
const computerPreviewUI = window.whaleComputerPreviewUI.installComputerPreviewUI({ api: window.whaleApp, element: $ });
const ownedDraftUI = window.whaleOwnedDraftUI.installOwnedDraftUI({ api: window.whaleApp, element: $,
  busy: () => state.busy || state.uploading || state.computerRunning || state.computerBusy || computerTaskUI.active });
const computerTaskUI = window.whaleComputerTaskUI.installComputerTaskUI({
  currentStatus: () => state.computerStatus,
  api: window.whaleApp, element: computerElement, initialMode: 'operate', clearOnSubmit: true, busy: () => ownedDraftUI.active || state.busy || state.uploading || state.computerRunning || state.computerBusy,
  limits: () => ({ maxSteps: Number($('computer-max-steps').value), maxDurationSeconds: Number($('computer-max-seconds').value) }),
  hasContext: () => false, status: setComputerAssistStatus, toast: showToast,
  submitted: task => {
    computerPublicPlanUI.clear();
    computerConversation.begin(task);
    $('computer-task-events').replaceChildren();
    $('computer-events-summary').textContent = '进展与工具记录（公开说明）';
    $('computer-events-details').open = false;
    $('computer-public-plan').open = false;
  },
  modeChanged: mode => {
    setScreenMode(['open-text', 'observe-text', 'observe-web'].includes(mode) ? 'local-text' : mode === 'operate' ? 'operate' : 'observe');
    if (mode !== 'chat') { setPage('computer'); $('chat-screen-panel').open = true; }
  },
});
window.whaleComputerClarificationUI.installComputerClarificationUI({
  api: window.whaleApp, element: $, toast: showToast, reveal: () => setPage('computer'),
  requiresForeground: () => !/(?:后台受控|独立受控)浏览器/.test($('computer-task-title').textContent),
});
const computerPublicPlanUI = window.whaleComputerPublicPlanUI.installPublicPlanUI({ api: window.whaleApp, element: $, document,
  retainSearch: answer => computerConversation.retainSearch(answer) });
window.whaleComputerActionReviewUI.installComputerActionReviewUI({
  api: window.whaleApp, element: $, toast: showToast,
});
function setScreenMode(mode) {
  state.screenMode = ['operate', 'local-text'].includes(mode) ? mode : 'observe';
  $('chat-screen-mount').dataset.mode = state.screenMode;
  $('computer-assist-card').hidden = state.screenMode !== 'operate';
  $('computer-advanced').hidden = state.screenMode !== 'operate';
  document.querySelectorAll('[data-screen-mode]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.screenMode === state.screenMode));
  });
}
// Keep capture/preview in the chat flow while retaining the separate, confirmation-gated UIA inspector.
for (const id of ['screen-controls', 'screen-preview-panel']) {
  const element = id === 'screen-controls' ? document.querySelector('.screen-controls') : $(id);
  if (element) $('chat-screen-mount').append(element);
}
const messageImageObserver = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      messageImageObserver.unobserve(entry.target);
      loadMessageImage(entry.target, entry.target.dataset.mediaId);
    }
  }, { root: $('message-list'), rootMargin: '180px 0px' })
  : null;

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.hidden = true; }, 3200);
}

const backgroundTaskStatusLabels = {
  queued: '排队中', running: '运行中', cancelling: '正在请求停止',
  completed: '已有结果', failed: '失败', cancelled: '已取消', interrupted: '中断待核对', unknown: '结果未知',
};

function renderBackgroundTasks(tasks, available, reason, scope) {
  state.backgroundTasks = Array.isArray(tasks) ? tasks : [];
  state.backgroundAvailable = Boolean(available);
  state.backgroundScope = String(scope || '');
  const task = state.backgroundTasks[0];
  const active = Boolean(task && ['queued', 'running', 'cancelling'].includes(task.status));
  const button = $('background-task-submit');
  button.disabled = !state.backgroundAvailable || active;
  button.title = state.backgroundAvailable ? '' : String(reason || 'DSH 后台任务不可用');
  $('background-task-hint').title = `DSH 工作目录：${state.backgroundScope || '未配置'}`;
  $('background-task-hint').textContent = active
    ? `已有任务${task.status === 'running' ? '运行中' : '处理中'}；可先停止，暂不并行。`
    : state.backgroundAvailable
      ? '仅发送文字；执行范围在提交时核对'
      : `后台暂不可用：${String(reason || '请检查 DSH 状态')}`;

  const card = $('background-task-card');
  if (!task) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  const statusLabel = backgroundTaskStatusLabels[task.status] || '状态未知';
  $('background-task-title').textContent = `DSH 共用任务 · ${statusLabel}`;
  const progress = task.progress || {};
  const elapsed = Math.max(0, Number(progress.elapsed) || 0);
  const timeLabel = elapsed >= 60 ? `${Math.floor(elapsed / 60)} 分 ${elapsed % 60} 秒` : `${elapsed} 秒`;
  const progressText = task.status === 'running'
    ? `已运行 ${timeLabel}${progress.tool_count ? ` · 已执行 ${progress.tool_count} 步` : ''}${progress.tool ? ` · 最近工具 ${progress.tool}` : ''}`
    : (task.error || (task.status === 'completed' ? '任务已完成。' : ''));
  $('background-task-progress').textContent = progressText;
  $('background-task-scope').textContent = `目录范围：${task.scope || state.backgroundScope || '未记录'}`;
  $('background-task-content').textContent = [
    `任务：\n${task.prompt || ''}`,
    '来源：'+(task.origin==='qq_private'?'本人QQ私聊':task.origin==='desktop_readonly'?'桌面原批准检查':task.origin==='desktop'?'桌面':'旧未归属'),
    task.result ? `结果：\n${task.result}` : '',
    task.result_truncated?'（此处超过原存储上限；完整结果请核对原DSH会话）':'',
    task.error && task.status !== 'running' ? `说明：\n${task.error}` : '',
    progress.text ? `最近进度：\n${progress.text}` : '',
  ].filter(Boolean).join('\n\n');
  const cancel = $('cancel-background-task');
  cancel.hidden = !active || task.cancel_owner==='original_approval';
  cancel.disabled = task.status === 'cancelling' && task.cancel_acknowledged === true;
  if (task.status === 'cancelling' && task.cancel_acknowledged !== true) cancel.textContent = '重试停止';
  else if (task.status === 'cancelling') cancel.textContent = '正在等待确认…';
  else cancel.textContent = '停止任务';

  const previous = state.backgroundStatuses.get(task.id);
  if (previous && ['queued', 'running', 'cancelling'].includes(previous)
      && ['completed', 'failed', 'cancelled', 'interrupted', 'unknown'].includes(task.status)) {
    const message = task.status === 'completed' ? 'DSH 后台任务已结束，请查看任务卡结果。'
      : task.status === 'cancelled' ? '后台任务已取消。'
        : task.status === 'interrupted' ? '后台任务中断，请在 DSH 中核对是否仍在运行。'
          : '后台任务失败：' + (task.error || '请检查 DSH 状态。');
    showToast(message);
  }
  state.backgroundStatuses.set(task.id, task.status);
}

async function refreshBackgroundTasks(force = false) {
  if (state.backgroundRefreshing) return;
  state.backgroundRefreshing = true;
  try {
    const result = await window.whaleApp.backgroundTaskStatus(force);
    if (!result?.ok) {
      renderBackgroundTasks(state.backgroundTasks, false, result?.error || '无法读取 DSH 状态', state.backgroundScope);
      return;
    }
    renderBackgroundTasks(result.tasks, result.available, result.reason, result.scope);
  } catch {
    renderBackgroundTasks(state.backgroundTasks, false, '无法读取 DSH 状态', state.backgroundScope);
  } finally {
    state.backgroundRefreshing = false;
  }
}

let pendingBackgroundPrompt = '';
async function openBackgroundTaskConfirmation() {
  if (state.busy || state.uploading) return;
  const prompt = $('computer-work-input').value.trim();
  if (!prompt) {
    showToast('先在操控电脑工作区写清楚要交给 DSH 处理的任务。');
    return;
  }
  const status = await window.whaleApp.backgroundTaskStatus(true);
  if (!status?.ok || !status.available) {
    renderBackgroundTasks(status?.tasks, false, status?.reason || status?.error || 'DSH 不可用', status?.scope);
    showToast(status?.reason || status?.error || 'DSH 后台任务当前不可用。');
    return;
  }
  if ((status.tasks || []).some((task) => ['queued', 'running', 'cancelling'].includes(task.status))) {
    renderBackgroundTasks(status.tasks, true, status.reason, status.scope);
    showToast('已有一个后台任务在处理；请等待或先停止它。');
    return;
  }
  pendingBackgroundPrompt = prompt;
  $('background-task-confirm-scope').textContent = status.scope || 'DSH 未配置工作目录';
  $('background-task-confirm-prompt').textContent = prompt;
  $('background-task-scope-check').checked = false;
  $('background-task-confirm').disabled = true;
  $('background-task-dialog').showModal();
}

async function submitBackgroundTask() {
  const confirmButton = $('background-task-confirm');
  if (!pendingBackgroundPrompt || !$('background-task-scope-check').checked) return;
  confirmButton.disabled = true;
  confirmButton.textContent = '提交中…';
  try {
    const result = await window.whaleApp.submitBackgroundTask({
      prompt: pendingBackgroundPrompt, confirmed: true, scopeAcknowledged: true,
    });
    if (!result?.ok) {
      showToast(result?.error || '后台任务提交失败。');
      await refreshBackgroundTasks(true);
      return;
    }
    $('background-task-dialog').close();
    const task = result.task;
    if (task) {
      const tasks = [task, ...state.backgroundTasks.filter((item) => item.id !== task.id)];
      renderBackgroundTasks(tasks, true, '在线', task.scope);
      state.backgroundStatuses.set(task.id, task.status);
    }
    if ($('computer-work-input').value.trim() === pendingBackgroundPrompt) $('computer-work-input').value = '';
    pendingBackgroundPrompt = '';
    showToast('后台任务已提交；可在操控电脑工作区查看进度。');
    void refreshBackgroundTasks();
  } catch {
    showToast('后台任务请求失败；请刷新 DSH 状态后重试。');
  } finally {
    confirmButton.textContent = '确认提交';
    confirmButton.disabled = !$('background-task-scope-check').checked;
  }
}

function setPage(name) {
  window.whaleChatDelivery?.flushAll();
  if (!pages.has(name)) return;
  const previousPage = state.page;
  if (previousPage === 'computer' && name !== 'computer') {
    discardScreenCapture();
    clearComputerPreview();
  }
  if (previousPage === 'screen' && name !== 'screen') {
    state.uiaSnapshotId = '';
    clearUiaTextEntry();
    window.whaleApp.discardWindowSnapshot().catch(() => {});
  }
  state.page = name;
  if (name !== 'chat') {
    window.whaleLifeTerrarium?.exitTownMode?.();
    flushBurstIfLeaving();
  }
  state.chatBurst?.touch();
  document.querySelectorAll('.page').forEach((page) => page.classList.toggle('active', page.id === `page-${name}`));
  document.querySelectorAll('.nav-item[data-page]').forEach((button) => button.classList.toggle('active', button.dataset.page === name));
  $('page-title').textContent = name === 'chat'
    ? state.personaId ? `和${activePersonaName()}聊聊` : `默认会话${state.defaultPersonaName ? ' · ' + state.defaultPersonaName : ''}`
    : titles[name];
  if (name === 'console') loadConsole();
  else if (previousPage === 'console' || state.consoleLoaded) scheduleConsoleUnload(15000);
  if (name === 'qq') {
    void refreshPreferences();
    void refreshNapcatStatus();
    window.whaleQqConsole?.onEnter?.({ baseUrl: state.baseUrl, ready: state.backendReady, theme: state.preferences?.theme || 'deepsea' });
  } else if (previousPage === 'qq') {
    window.whaleQqConsole?.onLeave?.();
  }
  if (name === 'settings') {
    refreshPreferences();
    void loadSystemMonitorStatus();
    void loadWebSearchSettings();
  }
  if (name === 'screen') refreshInspectableWindows();
  if (name === 'memory') {
    void window.whaleMemoryPanel?.load();
    void loadCompanionMemoryOverview();
  }
  if (name === 'pet') {
    void loadCompanionProactiveStatus();
  }
  if (name === 'surf') {
    void window.whaleSurf?.onEnterPage?.({ personaId: state.personaId, personaName: activePersonaName() });
  }
  if (name === 'chat') $('chat-input').focus({ preventScroll: true });
  if (name === 'computer') $('computer-work-input').focus({ preventScroll: true });
  if (name === 'chat' && state.relationshipNeedsRefresh && !state.busy && !state.relationBusy) {
    state.relationshipNeedsRefresh = false;
    void loadHistory();
  }
}

window.whaleChatAttachSurfCard = (card) => {
  setPage('chat');
  setSurfShare(card);
};

function setScreenStatus(message, isError = false) {
  const status = $('screen-status');
  status.textContent = String(message || '');
  status.classList.toggle('error', Boolean(isError));
}

function setComputerAssistStatus(status, message = '', payload = {}) {
  if (payload.seq && payload.seq < state.computerSeq) return;
  if (payload.seq) state.computerSeq = payload.seq;
  const phaseByStatus = {
    resolving: 'working', launching: 'working', activating: 'working',
    authorizing: 'waiting', needs_permission: 'waiting', needs_answer: 'waiting', needs_review: 'waiting', running: 'working', stopping: 'waiting', paused: 'waiting', pause_requested: 'waiting', resume_pending: 'waiting', expired: 'error', uncertain: 'error',
    scan_required: 'waiting',
    completed: 'success', business_verified: 'success', search_results: 'neutral', cancelled: 'neutral', open_requested: 'neutral', partial: 'neutral', needs_user: 'neutral', stopped: 'error', failed: 'error', blocked: 'error',
  };
  const labels = {
    resolving: '正在本机准备目标与首帧…', launching: '正在启动已批准应用…', activating: '正在恢复并激活目标…',
    idle: '', authorizing: '正在等待本机授权…', needs_permission: '请选择本次任务要批准的应用。', needs_answer: '请在工作区补充选择；等待不延长任务。', needs_review: '请核对这一步；仍须原生确认，等待不延长任务。', running: '电脑协助正在运行。',
    stopping: '正在停止；已经发出的输入无法撤回。', completed: '电脑协助已结束。', open_requested: '打开请求已投递；页面是否加载尚未核实。',
    partial: '输入已投递，但整体目标未验证；请核对窗口。', needs_user: '当前任务已结束，证据不足或需要补充信息。',
    business_verified: '本次提交已核验。',
    search_results: '搜索摘要已返回，源站未打开；摘要不等于源站内容核验。', cancelled: '你已取消本次提交；没有发送，也不会自动重试。',
    stopped: '任务已停止：后续动作已阻断；已经发出的输入无法撤回，请核对目标窗口。', failed: '电脑协助失败或中断。', blocked: '安全策略拦住了这一步；已发出的输入不会撤回，请先核对目标窗口，再决定是否重新发起。',
    paused: '已暂停。点「继续」会自动把目标窗口切回前台。', pause_requested: '正在核对已发出的动作，后续动作已冻结。',
    resume_pending: '正在把目标窗口切回前台，重新观察后再继续。', expired: '任务已达到时长上限。', uncertain: '结果不确定，请手动核对目标窗口。',
    scan_required: '请用手机扫描屏幕上的二维码完成登录；登录完成后在下方选择“我已扫码登录完成”，任务会从这里继续。',
  };
  const normalized = Object.hasOwn(labels, status) ? status : 'failed';
  const changed = state.computerStatus !== normalized;
  state.computerStatus = normalized;
  computerPreviewUI.status(normalized);
  state.computerRunning = ['resolving', 'launching', 'activating', 'authorizing', 'running', 'needs_answer', 'needs_review', 'stopping', 'paused', 'pause_requested', 'resume_pending', 'scan_required'].includes(normalized);
  const box = $('computer-assist-status');
  box.hidden = normalized === 'idle';
  box.dataset.phase = phaseByStatus[normalized] || '';
  window.whaleComputerWorkspace.renderWorkspaceStatus(document, normalized);
  // 需要用户动手（扫码）或任务已停止/被拒时，把状态框做成醒目提示，避免"没反应"的观感。
  box.classList?.toggle('prominent', ['scan_required', 'stopped', 'failed', 'blocked', 'expired', 'uncertain', 'needs_user', 'resume_pending'].includes(normalized));
  $('computer-assist-status-text').textContent = message === 'point_outside_client'
    ? '本机核验发现鼠标坐标不在目标窗口客户区内，任务已停止，未重试。请核对目标窗口；需要检查映射和命中证据。'
    : String(message || labels[normalized] || '').slice(0, 500);
  if (payload.targetDisplayName) $('computer-task-title').textContent = `电脑协助 · ${payload.targetDisplayName}`;
  else if (['idle', 'authorizing', 'resolving', 'launching', 'activating'].includes(normalized)) $('computer-task-title').textContent = '电脑协助';
  $('stop-computer-assist').disabled = normalized === 'stopping';
  $('stop-computer-assist').hidden = !state.computerRunning && normalized !== 'needs_permission';
  const browserReadOnly = /(?:后台受控|独立受控)浏览器/.test($('computer-task-title').textContent);
  $('pause-computer-assist').hidden = normalized !== 'running' || browserReadOnly || $('computer-input-mode').value === 'observe-web';
  // 等待恢复（resume_pending）和已暂停一样都要用户点一次才继续：只对 paused 亮按钮，
  // 任务就会卡在那里只剩一个「立即停止」，真机上表现为「一直停在等待恢复」。
  $('resume-computer-assist').hidden = normalized !== 'paused' && normalized !== 'resume_pending';
  if (Number.isInteger(payload.maxSteps) && payload.maxSteps > 0) {
    $('computer-task-count').textContent = `${payload.step || 0}/${payload.maxSteps} 步 · ${state.computerRunning
      ? `剩余 ${payload.remainingSeconds || 0} 秒` : '本次任务已结束'}`;
  } else if (['idle', 'authorizing', 'resolving', 'launching', 'activating'].includes(normalized)) $('computer-task-count').textContent = '';
  if (Array.isArray(payload.events)) {
    const eventsList = $('computer-task-events');
    eventsList.replaceChildren(...payload.events.map((event) => {
      const item = document.createElement('li');
      const text = String(event.message || '').slice(0, 500);
      const elapsed = Number.isFinite(event.elapsedMs) ? ` · ${(Math.max(0, event.elapsedMs) / 1000).toFixed(1)} 秒` : '';
      // 模型的计划/推理（思考行）与动作行视觉分层：用户要求"能看见思考"的落点。
      if (text.startsWith('思考：')) item.classList.add('thinking-row');
      item.textContent = `${text}${elapsed}`;
      return item;
    }));
    const eventsDetails = $('computer-events-details');
    const latest = payload.events.at(-1);
    $('computer-events-summary').textContent = payload.events.length
      ? `进展与工具记录 · ${payload.events.length} 条 · ${String(latest.message || '').replace(/^思考：/, '进展：').slice(0, 70)}`
      : '进展与工具记录（公开说明）';
    if (eventsDetails && eventsDetails.open) eventsList.scrollTop = eventsList.scrollHeight;
  }
  $('start-computer-assist').disabled = state.computerRunning || state.computerBusy
    || !state.computerCaptureId || !Number.isInteger(Number($('computer-max-steps').value))
    || !Number.isInteger(Number($('computer-max-seconds').value))
    || !$('computer-task').value.trim();
  if (normalized === 'running') clearComputerPreview();
  if (changed && ['completed', 'stopped', 'expired', 'uncertain'].includes(normalized)) {
    const toastText = normalized === 'completed'
      ? '电脑协助已结束；请查看目标应用并核对结果。'
      : labels[normalized];
    if (toastText) showToast(toastText);
  }
}

function clearComputerPreview(message = '') {
  clearTimeout(state.computerCaptureTimer);
  state.computerCaptureTimer = null;
  const captureId = state.computerCaptureId;
  state.computerCaptureId = '';
  $('computer-preview-image').removeAttribute('src');
  $('computer-preview').hidden = true;
  if (captureId) void window.whaleApp.clearComputerCapture(captureId);
  if (message) $('computer-window-status').textContent = message;
  updateComputerStartEnabled();
}

function updateComputerStartEnabled() {
  const steps = Number($('computer-max-steps').value);
  const seconds = Number($('computer-max-seconds').value);
  $('start-computer-assist').disabled = state.computerRunning || state.computerBusy
    || !state.computerCaptureId || !Number.isInteger(steps) || steps < 1 || steps > 40
    || !Number.isInteger(seconds) || seconds < 1 || seconds > 600
    || !$('computer-task').value.trim();
}

async function refreshComputerWindows() {
  const select = $('computer-window');
  const previous = select.value;
  const button = $('refresh-computer-windows');
  button.disabled = true;
  $('computer-window-status').textContent = '正在检查窗口并应用隐私拦截规则…';
  try {
    const result = await window.whaleApp.computerWindows();
    if (!result?.ok) {
      select.replaceChildren(new Option('请选择应用窗口', ''));
      $('capture-computer-window').disabled = true;
      $('computer-window-status').textContent = result?.error || '无法读取目标窗口。';
      return;
    }
    select.replaceChildren(new Option('请选择应用窗口', ''));
    for (const item of result.windows || []) {
      const label = `${item.name} · ${item.displayLabel}`;
      select.add(new Option(label, item.id));
    }
    if ((result.windows || []).some((item) => item.id === previous)) select.value = previous;
    else if (previous) clearComputerPreview('目标窗口列表已变化；请重新选择并预览。');
    $('capture-computer-window').disabled = !select.value || state.computerBusy || state.computerRunning;
    $('computer-window-status').textContent = result.windows?.length
      ? `发现 ${result.windows.length} 个可选择窗口。截图仅本机预览，60 秒内有效。`
      : '没有可安全选择的窗口；请确认目标应用已打开且不在隐私拦截列表中。';
  } catch {
    $('computer-window-status').textContent = '读取目标窗口失败，请重试。';
  } finally {
    button.disabled = false;
  }
}

async function captureComputerWindow() {
  const sourceId = $('computer-window').value;
  if (!sourceId || state.computerBusy || state.computerRunning) return;
  clearComputerPreview();
  state.computerBusy = true;
  $('capture-computer-window').disabled = true;
  $('refresh-computer-windows').disabled = true;
  $('computer-window-status').textContent = '正在截取所选窗口并核对显示器、DPI 与截图比例…';
  try {
    const result = await window.whaleApp.captureComputerWindow(sourceId);
    if (!result?.ok) {
      $('computer-window-status').textContent = result?.error || '目标窗口截图失败。';
      return;
    }
    const dataUrl = String(result.previewDataUrl || '');
    if (!result.captureId || !dataUrl.startsWith('data:image/jpeg;base64,')) {
      if (result.captureId) await window.whaleApp.clearComputerCapture(result.captureId);
      $('computer-window-status').textContent = '本机截图格式无法安全预览；没有发送给模型。';
      return;
    }
    state.computerCaptureId = result.captureId;
    $('computer-preview-image').src = dataUrl;
    $('computer-preview-caption').textContent = `${result.title || '目标窗口'} · ${result.displayLabel || '所选显示器'} · 本机预览，60 秒后清除`;
    $('computer-preview').hidden = false;
    $('computer-window-status').textContent = '预览已就绪；任务开始前仍需填写上限并通过本机确认。';
    state.computerCaptureTimer = setTimeout(() => clearComputerPreview('目标窗口截图已过期，请重新截取。'), 60_000);
    updateComputerStartEnabled();
  } catch {
    $('computer-window-status').textContent = '截图失败，请刷新窗口列表后重试。';
  } finally {
    state.computerBusy = false;
    $('capture-computer-window').disabled = !$('computer-window').value || state.computerRunning;
    $('refresh-computer-windows').disabled = false;
    updateComputerStartEnabled();
  }
}

async function startComputerAssist() {
  const task = $('computer-task').value.trim();
  const maxSteps = Number($('computer-max-steps').value);
  const maxDurationSeconds = Number($('computer-max-seconds').value);
  if (!state.computerCaptureId || !task || !Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 40
      || !Number.isInteger(maxDurationSeconds) || maxDurationSeconds < 1 || maxDurationSeconds > 600) {
    showToast('先预览一个目标窗口，并填写任务、1–40 步和 1–600 秒上限。');
    return;
  }
  state.computerBusy = true;
  updateComputerStartEnabled();
  setComputerAssistStatus('authorizing', '即将显示系统本机确认；确认前不会发出电脑输入。');
  try {
    const result = await window.whaleApp.startComputerAssist({
      captureId: state.computerCaptureId, task, maxSteps, maxDurationSeconds,
    });
    if (!result?.ok && result?.cancelled) {
      setComputerAssistStatus('stopped', result.error || '没有启动电脑协助。');
    } else if (!result?.ok) {
      setComputerAssistStatus('failed', result?.error || '电脑协助没有启动。');
    } else {
      setComputerAssistStatus('completed', result.text || '电脑协助已结束。');
    }
  } catch {
    setComputerAssistStatus('failed', '电脑协助请求失败；请检查目标窗口状态。');
  } finally {
    state.computerBusy = false;
    updateComputerStartEnabled();
    await syncComputerAssistStatus();
  }
}

async function stopComputerAssist() {
  computerTaskUI.invalidateQuestions();
  // 无论界面认为有没有任务在跑，都要给出可见反馈：静默返回会让"点了停止没反应"。
  const hadLiveTask = state.computerRunning || state.computerStatus === 'needs_permission' || computerTaskUI.active;
  setComputerAssistStatus('stopping', '正在向主进程请求急停；已经发出的输入无法撤回。');
  try {
    await window.whaleApp.stopComputerAssist('toolbar');
    // 拉一次主进程的真实状态：没有活动任务时会返回终止态并清空上一轮残留显示。
    await syncComputerAssistStatus();
    if (!hadLiveTask && state.computerStatus !== 'stopped') {
      setComputerAssistStatus('stopped', '当前没有正在运行的任务；已清空上一次任务的显示。');
    }
  } catch { setComputerAssistStatus('failed', '停止请求失败；请使用系统托盘的“停止电脑协助”。'); }
}

async function syncComputerAssistStatus() {
  try {
    const result = await window.whaleApp.computerAssistStatus();
    if (result?.ok) setComputerAssistStatus(result.status, result.message, result);
  } catch { /* the main process event remains authoritative */ }
}

function setScreenAssistStatus(value) {
  const copy = {
    LOCAL_PREVIEW: ['截图已就绪；仅保存在本机，尚未发送。', 'local'],
    WAIT_SCREEN_CONSENT: ['等待本机确认；取消即可不发送。', 'waiting'],
    MODEL_TURN: ['已确认发送这一张截图；正在等待模型分析。', 'working'],
    VERIFY_CAPTURE: ['操作已尝试；正在本机重新截取同一显示器。', 'working'],
    VERIFY_PREVIEW: ['操作已尝试；新截图仅在本机预览，结果尚未验证。', 'local'],
    VERIFY_PREVIEW_UNCERTAIN: ['动作结果不确定；请先检查新截图，切勿直接重试。', 'error'],
    DONE: ['分析完成；本流程没有执行电脑操作。', 'success'],
    ABORTED: ['已取消发送；没有把截图交给模型。', 'cancelled'],
    FAILED: ['截图分析失败；本流程没有执行电脑操作。', 'error'],
  }[value];
  const card = $('screen-assist-status');
  if (!copy) {
    card.hidden = true;
    card.removeAttribute('data-phase');
    $('screen-assist-status-text').textContent = '';
    return;
  }
  $('screen-assist-status-text').textContent = copy[0];
  card.dataset.phase = copy[1];
  card.hidden = false;
}

function setUiaStatus(message, isError = false) {
  const status = $('uia-status');
  status.textContent = message;
  status.classList.toggle('error', isError);
}

function clearUiaTextEntry() {
  state.uiaTextRef = 0;
  $('uia-text-entry').hidden = true;
  $('uia-text-value').value = '';
  $('uia-text-target').textContent = '尚未选择文本框';
  $('write-uia-text').disabled = true;
}

async function refreshInspectableWindows() {
  const select = $('uia-window');
  const refreshButton = $('refresh-uia-windows');
  const previousId = select.value;
  refreshButton.disabled = true;
  $('inspect-uia-window').disabled = true;
  $('uia-results').hidden = true;
  state.uiaSnapshotId = '';
  clearUiaTextEntry();
  window.whaleApp.discardWindowSnapshot().catch(() => {});
  setUiaStatus('正在读取窗口清单并应用隐私拦截…');
  try {
    const result = await window.whaleApp.inspectableWindows();
    select.replaceChildren(new Option('请选择应用窗口', ''));
    if (!result?.ok) {
      setUiaStatus(result?.error || '无法读取窗口清单。', true);
      return;
    }
    for (const item of result.windows || []) select.add(new Option(item.name, item.id));
    if ((result.windows || []).some((item) => item.id === previousId)) select.value = previousId;
    $('inspect-uia-window').disabled = !select.value;
    setUiaStatus(result.windows?.length
      ? `找到 ${result.windows.length} 个可检查窗口。检查结果仅留在本机页面。`
      : '没有可检查的应用窗口。');
  } catch {
    select.replaceChildren(new Option('请选择应用窗口', ''));
    setUiaStatus('读取窗口清单失败，请重试。', true);
  } finally {
    refreshButton.disabled = false;
  }
}

async function inspectSelectedWindow() {
  const windowId = $('uia-window').value;
  if (!windowId || state.uiaBusy) return;
  state.uiaBusy = true;
  $('inspect-uia-window').disabled = true;
  $('refresh-uia-windows').disabled = true;
  $('uia-results').hidden = true;
  state.uiaSnapshotId = '';
  clearUiaTextEntry();
  setUiaStatus('正在本机读取控件结构；目标应用不会被操作…');
  try {
    const result = await window.whaleApp.inspectWindowControls(windowId);
    if (!result?.ok || !result.snapshot) {
      setUiaStatus(result?.error || '控件读取失败。', true);
      return;
    }
    state.uiaSnapshotId = result.snapshotId || '';
    const snapshot = result.snapshot;
    const list = $('uia-element-list');
    list.replaceChildren();
    for (const element of snapshot.elements || []) {
      const item = document.createElement('li');
      item.className = 'uia-element';
      const info = document.createElement('div');
      info.className = 'uia-element-info';
      const title = document.createElement('span');
      title.textContent = `${element.controlType || '控件'}${element.name ? ` · ${element.name}` : ' ·（未提供标签）'}`;
      const detail = document.createElement('small');
      const rect = element.rect || {};
      const position = [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
        ? `位置 ${Math.round(rect.x)}, ${Math.round(rect.y)} · ${Math.round(rect.width)}×${Math.round(rect.height)}`
        : '位置不可用';
      detail.textContent = `${element.enabled ? '可用' : '不可用'} · ${position}`;
      info.append(title, detail);
      item.append(info);
      if (element.canInvoke) {
        const action = document.createElement('button');
        action.className = 'window-button uia-element-action';
        action.type = 'button';
        action.textContent = '执行一次';
        action.addEventListener('click', () => invokeInspectedButton(element.ref, action));
        item.append(action);
      }
      if (element.canSetText) {
        const selectField = document.createElement('button');
        selectField.className = 'window-button uia-element-action';
        selectField.type = 'button';
        selectField.textContent = '选择文本框';
        selectField.addEventListener('click', () => selectUiaTextField(element.ref, element.name));
        item.append(selectField);
      }
      list.append(item);
    }
    $('uia-window-title').textContent = `${snapshot.window.process || '应用'} · ${snapshot.window.title || '所选窗口'} · ${snapshot.elements.length} 个控件`;
    $('uia-results').hidden = false;
    const buttonCount = (snapshot.elements || []).filter((element) => element.canInvoke).length;
    const fieldCount = (snapshot.elements || []).filter((element) => element.canSetText).length;
    setUiaStatus(`本机扫描完成。${buttonCount} 个导航按钮、${fieldCount} 个已标注的非敏感文本框符合受控操作条件；每次都需确认。不会上传给模型。`);
  } catch {
    setUiaStatus('控件读取失败；目标应用没有被操作。', true);
  } finally {
    state.uiaBusy = false;
    $('inspect-uia-window').disabled = !$('uia-window').value;
    $('refresh-uia-windows').disabled = false;
  }
}

function selectUiaTextField(ref, label) {
  if (!state.uiaSnapshotId || state.uiaActionBusy) return;
  state.uiaTextRef = ref;
  $('uia-text-value').value = '';
  $('uia-text-target').textContent = `将写入：${label}`;
  $('uia-text-entry').hidden = false;
  $('write-uia-text').disabled = true;
  $('uia-text-value').focus({ preventScroll: true });
}

async function invokeInspectedButton(ref, clickedButton) {
  if (!state.uiaSnapshotId || state.uiaActionBusy) return;
  state.uiaActionBusy = true;
  clickedButton.disabled = true;
  setUiaStatus('等待 Windows 本机确认；拒绝或关闭确认框都不会执行。');
  try {
    const result = await window.whaleApp.invokeWindowButton({
      snapshotId: state.uiaSnapshotId,
      windowId: $('uia-window').value,
      ref,
    });
    state.uiaSnapshotId = '';
    clearUiaTextEntry();
    $('uia-element-list').querySelectorAll('.uia-element-action').forEach((button) => { button.disabled = true; });
    if (result?.ok) {
      setUiaStatus(result.message || '按钮已触发一次。');
    } else if (result?.canceled) {
      setUiaStatus(result.error || '已取消，没有触发控件。');
    } else {
      setUiaStatus(result?.error || '操作没有完成；请重新扫描后再判断。', true);
    }
  } catch {
    state.uiaSnapshotId = '';
    clearUiaTextEntry();
    $('uia-element-list').querySelectorAll('.uia-element-action').forEach((button) => { button.disabled = true; });
    setUiaStatus('操作结果无法确认；先检查目标应用，不要直接重试。', true);
  } finally {
    state.uiaActionBusy = false;
  }
}

async function writeSelectedUiaText() {
  const text = $('uia-text-value').value;
  if (!state.uiaSnapshotId || !state.uiaTextRef || state.uiaActionBusy) return;
  if (!text.trim() || text.length > 280 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
    setUiaStatus('文字需为 1–280 个字符，且不能包含不支持的控制字符。', true);
    return;
  }
  state.uiaActionBusy = true;
  $('write-uia-text').disabled = true;
  setUiaStatus('正在打开本机确认框；拒绝或关闭都不会写入。');
  try {
    const result = await window.whaleApp.setWindowText({
      snapshotId: state.uiaSnapshotId,
      windowId: $('uia-window').value,
      ref: state.uiaTextRef,
      text,
    });
    state.uiaSnapshotId = '';
    clearUiaTextEntry();
    $('uia-element-list').querySelectorAll('.uia-element-action').forEach((button) => { button.disabled = true; });
    if (result?.ok) setUiaStatus(result.message || '文本已写入。');
    else if (result?.canceled) setUiaStatus(result.error || '已取消，没有修改目标应用。');
    else setUiaStatus(result?.error || '写入没有完成；请检查目标应用后再决定下一步。', true);
  } catch {
    state.uiaSnapshotId = '';
    clearUiaTextEntry();
    $('uia-element-list').querySelectorAll('.uia-element-action').forEach((button) => { button.disabled = true; });
    setUiaStatus('写入结果无法确认；请先检查目标字段，不要直接重试。', true);
  } finally {
    state.uiaActionBusy = false;
  }
}

function discardScreenCapture(message = '') {
  clearTimeout(state.screenCaptureTimer);
  state.screenCaptureTimer = null;
  const captureId = state.screenCaptureId;
  state.screenCaptureId = '';
  $('screen-preview').removeAttribute('src');
  $('screen-preview-panel').hidden = true;
  $('analyze-screen').disabled = true;
  $('screen-analysis-result').hidden = true;
  $('screen-analysis-text').textContent = '';
  if (!state.screenAnalyzeBusy) setScreenAssistStatus('IDLE');
  $('capture-screen').disabled = !$('screen-display').value || state.screenBusy;
  if (captureId) window.whaleApp.clearScreenCapture(captureId);
  if (message) setScreenStatus(message);
}

function clearScreenPreviewAfterSubmission() {
  clearTimeout(state.screenCaptureTimer);
  state.screenCaptureTimer = null;
  state.screenCaptureId = '';
  $('screen-preview').removeAttribute('src');
  $('screen-preview-meta').textContent = '截图已发送；本机预览副本已清除';
  $('analyze-screen').disabled = true;
  setScreenAssistStatus('MODEL_TURN');
  setScreenStatus('截图已确认并发送，正在等待模型回复…');
}

function showLocalScreenPreview(capture, { verification = false } = {}) {
  const previewDataUrl = String(capture?.previewDataUrl || '');
  if (!capture?.captureId || !previewDataUrl.startsWith('data:image/jpeg;base64,')) return false;
  clearTimeout(state.screenCaptureTimer);
  state.screenCaptureId = String(capture.captureId);
  $('screen-preview').src = previewDataUrl;
  $('screen-preview-meta').textContent = verification
    ? `${capture.displayLabel || '原目标显示器'} · 操作后本机复核预览 · 5 分钟后自动清除`
    : `${capture.displayLabel || '所选显示器'} · 本机预览 · 5 分钟后自动清除`;
  $('screen-preview-panel').hidden = false;
  $('analyze-screen').disabled = false;
  $('clear-screen-capture').disabled = false;
  if (verification) {
    $('screen-question').value = '请只根据这张操作后的新截图判断刚才的操作是否生效；证据不足时明确说无法确认，不要继续操作。';
    $('screen-allow-desktop-tools').checked = false;
  }
  state.screenCaptureTimer = setTimeout(() => {
    discardScreenCapture('截图已到期并从内存中清除。');
  }, Math.max(1, Number(capture.expiresInSeconds) || 300) * 1000);
  return true;
}

async function refreshScreenDisplays() {
  const select = $('screen-display');
  const previousId = select.value;
  const refreshButton = $('refresh-screen-displays');
  refreshButton.disabled = true;
  setScreenStatus('正在读取显示器列表…');
  try {
    const result = await window.whaleApp.screenDisplays();
    if (!result?.ok) {
      select.replaceChildren(new Option('请选择显示器', ''));
      $('capture-screen').disabled = true;
      setScreenStatus(result?.error || '无法读取显示器列表。', true);
      return;
    }
    select.replaceChildren(new Option('请选择显示器', ''));
    for (const display of result.displays || []) {
      select.add(new Option(display.label, display.id));
    }
    if ((result.displays || []).some((display) => display.id === previousId)) select.value = previousId;
    else if (previousId) discardScreenCapture('目标显示器已变化，旧截图已清除。');
    $('capture-screen').disabled = !select.value || state.screenBusy;
    setScreenStatus(result.displays?.length
      ? `检测到 ${result.displays.length} 块显示器。请明确选择一块后再截图。`
      : '当前没有可用显示器。');
  } catch {
    $('capture-screen').disabled = true;
    setScreenStatus('读取显示器列表失败，请重试。', true);
  } finally {
    refreshButton.disabled = false;
  }
}

async function captureSelectedScreen() {
  const displayId = $('screen-display').value;
  if (!displayId || state.screenBusy || state.screenAnalyzeBusy) return;
  discardScreenCapture();
  state.screenBusy = true;
  $('capture-screen').disabled = true;
  $('refresh-screen-displays').disabled = true;
  setScreenStatus('工作台会短暂隐藏，正在截取所选显示器…');
  try {
    const result = await window.whaleApp.captureScreen(displayId);
    if (!result?.ok) {
      setScreenStatus(result?.error || '截图失败，请重试。', true);
      return;
    }
    if (!showLocalScreenPreview(result)) {
      window.whaleApp.clearScreenCapture(result.captureId);
      setScreenStatus('本机截图格式无法预览；没有发送给模型。', true);
      return;
    }
    setScreenAssistStatus('LOCAL_PREVIEW');
    setScreenStatus('已完成本地截图；没有发送给模型，也没有保存到磁盘。');
    state.screenCaptureTimer = setTimeout(() => {
      discardScreenCapture('截图已到期并从内存中清除。');
    }, Math.max(1, Number(result.expiresInSeconds) || 300) * 1000);
  } catch {
    setScreenStatus('截图失败，请检查显示器状态后重试。', true);
  } finally {
    state.screenBusy = false;
    $('capture-screen').disabled = !$('screen-display').value || state.screenAnalyzeBusy;
    $('refresh-screen-displays').disabled = false;
  }
}

function updateStatus(data) {
  const ready = Boolean(data?.backendReady ?? data?.ready);
  state.backendReady = ready;
  if (!ready && !state.historyLoadedScope) {
    $('welcome').hidden = true;
    showHistoryStatus('等待本机服务就绪后读取聊天记录。');
  }
  const pill = $('bot-status');
  pill.classList.toggle('online', ready);
  pill.classList.toggle('failed', !ready);
  pill.querySelector('span').textContent = ready ? '本机服务在线' : '本机服务未就绪';
  $('settings-status').textContent = ready ? '在线' : '未就绪';
  $('settings-status').style.color = ready ? 'var(--green)' : 'var(--red)';
  if (!ready) {
    $('chat-subtitle').textContent = '本机聊天服务尚未就绪（与 QQ 登录无关）';
    $('chat-model-setup').hidden = true;
  }
  if (data?.dataDir) $('data-path').textContent = data.dataDir;
  if (data?.error && !ready) {
    $('console-offline').hidden = false;
    $('console-frame').hidden = true;
    $('console-origin').textContent = '本机服务未连接';
    window.whaleQqConsole?.onBackendState?.(false, '');
  } else if (ready) {
    $('console-offline').hidden = true;
    $('console-frame').hidden = false;
    $('console-origin').textContent = state.baseUrl;
    window.whaleQqConsole?.onBackendState?.(true, state.baseUrl, state.preferences?.theme || 'deepsea');
    if (state.page === 'console') loadConsole();
  }
  refreshNapcatStatus();
}

async function refreshModelStatus() {
  try {
    const result = await window.whaleApp.modelStatus();
    if (!result?.ok) return;
    const configured = Boolean(result.model_configured);
    $('chat-model-setup').hidden = configured;
    $('chat-subtitle').textContent = configured
      ? `桌面直连 · 无需 QQ 登录 · 当前模型 ${result.model || '已配置'}${result.chat_pipeline_revision ? ' · ' + result.chat_pipeline_revision : ''}`
      : '桌面应用尚未配置模型密钥；旧 QQ 项目的配置不会自动复制';
  } catch { /* Backend readiness is reported separately. */ }
}

function updateNapcatStatus(data) {
  globalThis.whaleQqConsole?.onNapcatStatus?.(data);
  const pill = $('qq-status');
  $('qq-live-facts').textContent = `本机服务：${state.baseUrl || '未就绪'} · NapCat：${data?.webui_available ? '可访问' : '未确认'} · QQ：${data?.qq_logged_in ? '已登录' : '未确认'} · OneBot：${data?.onebot_connected ? '已连接' : '未连接'} · 更新于 ${new Date().toLocaleTimeString()}`;
  if (data?.enabled === false) {
    stopNapcatQrPolling();
    pill.classList.toggle('online', false);
    pill.classList.toggle('failed', false);
    pill.querySelector('span').textContent = 'QQ 通道未启用';
    $('napcat-state').textContent = '仅桌面聊天';
    $('napcat-detail').textContent = '无需启动 NapCat 或登录 QQ 即可聊天。需要 QQ 机器人时，在聊天通道中启用并保存、重启本机服务；应用不会自动启动 NapCat。';
    $('show-napcat-qr').disabled = true;
    $('open-napcat-webui').disabled = true;
    $('napcat-qr-panel').hidden = true;
    $('napcat-qr').removeAttribute('src');
    $('console-qq-note').hidden = true;
    return;
  }
  const configured = Boolean(data?.configured);
  const connected = Boolean(data?.onebot_connected);
  const qqLoggedIn = Boolean(data?.qq_logged_in || connected);
  if (typeof data?.token_configured === 'boolean') {
    state.napcatTokenConfigured = data.token_configured;
  }
  pill.classList.toggle('online', connected);
  pill.classList.toggle('failed', configured && !connected && !qqLoggedIn);
  pill.querySelector('span').textContent = connected ? 'QQ 已连接'
    : (qqLoggedIn ? 'QQ 已登录 · 未连接' : (configured ? 'QQ 未连接' : 'QQ 未关联'));

  let label = 'NapCat 尚未检测';
  if (state.napcatNeedsRestart) label = '已关联，重启服务后生效';
  else if (!configured) label = '未关联 NapCat 安装目录';
  else if (configured && state.napcatTokenConfigured === false) label = 'NapCat WebUI 缺少访问令牌';
  else if (connected && data?.webui_available) label = 'NapCat 已登录 · QQ 已连入';
  else if (connected) label = 'QQ 已连入 · NapCat 状态待同步';
  else if (data?.webui_available && qqLoggedIn) label = 'NapCat 已登录 · 等待机器人连接';
  else if (data?.webui_available) label = 'NapCat 在线 · QQ 未登录';
  else if (data?.error) label = 'NapCat 暂不可用';
  $('napcat-state').textContent = label;
  const qqNote = $('console-qq-note');
  qqNote.hidden = !configured || (state.napcatTokenConfigured === true && !state.napcatNeedsRestart);
  $('console-qq-note-text').textContent = state.napcatNeedsRestart
    ? '控制台已可使用；NapCat 已关联，但需重启机器人服务后才能读取 QQ 登录状态。'
    : configured
    ? '控制台已可使用；NapCat WebUI 缺少访问令牌，暂时无法扫码。'
    : '控制台已可使用；QQ 登录是独立功能。扫码前请在设置里关联现有 NapCat 安装目录。';
  const account = data?.account || {};
  const connectionText = connected
    ? `OneBot 已连接${account.nickname ? `：${account.nickname}` : ''}${account.qq ? `（${account.qq}）` : ''}。`
    : 'OneBot 尚未连接到此桌面应用的机器人服务。';
  const detail = configured && state.napcatTokenConfigured === false
    ? 'NapCat 的 WebUI Token 尚未配置，应用不会绕过它的访问控制。请打开 NapCat 面板，在 NapCat 自身设置 WebUI Token 后点“检测状态”。'
    : state.napcatNeedsRestart
    ? '目录已安全保存；请点击“重启机器人服务”后再读取登录状态和二维码。应用不会自动重启，以免中断现有连接。'
    : `${connectionText}${data?.error ? ` ${data.error}` : ''}`;
  $('napcat-detail').textContent = detail;
  $('show-napcat-qr').disabled = !configured || state.napcatNeedsRestart || state.napcatTokenConfigured !== true;
  $('open-napcat-webui').disabled = !state.preferences?.napcatDir;
}

async function refreshNapcatStatus() {
  if (state.napcatBusy) return null;
  state.napcatBusy = true;
  $('napcat-state').textContent = '正在检测…';
  try {
    const result = await window.whaleApp.napcatStatus();
    if (result?.ok) updateNapcatStatus(result);
    else updateNapcatStatus({ configured: Boolean(state.preferences?.napcatDir), error: result?.error || '机器人服务暂不可用' });
    return result?.ok ? result : null;
  } catch {
    updateNapcatStatus({ configured: Boolean(state.preferences?.napcatDir), error: '无法读取 NapCat 状态' });
    return null;
  } finally {
    state.napcatBusy = false;
  }
}

function stopNapcatQrPolling() {
  if (state.napcatQrPollTimer) clearInterval(state.napcatQrPollTimer);
  state.napcatQrPollTimer = 0;
  state.napcatQrPollDeadline = 0;
}

function startNapcatQrPolling() {
  stopNapcatQrPolling();
  state.napcatQrPollDeadline = Date.now() + 120_000;
  state.napcatQrPollTimer = setInterval(async () => {
    if ($('napcat-qr-panel').hidden || Date.now() >= state.napcatQrPollDeadline) {
      stopNapcatQrPolling();
      return;
    }
    const result = await refreshNapcatStatus();
    if (result?.qq_logged_in || result?.onebot_connected) {
      stopNapcatQrPolling();
      $('napcat-qr-panel').hidden = true;
      $('napcat-qr').removeAttribute('src');
      showToast(result.onebot_connected
        ? 'QQ 已登录，机器人也已连接。'
        : 'QQ 已登录，但机器人尚未连接。');
    }
  }, 2500);
}

function signatureText(current) {
  if (!current || current.packaged !== true) return '源码运行 · 无签名';
  const signature = current.signature || null;
  if (signature && signature.embedded === true) return '已嵌入自签名证书 · 未导入受信任根';
  if (signature && signature.embedded === false) return '未签名（可执行文件里没有证书记录）';
  return '读不到签名信息';
}

async function refreshState() {
  try {
    const current = await window.whaleApp.state();
    window.whaleRuntimeStatusExport?.setEnabled(current.runtimeStatusExportEnabled === true);
    if (current.baseUrl) state.baseUrl = current.baseUrl;
    updateStatus(current);
    if (current.version) {
      $('app-version').textContent = `版本 ${current.version} · ${current.dailyPreview ? (current.packaged ? 'R47 · 表情协议修复' : '日常候选（源码）') : current.packaged ? '打包版' : '开发版'}`;
    }
    $('daily-preview-note').hidden = current.dailyPreview !== true;
    $('settings-service-address').textContent = current.baseUrl || '未取得服务地址';
    if (current.dailyPreview === true) document.title = current.packaged ? '鲸鱼娘 R47 · 表情协议修复' : '鲸鱼娘工作台 · 日常候选';
    $('app-signature').textContent = signatureText(current);
    if (current.backendReady) {
      const [, personasReady] = await Promise.all([refreshModelStatus(), refreshPersonas()]);
      if (personasReady) await ensureHistoryLoaded();
    }
  } catch {
    updateStatus({ backendReady: false, error: '无法读取应用状态。' });
  }
}

function renderPersonas() {
  const list = $('persona-sidebar-list');
  const defaultLabel = state.defaultPersonaName ? `默认会话 · ${state.defaultPersonaName}` : '默认会话';
  const choices = state.personas.length ? state.personas : [{ id: '', name: '开始聊天' }];
  const existing = [...list.children];
  const sameChoices = existing.length === choices.length && choices.every(item => existing.some(node =>
    node.dataset.personaId === item.id && node.lastElementChild?.textContent === item.name));
  // Keep the user's current order and active pointer capture on status refresh
  // and persona selection. Rebuilding in server order used to animate a swap
  // even when the user only clicked, or cancel a drag midway through its hold.
  if (!sameChoices) list.replaceChildren(...choices.map((item) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'persona-choice';
    button.dataset.personaId = item.id;
    button.classList.toggle('active', item.id === state.personaId);
    button.setAttribute('aria-pressed', String(item.id === state.personaId));
    const badge = document.createElement('span');
    badge.className = 'persona-choice-avatar';
    const initial = document.createElement('span');
    initial.className = 'persona-choice-initial';
    initial.textContent = (item.name || '鲸').slice(0, 1);
    badge.append(initial);
    badge.classList.toggle('whale-avatar', item.name.includes('鲸鱼娘'));
    const name = document.createElement('span');
    name.textContent = item.name;
    button.append(badge, name);
    button.addEventListener('click', () => { void selectPersona(item.id); });
    return button;
  }));
  for (const node of list.children) {
    const selected = node.dataset.personaId === state.personaId;
    node.classList.toggle('active', selected);
    node.setAttribute('aria-pressed', String(selected));
    const badge = node.querySelector('.persona-choice-avatar');
    if (badge) applyPersonaAvatarElement(badge, node.dataset.personaId || '', node.lastElementChild?.textContent || '');
  }
  state.sidebarOrder?.refresh();
  const selected = state.personas.find((item) => item.id === state.personaId);
  const headAvatar = document.querySelector('.chat-head .persona-avatar');
  if (headAvatar) {
    headAvatar.classList.toggle('custom', Boolean(selected));
    headAvatar.dataset.initial = selected?.name?.slice(0, 1) || '';
    applyPersonaAvatarElement(headAvatar, state.personaId || '', selected?.name || state.defaultPersonaName || '鲸鱼娘');
  }
  syncChatAvatarMenuUi();
  const displayName = selected?.name || (state.personaId ? '当前角色' : defaultLabel);
  $('chat-persona-name').textContent = displayName;
  if (state.page === 'chat') $('page-title').textContent = state.personaId ? `和${displayName}聊聊` : displayName;
  $('chat-input').placeholder = `发消息${state.personaId ? '给' : '到'}${displayName}…（输入 @ 直派 Agent，Enter 发送，Shift + Enter 换行）`;
}

async function refreshPersonas() {
  try {
    const result = await window.whaleApp.personas();
    if (!result?.ok) {
      if (!state.historyLoadedScope) {
        $('welcome').hidden = true;
        showHistoryStatus('角色列表未能读取，稍后自动重试。');
      }
      return false;
    }
    state.personas = (result.personas || []).filter((item) => /^p_[a-f0-9]{8}$/.test(item.id)
      && typeof item.name === 'string');
    if (!state.legacyDefaultRequested && state.personas.length && (!state.personaId || !state.personas.some(item => item.id === state.personaId))) {
      const first = state.personas.find(item => item.name === state.defaultPersonaName) || state.personas.find(item => item.name === '鲸鱼娘') || state.personas[0];
      await selectPersona(first.id);
    } else {
      renderPersonas();
    }
    return true;
  } catch {
    if (!state.historyLoadedScope) {
      $('welcome').hidden = true;
      showHistoryStatus('角色列表未能读取，稍后自动重试。');
    }
    return false;
  }
}

$('open-legacy-default').addEventListener('click', () => { state.legacyDefaultRequested = true; setPage('chat'); void selectPersona(''); });

async function selectPersona(id) {
  if (id === state.personaId) return;
  if (state.chatBurst?.state().count) return showToast('请先发送或取消待发消息，再切换角色。');
  if (state.busy || state.relationBusy || state.uploading || state.attachments.length || state.attachmentDeletions) {
    showToast('请先完成当前发送或移除待发送附件，再切换角色。');
    return;
  }
  window.WhaleCapabilities?.invalidate();
  state.personaId = id;
  window.whaleR27Daily?.setPersona(id);
  window.whaleR28Daily?.setPersona(id);
  window.whaleR29Gallery?.setPersona(id);
  window.whaleR28WorkProgress?.clear();
  window.whaleSurf?.onPersonaChanged?.(id, state.personas.find((item) => item.id === id)?.name || activePersonaName());
  window.whaleLifeTerrarium?.onPersonaChanged?.(id, state.personas.find((item) => item.id === id)?.name || activePersonaName());
  resetRecentChatAttachments();
  void window.whaleR27Daily?.refreshSettings();
  try { localStorage.setItem('desktop-persona-id', id); } catch { /* session-only fallback */ }
  clearQuote();
  $('chat-error').hidden = true;
  renderPersonas();
  await loadHistory();
}

function applyPreferences(payload) {
  if (!payload?.ok || !payload.preferences) return;
  state.preferences = payload.preferences;
  document.documentElement.dataset.theme = payload.preferences.theme || 'deepsea';
  $('ui-theme').value = payload.preferences.theme || 'deepsea';
  for(const key of ['r37Notify_reply','r37Notify_reminder','r37Notify_proactive','r37NotifyPreview'])if($(key))$(key).checked=key==='r37NotifyPreview'?payload.preferences[key]===true:payload.preferences[key]!==false;
  if ($('toggle-theme')) $('toggle-theme').textContent = payload.preferences.theme === 'light' ? '深色' : '白色';
  sendConsoleTheme();
  $('close-behavior').value = payload.preferences.closeBehavior;
  if ($('low-memory-mode')) $('low-memory-mode').checked = payload.preferences.lowMemoryMode === true;
  if ($('low-memory-mode-hint')) {
    if (payload.lowMemoryRequiresRestart) {
      $('low-memory-mode-hint').textContent = payload.preferences.lowMemoryMode
        ? '已保存开启；完全退出并重新打开应用后生效（当前仍为 GPU 加速模式）。'
        : '已保存关闭；完全退出并重新打开应用后恢复 GPU 硬件加速。';
    } else if (payload.lowMemoryActive) {
      $('low-memory-mode-hint').textContent = '当前已处于极限省内存模式（未启动 GPU 进程）；取消勾选并重启可恢复硬件加速。';
    } else {
      $('low-memory-mode-hint').textContent = '默认关闭；开启并重启应用后不启动 GPU 渲染进程，可再降约 120–160 MB 内存（像素小镇改由 CPU 软渲）';
    }
  }
  $('chat-channel-mode').value = payload.preferences.qqChannelEnabled ? 'desktop-qq' : 'desktop';
  $('computer-task-routing-enabled').checked = payload.preferences.computerTaskRoutingEnabled === true;
  $('chat-channel-note').textContent = payload.channelRequiresRestart
    ? '通道设置已保存，但尚未生效。请在本页点击“重启本机服务”；不会自动中断聊天或启动 NapCat。'
    : payload.preferences.qqChannelEnabled
    ? '桌面聊天与 QQ 均已启用，消息和记录各自独立。QQ 需要你另外打开 NapCat。'
    : '仅桌面聊天：直接调用模型，不接入 QQ、不探测 NapCat；角色和记忆继续可用。';
  $('show-pet-on-startup').checked = payload.preferences.showPetOnStartup;
  const select = $('pet-display');
  const options = [{ id: 'auto', label: '自动（副屏优先）' }, ...(payload.displays || [])];
  select.replaceChildren(...options.map((display) => {
    const option = document.createElement('option');
    option.value = String(display.id);
    option.textContent = display.label;
    return option;
  }));
  select.value = payload.preferences.petDisplayId;
  if (!select.value) select.value = 'auto';
  $('tts-auto-read').checked = payload.preferences.ttsAutoRead;
  $('tts-muted').checked = payload.preferences.ttsMuted;
  $('tts-do-not-disturb').checked = payload.preferences.ttsDoNotDisturb;
  $('tts-volume').value = String(payload.preferences.ttsVolume);
  $('tts-volume-value').value = String(payload.preferences.ttsVolume) + '%';
  $('tts-emotion').value = payload.preferences.ttsEmotion;
  $('screen-blocked-window-keywords').value = (payload.preferences.screenBlockedWindowKeywords || []).join('\n');
  $('native-write-apps').value = (payload.preferences.nativeWriteApps || []).join(', ');
  $('napcat-path').textContent = payload.preferences.napcatDir || '尚未关联安装目录';
  $('clear-napcat-dir').disabled = !payload.preferences.napcatDir;
  $('show-napcat-qr').disabled = payload.qqChannelActive !== true || !payload.preferences.napcatDir || state.napcatNeedsRestart || state.napcatTokenConfigured !== true;
  $('open-napcat-webui').disabled = payload.qqChannelActive !== true || !payload.preferences.napcatDir;
  if (payload.preferences.ttsMuted && activeSpeech) stopActiveSpeech();
}

async function refreshPreferences() {
  const hint = $('preferences-hint');
  hint.textContent = '正在读取设置…';
  try {
    const payload = await window.whaleApp.preferences();
    if (!payload?.ok) throw new Error(payload?.error || '读取失败');
    applyPreferences(payload);
    hint.textContent = '';
  } catch {
    hint.textContent = '读取设置失败，请重试。';
  }
}

async function savePreferences() {
  const button = $('save-preferences');
  const hint = $('preferences-hint');
  button.disabled = true;
  hint.textContent = '正在保存…';
  try {
    const result = await window.whaleApp.savePreferences({
      ...Object.fromEntries(['r37Notify_reply','r37Notify_reminder','r37Notify_proactive','r37NotifyPreview'].map(key=>[key,$(key)?.checked===true])),
      theme: $('ui-theme').value,
      closeBehavior: $('close-behavior').value,
      lowMemoryMode: $('low-memory-mode')?.checked === true,
      showPetOnStartup: $('show-pet-on-startup').checked,
      petDisplayId: $('pet-display').value,
      napcatDir: state.preferences?.napcatDir || '',
      qqChannelEnabled: $('chat-channel-mode').value === 'desktop-qq',
      computerTaskRoutingEnabled: $('computer-task-routing-enabled').checked,
      ttsAutoRead: $('tts-auto-read').checked,
      ttsMuted: $('tts-muted').checked,
      ttsDoNotDisturb: $('tts-do-not-disturb').checked,
      ttsVolume: $('tts-volume').value,
      ttsEmotion: $('tts-emotion').value,
      screenBlockedWindowKeywords: $('screen-blocked-window-keywords').value.split(/\r?\n/),
      nativeWriteApps: $('native-write-apps').value,
    });
    if (!result?.ok) throw new Error(result?.error || '保存失败');
    applyPreferences(result);
    const restartNotes = [];
    if (result.channelRequiresRestart) restartNotes.push('重启本机服务后通道设置生效');
    if (result.lowMemoryRequiresRestart) restartNotes.push('完全退出并重开应用后极限省内存模式生效');
    hint.textContent = restartNotes.length ? `已保存；${restartNotes.join('，')}` : '已保存';
    showToast(hint.textContent);
    await refreshNapcatStatus();
  } catch (error) {
    hint.textContent = error.message || '设置没有保存成功。';
  } finally {
    button.disabled = false;
  }
}

async function chooseNapcatDirectory() {
  const result = await window.whaleApp.chooseNapcatDir();
  if (result?.canceled) return;
  if (!result?.ok) {
    showToast(result?.error || 'NapCat 文件夹未关联');
    return;
  }
  applyPreferences(result);
  state.napcatNeedsRestart = Boolean(result.requiresRestart);
  stopNapcatQrPolling();
  $('napcat-qr-panel').hidden = true;
  showToast(state.napcatNeedsRestart ? '已关联；重启机器人服务后生效' : 'NapCat 文件夹已关联');
  await refreshNapcatStatus();
}

async function clearNapcatDirectory() {
  const result = await window.whaleApp.clearNapcatDir();
  if (!result?.ok) {
    showToast(result?.error || '取消关联失败');
    return;
  }
  applyPreferences(result);
  state.napcatNeedsRestart = Boolean(result.requiresRestart);
  stopNapcatQrPolling();
  $('napcat-qr-panel').hidden = true;
  showToast('已取消关联；不会改动 NapCat 文件');
  await refreshNapcatStatus();
}

async function showNapcatQr() {
  const button = $('show-napcat-qr');
  stopNapcatQrPolling();
  $('napcat-qr-panel').hidden = true;
  $('napcat-qr').removeAttribute('src');
  button.disabled = true;
  button.textContent = '正在获取…';
  try {
    const result = await window.whaleApp.napcatQrcode();
    if (!result?.ok || !result.data_url) throw new Error(result?.error || '二维码暂时拿不到');
    $('napcat-qr').src = result.data_url;
    $('napcat-qr-panel').hidden = false;
    startNapcatQrPolling();
  } catch (error) {
    showToast(error.message || '二维码暂时拿不到');
  } finally {
    button.textContent = '刷新登录二维码';
    button.disabled = !state.preferences?.napcatDir || state.napcatNeedsRestart || state.napcatTokenConfigured !== true;
  }
}

let consoleUnloadTimer = null;

function cancelConsoleUnload() {
  if (consoleUnloadTimer) {
    clearTimeout(consoleUnloadTimer);
    consoleUnloadTimer = null;
  }
}

function unloadConsoleFrame() {
  cancelConsoleUnload();
  if (state.page === 'console' || state.consoleDirty) return;
  const frame = $('console-frame');
  if (!frame || !state.consoleLoaded) return;
  try {
    frame.src = 'about:blank';
    delete frame.dataset.consoleOrigin;
  } catch { /* ignore */ }
  state.consoleLoaded = false;
}

function scheduleConsoleUnload(delayMs = 15000) {
  cancelConsoleUnload();
  if (!state.consoleLoaded || state.consoleDirty || state.page === 'console') return;
  consoleUnloadTimer = setTimeout(() => {
    consoleUnloadTimer = null;
    unloadConsoleFrame();
  }, delayMs);
}

function loadConsole(forceReload = false) {
  cancelConsoleUnload();
  if (forceReload && state.consoleDirty && !window.confirm('关系阶段草稿尚未保存，确认重新加载并放弃草稿吗？')) return;
  if (!state.baseUrl) return;
  const frame = $('console-frame');
  const wanted = `${state.baseUrl}/console?surface=desktop`;
  const theme = state.preferences?.theme || 'deepsea';
  if (forceReload || frame.dataset.consoleOrigin !== wanted) {
    frame.dataset.consoleOrigin = wanted;
    frame.src = forceReload
      ? `${wanted}&theme=${theme}&desktop_return=${Date.now()}`
      : `${wanted}&theme=${theme}`;
    state.consoleLoaded = true;
    state.consoleDirty = false;
  }
  $('console-origin').textContent = state.baseUrl;
}

function sendConsoleTheme() {
  if (!state.baseUrl) return;
  const theme = state.preferences?.theme || 'deepsea';
  const origin = new URL(state.baseUrl).origin;
  if (state.consoleLoaded) {
    $('console-frame').contentWindow?.postMessage({ type: 'whale-theme', theme }, origin);
  }
  window.whaleQqConsole?.syncTheme?.(theme, origin);
}

function openRelationshipManagement() {
  cancelConsoleUnload();
  if (!state.baseUrl) { showToast('后台还未就绪，请稍后重试。'); return; }
  if (state.consoleDirty && !window.confirm('阶段草稿尚未保存，确认放弃草稿并切换角色吗？')) return;
  setPage('console');
  const frame = $('console-frame');
  const params = new URLSearchParams({ surface: 'desktop', persona_id: state.personaId, theme: state.preferences?.theme || 'deepsea' });
  frame.src = `${state.baseUrl}/console?${params}#tab-f_relation`;
  frame.dataset.consoleOrigin = `${state.baseUrl}/console?surface=desktop`;
  state.consoleLoaded = true;
  state.consoleDirty = false;
}

$('open-relationship').addEventListener('click', openRelationshipManagement);
$('settings-relationship').addEventListener('click', openRelationshipManagement);
$('console-frame').addEventListener('load', sendConsoleTheme);
window.addEventListener('message', event => {
  const qqFrame = document.getElementById('qq-console-frame');
  const validSource = event.source === $('console-frame').contentWindow
    || (qqFrame && event.source === qqFrame.contentWindow);
  if (!state.baseUrl || event.origin !== new URL(state.baseUrl).origin || !validSource) return;
  if (event.data?.type === 'whale-management-dirty') state.consoleDirty = event.data.dirty === true;
  if (event.data?.type === 'whale-open-proactive') {
    setPage('settings');
    document.getElementById('proactive-settings')?.scrollIntoView({block:'start'});
    void window.whaleR27Daily?.refreshSettings();
  }
  if (event.data?.type === 'whale-management-changed') {
    state.relationshipNeedsRefresh = true;
    if (state.page === 'chat' && !state.busy && !state.relationBusy) void loadHistory();
  }
  if (event.data?.type === 'whale-personas-changed') {
    void refreshPersonas();
  }
});

function chatScope() { return `${state.personaId || ''}|${$('chat-mode').value}`; }
window.whaleMessageInteractions = window.whaleChatInteractions.install({
  api: window.whaleApp, document, currentScope: chatScope,
  busy: () => state.busy || state.relationBusy || state.uploading,
  quote: setQuote, toast: showToast, cancelQueued: row => state.chatBurst?.remove(row),
  reminder: detail=>{if(detail.personaId===state.personaId)openSharedReminders(detail.source,detail.action);},
  recall: async (messageId, scope) => {
    if (state.busy || state.relationBusy || state.uploading) return { ok: false, error: '请等待当前操作完成。' };
    const [personaId, mode] = scope.split('|');
    state.relationBusy = true; state.chatBurst?.touch();
    try {
      const result = await window.whaleApp.recallMessage({ messageId, personaId, mode });
      if (result?.ok && chatScope() === scope) {
        state.relationSources = (state.relationSources || []).filter(row => row.message_id !== messageId);
        if (state.quote?.messageId === messageId) clearQuote();
        clearChatRequest();
        window.whaleR28Daily?.recall(messageId, personaId);
      }
      return result;
    } catch { return { ok: false, error: '撤回结果未确认，请刷新聊天核对；不会自动重试。' }; }
    finally { state.relationBusy = false; state.chatBurst?.touch(); }
  },
  edit: (text, scope, origin) => {
    const restored = window.whaleChatInteractions.restoreComposer({
      input: $('chat-input'), text, document, scope, currentScope: chatScope, origin,
      blocked: () => state.page !== 'chat' || state.busy || state.relationBusy || state.uploading,
      changed: value => state.chatBurst?.input(value, false),
    });
    if (!restored) showToast('当前输入框不可编辑，请等待操作结束后重试。');
  },
});

function formatTime(timestamp, details = false) {
  const unknown = { label: '时间未知', full: '时间未知', iso: '' };
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return details ? unknown : unknown.label;
  const value = new Date(timestamp * 1000), now = new Date();
  if (!Number.isFinite(value.getTime()) || value.getFullYear() < 1 || value.getFullYear() > 9999) return details ? unknown : unknown.label;
  const pad = part => String(part).padStart(2, '0');
  const day = value.getFullYear() + '-' + pad(value.getMonth() + 1) + '-' + pad(value.getDate());
  const clock = pad(value.getHours()) + ':' + pad(value.getMinutes());
  const sameDay = value.getFullYear() === now.getFullYear() && value.getMonth() === now.getMonth() && value.getDate() === now.getDate();
  const result = { label: sameDay ? clock : day + ' ' + clock, full: day + ' ' + clock, iso: value.toISOString() };
  return details ? result : result.label;
}

function appendMessage(role, text, timestamp = null, messageId = '', quote = null, attachments = [], options = {}) {
  const messageList = $('message-list');
  const followAppend = options.scroll !== false
    && window.whaleChatScroll.shouldFollowChatAppend(messageList);
  const welcome = $('welcome');
  if (welcome) welcome.hidden = true;
  const row = options.replaceRow || document.createElement('article');
  const typingOriginRect = role === 'assistant' && options.animate
    ? (options.fromRect || (options.replaceRow
      ? window.whaleChatDelivery?.measureRect?.(options.replaceRow.querySelector?.('.typing-bubble'))
      : null))
    : null;
  if (options.replaceRow) {
    row.replaceChildren(); row.removeAttribute('aria-busy'); row.removeAttribute('aria-label');
  }
  if (role === 'assistant' && window.whaleChatPresentation.memoryNotice(options.memoryNotice)) {
    window.whaleChatPresentation.renderMemoryNotice(document, row, text, options.memoryNotice, formatTime(timestamp, true));
    const lookup = window.whaleChatPresentation.renderWebLookup(document, options.webLookup);
    if (lookup) row.append(lookup);
    const protocol=window.whaleChatPresentation.renderReplyProtocol(document,options.replyProtocol);
    if(protocol){row.style.flexDirection='column';row.style.alignItems='stretch';row.append(protocol);}
    if (messageId) row.dataset.messageId = messageId;
    messageList.append(row);
    if (followAppend) messageList.scrollTop = messageList.scrollHeight;
    return row;
  }
  row.className = `message ${role === 'user' ? 'user' : 'assistant'}`;
  if (messageId) row.dataset.messageId = messageId;
  if(role==='assistant' && /^r_[a-f0-9]{24}$/.test(options.reminder?.source||'') && options.reminder.personaId===state.personaId){
    row.dataset.reminderSource=options.reminder.source;row.dataset.reminderPersona=options.reminder.personaId;
  }
  const avatar = document.createElement('div');
  avatar.className = 'message-avatar';
  avatar.textContent = role === 'user' ? '你' : activePersonaName().slice(0, 1);
  const wrap = document.createElement('div');
  wrap.className = 'bubble-wrap';
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  if (quote?.content) {
    const quoted = document.createElement('div');
    quoted.className = 'quoted-message';
    const quotedBy = document.createElement('strong');
    quotedBy.textContent = quote.role === 'assistant' ? activePersonaName() : '你';
    const quotedText = document.createElement('span');
    quotedText.textContent = String(quote.content);
    quoted.append(quotedBy, quotedText);
    bubble.append(quoted);
  }
  const effectiveReplyParts = role === 'assistant'
    ? ((typeof isChatBubbleSplitEnabled !== 'function' || isChatBubbleSplitEnabled()) ? options.replyParts : null)
    : options.userParts;
  const bubbles = window.whaleChatPresentation.renderText(document, bubble, text,
    effectiveReplyParts, role === 'user', undefined, attachments,
    role === 'assistant' ? { richMarkdown: true } : undefined);
  const groups = role === 'user' && window.whaleChatPresentation.userGroups(text, options.userParts, attachments);
  const imageNodes = [];
  for (const [index, group] of (groups || [{ attachments }]).entries()) {
    const attachments = group.attachments, targetBubble = bubbles[index];
  if (attachments.length) {
    const imageAttachments = attachments.filter((item) => item.kind === 'image' || item.data_url || item.media_id);
    if (imageAttachments.length) {
      const images = document.createElement('div');
      images.className = 'message-images';
      for (const attachment of imageAttachments.slice(0, 4)) {
        const imageWrap = document.createElement('div');
        imageWrap.className = 'message-image-wrap';
        const image = document.createElement('img');
        image.className = 'message-image';
        image.alt = attachment.animated || attachment.type === 'image/gif'
          ? '聊天动图附件' : '聊天图片附件';
        image.loading = 'lazy';
        image.tabIndex = 0;
        image.title = '点击查看大图';
        const previewImage = () => {
          if (!image.src || image.classList.contains('image-unavailable')) return;
          openImagePreview(image.src, attachment.name || image.alt || '图片预览');
        };
        image.addEventListener('click', previewImage);
        image.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            previewImage();
          }
        });
        imageNodes.push(image);
        if (attachment.data_url) image.src = attachment.data_url;
        else if (attachment.media_id) queueMessageImage(image, attachment.media_id);
        else imageWrap.textContent = '图片暂不可用';
        imageWrap.append(image);
        images.append(imageWrap);
      }
      targetBubble.insertBefore(images, targetBubble.querySelector('.bubble-text'));
    }
    const fileAttachments = attachments.filter((item) => item.attachment_id);
    if (fileAttachments.length) {
      const files = document.createElement('div');
      files.className = 'message-file-list';
      for (const attachment of fileAttachments.slice(0, 4)) {
        const card = document.createElement('div');
        card.className = 'message-file-card';
        const icon = document.createElement('span');
        icon.className = 'message-file-icon';
        icon.textContent = attachment.kind === 'video' ? '▶' : '文';
        const details = document.createElement('span');
        details.className = 'message-file-details';
        const name = document.createElement('strong');
        name.textContent = String(attachment.name || (attachment.kind === 'video' ? '视频附件' : '文件附件'));
        const meta = document.createElement('small');
        meta.textContent = attachment.missing ? '附件已过期'
          : `${formatBytes(attachment.size)}${attachment.kind === 'video' && !canPreviewVideo(attachment) ? ' · 需下载播放' : ''}`;
        details.append(name, meta);
        card.append(icon, details);
        if (!attachment.missing && attachment.attachment_id) {
          if (canPreviewVideo(attachment)) {
            const preview = document.createElement('button');
            preview.type = 'button';
            preview.className = 'message-file-download message-video-play';
            preview.textContent = '播放';
            preview.setAttribute('aria-label', `播放视频 ${name.textContent}`);
            preview.addEventListener('click', () => openVideoPreview(preview, attachment));
            card.append(preview);
          }
          const download = document.createElement('button');
          download.type = 'button';
          download.className = 'message-file-download';
          download.textContent = '下载';
          download.setAttribute('aria-label', `下载附件 ${name.textContent}`);
          download.addEventListener('click', () => downloadMessageAttachment(download, attachment));
          card.append(download);
        }
        if (!attachment.name && attachment.attachment_id) loadMessageAttachment(card, attachment.attachment_id);
        files.append(card);
      }
      targetBubble.insertBefore(files, targetBubble.querySelector('.bubble-text'));
    }
  }
  }
  bubbles.slice(1).forEach(part => part.setAttribute?.('data-avatar', role === 'user' ? '你' : activePersonaName().slice(0, 1)));
  const time = document.createElement('time');
  time.className = 'message-time';
  window.whaleChatPresentation.renderTime(time, formatTime(timestamp, true));
  const actions = document.createElement('div');
  actions.className = 'message-actions';
  const quoteButton = document.createElement('button');
  quoteButton.type = 'button';
  quoteButton.className = 'quote-button';
  quoteButton.textContent = '引用';
  quoteButton.disabled = !messageId;
  quoteButton.addEventListener('click', () => setQuote({ messageId: row.dataset.messageId || '', role, content: String(text || '') }));
  if (time.textContent) actions.append(time);
  actions.append(quoteButton);
  if (role !== 'user' && String(text || '').trim()) {
    const speechButton = document.createElement('button');
    speechButton.type = 'button';
    speechButton.className = 'speech-button';
    speechButton.textContent = '朗读';
    speechButton.title = '使用控制台配置的 TTS 音色；仅点击后生成，不会自动播放';
    speechButton.setAttribute('aria-label', '朗读这条回复');
    speechButton.addEventListener('click', () => speakMessage(
      speechButton, String(text || ''), { emotion: options.emotion || '' },
    ));
    actions.append(speechButton);
  }
  let surfCardEl = null;
  if (options.surfCard && typeof options.surfCard === 'object' && options.surfCard.title) {
    const cardInfo = options.surfCard;
    const sCard = document.createElement('div');
    sCard.className = 'chat-mini-share-card';
    sCard.setAttribute('role', 'button');
    sCard.tabIndex = 0;
    sCard.title = '点击在右侧查看热点详情与评论区';
    const openDetail = () => void window.whaleSurf?.openDetail?.(cardInfo.item_id || '', cardInfo);
    sCard.addEventListener('click', openDetail);
    sCard.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(); }
    });

    const topTitle = document.createElement('div');
    topTitle.className = 'chat-mini-share-title';
    topTitle.textContent = cardInfo.title || '';

    const mid = document.createElement('div');
    mid.className = 'chat-mini-share-mid';
    const desc = document.createElement('div');
    desc.className = 'chat-mini-share-desc';
    desc.textContent = cardInfo.summary || cardInfo.comment || '点击右侧查看正文与网友热评';
    const thumb = document.createElement('div');
    thumb.className = 'chat-mini-share-thumb surf-card-thumb';
    thumb.dataset.tone = cardInfo.source_tone || 'teal';
    thumb.textContent = cardInfo.source_badge || '热';
    mid.append(desc, thumb);

    const foot = document.createElement('div');
    foot.className = 'chat-mini-share-foot';
    const footLeft = document.createElement('div');
    footLeft.className = 'chat-mini-share-foot-left';
    const sBadge = document.createElement('span');
    sBadge.className = 'surf-source-badge';
    sBadge.textContent = cardInfo.source_badge || '热';
    const sSrc = document.createElement('span');
    sSrc.textContent = cardInfo.source_name || '冲浪播报';
    footLeft.append(sBadge, sSrc);
    if (cardInfo.match_label) {
      const mTag = document.createElement('span');
      mTag.className = 'chat-mini-share-tag';
      mTag.textContent = cardInfo.match_label;
      footLeft.append(mTag);
    }
    foot.append(footLeft);
    if (cardInfo.url) {
      const origBtn = document.createElement('button');
      origBtn.type = 'button';
      origBtn.className = 'chat-mini-share-orig';
      origBtn.textContent = '原帖 ↗';
      origBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void window.whaleApp.openExternal?.(cardInfo.url);
      });
      foot.append(origBtn);
    }
    sCard.append(topTitle, mid, foot);
    surfCardEl = sCard;
  }
  const showUserText = !(surfCardEl
    && role === 'user'
    && (!String(text || '').trim() || /^（分享热点：《.*》）$/.test(String(text || '').trim()))
    && !quote?.content && !attachments.length);
  if (role === 'user') {
    if (surfCardEl) wrap.append(surfCardEl);
    if (showUserText) wrap.append(...bubbles);
  } else {
    wrap.append(...bubbles);
    if (surfCardEl) wrap.append(surfCardEl);
  }
  let peekTagEl = null;
  if (options.screenPeek) {
    const peekTag = document.createElement('div');
    peekTag.className = 'chat-screen-peek-tag';
    peekTag.textContent = `👁️ 刚才瞄了一眼：${String(options.screenPeek).slice(0, 48)}`;
    wrap.append(peekTag);
    peekTagEl = peekTag;
  }
  wrap.append(actions);
  if (role === 'assistant') {
    const lookup = window.whaleChatPresentation.renderWebLookup(document, options.webLookup);
    if (lookup) wrap.append(lookup);
    const protocol=window.whaleChatPresentation.renderReplyProtocol(document,options.replyProtocol);
    if(protocol)wrap.append(protocol);
    if (options.systemAlert && typeof options.systemAlert === 'object') {
      const alertInfo = options.systemAlert;
      const bar = document.createElement('div');
      bar.className = 'system-alert-actions';
      if (alertInfo.suggested_agent_prompt) {
        const inspectBtn = document.createElement('button');
        inspectBtn.type = 'button';
        inspectBtn.className = 'system-alert-chip is-primary';
        inspectBtn.textContent = '让 Agent 帮我排查';
        inspectBtn.addEventListener('click', () => {
          window.whaleAgentDrawer?.openWithPrompt?.(alertInfo.suggested_agent_prompt);
        });
        bar.append(inspectBtn);
      }
      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'system-alert-chip';
      muteBtn.textContent = '忽略 2 小时';
      muteBtn.addEventListener('click', async () => {
        const res = await window.whaleApp.saveSystemMonitorSettings?.({ mute_minutes: 120 });
        showToast?.(res?.ok ? '已暂停电脑异常提醒 2 小时。' : (res?.error || '操作失败'));
      });
      bar.append(muteBtn);
      if (alertInfo.top_process) {
        const wlBtn = document.createElement('button');
        wlBtn.type = 'button';
        wlBtn.className = 'system-alert-chip';
        wlBtn.textContent = `忽略 ${alertInfo.top_process}`;
        wlBtn.addEventListener('click', async () => {
          const res = await window.whaleApp.saveSystemMonitorSettings?.({ add_whitelist: alertInfo.top_process });
          showToast?.(res?.ok ? `已将「${alertInfo.top_process}」加入忽略名单。` : (res?.error || '操作失败'));
        });
        bar.append(wlBtn);
      }
      wrap.append(bar);
    }
  }
  row.append(avatar, wrap);
  messageList.append(row);
  if (role === 'user' && options.animate && !options.replaceRow) {
    row.classList.add('message-user-entering');
    bubbles.forEach((item) => item.classList?.add('bubble-user-arriving'));
    if (surfCardEl) surfCardEl.classList?.add('bubble-user-arriving');
    actions.classList?.add('actions-arriving');
  }
  const textDelivery = role === 'assistant' && options.animate && window.whaleChatDelivery
    ? window.whaleChatDelivery.present(row, bubbles, actions, {
      list: messageList,
      current: options.current,
      fromRect: typingOriginRect,
      alreadyShownCount: options.alreadyShownCount || 0,
      initialDelayMs: options.initialDelayMs || 0,
    }) : null;
  if (role === 'assistant' && textDelivery && bubbles.length > 1) {
    if (surfCardEl) {
      surfCardEl.hidden = true;
      void textDelivery.finished.then((shown) => {
        if (shown && row.isConnected) {
          surfCardEl.hidden = false;
          surfCardEl.classList.add('bubble-arriving');
        }
      });
    }
    if (peekTagEl) {
      peekTagEl.hidden = true;
      void textDelivery.finished.then((shown) => {
        if (shown && row.isConnected) peekTagEl.hidden = false;
      });
    }
  }
  if (role === 'assistant' && options.stickerId) {
    const sticker = document.createElement('div'); sticker.className = 'r28-message-sticker'; wrap.append(sticker);
    const stickerPersona = state.personaId, stickerScope = historyScope();
    void Promise.resolve(textDelivery?.finished ?? true).then(presented => presented && window.whaleR28Daily?.renderSticker(sticker, { asset_id: options.stickerId,
      personaId: stickerPersona, messageId, current: () => stickerPersona === state.personaId
        && stickerScope === historyScope() && row.isConnected && row.dataset.messageId === messageId
        && !row.classList.contains('recalled-message') }));
  }
  if (role === 'assistant' && ['not_selected','selection_unavailable','invalid_selection'].includes(options.stickerNotice)) {
    const notice=document.createElement('small');notice.className='r33-sticker-status';
    notice.textContent=options.stickerNotice==='not_selected'?'本条没有有效选图，未实际发送表情。':'本条表情未能选定，文字回复已保留。';notice.hidden=Boolean(textDelivery);wrap.append(notice);
    if(textDelivery)void textDelivery.finished.then(shown=>{if(shown&&row.isConnected)notice.hidden=false;});
  }
  if (followAppend) messageList.scrollTop = messageList.scrollHeight;
  window.whaleMessageInteractions?.bind(row, { role, text: String(text || ''), parts: effectiveReplyParts, attachments });
  row._messageImages = imageNodes;
  return row;
}

let petExpressionContextId = crypto.randomUUID();
let petExpressionRequestId = null;
let speechGeneration = 0;
const currentPetSource = () => ({ contextId: petExpressionContextId, requestId: petExpressionRequestId });
const samePetSource = source => source?.contextId === petExpressionContextId
  && source.requestId === petExpressionRequestId;
function petActivity(activity, emotion, hold = false, source = currentPetSource()) {
  // Presentation is optional. An unavailable pet must never reject a chat/TTS path.
  return Promise.resolve(window.whaleApp.setPetActivity(activity, emotion, hold, source)).catch(() => false);
}
function publishReplyExpression(result, source) {
  if (!samePetSource(source)) return;
  if (result.expression_state && window.whaleApp.setPetExpressionState) {
    void window.whaleApp.setPetExpressionState(source, result.expression_state).catch(() => {});
  } else void petActivity('speaking', result.emotion || 'neutral', false, source);
}
window.whaleApp.onPetPresentationRevoked?.(() => {
  stopActiveSpeech(); petExpressionRequestId = null;
});
window.addEventListener('beforeunload', () => stopActiveSpeech(), { once: true });

function stopActiveSpeech() {
  speechGeneration++;
  if (!activeSpeech) return;
  activeSpeech.audio.pause();
  activeSpeech.audio.currentTime = 0;
  activeSpeech.stopLipSync?.();
  URL.revokeObjectURL(activeSpeech.url);
  activeSpeech.button.disabled = false;
  activeSpeech.button.textContent = '朗读';
  activeSpeech.button.setAttribute('aria-label', '朗读这条回复');
  activeSpeech = null;
  void petActivity('idle');
}

async function speakMessage(button, text, { automatic = false, mode = $('chat-mode').value, emotion = '', source = currentPetSource() } = {}) {
  if (!samePetSource(source)) return;
  if (activeSpeech?.button === button) {
    stopActiveSpeech();
    return;
  }
  if (state.preferences?.ttsMuted) {
    if (!automatic) showToast('语音已静音；可在设置中关闭静音。');
    return;
  }
  if (speechPending) return;
  if (activeSpeech) stopActiveSpeech();
  const speechToken = ++speechGeneration;
  speechPending = true;
  const personaId = state.personaId;
  button.disabled = true;
  button.textContent = '合成中…';
  try {
    const result = await window.whaleApp.speak({
      text,
      emotion: state.preferences?.ttsEmotion === 'auto' && emotion
        ? emotion : (state.preferences?.ttsEmotion || 'auto'),
      mode,
      personaId,
    });
    if (speechToken !== speechGeneration || !samePetSource(source) || personaId !== state.personaId) {
      button.disabled = false; button.textContent = '朗读';
      return;
    }
    if (!result?.ok || !result.base64 || !['audio/mpeg', 'audio/wav'].includes(result.mime)) {
      throw new Error(result?.error || '语音没有生成');
    }
    const raw = atob(result.base64);
    const bytes = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
    const url = URL.createObjectURL(new Blob([bytes], { type: result.mime }));
    const audio = new Audio(url);
    audio.volume = Math.max(0, Math.min(100, Number(state.preferences?.ttsVolume ?? 70))) / 100;
    activeSpeech = { audio, url, button };
    button.disabled = false;
    button.textContent = '停止';
    button.setAttribute('aria-label', '停止朗读');
    const cleanup = () => {
      if (activeSpeech?.audio !== audio) return;
      activeSpeech.stopLipSync?.();
      URL.revokeObjectURL(url);
      button.textContent = '朗读';
      button.setAttribute('aria-label', '朗读这条回复');
      activeSpeech = null;
      void petActivity('idle', undefined, false, source);
    };
    audio.addEventListener('ended', cleanup, { once: true });
    audio.addEventListener('error', cleanup, { once: true });
    void petActivity('speaking', result.emotion || 'neutral', true, source);
    const stopLipSync = startLipSync(audio);
    activeSpeech.stopLipSync = stopLipSync;
    await audio.play();
  } catch (error) {
    if (speechToken !== speechGeneration || !samePetSource(source)) {
      button.disabled = false; button.textContent = '朗读';
      return;
    }
    if (activeSpeech?.button === button) stopActiveSpeech();
    if (!automatic) showToast(error?.message || '语音播放失败，请检查 TTS 配置');
    button.disabled = false;
    button.textContent = '朗读';
  } finally {
    // Only one synthesis request may be in flight, even after role cancellation.
    speechPending = false;
  }
}

function startLipSync(audio) {
  const AudioContextType = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextType) return () => { void window.whaleApp.setPetMouthLevel(0); };
  let context;
  let source;
  let analyser;
  let frame = 0;
  let stopped = false;
  let lastSentAt = 0;
  try {
    context = new AudioContextType();
    analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source = context.createMediaElementSource(audio);
    source.connect(analyser);
    analyser.connect(context.destination);
    const samples = new Uint8Array(analyser.fftSize);
    const sample = (now) => {
      if (stopped) return;
      analyser.getByteTimeDomainData(samples);
      let energy = 0;
      for (const value of samples) {
        const centered = (value - 128) / 128;
        energy += centered * centered;
      }
      const rms = Math.sqrt(energy / samples.length);
      const level = Math.max(0, Math.min(1, (rms - 0.012) * 9));
      if (now - lastSentAt >= 45) {
        lastSentAt = now;
        void window.whaleApp.setPetMouthLevel(level);
      }
      frame = requestAnimationFrame(sample);
    };
    if (context.state === 'suspended') void context.resume();
    frame = requestAnimationFrame(sample);
  } catch {
    void context?.close?.();
    return () => { void window.whaleApp.setPetMouthLevel(0); };
  }
  return () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    void window.whaleApp.setPetMouthLevel(0);
    try { source?.disconnect(); analyser?.disconnect(); } catch { /* already disconnected */ }
    void context?.close?.();
  };
}

async function loadMessageImage(image, mediaId) {
  if (!mediaId) return;
  const result = await window.whaleApp.media(mediaId);
  if (result?.ok && result.data_url) image.src = result.data_url;
  else {
    image.alt = result?.error || '图片已过期或无法读取';
    image.classList.add('image-unavailable');
  }
}

async function loadMessageAttachment(card, attachmentId) {
  const result = await window.whaleApp.attachmentMeta(attachmentId);
  const name = card.querySelector('strong');
  const meta = card.querySelector('small');
  if (!result?.ok || !result.attachment) {
    if (name) name.textContent = '附件已过期';
    if (meta) meta.textContent = result?.error || '无法读取附件';
    return;
  }
  const attachment = result.attachment;
  if (name) name.textContent = attachment.name || '文件附件';
  if (meta) meta.textContent = `${formatBytes(attachment.size)}${attachment.kind === 'video' && !canPreviewVideo(attachment) ? ' · 需下载播放' : ''}`;
  card.querySelector('.message-file-icon').textContent = attachment.kind === 'video' ? '▶' : '文';
}

async function downloadMessageAttachment(button, attachment) {
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = '保存中…';
  try {
    const result = await window.whaleApp.downloadAttachment({
      attachmentId: attachment.attachment_id,
      name: attachment.name || (attachment.kind === 'video' ? '视频附件' : '文件附件'),
    });
    if (result?.ok) showToast(`已保存：${result.name}`);
    else if (!result?.cancelled) showToast(result?.error || '附件下载失败，请重试。');
  } catch {
    showToast('附件下载失败，请重试。');
  } finally {
    button.disabled = false;
    button.textContent = '下载';
  }
}

function openImagePreview(src, title = '图片预览') {
  const cleanSrc = String(src || '').trim();
  const dialog = $('image-preview-dialog');
  const preview = $('chat-image-preview');
  const heading = $('image-preview-title');
  if (!cleanSrc || !dialog || !preview) return;
  preview.src = cleanSrc;
  preview.alt = title || '聊天图片大图预览';
  if (heading) heading.textContent = String(title || '图片预览');
  if (!dialog.open) dialog.showModal();
}

function closeImagePreview() {
  const dialog = $('image-preview-dialog');
  const preview = $('chat-image-preview');
  if (dialog?.open) dialog.close();
  if (preview) {
    preview.removeAttribute('src');
    preview.alt = '聊天图片大图预览';
  }
}

let activeVideoObjectUrl = '';
async function openVideoPreview(button, attachment) {
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = '读取中…';
  try {
    const result = await window.whaleApp.previewVideo(attachment.attachment_id);
    if (!result?.ok || !result.bytes || result.mime !== inlineVideoMime(attachment)) {
      showToast(result?.error || '视频预览失败，请下载后打开。');
      return;
    }
    closeVideoPreview();
    const video = $('chat-video-player');
    const dialog = $('video-preview-dialog');
    const mime = inlineVideoMime(attachment);
    const blob = new Blob([result.bytes], { type: mime });
    activeVideoObjectUrl = URL.createObjectURL(blob);
    video.onerror = () => {
      $('video-preview-hint').textContent = '当前视频编码无法在应用内播放；可以关闭此窗口后下载，用本机播放器打开。';
    };
    video.src = activeVideoObjectUrl;
    $('video-preview-title').textContent = attachment.name || '视频预览';
    $('video-preview-hint').textContent = '视频只在本机临时内存中预览；关闭窗口后临时数据会释放。';
    dialog.showModal();
  } catch {
    closeVideoPreview();
    const dialog = $('video-preview-dialog');
    if (dialog.open) dialog.close();
    showToast('视频预览失败，请检查服务状态，或下载后打开。');
  } finally {
    button.disabled = false;
    button.textContent = '播放';
  }
}

function closeVideoPreview() {
  const video = $('chat-video-player');
  if (video) {
    video.onerror = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  if (activeVideoObjectUrl) URL.revokeObjectURL(activeVideoObjectUrl);
  activeVideoObjectUrl = '';
}

function formatBytes(value) {
  const size = Number(value || 0);
  if (!Number.isFinite(size) || size <= 0) return '附件';
  return size < 1024 * 1024 ? `${Math.ceil(size / 1024)} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function setAttachmentBusy(busy) {
  state.uploading = Boolean(busy);
  $('attach-any').disabled = state.uploading;
  $('image-input').disabled = state.uploading;
  $('file-input').disabled = state.uploading;
  $('send-button').disabled = state.uploading || state.attachmentDeletions > 0;
  $('cancel-attachment-upload').disabled = !state.activeUploadId
    || state.cancelRequestedUploadId === state.activeUploadId;
}

function setAttachmentTransfer(label, loaded = 0, total = 0) {
  const box = $('attachment-transfer');
  box.hidden = !label;
  if (!label) return;
  $('attachment-transfer-label').textContent = label;
  const progress = $('attachment-transfer-progress');
  progress.value = total > 0 ? Math.min(100, Math.round(loaded / total * 100)) : 0;
  progress.removeAttribute('aria-valuetext');
  progress.setAttribute('aria-label', total > 0
    ? `上传进度 ${progress.value}%` : '正在准备附件');
}

function createUploadId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else bytes.forEach((_value, index) => { bytes[index] = Math.floor(Math.random() * 256); });
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function handleAttachmentProgress(progress) {
  if (!progress || progress.uploadId !== state.activeUploadId) return;
  const loaded = Number(progress.loaded) || 0;
  const total = Number(progress.total) || 0;
  const percent = total > 0 ? Math.min(100, Math.round(loaded / total * 100)) : 0;
  setAttachmentTransfer(`正在上传 ${state.activeUploadName || '附件'} · ${percent}%`, loaded, total);
}

function queueMessageImage(image, mediaId) {
  image.dataset.mediaId = mediaId;
  if (messageImageObserver) messageImageObserver.observe(image);
  else loadMessageImage(image, mediaId);
}

function renderAttachmentList() {
  state.chatBurst?.touch();
  const list = $('attachment-list');
  list.replaceChildren();
  list.hidden = state.attachments.length === 0;
  state.attachments.forEach((attachment) => {
    const item = document.createElement('div');
    item.className = `attachment-preview${attachment.kind === 'image' ? '' : ' attachment-file-preview'}`;
    if (attachment.kind === 'image') {
      const image = document.createElement('img');
      image.src = attachment.data_url;
      image.alt = '';
      item.append(image);
    } else {
      const icon = document.createElement('b');
      icon.className = 'attachment-file-icon';
      icon.textContent = attachment.kind === 'video' ? '▶' : '文';
      item.append(icon);
    }
    const name = document.createElement('span');
    name.textContent = attachment.name || '文件';
    if (attachment.status && attachment.status !== 'uploaded') {
      const status = document.createElement('small');
      status.className = `attachment-upload-state${attachment.status === 'failed' || attachment.status === 'cancelled' ? ' is-error' : ''}`;
      status.textContent = attachment.status === 'failed' ? '上传失败' :
        attachment.status === 'cancelled' ? '已取消' : attachment.status === 'queued' ? '等待上传' : '准备中';
      item.append(status);
      if (attachment.status === 'failed' || attachment.status === 'cancelled') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'attachment-retry';
        retry.textContent = '重试';
        retry.addEventListener('click', () => retryAttachmentUpload(attachment));
        item.append(retry);
      }
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `移除附件 ${attachment.name}`);
    remove.addEventListener('click', async () => {
      if (state.uploading) return;
      state.attachmentDeletions += 1;
      const deletion = window.whaleAttachmentState.removeAttachmentWithRollback(
        state.attachments, state.attachments.indexOf(attachment),
        (attachmentId) => window.whaleApp.deleteAttachment(attachmentId),
      );
      renderAttachmentList();
      setAttachmentBusy(state.uploading);
      const result = await deletion;
      state.attachmentDeletions = Math.max(0, state.attachmentDeletions - 1);
      renderAttachmentList();
      setAttachmentBusy(state.uploading);
      if (!result.ok) showToast(`${result.error || '本地附件删除失败。'} 附件已恢复到列表；它会在保留期结束后自动清理。`);
    });
    item.append(name, remove);
    list.append(item);
  });
}

async function queueGalleryImage(payload, context) {
  const personaId = state.personaId, historyGeneration = state.historyGeneration;
  const current = () => context?.personaId === personaId && state.personaId === personaId
    && state.historyGeneration === historyGeneration && typeof context?.current === 'function' && context.current();
  if (!current() || state.uploading || state.relationBusy || state.attachmentDeletions) return false;
  window.WhaleDesktopStickerView.source(payload, context.assetId);
  const suffix = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' }[payload.mime];
  if (!suffix) return false;
  const bytes = Uint8Array.from(atob(payload.base64), value => value.charCodeAt(0));
  const file = new File([bytes], '图库图片' + suffix, { type: payload.mime });
  const added = await addImages([file], { current });
  if (!current()) {
    for (const item of added) { const index = state.attachments.indexOf(item); if (index >= 0) state.attachments.splice(index, 1); }
    renderAttachmentList(); return false;
  }
  return added.some(item => state.attachments.includes(item));
}
function openOriginalGalleryManager() {
  cancelConsoleUnload();
  if (!state.baseUrl) { showToast('后台还未就绪，请稍后重试。'); return; }
  if (state.consoleDirty && !window.confirm('阶段草稿尚未保存，确认放弃草稿并打开原图库管理吗？')) return;
  setPage('console');
  const frame = $('console-frame');
  const theme = state.preferences?.theme || 'deepsea';
  frame.src = `${state.baseUrl}/console?surface=desktop&theme=${theme}#tab-gallery`;
  frame.dataset.consoleOrigin = `${state.baseUrl}/console?surface=desktop`;
  state.consoleLoaded = true;
  state.consoleDirty = false;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

async function addImages(fileList, { current = () => true } = {}) {
  const added = [];
  const acceptedTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
  let skipped = 0;
  let lastError = '';
  if (state.uploading || !current()) return added;
  setAttachmentBusy(true);
  try {
    for (const file of Array.from(fileList || [])) {
      if (!current()) break;
      const candidate = {
        kind: 'image', name: String(file.name || '图片').slice(0, 80), size: file.size,
      };
      const limitError = validateAttachmentCandidate(state.attachments, candidate);
      if (!acceptedTypes.has(file.type) || limitError) {
        skipped += 1;
        lastError = limitError || '仅支持 PNG、JPEG、WebP 或 GIF 图片。';
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        if (!current()) break;
        const changedLimit = validateAttachmentCandidate(state.attachments, candidate);
        if (changedLimit) { skipped++; lastError = changedLimit; continue; }
        const item = {
          name: candidate.name,
          type: file.type,
          kind: 'image',
          size: file.size,
          data_url: dataUrl,
          localPath: resolveLocalFilePath(file),
        };
        state.attachments.push(item); added.push(item);
      } catch {
        skipped += 1;
      }
    }
  } finally {
    setAttachmentBusy(false);
  }
  renderAttachmentList();
  if (skipped) showToast(`部分图片未添加：${lastError || '请检查图片格式和大小限制。'}`);
  return added;
}

async function addDroppedFiles(fileList) {
  if (state.dropAdding || state.uploading || state.relationBusy) return showToast('请先完成当前附件操作。');
  const files = Array.from(fileList || []);
  const seen = new Set(); state.dropAdding = true; state.dropCancelled = false;
  try { for (const file of files) {
    const key = `${file.name}\0${file.size}\0${file.lastModified}`;
    if (seen.has(key) || state.attachments.some(item => item._dropKey === key)) { showToast('重复文件未添加。'); continue; }
    seen.add(key);
    const before = state.attachments.length;
    if (window.whaleAttachmentPolicy.isVideoAttachment(file)) await chooseAndUploadVideo(file);
    else if (String(file.type).startsWith('image/')) await addImages([file]);
    else await addFiles([file]);
    if (state.attachments.length > before) state.attachments[state.attachments.length - 1]._dropKey = key;
    if (state.dropCancelled) break;
  } } finally { state.dropAdding = false; }
}

async function addFiles(fileList) {
  const supportedExtensions = new Set([
    '.txt', '.md', '.csv', '.tsv', '.json', '.jsonl', '.yaml', '.yml', '.log', '.xml', '.html', '.htm',
    '.docx', '.pptx', '.xlsx', '.pdf',
  ]);
  if (state.uploading) return;
  const files = Array.from(fileList || []);
  let skipped = 0;
  let lastError = '';
  setAttachmentBusy(true);
  try {
    for (const file of files) {
      const name = String(file.name || 'attachment.txt');
      const extension = name.includes('.') ? `.${name.split('.').pop().toLowerCase()}` : '';
      const candidate = {
        kind: window.whaleAttachmentPolicy.isVideoAttachment({ name }) ? 'video' : 'document',
        name: name.slice(0, 100), size: file.size,
      };
      const limitError = validateAttachmentCandidate(state.attachments, candidate);
      if (!supportedExtensions.has(extension) || limitError) {
        lastError = limitError || '暂不支持此文件格式。';
        skipped += 1;
        continue;
      }
      const item = {
        name: name.slice(0, 100), type: file.type || 'application/octet-stream',
        kind: candidate.kind,
        size: file.size, file, status: 'queued',
        localPath: resolveLocalFilePath(file),
      };
      state.attachments.push(item);
      renderAttachmentList();
      const result = await uploadStagedAttachment(item, false);
      if (!result?.ok) {
        lastError = result?.error || `${name} 上传失败`;
        skipped += 1;
      }
      if (result?.cancelled) break;
    }
  } finally {
    $('composer-hint').textContent = '图片≤20 MB/张；其他≤40 MB；视频≤1 GB';
    setAttachmentBusy(false);
    if (!state.activeUploadId) setAttachmentTransfer('');
    renderAttachmentList();
  }
  if (skipped) showToast(lastError ? `部分附件未添加：${lastError}` : '部分附件未添加：请检查文件格式和大小限制。');
}

async function chooseAndUploadVideo(file = null) {
  if (state.uploading) return;
  const uploadId = createUploadId();
  state.activeUploadId = uploadId;
  state.activeUploadName = '视频';
  state.uploadPhase = 'sending';
  state.cancelRequestedUploadId = '';
  setAttachmentBusy(true);
  setAttachmentTransfer('正在选择视频…');
  try {
    const payload = { uploadId, existing: state.attachments.map(item => ({ kind: item.kind, size: item.size })) };
    const result = file ? await window.whaleApp.uploadDroppedVideo(file, payload) : await window.whaleApp.chooseUploadVideo(payload);
    if (result?.canceled) return;
    if (!result?.ok || !result.attachment) {
      showToast(result?.error || '视频上传失败。');
      return;
    }
    const localPath = file ? resolveLocalFilePath(file) : '';
    state.attachments.push({ ...result.attachment, status: 'uploaded', ...(localPath ? { localPath } : {}) });
    renderAttachmentList();
  } catch {
    showToast('视频上传失败，请检查服务状态和磁盘空间。');
  } finally {
    state.activeUploadId = '';
    state.activeUploadName = '';
    state.uploadPhase = '';
    state.cancelRequestedUploadId = '';
    setAttachmentTransfer('');
    setAttachmentBusy(false);
  }
}

async function uploadStagedAttachment(item, manageBusy = true) {
  if (!item?.file || state.activeUploadId) return { ok: false, error: '上传任务正在进行。' };
  if (manageBusy) setAttachmentBusy(true);
  const uploadId = createUploadId();
  state.activeUploadId = uploadId;
  state.activeUploadName = item.name;
  state.uploadPhase = 'reading';
  state.cancelRequestedUploadId = '';
  $('cancel-attachment-upload').disabled = false;
  item.status = 'queued';
  setAttachmentTransfer(`正在读取 ${item.name}…`);
  renderAttachmentList();
  let result;
  try {
    const bytes = new Uint8Array(await item.file.arrayBuffer());
    if (state.cancelRequestedUploadId === uploadId) {
      result = { ok: false, cancelled: true, error: '上传已取消，可点击重试。' };
    } else {
      state.uploadPhase = 'sending';
      setAttachmentTransfer(`正在上传 ${item.name} · 0%`, 0, bytes.length);
      result = await window.whaleApp.uploadAttachment({
        uploadId, name: item.name, contentType: item.type, bytes,
      });
    }
    if (result?.ok && result.attachment) {
      Object.assign(item, result.attachment, { status: 'uploaded', file: null });
    } else {
      item.status = result?.cancelled ? 'cancelled' : 'failed';
      item.uploadError = result?.error || '上传失败';
    }
  } catch {
    item.status = state.cancelRequestedUploadId === uploadId ? 'cancelled' : 'failed';
    item.uploadError = item.status === 'cancelled' ? '上传已取消，可点击重试。' : '上传失败，可重试。';
    result = { ok: false, cancelled: item.status === 'cancelled', error: item.uploadError };
  } finally {
    state.activeUploadId = '';
    state.activeUploadName = '';
    state.uploadPhase = '';
    state.cancelRequestedUploadId = '';
    if (manageBusy) setAttachmentBusy(false);
    setAttachmentTransfer('');
    renderAttachmentList();
  }
  return result || { ok: false, error: '上传没有完成。' };
}

async function retryAttachmentUpload(item) {
  if (state.busy || state.uploading || !item?.file) return;
  const result = await uploadStagedAttachment(item);
  if (!result?.ok && !result?.cancelled) showToast(result?.error || '上传失败，可再次重试。');
}

async function cancelCurrentAttachmentUpload() {
  if (state.dropAdding) state.dropCancelled = true;
  const uploadId = state.activeUploadId;
  if (!uploadId || state.cancelRequestedUploadId === uploadId) return;
  state.cancelRequestedUploadId = uploadId;
  $('cancel-attachment-upload').disabled = true;
  $('attachment-transfer-label').textContent = '正在取消上传…';
  if (state.uploadPhase === 'sending') {
    try { await window.whaleApp.cancelAttachmentUpload(uploadId); } catch { /* result handler retains retry copy */ }
  }
  if (state.cancelRequestedUploadId !== uploadId) {
    $('cancel-attachment-upload').disabled = !state.activeUploadId;
  }
}

function insertAtCaret(textarea, text) {
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  textarea.setRangeText(text, start, end, 'end');
}

function setQuote(message) {
  if (state.chatBurst?.state().count || state.burstSending) return showToast('请先发送或取消待发消息，再引用。');
  if (!message?.messageId) return;
  state.quote = message;
  $('quote-composer-text').textContent = `${message.role === 'assistant' ? activePersonaName() : '你'}：${message.content}`;
  $('quote-composer').hidden = false;
  $('chat-input').focus({ preventScroll: true });
}

function clearQuote() {
  state.quote = null;
  $('quote-composer').hidden = true;
  $('quote-composer-text').textContent = '';
}

function setSurfShare(card) {
  if (!card || !card.title) return;
  state.surfShare = {
    item_id: String(card.item_id || card.id || ''),
    title: String(card.title || ''),
    summary: String(card.summary || ''),
    source_name: String(card.source_name || ''),
    source_badge: String(card.source_badge || '热'),
    source_tone: String(card.source_tone || 'teal'),
    match_label: String(card.match_label || ''),
    url: String(card.url || ''),
  };
  if ($('surf-share-badge')) $('surf-share-badge').textContent = state.surfShare.source_badge || '热';
  if ($('surf-share-title')) $('surf-share-title').textContent = state.surfShare.title;
  if ($('surf-share-source')) $('surf-share-source').textContent = `${state.surfShare.source_name || '冲浪播报'} · 附带在输入框，可直接补充你的想法或直接发送`;
  if ($('surf-share-bar')) $('surf-share-bar').hidden = false;
  $('chat-input')?.focus({ preventScroll: true });
}

function clearSurfShare() {
  state.surfShare = null;
  if ($('surf-share-bar')) $('surf-share-bar').hidden = true;
  if ($('surf-share-title')) $('surf-share-title').textContent = '';
  if ($('surf-share-source')) $('surf-share-source').textContent = '';
}

function renderRelationship(value) {
  state.relationship = value || null;
  if (value && !state.personaId) state.defaultPersonaName = value.persona_name || '鲸鱼娘';
  $('chat-relationship').hidden = !value;
  renderPersonas();
  if (!value) return;
  const active = value.enabled === true;
  const bond = value.bond_profile && typeof value.bond_profile === 'object' ? value.bond_profile : null;
  $('chat-relationship-summary').textContent = active
    ? (bond?.bond_tier ? `关系养成 · 羁绊：${bond.bond_tier}` : `关系养成 · ${value.has_record ? value.level : '初始关系'}`)
    : '关系养成 · 当前暂停';
  $('chat-relationship-values').textContent =
    `底层参考：好感 ${value.affection} · 信任 ${value.trust} · 心情 ${value.mood} · 激动 ${value.arousal} · 通用档位：${value.has_record ? value.level : '初始关系'}`;
  const bondEl = $('chat-relationship-bond');
  if (bondEl) {
    if (bond) {
      bondEl.hidden = false;
      const items = [
        { text: `熟络 ${bond.familiarity ?? 0}` },
        { text: `默契 ${bond.rapport ?? 0}` },
        { text: `共同经历 ${bond.shared_weight ?? 0}` },
      ];
      if ((bond.repaired_count || 0) > 0) items.push({ text: `和好修复 ${bond.repaired_count} 次` });
      if ((bond.friction || 0) >= 15) {
        items.push({ text: `情绪余波 ${bond.friction}/100${bond.friction_note ? ' · ' + bond.friction_note : ''}`, friction: true });
      }
      bondEl.replaceChildren(...items.map(item => {
        const chip = document.createElement('span');
        chip.className = 'bond-dim-chip' + (item.friction ? ' is-friction' : '');
        chip.textContent = item.text;
        return chip;
      }));
    } else {
      bondEl.hidden = true;
      bondEl.replaceChildren();
    }
  }
  const msEl = $('chat-relationship-milestones');
  if (msEl) {
    const ms = Array.isArray(bond?.milestones) ? bond.milestones : [];
    const unlocks = Array.isArray(bond?.unlocked_details) ? bond.unlocked_details : [];
    if (ms.length || unlocks.length) {
      msEl.hidden = false;
      const nodes = [];
      for (const m of ms.slice(0, 6)) {
        const chip = document.createElement('span');
        chip.className = 'bond-milestone-chip';
        chip.title = m.summary || m.label || '';
        const label = document.createElement('span');
        label.textContent = `${m.label ? m.label + ' · ' : ''}${m.title || ''}`;
        chip.appendChild(label);
        if (m.id && window.whaleApp?.deleteRelationMilestone) {
          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'bond-milestone-del';
          del.title = '移除误记的里程碑';
          del.textContent = '×';
          del.addEventListener('click', async () => {
            if (state.busy || state.relationBusy) return;
            const roleId = state.personaId || value.persona_id || '';
            const res = await window.whaleApp.deleteRelationMilestone(roleId, m.id, $('chat-mode')?.value || 'hybrid');
            if (res?.ok && res.relationship) renderRelationship(res.relationship);
            else showToast(res?.error || '移除里程碑失败');
          });
          chip.appendChild(del);
        }
        nodes.push(chip);
      }
      for (const u of unlocks.slice(-3)) {
        const chip = document.createElement('span');
        chip.className = 'bond-dim-chip';
        chip.textContent = `默契：${u}`;
        nodes.push(chip);
      }
      msEl.replaceChildren(...nodes);
    } else {
      msEl.hidden = true;
      msEl.replaceChildren();
    }
  }
  let note = '仅属于当前桌面会话；不与 QQ 的关系数值合并。';
  if (!state.personaId) note += ' 默认会话沿用首次聊天绑定的角色，与左侧同名独立角色会话的私有记忆和历史分开；明确共享的记忆除外。';
  if (value.mode === 'work') note += ' 工作模式不注入或更新关系。';
  else if (!value.tracking_enabled) note += ' 已关闭本会话养成，原数据保留。';
  else if (!active) note += ' 总开关、角色模式或数据归属限制了养成。';
  else if (!value.injected) note += ' 当前只记录关系，不影响说话。';
  if (value.migration === 'ambiguous' || value.migration === 'conflict') {
    note += ' 旧记录归属有冲突，未自动合并，请检查控制台关系记录。';
  }
  if (value.stage_profile_enabled) {
    note += ` 阶段卡：${value.stage_label}（${value.stage_selection === 'auto' ? '自动成长' : '手动固定，不改关系数值'}）。`;
    if (value.stage_selection === 'auto') note += ` ${value.stage_reason || ''} ${value.stage_pending ? '正在观察：' + value.stage_count + '/' + value.stage_turns + ' 次；还需有效证据。' : ''}`;
  }
  if (value.trust_note) note += ` ${value.trust_note}`;
  if (value.event_log_full) note += ' 事件日志已满，自动成长暂停，未删除原证据。';
  $('chat-relationship-note').textContent = note;
  $('chat-relation-enabled').checked = value.tracking_enabled === true;
  $('chat-relation-enabled').disabled = Boolean(state.busy || state.relationBusy);
  const shared=value.shared_settings;
  if(shared?.configured && ['work','companion','hybrid'].includes(shared.desktop_mode)){
    $('chat-mode').value=shared.desktop_mode;
    $('chat-mode').disabled=true;
    $('chat-mode').title='双方共同模式，请在角色与模型 → 关系养成修改';
    $('chat-relationship-note').textContent+=' 模式和养成开关已共用，既有数值保留。';
  }else{$('chat-mode').disabled=Boolean(state.busy);$('chat-mode').title='';}
  $('recover-chat-reply').hidden = !state.pendingChat || state.pendingChat.personaId !== state.personaId;
}

function rememberChatRequest(payload, fresh = false) {
  const previous = state.retryChatPayload;
  const same = !fresh && previous && ['text', 'personaId', 'mode', 'quoteId'].every(key => previous[key] === payload[key])
    && JSON.stringify(previous.userParts) === JSON.stringify(payload.userParts)
    && JSON.stringify(previous.attachmentIds) === JSON.stringify(payload.attachmentIds)
    && previous.attachments.length === payload.attachments.length
    && previous.attachments.every((item, index) => item.data_url === payload.attachments[index].data_url);
  payload.requestId = same ? previous.requestId
    : globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  state.retryChatPayload = payload;
  state.pendingChat = { personaId: payload.personaId, requestId: payload.requestId };
  // No message text or image bytes in sessionStorage; only the recovery handle.
  try { sessionStorage.setItem('desktop-pending-chat', JSON.stringify(state.pendingChat)); } catch { /* in-memory recovery remains */ }
  return payload;
}

function clearChatRequest() {
  state.pendingChat = null;
  state.retryChatPayload = null;
  try { sessionStorage.removeItem('desktop-pending-chat'); } catch { /* optional storage */ }
  $('recover-chat-reply').hidden = true;
}

async function recoverChatReply() {
  const pending = state.pendingChat;
  if (state.busy || state.relationBusy || !pending || pending.personaId !== state.personaId) return;
  state.relationBusy = true;
  $('recover-chat-reply').disabled = true;
  $('chat-mode').disabled = Boolean((true) || state.relationship?.shared_settings?.configured);
  try {
    const status = await window.whaleApp.chatRequestStatus(pending.personaId, pending.requestId);
    if (status?.status === 'completed') {
      if (!status.result.history_warning) clearChatRequest();
      await loadHistory();
      if (status.result.history_warning && !Array.from($('message-list').querySelectorAll('.message'))
        .some(node => node.dataset.messageId === status.result.message_id)) {
        appendMessage('assistant', status.result.text, status.result.created_at, status.result.message_id,
          null, [], { emotion: status.result.emotion || '', replyParts: status.result.reply_parts, memoryNotice: status.result.memory_notice, webLookup: status.result.web_lookup, stickerId: status.result.sticker_id, replyProtocol: status.result.reply_protocol });
        renderRelationship(status.result.relationship);
      }
      if (status.result.memory_proposal && pending.personaId === state.personaId) {
        const row = Array.from($('message-list').querySelectorAll('.message'))
          .find(node => node.dataset.messageId === status.result.message_id);
        if (row && !row.querySelector('.memory-proposal')) renderMemoryProposal(row, status.result.memory_proposal, pending.personaId);
      }
      showToast(status.result.history_warning || '上次回复已完成，已恢复聊天记录；关系没有重复增长。');
    } else if (status?.status === 'completed_without_history') {
      clearChatRequest();
      showToast('上次回复已完成；关闭聊天记录时不保存正文用于恢复。');
    } else if (status?.status === 'expired') {
      clearChatRequest();
      showToast('恢复期限已过，请先核对聊天记录；查询没有重新生成回复。');
    } else showToast(status?.error || '尚无已完成回执；可能仍在处理中，也可能未完成。未重新生成回复。');
  } catch { showToast('暂时无法查询，请检查连接后重试。'); }
  finally {
    state.relationBusy = false;
    $('recover-chat-reply').disabled = false;
    $('chat-mode').disabled = Boolean((false) || state.relationship?.shared_settings?.configured);
  }
}

$('recover-chat-reply').addEventListener('click', () => { void recoverChatReply(); });

async function setRelationTracking() {
  const previous = state.relationship;
  if (state.busy || state.relationBusy) { renderRelationship(previous); return; }
  const personaId = state.personaId;
  const enabled = $('chat-relation-enabled').checked;
  state.relationBusy = true;
  $('chat-relation-enabled').disabled = true;
  $('chat-mode').disabled = Boolean((true) || state.relationship?.shared_settings?.configured);
  try {
    const result = await window.whaleApp.setRelationTracking(personaId, enabled, $('chat-mode').value);
    if (!result?.ok) {
      renderRelationship(previous);
      showToast(result?.error || '养成设置未保存');
    } else if (personaId === state.personaId) renderRelationship(result.relationship);
  } catch {
    renderRelationship(previous);
    showToast('养成设置未保存，请检查连接后重试。');
  } finally {
    state.relationBusy = false;
    $('chat-mode').disabled = Boolean((false) || state.relationship?.shared_settings?.configured);
    $('chat-relation-enabled').disabled = false;
  }
}

$('chat-relation-enabled').addEventListener('change', () => { void setRelationTracking(); });
$('chat-mode').addEventListener('change', () => {
  if (!state.busy && !state.relationBusy) { renderRelationship(null); void loadHistory(); }
});
window.addEventListener('whale-stage-saved', event => {
  const roleId = state.personaId || state.relationship?.persona_id;
  if (event.detail?.personaId === roleId && !state.busy && !state.relationBusy) void loadHistory();
});
window.whaleMemoryPanel?.bind({
  context: () => ({ personaId: state.personaId, name: $('chat-persona-name').textContent, busy: Boolean(state.busy || state.relationBusy) }),
  busy: value => { state.relationBusy = value; $('chat-mode').disabled = Boolean((value) || state.relationship?.shared_settings?.configured); $('chat-relation-enabled').disabled = value; },
});
$('open-memory').addEventListener('click', () => {
  if (state.busy || state.relationBusy || state.uploading) return;
  setPage('memory');
});
$('memory-back').addEventListener('click', () => { if (!state.relationBusy) setPage('chat'); });

function historyScope() {
  return JSON.stringify([state.personaId || '', $('chat-mode').value]);
}

function showHistoryStatus(message, retry = false) {
  const status = $('chat-history-status');
  if (!status) return;
  status.hidden = !message;
  $('chat-history-status-text').textContent = message;
  $('chat-history-retry').hidden = !retry;
}

async function ensureHistoryLoaded() {
  const scope = historyScope();
  if (!state.backendReady || state.historyLoadedScope === scope || state.historyErrorScope === scope) return;
  return loadHistory();
}

$('chat-history-retry')?.addEventListener('click', () => {
  if (state.busy || state.chatBurst?.state().count || state.burstSending || state.uploading || state.attachmentDeletions) {
    showToast('请先完成当前发送、上传或处理待发消息，再重新读取记录。');
    return;
  }
  if (state.backendReady === false) { void refreshState(); return; }
  state.historyErrorScope = '';
  void loadHistory();
});

function renderCompanionLife(life) {
  const bar = $('companion-life-bar');
  if (!bar) return;
  if (!life || !life.ok || (!life.now && !(life.schedule && life.schedule.length))) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const slotEl = $('companion-life-slot');
  const moodEl = $('companion-life-mood');
  const nowEl = $('companion-life-now');
  const schedEl = $('companion-life-schedule');
  const eventsEl = $('companion-life-events');
  if (slotEl) slotEl.textContent = life.slot_label || '此刻';
  const shortMood = life.mood_state?.label || (life.mood_label && life.mood_label.length <= 8 ? life.mood_label : '状态平稳');
  if (moodEl) {
    moodEl.textContent = shortMood;
    moodEl.title = life.mood_label || shortMood;
  }
  if (nowEl) {
    nowEl.textContent = life.now || '';
    nowEl.title = [life.now, life.mood_label && life.mood_label !== shortMood ? `心情：${life.mood_label}` : ''].filter(Boolean).join(' · ');
  }
  if (schedEl) {
    schedEl.innerHTML = '';
    const statusText = { active: '进行中', replanned: '刚更新', done: '已过', planned: '打算' };
    for (const item of (life.schedule || [])) {
      const card = document.createElement('div');
      card.className = `companion-life-slot-card is-${item.status || 'done'}`;
      const head = document.createElement('div');
      head.className = 'companion-life-slot-head';
      const title = document.createElement('strong');
      title.textContent = `${item.label || item.slot} ${item.time || ''}`.trim();
      const tag = document.createElement('span');
      tag.textContent = statusText[item.status] || '';
      head.append(title, tag);
      const body = document.createElement('div');
      body.textContent = item.plan || '';
      card.append(head, body);
      schedEl.append(card);
    }
    const upcoming = Array.isArray(life.upcoming_slots) ? life.upcoming_slots : [];
    if (upcoming.length) {
      const hint = document.createElement('div');
      hint.className = 'companion-life-slot-card is-done';
      hint.textContent = `未到时段（${upcoming.join(' / ')}）将随时间推进动态展开`;
      schedEl.append(hint);
    }
  }
  if (eventsEl) {
    const evs = (life.recent_events || []).filter(x => x && x.text);
    if (evs.length) {
      eventsEl.hidden = false;
      eventsEl.textContent = '今日动态：' + evs.map(x => (x.time ? `${x.time} ` : '') + x.text).join(' · ');
    } else {
      eventsEl.hidden = true;
      eventsEl.textContent = '';
    }
  }
  window.whaleApp.setPetCompanionLife?.({
    slot: life.slot || '',
    slotLabel: life.slot_label || '',
    moodLabel: life.mood_label || '',
    now: life.now || '',
    emotion: life.emotion || 'neutral',
    resting: Boolean(life.resting),
  }).catch(() => {});
}

async function refreshCompanionLife(targetPersonaId = state.personaId) {
  if (!window.whaleApp.getCompanionLife || state.backendReady === false) return;
  try {
    const res = await window.whaleApp.getCompanionLife(targetPersonaId || '');
    if ((targetPersonaId || '') === (state.personaId || '') && res?.ok) {
      renderCompanionLife(res);
    }
  } catch { /* non-fatal */ }
}

$('open-console-life')?.addEventListener('click', () => {
  setPage('console');
  const frame = $('console-frame');
  if (frame && state.baseUrl) {
    const theme = state.preferences?.theme || 'deepsea';
    frame.src = `${state.baseUrl}/console?surface=desktop&theme=${theme}#tab-f_life`;
    frame.dataset.consoleOrigin = `${state.baseUrl}/console?surface=desktop`;
    state.consoleLoaded = true;
  }
});

function renderCompanionReflection(card, stats, settings) {
  const sumEl = $('companion-reflection-summary');
  const metaEl = $('companion-reflection-meta');
  const traitsEl = $('companion-reflection-traits');
  const momentsEl = $('companion-reflection-moments');
  if (sumEl) sumEl.textContent = card?.summary || '还没有攒够可以总结的长期印象。';
  if (metaEl) {
    const bits = [];
    if (stats) {
      bits.push(`有效事实 ${stats.active_facts ?? 0} 条`);
      if (stats.superseded_facts) bits.push(`已更新替代 ${stats.superseded_facts} 条`);
      if (stats.unextracted_turns) bits.push(`待提炼对话 ${stats.unextracted_turns} 轮`);
    }
    if (settings?.effective_model) bits.push(`后台模型：${settings.effective_model}`);
    if (card?.updated_at) bits.push(`上次反思：${card.updated_at.replace('T', ' ')}`);
    metaEl.textContent = bits.join(' · ') || '根据长期事实与近期协作经历定期综合';
  }
  if (traitsEl) {
    traitsEl.replaceChildren(...(card?.traits || []).map(text => {
      const chip = document.createElement('span');
      chip.className = 'companion-trait-chip';
      chip.textContent = text;
      return chip;
    }));
  }
  if (momentsEl) {
    const ms = card?.shared_moments || [];
    const milestones = Array.isArray(card?.milestones) ? card.milestones : [];
    const lines = [];
    if (milestones.length) lines.push('解锁关系里程碑：' + milestones.map(m => m.title).filter(Boolean).join(' · '));
    if (ms.length) lines.push('近期共同经历：' + ms.join(' · '));
    if (lines.length) {
      momentsEl.hidden = false;
      momentsEl.textContent = lines.join('\n');
    } else {
      momentsEl.hidden = true;
      momentsEl.textContent = '';
    }
  }
  if (settings) {
    const autoEl = $('companion-auto-memory');
    const modelEl = $('companion-utility-model');
    if (autoEl) autoEl.checked = settings.auto_memory !== false;
    if (modelEl && document.activeElement !== modelEl) {
      modelEl.value = settings.utility_model || '';
    }
  }
}

function renderCompanionDiaries(diaries) {
  const listEl = $('companion-diary-list');
  if (!listEl) return;
  const rows = Array.isArray(diaries) ? diaries : [];
  if (!rows.length) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = '这个角色还没有写过日记；聊完天或做完 Agent 任务后点「帮她写今日日记」试试吧。';
    listEl.replaceChildren(empty);
    return;
  }
  listEl.replaceChildren(...rows.map(item => {
    const li = document.createElement('li');
    li.className = 'companion-diary-item';
    const head = document.createElement('div');
    head.className = 'companion-diary-head';
    const d = document.createElement('strong');
    d.textContent = item.date || '今日';
    const m = document.createElement('span');
    m.textContent = item.mood ? `心情：${item.mood}` : '';
    head.append(d, m);
    const body = document.createElement('p');
    body.className = 'companion-diary-body';
    body.textContent = item.text || '';
    li.append(head, body);
    return li;
  }));
}

async function loadCompanionMemoryOverview(targetPersonaId = state.personaId) {
  if (!window.whaleApp.getCompanionMemoryOverview || state.backendReady === false) return;
  try {
    const res = await window.whaleApp.getCompanionMemoryOverview(targetPersonaId || '');
    if ((targetPersonaId || '') !== (state.personaId || '') || !res?.ok) return;
    renderCompanionReflection(res.reflection, res.stats, res.settings);
    renderCompanionDiaries(res.diaries);
  } catch { /* non-fatal */ }
}

function wireCompanionMemoryControls() {
  const extractBtn = $('companion-extract-now');
  const reflectBtn = $('companion-reflect-now');
  const saveBtn = $('companion-settings-save');
  const diaryBtn = $('companion-write-diary');
  const actionStatus = $('companion-memory-action-status');
  const diaryStatus = $('companion-diary-status');
  const setStatus = (el, text) => { if (el) el.textContent = text; };

  extractBtn?.addEventListener('click', async () => {
    if (!window.whaleApp.runCompanionMemoryAction) return;
    extractBtn.disabled = true;
    setStatus(actionStatus, '正在用后台模型从近期对话提炼原子记忆…');
    try {
      const res = await window.whaleApp.runCompanionMemoryAction({
        personaId: state.personaId || '',
        action: 'extract',
      });
      if (!res?.ok) {
        setStatus(actionStatus, res?.error || '提炼失败，请检查模型配置。');
      } else if (res.skipped) {
        setStatus(actionStatus, '近期对话暂无需要新记录的长期事实。');
      } else {
        setStatus(
          actionStatus,
          `提炼完成：新增 ${res.added || 0} 条、刷新 ${res.updated || 0} 条、替代旧记忆 ${res.superseded || 0} 条（${res.model || ''}）。`,
        );
        await loadCompanionMemoryOverview();
        void window.whaleMemoryPanel?.load();
      }
    } finally {
      extractBtn.disabled = false;
    }
  });

  reflectBtn?.addEventListener('click', async () => {
    if (!window.whaleApp.runCompanionMemoryAction) return;
    reflectBtn.disabled = true;
    setStatus(actionStatus, '正在让她整理对你的最新印象…');
    try {
      const res = await window.whaleApp.runCompanionMemoryAction({
        personaId: state.personaId || '',
        action: 'reflect',
      });
      if (!res?.ok) {
        setStatus(actionStatus, res?.error || '刷新印象失败。');
      } else {
        renderCompanionReflection(res.reflection, res.stats, null);
        setStatus(actionStatus, '已更新「她眼中的你」。');
      }
    } finally {
      reflectBtn.disabled = false;
    }
  });

  saveBtn?.addEventListener('click', async () => {
    if (!window.whaleApp.runCompanionMemoryAction) return;
    saveBtn.disabled = true;
    try {
      const res = await window.whaleApp.runCompanionMemoryAction({
        personaId: state.personaId || '',
        action: 'settings',
        auto_memory: Boolean($('companion-auto-memory')?.checked),
        utility_model: String($('companion-utility-model')?.value || '').trim(),
      });
      if (!res?.ok) {
        setStatus(actionStatus, res?.error || '保存失败。');
      } else {
        setStatus(actionStatus, `已保存（立即生效，后台当前使用：${res.settings?.effective_model || '主模型'}）。`);
        await loadCompanionMemoryOverview();
      }
    } finally {
      saveBtn.disabled = false;
    }
  });

  diaryBtn?.addEventListener('click', async () => {
    if (!window.whaleApp.runCompanionMemoryAction) return;
    diaryBtn.disabled = true;
    setStatus(diaryStatus, '正在结合今天聊过的话和 Agent 协作经历写日记…');
    try {
      const res = await window.whaleApp.runCompanionMemoryAction({
        personaId: state.personaId || '',
        action: 'write_diary',
      });
      if (!res?.ok) {
        setStatus(diaryStatus, res?.error || '写日记失败。');
      } else {
        renderCompanionDiaries(res.diaries);
        setStatus(diaryStatus, `今日日记已写好（${res.model || ''}）。`);
      }
    } finally {
      diaryBtn.disabled = false;
    }
  });

  $('memory-refresh')?.addEventListener('click', () => { void loadCompanionMemoryOverview(); });
}
wireCompanionMemoryControls();

async function loadCompanionProactiveStatus() {
  if (!window.whaleApp.getCompanionProactiveStatus || state.backendReady === false) return;
  try {
    const res = await window.whaleApp.getCompanionProactiveStatus(state.personaId || '');
    if (!res?.ok) return;
    const cfg = res.settings || {};
    const en = $('pet-proactive-enabled');
    const fm = $('pet-focus-mute');
    const st = $('pet-proactive-style');
    const cd = $('pet-proactive-cooldown');
    const qh = $('pet-proactive-quiet');
    const meta = $('companion-proactive-meta');
    if (en) en.checked = cfg.enabled !== false;
    if (fm) fm.checked = cfg.focus_mute !== false;
    if (st) st.value = String(res.style || 'auto');
    if (cd) cd.value = String(cfg.cooldown_min || 35);
    if (qh) qh.value = String(cfg.quiet_hours || '00:00-08:00');
    if (meta) {
      meta.textContent = `当前参考间隔约 ${res.effective_cooldown_min || cfg.cooldown_min || 35} 分钟（随人设性格与随机窗口浮动）`
        + (res.consecutive_ignores ? ` · 已连续忽略 ${res.consecutive_ignores} 次，自动放慢打扰频率` : ' · 状态正常，在空隙时间自然开口');
    }
  } catch { /* non-fatal */ }
}

function wireCompanionProactiveControls() {
  const saveBtn = $('pet-proactive-save');
  const testBtn = $('pet-proactive-test');
  const focusBtn = $('pet-focus-toggle');
  const statusEl = $('pet-proactive-status');
  const setMsg = (txt) => { if (statusEl) statusEl.textContent = txt; };
  let manualFocus = false;

  saveBtn?.addEventListener('click', async () => {
    if (!window.whaleApp.saveCompanionProactiveSettings) return;
    saveBtn.disabled = true;
    try {
      const res = await window.whaleApp.saveCompanionProactiveSettings({
        persona_id: state.personaId || '',
        style: String($('pet-proactive-style')?.value || 'auto'),
        enabled: Boolean($('pet-proactive-enabled')?.checked),
        focus_mute: Boolean($('pet-focus-mute')?.checked),
        cooldown_min: Number($('pet-proactive-cooldown')?.value || 35),
        quiet_hours: String($('pet-proactive-quiet')?.value || '00:00-08:00').trim(),
      });
      if (!res?.ok) setMsg(res?.error || '保存失败');
      else {
        setMsg('桌宠主动陪伴设置已保存（立即生效）。');
        await loadCompanionProactiveStatus();
      }
    } finally {
      saveBtn.disabled = false;
    }
  });

  testBtn?.addEventListener('click', async () => {
    if (!window.whaleApp.testCompanionProactive) return;
    testBtn.disabled = true;
    setMsg('正在让鲸鱼娘主动发一条试探消息…');
    try {
      const res = await window.whaleApp.testCompanionProactive(state.personaId || '');
      if (res?.ok && res.text) {
        setMsg(`已发送到聊天窗口：「${res.text}」（桌宠打开时也会同步冒泡）。`);
      } else {
        setMsg(res?.error || '未触发主动消息。');
      }
    } finally {
      testBtn.disabled = false;
    }
  });

  focusBtn?.addEventListener('click', async () => {
    if (!window.whaleApp.setPetFocusMode) return;
    manualFocus = !manualFocus;
    const active = await window.whaleApp.setPetFocusMode(manualFocus);
    focusBtn.setAttribute('aria-pressed', String(Boolean(active)));
    focusBtn.textContent = active ? '退出专注静音' : '手动专注静音';
    setMsg(active ? '已进入手动专注免打扰：桌宠已半透明静默。' : '已退出手动专注免打扰。');
  });
}
wireCompanionProactiveControls();

async function loadSystemMonitorStatus() {
  if (!window.whaleApp.getSystemMonitorStatus || state.backendReady === false) return;
  try {
    const res = await window.whaleApp.getSystemMonitorStatus();
    if (!res?.ok) return;
    const cfg = res.settings || {};
    const m = res.metrics || {};
    if ($('sysmon-enabled')) $('sysmon-enabled').checked = cfg.enabled !== false;
    if ($('sysmon-activity-awareness')) $('sysmon-activity-awareness').checked = cfg.activity_awareness !== false;
    if ($('sysmon-peek-on-mention')) $('sysmon-peek-on-mention').checked = cfg.screen_peek_on_mention !== false;
    if ($('sysmon-peek-hotkey')) $('sysmon-peek-hotkey').value = String(cfg.screen_peek_hotkey ?? 'Alt+Shift+S');
    if ($('sysmon-game-watch')) $('sysmon-game-watch').checked = cfg.game_watch_enabled === true;
    if ($('sysmon-mem-pct')) $('sysmon-mem-pct').value = String(cfg.mem_pct || 90);
    if ($('sysmon-cpu-pct')) $('sysmon-cpu-pct').value = String(cfg.cpu_pct || 90);
    if ($('sysmon-disk-gb')) $('sysmon-disk-gb').value = String(cfg.disk_gb || 10);
    const liveEl = $('sysmon-live-metrics');
    if (liveEl) {
      if (!m.available) {
        liveEl.textContent = '本机采样不可用（缺少 psutil）';
      } else {
        const diskStr = (m.disks || []).map(d => `${d.mount} 剩 ${d.free_gb}GB`).join(' · ');
        const battStr = m.battery ? ` · 电量 ${m.battery.percent}%${m.battery.plugged ? '(已插电)' : '(未插电)'}` : '';
        const fgStr = m.foreground?.label ? ` · 当前前台：${m.foreground.label}` : '';
        liveEl.textContent = `CPU ${m.cpu_pct}% · 内存 ${m.mem_pct}% (${m.mem_used_gb}/${m.mem_total_gb} GB)`
          + (diskStr ? ` · ${diskStr}` : '') + battStr + fgStr;
      }
    }
    const muteBtn = $('sysmon-mute');
    const rem = Number(res.muted_remaining_min || 0);
    if (muteBtn) {
      muteBtn.dataset.muted = rem > 0 ? '1' : '0';
      muteBtn.textContent = rem > 0 ? `解除静音 (${rem}m)` : '静音 2 小时';
    }
    const wl = Array.isArray(cfg.whitelist) ? cfg.whitelist : [];
    const wlRow = $('sysmon-whitelist-row');
    const wlChips = $('sysmon-whitelist-chips');
    if (wlRow && wlChips) {
      wlRow.hidden = wl.length === 0;
      wlChips.textContent = '';
      wl.forEach((proc) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'window-button';
        btn.textContent = `${proc} ×`;
        btn.addEventListener('click', async () => {
          await window.whaleApp.saveSystemMonitorSettings?.({ remove_whitelist: proc });
          void loadSystemMonitorStatus();
        });
        wlChips.append(btn);
      });
    }
  } catch { /* non-fatal */ }
}

function wireSystemMonitorControls() {
  const statusEl = $('sysmon-status');
  const setMsg = (txt) => { if (statusEl) statusEl.textContent = txt; };
  $('sysmon-refresh')?.addEventListener('click', () => { void loadSystemMonitorStatus(); });
  $('sysmon-save')?.addEventListener('click', async () => {
    const res = await window.whaleApp.saveSystemMonitorSettings?.({
      enabled: Boolean($('sysmon-enabled')?.checked),
      activity_awareness: Boolean($('sysmon-activity-awareness')?.checked),
      screen_peek_on_mention: Boolean($('sysmon-peek-on-mention')?.checked),
      screen_peek_hotkey: String($('sysmon-peek-hotkey')?.value || '').trim(),
      game_watch_enabled: Boolean($('sysmon-game-watch')?.checked),
      mem_pct: Number($('sysmon-mem-pct')?.value || 90),
      cpu_pct: Number($('sysmon-cpu-pct')?.value || 90),
      disk_gb: Number($('sysmon-disk-gb')?.value || 10),
    });
    setMsg(res?.ok ? '电脑管家设置已保存（立即生效）。' : (res?.error || '保存失败'));
    if (res?.ok) void loadSystemMonitorStatus();
  });
  $('sysmon-mute')?.addEventListener('click', async () => {
    const isMuted = $('sysmon-mute')?.dataset.muted === '1';
    const res = await window.whaleApp.saveSystemMonitorSettings?.(isMuted ? { unmute: true } : { mute_minutes: 120 });
    setMsg(res?.ok ? (isMuted ? '已恢复异常提醒。' : '已临时静音 2 小时。') : (res?.error || '操作失败'));
    if (res?.ok) void loadSystemMonitorStatus();
  });
  $('sysmon-test')?.addEventListener('click', async () => {
    setMsg('正在采集本机硬件与进程状态…');
    const res = await window.whaleApp.testSystemMonitor?.(state.personaId || '');
    setMsg(res?.ok && res.text ? `已发送体检报告到聊天窗口：「${res.text}」` : (res?.error || '体检完成，状态正常。'));
    void loadSystemMonitorStatus();
  });
}
wireSystemMonitorControls();

function syncWebSearchProviderRows() {
  const prov = String($('web-search-provider')?.value || 'duckduckgo_html');
  const dsRow = $('web-search-deepseek-row');
  const tvRow = $('web-search-tavily-row');
  const proxyRow = $('web-search-proxy-row');
  if (dsRow) dsRow.hidden = prov !== 'deepseek';
  if (tvRow) tvRow.hidden = prov !== 'tavily';
  if (proxyRow) proxyRow.hidden = prov !== 'duckduckgo_html';
}

async function loadWebSearchSettings() {
  if (!window.whaleApp.getWebSearchSettings || state.backendReady === false) return;
  try {
    const res = await window.whaleApp.getWebSearchSettings();
    if (!res?.ok) return;
    if ($('web-search-enabled')) $('web-search-enabled').checked = Boolean(res.enabled && res.chat_lookup);
    if ($('web-search-self-trigger')) $('web-search-self-trigger').checked = res.self_trigger !== false;
    if ($('web-search-provider')) $('web-search-provider').value = res.provider || 'duckduckgo_html';
    if ($('web-search-allow-proxy')) $('web-search-allow-proxy').checked = Boolean(res.allow_proxy);
    const dsInput = $('web-search-deepseek-key');
    if (dsInput) {
      dsInput.value = '';
      dsInput.placeholder = res.has_deepseek_key
        ? `已保存：${res.deepseek_key_masked}（留空不改）`
        : (res.main_is_official_deepseek ? '留空将复用主 DeepSeek Key' : 'sk-...（仅用于搜索）');
    }
    const dsHint = $('web-search-deepseek-hint');
    if (dsHint) {
      dsHint.textContent = res.has_deepseek_key
        ? `已配置独立搜索 Key（${res.deepseek_key_masked}），主聊天可用任意 RP 模型`
        : (res.main_is_official_deepseek
          ? '未填独立 Key；当前主模型为官方 DeepSeek，将自动复用主 Key'
          : '单独给搜索用的 DeepSeek Key；填后即使主聊天用 Gemini/Claude 等也能独立搜索');
    }
    const tvInput = $('web-search-tavily-key');
    if (tvInput) {
      tvInput.value = '';
      tvInput.placeholder = res.has_tavily_key
        ? `已保存：${res.tavily_key_masked}（留空不改）`
        : 'tvly-...（仅用于搜索）';
    }
    const tvHint = $('web-search-tavily-hint');
    if (tvHint) {
      tvHint.textContent = res.has_tavily_key
        ? `已配置 Tavily Key（${res.tavily_key_masked}）`
        : '每月 1000 次免费额度；留空不覆盖已保存密钥';
    }
    const st = $('web-search-status');
    if (st) {
      const label = res.provider === 'deepseek'
        ? (res.has_deepseek_key || res.main_is_official_deepseek ? 'DeepSeek Search 就绪' : 'DeepSeek Search（待填写独立 Key）')
        : res.provider === 'tavily'
          ? (res.has_tavily_key ? 'Tavily Search 就绪' : 'Tavily Search（待填写 Key）')
          : 'DuckDuckGo 免 Key';
      st.textContent = (res.enabled && res.chat_lookup) ? `当前：${label}` : '当前已关闭聊天联网查证';
    }
    syncWebSearchProviderRows();
  } catch { /* non-fatal */ }
}

function wireWebSearchControls() {
  const statusEl = $('web-search-status');
  const setMsg = (txt) => { if (statusEl) statusEl.textContent = txt; };
  $('web-search-provider')?.addEventListener('change', syncWebSearchProviderRows);
  $('web-search-save')?.addEventListener('click', async () => {
    const provider = String($('web-search-provider')?.value || 'duckduckgo_html');
    const enabled = Boolean($('web-search-enabled')?.checked);
    const payload = {
      enabled,
      chat_lookup: enabled,
      provider,
      deepseek_paid_enabled: provider === 'deepseek',
      self_trigger: Boolean($('web-search-self-trigger')?.checked),
      allow_proxy: Boolean($('web-search-allow-proxy')?.checked),
    };
    const dsKey = String($('web-search-deepseek-key')?.value || '').trim();
    if (dsKey) payload.deepseek_api_key = dsKey;
    const tvKey = String($('web-search-tavily-key')?.value || '').trim();
    if (tvKey) payload.tavily_api_key = tvKey;
    const res = await window.whaleApp.saveWebSearchSettings?.(payload);
    setMsg(res?.ok ? '联网搜索设置已保存（立即生效）。' : (res?.error || '保存失败'));
    if (res?.ok) void loadWebSearchSettings();
  });
  $('web-search-deepseek-clear')?.addEventListener('click', async () => {
    const res = await window.whaleApp.saveWebSearchSettings?.({ clear_deepseek_key: true });
    setMsg(res?.ok ? '已清除独立 DeepSeek Search Key。' : (res?.error || '清除失败'));
    if (res?.ok) void loadWebSearchSettings();
  });
  $('web-search-tavily-clear')?.addEventListener('click', async () => {
    const res = await window.whaleApp.saveWebSearchSettings?.({ clear_tavily_key: true });
    setMsg(res?.ok ? '已清除 Tavily Key。' : (res?.error || '清除失败'));
    if (res?.ok) void loadWebSearchSettings();
  });
  $('web-search-test')?.addEventListener('click', async () => {
    const btn = $('web-search-test');
    if (btn) btn.disabled = true;
    setMsg('正在测试搜索连通性…');
    try {
      const res = await window.whaleApp.testWebSearch?.('OpenAI');
      if (res?.ok) {
        setMsg(`连通成功（${res.provider || 'search'} · ${res.source_count} 条 · ${res.elapsed_ms}ms）：${String(res.first_title || '').slice(0, 36)}`);
      } else {
        setMsg(`测试未通过：${res?.error || '请检查 Key 或网络'}`);
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  syncWebSearchProviderRows();
}
wireWebSearchControls();

async function loadHistory() {
  if (state.busy || state.chatBurst?.state().count || state.burstSending || state.uploading || state.attachmentDeletions) return;
  if (state.backendReady === false) {
    showHistoryStatus('等待本机服务就绪后读取聊天记录。');
    $('welcome').hidden = true;
    return;
  }
  const scope = historyScope();
  if (state.historyFlight?.scope === scope && state.historyFlight.generation === state.historyGeneration) return state.historyFlight.promise;
  const generation = state.historyGeneration = (state.historyGeneration || 0) + 1;
  const personaId = state.personaId, mode = $('chat-mode').value;
  const flight = { scope, generation, promise: null };
  state.historyFlight = flight;
  flight.promise = (async () => {
    window.whaleChatDelivery?.cancelAll();
    window.whaleR28Daily?.resetMessages();
    window.whaleR29Gallery?.reset();
    window.whaleR28WorkProgress?.clear();
    stopActiveSpeech();
    petExpressionContextId = crypto.randomUUID(); petExpressionRequestId = null;
    if (window.whaleApp.setPetExpressionContext) {
      void window.whaleApp.setPetExpressionContext({ contextId: petExpressionContextId, personaId }).catch(() => {});
    }
    if (state.historyRenderedScope !== scope) {
      renderRelationship(null);
      state.relationSources = [];
      $('message-list').querySelectorAll('.message').forEach(node => node.remove());
      state.historyRenderedScope = scope;
    }
    $('welcome').hidden = true;
    showHistoryStatus('正在读取聊天记录…');
    let result;
    try { result = await window.whaleApp.history(personaId, mode); }
    catch { result = { ok: false, error: '暂时无法读取当前会话，请检查连接后重试。' }; }
    if (generation !== state.historyGeneration || personaId !== state.personaId || mode !== $('chat-mode').value) return;
    if (!result?.ok) {
      state.historyErrorScope = scope;
      const error = result?.error || '暂时无法读取当前会话，请检查连接后重试。';
      $('chat-subtitle').textContent = error;
      showHistoryStatus('聊天记录未加载：' + error, true);
      return;
    }
    $('message-list').querySelectorAll('.message').forEach(node => node.remove());
    state.historyLoadedScope = scope;
    void refreshCompanionLife(personaId);
    window.whaleLifeTerrarium?.onPersonaChanged?.(personaId, activePersonaName());
    state.historyErrorScope = '';
    showHistoryStatus('');
    const welcome = $('welcome');
    state.relationSources = (result.messages || []).filter(row => row.role === 'user' && row.recalled !== true && /^[a-f0-9]{32}$/.test(row.message_id || '') && !row.attachments?.length && !row.quote).slice(-200);
    renderRelationship(result.relationship);
    if (state.page === 'memory') {
      void window.whaleMemoryPanel?.load();
      void loadCompanionMemoryOverview();
    }
    welcome.hidden = Boolean(result.messages?.length);
    for (const row of result.messages || []) {
      const historyRow = appendMessage(row.role, row.content, row.ts, row.message_id, row.quote, row.attachments || [], {
        scroll: false, emotion: row.emotion || '', replyParts: row.reply_parts, userParts: row.user_parts,
        memoryNotice: row.memory_notice, webLookup: row.web_lookup, reminder:row.reminder, stickerId: row.recalled === true ? null : row.sticker_id,
        stickerNotice: row.recalled === true ? null : row.sticker_notice,
        replyProtocol: row.reply_protocol,
        systemAlert: row.system_alert || null,
        surfCard: row.surf_card || null,
        screenPeek: row.screen_peek || '',
      });
      if (row.recalled === true) window.whaleMessageInteractions?.recalled(historyRow, chatScope(), row.message_id);
      if (row.role === 'user' && row.reply_missing === true) historyRow.classList.add('reply-missing');
    }
    if (result.messages?.length) $('message-list').scrollTop = $('message-list').scrollHeight;
  })();
  try { return await flight.promise; }
  finally { if (state.historyFlight === flight) state.historyFlight = null; }
}

function renderMemoryProposal(row, proposal, personaId) {
  if (!row || !proposal || !/^[a-f0-9]{32}$/.test(proposal.id || '')
      || !['remember', 'correct', 'forget'].includes(proposal.intent)
      || !Number.isFinite(proposal.expires_at)) return;
  const card = document.createElement('div');
  card.className = 'memory-proposal';
  const title = document.createElement('p');
  title.textContent = { remember: '确认保存这条记忆？', correct: '确认更正这条记忆？', forget: '确认忘记这条记忆？' }[proposal.intent];
  card.appendChild(title);
  for (const [label, value] of [['原内容', proposal.previous_text], ['新内容', proposal.text]]) {
    if (!value) continue;
    const line = document.createElement('p');
    line.textContent = `${label}：${value}`;
    card.appendChild(line);
  }
  const status = document.createElement('p');
  status.className = 'memory-proposal-status';
  status.setAttribute('role', 'status');
  status.textContent = '待确认，尚未执行。';
  const note = document.createElement('p');
  note.className = 'memory-proposal-note';
  const accept = document.createElement('button');
  const reject = document.createElement('button');
  accept.textContent = '确认'; reject.textContent = '取消';
  let timer = null;
  let settled = false;
  const close = (message) => { settled = true; clearTimeout(timer); accept.disabled = true; reject.disabled = true; status.textContent = message; };
  const expire = () => close('确认已过期，请重新发起。');
  const remaining = proposal.expires_at * 1000 - Date.now();
  if (remaining <= 0) expire();
  else timer = setTimeout(expire, Math.min(remaining, 2147483647));
  const respond = async (confirmed) => {
    if (settled) return;
    if (row.isConnected === false) return close('当前聊天已刷新，请重新核对记忆。');
    if (state.personaId !== personaId) return close('角色已切换，请回到原会话重新核对。');
    if (Date.now() >= proposal.expires_at * 1000) return expire();
    close('正在处理…');
    try {
      const result = await window.whaleApp.memoryNaturalRespond({ personaId, proposalId: proposal.id, confirmed });
      if (row.isConnected === false || state.personaId !== personaId
          || Date.now() >= proposal.expires_at * 1000) {
        close('结果未确认，请在原会话的记忆面板核对。');
      } else if (result?.ok === true && confirmed
          && (result.replayed === true || (result.status === 'saved' && (result.replayed === undefined || result.replayed === false)))) {
        close(result.replayed === true ? '此前已完成，请以记忆面板为准。'
          : { remember: '已记住。', correct: '已更新。', forget: '已忘记。' }[proposal.intent]);
        note.textContent = typeof result.note === 'string' ? result.note : '';
      } else if (result?.ok === true && !confirmed && result.status === 'denied') {
        close('已取消，没有写入。');
        note.textContent = typeof result.note === 'string' ? result.note : '';
      } else close(result?.ok === false && typeof result.error === 'string'
        ? result.error : '结果未确认，请核对记忆面板。');
    } catch { close('结果未确认，请核对记忆面板。'); }
  };
  accept.addEventListener('click', () => { void respond(true); });
  reject.addEventListener('click', () => { void respond(false); });
  const scope = document.createElement('p');
  scope.className = 'memory-proposal-scope';
  scope.textContent = '仅保存记忆，不会建立定时提醒。';
  card.append(accept, reject, status, note, scope);
  (row.querySelector?.('.bubble-wrap') || row).appendChild(card);
}

const SCREEN_PEEK_INTENT_RE = /(?:(?:你|帮我|给我)?(?:看|瞅|瞧|瞄)(?:一下|下|看|一眼)?(?:我)?(?:电脑|屏幕|画面|窗口|界面|桌面|报错|页面|游戏|这辆|这台|这把|这局|这个界面|这个画面|这车)|(?:屏幕|画面|窗口)(?:上|里)(?:这个|这|怎么|啥|什么)|(?:瞄|瞅|瞧)一眼)/;
const SCREEN_PEEK_NEG_RE = /(?:不要|不用|别|别看|不许|无需).{0,6}(?:看屏幕|瞄|截屏|看画面)/;
function shouldAutoPeekScreen(rawText) {
  const clean = String(rawText || '').trim();
  if (!clean || clean.length > 240) return false;
  if (SCREEN_PEEK_NEG_RE.test(clean)) return false;
  return SCREEN_PEEK_INTENT_RE.test(clean);
}

function shouldRevealLiveStream(buffer, mode) {
  if (!isChatBubbleSplitEnabled()) return true;
  if (mode !== 'companion' && mode !== 'hybrid') return true;
  const text = String(buffer || '').trim();
  if (!text) return false;
  if (text.length > 600) return true;
  if (/```|~~~|https?:\/\/|www\.|\r|\[CQ:/i.test(text)) return true;
  if (/(?:^|\n)\s*(?:[-*+•·]\s|\d+[.)、]\s*|[#>|])/.test(text)) return true;
  if (text.length > 285) {
    const sepIdx = text.indexOf('\n\n');
    if (sepIdx < 3) return true;
    const firstPara = text.slice(0, sepIdx);
    if (firstPara !== firstPara.trim()) return true;
  }
  return false;
}

function pulseSendButton() {
  const btn = $('send-button');
  if (!btn?.classList) return;
  btn.classList.remove('is-sending-pop');
  void btn.offsetWidth;
  btn.classList.add('is-sending-pop');
}

async function sendMessage(event, queued = null) {
  event?.preventDefault();
  if (state.busy || state.relationBusy || state.uploading) return;
  const input = $('chat-input');
  const text = queued ? queued.parts.join('\n\n') : input.value.trim();
  const pendingAttachments = queued ? queued.attachments : state.attachments.map(item => ({ ...item }));
  const pendingSurfShare = queued
    ? (queued.surfCard ? { ...queued.surfCard } : null)
    : (state.surfShare ? { ...state.surfShare } : null);
  if (!text && !pendingAttachments.length && !pendingSurfShare) return;
  if (pendingAttachments.some((item) => item.kind !== 'image' && !item.attachment_id)) {
    showToast('还有文件没有上传成功；请重试上传，或先移除它再发送。');
    return;
  }
  // Finish displaying the previous canonical reply before invalidating its generation.
  window.whaleChatDelivery?.flushAll();
  window.whaleR27Daily?.localActivity();
  state.busy = true;
  // Ignore history requests started before this send, including A -> B -> A switches.
  state.historyGeneration = (state.historyGeneration || 0) + 1;
  $('chat-mode').disabled = Boolean((true) || state.relationship?.shared_settings?.configured);
  $('chat-relation-enabled').disabled = true;
  $('send-button').disabled = state.uploading || state.attachmentDeletions > 0;
  $('chat-input').disabled = false;
  setAttachmentBusy(state.uploading);
  $('send-button').innerHTML = '<span>发送</span><span aria-hidden="true">↗</span>';
  $('chat-error').hidden = true;
  const quoted = queued ? queued.quote : state.quote ? { role: state.quote.role, content: state.quote.content } : null;
  const quoteId = queued ? queued.quote?.messageId || '' : state.quote?.messageId || '';
  const optimistic = appendMessage(
    'user', text, Date.now() / 1000, '', quoted, pendingAttachments,
    { scroll: true, userParts: queued?.userParts || queued?.parts, surfCard: pendingSurfShare, replaceRow: queued?.rows[0], animate: !queued },
  );
  if (!queued) pulseSendButton();
  queued?.rows.slice(1).forEach(row => row.remove());
  state.burstSending = Boolean(queued);
  const pendingRow = window.whaleChatDelivery?.waiting(document, $('message-list'), activePersonaName());
  const replyPersona = state.personaId, replyGeneration = state.historyGeneration;
  if (pendingRow && window.whaleChatScroll.shouldFollowChatAppend($('message-list'))) $('message-list').scrollTop = $('message-list').scrollHeight;
  let source = currentPetSource();
  try {
    let ephemeralScreenPeek = null;
    if (!pendingAttachments.length && !quoted && !pendingSurfShare && shouldAutoPeekScreen(text)) {
      try {
        const peekRes = await window.whaleApp.peekScreenCapture?.();
        if (peekRes?.ok && peekRes.dataUrl) {
          ephemeralScreenPeek = {
            dataUrl: peekRes.dataUrl,
            label: String(peekRes.label || peekRes.title || '刚才的窗口').slice(0, 80),
          };
          const wrapEl = optimistic.querySelector('.bubble-wrap');
          if (wrapEl && !wrapEl.querySelector('.chat-screen-peek-tag')) {
            const peekTag = document.createElement('div');
            peekTag.className = 'chat-screen-peek-tag';
            peekTag.textContent = `👁️ 刚才瞄了一眼：${ephemeralScreenPeek.label.slice(0, 48)}`;
            const actEl = wrapEl.querySelector('.message-actions');
            if (actEl) wrapEl.insertBefore(peekTag, actEl);
            else wrapEl.append(peekTag);
          }
        }
      } catch { /* non-fatal silent peek */ }
    }
    const payload = rememberChatRequest({
      text,
      personaId: state.personaId,
      mode: $('chat-mode').value,
      quoteId,
      attachments: pendingAttachments.filter((item) => item.kind === 'image')
        .map(({ data_url }) => ({ data_url })),
      attachmentIds: pendingAttachments.filter((item) => item.kind !== 'image')
        .map(({ attachment_id }) => attachment_id),
      ...(pendingSurfShare ? { surfCard: pendingSurfShare } : {}),
      ...(ephemeralScreenPeek ? { screenPeek: ephemeralScreenPeek } : {}),
      ...(window.whaleAgentDrawer?.autoDispatchEnabled?.()
        ? {
          agentEnabled: true,
          agentSessions: window.whaleAgentDrawer.getRoutingSessions?.() || [],
        }
        : {}),
      ...((queued?.userParts || queued?.parts)?.length > 1 ? { userParts: queued.userParts || queued.parts } : {}),
    }, Boolean(queued));
    petExpressionRequestId = payload.requestId;
    source = currentPetSource();
    void petActivity('thinking', $('chat-mode').value === 'work' ? 'calm' : 'neutral', false, source);
    window.dispatchEvent(new CustomEvent('whale:chat-sent', { detail: { personaId: payload.personaId } }));
    const replyMode = String(payload.mode || 'hybrid');
    const holdStreamForSplit = isChatBubbleSplitEnabled()
      && (replyMode === 'companion' || replyMode === 'hybrid');
    const reducedMotion = Boolean(
      document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    );
    let revealedLiveStream = false;
    let sawFirstDelta = false;
    let streamBuffer = '';
    let streamTextEl = null;
    const ensureLiveBubble = (remainingText, committedCount) => {
      if (streamTextEl || !pendingRow?.isConnected) return;
      const wrap = pendingRow.querySelector('.bubble-wrap');
      if (!wrap) return;
      const typingEl = wrap.querySelector('.typing-bubble');
      const typingRect = window.whaleChatDelivery?.measureRect?.(typingEl) || null;
      const list = $('message-list');
      const follow = list && window.whaleChatScroll?.shouldFollowChatAppend(list);
      let targetBubble = typingEl;
      if (targetBubble) {
        targetBubble.classList.remove('typing-bubble', 'is-continuation', 'is-steady');
        targetBubble.removeAttribute?.('aria-hidden');
        targetBubble.replaceChildren();
      } else {
        targetBubble = document.createElement('div');
        targetBubble.className = 'bubble';
        wrap.append(targetBubble);
      }
      if (committedCount > 0) {
        targetBubble.setAttribute('data-avatar', activePersonaName().slice(0, 1));
      }
      streamTextEl = document.createElement('div');
      streamTextEl.className = 'bubble-text';
      streamTextEl.textContent = remainingText;
      targetBubble.append(streamTextEl);
      revealedLiveStream = true;
      if (!reducedMotion) window.whaleChatDelivery?.popFromRect?.(targetBubble, typingRect);
      else targetBubble.classList?.add('bubble-arriving');
      if (follow) list.scrollTop = list.scrollHeight;
    };
    const updateLiveBubble = (remainingText) => {
      if (!streamTextEl || !pendingRow?.isConnected) return;
      const list = $('message-list');
      const follow = list && window.whaleChatScroll?.shouldFollowChatAppend(list);
      streamTextEl.textContent = remainingText;
      if (follow) list.scrollTop = list.scrollHeight;
    };
    const streamSplitter = pendingRow && window.whaleChatDelivery?.createStreamSplitter
      ? window.whaleChatDelivery.createStreamSplitter({
        enabled: holdStreamForSplit,
        mode: replyMode,
        minGapMs: reducedMotion ? 0 : undefined,
        onCommitBubble(partText, index) {
          if (!pendingRow?.isConnected) return;
          const wrap = pendingRow.querySelector('.bubble-wrap');
          if (!wrap) return;
          const typingEl = wrap.querySelector('.typing-bubble');
          const originRect = window.whaleChatDelivery?.measureRect?.(typingEl) || null;
          const list = $('message-list');
          const follow = list && window.whaleChatScroll?.shouldFollowChatAppend(list);
          const nextBubble = document.createElement('div');
          nextBubble.className = 'bubble';
          if (index > 0) {
            nextBubble.setAttribute('data-avatar', activePersonaName().slice(0, 1));
          }
          if (window.whaleChatPresentation?.renderText) {
            window.whaleChatPresentation.renderText(
              document, nextBubble, partText, null, false, undefined, [], { richMarkdown: true },
            );
          } else {
            const body = document.createElement('div');
            body.className = 'bubble-text';
            body.textContent = partText;
            nextBubble.append(body);
          }
          if (typingEl?.replaceWith) typingEl.replaceWith(nextBubble);
          else {
            typingEl?.remove?.();
            wrap.append(nextBubble);
          }
          if (!reducedMotion) window.whaleChatDelivery?.popFromRect?.(nextBubble, originRect);
          else nextBubble.classList?.add('bubble-arriving');
          const contPill = window.whaleChatDelivery?.createContinuationTyping?.(document);
          if (contPill) wrap.append(contPill);
          if (follow) list.scrollTop = list.scrollHeight;
        },
        onFallbackLive(remainingText, committedCount) {
          ensureLiveBubble(remainingText, committedCount);
        },
        onLiveUpdate(remainingText) {
          updateLiveBubble(remainingText);
        },
      })
      : null;
    const unsubStatus = pendingRow ? window.whaleApp.onChatStreamStatus?.((ev) => {
      if (!ev || ev.requestId !== payload.requestId || revealedLiveStream
          || (streamSplitter?.committedParts?.().length > 0) || !pendingRow.isConnected) return;
      const labelEl = pendingRow.querySelector('.typing-label');
      if (labelEl) labelEl.textContent = ev.text;
    }) : null;
    const unsubDelta = pendingRow ? window.whaleApp.onChatStreamDelta?.((ev) => {
      if (!ev || ev.requestId !== payload.requestId || !pendingRow.isConnected) return;
      if (!sawFirstDelta) {
        sawFirstDelta = true;
        if (!revealedLiveStream && !(streamSplitter?.committedParts?.().length > 0)) {
          const labelEl = pendingRow.querySelector('.typing-label');
          if (labelEl && labelEl.textContent !== '正在回复') labelEl.textContent = '正在回复';
        }
      }
      if (streamSplitter) {
        streamSplitter.feed(ev.delta);
        return;
      }
      streamBuffer += ev.delta;
      if (!revealedLiveStream) {
        if (holdStreamForSplit && !shouldRevealLiveStream(streamBuffer, replyMode)) return;
        ensureLiveBubble(streamBuffer, 0);
      } else {
        updateLiveBubble(streamBuffer);
      }
    }) : null;
    let result;
    try {
      result = await window.whaleApp.send(payload);
    } finally {
      unsubStatus?.();
      unsubDelta?.();
      streamSplitter?.dispose?.();
    }
    window.dispatchEvent(new CustomEvent('whale:chat-replied', { detail: { personaId: payload.personaId, ok: Boolean(result?.ok) } }));
    if (!result?.ok) {
      pendingRow?.remove();
      if (result.input_recorded === true && result.user_message_id) {
        optimistic.classList.add('reply-missing');
        optimistic.dataset.messageId = result.user_message_id;
        if (!queued) input.value = '';
      } else if (queued) optimistic.classList.add('send-failed'); else optimistic.remove();
      void petActivity('error', undefined, false, source);
      $('chat-error').textContent = result?.error || '发送失败，请稍后重试。';
      $('chat-error').hidden = false;
      renderRelationship(state.relationship);
      return false;
    }
    if (result.history_warning) state.retryChatPayload = null;
    else clearChatRequest();
    optimistic.dataset.messageId = result.user_message_id || '';
    if (!pendingAttachments.length && !quoted && !pendingSurfShare && result.user_message_id) state.relationSources = [...(state.relationSources || []), { message_id: result.user_message_id, content: text }].slice(-200);
    const optimisticQuoteButton = optimistic.querySelector('.quote-button');
    if (optimisticQuoteButton) optimisticQuoteButton.disabled = !result.user_message_id;
    if (!queued) input.value = '';
    const persistedImages = (result.attachments || []).filter((item) => item.media_id);
    optimistic._messageImages?.forEach((image, index) => {
      const mediaId = persistedImages[index]?.media_id;
      if (mediaId) loadMessageImage(image, mediaId);
    });
    if (!queued) state.attachments = [];
    renderAttachmentList();
    if (!queued) clearQuote();
    if (!queued) clearSurfShare();
    rememberRecentChatAttachments(pendingAttachments, payload.personaId);
    const willSplitParts = isChatBubbleSplitEnabled()
      && Array.isArray(result.reply_parts) && result.reply_parts.length > 1;
    const liveCommitted = streamSplitter ? streamSplitter.committedParts() : [];
    const liveFallback = Boolean(streamSplitter?.isLiveFallback?.()) || revealedLiveStream;
    let matchedPrefix = 0;
    if (willSplitParts && !liveFallback && liveCommitted.length > 0) {
      while (
        matchedPrefix < liveCommitted.length
        && matchedPrefix < result.reply_parts.length
        && liveCommitted[matchedPrefix] === result.reply_parts[matchedPrefix]
      ) {
        matchedPrefix += 1;
      }
    }
    const minGapMs = window.whaleChatDelivery?.MIN_LIVE_BUBBLE_GAP_MS ?? 360;
    const elapsedSinceLivePop = matchedPrefix > 0 && streamSplitter?.lastPopAt?.()
      ? Math.max(0, Date.now() - streamSplitter.lastPopAt())
      : minGapMs;
    const initialDelayMs = matchedPrefix > 0 ? Math.max(0, minGapMs - elapsedSinceLivePop) : 0;
    const shouldAnimateReply = liveFallback
      ? (willSplitParts && matchedPrefix > 0)
      : (willSplitParts || liveCommitted.length === 0);
    const assistantRow = appendMessage('assistant', result.text, result.created_at, result.message_id,
      null, [], { emotion: result.emotion || '', replyParts: result.reply_parts, memoryNotice: result.memory_notice, webLookup: result.web_lookup, stickerId: result.sticker_id, stickerNotice: result.sticker_notice, replyProtocol: result.reply_protocol,
        replaceRow: pendingRow, animate: shouldAnimateReply,
        alreadyShownCount: matchedPrefix, initialDelayMs,
        current: () => replyPersona === state.personaId && replyGeneration === state.historyGeneration });
    if (result.work_receipt) assistantRow.append(window.whaleR24Work.render(document,result.work_receipt));
    if (result.memory_proposal) renderMemoryProposal(assistantRow, result.memory_proposal, payload.personaId);
    if (result.capability) window.WhaleCapabilities?.render(assistantRow, result.capability, payload.personaId);
    if (result.agent_task && (result.agent_task.prompt || result.agent_task.action === 'cancel') && window.whaleAgentDrawer?.dispatchFromChat) {
      const dispatchSpec = result.agent_task;
      const dispatchUserText = text;
      const dispatchMode = payload.mode;
      const collected = collectAgentAttachments(pendingAttachments);
      const dispatchImages = collected.images;
      const dispatchFiles = resolveAgentDispatchFiles(pendingAttachments, replyPersona);
      const dispatchChatContext = buildAgentChatContext(dispatchUserText, pendingAttachments);
      const executeAndNarrate = async (targetChoice) => {
        const chosenAction = targetChoice.action ?? (dispatchSpec.action || '');
        if (chosenAction === 'cancel') {
          const cancelRes = await window.whaleAgentDrawer.dispatchFromChat({
            action: 'cancel',
            sessionId: targetChoice.sessionId ?? (dispatchSpec.sessionId || ''),
            personaId: replyPersona,
            chatContext: dispatchChatContext,
          });
          showToast(cancelRes?.stopped ? '已中断后台 Agent 任务' : '当前没有运行中的 Agent 任务');
          return;
        }
        const runRes = await window.whaleAgentDrawer.dispatchFromChat({
          prompt: dispatchSpec.prompt,
          cwd: targetChoice.cwd ?? (dispatchSpec.cwd || ''),
          sessionId: targetChoice.sessionId ?? (dispatchSpec.sessionId || ''),
          action: chosenAction,
          title: targetChoice.title ?? (dispatchSpec.title || ''),
          personaId: replyPersona,
          chatContext: dispatchChatContext,
          images: dispatchImages,
          attachments: dispatchFiles,
        });
        if (runRes?.interjected === true || runRes?.action === 'cancel') return;
        // Layer-3 safety fallback: if host guard rejects unknown_session or cwd_mismatch, show picker!
        if (!runRes?.ok && (runRes?.code === 'unknown_session' || runRes?.code === 'cwd_mismatch')) {
          renderWorkspacePicker(runRes.error || '请确认要派发的目标工作区：');
          return;
        }
        const task = runRes?.task || {
          status: runRes?.ok ? 'completed' : 'failed',
          prompt: dispatchSpec.prompt,
          cwd: dispatchSpec.cwd || '',
          steps: [],
          output: '',
          error: runRes?.error || '',
        };
        const narratePending = replyPersona === state.personaId
          ? window.whaleChatDelivery?.waiting(document, $('message-list'), activePersonaName(), '正在整理汇报…')
          : null;
        if (narratePending && window.whaleChatScroll.shouldFollowChatAppend($('message-list'))) {
          $('message-list').scrollTop = $('message-list').scrollHeight;
        }
        let narrated = null;
        try {
          narrated = await window.whaleApp.narrateAgentResult?.({
            personaId: replyPersona,
            mode: dispatchMode,
            userPrompt: dispatchUserText,
            agentPrompt: dispatchSpec.prompt,
            status: task.status,
            cwd: task.cwd || '',
            output: task.output || '',
            error: task.error || '',
            steps: task.steps || [],
          });
        } catch {
          narrated = null;
        }
        const replyText = narrated?.ok && narrated.text
          ? narrated.text
          : (task.output || task.error || 'Agent 任务已结束，可展开下方回执查看详情。');
        if (replyPersona === state.personaId) {
          const narratedRow = appendMessage(
            'assistant',
            replyText,
            narrated?.created_at || (Date.now() / 1000),
            narrated?.message_id || '',
            null,
            [],
            { emotion: narrated?.emotion || 'calm', replyParts: narrated?.reply_parts, animate: true, replaceRow: narratePending || undefined, current: () => replyPersona === state.personaId },
          );
          const receiptEl = window.whaleAgentDrawer.buildReceiptElement?.(task);
          if (receiptEl && narratedRow) {
            const bubble = narratedRow.querySelector('.bubble') || narratedRow;
            bubble.append(receiptEl);
          }
          if (narrated?.companion_life) {
            renderCompanionLife({ ok: true, ...narrated.companion_life });
          } else {
            void refreshCompanionLife(replyPersona);
          }
        } else {
          narratePending?.remove();
          if (typeof showToast === 'function') {
            showToast('Agent 任务已完成，鲸鱼娘已将结果记入原角色对话');
          }
        }
      };

      const renderWorkspacePicker = (headingText) => {
        const sessions = window.whaleAgentDrawer.getRoutingSessions?.() || [];
        const box = document.createElement('div');
        box.className = 'chat-agent-picker';
        const titleEl = document.createElement('div');
        titleEl.className = 'chat-agent-picker-title';
        titleEl.textContent = headingText || '为防发错工作区，请点选这项任务要交给哪个项目会话：';
        const actions = document.createElement('div');
        actions.className = 'chat-agent-picker-actions';
        const lockButtons = (chosenLabel) => {
          for (const b of actions.querySelectorAll('button')) b.disabled = true;
          titleEl.textContent = chosenLabel;
        };
        for (const sess of sessions) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'chat-agent-picker-btn';
          btn.textContent = `发给：${sess.title}`;
          btn.title = sess.cwd;
          btn.addEventListener('click', () => {
            lockButtons(`已派发到「${sess.title}」（${sess.cwd}）`);
            void executeAndNarrate({ action: 'resume', sessionId: sess.id, cwd: '' });
          });
          actions.append(btn);
        }
        const newBtn = document.createElement('button');
        newBtn.type = 'button';
        newBtn.className = 'chat-agent-picker-btn';
        newBtn.textContent = '＋ 新建独立会话';
        newBtn.addEventListener('click', () => {
          lockButtons('已新建独立会话并派发任务');
          void executeAndNarrate({ action: 'new', sessionId: '', cwd: dispatchSpec.cwd || '', title: dispatchSpec.title || '' });
        });
        actions.append(newBtn);

        const skipBtn = document.createElement('button');
        skipBtn.type = 'button';
        skipBtn.className = 'chat-agent-picker-btn';
        skipBtn.textContent = '暂不执行';
        skipBtn.addEventListener('click', () => lockButtons('已取消本次派发'));
        actions.append(skipBtn);

        box.append(titleEl, actions);
        const bubble = assistantRow?.querySelector('.bubble') || assistantRow;
        bubble?.append(box);
      };

      if (dispatchSpec.action === 'clarify' || dispatchSpec.confidence === 'low') {
        renderWorkspacePicker('为防发错工作区，请点选要派发给哪个项目会话：');
      } else {
        void executeAndNarrate({});
      }
    }
    renderRelationship(result.relationship);
    if (result.history_warning) showToast(result.history_warning);
    else if (result.memory_warning && !result.reply_protocol) showToast(result.memory_warning);
    if (window.whaleChatPresentation.memoryNotice(result.memory_notice)) void petActivity('idle', undefined, false, source);
    else publishReplyExpression(result, source);
    if (!window.whaleChatPresentation.memoryNotice(result.memory_notice)
        && state.preferences?.ttsAutoRead && !state.preferences?.ttsMuted
        && !state.preferences?.ttsDoNotDisturb) {
      const speechButton = assistantRow.querySelector('.speech-button');
      if (speechButton) void speakMessage(speechButton, String(result.text || ''), {
        automatic: true, mode: $('chat-mode').value, emotion: result.emotion || '', source,
      });
    }
  } catch {
    pendingRow?.remove();
    if (queued) optimistic.classList.add('send-failed'); else optimistic.remove();
    if (samePetSource(source)) void petActivity('error', undefined, false, source);
    $('chat-error').textContent = '应用与机器人服务断开了。请先查看运行状态。';
    $('chat-error').hidden = false;
    renderRelationship(state.relationship);
    return false;
  } finally {
    state.busy = false;
    void window.whaleR27Daily?.refreshSettings();
    state.burstSending = false;
    $('chat-mode').disabled = Boolean((false) || state.relationship?.shared_settings?.configured);
    $('chat-relation-enabled').disabled = false;
    $('send-button').disabled = false;
    $('chat-input').disabled = false;
    setAttachmentBusy(state.uploading);
    state.chatBurst?.touch();
    $('send-button').innerHTML = '<span>发送</span><span aria-hidden="true">↗</span>';
    input.focus();
  }
  return true;
}

async function retryBackend() {
  const buttons = [$('retry-backend'), $('retry-backend-settings')].filter(Boolean);
  buttons.forEach((button) => { button.disabled = true; button.textContent = '启动中…'; });
  $('console-offline').hidden = false;
  const stateUpdate = await window.whaleApp.retry();
  updateStatus({ backendReady: stateUpdate.ready, error: stateUpdate.error });
  buttons.forEach((button, index) => {
    button.disabled = false;
    button.textContent = index === 0 ? '重试连接' : '重试机器人服务';
  });
  if (stateUpdate.ready) showToast('机器人服务已连接');
  else showToast(stateUpdate.error || '启动失败，请查看日志');
}

document.querySelectorAll('.nav-item[data-page]').forEach((button) => button.addEventListener('click', () => setPage(button.dataset.page)));
$('refresh-personas').addEventListener('click', () => { void refreshPersonas(); });
$('import-legacy-persona-memory').addEventListener('click', async () => {
  const button = $('import-legacy-persona-memory');
  button.disabled = true;
  try {
    const result = await window.whaleApp.importLegacyPersonaMemory();
    if (result?.canceled) return;
    if (!result?.ok) { showToast(result?.error || '导入失败。'); return; }
    showToast(result.restarted ? '已导入旧项目人设与记忆，服务已重启。' : '已导入文件；服务未就绪，请重启应用后查看。');
    await Promise.all([refreshState(), loadHistory()]);
  } catch {
    showToast('导入失败，请检查应用日志。');
  } finally {
    button.disabled = false;
  }
});
$('open-chat-screen').addEventListener('click', () => { setPage('computer'); $('computer-work-setup').open = true; $('chat-screen-panel').open = true; $('computer-work-settings').showModal(); setScreenMode('observe'); refreshScreenDisplays(); });
$('chat-screen-panel').addEventListener('toggle', () => {
  const open = $('chat-screen-panel').open;
  $('open-chat-screen').setAttribute('aria-expanded', String(open));
  if (open) {
    if (state.screenMode === 'observe') refreshScreenDisplays();
    else if ($('computer-advanced').open) refreshComputerWindows();
  }
  else { discardScreenCapture(); clearComputerPreview(); }
});
$('computer-advanced').addEventListener('toggle', () => {
  if ($('computer-advanced').open && !state.computerRunning && !computerTaskUI.active) refreshComputerWindows();
});
$('refresh-computer-windows').addEventListener('click', refreshComputerWindows);
$('computer-window').addEventListener('change', () => {
  clearComputerPreview('目标窗口已更改；请重新截取并预览。');
  $('capture-computer-window').disabled = !$('computer-window').value || state.computerBusy || state.computerRunning;
});
$('capture-computer-window').addEventListener('click', captureComputerWindow);
$('start-computer-assist').addEventListener('click', startComputerAssist);
$('stop-computer-assist').addEventListener('click', stopComputerAssist);
$('pause-computer-assist').addEventListener('click', async () => {
  const result = await window.whaleApp.pauseComputerAssist();
  if (!result?.ok) showToast(result?.error || '暂停未完成。');
  await syncComputerAssistStatus();
});
$('resume-computer-assist').addEventListener('click', async () => {
  const result = await window.whaleApp.resumeComputerAssist();
  if (!result?.ok) showToast(result?.error || '继续未完成。');
  await syncComputerAssistStatus();
});
document.querySelectorAll('[data-screen-mode]').forEach((button) => {
  button.addEventListener('click', () => {
    if (computerTaskUI.active || state.computerRunning) { showToast('请先停止电脑任务，再切换输入用途。'); return; }
    if (button.dataset.screenMode === 'operate') {
      $('computer-input-mode').value = 'operate';
      $('computer-input-mode').dispatchEvent(new Event('change'));
    } else { void refreshScreenDisplays(); }
    setScreenMode(button.dataset.screenMode);
  });
});
setScreenMode('operate');
$('chat-screen-panel').open = true;
$('computer-work-form').addEventListener('submit', event => { event.preventDefault(); void computerTaskUI.submit(); });
$('computer-question-continue').addEventListener('click', () => {
  if ($('computer-target-choice').hidden || !$('computer-target-choice').value) { showToast('请先选择这次任务的目标。'); return; }
  void computerTaskUI.submit();
});
$('computer-work-input').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void computerTaskUI.submit(); }
});
for (const id of ['computer-task', 'computer-max-steps', 'computer-max-seconds']) {
  $(id).addEventListener('input', updateComputerStartEnabled);
}
// Persist the step/second budget: the inputs used to reset to the first-run defaults on every
// reload, which silently discarded a budget the user had deliberately raised.
const persistComputerBudget = () => {
  const value = { steps: Number($('computer-max-steps').value), seconds: Number($('computer-max-seconds').value) };
  let result;
  try { result = window.whaleComputerBudget.save(localStorage, value); }
  catch { result = { ok: false, error: '本机设置无法保存，本次输入仍可使用。' }; }
  $('computer-budget-status').textContent = result.ok
    ? `已保存：${value.steps} 步 / ${value.seconds} 秒；新任务生效` : result.error;
  for (const [id, number, maximum] of [['computer-max-steps', value.steps, 40], ['computer-max-seconds', value.seconds, 600]]) {
    $(id).setAttribute('aria-invalid', String(!Number.isInteger(number) || number < 1 || number > maximum));
    $(id).setAttribute('aria-describedby', 'computer-budget-status');
  }
  updateComputerStartEnabled();
};
$('computer-budget-save').addEventListener('click', persistComputerBudget);
for (const id of ['computer-max-steps', 'computer-max-seconds']) {
  $(id).addEventListener('change', persistComputerBudget);
  $(id).addEventListener('input', () => { $('computer-budget-status').textContent = '编辑中；失去焦点自动保存，也可点击保存设置。已启动任务不受影响。'; });
}
try {
  const savedBudget = window.whaleComputerBudget.read(localStorage);
  $('computer-max-steps').value = String(savedBudget.steps);
  $('computer-max-seconds').value = String(savedBudget.seconds);
  $('computer-budget-status').textContent = `${savedBudget.steps} 步 / ${savedBudget.seconds} 秒；修改后自动保存，新任务生效`;
  updateComputerStartEnabled();
} catch { /* corrupted storage falls back to the first-run defaults */ }
document.querySelectorAll('[data-prompt]').forEach((button) => button.addEventListener('click', () => {
  $('chat-input').value = button.dataset.prompt;
  $('chat-input').focus();
}));
function renderBurstState(value) {
  const box = $('chat-burst-status');
  if (!box) return;
  const pending = value.count > 0;
  box.hidden = !pending && !value.running;
  $('chat-burst-label').textContent = value.paused && pending ? '上一批未确认，待发消息已暂停'
    : value.running ? (pending ? `${value.count}条留在下一批，你可以继续输入` : '正在回复，你可以继续发送')
    : value.draft || value.composing ? `${value.count}条待发，等你输入完` : `${value.count}条待发，稍等一起回复`;
  const now = $('chat-burst-now');
  now.hidden = !pending; now.disabled = value.running || value.draft || value.composing;
  now.textContent = value.paused ? '继续待发' : '立即回复';
  $('chat-burst-cancel').hidden = !pending;
  $('chat-mode').disabled = Boolean((pending || state.busy) || state.relationship?.shared_settings?.configured);
  $('chat-relation-enabled').disabled = pending || state.busy;
  setAttachmentBusy(state.uploading);
  $('chat-input').disabled = state.relationBusy === true;
  $('send-button').disabled = state.relationBusy || state.uploading || state.attachmentDeletions > 0;
}

function flushBurstIfLeaving() {
  const burst = state.chatBurst;
  if (!burst) return;
  const inputEl = $('chat-input');
  if (!inputEl?.value?.trim()) burst.input('', false);
  const st = burst.state();
  if (st.count > 0 && !st.running && !st.paused && !st.draft && !st.composing) {
    void burst.flush();
  }
}

state.chatBurst = window.whaleChatBurst?.createBurst({
  canSend: () => !state.busy && !state.relationBusy && !state.uploading && !state.attachments.length && !state.attachmentDeletions,
  context: () => state.personaId, maxSingleChars: 8000,
  accept: items => {
    const quotedIds = new Set(
      items.filter(item => item.quote).map(item => String(item.quote.messageId || item.quote.text || '')),
    );
    if (quotedIds.size > 1) return false;
    const surfCardKeys = new Set(
      items.filter(item => item.surfCard).map(item => String(item.surfCard.item_id || item.surfCard.id || item.surfCard.title || '')),
    );
    if (surfCardKeys.size > 1) return false;
    const all = [];
    for (const item of items) for (const attachment of item.attachments) {
      if (validateAttachmentCandidate(all, attachment)) return false;
      all.push(attachment);
    }
    return true;
  },
  dispatch: items => {
    let image = 0, file = 0;
    const parts = items.map(item => item.text).filter(Boolean);
    const grouped = items.map(item => ({ text: item.text,
      images: item.attachments.filter(a => a.kind === 'image').map(() => image++),
      files: item.attachments.filter(a => a.kind !== 'image').map(() => file++) }));
    return sendMessage(null, { parts, userParts: image || file ? grouped : parts,
      rows: items.map(item => item.row), attachments: items.flatMap(item => item.attachments),
      quote: (items.find(item => item.quote)?.quote) || null,
      surfCard: (items.find(item => item.surfCard)?.surfCard) || null });
  },
  changed: renderBurstState,
});

const RECENT_CHAT_ATTACHMENT_TTL_MS = 5 * 60 * 1000;
let recentChatAttachments = { personaId: '', ts: 0, files: [] };

function resetRecentChatAttachments() {
  recentChatAttachments = { personaId: '', ts: 0, files: [] };
}

function resolveLocalFilePath(file) {
  if (!file) return '';
  try {
    if (typeof window.whaleApp?.getPathForFile === 'function') {
      return String(window.whaleApp.getPathForFile(file) || '').trim();
    }
  } catch { /* ignore */ }
  return typeof file.path === 'string' ? file.path.trim() : '';
}

function collectAgentAttachments(attachments) {
  const list = Array.isArray(attachments) ? attachments : [];
  const images = [];
  const files = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (item.kind === 'image') {
      if (item.data_url) {
        images.push({ data_url: item.data_url, name: item.name || '', localPath: item.localPath || '' });
      }
      if (item.localPath) {
        files.push({
          attachmentId: '',
          name: item.name || 'image',
          kind: 'image',
          size: Number(item.size) || 0,
          localPath: String(item.localPath || '').trim(),
        });
      }
      continue;
    }
    files.push({
      attachmentId: String(item.attachment_id || item.attachmentId || '').trim(),
      name: String(item.name || '未命名文件').trim(),
      kind: String(item.kind || 'document').trim() || 'document',
      size: Number(item.size) || 0,
      localPath: String(item.localPath || resolveLocalFilePath(item.file) || '').trim(),
    });
  }
  return { images, files };
}

function rememberRecentChatAttachments(attachments, personaId) {
  const nonImages = collectAgentAttachments(attachments).files.filter((f) => f.kind !== 'image');
  if (!nonImages.length) return;
  recentChatAttachments = {
    personaId: String(personaId || ''),
    ts: Date.now(),
    files: nonImages.slice(0, 8),
  };
}

function resolveAgentDispatchFiles(attachments, personaId) {
  const current = collectAgentAttachments(attachments).files;
  const hasCurrentFile = current.some((f) => f.kind !== 'image');
  if (!hasCurrentFile
      && recentChatAttachments.personaId === String(personaId || '')
      && recentChatAttachments.files.length > 0
      && (Date.now() - recentChatAttachments.ts) <= RECENT_CHAT_ATTACHMENT_TTL_MS) {
    return [...current, ...recentChatAttachments.files.map((f) => ({ ...f, carriedOver: true }))].slice(0, 8);
  }
  return current.slice(0, 8);
}

function buildAgentChatContext(baseText, attachments) {
  const files = (Array.isArray(attachments) ? attachments : []).filter((item) => item && item.kind !== 'image');
  if (!files.length) return String(baseText || '');
  const lines = files.slice(0, 8).map((item) => {
    const name = String(item.name || '未命名文件').trim();
    const localPath = String(item.localPath || resolveLocalFilePath(item.file) || '').trim();
    return localPath ? `- ${name}（本地路径：${localPath}）` : `- ${name}`;
  });
  const suffix = `\n\n[随消息附带的非图片文件]\n${lines.join('\n')}`;
  return `${String(baseText || '')}${suffix}`.slice(0, 1500);
}

const agentMentionState = {
  open: false,
  items: [],
  activeIndex: 0,
  tokenStart: -1,
  tokenEnd: -1,
  selected: null,
  polishing: false,
  originalDraft: '',
};

function resetAgentMentionPolishState() {
  agentMentionState.originalDraft = '';
  const undoBtn = $('undo-polish-agent-mention');
  if (undoBtn) undoBtn.hidden = true;
}

function clearSelectedAgentMention() {
  agentMentionState.selected = null;
  resetAgentMentionPolishState();
  const bar = $('chat-agent-mention-bar');
  if (bar) bar.hidden = true;
}

function setSelectedAgentMention(target) {
  agentMentionState.selected = target || null;
  resetAgentMentionPolishState();
  const bar = $('chat-agent-mention-bar');
  const label = $('chat-agent-mention-label');
  const sub = $('chat-agent-mention-sub');
  const polishBtn = $('polish-agent-mention');
  if (!bar) return;
  if (!target) {
    bar.hidden = true;
    return;
  }
  if (label) label.textContent = target.barLabel || `直派 Agent · ${target.label}`;
  if (sub) sub.textContent = target.sub || '';
  if (polishBtn) polishBtn.hidden = target.action === 'cancel';
  bar.hidden = false;
}

async function polishSelectedAgentMention() {
  if (agentMentionState.polishing) return;
  const target = agentMentionState.selected;
  const input = $('chat-input');
  const draft = String(input?.value || '').trim();
  if (!target || target.action === 'cancel') return;
  if (!draft) {
    showToast('先写一句你想让 Agent 干的事，再点「✨ 润色」。');
    input?.focus({ preventScroll: true });
    return;
  }
  const polishBtn = $('polish-agent-mention');
  const undoBtn = $('undo-polish-agent-mention');
  agentMentionState.polishing = true;
  if (polishBtn) {
    polishBtn.disabled = true;
    polishBtn.textContent = '润色中…';
  }
  try {
    const res = await window.whaleApp.polishAgentPrompt?.({
      personaId: state.personaId || '',
      draft,
      targetLabel: target.label || '',
      cwd: target.cwd || '',
      attachments: state.attachments
        .filter((item) => item && item.kind !== 'image')
        .map((item) => ({ name: item.name || '', localPath: item.localPath || item.file?.path || '' })),
    });
    if (res?.ok && res.polished && input) {
      if (!agentMentionState.originalDraft) agentMentionState.originalDraft = draft;
      input.value = res.polished;
      const targetHeight = Math.max(76, Math.min(240, input.scrollHeight + 6));
      input.style.height = `${targetHeight}px`;
      if (undoBtn) undoBtn.hidden = false;
      state.chatBurst?.input(res.polished, false);
      input.focus({ preventScroll: true });
      input.setSelectionRange(res.polished.length, res.polished.length);
      showToast('已由大脑润色填回输入框，确认后按回车派发（点「↩ 原话」可还原）。');
    } else {
      showToast(res?.error || '润色暂时不可用，可直接按回车派发原话。');
    }
  } catch {
    showToast('润色请求失败，可直接按回车派发原话。');
  } finally {
    agentMentionState.polishing = false;
    if (polishBtn) {
      polishBtn.disabled = false;
      polishBtn.textContent = '✨ 润色';
    }
  }
}

function closeAgentMentionMenu() {
  agentMentionState.open = false;
  agentMentionState.items = [];
  agentMentionState.activeIndex = 0;
  agentMentionState.tokenStart = -1;
  agentMentionState.tokenEnd = -1;
  const menu = $('chat-agent-mention-menu');
  if (menu) {
    menu.hidden = true;
    menu.textContent = '';
  }
}

function buildAgentMentionCandidates(query) {
  const q = String(query || '').trim().toLowerCase();
  const drawer = window.whaleAgentDrawer;
  const st = drawer?.getState?.() || null;
  const sessions = drawer?.getRoutingSessions?.() || [];
  const running = sessions.find((s) => s && s.isRunning);
  const current = sessions.find((s) => s && s.isCurrent) || sessions[0] || null;
  const items = [];

  if (running) {
    items.push({
      id: `interject:${running.id}`,
      icon: '⚡',
      label: `插话补充 · ${running.title || '当前任务'}`,
      barLabel: `插话 Agent · ${running.title || '当前任务'}`,
      sub: running.cwd || '',
      desc: running.runningPrompt ? `正在执行：${running.runningPrompt}` : (running.cwd || '中断当前步并按新指令继续'),
      badge: '运行中',
      action: 'interject',
      sessionId: running.id,
      cwd: running.cwd || '',
      title: running.title || '',
      keywords: `agent 工作 插话 补充 改 ${running.title || ''}`,
    });
    items.push({
      id: `cancel:${running.id}`,
      icon: '⏹',
      label: `停止当前任务 · ${running.title || '运行中'}`,
      barLabel: '',
      sub: '',
      desc: '立即中断正在运行的后台 Agent 任务',
      badge: '停止',
      danger: true,
      action: 'cancel',
      sessionId: running.id,
      cwd: running.cwd || '',
      title: running.title || '',
      keywords: `agent 停止 取消 stop cancel 别跑了 ${running.title || ''}`,
    });
  }

  items.push({
    id: 'agent:default',
    icon: '⚡',
    label: current ? `Agent（当前：${current.title}）` : 'Agent（默认工作区）',
    barLabel: current ? `直派 Agent · ${current.title}` : '直派 Agent · 默认工作区',
    sub: current?.cwd || st?.config?.cwd || '',
    desc: current?.cwd || st?.config?.cwd || '直接派发给后台工作 Agent，不绕聊天模型',
    badge: st?.hasApiKey ? '直派' : '需配Key',
    action: current ? 'resume' : 'new',
    sessionId: current?.id || '',
    cwd: current?.cwd || '',
    title: current?.title || '',
    keywords: `agent 工作 干活 默认 dsh ${current?.title || ''}`,
  });

  for (const sess of sessions) {
    if (!sess || !sess.id || sess.id === current?.id) continue;
    items.push({
      id: `sess:${sess.id}`,
      icon: '📁',
      label: sess.title || '项目会话',
      barLabel: `直派 Agent · ${sess.title || '项目会话'}`,
      sub: sess.cwd || '',
      desc: sess.lastSummary ? `${sess.cwd || ''} · ${sess.lastSummary}` : (sess.cwd || ''),
      badge: sess.isRunning ? '运行中' : '项目',
      action: sess.isRunning ? 'interject' : 'resume',
      sessionId: sess.id,
      cwd: sess.cwd || '',
      title: sess.title || '',
      keywords: `${sess.title || ''} ${sess.cwd || ''} ${sess.lastSummary || ''} 项目`,
    });
  }

  items.push({
    id: 'agent:new',
    icon: '＋',
    label: '新建独立工作区任务',
    barLabel: '直派 Agent · 新建任务',
    sub: st?.config?.cwd || '',
    desc: '新开一个独立会话，不串入旧项目上下文',
    badge: '新会话',
    action: 'new',
    sessionId: '',
    cwd: '',
    title: '',
    keywords: 'agent 新建 新项目 new workspace',
  });

  if (!q) return items;
  return items.filter((item) => {
    const hay = `${item.label} ${item.desc} ${item.keywords || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderAgentMentionMenu() {
  const menu = $('chat-agent-mention-menu');
  if (!menu) return;
  if (!agentMentionState.open || !agentMentionState.items.length) {
    menu.hidden = true;
    menu.textContent = '';
    return;
  }
  menu.textContent = '';
  const header = document.createElement('div');
  header.className = 'agent-mention-header';
  header.textContent = '选择工作目标（↑↓ 选择，Enter/Tab 确认，Esc 关闭）';
  menu.append(header);

  agentMentionState.items.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'option';
    btn.className = 'agent-mention-item'
      + (idx === agentMentionState.activeIndex ? ' is-active' : '')
      + (item.danger ? ' is-danger' : '');
    btn.setAttribute('aria-selected', idx === agentMentionState.activeIndex ? 'true' : 'false');

    const icon = document.createElement('span');
    icon.className = 'agent-mention-item-icon';
    icon.textContent = item.icon;

    const body = document.createElement('span');
    body.className = 'agent-mention-item-body';
    const titleEl = document.createElement('span');
    titleEl.className = 'agent-mention-item-title';
    titleEl.textContent = item.label;
    const descEl = document.createElement('span');
    descEl.className = 'agent-mention-item-desc';
    descEl.textContent = item.desc;
    body.append(titleEl, descEl);

    btn.append(icon, body);
    if (item.badge) {
      const badge = document.createElement('span');
      badge.className = 'agent-mention-item-badge';
      badge.textContent = item.badge;
      btn.append(badge);
    }

    btn.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      applyAgentMentionChoice(item);
    });
    menu.append(btn);
  });
  menu.hidden = false;
  const activeEl = menu.querySelector('.agent-mention-item.is-active');
  activeEl?.scrollIntoView?.({ block: 'nearest' });
}

function applyAgentMentionChoice(item) {
  const input = $('chat-input');
  if (input && agentMentionState.tokenStart >= 0 && agentMentionState.tokenEnd >= agentMentionState.tokenStart) {
    const val = input.value;
    const before = val.slice(0, agentMentionState.tokenStart);
    const after = val.slice(agentMentionState.tokenEnd).replace(/^\s+/, '');
    const joined = before && after ? `${before.trimEnd()} ${after}` : `${before}${after}`;
    input.value = joined;
    const pos = before.length;
    input.setSelectionRange?.(pos, pos);
    state.chatBurst?.input(input.value.trim(), false);
  }
  closeAgentMentionMenu();

  if (item.action === 'cancel') {
    clearSelectedAgentMention();
    void window.whaleAgentDrawer?.dispatchFromChat?.({
      action: 'cancel',
      sessionId: item.sessionId || '',
      personaId: state.personaId,
    }).then((res) => {
      showToast(res?.stopped ? '已中断后台 Agent 任务' : '当前没有运行中的 Agent 任务');
    });
    input?.focus({ preventScroll: true });
    return;
  }

  const st = window.whaleAgentDrawer?.getState?.();
  if (!st?.hasApiKey) {
    showToast('请先在右侧 Agent 抽屉「设置」里填写 API Key');
    window.whaleAgentDrawer?.setTab?.('settings');
    window.whaleAgentDrawer?.open?.();
    return;
  }
  setSelectedAgentMention(item);
  input?.focus({ preventScroll: true });
}

function refreshAgentMentionFromInput() {
  const input = $('chat-input');
  if (!input || state.page !== 'chat') return closeAgentMentionMenu();
  const caret = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
  const before = input.value.slice(0, caret);
  const match = /(?:^|\s)@([^\s@]{0,24})$/.exec(before);
  if (!match) {
    closeAgentMentionMenu();
    return;
  }
  const atPos = before.lastIndexOf('@');
  const query = match[1] || '';
  const items = buildAgentMentionCandidates(query);
  if (!items.length) {
    closeAgentMentionMenu();
    return;
  }
  agentMentionState.open = true;
  agentMentionState.items = items;
  agentMentionState.activeIndex = Math.min(agentMentionState.activeIndex, items.length - 1);
  agentMentionState.tokenStart = atPos;
  agentMentionState.tokenEnd = caret;
  renderAgentMentionMenu();
}

async function dispatchDirectAgentFromComposer(rawText, target, attachments) {
  const drawer = window.whaleAgentDrawer;
  if (!drawer?.dispatchFromChat) return false;
  const st = drawer.getState?.();
  if (!st?.hasApiKey) {
    showToast('请先在右侧 Agent 抽屉「设置」里填写 API Key');
    drawer.setTab?.('settings');
    drawer.open?.();
    return true;
  }
  const promptText = String(rawText || '').trim();
  if (!promptText && !attachments.length) {
    showToast('请输入要交给 Agent 的任务内容');
    return true;
  }
  const replyPersona = state.personaId;
  const dispatchMode = $('chat-mode')?.value || 'hybrid';
  const targetName = target.barLabel || '直派 Agent';
  const displayUserText = `[${targetName}] ${promptText || '请处理随消息附带的文件/图片'}`;
  const userRow = appendMessage('user', displayUserText, Date.now() / 1000, '', null, attachments, { scroll: true, animate: true });
  pulseSendButton();
  void window.whaleApp.logAgentDispatch?.({
    personaId: replyPersona,
    text: displayUserText,
  }).then((logRes) => {
    if (logRes?.ok && logRes.message_id && userRow) {
      userRow.dataset.messageId = logRes.message_id;
    }
  }).catch(() => {});

  const input = $('chat-input');
  if (input) input.value = '';
  state.attachments = [];
  clearQuote();
  clearSurfShare();
  clearSelectedAgentMention();
  renderAttachmentList();
  state.chatBurst?.input('', false);
  input?.focus({ preventScroll: true });

  rememberRecentChatAttachments(attachments, replyPersona);
  const collected = collectAgentAttachments(attachments);
  const dispatchImages = collected.images;
  const dispatchFiles = resolveAgentDispatchFiles(attachments, replyPersona);
  const dispatchChatContext = buildAgentChatContext(promptText, attachments);
  const effectivePrompt = promptText || '请查看随消息附带的文件或图片并给出处理结果。';

  showToast(`已直派给后台 Agent（${target.label || '当前工作区'}）`);
  const runRes = await drawer.dispatchFromChat({
    prompt: effectivePrompt,
    cwd: target.cwd || '',
    sessionId: target.sessionId || '',
    action: target.action || 'resume',
    title: target.title || '',
    personaId: replyPersona,
    chatContext: dispatchChatContext,
    images: dispatchImages,
    attachments: dispatchFiles,
  });
  if (runRes?.interjected === true || runRes?.action === 'cancel') return true;
  const task = runRes?.task || {
    status: runRes?.ok ? 'completed' : 'failed',
    prompt: effectivePrompt,
    cwd: target.cwd || '',
    steps: [],
    output: '',
    error: runRes?.error || '',
  };
  const narratePending = replyPersona === state.personaId
    ? window.whaleChatDelivery?.waiting(document, $('message-list'), activePersonaName(), '正在整理汇报…')
    : null;
  if (narratePending && window.whaleChatScroll.shouldFollowChatAppend($('message-list'))) {
    $('message-list').scrollTop = $('message-list').scrollHeight;
  }
  let narrated = null;
  try {
    narrated = await window.whaleApp.narrateAgentResult?.({
      personaId: replyPersona,
      mode: dispatchMode,
      userPrompt: promptText || displayUserText,
      agentPrompt: effectivePrompt,
      status: task.status,
      cwd: task.cwd || '',
      output: task.output || '',
      error: task.error || '',
      steps: task.steps || [],
    });
  } catch {
    narrated = null;
  }
  const replyText = narrated?.ok && narrated.text
    ? narrated.text
    : (task.output || task.error || 'Agent 任务已结束，可展开下方回执查看详情。');
  if (replyPersona === state.personaId) {
    const narratedRow = appendMessage(
      'assistant',
      replyText,
      narrated?.created_at || (Date.now() / 1000),
      narrated?.message_id || '',
      null,
      [],
      { emotion: narrated?.emotion || 'calm', replyParts: narrated?.reply_parts, animate: true, replaceRow: narratePending || undefined, current: () => replyPersona === state.personaId },
    );
    const receiptEl = drawer.buildReceiptElement?.(task);
    if (receiptEl && narratedRow) {
      const bubble = narratedRow.querySelector('.bubble') || narratedRow;
      bubble.append(receiptEl);
    }
    if (narrated?.companion_life) {
      renderCompanionLife({ ok: true, ...narrated.companion_life });
    } else {
      void refreshCompanionLife(replyPersona);
    }
  } else {
    narratePending?.remove();
    showToast('Agent 任务已完成，结果已记入原角色对话');
  }
  return true;
}

function submitChatInput(event) {
  event?.preventDefault();
  const burst = state.chatBurst, input = $('chat-input'), text = input.value.trim();
  if (burst?.state().composing || state.page !== 'chat' || state.relationBusy || state.uploading || state.attachmentDeletions) return;
  closeAgentMentionMenu();

  // Direct Agent dispatch via selected @ mention pill or explicit leading "@agent " / "@工作 "
  let directTarget = agentMentionState.selected;
  let directText = text;
  if (!directTarget) {
    const inlineMatch = /^@(?:agent|工作|dsh)\s+([\s\S]+)$/i.exec(text);
    if (inlineMatch) {
      const fallback = buildAgentMentionCandidates('')[0];
      if (fallback && fallback.action !== 'cancel') {
        directTarget = fallback;
        directText = inlineMatch[1].trim();
      }
    }
  }
  if (directTarget) {
    const attachments = state.attachments.map((item) => ({ ...item }));
    if (attachments.some((item) => item.kind !== 'image' && !item.attachment_id)) {
      return showToast('请先完成上传或移除未就绪附件。');
    }
    void dispatchDirectAgentFromComposer(directText, directTarget, attachments);
    return;
  }

  if (!burst) return sendMessage(event);
  const attachments = state.attachments.map(item => ({ ...item })), quote = state.quote ? { ...state.quote } : null;
  const surfCard = state.surfShare ? { ...state.surfShare } : null;
  if (!text && !attachments.length && !surfCard) return;
  if (attachments.some(item => item.kind !== 'image' && !item.attachment_id)) return showToast('请先完成上传或移除未就绪附件。');
  const row = appendMessage('user', text, Date.now() / 1000, '', quote, attachments, { scroll: true, surfCard, animate: true });
  row.classList.add('queued-user');
  if (!burst.enqueue(text, { row, attachments, quote, surfCard })) {
    row.remove(); return showToast('本批超过8条/4000字符或附件限额，同批最多引用一条历史消息或分享一张热点卡片；草稿已保留。');
  }
  pulseSendButton();
  state.attachments = []; clearQuote(); clearSurfShare(); renderAttachmentList();
  input.value = ''; burst.input('', false); input.focus();
}
window.whaleChatInteractions.installDrop({ document, target: $('chat-form'), accept: addDroppedFiles,
  unavailable: () => state.page !== 'chat' || state.relationBusy || state.uploading, toast: showToast });
$('chat-form').addEventListener('submit', submitChatInput);
$('chat-burst-now').addEventListener('click', () => {
  if (state.chatBurst.state().paused) state.chatBurst.resume();
  void state.chatBurst.flush();
});
$('chat-burst-cancel').addEventListener('click', () => {
  const cancelled = state.chatBurst.cancel();
  cancelled.forEach(item => item.row.remove());
  for (const attachment of cancelled.flatMap(item => item.attachments)) if (attachment.kind !== 'image' && attachment.attachment_id) {
    void window.whaleApp.deleteAttachment(attachment.attachment_id).then(result => {
      if (result?.ok !== true) showToast('待发已取消，附件清理未确认；未发送，未自动重试。');
    }).catch(() => showToast('待发已取消，附件清理未确认；未发送，未自动重试。'));
  }
});
$('chat-input').addEventListener('input', event => state.chatBurst?.input(event.target.value.trim(), event.isComposing === true));
$('chat-input').addEventListener('compositionstart', () => state.chatBurst?.input($('chat-input').value, true));
$('chat-input').addEventListener('compositionend', () => state.chatBurst?.input($('chat-input').value.trim(), false));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushBurstIfLeaving();
  else state.chatBurst?.touch();
});
window.addEventListener('blur', () => flushBurstIfLeaving());
window.addEventListener('focus', () => state.chatBurst?.touch());
window.addEventListener('beforeunload', () => state.chatBurst?.dispose());
$('video-preview-close').addEventListener('click', () => $('video-preview-dialog').close());
$('video-preview-dialog').addEventListener('close', closeVideoPreview);
$('image-preview-close')?.addEventListener('click', closeImagePreview);
$('image-preview-dialog')?.addEventListener('click', (event) => {
  if (event.target === $('image-preview-dialog') || event.target === $('image-preview-stage')) {
    closeImagePreview();
  }
});
$('image-preview-dialog')?.addEventListener('close', closeImagePreview);
$('background-task-submit').addEventListener('click', openBackgroundTaskConfirmation);
$('background-task-scope-check').addEventListener('change', (event) => {
  $('background-task-confirm').disabled = !event.currentTarget.checked;
});
$('background-task-confirm').addEventListener('click', submitBackgroundTask);
$('background-task-dismiss').addEventListener('click', () => {
  pendingBackgroundPrompt = '';
  $('background-task-dialog').close();
});
$('background-task-dialog').addEventListener('cancel', () => { pendingBackgroundPrompt = ''; });
$('cancel-background-task').addEventListener('click', async () => {
  const task = state.backgroundTasks[0];
  if (!task || !['queued', 'running', 'cancelling'].includes(task.status)) return;
  if (!window.confirm('将向 DSH 请求停止此任务。已经发生的文件更改不会自动回滚，是否继续？')) return;
  const button = $('cancel-background-task');
  button.disabled = true;
  button.textContent = '正在停止…';
  const result = await window.whaleApp.cancelBackgroundTask(task.id);
  if (!result?.ok) showToast(result?.error || '取消请求未送达。');
  else if (result.task?.cancel_acknowledged !== true) showToast(result.task?.error || 'DSH 没有确认收到停止请求。');
  await refreshBackgroundTasks();
});
$('chat-model-setup').addEventListener('click', () => {
  setPage('console');
  if (state.baseUrl) {
    const frame = $('console-frame');
    const theme = state.preferences?.theme || 'deepsea';
    frame.src = `${state.baseUrl}/console?surface=desktop&theme=${theme}#tab-core`;
    frame.dataset.consoleOrigin = `${state.baseUrl}/console?surface=desktop`;
    state.consoleLoaded = true;
  }
});
$('resize-chat-input').addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  const input = $('chat-input');
  composerResize = {
    pointerId: event.pointerId,
    startY: event.clientY,
    startHeight: input.getBoundingClientRect().height,
  };
  event.currentTarget.setPointerCapture(event.pointerId);
  event.preventDefault();
});
$('resize-chat-input').addEventListener('pointermove', (event) => {
  if (!composerResize || event.pointerId !== composerResize.pointerId) return;
  const maxHeight = Math.max(160, Math.min(360, Math.round(window.innerHeight * 0.46)));
  const height = Math.max(44, Math.min(maxHeight, composerResize.startHeight + composerResize.startY - event.clientY));
  $('chat-input').style.height = `${height}px`;
  $('resize-chat-input').setAttribute('aria-valuemax', String(maxHeight));
  $('resize-chat-input').setAttribute('aria-valuenow', String(Math.round(height)));
});
const stopComposerResize = () => { composerResize = null; };
$('resize-chat-input').addEventListener('pointerup', stopComposerResize);
$('resize-chat-input').addEventListener('pointercancel', stopComposerResize);
$('resize-chat-input').addEventListener('lostpointercapture', stopComposerResize);
$('resize-chat-input').addEventListener('dblclick', () => {
  $('chat-input').style.height = '44px';
  $('resize-chat-input').setAttribute('aria-valuenow', '44');
});
$('resize-chat-input').addEventListener('keydown', (event) => {
  const input = $('chat-input');
  const current = input.getBoundingClientRect().height;
  if (event.key === 'Home') {
    event.preventDefault();
    input.style.height = '44px';
    $('resize-chat-input').setAttribute('aria-valuenow', '44');
    return;
  }
  if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const maximum = Math.max(160, Math.min(360, Math.round(window.innerHeight * 0.46)));
  const next = Math.max(44, Math.min(maximum, current + (event.key === 'ArrowUp' ? 24 : -24)));
  input.style.height = `${next}px`;
  $('resize-chat-input').setAttribute('aria-valuenow', String(Math.round(next)));
  $('resize-chat-input').setAttribute('aria-valuemax', String(maximum));
});
$('clear-quote').addEventListener('click', clearQuote);
$('clear-surf-share')?.addEventListener('click', clearSurfShare);
$('clear-agent-mention')?.addEventListener('click', () => {
  clearSelectedAgentMention();
  $('chat-input')?.focus({ preventScroll: true });
});
$('polish-agent-mention')?.addEventListener('click', () => {
  void polishSelectedAgentMention();
});
$('undo-polish-agent-mention')?.addEventListener('click', () => {
  const input = $('chat-input');
  if (input && agentMentionState.originalDraft) {
    input.value = agentMentionState.originalDraft;
    state.chatBurst?.input(input.value.trim(), false);
    input.focus({ preventScroll: true });
  }
  resetAgentMentionPolishState();
});
$('attach-any').addEventListener('click', () => $('file-input').click());
$('image-input').addEventListener('change', async (event) => {
  await addImages(event.target.files);
  event.target.value = '';
});
$('file-input').addEventListener('change', async (event) => {
  await addDroppedFiles(event.target.files);
  event.target.value = '';
});
$('cancel-attachment-upload').addEventListener('click', cancelCurrentAttachmentUpload);
$('chat-input').addEventListener('paste', (event) => {
  const images = Array.from(event.clipboardData?.items || [])
    .filter((item) => item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter(Boolean);
  if (!images.length) return;
  event.preventDefault();
  const text = event.clipboardData?.getData('text/plain') || '';
  if (text) insertAtCaret(event.currentTarget, text);
  state.chatBurst?.input(event.currentTarget.value.trim(), event.isComposing === true);
  addImages(images);
});
$('chat-input').addEventListener('input', () => {
  refreshAgentMentionFromInput();
});
$('chat-input').addEventListener('click', () => {
  refreshAgentMentionFromInput();
});
$('chat-input').addEventListener('keydown', (event) => {
  if (agentMentionState.open && agentMentionState.items.length) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      agentMentionState.activeIndex = (agentMentionState.activeIndex + 1) % agentMentionState.items.length;
      renderAgentMentionMenu();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      agentMentionState.activeIndex = (agentMentionState.activeIndex - 1 + agentMentionState.items.length) % agentMentionState.items.length;
      renderAgentMentionMenu();
      return;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.isComposing) {
      event.preventDefault();
      const chosen = agentMentionState.items[agentMentionState.activeIndex];
      if (chosen) applyAgentMentionChoice(chosen);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeAgentMentionMenu();
      return;
    }
  }
  if (event.key === 'Backspace' && !$('chat-input').value && agentMentionState.selected) {
    event.preventDefault();
    clearSelectedAgentMention();
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    submitChatInput(event);
  }
});
document.addEventListener('click', (event) => {
  if (!agentMentionState.open) return;
  const menu = $('chat-agent-mention-menu');
  const input = $('chat-input');
  if (!menu?.contains(event.target) && event.target !== input) {
    closeAgentMentionMenu();
  }
});
$('open-pet').addEventListener('click', () => window.whaleApp.openPet());
$('open-pet-top').addEventListener('click', () => window.whaleApp.openPet());
$('console-open-settings').addEventListener('click', () => setPage('qq'));
$('restore-pet-clicks').addEventListener('click', async () => {
  const restored = await window.whaleApp.setPetClickThrough(false);
  showToast(restored ? '桌宠已恢复可点击' : '恢复失败，请从系统托盘关闭鼠标穿透');
});
$('screen-display').addEventListener('change', () => {
  discardScreenCapture('目标显示器已更改；旧截图已清除。');
  $('capture-screen').disabled = !$('screen-display').value || state.screenBusy;
});
$('uia-window').addEventListener('change', () => {
  state.uiaSnapshotId = '';
  clearUiaTextEntry();
  window.whaleApp.discardWindowSnapshot().catch(() => {});
  $('uia-results').hidden = true;
  $('inspect-uia-window').disabled = !$('uia-window').value || state.uiaBusy;
});
$('refresh-uia-windows').addEventListener('click', refreshInspectableWindows);
$('inspect-uia-window').addEventListener('click', inspectSelectedWindow);
$('uia-text-value').addEventListener('input', () => {
  const text = $('uia-text-value').value;
  $('write-uia-text').disabled = !state.uiaSnapshotId || !state.uiaTextRef || !text.trim()
    || text.length > 280 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
    || state.uiaActionBusy;
});
$('write-uia-text').addEventListener('click', writeSelectedUiaText);
$('refresh-screen-displays').addEventListener('click', refreshScreenDisplays);
$('capture-screen').addEventListener('click', captureSelectedScreen);
$('analyze-screen').addEventListener('click', async () => {
  if (!state.screenCaptureId || state.screenAnalyzeBusy) return;
  const captureId = state.screenCaptureId;
  const question = $('screen-question').value.trim();
  const allowDesktopTools = false;
  if (question.length > 1000) {
    setScreenStatus('分析问题最多 1000 个字符。', true);
    return;
  }
  state.screenAnalyzeBusy = true;
  $('analyze-screen').disabled = true;
  $('capture-screen').disabled = true;
  $('refresh-screen-displays').disabled = true;
  $('clear-screen-capture').disabled = true;
  $('screen-allow-desktop-tools').disabled = true;
  $('analyze-screen').textContent = allowDesktopTools ? '等待确认并协助…' : '等待确认并分析…';
  setScreenStatus(allowDesktopTools
    ? '确认框会列出截图与窗口控件的发送范围；任何按钮动作都还需单独确认。'
    : '确认框会说明发送范围；取消即可保留本机预览。');
  try {
    const result = await window.whaleApp.analyzeScreen({ captureId, question, allowDesktopTools });
    if (result?.cancelled) {
      setScreenAssistStatus('ABORTED');
      setScreenStatus('已取消发送；截图仍只在本机预览。');
      return;
    }
    if (result?.submitted) clearScreenPreviewAfterSubmission();
    let verificationPreviewShown = false;
    if (result?.verificationPreview) {
      if ($('chat-screen-panel').open) {
        verificationPreviewShown = showLocalScreenPreview(result.verificationPreview, { verification: true });
        if (verificationPreviewShown) {
          const status = result.actionStatus === 'uncertain' ? 'VERIFY_PREVIEW_UNCERTAIN' : 'VERIFY_PREVIEW';
          setScreenAssistStatus(status);
          setScreenStatus(result.actionStatus === 'uncertain'
            ? '动作结果不确定；新截图仅在本机预览。请先核对，切勿直接重试；如需模型判断，请再次手动确认发送。'
            : '动作已尝试；新截图仅在本机预览，结果尚未验证。检查后如需模型判断，请再次手动确认发送。');
        } else {
          await window.whaleApp.clearScreenCapture(result.verificationPreview.captureId);
          setScreenAssistStatus('FAILED');
          setScreenStatus('操作后截图格式无效；已清除，未发送给模型。', true);
        }
      } else {
        await window.whaleApp.clearScreenCapture(result.verificationPreview.captureId);
        setScreenStatus('操作已尝试但结果尚未验证；观察面板已关闭，新截图已清除。请重新打开观察面板并手动截取。', true);
      }
    }
    if (!result?.ok) {
      if (!verificationPreviewShown) {
        setScreenAssistStatus('FAILED');
        setScreenStatus(result?.verificationError || result?.error || '截图分析失败，请重新截取后重试。', true);
      } else if (result?.actionStatus === 'uncertain') {
        setScreenAssistStatus('VERIFY_PREVIEW_UNCERTAIN');
      }
      return;
    }
    $('screen-preview-panel').hidden = false;
    $('screen-analysis-text').textContent = String(result.text || '模型没有返回可显示的文字。');
    $('screen-analysis-result').hidden = false;
    if (verificationPreviewShown) {
      setScreenAssistStatus(result.actionStatus === 'uncertain' ? 'VERIFY_PREVIEW_UNCERTAIN' : 'VERIFY_PREVIEW');
    } else if (result?.actionStatus) {
      setScreenAssistStatus('FAILED');
      setScreenStatus(result?.verificationError || '动作已尝试；新截图无法取得，请手动检查当前画面，切勿直接重试。', true);
    } else {
      setScreenAssistStatus('DONE');
    }
    if (!verificationPreviewShown) setScreenStatus('分析完成；截图已从本机预览内存中清除。');
  } catch {
    discardScreenCapture();
    setScreenStatus('截图分析请求失败；请重新截取后再试。', true);
  } finally {
    state.screenAnalyzeBusy = false;
    $('analyze-screen').disabled = !state.screenCaptureId;
    $('capture-screen').disabled = !$('screen-display').value || state.screenBusy;
    $('refresh-screen-displays').disabled = false;
    $('clear-screen-capture').disabled = false;
    $('screen-allow-desktop-tools').disabled = false;
    $('screen-allow-desktop-tools').checked = false;
    $('analyze-screen').textContent = '发送截图给模型分析';
  }
});
$('screen-allow-desktop-tools').addEventListener('change', () => {
  if (!state.screenAnalyzeBusy) {
    $('analyze-screen').textContent = $('screen-allow-desktop-tools').checked
      ? '分析并协助操作' : '发送截图给模型分析';
  }
});
$('clear-screen-capture').addEventListener('click', () => discardScreenCapture('截图已从内存中清除。'));
$('refresh-state').addEventListener('click', refreshState);
$('retry-backend').addEventListener('click', retryBackend);
$('retry-backend-settings').addEventListener('click', retryBackend);
$('restart-backend').addEventListener('click', async () => {
  const button = $('restart-backend');
  button.disabled = true;
  button.textContent = '重启中…';
  const result = await window.whaleApp.restart();
  updateStatus({ backendReady: result.ready, error: result.error });
  if (result.ready) {
    state.napcatNeedsRestart = false;
    await refreshPreferences();
    await refreshNapcatStatus();
    await refreshModelStatus();
  }
  button.disabled = false;
  button.textContent = '重启本机服务';
  showToast(result.ready ? '本机服务已重启' : (result.error || '重启失败，请查看日志'));
});
$('open-logs').addEventListener('click', () => window.whaleApp.openLogs());
$('open-logs-console').addEventListener('click', () => window.whaleApp.openLogs());
$('reload-console').addEventListener('click', () => loadConsole(true));
$('choose-data-dir').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const hint = $('preferences-hint');
  button.disabled = true;
  button.textContent = '正在校验并复制…';
  hint.textContent = '选择一个空文件夹后，会先让你确认；迁移会校验复制内容再切换，旧目录保留。';
  let restarting = false;
  try {
    const result = await window.whaleApp.chooseDataDir();
    if (result?.canceled) {
      hint.textContent = '没有更改数据目录。';
      return;
    }
    if (!result?.ok) throw new Error(result?.error || '本地数据目录没有更改。');
    if (result.restarting) {
      restarting = true;
      button.textContent = '正在重启…';
      hint.textContent = '数据已复制并校验；应用正在重启并切换到新位置。';
      return;
    }
    if (result.unchanged) hint.textContent = '已经在使用这个目录。';
  } catch (error) {
    hint.textContent = error.message || '本地数据目录没有更改。';
  } finally {
    if (!restarting) {
      button.disabled = false;
      button.textContent = '更改位置';
    }
  }
});
$('save-preferences').addEventListener('click', savePreferences);
$('toggle-theme')?.addEventListener('click', () => {
  const select = $('ui-theme');
  if (select.disabled) return;
  select.value = state.preferences?.theme === 'light' ? 'deepsea' : 'light';
  select.dispatchEvent(new Event('change'));
});
$('ui-theme').addEventListener('change', async () => {
  const theme = $('ui-theme').value;
  $('ui-theme').disabled = true;
  try {
    const result = await window.whaleApp.savePreferences({ ...state.preferences, theme });
    if (!result?.ok) throw new Error('主题未保存，请重试。');
    state.preferences = result.preferences;
    document.documentElement.dataset.theme = result.preferences.theme;
    if ($('toggle-theme')) $('toggle-theme').textContent = result.preferences.theme === 'light' ? '深色' : '白色';
    sendConsoleTheme();
  } catch (error) {
    $('ui-theme').value = state.preferences?.theme || 'deepsea';
    showToast(error.message);
  } finally { $('ui-theme').disabled = false; }
});
$('choose-napcat-dir').addEventListener('click', chooseNapcatDirectory);
$('clear-napcat-dir').addEventListener('click', clearNapcatDirectory);
$('refresh-napcat').addEventListener('click', refreshNapcatStatus);
$('start-napcat-managed').addEventListener('click', async () => {
  const button = $('start-napcat-managed'), note = $('napcat-managed-note'); button.disabled = true;
  try {
    const result = await window.whaleApp.napcatManagedStart();
    note.textContent = result?.ok ? '启动已请求；请用“检测状态”和“显示登录二维码”核对。启动请求不等于 QQ 已登录或连接成功。'
      : `没有启动（${result?.code || '不可用'}）。请启用 QQ 通道、重启本机服务并关联已核对的 napcat 目录；已运行 QQ 时不会重复启动。`;
  } catch { note.textContent = '无法确认启动结果；不会自动重试，请检测状态。'; }
  finally { button.disabled = false; }
});
$('show-napcat-qr').addEventListener('click', showNapcatQr);
$('open-napcat-webui').addEventListener('click', async () => {
  const result = await window.whaleApp.openNapcatWebui();
  if (!result?.ok) showToast(result?.error || 'NapCat 面板无法打开');
});
$('quit-app').addEventListener('click', () => window.whaleApp.quit());
$('tts-volume').addEventListener('input', () => {
  $('tts-volume-value').value = String($('tts-volume').value) + '%';
});
window.whaleApp.onNavigate((page) => setPage(page));
window.whaleApp.onScreenCleared(() => discardScreenCapture());
window.whaleApp.onScreenSubmitted(clearScreenPreviewAfterSubmission);
window.whaleApp.onScreenAssistStatus((payload) => setScreenAssistStatus(payload?.status));
window.whaleApp.onComputerAssistStatus((payload) => {
  if (['stopped', 'expired'].includes(payload?.status)) computerTaskUI.invalidateQuestions();
  setComputerAssistStatus(payload?.status, payload?.message, payload);
});
window.whaleApp.onComputerAssistOpen(() => {
  setPage('computer');
  // Opening the workspace must not invalidate an existing task/question or scroll to hidden settings.
  if (!computerTaskUI.active && !state.computerRunning && $('computer-input-mode').value !== 'operate') {
    $('computer-input-mode').value = 'operate';
    $('computer-input-mode').dispatchEvent(new Event('change'));
    setScreenMode('operate');
  }
  $('computer-work-input').focus({ preventScroll: true });
});
window.whaleApp.onBackendState((next) => {
  updateStatus({ backendReady: next.ready, error: next.error });
  if (next.ready) void refreshState();
});
window.whaleApp.onPreferencesChanged(applyPreferences);
window.whaleApp.onAttachmentProgress(handleAttachmentProgress);
window.whaleApp.onCompanionProactiveMessage?.((msg) => {
  if (!msg?.text) return;
  const targetPersona = String(msg.personaId || '');
  const currentPersona = String(state.personaId || '');
  if (targetPersona !== currentPersona) {
    if (typeof showToast === 'function') showToast(`${activePersonaName()}给你发了一条消息`);
    return;
  }
  const msgId = String(msg.messageId || '');
  if (msgId && $('message-list')?.querySelector(`[data-message-id="${msgId}"]`)) return;
  const welcome = $('welcome');
  if (welcome) welcome.hidden = true;
  appendMessage('assistant', msg.text, msg.createdAt || (Date.now() / 1000), msgId, null, [], {
    scroll: true,
    emotion: msg.emotion || 'neutral',
    replyParts: msg.replyParts || msg.reply_parts,
    animate: true,
    systemAlert: msg.systemAlert || null,
    surfCard: msg.surfCard || null,
    screenPeek: msg.screenPeek || '',
  });
  if (state.page !== 'chat' && typeof showToast === 'function') {
    showToast(`${activePersonaName()}给你发了一条消息`);
  }
  void petActivity('speaking', msg.emotion || 'neutral', false, currentPetSource());
});
window.addEventListener('beforeunload', () => {
  computerConversation.dispose();
  computerPublicPlanUI.dispose();
  ownedDraftUI.dispose();
  stopActiveSpeech();
  discardScreenCapture();
  stopNapcatQrPolling();
  messageImageObserver?.disconnect();
  clearInterval(refreshStateTimer);
  clearInterval(refreshBackgroundTasksTimer);
  clearInterval(refreshComputerTaskTimer);
});

document.addEventListener('DOMContentLoaded', async () => {
  await Promise.all([refreshState(), refreshPreferences()]);
  void refreshBackgroundTasks();
  void syncComputerAssistStatus();
  void computerTaskUI.refresh();
});
const refreshStateTimer = setInterval(() => {
  if (document.visibilityState === 'visible') void refreshState();
}, 10000);
const refreshBackgroundTasksTimer = setInterval(() => {
  if (document.visibilityState === 'visible') void refreshBackgroundTasks();
}, 8000);
let computerStatusPolling = false, computerIdleSyncTick = 0;
const refreshComputerTaskTimer = setInterval(async () => {
  if (document.visibilityState !== 'visible' || computerStatusPolling) return;
  // 任务在跑时每秒与主进程对账；空闲时每 5 秒也强制对账一次——
  // 否则界面上的残留/幽灵任务状态会长期停留（用户观察到的"卡住"）。
  if (!state.computerRunning) {
    computerIdleSyncTick = (computerIdleSyncTick + 1) % 5;
    if (computerIdleSyncTick !== 0) return;
  }
  computerStatusPolling = true;
  try { await syncComputerAssistStatus(); } finally { computerStatusPolling = false; }
}, 1000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  void refreshState();
  void refreshBackgroundTasks();
});

const r24Cancel=document.createElement('button');r24Cancel.type='button';r24Cancel.textContent='停止只读任务';r24Cancel.className='text-button';
r24Cancel.onclick=async()=>{r24Cancel.disabled=true;try{const result=await window.whaleApp.cancelReadonlyWork();showToast(result?.ok?'只读任务已停止':result?.error||'未确认停止');}finally{r24Cancel.disabled=false;}};
document.getElementById('chat-mode')?.parentElement?.append(r24Cancel);
const r46DirectoryHint=document.createElement('span');r46DirectoryHint.className='hint';r46DirectoryHint.textContent='只读列文件夹：发送“列出文件夹内容”，再选择精确目录并批准；不读内容、不递归。';
document.getElementById('chat-mode')?.parentElement?.append(r46DirectoryHint);
window.WhaleCapabilities?.setPersonaResolver(() => state.personaId);

// R37: the native main process owns inbox polling, including tray/background.
const r26ReminderPoller = null;
window.addEventListener('beforeunload', () => r26ReminderPoller?.stop());

// R27 isolated candidate: local-only resource preview and opt-in policy.
window.whaleR27Daily = window.WhaleR27DailyUI?.create(document, window.whaleApp, {
  isVisible: () => document.visibilityState === 'visible' && !state.busy,
  executionState: true,
  onPresented: value => {
    if (value.personaId !== state.personaId || state.busy || document.visibilityState !== 'visible'
        || !/^[a-f0-9]{32}$/.test(value.messageId)) return false;
    if (!$('message-list').querySelector('[data-message-id="' + value.messageId + '"]')) {
      appendMessage('assistant', value.text, Date.now() / 1000, value.messageId, null, [], { scroll: true, animate: true });
    }
    return true;
  },
});
window.whaleR27Daily?.setPersona(state.personaId);
window.whaleR27Daily?.mountSettings(document.getElementById('page-settings'), { hideResources: true });
// The original console is now the only reminder manager; no second overview.
function openSharedReminders(source='',action=''){
  cancelConsoleUnload();
  if(!state.baseUrl)return showToast('后台还未就绪，请稍后核对。');
  if(state.consoleDirty&&!window.confirm('阶段草稿尚未保存，确认放弃草稿并查看提醒吗？'))return;
  setPage('console');const frame=$('console-frame');
  frame.src=state.baseUrl+'/console?'+new URLSearchParams({surface:'desktop',theme:state.preferences?.theme||'deepsea',persona_id:state.personaId,reminder_id:source,reminder_action:action})+'#tab-f_reminder';
  frame.dataset.consoleOrigin=state.baseUrl+'/console?surface=desktop';state.consoleLoaded=true;state.consoleDirty=false;
}
const reminderManagerButton=document.createElement('button');reminderManagerButton.type='button';reminderManagerButton.textContent='提醒';reminderManagerButton.title='提醒管理';reminderManagerButton.id='open-reminder-management';reminderManagerButton.className='text-button';
reminderManagerButton.addEventListener('click',()=>openSharedReminders());
document.getElementById('chat-mode')?.parentElement?.append(reminderManagerButton);
window.addEventListener('whale-open-reminders',event=>{
  if(event.detail?.personaId!==state.personaId)return;
  openSharedReminders(event.detail.source,event.detail.action);
});
void window.whaleR27Daily?.refreshSettings();
// R28 generation is opt-in and owned by the trusted main process view.
window.whaleR28Daily = window.WhaleR28Daily?.create(document, window.whaleApp, {
  getPersona: () => state.personaId, isVisible: () => document.visibilityState === 'visible',
});
window.whaleR28Daily?.setPersona(state.personaId);
// R29 reuses the original console gallery. No second importer/manual-label settings.
window.whaleR29Gallery = window.WhaleR29Gallery?.create(document, window.whaleApp, {
  getPersona: () => state.personaId, isVisible: () => document.visibilityState === 'visible',
  configuredGallery: true, revision: document.documentElement.dataset.buildRevision, managementContainer: $('gallery-management'),
  isBusy: () => state.uploading || state.relationBusy || state.attachmentDeletions > 0,
  queueImage: queueGalleryImage, openManager: openOriginalGalleryManager, focusInput: () => $('chat-input').focus(),
});
window.whaleR29Gallery?.setPersona(state.personaId);
window.whaleR29Gallery?.mount(document.getElementById('open-chat-gallery'), document.getElementById('chat-gallery'));
window.whaleR28WorkProgress = window.WhaleR28WorkProgress?.create(document, window.whaleApp, {
  persona: () => state.personaId, container: () => document.getElementById('message-list'),
});
const offR28WorkProgress = window.whaleApp.onWorkProgress?.(value => window.whaleR28WorkProgress?.render(value));
const r27LocalPoll = null; // R37 main process owns generation heartbeat and presentation.
window.addEventListener('beforeunload', () => { clearInterval(r27LocalPoll); offR28WorkProgress?.();
  window.whaleR28WorkProgress?.clear(); window.whaleR29Gallery?.setPersona(''); window.whaleR28Daily?.setPersona(''); window.whaleR27Daily?.setPersona(''); });

// Native host owns background delivery; renderer only reloads committed history.
let r37PendingRole='', r37HistoryDirty=false;
const r37Notice=document.createElement('p');r37Notice.hidden=true;$('chat-mode').parentElement?.append(r37Notice);
window.whaleApp.onDailyDelivery?.(value=>{
  if(value.kind==='activate'){r37PendingRole=value.personaId;setPage('chat');}
  if(value.personaId===state.personaId)r37HistoryDirty=true;
});
const r37UiSync=setInterval(async()=>{
  if(document.visibilityState!=='visible'||state.busy||state.uploading||state.relationBusy||state.attachments.length||state.attachmentDeletions||state.chatBurst?.state().count)return;
  if(r37PendingRole){
    if($('chat-input').value.trim()){r37Notice.hidden=false;r37Notice.textContent='通知指向另一角色；请先保留或发送当前草稿，再自动打开。';return;}
    const pid=r37PendingRole;r37PendingRole='';r37Notice.hidden=true;
    if(pid!==state.personaId)await selectPersona(pid);else r37HistoryDirty=true;
  }
  if(r37HistoryDirty){r37HistoryDirty=false;await loadHistory();}
},1000);
window.addEventListener('beforeunload',()=>clearInterval(r37UiSync));
const r37Settings=document.createElement('section');
const r37Host=document.querySelector('#page-settings [data-settings-pane="voice-sysmon"]');
r37Settings.className=r37Host?'settings-sub-section':'settings-card';
const r37Title=document.createElement('div');
if(r37Host){r37Title.className='setting-divider';const sp=document.createElement('span');sp.textContent='后台消息与系统通知';r37Title.append(sp);}else{const h=document.createElement('h3');h.textContent='后台消息与系统通知';r37Title.append(h);}
r37Settings.append(r37Title);
for(const [key,label]of [['r37Notify_reply','普通回复通知'],['r37Notify_reminder','到期提醒通知'],['r37Notify_proactive','主动消息通知'],['r37NotifyPreview','通知中显示正文（可能被旁人看到）']]){
  const line=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.id=key;
  input.checked=key==='r37NotifyPreview'?state.preferences?.[key]===true:state.preferences?.[key]!==false;
  if(r37Host){line.className='setting-line setting-input-line';const span=document.createElement('span'),strong=document.createElement('strong');strong.textContent=label;span.append(strong);input.className='preference-checkbox';line.append(span,input);r37Settings.append(line);}
  else{line.append(input,document.createTextNode(label));r37Settings.append(line,document.createElement('br'));}
}
const r37Note=document.createElement('p');r37Note.className='muted';r37Note.textContent='使用本页“保存设置”。普通前台回复不弹通知；主回复忙碌时，到点提醒仍可通知。通知不代表已读。最小化/托盘可接收，完全退出后不能运行。主动内容仍需另行确认本次许可。';r37Settings.append(r37Note);
const r41VoiceNote=document.createElement('p'),r41VoiceRead=document.createElement('button'),r41VoiceStatus=document.createElement('p');
r41VoiceNote.className='muted';
r41VoiceNote.textContent='提醒创建结果默认交当前角色与现有模型表达，不使用独立许可、次数或金额门槛，也不借主动消息额度。遵循原提醒总开关和模型全局设置；失败或超时回原事实，不重复创建。创建与到点分别校验、分别回退；短表达由主机补齐事实。到点复用预备说法，不新增调用。';
r41VoiceRead.type='button';r41VoiceRead.className='text-button';r41VoiceRead.textContent='核对提醒表达状态';
r41VoiceRead.addEventListener('click',async()=>{
 const pid=state.personaId;if(r41VoiceRead.disabled||!/^p_[a-f0-9]{8}$/.test(pid||''))return;r41VoiceRead.disabled=true;
 try{const value=await window.whaleApp.getProactiveSettings(pid);if(state.personaId!==pid)return;const v=value?.settings?.reminderNarration;
  r41VoiceStatus.textContent=v?.mode==='automatic'?'当前角色本进程：进入表达 '+v.entered+'，模型函数 '+v.providerStarted+'，运输开始 '+v.httpStarted+'，至少一侧可用 '+v.completed+'；最近代码：'+v.lastReason+'。计数不等于供应商送达或扣费证明。':'当前状态未核实，不能据此判断是否调用。';
 }catch{if(state.personaId===pid)r41VoiceStatus.textContent='当前状态未核实；未自动重试，不代表程序退出。';}finally{r41VoiceRead.disabled=false;}
});r37Settings.append(r41VoiceNote,r41VoiceRead,r41VoiceStatus);(r37Host||$('page-settings')).append(r37Settings);

const PERSONA_AVATAR_STORAGE_KEY = 'nooki_persona_avatars_v1';

function readCustomPersonaAvatars() {
  try {
    const raw = localStorage.getItem(PERSONA_AVATAR_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeCustomPersonaAvatars(map) {
  try {
    localStorage.setItem(PERSONA_AVATAR_STORAGE_KEY, JSON.stringify(map || {}));
    return true;
  } catch {
    return false;
  }
}

function personaAvatarKey(personaId) {
  const clean = String(personaId || '').trim();
  return clean || '__default__';
}

function getCustomPersonaAvatar(personaId) {
  const map = readCustomPersonaAvatars();
  const val = map[personaAvatarKey(personaId)];
  return typeof val === 'string' && val.startsWith('data:image/') ? val : '';
}

function applyPersonaAvatarElement(el, personaId, personaName) {
  if (!el) return;
  const customUrl = getCustomPersonaAvatar(personaId);
  const existingImg = el.querySelector('img.custom-avatar-img');
  if (customUrl) {
    el.classList.add('has-custom-avatar');
    el.classList.remove('whale-avatar');
    const img = existingImg || document.createElement('img');
    img.className = 'custom-avatar-img';
    img.alt = '';
    if (img.src !== customUrl) img.src = customUrl;
    if (!existingImg) el.append(img);
    return;
  }
  el.classList.remove('has-custom-avatar');
  if (existingImg) existingImg.remove();
  el.classList.toggle('whale-avatar', String(personaName || '').includes('鲸鱼娘'));
}

function syncChatAvatarMenuUi() {
  const resetBtn = $('chat-avatar-reset-btn');
  if (!resetBtn) return;
  const hasCustom = Boolean(getCustomPersonaAvatar(state.personaId));
  resetBtn.hidden = !hasCustom;
}

function setChatAvatarPopoverOpen(open) {
  const pop = $('chat-avatar-popover');
  const trigger = $('chat-persona-avatar');
  if (!pop || !trigger) return;
  const show = Boolean(open);
  pop.hidden = !show;
  trigger.setAttribute('aria-expanded', show ? 'true' : 'false');
  if (show) syncChatAvatarMenuUi();
}

function compressAvatarImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('图片格式无法解析'));
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result || ''));
          return;
        }
        const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
        const sx = Math.max(0, Math.floor(((img.naturalWidth || img.width) - side) / 2));
        const sy = Math.max(0, Math.floor(((img.naturalHeight || img.height) - side) / 2));
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        let out = '';
        try {
          out = canvas.toDataURL('image/webp', 0.9);
        } catch {
          out = '';
        }
        if (!out || !out.startsWith('data:image/')) {
          out = canvas.toDataURL('image/png');
        }
        resolve(out);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function bindChatAvatarPicker() {
  const trigger = $('chat-persona-avatar');
  const pop = $('chat-avatar-popover');
  const uploadBtn = $('chat-avatar-upload-btn');
  const resetBtn = $('chat-avatar-reset-btn');
  const fileInput = $('chat-avatar-file');
  if (!trigger || !pop || !uploadBtn || !fileInput) return;

  const toggleMenu = (e) => {
    e.stopPropagation();
    setChatAvatarPopoverOpen(pop.hidden);
  };
  trigger.addEventListener('click', toggleMenu);
  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleMenu(e);
    } else if (e.key === 'Escape') {
      setChatAvatarPopoverOpen(false);
    }
  });
  uploadBtn.addEventListener('click', () => {
    setChatAvatarPopoverOpen(false);
    fileInput.value = '';
    fileInput.click();
  });
  resetBtn?.addEventListener('click', () => {
    const map = readCustomPersonaAvatars();
    delete map[personaAvatarKey(state.personaId)];
    writeCustomPersonaAvatars(map);
    setChatAvatarPopoverOpen(false);
    renderPersonas();
  });
  fileInput.addEventListener('change', async (e) => {
    const file = e.currentTarget?.files?.[0];
    if (!file) return;
    if (!String(file.type || '').startsWith('image/')) return;
    if (file.size > 10 * 1024 * 1024) return;
    try {
      const dataUrl = await compressAvatarImageFile(file);
      if (!dataUrl || !dataUrl.startsWith('data:image/')) return;
      const map = readCustomPersonaAvatars();
      map[personaAvatarKey(state.personaId)] = dataUrl;
      writeCustomPersonaAvatars(map);
      renderPersonas();
    } catch { /* ignore invalid image */ }
  });
  document.addEventListener('click', (e) => {
    if (!pop.hidden && !pop.contains(e.target) && !trigger.contains(e.target)) {
      setChatAvatarPopoverOpen(false);
    }
  });
  renderPersonas();
}

function formatUpdaterBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function renderUpdaterState(u) {
  if (!u || typeof u !== 'object') return;
  const statusEl = $('updater-status-text');
  const checkBtn = $('updater-check-btn');
  const dlBtn = $('updater-download-btn');
  const cancelBtn = $('updater-cancel-btn');
  const installBtn = $('updater-install-btn');
  const progWrap = $('updater-progress-wrap');
  const progFill = $('updater-progress-fill');
  const progLabel = $('updater-progress-label');
  const notesBox = $('updater-notes-box');
  const navDot = $('nav-settings-update-dot');
  const tabDot = $('settings-tab-update-dot');
  const autoCheckEl = $('updater-auto-check');
  const repoEl = $('updater-repo-input');
  const mirrorEl = $('updater-mirror-input');

  const phase = String(u.phase || 'idle');
  const hasNew = phase === 'available' || phase === 'downloading' || phase === 'downloaded';
  const showDot = phase === 'available' || phase === 'downloaded';
  if (navDot) navDot.hidden = !showDot;
  if (tabDot) tabDot.hidden = !showDot;

  if (statusEl) {
    if (phase === 'checking') {
      statusEl.textContent = `正在从 ${u.config?.repo || 'hesiqiian281/nooki'} 检查最新发行版…`;
    } else if (phase === 'up-to-date') {
      statusEl.textContent = `当前 v${u.currentVersion || ''} 已是最新版本（检查源：${u.config?.repo || ''}）`;
    } else if (phase === 'available') {
      const sizeStr = u.bytesTotal ? ` · 约 ${formatUpdaterBytes(u.bytesTotal)}` : '';
      statusEl.textContent = `发现新版本 v${u.latestVersion}（当前 v${u.currentVersion}）${sizeStr}`;
    } else if (phase === 'downloading') {
      statusEl.textContent = `正在下载 v${u.latestVersion} 更新包…`;
    } else if (phase === 'downloaded') {
      const verifyTag = u.verified ? `${String(u.verifyAlgorithm || 'sha512').toUpperCase()} 校验通过` : '已就绪';
      statusEl.textContent = `新版本 v${u.latestVersion} 下载完成（${verifyTag}），点击即可安装并保留全部数据`;
    } else if (phase === 'error') {
      statusEl.textContent = u.error || '检查或下载更新失败，请稍后重试或配置国内加速镜像。';
    } else {
      statusEl.textContent = `当前版本 v${u.currentVersion || ''} · 更新源 ${u.config?.repo || 'hesiqiian281/nooki'}`;
    }
  }

  if (checkBtn) {
    checkBtn.disabled = phase === 'checking' || phase === 'downloading';
    checkBtn.textContent = phase === 'checking' ? '检查中…' : '检查更新';
  }
  if (dlBtn) {
    dlBtn.hidden = !(phase === 'available' && u.downloadUrl);
    dlBtn.textContent = u.latestVersion ? `下载 v${u.latestVersion}` : '下载更新';
  }
  if (cancelBtn) cancelBtn.hidden = phase !== 'downloading';
  if (installBtn) {
    installBtn.hidden = phase !== 'downloaded';
    installBtn.textContent = u.latestVersion ? `安装 v${u.latestVersion} 并重启` : '立即安装并重启';
  }

  if (progWrap && progFill && progLabel) {
    const showProg = phase === 'downloading' || phase === 'downloaded';
    progWrap.hidden = !showProg;
    if (showProg) {
      const pct = Math.max(0, Math.min(100, Number(u.percent || 0)));
      progFill.style.width = `${pct}%`;
      const detail = u.bytesTotal > 0
        ? `${pct}% (${formatUpdaterBytes(u.bytesReceived)} / ${formatUpdaterBytes(u.bytesTotal)})`
        : `${formatUpdaterBytes(u.bytesReceived)}`;
      progLabel.textContent = detail;
    }
  }

  if (notesBox) {
    const notes = String(u.notes || '').trim();
    notesBox.hidden = !(hasNew && notes);
    if (hasNew && notes) notesBox.textContent = notes;
  }

  if (u.config) {
    if (autoCheckEl && document.activeElement !== autoCheckEl) autoCheckEl.checked = u.config.autoCheck !== false;
    if (repoEl && document.activeElement !== repoEl) repoEl.value = u.config.repo || '';
    if (mirrorEl && document.activeElement !== mirrorEl) mirrorEl.value = u.config.mirrorPrefix || '';
  }
}

function bindAppUpdater() {
  if (!window.whaleApp?.updaterState || !$('app-updater-panel')) return;
  window.whaleApp.onUpdaterStatus?.((snap) => renderUpdaterState(snap));

  $('updater-check-btn')?.addEventListener('click', async () => {
    const res = await window.whaleApp.updaterCheck?.();
    if (res?.state) renderUpdaterState(res.state);
    if (res?.ok && res.hasUpdate) {
      showToast(`发现新版本 v${res.state?.latestVersion || ''}，可在设置页一键更新`);
    }
  });
  $('updater-download-btn')?.addEventListener('click', async () => {
    const res = await window.whaleApp.updaterDownload?.();
    if (res?.state) renderUpdaterState(res.state);
    if (res?.ok) showToast('更新包已下载并校验完成，随时可安装');
    else if (res?.error && !res?.canceled) showToast(res.error);
  });
  $('updater-cancel-btn')?.addEventListener('click', async () => {
    const res = await window.whaleApp.updaterCancel?.();
    if (res?.state) renderUpdaterState(res.state);
  });
  $('updater-install-btn')?.addEventListener('click', async () => {
    const res = await window.whaleApp.updaterInstall?.({ silent: false });
    if (res?.state) renderUpdaterState(res.state);
    if (!res?.ok && !res?.canceled && res?.error) showToast(res.error);
  });
  $('updater-release-btn')?.addEventListener('click', () => {
    void window.whaleApp.updaterOpenRelease?.();
  });
  $('updater-save-config-btn')?.addEventListener('click', async () => {
    const hint = $('updater-config-hint');
    const res = await window.whaleApp.updaterConfig?.({
      autoCheck: $('updater-auto-check')?.checked !== false,
      repo: $('updater-repo-input')?.value || '',
      mirrorPrefix: $('updater-mirror-input')?.value || '',
    });
    if (res?.state) renderUpdaterState(res.state);
    if (hint) hint.textContent = res?.ok ? '更新源配置已保存。' : (res?.error || '保存失败。');
  });

  void window.whaleApp.updaterState().then((res) => {
    if (res?.ok && res.state) renderUpdaterState(res.state);
  }).catch(() => {});
}

function isChatBubbleSplitEnabled() {
  try {
    return localStorage.getItem('nooki_chat_split_bubbles') !== '0';
  } catch {
    return true;
  }
}

function bindSettingsTabsAndPerf() {
  const tabs = document.querySelectorAll('.settings-tab[data-settings-tab]');
  const panes = document.querySelectorAll('.settings-tab-pane[data-settings-pane]');
  const switchTab = (name) => {
    tabs.forEach((btn) => {
      const on = btn.dataset.settingsTab === name;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    panes.forEach((pane) => {
      pane.hidden = pane.dataset.settingsPane !== name;
    });
  };
  tabs.forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.settingsTab || 'general'));
  });

  const syncPerfControls = () => {
    const splitEl = $('chat-split-bubbles');
    if (splitEl) splitEl.checked = isChatBubbleSplitEnabled();
    const perf = window.whaleLifeTerrarium?.getPerfSettings?.();
    if (!perf) return;
    const fpsEl = $('town-fps-mode');
    const miniEl = $('mini-terrarium-hidden');
    const hibEl = $('memory-hibernate-enabled');
    if (fpsEl) fpsEl.value = String(perf.townFps === 60 ? 60 : 30);
    if (miniEl) miniEl.checked = Boolean(perf.miniTerrariumHidden);
    if (hibEl) hibEl.checked = perf.memoryHibernateEnabled !== false;
  };
  syncPerfControls();

  $('chat-split-bubbles')?.addEventListener('change', (e) => {
    const on = Boolean(e.target.checked);
    try { localStorage.setItem('nooki_chat_split_bubbles', on ? '1' : '0'); } catch { /* ignore */ }
    showToast(on ? '已开启日常闲聊自动分条发送' : '已切换为单气泡完整显示');
  });
  $('town-fps-mode')?.addEventListener('change', (e) => {
    const fps = Number(e.target.value) === 60 ? 60 : 30;
    window.whaleLifeTerrarium?.setTownFps?.(fps);
    showToast(`小镇帧率已切换为 ${fps}fps`);
  });
  $('mini-terrarium-hidden')?.addEventListener('change', (e) => {
    const hide = Boolean(e.target.checked);
    window.whaleLifeTerrarium?.setMiniTerrariumHidden?.(hide);
    showToast(hide ? '已收起纯聊天迷你小窗（极致省内存）' : '已恢复左下角迷你小镇小窗');
  });
  $('memory-hibernate-enabled')?.addEventListener('change', (e) => {
    const on = Boolean(e.target.checked);
    window.whaleLifeTerrarium?.setMemoryHibernate?.(on);
    showToast(on ? '已开启闲置贴图与画布自动休眠' : '已关闭自动休眠');
  });
  $('low-memory-mode')?.addEventListener('change', async (e) => {
    const on = Boolean(e.target.checked);
    if (!state.preferences) return;
    try {
      const result = await window.whaleApp.savePreferences({ ...state.preferences, lowMemoryMode: on });
      if (!result?.ok) throw new Error(result?.error || '保存失败');
      applyPreferences(result);
      showToast(result.lowMemoryRequiresRestart
        ? (on ? '已开启极限省内存模式，完全退出并重开应用后生效' : '已关闭极限省内存模式，完全退出并重开应用后恢复 GPU 加速')
        : (on ? '极限省内存模式已生效' : 'GPU 硬件加速已生效'));
    } catch (error) {
      e.target.checked = Boolean(state.preferences.lowMemoryMode);
      showToast(error?.message || '切换极限省内存模式失败');
    }
  });
  $('memory-prune-now-btn')?.addEventListener('click', () => {
    window.whaleLifeTerrarium?.pruneTownMemory?.();
    unloadConsoleFrame();
    const hint = $('memory-prune-hint');
    if (hint) hint.textContent = '已释放非当前场景的高清贴图、离屏缓冲与闲置控制台页面。';
    showToast('已清理小镇贴图与闲置页面缓存');
  });
}

bindChatAvatarPicker();
bindAppUpdater();
bindSettingsTabsAndPerf();
}
