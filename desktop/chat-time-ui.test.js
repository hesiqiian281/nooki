'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const presentation = require('../ui/chat-presentation');
const source = fs.readFileSync(require.resolve('../ui/app.js'), 'utf8');
function timeContext() {
  const ctx = vm.createContext({ Date, Intl, Number, String });
  vm.runInContext(sliceBetween(source, 'function formatTime(', 'function appendMessage('), ctx);
  return ctx;
}
test('actual chat formatter keeps full cross-day dates and rejects invalid epochs', () => {
  const ctx = timeContext(), before = new Date(); before.setDate(before.getDate() - 1);
  const day = before.getFullYear() + '-' + String(before.getMonth() + 1).padStart(2, '0') + '-' + String(before.getDate()).padStart(2, '0');
  assert.ok(ctx.formatTime(before.getTime() / 1000).startsWith(day));
  for (const value of [null, undefined, NaN, Infinity, 1e30, -1, 0, '', 'broken', {}, true]) {
    assert.equal(ctx.formatTime(value), '时间未知');
  }
});
test('actual notice DOM time carries full title and datetime without rendering markup', () => {
  const document = { createElement(tag) { return { tag, children: [], setAttribute() {}, append(...nodes) { this.children.push(...nodes); } }; } };
  const row = document.createElement('article');
  const ctx = timeContext(), stamp = new Date(2026, 0, 31, 23, 59).getTime() / 1000;
  presentation.renderMemoryNotice(document, row, '合成主机回执', 'remember:ok', ctx.formatTime(stamp, true));
  const time = row.children.find(n => n.tag === 'time');
  assert.match(time.title, /^2026-01-31 23:59$/);
  assert.equal(time.dateTime, new Date(stamp * 1000).toISOString());
});

test('actual appendMessage renders normal history and every receipt state with safe time elements', () => {
  const nodes = new Map();
  const node = tag => ({ tag, dataset: {}, children: [], textContent: '', setAttribute() {}, addEventListener() {}, append(...items) { this.children.push(...items); } });
  const $ = id => { if (!nodes.has(id)) nodes.set(id, node('div')); return nodes.get(id); };
  const ctx = vm.createContext({ Date, Intl, Number, String, $, document: { createElement: node }, activePersonaName: () => '角色',
    window: { whaleChatPresentation: presentation, whaleChatScroll: { shouldFollowChatAppend: () => false } } });
  vm.runInContext(sliceBetween(source, 'function formatTime(', 'let petExpressionContextId'), ctx);
  const stamp = new Date(2026, 0, 31, 23, 59).getTime() / 1000;
  const flatten = row => [row, ...row.children.flatMap(flatten)];
  for (const memoryNotice of [null, 'remember:ok', 'correct:replayed', 'delete:failed', 'remember:legacy']) {
    const row = ctx.appendMessage('assistant', '<b>原文不能执行</b>', stamp, 'owned', null, [], { memoryNotice });
    const times = flatten(row).filter(n => n.tag === 'time');
    assert.equal(times.length, 1);
    assert.equal(times[0].title, '2026-01-31 23:59');
    assert.equal(times[0].dateTime, new Date(stamp * 1000).toISOString());
  }
  for (const timestamp of [Infinity, undefined, null]) {
    const invalid = ctx.appendMessage('user', '合成无效或缺失历史时间', timestamp);
    assert.equal(flatten(invalid).find(n => n.tag === 'time').textContent, '时间未知');
  }
  const receipt = { summary: '查证未完成', detail: '<script>unsafe</script>\nchallenge' };
  for (const memoryNotice of [null, 'chat:failed']) {
    const row = ctx.appendMessage('assistant', '暂未查到', stamp, 'owned', null, [], { memoryNotice, webLookup: receipt });
    const details = flatten(row).filter(n => n.tag === 'details');
    assert.equal(details.length, 1);
    assert.notEqual(details[0].open, true);
    assert.equal(flatten(details[0]).find(n => n.tag === 'pre').textContent, receipt.detail);
    assert.equal(flatten(row).filter(n => n.tag === 'time').length, 1);
  }
});

test('same-day label remains short while full metadata survives year/month/leap boundaries', () => {
  const ctx = timeContext(), now = Date.now() / 1000;
  assert.match(ctx.formatTime(now), /^\d{2}:\d{2}$/);
  assert.match(ctx.formatTime(now, true).full, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  for (const value of [new Date(2025, 11, 31, 23, 59), new Date(2026, 0, 1, 0, 1), new Date(2024, 1, 29, 10)]) {
    const result = ctx.formatTime(value.getTime() / 1000, true);
    assert.equal(result.iso, value.toISOString());
    assert.ok(result.full.startsWith(String(value.getFullYear())));
  }
});
