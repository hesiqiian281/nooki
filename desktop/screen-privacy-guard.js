const BUILTIN_BLOCKED_WINDOW_KEYWORDS = Object.freeze([
  'password', 'passcode', 'verification code', 'sign in', 'sign-in', 'login', 'log in',
  '2fa', 'otp', 'password manager', 'banking', 'payment', 'checkout', 'wallet',
  '密码', '验证码', '登录', '支付', '付款', '网银', '银行', '钱包',
]);

const MAX_CUSTOM_KEYWORDS = 64;
const MAX_KEYWORD_LENGTH = 80;
const MAX_KEYWORD_INPUT_LENGTH = MAX_CUSTOM_KEYWORDS * (MAX_KEYWORD_LENGTH + 1);

function normalizeBlockedWindowKeywords(value) {
  const candidates = Array.isArray(value)
    ? value.slice(0, MAX_CUSTOM_KEYWORDS * 4)
    : typeof value === 'string' ? value.slice(0, MAX_KEYWORD_INPUT_LENGTH).split(/\r?\n/) : [];
  const unique = new Set();
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const keyword = candidate.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_KEYWORD_LENGTH);
    const normalized = keyword.toLowerCase();
    if (normalized) unique.add(normalized);
    if (unique.size >= MAX_CUSTOM_KEYWORDS) break;
  }
  return [...unique];
}

function findBlockedWindowSource(sources, customKeywords = []) {
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new Error('无法检查当前窗口；为保护隐私，本次截图已取消。');
  }

  const keywords = normalizeBlockedWindowKeywords([
    ...BUILTIN_BLOCKED_WINDOW_KEYWORDS,
    ...normalizeBlockedWindowKeywords(customKeywords),
  ]);
  for (const source of sources) {
    const title = typeof source?.name === 'string' ? source.name.trim().toLowerCase() : '';
    if (!title || !keywords.some((keyword) => title.includes(keyword))) continue;
    // Block globally: window source display association cannot reliably prove
    // that a large window does not overlap the selected monitor.
    return source;
  }
  return null;
}

module.exports = {
  BUILTIN_BLOCKED_WINDOW_KEYWORDS,
  MAX_CUSTOM_KEYWORDS,
  MAX_KEYWORD_LENGTH,
  findBlockedWindowSource,
  normalizeBlockedWindowKeywords,
};
