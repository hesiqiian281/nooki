'use strict';
// Pure private identity bridge, parallel to audit-owner.contract. The trusted
// transport validates ChildProcess and observes close; this module does no IO.
const proofs = new WeakMap();
function issueBackendOwnerProof(owner, backend, actualExit) {
  if (!owner || typeof owner !== 'object' || !backend || typeof backend !== 'object'
      || !(actualExit instanceof Promise)) throw Error('backend_owner_invalid');
  const proof = Object.freeze(Object.create(null));
  proofs.set(proof, { owner, backend, actualExit });
  return proof;
}
function backendOwnerExit(proof, owner, backend) {
  const row = proof && proofs.get(proof);
  return row?.owner === owner && row.backend === backend ? row.actualExit : null;
}
module.exports = { issueBackendOwnerProof, backendOwnerExit };
