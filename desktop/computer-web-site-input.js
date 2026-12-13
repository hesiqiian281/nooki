'use strict';
// Main-only ordinary DOM editing. A site/bootstrap or model grant alone is NOT
// input authority; network always remains frozen and no submit tool exists.
const { readWebSiteBinding, matchesWebSiteNetwork } = require('./computer-web-site-scope');
const { describeDraftField, validDraftDescriptor, hasSensitiveDraftDocument, draftValueMatches, textValid } = require('./computer-web-form-draft');
const SCOPES = new WeakMap(), CLAIMED = new WeakSet(), PROOFS = new WeakMap();
const SESSIONS = new WeakMap();
const sameSiteInputNode = (element, prior) => element === prior && element.isConnected === true;
const siteInputForm = element => element.form;
const sameSiteInputForm = (element, form) => element.isConnected === true && element.form === form;
const token = value => typeof value === 'string' && /^[a-f0-9]{48}$/.test(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === fields.slice().sort().join(',');
function createSiteInputScope(scope, networkScope) {
  const binding = readWebSiteBinding(scope);
  if (!binding?.ordinaryInput || !matchesWebSiteNetwork(scope, networkScope) || CLAIMED.has(scope)) return null;
  CLAIMED.add(scope);
  let writes = 0;
  const controller = new AbortController();
  const grant = Object.freeze({ live: () => !controller.signal.aborted && matchesWebSiteNetwork(scope, networkScope),
    revoke: () => { controller.abort(); } });
  const off = scope.onRevoked(() => controller.abort());
  controller.signal.addEventListener('abort', off, { once: true });
  SCOPES.set(grant, { scope, networkScope, signal: controller.signal,
    charge: () => { if (!grant.live() || writes >= binding.maxSteps) return false; writes++; return true; } });
  return grant;
}
function isSiteInputScope(grant, scope, networkScope) {
  const row = SCOPES.get(grant);
  return !!row && row.scope === scope && (networkScope === undefined || row.networkScope === networkScope) && grant.live();
}
function createSiteInputSession({ page, scope, networkScope, inputScope, readBinding, relay, now = Date.now } = {}) {
  if (!isSiteInputScope(inputScope, scope, networkScope) || !page || typeof readBinding !== 'function') throw Error('site_input_denied');
  let snapshot = null, closed = false, busy = false, attempts = 0, owner = null;
  const edits = new Map(), cleanups = new Set(); let editVersion = 0, editsClosed = false, cleanupFailed = false;
  const valid = () => !closed && (!owner || !editsClosed) && isSiteInputScope(inputScope, scope, networkScope)
    && scope.diagnostics().networkPhase === 'frozen' && !relay.diagnostics().failure;
  const release = async rows => { await Promise.all(rows.flatMap(row => [row.handle, ...(row.formHandle ? [row.formHandle] : [])]).map(handle => handle.dispose())); };
  function clearEdits() {
    editsClosed = true; const rows = [...edits.values()]; edits.clear();
    const cleanup = release(rows).catch(() => { cleanupFailed = true; }).finally(() => cleanups.delete(cleanup));
    cleanups.add(cleanup); return cleanup;
  }
  const revokeEdits = () => { void clearEdits(); };
  async function retainEdit(selected, text, binding, formHandle) {
    if (!owner) return;
    if (editsClosed || !valid()) throw Error('site_input_uncertain');
    const key = JSON.stringify([selected.descriptor.identity, selected.descriptor.label]), prior = edits.get(key);
    if (!prior && edits.size >= 16) throw Error('site_input_uncertain');
    if (!formHandle || !await selected.handle.evaluate(sameSiteInputForm, formHandle)
        || prior && (!await selected.handle.evaluate(sameSiteInputNode, prior.handle)
          || !await selected.handle.evaluate(sameSiteInputForm, prior.formHandle))) throw Error('site_input_uncertain');
    if (!valid() || editsClosed) throw Error('site_input_uncertain');
    edits.set(key, { handle: selected.handle, formHandle, descriptor: Object.freeze({ ...selected.descriptor }), text,
      binding: Object.freeze({ ...binding }) }); editVersion++;
    if (prior && prior.handle !== selected.handle) await prior.handle.dispose();
    if (prior) await prior.formHandle.dispose();
    if (!valid() || editsClosed) throw Error('site_input_uncertain');
  }
  async function clear() { const prior = snapshot; snapshot = null; if (prior) await release(prior.rows); }
  const session = Object.freeze({
    async capture({ snapshotRef, expiresAtMs, binding, rows }) {
      await clear();
      if (busy || !valid() || !token(snapshotRef) || !Number.isSafeInteger(expiresAtMs)
          || expiresAtMs <= now() || expiresAtMs > Math.min(now() + 15000, readWebSiteBinding(scope).expiresAtMs)
          || !same(binding, await readBinding()) || !Array.isArray(rows) || rows.length > 60) throw Error('site_input_denied');
      const refs = new Set(), handles = new Set();
      for (const row of rows) {
        if (!exact(row, ['ref', 'handle', 'descriptor']) || !Number.isInteger(row.ref) || row.ref < 1 || row.ref > 60
            || refs.has(row.ref) || !row.handle || handles.has(row.handle) || !validDraftDescriptor(row.descriptor)) throw Error('site_input_denied');
        refs.add(row.ref); handles.add(row.handle);
      }
      if (!valid()) throw Error('site_input_denied');
      snapshot = { snapshotRef, expiresAtMs, binding: { ...binding }, rows: rows.map(row => ({ ...row, descriptor: { ...row.descriptor } })) };
    },
    clear,
    async fill(args) {
      if (busy) throw Error('site_input_denied');
      const saved = snapshot; snapshot = null; // every attempt burns this lease
      if (!saved) throw Error('site_input_denied');
      busy = true; attempts++; let started = false, inputLease = null, formHandle = null;
      try {
        if (!valid() || !exact(args, ['snapshotRef', 'ref', 'text']) || args.snapshotRef !== saved.snapshotRef
            || !Number.isInteger(args.ref) || !textValid(args.text) || /\r/.test(args.text)
            || now() >= saved.expiresAtMs || !same(saved.binding, await readBinding())) throw Error('site_input_denied');
        const selected = saved.rows.find(row => row.ref === args.ref);
        if (!selected || saved.rows.filter(row => row.descriptor.label === selected.descriptor.label).length !== 1
            || selected.descriptor.tag === 'input' && /\n/.test(args.text)
            || await page.evaluate(hasSensitiveDraftDocument)) throw Error('site_input_denied');
        // Re-enumerate to reject newly duplicated labels; original handle must
        // still be connected, so replacement nodes cannot inherit a token.
        const locator = page.locator('input,textarea'), count = await locator.count();
        if (!Number.isSafeInteger(count) || count < 1 || count > 60) throw Error('site_input_denied');
        let matches = 0;
        for (let index = 0; index < count; index++) {
          const handle = await locator.nth(index).elementHandle();
          if (!handle) throw Error('site_input_denied');
          try { const value = await handle.evaluate(describeDraftField);
            if (validDraftDescriptor(value) && value.label === selected.descriptor.label) matches++;
          } finally { await handle.dispose(); }
        }
        const current = await selected.handle.evaluate(describeDraftField);
        if (matches !== 1 || !validDraftDescriptor(current) || !same(current, selected.descriptor)
            || !valid() || now() >= saved.expiresAtMs || !same(saved.binding, await readBinding())
            || !SCOPES.get(inputScope).charge()) throw Error('site_input_denied');
        if (owner) {
          const handle = await selected.handle.evaluateHandle(siteInputForm);
          formHandle = handle.asElement();
          if (!formHandle) { await handle.dispose(); throw Error('site_input_denied'); }
          if (!valid() || now() >= saved.expiresAtMs || !same(saved.binding, await readBinding())
              || !same(selected.descriptor, await selected.handle.evaluate(describeDraftField))
              || now() >= saved.expiresAtMs || !valid()) throw Error('site_input_denied');
        }
        inputLease = relay.beginInput(inputScope);
        if (!inputLease || !valid()) throw Error('site_input_denied');
        started = true;
        await selected.handle.fill(args.text, { timeout: Math.max(1, Math.min(1500, saved.expiresAtMs - now(), scope.remainingMs())) });
        if (!valid() || !same(saved.binding, await readBinding()) || await page.evaluate(hasSensitiveDraftDocument)
            || !same(selected.descriptor, await selected.handle.evaluate(describeDraftField))
            || !await selected.handle.evaluate(draftValueMatches, args.text) || now() >= saved.expiresAtMs || !valid()) throw Error('site_input_uncertain');
        await retainEdit(selected, args.text, saved.binding, formHandle);
        if (!valid() || now() >= saved.expiresAtMs) throw Error('site_input_uncertain');
        const result = Object.freeze({ ok: true, evidence: Object.freeze({}) });
        PROOFS.set(result.evidence, { inputScope, scope, networkScope, binding: saved.binding,
          expiresAtMs: saved.expiresAtMs, textUnits: args.text.length, used: false });
        return result;
      } catch { if (owner) await clearEdits(); throw Error(started ? 'site_input_uncertain' : 'site_input_denied'); }
      finally { if (inputLease) relay.endInput(inputLease);
        try { const retained = new Set([...edits.values()].map(row => row.handle));
          await release(saved.rows.filter(row => !retained.has(row.handle)));
          if (formHandle && ![...edits.values()].some(row => row.formHandle === formHandle)) await formHandle.dispose();
        } finally { busy = false; } }
    },
    async dispose() { closed = true; inputScope.revoke(); await clear();
      if (owner) { SCOPES.get(inputScope).signal.removeEventListener('abort', revokeEdits); await clearEdits(); }
      await Promise.all([...cleanups]); if (cleanupFailed) throw Error('site_edits_cleanup_failed'); },
  });
  SESSIONS.set(session, { scope, networkScope, inputScope, claim() {
    if (owner || attempts || busy || !valid() || editsClosed) return null;
    // Opt-in before the first write. Ordinary G1 sessions retain no input text.
    owner = Object.freeze({
      async read(reader) {
        if (busy || !valid() || editsClosed || typeof reader !== 'function') throw Error('site_edits_denied');
        busy = true;
        try { const result = await reader(Object.freeze({ version: editVersion,
          rows: Object.freeze([...edits.values()].map(row => Object.freeze({ ...row }))) }));
          if (!valid() || editsClosed) throw Error('site_edits_denied'); return result;
        } catch { await clearEdits(); throw Error('site_edits_denied'); }
        finally { busy = false; }
      },
      dispose: async () => { SCOPES.get(inputScope).signal.removeEventListener('abort', revokeEdits);
        await clearEdits(); await Promise.all([...cleanups]); if (cleanupFailed) throw Error('site_edits_cleanup_failed'); },
      diagnostics: () => Object.freeze({ retained: edits.size, version: editVersion, closed: editsClosed,
        busy: busy || cleanups.size > 0 || cleanupFailed, cleanupPending: cleanups.size, cleanupFailed }),
    });
    SCOPES.get(inputScope).signal.addEventListener('abort', revokeEdits, { once: true });
    return owner;
  } });
  return session;
}
// MAIN-only provenance capability; caller cannot add records or forge a write.
// Its reader callback sees only our own successfully verified text and handles.
function claimSiteInputEdits(session, { scope, networkScope, inputScope } = {}) {
  const row = SESSIONS.get(session);
  return row?.scope === scope && row.networkScope === networkScope && row.inputScope === inputScope
    && isSiteInputScope(inputScope, scope, networkScope) ? row.claim() : null;
}
function takeSiteInputEvidence(result, { inputScope, scope, networkScope, now = Date.now }) {
  const row = PROOFS.get(result?.evidence);
  if (!row || row.used || row.inputScope !== inputScope || row.scope !== scope || row.networkScope !== networkScope
      || !isSiteInputScope(inputScope, scope, networkScope) || now() >= row.expiresAtMs
      || scope.diagnostics().networkPhase !== 'frozen') return null;
  row.used = true; return { ...row.binding, textUnits: row.textUnits, expiresAtMs: row.expiresAtMs };
}
module.exports = { createSiteInputScope, isSiteInputScope, createSiteInputSession, takeSiteInputEvidence, claimSiteInputEdits };
