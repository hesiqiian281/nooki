'use strict';
const { normalizeClarification } = require('./computer-clarification');
const { computerElementPointFailure } = require('./computer-format');

const REQUEST_ID_PATTERN = /^[a-f0-9]{48}$/;
const RUN_STEP_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const TARGET_TOKEN_PATTERN = /^[a-f0-9]{48}$/;
const SNAPSHOT_TOKEN_PATTERN = /^[a-f0-9]{48}$/;
const MAX_ARGUMENT_CHARS = 8_192;
const MAX_TEXT_CHARS = 280;
const MAX_RESULT_CHARS = 14_000;
const MAX_COMPUTER_RESULT_CHARS = 800_000;
const MAX_PUBLIC_ELEMENTS = 40;
// 截断后还能追加的可写输入框条数上限（微信主窗口的控件数常超过 40）。
const MAX_PUBLIC_OVERFLOW_EDITS = 10;
const DESKTOP_TOOL_NAMES = Object.freeze([
  'list_windows', 'inspect_ui', 'invoke_element', 'set_text',
  'computer_inspect_ui', 'computer_invoke_element', 'computer_set_text',
  'computer_click', 'computer_double_click', 'computer_scroll', 'computer_drag',
  'computer_type_text', 'computer_hotkey',
  'computer_wait', 'computer_wait_for', 'computer_screenshot', 'computer_zoom',
  'computer_switch_app',
  'computer_transfer_text',
  'computer_ask_user',
]);
const ALLOWED_COMPUTER_HOTKEYS = new Set([
  'TAB', 'SHIFT+TAB', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'HOME', 'END', 'PAGEUP', 'PAGEDOWN', 'ESC',
  'CTRL+A', 'CTRL+Z', 'CTRL+Y', 'CTRL+F', 'CTRL+C', 'CTRL+V', 'ALT+LEFT', 'ALT+RIGHT',
  'ENTER', 'CTRL+ENTER', 'CTRL+S', 'DELETE',
]);

function validCoordinate(value) {
  return Number.isInteger(value) && value >= 0 && value <= 1000;
}

function validComputerPoint(args, prefix = '') {
  return validCoordinate(args[`${prefix}x`]) && validCoordinate(args[`${prefix}y`]);
}

function exactKeys(value, expected) {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

function validSnapshotRef(args) {
  return typeof args.snapshot_token === 'string'
    && SNAPSHOT_TOKEN_PATTERN.test(args.snapshot_token)
    && Number.isInteger(args.ref) && args.ref >= 1 && args.ref <= 250;
}

function normalizeDesktopToolRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { request_id: requestId, run_id: runId, step_id: stepId, tool_name: toolName, arguments: args } = value;
  if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)
      || typeof runId !== 'string' || !RUN_STEP_PATTERN.test(runId)
      || typeof stepId !== 'string' || !RUN_STEP_PATTERN.test(stepId)
      || !DESKTOP_TOOL_NAMES.includes(toolName)
      || !args || typeof args !== 'object' || Array.isArray(args)) return null;
  let argumentSize;
  try { argumentSize = Buffer.byteLength(JSON.stringify(args), 'utf8'); } catch { return null; }
  if (argumentSize > MAX_ARGUMENT_CHARS) return null;
  if (toolName === 'list_windows'
      && (!exactKeys(args, ['display_id']) || typeof args.display_id !== 'string'
        || !args.display_id || args.display_id.length > 80 || /[^\x21-\x7e]/.test(args.display_id))) return null;
  if (toolName === 'inspect_ui'
      && (!exactKeys(args, ['target_token']) || typeof args.target_token !== 'string'
        || !TARGET_TOKEN_PATTERN.test(args.target_token))) return null;
  if (toolName === 'invoke_element'
      && (!exactKeys(args, ['snapshot_token', 'ref']) || !validSnapshotRef(args))) return null;
  if (toolName === 'set_text'
      && (!exactKeys(args, ['snapshot_token', 'ref', 'text']) || !validSnapshotRef(args)
        || typeof args.text !== 'string' || !args.text.trim() || args.text.length > MAX_TEXT_CHARS
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(args.text))) return null;
  if (toolName === 'computer_inspect_ui' && !exactKeys(args, [])) return null;
  if (['computer_wait', 'computer_screenshot'].includes(toolName) && !exactKeys(args, [])) return null;
  // Conditional wait and zoom are read-only observation tools defined and advertised by the
  // engine; without an entry here their requests were dropped before reaching the handler
  // (2026-10-13). Validate the same shapes the handlers do.
  if (toolName === 'computer_wait_for'
      && (!exactKeys(args, ['condition', 'timeout_seconds'])
        || !['target_ready', 'target_foreground'].includes(args.condition)
        || !Number.isInteger(args.timeout_seconds) || args.timeout_seconds < 1 || args.timeout_seconds > 60)) return null;
  if (toolName === 'computer_zoom'
      && (!exactKeys(args, ['x', 'y', 'w', 'h']) || !validCoordinate(args.x) || !validCoordinate(args.y)
        || !Number.isInteger(args.w) || !Number.isInteger(args.h)
        || args.w < 50 || args.w > 1000 || args.h < 50 || args.h > 1000
        || args.x + args.w > 1000 || args.y + args.h > 1000)) return null;
  if (toolName === 'computer_ask_user' && !normalizeClarification(args)) return null;
  if (toolName === 'computer_switch_app' && (!exactKeys(args, ['app_ref'])
      || typeof args.app_ref !== 'string' || !TARGET_TOKEN_PATTERN.test(args.app_ref))) return null;
  if (toolName === 'computer_transfer_text' && (!exactKeys(args, ['source_app_ref', 'ref', 'text'])
      || typeof args.source_app_ref !== 'string' || !TARGET_TOKEN_PATTERN.test(args.source_app_ref)
      || !Number.isInteger(args.ref) || args.ref < 1 || args.ref > 250
      || typeof args.text !== 'string' || !args.text.trim() || args.text.length > MAX_TEXT_CHARS
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(args.text))) return null;
  if (toolName.startsWith('computer_') && value.generation !== undefined
      && (!Number.isSafeInteger(value.generation) || value.generation < 0)) return null;
  if (toolName === 'computer_invoke_element'
      && (!exactKeys(args, ['ref']) || !Number.isInteger(args.ref) || args.ref < 1 || args.ref > 250)) return null;
  if (toolName === 'computer_set_text'
      && (!exactKeys(args, ['ref', 'text']) || !Number.isInteger(args.ref) || args.ref < 1 || args.ref > 250
        || typeof args.text !== 'string' || !args.text.trim() || args.text.length > MAX_TEXT_CHARS
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(args.text))) return null;
  if (toolName === 'computer_click' || toolName === 'computer_double_click') {
    // ref names a control rectangle the host already measured, so it replaces the eyeballed point
    // instead of adding to it; double_click keeps the coordinate-only shape. A request that offers
    // both is admitted here only so the main process can refuse it by name (element_ref_conflict)
    // instead of the opaque "没有通过本机校验" this layer would otherwise produce.
    if (!exactKeys(args, ['ref', 'x', 'y', 'target_text'].filter((key) => Object.hasOwn(args, key)))) return null;
    const aimsAtRef = toolName === 'computer_click' && Object.hasOwn(args, 'ref');
    if (Object.hasOwn(args, 'ref') && !(aimsAtRef && Number.isInteger(args.ref) && args.ref >= 1 && args.ref <= 250)) return null;
    if (Object.hasOwn(args, 'target_text')
        && (typeof args.target_text !== 'string' || !args.target_text.trim() || args.target_text.length > 80
          || /[\u0000-\u001f\u007f]/.test(args.target_text))) return null;
    // A name the host resolves by itself is a complete aim: a list row the model can already
    // name never needs an invented point.
    const aimsAtText = toolName === 'computer_click' && Object.hasOwn(args, 'target_text');
    if (!aimsAtRef && !aimsAtText && !validComputerPoint(args)) return null;
    if ((Object.hasOwn(args, 'x') || Object.hasOwn(args, 'y')) && !validComputerPoint(args)) return null;
  }
  if (toolName === 'computer_scroll'
      && (!exactKeys(args, ['x', 'y', 'direction', 'notches']) || !validComputerPoint(args)
        || !['up', 'down'].includes(args.direction) || !Number.isInteger(args.notches)
        || args.notches < 1 || args.notches > 5)) return null;
  if (toolName === 'computer_drag'
      && (!exactKeys(args, ['start_x', 'start_y', 'end_x', 'end_y', 'duration_ms'])
        || !validComputerPoint(args, 'start_') || !validComputerPoint(args, 'end_')
        || !Number.isInteger(args.duration_ms) || args.duration_ms < 100 || args.duration_ms > 1500)) return null;
  if (toolName === 'computer_type_text') {
    // target_role is optional: absent means "any", and only the three declared purposes
    // are accepted, so the host can refuse a box that is not the one the model meant.
    // ref is optional too and replaces the point; when both arrive the main process reports
    // element_ref_conflict, which is a cause the model can act on.
    if (!exactKeys(args, ['ref', 'x', 'y', 'text', 'target_role'].filter((key) => Object.hasOwn(args, key)))) return null;
    const aimsAtRef = Object.hasOwn(args, 'ref');
    if (aimsAtRef && !(Number.isInteger(args.ref) && args.ref >= 1 && args.ref <= 250)) return null;
    if (!aimsAtRef && !validComputerPoint(args)) return null;
    if ((Object.hasOwn(args, 'x') || Object.hasOwn(args, 'y')) && !validComputerPoint(args)) return null;
    if (typeof args.text !== 'string' || !args.text.trim() || args.text.length > MAX_TEXT_CHARS
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(args.text)
        || (Object.hasOwn(args, 'target_role') && !['any', 'search', 'draft'].includes(args.target_role))) return null;
  }
  if (toolName === 'computer_hotkey'
      && (!exactKeys(args, ['combo']) || typeof args.combo !== 'string'
        || !ALLOWED_COMPUTER_HOTKEYS.has(args.combo.toUpperCase()))) return null;
  return {
    requestId,
    runId,
    stepId,
    toolName,
    arguments: { ...args },
    ...(value.generation !== undefined ? { generation: value.generation } : {}),
  };
}

function publicReadOnlySnapshot(snapshot, displayTitle, clientRect, imageRect = clientRect) {
  if (!snapshot || typeof snapshot !== 'object' || !snapshot.window
      || !Array.isArray(snapshot.elements)) return null;
  const title = typeof displayTitle === 'string' ? displayTitle.slice(0, 240) : '';
  // Geometry, not content: when the authorized binding's client rect is known, each element's
  // centre is reported in the SAME 0-1000 normalized image space the click tools accept, so
  // the model can aim a click at "the Nth control" instead of guessing coordinates.
  const validClient = clientRect && Number.isInteger(clientRect.x) && Number.isInteger(clientRect.y)
    && Number.isInteger(clientRect.width) && Number.isInteger(clientRect.height)
    && clientRect.width > 0 && clientRect.height > 0;
  // Match mapNormalizedPoint's pixel endpoints, including an uncropped window image.
  // An offscreen control must not become a fake clickable point on the client edge.
  const toNormalized = (value, base, span) => Math.round((value - base) / (span - 1) * 1000);
  const toRow = (element, index) => {
    if (!element || typeof element !== 'object' || Array.isArray(element)) return [];
    const isEdit = element.controlType === 'ControlType.Edit' || element.isPassword === true;
    // 主机按 ref 算点用的是同一个纯函数：这里说「不能瞄准」的行，主机那边一定也拒，
    // 而模型看到 ref_aimable:false 就知道不必拿这个 ref 白试一次。
    const hasGeometry = computerElementPointFailure(element, clientRect, imageRect) === null;
    // 主机先查 enabled 再算几何，这里同序：任何一项不成就不能按 ref 瞄准。
    const refAimable = element.enabled === true && hasGeometry;
    const rect = hasGeometry ? element.rect : null;
    const centreX = hasGeometry ? rect.x + rect.width / 2 : NaN;
    const centreY = hasGeometry ? rect.y + rect.height / 2 : NaN;
    return [{
      ref: Number.isInteger(element.ref) && element.ref >= 1 && element.ref <= 250
        ? element.ref : index + 1,
      control_type: typeof element.controlType === 'string' ? element.controlType.slice(0, 80) : 'Unknown',
      // UIA Name may contain a text field's current value; do not return it.
      name: isEdit ? '文本输入框' : (typeof element.name === 'string' ? element.name.slice(0, 80) : ''),
      enabled: element.enabled === true,
      can_invoke: element.can_invoke === true,
      can_set_text: element.can_set_text === true,
      // 坐标只在算得出点时发布，与既有行形状一致；ref 能不能用另说。
      ...(hasGeometry ? {
        norm_x: toNormalized(centreX, imageRect.x, imageRect.width),
        norm_y: toNormalized(centreY, imageRect.y, imageRect.height),
      } : {}),
      // 不可瞄准的行才补两个字段：disabled 是控件现在不可写，no_geometry 是主机量不到它的位置。
      ...(refAimable ? {} : {
        ref_aimable: false,
        ref_blocked_reason: element.enabled === true ? 'no_geometry' : 'disabled',
      }),
    }];
  };
  const elements = snapshot.elements.slice(0, MAX_PUBLIC_ELEMENTS).flatMap(toRow);
  // 40 条之后不再静默截断：可写的输入框必须出现在列表里，否则模型只能从一条被脱敏成
  // 「文本输入框」的 Edit 里猜。追加的行与前面同形，ref 仍是它在快照里的真实序号。
  for (let index = MAX_PUBLIC_ELEMENTS; index < snapshot.elements.length; index += 1) {
    if (elements.length >= MAX_PUBLIC_ELEMENTS + MAX_PUBLIC_OVERFLOW_EDITS) break;
    const element = snapshot.elements[index];
    if (!element || typeof element !== 'object' || Array.isArray(element)) continue;
    if (element.controlType !== 'ControlType.Edit' || element.enabled !== true) continue;
    elements.push(...toRow(element, index));
  }
  const result = { ok: true, window: {
    title, ...(validClient ? { client_rect: { x: clientRect.x, y: clientRect.y,
      width: clientRect.width, height: clientRect.height } } : {}) }, elements,
  // 打印条数少于控件总数时，输出必须自己说出来，不能让模型以为这份列表是全部。
  elements_total: snapshot.elements.length, elements_truncated: elements.length < snapshot.elements.length };
  if (typeof snapshot.snapshot_token === 'string'
      && SNAPSHOT_TOKEN_PATTERN.test(snapshot.snapshot_token)) {
    result.snapshot_token = snapshot.snapshot_token;
  }
  return result;
}

async function executeDesktopToolRequest(value, handlers) {
  const request = normalizeDesktopToolRequest(value);
  if (!request) return { request: null, result: { ok: false, status: 'invalid_request', stepConsumed: false,
    error: '桌面工具请求格式无效：每个工具只接受固定参数（点击给 ref 或 x/y 或 target_text 三者之一，输入给 ref 或 x/y 加 text，坐标是 0-1000 的整数），未知参数一律拒绝。没有发出任何输入。' } };
  const handler = handlers && handlers[request.toolName];
  if (typeof handler !== 'function') {
    return { request, result: { ok: false, status: 'unsupported', error: '此桌面工具当前不可用。' } };
  }
  try {
    const result = await handler(request.arguments);
    if (!result || typeof result !== 'object' || Array.isArray(result)
        || typeof result.ok !== 'boolean') {
      return { request, result: { ok: false, status: 'invalid_result', error: '本机工具返回了无效结果。' } };
    }
    const encoded = JSON.stringify(result);
    const resultLimit = request.toolName.startsWith('computer_')
      ? MAX_COMPUTER_RESULT_CHARS : MAX_RESULT_CHARS;
    if (Buffer.byteLength(encoded, 'utf8') > resultLimit) {
      return { request, result: { ok: false, status: 'result_too_large', error: '只读结果超过上限，已丢弃。' } };
    }
    return { request, result };
  } catch {
    return { request, result: { ok: false, status: 'failed', error: '本机桌面工具执行失败。' } };
  }
}

module.exports = {
  MAX_ARGUMENT_CHARS,
  MAX_COMPUTER_RESULT_CHARS,
  MAX_TEXT_CHARS,
  MAX_PUBLIC_ELEMENTS,
  MAX_RESULT_CHARS,
  DESKTOP_TOOL_NAMES,
  executeDesktopToolRequest,
  normalizeDesktopToolRequest,
  publicReadOnlySnapshot,
};
