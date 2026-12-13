'use strict';
// Script/data relay, deliberately NOT the readonly HTML transport. All upstream
// work is main-owned pinned GET; browser cookies, bodies and headers never cross.
const dns = require('node:dns').promises;
const { performance } = require('node:perf_hooks');
const { createHash } = require('node:crypto');
const { isWebSiteScope, readWebSiteBinding, LIMITS, ACCEPT, siteContextOptions } = require('./computer-web-site-scope');
const { publicAnswers, proxyRoute, proxyEnvironmentMatches } = require('./computer-browser-network');
const { createWebSiteHttpClient } = require('./computer-browser-http');
const { isSiteInputScope } = require('./computer-web-site-input');
const PROOFS = new WeakMap();
const MIME = Object.freeze({ document: ['text/html'], script: ['application/javascript', 'text/javascript'],
  stylesheet: ['text/css'], fetch: ['application/json'] });
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
  + "worker-src 'none'; child-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
function responseHeaders(response, type) {
  const raw = response?.responseHeaders;
  if (response?.statusCode !== 200 || !raw || typeof raw !== 'object' || Array.isArray(raw)
      || Object.keys(raw).length > 80 || !Object.hasOwn(MIME, type)) return null;
  const headers = new Map(); let size = 0;
  for (const [name, values] of Object.entries(raw)) {
    const lower = name.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name) || headers.has(lower)
        || !Array.isArray(values) || !values.length || values.length > 16) return null;
    for (const value of values) {
      if (typeof value !== 'string' || /[^\x20-\x7e\t]/.test(value)) return null;
      size += name.length + value.length + 4;
      if (size > 16384) return null;
    }
    if (!['set-cookie', 'vary', 'connection'].includes(lower) && values.length !== 1) return null;
    headers.set(lower, values);
  }
  const contentType = headers.get('content-type')?.[0]?.trim().toLowerCase();
  if (!contentType || !MIME[type].some(mime => contentType === mime
      || contentType === mime + '; charset=utf-8' || contentType === mime + ';charset=utf-8')) return null;
  if (headers.has('content-encoding') && headers.get('content-encoding')[0].toLowerCase() !== 'identity'
      || headers.has('location') || headers.has('refresh') || headers.has('content-disposition')
      || headers.has('transfer-encoding') && headers.get('transfer-encoding')[0].toLowerCase() !== 'chunked'
      || headers.has('content-length') && headers.has('transfer-encoding')) return null;
  const length = headers.get('content-length')?.[0];
  if (length !== undefined && (!/^(0|[1-9][0-9]{0,8})$/.test(length) || Number(length) > LIMITS.maxResponseBytes)) return null;
  return Object.freeze({ declared: length === undefined ? null : Number(length),
    headers: Object.freeze({ 'content-type': contentType, 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      ...(type === 'document' ? { 'content-security-policy': CSP } : {}) }) });
}
function takeWebSiteResponse(result, { scope, url, type } = {}) {
  const proof = PROOFS.get(result);
  if (!proof || proof.used || proof.scope !== scope || !scope.live() || proof.url !== url || proof.type !== type
      || proof.released() || createHash('sha256').update(result.body).digest('hex') !== proof.digest) return null;
  proof.used = true; const body = Buffer.from(result.body); result.release();
  return { body, headers: proof.headers }; // private route ownership; never IPC/model data
}
function createWebSiteTransport({ scope, resolveProxy,
  resolveHost = host => dns.lookup(host, { all: true, verbatim: true }),
  openResponse, httpDependencies = {}, proxyEnvironment = () => process.env,
  now = Date.now, monotonicNow = () => performance.now(), onSettled = () => {} } = {}) {
  if (openResponse === undefined) openResponse = createWebSiteHttpClient({ ...httpDependencies, now }).open;
  if (!isWebSiteScope(scope) || !scope.live()
      || ![resolveProxy, resolveHost, openResponse, proxyEnvironment, now, monotonicNow].every(fn => typeof fn === 'function')
      || !scope.claimRelay()) return null;
  let closed = false, active = 0, pending = 0, totalBytes = 0, lastFailure = null, off, timer;
  const controller = new AbortController(), retained = new Set();
  const notify = () => { try { onSettled(); } catch { /* no authority */ } };
  const fail = reason => { lastFailure ||= reason; close(); };
  function close() {
    if (closed) return;
    closed = true; controller.abort(); clearTimeout(timer); off?.();
    for (const value of [...retained]) value.release();
    scope.revoke();
    notify();
  }
  off = scope.onRevoked(close);
  timer = setTimeout(close, Math.max(1, scope.remainingMs())); timer.unref?.();
  async function fetch(url, type) {
    if (closed || !scope.live()) return null;
    if (active >= LIMITS.maxConcurrent) { fail('site_concurrency_denied'); return null; }
    const ticket = scope.issue(url, type);
    if (!ticket) { fail('site_request_denied'); return null; }
    active++;
    const task = new AbortController(), abort = () => task.abort();
    controller.signal.addEventListener('abort', abort, { once: true });
    const duration = Math.min(15000, scope.remainingMs()), deadlineMs = now() + duration,
      monotonicDeadline = monotonicNow() + duration;
    const timeout = setTimeout(abort, Math.max(1, duration));
    const live = () => !closed && scope.live() && !task.signal.aborted && now() < deadlineMs && monotonicNow() < monotonicDeadline;
    let response, chunks = [], bytes = 0, stage = 'site_request_failed', success = false;
    function bounded(operation, late) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const stopped = () => { if (!settled) { settled = true; reject(Error('stopped')); } };
        task.signal.addEventListener('abort', stopped, { once: true });
        if (!live()) { stopped(); task.signal.removeEventListener('abort', stopped); return; }
        pending++;
        Promise.resolve().then(() => { if (!live()) throw Error('stopped'); return operation(); }).then(value => {
          if (settled || !live()) { try { late?.(value); } catch { /* owned late resource */ }
            if (!settled) { settled = true; reject(Error('stopped')); } return; }
          settled = true; resolve(value);
        }, error => { if (!settled) { settled = true; reject(error); } }).finally(() => {
          pending--; task.signal.removeEventListener('abort', stopped); notify();
        });
      });
    }
    try {
      stage = 'site_proxy_denied';
      const route = proxyRoute(await bounded(() => resolveProxy(url)));
      if (!route || !proxyEnvironmentMatches(route, proxyEnvironment())) throw Error('denied');
      stage = 'site_dns_denied';
      const host = new URL(url).hostname, dnsAnswers = await bounded(() => resolveHost(host)), before = publicAnswers(dnsAnswers);
      // G2-H4-D diagnostics: addresses only (bounded, no page/body content), gated by WHALE_H4D_DIAG=1.
      try { if (process.env.WHALE_H4D_DIAG) process.stderr.write('[H4D-RELAY-DNS] host=' + host + ' answers=' + JSON.stringify(dnsAnswers) + ' filtered=' + JSON.stringify(before) + '\n'); } catch { /* no authority */ }
      if (!before) throw Error('denied');
      stage = 'site_request_failed';
      response = await bounded(() => openResponse({ url, ticket, pin: before[0], route,
        headers: { Accept: ACCEPT[type], 'Cache-Control': 'no-store' }, deadlineMs, signal: task.signal }), late => late?.close?.());
      stage = 'site_response_denied';
      const approved = responseHeaders(response, type);
      if (!approved || typeof response?.body?.[Symbol.asyncIterator] !== 'function'
          || typeof response.complete !== 'function' || typeof response.close !== 'function') throw Error('denied');
      const iterator = response.body[Symbol.asyncIterator]();
      for (;;) {
        const part = await bounded(() => iterator.next(), late => { if (Buffer.isBuffer(late?.value)) late.value.fill(0); });
        if (part.done) break;
        if (!Buffer.isBuffer(part.value)) throw Error('denied');
        const chunk = part.value;
        if (chunks.length >= 512 || bytes + chunk.length > LIMITS.maxResponseBytes
            || totalBytes + chunk.length > LIMITS.maxTotalBytes
            || approved.declared !== null && bytes + chunk.length > approved.declared) {
          chunk.fill(0); stage = 'site_body_budget'; throw Error('denied');
        }
        bytes += chunk.length; totalBytes += chunk.length; chunks.push(chunk);
      }
      if (!live() || response.complete() !== true || approved.declared !== null && bytes !== approved.declared) throw Error('denied');
      stage = 'site_network_changed';
      const after = publicAnswers(await bounded(() => resolveHost(host)));
      const afterRoute = proxyRoute(await bounded(() => resolveProxy(url)));
      if (!after || JSON.stringify(before) !== JSON.stringify(after) || JSON.stringify(route) !== JSON.stringify(afterRoute)
          || !proxyEnvironmentMatches(afterRoute, proxyEnvironment()) || !live()) throw Error('denied');
      const body = Buffer.concat(chunks, bytes);
      try { new TextDecoder('utf-8', { fatal: true }).decode(body); }
      catch { body.fill(0); stage = 'site_response_denied'; throw Error('denied'); }
      let released = false;
      const result = Object.freeze({ body, release() { if (released) return; released = true; body.fill(0); retained.delete(result); } });
      PROOFS.set(result, { scope, url, type, headers: approved.headers, used: false, released: () => released,
        digest: createHash('sha256').update(body).digest('hex') });
      retained.add(result); success = true; return result;
    } catch { fail(task.signal.aborted || !scope.live() ? 'site_stopped' : stage); return null; }
    finally {
      clearTimeout(timeout); controller.signal.removeEventListener('abort', abort);
      try { response?.close?.(); } catch { success = false; fail('site_cleanup_failed'); }
      for (const chunk of chunks) chunk.fill(0);
      chunks = []; active--;
      if (!success) close();
      notify();
    }
  }
  return Object.freeze({ fetch, close, diagnostics: () => Object.freeze({ closed, active,
    nativePending: pending, totalBytes, retainedResponses: retained.size, lastFailure }) });
}
// Install before creating the one page. This module provides no field or
// action executor; callers own the temporary context and await its cleanup.
async function attachWebSiteRelay({ context, scope, transport, onSettled = () => {} } = {}) {
  if (!isWebSiteScope(scope) || !scope.live() || !context || !transport) return null;
  let page = null, failure = null, pending = 0, fulfilled = 0, optionalBlocked = 0, requestsSeen = 0, changedAt = Date.now();
  let upstream = 0, inputLease = null; const queue = [];
  const off = scope.onRevoked(() => { for (const waiter of queue.splice(0)) waiter(false); });
  const acquire = () => {
    if (!scope.live()) return Promise.resolve(false);
    if (upstream < LIMITS.maxConcurrent) { upstream++; return Promise.resolve(true); }
    return new Promise(resolve => queue.push(resolve));
  };
  const release = () => { upstream--; const next = queue.shift(); if (next) {
    if (scope.live()) { upstream++; next(true); } else next(false);
  } };
  const stop = reason => { failure ||= reason;
    // G2-H4-D diagnostics: bounded reason codes only (WHALE_H4D_DIAG=1); never page/body content.
    try { if (process.env.WHALE_H4D_DIAG) process.stderr.write('[H4D-RELAY] ' + reason + '\n'); } catch { /* no authority */ }
    transport.close(); };
  await context.routeWebSocket('**/*', socket => { stop('site_websocket_denied'); socket.close(); });
  await context.route('**/*', async route => {
    pending++; requestsSeen++; changedAt = Date.now();
    let response, receipt, acquired = false;
    try {
      if (!scope.canRequest()) { stop(inputLease ? 'site_input_outbound_denied' : 'site_network_frozen'); await route.abort('blockedbyclient'); return; }
      const request = route.request(), type = request.resourceType() === 'xhr' ? 'fetch' : request.resourceType();
      if (!page || requestsSeen > 256 || pending > LIMITS.maxRequests || !scope.live() || request.frame() !== page.mainFrame() || request.method() !== 'GET'
          || request.postData() !== null
          || request.isNavigationRequest() !== (type === 'document')) {
        stop('site_outbound_denied'); await route.abort('blockedbyclient'); return;
      }
      if (scope.ignoresOptional(type)) { optionalBlocked++; await route.abort('blockedbyclient'); return; }
      if (!scope.admit(request.url(), type)) { stop('site_outbound_denied'); await route.abort('blockedbyclient'); return; }
      acquired = await acquire();
      if (!acquired || !scope.live()) { await route.abort('blockedbyclient'); return; }
      response = await transport.fetch(request.url(), type);
      receipt = response && takeWebSiteResponse(response, { scope, url: request.url(), type });
      // G2-H4-D diagnostics: surface the transport's bounded reason (e.g. TLS/connect/body policy)
      // instead of the generic code, so one probe run pinpoints the real blocker. Codes only.
      if (!receipt || !scope.live()) { stop(transport.diagnostics().lastFailure || 'site_relay_failed'); await route.abort('blockedbyclient'); return; }
      await route.fulfill({ status: 200, headers: receipt.headers, body: receipt.body });
      fulfilled++;
    } catch { stop('site_route_failed'); try { await route.abort('blockedbyclient'); } catch { /* context stopped */ } }
    finally { response?.release(); receipt?.body.fill(0); if (acquired) release(); pending--; changedAt = Date.now();
      try { onSettled(); } catch { /* no authority */ } }
  });
  return Object.freeze({ beginInput(inputScope) {
    const parent = readWebSiteBinding(scope);
    // Input scope's own brand/parent is checked in its executor. Here compare
    // the exact site and parent through the main-only helper, not JSON flags.
    if (!parent || inputLease || failure || pending || upstream || queue.length
        || scope.diagnostics().networkPhase !== 'frozen' || !isSiteInputScope(inputScope, scope)) return null;
    inputLease = Object.freeze({}); return inputLease;
  }, endInput(lease) { if (lease !== inputLease || !lease) return false; inputLease = null; return true; }, freezeBootstrap() {
    // No polling/idle timer can manufacture drainage. The caller must observe
    // all owned queues and native operations settled before this atomic latch.
    const state = transport.diagnostics();
    if (!page || failure || pending || upstream || queue.length || state.closed || state.active || state.nativePending
        || state.retainedResponses || !scope.live()) return false;
    return scope.freezeBootstrap();
  }, bindPage(value) {
    if (page || !scope.live() || !value || value.context() !== context) return false;
    page = value;
    context.on('page', other => { if (other !== page) { stop('site_popup_denied'); void other.close().catch(() => {}); } });
    page.on('worker', () => stop('site_worker_denied'));
    page.on('download', download => { stop('site_download_denied'); void download.cancel().catch(() => {}); });
    page.on('dialog', dialog => { stop('site_dialog_denied'); void dialog.dismiss().catch(() => {}); });
    return true;
  }, dispose: () => { off(); stop('site_stopped'); },
    diagnostics: () => Object.freeze({ bound: !!page, failure, pending, fulfilled, optionalBlocked, changedAt,
      queued: queue.length, upstream }) });
}
module.exports = { createWebSiteTransport, takeWebSiteResponse, attachWebSiteRelay, siteContextOptions, responseHeaders };
