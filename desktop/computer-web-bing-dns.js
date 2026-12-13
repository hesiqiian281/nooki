'use strict';
const { isBingHost } = require('./computer-web-redirect-policy');
const { parseBingDnsAnswer, MAX_DNS_BYTES } = require('./computer-web-bing-answer-policy');
const { parseBingDohWire, dohWireHeaders: dnsHeaders } = require('./computer-web-bing-doh-wire');
const { carryTlsFailure } = require('./computer-web-tls-diagnostic');
const { performance } = require('node:perf_hooks');
const { issueBingLease } = require('./computer-web-bing-lease');
const { proxyRoute, proxyEnvironmentMatches } = require('./computer-browser-network');
const { createBingDnsHttpClient } = require('./computer-browser-http');
const { readWebRequestTicket, issueBingDnsTicket, BING_DNS_URL, BING_DNS_PIN } = require('./computer-web-request-scope');
const MAX_DNS_CHUNKS = 64, MAX_DNS_MS = 8000;
function createBingDnsResolver({ scope, resolveProxy, proxyEnvironment = () => process.env, now = Date.now,
  monotonicNow = () => performance.now(),
  openResponse = createBingDnsHttpClient({ now }).open } = {}) {
  let busy = false, pending = 0;
  async function resolve(host, { ticket: parent, deadlineMs, signal } = {}, withLease = false) {
    if (busy || pending || !isBingHost(host) || readWebRequestTicket(parent)?.scope !== scope) throw Error('dns_alidns_denied');
    const child = new AbortController(), abort = () => child.abort();
    if (!signal || signal.aborted || !Number.isFinite(deadlineMs) || deadlineMs <= now()) throw Error('stopped');
    const end = Math.min(deadlineMs, now() + MAX_DNS_MS, now() + scope.remainingMs());
    const grant = issueBingDnsTicket(parent, { deadlineMs: end, signal: child.signal, now });
    if (!grant) throw Error('dns_alidns_denied');
    busy = true; let response, chunks = [], total = 0, off; const started = now(), startedMonoMs = monotonicNow();
    const timer = setTimeout(abort, Math.max(1, end - now()));
    signal.addEventListener('abort', abort, { once: true }); off = scope.onRevoked(abort);
    const live = () => !signal.aborted && !child.signal.aborted && scope.live() && now() < end;
    function bounded(operation, cleanupLate) {
      return new Promise((done, reject) => {
        let settled = false;
        const stopped = () => { if (!settled) { settled = true; reject(Error('stopped')); } };
        child.signal.addEventListener('abort', stopped, { once: true });
        if (!live()) { stopped(); child.signal.removeEventListener('abort', stopped); return; }
        pending++;
        Promise.resolve().then(() => { if (!live()) throw Error('stopped'); return operation(); }).then(value => {
          if (settled || !live()) { try { cleanupLate?.(value); } catch { /* no late value may become usable */ }
            if (!settled) { settled = true; reject(Error('stopped')); } return; }
          settled = true; done(value);
        }, error => { if (!settled) { settled = true; reject(error); } }).finally(() => {
          pending--; child.signal.removeEventListener('abort', stopped);
        });
      });
    }
    try {
      const route = proxyRoute(await bounded(() => resolveProxy(BING_DNS_URL)));
      if (!route || !proxyEnvironmentMatches(route, proxyEnvironment())) throw Error('dns_alidns_denied');
      response = await bounded(() => openResponse({ url: BING_DNS_URL, pin: BING_DNS_PIN, route, ticket: grant,
        headers: { Accept: 'application/dns-message', 'Cache-Control': 'no-store' }, deadlineMs: end, signal: child.signal }), late => late?.close?.());
      const approved = dnsHeaders(response);
      if (!approved || typeof response?.body?.[Symbol.asyncIterator] !== 'function' || typeof response.complete !== 'function'
          || typeof response.close !== 'function') throw Error('dns_alidns_denied');
      const iterator = response.body[Symbol.asyncIterator]();
      while (true) {
        const part = await bounded(() => iterator.next(), late => { if (Buffer.isBuffer(late?.value)) late.value.fill(0); });
        if (part.done) break;
        if (!Buffer.isBuffer(part.value)) throw Error('dns_alidns_denied');
        if (chunks.length >= MAX_DNS_CHUNKS || total + part.value.length > MAX_DNS_BYTES
            || approved.declared !== null && total + part.value.length > approved.declared) {
          part.value.fill(0); throw Error('dns_alidns_denied');
        }
        total += part.value.length; chunks.push(part.value);
      }
      if (!live() || response.complete() !== true || approved.declared !== null && total !== approved.declared) throw Error('dns_alidns_denied');
      const bytes = Buffer.concat(chunks, total); let answer;
      try { answer = parseBingDohWire(bytes); } finally { bytes.fill(0); }
      const afterRoute = proxyRoute(await bounded(() => resolveProxy(BING_DNS_URL)));
      if (!answer || JSON.stringify(afterRoute) !== JSON.stringify(route) || !proxyEnvironmentMatches(afterRoute, proxyEnvironment())
          || !live() || now() - started >= (answer.ttl - approved.ageSeconds) * 1000) throw Error('dns_alidns_denied');
      if (!withLease) return answer.rows;
      const lease = issueBingLease({ scope, ticket: parent, rows: answer.rows, ttl: answer.ttl,
        ageSeconds: approved.ageSeconds, startedMonoMs, deadlineMs, signal, now, monotonicNow });
      if (!lease) throw Error('dns_alidns_denied');
      return Object.freeze({ lease, rows: answer.rows });
    } catch (error) {
      if (signal.aborted || !scope.live()) throw Error('stopped');
      if (child.signal.aborted || now() >= end) throw Error('dns_alidns_timeout');
      throw carryTlsFailure(Error(error?.message === 'dns_alidns_denied' ? 'dns_alidns_denied' : 'dns_alidns_failed'), error);
    } finally {
      child.abort(); clearTimeout(timer); off?.(); signal.removeEventListener('abort', abort);
      let closeFailed = false;
      try { response?.close?.(); } catch { closeFailed = true; }
      finally { for (const chunk of chunks) chunk.fill(0); chunks = []; busy = false; }
      if (closeFailed) throw Error(signal.aborted || !scope.live() ? 'stopped' : 'dns_alidns_failed');
    }
  }
  return Object.freeze({ resolve: (host, context) => resolve(host, context),
    resolveLease: (host, context) => resolve(host, context, true),
    diagnostics: () => Object.freeze({ busy, nativePending: pending }) });
}
module.exports = { createBingDnsResolver, parseBingDnsAnswer, dnsHeaders, MAX_DNS_BYTES, MAX_DNS_CHUNKS, MAX_DNS_MS };
