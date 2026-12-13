'use strict';
// Owned, fixed fixtures only. Not a production parent producer or app entry.
const fs = require('node:fs'), path = require('node:path');
const { spawn } = require('node:child_process');
const { createLocalAgentCandidate } = require('../desktop/local-agent-candidate');
const { createLocalAgentBootChannel } = require('../desktop/local-agent-boot-channel');
const { createLocalAgentNativeAuditHost } = require('../desktop/local-agent-native-audit-host');
const schema = require('../desktop/local-agent-runtime/messages.contract');
const fixture = require('./fixtures/local-agent-session.fixture.json');
const SCENARIOS = ['normal', 'preused', 'close_lag', 'drop_admit', 'drop_execute', 'bad_usage',
  'cancel_before_admit', 'cancel_inflight', 'backend_changed', 'audit_root_denied', 'audit_failure',
  'daily_normal', 'daily_result_exhausted', 'daily_admit_exhausted', 'daily_day_changed', 'daily_cancel_inflight'];
async function runPrivateAuditProbe(scenario) {
  if (!SCENARIOS.includes(scenario)) throw Error('scenario_denied');
  const root = path.resolve(__dirname, '..'), directory = fs.mkdtempSync(path.join(root, '.runtime-cache/private-audit-probe-'));
  const auditRoot = path.join(directory, 'audit'); fs.mkdirSync(auditRoot);
  const python = path.join(root, 'engine/.venv/Scripts/python.exe'), children = [];
  let forced = false;
  function own(command, args, options, kind) {
    const child = spawn(command, args, options), row = { child, kind, closed: false, result: null };
    row.done = new Promise(resolve => child.once('close', (code, signal) => {
      row.closed = true; row.result = { code, signal }; resolve(row.result);
    }));
    child.on('error', () => {}); // error is not close evidence
    children.push(row); return child;
  }
  const childScenario = ({ drop_admit: 'drop', cancel_inflight: 'late_cancel' })[scenario]
    || (['preused', 'close_lag', 'drop_execute', 'bad_usage'].includes(scenario) || scenario.startsWith('daily_') ? scenario : 'normal');
  const child = own(python, [path.join(root, 'scripts/local-agent-private-boot-fixture.py'), childScenario], {
    cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PYTHONIOENCODING: 'utf-8' },
  }, 'backend');
  let stdout = '', stderr = '';
  const collect = (key, data) => {
    if (key === 'out') stdout += data; else stderr += data;
    if (stdout.length + stderr.length > 32768) { forced = true; child.kill(); }
  };
  child.stdout.on('data', data => collect('out', data)); child.stderr.on('data', data => collect('err', data));
  const watchdog = setTimeout(() => { forced = true; for (const row of children) if (!row.closed) row.child.kill(); }, 15000);
  const config = structuredClone(fixture.configuration);
  if (scenario.startsWith('daily_')) config.dailyLimit = 90; // owned parent snapshot, never real usage/config
  const recipient = schema.configuration(config), event = {}, listeners = new Set();
  const state = { frame: {}, backend: child, recipient: { kind: 'text-metadata', ...recipient },
    policyRevision: config.policyRevision, networkRevision: config.networkRevision,
    locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const lifecycle = { documentLease: input => input === event ? state.frame : null,
    subscribeSafety: fn => { listeners.add(fn); return () => listeners.delete(fn); } };
  const candidate = createLocalAgentCandidate({ enabled: true, host: {
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }), getContext: () => state,
    confirm: async () => ({ response: 0 }), subscribeSafety: lifecycle.subscribeSafety,
  } });
  let channel, host, executor, audited, owner, beforeStop, beforeBackendClose, admission, first, second, reason = '';
  const operations = [], dispatchAudits = [];
  async function waitOwned() {
    let timer;
    try {
      await Promise.race([Promise.all(children.map(row => row.done)), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('owned_cleanup_pending')), 2000);
      })]);
    } finally { clearTimeout(timer); }
    // Settlement microtasks are separate from the close event.
    await new Promise(resolve => setImmediate(resolve));
  }
  try {
    owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
    channel = await createLocalAgentBootChannel({ enabled: true, child, isCurrent: value => state.backend === value,
      parents: candidate.parents, owner, event, lifecycle });
    const ready = await channel.ready;
    const auditFile = path.join(auditRoot, channel.binding.runId + '.jsonl');
    executor = candidate.createBudgetExecutor(owner, { binding: channel.binding, ownerExit: channel.ownerExit,
      request: async raw => {
        const operation = JSON.parse(raw).operation; operations.push(operation);
        if (operation === 'execute') {
          // The native file is exclusive while open. Observe its fsync ACK,
          // then verify the corresponding disk prefix after actual close.
          const state = audited.status();
          if (state.audit.phase !== 'dispatched' || state.io.pending || state.io.committedBytes <= 0) throw Error('audit_not_committed');
          dispatchAudits.push({ seq: state.audit.seq, bytes: state.io.committedBytes });
        }
        const result = await channel.request('rpc', { parentRef: ready.parentRef, raw });
        if (['cancel_inflight', 'daily_cancel_inflight'].includes(scenario) && operation === 'execute') {
          candidate.parents.cancel(owner); beforeStop = candidate.parents.status();
        }
        return result.raw;
      } });
    const session = candidate.createTextSession(owner, { configuration: () => config, execute: executor.execute });
    if (scenario === 'audit_root_denied') fs.writeFileSync(path.join(directory, 'not-a-directory'), 'owned');
    host = createLocalAgentNativeAuditHost({ enabled: true,
      getDeployment: () => ({ packaged: false, appPath: root }), getLifecycle: () => lifecycle, getBackend: () => state.backend,
      getAuditRoot: () => scenario === 'audit_root_denied' ? path.join(directory, 'not-a-directory') : auditRoot,
      resolvePython: () => ({ command: python, args: [], version: '3.13.0', launchMode: 'script' }),
      spawn: (command, args, options) => own(command, args, options, 'audit'),
    });
    const opened = await host.open({ event, owner, parents: candidate.parents, session, channel });
    if (!opened.ok) reason = opened.code;
    else {
      audited = opened.session;
      if (scenario === 'cancel_before_admit') {
        candidate.parents.cancel(owner); beforeStop = candidate.parents.status(); reason = 'cancelled';
      } else if (scenario === 'backend_changed') {
        state.backend = {}; candidate.parents.authority(owner); beforeStop = candidate.parents.status(); reason = 'backend_changed';
      } else {
        try { admission = await channel.admit(); } catch (error) { reason = error.message; }
        if (admission && admission.code !== 'admitted') reason = 'admission_denied';
        if (admission?.code === 'admitted') {
          const prepared = await audited.prepare(schema.message(recipient, 64, 'initial'));
          if (scenario === 'audit_failure') {
            const audit = children.find(row => row.kind === 'audit'); audit.child.kill(); await audit.done;
          }
          first = await audited.dispatch(prepared.ticket);
          if (first.ok) {
            const read = await audited.read();
            if (!read.ok) throw Error('owned_read_denied');
            const next = await audited.prepare(schema.message(recipient, 64, 'result', read.view));
            second = await audited.dispatch(next.ticket);
          }
          reason = second?.ok ? 'sequence_settled' : second?.code || first.code;
        }
      }
    }
    if (second?.ok) {
      if (!await executor.close()) throw Error('service_cleanup_pending');
      if (!channel.closeAfterSettlement()) throw Error('backend_close_denied');
      beforeBackendClose = candidate.parents.status();
      await channel.ownerExit;
      // Audit child already closed before the service close request above.
      host.dispose(); await waitOwned(); candidate.parents.finish(owner);
    } else {
      candidate.parents.cancel(owner); channel.close(); host.dispose(); await waitOwned();
    }
    const cleanup = await host.waitForCleanup();
    const summary = JSON.parse(stdout.trim());
    const result = { scenario, directory, reason, admission: admission || null, first: first || null, second: second || null,
      beforeStop: beforeStop || null, beforeBackendClose: beforeBackendClose || null,
      parent: candidate.parents.status(), channel: channel.status(), executor: executor.status(), auditHost: host.status(), cleanup,
      audit: audited?.status() || null, metadata: fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8') : '',
      runId: channel.binding.runId, summary, operations, dispatchAudits,
      resources: { forced, stderrEmpty: stderr === '', listeners: listeners.size,
        children: children.map(row => ({ kind: row.kind, closed: row.closed, ...row.result })) } };
    fs.writeFileSync(path.join(directory, 'summary.json'), JSON.stringify(result, null, 2));
    return result;
  } catch (error) {
    fs.writeFileSync(path.join(directory, 'failure.json'), JSON.stringify({ scenario, reason: String(error.message), stderr }, null, 2));
    throw error;
  } finally {
    channel?.close(); host?.dispose(); candidate.parents.close();
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
    try { await waitOwned(); } catch {
      forced = true; for (const row of children) if (!row.closed) row.child.kill();
      await Promise.all(children.map(row => row.done));
    }
    clearTimeout(watchdog);
    fs.writeFileSync(path.join(directory, 'process.json'), JSON.stringify({ forced, children: children.map(row => ({ kind: row.kind, closed: row.closed, ...row.result })) }, null, 2));
  }
}
module.exports = { runPrivateAuditProbe, SCENARIOS };
