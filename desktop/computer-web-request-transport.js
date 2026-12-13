'use strict';
const dns = require('node:dns').promises, crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { isWebRequestScope, readWebRequestTicket, issueWebRedirectTicket, allowsBingRedirects,
  webDocumentTarget, MAX_RESPONSE_BYTES, MAX_TOTAL_BYTES } = require('./computer-web-request-scope');
const { MAX_REDIRECTS, classifyBingRedirect, redirectIdentity, redirectHostDiagnostic, isBingHost } = require('./computer-web-redirect-policy');
const { publicAnswers, proxyRoute, proxyEnvironmentMatches } = require('./computer-browser-network');
const { createSemanticBrowserHttpClient, takeBingPinnedResponse, takeBingPinnedRedirect, MAX_HEADER_BYTES } = require('./computer-browser-http');
const { readBingLease, revokeBingLease } = require('./computer-web-bing-lease');
const { createBingDnsResolver } = require('./computer-web-bing-dns');
const { carryTlsFailure, readTlsFailure } = require('./computer-web-tls-diagnostic');
const { tagResponseFailure, readResponseFailure, carryResponseFailure } = require('./computer-web-response-diagnostic');
const PROOFS = new WeakMap(), MAX_FETCH_MS = 15000, MAX_CHUNKS = 512;
// Finite main-only diagnostics: never include resolver errors, addresses,
// credentials, header values or page content in a task failure.
const NETWORK_FAILURES = new Set(['proxy_denied', 'proxy_failed', 'dns_denied', 'dns_failed', 'ticket_invalid',
  'dns_alidns_denied', 'dns_alidns_failed', 'dns_alidns_timeout',
  'invalid_request', 'network_timeout', 'cancelled', 'tls_error', 'tls_identity', 'proxy_error', 'proxy_rejected',
  'request_error', 'request_failed', 'response_error', 'response_aborted', 'invalid_headers', 'response_denied',
  'chunk_invalid', 'body_budget', 'incomplete_body', 'network_changed', 'connection_lease_denied', 'stopped']);
function inspectHeaders(response, redirect = false) {
  const denied = reason => ({ approved: null, diagnostic: tagResponseFailure({}, reason, response?.statusCode) });
  const headers = response?.responseHeaders;
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return denied('invalid_headers');
  if (Object.keys(headers).length > 80) return denied('header_count');
  if (!redirect && response.statusCode !== 200) return denied(Number.isInteger(response.statusCode)
    && response.statusCode >= 300 && response.statusCode < 400 ? 'http_redirect'
    : Number.isInteger(response.statusCode) && response.statusCode >= 400 && response.statusCode < 500 ? 'http_client_error'
      : Number.isInteger(response.statusCode) && response.statusCode >= 500 && response.statusCode < 600 ? 'http_server_error' : 'http_status');
  const entries = Object.entries(headers);
  // Bing legitimately repeats these discarded headers. They are NOT forwarded
  // to fulfill, persisted as cookies, or used to authorize future requests.
  const discardedRepeat = new Set(['set-cookie', 'vary', 'connection']); let count = 0, headerBytes = 0;
  for (const [key, values] of entries) {
    if (!/^[a-z0-9-]+$/i.test(key) || !Array.isArray(values) || !values.length) return denied('invalid_headers');
    if (values.length > (discardedRepeat.has(key.toLowerCase()) ? 16 : 1)) return denied('duplicate_header');
    for (const value of values) {
      if (typeof value !== 'string' || value.length > 1024 || /[\r\n\0]/.test(value)) return denied('header_value');
      count++; headerBytes += Buffer.byteLength(key) + Buffer.byteLength(value) + 4;
      if (count > 80 || headerBytes > MAX_HEADER_BYTES) return denied('header_budget');
    }
  }
  const get = key => entries.filter(([name]) => name.toLowerCase() === key);
  if ((!redirect && get('location').length) || get('refresh').length) return denied('redirect_header');
  if (get('content-disposition').length) return denied('download_header');
  const encoding = get('content-encoding');
  if (encoding.length) {
    const value = encoding.length === 1 ? encoding[0][1][0].trim().toLowerCase() : '';
    return denied(['gzip', 'br', 'deflate', 'identity'].includes(value) ? 'encoding_' + value : 'encoding_other');
  }
  const type = get('content-type'), length = get('content-length');
  if ((!redirect && (type.length !== 1 || !/^text\/html(?:;\s*charset=utf-8)?$/i.test(type[0][1][0]))) || length.length > 1) return denied('content_type');
  const declared = length.length ? (/^(?:0|[1-9]\d{0,7})$/.test(length[0][1][0]) ? Number(length[0][1][0]) : NaN) : null;
  if (declared !== null && (!Number.isFinite(declared) || declared > MAX_RESPONSE_BYTES)) return denied('content_length');
  return { approved: { declared, headers: Object.freeze({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox" }) } };
}
function approvedHeaders(response) { return inspectHeaders(response).approved; }
function redirectTarget(response, original, current) {
  const inspection = inspectHeaders(response, true);
  if (!inspection.approved) return { ok: false, reason: 'redirect_headers' };
  const locations = Object.entries(response.responseHeaders).filter(([key]) => key.toLowerCase() === 'location');
  if (locations.length !== 1 || locations[0][1].length !== 1) return { ok: false, reason: 'redirect_headers' };
  return { ...classifyBingRedirect(original, current, locations[0][1][0]),
    diagnosticHost: redirectHostDiagnostic(current, locations[0][1][0]) };
}
function takeWebDocumentResponse(result, { scope, id, url } = {}) {
  const proof = PROOFS.get(result);
  if (!proof || proof.used || proof.scope !== scope || !scope.live() || proof.id !== id || proof.url !== url
      || proof.released() || result.body.length !== result.bytes
      || crypto.createHash('sha256').update(result.body).digest('hex') !== proof.digest) return null;
  if (proof.leaseLive && !proof.leaseLive()) { result.release(); return null; }
  proof.used = true; const body = Buffer.from(result.body); result.release();
  return Object.freeze({ body, headers: result.headers, goalVerified: false,
    ...(proof.redirect ? { redirect: proof.redirect } : {}) });
}
// R3b1 host-only document transport, not a browser route adapter or model tool.
// Never forwards browser headers/cookies/body. Only a separately consented Bing
// same-origin/query child chain can follow Location in this main-only transport.
function createWebDocumentTransport({ scope, resolveProxy,
  resolveHost = host => dns.lookup(host, { all: true, verbatim: true }),
  openResponse = createSemanticBrowserHttpClient().open, proxyEnvironment = () => process.env, now = Date.now,
  bingDnsEnabled = false, bingDirectLeaseEnabled = false, bingDnsDependencies = {},
  monotonicNow = () => performance.now() } = {}) {
  if (!isWebRequestScope(scope) || ![resolveProxy, resolveHost, openResponse, proxyEnvironment, now, monotonicNow].every(fn => typeof fn === 'function')
      || !scope.live() || !scope.claimTransport()) return null;
  let busy = false, closed = false, totalBytes = 0, pending = 0, active = null, retained = null, off, lastFailure = null;
  let lastTlsDiagnostic = null;
  let lastResponseDiagnostic = null;
  const controller = new AbortController();
  const bingDns = bingDnsEnabled === true ? createBingDnsResolver({ ...bingDnsDependencies, scope, resolveProxy, proxyEnvironment, now, monotonicNow }) : null;
  function close() {
    if (closed) return;
    closed = true; controller.abort(); clearTimeout(deadlineTimer); off?.();
    retained?.release(); retained = null; scope.revoke();
  }
  const deadlineTimer = setTimeout(close, Math.max(1, scope.remainingMs())); deadlineTimer.unref?.();
  off = scope.onRevoked(close);
  async function fetch(raw) {
    if (closed || busy || !scope.live()) { close(); return null; }
    // Copy all scalar fields before waits, reject extra model/header/HTTP fields.
    if (!raw || Object.keys(raw).sort().join(',') !== 'id,mode,url') { close(); return null; }
    const fields = Object.freeze({ id: raw.id, mode: raw.mode, url: raw.url }); let ticket = scope.issue(fields);
    if (!ticket) { close(); return null; }
    retained?.release(); retained = null; busy = true;
    const task = new AbortController(); active = task;
    const deadlineMs = now() + Math.min(MAX_FETCH_MS, scope.remainingMs());
    const monoDeadline = monotonicNow() + Math.min(MAX_FETCH_MS, scope.remainingMs());
    const abort = () => task.abort(); controller.signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, Math.max(1, deadlineMs - now()));
    const live = () => !closed && !task.signal.aborted && scope.live() && now() < deadlineMs && monotonicNow() < monoDeadline;
    let response, responseClosed = false, chunks = [], bytes = 0, success = false, stage = 'request_failed', firstLease, afterLease;
    let currentURL = fields.url, redirectCount = 0;
    const visited = new Set([redirectIdentity(currentURL)]);
    const redirectsAllowed = allowsBingRedirects(scope) && fields.mode === 'search'
      && webDocumentTarget(scope, 'search') === fields.url;
    function bounded(operation, cleanupLate) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const stopped = () => { if (!settled) { settled = true; reject(Error('stopped')); } };
        task.signal.addEventListener('abort', stopped, { once: true });
        if (!live()) { stopped(); task.signal.removeEventListener('abort', stopped); return; }
        pending++;
        Promise.resolve().then(() => { if (!live()) throw Error('stopped'); return operation(); }).then(value => {
          if (settled || !live()) { try { cleanupLate?.(value); } catch { /* discarded owned resource */ }
            if (!settled) { settled = true; reject(Error('stopped')); } return; }
          settled = true; resolve(value);
        }, error => { if (!settled) { settled = true; reject(error); } }).finally(() => {
          pending--; task.signal.removeEventListener('abort', stopped);
        });
      });
    }
    try {
      for (;;) {
      const host = new URL(currentURL).hostname;
      stage = 'proxy_failed';
      const route = proxyRoute(await bounded(() => resolveProxy(currentURL)));
      if (!route || !proxyEnvironmentMatches(route, proxyEnvironment())) throw Error('proxy_denied');
      stage = 'dns_failed';
      const useLease = bingDirectLeaseEnabled === true && !!bingDns && isBingHost(host) && route.kind === 'direct';
      const dnsContext = { ticket, deadlineMs, signal: task.signal };
      const resolveTarget = () => bingDns && isBingHost(host)
        ? bingDns.resolve(host, dnsContext) : resolveHost(host);
      const before = useLease ? await bounded(() => bingDns.resolveLease(host, dnsContext)) : null;
      firstLease = before?.lease;
      const answers = publicAnswers(useLease ? before?.rows : await bounded(resolveTarget));
      if (!answers || !live()) throw Error('dns_denied');
      const firstContext = { ticket, url: currentURL, pin: answers[0], signal: task.signal };
      if (useLease && !readBingLease(firstLease, firstContext)) throw Error('connection_lease_denied');
      if (readWebRequestTicket(ticket)?.scope !== scope) throw Error('ticket_invalid');
      stage = 'request_failed';
      response = await bounded(() => openResponse({ url: currentURL, ticket, pin: answers[0], route,
        ...(useLease ? { lease: firstLease } : {}),
        headers: { Accept: 'text/html', 'Cache-Control': 'no-store' }, deadlineMs, signal: task.signal }), late => late?.close?.());
      const isRedirect = redirectsAllowed && [301, 302, 303, 307, 308].includes(response?.statusCode);
      const next = isRedirect ? redirectTarget(response, fields.url, currentURL) : null;
      if (isRedirect && (!next.ok || visited.has(redirectIdentity(next.url)) || redirectCount >= MAX_REDIRECTS)) {
        lastResponseDiagnostic = tagResponseFailure({}, !next.ok ? next.reason : visited.has(redirectIdentity(next.url)) ? 'redirect_loop' : 'redirect_limit', response.statusCode, next.diagnosticHost);
        throw Error('response_denied');
      }
      const inspection = inspectHeaders(response, isRedirect), approved = inspection.approved;
      lastResponseDiagnostic = inspection.diagnostic || null;
      if (!approved || typeof response?.body?.[Symbol.asyncIterator] !== 'function'
          || typeof response.complete !== 'function' || typeof response.close !== 'function') {
        lastResponseDiagnostic ||= tagResponseFailure({}, 'response_interface', response?.statusCode);
        throw Error('response_denied');
      }
      const iterator = isRedirect ? null : response.body[Symbol.asyncIterator]();
      stage = 'response_error';
      while (!isRedirect) {
        if (useLease && !readBingLease(firstLease, firstContext)) throw Error('connection_lease_denied');
        const part = await bounded(() => iterator.next(), late => { if (Buffer.isBuffer(late?.value)) late.value.fill(0); });
        if (part.done) break;
        if (!Buffer.isBuffer(part.value) || !live()) throw Error('chunk_invalid');
        const chunk = part.value;
        if (chunks.length >= MAX_CHUNKS || bytes + chunk.length > MAX_RESPONSE_BYTES || totalBytes + bytes + chunk.length > MAX_TOTAL_BYTES
            || approved.declared !== null && bytes + chunk.length > approved.declared) { chunk.fill(0); throw Error('body_budget'); }
        bytes += chunk.length; chunks.push(chunk);
      }
      if (!live() || !isRedirect && (response.complete() !== true || approved.declared !== null && bytes !== approved.declared)) throw Error('incomplete_body');
      stage = 'dns_failed';
      const afterBundle = useLease ? await bounded(() => bingDns.resolveLease(host, dnsContext)) : null;
      afterLease = afterBundle?.lease;
      const after = publicAnswers(useLease ? afterBundle?.rows : await bounded(resolveTarget));
      stage = 'proxy_failed';
      const routeAfter = proxyRoute(await bounded(() => resolveProxy(currentURL)));
      if (!after || !useLease && JSON.stringify(after) !== JSON.stringify(answers) || JSON.stringify(routeAfter) !== JSON.stringify(route)
          || !proxyEnvironmentMatches(routeAfter, proxyEnvironment()) || !live()) throw Error('network_changed');
      const afterContext = useLease ? { ...firstContext, pin: after[0] } : null;
      const leaseLive = useLease ? () => !!readBingLease(firstLease, firstContext) && !!readBingLease(afterLease, afterContext) : null;
      if (useLease && (!leaseLive() || !(isRedirect ? takeBingPinnedRedirect : takeBingPinnedResponse)(response, { ...firstContext, lease: firstLease }))) throw Error('connection_lease_denied');
      response.close(); responseClosed = true;
      if (!live() || leaseLive && !leaseLive()) throw Error('stopped');
      if (isRedirect) {
        const child = issueWebRedirectTicket(ticket, next.url);
        if (!child) {
          lastResponseDiagnostic = tagResponseFailure({}, 'redirect_limit', response.statusCode, next.diagnosticHost); throw Error('response_denied');
        }
        revokeBingLease(firstLease); revokeBingLease(afterLease); firstLease = null; afterLease = null;
        ticket = child; currentURL = next.url; visited.add(redirectIdentity(currentURL)); redirectCount++;
        response = null; responseClosed = false;
        continue;
      }
      const body = Buffer.concat(chunks, bytes); totalBytes += bytes; let released = false, leaseTimer;
      const release = () => { if (!released) { released = true; clearTimeout(leaseTimer); body.fill(0);
        revokeBingLease(firstLease); revokeBingLease(afterLease); if (retained === result) retained = null; } };
      const result = Object.freeze({ body, bytes, headers: approved.headers, release, goalVerified: false });
      PROOFS.set(result, { scope, id: fields.id, url: fields.url, used: false, released: () => released,
        ...(redirectCount ? { redirect: Object.freeze({ originalURL: fields.url, fetchedURL: currentURL, redirectCount }) } : {}),
        leaseLive, digest: crypto.createHash('sha256').update(body).digest('hex') });
      if (useLease) {
        leaseTimer = setTimeout(release, Math.max(1, Math.min(readBingLease(firstLease, firstContext)?.remainingMs || 0,
          readBingLease(afterLease, afterContext)?.remainingMs || 0))); leaseTimer.unref?.();
      }
      retained = result; success = true; return result;
      }
    } catch (error) {
      lastFailure = task.signal.aborted || !scope.live() ? 'stopped'
        : NETWORK_FAILURES.has(error?.message) ? error.message : stage;
      lastTlsDiagnostic = lastFailure === 'stopped' ? null : carryTlsFailure(Object.freeze({}), error);
      if (lastFailure !== 'response_denied') lastResponseDiagnostic = null;
      return null;
    }
    finally {
      clearTimeout(timer); controller.signal.removeEventListener('abort', abort);
      try { if (!responseClosed) response?.close?.(); } catch { close(); }
      for (const chunk of chunks) chunk.fill(0);
      chunks = []; busy = false; active = null;
      if (!success) { revokeBingLease(firstLease); revokeBingLease(afterLease); close(); }
    }
  }
  return Object.freeze({ fetch, close, diagnostics: () => carryResponseFailure(carryTlsFailure(Object.freeze({ busy, closed,
    nativePending: pending + (bingDns?.diagnostics().nativePending || 0), totalBytes, retainedBytes: retained?.bytes || 0,
    active: !!active, lastFailure, ...(readTlsFailure(lastTlsDiagnostic) ? { tlsReason: readTlsFailure(lastTlsDiagnostic) } : {}),
    ...(readResponseFailure(lastResponseDiagnostic) || {}) }), lastTlsDiagnostic), lastResponseDiagnostic) });
}
module.exports = { createWebDocumentTransport, takeWebDocumentResponse, approvedHeaders, MAX_FETCH_MS, MAX_CHUNKS };
