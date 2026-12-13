'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { PassThrough } = require('node:stream');
const { createWindowAppIdentityReader } = require('./windows-app-identity');
const { sliceBetween } = require('../scripts/test-slice.cjs');

const SCRIPT = path.join(__dirname, 'windows-app-identity.ps1');
const SOURCE_ID = 'window:68000:0';
const IMAGE = 'C:\\Program Files\\Weixin\\Weixin.exe';
function identityValue(overrides = {}) {
  return { ok: true, processId: 17908, processStarted: '133123456789012345',
    imagePathBase64: Buffer.from(IMAGE, 'utf8').toString('base64'), imageSha256: 'a'.repeat(64), ...overrides };
}
function fakeChild(args) {
  const stdout = new PassThrough();
  const handlers = new Map();
  const writes = [];
  const child = {
    args, stdout, writes, killed: false, stdinEnded: false,
    stdin: { write: chunk => { writes.push(JSON.parse(String(chunk).trim())); return true; },
      end: () => { child.stdinEnded = true; }, on: () => {} },
    on: (event, callback) => { if (!handlers.has(event)) handlers.set(event, []); handlers.get(event).push(callback); },
    kill: () => { child.killed = true; },
    respond: value => stdout.write(JSON.stringify(value) + '\n'),
    close: code => { for (const callback of handlers.get('close') || []) callback(code); },
  };
  return child;
}
function harness(options = {}) {
  const children = [];
  const spawnFn = (file, args) => {
    assert.equal(file, 'powershell.exe');
    const child = fakeChild(args);
    children.push(child);
    return child;
  };
  const reader = createWindowAppIdentityReader({ spawnFn, ...options });
  return { children, reader };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('the identity helper keeps a resident server loop that re-reads identity per request', () => {
  const source = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(source, /param\(\[string\]\$WindowHandle, \[switch\]\$Server\)/,
    'the handle must be optional so the server can start without one');
  assert.doesNotMatch(source, /Mandatory=\$true/);
  assert.match(source, /function Get-WhaleAppIdentity\(\[string\]\$handleText\)/);
  assert.match(source, /if \(\$Server\) \{[\s\S]*\[Console\]::In\.ReadLine\(\)/);
  assert.match(source, /\$result = Get-WhaleAppIdentity \(\[string\]\$req\.windowHandle\)/);
  // Every request still re-reads the process and re-hashes the executable; the loop only
  // forwards it, so the resident process cannot cache a stale identity.
  const body = sliceBetween(source, 'function Get-WhaleAppIdentity', '# Resident server mode');
  assert.ok(body.includes('imageSha256=$hash'), 'the helper re-hashes the executable per request');
  assert.ok(body.indexOf('throw \'image_changed\'') > 0, 'the helper still rejects an exe that changed mid-read');
  // One-shot path is preserved verbatim for callers without -Server.
  assert.match(source.trimEnd(), /Write-IdentityResult \(Get-WhaleAppIdentity \$WindowHandle\)$/);
});

test('consecutive reads are served by one resident process', async () => {
  const { children, reader } = harness();
  const first = reader.read(SOURCE_ID);
  assert.equal(children.length, 1, 'the first read starts the helper');
  assert.deepEqual(children[0].args.slice(-1), ['-Server']);
  assert.deepEqual(children[0].writes, [{ id: 1, windowHandle: '68000' }]);
  children[0].respond({ id: 1, result: identityValue() });
  const firstValue = await first;
  assert.equal(firstValue.processId, 17908);
  assert.equal(firstValue.imagePath, IMAGE);

  const second = reader.read(SOURCE_ID);
  assert.equal(children.length, 1, 'the second read reuses the same helper process');
  assert.deepEqual(children[0].writes.at(-1), { id: 2, windowHandle: '68000' });
  children[0].respond({ id: 2, result: identityValue({ processId: 17909 }) });
  assert.equal((await second).processId, 17909);
  reader.stop();
});

test('concurrent reads are matched to their own request ids', async () => {
  const { children, reader } = harness();
  const slow = reader.read(SOURCE_ID);
  const fast = reader.read(SOURCE_ID);
  assert.deepEqual(children[0].writes.map(row => row.id), [1, 2]);
  children[0].respond({ id: 2, result: identityValue({ processId: 22222 }) });
  children[0].respond({ id: 1, result: identityValue({ processId: 11111 }) });
  assert.equal((await slow).processId, 11111);
  assert.equal((await fast).processId, 22222);
  reader.stop();
});

test('a helper that dies mid-read is retried once through a fresh one-shot process', async () => {
  const { children, reader } = harness();
  const pending = reader.read(SOURCE_ID);
  children[0].close(1);
  await tick();
  assert.equal(children.length, 2, 'the retry uses a separate process');
  assert.ok(children[1].args.includes('-WindowHandle'), 'the retry is the one-shot form');
  assert.ok(!children[1].args.includes('-Server'));
  assert.equal(children[1].args[children[1].args.indexOf('-WindowHandle') + 1], '68000');
  children[1].respond(identityValue());
  await tick();
  children[1].close(0);
  assert.equal((await pending).processId, 17908);
});

test('a malformed helper line is dropped and retried once', async () => {
  const { children, reader } = harness();
  const pending = reader.read(SOURCE_ID);
  children[0].stdout.write('not json\n');
  await tick();
  assert.equal(children.length, 2);
  assert.ok(children[0].killed, 'the untrusted helper is killed');
  children[1].respond(identityValue());
  await tick();
  children[1].close(0);
  assert.equal((await pending).processId, 17908);
});

test('an aborted read resolves null and does not spawn a second process', async () => {
  const { children, reader } = harness();
  const controller = new AbortController();
  const pending = reader.read(SOURCE_ID, { signal: controller.signal });
  controller.abort();
  assert.equal(await pending, null);
  await tick();
  assert.equal(children.length, 1);
  assert.ok(children[0].killed);
});

test('a retired helper is replaced on the next read', async () => {
  const { children, reader } = harness({ maxRequests: 1 });
  const first = reader.read(SOURCE_ID);
  children[0].respond({ id: 1, result: identityValue() });
  await first;
  assert.equal(reader.status(), null, 'the helper is retired after its request budget');
  const second = reader.read(SOURCE_ID);
  assert.equal(children.length, 2);
  assert.ok(children[1].args.includes('-Server'));
  children[1].respond({ id: 2, result: identityValue() });
  assert.equal((await second).processId, 17908);
});

test('resident mode can be switched off entirely', async () => {
  const { children, reader } = harness({ enabled: false });
  const pending = reader.read(SOURCE_ID);
  assert.equal(children.length, 1);
  assert.ok(children[0].args.includes('-WindowHandle'));
  assert.ok(!children[0].args.includes('-Server'));
  children[0].respond(identityValue());
  await tick();
  children[0].close(0);
  assert.equal((await pending).processId, 17908);
});

test('an unparseable window id never starts any process', async () => {
  const { children, reader } = harness();
  assert.equal(await reader.read('not-a-window:0'), null);
  assert.equal(await reader.read('window:0:0'), null);
  assert.equal(children.length, 0);
});
