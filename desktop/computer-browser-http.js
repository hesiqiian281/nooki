'use strict';
const http = require('node:http'), https = require('node:https'), tls = require('node:tls');
const { normalizeWebResource } = require('./computer-resource-authorization');
const { publicAddress, proxyRoute, peerMatches } = require('./computer-browser-network');
const { takeWebHttpTicket, readWebRequestTicket, readBingDnsTicket, takeBingDnsHttpTicket } = require('./computer-web-request-scope');
const { readBingLease, takeBingLeaseHttp } = require('./computer-web-bing-lease');
const { readWebSiteTicket, takeWebSiteHttpTicket, ACCEPT: SITE_ACCEPT } = require('./computer-web-site-scope');
const { readSiteTransactionHttpTicket, takeSiteTransactionHttpTicket } = require('./computer-web-site-transaction-scope');
const { nativeTlsReason, tlsFailure } = require('./computer-web-tls-diagnostic');
const PINNED_RESPONSES = new WeakMap();
const MAX_HEADER_BYTES = 16384;

// Main-only pinned HTTPS. No global agents, ambient proxyEnv, cookies, auth,
// credentials, redirect fallback, certificate override or background retries.
// Dependencies are for fixture socket tests; never accepted from IPC/model.
function createPinnedHttpClient({ httpRequest = http.request, httpsRequest = https.request,
  tlsConnect = tls.connect, now = Date.now, onSettled = () => {} } = {}, semantic = false, bingDns = false, site = false, transaction = false) {
  const scoped = semantic || site || transaction, resources = new Set(); let verificationPending = 0;
  const track = resource => {
    if (transaction && resource && !resources.has(resource)) { resources.add(resource);
      resource.once('close', () => { resources.delete(resource); try { onSettled(); } catch { /* no authority */ } }); }
    return resource;
  };
  function open({ url, pin, route, headers, deadlineMs, signal, ticket, lease, method, body } = {}) {
    return new Promise((resolve,reject) => {
      const grant = transaction ? readSiteTransactionHttpTicket(ticket) : site ? readWebSiteTicket(ticket) : bingDns ? readBingDnsTicket(ticket) : semantic ? readWebRequestTicket(ticket) : null;
      const normalized = transaction ? takeSiteTransactionHttpTicket(ticket, { url, pin, route, headers, deadlineMs, signal, method, body }) : bingDns ? takeBingDnsHttpTicket(ticket, url, pin)
        : site ? takeWebSiteHttpTicket(ticket, url) : semantic ? takeWebHttpTicket(ticket, url) : normalizeWebResource(url), verified = publicAddress(pin?.address);
      const routeText = route?.kind === 'direct' ? 'DIRECT' : route?.kind === 'http-connect'
        ? `PROXY ${route.host === '::1' ? '[::1]' : route.host}:${route.port}` : '';
      const trustedRoute = proxyRoute(routeText);
      const leaseContext = { ticket, url, pin: verified, signal };
      if (!normalized || normalized !== url || !verified || verified.family !== pin.family || !trustedRoute
          || !Number.isFinite(deadlineMs) || deadlineMs <= now() || deadlineMs-now() > 15000 || signal?.aborted
          || scoped && (!grant?.scope.live() || deadlineMs > now() + grant.scope.remainingMs())
          || !scoped && ticket !== undefined
          || bingDns && (signal !== grant?.signal || deadlineMs !== grant?.deadlineMs)
          || lease !== undefined && (!semantic || bingDns || trustedRoute?.kind !== 'direct'
            || !takeBingLeaseHttp(lease, leaseContext))
          || !transaction && (method !== undefined && method !== 'GET' || body !== undefined)
          || !headers || Object.keys(headers).sort().join(',') !== (transaction ? 'Accept,Cache-Control,Content-Type' : 'Accept,Cache-Control')
          || !(transaction ? headers.Accept === 'application/json' : site ? headers.Accept === SITE_ACCEPT[grant?.type]
            : bingDns ? headers.Accept === 'application/dns-message' : ['text/html','*/*'].includes(headers.Accept))
          || headers['Cache-Control'] !== 'no-store') {
        reject(new Error('invalid_request')); return;
      }
      const target = new URL(url), authority = `${pin.family === 6 ? '['+verified.address+']' : verified.address}:443`;
      let request, connectRequest, proxyAgent, rawSocket, secureSocket, response, verifiedSocket,
        settled = false, disposed = false, broken = false, timer, offGrant;
      const agent = new https.Agent({ keepAlive: false, maxCachedSessions: 0, proxyEnv: {} });
      function close() {
        if (disposed) return;
        disposed = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); offGrant?.();
        for (const item of [response,request,connectRequest,secureSocket,rawSocket]) {
          try { item?.destroy(); } catch { /* other resources must still close */ }
        }
        agent.destroy(); proxyAgent?.destroy();
      }
      function fail(code, tlsReason) {
        broken = true;
        if (!settled) { settled = true; reject(tlsReason ? tlsFailure(code, tlsReason) : new Error(code)); }
        close();
      }
      const abort = () => fail('cancelled');
      timer = setTimeout(() => fail('network_timeout'), Math.max(1,deadlineMs-now()));
      signal?.addEventListener('abort', abort, { once: true });
      if (scoped) offGrant = grant.scope.onRevoked(abort);
      if (signal?.aborted) { abort(); return; }
      function secure(callback, socket) {
        if (disposed || scoped && !grant.scope.live() || lease && !readBingLease(lease, leaseContext)) { socket?.destroy(); fail('cancelled'); callback(new Error('cancelled')); return; }
        try {
          secureSocket = track(tlsConnect({ ...(socket ? { socket } : { host: verified.address, port: 443, family: verified.family }),
            servername: target.hostname, rejectUnauthorized: true, checkServerIdentity: tls.checkServerIdentity,
            minVersion: 'TLSv1.2', ALPNProtocols: ['http/1.1'] }));
          secureSocket.once('error', error => fail('tls_error', nativeTlsReason(error)));
          secureSocket.once('secureConnect', () => {
            const peer = trustedRoute.kind === 'direct' ? verified.address : trustedRoute.host;
            const expectedPort = trustedRoute.kind === 'direct' ? 443 : trustedRoute.port;
            if (disposed || scoped && !grant.scope.live() || lease && !readBingLease(lease, leaseContext)) {
              fail('cancelled'); callback(new Error('cancelled')); return;
            }
            if (secureSocket.authorized !== true || !peerMatches(secureSocket.remoteAddress, peer)
                || secureSocket.remotePort !== expectedPort || tls.checkServerIdentity(target.hostname, secureSocket.getPeerCertificate())) {
              const reason = secureSocket.authorized !== true ? 'identity_unverified'
                : !peerMatches(secureSocket.remoteAddress, peer) || secureSocket.remotePort !== expectedPort ? 'peer_mismatch'
                : 'hostname_mismatch';
              fail('tls_identity', reason); callback(new Error('tls_identity')); return;
            }
            const deliver = () => {
              if (disposed || !grant?.scope.live()) { fail('cancelled'); callback(new Error('cancelled')); return; }
              verifiedSocket = secureSocket; callback(null, secureSocket);
            };
            if (!transaction) { verifiedSocket = secureSocket; callback(null, secureSocket); return; }
            // Request headers/body remain queued in Node until createConnection
            // returns this verified socket. Recheck actual DOM after TLS too.
            verificationPending++;
            Promise.resolve().then(() => grant.scope.verifyBeforeSend()).then(ok => {
              if (ok !== true) { fail('transaction_changed'); callback(new Error('transaction_changed')); return; }
              deliver();
            }, () => { fail('transaction_changed'); callback(new Error('transaction_changed')); }).finally(() => {
              verificationPending--; try { onSettled(); } catch { /* no authority */ }
            });
          });
        } catch (error) { fail('tls_error', nativeTlsReason(error)); callback(new Error('tls_error')); }
      }
      agent.createConnection = (_options, callback) => {
        if (trustedRoute.kind === 'direct') { secure(callback); return; }
        try {
          // The proxy gets an already checked literal IP, never a hostname to re-resolve.
          proxyAgent = new http.Agent({ keepAlive: false, proxyEnv: {} });
          connectRequest = track(httpRequest({ hostname: trustedRoute.host, port: trustedRoute.port, method: 'CONNECT',
            path: authority, headers: { Host: authority, Connection: 'close' },
            agent: proxyAgent, maxHeaderSize: MAX_HEADER_BYTES }));
          connectRequest.once('error', () => fail('proxy_error'));
          connectRequest.once('response', () => fail('proxy_rejected'));
          connectRequest.once('connect', (res,socket,head) => {
            rawSocket = track(socket);
            if (disposed || res.statusCode !== 200 || head.length || !peerMatches(socket.remoteAddress,trustedRoute.host)
                || socket.remotePort !== trustedRoute.port) { socket.destroy(); fail('proxy_rejected'); return; }
            secure(callback,socket);
          });
          connectRequest.end();
        } catch { fail('proxy_error'); callback(new Error('proxy_error')); }
      };
      try {
        request = track(httpsRequest({ protocol: 'https:', hostname: target.hostname, port: 443, method: transaction ? 'POST' : 'GET', path: target.pathname + target.search,
          headers: { ...headers, ...(transaction ? { 'Content-Length': String(Buffer.byteLength(body, 'utf8')) } : {}),
            'Accept-Encoding': 'identity', Connection: 'close' }, agent, maxHeaderSize: MAX_HEADER_BYTES,
          insecureHTTPParser: false, joinDuplicateHeaders: false }, res => {
          response = track(res);
          if (disposed || scoped && !grant.scope.live() || lease && (!readBingLease(lease, leaseContext)
              || !verifiedSocket || res.socket !== verifiedSocket)
              || transaction && (!verifiedSocket || res.socket !== verifiedSocket)) { res.destroy(); fail('cancelled'); return; }
          res.once('error', () => fail('response_error'));
          res.once('aborted', () => fail('response_aborted'));
          const raw = res.rawHeaders;
          if (!Array.isArray(raw) || raw.length > 160 || raw.length % 2) { fail('invalid_headers'); return; }
          const responseHeaders = Object.create(null);
          for (let i=0;i<raw.length;i+=2) {
            if (typeof raw[i] !== 'string' || typeof raw[i+1] !== 'string'
                || !/^[!#$%&'*+.^_`|~\w-]+$/.test(raw[i]) || /[\r\n\0]/.test(raw[i+1])) { fail('invalid_headers'); return; }
            const name = raw[i].toLowerCase();
            (responseHeaders[name] ||= []).push(raw[i+1]);
          }
          settled = true;
          const result = Object.freeze({ statusCode: res.statusCode, responseHeaders, body: res,
            complete: () => !disposed && !broken && res.complete === true, close });
          if (lease) PINNED_RESPONSES.set(result, { lease, ticket, url, signal, pin: verified, used: false,
            headersValid: () => !disposed && !broken && !!verifiedSocket && response === res && res.socket === verifiedSocket
              && !!readBingLease(lease, leaseContext),
            valid: () => !disposed && !broken && res.complete === true && !!verifiedSocket && response === res
              && !!readBingLease(lease, leaseContext) });
          resolve(result);
        }));
        request.once('error', () => fail('request_error')); request.end(transaction ? body : undefined);
      } catch { fail('request_error'); }
    });
  }
  return Object.freeze({ open, ...(transaction ? { diagnostics: () => Object.freeze({ nativePending: resources.size + verificationPending }) } : {}) });
}
// Legacy factory still rejects every query. Only a distinct, branded one-use
// request grant permits the new factory's exact approved search URL.
const createBrowserHttpClient = dependencies => createPinnedHttpClient(dependencies);
const createSemanticBrowserHttpClient = dependencies => createPinnedHttpClient(dependencies, true);
const createWebSiteHttpClient = dependencies => createPinnedHttpClient(dependencies, false, false, true);
const createBingDnsHttpClient = dependencies => createPinnedHttpClient(dependencies, true, true);
const createSiteTransactionHttpClient = dependencies => createPinnedHttpClient(dependencies, false, false, false, true);
function takeBingPinnedResponse(response, { lease, ticket, url, signal, pin } = {}) {
  const proof = PINNED_RESPONSES.get(response);
  if (!proof || proof.used || proof.lease !== lease || proof.ticket !== ticket || proof.url !== url || proof.signal !== signal
      || proof.pin.address !== pin?.address || proof.pin.family !== pin?.family || !proof.valid()) return false;
  proof.used = true; return true;
}
function takeBingPinnedRedirect(response, { lease, ticket, url, signal, pin } = {}) {
  const proof = PINNED_RESPONSES.get(response);
  // Only TLS-bound response headers are needed; the redirect body is NEVER read.
  // Shares the ordinary response proof's consumed bit, cannot be replayed as HTML.
  if (!proof || proof.used || ![301, 302, 303, 307, 308].includes(response.statusCode)
      || proof.lease !== lease || proof.ticket !== ticket || proof.url !== url || proof.signal !== signal
      || proof.pin.address !== pin?.address || proof.pin.family !== pin?.family || !proof.headersValid()) return false;
  proof.used = true; return true;
}
module.exports = { createBrowserHttpClient, createSemanticBrowserHttpClient, createBingDnsHttpClient, createWebSiteHttpClient,
  createSiteTransactionHttpClient, takeBingPinnedResponse, takeBingPinnedRedirect, MAX_HEADER_BYTES };
