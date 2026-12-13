'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  executeDesktopToolRequest,
  normalizeDesktopToolRequest,
  publicReadOnlySnapshot,
} = require('./tool-dispatcher');

function makeRequest(toolName, args = {}) {
  return {
    request_id: 'a'.repeat(48),
    run_id: 'run-1',
    step_id: 'step_1',
    tool_name: toolName,
    arguments: args,
  };
}

test('C3a normalized ask tool admits only finite non-secret information, no model approval/path/answer', () => {
  const value = makeRequest('computer_ask_user', { question: '选哪部分？', choices: ['标题', '正文'] });
  assert.ok(normalizeDesktopToolRequest(value));
  for (const extra of [{ approved: true }, { path: 'C:\\x.exe' }, { answer: 'secret' }]) assert.equal(normalizeDesktopToolRequest({ ...value, arguments: { ...value.arguments, ...extra } }), null);
  assert.equal(normalizeDesktopToolRequest({ ...value, arguments: { question: '输入验证码', choices: ['一', '二'] } }), null);
});

test('B5a switch accepts only opaque app ref plus external generation, never path or approval', () => {
  const valid = { ...makeRequest('computer_switch_app', { app_ref: 'f'.repeat(48) }), generation: 1 };
  assert.equal(normalizeDesktopToolRequest(valid).toolName, 'computer_switch_app');
  for (const args of [{}, { app_ref: 'editor' }, { app_ref: 'f'.repeat(48), approved: true }, { app_ref: 'f'.repeat(48), path: 'C:\\x.exe' }]) {
    assert.equal(normalizeDesktopToolRequest({ ...valid, arguments: args }), null);
  }
});

test('B5b1 text flow rejects forged consent, coordinates, oversized text and missing source', () => {
  const args = { source_app_ref: 'b'.repeat(48), ref: 1, text: 'text' };
  const request = { ...makeRequest('computer_transfer_text', args), generation: 1 };
  assert.equal(normalizeDesktopToolRequest(request).toolName, 'computer_transfer_text');
  for (const value of [{ ref: 1, text: 'text' }, { ...args, approved: true }, { ...args, x: 1 }, { ...args, ref: 0 },
    { ...args, text: 'x'.repeat(281) }, { ...args, text: '\0' }, { ...args, source_app_ref: 'Editor' }]) {
    assert.equal(normalizeDesktopToolRequest({ ...request, arguments: value }), null);
  }
});

test('dispatcher accepts only declared desktop tools with exact argument shapes', () => {
  const listRequest = normalizeDesktopToolRequest(makeRequest('list_windows', { display_id: 'display-1' }));
  const inspectRequest = normalizeDesktopToolRequest(makeRequest('inspect_ui', {
    target_token: 'b'.repeat(48),
  }));
  assert.equal(listRequest.toolName, 'list_windows');
  assert.equal(inspectRequest.toolName, 'inspect_ui');
  assert.equal(normalizeDesktopToolRequest(makeRequest('click', { x: 10, y: 20 })), null);
  assert.equal(normalizeDesktopToolRequest(makeRequest('list_windows', {
    display_id: 'display-1', includeHidden: true,
  })), null);
  assert.equal(normalizeDesktopToolRequest(makeRequest('inspect_ui', { target_token: 'short' })), null);
});

test('observation tools take no arguments and generation metadata cannot be supplied as tool arguments', () => {
  for (const name of ['computer_wait', 'computer_screenshot']) {
    assert.equal(normalizeDesktopToolRequest({ ...makeRequest(name), generation: 2 }).generation, 2);
    assert.equal(normalizeDesktopToolRequest(makeRequest(name, { seconds: 30 })), null);
    assert.equal(normalizeDesktopToolRequest({ ...makeRequest(name), generation: -1 }), null);
  }
});

test('single-step action schemas require opaque snapshots, bounded refs, and safe text', () => {
  const snapshotToken = 'c'.repeat(48);
  assert.equal(normalizeDesktopToolRequest(makeRequest('invoke_element', {
    snapshot_token: snapshotToken, ref: 4,
  })).toolName, 'invoke_element');
  assert.equal(normalizeDesktopToolRequest(makeRequest('set_text', {
    snapshot_token: snapshotToken, ref: 4, text: 'hello',
  })).toolName, 'set_text');
  for (const args of [
    { snapshot_token: 'short', ref: 1 },
    { snapshot_token: snapshotToken, ref: 0 },
    { snapshot_token: snapshotToken, ref: 251 },
    { snapshot_token: snapshotToken, ref: 1, extra: true },
  ]) assert.equal(normalizeDesktopToolRequest(makeRequest('invoke_element', args)), null);
  for (const text of ['', '  ', 'x'.repeat(281), '🙂'.repeat(141), 'safe\u0001unsafe']) {
    assert.equal(normalizeDesktopToolRequest(makeRequest('set_text', {
      snapshot_token: snapshotToken, ref: 1, text,
    })), null);
  }
  assert.equal(normalizeDesktopToolRequest(makeRequest('set_text', {
    snapshot_token: snapshotToken, ref: 1, text: 'valid\nmultiline',
  })).toolName, 'set_text');
});

test('computer-assist tool schemas are atomic, normalized, allowlisted, and bounded', () => {
  const valid = [
    ['computer_inspect_ui', {}],
    ['computer_invoke_element', { ref: 2 }],
    ['computer_set_text', { ref: 2, text: 'replace this field' }],
    ['computer_click', { x: 500, y: 400 }],
    ['computer_click', { x: 500, y: 400, target_text: '文件传输助手' }],
    ['computer_click', { target_text: '文件传输助手' }],
    ['computer_double_click', { x: 500, y: 400 }],
    ['computer_scroll', { x: 500, y: 400, direction: 'down', notches: 3 }],
    ['computer_drag', { start_x: 100, start_y: 100, end_x: 200, end_y: 200, duration_ms: 500 }],
    ['computer_type_text', { x: 500, y: 400, text: 'hello' }],
    ['computer_type_text', { x: 500, y: 400, text: 'hello', target_role: 'search' }],
    ['computer_type_text', { x: 500, y: 400, text: 'hello', target_role: 'any' }],
    ['computer_hotkey', { combo: 'ALT+LEFT' }],
    ['computer_hotkey', { combo: 'ENTER' }],
  ];
  for (const [name, args] of valid) assert.equal(normalizeDesktopToolRequest(makeRequest(name, args))?.toolName, name);
  const invalid = [
    ['computer_click', { x: -1, y: 10 }],
    ['computer_click', { x: 1001, y: 10 }],
    ['computer_scroll', { x: 10, y: 10, direction: 'left', notches: 1 }],
    ['computer_scroll', { x: 10, y: 10, direction: 'up', notches: 6 }],
    ['computer_drag', { start_x: 10, start_y: 10, end_x: 20, end_y: 20, duration_ms: 99 }],
    ['computer_drag', { start_x: 10, start_y: 10, end_x: 20, end_y: 20, duration_ms: 1501 }],
    ['computer_type_text', { x: 10, y: 10, text: 'x'.repeat(281) }],
    ['computer_type_text', { x: 10, y: 10, text: 'x', target_role: 'clipboard' }],
    ['computer_click', { x: 10, y: 10, target_text: '   ' }],
    ['computer_click', { x: 10, y: 10, target_text: 'x'.repeat(81) }],
    ['computer_click', { x: 10, y: 10, target_text: 'ok', extra: 1 }],
    ['computer_type_text', { x: 10, y: 10, text: 'x', target_role: 'search', extra: 1 }],
    ['computer_hotkey', { combo: 'WIN+R' }],
    ['computer_hotkey', { combo: 'CTRL+ALT+DELETE' }],
    ['computer_click', { x: 10, y: 10, risk: 'safe' }],
    // 一条瞄准都不给：schema 的 required 是空的，但主机不接受空瞄准。
    ['computer_click', {}],
    // type_text 也一样：只给 text 会被拒，必须再给 ref 或坐标。
    ['computer_type_text', { text: 'hello' }],
  ];
  for (const [name, args] of invalid) assert.equal(normalizeDesktopToolRequest(makeRequest(name, args)), null);
});

test('dispatcher returns structured errors without exposing unexpected exceptions', async () => {
  const parsed = makeRequest('list_windows', { display_id: 'display-1' });
  const failed = await executeDesktopToolRequest(parsed, {
    list_windows: async () => { throw new Error('secret detail'); },
  });
  assert.equal(failed.result.status, 'failed');
  assert.equal(JSON.stringify(failed.result).includes('secret detail'), false);
  const unavailable = await executeDesktopToolRequest(parsed, {});
  assert.equal(unavailable.result.status, 'unsupported');
});

test('dispatcher bounds tool results before returning them to the Python model loop', async () => {
  const result = await executeDesktopToolRequest(makeRequest('list_windows', { display_id: 'display-1' }), {
    list_windows: async () => ({ ok: true, windows: ['x'.repeat(15_000)] }),
  });
  assert.equal(result.result.status, 'result_too_large');
});

test('public UIA summary omits runtime ids, password flags, geometry, and edit contents', () => {
  const summary = publicReadOnlySnapshot({
    window: { title: 'Secret.txt', process: 'notepad', processId: 42 },
    elements: [
      {
        ref: 1, controlType: 'ControlType.Edit', name: 'private typed text', can_set_text: true,
        isPassword: false, runtimeId: [1, 2], rect: { x: 1 },
      },
      { ref: 3, controlType: 'ControlType.Text', name: 'Visible label', can_invoke: true, runtimeId: [3], rect: { x: 2 } },
    ],
    snapshot_token: 'd'.repeat(48),
  }, 'Notepad');
  assert.deepEqual(summary.elements.map((item) => item.name), ['文本输入框', 'Visible label']);
  assert.deepEqual(summary.elements.map((item) => item.ref), [1, 3]);
  assert.equal(summary.elements[0].can_set_text, true);
  assert.equal(summary.elements[1].can_invoke, true);
  assert.equal(summary.snapshot_token, 'd'.repeat(48));
  assert.equal(JSON.stringify(summary).includes('runtimeId'), false);
  assert.equal(JSON.stringify(summary).includes('processId'), false);
  assert.equal(JSON.stringify(summary).includes('private typed text'), false);
  assert.equal(JSON.stringify(summary).includes('"rect"'), false);
});

test('B1 public UIA summary reports each element centre in the click coordinate space when the client rect is known', () => {
  const summary = publicReadOnlySnapshot({
    window: { title: 'Notepad', process: 'notepad', processId: 42 },
    elements: [
      // Centre (200, 300) screen px -> ((200-100)/800, (300-200)/400) * 1000 = (125, 250).
      { ref: 1, controlType: 'ControlType.Button', name: '保存', runtimeId: [1], rect: { x: 180, y: 280, width: 40, height: 40 } },
      // Outside controls must not be advertised as a click on the client edge.
      { ref: 2, controlType: 'ControlType.Edit', name: 'typed secret', isPassword: false, runtimeId: [2], rect: { x: 0, y: 0, width: 40, height: 40 } },
      { ref: 3, controlType: 'ControlType.Text', name: 'no rect here', runtimeId: [3] },
    ],
    snapshot_token: 'd'.repeat(48),
  }, 'Notepad', { x: 100, y: 200, width: 800, height: 400 });
  assert.deepEqual(summary.elements.map((item) => [item.norm_x, item.norm_y]),
    [[125, 251], [undefined, undefined], [undefined, undefined]]);
  assert.deepEqual(summary.window.client_rect, { x: 100, y: 200, width: 800, height: 400 });
  // Redaction is unchanged by geometry: edit contents still never leave the host.
  assert.equal(summary.elements[1].name, '文本输入框');
  assert.equal(JSON.stringify(summary).includes('typed secret'), false);
  assert.equal(JSON.stringify(summary).includes('"rect"'), false);
  // Without a client rect the fields are simply absent (interactive-only path).
  const bare = publicReadOnlySnapshot({ window: { title: 'x' },
    elements: [{ ref: 1, controlType: 'ControlType.Button', name: 'b', runtimeId: [1], rect: { x: 5, y: 5, width: 5, height: 5 } }] }, 'x');
  assert.equal('norm_x' in bare.elements[0], false);
  assert.equal('client_rect' in bare.window, false);
});

// 真机 run 54843844ae8e：模型看到唯一可写的草稿行没有 norm_x/norm_y，行里也没说为什么，
// 只能去试 ref，而主机必然拒。不能瞄准的行现在自带原因，能瞄准的行形状一个字节都没变。
test('published rows name why a ref cannot be aimed and leave aimable rows untouched', () => {
  const summary = publicReadOnlySnapshot({
    window: { title: 'Notepad' },
    elements: [
      { ref: 1, controlType: 'ControlType.Edit', name: 'input', enabled: true, rect: { x: 200, y: 300, width: 40, height: 40 } },
      { ref: 2, controlType: 'ControlType.Edit', name: 'zero area', enabled: true, rect: { x: 200, y: 300, width: 0, height: 40 } },
      { ref: 3, controlType: 'ControlType.Button', name: 'disabled', enabled: false, rect: { x: 200, y: 300, width: 40, height: 40 } },
      { ref: 4, controlType: 'ControlType.Text', name: 'no rect', enabled: true },
    ],
  }, 'Notepad', { x: 100, y: 200, width: 800, height: 400 });
  const [aimable, zeroArea, disabled, noRect] = summary.elements;
  // 能瞄准的那一行保持既有形状：多一个键都会让模型以为瞄准语义变了。
  assert.deepEqual([aimable.norm_x, aimable.norm_y], [150, 301]);
  assert.equal('ref_aimable' in aimable, false);
  assert.equal('ref_blocked_reason' in aimable, false);
  // 几何算不出点：主机那边一定会回 element_ref_geom_unavailable。
  for (const row of [zeroArea, noRect]) {
    assert.equal(row.ref_aimable, false);
    assert.equal(row.ref_blocked_reason, 'no_geometry');
    assert.equal('norm_x' in row, false);
    assert.equal('norm_y' in row, false);
  }
  // 控件本身不可写：主机回 element_ref_disabled，换坐标也没用。
  assert.equal(disabled.ref_aimable, false);
  assert.equal(disabled.ref_blocked_reason, 'disabled');
  // 矩形仍然不出主机；新字段只说明「能不能瞄准」，不带几何。
  assert.equal(JSON.stringify(summary).includes('"rect"'), false);
});

test('conditional wait and zoom normalize with validated arguments (and still fail closed)', () => {
  // These two tools were advertised by the engine but missing from DESKTOP_TOOL_NAMES, so
  // every request was dropped before reaching its handler (2026-10-13). Keep them wired.
  assert.ok(normalizeDesktopToolRequest(makeRequest('computer_wait_for', { condition: 'target_ready', timeout_seconds: 10 })));
  assert.ok(normalizeDesktopToolRequest(makeRequest('computer_wait_for', { condition: 'target_foreground', timeout_seconds: 1 })));
  assert.ok(normalizeDesktopToolRequest(makeRequest('computer_zoom', { x: 0, y: 0, w: 500, h: 500 })));
  assert.ok(normalizeDesktopToolRequest(makeRequest('computer_zoom', { x: 500, y: 500, w: 500, h: 500 })));
  // Unknown conditions, out-of-range timeouts and degenerate/oversized regions stay rejected.
  assert.equal(normalizeDesktopToolRequest(makeRequest('computer_wait_for', { condition: 'whenever', timeout_seconds: 10 })), null);
  assert.equal(normalizeDesktopToolRequest(makeRequest('computer_wait_for', { condition: 'target_ready', timeout_seconds: 0 })), null);
  assert.equal(normalizeDesktopToolRequest(makeRequest('computer_wait_for', { condition: 'target_ready', timeout_seconds: 61 })), null);
  assert.equal(normalizeDesktopToolRequest(makeRequest('computer_wait_for', { condition: 'target_ready' })), null);
  assert.equal(normalizeDesktopToolRequest(makeRequest('computer_zoom', { x: 0, y: 0, w: 49, h: 500 })), null);
  assert.equal(normalizeDesktopToolRequest(makeRequest('computer_zoom', { x: 600, y: 0, w: 500, h: 500 })), null);
  assert.equal(normalizeDesktopToolRequest(makeRequest('computer_zoom', { x: 0, y: 0, w: 500 })), null);
  assert.equal(normalizeDesktopToolRequest(makeRequest('computer_zoom', { x: -1, y: 0, w: 500, h: 500 })), null);
});


// The public list used to stop at 40 rows with no notice, so a window with more controls hid
// the input box the model needed and it guessed from a redacted Edit instead (real machine
// run 377589a5c1d8). Writable Edits past the cap are now appended, and the truncation is
// declared at the top level next to ok/window/elements.
function listRows(count) {
  return Array.from({ length: count }, (unused, index) => ({
    ref: index + 1, controlType: 'ControlType.ListItem', name: '会话 ' + (index + 1),
    enabled: true, runtimeId: [index + 1],
  }));
}

test('C29a a writable Edit past the row cap is appended with its real ref and the truncation is declared', () => {
  const elements = listRows(40);
  elements.push({ ref: 41, controlType: 'ControlType.Edit', name: 'private draft', enabled: true, can_set_text: true, runtimeId: [41] });
  const summary = publicReadOnlySnapshot({ window: { title: '微信' }, elements }, '微信');
  assert.equal(summary.elements_total, 41);
  // All 41 rows are printed, so nothing is hidden: the flag means printed < total and
  // must not claim a truncation that did not happen.
  assert.equal(summary.elements_truncated, false);
  assert.equal(summary.elements.length, 41);

  // One control beyond the appended Edit and the list really is short.
  const longer = listRows(40);
  longer.push({ ref: 41, controlType: 'ControlType.Edit', name: 'draft', enabled: true });
  longer.push({ ref: 42, controlType: 'ControlType.Button', name: '发送', enabled: true });
  const partial = publicReadOnlySnapshot({ window: { title: '微信' }, elements: longer }, '微信');
  assert.equal(partial.elements_total, 42);
  assert.equal(partial.elements_truncated, true);
  assert.equal(partial.elements.length, 41);
  assert.deepEqual(summary.elements.slice(0, 40).map((item) => item.ref),
    Array.from({ length: 40 }, (unused, index) => index + 1));
  const last = summary.elements[40];
  assert.equal(last.ref, 41);
  assert.equal(last.control_type, 'ControlType.Edit');
  assert.equal(last.name, '文本输入框');
  assert.equal(last.enabled, true);
  assert.equal(JSON.stringify(summary).includes('private draft'), false);
});

test('C29b a short element list is unchanged and declares nothing truncated', () => {
  const elements = [
    { ref: 1, controlType: 'ControlType.Edit', name: 'typed draft', enabled: true, can_set_text: true },
    { ref: 2, controlType: 'ControlType.Button', name: '发送', enabled: true, can_invoke: true },
    { ref: 3, controlType: 'ControlType.Edit', name: 'disabled draft', enabled: false },
    { ref: 4, controlType: 'ControlType.Text', name: 'Visible label', enabled: true },
    { ref: 5, controlType: 'ControlType.ListItem', name: '会话 1', enabled: true },
  ];
  const summary = publicReadOnlySnapshot({ window: { title: '微信' }, elements }, '微信');
  assert.equal(summary.elements_total, 5);
  assert.equal(summary.elements_truncated, false);
  assert.deepEqual(summary.elements.map((item) => item.ref), [1, 2, 3, 4, 5]);
  // Rows inside the cap keep their old order and fields: a disabled Edit is still listed
  // there, and only the overflow is filtered to writable Edits.
  assert.deepEqual(summary.elements.map((item) => item.name),
    ['文本输入框', '发送', '文本输入框', 'Visible label', '会话 1']);
  assert.equal('elements_total' in summary.window, false);
  assert.equal('elements_truncated' in summary.window, false);
});

test('C29c only enabled Edits past the cap are appended, and at most ten of them', () => {
  const elements = listRows(40);
  elements.push({ ref: 41, controlType: 'ControlType.Button', name: '发送', enabled: true });
  elements.push({ ref: 42, controlType: 'ControlType.Edit', name: 'disabled draft', enabled: false });
  elements.push({ ref: 43, controlType: 'ControlType.Edit', name: 'first draft', enabled: true });
  const summary = publicReadOnlySnapshot({ window: { title: '微信' }, elements }, '微信');
  assert.equal(summary.elements_total, 43);
  assert.equal(summary.elements_truncated, true);
  assert.deepEqual(summary.elements.slice(40).map((item) => item.ref), [43]);

  const spill = listRows(40);
  for (let index = 0; index < 14; index += 1) {
    spill.push({ ref: 41 + index, controlType: 'ControlType.Edit', name: 'draft ' + index, enabled: true });
  }
  const capped = publicReadOnlySnapshot({ window: { title: '微信' }, elements: spill }, '微信');
  assert.equal(capped.elements.length, 50);
  assert.deepEqual(capped.elements.slice(40).map((item) => item.ref),
    [41, 42, 43, 44, 45, 46, 47, 48, 49, 50]);
  assert.equal(capped.elements_total, 54);
  assert.equal(capped.elements_truncated, true);
});
