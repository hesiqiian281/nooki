'use strict';
const channels = new WeakMap();

// Private opt-in adapter, not an app HTTP route. Only an already owned child
// receives the ephemeral key, via stdin. stdout/stderr are never protocol data.
async function createLocalAgentBootChannel(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  const { child, isCurrent } = options;
  const { ChildProcess } = require('node:child_process');
  if (!(child instanceof ChildProcess) || !Number.isInteger(child.pid) || !child.stdin?.writable
      || child.exitCode !== null || child.signalCode !== null || typeof isCurrent !== 'function') throw Error('private_child_invalid');
  const net = require('node:net'), crypto = require('node:crypto');
  const { canonical } = require('./local-agent-runtime/messages.contract');
  const { createPrivateAdmission } = require('./local-agent-private-admission');
  const { issueBackendOwnerProof } = require('./local-agent-runtime/backend-owner.contract');
  const version = 'local-agent-private-boot-v1', bootRef = crypto.randomBytes(24).toString('hex'), key = crypto.randomBytes(32);
  const server = net.createServer(), sockets = new Set();
  const { parents, owner, event, lifecycle } = options;
  const issuer = createPrivateAdmission({ enabled: true, parents, lifecycle, backend: child,
    getBackend: () => live() ? child : null, bootRef, key });
  let stopped = false, ownerClosed = false, authenticated = false, active = null, sent = 0, received = 0, pending = null;
  let backendTracked = false, expectedClose = false;
  let readyYes, readyNo, stopReason = '', startupTimer, identityTimer, unsubscribe, signal, proof, parentRef;
  const ready = new Promise((yes, no) => { readyYes = yes; readyNo = no; });
  ready.catch(() => {}); // caller may still be awaiting bootstrap construction
  let exitYes;
  const ownerExit = new Promise(yes => { exitYes = yes; });
  const live = () => { try { return isCurrent(child) === true && child.exitCode === null && child.signalCode === null; } catch { return false; } };
  function stop(reason = 'private_channel_closed') {
    if (stopped) return;
    stopped = true; stopReason = reason; clearTimeout(startupTimer); clearInterval(identityTimer);
    if (backendTracked && !expectedClose) parents.revoke(owner, 'owner_exited_unknown');
    issuer.close(); key.fill(0); proof = null;
    signal?.removeEventListener('abort', onParentStop);
    if (unsubscribe) { const remove = unsubscribe; unsubscribe = null; try { remove(); } catch { stopReason = 'private_cleanup_failed'; } }
    readyNo(Error(reason));
    if (pending) { clearTimeout(pending.timer); pending.no(Error(reason)); pending = null; }
    for (const socket of sockets) socket.destroy();
    server.close(); // no child.kill(): channel loss is not actual child exit
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
  }
  function onChildError() { stop('private_child_failed'); }
  function onStdinError() { stop('private_boot_failed'); }
  function onParentStop() { stop('private_parent_revoked'); }
  child.on('error', onChildError); child.stdin.on('error', onStdinError);
  child.once('close', (code, signal) => {
    ownerClosed = true; stop('private_child_closed');
    child.removeListener('error', onChildError); child.stdin.removeListener('error', onStdinError);
    exitYes(Object.freeze({ code, clean: code === 0 && signal === null }));
  });
  function encode(kind, payload) {
    if (sent >= 1024) throw Error('private_channel_limit');
    const frame = { version, bootRef, direction: 'main', sequence: ++sent, kind, payload };
    const mac = crypto.createHmac('sha256', key).update(version + '\n' + canonical(frame)).digest('hex');
    return canonical({ frame, mac }) + '\n';
  }
  function decode(raw) {
    const v = JSON.parse(raw), f = v?.frame;
    if (canonical(v) !== raw || Object.keys(v).sort().join() !== 'frame,mac' || !f
        || Object.keys(f).sort().join() !== 'bootRef,direction,kind,payload,sequence,version'
        || f.version !== version || f.bootRef !== bootRef || f.direction !== 'backend'
        || !Number.isInteger(f.sequence) || f.sequence !== received + 1 || f.sequence > 1024
        || typeof v.mac !== 'string' || !/^[a-f0-9]{64}$/.test(v.mac)) throw Error();
    const expected = crypto.createHmac('sha256', key).update(version + '\n' + canonical(f)).digest();
    if (!crypto.timingSafeEqual(expected, Buffer.from(v.mac, 'hex'))) throw Error();
    received++; return f;
  }
  server.on('connection', socket => {
    if (stopped || active || !live()) { socket.destroy(); return; }
    active = socket; sockets.add(socket); let buffer = Buffer.alloc(0);
    socket.on('close', () => { sockets.delete(socket); stop('private_connection_lost'); });
    socket.on('error', () => stop('private_connection_failed'));
    socket.on('data', data => {
      if (stopped) return;
      buffer = Buffer.concat([buffer, data]);
      if (buffer.length > 16385 || !live()) { stop('private_frame_denied'); return; }
      let at;
      while ((at = buffer.indexOf(10)) >= 0 && !stopped) {
        try {
          const raw = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, at)); buffer = buffer.subarray(at + 1);
          const f = decode(raw);
          if (!authenticated) {
            if (f.kind !== 'ready' || Object.keys(f.payload).join() !== 'parentRef'
                || typeof f.payload.parentRef !== 'string' || !/^[a-f0-9]{48}$/.test(f.payload.parentRef)) throw Error();
            authenticated = true; parentRef = f.payload.parentRef; clearTimeout(startupTimer); server.close(); readyYes(Object.freeze(f.payload));
          } else {
            if (f.kind !== 'reply' || !pending || f.payload.requestSequence !== pending.sequence
                || Object.keys(f.payload).sort().join() !== 'requestSequence,result') throw Error();
            const item = pending; pending = null; clearTimeout(item.timer); item.yes(f.payload.result);
          }
        } catch { stop('private_frame_denied'); }
      }
    });
  });
  server.on('error', () => stop('private_listener_failed'));
  let binding;
  try {
    proof = issuer.issue(owner, event);
    if (!parents.retainBackendOwner(owner, issueBackendOwnerProof(owner, child, ownerExit)).ok) throw Error('private_backend_owner_denied');
    backendTracked = true;
    const claim = JSON.parse(proof).payload;
    binding = Object.freeze(Object.fromEntries(['runId', 'bootRef', 'generation'].map(k => [k, claim[k]])));
    signal = parents.authority(owner).signal;
    signal.addEventListener('abort', onParentStop, { once: true });
    unsubscribe = lifecycle.subscribeSafety(onParentStop);
    if (stopped && typeof unsubscribe === 'function') {
      const remove = unsubscribe; unsubscribe = null; remove();
    }
    if (typeof unsubscribe !== 'function' || signal.aborted || stopped) throw Error();
  } catch { stop('private_parent_denied'); throw Error('private_parent_denied'); }
  startupTimer = setTimeout(() => stop('private_boot_timeout'), 4000);
  identityTimer = setInterval(() => { if (!live()) stop('private_identity_changed'); }, 20);
  await new Promise((resolve, reject) => {
    server.once('error', () => reject(Error('private_listener_failed')));
    server.listen(0, '127.0.0.1', resolve);
  });
  if (!live() || stopped) { stop('private_identity_changed'); throw Error('private_identity_changed'); }
  const port = server.address().port;
  child.stdin.end(canonical({ version, port, bootRef, key: key.toString('hex'), parentProof: proof }) + '\n');
  function request(operation, payload) {
    if (stopped || !authenticated || pending || !live()) return Promise.reject(Error('private_request_denied'));
    let raw;
    try { raw = encode('request', { operation, payload }); } catch { stop('private_frame_denied'); return Promise.reject(Error('private_frame_denied')); }
    return new Promise((yes, no) => {
      pending = { yes, no, sequence: sent, timer: setTimeout(() => stop('private_reply_lost'), 1000) };
      try { active.write(raw); } catch { stop('private_connection_failed'); }
    });
  }
  const channel = Object.freeze({ enabled: true, bootRef, binding, ready, request, ownerExit, close: () => stop(),
    closeAfterSettlement: () => {
      if (stopped || !parents.expectBackendOwnerClose(owner).ok) return false;
      expectedClose = true; stop(); return true;
    },
    admit: () => request('admit', { parentRef, proof }),
    status: () => Object.freeze({ stopped, authenticated, ownerClosed, pending: pending !== null,
      openSockets: sockets.size, listening: server.listening, sent, received, code: stopReason || 'ready' }) });
  channels.set(channel, { parents, owner, binding });
  return channel;
}
function privateBootBinding(channel, parents, owner) {
  const row = channel && channels.get(channel);
  return row?.parents === parents && row.owner === owner ? row.binding : null;
}
module.exports = { createLocalAgentBootChannel, privateBootBinding };
