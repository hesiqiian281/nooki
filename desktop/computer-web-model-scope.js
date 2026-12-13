'use strict';
const { readWebRequestScopeBinding, allowsWebDocumentURL, webDocumentTarget } = require('./computer-web-request-scope');
const { BASE } = require('./computer-web-bing-search');
const { normalizeOwnedDraftRecipient, exact, REF } = require('./computer-owned-draft-model-protocol');
const { waitForComputerPreparation } = require('./computer-task-preparation');
const SCOPES = new WeakSet(), TICKETS = new WeakMap(), USED_NETWORK = new WeakSet();
const same = (a, b) => a && b && ['recipient', 'model', 'revision'].every(key => a[key] === b[key]);
const CONTENT = Object.freeze(['task', 'public-plan', 'semantic-link-metadata', 'finite-task-answer']);
const { isFormDraftScope } = require('./computer-web-form-draft');
const { readWebSiteBinding, matchesWebSiteNetwork } = require('./computer-web-site-scope');
const { isSiteInputScope } = require('./computer-web-site-input');
const { isSitePreparationScope } = require('./computer-web-site-preparation');
const { PREPARE } = require('./computer-web-capabilities');
const { MAX_READS, MAX_CHARS, MAX_BYTES, MAX_TOTAL_CHARS, MAX_TOTAL_BYTES } = require('./computer-web-public-content');

// Authority only. The main-only coordinator validates bounded packets and pins
// the actual backend revision; a JSON copy is not model-upload permission.
// Never attach this scope to a renderer, ordinary coordinate broker, or DOM.
function createWebModelAuthorizer({ confirm, current, readRecipient, now = Date.now, combineReadConsent = false } = {}) {
  if (![confirm, current, readRecipient, now].every(fn => typeof fn === 'function')) throw Error('invalid_web_model_authorizer');
  let active = null, pendingConfirm = 0; const used = new Set();
  const recipient = () => { try { return normalizeOwnedDraftRecipient(readRecipient()); } catch { return null; } };
  const hostCurrent = () => { try { return current() === true; } catch { return false; } };
  function cancel() { active?.controller.abort(); }
  async function authorize(raw) {
    const fields = ['requestId', 'networkScope', 'recipient'];
    for (const key of ['publicContent', 'searchResults', 'draftScope', 'siteScope', 'siteFields', 'siteInputScope', 'sitePreparationScope']) if (Object.hasOwn(raw || {}, key)) fields.push(key);
    if (active || pendingConfirm || !exact(raw, fields)
        || (Object.hasOwn(raw, 'publicContent') && typeof raw.publicContent !== 'boolean')
        || (Object.hasOwn(raw, 'searchResults') && typeof raw.searchResults !== 'boolean')
        || (Object.hasOwn(raw, 'siteFields') && (typeof raw.siteFields !== 'boolean' || !Object.hasOwn(raw, 'siteScope')))
        || (Object.hasOwn(raw, 'siteInputScope') && (raw.siteFields !== true || !isSiteInputScope(raw.siteInputScope, raw.siteScope, raw.networkScope)))
        || (Object.hasOwn(raw, 'sitePreparationScope') && !isSitePreparationScope(raw.sitePreparationScope, raw.siteScope, raw.networkScope, raw.siteInputScope))
        || (raw.searchResults === true && raw.publicContent === true)
        || (Object.hasOwn(raw, 'draftScope') && (!isFormDraftScope(raw.draftScope, raw.networkScope) || raw.publicContent === true || raw.searchResults === true))
        || (Object.hasOwn(raw, 'siteScope') && (!matchesWebSiteNetwork(raw.siteScope, raw.networkScope) || raw.publicContent === true
          || raw.searchResults === true || Object.hasOwn(raw, 'draftScope')))
        || typeof raw.requestId !== 'string' || !REF.test(raw.requestId)
        || used.has(raw.requestId) || used.size >= 4096 || USED_NETWORK.has(raw.networkScope)) return null;
    const binding = readWebRequestScopeBinding(raw.networkScope), pinned = normalizeOwnedDraftRecipient(raw.recipient);
    if (!binding || raw.requestId !== binding.requestId || !pinned || !same(pinned, recipient()) || !hostCurrent()) return null;
    const siteBinding = raw.siteScope && readWebSiteBinding(raw.siteScope);
    if (siteBinding && ['requestId', 'url', 'expiresAtMs'].some(key => siteBinding[key] !== binding[key])) return null;
    const searchURL = webDocumentTarget(raw.networkScope, 'search');
    if (raw.searchResults === true && (binding.url !== BASE || !searchURL)) return null;
    used.add(raw.requestId); USED_NETWORK.add(raw.networkScope);
    const network = raw.networkScope, controller = new AbortController();
    const publicContent = raw.publicContent === true;
    const searchResults = raw.searchResults === true;
    const siteScope = raw.siteScope, siteObservation = Boolean(siteBinding), siteFields = raw.siteFields === true;
    const siteInputScope = raw.siteInputScope, siteInput = isSiteInputScope(siteInputScope, siteScope, network);
    const sitePreparationScope = raw.sitePreparationScope;
    const sitePreparation = isSitePreparationScope(sitePreparationScope, siteScope, network, siteInputScope);
    const draftScope = raw.draftScope, formDraft = isFormDraftScope(draftScope, network);
    const localRead = combineReadConsent === true && (publicContent || searchResults);
    const searchLimits = searchResults ? Object.freeze({ query: new URL(searchURL).searchParams.get('q'), url: searchURL,
      maxResults: 10, maxReads: 2, maxChars: 4000, maxBytes: 12000, maxTotalChars: 8000, maxTotalBytes: 24000,
      externalNavigation: false }) : null;
    const content = formDraft ? Object.freeze(['task', 'public-plan', 'finite-task-answer', 'bounded-draft-field-labels', 'own-draft-text'])
      : searchResults ? Object.freeze(['task', 'public-plan', 'finite-task-answer', 'bounded-bing-search-results'])
      : publicContent ? Object.freeze([...CONTENT, 'bounded-public-content'])
      : siteFields ? Object.freeze([...CONTENT, 'bounded-ordinary-field-labels', ...(siteInput ? ['own-site-input-text'] : []),
        ...(sitePreparation ? [PREPARE.contentCategory] : [])]) : CONTENT;
    const contentLimits = publicContent ? Object.freeze({ maxReads: MAX_READS, maxChars: MAX_CHARS, maxBytes: MAX_BYTES,
      maxTotalChars: MAX_TOTAL_CHARS, maxTotalBytes: MAX_TOTAL_BYTES }) : null;
    const state = { controller, scope: null, off: null }; active = state;
    const live = () => {
      const valid = !controller.signal.aborted && hostCurrent() && network.live()
        && (!formDraft || isFormDraftScope(draftScope, network))
        && (!siteObservation || Boolean(readWebSiteBinding(siteScope)))
        && (!siteInput || isSiteInputScope(siteInputScope, siteScope, network))
        && (!sitePreparation || isSitePreparationScope(sitePreparationScope, siteScope, network, siteInputScope))
        && now() < binding.expiresAtMs && same(pinned, recipient()) === true;
      // A witnessed lock/config/deadline change is terminal, even if a later
      // read happens to match again. It is never implicit re-authorization.
      if (!valid) controller.abort(); return valid;
    };
    const off = network.onRevoked(() => controller.abort());
    state.off = off;
    try {
      const approved = await waitForComputerPreparation(signal => {
        pendingConfirm++;
        return Promise.resolve().then(() => live() && confirm(Object.freeze({ operation: 'web-semantic-model-upload',
          ...binding, ...pinned, content, publicContent, contentLimits, localRead, ...(formDraft ? { formDraft: true } : {}), ...(searchResults ? { searchResults, searchLimits } : {}), maxRequests: binding.maxSteps + 2,
          ...(siteObservation ? { siteObservation: true, siteFields, ...(siteInput ? { siteInput: true } : {}),
            ...(sitePreparation ? { sitePreparation: true } : {}) } : {}),
          modelUpload: true, screenshots: false, rawDOM: false, fieldValues: false,
          cookies: false, input: false, chatHistory: false, longTermMemory: false }), { signal }))
          .finally(() => { pendingConfirm--; });
      }, { controller, expiresAtMs: binding.expiresAtMs, current: live, now });
      if (approved !== true || !live()) { controller.abort(); return null; }
      let claimed = false, count = 0, inflight = null;
      const ids = new Set();
      const scope = Object.freeze({ kind: 'web-semantic-model-scope', live,
        allowsSiteObservation: (candidate = siteScope) => candidate === siteScope && siteObservation && live(),
        allowsSiteFields: (candidate = siteScope) => candidate === siteScope && siteObservation && siteFields && live(),
        allowsSiteInput: (candidate = siteInputScope) => candidate === siteInputScope && siteInput && live(),
        allowsSitePreparation: (candidate = sitePreparationScope) => candidate === sitePreparationScope && sitePreparation && live(),
        allowsFormDraft: (candidate = network) => candidate === network && formDraft && live(),
        allowsLocalRead: (candidate = network) => candidate === network && localRead && live(),
        allowsPublicContent: (candidate = network) => candidate === network && publicContent && live(),
        allowsSearchResults: (candidate = network) => candidate === network && searchResults && live(),
        claimTransport: () => { if (claimed || !live()) return false; claimed = true; return true; },
        issue(fields) {
          if (!live() || !claimed || inflight || !exact(fields, ['requestId', 'sequence', 'url', 'recipient'])
              || typeof fields.requestId !== 'string' || !REF.test(fields.requestId) || ids.has(fields.requestId)
              || !Number.isSafeInteger(fields.sequence) || fields.sequence !== count + 1
              || count >= binding.maxSteps + 2 || !allowsWebDocumentURL(network, fields.url)
              || !same(pinned, normalizeOwnedDraftRecipient(fields.recipient))) {
            controller.abort(); return null;
          }
          count++; ids.add(fields.requestId);
          const ticket = Object.freeze({ kind: 'web-semantic-model-ticket' }); inflight = ticket;
          TICKETS.set(ticket, { live, used: false, settled: false,
            binding: Object.freeze({ taskRequestId: binding.requestId, task: binding.task,
              expiresAtMs: binding.expiresAtMs, origin: binding.origin, url: fields.url,
              requestId: fields.requestId, sequence: fields.sequence, ...pinned, content, publicContent, contentLimits,
              ...(searchResults ? { searchResults, searchLimits } : {}) }),
            settle: () => { if (inflight === ticket) inflight = null; } });
          return ticket;
        },
        revoke: () => controller.abort(),
        diagnostics: () => Object.freeze({ requests: count, maxRequests: binding.maxSteps + 2,
          pending: Boolean(inflight), live: live() }) });
      state.scope = scope; SCOPES.add(scope); return scope;
    } catch { controller.abort(); return null; }
    finally {
      // Keep the live grant as owner; cancelled native confirmation remains
      // visible in pendingConfirm until its real promise settles.
      if (!state.scope) { off(); if (active === state) active = null; }
    }
  }
  return Object.freeze({ authorize, cancel, diagnostics: () => Object.freeze({ pendingConfirm,
    active: Boolean(active?.scope?.live()), pending: Boolean(active?.scope?.diagnostics().pending) }),
    release: () => { if (active?.scope && !active.scope.live() && !active.scope.diagnostics().pending && !pendingConfirm) {
      active.off?.(); active = null;
    } } });
}
function isWebModelScope(scope) { return !!scope && SCOPES.has(scope); }
function takeWebModelTicket(ticket) {
  const row = TICKETS.get(ticket);
  if (!row || row.used || row.settled || !row.live()) return null;
  row.used = true; return row.binding;
}
// Only the trusted transport calls this after its actual provider promise has
// settled. Cancellation alone is not settlement and cannot free shared busy.
function settleWebModelTicket(ticket) {
  const row = TICKETS.get(ticket);
  if (!row || row.settled) return false;
  row.settled = true; row.settle(); return true;
}
module.exports = { createWebModelAuthorizer, isWebModelScope, takeWebModelTicket, settleWebModelTicket };
