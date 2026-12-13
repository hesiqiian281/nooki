'use strict';
const crypto = require('node:crypto');
const { DESKTOP_TOOL_NAMES } = require('./tool-dispatcher');
const { GEOMETRY_STAGES } = require('./computer-geometry-diagnostics');
const { COMPUTER_POINT_FAILURES } = require('./computer-format');
const EVENTS = new Set(['task_start', 'task_result', 'task_stop', 'task_prepare', 'result_ack', 'tool_start', 'tool_result', 'tool_throw', 'native_result', 'capture_check', 'capture_result', 'target_policy', 'focus_restore', 'field_policy', 'resume_check', 'task_cancel', 'pause_state', 'preparation_stop']);
const REASONS = new Set(('ok failed rejected denied blocked cancelled uncertain timeout busy paused active running completed partial needs_user limit_reached expired answered input_sent zoomed '
  + 'action_invalid action_not_allowed confirmation_target_changed confirmation_target_invalid dpi_context_unavailable drag_duration_invalid focused_element_changed focused_element_unavailable '
  + 'hotkey_not_allowed lease_identity_changed lease_invalid lease_owner_changed lease_process_changed lease_runtime_changed mode_not_allowed point_obscured point_out_of_range point_outside_client scroll_amount_invalid '
  + 'target_changed target_closed target_dpi_changed target_dpi_unavailable target_focus_changed target_focus_denied target_geometry_changed target_geometry_missing target_invalid target_not_foreground target_not_visible target_role_mismatch '
  + 'text_invalid text_target_not_safe locked helper_failed helper_unavailable invalid_result invalid_request unsupported capture_failed capture_empty display_changed display_layout_changed '
  + 'task_scope_expired document_scope_changed confirmation_interrupted observation_changed request_expired tool_failed input_uncertain user_stopped time_limit '
  + 'irreversible sensitive commit window_control window_corner clipboard allow confirm AbortError TimeoutError ambiguous_target preparation_question runtime_unavailable '
  + 'post_action_observation_failed cancelled_after_input confirmation_target_unknown confirmation_expired review_expired extra_confirmation_declined sensitive_target_declined uia_snapshot_rejected lease_watch_failed lease_focus_lost lease_initialization_failed workbench_focused application_switch preparation_timeout '
  + 'clipboard_scope_required observation_only question_refused question_stopped submit_evidence_changed text_flow_consent_changed text_flow_scope_required text_flow_source_rejected retry_after_rollback '
  + 'pixel_target_clipboard pixel_target_irreversible uia_target_clipboard uia_target_irreversible focused_target_clipboard focused_target_irreversible').split(' '));
for (const code of ['focus_target_missing', 'focus_target_invalid', 'focus_target_ambiguous', 'focus_search_limit', 'focus_target_not_safe', 'focus_restored', 'focus_restore_failed', 'field_scope_changed', 'field_search', 'field_draft', 'field_unknown', 'field_unverified', 'field_user_approved', 'search_navigation', 'search_enter_refused', 'field_search_enter']) REASONS.add(code);
// 抓帧自己的两个结局以前没登记：document_changed（只读文档观察期间文档变了）与 mapping_failed
// （客户区映射算不出来）。它们和 capture_failed / target_changed 一样是有名字的拒绝，
// 不登记就塌成 unknown，日志里只剩「失败了一次」这一条信息。
for (const code of ['document_changed', 'mapping_failed']) REASONS.add(code);
for (const code of GEOMETRY_STAGES) REASONS.add(code);
for (const code of ['focus_unknown', 'lease_refresh_rejected', 'pause_not_acknowledged', 'resume_verification_failed', 'resume_not_acknowledged',
  'lease_events_lost', 'lease_target_destroyed', 'target_unavailable', 'decoration_unavailable', 'user_paused',
  'target_visual_changed', 'input_interference', 'window_refresh', 'resume_focus_timeout', 'pause_requested',
  'popup_not_enabled', 'popup_not_causal', 'unknown_popup', 'sensitive_popup', 'resource_scope_required', 'lease_unavailable']) REASONS.add(code);
// A native probe that throws refuses that one step, it does not fail the run, so each has its
// own receipt status. Unregistered they would be recorded as 'unknown', and the log could not
// tell a stale hit test from a stuck focus restore.
for (const code of ['target_check_failed', 'hit_test_failed', 'value_write_focus_failed', 'focus_test_failed']) REASONS.add(code);
// Resume-relock exits. The loop used to break silently, so a run whose log read
// "every check ok" still ended as lease_refresh_rejected with no branch named.
for (const code of ['input_in_flight', 'popup_confirmation_declined', 'window_blocked',
  'window_source_unavailable', 'lease_commit_failed', 'overlay_failed', 'binding_changed',
  'control_resume_failed', 'resume_timeout']) REASONS.add(code);
// The task's own stop path aborts /app/api/computer/start locally, so its closing result used to
// be reported as a model connection break. Name the self-stop instead of leaving it 'unknown'.
REASONS.add('self_stopped');
// 暂停期间把窗口拖到另一块屏（缩放不同）不是换窗：身份、标题、客户区像素尺寸都没变，
// 只是 displayId/dpi 变了。重锚要能在日志里和「换窗」区分开，不能落成 unknown。
REASONS.add('display_reanchored');
// 准备阶段的停止以前只有 preparation_expired / preparation_cancelled 两种 message，
// 一份日志读不出是谁停的（复跑台最近 4 次 FAIL 都卡在这里）。aborted（任务被取消）、
// scope_changed（授权或作用域变了）与回给渲染进程的 preparation_uncertain 一并登记，
// 否则它们会静默落成 unknown，等于又把三种成因压回一种。expired 早就在闭集里。
for (const code of ['aborted', 'scope_changed', 'preparation_uncertain']) REASONS.add(code);

// Control-ref aiming resolves the window in the host, so its refusals are enum causes too.
// element_ref_offscreen 已经不再产出，但仍注册：历史日志里还有它，解析成 unknown 就白丢了一整段
// 无区分度的历史。它的两个后继各自对应一种可行动的原因（控件被禁用 / 几何算不出点）。
for (const code of ['post_input_reobserve_pending', 'text_keyboard_busy', 'fresh_inspection_required', 'native_value_unavailable',
  'element_ref_missing', 'element_ref_offscreen', 'element_ref_conflict',
  'element_ref_disabled', 'element_ref_geom_unavailable']) REASONS.add(code);
// 按 ref 瞄准时命中点上是别的控件（快照矩形已过期）：零输入拒绝，不该在日志里显示 unknown。
REASONS.add('element_ref_stale');
// 按 ref 瞄准时主机按控件身份重新量不到那个控件：同样是零输入拒绝，也要有名有姓。
REASONS.add('ref_target_missing');
// Native focus refusals that name their own cause: a logical rebind with no RuntimeId to
// compare, and a required field context that could not be collected. Unregistered they
// would be written as 'unknown', which is the ambiguity these codes exist to end.
for (const code of ['logical_matched', 'field_context_unavailable']) REASONS.add(code);
// Lease-initialization causes. Both initializers used to collapse a dozen conditions into a
// bare `return false`, so the host could only report "lease_initialization_failed" and two
// real two-app failures on 2026-10-14 were undiagnosable. These codes name the first
// condition that failed - enum values only, never titles/paths/identities.
for (const code of ['window_lease_scope_lost', 'window_lease_unreadable', 'window_lease_handle_changed',
  'window_lease_title_changed', 'window_lease_not_foreground', 'window_lease_rect_changed', 'window_lease_client_changed',
  'window_lease_dpi_changed', 'window_lease_create_failed', 'window_lease_watch_not_ready', 'window_lease_recheck_failed',
  'apps_precondition', 'apps_primary_mismatch', 'apps_member_lease_unreadable', 'apps_member_window_mismatch',
  'apps_member_owned', 'apps_member_invisible', 'apps_member_disabled', 'apps_member_title_changed',
  'apps_member_target_blocked', 'apps_member_identity_changed', 'apps_member_lease_create_failed',
  'apps_member_watch_not_ready', 'apps_text_flow_unavailable']) REASONS.add(code);
// 几何失败的子条件与几何无关的原因放在一个闭集里：rect 与 detail 是「为什么算不出点」的全部
// 证据，但它只能落在已知取值上，不能把控件名字或异常文本带进日志。
const POINT_DETAILS = new Set([...COMPUTER_POINT_FAILURES, 'disabled', 'point_out_of_range']);
// 准备阶段停止：code 是回到渲染进程的那三种结局，stage 是最后一次 publish 的 phase
// （startInternal 只会发 resolving / launching / activating；取不到就写 none）。
const PREPARATION_STOP_CODES = new Set(['cancelled', 'time_limit', 'preparation_uncertain']);
const PREPARATION_STAGES = new Set(['none', 'resolving', 'launching', 'activating']);
const FIELD_REASONS = new Set('safe confirmed_unlabelled writability_unknown not_checked field_unavailable foreign_process password_or_unknown disabled_or_unknown not_focusable read_only runtime_id_missing not_edit label_empty label_sensitive label_encoding_invalid focus_not_in_window label_unavailable sensitive_unlabelled'.split(' '));
const CONTROL_TYPES = new Set('Button Calendar CheckBox ComboBox Custom DataGrid DataItem Document Edit Group Header HeaderItem Hyperlink Image List ListItem Menu MenuBar MenuItem Pane ProgressBar RadioButton ScrollBar Separator Slider Spinner SplitButton StatusBar Tab TabItem Table Text Thumb TitleBar ToolBar ToolTip Tree TreeItem Window'.split(' '));
const number = value => Number.isFinite(value) && value >= 0 && value <= 1e9 ? Math.round(value) : null;
const flag = value => value === true ? 1 : value === false ? 0 : null;
function trace(value) {
  return typeof value === 'string' && /^[a-f0-9]{48}$/.test(value)
    ? crypto.createHash('sha256').update(value).digest('hex').slice(0, 12) : 'none';
}
function diagnosticReason(value) { return REASONS.has(value) ? value : 'unknown'; }
function normalizeFieldScopeDiagnostic(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const reasons = new Set(['same', 'scope_invalid', 'context_missing', 'context_invalid', 'sensitive_context',
    'ambiguous_context', 'context_changed', 'anchor_changed', 'role_changed', 'scope_expired', 'business_changed', 'display_refreshed',
    'peers_refreshed']);
  return { reason: reasons.has(value.reason) ? value.reason : 'unknown',
    ...Object.fromEntries(['contextPresent', 'contextChanged', 'anchorChanged', 'ancestorsChanged', 'peersChanged', 'businessChanged', 'parentChanged', 'transientPeersPresent', 'roleChanged', 'sensitive', 'uniqueEdit', 'runtimeMatched']
      .map(key => [key, typeof value[key] === 'boolean' ? value[key] : null])) };
}
function normalizeNativeTargetDiagnostic(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return { phase: ['point', 'focus'].includes(value.phase) ? value.phase : 'unknown',
    reason: ['same', 'logical_matched', 'actual_missing', 'proof_missing', 'process_changed', 'runtime_changed', 'control_type_changed', 'label_changed', 'password_changed'].includes(value.reason) ? value.reason : 'unknown',
    ...Object.fromEntries(['actualAvailable', 'proofPresent', 'processChanged', 'runtimeChanged', 'controlTypeChanged', 'labelChanged', 'passwordChanged']
      .map(key => [key, typeof value[key] === 'boolean' ? value[key] : null])),
    ...(normalizeFieldScopeDiagnostic(value.scope) ? { scope: normalizeFieldScopeDiagnostic(value.scope) } : {}) };
}
// Keep the native boolean schema across worker transport; numeric log flags are
// produced only at the final logging boundary. Never retain labels or identities.
function normalizeNativeTextDiagnostic(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const control = typeof value.controlType === 'string' ? value.controlType.replace(/^ControlType\./, '') : '';
  return { phase: ['point', 'focus'].includes(value.phase) ? value.phase : 'unknown',
    reason: FIELD_REASONS.has(value.reason) ? value.reason : 'unknown',
    controlType: CONTROL_TYPES.has(control) ? `ControlType.${control}` : 'unknown',
    ...Object.fromEntries(['available', 'processMatch', 'password', 'enabled', 'focusable', 'readOnly', 'runtimePresent', 'labelPresent']
      .map(key => [key, typeof value[key] === 'boolean' ? value[key] : null])) };
}
function nativeFieldDiagnostic(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const control = typeof value.controlType === 'string' ? value.controlType.replace(/^ControlType\./, '') : '';
  return { phase: ['point', 'focus'].includes(value.phase) ? value.phase : 'unknown',
    reason: FIELD_REASONS.has(value.reason) ? value.reason : 'unknown', control: CONTROL_TYPES.has(control) ? control : 'unknown',
    ...Object.fromEntries(['available', 'processMatch', 'password', 'enabled', 'focusable', 'readOnly', 'runtimePresent', 'labelPresent'].map(key => [key, flag(value[key])])) };
}

function nativeHitDiagnostic(result, processId, mode) {
  if (!['hitTest', 'focusTest'].includes(mode) || !result || typeof result !== 'object' || Array.isArray(result)) return null;
  const decode = value => typeof value === 'string' && value.length <= 2048 ? Buffer.from(value, 'base64').toString('utf8') : '';
  // The decoded control type is native text, not an enum: it used to be copied straight
  // into the log line. Keep only a known UIA kind and fall back to the existing unknown
  // marker, the same way normalizeNativeTextDiagnostic already does.
  const hit = decode(result.controlTypeBase64).replace(/^ControlType\./, '');
  return { phase: mode === 'hitTest' ? 'point' : 'focus', reason: 'not_checked',
    controlType: CONTROL_TYPES.has(hit) ? 'ControlType.' + hit : 'unknown', available: result.available,
    processMatch: Number.isInteger(result.processId) && Number.isInteger(processId) ? result.processId === processId : null,
    password: result.isPassword, enabled: result.enabled, focusable: result.keyboardFocusable, readOnly: result.readOnly,
    runtimePresent: Array.isArray(result.runtimeId) ? result.runtimeId.length > 0 : null,
    labelPresent: typeof result.labelBase64 === 'string' ? Boolean(decode(result.labelBase64).trim()) : null };
}
// x,y,width,height 都是整数才写出来，否则只写 none：半截矩形比没有更误导。
function rectText(rect) {
  if (!rect || typeof rect !== 'object' || Array.isArray(rect)) return 'none';
  const values = [rect.x, rect.y, rect.width, rect.height];
  return values.every(Number.isInteger) ? values.join(',') : 'none';
}
// Build a fixed-size line, never serialize a caller object or an error message.
function formatComputerDiagnostic(context, event, fields = {}) {
  if (!EVENTS.has(event)) return '';
  // 准备阶段停止发生在任何任务 context 之前（main.js 传 null），run 一度只能是 none：同一场日志里
  // 两条准备停止彼此无法区分，只能靠时间戳对。次序不能反 —— 有会话时 run 仍是会话 id 的哈希（既有行
  // 逐字不变），只有无 context 时才回落到调用方自带、同样只认 48 位十六进制的 runId。
  const row = { v: 1, run: trace(context?.sessionId || fields.runId), request: trace(fields.requestId || context?.activeRequestId), event,
    tool: DESKTOP_TOOL_NAMES.includes(fields.tool) ? fields.tool : 'none',
    mode: ['inspect', 'hitTest', 'focus', 'focusTest', 'execute'].includes(fields.mode) ? fields.mode : 'none',
    reason: diagnosticReason(fields.reason), status: diagnosticReason(fields.status) };
  if (event === 'task_cancel') row.origin = ['toolbar', 'question_cancel', 'review_cancel', 'answer_failure', 'internal'].includes(fields.origin) ? fields.origin : 'unknown';
  if (event === 'preparation_stop') {
    // 事故后必须能回答四件事：谁停的准备（reason 走上面的闭集，不认识才是 unknown）、
    // 回给渲染进程的码、窗口是不是可能已经变了、停在哪一步。四个字段都只取闭集里的值。
    row.code = PREPARATION_STOP_CODES.has(fields.code) ? fields.code : 'cancelled';
    row.status = row.code; // 这条事件没有别的结局可写：码就是这一次的结论。
    row.mayHaveChangedWindow = flag(fields.mayHaveChangedWindow) === 1 ? 1 : 0;
    row.stage = PREPARATION_STAGES.has(fields.stage) ? fields.stage : 'none';
  }
  for (const key of ['generation', 'durationMs', 'steps', 'remainingMs', 'elementCount', 'textUnits']) {
    const value = number(fields[key]); if (value !== null) row[key] = value;
  }
  for (const key of ['ok', 'uncertain', 'inputInFlight', 'cancelled', 'locked', 'hasObservation', 'foreground', 'hasFieldContext', 'uniqueEdit']) {
    const value = flag(fields[key]); if (value !== null) row[key] = value;
  }
  // 这个控件矩形是「主机为什么算不出点」的第一手证据：真机上 Edit 的 UIA 矩形是否为 0×0，
  // 只有在拒绝那一刻落盘才能回答，事后再去取已经被刷新了。
  if (fields.rect !== undefined) row.rect = rectText(fields.rect);
  if (POINT_DETAILS.has(fields.detail)) row.detail = fields.detail;
  const field = nativeFieldDiagnostic(fields.textDiagnostic); if (field) row.field = field;
  const comparison = normalizeNativeTargetDiagnostic(fields.targetDiagnostic);
  if (comparison) row.comparison = { phase: comparison.phase, reason: comparison.reason,
    ...Object.fromEntries(Object.entries(comparison).filter(([key]) => !['phase', 'reason', 'scope'].includes(key)).map(([key, value]) => [key, flag(value)])),
    ...(comparison.scope ? { scope: { reason: comparison.scope.reason,
      ...Object.fromEntries(Object.entries(comparison.scope).filter(([key]) => key !== 'reason').map(([key, value]) => [key, flag(value)])) } } : {}) };
  return JSON.stringify(row);
}
module.exports = { formatComputerDiagnostic, normalizeNativeTargetDiagnostic, normalizeNativeTextDiagnostic, nativeFieldDiagnostic, nativeHitDiagnostic, diagnosticReason, trace, rectText };
