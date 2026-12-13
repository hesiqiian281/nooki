'use strict';
// Private SESSION settlement proof, deliberately distinct from child exit.
// Only the resident transport may supply its authenticated scoped observer.
const proofs = new WeakMap();
function issueSessionOwnerProof(owner, backend, actualSettlement) {
  if (!owner || typeof owner !== 'object' || !backend || typeof backend !== 'object'
      || !(actualSettlement instanceof Promise)) throw Error('session_owner_invalid');
  const proof = Object.freeze(Object.create(null));
  proofs.set(proof, { owner, backend, actualSettlement });
  return proof;
}
function sessionOwnerExit(proof, owner, backend) {
  const row = proof && proofs.get(proof);
  return row?.owner === owner && row.backend === backend ? row.actualSettlement : null;
}
module.exports = { issueSessionOwnerProof, sessionOwnerExit };
