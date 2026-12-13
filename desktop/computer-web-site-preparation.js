'use strict';
const { isSiteInputScope } = require('./computer-web-site-input');
const { readWebSiteBinding, matchesWebSiteNetwork } = require('./computer-web-site-scope');
const { resolveSyntheticContract } = require('./computer-web-site-contract');
const { bindingKey } = require('./computer-web-semantic-refs');
const SCOPES = new WeakMap(), PROOFS = new WeakMap(), CLAIMED = new WeakSet();
function createSitePreparationScope({ scope, networkScope, inputScope, contract } = {}) {
  const binding = readWebSiteBinding(scope);
  if (!binding || !isSiteInputScope(inputScope, scope, networkScope) || CLAIMED.has(inputScope)
      || !resolveSyntheticContract(binding.url, { contract })) return null;
  CLAIMED.add(inputScope);
  let revoked = false;
  const grant = Object.freeze({ live: () => !revoked && isSiteInputScope(inputScope, scope, networkScope)
    && matchesWebSiteNetwork(scope, networkScope), revoke: () => { revoked = true; } });
  SCOPES.set(grant, { scope, networkScope, inputScope, runner: null });
  return grant;
}
function isSitePreparationScope(candidate, scope, networkScope, inputScope) {
  const row = SCOPES.get(candidate);
  return !!row && row.scope === scope && row.networkScope === networkScope && row.inputScope === inputScope && candidate.live();
}
function createSitePreparationRunner({ preparationScope, transaction, readBinding, now = Date.now } = {}) {
  const row = SCOPES.get(preparationScope);
  if (!row || row.runner || !preparationScope.live() || typeof transaction?.prepare !== 'function' || typeof readBinding !== 'function') throw Error('site_preparation_denied');
  let state = 'idle', summary = null, review = null;
  const runner = Object.freeze({
    canPrepare: () => state === 'idle' && preparationScope.live(),
    isPrepared: () => state === 'prepared' && preparationScope.live(),
    // MAIN-only handoff, never placed on evidence, model packets or renderer.
    review: () => state === 'prepared' && preparationScope.live() && now() < review.expiresAtMs ? review : null,
    diagnostics: () => Object.freeze({ state, ...(summary || {}) }),
    async prepare() {
      if (!runner.canPrepare()) throw Error('site_transaction_not_prepared');
      state = 'preparing'; // consume before await: no concurrent/repeated prepare
      try {
        const preview = await transaction.prepare();
        const binding = await readBinding();
        if (!preparationScope.live() || now() >= preview.expiresAtMs || !binding
            || bindingKey(binding, row.networkScope) !== bindingKey(preview.binding, row.networkScope)) throw Error('site_transaction_not_prepared');
        state = 'prepared'; review = preview;
        summary = { fieldCount: preview.fields.length, formVersion: preview.formVersion,
          expiresAtMs: Math.min(preview.expiresAtMs, now() + 15000) };
        const result = Object.freeze({ ok: true, evidence: Object.freeze({}) });
        PROOFS.set(result, { preparationScope, ...row, binding, used: false,
          capturedAtMs: now(), expiresAtMs: Math.min(preview.expiresAtMs, now() + 15000),
          fieldCount: preview.fields.length, formVersion: preview.formVersion });
        return result;
      } catch { state = 'stopped'; throw Error('site_transaction_not_prepared'); }
    },
  });
  row.runner = runner;
  return runner;
}
function takeSitePreparationEvidence(result, { preparationScope, scope, networkScope, inputScope, now = Date.now } = {}) {
  const row = PROOFS.get(result);
  if (!row || row.used || row.preparationScope !== preparationScope
      || !isSitePreparationScope(preparationScope, scope, networkScope, inputScope)
      || now() < row.capturedAtMs || now() >= row.expiresAtMs) return null;
  row.used = true;
  return Object.freeze({ ...row.binding, capturedAtMs: row.capturedAtMs, expiresAtMs: row.expiresAtMs,
    fieldCount: row.fieldCount, formVersion: row.formVersion });
}
module.exports = { createSitePreparationScope, isSitePreparationScope, createSitePreparationRunner, takeSitePreparationEvidence };
