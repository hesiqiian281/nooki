'use strict';
const crypto = require('node:crypto');
const { readWebRequestScopeBinding, webDocumentTarget } = require('./computer-web-request-scope');
const { bindingKey, TTL_MS, MAX_ELEMENTS } = require('./computer-web-semantic-refs');
const { classifyComputerTarget } = require('./computer-assist-policy');
const { waitForComputerPreparation } = require('./computer-task-preparation');
const SCOPES = new WeakMap(), USED = new WeakSet();
const EVIDENCE = new WeakMap();
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const textValid = text => typeof text === 'string' && text.isWellFormed() && text.length <= 280
  && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text);

// A separate, MAIN-only editing grant. Network/read/model booleans are NOT this grant.
// It permits one temporary offline page/document, never live site writes or submits.
function createWebFormDraftAuthorizer({ confirm, current, now = Date.now } = {}) {
  if (typeof confirm !== 'function' || typeof current !== 'function') throw Error('invalid_draft_authorizer');
  let pending = false, nativePending = 0;
  async function authorize(networkScope) {
    const binding = readWebRequestScopeBinding(networkScope);
    if (!binding || webDocumentTarget(networkScope, 'search') || pending || nativePending || USED.has(networkScope) || current() !== true) return null;
    pending = true; USED.add(networkScope);
    const controller = new AbortController();
    const live = () => {
      let valid = false;
      try { valid = !controller.signal.aborted && current() === true && networkScope.live() && now() < binding.expiresAtMs; } catch { /* refuse */ }
      if (!valid) controller.abort(); return valid;
    };
    const off = networkScope.onRevoked(() => controller.abort());
    let scope;
    try {
      const approved = await waitForComputerPreparation(signal => {
        nativePending++;
        return Promise.resolve().then(() => live() && confirm(Object.freeze({
        operation: 'web-local-form-draft', ...binding, localDraftOnly: true,
        input: true, networkWrites: false, submit: false, pageScripts: false, existingFieldValues: false,
        maxTextUnits: 280, maxWrites: binding.maxSteps,
        }), { signal })).finally(() => { nativePending--; });
      }, { controller, expiresAtMs: binding.expiresAtMs, current: live, now });
      if (approved !== true || !live()) { controller.abort(); return null; }
      const row = { networkScope, pageId: null, documentKey: null, writes: 0, maxWrites: binding.maxSteps, live, off };
      scope = Object.freeze({ kind: 'web-local-form-draft', live, revoke: () => { controller.abort(); off(); },
        onRevoked: listener => { controller.signal.addEventListener('abort', listener, { once: true });
          return () => controller.signal.removeEventListener('abort', listener); } });
      SCOPES.set(scope, row); return scope;
    } catch { controller.abort(); return null; }
    finally { pending = false; if (!scope) off(); }
  }
  return Object.freeze({ authorize, isBusy: () => pending || nativePending > 0 });
}
function isFormDraftScope(scope, networkScope) {
  const row = SCOPES.get(scope); return Boolean(row && row.networkScope === networkScope && row.live());
}
function createDraftEvidence(scope, networkScope, binding, textUnits, now = Date.now) {
  if (!draftBinding(scope, networkScope, binding) || !Number.isInteger(textUnits) || textUnits < 0 || textUnits > 280) return null;
  const evidence = Object.freeze({ kind: 'local-form-draft-evidence' });
  EVIDENCE.set(evidence, { scope, networkScope, binding: Object.freeze({ ...binding }), textUnits, atMs: now() });
  return evidence;
}
function takeDraftEvidence(evidence, { scope, networkScope, binding, now = Date.now }) {
  const row = EVIDENCE.get(evidence); EVIDENCE.delete(evidence);
  if (!row || row.scope !== scope || row.networkScope !== networkScope || !draftBinding(scope, networkScope, binding)
    || JSON.stringify(row.binding) !== JSON.stringify(binding) || now() < row.atMs || now() - row.atMs >= TTL_MS) return null;
  return Object.freeze({ ...row.binding, textUnits: row.textUnits, capturedAtMs: row.atMs });
}
const releaseDraftEvidence = evidence => EVIDENCE.delete(evidence);
function claimFormDraftPage(scope, networkScope, pageId) {
  const row = SCOPES.get(scope);
  if (!isFormDraftScope(scope, networkScope) || row.pageId !== null || !/^[a-f0-9]{48}$/.test(pageId || '')) return false;
  row.pageId = pageId; return true;
}
function draftBinding(scope, networkScope, binding, bind = false) {
  const row = SCOPES.get(scope), key = bindingKey(binding, networkScope), task = readWebRequestScopeBinding(networkScope);
  if (!isFormDraftScope(scope, networkScope) || !key || !task || binding.generation < 1 || binding.generation > 40
    || binding.pageId !== row.pageId || binding.url !== task.url) return false;
  if (bind && row.documentKey === null) row.documentKey = key;
  return row.documentKey === key;
}

// Fixed page-side inspection. Never read .value, serialize DOM, or accept selectors from a model.
function hasSensitiveDraftDocument() {
  return Boolean(document.querySelector('iframe,input[type=password],input[type=file],input[autocomplete="one-time-code"],input[autocomplete^="cc-"],[data-private],[data-sensitive]'));
}
function describeDraftField(element) {
  // A wrapping label's textContent includes textarea/default option contents.
  // Walk only bounded label text nodes, excluding all controls and hidden text.
  const labelText = root => {
    const stack = [{ node: root, depth: 0 }]; let text = '', visited = 0;
    while (stack.length && text.length <= 120 && visited++ < 200) {
      const { node, depth } = stack.pop();
      if (node.nodeType === 3) { text += String(node.nodeValue || '').slice(0, 121 - text.length); continue; }
      if (node.nodeType !== 1 || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'SCRIPT', 'STYLE', 'TEMPLATE', 'OPTION', 'OUTPUT', 'DATALIST'].includes(node.tagName)
        || node.hidden || node.getAttribute('aria-hidden') === 'true') continue;
      if (depth >= 20 || node.childNodes.length > 200) return '\u0000';
      const children = node.childNodes;
      for (let index = Math.min(children.length, 200) - 1; index >= 0; index--) stack.push({ node: children[index], depth: depth + 1 });
    }
    return stack.length ? '\u0000' : text;
  };
  const box = element.getBoundingClientRect(), style = getComputedStyle(element);
  const tag = element.tagName?.toLowerCase(), type = tag === 'textarea' ? 'textarea' : String(element.type || '').toLowerCase();
  const baseLabel = String(element.getAttribute('aria-label') || [...(element.labels || [])].map(labelText).join(' ').trim()
    || element.getAttribute('placeholder') || '').trim().slice(0, 121);
  const legend = element.closest?.('fieldset')?.querySelector(':scope > legend');
  const legendStyle = legend && getComputedStyle(legend);
  const groupLabel = legend && legendStyle.display !== 'none' && legendStyle.visibility === 'visible' && legendStyle.opacity !== '0'
    ? labelText(legend).trim() : '';
  const label = (baseLabel && groupLabel ? `${groupLabel} / ${baseLabel}` : baseLabel).slice(0, 121);
  const identity = JSON.stringify([element.id, element.getAttribute('name'), element.getAttribute('autocomplete'), element.maxLength]);
  const sensitive = /password|passcode|one.time|\botp\b|credit|card|cvv|cc-|token|secret|verification|身份证|密码|验证码|支付|付款/i.test(label + identity);
  return { tag, type, label, identity, sensitive,
    visible: element.isConnected === true && box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0
      && box.left < innerWidth && box.top < innerHeight && style.visibility === 'visible' && style.display !== 'none' && style.opacity !== '0',
    enabled: element.disabled === false && element.getAttribute('aria-disabled') !== 'true',
    editable: element.readOnly === false && element.getAttribute('aria-readonly') !== 'true' };
}
function validDraftDescriptor(value) {
  return exact(value, ['tag', 'type', 'label', 'identity', 'sensitive', 'visible', 'enabled', 'editable'])
    && (value.tag === 'input' && ['text', 'search'].includes(value.type) || value.tag === 'textarea' && value.type === 'textarea')
    && typeof value.label === 'string' && value.label.trim() === value.label && value.label.length > 0 && value.label.length <= 120
    && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value.label)
    && typeof value.identity === 'string' && value.identity.length <= 1024
    && value.sensitive === false && value.visible === true && value.enabled === true && value.editable === true
    && classifyComputerTarget({ label: value.label }) === 'allow';
}
async function collectDraftFields(page) {
  const handles = []; let retained = false;
  try {
    if (!page || page.isClosed() || page.frames().length !== 1 || await page.evaluate(hasSensitiveDraftDocument)) throw Error('draft_document_denied');
    const locator = page.locator('input,textarea');
    const count = await locator.count();
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_ELEMENTS) throw Error('draft_field_limit');
    for (let index = 0; index < count; index++) {
      const handle = await locator.nth(index).elementHandle(); if (!handle) throw Error('draft_field_changed'); handles.push(handle);
    }
    if (page.isClosed() || page.frames().length !== 1 || await page.evaluate(hasSensitiveDraftDocument)) throw Error('draft_document_changed');
    retained = true;
    return { ok: true, rows: handles.map(handle => ({ handle })), release: async () => {
      await Promise.all(handles.splice(0).map(handle => handle.dispose().catch(() => {})));
    } };
  } catch { return { ok: false, code: 'draft_fields_denied' }; }
  finally { if (!retained) await Promise.all(handles.map(handle => handle.dispose().catch(() => {}))); }
}
const readDraftField = handle => handle.evaluate(describeDraftField);
const draftValueMatches = (element, text) => element.isConnected === true && element.value === text;

function createFormDraftStore({ scope, networkScope, readBinding, readElement = readDraftField, now = Date.now } = {}) {
  let active = null, busy = false, epoch = 0;
  const clear = () => { epoch++; active = null; };
  async function observe(rows) {
    if (busy) return { ok: false, code: 'busy' };
    clear(); busy = true; const started = now(), issuedEpoch = epoch;
    try {
      const before = await readBinding();
      if (!draftBinding(scope, networkScope, before, true) || !Array.isArray(rows) || rows.length > MAX_ELEMENTS) throw Error('draft_scope_denied');
      const candidates = [], seen = new Set();
      for (const row of rows) {
        if (!exact(row, ['handle']) || !row.handle || seen.has(row.handle)) throw Error('draft_fields_denied'); seen.add(row.handle);
        const descriptor = await readElement(row.handle);
        if (validDraftDescriptor(descriptor)) candidates.push({ handle: row.handle, descriptor: Object.freeze({ ...descriptor }) });
      }
      if (issuedEpoch !== epoch || now() - started >= TTL_MS || !draftBinding(scope, networkScope, await readBinding())) throw Error('draft_document_changed');
      const counts = new Map(); for (const row of candidates) counts.set(row.descriptor.label, (counts.get(row.descriptor.label) || 0) + 1);
      const snapshotRef = crypto.randomBytes(24).toString('hex'), items = new Map();
      const elements = candidates.map((row, index) => {
        const ref = index + 1, ambiguous = counts.get(row.descriptor.label) !== 1; items.set(ref, { ...row, ambiguous });
        return Object.freeze({ ref, kind: 'draft-field', name: row.descriptor.label, ambiguous, actionAvailable: !ambiguous });
      });
      active = { snapshotRef, items, epoch: issuedEpoch, expiresAtMs: Math.min(started + TTL_MS, readWebRequestScopeBinding(networkScope).expiresAtMs) };
      return Object.freeze({ ok: true, snapshotRef, expiresAtMs: active.expiresAtMs, elements: Object.freeze(elements),
        localDraftOnly: true, networkWrites: false, submitted: false, goalVerified: false });
    } catch { clear(); return { ok: false, code: 'draft_observation_denied' }; }
    finally { busy = false; }
  }
  async function consume(raw) {
    if (busy || !active) return null;
    const snapshot = active; active = null; // Burn even malformed/expired attempts.
    if (!exact(raw, ['snapshotRef', 'ref', 'text']) || raw.snapshotRef !== snapshot.snapshotRef || !Number.isInteger(raw.ref)
      || !textValid(raw.text) || snapshot.epoch !== epoch || now() >= snapshot.expiresAtMs) return null;
    const text = raw.text, ref = raw.ref; busy = true;
    try {
      const before = await readBinding(), row = snapshot.items.get(ref), grant = SCOPES.get(scope);
      if (!row || row.ambiguous || !draftBinding(scope, networkScope, before) || grant.writes >= grant.maxWrites) return null;
      const descriptor = await readElement(row.handle);
      if (!validDraftDescriptor(descriptor) || JSON.stringify(descriptor) !== JSON.stringify(row.descriptor)
        || descriptor.tag === 'input' && /[\r\n]/.test(text) || /\r/.test(text)
        || snapshot.epoch !== epoch || now() >= snapshot.expiresAtMs || !draftBinding(scope, networkScope, await readBinding())) return null;
      grant.writes++;
      return Object.freeze({ handle: row.handle, text, descriptor: row.descriptor, binding: Object.freeze({ ...before }) });
    } catch { return null; }
    finally { busy = false; }
  }
  return Object.freeze({ observe, consume, clear });
}
module.exports = { createWebFormDraftAuthorizer, isFormDraftScope, claimFormDraftPage, draftBinding,
  createDraftEvidence, takeDraftEvidence, releaseDraftEvidence,
  collectDraftFields, describeDraftField, hasSensitiveDraftDocument, readDraftField, draftValueMatches,
  createFormDraftStore, validDraftDescriptor, textValid };
