'use strict';
// Explicit offline tests only. No main/Agent import or production result API.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { Transform } = require('node:stream');
const { createHash } = require('node:crypto');
const { createResidentBoot } = require('../../desktop/local-agent-resident-boot');
const { createLocalAgentCandidate } = require('../../desktop/local-agent-candidate');
const { createLocalAgentAppLifecycle } = require('../../desktop/local-agent-app-lifecycle');
const { createLocalAgentNativeAuditHost } = require('../../desktop/local-agent-native-audit-host');
const { inspectLocalAgentAudit } = require('../../desktop/local-agent-audit-v2-readback');
const schema = require('../../desktop/local-agent-runtime/messages.contract');
const fixture = require('../fixtures/local-agent-session.fixture.json');
const root = path.resolve(__dirname, '..', '..'), python = path.join(root, 'engine/.venv/Scripts/python.exe');
const intent = { intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' };

async function harness(t, scenario = 'normal', { frozenSender = false } = {}) {
  assert.equal(typeof frozenSender, 'boolean');
  const owned = fs.mkdtempSync(path.join(root, frozenSender
    ? '.runtime-cache/frozen-joint-owned-' : '.runtime-cache/dynamic-audit-owned-'));
  const processes = [], sessions = [], evidence = { scenario, frozenSender, completed: false, applicationGoalVerified: false };
  function launch(command, args, options) {
    const child = spawn(command, args, options), row = { child, output: '', errors: '' };
    row.done = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
    child.stdout.on('data', x => { row.output += x; if (row.output.length > 32768) child.kill(); });
    child.stderr.on('data', x => { row.errors += x; if (row.errors.length > 32768) child.kill(); });
    processes.push(row); return row;
  }
  const backend = launch(python, [path.join(root, 'scripts/local-agent-dynamic-root-fixture.py'),
    ...(frozenSender ? ['--owned-frozen-sender'] : []),
    scenario === 'quit_inflight' ? 'late_cancel'
      : ['drop_execute', 'drop_retire', 'reload', 'late_cancel'].includes(scenario)
        || frozenSender && scenario.startsWith('frozen_') ? scenario : 'normal'], {
    cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PYTHONIOENCODING: 'utf-8' },
  });
  const config = { ...structuredClone(fixture.configuration), model: 'owned-byte-model-v1', dailyLimit: null };
  const window = new EventEmitter(), contents = new EventEmitter(), app = new EventEmitter(), powerMonitor = new EventEmitter();
  const url = 'file:///owned-dynamic-audit/index.html', frame = { parent: null, url };
  Object.assign(contents, { mainFrame: frame, getURL: () => url, isDestroyed: () => false, isLoadingMainFrame: () => false });
  Object.assign(window, { webContents: contents, isDestroyed: () => false, isVisible: () => true });
  const event = { sender: contents, senderFrame: frame };
  const lifecycle = createLocalAgentAppLifecycle({ enabled: true, window, backend: backend.child,
    app, powerMonitor, mainUrl: url, isCurrent: () => true });
  assert.equal(lifecycle.adoptLoadedDocument(), true);
  const state = { frame: lifecycle.documentLease(event), backend: backend.child,
    recipient: { kind: 'text-metadata', ...schema.configuration(config) },
    policyRevision: config.policyRevision, networkRevision: config.networkRevision,
    locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const candidate = createLocalAgentCandidate({ enabled: true, host: {
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }), getContext: () => state,
    confirm: async () => ({ response: 0 }), subscribeSafety: lifecycle.subscribeSafety,
  } });
  let boot, watchdog = setTimeout(() => { for (const p of processes) p.child.kill(); }, 25000);
  t.after(async () => {
    for (const s of sessions) { s.source?.resume(); s.auditHost.dispose(); }
    boot?.close(); candidate.parents.close();
    const actualCloses = []; let forcedTerminations = 0;
    for (const p of processes) {
      if (p.child.exitCode === null && p.child.signalCode === null) { forcedTerminations++; p.child.kill(); }
      actualCloses.push(await p.done);
    }
    clearTimeout(watchdog); lifecycle.dispose();
    evidence.teardown = { actualCloses, forcedTerminations, lifecycle: lifecycle.status() };
    fs.writeFileSync(path.join(owned, 'evidence.json'), JSON.stringify(evidence, null, 2));
    if (evidence.completed) assert.equal(forcedTerminations, 0, 'test teardown must not stand in for product cleanup');
  });
  boot = await createResidentBoot({ enabled: true, dynamicRoots: true, child: backend.child,
    isCurrent: c => c === state.backend, parents: candidate.parents, lifecycle });
  assert.deepEqual(await boot.ready, []);

  async function open(previous) {
    const started = await candidate.parents.begin(intent); assert.equal(started.ok, true, started.code);
    const owner = started.owner, attached = await boot.attach(owner, event);
    const executor = candidate.createBudgetExecutor(owner, attached.ports);
    const s = { owner, ...attached, executor, executions: [], worker: null, source: null, faultObserved: false };
    const raw = candidate.createTextSession(owner, { configuration: () => config, execute: (body, authority) => {
      const actual = executor.execute(body, authority); s.executions.push(actual); return actual;
    } });
    s.raw = raw;
    sessions.push(s);
    let resolveGate;
    s.gate = new Promise(resolve => { resolveGate = resolve; });
    s.auditHost = createLocalAgentNativeAuditHost({ enabled: true,
      getDeployment: () => ({ packaged: false, appPath: root }), getLifecycle: () => lifecycle,
      getBackend: () => backend.child, getAuditRoot: () => owned,
      resolvePython: () => ({ command: python, args: [], version: '3.12.14', launchMode: 'script' }),
      spawn: (command, args, options) => {
        s.worker = launch(command, args, options);
        // Fault the pipe of the ACTUAL native worker. No fabricated child,
        // exit/close event, durable ACK, journal row or owner receipt.
        if (['drop_audit_close', 'crash_before_send', 'pause_audit_close'].includes(scenario)) {
          s.source = s.worker.child.stdout;
          let buffer = '';
          const filtered = new Transform({ transform(chunk, _encoding, callback) {
            buffer += chunk.toString();
            while (buffer.includes('\n')) {
              const end = buffer.indexOf('\n'), line = buffer.slice(0, end + 1); buffer = buffer.slice(end + 1);
              const ack = JSON.parse(line);
              if (scenario === 'drop_audit_close' && ack.code === 'closed') { s.faultObserved = true; resolveGate(); continue; }
              if (scenario === 'crash_before_send' && ack.sequence === 4) {
                s.faultObserved = true; s.worker.child.kill(); resolveGate(); continue;
              }
              this.push(line);
              if (scenario === 'pause_audit_close' && ack.sequence === 10) {
                s.source.pause(); s.faultObserved = true; resolveGate();
              }
            }
            callback();
          }, flush(callback) { if (buffer) this.push(buffer); callback(); } });
          s.worker.child.stdout = s.source.pipe(filtered);
        }
        return s.worker.child;
      },
    });
    const request = { event, owner, parents: candidate.parents, session: raw, resident: boot, lease: s.lease };
    assert.equal((await s.auditHost.open({ ...request, lease: { ...s.lease } })).code, 'audit_host_channel_denied');
    if (previous) assert.equal((await s.auditHost.open({ ...request, lease: previous.lease })).code, 'audit_host_channel_denied');
    assert.equal(s.worker, null, 'copied or previous-root lease cannot spawn an audit owner');
    const opened = await s.auditHost.open(request); assert.equal(opened.ok, true, opened.code);
    s.session = opened.session; return s;
  }
  async function initial(s) {
    const p = await s.session.prepare(schema.message(schema.configuration(config), 64, 'initial'));
    assert.equal(p.ok, true, p.code); return s.session.dispatch(p.ticket);
  }
  async function last(s) {
    assert.equal((await initial(s)).ok, true);
    const read = await s.session.read(); assert.equal(read.ok, true);
    const p = await s.session.prepare(schema.message(schema.configuration(config), 64, 'result', read.view));
    assert.equal(p.ok, true, p.code); return s.session.dispatch(p.ticket);
  }
  async function settle(s, successfulSequence) {
    const before = { parent: candidate.parents.status(), session: s.session.status(), raw: s.raw.status() };
    const executorClosed = await s.executor.close(), retired = await boot.retire(s.lease);
    candidate.parents.finish(s.owner);
    s.auditHost.dispose(); const auditCleanup = await s.auditHost.waitForCleanup();
    const workerExit = await s.worker.done;
    // Native Windows journal remains exclusive until its original worker closes.
    // An observed stop/dispatch failure is not a close receipt.
    const journal = fs.readFileSync(path.join(owned, s.ports.binding.runId + '.jsonl'), 'utf8');
    const readback = inspectLocalAgentAudit(journal, s.ports.binding.runId);
    assert.equal(/"messages"|"content"|"nonce"|"key"/.test(journal), false);
    assert.equal(s.auditHost.status().ownedChildren, 0); assert.equal(s.auditHost.status().listenerPending, false);
    assert.equal(s.session.status().io.listeners, 0);
    const parent = candidate.parents.status(), io = s.session.status().io, ex = s.executor.status();
    // This is a test verdict over originals, not a reusable authority ticket.
    const fixtureSequenceVerified = successfulSequence && readback.result === 'sequence_settled'
      && before.session.phase === 'complete' && before.raw.phase === 'settled'
      && before.raw.observedSettlements === 2 && before.raw.models === 2 && before.raw.steps === 1
      && !before.raw.pending && !before.raw.deliveryUnknown && io.ownerClosed && !io.failed
      && workerExit.code === 0 && workerExit.signal === null && executorClosed && !ex.pendingRequests
      && !ex.active && !ex.waiters && !ex.deliveryUnknown && retired && auditCleanup.ok
      && parent.phase === 'closed' && parent.code === 'closed' && !parent.cleanupFailed
      && !parent.pendingWork && !parent.timerPending && !parent.listenerPending
      && !parent.auditOwnerPending && !parent.sessionOwnerPending;
    const record = { runId: s.ports.binding.runId, readback, before, executorClosed, executor: ex,
      retired, parent, io, auditCleanup, workerExit, fixtureSequenceVerified: Boolean(fixtureSequenceVerified),
      faultObserved: s.faultObserved, checkpoint: s.checkpoint ?? null };
    (evidence.roots ??= []).push(record); return record;
  }
  async function done() {
    boot.close(); candidate.parents.close();
    const actual = await backend.done, receipt = await boot.bootExit;
    // The public interrupted dispatch and backend retirement may both finish
    // before Node's ORIGINAL cancel/state RPC drains. Keep this final checkpoint
    // separate; never relabel the earlier cleanup_pending snapshot as final.
    await Promise.allSettled(sessions.flatMap(s => s.executions));
    const finalParent = candidate.parents.status();
    assert.equal(finalParent.pendingWork, 0); assert.equal(finalParent.auditOwnerPending, false);
    assert.equal(finalParent.sessionOwnerPending, false); assert.equal(finalParent.timerPending, false);
    assert.equal(finalParent.listenerPending, false); assert.notEqual(finalParent.phase, 'cleanup_pending');
    const finalResources = sessions.map(s => ({ runId: s.ports.binding.runId,
      executor: s.executor.status(), raw: s.raw.status(), io: s.session.status().io }));
    for (const resources of finalResources) {
      assert.equal(resources.executor.active, false); assert.equal(resources.executor.pendingRequests, 0);
      assert.equal(resources.executor.waiters, 0); assert.equal(resources.raw.pending, false);
      assert.equal(resources.raw.listenerPending, false); assert.equal(resources.io.ownerClosed, true);
      assert.equal(resources.io.listeners, 0);
    }
    assert.equal(actual.signal, null); assert.equal(backend.errors, '');
    const report = JSON.parse(backend.output.trim());
    assert.equal(report.providerImported, false); assert.equal(report.budgetsBeforeRequests, 0);
    assert.equal(report.openWriters, 0);
    if (frozenSender && scenario === 'frozen_close_fail') {
      // A completed process is not proof of successful resource retirement.
      // Preserve the original root/lock failure even after fixture-only disposal.
      assert.equal(actual.code, 3); assert.equal(receipt.clean, false);
      assert.equal(report.host.closed, false); assert.equal(report.host.roots.cleanupPending, true);
      assert.equal(report.lockHeld, true); assert.equal(report.fixtureDisposedUnverifiedFile, true);
    } else assert.equal(report.lockHeld, false);
    assert.equal(report.budgets.every(b => b.modelCallsOutstanding === 0), true);
    if (frozenSender) {
      const f = report.frozen, hash = raw => createHash('sha256').update(raw).digest('hex');
      assert.equal(f.enabled, true); assert.equal(f.realNetwork, false);
      assert.equal(f.productionReady, false); assert.equal(f.productionProfileRegistered, false);
      assert.equal(f.senders.length, report.budgets.length);
      assert.equal(f.senders.length, sessions.length);
      assert.equal(f.httpEntries.length, report.calls);
      for (const [i, sender] of f.senders.entries()) {
        const { binding, snapshot, meter } = sender;
        assert.deepEqual(binding, sessions[i].ports.binding);
        assert.equal(meter.settlementEnabled, true); assert.equal(meter.usageDay, '2026-10-29');
        assert.equal(meter.productionReady, false); assert.equal(meter.productionMeteringVerified, false);
        assert.equal(snapshot.pending, 0); assert.equal(snapshot.productionReady, false);
        assert.equal(snapshot.productionProfileSupported, false); assert.equal(snapshot.formalAgentConnected, false);
        assert.equal(snapshot.cleanupFailed, scenario === 'frozen_close_fail');
        for (const record of snapshot.requests) {
          assert.equal(record.runId, binding.runId); assert.equal(record.generation, binding.generation);
          assert.equal(record.serializer, 'frozen-json-utf8-v1'); assert.equal(record.usageDay, '2026-10-29');
          assert.equal(record.ioSettled, true); assert.equal(record.recipientRevision, schema.configuration(config).revision);
          assert.equal(record.endpointHash, hash(config.endpoint + '/chat/completions'));
          assert.equal([1, 2].includes(record.number), true);
          const body = schema.message(schema.configuration(config), 64, record.number === 1 ? 'initial' : 'result',
            record.number === 1 ? null : fixture.view), raw = schema.canonical(body);
          assert.equal(record.bodyHash, hash(raw)); assert.equal(record.serializedBytes, Buffer.byteLength(raw));
          const original = meter.requestsMetadata.filter(r => r.number === record.number);
          assert.equal(original.length, 1); assert.equal(original[0].sendTaken, true);
          assert.equal(original[0].dispatched, true); assert.equal(original[0].finished, true);
          assert.equal(original[0].bodyHash, record.bodyHash); assert.equal(original[0].serializedBytes, record.serializedBytes);
          const envelope = Object.fromEntries(['serializer', 'bodyHash', 'runId', 'generation', 'usageDay',
            'number', 'recipientRevision', 'endpointHash'].map(k => [k, record[k]]));
          assert.equal(record.envelopeHash, hash(schema.canonical(envelope)));
          const entries = f.httpEntries.filter(e => e.runId === record.runId && e.number === record.number);
          assert.equal(entries.length, record.sent ? 1 : 0, 'one actual HTTP per original request, no retry');
          if (record.sent) assert.deepEqual(entries[0], { runId: record.runId, generation: record.generation,
            number: record.number, bodyHash: record.bodyHash, serializedBytes: record.serializedBytes, usageDay: record.usageDay });
        }
      }
      assert.equal(f.senders.reduce((n, s) => n + s.snapshot.requests.filter(r => r.sent).length, 0), report.calls);
      evidence.frozenBytesAndOriginalBindingsVerified = true;
    } else assert.equal(report.frozen, undefined, 'legacy harness must not enable the sender');
    assert.equal(boot.status().openSockets, 0); assert.equal(boot.status().waiters, 0);
    assert.equal(boot.status().pending, false); assert.equal(boot.status().bootClosed, true);
    assert.equal(boot.status().formalAgentConnected, false); assert.equal(boot.status().productionReady, false);
    lifecycle.dispose(); assert.equal(lifecycle.status().listeners, 0);
    const overallVerified = evidence.roots.every(r => r.fixtureSequenceVerified)
      && receipt.clean && actual.code === 0 && report.host.closed && !report.fixtureDisposedUnverifiedFile
      && report.transportEnd === 'eof';
    Object.assign(evidence, { completed: true, fixtureSequenceVerified: Boolean(overallVerified),
      finalParent, finalResources, processExit: actual, bootExit: receipt, boot: boot.status(), backend: report });
    return evidence;
  }
  return { open, initial, last, settle, done, boot, candidate, quit: () => app.emit('before-quit') };
}

module.exports = { harness, intent, schema, fixture };
