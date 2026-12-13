'use strict';
const crypto = require('node:crypto');
const { frameKey } = require('./computer-window-lease');
const { sameAppIdentity } = require('./windows-app-identity');
const { sameRect } = require('./computer-window-target');
const { isSensitiveComputerTarget } = require('./computer-assist-policy');
const TOKEN = /^[a-f0-9]{48}$/;
const textValid = text => typeof text === 'string' && text.trim() && text.length <= 280
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text);

// Main-process-only evidence and single-use write consent. No image/text/clipboard storage.
function createComputerTextFlow({ scopes, expiresAtMs, now = Date.now }) {
  if (!(scopes instanceof Map) || scopes.size !== 2 || !Number.isFinite(expiresAtMs) || expiresAtMs <= now()) return null;
  const receipts = new Map(); let pending = null, closed = false;
  const live = () => !closed && now() < expiresAtMs && [...scopes.values()].every(scope => scope.lease.live());
  function source(appRef, targetRef) {
    const row = receipts.get(appRef);
    return live() && appRef !== targetRef && scopes.has(targetRef) && row && now() < row.expiresAtMs ? row : null;
  }
  function record(appRef, binding, generation) {
    const scope = scopes.get(appRef), lease = binding?.v2Lease;
    if (!live() || !scope || lease !== scope.lease || !Number.isSafeInteger(generation) || generation < 0
        || !sameAppIdentity(scope.identity, binding.v2Identity) || !lease.inputProof()) return false;
    const proof = lease.inputProof(), current = lease.get().current;
    if (binding.handle !== current.handle || binding.title !== current.title || binding.dpi !== current.dpi
        || !sameRect(binding.windowRect, current.windowRect) || !sameRect(binding.clientRect, current.clientRect)) return false;
    const row = Object.freeze({ receiptId: crypto.randomBytes(24).toString('hex'), appRef, binding, generation,
      capturedAtMs: now(), expiresAtMs: Math.min(now() + 60000, expiresAtMs), title: current.title,
      frame: frameKey({ root: lease.root, target: current, ownerChain: proof.ownerChain }) });
    receipts.set(appRef, row); return true;
  }
  function matches(row, snapshot, identity) {
    return Boolean(row && live() && receipts.get(row.appRef) === row && now() < row.expiresAtMs
      && snapshot?.ok && snapshot.target.visible && snapshot.target.enabled && !snapshot.password && !snapshot.truncated
      && sameAppIdentity(scopes.get(row.appRef).identity, identity)
      && [snapshot.target.title, ...snapshot.labels].every(label => !isSensitiveComputerTarget({ label }))
      // A verbatim transfer is approved against one document; a title-only change still swaps what is under the
      // same handle, so this one path keeps the title in its identity even though frameKey no longer carries it.
      && snapshot.target.title === row.title && frameKey(snapshot) === row.frame);
  }
  function signature(fields, row) {
    if (!row || !TOKEN.test(fields?.requestId) || !TOKEN.test(fields.snapshotToken)
        || !Number.isSafeInteger(fields.generation) || fields.generation < 0
        || !Number.isInteger(fields.ref) || fields.ref < 1 || fields.ref > 250 || !textValid(fields.text)
        || fields.sourceAppRef !== row.appRef || !source(fields.sourceAppRef, fields.targetAppRef)) return '';
    return crypto.createHash('sha256').update(JSON.stringify([row.receiptId, fields.sourceAppRef, fields.targetAppRef,
      fields.requestId, fields.generation, fields.snapshotToken, fields.ref, fields.text])).digest('hex');
  }
  function propose(fields) {
    const row = source(fields.sourceAppRef, fields.targetAppRef), digest = signature(fields, row);
    if (!digest || pending) return null;
    pending = Object.freeze({ digest, row }); return pending;
  }
  function consume(proposal, fields) {
    const owned = pending && pending === proposal;
    pending = null; // Even a rejected attempt cannot retain approval for a retry.
    return Boolean(owned && live() && proposal.digest === signature(fields, proposal.row)
      && receipts.get(proposal.row.appRef) === proposal.row);
  }
  function observe(appRef, state) {
    const row = receipts.get(appRef), scope = scopes.get(appRef);
    if (!row || row.binding.handle !== scope?.lease.root.handle) return;
    if (!state.alive || !state.visible || state.locked || state.title !== row.binding.title || state.dpi !== row.binding.dpi
        || !sameRect(state.windowRect, row.binding.windowRect) || !sameRect(state.clientRect, row.binding.clientRect)) receipts.delete(appRef);
  }
  return Object.freeze({ live, record, source, matches, propose, consume, observe,
    clear() { closed = true; receipts.clear(); pending = null; } });
}
module.exports = { createComputerTextFlow };
