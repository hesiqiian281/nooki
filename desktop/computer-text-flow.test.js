'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createComputerTextFlow } = require('./computer-text-flow');
const { createComputerWindowLease } = require('./computer-window-lease');
function host() {
  let clock = 1000;
  const refs = ['a'.repeat(48), 'b'.repeat(48)], scopes = new Map(), bindings = [];
  for (const [index, ref] of refs.entries()) {
    const id = index + 1, identity = { processId: id, processStarted: '133000000000000000', imagePath: `C:\\fixture${id}.exe`, imageSha256: String(id).repeat(64) };
    const root = { handle: String(id), processId: id, className: 'Fixture', runtimeId: [42, id], title: `Fixture ${id}`, dpi: 96,
      visible: true, enabled: true, foreground: true, windowRect: { x: 0, y: 0, width: 300, height: 300 }, clientRect: { x: 0, y: 20, width: 300, height: 280 } };
    const lease = createComputerWindowLease({ root, identity, expiresAtMs: 100000, now: () => clock });
    scopes.set(ref, { lease, identity }); bindings.push({ ...root, sourceId: `window:${id}:0`, v2Identity: identity, v2Lease: lease });
  }
  const flow = createComputerTextFlow({ scopes, expiresAtMs: 100000, now: () => clock });
  const fields = { sourceAppRef: refs[0], targetAppRef: refs[1], requestId: 'c'.repeat(48), snapshotToken: 'd'.repeat(48),
    generation: 1, ref: 1, text: 'approved text' };
  const snapshot = () => ({ ok: true, root: bindings[0].v2Lease.root, target: { ...bindings[0].v2Lease.get().current, foreground: false },
    ownerChain: [], labels: [], password: false, truncated: false });
  return { flow, scopes, bindings, refs, fields, snapshot, tick: n => { clock = n; } };
}

test('B5b1 receipt requires observed source and two live task scopes; bounded lifetime has no raw image/text', () => {
  const h = host(); assert.equal(h.flow.source(h.refs[0], h.refs[1]), null);
  assert.equal(h.flow.record(h.refs[0], h.bindings[0], 0), true);
  const receipt = h.flow.source(h.refs[0], h.refs[1]); assert.ok(receipt);
  assert.equal(h.flow.source(h.refs[0], h.refs[0]), null); assert.equal(h.flow.source(h.refs[0], 'f'.repeat(48)), null);
  assert.equal(h.flow.matches(receipt, h.snapshot(), h.scopes.get(h.refs[0]).identity), true);
  assert.doesNotMatch(JSON.stringify(receipt), /dataUrl|screenshot|approved text/);
  h.tick(61000); assert.equal(h.flow.source(h.refs[0], h.refs[1]), null);
});

test('B5b1 consent binds exact text, source/destination, request, generation, snapshot and field; never replayed or forged', () => {
  for (const key of ['text', 'sourceAppRef', 'targetAppRef', 'requestId', 'generation', 'snapshotToken', 'ref', 'none', 'forged']) {
    const h = host(); h.flow.record(h.refs[0], h.bindings[0], 0);
    const consent = h.flow.propose(h.fields); assert.ok(consent); assert.equal(h.flow.propose(h.fields), null);
    const changed = { ...h.fields };
    if (key === 'text') changed.text += '!';
    if (key.endsWith('AppRef')) changed[key] = 'f'.repeat(48);
    if (key === 'requestId' || key === 'snapshotToken') changed[key] = 'e'.repeat(48);
    if (key === 'ref' || key === 'generation') changed[key]++;
    assert.equal(h.flow.consume(key === 'forged' ? { ...consent } : consent, changed), key === 'none', key);
    assert.equal(h.flow.consume(consent, h.fields), false, 'consent may never be replayed');
  }
});

test('B5b1 source identity/geometry/DPI/runtime/password/truncation change rejects without foreground activation', () => {
  for (const mode of ['title', 'dpi', 'geometry', 'runtime', 'instance', 'password', 'truncated', 'hidden', 'disabled', 'owner']) {
    const h = host(); h.flow.record(h.refs[0], h.bindings[0], 0);
    const snapshot = h.snapshot(); let identity = h.scopes.get(h.refs[0]).identity;
    if (mode === 'title') snapshot.target.title += ' changed';
    if (mode === 'dpi') snapshot.target.dpi = 144;
    if (mode === 'geometry') snapshot.target.windowRect = { ...snapshot.target.windowRect, x: 30 };
    if (mode === 'runtime') snapshot.target.runtimeId = [42, 9];
    if (mode === 'instance') identity = { ...identity, processStarted: '134000000000000000' };
    if (mode === 'password' || mode === 'truncated') snapshot[mode] = true;
    if (mode === 'hidden') snapshot.target.visible = false;
    if (mode === 'disabled') snapshot.target.enabled = false;
    if (mode === 'owner') snapshot.ownerChain = ['9'];
    assert.equal(h.flow.matches(h.flow.source(h.refs[0], h.refs[1]), snapshot, identity), false, mode);
  }
});

test('B5b1 observation replacement, passive metadata change, expiration and cancellation revoke pending writes', () => {
  for (const mode of ['new-frame', 'metadata', 'expiry', 'cancel', 'root-dead']) {
    const h = host(); h.flow.record(h.refs[0], h.bindings[0], 0);
    const consent = h.flow.propose(h.fields);
    if (mode === 'new-frame') h.flow.record(h.refs[0], h.bindings[0], 2);
    if (mode === 'metadata') h.flow.observe(h.refs[0], { ...h.bindings[0], alive: true, title: 'changed' });
    if (mode === 'expiry') h.tick(61000);
    if (mode === 'cancel') h.flow.clear();
    if (mode === 'root-dead') h.scopes.get(h.refs[1]).lease.invalidate();
    assert.equal(h.flow.consume(consent, h.fields), false, mode);
  }
});

test('B5b1 unsafe input and single-app setup cannot manufacture text grants', () => {
  assert.equal(createComputerTextFlow({ scopes: new Map(), expiresAtMs: Date.now() + 10000 }), null);
  for (const text of ['', 'x'.repeat(281), 'unsafe\0', '😀'.repeat(141), { text: 'string' }]) {
    const h = host(); h.flow.record(h.refs[0], h.bindings[0], 0);
    assert.equal(h.flow.propose({ ...h.fields, text }), null);
  }
});
