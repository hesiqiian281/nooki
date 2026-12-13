'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const { readExpectedTextResource, normalizeDocumentEvidence, createComputerDocumentScope } = require('./computer-document-scope');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
function fileHarness(text = '\ufeff你好\r\nhello 😀\n') {
  const buffer = Buffer.from(text), controller = new AbortController(); let reads = 0, closed = 0, usedBuffer;
  const stat = () => ({ isFile: () => true, size: BigInt(buffer.length), dev: 1n, ino: 2n, mtimeNs: 3n, ctimeNs: 4n });
  const handle = { stat: async () => stat(), close: async () => { closed++; },
    read: async (out, offset, length, position) => { reads++; usedBuffer = out;
      const count = Math.min(3, length, Math.max(0, buffer.length - position));
      buffer.copy(out, offset, position, position + count); return { bytesRead: count }; } };
  const resource = { kind: 'file', path: 'D:\\fixture\\note.txt', bytes: buffer.length, sha256: hash(buffer) };
  return { buffer, controller, handle, resource, io: { open: async () => handle }, stat,
    counts: () => ({ reads, closed }), usedBuffer: () => usedBuffer };
}
function scopeHarness() {
  let clock = 1000; const controller = new AbortController(), calls = { document: 0, lease: 0 };
  const identity = { imagePath: 'D:\\fixture\\notepad++.exe', imageSha256: 'a'.repeat(64), processId: 13, processStarted: '133000000000000000' };
  const root = { handle: '123', processId: 13, className: 'Notepad++', runtimeId: [42, 123],
    title: 'D:\\fixture\\note.txt - Notepad++ - WhaleResource-' + 'a'.repeat(48),
    visible: true, enabled: true, foreground: true, dpi: 144,
    windowRect: { x: -1500, y: 100, width: 800, height: 600 }, clientRect: { x: -1490, y: 130, width: 780, height: 550 } };
  const snapshot = { ok: true, root, target: clone(root), ownerChain: [], password: false, truncated: false };
  const selected = { app: { imagePath: identity.imagePath, imageSha256: identity.imageSha256 },
    window: { id: 'window:123:0' }, identity: clone(identity), snapshot: clone(snapshot) };
  const evidence = { ok: true, editorHandle: '124', editorRuntimeId: [42, 124], documentId: '321',
    textSha256: hash('你好'), utf8Bytes: 6, utf16Length: 2, readOnly: true, modified: false, codePage: 65001 };
  const state = { current: true, verified: true, identity: clone(identity), snapshot: clone(snapshot), evidence: clone(evidence) };
  const deps = { selected, resource: { kind: 'file', path: 'D:\\fixture\\note.txt', bytes: 6, sha256: evidence.textSha256 },
    expiresAtMs: 121000, signal: controller.signal, current: () => state.current, verifyTask: async () => state.verified,
    identity: async () => clone(state.identity), readLease: async () => { calls.lease++; return clone(state.snapshot); },
    readDocument: async () => { calls.document++; return clone(state.evidence); },
    inspectText: async () => ({ textSha256: evidence.textSha256, utf8Bytes: 6, utf16Length: 2 }), now: () => clock };
  return { state, deps, evidence, controller, calls, tick: n => { clock = n; } };
}
test('B5b2d bounded text digest strips BOM only, retains Chinese/emoji/EOL, clears buffers and closes read handle', async () => {
  for (const text of ['\ufeff你好\r\nhello 😀\n', '', '\ufeff', 'a\r\nb\n']) {
    const h = fileHarness(text), result = await readExpectedTextResource(h.resource, { io: h.io });
    const plain = text.replace(/^\ufeff/, '');
    assert.deepEqual(result, { textSha256: hash(plain), utf8Bytes: Buffer.byteLength(plain), utf16Length: plain.length });
    assert.equal(h.counts().closed, 1); assert.ok(h.usedBuffer().every(n => n === 0));
    assert.equal(JSON.stringify(result).includes('hello'), false);
  }
});
test('B5b2d invalid file descriptions and prior cancellation perform zero file reads', async () => {
  for (const patch of [{ kind: 'url' }, { path: 'D:\\note.ps1' }, { bytes: 1048577 }, { bytes: -1 }, { sha256: 'x' }]) {
    const h = fileHarness(); assert.equal(await readExpectedTextResource({ ...h.resource, ...patch }, { io: h.io }), null);
    assert.deepEqual(h.counts(), { reads: 0, closed: 0 });
  }
  const h = fileHarness(); h.controller.abort();
  assert.equal(await readExpectedTextResource(h.resource, { io: h.io, signal: h.controller.signal }), null);
  assert.deepEqual(h.counts(), { reads: 0, closed: 0 });
});
test('B5b2d file hash/size/identity/encoding/control changes, read failure and mid-read cancel fail closed', async () => {
  for (const mode of ['hash', 'size', 'identity', 'encoding', 'control', 'read-error', 'abort']) {
    const h = fileHarness(mode === 'control' ? 'a\u0000b' : 'hello'); let statReads = 0;
    if (mode === 'hash') h.resource.sha256 = 'b'.repeat(64);
    if (mode === 'size') h.handle.stat = async () => ({ ...h.stat(), size: 999n });
    if (mode === 'identity') h.handle.stat = async () => ({ ...h.stat(), ino: ++statReads > 1 ? 10n : 2n });
    if (mode === 'encoding') { h.buffer[0] = 0xff; h.resource.sha256 = hash(h.buffer); }
    if (mode === 'read-error') h.handle.read = async () => { throw Error('private path'); };
    if (mode === 'abort') { const read = h.handle.read; h.handle.read = async (...args) => { const r = await read(...args); h.controller.abort(); return r; }; }
    assert.equal(await readExpectedTextResource(h.resource, { io: h.io, signal: h.controller.signal }), null, mode);
    assert.equal(h.counts().closed, 1, mode); if (h.usedBuffer()) assert.ok(h.usedBuffer().every(n => n === 0), mode);
  }
});
test('B5b2d document proof is strict, deeply frozen and idempotent; arbitrary native output fields are stripped', () => {
  const h = scopeHarness(), proof = normalizeDocumentEvidence({ ...h.evidence, text: 'private body', path: 'D:\\private.txt', approved: true });
  assert.ok(proof); assert.ok(Object.isFrozen(proof)); assert.ok(Object.isFrozen(proof.editorRuntimeId));
  assert.deepEqual(normalizeDocumentEvidence(proof), proof);
  assert.equal(JSON.stringify(proof).includes('private'), false);
  for (const patch of [{ ok: 1 }, { documentId: 321 }, { editorHandle: '-1' }, { editorRuntimeId: [] },
    { editorRuntimeId: [2147483648] }, { textSha256: 'A'.repeat(64) }, { utf8Bytes: 1048577 },
    { utf8Bytes: 1 }, { utf16Length: 0 }, { readOnly: false }, { modified: true }, { codePage: 0 }]) {
    assert.equal(normalizeDocumentEvidence({ ...h.evidence, ...patch }), null, JSON.stringify(patch));
  }
});
test('B5b2d private scope independently checks file content, process, exact root/frame and editor before allowing screenshot/wait only', async () => {
  const h = scopeHarness(), scope = await createComputerDocumentScope(h.deps); assert.ok(scope);
  assert.equal(await scope.check(), true); assert.equal(h.calls.document, 2); assert.equal(h.calls.lease, 4);
  assert.equal(scope.permitsTool('computer_screenshot'), true); assert.equal(scope.permitsTool('computer_wait'), true);
  for (const tool of ['computer_click', 'computer_scroll', 'computer_drag', 'computer_type_text', 'computer_hotkey',
    'computer_inspect', 'computer_switch_app', 'computer_transfer_text', 'file_read', 'computer_open_resource', '']) assert.equal(scope.permitsTool(tool), false, tool);
  assert.deepEqual(JSON.parse(JSON.stringify(scope)), { kind: 'text-observe' });
  scope.invalidate(); assert.equal(scope.live(), false); assert.equal(await scope.check(), false);
  assert.equal(scope.permitsTool('computer_screenshot'), false);
});
for (const mode of ['hash', 'length', 'document', 'editor', 'runtime', 'readonly', 'modified', 'encoding']) {
  test(`B5b2d rejects changed ${mode} even when window title/PID remain unchanged; scope cannot recover`, async () => {
    const h = scopeHarness(), scope = await createComputerDocumentScope(h.deps); assert.ok(scope);
    const patch = { hash: { textSha256: 'f'.repeat(64) }, length: { utf8Bytes: 5 }, document: { documentId: '322' },
      editor: { editorHandle: '125' }, runtime: { editorRuntimeId: [42, 125] }, readonly: { readOnly: false },
      modified: { modified: true }, encoding: { codePage: 0 } }[mode];
    Object.assign(h.state.evidence, patch); assert.equal(await scope.check(), false); assert.equal(scope.live(), false);
    h.state.evidence = clone(h.evidence); assert.equal(await scope.check(), false);
  });
}
for (const mode of ['pid', 'start', 'image', 'title', 'focus', 'root', 'popup', 'dpi', 'rect', 'password', 'truncated', 'enabled', 'visible']) {
  test(`B5b2d rejects ${mode} change before document buffer is read`, async () => {
    const h = scopeHarness(), scope = await createComputerDocumentScope(h.deps); assert.ok(scope);
    if (mode === 'pid') h.state.identity.processId++;
    if (mode === 'start') h.state.identity.processStarted = '134000000000000000';
    if (mode === 'image') h.state.identity.imageSha256 = 'b'.repeat(64);
    if (mode === 'title') h.state.snapshot.root.title = 'another file';
    if (mode === 'focus') h.state.snapshot.target.foreground = false;
    if (mode === 'root') h.state.snapshot.root.runtimeId = [42, 999];
    if (mode === 'popup') h.state.snapshot.ownerChain = ['123'];
    if (mode === 'dpi') h.state.snapshot.target.dpi = 192;
    if (mode === 'rect') h.state.snapshot.target.clientRect.x++;
    if (['password', 'truncated'].includes(mode)) h.state.snapshot[mode] = true;
    if (['enabled', 'visible'].includes(mode)) h.state.snapshot.target[mode] = false;
    assert.equal(await scope.check(), false); assert.equal(h.calls.document, 1); assert.equal(scope.live(), false);
  });
}
test('B5b2d cancel, released pins, changed policy/recipient and original deadline stop a previously verified scope', async () => {
  for (const mode of ['abort', 'pins', 'configuration', 'expiry']) {
    const h = scopeHarness(), scope = await createComputerDocumentScope(h.deps);
    if (mode === 'abort') h.controller.abort(); if (mode === 'pins') h.state.current = false;
    if (mode === 'configuration') h.state.verified = false; if (mode === 'expiry') h.tick(121000);
    assert.equal(await scope.check(), false, mode); assert.equal(scope.permitsTool('computer_screenshot'), false, mode);
    assert.equal(h.calls.document, 1, mode);
  }
});
test('B5b2d cancellation and foreground/config change during document check invalidate later capture', async () => {
  for (const mode of ['cancel', 'focus', 'config', 'identity']) {
    const h = scopeHarness(); h.deps.readDocument = async () => {
      if (mode === 'cancel') h.controller.abort(); if (mode === 'focus') h.state.snapshot.root.foreground = false;
      if (mode === 'config') h.state.verified = false; if (mode === 'identity') h.state.identity.processId++;
      return h.evidence;
    };
    assert.equal(await createComputerDocumentScope(h.deps), null, mode);
  }
});
test('B5b2d concurrent consumers invalidate scope instead of sharing a stale content proof', async () => {
  let finish;
  // Gate a later native read using mutable state rather than replacing captured dependencies.
  const j = scopeHarness(); let gated = false;
  j.deps.readDocument = async () => gated ? new Promise(resolve => { finish = resolve; }) : j.evidence;
  const scoped = await createComputerDocumentScope(j.deps); gated = true;
  const first = scoped.check(); while (!finish) await new Promise(resolve => setImmediate(resolve));
  assert.equal(await scoped.check(), false); finish(j.evidence);
  assert.equal(await first, false); assert.equal(scoped.live(), false);
});
test('B5b2d pinned selection/digest cannot be rebound by mutating caller objects', async () => {
  const h = scopeHarness(), expected = { textSha256: h.evidence.textSha256, utf8Bytes: 6, utf16Length: 2 };
  h.deps.inspectText = async () => expected;
  const scope = await createComputerDocumentScope(h.deps);
  h.deps.selected.snapshot.root.title = 'different'; h.deps.selected.identity.processId++;
  expected.textSha256 = 'f'.repeat(64); assert.equal(await scope.check(), true);
});
test('B5b2d malformed or inactive setup, exceptions and timeout budget fail closed without reading content', async () => {
  for (const mode of ['closed', 'aborted', 'expired', 'over-limit', 'missing-reader', 'wrong-window', 'throw-current', 'throw-file']) {
    const h = scopeHarness(); let inspected = 0; h.deps.inspectText = async () => { inspected++; if (mode === 'throw-file') throw Error('private'); return null; };
    if (mode === 'closed') h.state.current = false; if (mode === 'aborted') h.controller.abort();
    if (mode === 'expired') h.deps.expiresAtMs = 1000; if (mode === 'over-limit') h.deps.expiresAtMs = 601001;
    if (mode === 'missing-reader') h.deps.readDocument = null; if (mode === 'wrong-window') h.deps.selected.window.id = 'window:999:0';
    if (mode === 'throw-current') h.deps.current = () => { throw Error('private'); };
    assert.equal(await createComputerDocumentScope(h.deps), null, mode); assert.equal(inspected, mode === 'throw-file' ? 1 : 0, mode);
  }
});
