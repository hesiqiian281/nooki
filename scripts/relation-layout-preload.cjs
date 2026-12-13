'use strict';

// Synthetic, offline APIs only. This probe cannot start a bot or inject input.
const { contextBridge } = require('electron');
const relationship = {
  persona_id: 'p_12345678', persona_name: '布局测试角色', enabled: true,
  tracking_enabled: true, injected: true, mode: 'hybrid', has_record: true,
  level: '熟悉', affection: 40, trust: 30, mood: 2, arousal: 25,
  stage_profile_enabled: true, stage_selection: 'auto', stage_label: '中阶段', stage_reason: '合成阶段说明',
  growth_revision: 1, relation_events: [{ id: 'a'.repeat(32), label: '支持反馈', kind: 'support', quote: '谢谢你帮我解决了报错' }],
};
const stageProfile = { version: 1, enabled: false, style_id: 'original', relationship_kind: 'friendship', active_stage: 'low',
  stages: Object.fromEntries(['low', 'medium', 'high'].map(key => [key, {
    tone: '', closeness: '', initiative: '', address: '', emotion: '', boundaries: [], examples: [],
  }])) };
let storedStage = stageProfile;
let pendingPreparation = null, preparationCalls = 0, pendingRequestId = '', answerCalls = 0;
const stageView = id => ({ ok: true, persona_id: id, persona_name: '离线合成角色', revision: '1'.repeat(64), profile: storedStage, warnings: [] });
const api = {
  state: async () => ({ backendReady: false, error: '离线布局测试' }),
  history: async () => ({ ok: true, messages: [], relationship }),
  preferences: async () => ({ ok: false }),
  backgroundTaskStatus: async () => ({ ok: false }),
  computerAssistStatus: async () => ({ ok: false }),
  computerQuestionState: async () => ({ ok: true, question: null }),
  computerActionReviewState: async () => ({ ok: true, review: null }),
  computerWebTaskView: async () => ({ ok: true, view: null }),
  computerV2Settings: async () => ({ ready: true, apps: [], taskRouting: { routingEnabled: true } }),
  prepareComputerTask: async envelope => { preparationCalls++; pendingRequestId = envelope.requestId; return new Promise(resolve => { pendingPreparation = resolve; }); },
  answerComputerPreparation: async envelope => {
    if (envelope.requestId !== pendingRequestId || envelope.questionRef !== 'b'.repeat(48) || envelope.candidateRef !== 'a'.repeat(48)) return {ok:false,error:'合成续接不匹配'};
    answerCalls++; return {ok:true,outcome:'partial',goalVerified:false,text:'合成选择已接收，未操作实际应用。'};
  },
  cancelComputerPreparation: async () => { pendingPreparation?.({ ok: false, cancelled: true }); pendingPreparation = null; return { ok: true }; },
  setPetActivity: async () => ({ ok: true }),
  setPetMouthLevel: async () => ({ ok: true }),
  clearScreenCapture: async () => ({ ok: true }),
  personas: async () => ({ ok: true, personas: [{ id: 'p_12345678', name: '离线合成角色' }, { id: 'p_87654321', name: '第二角色' }] }),
  stageProfile: async id => stageView(id),
  saveStageProfile: async payload => { storedStage = payload.profile; return stageView(payload.personaId); },
  previewStageProfile: async () => ({ ok: true, note: '离线合成预览，不调用模型', combined: '稳定基础身份\n<script>不执行</script>\n' + '阶段规则长文本。'.repeat(200), model_called: false }),
  stageExample: async () => ({ ok: true, profile: stageProfile }),
  importStageProfile: async () => ({ canceled: true }),
  exportStageProfile: async () => ({ canceled: true }),
  relationEvents: async () => ({ ok: true, events: Array.from({ length: 30 }, (_value, index) => ({ id: index.toString(16).padStart(32, '0'), label: '离线合成反馈', quote: '测试来源，不读取真实聊天。' })) }),
  relationEvent: async () => ({ ok: true, relationship }),
  memoryView: async () => ({ ok: true, revision: 1, facts_revision: 'f'.repeat(64), settings: { enabled: false, auto_preferences: false },
    recall: { persona_id: 'p_12345678', scope: 'desktop:local-user:persona:p_12345678', system_chars: 4200, system_limit: 20000, usage_status: 'recorded', injected_ids: ['m_0000000000'], used_ids: ['m_0000000000'], counts: { irrelevant: 10, rank_limit: 2 },
      blocks: { pinned: { chars: 100, limit: 500 }, related: { chars: 320, limit: 1000 }, identity: { chars: 1000, limit: 4800 }, stage: { chars: 3000, limit: 4000, trimmed: true } },
      candidates: [{ id: 'm_0000000000', reason: 'explicit_pin', status: 'injected', usage: 'recorded', source: '<script>仅纯文本</script>' }, { id: 'm_0000000001', reason: 'lexical_overlap', matched_count: 2, overlap: .5, status: 'budget' }] },
    facts: Array.from({ length: 20 }, (_value, index) => ({ id: 'm_' + index.toString(16).padStart(10, '0'), text: '离线合成偏好，不读取真实数据。' + index, scope: 'desktop:local-user:persona:p_12345678', persona: 'p_12345678', memory_type: 'preference', editable: true,
      desktop_provenance: { message_id: 'a'.repeat(32), origin: 'explicit_user', quote: '<script>纯文本来源</script>' } })),
    candidates: [{ id: 'a'.repeat(32), text: '我喜欢咖啡', category: 'preference', confidence: 0.95, status: 'pending', provenance: { quote: '我喜欢咖啡', origin: 'model_candidate' } }], jobs: [{ id: 'b'.repeat(32), status: 'queued', attempts: 0 }] }),
  memoryMutate: async () => ({ ok: false, error: '离线合成错误：未确认保存，草稿应保留。' }),
};
const layoutListeners = new Map();
for (const event of ['Navigate', 'ScreenCleared', 'ScreenSubmitted', 'ScreenAssistStatus',
  'ComputerAssistStatus', 'ComputerAssistOpen', 'BackendState', 'PreferencesChanged',
  'AttachmentProgress', 'ComputerQuestion', 'ComputerActionReview', 'ComputerWebTaskView']) api[`on${event}`] = callback => {
    layoutListeners.set(event, callback); return () => layoutListeners.delete(event);
  };
contextBridge.exposeInMainWorld('whaleApp', api);
// Offline smoke only. This preload is never used by the product main process.
contextBridge.exposeInMainWorld('whaleLayoutFixture', { emit: (event, payload) => layoutListeners.get(event)?.(payload),
  finishPreparation: result => { pendingPreparation?.(result); pendingPreparation = null; },
  askTarget: () => { pendingPreparation?.({ok:false,code:'preparation_question',question:{requestId:pendingRequestId,
    ref:'b'.repeat(48),expiresAtMs:Date.now()+30000,message:'合成提问：选择目标后继续同一任务',
    choices:[{ref:'a'.repeat(48),name:'合成应用',windowTitle:'离线夹具窗口',kind:'approved',requiresAuthorization:false}]}});pendingPreparation=null; },
  preparationCalls: () => preparationCalls, answerCalls: () => answerCalls });
