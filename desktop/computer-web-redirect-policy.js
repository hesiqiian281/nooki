'use strict';
const MAX_REDIRECTS = 2, RECEIPTS = new WeakMap();
// User-approved exact recipient set for the Bing search path (2026-10-10). The regional host
// cn.bing.com is a SEPARATE network recipient, listed explicitly because the user authorized it
// by name after observing the live 302 from www.bing.com. This is EXACT membership only - never
// a suffix or wildcard test, and never an implicit opening of *.bing.com.
const BING_HOSTS = Object.freeze(['www.bing.com', 'cn.bing.com']);
const BING_ORIGINS = Object.freeze(['https://www.bing.com', 'https://cn.bing.com']);
const isBingHost = value => typeof value === 'string' && BING_HOSTS.includes(value);
const isBingOrigin = value => typeof value === 'string' && BING_ORIGINS.includes(value);
// Finite diagnostic vocabulary, NOT an access allowlist. Unknown hosts may carry
// identifiers in subdomains, so never retain arbitrary Location-derived text.
const DIAGNOSTIC_HOSTS = new Set(['www.bing.com', 'cn.bing.com', 'bing.com', 'www2.bing.com',
  'login.live.com', 'account.microsoft.com', 'login.microsoftonline.com', 'www.microsoft.com']);
function redirectHostDiagnostic(from, location) {
  if (typeof location !== 'string' || !location || location.length > 1024
      || location !== location.trim() || /[\s\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(location)) return null;
  try {
    const url = new URL(location, from);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return DIAGNOSTIC_HOSTS.has(url.hostname) ? url.hostname : 'other';
  } catch { return null; }
}
function validRedirectHostDiagnostic(value) { return value === 'other' || DIAGNOSTIC_HOSTS.has(value); }
// Exact origin membership within the approved set (still not a suffix test). A regional Bing
// host was a separate network recipient; it is accepted now only because the user granted it
// by name on 2026-10-10, and every hop is still re-verified for DNS, proxy and TLS.
function classifyBingRedirect(original, from, location) {
  const denied = reason => Object.freeze({ ok: false, reason });
  if (typeof location !== 'string' || !location || location.length > 1024
      || location !== location.trim() || /[\s\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(location)) return denied('redirect_target_denied');
  let base, source, target;
  try { base = new URL(original); source = new URL(from); target = new URL(location, source); }
  catch { return denied('redirect_target_denied'); }
  if (!isBingOrigin(base.origin) || base.pathname !== '/search'
      || !isBingOrigin(source.origin) || source.pathname !== '/search') return denied('redirect_target_denied');
  if (target.protocol !== 'https:' || target.username || target.password || target.hash) return denied('redirect_target_denied');
  if (!isBingOrigin(target.origin)) return denied('redirect_cross_origin');
  if (target.pathname !== '/search') return denied('redirect_target_denied');
  const query = base.searchParams.getAll('q'), next = target.searchParams.getAll('q');
  if (query.length !== 1 || !query[0] || next.length !== 1 || next[0] !== query[0]) return denied('redirect_query_changed');
  const extras = { FORM: /^[A-Za-z0-9_-]{1,32}$/, form: /^[A-Za-z0-9_-]{1,32}$/,
    mkt: /^[a-z]{2}-[a-z]{2}$/i, setlang: /^[a-z]{2}(?:-[a-z]{2})?$/i, cc: /^[a-z]{2}$/i };
  const seen = new Set(['q']);
  for (const [key, value] of target.searchParams) {
    if (key === 'q') continue;
    // Case variants of FORM cannot create duplicate, conflicting directives.
    if (!Object.hasOwn(extras, key) || seen.has(key.toLowerCase()) || !extras[key].test(value)) return denied('redirect_target_denied');
    seen.add(key.toLowerCase());
  }
  return Object.freeze({ ok: true, url: target.href });
}
function tagDocumentRedirectReceipt(target, { originalURL, fetchedURL, redirectCount } = {}) {
  if (target && typeof target === 'object' && Number.isInteger(redirectCount) && redirectCount > 0 && redirectCount <= MAX_REDIRECTS
      && classifyBingRedirect(originalURL, originalURL, fetchedURL).ok)
    RECEIPTS.set(target, Object.freeze({ originalURL, fetchedURL, redirectCount }));
  return target;
}
function readDocumentRedirectReceipt(value) { return RECEIPTS.get(value) || null; }
function redirectIdentity(value) {
  const url = new URL(value), params = new URLSearchParams([...url.searchParams].map(([key, item]) => [key.toLowerCase(), item]));
  params.sort(); return url.origin + url.pathname + '?' + params.toString();
}
module.exports = { MAX_REDIRECTS, BING_HOSTS, BING_ORIGINS, isBingHost, isBingOrigin,
  classifyBingRedirect, tagDocumentRedirectReceipt, readDocumentRedirectReceipt, redirectIdentity,
  redirectHostDiagnostic, validRedirectHostDiagnostic };
