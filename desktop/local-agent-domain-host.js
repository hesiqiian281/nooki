'use strict';

// Private host management only. No normal app/preload import, spawn, DB path,
// account alias, automatic reconnect or new-store fallback.
const publications = new WeakMap(), claims = new Map(), children = new WeakSet();
const VERSION = 'local-agent-domain-host-v1';

function createDomainHostPublication(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false });
  if (typeof options.keyLookup !== 'function') throw Error('domain_publication_ports_invalid');
  const handle = Object.freeze(Object.create(null));
  publications.set(handle, { lookup: options.keyLookup, proofs: new Map() });
  return handle;
}
function identity(value) { return value !== null && typeof value === 'object'; }
function claim(publication, proof, child) {
  const source = publications.get(publication);
  if (!source || !identity(proof)) throw Error('domain_publication_denied');
  function key() {
    const v = source.lookup(proof);
    if (!v || Object.keys(v).sort().join() !== 'account,pool' || !identity(v.account) || !identity(v.pool)) throw Error();
    return v;
  }
  let pin;
  try { pin = key(); } catch { throw Error('domain_publication_denied'); }
  const old = source.proofs.get(proof);
  if (old && (old.failed || old.account !== pin.account || old.pool !== pin.pool)) {
    old.failed = true; throw Error('domain_publication_changed');
  }
  if (!old && source.proofs.size >= 128) throw Error('domain_publication_capacity');
  const row = old || { account: pin.account, pool: pin.pool, failed: false };
  source.proofs.set(proof, row);
  const previous = claims.get(pin.account);
  if (previous?.has(pin.pool) || children.has(child)) throw Error('domain_host_already_claimed');
  if ([...claims.values()].reduce((n, v) => n + v.size, 0) >= 128) throw Error('domain_publication_capacity');
  const pools = previous || new Map(); pools.set(pin.pool, { child }); claims.set(pin.account, pools);
  children.add(child); // lifetime tombstone, including failed boot or actual exit
  return () => {
    if (row.failed) throw Error('domain_publication_changed');
    try {
      const now = key();
      if (now.account !== row.account || now.pool !== row.pool) throw Error();
    } catch { row.failed = true; throw Error('domain_publication_changed'); }
  };
}

async function createDomainHostChannel(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false });
  const { ChildProcess } = require('node:child_process');
  const { isPrivateParentFactory } = require('./local-agent-runtime/parent.contract');
  const { child, parents, owner, event, lifecycle, isCurrent, publication, domainProof } = options;
  if (child instanceof ChildProcess && children.has(child)) throw Error('domain_host_already_claimed');
  if (!(child instanceof ChildProcess) || child.exitCode !== null || child.signalCode !== null || !Number.isInteger(child.pid)
      || !child.stdin?.writable || !child.stdout || !child.stderr || !isPrivateParentFactory(parents)
      || typeof isCurrent !== 'function' || typeof lifecycle?.documentLease !== 'function') throw Error('domain_host_ports_invalid');
  const stdio = [child.stdin, child.stdout, child.stderr];
  const verifyClaim = claim(publication, domainProof, child);
  let stopped = false, channel, admitted = false, pending = false, requests = [], code = 'starting', authoritySignal;
  let originalModelSlots = 0;
  const tickets = new Set(), used = new Set(), dispatched = new Set();
  function stop(reason) {
    if (stopped) return;
    stopped = true; code = reason;
    authoritySignal?.removeEventListener('abort', onAuthorityLost);
    parents.cancel(owner); channel?.close();
  }
  function onAuthorityLost() { stop('domain_host_authority_lost'); }
  function live(c) {
    try {
      verifyClaim();
      return c === child && isCurrent(child) === true && child.exitCode === null && child.signalCode === null
        && child.stdin === stdio[0] && child.stdout === stdio[1] && child.stderr === stdio[2];
    } catch { return false; }
  }
  function guard() {
    try {
      const a = parents.authority(owner);
      if (stopped || !live(child) || !a.ok || a.signal.aborted || a.remainingMs <= 0
          || !parents.matchesHostIdentity(owner, lifecycle.documentLease(event), child)) throw Error();
      originalModelSlots = a.modelSlotsUsed;
      return a;
    } catch { stop('domain_host_authority_lost'); throw Error('domain_host_authority_lost'); }
  }
  try {
    authoritySignal = guard().signal;
    authoritySignal.addEventListener('abort', onAuthorityLost, { once: true });
    const { createLocalAgentBootChannel } = require('./local-agent-boot-channel');
    channel = await createLocalAgentBootChannel({ enabled: true, child, parents, owner, event, lifecycle, isCurrent: live });
  } catch { stop('domain_host_boot_denied'); throw Error('domain_host_boot_denied'); }
  channel.ownerExit.then(() => stop('domain_host_owner_closed'), () => stop('domain_host_owner_unknown'));
  const ready = channel.ready.then(() => { guard(); code = 'ready'; return Object.freeze({ code: 'ready' }); },
    () => { stop('domain_host_boot_denied'); throw Error('domain_host_boot_denied'); });
  ready.catch(() => {});
  async function admission() {
    guard();
    if (admitted || pending) throw Error('domain_host_admission_denied');
    pending = true;
    try {
      await ready; guard();
      // Existing issuer proof belongs to the exact original parent and child.
      const result = await channel.admit();
      guard();
      if (result?.code !== 'domain_admitted' || result.domainVersion !== VERSION || !Array.isArray(result.requests)
          || result.requests.length < 1 || result.requests.length > 8 || new Set(result.requests).size !== result.requests.length
          || result.requests.some(r => typeof r !== 'string' || !/^[a-f0-9]{48}$/.test(r))
          || Object.keys(result).sort().join() !== 'code,domainVersion,requests') throw Error();
      admitted = true; requests = [...result.requests]; code = 'domain_admitted';
      return Object.freeze({ code, requests: Object.freeze([...requests]) });
    } catch { stop('domain_host_admission_denied'); throw Error('domain_host_admission_denied'); }
    finally { pending = false; }
  }
  async function request(op, ref) {
    guard();
    if (!admitted || pending || typeof ref !== 'string' || !/^[a-f0-9]{48}$/.test(ref)
        || !['reserve', 'dispatch', 'cancel'].includes(op)
        || (op === 'reserve' ? !requests.includes(ref) || used.has(ref) : !tickets.has(ref))
        || op === 'dispatch' && dispatched.has(ref)) throw Error('domain_host_request_denied');
    pending = true;
    let work;
    try {
      const peer = await channel.ready;
      guard(); // waiting for ready consumes the ORIGINAL deadline/authority
      if (op === 'reserve') used.add(ref);
      if (op === 'dispatch') {
        dispatched.add(ref);
        // This consumes an ORIGINAL model slot for the intent, never a new budget.
        // No provider is present: ACK settlement is not provider settlement.
        if (!parents.consumeModelSlot(owner).ok) throw Error();
        originalModelSlots++;
      }
      work = channel.request('domain', { parentRef: peer.parentRef, op, ref });
      if (op === 'dispatch' && !parents.retain(owner, 'model', work).ok) throw Error();
      const result = await work;
      guard();
      if (op === 'reserve' && result?.code === 'reserved') {
        if (Object.keys(result).sort().join() !== 'code,ticketRef' || typeof result.ticketRef !== 'string'
            || !/^[a-f0-9]{48}$/.test(result.ticketRef)) throw Error();
        tickets.add(result.ticketRef);
      } else if (!result || Object.keys(result).join() !== 'code'
          || !({ reserve: ['journal_exhausted', 'journal_usage_unknown', 'journal_capacity'],
            dispatch: ['dispatched', 'journal_dispatch_denied'], cancel: ['cancelled', 'unknown', 'expired'] })[op].includes(result.code)) throw Error();
      return Object.freeze({ ...result });
    } catch {
      work?.catch(() => {}); stop('domain_host_result_unknown'); throw Error('domain_host_result_unknown');
    } finally { pending = false; }
  }
  return Object.freeze({ enabled: true, ready, admit: admission, request,
    close: () => stop('domain_host_closed'), ownerExit: channel.ownerExit,
    status: () => Object.freeze({ code, stopped, admitted, pending, originalModelSlots,
      transport: channel.status(), productionDiscoveryImplemented: false, globalHardLimitGuaranteed: false }) });
}

module.exports = { createDomainHostPublication, createDomainHostChannel };
