'use strict';
// Distinct MAIN-only single-POST authority. Never accepts a model/renderer
// preview as permission, and never reuses a bootstrap/document GET ticket.
const { createHash } = require('node:crypto');
const { publicAddress, proxyRoute } = require('./computer-browser-network');
const TICKETS = new WeakMap(), PERMITS = new WeakMap();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const routeText = route => route?.kind === 'direct' ? 'DIRECT' : route?.kind === 'http-connect'
  ? `PROXY ${route.host === '::1' ? '[::1]' : route.host}:${route.port}` : '';
function createSiteTransactionRequestScope(request, { scope, networkScope, inputScope, parentSignal,
  signal, deadlineMs, now = Date.now } = {}) {
  // Lazy import keeps the private receipt reader independent of kernel loading.
  const { claimSiteTransactionRequest } = require('./computer-web-site-transaction');
  if (!signal || signal.aborted || !parentSignal || parentSignal.aborted || typeof now !== 'function'
      || !Number.isFinite(deadlineMs) || deadlineMs <= now() || deadlineMs - now() > 15000
      || deadlineMs > request?.expiresAtMs) return null;
  const permission = claimSiteTransactionRequest(request, { scope, networkScope, inputScope, signal: parentSignal });
  if (!permission) return null;
  let issued = false, revoked = false, checked = false, issuedTicket = null;
  const live = () => {
    if (!revoked && (signal.aborted || parentSignal.aborted || now() >= deadlineMs || !permission.live())) revoked = true;
    return !revoked;
  };
  const grant = Object.freeze({ live, remainingMs: () => live() ? deadlineMs - now() : 0,
    async verifyBeforeSend() {
      if (!live()) return false;
      try { if (await permission.recheck() === true && live()) { checked = true; return true; } } catch { /* fail closed */ }
      revoked = true; return false;
    },
    onRevoked(listener) {
      if (typeof listener !== 'function') throw Error('invalid_listener');
      if (!live()) { listener(); return () => {}; }
      signal.addEventListener('abort', listener, { once: true }); parentSignal.addEventListener('abort', listener, { once: true });
      return () => { signal.removeEventListener('abort', listener); parentSignal.removeEventListener('abort', listener); };
    },
    issue({ pin, route } = {}) {
      const verified = publicAddress(pin?.address), canonical = proxyRoute(routeText(route));
      if (issued || !live() || !verified || verified.family !== pin.family || !canonical || !same(canonical, route)) return null;
      issued = true;
      const ticket = Object.freeze({});
      TICKETS.set(ticket, { scope: grant, request, binding: permission.binding, signal, deadlineMs,
        pin: verified, route: canonical, used: false, accepted: false });
      issuedTicket = ticket;
      return ticket;
    },
  });
  PERMITS.set(grant, Object.freeze({ request, scope, networkScope, inputScope, parentSignal, permission,
    verified: () => checked && live() && TICKETS.get(issuedTicket)?.accepted === true }));
  return grant;
}
// Only a genuine, live, content-checked and HTTP-consumed permit can issue proof.
function readSiteTransactionEvidenceContext(permit, request) {
  const row = PERMITS.get(permit);
  return row && row.request === request && row.verified() ? row : null;
}
function readSiteTransactionHttpTicket(ticket) {
  const row = TICKETS.get(ticket); return row?.scope.live() ? row : null;
}
function takeSiteTransactionHttpTicket(ticket, args = {}) {
  const { CONTENT_TYPE } = require('./computer-web-site-transaction');
  const row = readSiteTransactionHttpTicket(ticket);
  if (!row || row.used) return null;
  row.used = true; // malformed consumption also burns this single request
  const request = row.request, headers = args.headers;
  if (args.url !== request.url || args.method !== 'POST' || args.body !== request.body
      || createHash('sha256').update(args.body, 'utf8').digest('hex') !== request.bodyDigest
      || args.signal !== row.signal || args.deadlineMs !== row.deadlineMs
      || !same(args.pin, row.pin) || !same(args.route, row.route)
      || !headers || Object.keys(headers).sort().join(',') !== 'Accept,Cache-Control,Content-Type'
      || headers.Accept !== 'application/json' || headers['Cache-Control'] !== 'no-store' || headers['Content-Type'] !== CONTENT_TYPE) return null;
  row.accepted = true;
  return request.url;
}
module.exports = { createSiteTransactionRequestScope, readSiteTransactionHttpTicket, takeSiteTransactionHttpTicket,
  readSiteTransactionEvidenceContext };
