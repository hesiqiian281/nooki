'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fixture, deferred, success, ledger, URL } = require('../scripts/fixtures/local-task-fixture-ui-test-ports.cjs');
const { createFixtureUiHost, createFixtureUiHostForTest, projectFixtureUiView } = require('../scripts/lib/local-task-fixture-ui-host.contract');
const ROOT = path.resolve(__dirname, '..');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('C2-1 default off and unverified profile never inspect owner or create a nonce/caller', async t => {
  for (const options of [{ enabled: false }, { ownedProfileReady: false }, { enabled: 'true' }, { ownedProfileReady: 'true' }]) {
    let ownerReads = 0;
    const h = fixture(t, { options: { ...options, getWindow() { ownerReads++; throw new Error(); } } });
    const state = h.host.state({}); assert.equal(state.enabled, false); assert.equal(state.phase, 'disabled');
    assert.equal(state.documentRef, null); assert.equal(state.runId, null);
    h.host.start({}, { enabled: true }); h.host.cancel({}, {}); h.host.clear({}, {});
    assert.equal(ownerReads, 0); assert.equal(h.counts.tokens, 0); assert.equal(h.counts.factories, 0);
  }
});

test('C2-1 public default-off module graph does not load C1, scope, journal, Electron or network', () => {
  const modulePath = path.join(ROOT, 'scripts/lib/local-task-fixture-ui-host.contract.js');
  const script = `const {createFixtureUiHost}=require(${JSON.stringify(modulePath)}); const h=createFixtureUiHost();
    h.state({}); h.start({},{}); console.log(JSON.stringify(Object.keys(require.cache).filter(p=>/local-task-(?:fixture-caller|scope|audit-journal)/.test(p))));`;
  const result = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, result.stderr); assert.deepEqual(JSON.parse(result.stdout), []);
});

test('C2-1 real C1 fixed host produces only 439-byte metadata, closed audit and no retained caller/result promise', async t => {
  const h = fixture(t, { real: true });
  const ready = h.host.state(h.event); assert.equal(ready.phase, 'ready');
  assert.equal(h.host.state(h.event).documentRef, ready.documentRef); assert.equal(h.counts.factories, 0);
  const ack = h.start(); assert.equal(ack.phase, 'running'); assert.equal(h.counts.runs, 0);
  await h.host.drain(); const done = h.host.state(h.event);
  assert.equal(done.phase, 'succeeded'); assert.equal(done.byteCount, 439); assert.equal(done.reason, 'none');
  assert.equal(done.audit, 'complete'); assert.equal(done.cleanup, 'complete');
  assert.equal(h.counts.runs, 1); assert.equal(h.directories.length, 1);
  const audit = fs.readFileSync(path.join(h.directories[0], 'audit.jsonl'), 'utf8');
  assert.match(audit, /code=completed/); assert.equal(audit.includes('"event":"withheld"'), false);
  for (const forbidden of ['requestId', 'scopeRef', 'rootRef', 'sha256', 'content', 'PRIVATE', 'mtimeMs', 'evidenceDirectory']) {
    assert.equal(JSON.stringify(done).includes(forbidden), false, forbidden);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(done)) < 2048);
  assert.equal(Object.isFrozen(done), true);
  assert.deepEqual(h.host.diagnostics(), { acceptedRuns: 1, inFlight: 0, retainedRuns: 1, retainedCallers: 0, retainedPromises: 0, retainedTimers: 0, disposed: false });
});

for (const label of ['missing frame', 'same-id sender clone', 'same-url frame clone', 'iframe', 'detached frame', 'negative process',
  'fractional routing', 'loading', 'destroyed window', 'wrong URL', 'throwing URL', 'other window']) {
  test('C2-1 refuses ' + label + ' before nonce or C1 creation', t => {
    const h = fixture(t); const event = { ...h.event };
    if (label === 'missing frame') event.senderFrame = null;
    if (label === 'same-id sender clone') event.sender = { ...h.contents };
    if (label === 'same-url frame clone') event.senderFrame = { ...h.frame };
    if (label === 'iframe') h.frame.parent = {};
    if (label === 'detached frame') h.frame.detached = true;
    if (label === 'negative process') h.frame.processId = -1;
    if (label === 'fractional routing') h.frame.routingId = 1.5;
    if (label === 'loading') h.env.loading = true;
    if (label === 'destroyed window') h.env.destroyed = true;
    if (label === 'wrong URL') { h.frame.url = 'file:///other.html'; h.env.url = h.frame.url; }
    if (label === 'throwing URL') h.contents.getURL = () => { throw new Error('PRIVATE'); };
    if (label === 'other window') event.sender = { id: 999, isDestroyed: () => false };
    const result = h.host.state(event);
    assert.equal(result.phase, 'unavailable'); assert.equal(result.documentRef, null);
    assert.equal(result.reason, 'source_invalid'); assert.equal(h.counts.tokens, 0); assert.equal(h.counts.factories, 0);
  });
}

test('C2-1 foreign events cannot cancel or invalidate the current owner run', async t => {
  const wait = deferred(), h = fixture(t, { wait }); h.start(); await tick();
  const target = h.target(); const foreign = { sender: { ...h.contents }, senderFrame: h.frame };
  assert.equal(h.host.cancel(foreign, target).reason, 'source_invalid');
  assert.equal(h.host.clear(foreign, target).reason, 'source_invalid');
  assert.equal(h.counts.cancel, 0); assert.equal(h.host.state(h.event).phase, 'running');
  wait.resolve(); await h.host.drain(); assert.equal(h.host.state(h.event).phase, 'succeeded');
});

test('C2-1 samples the source frame only once, refusing a changing getter rather than mixing identities', t => {
  const h = fixture(t); let reads = 0;
  const event = { sender: h.contents, get senderFrame() { return ++reads === 1 ? { ...h.frame } : h.frame; } };
  assert.equal(h.host.state(event).reason, 'source_invalid');
  assert.equal(reads, 1); assert.equal(h.counts.factories, 0); assert.equal(h.counts.tokens, 0);
});

test('C2-1 every request is exact: refs/IDs are not permits, unknown fields and coercion are refused', async t => {
  const h = fixture(t), ref = h.host.state(h.event).documentRef;
  for (const raw of [null, [], { documentRef: ref, intentId: 1 }, { documentRef: ref, intentId: 'A'.repeat(32) },
    { documentRef: ref, intentId: 'a'.repeat(33) }, { documentRef: ref, intentId: 'a'.repeat(32), path: 'C:\\PRIVATE' },
    { documentRef: ref, intentId: 'a'.repeat(32), ok: true }, { documentRef: ref, intentId: 'a'.repeat(32), arguments: {} }]) {
    assert.equal(h.host.start(h.event, raw).reason, 'request_invalid');
  }
  let getter = 0;
  const raw = Object.defineProperty({ documentRef: ref }, 'intentId', { enumerable: true, get() { getter++; return 'b'.repeat(32); } });
  assert.equal(h.host.start(h.event, raw).reason, 'request_invalid'); assert.equal(getter, 0);
  assert.equal(h.host.start(h.event, { documentRef: 'f'.repeat(32), intentId: 'a'.repeat(32) }).reason, 'stale_document');
  assert.equal(h.host.state(h.event, {}).reason, 'request_invalid');
  assert.equal(h.counts.factories, 0); assert.equal(h.host.diagnostics().acceptedRuns, 0);
});

test('C2-1 constructor rejects external factory, URL tricks and invalid ports without enabling production', () => {
  for (const options of [{ createCaller() {} }, { path: 'C:\\private' },
    { enabled: true, ownedProfileReady: true, expectedDocumentURL: 'https://evil.invalid/' },
    { enabled: true, ownedProfileReady: true, expectedDocumentURL: URL + '?path=private' },
    { enabled: true, ownedProfileReady: true, expectedDocumentURL: URL + '#other' }, { getWindow: true }]) {
    assert.throws(() => createFixtureUiHost(options), /policy_denied/);
  }
  assert.throws(() => createFixtureUiHost({}, {}), /policy_denied/);
});

test('C2-1 duplicate intent is an idempotent state query; changed intent and clear cannot refund a document', async t => {
  const h = fixture(t), first = h.start();
  assert.equal(h.start().runId, first.runId); assert.equal(h.start('d'.repeat(32)).reason, 'document_used');
  await h.host.drain(); const final = h.host.state(h.event);
  assert.equal(h.start().viewSeq, final.viewSeq); assert.equal(h.counts.runs, 1);
  const cleared = h.host.clear(h.event, h.target()); assert.equal(cleared.phase, 'cleared');
  assert.equal(cleared.byteCount, undefined); assert.equal(cleared.business, 'unknown');
  assert.equal(h.start().phase, 'cleared'); assert.equal(h.start('f'.repeat(32)).reason, 'document_used');
  assert.equal(h.counts.runs, 1); assert.equal(h.host.diagnostics().retainedRuns, 1);
});

test('C2-1 cancellation before the microtask prevents even caller construction, but consumes the accepted opportunity', async t => {
  const h = fixture(t); h.start();
  assert.equal(h.host.cancel(h.event, h.target()).phase, 'stopping'); await h.host.drain();
  const state = h.host.state(h.event); assert.equal(state.phase, 'stopped'); assert.equal(state.reason, 'cancelled');
  assert.equal(state.business, 'not_dispatched'); assert.equal(state.cleanup, 'complete');
  assert.equal(h.counts.factories, 0); assert.equal(h.host.diagnostics().acceptedRuns, 1);
  assert.equal(h.start('c'.repeat(32)).reason, 'document_used');
});

test('C2-1 cancellation stays stopping/busy until actual C1 settles; repeated cancel is idempotent', async t => {
  const wait = deferred(), h = fixture(t, { wait }); h.start(); await tick();
  const target = h.target(); const stop = h.host.cancel(h.event, target);
  assert.equal(stop.phase, 'stopping'); assert.equal(stop.business, 'may_have_read'); assert.equal(stop.cleanup, 'pending');
  h.host.cancel(h.event, target); assert.equal(h.counts.cancel, 1);
  assert.equal(h.host.clear(h.event, target).reason, 'busy'); assert.equal(h.host.diagnostics().inFlight, 1);
  wait.resolve(); await h.host.drain(); const done = h.host.state(h.event);
  assert.equal(done.phase, 'stopped'); assert.equal(done.delivery, 'withheld'); assert.equal(done.byteCount, undefined);
  assert.equal(h.host.diagnostics().retainedCallers, 0); assert.equal(h.host.diagnostics().retainedPromises, 0);
});

for (const reason of ['document_changed', 'owner_gone', 'hidden', 'locked', 'policy_changed', 'disabled']) {
  test('C2-1 lifecycle ' + reason + ' stops only the original run and withholds late success', async t => {
    const wait = deferred(), h = fixture(t, { wait }); const before = h.start(); await tick();
    h.host.invalidate(reason); assert.equal(h.host.diagnostics().inFlight, 1);
    wait.resolve(); await h.host.drain(); const after = h.host.state(h.event);
    assert.notEqual(after.phase, 'succeeded'); assert.equal(after.byteCount, undefined);
    assert.ok(after.viewSeq >= before.viewSeq || after.phase === 'disabled'); assert.equal(h.counts.runs, 1);
    if (reason === 'policy_changed') assert.equal(h.counts.config, 1); else assert.equal(h.counts.owner, 1);
  });
}

test('C2-1 same-URL reload changes document nonce; old refs cannot clear/cancel/start the new run', async t => {
  const h = fixture(t), old = h.start(); await h.host.drain();
  h.host.invalidate('document_changed'); const next = h.host.state(h.event);
  assert.notEqual(old.documentRef, next.documentRef); assert.equal(next.runId, null); assert.equal(h.counts.runs, 1);
  const nextAck = h.start('c'.repeat(32));
  assert.equal(h.host.cancel(h.event, { documentRef: old.documentRef, runId: old.runId }).reason, 'stale_document');
  await h.host.drain(); assert.equal(h.host.state(h.event).runId, nextAck.runId); assert.equal(h.counts.runs, 2);
});

test('C2-1 pending old run blocks a new document until cleanup, without resetting process budget', async t => {
  const wait = deferred(), h = fixture(t, { wait }); h.start(); await tick();
  h.host.invalidate('document_changed'); const fresh = h.host.state(h.event);
  assert.equal(fresh.phase, 'ready'); assert.equal(h.start('c'.repeat(32)).reason, 'busy');
  wait.resolve(); await h.host.drain(); assert.equal(h.counts.runs, 1);
  h.start('c'.repeat(32)); await h.host.drain(); assert.equal(h.counts.runs, 2);
});

test('C2-1 frame process/routing identity changes are detected even on the same object and URL', async t => {
  const wait = deferred(), h = fixture(t, { wait }); const first = h.start(); await tick();
  h.frame.routingId++;
  const next = h.host.state(h.event); assert.notEqual(next.documentRef, first.documentRef);
  assert.equal(next.runId, null); assert.equal(h.counts.owner, 1);
  wait.resolve(); await h.host.drain(); assert.equal(h.host.state(h.event).phase, 'ready');
});

test('C2-1 policy changes and unavailable state revoke once, never restore the same document opportunity', async t => {
  const h = fixture(t); const ref = h.host.state(h.event).documentRef;
  h.env.revision = 'policy-v2'; const changed = h.host.state(h.event);
  assert.equal(changed.phase, 'stopped'); assert.equal(changed.reason, 'config_changed'); assert.equal(changed.documentRef, ref);
  h.env.revision = 'policy-v1'; assert.equal(h.start().phase, 'stopped'); assert.equal(h.counts.runs, 0);
  h.host.invalidate('document_changed'); h.env.available = false;
  assert.equal(h.host.state(h.event).reason, 'unavailable'); assert.equal(h.counts.runs, 0);
});

test('C2-1 ordinary task busy refuses a new start without cancelling it or spending diagnostic quota', async t => {
  const h = fixture(t); h.env.busy = true;
  assert.equal(h.start().reason, 'busy'); assert.equal(h.counts.runs, 0); assert.equal(h.host.diagnostics().acceptedRuns, 0);
  h.env.busy = false; h.start(); await h.host.drain(); assert.equal(h.counts.runs, 1);
});

test('C2-1 process eight-run limit survives reload, clear, failure, cancel and trusted controller recreation', async t => {
  const shared = ledger();
  for (let i = 0; i < 8; i++) {
    const h = fixture(t, { ledger: shared, result: () => i === 2
      ? { ...success(), exitCode: 4, code: 'host_failed', delivery: 'withheld' } : success() });
    assert.equal(h.start().phase, 'running');
    if (i === 1) h.host.cancel(h.event, h.target());
    await h.host.drain(); h.host.clear(h.event, h.target()); await h.host.dispose();
  }
  const ninth = fixture(t, { ledger: shared }); assert.equal(ninth.start().reason, 'process_limit');
  assert.equal(ninth.counts.factories, 0); assert.equal(shared.used, 8); assert.equal(shared.records.length, 8);
});

test('C2-1 malformed token factory fails closed without a caller', t => {
  const h = fixture(t, { ports: { tokenFactory: () => 'invalid' } });
  assert.equal(h.host.state(h.event).phase, 'disabled'); assert.equal(h.counts.factories, 0);
  assert.equal(h.host.diagnostics().acceptedRuns, 0);
});

test('C2-1 colliding host-generated run/document IDs are refused, not excused to make quota tests pass', t => {
  const h = fixture(t, { ports: { tokenFactory: () => 'a'.repeat(32) } });
  assert.equal(h.host.state(h.event).phase, 'ready'); assert.equal(h.start().reason, 'result_invalid');
  assert.equal(h.counts.factories, 0); assert.equal(h.host.diagnostics().acceptedRuns, 0);
});

test('C2-1 production factory shares its private process ledger across recreated controllers', () => {
  const hostPath = path.join(ROOT, 'scripts/lib/local-task-fixture-ui-host.contract.js');
  const callerPath = path.join(ROOT, 'scripts/lib/local-task-fixture-caller.contract.js');
  const script = `const {createFixtureUiHost}=require(${JSON.stringify(hostPath)}); let calls=0;
    require(${JSON.stringify(callerPath)}).createFixtureCaller=()=>({run:async()=>{calls++;return ${JSON.stringify(success())}},cancel(){},ownerGone(){},configChanged(){}});
    (async()=>{let last;for(let i=0;i<9;i++){const f={parent:null,detached:false,url:${JSON.stringify(URL)},processId:1,routingId:2};
    const c={id:10,mainFrame:f,getURL:()=>f.url,isDestroyed:()=>false,isLoadingMainFrame:()=>false};const w={webContents:c,isDestroyed:()=>false};
    const e={sender:c,senderFrame:f};const h=createFixtureUiHost({enabled:true,ownedProfileReady:true,expectedDocumentURL:f.url,getWindow:()=>w,available:()=>true,busy:()=>false});
    last=h.start(e,{documentRef:h.state(e).documentRef,intentId:'e'.repeat(32)});await h.drain();await h.dispose();}console.log(JSON.stringify({calls,last:last.reason}));})().catch(()=>process.exit(1));`;
  const result = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, result.stderr); assert.deepEqual(JSON.parse(result.stdout), { calls: 8, last: 'process_limit' });
});

for (const [code, expected] of [['host_failed', 'failed'], ['scope_expired', 'stopped'], ['scope_invalid', 'stopped'],
  ['audit_unavailable', 'uncertain'], ['caller_cleanup_failed', 'uncertain'], ['publish_failed', 'uncertain']]) {
  test('C2-1 maps ' + code + ' without upgrading host completion or collapsing to idle', async t => {
    const raw = { ...success(), exitCode: ['audit_unavailable', 'caller_cleanup_failed', 'publish_failed'].includes(code) ? 5 : code.startsWith('scope') ? 3 : 4,
      code, delivery: 'withheld', ...(code === 'audit_unavailable' ? { audit: 'failed' } : {}),
      ...(code === 'caller_cleanup_failed' ? { cleanup: 'failed' } : {}) };
    const h = fixture(t, { result: () => raw }); h.start(); await h.host.drain();
    const view = h.host.state(h.event); assert.equal(view.phase, expected); assert.notEqual(view.reason, 'none');
    assert.equal(view.byteCount, undefined); assert.equal(view.delivery, 'withheld');
  });
}

test('C2-1 cancelling during an audit/cleanup failure preserves the actual failure cause', async t => {
  for (const failure of ['audit', 'cleanup']) {
    const wait = deferred(); const h = fixture(t, { wait, result: () => ({ ...success(), exitCode: 5,
      code: failure === 'audit' ? 'audit_unavailable' : 'caller_cleanup_failed', [failure]: 'failed', delivery: 'withheld' }) });
    h.start(); await tick(); h.host.invalidate('policy_changed'); wait.resolve(); await h.host.drain();
    const view = h.host.state(h.event); assert.equal(view.phase, 'uncertain'); assert.equal(view.reason, failure + '_failed');
    assert.equal(view[failure], 'failed');
  }
});

test('C2-1 opaque or inconsistent C1 responses cannot forge success; getters and private bodies stay unread', async t => {
  let reads = 0;
  const body = success(); Object.defineProperty(body.view, 'content', { get() { reads++; throw new Error('PRIVATE'); } });
  const safe = fixture(t, { result: () => body }); safe.start(); await safe.host.drain();
  assert.equal(safe.host.state(safe.event).phase, 'succeeded'); assert.equal(reads, 0);
  for (const raw of [null, { ok: true, evidence: 'PRIVATE' }, { ...success(), code: 'unknown' },
    { ...success(), audit: 'pending' }, { ...success(), view: { ...success().view, byteCount: '439' } },
    { ...success(), cleanup: 'complete', business: 'may_have_read' }, { ...success(), view: { ...success().view, truncated: true } }]) {
    const h = fixture(t, { result: () => raw }); h.start(); await h.host.drain();
    assert.equal(h.host.state(h.event).phase, 'uncertain'); assert.equal(h.host.state(h.event).byteCount, undefined);
  }
});

test('C2-1 real closed C1 journal is not rewritten when C2 withholds its late result after navigation', async t => {
  const wait = deferred(), h = fixture(t, { real: true, wait }); h.start();
  for (let attempt = 0; attempt < 100 && !h.directories.length; attempt++) await tick();
  assert.equal(h.directories.length, 1, 'real C1 should finish and expose its owned audit directory');
  const file = path.join(h.directories[0], 'audit.jsonl'), before = fs.readFileSync(file, 'utf8');
  h.host.invalidate('document_changed'); wait.resolve(); await h.host.drain();
  assert.equal(fs.readFileSync(file, 'utf8'), before); assert.equal(before.includes('"event":"withheld"'), false);
  assert.equal(h.host.state(h.event).byteCount, undefined); assert.equal(h.counts.runs, 1);
});

test('C2-1 disposal waits for cleanup, releases owned references, and cannot reopen after late result', async t => {
  const wait = deferred(), h = fixture(t, { wait }); h.start(); await tick();
  let ended = false; const closing = h.host.dispose().then(() => { ended = true; }); await tick();
  assert.equal(ended, false); assert.equal(h.host.state(h.event).phase, 'disabled'); assert.equal(h.host.diagnostics().inFlight, 1);
  wait.resolve(); await closing; const d = h.host.diagnostics();
  assert.equal(d.inFlight, 0); assert.equal(d.retainedCallers, 0); assert.equal(d.retainedPromises, 0);
  assert.equal(h.start().phase, 'disabled'); assert.equal(h.counts.runs, 1);
});

test('C2-1 factory/run failure spends the original opportunity and is not described as user cancellation', async t => {
  const h = fixture(t, { ports: { createCaller() { throw new Error('PRIVATE'); } } }); h.start(); await h.host.drain();
  const view = h.host.state(h.event); assert.equal(view.phase, 'failed'); assert.equal(view.reason, 'host_failed');
  assert.equal(view.business, 'not_dispatched'); assert.equal(h.start('f'.repeat(32)).reason, 'document_used');
});

test('C2-1 original deadline includes queued time before C1 construction', async t => {
  let now = 0;
  const h = fixture(t, { ports: { now: () => now } }); h.start(); now = 30001;
  await h.host.drain(); assert.equal(h.counts.factories, 0);
  const state = h.host.state(h.event); assert.equal(state.phase, 'stopped'); assert.equal(state.reason, 'expired');
  assert.equal(state.business, 'not_dispatched');
});

test('C2-1 C1 receives only the remaining original budget after queued delay', async t => {
  let now = 0, budget;
  const h = fixture(t, { ports: { now: () => now, createCaller(options) {
    budget = options?.lifetimeMs;
    return { run: async () => success(), cancel() {}, ownerGone() {}, configChanged() {} };
  } } });
  h.start(); now = 25000; await h.host.drain(); assert.equal(budget, 5000);
});

test('C2-1 original guard expires a pending C1 without claiming cleanup or renewing the budget', async t => {
  const wait = deferred(); let fire, delay;
  const h = fixture(t, { wait, ports: { now: () => 0, setTimer(fn, ms) { fire = fn; delay = ms; return 1; }, clearTimer() {} } });
  h.start(); await tick(); assert.equal(delay, 30000); fire();
  const stopping = h.host.state(h.event); assert.equal(stopping.phase, 'stopping'); assert.equal(stopping.reason, 'expired');
  assert.equal(stopping.cleanup, 'pending'); assert.equal(h.host.diagnostics().inFlight, 1);
  wait.resolve(); await h.host.drain(); assert.equal(h.host.state(h.event).reason, 'expired');
  assert.equal(h.counts.runs, 1); assert.equal(h.counts.cancel, 1); assert.equal(h.host.diagnostics().retainedTimers, 0);
});

test('C2-1 invalid or backwards controller clock is sticky across navigation, with no late C1 construction', async t => {
  for (const bad of [NaN, Infinity, -1, '30000']) {
    let now = 0;
    const h = fixture(t, { ports: { now: () => now } }); h.start(); now = bad; await h.host.drain();
    assert.equal(h.counts.factories, 0); assert.equal(h.host.state(h.event).reason, 'scope_invalid');
    now = 0; h.host.invalidate('document_changed'); assert.equal(h.host.state(h.event).reason, 'scope_invalid');
    assert.equal(h.host.diagnostics().retainedTimers, 0);
  }
});

test('C2-1 cold caller construction crossing the original deadline never invokes C1 run', async t => {
  let now = 0, runs = 0, cancelled = 0;
  const h = fixture(t, { ports: { now: () => now, createCaller() {
    now = 31000; return { run: async () => { runs++; return success(); }, cancel() { cancelled++; }, ownerGone() {}, configChanged() {} };
  } } });
  h.start(); await h.host.drain(); const state = h.host.state(h.event);
  assert.equal(runs, 0); assert.equal(cancelled, 1); assert.equal(state.reason, 'expired');
  assert.equal(state.business, 'not_dispatched'); assert.equal(h.host.diagnostics().retainedTimers, 0);
});

test('C2-1 failed guard cleanup is uncertain and remains counted until its actual expiry', async t => {
  let fire;
  const h = fixture(t, { ports: { setTimer(fn) { fire = fn; return {}; }, clearTimer() { throw new Error('PRIVATE'); } } });
  h.start(); await h.host.drain(); const state = h.host.state(h.event);
  assert.equal(state.phase, 'uncertain'); assert.equal(state.reason, 'cleanup_failed'); assert.equal(state.byteCount, undefined);
  assert.equal(h.host.diagnostics().retainedTimers, 1);
  fire(); assert.equal(h.host.diagnostics().retainedTimers, 0); assert.equal(h.counts.runs, 1);
});

test('C2-1 viewSeq increases on state changes, not polling, and terminal/clear never regress to ready', async t => {
  const h = fixture(t); const ready = h.host.state(h.event), running = h.start();
  assert.ok(running.viewSeq > ready.viewSeq); assert.equal(h.host.state(h.event).viewSeq, running.viewSeq);
  await h.host.drain(); const done = h.host.state(h.event); assert.ok(done.viewSeq > running.viewSeq);
  const lateCancel = h.host.cancel(h.event, h.target()); assert.equal(lateCancel.viewSeq, done.viewSeq);
  const cleared = h.host.clear(h.event, h.target()); assert.ok(cleared.viewSeq > done.viewSeq);
  assert.equal(h.host.state(h.event).phase, 'cleared'); assert.equal(h.counts.runs, 1);
});

test('C2-1 public response projector is strict and drops private fields without invoking their getters', t => {
  const h = fixture(t), raw = { ...h.host.state(h.event), extra: 'PRIVATE' }; let invoked = 0;
  Object.defineProperty(raw, 'content', { get() { invoked++; throw new Error(); } });
  assert.equal(JSON.stringify(projectFixtureUiView(raw)).includes('PRIVATE'), false); assert.equal(invoked, 0);
  for (const broken of [{ ...raw, phase: 'completed-anything' }, { ...raw, viewSeq: Infinity }, { ...raw, documentRef: 'C:\\private' },
    { ...raw, phase: 'succeeded' }, { ...raw, enabled: false }]) assert.equal(projectFixtureUiView(broken).reason, 'result_invalid');
});

test('C2-3B only the dedicated source entry/preload may reference the narrow UI host, IPC or channels', () => {
  for (const file of fs.readdirSync(path.join(ROOT, 'desktop')).filter(f => f.endsWith('.js') && !f.endsWith('.test.js'))) {
    const source = fs.readFileSync(path.join(ROOT, 'desktop', file), 'utf8');
    for (const forbidden of ['local-task-fixture-ui-host', 'local-task-fixture-ui-ipc', 'local-task:fixture-']) {
      const permitted = file === 'local-task-fixture-entry.js' && forbidden !== 'local-task:fixture-'
        || file === 'local-task-fixture-preload.js' && forbidden === 'local-task:fixture-';
      if (!permitted) assert.equal(source.includes(forbidden), false, file);
    }
  }
  const host = fs.readFileSync(path.join(ROOT, 'scripts/lib/local-task-fixture-ui-host.contract.js'), 'utf8');
  for (const forbidden of ["require('electron')", 'node:child_process', 'node:http', 'node:net', 'process.env', 'setInterval(', 'ForTest(' + '{}']) {
    assert.equal(host.includes(forbidden), false, forbidden);
  }
  const broker = fs.readFileSync(path.join(ROOT, 'engine/core/desktop_tool_broker.py'), 'utf8');
  assert.equal(broker.includes('local-task-fixture-ui'), false);
});
