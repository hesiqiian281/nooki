'use strict';

// Main-only source candidate. No IPC, Agent, network, credential or user-data
// reader. Paths and runtime come exclusively from constructor-owned host ports.
function createLocalAgentNativeAuditHost(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  const { getDeployment, getLifecycle, getBackend, getAuditRoot, resolvePython, spawn } = options;
  if (![getDeployment, getLifecycle, getBackend, getAuditRoot, resolvePython, spawn].every(fn => typeof fn === 'function')) throw Error('audit_host_ports_invalid');
  const path = require('node:path');
  const root = path.resolve(__dirname, '..');
  const deployment = getDeployment();
  if (!deployment || deployment.packaged !== false || path.resolve(deployment.appPath || '') !== root) {
    return Object.freeze({ enabled: false, code: 'audit_deployment_unverified' });
  }
  const { randomBytes } = require('node:crypto');
  const { performance } = require('node:perf_hooks');
  const { buildPythonLaunchArgs } = require('./python-runtime');
  const { isOwnedTextSession } = require('./local-agent-runtime/text-session.contract');
  const { createLocalAgentAuditProcessPort } = require('./local-agent-audit-process-port');
  const { createLocalAgentNativeAuditedSession } = require('./local-agent-native-audited-session');
  const lifecycle = getLifecycle(), backend = getBackend();
  if (!lifecycle || typeof lifecycle.documentLease !== 'function' || typeof lifecycle.subscribeSafety !== 'function' || !backend) throw Error('audit_host_identity_invalid');
  const children = new Set();
  let closed = false, failed = false, opening = false, generation = 0, unsubscribe, cleanupWait = null;
  const result = (ok, code, extra = {}) => Object.freeze({ ok, code, ...extra });
  function revokeAll(permanent = false) {
    generation++;
    if (permanent) closed = true;
    for (const row of children) {
      try { row.session.close(); } catch { failed = true; }
      if (row.port) row.port.revoke();
      else { try { if (!row.child?.stdin?.destroyed) row.child?.stdin?.end(); } catch { failed = true; } }
      if (row.stoppedAt === null) row.stoppedAt = row.port?.status().stopStartedAt ?? performance.now();
    }
  }
  try {
    unsubscribe = lifecycle.subscribeSafety(() => revokeAll());
    if (typeof unsubscribe !== 'function') throw Error();
  } catch { closed = failed = true; throw Error('audit_host_subscription_failed'); }
  function current(event, parents, owner) {
    try {
      if (closed || failed || getLifecycle() !== lifecycle || getBackend() !== backend) return null;
      const frame = lifecycle.documentLease(event);
      return frame && parents.matchesHostIdentity(owner, frame, backend) ? frame : null;
    } catch { return null; }
  }
  async function open(request) {
    if (closed || failed || opening || children.size) return result(false, 'audit_host_busy');
    if (!request || !['event,owner,parents,session', 'channel,event,owner,parents,session', 'event,lease,owner,parents,resident,session'].includes(Object.keys(request).sort().join(','))) return result(false, 'audit_host_request_invalid');
    const { event, owner, parents, session } = request;
    // An optional private boot is bound by object identity to this original
    // parent. Renderer JSON cannot choose the audit filename or another run.
    const binding = Object.hasOwn(request, 'channel')
      ? require('./local-agent-boot-channel').privateBootBinding(request.channel, parents, owner)
      : Object.hasOwn(request, 'resident') ? require('./local-agent-resident-boot').privateResidentBinding(request.resident, request.lease, parents, owner) : null;
    if ((Object.hasOwn(request, 'channel') || Object.hasOwn(request, 'resident')) && !binding) return result(false, 'audit_host_channel_denied');
    if (!isOwnedTextSession(session, parents, owner) || !current(event, parents, owner)) return result(false, 'audit_host_identity_denied');
    const fresh = () => { const state = session.status(); return state.phase === 'initial' && state.models === 0 && state.steps === 0 && !state.pending && state.code === 'ready'; };
    if (!fresh()) return result(false, 'audit_host_session_used');
    opening = true;
    const originalGeneration = generation;
    let row = null;
    try {
      const frame = current(event, parents, owner), hostPath = getAuditRoot();
      if (!frame || originalGeneration !== generation || current(event, parents, owner) !== frame) return result(false, 'audit_host_identity_denied');
      const python = resolvePython();
      if (typeof hostPath !== 'string' || !/^[a-zA-Z]:\\/.test(hostPath)
          || !python || typeof python.command !== 'string' || !Array.isArray(python.args)
          || !python.args.every(arg => typeof arg === 'string') || !['script', 'embedded'].includes(python.launchMode)
          || !/^3\.(12|13)\./.test(python.version || '')) return result(false, 'audit_host_environment_denied');
      if (originalGeneration !== generation || current(event, parents, owner) !== frame) return result(false, 'audit_host_identity_denied');
      if (!fresh()) return result(false, 'audit_host_session_used');
      const runId = binding?.runId || randomBytes(24).toString('hex'), nonce = randomBytes(24).toString('hex');
      const script = path.join(root, 'scripts', 'local-agent-audit-worker.py');
      const args = [...buildPythonLaunchArgs(python, path.join(root, 'engine'), script), '--owned-audit-worker', hostPath, runId, nonce];
      row = { child: null, port: null, session, closed: false, stoppedAt: null, done: null }; children.add(row);
      row.child = spawn(python.command, args, { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } });
      // Install owner observation before any validation/adapter can fail.
      row.done = new Promise(resolve => row.child.once('close', () => { row.closed = true; children.delete(row); resolve(); }));
      row.child.on('error', () => { failed = true; });
      row.port = createLocalAgentAuditProcessPort({ enabled: true, child: row.child, runId, nonce });
      const guarded = await createLocalAgentNativeAuditedSession({ enabled: true, session, parents, owner, port: row.port, runId });
      if (originalGeneration !== generation || current(event, parents, owner) !== frame) { guarded.stop(); return result(false, 'audit_host_identity_denied'); }
      return result(true, 'native_audit_candidate', { session: guarded });
    } catch {
      if (row && !row.child) failed = true; // a throwing launch port may have partially launched an owner
      if (row?.port) row.port.revoke();
      else if (row?.child?.stdin) { try { row.child.stdin.end(); } catch { failed = true; } }
      return result(false, 'audit_host_unavailable');
    } finally { opening = false; }
  }
  function dispose() {
    revokeAll(true);
    if (unsubscribe) {
      try { unsubscribe(); unsubscribe = null; } catch { failed = true; }
    }
    return status();
  }
  function status() { return Object.freeze({ enabled: true, closed, failed, busy: opening || children.size > 0, ownedChildren: children.size, listenerPending: Boolean(unsubscribe) }); }
  async function waitForCleanup() {
    if (!closed) return result(false, 'audit_host_not_stopped');
    if (!cleanupWait) cleanupWait = Promise.all([...children].map(row => {
      if (!row.done) return Promise.resolve(false);
      const remaining = Math.max(0, (row.stoppedAt ?? row.port?.status().stopStartedAt ?? performance.now()) + 2000 - performance.now());
      if (!remaining) return Promise.resolve(row.closed);
      return new Promise(resolve => {
        const timer = setTimeout(() => resolve(false), remaining);
        row.done.then(() => { clearTimeout(timer); resolve(true); });
      });
    }));
    await cleanupWait;
    return result(!failed && !opening && !children.size, children.size || opening ? 'cleanup_pending' : failed ? 'cleanup_failed' : 'closed');
  }
  return Object.freeze({ enabled: true, open, dispose, waitForCleanup, status });
}
module.exports = { createLocalAgentNativeAuditHost };
