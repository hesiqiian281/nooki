'use strict';
const crypto = require('node:crypto');
const { normalizeWebResource } = require('./computer-resource-authorization');
const { classifyComputerTarget } = require('./computer-assist-policy');
const { isWebRequestScope, allowsWebDocumentURL } = require('./computer-web-request-scope');
const TOKEN = /^[a-f0-9]{48}$/, MAX_ELEMENTS = 60, TTL_MS = 15000;
const text = value => typeof value === 'string' && value.trim().length >= 1 && value.length <= 120
  && !/[\u0000-\u001f\u007f]/.test(value);
const allowedURL = (url, scope) => scope === undefined ? !!url && normalizeWebResource(url) === url
  : isWebRequestScope(scope) && allowsWebDocumentURL(scope, url);
function bindingKey(value, scope) {
  if (!value || Object.keys(value).sort().join(',') !== 'documentId,generation,pageId,url'
      || typeof value.pageId !== 'string' || typeof value.documentId !== 'string'
      || !TOKEN.test(value.pageId) || !TOKEN.test(value.documentId) || !Number.isSafeInteger(value.generation) || value.generation < 0
      || !allowedURL(value.url, scope)) return null;
  return JSON.stringify([value.pageId, value.documentId, value.generation, value.url]);
}
function semanticDescriptor(raw, pageURL, scope) {
  if (!allowedURL(pageURL, scope)) return null;
  if (!raw || Object.keys(raw).sort().join(',') !== 'disabled,href,kind,label,sensitive,visible'
      || !['link', 'searchbox'].includes(raw.kind) || !text(raw.label) || typeof raw.href !== 'string'
      || typeof raw.visible !== 'boolean' || typeof raw.disabled !== 'boolean' || typeof raw.sensitive !== 'boolean') return null;
  if (!raw.visible || raw.disabled || raw.sensitive || classifyComputerTarget({ label: raw.label }) !== 'allow') return null;
  if (raw.kind === 'searchbox') return raw.href === '' ? Object.freeze({ kind: raw.kind, label: raw.label, href: '' }) : null;
  const href = allowedURL(raw.href, scope) ? raw.href : null;
  if (!href || new URL(href).origin !== new URL(pageURL).origin) return null;
  return Object.freeze({ kind: raw.kind, label: raw.label, href });
}

// Host-only handles stay private. JSON metadata and copied tokens cannot substitute
// for a current document/element. The store itself cannot click/type/navigate.
function createSemanticReferenceStore({ readBinding, readElement, now = Date.now, scope } = {}) {
  if (typeof readBinding !== 'function' || typeof readElement !== 'function') throw Error('invalid_semantic_store');
  let active = null, epoch = 0, busy = false;
  function clear() { epoch++; active = null; }
  async function observe(rows) {
    if (busy) return { ok: false, code: 'busy' };
    clear();
    if (!Array.isArray(rows) || rows.length > MAX_ELEMENTS || rows.some(row => !row || Object.keys(row).join(',') !== 'handle' || !row.handle))
      return { ok: false, code: 'truncated_elements' };
    busy = true; const started = now(), issuedEpoch = epoch;
    try {
      const before = await readBinding(), key = bindingKey(before, scope);
      if (!key) return { ok: false, code: 'invalid_document' };
      const candidates = [], handles = new Set();
      for (const row of rows) {
        if (handles.has(row.handle)) return { ok: false, code: 'duplicate_handle' };
        handles.add(row.handle);
        const descriptor = semanticDescriptor(await readElement(row.handle), before.url, scope);
        if (descriptor) candidates.push({ handle: row.handle, descriptor });
      }
      if (epoch !== issuedEpoch || bindingKey(await readBinding(), scope) !== key || now() - started >= TTL_MS)
        return { ok: false, code: 'document_changed' };
      const counts = new Map();
      for (const row of candidates) { const key = row.descriptor.kind + ':' + row.descriptor.label;
        counts.set(key, (counts.get(key) || 0) + 1); }
      const snapshotRef = crypto.randomBytes(24).toString('hex'), items = new Map(), elements = [];
      candidates.forEach((row, index) => {
        const ambiguous = counts.get(row.descriptor.kind + ':' + row.descriptor.label) > 1;
        const ref = index + 1; items.set(ref, { ...row, ambiguous });
        elements.push(Object.freeze({ ref, kind: row.descriptor.kind, name: row.descriptor.label,
          ambiguous, actionAvailable: false })); // R3a has no navigation or filling executor.
      });
      active = { key, items, snapshotRef, expiresAtMs: started + TTL_MS, epoch: issuedEpoch };
      return Object.freeze({ ok: true, snapshotRef, expiresAtMs: active.expiresAtMs,
        elements: Object.freeze(elements), observationOnly: true, goalVerified: false });
    } catch { clear(); return { ok: false, code: 'observation_failed' }; }
    finally { busy = false; }
  }
  async function consume(raw) {
    if (busy || !active || !raw || Object.keys(raw).sort().join(',') !== 'ref,snapshotRef'
        || typeof raw.snapshotRef !== 'string' || raw.snapshotRef !== active.snapshotRef
        || !Number.isInteger(raw.ref) || raw.ref < 1 || raw.ref > MAX_ELEMENTS) return null;
    const snapshot = active; active = null; // Burn before any async validation.
    if (now() >= snapshot.expiresAtMs || snapshot.epoch !== epoch) return null;
    busy = true;
    try {
      const row = snapshot.items.get(raw.ref);
      if (!row || row.ambiguous || bindingKey(await readBinding(), scope) !== snapshot.key) return null;
      const document = await readBinding();
      const current = semanticDescriptor(await readElement(row.handle), document?.url, scope);
      if (!current || JSON.stringify(current) !== JSON.stringify(row.descriptor)
          || bindingKey(await readBinding(), scope) !== snapshot.key || epoch !== snapshot.epoch || now() >= snapshot.expiresAtMs) return null;
      return Object.freeze({ handle: row.handle, kind: current.kind, href: current.href, authority: 'none' });
    } catch { return null; }
    finally { busy = false; }
  }
  return Object.freeze({ observe, consume, clear, diagnostics: () => Object.freeze({
    snapshots: active ? 1 : 0, retainedHandles: active?.items.size || 0, busy, maxElements: MAX_ELEMENTS }) });
}
module.exports = { createSemanticReferenceStore, semanticDescriptor, bindingKey, MAX_ELEMENTS, TTL_MS };
