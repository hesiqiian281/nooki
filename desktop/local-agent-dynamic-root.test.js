'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { createResidentBoot } = require('./local-agent-resident-boot');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const { createLocalAgentAppLifecycle } = require('./local-agent-app-lifecycle');
const schema = require('./local-agent-runtime/messages.contract');
const fixture = require('../scripts/fixtures/local-agent-session.fixture.json');
const root = path.resolve(__dirname, '..'), python = path.join(root, 'engine/.venv/Scripts/python.exe');
const intent = { intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' };

async function harness(t, scenario = 'normal') {
  const caseRef = randomBytes(8).toString('hex'); // correlation only, never authority
  const child = spawn(python, [path.join(root, 'scripts/local-agent-dynamic-root-fixture.py'),
    ['cancel_check', 'change_check', 'consume_check', 'wrong_event', 'actual_lifecycle', 'actual_wrong_frame'].includes(scenario) ? 'normal' : scenario], {
    cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PYTHONIOENCODING: 'utf-8', OWNED_ROOT_CASE_REF: caseRef },
  });
  let output = '', errors = '', boot, owner, leaseReads = 0;
  child.stdout.on('data', x => { output += x; if (output.length > 32768) child.kill(); });
  child.stderr.on('data', x => { errors += x; if (errors.length > 32768) child.kill(); });
  const exit = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const watchdog = setTimeout(() => child.kill(), 15000);
  const config = { ...structuredClone(fixture.configuration), model: 'owned-byte-model-v1', dailyLimit: null };
  const listeners = new Set(), event = {};
  const state = { frame: {}, backend: child, recipient: { kind: 'text-metadata', ...schema.configuration(config) },
    policyRevision: config.policyRevision, networkRevision: config.networkRevision,
    locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  let lifecycle = {
    documentLease: e => {
      if (e !== event) return null;
      leaseReads++;
      if (leaseReads === 2 && scenario === 'cancel_check') candidate.parents.cancel(owner);
      if (leaseReads === 2 && scenario === 'change_check') state.networkRevision = 'changed';
      if (leaseReads === 2 && scenario === 'consume_check') candidate.parents.consumeModelSlot(owner);
      return state.frame;
    },
    subscribeSafety: fn => { listeners.add(fn); return () => listeners.delete(fn); },
  };
  let adapter, forgedEvent;
  if (scenario.startsWith('actual_')) {
    const window = new EventEmitter(), contents = new EventEmitter(), app = new EventEmitter(), powerMonitor = new EventEmitter();
    const mainUrl = 'file:///owned-dynamic-root/index.html', frame = { parent: null, url: mainUrl };
    Object.assign(contents, { mainFrame: frame, getURL: () => mainUrl, isDestroyed: () => false, isLoadingMainFrame: () => false });
    Object.assign(window, { webContents: contents, isDestroyed: () => false, isVisible: () => true });
    Object.assign(event, { sender: contents, senderFrame: frame });
    forgedEvent = { sender: contents, senderFrame: { ...frame } };
    adapter = createLocalAgentAppLifecycle({ enabled: true, window, backend: child, app, powerMonitor,
      mainUrl, isCurrent: () => true });
    assert.equal(adapter.adoptLoadedDocument(), true);
    state.frame = adapter.documentLease(event);
    lifecycle = { documentLease: e => { leaseReads++; return adapter.documentLease(e); },
      subscribeSafety: fn => { listeners.add(fn); const remove = adapter.subscribeSafety(fn);
        return () => { listeners.delete(fn); remove(); }; } };
  }
  const candidate = createLocalAgentCandidate({ enabled: true, host: {
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }), getContext: () => state,
    confirm: async () => ({ response: 0 }), subscribeSafety: lifecycle.subscribeSafety,
  } });
  t.after(async () => {
    boot?.close(); candidate.parents.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit; clearTimeout(watchdog); adapter?.dispose();
  });
  boot = await createResidentBoot({ enabled: true, dynamicRoots: true, child,
    isCurrent: c => c === state.backend, parents: candidate.parents, lifecycle });
  assert.deepEqual(await boot.ready, []);
  assert.equal(boot.status().offered, 0);
  async function begin() {
    const r = await candidate.parents.begin(intent);
    assert.equal(r.ok, true, r.code); owner = r.owner; leaseReads = 0;
    return owner;
  }
  async function attach() {
    await begin();
    let s;
    try {
      s = await boot.attach(owner, scenario === 'wrong_event' ? {} : scenario === 'actual_wrong_frame' ? forgedEvent : event);
    } catch (error) {
      // No child output, signed claim or arbitrary exception text in failure logs.
      const code = ['resident_admission_denied', 'admission_denied', 'resident_session_owner_denied'].includes(error?.message)
        ? error.message : 'owned_attach_failed';
      throw Error(`${code}; caseRef=${caseRef}; scenario=${scenario}; evidence=.runtime-cache/dynamic-root-owned-${caseRef}-*/trace.json`);
    }
    assert.equal(leaseReads, 2, 'original frame checked again before Python may create its root budget');
    return { ...s, owner };
  }
  async function twoCalls(s) {
    const executor = candidate.createBudgetExecutor(s.owner, s.ports);
    const session = candidate.createTextSession(s.owner, { configuration: () => config, execute: executor.execute });
    const a = await session.prepare(schema.message(schema.configuration(config), 64, 'initial'));
    const first = await session.dispatch(a.ticket);
    assert.equal(first.ok, true, JSON.stringify({ first, session: session.status(), executor: executor.status(),
      boot: boot.status(), parents: candidate.parents.status(), errors }));
    const read = await session.read(); assert.equal(read.ok, true);
    const b = await session.prepare(schema.message(schema.configuration(config), 64, 'result', read.view));
    assert.equal((await session.dispatch(b.ticket)).ok, true);
    assert.equal(await executor.close(), true);
  }
  function frame(s, operation, sequence, payload = {}) {
    return schema.canonical({ portVersion: 'local-agent-budget-port-v1', ...s.ports.binding, sequence, operation, payload });
  }
  async function done() {
    boot.close(); candidate.parents.close();
    const actual = await exit, receipt = await boot.bootExit;
    assert.equal(actual.signal, null, errors); assert.equal(errors, '');
    const report = JSON.parse(output.trim());
    assert.equal(report.caseRef, caseRef);
    assert.equal(report.providerImported, false); assert.equal(report.budgetsBeforeRequests, 0);
    assert.equal(report.openWriters, 0); assert.equal(boot.status().openSockets, 0);
    assert.equal(boot.status().bootClosed, true); assert.equal(boot.status().pending, false);
    assert.equal(boot.status().waiters, 0); assert.equal(listeners.size, 0);
    if (adapter) { adapter.dispose(); assert.equal(adapter.status().listeners, 0); }
    assert.equal(boot.status().formalAgentConnected, false); assert.equal(boot.status().productionReady, false);
    assert.equal(/"key"|"messages"|"content"|"nonce"|"challenge"/.test(output), false);
    if (actual.code === 0) {
      assert.equal(report.host.closed, true); assert.equal(report.lockHeld, false);
      assert.equal(report.fixtureDisposedUnverifiedFile, false);
    } else { assert.equal(actual.code, 3); assert.equal(receipt.clean, false); }
    return { ...report, processExit: actual.code, exitClean: receipt.clean };
  }
  return { child, boot, candidate, state, config, begin, attach, twoCalls, done, frame, get owner() { return owner; } };
}

test('dynamic roots use no pre-created budget, share original Node/Python lifecycle for two roots', async t => {
  const h = await harness(t);
  for (let i = 0; i < 2; i++) {
    const s = await h.attach(); await h.twoCalls(s);
    assert.equal(await h.boot.retire(s.lease), true);
    assert.equal(h.child.exitCode, null, 'root retirement does not kill the resident boot');
    h.candidate.parents.finish(s.owner);
  }
  const r = await h.done();
  assert.equal(r.processExit, 0); assert.equal(r.calls, 4); assert.equal(r.budgets.length, 2);
  assert(r.budgets.every(b => b.modelRequestsReserved === 2 && b.modelCallsOutstanding === 0));
  assert.equal(r.host.ledger.committedTokens, r.observedUsed);
});

for (const scenario of ['cancel_check', 'change_check', 'consume_check', 'wrong_event', 'drop_check', 'bad_check']) {
  test('no backend budget for invalid or absent original live grant: '+scenario, async t => {
    const h = await harness(t, scenario);
    await assert.rejects(h.attach(), /admission_denied/);
    const r = await h.done();
    assert.equal(r.budgets.length, 0); assert.equal(r.calls, 0);
    assert.equal(r.host.budgetsCreated, 0);
    if (scenario === 'cancel_check') {
      const failure = r.trace.find(row => row.rootFailure)?.rootFailure;
      assert(failure, 'owned admission failure retains host diagnostics');
      assert.equal(failure.reason, 'cancelled');
      assert.equal(failure.budgetCreated, false);
      assert.equal(failure.productionReady, false);
    }
  });
}

test('lost root admission ACK creates at most one original budget, never re-admits it', async t => {
  const h = await harness(t, 'drop_accept');
  await assert.rejects(h.attach(), /admission_denied/);
  await assert.rejects(h.boot.attach(h.owner, {}), /admission_denied/);
  const r = await h.done();
  assert.equal(r.budgets.length, 1); assert.equal(r.calls, 0); assert.equal(r.exitClean, false);
});

test('dynamic root config reload refuses sends and keeps original Node/Python owners for cleanup', async t => {
  const h = await harness(t, 'reload');
  const s = await h.attach();
  const a = h.candidate.parents.authority(s.owner), recipient = schema.configuration(h.config);
  const result = JSON.parse(await s.ports.request(h.frame(s, 'execute', 1, { callId: '1'.repeat(48), phase: 'initial',
    messageVersion: schema.MESSAGE, recipient, body: schema.message(recipient, 64, 'initial'),
    expiresAtMs: a.expiresAtMs, remainingMs: a.remainingMs })));
  assert.notEqual(result.code, 'accepted');
  h.candidate.parents.cancel(s.owner); await h.boot.retire(s.lease);
  const r = await h.done(); assert.equal(r.calls, 0);
});

function executeFrame(h, s) {
  const a = h.candidate.parents.authority(s.owner), recipient = schema.configuration(h.config);
  return h.frame(s, 'execute', 1, { callId: '1'.repeat(48), phase: 'initial', messageVersion: schema.MESSAGE,
    recipient, body: schema.message(recipient, 64, 'initial'), expiresAtMs: a.expiresAtMs, remainingMs: a.remainingMs });
}

test('dynamic lost execute ACK does not resend or lose confirmed original cost', async t => {
  const h = await harness(t, 'drop_execute'), s = await h.attach();
  await assert.rejects(s.ports.request(executeFrame(h, s)), /^Error: resident_reply_lost$/);
  assert.equal(h.boot.status().code, 'resident_reply_lost');
  const r = await h.done();
  assert.equal(r.calls, 1); assert.equal(r.budgets[0].modelRequestsReserved, 1);
  assert.equal(r.host.ledger.committedTokens, r.observedUsed); assert(r.observedUsed > 0);
  assert.equal(r.exitClean, false);
});

test('dynamic source crossing each millisecond admits one original root and settles exact cost', async t => {
  const h = await harness(t, 'source_tick'), s = await h.attach();
  await h.twoCalls(s); assert.equal(await h.boot.retire(s.lease), true);
  h.candidate.parents.finish(s.owner);
  const r = await h.done();
  assert.equal(r.scenario, 'source_tick'); assert.equal(r.calls, 2); assert.equal(r.budgets.length, 1);
  assert.equal(r.host.ledger.committedTokens, r.observedUsed); assert(r.observedUsed > 0);
  assert.equal(r.host.roots.admissionFailure, null); assert.equal(r.exitClean, true);
});

test('dynamic genuinely future source stays denied with correlated bounded root diagnostic and zero sends', async t => {
  const h = await harness(t, 'source_future');
  await assert.rejects(h.attach(), /resident_admission_denied; caseRef=[a-f0-9]{16}; scenario=source_future;/);
  const r = await h.done();
  assert.equal(r.calls, 0); assert.equal(r.budgets.length, 0);
  assert.deepEqual(r.host.roots.admissionFailure, { stage: 'root_prepare', code: 'daily_source_unavailable' });
  assert.equal(r.host.ledger.attempts, 0); assert.equal(r.lockHeld, false);
});

test('dynamic lost retirement ACK cannot claim a clean Node session', async t => {
  const h = await harness(t, 'drop_retire'), s = await h.attach();
  await h.twoCalls(s); assert.equal(await h.boot.retire(s.lease), false);
  assert.equal((await h.candidate.parents.begin(intent)).ok, false);
  const r = await h.done(); assert.equal(r.calls, 2); assert.equal(r.exitClean, false);
});

test('dynamic cancellation retains unknown usage until actual provider settlement, no replay', async t => {
  const h = await harness(t, 'late_cancel'), s = await h.attach();
  assert.equal(JSON.parse(await s.ports.request(executeFrame(h, s))).code, 'accepted');
  h.candidate.parents.cancel(s.owner);
  assert.equal(await h.boot.retire(s.lease), true);
  const r = await h.done();
  assert.equal(r.calls, 1); assert.equal(r.budgets[0].modelCallsOutstanding, 0);
  assert.equal(r.host.ledger.usageUnknown, true); assert(r.host.ledger.reservedTokens > 0);
});

test('original lifecycle module binds the real owned ChildProcess and top document lease', async t => {
  const h = await harness(t, 'actual_lifecycle'), s = await h.attach();
  await h.twoCalls(s); assert.equal(await h.boot.retire(s.lease), true); h.candidate.parents.finish(s.owner);
  const r = await h.done(); assert.equal(r.calls, 2); assert.equal(r.processExit, 0);
});

test('original lifecycle rejects a copied top frame before backend budget creation', async t => {
  const h = await harness(t, 'actual_wrong_frame');
  await assert.rejects(h.attach(), /admission_denied/);
  const r = await h.done(); assert.equal(r.budgets.length, 0); assert.equal(r.calls, 0);
});
