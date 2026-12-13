'use strict';
const crypto = require('node:crypto');

// Geometry diagnosis for coordinate failures (C4).
//
// Why this exists: when a coordinate step is refused, the host knows exactly which
// geometry it compared, but the user only ever sees a status code — so a real failure
// cannot be diagnosed without guessing. This module turns one refusal into a bounded,
// anonymous record: numbers and enums only, no titles, no handles, no process ids, no
// paths, no text and no image data. It never decides anything and never grants
// permission; it exists purely so a failure can be explained instead of guessed at.
//
// The reader-side allowlist is deliberately closed: any status outside STAGES becomes
// `unknown`, so no native string can ride this channel into a log or a UI.
// The native helpers report a refusal through `error`, and that string is the real
// cause. This allowlist is the only set of causes that may be displayed or logged: it
// covers the window checks, the lease checks and the action checks, and anything else
// still collapses to `unknown` so no native string can ride this channel out.
const VERSION = 1;
const STAGES = Object.freeze(['point_outside_client', 'point_obscured', 'target_not_foreground',
  'target_geometry_changed', 'target_dpi_changed', 'point_out_of_range', 'mapping_failed',
  'target_changed', 'target_geometry_missing', 'target_focus_changed', 'focused_element_changed',
  'lease_invalid', 'lease_process_changed', 'lease_runtime_changed', 'lease_owner_changed',
  'lease_identity_changed', 'lease_confirmation_required', 'lease_renewal_limit',
  'action_invalid', 'action_not_allowed', 'confirmation_target_invalid', 'confirmation_target_unknown',
  'dpi_context_unavailable', 'cursor_move_failed', 'input_uncertain', 'text_target_not_safe',
  'confirmation_target_changed', 'field_scope_changed', 'target_closed', 'target_not_visible', 'unknown']);
// Human wording per cause. A cause without its own wording still prints the raw code,
// which is more useful than claiming the reason is unknown.
const WHERE = Object.freeze({
  field_scope_changed: '输入框用途或上下文授权核验未通过（不是坐标越界）',
  point_outside_client: '坐标落在目标客户区之外',
  point_obscured: '坐标被其他窗口遮挡',
  target_not_foreground: '目标窗口不在前台',
  target_geometry_changed: '窗口几何与预期不一致',
  target_dpi_changed: '窗口 DPI 与预期不一致',
  point_out_of_range: '坐标超出系统范围',
  mapping_failed: '截图比例与窗口尺寸不匹配',
  target_changed: '目标窗口已改变',
  target_geometry_missing: '缺少可核验的窗口几何',
  target_focus_changed: '目标窗口的焦点已变化',
  focused_element_changed: '焦点控件已变化',
  lease_invalid: '窗口租约证明格式无效',
  lease_process_changed: '目标进程实例已变化',
  lease_runtime_changed: '目标窗口实例已重建',
  lease_owner_changed: '目标窗口的归属已变化',
  lease_identity_changed: '已批准的应用身份已变化',
  lease_confirmation_required: '租约要求再次确认',
  lease_renewal_limit: '窗口租约续期已达上限',
  action_invalid: '动作参数无效',
  action_not_allowed: '该动作不被允许',
  confirmation_target_invalid: '待确认的控件身份无效',
  confirmation_target_unknown: '无法绑定待确认的控件身份',
  dpi_context_unavailable: '无法建立 DPI 感知上下文',
  cursor_move_failed: '鼠标无法移动到目标点',
  input_uncertain: '输入结果无法确认',
});
const MAPPING_KINDS = Object.freeze(['none', 'window', 'client']);
const RECT_LIMIT = 32768, COORD_LIMIT = 32767, DPI_MIN = 48, DPI_MAX = 768;
const NORMALIZED_MAX = 1000, SCALE_LIMIT = 100000;

const KEYS = ['v', 'stage', 'mapping', 'imgW', 'imgH', 'scaleX10k', 'scaleY10k', 'normX', 'normY',
  'imgX', 'imgY', 'scrX', 'scrY', 'expWinX', 'expWinY', 'expWinW', 'expWinH',
  'expCliX', 'expCliY', 'expCliW', 'expCliH', 'expDpi', 'actWinX', 'actWinY', 'actWinW', 'actWinH',
  'actCliX', 'actCliY', 'actCliW', 'actCliH', 'actDpi', 'monX', 'monY', 'monW', 'monH',
  'inWin', 'inCli', 'fg', 'issued', 'offL', 'offT', 'offR', 'offB', 'dispHash'];
const exactKeys = value => Boolean(value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === KEYS.length && Object.keys(value).every(key => KEYS.includes(key)));

// Bounded scalars. Anything out of range, of the wrong type or absent becomes null —
// a null is "not measured", and nothing here is ever inferred to fill a gap.
const bounded = (value, min, max) => (Number.isInteger(value) && value >= min && value <= max ? value : null);
const rectFields = (value, prefix) => {
  const keys = [`${prefix}X`, `${prefix}Y`, `${prefix}W`, `${prefix}H`];
  const blank = Object.fromEntries(keys.map(key => [key, null]));
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  if (!source) return blank;
  const x = bounded(source.x, -RECT_LIMIT, RECT_LIMIT), y = bounded(source.y, -RECT_LIMIT, RECT_LIMIT);
  const width = bounded(source.width, 1, RECT_LIMIT), height = bounded(source.height, 1, RECT_LIMIT);
  // A rect is reported whole or not at all: half a rectangle is not a measurement, and
  // its far edges must still land inside the sane window space.
  if ([x, y, width, height].some(entry => entry === null)
      || Math.abs(x + width) > RECT_LIMIT || Math.abs(y + height) > RECT_LIMIT) return blank;
  return { [keys[0]]: x, [keys[1]]: y, [keys[2]]: width, [keys[3]]: height };
};

// Reads the native refusal block. Only the fields listed below are looked at; anything
// else in the payload is ignored rather than forwarded.
function normalizeNativeGeometry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const clean = Object.freeze({
    ...rectFields(value.windowRect, 'win'), ...rectFields(value.clientRect, 'cli'), ...rectFields(value.monitorRect, 'mon'),
    dpi: bounded(value.dpi, DPI_MIN, DPI_MAX),
    x: bounded(value.requestedX, -COORD_LIMIT, COORD_LIMIT), y: bounded(value.requestedY, -COORD_LIMIT, COORD_LIMIT),
    inWindow: value.pointInWindow === true ? 1 : value.pointInWindow === false ? 0 : null,
    inClient: value.pointInClient === true ? 1 : value.pointInClient === false ? 0 : null,
    foreground: value.foreground === true ? 1 : value.foreground === false ? 0 : null,
  });
  if (Object.values(clean).every(entry => entry === null)) return null;
  return clean;
}

// `mapping` is the capture mapping actually used, `request` the normalized point and
// its projection, `expected` the host binding, `native` the refusal block above.
function buildGeometryDiagnostics({ stage, mapping, imageWidth, imageHeight, request, expected,
  native, inputIssued, displayDevice } = {}) {
  const nativeBlock = normalizeNativeGeometry(native);
  // A closed allowlist: an unrecognised or absent status becomes `unknown` rather than
  // letting arbitrary host text through this channel.
  const stageCode = STAGES.includes(stage) ? stage : 'unknown';
  const kind = MAPPING_KINDS.includes(mapping?.kind) ? mapping.kind : 'none';
  const active = nativeBlock || {};
  const scale = value => (Number.isFinite(value) && value > 0 && value <= SCALE_LIMIT
    ? Math.round(value * 10000) : null);
  const normalized = request || {};
  const point = expected && typeof expected === 'object' ? expected : {};
  const clientX = active.cliX, clientY = active.cliY, clientW = active.cliW, clientH = active.cliH;
  const scrX = bounded(normalized.screenX, -COORD_LIMIT, COORD_LIMIT);
  const scrY = bounded(normalized.screenY, -COORD_LIMIT, COORD_LIMIT);
  // How far the requested point sits outside the real client area, per edge. Positive
  // means outside on that edge; this is the number that answers "by how much?".
  const offset = (value, low, extent) => (value === null || low === null || extent === null
    ? null : bounded(value - low, -RECT_LIMIT, RECT_LIMIT));
  const right = (value, low, extent) => (value === null || low === null || extent === null
    ? null : bounded(value - (low + extent), -RECT_LIMIT, RECT_LIMIT));
  const value = Object.freeze({
    v: VERSION, stage: stageCode, mapping: kind,
    imgW: bounded(imageWidth, 1, 8192), imgH: bounded(imageHeight, 1, 8192),
    scaleX10k: scale(mapping?.scaleX), scaleY10k: scale(mapping?.scaleY),
    normX: bounded(normalized.normX, 0, NORMALIZED_MAX), normY: bounded(normalized.normY, 0, NORMALIZED_MAX),
    imgX: bounded(normalized.imageX, -COORD_LIMIT, COORD_LIMIT), imgY: bounded(normalized.imageY, -COORD_LIMIT, COORD_LIMIT),
    scrX, scrY,
    ...rectFields(point.expWindowRect, 'expWin'), ...rectFields(point.expClientRect, 'expCli'),
    expDpi: bounded(point.expDpi, DPI_MIN, DPI_MAX),
    ...Object.fromEntries(['X', 'Y', 'W', 'H'].map(key => [`actWin${key}`, active[`win${key}`] ?? null])),
    ...Object.fromEntries(['X', 'Y', 'W', 'H'].map(key => [`actCli${key}`, active[`cli${key}`] ?? null])),
    actDpi: active.dpi ?? null,
    ...Object.fromEntries(['X', 'Y', 'W', 'H'].map(key => [`mon${key}`, active[`mon${key}`] ?? null])),
    inWin: active.inWindow ?? null, inCli: active.inClient ?? null, fg: active.foreground ?? null,
    issued: inputIssued === true ? 1 : inputIssued === null ? null : 0,
    offL: offset(scrX, clientX, clientW), offT: offset(scrY, clientY, clientH),
    offR: right(scrX, clientX, clientW), offB: right(scrY, clientY, clientH),
    // Monitor identity as an anonymous digest: stable enough to spot a display change,
    // and incapable of carrying a device name or any other text off the host.
    dispHash: typeof displayDevice === 'string' && displayDevice
      ? crypto.createHash('sha256').update(displayDevice).digest('hex').slice(0, 16) : null,
  });
  return exactKeys(value) ? value : null;
}

// Private host digest, so a run can be compared without storing the numbers twice.
function geometryDiagnosticsDigest(value) {
  if (!exactKeys(value)) return null;
  return crypto.createHash('sha256').update(JSON.stringify(KEYS.map(key => value[key]))).digest('hex');
}

// One human-readable line, assembled only from the numbers above. No free text ever
// enters this string, so it is safe to show in the workspace and to log.
function describeGeometryDiagnostics(value) {
  if (!exactKeys(value)) return '';
  const num = entry => (entry === null ? '未测到' : String(entry));
  const rect = (x, y, w, h) => ([x, y, w, h].some(entry => entry === null) ? '未测到' : `${x},${y} ${w}×${h}`);
  const where = WHERE[value.stage] || '本机助手拒绝了这一步';
  const parts = [
    `坐标检查未通过：${where}（${value.stage}）`,
    `截图 ${num(value.imgW)}×${num(value.imgH)}，映射基准 ${value.mapping}（window=整窗 / client=客户区），缩放 ${num(value.scaleX10k)}/10000 × ${num(value.scaleY10k)}/10000`,
    `模型归一化点 (${num(value.normX)}, ${num(value.normY)}) → 图像 (${num(value.imgX)}, ${num(value.imgY)}) → 屏幕 (${num(value.scrX)}, ${num(value.scrY)})`,
    `预期客户区 ${rect(value.expCliX, value.expCliY, value.expCliW, value.expCliH)} DPI ${num(value.expDpi)}`,
    `实际客户区 ${rect(value.actCliX, value.actCliY, value.actCliW, value.actCliH)} DPI ${num(value.actDpi)}`,
    `实际整窗 ${rect(value.actWinX, value.actWinY, value.actWinW, value.actWinH)}，显示器 ${rect(value.monX, value.monY, value.monW, value.monH)} 摘要 ${value.dispHash || '未测到'}`,
    `点相对实际客户区：左 ${num(value.offL)} 上 ${num(value.offT)} 右 ${num(value.offR)} 下 ${num(value.offB)}（正数=在外）`,
    `点在客户区=${num(value.inCli)} 在整窗=${num(value.inWin)} 前台=${num(value.fg)} 已发出输入=${num(value.issued)}`,
  ];
  return parts.join('；');
}

module.exports = { GEOMETRY_DIAGNOSTICS_VERSION: VERSION, GEOMETRY_STAGES: STAGES, GEOMETRY_KEYS: KEYS,
  normalizeNativeGeometry, buildGeometryDiagnostics, geometryDiagnosticsDigest, describeGeometryDiagnostics };
