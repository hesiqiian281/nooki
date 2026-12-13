'use strict';
// Only owned fixtures: actual private JS factory -> owned HTTP child -> original Python ledger.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { createLocalAgentCandidate } = require('../desktop/local-agent-candidate');
const recipe = require('../desktop/local-agent-runtime/messages.contract');
const fixture = require('./fixtures/local-agent-session.fixture.json');
const SCENARIOS = ['normal', 'preused', 'ack_loss', 'state_loss', 'late_cancel', 'bad_usage', 'exhausted', 'epoch_restore', 'busy', 'slow'];
const id = () => crypto.randomBytes(24).toString('hex');
async function runBudgetProbe(scenario, options = {}) {
  if (!SCENARIOS.includes(scenario)) throw Error('scenario_denied');
  if (!options || Object.keys(options).some(key => !['nativeAudit', 'privateAdmission'].includes(key))
      || Object.values(options).some(value => typeof value !== 'boolean')) throw Error('probe_options_invalid');
  if (options.privateAdmission && scenario === 'busy') throw Error('admission_busy_is_unit_fixture_only');
  const root = path.resolve(__dirname, '..'), directory = fs.mkdtempSync(path.join(root, '.runtime-cache/budget-service-probe-'));
  const config = structuredClone(fixture.configuration), recipient = recipe.configuration(config);
  const context = { frame: {}, backend: {}, recipient: { kind: 'text-metadata', ...recipient }, policyRevision: config.policyRevision,
    networkRevision: config.networkRevision, locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const candidate = createLocalAgentCandidate({ enabled: true, host: { getContext: () => context,
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }),
    subscribeSafety: () => () => {}, confirm: () => Promise.resolve({ response: 0 }) } });
  const owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
  let binding = { runId: id(), bootRef: id(), generation: 1 }, admission = null, issuer = null;
  const nonce = id(), authority = candidate.parents.authority(owner);
  if (options.privateAdmission) {
    const { createPrivateAdmission } = require('../desktop/local-agent-private-admission');
    const event = {}, key = crypto.randomBytes(32);
    issuer = createPrivateAdmission({ enabled: true, parents: candidate.parents, backend: context.backend,
      getBackend: () => context.backend, bootRef: binding.bootRef, key,
      lifecycle: { documentLease: input => input === event ? context.frame : null, subscribeSafety: () => () => {} } });
    const proof = issuer.issue(owner, event), payload = JSON.parse(proof).payload;
    binding = Object.fromEntries(['runId', 'bootRef', 'generation'].map(k => [k, payload[k]]));
    admission = { key: key.toString('hex'), proof }; key.fill(0);
  }
  const child = spawn(path.join(root, 'engine/.venv/Scripts/python.exe'), [path.join(__dirname, 'local-agent-budget-fixture.py'), '--owned-budget-fixture', scenario],
    { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', stderr = '', readyResolve, readyReject, beforeStop;
  let auditChild = null, auditPort = null, auditedSession = null;
  const lines = [], sockets = new Set(), operations = [];
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  child.stdout.on('data', bytes => {
    output += bytes;
    let end;
    while ((end = output.indexOf('\n')) >= 0) {
      const text = output.slice(0, end); output = output.slice(end + 1);
      try {
        const row = JSON.parse(text); lines.push(row);
        if (row.port) readyResolve(row.port);
        if (scenario === 'late_cancel' && row.modelEntered && !beforeStop) {
          candidate.parents.cancel(owner); beforeStop = candidate.parents.status();
        }
      } catch { readyReject(Error('invalid_owned_output')); }
    }
  });
  child.stderr.on('data', x => { stderr += x; });
  const exit = new Promise((resolve, reject) => {
    child.once('error', reject); child.once('close', (code, signal) => { readyReject(Error('owner_exited')); resolve({ code, signal }); });
  });
  child.stdin.end(JSON.stringify({ binding, nonce, expiresAtMs: authority.expiresAtMs, remainingMs: authority.remainingMs,
    ...(admission ? { admission } : {}) }) + '\n');
  admission = null; // private fixture bootstrap only; never persist key/proof in results
  const watchdog = setTimeout(() => { child.kill(); auditChild?.kill(); }, 14000);
  let result;
  try {
    const port = await ready;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('owned_port_invalid');
    function request(raw) {
      operations.push(JSON.parse(raw).operation);
      return new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port, method: 'POST', path: '/owned-budget', timeout: 800,
          headers: { 'x-owned-budget': nonce, 'content-length': Buffer.byteLength(raw), connection: 'close' } }, res => {
          let body = ''; res.setEncoding('utf8');
          res.on('data', x => { body += x; if (Buffer.byteLength(body) > 16384) req.destroy(Error('reply_limit')); });
          res.on('error', reject); res.on('aborted', () => reject(Error('reply_lost')));
          res.on('end', () => res.statusCode === 200 ? resolve(body) : reject(Error('service_denied')));
        });
        req.on('socket', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
        req.on('timeout', () => req.destroy(Error('request_timeout'))); req.on('error', reject); req.end(raw);
      });
    }
    const executor = candidate.createBudgetExecutor(owner, { binding, request, ownerExit: exit });
    const session = candidate.createTextSession(owner, { configuration: () => config, execute: executor.execute });
    if (options.nativeAudit) {
      const { createLocalAgentAuditProcessPort } = require('../desktop/local-agent-audit-process-port');
      const { createLocalAgentNativeAuditedSession } = require('../desktop/local-agent-native-audited-session');
      const auditDirectory = path.join(directory, 'audit'); fs.mkdirSync(auditDirectory);
      const auditNonce = id();
      auditChild = spawn(path.join(root, 'engine/.venv/Scripts/python.exe'), [path.join(__dirname, 'local-agent-audit-worker.py'),
        '--owned-audit-worker', auditDirectory, binding.runId, auditNonce], {
        cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PYTHONIOENCODING: 'utf-8' },
      });
      auditPort = createLocalAgentAuditProcessPort({ enabled: true, child: auditChild, runId: binding.runId, nonce: auditNonce });
      auditedSession = await createLocalAgentNativeAuditedSession({ enabled: true, session, parents: candidate.parents, owner,
        port: auditPort, runId: binding.runId });
    }
    const activeSession = auditedSession || session;
    const initial = await activeSession.prepare(recipe.message(recipient, 64, 'initial'));
    const running = activeSession.dispatch(initial.ticket);
    if (scenario === 'state_loss') {
      for (let i = 0; i < 120 && !executor.status().deliveryUnknown; i++) await new Promise(resolve => setTimeout(resolve, 10));
      if (!executor.status().deliveryUnknown) throw Error('uncertainty_not_observed');
      beforeStop = candidate.parents.status(); child.kill();
    }
    const first = await running;
    let second = null, view = null;
    if (first.ok) {
      const read = await activeSession.read(); if (!read.ok) throw Error('owned_read_failed'); view = read.view;
      const next = await activeSession.prepare(recipe.message(recipient, 64, 'result', view));
      second = await activeSession.dispatch(next.ticket);
    }
    for (let i = 0; i < 160 && executor.status().active; i++) await new Promise(resolve => setTimeout(resolve, 10));
    if (executor.status().active) throw Error('actual_execution_still_pending');
    if (!await executor.close()) throw Error('service_cleanup_pending');
    const actualExit = await exit;
    if (auditPort) { if (!auditPort.status().ownerClosed) auditPort.revoke(); await auditPort.ownerExit; }
    await new Promise(resolve => setImmediate(resolve));
    candidate.parents.finish(owner);
    result = { scenario, first, second, view, beforeStop: beforeStop || null, parent: candidate.parents.status(), session: session.status(),
      executor: executor.status(), operations, actualExit, pid: child.pid, stderrEmpty: stderr === '',
      ...(auditPort ? { nativeAudit: { session: auditedSession.status(), io: auditPort.status(),
        metadata: fs.readFileSync(path.join(directory, 'audit', binding.runId + '.jsonl'), 'utf8') } } : {}),
      checkpoint: lines.find(row => row.checkpoint)?.checkpoint || null,
      summary: lines.find(row => row.summary) || null,
      ...(issuer ? { privateAdmission: issuer.status() } : {}),
      resources: { childExited: child.exitCode !== null || child.signalCode !== null, openSockets: sockets.size,
        ownerKilledForUncertainty: scenario === 'state_loss' }, directory };
    fs.writeFileSync(path.join(directory, 'summary.json'), JSON.stringify(result, null, 2));
    return result;
  } finally {
    clearTimeout(watchdog); issuer?.close(); candidate.parents.close(); for (const socket of sockets) socket.destroy();
    if (auditPort) { if (!auditPort.status().ownerClosed) auditPort.revoke(); await auditPort.ownerExit; }
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const actualExit = await exit.catch(() => null);
    fs.writeFileSync(path.join(directory, 'process.json'), JSON.stringify({ actualExit, stderr }, null, 2));
  }
}
module.exports = { runBudgetProbe, SCENARIOS };
