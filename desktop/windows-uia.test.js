'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const {
  BLOCKED_BUTTON_LABELS,
  BLOCKED_TEXT_FIELD_LABELS,
  MAX_ELEMENTS,
  canOfferUiaInvoke,
  canOfferUiaValue,
  formatUiaRuntimeId,
  normalizeUiaRuntimeId,
  normalizeUiaTextInput,
  normalizeUiaSnapshot,
  parseWindowSourceHandle,
  toPublicUiaSnapshot,
} = require('./windows-uia');

function powershellUnicodeEscapes(value) {
  return Array.from(value, (character) => `\\u${character.codePointAt(0).toString(16).padStart(4, '0')}`).join('');
}

test('window source parser accepts only a well-formed native window id', () => {
  assert.equal(parseWindowSourceHandle('window:123456:0'), '123456');
  assert.equal(parseWindowSourceHandle('window:0:0'), null);
  assert.equal(parseWindowSourceHandle('screen:123456:0'), null);
  assert.equal(parseWindowSourceHandle('window:12;Write-Host:0'), null);
  assert.equal(parseWindowSourceHandle('window:999999999999999999999:0'), null);
});

test('UIA output is bounded and normalized into display-only fields', () => {
  const snapshot = normalizeUiaSnapshot({
    window: { title: 'Editor', process: 'editor' },
    elements: Array.from({ length: MAX_ELEMENTS + 5 }, (_, index) => ({
      controlType: 'Button', name: `Save ${index}`, automationId: 'save', className: 'Button',
      enabled: true, rect: { x: 1, y: 2, width: 3, height: 4 },
      value: 'must not be forwarded',
    })),
  });
  assert.equal(snapshot.elements.length, MAX_ELEMENTS);
  assert.equal(snapshot.elements[0].ref, 1);
  assert.equal(snapshot.elements[0].name, 'Save 0');
  assert.equal('value' in snapshot.elements[0], false);
});

test('malformed UIA result is rejected and unsafe geometry is nulled', () => {
  assert.equal(normalizeUiaSnapshot(null), null);
  assert.equal(normalizeUiaSnapshot({ window: {}, elements: {} }), null);
  const snapshot = normalizeUiaSnapshot({ window: {}, elements: [{ rect: { x: Infinity } }] });
  assert.equal(snapshot.elements[0].rect.x, null);
  assert.equal(snapshot.elements[0].enabled, false);
});

test('Windows helper uses bounded UIA patterns and includes the packaged script', () => {
  const projectRoot = path.resolve(__dirname, '..');
  const script = fs.readFileSync(path.join(__dirname, 'windows-uia.ps1'), 'utf8');
  const packageConfig = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  assert.doesNotMatch(script, /SendKeys|SendInput|mouse_event/);
  assert.match(script, /Never request ValuePattern\.Value/);
  assert.doesNotMatch(script, /[^\x00-\x7f]/);
  assert.match(script, /ValidateSet\('inspect', 'invoke', 'setValue'\)/);
  assert.match(script, /setValue/);
  assert.match(script, /\$Mode -eq 'invoke'/);
  assert.match(script, /\$invokePattern\.Invoke\(\)/);
  assert.match(script, /Test-SafeButtonLabel/);
  assert.match(script, /Test-SafeTextFieldLabel/);
  assert.match(script, /\$current\.IsPassword/);
  assert.match(script, /\$current\.LabeledBy/);
  assert.match(script, /\$valuePattern\.SetValue\(\$text\)/);
  assert.match(script, /\[Console\]::In\.ReadToEnd\(\)/);
  assert.doesNotMatch(script, /\$valuePattern\.Current\.Value|SendKeys|SendInput|Clipboard/);
  const editInspection = script.split("if ($controlType -eq 'ControlType.Edit') {")[1]?.split('} elseif')[0] || '';
  assert.match(editInspection, /\$current\.LabeledBy\.Current\.Name/);
  assert.doesNotMatch(editInspection, /\$current\.Name/);
  assert.match(script, /\$window\.ProcessId -ne \$ExpectedProcessId/);
  assert.doesNotMatch(script, /\$valuePattern\.Current\.Value|\.Current\.Value/);
  assert.ok(packageConfig.build.extraResources.some((item) =>
    item.from === 'desktop/windows-uia.ps1' && item.to === 'desktop/windows-uia.ps1'));
});

test('only labeled, enabled, non-destructive InvokePattern buttons are offered', () => {
  const safe = normalizeUiaSnapshot({ window: {}, elements: [{
    controlType: 'ControlType.Button', name: 'Open project', enabled: true,
    canInvoke: true, runtimeId: [42, 5],
  }] }).elements[0];
  assert.equal(canOfferUiaInvoke(safe), true);
  assert.equal(canOfferUiaInvoke({ ...safe, name: 'Delete project' }), false);
  assert.equal(canOfferUiaInvoke({ ...safe, name: 'Open and send' }), false);
  assert.equal(canOfferUiaInvoke({ ...safe, name: 'Save project' }), false);
  assert.equal(canOfferUiaInvoke({ ...safe, name: '打开设置' }), true);
  assert.equal(canOfferUiaInvoke({ ...safe, name: '查看密码' }), false);
  assert.equal(canOfferUiaInvoke({ ...safe, name: '打开支付设置' }), false);
  assert.equal(canOfferUiaInvoke({ ...safe, name: '查看' }), true);
  assert.equal(canOfferUiaInvoke({ ...safe, name: 'Refresh list' }), true);
  assert.equal(canOfferUiaInvoke({ ...safe, controlType: 'ControlType.Edit' }), false);
  assert.equal(canOfferUiaInvoke({ ...safe, enabled: false }), false);
  assert.equal(canOfferUiaInvoke({ ...safe, runtimeId: null }), false);
  assert.equal(canOfferUiaInvoke({ ...safe, name: '' }), false);
  assert.equal(canOfferUiaInvoke({ ...safe, name: 'Open\nDelete' }), false);
});

test('runtime-id selector is strictly parsed before invoking a native control', () => {
  assert.equal(formatUiaRuntimeId('42,5,-1'), '42,5,-1');
  assert.equal(formatUiaRuntimeId('42;Invoke()'), null);
  assert.equal(formatUiaRuntimeId(''), null);
  assert.equal(formatUiaRuntimeId(Array(17).fill('1').join(',')), null);
});

test('text entry is limited to explicitly labeled writable non-password fields', () => {
  const field = {
    controlType: 'ControlType.Edit', name: 'Search this project', enabled: true,
    canSetValue: true, isPassword: false, runtimeId: [1, 2],
  };
  assert.equal(canOfferUiaValue(field), true);
  assert.equal(canOfferUiaValue({ ...field, name: '' }), false);
  assert.equal(canOfferUiaValue({ ...field, isPassword: true }), false);
  assert.equal(canOfferUiaValue({ ...field, canSetValue: false }), false);
  assert.equal(canOfferUiaValue({ ...field, enabled: false }), false);
  assert.equal(canOfferUiaValue({ ...field, runtimeId: null }), false);
  assert.equal(canOfferUiaValue({ ...field, name: 'Account email' }), false);
  assert.equal(canOfferUiaValue({ ...field, name: '输入密码' }), false);
  assert.equal(canOfferUiaValue({ ...field, controlType: 'ControlType.ComboBox' }), false);
});

test('manual UIA text is bounded and rejects hidden control characters', () => {
  assert.equal(normalizeUiaTextInput('  搜索鲸鱼  '), '  搜索鲸鱼  ');
  assert.equal(normalizeUiaTextInput('line 1\nline 2'), 'line 1\nline 2');
  assert.equal(normalizeUiaTextInput('  '), null);
  assert.equal(normalizeUiaTextInput('x'.repeat(281)), null);
  assert.equal(normalizeUiaTextInput('hello\u0000world'), null);
});

test('PowerShell UIA guards retain the same high-risk English and Chinese deny categories', () => {
  const script = fs.readFileSync(path.join(__dirname, 'windows-uia.ps1'), 'utf8');
  const buttonGuard = sliceBetween(script, 'function Test-SafeButtonLabel', 'function Test-SafeTextFieldLabel');
  const textGuard = sliceBetween(script, 'function Test-SafeTextFieldLabel', '\ntry {');
  const button = (name) => canOfferUiaInvoke({
    controlType: 'ControlType.Button', name, enabled: true, canInvoke: true, runtimeId: [1],
  });
  const field = (name) => canOfferUiaValue({
    controlType: 'ControlType.Edit', name, enabled: true, canSetValue: true, isPassword: false, runtimeId: [1],
  });

  for (const [label, word] of [['Open password manager', 'password'], ['Open account settings', 'account']]) {
    assert.equal(button(label), false);
    assert.ok(buttonGuard.toLowerCase().includes(word), `PowerShell button guard must include ${word}`);
  }
  for (const label of ['删除记录', '打开账户']) {
    assert.equal(button(label), false);
    const term = label.startsWith('删除') ? '删除' : '账户';
    assert.ok(buttonGuard.includes(powershellUnicodeEscapes(term)), `PowerShell button guard must include ${term}`);
  }
  for (const [label, term] of [['Account email', 'email'], ['输入银行卡号', '银行卡'], ['请输入安全码', '安全码']]) {
    assert.equal(field(label), false);
    assert.ok(textGuard.toLowerCase().includes(term) || textGuard.includes(powershellUnicodeEscapes(term)),
      `PowerShell text guard must include ${term}`);
  }
  assert.ok(BLOCKED_BUTTON_LABELS.length > 0 && BLOCKED_TEXT_FIELD_LABELS.length > 0);
});

test('public UIA snapshot omits runtime ids and process identity', () => {
  const snapshot = normalizeUiaSnapshot({
    window: { title: 'Private window title', process: 'editor', processId: 123 },
    elements: [
      {
        controlType: 'ControlType.Button', name: 'Open project', enabled: true,
        canInvoke: true, runtimeId: [7, 8],
      },
      {
        controlType: 'ControlType.Edit', name: 'Search project', enabled: true,
        canSetValue: true, isPassword: false, runtimeId: [7, 9], value: 'must not escape',
      },
    ],
  });
  const visible = toPublicUiaSnapshot(snapshot, 'Window');
  assert.deepEqual(visible.window, { title: 'Window', process: 'editor' });
  assert.equal(visible.elements[0].canInvoke, true);
  assert.equal(visible.elements[0].canSetText, false);
  assert.equal('runtimeId' in visible.elements[0], false);
  assert.equal(visible.elements[1].canSetText, true);
  assert.equal('runtimeId' in visible.elements[1], false);
  assert.equal('canSetValue' in visible.elements[1], false);
  assert.equal('isPassword' in visible.elements[1], false);
  assert.equal('value' in visible.elements[1], false);
  assert.equal('processId' in visible.window, false);
});

test('a runtime id written as a space-separated string is still a real identity', () => {
  // windows-uia.ps1 serialized it as a string for a long time: the inspect loop variable
  // collided with the [string]$RuntimeId parameter, so every assignment was space-joined.
  // normalizeUiaSnapshot then dropped every id and the host had no identity evidence for
  // any control (real machine run 9f5f5d6c3f9b). Both shapes are the same identity.
  assert.deepEqual(normalizeUiaRuntimeId([42, 329534, 4, -2147483503]), [42, 329534, 4, -2147483503]);
  assert.deepEqual(normalizeUiaRuntimeId('42 329534 4 -2147483503'), [42, 329534, 4, -2147483503]);
  assert.deepEqual(normalizeUiaRuntimeId(' 42,329534 , 4 '), [42, 329534, 4]);
  // 1..16 integer segments or no identity at all: the host refuses to guess one.
  assert.equal(normalizeUiaRuntimeId(''), null);
  assert.equal(normalizeUiaRuntimeId('   '), null);
  assert.equal(normalizeUiaRuntimeId(Array.from({ length: 17 }, () => '1').join(' ')), null);
  assert.equal(normalizeUiaRuntimeId('42 3.5 4'), null);
  assert.equal(normalizeUiaRuntimeId('42 abc 4'), null);
  assert.equal(normalizeUiaRuntimeId('42;Remove-Item'), null);
  assert.equal(normalizeUiaRuntimeId(42), null);
  assert.equal(normalizeUiaRuntimeId(null), null);
});

test('a snapshot whose runtime ids arrive as strings keeps them and still offers the action', () => {
  const snapshot = normalizeUiaSnapshot({ window: { process: 'Weixin' }, elements: [{
    controlType: 'ControlType.Edit', name: 'Search', enabled: true, canSetValue: true,
    isPassword: false, runtimeId: '42 329534 4 -2147483503',
  }] });
  assert.deepEqual(snapshot.elements[0].runtimeId, [42, 329534, 4, -2147483503]);
  assert.equal(canOfferUiaValue(snapshot.elements[0]), true);
  // The identity stays host-side: the model-visible snapshot still omits it.
  assert.equal('runtimeId' in toPublicUiaSnapshot(snapshot, 'Weixin').elements[0], false);
});
