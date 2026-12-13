'use strict';
const { normalizeWebResource } = require('./computer-resource-authorization');
const SCOPES = new WeakSet();
const READERS = new WeakMap();
const MAX_REQUESTS = 96, MAX_RESPONSE_BYTES = 8 * 1024 * 1024, MAX_DECLARED_BYTES = 16 * 1024 * 1024;
const positive = n => Number.isSafeInteger(n) && n > 0;
const PASSIVE = new Set(['stylesheet', 'image', 'font']);

// Main-only foundation. An application grant/title is NOT a URL grant. Consume the
// real resource authorizer's one-use approval before binding our own isolated view.
// No DNS, HTTP, browser launch, input, model or IPC is performed by this module.
async function createComputerBrowserScope({ authorizer, grant, fields, expiresAtMs, signal,
  current, verifyTask, consumeStep, readEvidence, now = Date.now } = {}) {
  if (![current, verifyTask, consumeStep, readEvidence, now].every(f => typeof f === 'function')
      || typeof authorizer?.take !== 'function' || !Number.isFinite(expiresAtMs)
      || expiresAtMs <= now() || expiresAtMs > now() + 600000) return null;
  let closed = false, bound, begun = false, navigationSeen = false, topRequestSeen = false, topResponseSeen = false;
  let document, checking = false, requestCount = 0, declaredBytes = 0;
  const requests = new Map();
  const seenIds = new Set();
  const listeners = new Set();
  const live = () => {
    let allowed = false;
    try { allowed = !closed && !signal?.aborted && now() < expiresAtMs && current() === true; } catch { /* revoke */ }
    if (!allowed) invalidate();
    return allowed;
  };
  const invalidate = () => {
    if (closed) return;
    closed = true; document = null; requests.clear(); seenIds.clear(); signal?.removeEventListener('abort', invalidate);
    readEvidence = async () => null; // Do not retain a disposed page/view through an externally held scope.
    for (const listener of listeners) { try { listener(); } catch { /* revocation must continue */ } }
    listeners.clear();
  };
  let resource;
  try {
    if (!live() || await verifyTask() !== true || !live()) return null;
    resource = await authorizer.take(grant, fields);
    if (!live() || resource?.kind !== 'url' || normalizeWebResource(resource.url) !== resource.url
        || await verifyTask() !== true || !live()) return null;
    resource = Object.freeze({ kind: 'url', url: resource.url });
  } catch { return null; }
  const origin = new URL(resource.url).origin;
  signal?.addEventListener('abort', invalidate, { once: true });
  if (!live()) { invalidate(); return null; }
  const reject = () => { invalidate(); return false; };
  function bind(value) {
    if (!live() || bound || !positive(value?.webContentsId) || value.persistent !== false
        || typeof value.partition !== 'string' || !/^whale-browser-[a-f0-9]{48}$/.test(value.partition)) return reject();
    bound = Object.freeze({ webContentsId: value.webContentsId, partition: value.partition }); return true;
  }
  async function begin() {
    if (!live() || !bound || begun) return reject();
    begun = true; // Burn before awaiting configuration; concurrent/replayed begin cannot load again.
    try {
      if (await verifyTask() !== true || !live() || consumeStep() !== true || !live()) return reject();
      return true;
    } catch { return reject(); }
  }
  function navigationStarted(value) {
    if (!live() || !begun || navigationSeen || value?.url !== resource.url
        || value.isMainFrame !== true || value.isSameDocument !== false) return reject();
    navigationSeen = true; return true;
  }
  function allowRequest(value) {
    if (!live() || !begun || !navigationSeen || !bound || value?.webContentsId !== bound.webContentsId
        || !Number.isSafeInteger(value.id) || value.id < 0 || seenIds.has(value.id)
        || value.method !== 'GET' || value.uploadData !== undefined && (!Array.isArray(value.uploadData) || value.uploadData.length)
        || requestCount >= MAX_REQUESTS) return false;
    const url = normalizeWebResource(value.url);
    if (!url || new URL(url).origin !== origin) return value.resourceType === 'mainFrame' ? reject() : false;
    if (value.resourceType === 'mainFrame') {
      if (topRequestSeen || url !== resource.url) return reject();
      topRequestSeen = true;
    } else if (!topRequestSeen || !PASSIVE.has(value.resourceType)) return false;
    requestCount++; seenIds.add(value.id); requests.set(value.id, Object.freeze({ url, type: value.resourceType })); return true;
  }
  function requestHeaders(value) {
    const request = requests.get(value?.id);
    if (!live() || !request || value.webContentsId !== bound?.webContentsId || value.url !== request.url
        || value.method !== 'GET' || value.resourceType !== request.type) return { cancel: true };
    // Do not forward Cookie, Authorization, proxy credentials, Referer or caller-defined headers.
    return { requestHeaders: { Accept: request.type === 'mainFrame' ? 'text/html' : '*/*', 'Cache-Control': 'no-store' } };
  }
  function responseHeaders(value) {
    const request = requests.get(value?.id);
    if (!live() || !request || value.webContentsId !== bound?.webContentsId || value.url !== request.url
        || value.method !== 'GET' || value.resourceType !== request.type || value.statusCode !== 200) { invalidate(); return { cancel: true }; }
    requests.delete(value.id); // No response replay, and bounded retained metadata.
    const headers = value.responseHeaders;
    if (!headers || typeof headers !== 'object' || Array.isArray(headers) || Object.keys(headers).length > 80) {
      invalidate(); return { cancel: true };
    }
    const find = key => Object.entries(headers).filter(([name]) => name.toLowerCase() === key);
    const single = key => { const matches = find(key); return matches.length === 1 && Array.isArray(matches[0][1])
      && matches[0][1].length === 1 && typeof matches[0][1][0] === 'string'
      && matches[0][1][0].length <= 256 && !/[\r\n\0]/.test(matches[0][1][0]) ? matches[0][1][0] : null; };
    const type = single('content-type'), length = single('content-length');
    const bytes = typeof length === 'string' && /^(?:0|[1-9]\d{0,7})$/.test(length) ? Number(length) : NaN;
    const safeMime = request.type === 'mainFrame' ? /^text\/html(?:;|$)/i.test(type || '')
      : request.type === 'stylesheet' ? /^text\/css(?:;|$)/i.test(type || '')
        : request.type === 'image' ? /^image\/(?:png|jpeg|gif|webp)(?:;|$)/i.test(type || '')
          : /^(?:font\/(?:woff2?|ttf|otf)|application\/font-woff)(?:;|$)/i.test(type || '');
    if (!safeMime || !Number.isFinite(bytes) || bytes > MAX_RESPONSE_BYTES || declaredBytes + bytes > MAX_DECLARED_BYTES
        || find('location').length || find('refresh').length || find('content-disposition').length || find('content-encoding').length) {
      invalidate(); return { cancel: true };
    }
    declaredBytes += bytes;
    if (request.type === 'mainFrame') topResponseSeen = true;
    return { responseHeaders: { 'Content-Type': [type], 'Content-Length': [length], 'Cache-Control': ['no-store'],
      'Referrer-Policy': ['no-referrer'], 'X-Content-Type-Options': ['nosniff'],
      'Permissions-Policy': ['camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), clipboard-write=(), payment=()'],
      'Content-Security-Policy': [`default-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; img-src ${origin}; style-src 'unsafe-inline' ${origin}; font-src ${origin}; sandbox`],
    } };
  }
  function evidence(value) {
    if (!bound || value?.webContentsId !== bound.webContentsId || value.partition !== bound.partition || value.persistent !== false
        || value.url !== resource.url || value.isMainFrame !== true || !positive(value.processId)
        || !positive(value.routingId) || !positive(value.frameTreeNodeId)) return null;
    return Object.freeze({ webContentsId: value.webContentsId, partition: value.partition, url: value.url,
      processId: value.processId, routingId: value.routingId, frameTreeNodeId: value.frameTreeNodeId });
  }
  async function check({ initial = false } = {}) {
    if (!live() || !begun || !navigationSeen || !topResponseSeen || checking || initial !== !document) return reject();
    checking = true;
    try {
      if (await verifyTask() !== true || !live()) return reject();
      const before = evidence(await readEvidence());
      if (!live() || !before) return reject();
      const after = evidence(await readEvidence());
      if (!live() || !before || !after || JSON.stringify(before) !== JSON.stringify(after)
          || document && JSON.stringify(before) !== JSON.stringify(document)
          || await verifyTask() !== true || !live()) return reject();
      document ||= before; return true;
    } catch { return reject(); }
    finally { checking = false; }
  }
  const scope = Object.freeze({ kind: 'browser-observe-foundation', live, bind, begin, navigationStarted,
    allowRequest, requestHeaders, responseHeaders, check, invalidate, describe: () => resource,
    remainingMs: () => Math.max(0, expiresAtMs - now()),
    onInvalidated(listener) {
      if (typeof listener !== 'function') throw new TypeError('listener');
      if (!live()) { listener(); return () => {}; }
      listeners.add(listener); return () => listeners.delete(listener);
    },
    // Deliberately no screenshot/input grant yet: network/body/identity adapter must be completed first.
    permitsTool: () => false });
  // Native adapter owns the reader. Bind once, before begin; never let a page,
  // transport result or late caller replace document identity evidence.
  let readerBound = false;
  READERS.set(scope, reader => {
    if (!live() || !bound || begun || readerBound || typeof reader !== 'function') return reject();
    readEvidence = reader; readerBound = true; return true;
  });
  SCOPES.add(scope); return scope;
}
module.exports = { createComputerBrowserScope, isComputerBrowserScope: value => SCOPES.has(value),
  bindComputerBrowserEvidenceReader: (scope, reader) => READERS.get(scope)?.(reader) === true,
  MAX_REQUESTS, MAX_RESPONSE_BYTES, MAX_DECLARED_BYTES };
