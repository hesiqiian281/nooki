'use strict';
const admittedOwners = new WeakSet();

// Trusted host-to-backend metadata only. Never exported through preload/IPC.
// The boot key must arrive through a private authenticated bootstrap, not a
// renderer option, environment variable, app-token substitute or model output.
function createPrivateAdmission(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  const { parents, lifecycle, backend, getBackend, bootRef, key } = options;
  const { isPrivateParentFactory } = require('./local-agent-runtime/parent.contract');
  if (!isPrivateParentFactory(parents) || !lifecycle || typeof lifecycle.documentLease !== 'function'
      || typeof lifecycle.subscribeSafety !== 'function' || !backend || typeof getBackend !== 'function'
      || typeof bootRef !== 'string' || !/^[a-f0-9]{48}$/.test(bootRef)
      || !Buffer.isBuffer(key) || key.length !== 32) throw Error('admission_ports_invalid');
  const { createHmac, randomBytes } = require('node:crypto');
  const { canonical } = require('./local-agent-runtime/messages.contract');
  const secret = Buffer.from(key);
  let closed = false, issued = 0, unsubscribe, cleanupFailed = false;
  const registrations = new Set();
  function close() {
    closed = true; secret.fill(0);
    if (unsubscribe) {
      const remove = unsubscribe; unsubscribe = null;
      try { remove(); } catch { cleanupFailed = true; }
    }
  }
  try {
    unsubscribe = lifecycle.subscribeSafety(() => close());
    if (typeof unsubscribe !== 'function') throw Error();
    if (closed) close();
  } catch { secret.fill(0); throw Error('admission_subscription_failed'); }
  function issue(owner, event, registration) {
    if (closed || issued >= 64 || admittedOwners.has(owner)) throw Error('admission_denied');
    let frame, authority, currentBackend;
    try { frame = lifecycle.documentLease(event); authority = parents.authority(owner); currentBackend = getBackend(); }
    catch { throw Error('admission_denied'); }
    if (!frame || currentBackend !== backend || !parents.matchesHostIdentity(owner, frame, backend)
        || !authority.ok || authority.signal.aborted || authority.stepsUsed || authority.modelSlotsUsed
        || authority.remainingMs <= 0) throw Error('admission_denied');
    let registered, registeredBinding, expiresAtMs = authority.expiresAtMs, remainingMs = Math.min(30000, authority.remainingMs);
    if (registration !== undefined) {
      const { exact } = require('./local-agent-runtime/policy.contract');
      if (!exact(registration, ['binding', 'expiresAtMs'])
          || Object.values(Object.getOwnPropertyDescriptors(registration)).some(d => d.get || d.set)
          || !exact(registration.binding, ['bootRef', 'runId', 'generation'])
          || Object.values(Object.getOwnPropertyDescriptors(registration.binding)).some(d => d.get || d.set)) throw Error('admission_registration_denied');
      registeredBinding = { ...registration.binding };
      if (registeredBinding.bootRef !== bootRef || typeof registeredBinding.runId !== 'string' || !/^[a-f0-9]{48}$/.test(registeredBinding.runId)
          || !Number.isSafeInteger(registeredBinding.generation) || registeredBinding.generation < 1 || registeredBinding.generation > 1000000
          || !Number.isSafeInteger(registration.expiresAtMs) || registration.expiresAtMs <= 0) throw Error('admission_registration_denied');
      registered = canonical(registeredBinding);
      if (registrations.has(registered)) throw Error('admission_registration_denied');
      expiresAtMs = Math.min(expiresAtMs, registration.expiresAtMs);
      remainingMs = Math.min(remainingMs, expiresAtMs-Date.now());
      if (remainingMs <= 0) throw Error('admission_registration_denied');
    }
    issued++;
    const payload = { admissionVersion: 'local-agent-admission-v1', bootRef, runId: registeredBinding?.runId || randomBytes(24).toString('hex'),
      generation: registeredBinding?.generation || issued, nonce: randomBytes(24).toString('hex'), recipientRevision: authority.recipient.revision,
      policyRevision: authority.policyRevision, networkRevision: authority.networkRevision,
      expiresAtMs, remainingMs,
      localSteps: 1, modelSlots: 2 };
    const mac = createHmac('sha256', secret).update('local-agent-admission-v1\n' + canonical(payload)).digest('hex');
    // Any issued proof consumes this owner's admission even if its reply is lost.
    // No retry/renewal factory may turn that unknown acceptance into fresh budget.
    admittedOwners.add(owner);
    if (registered) registrations.add(registered);
    return canonical({ payload, mac });
  }
  return Object.freeze({ enabled: true, issue, close, status: () => Object.freeze({ closed, issued, cleanupFailed }) });
}
module.exports = { createPrivateAdmission };
