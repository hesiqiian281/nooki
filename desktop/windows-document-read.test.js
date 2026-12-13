'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { readWindowsDocument } = require('./windows-document-read');
function request() { return { root: { handle: '123', processId: 13, runtimeId: [42, 123], title: '中文文档 - Notepad++' },
  identity: { processId: 13, processStarted: '133000000000000000' }, expiresAtMs: 121000 }; }
function evidence() { return { ok: true, editorHandle: '124', editorRuntimeId: [42, 124], documentId: '321',
  textSha256: 'a'.repeat(64), utf8Bytes: 6, utf16Length: 2, readOnly: true, modified: false, codePage: 65001 }; }
function fakeHost() {
  const child = new EventEmitter(), writes = [], spawns = [];
  child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
  child.stdin = new EventEmitter(); child.stdin.end = data => { writes.push(JSON.parse(data)); };
  child.kill = () => { child.killed = true; };
  return { child, writes, spawns, options: { now: () => 1000, platform: 'win32', spawnImpl: (...args) => { spawns.push(args); return child; } } };
}
test('B5b2d reader uses fixed hidden getter-only helper with six stdin fields, never shell/command/path/model output', async () => {
  const h = fakeHost(), pending = readWindowsDocument(request(), h.options);
  h.child.stdout.emit('data', JSON.stringify({ ...evidence(), text: 'private body', imagePath: 'private path' }));
  h.child.emit('close', 0); const result = await pending;
  assert.ok(result); assert.equal(result.ok, true); assert.equal(JSON.stringify(result).includes('private'), false);
  assert.deepEqual(Object.keys(h.writes[0]).sort(), ['expiresAtMs','processId','processStarted','rootHandle','rootRuntimeId','titleBase64'].sort());
  assert.equal(Buffer.from(h.writes[0].titleBase64, 'base64').toString('utf8'), request().root.title);
  const [exe, argv, options] = h.spawns[0]; assert.equal(exe, 'powershell.exe');
  assert.equal(argv.includes('-Command'), false); assert.equal(argv.includes(request().root.title), false);
  assert.equal(options.windowsHide, true); assert.equal(options.shell, false);
});
test('B5b2d native reader validates request/deadline/platform before spawning', async () => {
  for (const mode of ['platform', 'abort', 'pid', 'pid-type', 'pid-mismatch', 'start', 'handle', 'runtime', 'title', 'title-long', 'expiry', 'over-limit']) {
    const h = fakeHost(), raw = request();
    if (mode === 'platform') h.options.platform = 'linux'; if (mode === 'abort') raw.signal = AbortSignal.abort();
    if (mode === 'pid') raw.identity.processId = 0; if (mode === 'pid-type') raw.identity.processId = raw.root.processId = '13';
    if (mode === 'pid-mismatch') raw.root.processId = 14; if (mode === 'start') raw.identity.processStarted = 'x';
    if (mode === 'handle') raw.root.handle = '0'; if (mode === 'runtime') raw.root.runtimeId = [2147483648];
    if (mode === 'title') raw.root.title = 'a\n'; if (mode === 'title-long') raw.root.title = 'a'.repeat(241);
    if (mode === 'expiry') raw.expiresAtMs = 1000; if (mode === 'over-limit') raw.expiresAtMs = 601001;
    assert.equal(await readWindowsDocument(raw, h.options), null, mode); assert.equal(h.spawns.length, 0, mode);
  }
});
test('B5b2d reader rejects malformed, unsupported, truncated and writable native outcomes without exposing output', async () => {
  for (const mode of ['json', 'error', 'duplicate', 'missing', 'readonly', 'modified', 'bad-hash', 'exit']) {
    const h = fakeHost(), pending = readWindowsDocument(request(), h.options), row = evidence();
    if (mode === 'missing') delete row.editorRuntimeId; if (mode === 'readonly') row.readOnly = false;
    if (mode === 'modified') row.modified = true; if (mode === 'bad-hash') row.textSha256 = 'private';
    const output = mode === 'json' ? 'private error' : mode === 'error' ? '{"ok":false,"status":"document_unverified"}'
      : mode === 'duplicate' ? JSON.stringify(row) + '\n' + JSON.stringify(row) : JSON.stringify(row);
    h.child.stdout.emit('data', output); h.child.emit('close', mode === 'exit' ? 1 : 0);
    assert.equal(await pending, null, mode);
  }
});
test('B5b2d late native result after original expiry is refused', async () => {
  const h = fakeHost(); let clock = 1000; h.options.now = () => clock;
  const pending = readWindowsDocument(request(), h.options); clock = 121000;
  h.child.stdout.emit('data', JSON.stringify(evidence())); h.child.emit('close', 0);
  assert.equal(await pending, null);
});
test('B5b2d abort/output cap/stdin/process failures kill only helper; late success cannot resurrect evidence', async () => {
  for (const mode of ['abort', 'output', 'stdin', 'process']) {
    const h = fakeHost(), controller = new AbortController(); const pending = readWindowsDocument({ ...request(), signal: controller.signal }, h.options);
    if (mode === 'abort') controller.abort(); if (mode === 'output') h.child.stdout.emit('data', 'x'.repeat(16385));
    if (mode === 'stdin') h.child.stdin.emit('error', Error('private')); if (mode === 'process') h.child.emit('error', Error('private'));
    assert.equal(await pending, null, mode); assert.equal(h.child.killed, true, mode);
    h.child.stdout.emit('data', JSON.stringify(evidence())); h.child.emit('close', 0);
  }
});
test('B5b2d helper hard deadline and thrown spawn/kill are contained without retry', async () => {
  const h = fakeHost(), pending = readWindowsDocument({ ...request(), expiresAtMs: 1002 }, h.options);
  assert.equal(await pending, null); assert.equal(h.child.killed, true); assert.equal(h.spawns.length, 1);
  assert.equal(await readWindowsDocument(request(), { ...h.options, spawnImpl: () => { throw Error('private'); } }), null);
  const j = fakeHost(); j.child.kill = () => { throw Error('private'); };
  const timed = readWindowsDocument({ ...request(), expiresAtMs: 1002 }, j.options); assert.equal(await timed, null);
});
test('B5b2d production native helper exposes only fixed getters and never grants injection/memory access or stdout body', () => {
  const source = fs.readFileSync(require.resolve('./windows-document-read.ps1'), 'utf8');
  for (const forbidden of [/SendInput/, /WriteProcessMemory/, /ReadProcessMemory/, /VirtualAllocEx/, /SetForegroundWindow/, /WM_SETTEXT/,
    /ShellExecute/, /CreateProcess/, /Start-Process/, /Invoke-Expression/]) assert.doesNotMatch(source, forbidden);
  assert.match(source, /message!=14 && message!=2006 && message!=2137 && message!=2140 && message!=2159 && message!=2357/);
  assert.match(source, /TextMessage\(editor,13,/); assert.match(source, /0x23,250/);
  assert.match(source, /GetForegroundWindow/); assert.match(source, /process\.StartTime/);
  assert.match(source, /Assert-DocumentRoot[\s\S]*\$first=[\s\S]*\$second=[\s\S]*Assert-DocumentRoot/);
  const main = fs.readFileSync(require.resolve('./main'), 'utf8');
  assert.match(main, /require\(['"]\.\/windows-document-read['"]\)/);
  assert.match(main, /get readWindowsDocument\(\) \{ return readWindowsDocument; \},/);
  // 「打开本地文本」那段连同 readDocument 的接线已经搬进 desktop/computer-task-apps.js，改在模块源码上验；
  // 上面一条改成验 main.js 仍然把真正的原生读取器注入给这个工厂。
  const apps = fs.readFileSync(require.resolve('./computer-task-apps'), 'utf8');
  assert.match(apps, /readDocument: args => deps\.readWindowsDocument\(args, \{ scriptPath: deps\.helperPath\('windows-document-read\.ps1'\) \}\)/);
  const build = require('../package.json').build;
  assert.ok(build.extraResources.some(row => row.from === 'desktop/windows-document-read.ps1' && row.to === row.from));
});
