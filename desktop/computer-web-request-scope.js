'use strict';
const { normalizeWebResource } = require('./computer-resource-authorization');
const { classifyComputerTarget } = require('./computer-assist-policy');
const { waitForComputerPreparation } = require('./computer-task-preparation');
const SCOPES = new WeakSet(), POLICIES = new WeakMap(), TICKETS = new WeakMap(), TOKEN = /^[a-f0-9]{48}$/;
const DNS_TICKETS = new WeakMap(), DNS_COUNTS = new WeakMap();
const REDIRECT_COUNTS = new WeakMap();
const { MAX_REDIRECTS, classifyBingRedirect, isBingHost } = require('./computer-web-redirect-policy');
const { ALIDNS_URL: BING_DNS_URL, ALIDNS_PIN: BING_DNS_PIN } = require('./computer-web-bing-doh-wire');
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024, MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
function searchURL(base, search) {
  if (normalizeWebResource(base) !== base || !exact(search, ['path', 'query'])
      || typeof search.path !== 'string' || !search.path.startsWith('/') || search.path.startsWith('//')
      || typeof search.query !== 'string' || search.query !== search.query.trim() || !search.query
      || search.query.length > 120 || /[\u0000-\u001f\u007f@:/\\=%]/.test(search.query)
      || /(?:\b(?:otp|api[_ -]?key|bearer|cookie)\b|验证码|身份证|银行卡|手机号|邮箱|(?:\d[ -]?){7,})/i.test(search.query)
      || classifyComputerTarget({ label: search.query }) !== 'allow') return null;
  const origin = new URL(base).origin, target = origin + search.path;
  if (normalizeWebResource(target) !== target) return null;
  const url = new URL(target); url.search = new URLSearchParams({ q: search.query }).toString();
  return url.href;
}
function isWebRequestScope(scope) { return !!scope && SCOPES.has(scope); }
// Main-only metadata lookup. A serialized copy is not network/upload authority.
function readWebRequestScopeBinding(scope) {
  const policy = POLICIES.get(scope);
  return policy && scope.live() ? policy.binding : null;
}
// Trusted host policy lookup only; not itself permission to navigate or send input.
function webDocumentTarget(scope, mode, url) {
  const policy = POLICIES.get(scope);
  if (!policy || !scope.live()) return null;
  if (mode === 'search') return policy.search && (url === undefined || url === policy.search) ? policy.search : null;
  return mode === 'navigate' && !!url && normalizeWebResource(url) === url
    && new URL(url).origin === policy.origin ? url : null;
}
function allowsWebDocumentURL(scope, url) {
  return !!url && (webDocumentTarget(scope, 'navigate', url) === url || webDocumentTarget(scope, 'search', url) === url);
}
// Main-only request authority. This is not a renderer/model capability or page evidence.
function readWebRequestTicket(ticket) {
  const value = TICKETS.get(ticket);
  return value && value.scope.live() ? value : null;
}
function takeWebHttpTicket(ticket, url) {
  const value = readWebRequestTicket(ticket);
  if (!value || value.httpUsed || value.url !== url) return null;
  value.httpUsed = true; return value.url;
}
// Host-only child ticket. A Location/model string cannot by itself authorize
// networking. Child requests share the original scope, physical request quota
// and deadline, and each HTTP/DNS/lease remains single-use.
function issueWebRedirectTicket(parent, target) {
  const grant = readWebRequestTicket(parent), policy = grant && POLICIES.get(grant.scope);
  const root = grant?.root || parent;
  if (!grant?.httpUsed || grant.redirectIssued || !policy?.redirects || grant.mode !== 'search'
      || (REDIRECT_COUNTS.get(root) || 0) >= MAX_REDIRECTS || !policy.canIssueRedirect()
      || !classifyBingRedirect(policy.search, grant.url, target).ok) return null;
  REDIRECT_COUNTS.set(root, (REDIRECT_COUNTS.get(root) || 0) + 1); policy.countRedirect(); grant.redirectIssued = true;
  const ticket = Object.freeze({ kind: 'web-request-ticket' });
  TICKETS.set(ticket, { scope: grant.scope, id: grant.id, url: target, mode: grant.mode, httpUsed: false, root });
  return ticket;
}
function allowsBingRedirects(scope) { return isWebRequestScope(scope) && scope.live() && POLICIES.get(scope)?.redirects === true; }
// Main-only child authority: at most one preflight and one postflight DNS
// request per already-issued Bing document ticket. No domain/query selection.
function issueBingDnsTicket(parent, { deadlineMs, signal, now = Date.now } = {}) {
  const grant = readWebRequestTicket(parent);
  if (!grant || !isBingHost(new URL(grant.url).hostname) || signal?.aborted
      || !signal || typeof signal.addEventListener !== 'function' || typeof now !== 'function'
      || !Number.isFinite(deadlineMs) || deadlineMs <= now() || deadlineMs - now() > 8000
      || deadlineMs > now() + grant.scope.remainingMs() || (DNS_COUNTS.get(parent) || 0) >= 2) return null;
  DNS_COUNTS.set(parent, (DNS_COUNTS.get(parent) || 0) + 1);
  const ticket = Object.freeze({});
  DNS_TICKETS.set(ticket, { parent, scope: grant.scope, signal, deadlineMs, now, used: false });
  return ticket;
}
function readBingDnsTicket(ticket) {
  const value = DNS_TICKETS.get(ticket);
  return value && !value.signal.aborted && value.now() < value.deadlineMs
    && readWebRequestTicket(value.parent)?.scope === value.scope ? value : null;
}
function takeBingDnsHttpTicket(ticket, url, pin) {
  const value = readBingDnsTicket(ticket);
  if (!value || value.used || url !== BING_DNS_URL || pin?.address !== BING_DNS_PIN.address || pin.family !== 4) return null;
  value.used = true; return BING_DNS_URL;
}
function createWebRequestAuthorizer({ confirm, current, now = Date.now, bingRedirectsEnabled = false,
  browserVisibility = 'visible' } = {}) {
  if (!['visible', 'background'].includes(browserVisibility)) throw Error('invalid_browser_visibility');
  if (![confirm, current, now].every(fn => typeof fn === 'function')) throw Error('invalid_web_authorizer');
  let active = null; const used = new Set();
  const hostCurrent = () => { try { return current() === true; } catch { return false; } };
  async function authorize(raw) {
    if (active || !exact(raw, ['requestId', 'task', 'url', 'search', 'maxSteps', 'maxDurationSeconds', 'expiresAtMs'])
        || typeof raw.requestId !== 'string' || !TOKEN.test(raw.requestId) || used.has(raw.requestId) || used.size >= 4096
        || typeof raw.task !== 'string' || !raw.task.trim() || raw.task.length > 1000
        || normalizeWebResource(raw.url) !== raw.url || !raw.url
        || !Number.isInteger(raw.maxSteps) || raw.maxSteps < 1 || raw.maxSteps > 40
        || !Number.isInteger(raw.maxDurationSeconds) || raw.maxDurationSeconds < 1 || raw.maxDurationSeconds > 600
        || !Number.isFinite(raw.expiresAtMs) || raw.expiresAtMs <= now()
        || raw.expiresAtMs > now() + raw.maxDurationSeconds * 1000 || !hostCurrent()) return null;
    const approvedSearch = raw.search === null ? null : searchURL(raw.url, raw.search);
    if (raw.search !== null && !approvedSearch) return null;
    const data = Object.freeze({ ...raw, task: raw.task.trim(), search: raw.search === null ? null : Object.freeze({ ...raw.search }) });
    const redirects = bingRedirectsEnabled === true && raw.url === 'https://www.bing.com/' && raw.search?.path === '/search';
    used.add(data.requestId); const controller = new AbortController(); active = controller;
    const live = () => !controller.signal.aborted && hostCurrent() && now() < data.expiresAtMs;
    try {
      const approved = await waitForComputerPreparation(signal => confirm(Object.freeze({
        operation: 'web-document-requests', ...data, origin: new URL(data.url).origin, searchURL: approvedSearch,
        browser: 'playwright-isolated', visibleBrowser: browserVisibility === 'visible', existingBrowserProfile: false,
        network: true, modelUpload: false, input: false, cookies: false, redirects,
        ...(redirects ? { redirectPolicy: Object.freeze({ kind: 'bing-same-origin-query', maxHops: MAX_REDIRECTS,
          originalQueryUnchanged: true, countsAgainstRequestQuota: true, browserOffline: true }) } : {}),
        maxRequests: data.maxSteps, maxResponseBytes: MAX_RESPONSE_BYTES, maxTotalBytes: MAX_TOTAL_BYTES }), { signal }),
      { controller, expiresAtMs: data.expiresAtMs, current: live, now });
      if (approved !== true || !live()) { controller.abort(); return null; }
      const ids = new Set(); let bound = false, redirectsIssued = 0;
      const scope = Object.freeze({ kind: 'web-document-request-scope', live,
        remainingMs: () => live() ? data.expiresAtMs - now() : 0,
        claimTransport: () => { if (bound || !live()) return false; bound = true; return true; },
        issue(fields) {
          if (!live() || !bound || !exact(fields, ['id', 'url', 'mode']) || typeof fields.id !== 'string'
              || !TOKEN.test(fields.id) || ids.has(fields.id) || ids.size + redirectsIssued >= data.maxSteps) return null;
          if (webDocumentTarget(scope, fields.mode, fields.url) !== fields.url || !fields.url) return null;
          ids.add(fields.id); const ticket = Object.freeze({ kind: 'web-request-ticket' });
          TICKETS.set(ticket, { scope, id: fields.id, url: fields.url, mode: fields.mode, httpUsed: false }); return ticket;
        },
        revoke: () => controller.abort(),
        onRevoked(listener) {
          if (typeof listener !== 'function') throw Error('invalid_listener');
          if (!live()) { controller.abort(); listener(); return () => {}; }
          controller.signal.addEventListener('abort', listener, { once: true });
          if (!live()) controller.abort();
          return () => controller.signal.removeEventListener('abort', listener);
        },
        diagnostics: () => Object.freeze({ issued: ids.size, maxRequests: data.maxSteps,
          ...(redirects ? { redirectsIssued, physicalRequests: ids.size + redirectsIssued } : {}) }) });
      SCOPES.add(scope); POLICIES.set(scope, { origin: new URL(data.url).origin, search: approvedSearch, redirects,
        canIssueRedirect: () => scope.live() && ids.size + redirectsIssued < data.maxSteps,
        countRedirect: () => { redirectsIssued++; },
        binding: Object.freeze({ requestId: data.requestId, task: data.task, url: data.url,
          origin: new URL(data.url).origin, expiresAtMs: data.expiresAtMs,
          maxSteps: data.maxSteps, maxDurationSeconds: data.maxDurationSeconds,
          visibleBrowser: browserVisibility === 'visible' }) }); return scope;
    } catch { controller.abort(); return null; }
    finally { if (active === controller) active = null; }
  }
  return Object.freeze({ authorize, cancel: () => active?.abort() });
}
module.exports = { createWebRequestAuthorizer, isWebRequestScope, readWebRequestTicket,
  issueWebRedirectTicket, allowsBingRedirects,
  takeWebHttpTicket, searchURL, webDocumentTarget, allowsWebDocumentURL, readWebRequestScopeBinding,
  issueBingDnsTicket, readBingDnsTicket, takeBingDnsHttpTicket, BING_DNS_URL, BING_DNS_PIN,
  MAX_RESPONSE_BYTES, MAX_TOTAL_BYTES };
