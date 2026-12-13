'use strict';
// Explicit offline probe only. This is a synthetic authority producer, never an
// application bridge or a route registered with desktop_app.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const wire = require('./lib/local-task-agent-wire.contract');
const parent = require('./lib/local-task-parent-binding.contract');
const { createLocalAgentCall } = require('./lib/local-task-agent-call.contract');
const { createAgentAuditForTest, inspectAgentAudit } = require('./lib/local-task-agent-audit.contract');
const { errorCode } = require('./lib/local-task-agent-policy.contract');
const SCENARIOS = ['normal', 'preused', 'drop_tool', 'drop_settlement', 'stale_reply', 'stale_generation', 'late_cancel', 'crash'];
const id = () => crypto.randomBytes(24).toString('hex');
const repo = path.resolve(__dirname, '..');
async function runOwnedScenario(scenario) {
  if (!SCENARIOS.includes(scenario)) throw new Error('unknown_owned_scenario');
  const cache = path.join(repo, '.runtime-cache'); fs.mkdirSync(cache, { recursive: true });
  const directory = fs.mkdtempSync(path.join(cache, 'local-agent-probe-'));
  const temporary = path.join(directory, 'temp'); fs.mkdirSync(temporary);
  const nonce = id(), bridgeRef = id(), controller = new AbortController();
  const state = { owner: {}, runId: id(), generation: 1, backendRevision: 'owned-v1', policyRevision: 'owned-v1',
    recipientRevision: 'owned-v1', expiresAtMs: Date.now() + 15000, remainingSteps: 1, remainingModelRequests: 2,
    usageValid: true, localReadAllowed: true, modelMetadataAllowed: true };
  const binding = parent.createLocalParentBindingForTest({ snapshot: () => ({ ...state }), live: () => true,
    signal: controller.signal, consumeStep() { if (!state.remainingSteps) return false; state.remainingSteps--; return true; },
    reserveModel() { if (!state.remainingModelRequests) return false; state.remainingModelRequests--; return true; } },
  { createAudit: () => createAgentAuditForTest({ realpathSync(p) { return p === os.tmpdir() ? temporary : fs.realpathSync(p); } }) });
  const call = createLocalAgentCall(binding), permits = new Map(), sockets = new Set();
  const curve = [];
  const sample = phase => curve.push({ phase, ownChild: child ? 1 : 0, sockets: sockets.size,
    listening: server.listening, parent: parent.parentStatus(binding) });
  let projection, sequence = 0, reads = 0, models = 0, dead = false, handling = false;
  let expectedModel = scenario === 'preused' ? 2 : 1;
  const reply = (frame, code, payload = {}) => wire.encode({ ...Object.fromEntries(
    ['wireVersion', 'runId', 'bridgeRef', 'requestId', 'sequence', 'generation'].map(k => [k, frame[k]])),
  kind: 'reply', operation: frame.kind, code, payload });
  async function dispatch(frame) {
    if (frame.runId !== state.runId || frame.bridgeRef !== bridgeRef || frame.generation !== state.generation
        || frame.sequence <= sequence || dead) return reply(frame, 'parent_denied');
    sequence = frame.sequence;
    if (frame.kind === 'model_settled') {
      const item = permits.get(frame.permitRef);
      if (!item || item.number !== frame.modelSequence || item.settled) return reply(frame, 'parent_denied');
      item.settled = true;
      if (frame.outcome === 'model_failed') item.reject(new Error('owned_fake_failed')); else item.resolve();
      await item.tracked;
      return reply(frame, 'completed');
    }
    if (frame.kind === 'cancel') { parent.revokeParent(binding, frame.reason); return reply(frame, 'cancelled'); }
    if (frame.kind === 'state') return reply(frame, 'none', { phase: !parent.parentStatus(binding).stopped ? 'ready' : 'stopped',
      reads, models, cleanup: parent.parentStatus(binding).modelInFlight ? 'pending' : 'complete' });
    try {
      if (frame.kind === 'model_permit') {
        if (frame.modelSequence !== expectedModel || frame.snapshotVersion !== (projection ? 'read-metadata-v1' : 'fixed-task-v1')) return reply(frame, 'parent_denied');
        const snapshot = parent.makeModelSnapshot(binding, projection);
        const ticket = parent.reserveModelTicket(binding, snapshot);
        const packet = parent.takeModelTicket(binding, ticket, snapshot);
        const permitRef = id(); let resolve, reject;
        const promise = new Promise((a, b) => { resolve = a; reject = b; });
        const tracked = parent.trackModelSettlement(binding, ticket, promise);
        permits.set(permitRef, { number: frame.modelSequence, resolve, reject, tracked, settled: false });
        models++; expectedModel++;
        const content = packet.content === wire.FIXED_TASK ? packet.content : wire.canonical(JSON.parse(packet.content));
        return reply(frame, 'reserved', { permitRef, content, remainingMs: Math.max(1, Math.floor(parent.parentRemaining(binding))), expiresAtMs: state.expiresAtMs });
      }
      const result = await call.run({ capability: frame.tool, arguments: frame.arguments });
      reads = parent.parentStatus(binding).localSteps;
      if (result.code !== 'completed') return reply(frame, result.code);
      projection = result.projection;
      return reply(frame, 'completed', { view: result.view, stepConsumed: result.stepConsumed });
    } catch (error) { return reply(frame, errorCode(error)); }
  }
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/fixture-exchange' || req.headers['x-owned-fixture'] !== nonce || handling) {
      res.writeHead(403).end(); return;
    }
    handling = true;
    try {
      let raw = ''; for await (const part of req) { raw += part.toString('utf8'); if (Buffer.byteLength(raw) > 16384) throw new Error('oversize'); }
      const frame = wire.decode(raw); let output = await dispatch(frame);
      if (scenario === 'drop_tool' && frame.kind === 'tool_proposal') { res.destroy(); return; }
      if (scenario === 'drop_settlement' && frame.kind === 'model_settled') { res.destroy(); return; }
      if (['stale_reply', 'stale_generation'].includes(scenario) && frame.kind === 'model_permit') {
        const changed = wire.decode(output);
        if (scenario === 'stale_reply') changed.requestId = id(); else changed.generation++;
        output = wire.encode(changed);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(output);
    } catch { res.writeHead(400).end(); }
    finally { handling = false; }
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  let child = null;
  async function launch(name) {
    const python = path.join(repo, 'engine', '.venv', 'Scripts', 'python.exe');
    const proc = spawn(python, [path.join(__dirname, 'local-task-agent-fixture.py'), '--owned-fixture', name],
      { cwd: repo, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); child = proc;
    let stdout = '', stderr = '';
    proc.stdout.on('data', x => { stdout += x; if (stdout.length > 32768) proc.kill(); });
    proc.stderr.on('data', x => { stderr += x; if (stderr.length > 32768) proc.kill(); });
    sample('child_started');
    const timer = setTimeout(() => proc.kill(), 12000);
    const result = await new Promise((resolve, reject) => {
      proc.once('error', reject);
      proc.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
      proc.stdin.end(JSON.stringify({ port: server.address().port, nonce, binding: {
        runId: state.runId, bridgeRef, generation: state.generation, expiresAtMs: state.expiresAtMs,
        remainingMs: Math.max(1, state.expiresAtMs - Date.now()) } }) + '\n');
    }).finally(() => clearTimeout(timer));
    child = null;
    sample('child_exited');
    fs.writeFileSync(path.join(directory, name + '-child.json'), JSON.stringify(result, null, 2));
    return { pid: proc.pid, exitCode: result.code, signal: result.signal, stderrEmpty: result.stderr === '',
      summary: result.stdout.trim() ? JSON.parse(result.stdout) : null };
  }
  let result;
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    sample('listening');
    const first = await launch(scenario);
    dead = true; parent.revokeParent(binding, 'cancelled');
    let restart = null;
    if (scenario === 'crash') restart = await launch('restart');
    // Only the known owned fake child has exited. Outstanding transport grants
    // cannot be resumed; reject them for bookkeeping, never authorize more work.
    for (const item of permits.values()) if (!item.settled) { item.settled = true; item.reject(new Error('owned_child_exited')); }
    await Promise.all([...permits.values()].map(item => item.tracked));
    const status = parent.closeParent(binding);
    const audit = parent.parentAuditDirectory(binding);
    const inspection = audit ? inspectAgentAudit(fs.readFileSync(path.join(audit, 'audit.jsonl'), 'utf8')) : null;
    result = { scenario, first, restart, reads, models, status, inspection, directory, curve };
  } finally {
    if (child) child.kill(); // solely the child spawned above, never a user app
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => setImmediate(resolve));
    parent.closeParent(binding);
    sample('transport_closed');
  }
  result.resources = { childExited: child === null, serverClosed: !server.listening, openSockets: sockets.size,
    unsettledGrants: [...permits.values()].filter(p => !p.settled).length };
  fs.writeFileSync(path.join(directory, 'summary.json'), JSON.stringify(result, null, 2));
  return result;
}
if (require.main === module) {
  if (process.argv.length !== 3 || process.argv[2] !== '--run-owned-fixture') process.exitCode = 2;
  else (async () => { for (const scenario of SCENARIOS) console.log(JSON.stringify(await runOwnedScenario(scenario))); })()
    .catch(() => { console.error('owned_local_agent_probe_failed'); process.exitCode = 1; });
}
module.exports = { runOwnedScenario, SCENARIOS };
