'use strict';
// Host-private object identity only. No serialized PID/nonce is ownership proof.
const proofs = new WeakMap();
function issueAuditOwnerProof(owner, actualExit) {
  if (!owner || typeof owner !== 'object' || !(actualExit instanceof Promise)) throw Error('audit_owner_invalid');
  const proof = Object.freeze(Object.create(null));
  proofs.set(proof, { owner, actualExit });
  return proof;
}
function auditOwnerExit(proof, owner) {
  const row = proof && proofs.get(proof);
  return row?.owner === owner ? row.actualExit : null;
}
module.exports = { issueAuditOwnerProof, auditOwnerExit };
