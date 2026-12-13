'use strict';
const claimedChildren = new WeakSet();
const bootBindings = new WeakMap();

// Opt-in, private resident boot. A boot owns the actual child/socket; a parent
// owns a DIFFERENT session lease. No renderer route, process spawn or budget factory.
async function createResidentBoot(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  const { ChildProcess } = require('node:child_process');
  const { isPrivateParentFactory } = require('./local-agent-runtime/parent.contract');
  const { child, isCurrent, parents, lifecycle } = options;
  const dynamicRoots = options.dynamicRoots === true;
  if (options.dynamicRoots !== undefined && typeof options.dynamicRoots !== 'boolean') throw Error('resident_ports_invalid');
  if (!(child instanceof ChildProcess) || !Number.isInteger(child.pid) || child.exitCode !== null || child.signalCode !== null
      || !child.stdin?.writable || child.stdin.writableEnded || claimedChildren.has(child) || typeof isCurrent !== 'function'
      || !isPrivateParentFactory(parents) || typeof lifecycle?.subscribeSafety !== 'function') throw Error('resident_ports_invalid');
  claimedChildren.add(child); // an uncertain bootstrap is never retried
  const net = require('node:net'), crypto = require('node:crypto'), { performance } = require('node:perf_hooks');
  const { canonical } = require('./local-agent-runtime/messages.contract');
  const { exact } = require('./local-agent-runtime/policy.contract');
  const { createPrivateAdmission } = require('./local-agent-private-admission');
  const { issueSessionOwnerProof } = require('./local-agent-runtime/session-owner.contract');
  const version = 'local-agent-private-boot-v1', bootRef = crypto.randomBytes(24).toString('hex'), key = crypto.randomBytes(32);
  const server = net.createServer(), sockets = new Set(), rows = new Map(), offers = new Map(), sleeps = new Set();
  let stopped = false, code = '', active = null, authenticated = false, sent = 0, received = 0, pending = null;
  let childClosed = false, listenerClosed = false, bootClosed = false, cleanupFailed = false, expectedClose = false, actualExit;
  let startup, identity, lifetime, unsubscribe, issuer, current = null, queued = 0, tail = Promise.resolve();
  let readyYes, readyNo, exitYes;
  const ready = new Promise((yes, no) => { readyYes = yes; readyNo = no; }); ready.catch(() => {});
  const bootExit = new Promise(yes => { exitYes = yes; });
  function live() { try { return isCurrent(child) === true && child.exitCode === null && child.signalCode === null; } catch { return false; } }
  function finishBoot() {
    if (bootClosed || !childClosed || !listenerClosed || sockets.size) return;
    bootClosed = true;
    for (const row of rows.values()) if (!row.closed) {
      row.signal.removeEventListener('abort', row.onAbort);
      row.exited = true;
      row.resolve(Object.freeze({ clean: false })); // process exit != verified session settlement
    }
    exitYes(Object.freeze({ ...actualExit, clean: expectedClose && actualExit.code === 0 && actualExit.signal === null && !cleanupFailed }));
  }
  function stop(reason = 'resident_closed') {
    if (stopped) return;
    stopped = true; code = reason;
    clearTimeout(startup); clearInterval(identity); clearTimeout(lifetime);
    issuer?.close(); key.fill(0);
    if (unsubscribe) { const remove = unsubscribe; unsubscribe = null; try { remove(); } catch { cleanupFailed = true; } }
    readyNo(Error(reason));
    if (pending) { clearTimeout(pending.timer); pending.no(Error(reason)); pending = null; }
    for (const item of sleeps) { clearTimeout(item.timer); item.resolve(); } sleeps.clear();
    for (const row of rows.values()) {
      row.signal.removeEventListener('abort', row.onAbort);
      if (!row.closed) parents.revoke(row.owner, 'owner_exited_unknown');
    }
    for (const socket of sockets) socket.destroy();
    server.close(() => { listenerClosed = true; finishBoot(); });
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
  }
  const onError = () => stop('resident_child_failed'), onStdinError = () => stop('resident_boot_failed');
  child.on('error', onError); child.stdin.on('error', onStdinError);
  child.once('close', (exitCode, signal) => {
    childClosed = true; actualExit = { code: exitCode, signal }; stop('resident_child_closed');
    child.removeListener('error', onError); child.stdin.removeListener('error', onStdinError); finishBoot();
  });
  function encode(kind, payload) {
    if (sent >= 1024) throw Error('resident_frame_limit');
    const frame = { version, bootRef, direction: 'main', sequence: ++sent, kind, payload };
    const mac = crypto.createHmac('sha256', key).update(version + '\n' + canonical(frame)).digest('hex');
    const raw = canonical({ frame, mac }) + '\n';
    if (Buffer.byteLength(raw) > 16385) throw Error('resident_frame_limit');
    return raw;
  }
  function decode(raw) {
    const value = JSON.parse(raw), frame = value?.frame;
    if (canonical(value) !== raw || !exact(value, ['frame', 'mac']) || !exact(frame, ['version', 'bootRef', 'direction', 'sequence', 'kind', 'payload'])
        || frame.version !== version || frame.bootRef !== bootRef || frame.direction !== 'backend'
        || !Number.isSafeInteger(frame.sequence) || frame.sequence !== received+1 || frame.sequence > 1024
        || typeof value.mac !== 'string' || !/^[a-f0-9]{64}$/.test(value.mac)) throw Error();
    const mac = crypto.createHmac('sha256', key).update(version + '\n' + canonical(frame)).digest();
    if (!crypto.timingSafeEqual(mac, Buffer.from(value.mac, 'hex'))) throw Error();
    received++; return frame;
  }
  function installOffers(payload) {
    if (dynamicRoots) {
      if (!exact(payload, ['rootMode']) || payload.rootMode !== 'fixed-local-text-v1') throw Error();
      return Object.freeze([]); // no pre-created backend budgets in this mode
    }
    if (!exact(payload, ['offers']) || !Array.isArray(payload.offers) || !payload.offers.length || payload.offers.length > 4) throw Error();
    const bindings = new Set();
    for (const item of payload.offers) {
      const b = item?.binding;
      if (!exact(item, ['parentRef', 'binding', 'expiresAtMs']) || typeof item.parentRef !== 'string' || !/^[a-f0-9]{48}$/.test(item.parentRef)
          || offers.has(item.parentRef) || !exact(b, ['bootRef', 'runId', 'generation']) || b.bootRef !== bootRef
          || !Number.isSafeInteger(item.expiresAtMs) || item.expiresAtMs <= 0
          || typeof b.runId !== 'string' || !/^[a-f0-9]{48}$/.test(b.runId)
          || !Number.isSafeInteger(b.generation) || b.generation < 1 || b.generation > 1000000 || bindings.has(canonical(b))) throw Error();
      bindings.add(canonical(b)); offers.set(item.parentRef, { binding: Object.freeze({ ...b }), expiresAtMs: item.expiresAtMs, used: false });
    }
    return Object.freeze([...offers].map(([parentRef, row]) => Object.freeze({ parentRef, binding: row.binding })));
  }
  server.on('connection', socket => {
    if (stopped || active || !live()) { socket.destroy(); return; }
    active = socket; sockets.add(socket); let buffer = Buffer.alloc(0);
    socket.on('close', () => { sockets.delete(socket); stop('resident_connection_lost'); finishBoot(); });
    socket.on('error', () => stop('resident_connection_failed'));
    socket.on('data', data => {
      if (stopped) return;
      buffer = Buffer.concat([buffer, data]);
      if (buffer.length > 16385 || !live()) { stop('resident_frame_denied'); return; }
      let at;
      while ((at = buffer.indexOf(10)) >= 0 && !stopped) {
        try {
          const raw = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, at)); buffer = buffer.subarray(at+1);
          const frame = decode(raw);
          if (!authenticated) {
            if (frame.kind !== 'ready') throw Error();
            const proposed = installOffers(frame.payload); authenticated = true; clearTimeout(startup);
            server.close(() => { listenerClosed = true; finishBoot(); }); readyYes(proposed);
          } else if (dynamicRoots && frame.kind === 'root_check') {
            const row = rows.get(current), p = frame.payload;
            if (!pending || pending.operation !== 'root_accept' || !row || row.checked
                || !exact(p, ['requestSequence', 'runId', 'challenge', 'recipientRevision', 'expiresAtMs', 'policyRevision', 'networkRevision'])
                || p.requestSequence !== pending.sequence || p.runId !== row.binding.runId
                || typeof p.challenge !== 'string' || !/^[a-f0-9]{48}$/.test(p.challenge)
                || !Number.isSafeInteger(p.expiresAtMs) || p.expiresAtMs <= 0) throw Error();
            row.checked = true; // one live check only, including denial/lost reply
            let authority, allowed = false;
            try {
              const frame = lifecycle.documentLease(row.event);
              const same = live() && parents.matchesHostIdentity(row.owner, frame, child);
              authority = parents.authority(row.owner); // AFTER all identity-source callbacks
              allowed = same && authority.ok && !row.signal.aborted
                && authority.recipient.revision === p.recipientRevision
                && authority.policyRevision === p.policyRevision && authority.networkRevision === p.networkRevision
                && p.expiresAtMs <= authority.expiresAtMs && authority.remainingMs > 0
                && authority.stepsUsed === 0 && authority.modelSlotsUsed === 0;
            } catch { allowed = false; }
            active.write(encode('root_authority', { requestSequence: pending.sequence, runId: row.binding.runId,
              challenge: p.challenge, allowed: Boolean(allowed), expiresAtMs: allowed ? p.expiresAtMs : 0,
              remainingMs: allowed ? authority.remainingMs : 0 }));
          } else {
            if (frame.kind !== 'reply' || !exact(frame.payload, ['requestSequence', 'result']) || !pending
                || frame.payload.requestSequence !== pending.sequence) throw Error();
            const item = pending; pending = null; clearTimeout(item.timer); item.yes(frame.payload.result);
          }
        } catch { stop('resident_frame_denied'); }
      }
    });
  });
  server.on('error', () => stop('resident_listener_failed'));
  function request(operation, payload, limit = 1000) {
    if (queued >= 8 || stopped || !authenticated || !live()) return Promise.reject(Error('resident_request_denied'));
    queued++;
    const task = tail.then(() => {
      if (stopped || !live()) throw Error('resident_request_denied');
      let raw;
      try { raw = encode('request', { operation, payload }); } catch { stop('resident_frame_denied'); throw Error('resident_frame_denied'); }
      return new Promise((yes, no) => {
        pending = { yes, no, operation, sequence: sent, timer: setTimeout(() => stop('resident_reply_lost'), Math.max(1, Math.min(1000, limit))) };
        try { active.write(raw); } catch { stop('resident_connection_failed'); }
      });
    });
    tail = task.catch(() => {});
    return task.finally(() => { queued--; });
  }
  function sleep() { return new Promise(resolve => { const item = { resolve }; item.timer = setTimeout(() => { sleeps.delete(item); resolve(); }, 20); sleeps.add(item); }); }
  async function retire(lease) {
    const row = rows.get(lease);
    if (!row) throw Error('resident_session_denied');
    if (row.closed) return true;
    if (row.retiring) return row.retiring;
    const authority = parents.authority(row.owner);
    if (authority.ok && !parents.expectSessionOwnerClose(row.owner).ok) return false;
    row.cleanupDeadline ??= performance.now()+2000;
    row.retiring = (async () => {
      if (!row.revoking && !stopped) row.revoking = request('revoke', { parentRef: row.ref }).catch(() => null);
      await row.revoking;
      while (!stopped && performance.now() < row.cleanupDeadline) {
        const result = await request('retire', { parentRef: row.ref }, row.cleanupDeadline-performance.now());
        if (!exact(result, ['binding', 'closed', 'cleanupFailed', 'outstanding']) || canonical(result.binding) !== canonical(row.binding)
            || typeof result.closed !== 'boolean' || typeof result.cleanupFailed !== 'boolean'
            || !Number.isSafeInteger(result.outstanding) || result.outstanding < 0) { stop('resident_retirement_denied'); return false; }
        if (result.closed && !result.cleanupFailed && result.outstanding === 0 && performance.now() < row.cleanupDeadline) {
          row.closed = true; row.signal.removeEventListener('abort', row.onAbort); current = null;
          row.resolve(Object.freeze({ clean: true })); return true;
        }
        await sleep();
      }
      return false; // fixed cleanup window is never renewed; ownership remains pending
    })().catch(() => false);
    return row.retiring;
  }
  async function attach(owner, event, parentRef) {
    await ready;
    if (stopped || !live() || current) throw Error('resident_admission_denied');
    let proof, binding;
    if (dynamicRoots) {
      if (parentRef !== undefined) throw Error('resident_admission_denied');
      proof = issuer.issue(owner, event);
      const claim = JSON.parse(proof).payload;
      binding = Object.freeze(Object.fromEntries(['bootRef', 'runId', 'generation'].map(k => [k, claim[k]])));
      parentRef = binding.runId; // private correlation, never a backend budget option
    } else {
      const offer = offers.get(parentRef);
      if (!offer || offer.used) throw Error('resident_admission_denied');
      offer.used = true;
      if (!parents.shortenWindow(owner, offer.expiresAtMs, Math.min(30000, offer.expiresAtMs-Date.now())).ok) throw Error('resident_admission_denied');
      proof = issuer.issue(owner, event, { binding: offer.binding, expiresAtMs: offer.expiresAtMs });
      binding = offer.binding;
    }
    const authority = parents.authority(owner);
    if (!authority.ok || authority.signal.aborted) throw Error('resident_admission_denied');
    let resolve;
    const ownerExit = new Promise(yes => { resolve = yes; });
    const lease = Object.freeze(Object.create(null));
    const row = { owner, event, ref: parentRef, binding, signal: authority.signal, resolve, closed: false, cleanupDeadline: null, checked: false };
    row.onAbort = () => {
      row.cleanupDeadline ??= performance.now()+2000;
      // In dynamic mode cancellation must not wait behind a root that is
      // currently asking this original owner for its final live grant.
      if (dynamicRoots && !stopped) {
        try { active.write(encode('root_stop', { runId: row.binding.runId })); }
        catch { stop('resident_connection_failed'); }
      }
      row.revoking ??= request('revoke', { parentRef }).catch(() => null);
    };
    if (!parents.retainSessionOwner(owner, issueSessionOwnerProof(owner, child, ownerExit)).ok) throw Error('resident_session_owner_denied');
    rows.set(lease, row); current = lease;
    row.signal.addEventListener('abort', row.onAbort, { once: true });
    try {
      if (row.signal.aborted) { row.onAbort(); throw Error(); }
      const result = await request(dynamicRoots ? 'root_accept' : 'admit', dynamicRoots ? { proof } : { parentRef, proof });
      if (!exact(result, dynamicRoots ? ['code', 'binding'] : ['code']) || result.code !== 'admitted' || row.signal.aborted
          || dynamicRoots && canonical(result.binding) !== canonical(row.binding)) throw Error();
    } catch {
      parents.revoke(owner, 'service_denied'); await retire(lease); throw Error('resident_admission_denied');
    }
    const ports = Object.freeze({ binding: row.binding, ownerExit, request: async raw => {
      if (row.closed || stopped || typeof raw !== 'string' || Buffer.byteLength(raw) > 16384) throw Error('resident_session_denied');
      const frame = JSON.parse(raw);
      if (!exact(frame, ['portVersion', 'bootRef', 'runId', 'generation', 'sequence', 'operation', 'payload'])
          || frame.portVersion !== 'local-agent-budget-port-v1' || canonical(frame) !== raw
          || Object.keys(row.binding).some(k => frame[k] !== row.binding[k])
          || !['execute', 'state', 'cancel', 'close'].includes(frame.operation)
          || row.signal.aborted && frame.operation === 'execute') throw Error('resident_session_denied');
      const result = await request('rpc', { parentRef, raw });
      if (!exact(result, ['raw']) || typeof result.raw !== 'string') throw Error('resident_session_denied');
      return result.raw;
    } });
    return Object.freeze({ lease, ports });
  }
  try {
    issuer = createPrivateAdmission({ enabled: true, parents, lifecycle, backend: child, getBackend: () => live() ? child : null, bootRef, key });
    unsubscribe = lifecycle.subscribeSafety(reason => {
      if (['backend_exited', 'backend_changed', 'policy_changed', 'network_changed', 'recipient_changed', 'quitting', 'migrating'].includes(reason)) stop('resident_host_changed');
    });
    if (stopped && typeof unsubscribe === 'function') {
      const remove = unsubscribe; unsubscribe = null;
      try { remove(); } catch { cleanupFailed = true; }
    }
    if (typeof unsubscribe !== 'function' || stopped || issuer.status().closed) throw Error();
    startup = setTimeout(() => stop('resident_boot_timeout'), 4000);
    lifetime = setTimeout(() => stop('resident_lifetime_exhausted'), 60000);
    identity = setInterval(() => { if (!live()) stop('resident_identity_changed'); }, 20);
    await new Promise((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', yes); });
    if (stopped || !live()) throw Error();
    child.stdin.end(canonical({ version: dynamicRoots ? 'local-agent-root-boot-v1' : 'local-agent-resident-boot-v1',
      port: server.address().port, bootRef, key: key.toString('hex') })+'\n');
  } catch { stop('resident_boot_failed'); throw Error('resident_boot_failed'); }
  const boot = Object.freeze({ enabled: true, ready, bootExit, attach, retire,
    cancel: lease => { const row = rows.get(lease); return row ? parents.cancel(row.owner) : { ok: false, code: 'resident_session_denied' }; },
    close: () => { if (!stopped) expectedClose = true; stop(); },
    status: () => Object.freeze({ stopped, code: code || 'resident_ready', authenticated, childClosed, bootClosed,
      openSockets: sockets.size, listening: server.listening, pending: pending !== null, queued, waiters: sleeps.size,
      dynamicRoots, offered: offers.size, attached: rows.size, sessionPending: [...rows.values()].filter(row => !row.closed && !row.exited).length,
      sessionUnknown: [...rows.values()].filter(row => !row.closed && row.exited).length,
      cleanupFailed: cleanupFailed || issuer?.status().cleanupFailed === true, sent, received,
      productionReady: false, formalAgentConnected: false }) });
  bootBindings.set(boot, { parents, rows, live: () => !stopped && live() });
  return boot;
}
function privateResidentBinding(boot, lease, parents, owner) {
  const source = bootBindings.get(boot), row = source?.rows.get(lease);
  return source && row && source.parents === parents && source.live() && row.owner === owner && !row.closed
    && !row.signal.aborted && parents.authority(owner).ok ? row.binding : null;
}
module.exports = { createResidentBoot, privateResidentBinding };
