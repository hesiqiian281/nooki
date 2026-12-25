const { contextBridge, ipcRenderer, webUtils } = require('electron');

if (process.argv.includes('--whale-daily-dsh')) {
  const subscribe = (channel, callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => callback(value);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };
  contextBridge.exposeInMainWorld('whaleDailyDsh', Object.freeze({
    state: () => ipcRenderer.invoke('daily-dsh:state'),
    chooseOfficial: () => ipcRenderer.invoke('daily-dsh:choose-official'),
    useLocal: () => ipcRenderer.invoke('daily-dsh:use-local'),
    selectModel: model => ipcRenderer.invoke('daily-dsh:select-model', model),
    setOption: (id, value) => ipcRenderer.invoke('daily-dsh:set-option', id, value),
    open: slot => ipcRenderer.invoke('daily-dsh:open', slot),
    send: (message, slot, turnId) => ipcRenderer.invoke('daily-dsh:send', message, slot, turnId),
    cancel: () => ipcRenderer.invoke('daily-dsh:cancel'),
    newSession: () => ipcRenderer.invoke('daily-dsh:new'),
    quit: () => ipcRenderer.invoke('daily-dsh:quit'),
    onState: callback => subscribe('daily-dsh:state-changed', callback),
    onActivity: callback => subscribe('daily-dsh:activity', callback),
  }));
} else {
// C3b2 submit evidence arrives on its own channel and is re-projected field by
// field here: the renderer never receives a host object verbatim, and nothing that
// could act as a grant is ever forwarded.
const SUBMIT_COMMITS = ['save', 'send', 'submit'], SUBMIT_GRADES = ['verified', 'unreadable', 'truncated', 'contradiction'];
const boundedText = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const boundedGrade = value => (SUBMIT_GRADES.includes(value) ? value : 'unreadable');
const shortDigest = value => (typeof value === 'string' && /^[a-f0-9]{16}$/.test(value) ? value : '');
const boundedCount = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const rowOf = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);
function normalizeSubmitEvidenceSummary(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !SUBMIT_COMMITS.includes(value.commit)) return null;
  const recipient = rowOf(value.evidence?.recipient), body = rowOf(value.evidence?.body), destination = rowOf(value.evidence?.destination);
  if (!recipient && !body && !destination) return Object.freeze({ commit: value.commit, evidence: null });
  return Object.freeze({ commit: value.commit, evidence: Object.freeze({
    recipient: recipient && Object.freeze({ grade: boundedGrade(recipient.grade), app: boundedText(recipient.app, 120),
      window: boundedText(recipient.window, 120), control: boundedText(recipient.control, 180),
      password: recipient.password === true }),
    body: body && Object.freeze({ grade: boundedGrade(body.grade), digest: shortDigest(body.digest),
      bytes: boundedCount(body.bytes), units: boundedCount(body.units), modified: body.modified === true }),
    destination: destination && Object.freeze({ grade: boundedGrade(destination.grade), path: boundedText(destination.path, 2048),
      digest: shortDigest(destination.digest), exists: destination.exists === true }),
  }) });
}

// R28 work events carry a public allowlist, never raw model reasoning or host paths.
const R28_WORK_PHASES = new Set(['awaiting_approval','approved','starting','model_request','model_returned','reading','read_completed','completed','cancelled','failed','unknown']);
function r46DirectoryFacts(v) {
  // Sandboxed preload must validate independently without a local-module require.
  if(!v||Object.keys(v).sort().join(',')!=='count,entries,total,truncated'
    ||!Number.isSafeInteger(v.count)||!Number.isSafeInteger(v.total)||v.count<0||v.total<v.count||v.total>10000
    ||!Array.isArray(v.entries)||v.entries.length>100||v.entries.length>v.total
    ||typeof v.truncated!=='boolean'||v.truncated!==(v.entries.length<v.total))return null;
  const entries=[],seen=new Set();let chars=0;
  for(const e of v.entries){
    if(!e||Object.keys(e).sort().join(',')!=='kind,name'||typeof e.name!=='string'||!e.name.length||e.name.length>255
      ||/[\u0000-\u001f\u007f/\\:]/.test(e.name)||['.','..'].includes(e.name)
      ||!['file','directory','link','other'].includes(e.kind)||seen.has(e.name.toLowerCase())||(chars+=e.name.length)>12000)return null;
    seen.add(e.name.toLowerCase());entries.push(Object.freeze({name:e.name,kind:e.kind}));
  }
  return Object.freeze({count:v.count,total:v.total,entries:Object.freeze(entries),truncated:v.truncated});
}
function r28WorkProgress(value) {
  if (!value || !/^p_[a-f0-9]{8}$/.test(value.personaId || '')
      || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.id || '')
      || !/^[A-Za-z0-9_-]{1,100}$/.test(value.requestId || '')
      || !['qq_process','directory_count','directory_list'].includes(value.operation) || !R28_WORK_PHASES.has(value.status)
      || !Number.isInteger(value.calls) || value.calls < 0 || value.calls > 2 || !Array.isArray(value.events)
      || value.events.length > 20) return null;
  const events = [];
  for (const event of value.events) {
    if (!R28_WORK_PHASES.has(event?.phase) || !Number.isFinite(event.at) || event.at < 0) return null;
    events.push(Object.freeze({ phase: event.phase, at: event.at }));
  }
  const result = { id: value.id, personaId: value.personaId, requestId: value.requestId,
    operation: value.operation, status: value.status, calls: value.calls, collapsed: true, events: Object.freeze(events) };
  if (value.status === 'completed') {
    const facts = value.result?.facts;
    if (value.result?.verified !== true) return null;
    let safe, narrative;
    if (value.operation === 'qq_process' && typeof facts?.running === 'boolean') {
      safe = { running: facts.running };
      narrative = facts.running ? 'QQ.exe 进程存在。不能据此推断已登录、在线或消息可发。' : '未找到 QQ.exe 进程。其他 QQ 版本未检查。';
    } else if (value.operation === 'directory_count' && Number.isSafeInteger(facts?.count) && facts.count >= 0 && facts.count <= 10000) {
      safe = { count: facts.count };
      narrative = '原生选择目录当前层共有 ' + facts.count + ' 个普通文件。未检查子目录，不包含文件名或内容。';
    } else if(value.operation==='directory_list') {
      safe=r46DirectoryFacts(facts);if(!safe)return null;
      narrative=`所选目录当前层共 ${safe.total} 项，其中 ${safe.count} 个普通文件；本机显示 ${safe.entries.length} 个名称${safe.truncated?'（节选）':''}。未读内容、未递归；名称仅在本次检查显示。`;
    } else return null;
    result.result = Object.freeze({ facts: Object.freeze(safe), narrative: '本鲸查到了：' + narrative, verified: true });
  }
  return Object.freeze(result);
}

contextBridge.exposeInMainWorld('whaleApp', Object.freeze({
  configureReceiptNarration: value => ipcRenderer.invoke('r37:receipt-config', value),
  onDailyDelivery: callback => {
    if(typeof callback!=='function')return()=>{};
    const listener=(_event,value)=>{if(value && /^p_[a-f0-9]{8}$/.test(value.personaId||'') && ['activate','history'].includes(value.kind))callback(Object.freeze({personaId:value.personaId,kind:value.kind}));};
    ipcRenderer.on('r37:delivery',listener);return()=>ipcRenderer.removeListener('r37:delivery',listener);
  },
  r28View: personaId => ipcRenderer.invoke('r28:view', personaId),
  r28Build: () => ipcRenderer.invoke('r28:build'),
  stickerPresented: value => ipcRenderer.invoke('r37:sticker-presented', value),
  galleryState: personaId => ipcRenderer.invoke('r29:gallery-state', personaId),
  galleryCatalog: (personaId, offset = 0, query = '', tag = '') => ipcRenderer.invoke('r29:gallery-catalog', { personaId, offset, query, tag }),
  authorizeGallery: value => ipcRenderer.invoke('r29:gallery-authorize', value),
  revokeGallery: personaId => ipcRenderer.invoke('r29:gallery-revoke', personaId),
  r28Tick: personaId => ipcRenderer.invoke('r28:tick', personaId),
  labelSticker: () => Promise.resolve({ ok: false, error: '标签沿用原图库分类；当前入口不再维护第二套标签' }),
  deliveryTarget: personaId => ipcRenderer.invoke('r28:target', personaId),
  onWorkProgress: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => { const safe = r28WorkProgress(value); if (safe) callback(safe); };
    ipcRenderer.on('r28:work-progress', listener);
    return () => ipcRenderer.removeListener('r28:work-progress', listener);
  },
  state: () => ipcRenderer.invoke('app:state'),
  featureDiagnostics: () => ipcRenderer.invoke('app:feature-diagnostics'),
  getProactiveSettings: value => ipcRenderer.invoke('r27:state', value),
  configureProactive: value => ipcRenderer.invoke('r27:config', value),
  proactiveActivity: value => ipcRenderer.invoke('r27:activity', value),
  pendingProactive: value => ipcRenderer.invoke('r27:pending', value),
  ackProactive: value => ipcRenderer.invoke('r27:ack', value),
  getStickerCatalog: value => ipcRenderer.invoke('r27:assets', value),
  loadSticker: value => ipcRenderer.invoke('r27:asset', value),
  importSticker: () => Promise.resolve({ ok: false, error: '请在原图库管理中导入或分类；当前入口不再复制图片' }),
  previewProactive: value => ipcRenderer.invoke('r27:preview', value),
  reminderOverview: value => ipcRenderer.invoke('r27:reminders', value),
  reminderCancel: value => ipcRenderer.invoke('r27:reminder-cancel', value),
  reminderEdit: value => ipcRenderer.invoke('r27:reminder-edit', value),
  capabilityDecision: payload => ipcRenderer.invoke('app:capability-decision', payload),
  dailyInbox: personaId => ipcRenderer.invoke('app:daily-inbox', personaId),
  dailyAck: payload => ipcRenderer.invoke('app:daily-ack', payload),
  devProjectReadState: () => ipcRenderer.invoke('project-read-dev:state'),
  openDevProjectRead: () => ipcRenderer.invoke('project-read-dev:open'),
  modelStatus: () => ipcRenderer.invoke('app:model-status'),
  exportRuntimeStatus: () => ipcRenderer.invoke('app:runtime-status-export'),
  retry: () => ipcRenderer.invoke('app:retry'),
  restart: () => ipcRenderer.invoke('app:restart'),
  openLogs: () => ipcRenderer.invoke('app:open-logs'),
  chooseDataDir: () => ipcRenderer.invoke('app:choose-data-dir'),
  importLegacyPersonaMemory: () => ipcRenderer.invoke('app:import-legacy-persona-memory'),
  history: (personaId, mode) => ipcRenderer.invoke('chat:history', String(personaId || ''), String(mode || 'hybrid')),
  setRelationTracking: (personaId, enabled, mode) => ipcRenderer.invoke('chat:relation-tracking', {
    personaId: String(personaId || ''), enabled, mode: String(mode || 'hybrid'),
  }),
  personas: () => ipcRenderer.invoke('chat:personas'),
  inspectableWindows: () => ipcRenderer.invoke('uia:windows'),
  inspectWindowControls: (windowId) => ipcRenderer.invoke('uia:inspect', String(windowId || '')),
  discardWindowSnapshot: () => ipcRenderer.invoke('uia:discard'),
  invokeWindowButton: (payload) => ipcRenderer.invoke('uia:invoke', {
    snapshotId: String(payload?.snapshotId || ''),
    windowId: String(payload?.windowId || ''),
    ref: Number(payload?.ref),
  }),
  setWindowText: (payload) => ipcRenderer.invoke('uia:set-text', {
    snapshotId: String(payload?.snapshotId || ''),
    windowId: String(payload?.windowId || ''),
    ref: Number(payload?.ref),
    text: String(payload?.text || ''),
  }),
  screenDisplays: () => ipcRenderer.invoke('screen:displays'),
  captureScreen: (displayId) => ipcRenderer.invoke('screen:capture', String(displayId || '')),
  analyzeScreen: (payload) => ipcRenderer.invoke('screen:analyze', {
    captureId: String(payload?.captureId || ''),
    question: String(payload?.question || ''),
    allowDesktopTools: payload?.allowDesktopTools === true,
  }),
  computerAssistStatus: () => ipcRenderer.invoke('computer:status'),
  computerActionReviewState: () => ipcRenderer.invoke('computer:action-review-state'),
  onComputerActionReview: callback => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('computer:action-review', listener);
    return () => ipcRenderer.removeListener('computer:action-review', listener);
  },
  // Same re-projection as the event channel: a host object never reaches the renderer
  // verbatim, whichever of the two evidence channels delivered it.
  computerActionReviewEvidenceState: () => ipcRenderer.invoke('computer:action-review-evidence-state')
    .then(value => (value?.ok === true ? { ok: true, evidence: normalizeSubmitEvidenceSummary(value.evidence) } : { ok: false, evidence: null })),
  onComputerActionReviewEvidence: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => callback(normalizeSubmitEvidenceSummary(value));
    ipcRenderer.on('computer:action-review-evidence', listener);
    return () => ipcRenderer.removeListener('computer:action-review-evidence', listener);
  },
  computerQuestionState: () => ipcRenderer.invoke('computer:question-state'),
  computerWebTaskView: () => ipcRenderer.invoke('computer:web-task-view'),
  onComputerWebTaskView: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('computer:web-task-view', listener);
    return () => ipcRenderer.removeListener('computer:web-task-view', listener);
  },
  answerComputerQuestion: payload => ipcRenderer.invoke('computer:answer-question', payload),
  onComputerQuestion: callback => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('computer:question', listener);
    return () => ipcRenderer.removeListener('computer:question', listener);
  },
  computerV2Diagnostics: () => ipcRenderer.invoke('computer:v2-diagnostics'),
  computerV2Settings: () => ipcRenderer.invoke('computer:v2-settings'),
  computerV2Discover: () => ipcRenderer.invoke('computer:v2-discover'),
  computerV2Configure: (ref, allowLaunch = false, alias = '') => ipcRenderer.invoke('computer:v2-configure', { ref, allowLaunch, alias }),
  computerV2RegisterFile: (alias = '') => ipcRenderer.invoke('computer:v2-register-file', { alias }),
  computerV2Revoke: () => ipcRenderer.invoke('computer:v2-revoke'),
  startComputerTask: payload => ipcRenderer.invoke('computer:v2-start', payload),
  prepareComputerTask: payload => ipcRenderer.invoke('computer:v2-prepare-task', payload),
  answerComputerPreparation: payload => ipcRenderer.invoke('computer:v2-answer-preparation', payload),
  cancelComputerPreparation: requestId => ipcRenderer.invoke('computer:v2-cancel-preparation', requestId),
  computerWindows: () => ipcRenderer.invoke('computer:list-windows'),
  captureComputerWindow: (sourceId) => ipcRenderer.invoke('computer:capture', String(sourceId || '')),
  clearComputerCapture: (captureId) => ipcRenderer.invoke('computer:clear-capture', String(captureId || '')),
  startComputerAssist: (payload) => ipcRenderer.invoke('computer:start', {
    captureId: String(payload?.captureId || ''),
    task: String(payload?.task || '').slice(0, 1000),
    maxSteps: Number(payload?.maxSteps),
    maxDurationSeconds: Number(payload?.maxDurationSeconds),
  }),
  stopComputerAssist: origin => ipcRenderer.invoke('computer:cancel', { origin }),
  startOwnedDraft: payload => ipcRenderer.invoke('computer:owned-draft-start', payload),
  startOwnedModelDraft: payload => ipcRenderer.invoke('computer:owned-draft-start-model', payload),
  generateOwnedDraft: payload => ipcRenderer.invoke('computer:owned-draft-generate', payload),
  stopOwnedDraftGeneration: payload => ipcRenderer.invoke('computer:owned-draft-stop-generation', payload),
  ownedDraftState: () => ipcRenderer.invoke('computer:owned-draft-state'),
  previewOwnedDraft: payload => ipcRenderer.invoke('computer:owned-draft-preview', payload),
  editOwnedDraft: payload => ipcRenderer.invoke('computer:owned-draft-edit', payload),
  endOwnedDraft: payload => ipcRenderer.invoke('computer:owned-draft-end', payload),
  selectOwnedDraftSave: payload => ipcRenderer.invoke('computer:owned-draft-select-save', payload),
  confirmOwnedDraftCheck: payload => ipcRenderer.invoke('computer:owned-draft-confirm-check', payload),
  discardOwnedDraftCheck: payload => ipcRenderer.invoke('computer:owned-draft-discard-check', payload),
  selectOwnedDraftWrite: payload => ipcRenderer.invoke('computer:owned-draft-select-write', payload),
  saveOwnedDraftFile: payload => ipcRenderer.invoke('computer:owned-draft-save-file', payload),
  onOwnedDraftState: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => callback({ active: value?.active === true,
      state: typeof value?.state === 'string' ? value.state.slice(0, 30) : 'closed',
      saveStatus: ['saved', 'uncertain'].includes(value?.saveStatus) ? value.saveStatus : '' });
    ipcRenderer.on('computer:owned-draft-state', listener);
    return () => ipcRenderer.removeListener('computer:owned-draft-state', listener);
  },
  pauseComputerAssist: () => ipcRenderer.invoke('computer:pause'),
  resumeComputerAssist: () => ipcRenderer.invoke('computer:resume'),
  openComputerAssistPanel: () => ipcRenderer.invoke('computer:open-panel'),
  onComputerAssistStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback({
      status: String(payload?.status || '').slice(0, 40),
      message: String(payload?.message || '').slice(0, 500),
      seq: Number(payload?.seq) || 0,
      targetDisplayName: String(payload?.targetDisplayName || '').slice(0, 120),
      step: Number(payload?.step) || 0, maxSteps: Number(payload?.maxSteps) || 0,
      remainingSeconds: Number(payload?.remainingSeconds) || 0,
      events: Array.isArray(payload?.events) ? payload.events.slice(-50).map((entry) => ({
        seq: Number(entry?.seq) || 0, step: Number(entry?.step) || 0,
        elapsedMs: Number(entry?.elapsedMs) || 0,
        message: String(entry?.message || '').slice(0, 500),
      })) : [],
    });
    ipcRenderer.on('computer:assist-status', listener);
    return () => ipcRenderer.removeListener('computer:assist-status', listener);
  },
  onComputerAssistOpen: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('computer:open-panel', listener);
    return () => ipcRenderer.removeListener('computer:open-panel', listener);
  },
  computerTaskPreview: () => ipcRenderer.invoke('computer:task-preview'),
  clearComputerPreview: () => ipcRenderer.invoke('computer:clear-preview'),
  onComputerPreview: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, frame) => callback({ seq: Number(frame?.seq) || 0,
      active: frame?.active === true, dataUrl: typeof frame?.dataUrl === 'string' && frame.dataUrl.length <= 700000 ? frame.dataUrl : '',
      expiresAtMs: Number(frame?.expiresAtMs) || 0, step: Number(frame?.step) || 0 });
    ipcRenderer.on('computer:task-preview', listener);
    return () => ipcRenderer.removeListener('computer:task-preview', listener);
  },
  clearScreenCapture: (captureId) => ipcRenderer.invoke('screen:clear-capture', String(captureId || '')),
  onScreenCleared: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('screen:cleared', listener);
    return () => ipcRenderer.removeListener('screen:cleared', listener);
  },
  onScreenSubmitted: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('screen:submitted', listener);
    return () => ipcRenderer.removeListener('screen:submitted', listener);
  },
  onScreenAssistStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback({ status: String(payload?.status || '') });
    ipcRenderer.on('screen:assist-status', listener);
    return () => ipcRenderer.removeListener('screen:assist-status', listener);
  },
  media: (mediaId) => ipcRenderer.invoke('chat:media', String(mediaId || '')),
  attachmentMeta: (attachmentId) => ipcRenderer.invoke('chat:attachment-meta', String(attachmentId || '')),
  previewVideo: (attachmentId) => ipcRenderer.invoke('chat:preview-video', String(attachmentId || '')),
  deleteAttachment: (attachmentId) => ipcRenderer.invoke('chat:delete-attachment', String(attachmentId || '')),
  downloadAttachment: (payload) => ipcRenderer.invoke('chat:download-attachment', payload),
  chatContextMenu: payload => ipcRenderer.invoke('chat:context-menu', payload),
  recallMessage: payload => ipcRenderer.invoke('chat:recall', payload),
  uploadDroppedVideo: (file, payload) => {
    let filePath;
    try { filePath = webUtils.getPathForFile(file); } catch { return Promise.resolve({ ok: false, error: '请拖入本机视频文件。' }); }
    return ipcRenderer.invoke('chat:upload-dropped-video', { filePath, uploadId: String(payload?.uploadId || ''),
      existing: Array.isArray(payload?.existing) ? payload.existing.map(item => ({ kind: String(item?.kind || ''), size: Number(item?.size) || 0 })) : [] });
  },
  getPathForFile: (file) => {
    try { return String(webUtils.getPathForFile(file) || ''); } catch { return ''; }
  },
  uploadAttachment: (payload) => ipcRenderer.invoke('chat:upload-attachment', payload),
  chooseUploadVideo: (payload) => ipcRenderer.invoke('chat:choose-upload-video', {
    uploadId: String(payload?.uploadId || ''),
    existing: Array.isArray(payload?.existing) ? payload.existing.map((item) => ({
      kind: String(item?.kind || ''), size: Number(item?.size) || 0,
    })) : [],
  }),
  cancelAttachmentUpload: (uploadId) => ipcRenderer.invoke('chat:cancel-upload', String(uploadId || '')),
  cancelReadonlyWork: value => ipcRenderer.invoke('r24:cancel-work', value),
  send: (payload) => ipcRenderer.invoke('chat:send', payload),
  onChatStreamDelta: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => {
      if (!value || typeof value.delta !== 'string' || !value.delta) return;
      callback({
        requestId: boundedText(value.requestId, 100),
        personaId: boundedText(value.personaId, 32),
        delta: boundedText(value.delta, 4096),
      });
    };
    ipcRenderer.on('chat:stream-delta', listener);
    return () => ipcRenderer.removeListener('chat:stream-delta', listener);
  },
  onChatStreamStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => {
      if (!value || typeof value.text !== 'string' || !value.text) return;
      callback({
        requestId: boundedText(value.requestId, 100),
        personaId: boundedText(value.personaId, 32),
        text: boundedText(value.text, 80),
      });
    };
    ipcRenderer.on('chat:stream-status', listener);
    return () => ipcRenderer.removeListener('chat:stream-status', listener);
  },
  stageProfile: personaId => ipcRenderer.invoke('persona:stage-get', personaId),
  relationEvent: payload => ipcRenderer.invoke('relation:event', payload),
  memoryView: personaId => ipcRenderer.invoke('memory:view', personaId),
  memoryMutate: payload => ipcRenderer.invoke('memory:mutate', payload),
  memoryNaturalRespond: payload => ipcRenderer.invoke('memory:natural-respond', payload),
  relationEvents: personaId => ipcRenderer.invoke('relation:events', personaId),
  saveStageProfile: payload => ipcRenderer.invoke('persona:stage-save', payload),
  previewStageProfile: payload => ipcRenderer.invoke('persona:stage-preview', payload),
  stageExample: () => ipcRenderer.invoke('persona:stage-example'),
  importStageProfile: () => ipcRenderer.invoke('persona:stage-import'),
  exportStageProfile: personaId => ipcRenderer.invoke('persona:stage-export', personaId),
  chatRequestStatus: (personaId, requestId) => ipcRenderer.invoke('chat:request-status', { personaId, requestId }),
  backgroundTaskStatus: (force) => ipcRenderer.invoke('background:status', Boolean(force)),
  submitBackgroundTask: (payload) => ipcRenderer.invoke('background:submit', {
    prompt: String(payload?.prompt || ''),
    confirmed: payload?.confirmed === true,
    scopeAcknowledged: payload?.scopeAcknowledged === true,
  }),
  cancelBackgroundTask: (taskId) => ipcRenderer.invoke('background:cancel', String(taskId || '')),
  speak: (payload) => ipcRenderer.invoke('chat:speak', payload),
  preferences: () => ipcRenderer.invoke('app:preferences'),
  savePreferences: (value) => ipcRenderer.invoke('app:save-preferences', value),
  chooseNapcatDir: () => ipcRenderer.invoke('app:choose-napcat-dir'),
  clearNapcatDir: () => ipcRenderer.invoke('app:clear-napcat-dir'),
  napcatConnection: () => ipcRenderer.invoke('napcat:connection'),
  napcatRepair: id => ipcRenderer.invoke('napcat:repair', String(id || '')),
  napcatRuntimeLogs: action => ipcRenderer.invoke('napcat:runtime-logs', String(action || '')),
  napcatStatus: () => ipcRenderer.invoke('napcat:status'),
  napcatManagedStatus: () => ipcRenderer.invoke('napcat:managed-status'),
  napcatManagedStart: () => ipcRenderer.invoke('napcat:managed-start'),
  napcatQrcode: () => ipcRenderer.invoke('napcat:qrcode'),
  openNapcatWebui: () => ipcRenderer.invoke('napcat:open-webui'),
  openConsole: () => ipcRenderer.invoke('app:open-console'),
  openChat: () => ipcRenderer.invoke('app:open-chat'),
  quit: () => ipcRenderer.invoke('app:quit'),
  openPet: () => ipcRenderer.invoke('pet:open'),
  setPetMenuOpen: (open) => ipcRenderer.invoke('pet:set-menu-open', Boolean(open)),
  setPetExpressionContext: (context) => ipcRenderer.invoke('pet:set-expression-context', context),
  setPetExpressionState: (source, state) => ipcRenderer.invoke('pet:set-expression-state', source, state),
  onPetPresentationRevoked: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('pet:presentation-revoked', listener);
    return () => ipcRenderer.removeListener('pet:presentation-revoked', listener);
  },
  setPetActivity: (activity, emotion, holdUntilStopped, source) => ipcRenderer.invoke(
    'pet:set-activity', String(activity || 'idle'), emotion == null ? '' : String(emotion), Boolean(holdUntilStopped), source,
  ),
  setPetMouthLevel: (level) => ipcRenderer.invoke('pet:set-mouth-level', Number(level)),
  setPetClickThrough: (enabled) => ipcRenderer.invoke('pet:set-click-through', Boolean(enabled)),
  getCompanionLife: (personaId) => ipcRenderer.invoke('chat:companion-life', String(personaId || '')),
  getCompanionMemoryOverview: (personaId) => ipcRenderer.invoke('chat:companion-memory-overview', String(personaId || '')),
  runCompanionMemoryAction: (payload) => ipcRenderer.invoke('chat:companion-memory-action', payload),
  getCompanionProactiveStatus: (personaId) => ipcRenderer.invoke('companion:proactive-status', String(personaId || '')),
  saveCompanionProactiveSettings: (payload) => ipcRenderer.invoke('companion:proactive-settings', payload),
  testCompanionProactive: (personaId) => ipcRenderer.invoke('companion:proactive-test', String(personaId || '')),
  getWebSearchSettings: () => ipcRenderer.invoke('web-search:settings-get'),
  saveWebSearchSettings: (payload) => ipcRenderer.invoke('web-search:settings-save', payload && typeof payload === 'object' ? payload : {}),
  testWebSearch: (query) => ipcRenderer.invoke('web-search:test', { query: String(query || 'OpenAI') }),
  surfFeed: (params) => ipcRenderer.invoke('surf:feed', params && typeof params === 'object' ? params : {}),
  surfRefresh: (personaId) => ipcRenderer.invoke('surf:refresh', String(personaId || '')),
  surfItem: (payload) => ipcRenderer.invoke('surf:item', payload && typeof payload === 'object' ? payload : {}),
  surfComment: (payload) => ipcRenderer.invoke('surf:comment', payload && typeof payload === 'object' ? payload : {}),
  surfSummarize: (payload) => ipcRenderer.invoke('surf:summarize', payload && typeof payload === 'object' ? payload : {}),
  surfReply: (payload) => ipcRenderer.invoke('surf:reply', payload && typeof payload === 'object' ? payload : {}),
  surfSaveSettings: (patch) => ipcRenderer.invoke('surf:settings', patch && typeof patch === 'object' ? patch : {}),
  surfTick: (payload) => ipcRenderer.invoke('surf:tick', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldState: (personaId) => ipcRenderer.invoke('life-world:state', String(personaId || '')),
  lifeWorldTick: (payload) => ipcRenderer.invoke('life-world:tick', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldAction: (payload) => ipcRenderer.invoke('life-world:action', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldSubscribe: (personaId) => ipcRenderer.invoke('life-world:subscribe', String(personaId || '')),
  lifeWorldUnsubscribe: () => ipcRenderer.invoke('life-world:unsubscribe'),
  lifeWorldObjects: () => ipcRenderer.invoke('life-world:objects'),
  lifeWorldPluginsReload: () => ipcRenderer.invoke('life-world:plugins-reload'),
  lifeWorldShelfAdd: (payload) => ipcRenderer.invoke('life-world:shelf-add', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldThemes: () => ipcRenderer.invoke('life-world:themes'),
  lifeWorldThemeAsset: (payload) => ipcRenderer.invoke('life-world:theme-asset', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldOpenThemesDir: () => ipcRenderer.invoke('life-world:open-themes-dir'),
  lifeWorldShop: () => ipcRenderer.invoke('life-world:shop'),
  lifeWorldShopBuy: (payload) => ipcRenderer.invoke('life-world:shop-buy', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldShopGift: (payload) => ipcRenderer.invoke('life-world:shop-gift', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldPluginsCreate: (payload) => ipcRenderer.invoke('life-world:plugins-create', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldPluginsPreview: (payload) => ipcRenderer.invoke('life-world:plugins-preview', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldPluginsTemplates: () => ipcRenderer.invoke('life-world:plugins-templates'),
  lifeWorldPluginsInstallTemplate: (templateId) => ipcRenderer.invoke('life-world:plugins-install-template', { templateId: String(templateId || '') }),
  lifeWorldPluginsToggle: (payload) => ipcRenderer.invoke('life-world:plugins-toggle', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldPluginsDelete: (payload) => ipcRenderer.invoke('life-world:plugins-delete', payload && typeof payload === 'object' ? payload : { modId: String(payload || '') }),
  lifeWorldNeighbors: (personaId) => ipcRenderer.invoke('life-world:neighbors', String(personaId || '')),
  lifeWorldNeighborSave: (payload) => ipcRenderer.invoke('life-world:neighbor-save', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldNeighborInteract: (payload) => ipcRenderer.invoke('life-world:neighbor-interact', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldNeighborMemoryDelete: (payload) => ipcRenderer.invoke('life-world:neighbor-memory-delete', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldVinylCatalog: (personaId) => ipcRenderer.invoke('life-world:vinyl-catalog', String(personaId || '')),
  lifeWorldVinylBuy: (payload) => ipcRenderer.invoke('life-world:vinyl-buy', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldVinylRecommend: (payload) => ipcRenderer.invoke('life-world:vinyl-recommend', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldVinylJam: (payload) => ipcRenderer.invoke('life-world:vinyl-jam', payload && typeof payload === 'object' ? payload : {}),
  mediaStatus: () => ipcRenderer.invoke('media:status'),
  mediaControl: (action) => ipcRenderer.invoke('media:control', { action: String(action || 'toggle') }),
  lifeWorldMcpStatus: () => ipcRenderer.invoke('life-world:mcp-status'),
  lifeWorldMcpBindingSave: (payload) => ipcRenderer.invoke('life-world:mcp-binding-save', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldMcpBindingTest: (payload) => ipcRenderer.invoke('life-world:mcp-binding-test', payload && typeof payload === 'object' ? payload : { buildingId: String(payload || '') }),
  lifeWorldOpenPluginsDir: () => ipcRenderer.invoke('life-world:open-plugins-dir'),
  lifeWorldSkinsList: () => ipcRenderer.invoke('life-world:skins-list'),
  lifeWorldSkinsSave: (payload) => ipcRenderer.invoke('life-world:skins-save', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldSkinsRemove: (slotKey) => ipcRenderer.invoke('life-world:skins-remove', String(slotKey || '')),
  lifeWorldSkinsOpenDir: () => ipcRenderer.invoke('life-world:skins-open-dir'),
  lifeWorldWeatherLocation: () => ipcRenderer.invoke('life-world:weather-location'),
  lifeWorldWeatherSetLocation: (payload) => ipcRenderer.invoke('life-world:weather-set-location', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldWeatherSearch: (query) => ipcRenderer.invoke('life-world:weather-search', String(query || '')),
  lifeWorldWeatherAutoDetect: (payload) => ipcRenderer.invoke('life-world:weather-autodetect', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldDeskPropConsume: (payload) => ipcRenderer.invoke('life-world:desk-prop-consume', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldFocusStart: (payload) => ipcRenderer.invoke('life-world:focus-start', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldFocusComplete: (payload) => ipcRenderer.invoke('life-world:focus-complete', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldFocusCancel: (payload) => ipcRenderer.invoke('life-world:focus-cancel', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldBottlesThrow: (payload) => ipcRenderer.invoke('life-world:bottles-throw', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldBottlesPick: (payload) => ipcRenderer.invoke('life-world:bottles-pick', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldPolaroidsSave: (payload) => ipcRenderer.invoke('life-world:polaroids-save', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldPolaroidsGet: (photoId) => ipcRenderer.invoke('life-world:polaroids-get', String(photoId || '')),
  lifeWorldOpenPolaroidsDir: () => ipcRenderer.invoke('life-world:open-polaroids-dir'),
  lifeWorldInvite: (payload) => ipcRenderer.invoke('life-world:invite', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldSandboxOp: (payload) => ipcRenderer.invoke('life-world:sandbox-op', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldTheaterTrigger: (payload) => ipcRenderer.invoke('life-world:theater-trigger', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldTheaterInterject: (payload) => ipcRenderer.invoke('life-world:theater-interject', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldTheaterInterjectReply: (payload) => ipcRenderer.invoke('life-world:theater-interject-reply', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldTheaterDismiss: (payload) => ipcRenderer.invoke('life-world:theater-dismiss', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldTeashopMix: (payload) => ipcRenderer.invoke('life-world:teashop-mix', payload && typeof payload === 'object' ? payload : {}),
  lifeWorldWorldBrainToggle: (payload) => ipcRenderer.invoke('life-world:world-brain-toggle', payload && typeof payload === 'object' ? payload : {}),
  onLifeWorldState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('life-world:state-update', listener);
    return () => ipcRenderer.removeListener('life-world:state-update', listener);
  },
  getSystemMonitorStatus: () => ipcRenderer.invoke('system-monitor:status'),
  saveSystemMonitorSettings: (payload) => ipcRenderer.invoke('system-monitor:settings', payload),
  testSystemMonitor: (personaId) => ipcRenderer.invoke('system-monitor:test', String(personaId || '')),
  deleteRelationMilestone: (personaId, milestoneId, mode) => ipcRenderer.invoke('relation:delete-milestone', { personaId: String(personaId || ''), milestoneId: String(milestoneId || ''), mode: String(mode || 'hybrid') }),
  reportPetProactiveFeedback: (payload) => ipcRenderer.invoke('companion:proactive-feedback', payload),
  setPetFocusMode: (enabled) => ipcRenderer.invoke('companion:set-focus-mode', Boolean(enabled)),
  onPetProactiveBubble: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('pet:proactive-bubble', listener);
    return () => ipcRenderer.removeListener('pet:proactive-bubble', listener);
  },
  onCompanionProactiveMessage: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('companion:proactive-message', listener);
    return () => ipcRenderer.removeListener('companion:proactive-message', listener);
  },
  peekScreenCapture: () => ipcRenderer.invoke('chat:peek-screen'),
  onGameWatchStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('companion:game-watch-status', listener);
    return () => ipcRenderer.removeListener('companion:game-watch-status', listener);
  },
  onDesktopReaction: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const ALLOWED_TYPES = new Set([
      'game_exit', 'deep_flow_start', 'deep_flow_end', 'rapid_switch',
      'media_fullscreen', 'low_battery', 'unlock_welcome', 'sedentary_90m', 'offline_traces',
    ]);
    const listener = (_event, payload) => {
      if (!payload || typeof payload !== 'object' || !ALLOWED_TYPES.has(payload.type)) return;
      callback({
        type: payload.type,
        active: typeof payload.active === 'boolean' ? payload.active : undefined,
        gameName: boundedText(payload.gameName, 36),
        category: boundedText(payload.category, 24),
        durationMin: Number.isFinite(payload.durationMin) ? Number(payload.durationMin) : undefined,
        minutes: Number.isFinite(payload.minutes) ? Number(payload.minutes) : undefined,
        awayMinutes: Number.isFinite(payload.awayMinutes) ? Number(payload.awayMinutes) : undefined,
        count: Number.isFinite(payload.count) ? Number(payload.count) : undefined,
        batteryPct: Number.isFinite(payload.batteryPct) ? Number(payload.batteryPct) : undefined,
        plugged: typeof payload.plugged === 'boolean' ? payload.plugged : undefined,
        shouldGreet: typeof payload.shouldGreet === 'boolean' ? payload.shouldGreet : undefined,
        shouldSpeak: typeof payload.shouldSpeak === 'boolean' ? payload.shouldSpeak : undefined,
        ts: Number.isFinite(payload.ts) ? Number(payload.ts) : Date.now(),
      });
    };
    ipcRenderer.on('companion:desktop-reaction', listener);
    return () => ipcRenderer.removeListener('companion:desktop-reaction', listener);
  },
  onPetFocusMode: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, muted) => callback(Boolean(muted));
    ipcRenderer.on('pet:focus-mode', listener);
    return () => ipcRenderer.removeListener('pet:focus-mode', listener);
  },
  setPetCompanionLife: (payload) => ipcRenderer.invoke('pet:set-companion-life', payload),
  onPetCompanionLife: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('pet:companion-life', listener);
    return () => ipcRenderer.removeListener('pet:companion-life', listener);
  },
  beginPetDrag: () => ipcRenderer.send('pet:drag-begin'),
  movePetDrag: () => ipcRenderer.send('pet:drag-move'),
  endPetDrag: () => ipcRenderer.send('pet:drag-end'),
  onPetClickThroughState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, enabled) => callback(Boolean(enabled));
    ipcRenderer.on('pet:click-through-state', listener);
    return () => ipcRenderer.removeListener('pet:click-through-state', listener);
  },
  onPetActivityState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('pet:activity-state', listener);
    return () => ipcRenderer.removeListener('pet:activity-state', listener);
  },
  onPetMouthLevel: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, level) => callback(Number(level));
    ipcRenderer.on('pet:mouth-level', listener);
    return () => ipcRenderer.removeListener('pet:mouth-level', listener);
  },
  onPetDragged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('pet:dragged', listener);
    return () => ipcRenderer.removeListener('pet:dragged', listener);
  },
  onPetPowerMode: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, mode) => {
      const normalized = mode === 'paused' || mode === 'idle' || mode === 'active' ? mode : 'idle';
      callback(normalized);
    };
    ipcRenderer.on('pet:power-mode', listener);
    return () => ipcRenderer.removeListener('pet:power-mode', listener);
  },
  openExternal: (url) => ipcRenderer.invoke('app:open-external', String(url)),
  updaterState: () => ipcRenderer.invoke('app:updater-state'),
  updaterConfig: (patch) => ipcRenderer.invoke('app:updater-config', patch && typeof patch === 'object' ? patch : {}),
  updaterCheck: () => ipcRenderer.invoke('app:updater-check'),
  updaterDownload: () => ipcRenderer.invoke('app:updater-download'),
  updaterCancel: () => ipcRenderer.invoke('app:updater-cancel'),
  updaterInstall: (opts) => ipcRenderer.invoke('app:updater-install', opts && typeof opts === 'object' ? opts : {}),
  updaterOpenRelease: () => ipcRenderer.invoke('app:updater-open-release'),
  onUpdaterStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('app:updater-status', listener);
    return () => ipcRenderer.removeListener('app:updater-status', listener);
  },
  onNavigate: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, page) => callback(page);
    ipcRenderer.on('app:navigate', listener);
    return () => ipcRenderer.removeListener('app:navigate', listener);
  },
  onBackendState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('app:backend-state', listener);
    return () => ipcRenderer.removeListener('app:backend-state', listener);
  },
  onPreferencesChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('app:preferences-changed', listener);
    return () => ipcRenderer.removeListener('app:preferences-changed', listener);
  },
  onAttachmentProgress: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('chat:attachment-progress', listener);
    return () => ipcRenderer.removeListener('chat:attachment-progress', listener);
  },
  agentState: () => ipcRenderer.invoke('agent:state'),
  agentUpdateConfig: (patch) => ipcRenderer.invoke('agent:update-config', patch && typeof patch === 'object' ? patch : {}),
  agentChooseCwd: () => ipcRenderer.invoke('agent:choose-cwd'),
  agentOpenProfileDir: () => ipcRenderer.invoke('agent:open-profile-dir'),
  agentRun: (payload) => ipcRenderer.invoke('agent:run', payload && typeof payload === 'object' ? payload : {}),
  agentStop: () => ipcRenderer.invoke('agent:stop'),
  agentInterject: (payload) => {
    const data = payload && typeof payload === 'object' ? payload : { text: payload };
    return ipcRenderer.invoke('agent:interject', {
      text: String(data.text || ''),
      source: String(data.source || ''),
      personaId: String(data.personaId || ''),
      chatContext: String(data.chatContext || ''),
      images: Array.isArray(data.images) ? data.images : [],
      attachments: Array.isArray(data.attachments) ? data.attachments : [],
    });
  },
  agentResumeWithSnapshot: (taskId) => ipcRenderer.invoke('agent:resume-with-snapshot', { taskId: String(taskId || '') }),
  agentResetSession: () => ipcRenderer.invoke('agent:reset-session'),
  agentCreateSession: (payload) => ipcRenderer.invoke('agent:create-session', payload && typeof payload === 'object' ? payload : {}),
  agentSwitchSession: (sessionId) => ipcRenderer.invoke('agent:switch-session', { sessionId: String(sessionId || '') }),
  agentRenameSession: (sessionId, title) => ipcRenderer.invoke('agent:rename-session', { sessionId: String(sessionId || ''), title: String(title || '') }),
  agentDeleteSession: (sessionId) => ipcRenderer.invoke('agent:delete-session', { sessionId: String(sessionId || '') }),
  agentInstallPlugin: (spec) => ipcRenderer.invoke('agent:install-plugin', { spec: String(spec || '') }),
  agentRemovePlugin: (name) => ipcRenderer.invoke('agent:remove-plugin', { name: String(name || '') }),
  agentApprove: (approvalId, allow, options = null) => ipcRenderer.invoke('agent:approve', {
    approvalId: String(approvalId || ''),
    allow: allow === true,
    allowKindForTask: Boolean(options && typeof options === 'object' && options.allowKindForTask === true),
  }),
  agentListModels: (payload) => ipcRenderer.invoke('agent:list-models', payload && typeof payload === 'object' ? payload : {}),
  agentTranslateThought: (taskId, thoughtId) => ipcRenderer.invoke('agent:translate-thought', {
    taskId: String(taskId || ''),
    thoughtId: String(thoughtId || ''),
  }),
  agentPickAttachments: () => ipcRenderer.invoke('agent:pick-attachments'),
  narrateAgentResult: (payload) => ipcRenderer.invoke('chat:narrate-agent', payload && typeof payload === 'object' ? payload : {}),
  polishAgentPrompt: (payload) => ipcRenderer.invoke('chat:polish-agent-prompt', payload && typeof payload === 'object' ? payload : {}),
  logAgentDispatch: (payload) => ipcRenderer.invoke('chat:log-agent-dispatch', payload && typeof payload === 'object' ? payload : {}),
  onAgentState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('agent:state', listener);
    return () => ipcRenderer.removeListener('agent:state', listener);
  },
  onAgentDelta: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('agent:delta', listener);
    return () => ipcRenderer.removeListener('agent:delta', listener);
  },
  onAgentCompleted: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('agent:completed', listener);
    return () => ipcRenderer.removeListener('agent:completed', listener);
  },
}));
}
