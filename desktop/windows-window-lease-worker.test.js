'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { PassThrough } = require('node:stream');
const { createWindowLeaseReader } = require('./windows-window-lease');
const { sliceBetween } = require('../scripts/test-slice.cjs');

const SCRIPT = path.join(__dirname, 'windows-window-lease.ps1');
const ROOT = '68000';
const PID = 17908;
const rect = { x: 517, y: 253, width: 1476, height: 973 };
function leaseRow(overrides = {}) {
  return { handle: ROOT, processId: PID, titleBase64: Buffer.from('微信', 'utf8').toString('base64'),
    className: 'mmui::MainWindow', runtimeId: [42, 7], dpi: 144, visible: true, enabled: true, foreground: true,
    windowRect: { ...rect }, clientRect: { ...rect }, ...overrides };
}
function leaseValue(overrides = {}) {
  return { ok: true, root: leaseRow(), target: leaseRow(), ownerChain: [], labelsBase64: [], password: false, truncated: false, ...overrides };
}
function fakeChild(args) {
  const stdout = new PassThrough();
  const handlers = new Map();
  const writes = [];
  const child = {
    args, stdout, writes, killed: false, stdinEnded: false,
    stdin: { write: chunk => { writes.push(JSON.parse(String(chunk).trim())); return true; },
      end: chunk => { if (chunk !== undefined) writes.push(JSON.parse(String(chunk).trim())); child.stdinEnded = true; }, on: () => {} },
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
  const reader = createWindowLeaseReader({ spawnFn, ...options });
  return { children, reader };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('the lease helper keeps a resident server loop that re-reads ownership per request', () => {
  const source = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(source, /^\s*param\(\[switch\]\$Server\)/,
    'the switch must be the first statement so the helper can start without a payload');
  assert.match(source, /function Invoke-LeaseRequest\(\[string\]\$text\)/);
  assert.match(source, /if \(\$Server\) \{[\s\S]*\[Console\]::In\.ReadLine\(\)/);
  assert.match(source, /\$result = Invoke-LeaseRequest \(\$inner \| ConvertTo-Json -Compress\)/);
  // The loop only forwards; every request still re-proves ownership, lock state and popup labels.
  const body = sliceBetween(source, 'function Invoke-LeaseRequest', 'if ($Server) {');
  for (const guard of ["throw 'locked'", "throw 'foreign_foreground'", "throw 'target_closed'", 'ScanPasswordStyles', 'throw \'unsupported_popup\'']) {
    assert.ok(body.includes(guard), 'the per-request guard survives residency: ' + guard);
  }
  assert.ok(!body.includes('ReadToEnd'), 'the function never touches stdin itself');
  assert.match(source.trimEnd(), /Invoke-LeaseRequest \(\[Console\]::In\.ReadToEnd\(\)\) \| ConvertTo-Json/,
    'the one-shot path keeps its single-JSON contract');
});

test('two sequential reads share one helper process and send the full payload', async () => {
  const { children, reader } = harness();
  const first = reader.read(ROOT, PID, { targetHandle: '68002' });
  assert.equal(children.length, 1);
  assert.ok(children[0].args.includes('-Server'));
  children[0].respond({ id: 1, result: leaseValue() });
  assert.equal((await first).ok, true);
  const second = reader.read(ROOT, PID);
  assert.equal(children.length, 1, 'the helper is reused across steps');
  assert.deepEqual(children[0].writes[1], { id: 2, rootHandle: ROOT, processId: PID, targetHandle: '' });
  children[0].respond({ id: 2, result: leaseValue() });
  assert.equal((await second).ok, true);
});

test('concurrent reads are matched to their own request id', async () => {
  const { children, reader } = harness();
  const first = reader.read(ROOT, PID, { targetHandle: '68002' });
  const second = reader.read('69000', PID + 1);
  assert.equal(children.length, 1);
  children[0].respond({ id: 2, result: leaseValue({ root: leaseRow({ handle: '69000', processId: PID + 1 }) }) });
  children[0].respond({ id: 1, result: leaseValue() });
  assert.equal((await first).root.handle, ROOT);
  assert.equal((await second).root.handle, '69000');
});

test('a dead helper falls back to exactly one fresh process', async () => {
  const { children, reader } = harness();
  const pending = reader.read(ROOT, PID);
  children[0].close(1);
  await tick();
  assert.equal(children.length, 2);
  assert.ok(children[1].args.includes('-File'));
  assert.ok(!children[1].args.includes('-Server'));
  assert.deepEqual(children[1].writes[0], { rootHandle: ROOT, processId: PID, targetHandle: '' });
  children[1].respond(leaseValue());
  children[1].close(0);
  assert.equal((await pending).ok, true);
});

test('a malformed helper line is dropped and retried once', async () => {
  const { children, reader } = harness();
  const pending = reader.read(ROOT, PID);
  children[0].stdout.write('not json\n');
  await tick();
  assert.equal(children.length, 2);
  assert.ok(children[0].killed, 'the untrusted helper is killed');
  children[1].respond(leaseValue());
  children[1].close(0);
  assert.equal((await pending).ok, true);
});

test('a helper that misses its deadline fails closed without a second spawn', async () => {
  const { children, reader } = harness({ timeoutMs: 1000 });
  const pending = reader.read(ROOT, PID);
  const started = Date.now();
  const value = await pending;
  assert.equal(value.ok, false);
  assert.equal(value.status, 'lease_unavailable');
  assert.ok(Date.now() - started >= 900, 'the deadline is honoured before failing closed');
  assert.equal(children.length, 1);
  assert.ok(children[0].killed);
  assert.equal(reader.status(), null, 'a late helper is never trusted again');
});

test('resident mode can be switched off entirely', async () => {
  const { children, reader } = harness({ enabled: false });
  const pending = reader.read(ROOT, PID);
  assert.equal(children.length, 1);
  assert.ok(!children[0].args.includes('-Server'));
  children[0].respond(leaseValue());
  children[0].close(0);
  assert.equal((await pending).ok, true);
});

test('a retired helper is replaced on the next read', async () => {
  const { children, reader } = harness({ maxRequests: 1 });
  const first = reader.read(ROOT, PID);
  children[0].respond({ id: 1, result: leaseValue() });
  assert.equal((await first).ok, true);
  assert.equal(reader.status(), null, 'the helper is retired after its request budget');
  const second = reader.read(ROOT, PID);
  assert.equal(children.length, 2);
  assert.ok(children[1].args.includes('-Server'));
  children[1].respond({ id: 2, result: leaseValue() });
  assert.equal((await second).ok, true);
});

test('an invalid handle never starts any process', async () => {
  const { children, reader } = harness();
  assert.equal((await reader.read('not-a-handle', PID)).status, 'lease_unavailable');
  assert.equal((await reader.read(ROOT, 0)).status, 'lease_unavailable');
  assert.equal((await reader.read(ROOT, PID, { targetHandle: 'x' })).status, 'lease_unavailable');
  assert.equal(children.length, 0);
});
