const assert = require('node:assert/strict');
const test = require('node:test');
const {
  BUILTIN_BLOCKED_WINDOW_KEYWORDS,
  findBlockedWindowSource,
  normalizeBlockedWindowKeywords,
} = require('./screen-privacy-guard');

test('custom window keywords are normalized, bounded, and deduplicated', () => {
  assert.deepEqual(normalizeBlockedWindowKeywords([' QQ ', 'qq', '微信\n聊天', 42, '']), ['qq', '微信 聊天']);
  assert.equal(normalizeBlockedWindowKeywords(['x'.repeat(100)])[0].length, 80);
  assert.equal(normalizeBlockedWindowKeywords(Array.from({ length: 80 }, (_, index) => `w${index}`)).length, 64);
  assert.deepEqual(normalizeBlockedWindowKeywords('QQ\n微信\nQQ'), ['qq', '微信']);
  assert.equal(normalizeBlockedWindowKeywords(`${'x'.repeat(6000)}\nlate-keyword`).includes('late-keyword'), false);
});

test('built-in sensitive title keywords block matching windows on any display', () => {
  assert.ok(BUILTIN_BLOCKED_WINDOW_KEYWORDS.includes('密码'));
  assert.equal(findBlockedWindowSource([
    { name: '普通文档', display_id: '10' },
    { name: '密码管理器', display_id: '20' },
  ]).name, '密码管理器');
  assert.equal(findBlockedWindowSource([
    { name: '普通文档', display_id: '10' },
    { name: '密码管理器', display_id: '20' },
  ]).name, '密码管理器');
});

test('custom title keywords are case-insensitive and block globally', () => {
  const windows = [
    { name: 'QQ - 项目群', display_id: '11' },
    { name: 'Browser', display_id: '22' },
  ];
  assert.equal(findBlockedWindowSource(windows, ['qq']).name, 'QQ - 项目群');
  assert.equal(findBlockedWindowSource(windows, ['codex']), null);
});

test('unavailable window enumeration fails closed', () => {
  assert.equal(findBlockedWindowSource([{ name: '微信', display_id: '' }], ['微信']).name, '微信');
  assert.throws(() => findBlockedWindowSource([]), /无法检查当前窗口/);
});

test('ordinary titles without sensitive keywords remain eligible for manual preview', () => {
  assert.equal(findBlockedWindowSource([
    { name: 'WorkBuddy - 项目文档', display_id: '11' },
    { name: 'Codex', display_id: '11' },
  ]), null);
});
