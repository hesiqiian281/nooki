'use strict';
// C3-4A: main-shaped client -> owned Python server. Not an application bridge.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const wire = require('./lib/local-agent-session.contract');
const parent = require('./lib/local-task-parent-binding.contract');
const { createAgentAuditForTest, inspectAgentAudit } = require('./lib/local-task-agent-audit.contract');
const { createModelGateForTest } = require('./lib/local-agent-model-gate.contract');
const fixture = require('./fixtures/local-agent-session.fixture.json');
const SCENARIOS = ['normal', 'preused', 'drop_prepare', 'drop_take', 'drop_tool', 'drop_settled', 'ack_loss', 'late_cancel', 'bad_usage', 'epoch_restore', 'main_config_changed'];
const id = () => crypto.randomBytes(24).toString('hex');
async function runOwnedSession(scenario) {
  if (!SCENARIOS.includes(scenario)) throw Error('scenario_denied');
  const root = path.resolve(__dirname, '..'), cache = path.join(root, '.runtime-cache');
  const directory = fs.mkdtempSync(path.join(cache, 'local-session-probe-'));
  const temporary = path.join(directory, 'temp'); fs.mkdirSync(temporary);
  const binding = { runId: id(), bridgeRef: id(), bootRef: id(), generation: 1 }, nonce = id(), controller = new AbortController();
  const cfg = structuredClone(fixture.configuration);
  const ledger = { owner: {}, runId: binding.runId, generation: 1, backendRevision: binding.bootRef, policyRevision: 'owned-v1',
    recipientRevision: wire.configuration(cfg).revision, expiresAtMs: Date.now() + 12000, remainingSteps: 1, remainingModelRequests: 2,
    usageValid: true, localReadAllowed: true, modelMetadataAllowed: true };
  const p = parent.createLocalParentBindingForTest({ snapshot: () => ({ ...ledger }), live: () => true, signal: controller.signal,
    consumeStep() { if (!ledger.remainingSteps) return false; ledger.remainingSteps--; return true; },
    reserveModel() { if (!ledger.remainingModelRequests) return false; ledger.remainingModelRequests--; return true; } },
  { createAudit: () => createAgentAuditForTest({ realpathSync(p) { return p === os.tmpdir() ? temporary : fs.realpathSync(p); } }) });
  let signalExit;
  const ownerExit = new Promise(resolve => { signalExit = resolve; });
  const gate = createModelGateForTest(p, { session: binding, configuration: () => cfg, ownerExit, modelBase: scenario === 'preused' ? 1 : 0 });
  const child = spawn(path.join(root, 'engine/.venv/Scripts/python.exe'), [path.join(__dirname, 'local-agent-session-fixture.py'), '--owned-session-fixture', scenario],
    { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', readyResolve, readyReject;
  const ready = new Promise((a, b) => { readyResolve = a; readyReject = b; });
  child.stdout.on('data', part => { stdout += part; if (stdout.includes('\n')) { try { readyResolve(JSON.parse(stdout.split('\n')[0])); } catch { readyReject(Error('invalid_ready')); } } });
  child.stderr.on('data', part => { stderr += part; });
  const exited = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => {
    signalExit(); if (!stdout.includes('\n')) readyReject(Error('child_exited_before_ready')); resolve({ code, signal });
  }); });
  child.stdin.end(JSON.stringify({ binding, nonce }) + '\n');
  const timer = setTimeout(() => child.kill(), 14000);
  const sockets = new Set(); let sequence = 0, lost = false, queries = 0, cancelSent = false;
  const receivedEvents = [], states = [];
  let result;
  try {
    const { port } = await ready;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('invalid_owned_port');
    async function rpc(operation, payload = {}) {
      const packet = wire.session({ sessionVersion: wire.SESSION, ...binding, operation, sequence: ++sequence, payload });
      const body = wire.canonical(packet);
      const raw = await new Promise((resolve, reject) => {
        const request = http.request({ hostname: '127.0.0.1', port, path: '/owned-session', method: 'POST',
          headers: { 'x-owned-session': nonce, 'content-length': Buffer.byteLength(body), connection: 'close' }, timeout: 1000 }, response => {
          let text = ''; response.setEncoding('utf8'); response.on('data', x => { text += x; if (Buffer.byteLength(text) > 16384) request.destroy(Error('body_limit')); });
          response.on('error', reject); response.on('end', () => response.statusCode === 200 ? resolve(text) : reject(Error('service_denied')));
        });
        request.on('socket', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
        request.on('timeout', () => request.destroy(Error('transport_timeout'))); request.on('error', reject); request.end(body);
      });
      const reply = wire.decode(raw, true);
      if (['operation', 'sequence', ...Object.keys(binding)].some(k => packet[k] !== reply[k])) throw Error('tuple_denied');
      return reply;
    }
    const started = await rpc('start'); if (started.code !== 'started') throw Error('start_denied');
    for (let i = 0; i < 50; i++) {
      const next = await rpc('next'); const ev = next.payload.event;
      if (ev) {
        receivedEvents.push(ev.event);
        if (scenario === 'main_config_changed' && ev.event === 'take') cfg.epoch++;
        let response;
        try { response = await gate.handle(ev); }
        catch { gate.revoke(); await rpc('cancel'); cancelSent = true; }
        if (response) {
          const dropKind = { drop_prepare: 'prepare', drop_take: 'take', drop_tool: 'tool', drop_settled: 'model_settled' }[scenario];
          if (!lost && dropKind === ev.event) {
            lost = true; queries++; const state = await rpc('state', { eventId: ev.eventId });
            if (state.payload.accepted) throw Error('unexpected_accepted');
            gate.revoke(); await rpc('cancel'); cancelSent = true;
          } else {
            const answer = await rpc('respond', { reply: response });
            if (answer.code !== 'accepted') throw Error('response_denied');
            if (scenario === 'ack_loss' && !lost && ev.event === 'prepare') {
              lost = true; queries++; const state = await rpc('state', { eventId: ev.eventId });
              if (!state.payload.accepted) throw Error('ack_not_correlated');
            }
          }
        }
      }
      const state = (await rpc('state', { eventId: null })).payload;
      states.push(state);
      if (scenario === 'late_cancel' && state.calls && !cancelSent) { gate.revoke(); await rpc('cancel'); cancelSent = true; }
      if (state.phase === 'done') break;
    }
    const final = await rpc('close');
    if (final.code !== 'closed') throw Error('cleanup_still_pending');
    const exit = await exited;
    await gate.ownedExitSettled();
    await new Promise(resolve => setImmediate(resolve));
    const lines = stdout.trim().split(/\r?\n/);
    const summary = JSON.parse(lines.at(-1));
    const auditDir = parent.parentAuditDirectory(p);
    result = { scenario, exit, stderrEmpty: stderr === '', pid: child.pid, sequence, receivedEvents, queries, lost,
      states, summary, gate: gate.status(), audit: auditDir ? inspectAgentAudit(fs.readFileSync(path.join(auditDir, 'audit.jsonl'), 'utf8')) : null,
      resources: { childExited: child.exitCode !== null, openSockets: sockets.size, serverClosed: summary.serverClosed, openWriters: summary.openWriters }, directory };
    fs.writeFileSync(path.join(directory, 'summary.json'), JSON.stringify(result, null, 2));
    return result;
  } finally {
    clearTimeout(timer); for (const socket of sockets) socket.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const exit = await exited.catch(() => null);
    signalExit(); await gate.ownedExitSettled();
    fs.writeFileSync(path.join(directory, 'process.json'), JSON.stringify({ exit, stderr }, null, 2));
  }
}
if (require.main === module) {
  if (process.argv.length !== 3 || process.argv[2] !== '--run-owned-session') process.exitCode = 2;
  else (async () => { for (const scenario of SCENARIOS) console.log(JSON.stringify(await runOwnedSession(scenario))); })()
    .catch(() => { console.error('owned_session_probe_failed'); process.exitCode = 1; });
}
module.exports = { runOwnedSession, SCENARIOS };
