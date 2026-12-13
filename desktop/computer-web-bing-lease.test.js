'use strict';
// R3h §6-5 / §7 verification matrix: the branded short-lived DNS lease is the host-only
// authority behind the approved "Bing DIRECT address-rotation" exception. It must never
// be forgeable, replayable, extensible or survive its bound identity/clock.
const test = require('node:test'), assert = require('node:assert/strict');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { issueBingLease, readBingLease, takeBingLeaseHttp, revokeBingLease } = require('./computer-web-bing-lease');
const url = 'https://www.bing.com/', token = n => n.toString(16).padStart(48, '0');
const rows = [{ address: '8.8.8.8', family: 4 }], pin = { address: '8.8.8.8', family: 4 };

async function parent(t, target = url) {
  const scope = await createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize({
    requestId: token(1), task: '查找公开资料', url: target, search: null,
    maxSteps: 3, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000 });
  t.after(() => scope.revoke());
  assert.equal(scope.claimTransport(), true);
  const ticket = scope.issue({ id: token(2), mode: 'navigate', url: target });
  assert(ticket);
  return { scope, ticket, signal: new AbortController().signal };
}
function clock(start = 1000) {
  let mono = start, wall = Date.now();
  return { now: () => wall, monotonicNow: () => mono,
    advance: ms => { mono += ms; wall += ms; }, rewind: ms => { mono -= ms; } };
}
function issue(p, c, patch = {}) {
  return issueBingLease({ scope: p.scope, ticket: p.ticket, rows, ttl: 120, ageSeconds: 0,
    startedMonoMs: c.monotonicNow(), deadlineMs: Date.now() + 60000, signal: p.signal,
    now: c.now, monotonicNow: c.monotonicNow, ...patch });
}
function context(p, patch = {}) { return { ticket: p.ticket, url, pin, signal: p.signal, ...patch }; }

test('R3h lease issues, binds identity, and caps the window at 15s regardless of TTL', async t => {
  const p = await parent(t), c = clock(), lease = issue(p, c);
  assert.ok(lease);
  const info = readBingLease(lease, context(p));
  assert.ok(info);
  assert.equal(info.remainingMs, 15000);          // min(120s TTL window, 15s doc cap, task remainder)
  assert.equal(info.pin.address, '8.8.8.8'); assert.equal(info.pin.family, 4);
  assert.equal(info.rows.length, 1);
});

test('R3h a short upstream TTL no longer caps the window (Approve A)', async t => {
  const p = await parent(t), c = clock(), lease = issue(p, c, { ttl: 4 });
  const info = readBingLease(lease, context(p));
  assert.equal(info.remainingMs, 15000);        // window = 15s doc cap, not the 4s TTL
  assert.equal(info.dnsTtlSeconds, 4);          // TTL kept as audit evidence
  assert.equal(info.dnsAgeSeconds, 0);
});

test('R3h monotonically rewound clock invalidates the lease', async t => {
  const p = await parent(t), c = clock(), lease = issue(p, c);
  c.rewind(50);
  assert.equal(readBingLease(lease, context(p)), null);
});

test('R3h an elapsed window invalidates the lease on read', async t => {
  const p = await parent(t), c = clock(), lease = issue(p, c, { ttl: 5 });
  c.advance(5000);
  assert.ok(readBingLease(lease, context(p)));   // a 5s TTL no longer ends the window early (Approve A)
  c.advance(10000);                              // past the 15s doc cap
  assert.equal(readBingLease(lease, context(p)), null);
});

test('R3h a reached wall-clock deadline invalidates the lease', async t => {
  const p = await parent(t), c = clock(), lease = issue(p, c, { deadlineMs: Date.now() - 1 });
  assert.equal(readBingLease(lease, context(p)), null);
});

for (const [label, patch] of [
  ['a foreign ticket', { ticket: token(9) }],
  ['a different url', { url: 'https://www.bing.com/search?q=x' }],
  ['a different pin address', { pin: { address: '1.1.1.1', family: 4 } }],
  ['a different pin family', { pin: { address: '2001:4860:4860::8888', family: 6 } }],
  ['a missing pin', { pin: undefined }]
]) test('R3h lease refuses ' + label, async t => {
  const p = await parent(t), c = clock(), lease = issue(p, c);
  assert.equal(readBingLease(lease, context(p, patch)), null);
});

test('R3h an aborted signal invalidates the lease', async t => {
  const scope = await createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize({
    requestId: token(3), task: '查找公开资料', url, search: null, maxSteps: 3, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000 });
  t.after(() => scope.revoke());
  assert.equal(scope.claimTransport(), true);
  const ticket = scope.issue({ id: token(4), mode: 'navigate', url });
  const controller = new AbortController(), c = clock();
  const lease = issueBingLease({ scope, ticket, rows, ttl: 120, ageSeconds: 0, startedMonoMs: c.monotonicNow(),
    deadlineMs: Date.now() + 60000, signal: controller.signal, now: c.now, monotonicNow: c.monotonicNow });
  assert.ok(lease);
  controller.abort();
  assert.equal(readBingLease(lease, { ticket, url, pin, signal: controller.signal }), null);
});

test('R3h the HTTP use is consumed exactly once', async t => {
  const p = await parent(t), c = clock(), lease = issue(p, c);
  assert.equal(takeBingLeaseHttp(lease, context(p)), true);
  assert.equal(takeBingLeaseHttp(lease, context(p)), false);   // replay denied
  assert.equal(takeBingLeaseHttp(lease, context(p)), false);
});

test('R3h revoke destroys the lease and later reads fail', async t => {
  const p = await parent(t), c = clock(), lease = issue(p, c);
  revokeBingLease(lease);
  assert.equal(readBingLease(lease, context(p)), null);
});

test('R3h a forged or cloned object is never accepted as a lease', async t => {
  const p = await parent(t), c = clock(), lease = issue(p, c);
  for (const forged of [{}, { ...lease }, Object.freeze({}), JSON.parse(JSON.stringify({ a: 1 }))]) {
    assert.equal(readBingLease(forged, context(p)), null);
  }
  assert.ok(readBingLease(lease, context(p)));                 // the real one is untouched
});

for (const [label, patch] of [
  ['a zero TTL', { ttl: 0 }],
  ['a negative TTL', { ttl: -1 }],
  ['an out-of-range TTL', { ttl: 604801 }],
  ['a negative Age', { ageSeconds: -1 }],
  ['a fractional Age', { ageSeconds: 1.5 }],
  ['a non-finite start time', { startedMonoMs: NaN }],
  ['a start time in the future', { startedMonoMs: 999999 }]
]) test('R3h issuance refuses ' + label, async t => {
  const p = await parent(t), c = clock();
  assert.equal(issue(p, c, patch), null);
});

test('R3h issuance refuses a non-Bing host and private/mixed answer sets', async t => {
  const other = await parent(t, 'https://example.com/');
  const c = clock();
  // Ticket must name the fixed Bing host even when the scope url differs.
  assert.equal(issueBingLease({ scope: other.scope, ticket: other.ticket, rows, ttl: 120, ageSeconds: 0,
    startedMonoMs: c.monotonicNow(), deadlineMs: Date.now() + 60000, signal: other.signal,
    now: c.now, monotonicNow: c.monotonicNow }), null);
  const p = await parent(t);
  for (const bad of [[], Array.from({ length: 17 }, (_, i) => ({ address: `8.8.8.${i + 1}`, family: 4 })),
    [{ address: '10.0.0.1', family: 4 }], [{ address: '8.8.8.8', family: 6 }]]) {
    assert.equal(issueBingLease({ scope: p.scope, ticket: p.ticket, rows: bad, ttl: 120, ageSeconds: 0,
      startedMonoMs: c.monotonicNow(), deadlineMs: Date.now() + 60000, signal: p.signal,
      now: c.now, monotonicNow: c.monotonicNow }), null);
  }
});

test('R3h TTL and Age are audit evidence, not window bounds (Approve A)', async t => {
  const p = await parent(t), c = clock(), lease = issue(p, c, { ttl: 30, ageSeconds: 25 });
  const info = readBingLease(lease, context(p));
  assert.equal(info.remainingMs, 15000);         // neither ttl-age (5s) nor ttl (30s) bounds it
  assert.equal(info.dnsTtlSeconds, 30); assert.equal(info.dnsAgeSeconds, 25);
  const p2 = await parent(t), c2 = clock(), lease2 = issue(p2, c2, { ttl: 120, ageSeconds: 30 });
  assert.equal(readBingLease(lease2, context(p2)).remainingMs, 15000);
});
