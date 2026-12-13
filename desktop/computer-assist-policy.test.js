'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  ALLOWED_HOTKEYS,
  EXTRA_CONFIRM_HOTKEYS,
  classifyComputerTarget,
  computerTargetRiskReason,
  isSensitiveComputerTarget,
  isUnlabelledEditTarget,
  requiresComputerActionConfirmation,
  IRREVERSIBLE_TARGET_LABELS,
  SENSITIVE_TARGET_LABELS,
  BLOCKED_TARGET_LABELS,
} = require('./computer-assist-policy');

test('irreversible targets stay hard-blocked with no override', () => {
  for (const label of ['Password', 'PowerShell', '重启电脑', '转账', '命令提示符', '以管理员身份运行', '卸载程序']) {
    assert.equal(classifyComputerTarget({ controlType: 'ControlType.Button', label }), 'blocked', label);
    assert.equal(computerTargetRiskReason({ controlType: 'ControlType.Button', label }), 'irreversible', label);
  }
  assert.equal(classifyComputerTarget({ controlType: 'ControlType.Edit', isPassword: true }), 'blocked');
  assert.equal(computerTargetRiskReason({ controlType: 'ControlType.Edit', isPassword: true }), 'irreversible');
  // A password-labelled edit is still the word list, not the empty-edit fallback.
  assert.equal(computerTargetRiskReason({ controlType: 'ControlType.Edit', label: '密码' }), 'irreversible');
});

test('a list row whose preview mentions payment needs a confirmation, not a dead stop', () => {
  // Selecting a chat row only opens the conversation; the row's preview text is not an
  // action. A 17-character label containing 转账 hard-stopped a whole run with no dialog
  // (2026-10-18, controlType=ListItem). Action controls keep the hard stop.
  for (const controlType of ['ControlType.ListItem', 'ControlType.TreeItem', 'ControlType.DataItem']) {
    assert.equal(computerTargetRiskReason({ controlType, label: '唐可 [转账] 已收款 星期四' }), 'sensitive', controlType);
    assert.equal(classifyComputerTarget({ controlType, label: '唐可 [转账] 已收款 星期四' }), 'confirm', controlType);
  }
  assert.equal(classifyComputerTarget({ controlType: 'ControlType.Button', label: '转账' }), 'blocked');
  assert.equal(classifyComputerTarget({ controlType: 'ControlType.ListItem', isPassword: true }), 'blocked');
});

test('an unlabelled edit field is a confirmation, not a hard stop', () => {
  // An empty UIA Name is what ordinary search fields and chat inputs expose before any
  // text is entered; treating that as irreversible stopped whole tasks over a plain
  // click into a text box (2026-10-12 real run). The user judges this step instead.
  assert.equal(classifyComputerTarget({ controlType: 'ControlType.Edit', label: '' }), 'confirm');
  assert.equal(computerTargetRiskReason({ controlType: 'ControlType.Edit', label: '   ' }), 'sensitive');
  // The unlabelled-edit detector only fires for that exact fallback.
  assert.equal(isUnlabelledEditTarget({ controlType: 'ControlType.Edit', label: '' }), true);
  assert.equal(isUnlabelledEditTarget({ controlType: 'ControlType.Edit', label: '密码' }), false);
  assert.equal(isUnlabelledEditTarget({ controlType: 'ControlType.Edit', label: '', isPassword: true }), false);
  assert.equal(isUnlabelledEditTarget({ controlType: 'ControlType.Button', label: '' }), false);
  assert.equal(isUnlabelledEditTarget(null), false);
  // Automatic gates without a step-by-step dialog keep refusing labelled sensitive
  // targets; the empty-edit fallback needs controlType, which those callers never pass.
  assert.equal(isSensitiveComputerTarget({ label: 'Account security' }), true);
  assert.equal(isSensitiveComputerTarget({ label: '随便一个标题' }), false);
});

test('sensitive-looking but user-judgable targets are confirmations, not hard stops', () => {
  for (const label of ['账户设置', '安全中心', '隐私设置', '账号与安全', 'Account']) {
    assert.equal(classifyComputerTarget({ controlType: 'ControlType.Button', label }), 'confirm', label);
    assert.equal(computerTargetRiskReason({ controlType: 'ControlType.Button', label }), 'sensitive', label);
  }
});

test('commit-like actions are confirmations', () => {
  for (const label of ['Save', '提交', 'Delete', '发送', '发布']) {
    assert.equal(classifyComputerTarget({ controlType: 'ControlType.Button', label }), 'confirm', label);
    assert.equal(computerTargetRiskReason({ controlType: 'ControlType.Button', label }), 'commit', label);
  }
});

test('ordinary titles, nicknames and settings tabs are allowed', () => {
  for (const label of ['Open settings', '微信', '文件传输助手', '张三', 'Test input']) {
    assert.equal(classifyComputerTarget({ controlType: 'ControlType.Button', label }), 'allow', label);
    assert.equal(computerTargetRiskReason({ controlType: 'ControlType.Button', label }), '', label);
  }
});

test('window controls require confirmation on either UIA or pointer paths, never override irreversible targets', () => {
  for (const label of ['Close', 'Exit', 'Quit', 'Minimize', 'Maximise', '关闭窗口', '退出微信', '最小化', '最大化']) {
    const target = { controlType: 'ControlType.Button', label };
    assert.equal(computerTargetRiskReason(target), 'window_control');
    assert.equal(classifyComputerTarget(target), 'confirm');
    assert.equal(requiresComputerActionConfirmation('click', target), true);
    assert.equal(isSensitiveComputerTarget(target), false);
  }
  assert.equal(classifyComputerTarget({ label: 'Close payment' }), 'blocked');
  assert.equal(classifyComputerTarget({ label: 'Account close' }), 'confirm');
});

test('the wide compatibility export still filters sensitive text for content filters', () => {
  // Clarification/source filters use this export on purpose: they want the original broad
  // substring semantics, where "xxxxpassword" still counts as a secret. It is a content
  // filter, not the action gate.
  for (const phrase of ['账户设置', '安全中心', '我的密码是多少', 'xxxxxxxxpassword']) {
    assert.equal(BLOCKED_TARGET_LABELS.some((pattern) => pattern.test(phrase)), true, phrase);
  }
  assert.equal(BLOCKED_TARGET_LABELS.some((pattern) => pattern.test('微信')), false);
});

test('requires native confirmation for protected hotkeys and target labels', () => {
  assert.equal(requiresComputerActionConfirmation('hotkey', { combo: 'CTRL+S' }), true);
  assert.equal(requiresComputerActionConfirmation('hotkey', { combo: 'ENTER' }), true);
  assert.equal(requiresComputerActionConfirmation('click', { controlType: 'ControlType.Button', label: 'Save' }), true);
  assert.equal(requiresComputerActionConfirmation('click', { controlType: 'ControlType.Button', label: '账户设置' }), true);
  assert.equal(requiresComputerActionConfirmation('click', { controlType: 'ControlType.Button', label: 'Open' }), false);
  // An irreversible target is a hard stop, never an extra-confirmation target.
  assert.equal(requiresComputerActionConfirmation('click', { controlType: 'ControlType.Button', label: 'Transfer payment' }), false);
});
test('a risk word after the 180th character still decides the tier', () => {
  // The matcher used to run on slice(0, 180), so a label whose only risk word sat past
  // that cut fell through to 'allow' - a payment button with a long caption was clickable.
  const padding = 'caption-'.repeat(40); // 320 characters of harmless caption
  for (const [label, reason, verdict] of [
    [padding + ' payment', 'irreversible', 'blocked'],
    [padding + ' account', 'sensitive', 'confirm'],
    [padding + ' 转账', 'irreversible', 'blocked'],
    [padding + ' close', 'window_control', 'confirm'],
  ]) {
    const target = { controlType: 'ControlType.Button', label };
    assert.equal(computerTargetRiskReason(target), reason, reason);
    assert.equal(classifyComputerTarget(target), verdict, verdict);
  }
  // A long harmless label is still allowed: the whole string is read, not blindly refused.
  assert.equal(classifyComputerTarget({ controlType: 'ControlType.Button', label: 'note '.repeat(200) }), 'allow');
});

test('padding whitespace cannot split a risk word out of the match', () => {
  // 'Pa' + 200 spaces + 'yment' normalised to a still-split word before; collapsing
  // whitespace and also matching the space-free form closes that bypass.
  for (const label of ['Pa' + ' '.repeat(200) + 'yment', 'Pa yment', 'pa\tyment', 'pASS' + '\n'.repeat(9) + 'WORD']) {
    assert.equal(computerTargetRiskReason({ controlType: 'ControlType.Button', label }), 'irreversible', label.slice(0, 12));
    assert.equal(classifyComputerTarget({ controlType: 'ControlType.Button', label }), 'blocked');
  }
  // The collapsed form must keep working for ordinary multi-word labels.
  assert.equal(classifyComputerTarget({ label: 'Close payment' }), 'blocked');
  // Collapsing is not a free pass either: 200 spaces alone are still an empty label.
  assert.equal(computerTargetRiskReason({ controlType: 'ControlType.Edit', label: ' '.repeat(200) }), 'sensitive');
});

test('a target the caller could not produce is a confirmation, never a crash or an allow', () => {
  // These entry points receive whatever a native snapshot, decoded reference or caller bug
  // produced. Default parameters only cover undefined, so null used to throw a TypeError
  // out of an action gate and every other non-object was unexamined.
  for (const value of [null, undefined, 'Payment', 42, [], ['Payment'], () => {}]) {
    const shown = Object.prototype.toString.call(value);
    assert.equal(classifyComputerTarget(value), 'confirm', shown);
    assert.equal(computerTargetRiskReason(value), '', shown);
    assert.equal(isSensitiveComputerTarget(value), true, shown);
    assert.equal(isUnlabelledEditTarget(value), false, shown);
    assert.equal(requiresComputerActionConfirmation('click', value), true, shown);
    assert.equal(requiresComputerActionConfirmation('hotkey', value), true, shown);
  }
  assert.equal(classifyComputerTarget(), 'confirm');
  // A readable ordinary target is still allowed: the guard on the shape must not tighten
  // the verdict for real targets.
  assert.equal(classifyComputerTarget({ controlType: 'ControlType.Button', label: 'Open' }), 'allow');
  assert.equal(isSensitiveComputerTarget({ controlType: 'ControlType.Button', label: 'Open' }), false);
});

test('the policy hotkey table cannot drift from the dispatcher allowlist', () => {
  // ALLOWED_HOTKEYS had no consumer and no consistency check, so it could drift from the
  // table that actually guards computer_hotkey. Read it from source: the dispatcher keeps
  // it private, and widening that module's exports is not this batch's business.
  const dispatcher = fs.readFileSync(path.join(__dirname, 'tool-dispatcher.js'), 'utf8');
  const start = dispatcher.indexOf('const ALLOWED_COMPUTER_HOTKEYS = new Set([');
  assert.ok(start > 0, 'the dispatcher allowlist must exist');
  const block = dispatcher.slice(start, dispatcher.indexOf(']);', start));
  const guarded = [...block.matchAll(/'([A-Z+]+)'/g)].map((match) => match[1]);
  assert.ok(guarded.length > 0, 'the dispatcher allowlist must be readable');
  assert.deepEqual([...ALLOWED_HOTKEYS].sort(), [...guarded].sort());
  assert.equal(new Set(ALLOWED_HOTKEYS).size, ALLOWED_HOTKEYS.length, 'no duplicate policy hotkeys');
  for (const combo of EXTRA_CONFIRM_HOTKEYS) {
    assert.equal(guarded.includes(combo), true, combo + ' must stay a legal hotkey');
  }
});
