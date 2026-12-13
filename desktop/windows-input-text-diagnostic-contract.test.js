'use strict';

// Contract guards for two checks that silently shared an undeclared invariant
// (audit A2a-09) and for the own-popup danger wordlist (audit A2a-06 remainder).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');
const NL = '\n';

function sliceFunction(header) {
  const start = SOURCE.indexOf(header);
  assert.ok(start >= 0, 'missing function: ' + header);
  const end = SOURCE.indexOf(NL + '}' + NL, start);
  assert.ok(end > start, 'unterminated function: ' + header);
  return SOURCE.slice(start, end + 3);
}

test('Get-TextFieldDiagnostic reads nothing but the pid, so a pid-only target is enough', () => {
  const body = sliceFunction('function Get-TextFieldDiagnostic(');
  const used = body.match(/\$target\.[A-Za-z_]+/g) || [];
  assert.ok(used.length >= 1, 'the diagnostic must compare processes');
  assert.deepEqual([...new Set(used)], ['$target.pid'],
    'a new $target field here would bypass the caller that only proves a pid');
  assert.match(SOURCE, /Contract: this diagnostic reads nothing but \$target\.pid/);
});

test('the field-scope check passes that pid-only target on purpose', () => {
  const body = sliceFunction('function Assert-OrdinaryFieldScope(');
  assert.match(body, /Get-TextFieldDiagnostic \$info @\{pid=\$info\.processId\}/);
  assert.match(body, /identity is proven above by Get-OrdinaryFieldScopeDiagnostic and/);
  assert.match(body, /Assert-ConfirmedTarget/);
});

test('the own-popup danger wordlist covers confirmations and contact management', () => {
  const line = SOURCE.split(NL).find(row => row.startsWith('$script:PopupDangerPattern='));
  assert.ok(line, 'missing PopupDangerPattern');
  const english = ['agree', 'allow', 'confirm', 'continue', 'join', 'report', 'block', 'pin'];
  for (const word of english) {
    assert.ok(line.includes('|' + word + '|') || line.endsWith('|' + word + "'"),
      'danger wordlist is missing: ' + word);
  }
  const chinese = ['\u540c\u610f', '\u5141\u8bb8', '\u786e\u8ba4', '\u786e\u5b9a', '\u7ee7\u7eed',
    '\u52a0\u5165', '\u4e3e\u62a5', '\u62c9\u9ed1', '\u7f6e\u9876', '\u514d\u6253\u6270'];
  for (const word of chinese) {
    const escaped = [...word].map(ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')).join('');
    assert.ok(line.includes(escaped), 'danger wordlist is missing: ' + escaped);
  }
});

test('every own-popup click still has to match that wordlist', () => {
  const body = sliceFunction('function Get-OwnPopupClickReason(');
  assert.ok(body.includes("if ($label -match $script:PopupDangerPattern) { return 'danger_label' }"),
    'the wordlist check has to stay on the click gate');
  const gate = sliceFunction('function Test-OwnPopupClickTarget(');
  assert.ok(gate.includes("(Get-OwnPopupClickReason $window $x $y) -eq ''"), 'the gate asks the reason helper');
});

// WindowFromPoint names a click-through overlay's HWND even though real mouse input falls
// through it (Microsoft Q&A 6012044, 2026-09-23), so the window under the pixel cannot be
// the only witness that a row belongs to this application.
test('the element drawn at the pixel decides, not only the window under it', () => {
  const body = sliceFunction('function Get-OwnPopupClickReason(');
  assert.ok(body.includes('SameApplication([uint32]$targetProcess,[uint32]$elementProcess)'),
    'the element at the pixel has to belong to this application too');
  assert.ok(body.includes('PointWindowProcess'), 'a covering window still has to be named');
  assert.ok(body.includes("return 'foreign_window'"), 'another application window stays refused');
  assert.ok(body.includes("return 'element_foreign'"), 'a foreign element stays refused');
  assert.ok(!body.includes('if (-not [WhaleWin32]::PointInOwnPopup($window.handle,$x,$y)) { return $false }'),
    'the window check is a supporting signal now, not a hard precondition');
  assert.ok(!body.includes('return $false'), 'the gate reports a reason, never a bare false');
});

test('an obscured refusal carries that reason all the way into the log', () => {
  // 探头与具名点两处拒绝日志随电脑工具请求函数搬进 desktop/computer-tool-request.js，
  // 助手结果归一化随输入支撑搬进 desktop/computer-input-support.js（批次 4 第二十三刀）。
  // 三段分别判，断言还是原来那三条、还是判同一件事。
  const toolRequest = fs.readFileSync(path.join(__dirname, 'computer-tool-request.js'), 'utf8');
  const inputSupport = fs.readFileSync(path.join(__dirname, 'computer-input-support.js'), 'utf8');
  assert.ok(inputSupport.includes('popupReason: result.popupReason.replace('),
    'a refusal has to keep popupReason when the worker result is normalised');
  assert.ok(toolRequest.includes("popupReason=${popupReason || 'none'}"), 'the probe refusal log needs it');
  assert.ok(toolRequest.includes("+ '; popupReason=' + (popupReason || 'none')"), 'the named-point refusal log needs it');
});
