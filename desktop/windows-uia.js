'use strict';

const WINDOW_SOURCE_PATTERN = /^window:(\d{1,20}):\d+$/;
const MAX_ELEMENTS = 250;
const UIA_RUNTIME_ID_PATTERN = /^-?\d+(?:,-?\d+){0,15}$/;
const BLOCKED_BUTTON_LABELS = Object.freeze([
  /delete|remove|submit|send|pay|purchase|buy|transfer|install|uninstall|approve|confirm|publish|post|checkout|logout|sign out|close|quit|reset|clear|erase|cancel/i,
  /删除|移除|提交|发送|付款|支付|购买|转账|安装|卸载|批准|确认|发布|退出|注销|关闭|重置|清除|擦除|取消|同意|授权|执行|运行/,
  /password|passcode|credential|secret|private|privacy|billing|account|\btoken\b|\bkey\b/i,
  /密码|口令|凭据|密钥|令牌|秘密|私密|隐私|账单|账户|账号/,
]);
const SAFE_BUTTON_LABELS = Object.freeze([
  /^(?:open|view|browse|back|next|previous|refresh|search|expand|collapse|home|help)(?:\b|[\s:：…(（]|$)/i,
  /^(?:打开|查看|浏览|返回|下一步|上一步|刷新|搜索|展开|收起|主页|帮助)/,
]);
const BLOCKED_TEXT_FIELD_LABELS = Object.freeze([
  /password|passcode|credential|secret|private|privacy|billing|account|email|e-mail|phone|mobile|\btoken\b|\bkey\b|payment|card number|security code/i,
  /密码|口令|凭据|密钥|令牌|秘密|私密|隐私|账单|账户|账号|邮箱|邮件|手机|电话|支付|付款|银行卡|安全码/,
]);

function parseWindowSourceHandle(sourceId) {
  if (typeof sourceId !== 'string') return null;
  const match = WINDOW_SOURCE_PATTERN.exec(sourceId);
  if (!match) return null;
  try {
    const handle = BigInt(match[1]);
    if (handle <= 0n || handle > 0xffffffffffffffffn) return null;
    return handle.toString(10);
  } catch {
    return null;
  }
}

// UIA runtime ids are the only cross-snapshot identity that proves a ref still names
// the same control. The host script emits an integer array; older hosts serialized the
// same segments as one PowerShell-joined string ("42 329534 4 -2147483503"). Dropping
// the string silently threw that evidence away, so both shapes are read here and both
// are held to the same rule: 1..16 integer segments, anything else is null.
function normalizeUiaRuntimeId(value) {
  const parts = Array.isArray(value)
    ? value
    : typeof value === 'string'
      // The helper writes "42 329534 4 -2147483503" (space joined); desktop/windows-input.ps1
      // accepts both separators for one list, so both shapes read as the same identity.
      ? value.trim().split(/[, \s]+/).filter((part) => part.length > 0)
      : null;
  if (!parts || parts.length < 1 || parts.length > 16) return null;
  const segments = parts.map((part) => (typeof part === 'number' ? part
    : /^-?\d{1,10}$/.test(part) ? Number(part) : Number.NaN));
  return segments.every((segment) => Number.isSafeInteger(segment)) ? segments : null;
}

function normalizeUiaSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || !value.window || typeof value.window !== 'object' || !Array.isArray(value.elements)) {
    return null;
  }
  const title = typeof value.window.title === 'string' ? value.window.title.slice(0, 512) : '';
  const process = typeof value.window.process === 'string' ? value.window.process.slice(0, 120) : '';
  const processId = Number.isInteger(value.window.processId) && value.window.processId > 0
    ? value.window.processId : null;
  const elements = value.elements.slice(0, MAX_ELEMENTS).flatMap((element, index) => {
    if (!element || typeof element !== 'object' || Array.isArray(element)) return [];
    const rect = element.rect && typeof element.rect === 'object' ? element.rect : {};
    const numberOrNull = (candidate) => Number.isFinite(candidate) ? candidate : null;
    return [{
      ref: index + 1,
      controlType: typeof element.controlType === 'string' ? element.controlType.slice(0, 80) : 'Unknown',
      name: typeof element.name === 'string' ? element.name.slice(0, 180) : '',
      automationId: typeof element.automationId === 'string' ? element.automationId.slice(0, 120) : '',
      className: typeof element.className === 'string' ? element.className.slice(0, 120) : '',
      enabled: element.enabled === true,
      canInvoke: element.canInvoke === true,
      isPassword: element.isPassword === true,
      canSetValue: element.canSetValue === true,
      runtimeId: normalizeUiaRuntimeId(element.runtimeId),
      rect: {
        x: numberOrNull(rect.x),
        y: numberOrNull(rect.y),
        width: numberOrNull(rect.width),
        height: numberOrNull(rect.height),
      },
    }];
  });
  return { window: { title, process, processId }, elements };
}

function hasValidRuntimeId(element) {
  return Array.isArray(element?.runtimeId) && element.runtimeId.length >= 1
    && element.runtimeId.length <= 16 && element.runtimeId.every(Number.isInteger);
}

function canOfferUiaInvoke(element) {
  if (!element || element.controlType !== 'ControlType.Button'
      || element.enabled !== true || element.canInvoke !== true || !hasValidRuntimeId(element)) return false;
  const label = typeof element.name === 'string' ? element.name.trim() : '';
  if (!label || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) return false;
  return SAFE_BUTTON_LABELS.some((pattern) => pattern.test(label))
    && !BLOCKED_BUTTON_LABELS.some((pattern) => pattern.test(label));
}

function canOfferUiaValue(element) {
  if (!element || element.controlType !== 'ControlType.Edit' || element.enabled !== true
      || element.isPassword === true || element.canSetValue !== true || !hasValidRuntimeId(element)) return false;
  const label = typeof element.name === 'string' ? element.name.trim() : '';
  if (!label || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) return false;
  return !BLOCKED_TEXT_FIELD_LABELS.some((pattern) => pattern.test(label));
}

function normalizeUiaTextInput(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 280
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return null;
  return value;
}

function formatUiaRuntimeId(value) {
  if (typeof value !== 'string' || !UIA_RUNTIME_ID_PATTERN.test(value)) return null;
  return value;
}

function toPublicUiaSnapshot(snapshot, displayTitle) {
  if (!snapshot || !snapshot.window || !Array.isArray(snapshot.elements)) return null;
  return {
    window: {
      title: typeof displayTitle === 'string' ? displayTitle.slice(0, 240) : '',
      process: typeof snapshot.window.process === 'string' ? snapshot.window.process.slice(0, 120) : '',
    },
    elements: snapshot.elements.map(({ runtimeId, canSetValue, isPassword, ...element }) => ({
      ...element,
      canInvoke: canOfferUiaInvoke({ ...element, runtimeId }),
      canSetText: canOfferUiaValue({ ...element, runtimeId, canSetValue, isPassword }),
    })),
  };
}

module.exports = {
  BLOCKED_BUTTON_LABELS,
  BLOCKED_TEXT_FIELD_LABELS,
  MAX_ELEMENTS,
  SAFE_BUTTON_LABELS,
  canOfferUiaValue,
  canOfferUiaInvoke,
  formatUiaRuntimeId,
  normalizeUiaRuntimeId,
  normalizeUiaTextInput,
  normalizeUiaSnapshot,
  parseWindowSourceHandle,
  toPublicUiaSnapshot,
};
