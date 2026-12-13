'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { formatComputerStepAudit } = require('./computer-audit');

const req = (toolName, args, requestId = 'req_1') => ({ toolName, requestId, args });

test('audits the numbers a stuck run needs, in a stable order', () => {
  const line = formatComputerStepAudit(req('computer_click', { y: 330, x: 842, target_text: '文件传输助手' }));
  assert.equal(line, 'tool=computer_click request=req_1 x=842 y=330 targetTextLen=6');
});

test('typed text never reaches the log, only its length', () => {
  const secret = '测试A123：你好，鲸鱼娘。';
  const line = formatComputerStepAudit(req('computer_type_text', { x: 1, y: 2, text: secret, target_role: 'draft' }));
  assert.ok(!line.includes('测试'));
  assert.ok(!line.includes('鲸鱼娘'));
  assert.ok(line.includes('textLen=' + secret.length));
  assert.ok(line.includes('targetRole=draft'));
});

test('a field purpose outside the closed set is reported as other', () => {
  assert.ok(formatComputerStepAudit(req('computer_type_text', { x: 1, y: 1, text: 'a', target_role: 'any' })).includes('targetRole=any'));
  assert.ok(formatComputerStepAudit(req('computer_type_text', { x: 1, y: 1, text: 'a', target_role: 'password' })).includes('targetRole=other'));
});

test('scroll keeps direction and notches, drag keeps both ends', () => {
  assert.equal(formatComputerStepAudit(req('computer_scroll', { x: 500, y: 600, direction: 'up', notches: 5 })),
    'tool=computer_scroll request=req_1 x=500 y=600 notches=5 direction=up');
  const drag = formatComputerStepAudit(req('computer_drag', { start_x: 10, start_y: 20, end_x: 30, end_y: 40, duration_ms: 400 }));
  assert.ok(drag.includes('start_x=10') && drag.includes('end_x=30') && drag.includes('duration_ms=400'));
});

test('a hotkey combo is logged, an arbitrary string is not', () => {
  assert.ok(formatComputerStepAudit(req('computer_hotkey', { combo: 'ctrl+a' })).includes('combo=CTRL+A'));
  const weird = formatComputerStepAudit(req('computer_hotkey', { combo: '我的密码是123' }));
  assert.ok(!weird.includes('我的密码'));
  assert.ok(weird.includes('comboLen='));
});

test('unknown arguments are dropped instead of copied through', () => {
  const line = formatComputerStepAudit(req('computer_click', { x: 1, y: 2, evil: 'rm -rf', note: 'hello' }));
  assert.equal(line, 'tool=computer_click request=req_1 x=1 y=2');
});

test('a missing argument object still produces a usable line', () => {
  assert.equal(formatComputerStepAudit(req('computer_inspect_ui', {})), 'tool=computer_inspect_ui request=req_1');
  assert.equal(formatComputerStepAudit({ toolName: 'computer_wait' }), 'tool=computer_wait args=none');
  assert.equal(formatComputerStepAudit(null), 'tool=unknown args=none');
});

test('key insertion order and hostile ids do not change the output', () => {
  const a = formatComputerStepAudit({ args: { y: 2, x: 1 }, requestId: 'req_2', toolName: 'computer_click' });
  const b = formatComputerStepAudit({ toolName: 'computer_click', requestId: 'req_2', args: { x: 1, y: 2 } });
  assert.equal(a, b);
  assert.equal(formatComputerStepAudit({ toolName: 'computer_click' + String.fromCharCode(10) + 'spoofed', requestId: 'a b' }), 'tool=unknown args=none');
});

test('tokens are measured, never echoed', () => {
  const line = formatComputerStepAudit(req('computer_set_text', { snapshot_token: 'tok-abcdef', ref: 22, text: 'x' }));
  assert.ok(!line.includes('tok-abcdef'));
  assert.ok(line.includes('snapshotTokenLen=10'));
  assert.ok(line.includes('ref=22'));
});

test('a pathological request cannot flood the log', () => {
  const line = formatComputerStepAudit(req('computer_type_text', { x: 1, y: 1, text: 'a'.repeat(4000), target_text: 'b'.repeat(80) }));
  assert.ok(line.length < 120);
});

test('the audit line is wired in front of every guard in the request handler', () => {
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  // 请求处理函数连同它的审计行一起搬进 desktop/computer-tool-router.js，顺序断言跟着搬；
  // main.js 仍然负责 require 审计模块、并把它注入工厂（最后一条断言留在 main.js 上）。
  const router = fs.readFileSync(path.join(__dirname, 'computer-tool-router.js'), 'utf8');
  const handler = router.indexOf('async function handleComputerToolRequest(args, request) {');
  assert.ok(handler > 0, 'handler must exist');
  const audit = router.indexOf("log('Computer step audit'", handler);
  assert.ok(audit > handler, 'audit must be logged inside the handler');
  const firstGuard = router.indexOf('const context = deps.activeComputerAssist;', handler);
  assert.ok(firstGuard > audit, 'audit must run before the first guard');
  assert.ok(source.includes("const { formatComputerStepAudit } = require('./computer-audit');"), 'module must be required');
});

test('two different tokens in one call stay distinguishable, and a malformed length is not zero', () => {
  const line = formatComputerStepAudit(req('computer_set_text', {
    snapshot_token: 'tok-abcdef', target_token: 'abcd', text: 12345, target_text: null }));
  assert.ok(line.includes('snapshotTokenLen=10'));
  assert.ok(line.includes('targetTokenLen=4'));
  assert.ok(line.includes('textLen=invalid'));
  assert.ok(line.includes('targetTextLen=invalid'));
  assert.ok(!line.includes('tok-abcdef'));
});
test('a digit key is a combo, a phone number is not', () => {
  const combo = (value) => formatComputerStepAudit(req('computer_hotkey', { combo: value }));
  assert.ok(combo('ctrl+1').includes('combo=CTRL+1'));
  assert.ok(combo('CTRL+SHIFT+T').includes('combo=CTRL+SHIFT+T'));
  assert.ok(combo('f5').includes('combo=F5'));
  assert.ok(combo('delete').includes('combo=DELETE'));
  for (const bad of ['13800138000', 'hello', 'CTRL+CTRL+A', 'CTRL+NOTAKEY', 'a'.repeat(40)]) {
    const line = combo(bad);
    assert.ok(!line.includes('combo=' + bad.toUpperCase()), bad);
    assert.ok(line.includes('comboLen='), bad);
  }
});
