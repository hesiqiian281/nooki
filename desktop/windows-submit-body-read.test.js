'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { readWindowsSubmitBody, normalizeSubmitBodyEvidence, PLAIN_TEXT_CLASS } = require('./windows-submit-body-read');

const HASH = 'a'.repeat(64);
const good = over => ({ ok: true, controlHandle: '12345', controlClass: 'Edit',
  textSha256: HASH, utf8Bytes: 12, utf16Length: 8, modified: false, readOnly: false, codePage: 65001, ...over });
const request = over => ({ root: { handle: '9876', processId: 42, runtimeId: [42, 7], title: 'Target' },
  identity: { processId: 42, processStarted: '133000000000000000' }, expiresAtMs: 60000, ...over });

// Deterministic child double: records the argv and the JSON payload we send, then
// reports the supplied stdout/exit code on the next turn.
function fakeHost(output = '', code = 0, { silent = false } = {}) {
  const argv = [], written = []; let killed = false;
  const listeners = { data: [], close: [], error: [] };
  const child = {
    stdout: { setEncoding() {}, on: (name, fn) => { (listeners[name] ||= []).push(fn); } },
    stdin: { on() {}, end: value => { written.push(String(value));
      if (!silent) setImmediate(() => { listeners.data.forEach(fn => fn(output)); listeners.close.forEach(fn => fn(code)); }); } },
    on: (name, fn) => { (listeners[name] ||= []).push(fn); },
    kill: () => { killed = true; },
  };
  return { argv, written, get killed() { return killed; },
    spawnImpl: (file, args) => { argv.push(file, ...args); return child; } };
}
const read = (host, over, options = {}) => readWindowsSubmitBody(request(over), { spawnImpl: host.spawnImpl, now: () => 1000, ...options });

test('asks for the packaged helper and sends only the binding, never a text body', async () => {
  const host = fakeHost(JSON.stringify(good()));
  const result = await read(host, { expiresAtMs: 9000 });
  assert.deepEqual(result, { textSha256: HASH, utf8Bytes: 12, utf16Length: 8, modified: false });
  assert.equal(host.argv[0], 'powershell.exe');
  assert.equal(host.argv.at(-1).endsWith('windows-submit-body-read.ps1'), true);
  assert.equal(host.argv.includes('Target'), false); // the title is base64, not literal
  const payload = JSON.parse(host.written[0]);
  assert.deepEqual(Object.keys(payload).sort(),
    ['expiresAtMs', 'processId', 'processStarted', 'rootHandle', 'rootRuntimeId', 'titleBase64']);
  assert.equal(payload.rootHandle, '9876'); assert.equal(payload.processId, 42);
  assert.equal(Buffer.from(payload.titleBase64, 'base64').toString('utf8'), 'Target');
});

test('the returned evidence is exactly the digest and two lengths; the control identity does not cross', async () => {
  const host = fakeHost(JSON.stringify(good({ controlHandle: '999', controlClass: 'WindowsForms10.EDIT.app.0.3c6a58b_r26_ad1' })));
  const result = await read(host, {});
  assert.deepEqual(Object.keys(result).sort(), ['modified', 'textSha256', 'utf16Length', 'utf8Bytes']);
  assert.equal(JSON.stringify(result).includes('EDIT'), false);
  assert.equal(JSON.stringify(result).includes('999'), false);
});

test('task deadlines are clipped on the wire to the native eight-second read limit', async () => {
  for (const [expiry, expected] of [[60000, 9000], [6000, 6000], [9000, 9000]]) {
    const host = fakeHost(JSON.stringify(good()));
    assert.ok(await read(host, { expiresAtMs: expiry }));
    assert.equal(JSON.parse(host.written[0]).expiresAtMs, expected);
  }
  const host = fakeHost(JSON.stringify(good())); let clock = 1000;
  const pending = read(host, { expiresAtMs: 60000 }, { now: () => clock });
  clock = 9000; // It is late for the read even though the task itself is still live.
  assert.equal(await pending, null);
});

test('invalid requests refuse before any child process is spawned', async () => {
  const cases = [
    ['non-win32', {}, { platform: 'linux' }],
    ['no root', { root: null }, {}],
    ['bad handle', { root: { handle: '0', processId: 42, runtimeId: [1], title: 'T' } }, {}],
    ['pid mismatch', { identity: { processId: 7, processStarted: '133000000000000000' } }, {}],
    ['pid not integer', { identity: { processId: 42.5, processStarted: '133000000000000000' } }, {}],
    ['missing processStarted', { identity: { processId: 42 } }, {}],
    ['bad processStarted', { identity: { processId: 42, processStarted: 'abc' } }, {}],
    ['empty runtimeId', { root: { handle: '1', processId: 42, runtimeId: [], title: 'T' } }, {}],
    ['runtimeId too long', { root: { handle: '1', processId: 42, runtimeId: new Array(17).fill(1), title: 'T' } }, {}],
    ['runtimeId not integers', { root: { handle: '1', processId: 42, runtimeId: [1, 'x'], title: 'T' } }, {}],
    ['control char in title', { root: { handle: '1', processId: 42, runtimeId: [1], title: 'a\u0001b' } }, {}],
    ['title too long', { root: { handle: '1', processId: 42, runtimeId: [1], title: 'x'.repeat(241) } }, {}],
    ['no deadline', { expiresAtMs: undefined }, {}],
    ['already expired', { expiresAtMs: 1000 }, {}],
    ['too far out', { expiresAtMs: 1000 + 600001 }, {}],
  ];
  for (const [name, over, options] of cases) {
    const host = fakeHost(JSON.stringify(good()));
    assert.equal(await read(host, over, options), null, name);
    assert.equal(host.argv.length, 0, `${name} must not spawn`);
  }
});

test('an aborted request never starts a child, and cancelling kills the running one', async () => {
  const aborted = new AbortController(); aborted.abort();
  const pre = fakeHost(JSON.stringify(good()));
  assert.equal(await readWindowsSubmitBody(request({ signal: aborted.signal }), { spawnImpl: pre.spawnImpl, now: () => 1000 }), null);
  assert.equal(pre.argv.length, 0);
  const live = fakeHost('', 0, { silent: true });
  const controller = new AbortController();
  const pending = readWindowsSubmitBody(request({ signal: controller.signal }), { spawnImpl: live.spawnImpl, now: () => 1000 });
  controller.abort();
  assert.equal(await pending, null);
  assert.equal(live.killed, true);
});

test('a refusal, a crash, a malformed or oversized answer and a late stdout all yield null', async () => {
  for (const [output, code] of [['{"ok":false,"status":"body_unverified"}', 1], ['', 1], ['not json', 0],
    ['[]', 0], ['{"ok":false,"status":"body_unverified"}', 0], ['x'.repeat(20000), 0]]) {
    const host = fakeHost(output, code);
    assert.equal(await read(host, {}), null, `${output.slice(0, 20)}/${code}`);
  }
});

test('normalisation rejects anything that is not a well-formed plain-text digest row', () => {
  assert.ok(normalizeSubmitBodyEvidence(good()));
  for (const cls of ['Edit', 'RichEdit20W', 'RichEdit50W', 'WindowsForms10.EDIT.app.0.3c6a58b_r26_ad1']) {
    assert.ok(normalizeSubmitBodyEvidence(good({ controlClass: cls })), cls);
  }
  const bad = [
    good({ ok: false }), good({ controlHandle: '0' }), good({ controlHandle: '' }),
    good({ controlClass: 'Scintilla' }), good({ controlClass: '' }), good({ controlClass: 'x'.repeat(65) }),
    good({ controlClass: 'Edit; rm -rf' }),
    good({ textSha256: 'A'.repeat(64) }), good({ textSha256: 'a'.repeat(63) }), good({ textSha256: null }),
    good({ utf8Bytes: -1 }), good({ utf8Bytes: 1024 * 1024 + 1 }), good({ utf8Bytes: 1.5 }),
    good({ utf16Length: -1 }), good({ utf16Length: 99, utf8Bytes: 12 }),
    good({ utf16Length: 8, utf8Bytes: 12, modified: 'no' }),
    good({ readOnly: true }), good({ codePage: 936 }),
    { ...good(), text: 'secret' }, { ...good(), value: 'secret' },
  ];
  for (const value of bad) assert.equal(normalizeSubmitBodyEvidence(value), null, JSON.stringify(value).slice(0, 90));
  assert.equal(normalizeSubmitBodyEvidence(null), null);
  assert.equal(normalizeSubmitBodyEvidence('x'), null);
  // A digest-only helper must accept an empty field as a legitimate zero-length body.
  assert.ok(normalizeSubmitBodyEvidence(good({ utf8Bytes: 0, utf16Length: 0 })));
  assert.equal(PLAIN_TEXT_CLASS.test('Edit'), true);
  assert.equal(PLAIN_TEXT_CLASS.test('Scintilla'), false);
});

test('the deadline bounds the whole read and an unanswered helper is dropped', async () => {
  const host = fakeHost('', 0, { silent: true });
  const pending = read(host, { expiresAtMs: 1001 }, { now: () => 1000 });
  assert.equal(await pending, null);
  assert.equal(host.killed, true);
});

// The bug this guards: the reader was wired up in main.js but referenced a helperPath
// that was declared inside another function, so every call threw ReferenceError, the
// collector swallowed it as "read-back refused", and the body row silently stayed
// unreadable. No existing test caught it because they all replace submitEvidenceReads
// with a fixture and therefore never invoke the real reader. This test loads the real
// module-scope declarations out of main.js and calls them.
test('the body reader wired into main.js is actually reachable and resolves its helper', () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  // The definition must not be nested inside a function, or its users cannot reach it.
  assert.equal(/^[ \t]+const helperPath = name =>/m.test(source), false,
    'helperPath must be declared at module scope');
  assert.equal((source.match(/const helperPath = /g) || []).length, 1, 'exactly one helperPath definition');
  const start = source.indexOf('const helperPath = name =>');
  const readsAt = source.indexOf('const submitEvidenceReads = Object.freeze({');
  const end = source.indexOf('});', source.indexOf('scriptPath: helperPath', readsAt)) + 3;
  assert.ok(start >= 0 && readsAt > start && end > readsAt, 'declarations must exist in that order');
  const seen = {};
  const sandbox = { app: { isPackaged: false }, path: { join: (...parts) => parts.join('/') },
    process: { resourcesPath: 'RES' }, __dirname: 'DESKTOP', Object,
    readWindowsSubmitBody: (request, options) => { seen.request = request; seen.options = options; return 'READER-CALLED'; } };
  vm.createContext(sandbox);
  // `const` is a lexical binding, so the declarations must be handed out explicitly.
  vm.runInContext(`${source.slice(start, end)}\n;globalThis.__probe = { submitEvidenceReads };`, sandbox);
  const reader = sandbox.__probe.submitEvidenceReads.body;
  assert.equal(typeof reader, 'function');
  const scope = { root: { handle: '1', processId: 2, runtimeId: [2, 3], title: 'T' },
    identity: { processId: 2, processStarted: '133000000000000000' }, expiresAtMs: 12345 };
  assert.equal(reader(scope, { signal: null }), 'READER-CALLED');
  assert.equal(seen.options.scriptPath, 'DESKTOP/windows-submit-body-read.ps1');
  assert.equal(seen.request.expiresAtMs, 12345);
  // Without an authorized scope there is no native call at all.
  seen.request = undefined;
  assert.equal(reader(null, { signal: null }), null);
  assert.equal(seen.request, undefined);
});
