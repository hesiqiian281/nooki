'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const { formatComputerDiagnostic, normalizeNativeTextDiagnostic, normalizeNativeTargetDiagnostic, nativeFieldDiagnostic, nativeHitDiagnostic, diagnosticReason, trace, rectText } = require('./computer-diagnostics');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const context = { sessionId: 'a'.repeat(48), title: 'PRIVATE-title' };
test('scope comparison explains structural refusal using finite flags, never hashes or arbitrary native text', () => {
  const value = JSON.parse(formatComputerDiagnostic(context, 'native_result', {
    targetDiagnostic: { phase: 'point', reason: 'same', runtimeChanged: false,
      scope: { reason: 'context_changed', contextPresent: true, contextChanged: true, anchorChanged: false,
        roleChanged: false, sensitive: false, uniqueEdit: true, actualHash: 'PRIVATE'.repeat(1000), expectedHash: 'f'.repeat(64) } },
  }));
  assert.equal(value.comparison.reason, 'same'); assert.equal(value.comparison.scope.reason, 'context_changed');
  assert.equal(value.comparison.scope.contextChanged, 1); assert.equal(value.comparison.scope.anchorChanged, 0);
  assert.doesNotMatch(JSON.stringify(value), /PRIVATE|[f]{64}|actualHash|expectedHash/);
});

test('native comparison diagnostics retain only strict boolean differences and fixed phase/reason codes', () => {
  const diagnostic = normalizeNativeTargetDiagnostic({ phase: 'focus', reason: 'label_changed', runtimeChanged: false, labelChanged: true,
    processChanged: 'false', runtimeId: [42, 7], label: 'PRIVATE', expected: { password: 'PRIVATE' } });
  assert.equal(diagnostic.processChanged, null); assert.equal(diagnostic.runtimeChanged, false); assert.equal(diagnostic.labelChanged, true);
  const line = formatComputerDiagnostic(context, 'native_result', { targetDiagnostic: diagnostic });
  assert.equal(JSON.parse(line).comparison.labelChanged, 1); assert.doesNotMatch(line, /PRIVATE|runtimeId|expected/);
  for (const value of [null, [], 'PRIVATE']) assert.equal(normalizeNativeTargetDiagnostic(value), null);
  assert.equal(normalizeNativeTargetDiagnostic({ reason: 'PRIVATE' }).reason, 'unknown');
});

test('business and display comparison codes expose only finite flags, not business hashes or adapter metadata', () => {
  for (const reason of ['display_refreshed', 'business_changed', 'peers_refreshed']) {
    const value = JSON.parse(formatComputerDiagnostic(context, 'native_result', { targetDiagnostic: {
      phase: 'focus', reason: 'same', scope: { reason, businessChanged: reason === 'business_changed', transientPeersPresent: true,
        businessHash: 'd'.repeat(64), businessProfile: 'PRIVATE', peers: ['PRIVATE'], anchorHash: 'e'.repeat(64) },
    } }));
    assert.equal(value.comparison.scope.reason, reason);
    assert.equal(value.comparison.scope.businessChanged, reason === 'business_changed' ? 1 : 0);
    assert.equal(value.comparison.scope.transientPeersPresent, 1);
    assert.doesNotMatch(JSON.stringify(value), /PRIVATE|businessHash|businessProfile|anchorHash|[de]{64}/);
  }
  const value = normalizeNativeTargetDiagnostic({ phase: 'focus', reason: 'same', scope: {
    reason: 'model-approved', businessChanged: 'false', transientPeersPresent: 1 } });
  assert.equal(value.scope.businessChanged, null); assert.equal(value.scope.transientPeersPresent, null);
  assert.notEqual(value.scope.reason, 'model-approved');
});

test('worker sanitizer keeps strict booleans and bounded codes without coercion, identity or free text', () => {
  const raw = normalizeNativeTextDiagnostic({ phase: 'focus', reason: 'confirmed_unlabelled', controlType: 'ControlType.Edit',
    available: true, password: false, enabled: 'true', readOnly: 0, labelPresent: false, label: 'PRIVATE', runtimeId: [42], nested: {} });
  assert.equal(raw.available, true); assert.equal(raw.password, false); assert.equal(raw.enabled, null); assert.equal(raw.readOnly, null);
  assert.equal(nativeFieldDiagnostic(raw).reason, 'confirmed_unlabelled');
  assert.doesNotMatch(JSON.stringify(raw), /PRIVATE|runtimeId|nested/);
  const unknown = normalizeNativeTextDiagnostic({ phase: 'PRIVATE', reason: 'PRIVATE', controlType: 'PRIVATE' });
  assert.equal(unknown.reason, 'unknown'); assert.equal(unknown.controlType, 'unknown');
  for (const value of [null, [], 'PRIVATE']) assert.equal(normalizeNativeTextDiagnostic(value), null);
});

test('diagnostic correlates a run/request without recording identifiers or arbitrary data', () => {
  const row = JSON.parse(formatComputerDiagnostic(context, 'native_result', { tool: 'computer_type_text', mode: 'execute',
    requestId: 'b'.repeat(48), durationMs: 245, ok: false, status: 'rejected', reason: 'text_target_not_safe',
    text: 'PRIVATE-body', error: 'PRIVATE-path', title: 'PRIVATE-title', screenshot: 'data:image/private' }));
  assert.equal(row.run, trace(context.sessionId)); assert.match(row.request, /^[a-f0-9]{12}$/);
  assert.equal(row.reason, 'text_target_not_safe'); assert.equal(row.durationMs, 245);
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE|data:image|a{48}|b{48}/);
  assert.equal(trace('PRIVATE-id'), 'none');
  const source = fs.readFileSync(require.resolve('./main'), 'utf8');
  for (const match of source.matchAll(/stopComputerSessionForSafety\(context, '([a-z_]+)'/g)) {
    const stopped = JSON.parse(formatComputerDiagnostic(context, 'task_stop', { reason: match[1] }));
    assert.equal(stopped.reason, match[1], 'a new fixed stop cause needs an explicit diagnostic code');
  }
});

test('cancel origin is finite and cannot leak arbitrary renderer strings', () => {
  for (const origin of ['toolbar', 'question_cancel', 'review_cancel', 'answer_failure', 'internal']) {
    assert.equal(JSON.parse(formatComputerDiagnostic(context, 'task_cancel', { origin })).origin, origin);
  }
  for (const origin of ['PRIVATE-user-text', {}, null, undefined]) {
    const line = formatComputerDiagnostic(context, 'task_cancel', { origin });
    assert.equal(JSON.parse(line).origin, 'unknown'); assert.doesNotMatch(line, /PRIVATE/);
  }
});

test('unknown strings, flags, NaN, infinity and huge nested values are filtered to a bounded line', () => {
  const privateText = 'PRIVATE'.repeat(100000);
  for (const value of [privateText, {}, [], null]) {
    const line = formatComputerDiagnostic(context, 'tool_throw', { tool: value, status: value, reason: value, mode: value,
      durationMs: Infinity, steps: -1, generation: NaN, ok: value, textDiagnostic: { reason: value, controlType: value, label: privateText } });
    assert(line.length < 1000); assert.doesNotMatch(line, /PRIVATE|Infinity|NaN/);
  }
  assert.equal(formatComputerDiagnostic(context, privateText), '');
});

test('field and hit summaries contain only known control kinds and structural facts', () => {
  const field = nativeFieldDiagnostic({ reason: 'label_empty', phase: 'point', controlType: 'ControlType.Edit',
    password: false, focusable: true, readOnly: null, labelPresent: false, label: 'PRIVATE' });
  assert.equal(field.control, 'Edit'); assert.equal(field.reason, 'label_empty'); assert.equal(field.readOnly, null);
  const hit = nativeHitDiagnostic({ available: true, processId: 3, controlTypeBase64: Buffer.from('ControlType.Pane').toString('base64'),
    labelBase64: Buffer.from('PRIVATE-user').toString('base64'), isPassword: false, runtimeId: [1] }, 3, 'hitTest');
  assert.equal(nativeFieldDiagnostic(hit).control, 'Pane'); assert.equal(hit.labelPresent, true);
  assert.doesNotMatch(JSON.stringify(hit), /PRIVATE|base64|runtimeId|processId/);
});

test('actual native wrapper logs a text refusal privately and drops details from the model receipt', async () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8'); const logs = [];
  const result = { ok: false, status: 'rejected', error: 'text_target_not_safe', textDiagnostic: {
    phase: 'point', reason: 'not_edit', controlType: 'ControlType.Pane', label: 'PRIVATE' } };
  const sandbox = vm.createContext({ activeComputerAssist: context, activeDesktopToolRequest: { toolName: 'computer_type_text', requestId: 'b'.repeat(48) },
    computerOverlay: { withoutDecoration: operation => operation() }, runWindowsInputScriptRaw: async () => result,
    nativeHitDiagnostic, logComputerDiagnostic: (owner, event, fields) => logs.push(formatComputerDiagnostic(owner, event, fields)) });
  vm.runInContext(sliceBetween(source, 'async function runWindowsInputScript(', '// Resident input helper'), sandbox);
  const receipt = await sandbox.runWindowsInputScript('execute', { processId: 3 });
  assert.equal(receipt.error, 'text_target_not_safe'); assert.equal(Object.hasOwn(receipt, 'textDiagnostic'), false);
  assert.equal(JSON.parse(logs[0]).field.reason, 'not_edit'); assert.doesNotMatch(logs[0], /PRIVATE/);
});

test('late native completion logs the original owner, never the successor run', async () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8'); let resolve; const logs = [];
  const pending = new Promise(done => { resolve = done; });
  const sandbox = vm.createContext({ activeComputerAssist: context, activeDesktopToolRequest: { toolName: 'computer_click' },
    computerOverlay: { withoutDecoration: operation => operation() }, runWindowsInputScriptRaw: () => pending,
    nativeHitDiagnostic, logComputerDiagnostic: (owner, event, fields) => logs.push(formatComputerDiagnostic(owner, event, fields)) });
  vm.runInContext(sliceBetween(source, 'async function runWindowsInputScript(', '// Resident input helper'), sandbox);
  const running = sandbox.runWindowsInputScript('execute', {});
  sandbox.activeComputerAssist = { sessionId: 'c'.repeat(48) }; resolve({ ok: true }); await running;
  assert.equal(JSON.parse(logs[0]).run, trace(context.sessionId));
});

test('every fixed reason literal in main.js is a registered diagnostic code', () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8');
  // 电脑工具请求那一大段（reason 字面量最密集的地方）已经搬进 desktop/computer-tool-request.js，
  // 只看 main.js 会把搬走的那批整片放走，所以两个文件一起扫。
  const toolRequestSource = fs.readFileSync(require.resolve('./computer-tool-request'), 'utf8');
  // There is no exception list on purpose: every `reason:` literal in main.js and in the
  // computer tool request module must be a registered code, so an unregistered one is a bug to
  // fix in REASONS. An exception list that is empty also cannot fail - its loop never runs - so
  // keeping one here would only look like coverage.
  const codes = new Set([...(source + '\n' + toolRequestSource).matchAll(/\breason:\s*'([A-Za-z_][A-Za-z0-9_]*)'/g)].map(([, code]) => code));
  assert.ok(codes.size >= 5, 'the scan found almost no reason literals, so the pattern is wrong');
  for (const code of codes) {
    assert.notEqual(code, 'unknown', "a literal 'unknown' cannot be told apart from an unregistered code");
    assert.equal(diagnosticReason(code), code, `reason '${code}' is logged by main.js but missing from REASONS`);
  }
});

test('hit summary keeps only a known UIA control kind, never decoded native text', () => {
  const base64 = value => Buffer.from(value).toString('base64');
  const summarize = (controlTypeBase64, extra) => nativeHitDiagnostic({ available: true, processId: 3, controlTypeBase64, ...extra }, 3, 'hitTest');
  assert.equal(summarize(base64('ControlType.Pane')).controlType, 'ControlType.Pane');
  assert.equal(summarize(base64('Pane')).controlType, 'ControlType.Pane');
  for (const controlTypeBase64 of [base64('ControlType.PRIVATE-secret'), base64('PRIVATE'), 'PRIVATE!!not-base64',
    base64('x'.repeat(4096)), base64('ControlType.Edit\r\nPRIVATE'), '', null, 42, undefined, {}, []]) {
    const row = summarize(controlTypeBase64);
    assert.equal(row.controlType, 'unknown', `decoded control type ${JSON.stringify(controlTypeBase64)} must degrade to the existing unknown marker`);
    assert.doesNotMatch(JSON.stringify(row), /PRIVATE|ControlType\.Edit/);
  }
  const row = summarize(base64('ControlType.PRIVATE'), { labelBase64: base64('PRIVATE-label'), isPassword: true });
  assert.equal(row.labelPresent, true); assert.equal(nativeFieldDiagnostic(row).control, 'unknown');
  assert.doesNotMatch(formatComputerDiagnostic(context, 'native_result', { textDiagnostic: row }), /PRIVATE/);
});

test('native payloads that are not plain objects are refused instead of summarized', () => {
  for (const value of [[], ['PRIVATE'], [{ reason: 'not_edit' }], null, undefined, 'PRIVATE', 42, true, () => 'PRIVATE']) {
    assert.equal(normalizeNativeTextDiagnostic(value), null);
    assert.equal(nativeFieldDiagnostic(value), null);
    assert.equal(nativeHitDiagnostic(value, 3, 'hitTest'), null);
    assert.equal(normalizeNativeTargetDiagnostic(value), null);
    const line = formatComputerDiagnostic(context, 'native_result', { textDiagnostic: value });
    assert.equal(JSON.parse(line).field, undefined); assert.doesNotMatch(line, /PRIVATE/);
  }
  assert.equal(nativeHitDiagnostic({ available: true }, 3, 'execute'), null);
});

test('a native probe that threw keeps its own receipt status in the log', () => {
  // These four are the receipt statuses the host writes when a probe throws instead of
  // answering: the step is refused, nothing was typed. They must survive into the line.
  for (const code of ['target_check_failed', 'hit_test_failed', 'value_write_focus_failed', 'focus_test_failed']) {
    assert.equal(diagnosticReason(code), code, `${code} is written by main.js but missing from REASONS`);
    const row = JSON.parse(formatComputerDiagnostic(context, 'native_result', { status: code }));
    assert.equal(row.status, code);
  }
  // A task this process stopped itself names its own cause too (computerTaskAbortResult).
  assert.equal(diagnosticReason('self_stopped'), 'self_stopped');
  // The failure has to stay distinguishable from a genuinely unknown code.
  assert.equal(diagnosticReason('not_a_registered_code'), 'unknown');
});

test('a control rect reaches the log as four integers or as none, never half a rectangle', () => {
  // 拒绝那一刻的控件矩形是「主机为什么算不出点」的唯一第一手证据（真机 2026-10-23 第八十二次）：
  // 四整数照原样写出来，缺一个/不是整数就只写 none —— 半截矩形比没有更误导人。
  const line = rect => JSON.parse(formatComputerDiagnostic(context, 'target_policy',
    { tool: 'computer_type_text', status: 'denied', reason: 'element_ref_geom_unavailable', rect, detail: 'outside_image' }));
  assert.equal(line({ x: 0, y: 0, width: 120, height: 32 }).rect, '0,0,120,32');
  assert.equal(line({ x: -1, y: 20, width: 300, height: 0 }).rect, '-1,20,300,0');
  for (const half of [{ x: 1, y: 2, width: 3 }, { x: 1, y: 2, width: 3, height: null },
    { x: 1, y: 2, width: 3.5, height: 4 }, { x: '1', y: 2, width: 3, height: 4 },
    { x: 1, y: 2, width: Number.NaN, height: 4 }, [1, 2, 3, 4], 'PRIVATE', 7, null]) {
    assert.equal(line(half).rect, 'none', JSON.stringify(half));
  }
  // detail 也只在闭集里才落盘：模型看到的就是这两个子条件之一，别把任意字符串带进日志。
  assert.equal(line({ x: 0, y: 0, width: 1, height: 1 }).detail, 'outside_image');
  // 发布行给模型的 ref_blocked_reason（disabled / no_geometry）不是 detail 的子条件码，两边闭集不许混。
  assert.equal('detail' in JSON.parse(formatComputerDiagnostic(context, 'target_policy',
    { tool: 'computer_type_text', status: 'denied', reason: 'element_ref_geom_unavailable', detail: 'no_geometry' })), false);
  const stray = JSON.parse(formatComputerDiagnostic(context, 'target_policy',
    { tool: 'computer_type_text', status: 'denied', reason: 'element_ref_geom_unavailable', detail: 'PRIVATE' }));
  assert.equal('detail' in stray, false);
  // 没有 rect 字段的旧调用点不许凭空多出一个 rect=none。
  const legacy = JSON.parse(formatComputerDiagnostic(context, 'target_policy', { tool: 'computer_type_text', status: 'denied' }));
  assert.equal('rect' in legacy, false);
});

test('rectText writes four integers or none, every case pinned to a literal string', () => {
  // rectText 现在直接决定发布行里 rect 字段长什么样，所以每一格的期望都写死成字符串：
  // 不许用实现里同一套判断再算一遍 —— 实现错了测试会跟着错，等于没测。
  const rows = [
    ['four integers', { x: 0, y: 0, width: 120, height: 32 }, '0,0,120,32'],
    ['four other integers', { x: 11, y: 22, width: 333, height: 44 }, '11,22,333,44'],
    // 负坐标是真实的矩形，0 宽高是「量到了但宽为零」：都是整数，照原样写。
    ['negative x and y', { x: -1, y: -20, width: 300, height: 32 }, '-1,-20,300,32'],
    ['zero width and zero height', { x: 5, y: 6, width: 0, height: 0 }, '5,6,0,0'],
    ['negative zero is an integer and prints as 0', { x: -0, y: 2, width: 3, height: 4 }, '0,2,3,4'],
    // 3.0 在 JS 里就是整数 3：这条钉住「判据是整数，不是有没有小数点」。
    ['an integral float is still an integer', { x: 1, y: 2, width: 3.0, height: 4 }, '1,2,3,4'],
    // 多出来的键不参与拼接，也不许漏出来。
    ['extra keys are ignored', { x: 1, y: 2, width: 3, height: 4, label: 'PRIVATE', extra: 9 }, '1,2,3,4'],
    // 缺任意一个键都只剩半截矩形：半截比没有更误导人。
    ['missing height', { x: 1, y: 2, width: 3 }, 'none'],
    ['missing x', { y: 2, width: 3, height: 4 }, 'none'],
    ['missing y', { x: 1, width: 3, height: 4 }, 'none'],
    ['missing width', { x: 1, y: 2, height: 4 }, 'none'],
    ['empty object', {}, 'none'],
    // 浮点不是整数：写 none，不四舍五入出一个假矩形。
    ['float x', { x: 1.5, y: 2, width: 3, height: 4 }, 'none'],
    ['float height', { x: 1, y: 2, width: 3, height: 4.5 }, 'none'],
    ['NaN width', { x: 1, y: 2, width: Number.NaN, height: 4 }, 'none'],
    ['Infinity x', { x: Number.POSITIVE_INFINITY, y: 2, width: 3, height: 4 }, 'none'],
    // 字符串数字不是整数：'1' 不许被当成 1 拼进去。
    ['string x', { x: '1', y: 2, width: 3, height: 4 }, 'none'],
    ['string numbers for the sizes', { x: 1, y: 2, width: '3', height: '4' }, 'none'],
    ['null height', { x: 1, y: 2, width: 3, height: null }, 'none'],
    // 不是普通对象的一律 none，数组尤其不许按下标读成矩形。
    ['array of four', [1, 2, 3, 4], 'none'],
    ['empty array', [], 'none'],
    ['string', 'PRIVATE', 'none'],
    ['number', 7, 'none'],
    ['boolean', true, 'none'],
    ['function', () => 'PRIVATE', 'none'],
    ['null', null, 'none'],
    ['undefined', undefined, 'none'],
  ];
  for (const [label, input, expected] of rows) {
    assert.equal(rectText(input), expected, label + ' -> ' + expected);
  }
  assert.doesNotMatch(rows.map(([, input]) => String(rectText(input))).join('|'), /PRIVATE/);
});

test('capture refusals keep their own status instead of collapsing to unknown', () => {
  for (const status of ['document_changed', 'mapping_failed', 'capture_failed', 'target_changed']) {
    const value = JSON.parse(formatComputerDiagnostic(context, 'capture_result', { ok: false, status }));
    assert.equal(value.status, status, status + ' 必须在日志里自带名字');
    assert.equal(value.ok, 0);
  }
  assert.equal(diagnosticReason('PRIVATE'), 'unknown');
});
