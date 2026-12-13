'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { actionReviewKey, normalizeReview, createComputerActionReviews } = require('./computer-action-review');
const detail = () => ({ action: '输入文本：完整🐳正文', windowTitle: 'Fixture', controlLabel: 'Note', proposedText: '完整🐳正文', sourceLabel: '' });
test('read-only preview creates private evidence receipt without waiting for or accepting renderer ACK', async () => {
  const h = host(), receipt = await h.ledger.preview(detail(), h.scope), row = h.ledger.state();
  assert.ok(row); assert.ok(receipt); assert.equal(h.ack().ok, false); assert.equal(h.ack().ok, false);
  assert.equal(h.ledger.isCurrent({ ...receipt }, h.scope.evidenceKey), false);
  assert.equal(h.ledger.consume(receipt, h.scope.evidenceKey), true);
  assert.equal(h.ledger.state(), null); assert.equal(h.ledger.consume(receipt, h.scope.evidenceKey), false);
});
test('preview receipts expire, cancel or lose their host evidence without renderer authority', async () => {
  for (const mode of ['abort', 'deadline', 'scope', 'cancel', 'evidence']) {
    const h = host(), receipt = await h.ledger.preview(detail(), h.scope);
    if (mode === 'abort') h.controller.abort();
    if (mode === 'deadline') h.time(h.scope.expiresAtMs);
    if (mode === 'scope') h.change();
    if (mode === 'cancel') h.ledger.cancel(h.scope.sessionId);
    assert.equal(h.ledger.consume(receipt, mode === 'evidence' ? 'e'.repeat(64) : h.scope.evidenceKey), false, mode);
    assert.equal(h.ledger.state(), null, mode);
  }
});
function host() {
  let now = 1000, live = true, timer; const events = [], controller = new AbortController();
  const ledger = createComputerActionReviews({ now: () => now, publish: value => events.push(value), setTimer: fn => { timer = fn; }, clearTimer() {} });
  const scope = { sessionId: 'a'.repeat(48), requestId: 'b'.repeat(48), observationToken: 'c'.repeat(48), generation: 0,
    evidenceKey: 'd'.repeat(64), signal: controller.signal, expiresAtMs: 31000, current: () => live };
  const ack = extra => ledger.acknowledge({ sessionId: scope.sessionId, reviewRef: ledger.state()?.ref, acknowledged: true, ...extra });
  return { ledger, scope, ack, events, controller, change: () => { live = false; }, time: value => { now = value; }, expire: () => timer() };
}
test('review requires complete bounded host proposal, never accepts arbitrary extension/grant fields', () => {
  assert.ok(normalizeReview(detail()));
  for (const bad of [{ ...detail(), approved: true }, { ...detail(), proposedText: '🙂'.repeat(141) },
    { ...detail(), windowTitle: '' }, { ...detail(), action: 'x\x00' }, { ...detail(), controlLabel: 'x\u202e' }]) assert.equal(normalizeReview(bad), null);
  assert.ok(normalizeReview({ ...detail(), proposedText: null })); // Unknown is explicit, not made-up proof.
});
test('workspace ACK produces one private receipt, not an input grant; copied or replayed receipts fail', async () => {
  const h = host(), pending = h.ledger.review(detail(), h.scope), state = h.ledger.state();
  assert.deepEqual(Object.keys(state).sort(), ['action','controlLabel','evidence','expiresAtMs','proposedText','ref','sessionId','sourceLabel','windowTitle'].sort());
  assert.equal(state.evidence, 'proposed-action-only'); assert.equal(h.ack({ approved: true }).ok, false);
  assert.equal(h.ack().ok, true); const receipt = await pending;
  assert.equal(h.ledger.state(), null); assert.equal(h.ack({ reviewRef: state.ref }).ok, false);
  assert.equal(h.ledger.consume({ ...receipt }, h.scope.evidenceKey), false);
  assert.equal(h.ledger.isCurrent(receipt, h.scope.evidenceKey), true);
  assert.equal(h.ledger.consume(receipt, h.scope.evidenceKey), true);
  assert.equal(h.ledger.consume(receipt, h.scope.evidenceKey), false); assert.equal(h.events.at(-1), null);
});
test('wrong task/ref, unknown fields and unreviewed decisions never consume pending review', async () => {
  const h = host(), pending = h.ledger.review(detail(), h.scope);
  for (const extra of [{ sessionId: 'f'.repeat(48) }, { reviewRef: 'e'.repeat(48) }, { acknowledged: false }, { body: 'replace' }]) assert.equal(h.ack(extra).ok, false);
  const inherited = Object.assign(Object.create({ sessionId: h.scope.sessionId, reviewRef: h.ledger.state().ref, acknowledged: true }), { x: 1, y: 2, z: 3 });
  assert.equal(h.ledger.acknowledge(inherited).ok, false);
  assert.equal(await h.ledger.review(detail(), h.scope), null); assert.ok(h.ledger.state());
  h.controller.abort(); assert.equal(await pending, null); assert.equal(h.ledger.state(), null);
});
test('cancellation, original deadline and scope changes revoke waiting and acknowledged receipts', async () => {
  for (const operation of ['abort', 'scope', 'deadline', 'cancel', 'evidence']) {
    const h = host(), pending = h.ledger.review(detail(), h.scope); h.ack(); const receipt = await pending;
    if (operation === 'abort') h.controller.abort();
    if (operation === 'scope') h.change();
    if (operation === 'deadline') h.time(h.scope.expiresAtMs);
    if (operation === 'cancel') h.ledger.cancel(h.scope.sessionId);
    assert.equal(h.ledger.consume(receipt, operation === 'evidence' ? 'e'.repeat(64) : h.scope.evidenceKey), false, operation);
    assert.equal(h.ledger.state(), null);
  }
  const h = host(); h.scope.expiresAtMs = 1005; const pending = h.ledger.review(detail(), h.scope);
  assert.equal(h.ledger.state().expiresAtMs, 1005); h.time(1005); h.expire(); assert.equal(await pending, null);
});
test('old review cannot consume or cancel a different new task receipt', async () => {
  const h = host(), old = h.ledger.review(detail(), h.scope), ref = h.ledger.state().ref;
  h.ledger.cancel(); assert.equal(await old, null);
  const newScope = { ...h.scope, sessionId: 'e'.repeat(48), requestId: 'f'.repeat(48), generation: 1 };
  const next = h.ledger.review(detail(), newScope), value = h.ledger.state();
  assert.equal(h.ledger.acknowledge({ sessionId: h.scope.sessionId, reviewRef: ref, acknowledged: true }).ok, false);
  h.ledger.cancel(h.scope.sessionId); assert.ok(h.ledger.state());
  h.ledger.acknowledge({ sessionId: newScope.sessionId, reviewRef: value.ref, acknowledged: true });
  assert.equal(h.ledger.consume(await next, newScope.evidenceKey), true);
});
test('private evidence changes with action, body, bound window geometry, target and transfer evidence', () => {
  const binding = { sourceId: 'window:1:0', title: 'Fixture', processId: 1, dpi: 96, clientRect: { x: 1 } };
  const key = actionReviewKey('action', binding, { label: 'Note' }, null);
  for (const [action, b, target] of [['other', binding, { label: 'Note' }], ['action', { ...binding, dpi: 144 }, { label: 'Note' }],
    ['action', binding, { label: 'Send' }]]) assert.notEqual(actionReviewKey(action, b, target, null), key);
  const transfer = { source: { ref: 'a' }, destination: { ref: 'b' }, receipt: { binding, capturedAtMs: 1000 } };
  const transferKey = actionReviewKey('action', binding, { label: 'Note' }, transfer);
  assert.notEqual(transferKey, key); transfer.receipt.capturedAtMs++;
  assert.notEqual(actionReviewKey('action', binding, { label: 'Note' }, transfer), transferKey);
});
test('submit evidence binding is additive: without it the C3b1 key is byte-identical, with it the key moves', () => {
  const binding = { sourceId: 'window:1:0', title: 'Fixture', processId: 1, dpi: 96, clientRect: { x: 1 } };
  const target = { label: 'Note' };
  const base = actionReviewKey('action', binding, target, null);
  // Every pre-C3b2 caller passes four arguments and must keep its exact key.
  assert.equal(actionReviewKey('action', binding, target, null, null), base);
  assert.equal(actionReviewKey('action', binding, target, null, undefined), base);
  assert.equal(actionReviewKey('action', binding, target), base);
  const one = actionReviewKey('action', binding, target, null, { version: 1, digest: 'a'.repeat(64) });
  const two = actionReviewKey('action', binding, target, null, { version: 1, digest: 'b'.repeat(64) });
  assert.notEqual(one, base); assert.notEqual(two, base); assert.notEqual(one, two);
  // A readable -> unreadable change is just a different digest, so it revokes.
  assert.notEqual(actionReviewKey('action', binding, target, null, { version: 1, digest: 'c'.repeat(64) }), one);
});
