'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { sliceBetween } = require('../scripts/test-slice.cjs');

function searchBlock() {
  const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
  const start = source.indexOf("  if ($Mode -eq 'search') {");
  assert.ok(start > 0, 'the helper must expose a search mode');
  const next = source.indexOf('  if ($Mode -eq ', start + 10);
  assert.ok(next > start, 'the search block must end before the next mode');
  return source.slice(start, next);
}

test('the search fallback is a first-class mode the server will carry out', () => {
  const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
  const validateSet = source.split(/\r?\n/).find(line => line.includes('[ValidateSet('));
  assert.ok(validateSet.includes("'search'"), validateSet);
  // 逐条查而不是写死整行：这份允许表会随模式增加，断了的关键是「这些模式必须还在」，不是表里只有这些。
  const notin = source.split(/\r?\n/).find(line => line.includes('$Mode -notin @('));
  assert.ok(notin, 'the server mode allowlist must exist');
  for (const mode of ['inspect', 'hitTest', 'focus', 'focusTest', 'execute', 'search']) {
    assert.ok(notin.includes(`'${mode}'`), `${mode} must stay an allowed one-shot mode`);
  }
});

test('the fallback types the name into one verified search field and never presses ENTER', () => {
  const block = searchBlock();
  // A wrong pane is worse than a miss, so geometry and the foreground check come first.
  assert.ok(block.indexOf('Assert-ExpectedRect') < block.indexOf('Set-UiaConfirmedValue'), block);
  assert.ok(block.includes('[string]$searchContext.role -ne \'search_query\''), block);
  assert.ok(block.includes('search_field_not_safe'), block);
  assert.ok(block.includes('search_action_invalid'), block);
  assert.ok(block.includes('search_query_typed'), block);
  // ESC closes the panel; ENTER would open the separate 搜一搜 window and steal the foreground.
  assert.ok(block.includes('0x1B'), block);
  assert.ok(!block.includes('0x0D'), block);
});

test('the search field is only used when the window shows exactly one candidate', () => {
  const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
  const body = sliceBetween(source, 'function Find-UiaSearchFieldElement(', 'function Find-UiaNamedTarget(');
  assert.ok(body.startsWith('function Find-UiaSearchFieldElement'), body.slice(0, 80));
  assert.ok(body.includes('$candidates.Count -ne 1'), body);
  assert.ok(body.includes('^mmui::XValidatorTextEdit$'), body);
  assert.ok(body.includes('IsPassword') && body.includes('IsOffscreen'), body);
});

test('the search fallback runs as a native input action so the input marker is enforced', () => {
  const main = fs.readFileSync(require.resolve('./main.js'), 'utf8');
  // The mode-to-native-input predicate moved verbatim into the runner module that
  // main.js injects; it is still what makes search require the private marker.
  const runner = fs.readFileSync(require.resolve('./computer-input-runner.js'), 'utf8');
  assert.ok(runner.includes('const isNativeInputMode = mode === \'execute\' || mode === \'search\';'), 'search must count as native input');
  assert.ok(main.includes('createComputerInputRunner'), 'main must wire the runner that owns that predicate');
  assert.ok(main.includes('async function searchForNamedTarget(') && main.includes('async function dismissNamedTargetSearch('));
  // 具名搜索的一次性闸门随电脑工具请求函数搬进 desktop/computer-tool-request.js；模块里经 deps
  // 调用同一个 dismissNamedTargetSearch，所以这两条断言换个文件读，判的还是同一件事。
  const toolRequest = fs.readFileSync(require.resolve('./computer-tool-request'), 'utf8');
  assert.ok(toolRequest.includes('let searchedForName = false;'));
  // One query, one dismissal: a second sweep would type into the box again for no gain.
  assert.match(toolRequest, /if \(searchedForName\) \{\s+await measureLookup\('dismiss', \(\) => deps\.dismissNamedTargetSearch\(wait, context\)\);\s+break;/);
});

test('a search panel navigation row is never a named click target', () => {
  const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
  const pattern = source.split(/\r?\n/).find(line => line.startsWith('$script:NamedRowDenyPattern='));
  assert.ok(pattern, 'the helper must expose a deny pattern for search panel rows');
  assert.ok(pattern.split(String.fromCharCode(92)).length - 1 >= 12, 'every denied label must be a unicode escape: ' + pattern);
  assert.match(pattern, /\(\?i\)\^\(search/, pattern);
  const accept = sliceBetween(source, '  $accept={', '  $exactHits=@()');
  assert.ok(accept.includes('(Get-UiaLabelTitle ([string]$element.Current.Name)) -match $script:NamedRowDenyPattern'), 'the title is the string and the pattern is the regex: ' + accept);
  assert.ok(!accept.includes('$script:NamedRowDenyPattern -match'), 'a reversed -match operand order silently matches nothing');
  assert.ok(accept.indexOf('$rect.IsEmpty') < accept.indexOf('$script:NamedRowDenyPattern'), 'geometry runs before the label deny');
});

test('a row outside the bound window must match the name exactly', () => {
  const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
  assert.ok(source.includes('function Find-UiaNamedTarget([int]$processId,[string]$text,[int]$preferHandle = 0) {'), 'the finder must know which window it serves');
  const accept = sliceBetween(source, '  $accept={', '  $exactHits=@()');
  assert.ok(accept.includes('if (-not $exact -and $script:NamedPreferHandle -ne 0'), accept);
  assert.ok(accept.includes('[int]$window.Current.NativeWindowHandle -ne $script:NamedPreferHandle'), accept);
  assert.ok(source.includes('$named = @(Find-UiaNamedTarget $target.pid $namedText $target.handle)'), 'the hit test must pass its window handle');
});

test('the mirrored row filter keeps navigation rows out and prefers the bound window', () => {
  const allowed = ['ControlType.ListItem', 'ControlType.Text', 'ControlType.Button', 'ControlType.MenuItem', 'ControlType.TreeItem', 'ControlType.TabItem', 'ControlType.Hyperlink'];
  const nav = /^(search|search\s+the\s+web|搜索|搜一搜|查看更多|更多结果|全部结果|聊天记录)|聊天记录/i;
  const accept = (row, exact, preferHandle) => {
    if (!allowed.includes(row.controlType)) return null;
    if (row.offscreen || !row.enabled) return null;
    if (!row.width || !row.height) return null;
    const title = String(row.name || '').split('\n')[0].trim();
    if (nav.test(title)) return null;
    if (!exact && preferHandle !== 0 && row.windowHandle !== preferHandle) return null;
    return title;
  };
  const bound = 1377970, panel = 1836578;
  const base = { controlType: 'ControlType.ListItem', offscreen: false, enabled: true, width: 200, height: 40 };
  // What the failed run actually clicked: the panel navigation row, whose name echoes the query.
  assert.equal(accept({ ...base, name: '搜索聊天记录\n文件传输助手', windowHandle: panel }, false, bound), null);
  assert.equal(accept({ ...base, name: '搜索聊天记录', windowHandle: panel }, true, bound), null);
  // The search box echo row is only a substring match, and it lives outside the bound window.
  assert.equal(accept({ ...base, name: '搜索 文件传输助手', windowHandle: panel }, false, bound), null);
  // A real result row inside the panel is still clickable when its title is exact.
  assert.equal(accept({ ...base, name: '文件传输助手\n一条消息', windowHandle: panel }, true, bound), '文件传输助手');
  // Inside the bound window the ordinary title/subtitle fold and a substring hit is fine.
  assert.equal(accept({ ...base, name: '文件传输助手\n预览\n12:30', windowHandle: bound }, false, bound), '文件传输助手');
});

test('the refusal copy tells the model that navigation rows are skipped', () => {
  // 拒绝文案随电脑工具请求函数搬进 desktop/computer-tool-request.js，字面仍在。
  const toolRequest = fs.readFileSync(require.resolve('./computer-tool-request'), 'utf8');
  assert.ok(toolRequest.includes('搜索面板顶部的「搜索聊天记录」「搜一搜」这类导航行主机一律不点'), 'named_target_missing must explain the skipped rows');
});
