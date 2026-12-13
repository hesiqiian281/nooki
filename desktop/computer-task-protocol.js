'use strict';

const { MAX_STEPS, MAX_DURATION_SECONDS, validateLimits } = require('./computer-assist-session');
const { computerRuntimeResourceSnapshot } = require('./computer-runtime-resources');

const COMPUTER_TASK_PROTOCOL_VERSION = 2;
const COMPUTER_AUTHORIZATION_POLICY_VERSION = 1;
const DEFAULT_TASK_LIMITS = Object.freeze({ maxSteps: 10, maxDurationSeconds: 120 });
const LIVE_STAGES = ['B1', 'B2', 'B3', 'B4a', 'B4b', 'B5a', 'B5b1', 'B5b2c-local', 'B5b2e-observe', 'B5b3e-web-observe', 'B5b3f-web-lifecycle', 'B5b4-resource-lifecycle', 'B6a-task-preparation', 'B6b-configuration-lifecycle', 'B6c-session-startup', 'B6d-action-lifecycle', 'B6e-resource-lifecycle', 'B6f-owned-host-lifecycle', 'B6g-model-budget', 'B6h-model-usage', 'B6i-host-timing', 'B6j-entry-timing', 'B6k-progress-lifecycle', 'B6l-input-source', 'B6m-pointer-foundation'];
const REQUEST_FIELDS = new Set(['protocolVersion', 'mode', 'task', 'maxSteps', 'maxDurationSeconds', 'choiceRef', 'resource', 'url']);
const ERROR_MESSAGES = Object.freeze({
  invalid_request: '电脑任务格式无效。',
  unsupported_protocol: '电脑任务协议版本不受支持。',
  explicit_mode_required: '请先明确选择“帮我操作”模式。',
  invalid_task: '请填写 1–1000 字的任务，不能包含隐藏控制字符。',
  invalid_limits: '电脑任务上限为 40 步、600 秒。',
  feature_disabled: '新版电脑协助尚未启用，原手动入口仍可使用。',
  foundation_only: '新版协议基础已准备；自动开始和应用启动尚未接入。',
  unsupported_platform: '电脑操作目前仅支持 Windows。',
  locked: '系统已锁屏，不能开始电脑任务。',
  exiting: '应用正在退出，不能开始电脑任务。',
  busy: '已有电脑任务或屏幕协助正在运行。',
  backend_unavailable: '机器人服务尚未就绪。',
  policy_changed: '授权策略版本已变化，需要重新配置。',
  stale_generation: '任务状态已变化，旧请求已丢弃。',
  invalid_transition: '当前任务状态不允许此操作。',
  step_limit: '电脑任务已达到步数上限。',
  time_limit: '电脑任务已达到时长上限。',
  recipient_check_required: '聊天任务入口已接入；开始前仍须校验应用权限与截图接收方。',
});

function taskError(code) {
  const safeCode = Object.hasOwn(ERROR_MESSAGES, code) ? code : 'invalid_request';
  return Object.freeze({ ok: false, code: safeCode, error: ERROR_MESSAGES[safeCode] });
}

// Intent only. Neither this request nor its normalized value is an input grant.
// Renderer/model-supplied grants, paths, app identities and capture tokens are rejected.
function normalizeComputerTaskRequest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || ['protocolVersion', 'mode', 'task'].some(key => !Object.hasOwn(raw, key))
      || Object.keys(raw).some(key => !REQUEST_FIELDS.has(key))) return taskError('invalid_request');
  if (raw.protocolVersion !== COMPUTER_TASK_PROTOCOL_VERSION) return taskError('unsupported_protocol');
  if (raw.mode !== 'operate') return taskError('explicit_mode_required');
  if (typeof raw.task !== 'string' || raw.task.length > 1000
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw.task)
      || Buffer.byteLength(raw.task, 'utf8') > 4000 || !raw.task.trim()) return taskError('invalid_task');
  const maxSteps = raw.maxSteps === undefined ? DEFAULT_TASK_LIMITS.maxSteps : raw.maxSteps;
  const maxDurationSeconds = raw.maxDurationSeconds === undefined
    ? DEFAULT_TASK_LIMITS.maxDurationSeconds : raw.maxDurationSeconds;
  if (!validateLimits(maxSteps, maxDurationSeconds)) return taskError('invalid_limits');
  if (raw.choiceRef !== undefined && (typeof raw.choiceRef !== 'string' || !/^[a-f0-9]{48}$/.test(raw.choiceRef))) return taskError('invalid_request');
  if (Object.hasOwn(raw, 'resource') && (!['text-file', 'text-file-observe', 'web-page-observe'].includes(raw.resource) || Object.hasOwn(raw, 'choiceRef'))) return taskError('invalid_request');
  const web = raw.resource === 'web-page-observe';
  const url = web ? require('./computer-resource-authorization').normalizeWebResource(raw.url) : null;
  if (web ? !url : Object.hasOwn(raw, 'url')) return taskError('invalid_request');
  return Object.freeze({ ok: true, request: Object.freeze({
    protocolVersion: COMPUTER_TASK_PROTOCOL_VERSION, mode: 'operate', task: raw.task.trim(),
    maxSteps, maxDurationSeconds, ...(raw.choiceRef === undefined ? {} : { choiceRef: raw.choiceRef }),
    ...(raw.resource === undefined ? {} : { resource: raw.resource }),
    ...(web ? { url } : {}),
  }) });
}

function computerTaskReadiness({ preferences = {}, platform = process.platform,
  locked = false, exiting = false, busy = false, backendReady = false, implementationStage = 'B0' } = {}) {
  if (preferences.computerAssistPolicyVersion !== COMPUTER_AUTHORIZATION_POLICY_VERSION) return 'policy_changed';
  if (preferences.computerAssistV2Enabled !== true) return 'feature_disabled';
  if (platform !== 'win32') return 'unsupported_platform';
  if (exiting) return 'exiting';
  if (locked) return 'locked';
  if (busy) return 'busy';
  if (!backendReady) return 'backend_unavailable';
  // B0 must never advertise a live executor merely because the flag is enabled.
  return LIVE_STAGES.includes(implementationStage) ? 'recipient_check_required' : 'foundation_only';
}

function contextStageReady(context) { return LIVE_STAGES.includes(context?.implementationStage); }

function computerTaskDiagnostics(context = {}) {
  const readiness = computerTaskReadiness(context);
  return Object.freeze({
    ok: true, protocolVersion: COMPUTER_TASK_PROTOCOL_VERSION,
    policyVersion: COMPUTER_AUTHORIZATION_POLICY_VERSION,
    enabled: context.preferences?.computerAssistV2Enabled === true,
    implementationStage: contextStageReady(context) ? context.implementationStage : 'B0', readiness, canStart: false,
    message: ERROR_MESSAGES[readiness],
    runtimeResources: computerRuntimeResourceSnapshot(context.runtimeResources),
    limits: { ...DEFAULT_TASK_LIMITS, hardMaxSteps: MAX_STEPS, hardMaxDurationSeconds: MAX_DURATION_SECONDS },
    capabilities: { taskFirstEntry: contextStageReady(context), automaticCapture: contextStageReady(context), applicationLaunch: LIVE_STAGES.slice(1).includes(context.implementationStage),
      crossApplication: LIVE_STAGES.slice(5).includes(context.implementationStage), targetOverlay: LIVE_STAGES.slice(2).includes(context.implementationStage),
      windowLeaseRefresh: LIVE_STAGES.slice(3).includes(context.implementationStage), ownedPopups: LIVE_STAGES.slice(4).includes(context.implementationStage),
      textTransfer: LIVE_STAGES.slice(6).includes(context.implementationStage),
      localTextOpening: LIVE_STAGES.slice(7).includes(context.implementationStage),
      textResourceObservation: LIVE_STAGES.slice(8).includes(context.implementationStage),
      webResourceObservation: LIVE_STAGES.slice(9).includes(context.implementationStage),
      boundedWebConfirmation: LIVE_STAGES.slice(10).includes(context.implementationStage),
      boundedTextResourceWait: LIVE_STAGES.slice(11).includes(context.implementationStage),
      boundedTaskPreparation: LIVE_STAGES.slice(12).includes(context.implementationStage),
      boundedConfigurationWait: LIVE_STAGES.slice(13).includes(context.implementationStage),
      boundedSessionStartup: LIVE_STAGES.slice(14).includes(context.implementationStage),
      boundedActionWait: LIVE_STAGES.slice(15).includes(context.implementationStage),
      boundedResourceRetention: LIVE_STAGES.slice(16).includes(context.implementationStage),
      boundedOwnedHostCleanup: LIVE_STAGES.slice(17).includes(context.implementationStage),
      boundedModelRequests: LIVE_STAGES.slice(18).includes(context.implementationStage),
      modelUsageReceipts: LIVE_STAGES.slice(19).includes(context.implementationStage),
      hostStageTiming: LIVE_STAGES.slice(20).includes(context.implementationStage),
      entryStageTiming: LIVE_STAGES.slice(21).includes(context.implementationStage), resourceOpening: false, clipboardTransfer: false },
  });
}

module.exports = { COMPUTER_TASK_PROTOCOL_VERSION, COMPUTER_AUTHORIZATION_POLICY_VERSION,
  DEFAULT_TASK_LIMITS, ERROR_MESSAGES, taskError, normalizeComputerTaskRequest,
  computerTaskReadiness, computerTaskDiagnostics };
