'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeWindowTitle, sameWindowTitle } = require('./computer-window-target');

test('window titles with an unread counter still match (2026-10-14 two-app fix)', () => {
  // Titles change on their own: WeChat goes "微信" -> "微信(3)" when unread messages arrive.
  // Strict equality killed healthy tasks, so a trailing bracketed counter is stripped before
  // comparing. Every stronger identity check (handle/process/identity/rects/DPI) is unchanged.
  assert.equal(sameWindowTitle('微信(3)', '微信'), true);
  assert.equal(sameWindowTitle('微信', '微信(3)'), true);
  assert.equal(sameWindowTitle('微信（12）', '微信'), true);
  assert.equal(sameWindowTitle('  微信(3)  ', '微信'), true);
  assert.equal(sameWindowTitle('微信(3)', '微信(4)'), true, 'both sides normalize');
  // Different windows must still fail.
  assert.equal(sameWindowTitle('微信', 'QQ'), false);
  assert.equal(sameWindowTitle('微信(3)', 'WeChat'), false);
  assert.equal(sameWindowTitle('', '微信'), false);
  assert.equal(sameWindowTitle(undefined, '微信'), false);
  assert.equal(sameWindowTitle(null, null), true, 'both empty normalize to the empty string');
  // A counter only counts when it is the trailing token.
  assert.equal(normalizeWindowTitle('微信(3) — 张三'), '微信(3) — 张三');
  assert.equal(normalizeWindowTitle('微信(3)'), '微信');
});
