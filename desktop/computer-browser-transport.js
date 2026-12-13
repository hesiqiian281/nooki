'use strict';
const dns = require('node:dns').promises;
const crypto = require('node:crypto');
const { isComputerBrowserScope, MAX_RESPONSE_BYTES, MAX_DECLARED_BYTES } = require('./computer-browser-scope');
const { normalizeWebResource } = require('./computer-resource-authorization');
const { publicAnswers, proxyRoute, proxyEnvironmentMatches } = require('./computer-browser-network');
const { createBrowserHttpClient } = require('./computer-browser-http');
const MAX_FETCH_MS = 15000;
const RESPONSES = new WeakMap();

// Main-only, one-use provenance. A copied object or mutable Buffer is not proof
// that bytes came from this scope's approved transport request.
function takeComputerBrowserResponse(result, { scope, webContentsId, id, url, resourceType } = {}) {
  const record = RESPONSES.get(result);
  if (!record || record.used || record.released() || !scope?.live() || record.scope !== scope
      || record.webContentsId !== webContentsId || record.id !== id || record.url !== url
      || record.resourceType !== resourceType || result.body.length !== result.bytes
      || crypto.createHash('sha256').update(result.body).digest('hex') !== record.digest) return null;
  record.used = true;
  const body = Buffer.from(result.body);
  result.release();
  return Object.freeze({ body, headers: result.headers, bytes: result.bytes, digest: record.digest });
}

// Offline browser remains offline. This main-only transport buffers an approved
// passive response for the private protocol adapter, not bare loadURL or model upload.
function createComputerBrowserTransport({ scope, webContentsId, resolveProxy,
  resolveHost = host => dns.lookup(host,{all:true,verbatim:true}),
  openResponse = createBrowserHttpClient().open, proxyEnvironment = () => process.env, now = Date.now } = {}) {
  if (!isComputerBrowserScope(scope) || !Number.isSafeInteger(webContentsId) || webContentsId <= 0
      || ![resolveProxy,resolveHost,openResponse,proxyEnvironment,now].every(f => typeof f === 'function') || !scope.live()) return null;
  let busy = false, closed = false, totalBytes = 0, active, deadlineTimer;
  const bodies = new Set();
  function close() {
    if (closed) return;
    closed = true; clearTimeout(deadlineTimer); active?.abort();
    for (const body of bodies) body.fill(0);
    bodies.clear(); scope.invalidate();
  }
  deadlineTimer = setTimeout(close,Math.max(1,scope.remainingMs()));
  deadlineTimer.unref?.();
  scope.onInvalidated(close);
  async function fetch(fields) {
    if (closed || busy || !scope.live()) { close(); return null; }
    if (!fields || Array.isArray(fields) || Object.keys(fields).sort().join(',') !== 'id,resourceType,url') { close(); return null; }
    // Freeze values before any await; a caller cannot swap the approved URL while DNS/PAC is pending.
    fields = Object.freeze({ id: fields.id, resourceType: fields.resourceType, url: fields.url });
    if (normalizeWebResource(fields.url) !== fields.url) { close(); return null; }
    const detail = { ...fields, webContentsId, method: 'GET' };
    if (!scope.allowRequest(detail)) { close(); return null; }
    busy = true;
    const controller = new AbortController(); active = controller;
    const deadlineMs = now() + Math.min(MAX_FETCH_MS,scope.remainingMs());
    let response, responseClosed = false, chunks = [], length = 0, success = false, returned;
    const live = () => !closed && !controller.signal.aborted && now()<deadlineMs && scope.live();
    const timer = setTimeout(() => controller.abort(), Math.max(1,deadlineMs-now()));
    // DNS/PAC and injected I/O may ignore AbortSignal. Await raced completion and
    // dispose late response handles rather than continuing or hanging a task.
    function bounded(operation, cleanupLate) {
      return new Promise((resolve,reject) => {
        let settled = false;
        const abort = () => { if (!settled) { settled = true; reject(new Error('cancelled')); } };
        controller.signal.addEventListener('abort',abort,{once:true});
        if (!live()) { abort(); controller.signal.removeEventListener('abort',abort); return; }
        Promise.resolve().then(() => { if (!live()) throw new Error('cancelled'); return operation(); }).then(value => {
          controller.signal.removeEventListener('abort',abort);
          if (settled || !live()) {
            try { cleanupLate?.(value); } catch { /* discard late value */ }
            if (!settled) reject(new Error('expired')); settled = true; return;
          }
          settled = true; resolve(value);
        }, error => { controller.signal.removeEventListener('abort',abort); if (!settled) { settled = true; reject(error); } });
      });
    }
    try {
      const url = new URL(fields.url);
      const route = proxyRoute(await bounded(() => resolveProxy(fields.url)));
      if (!route || !proxyEnvironmentMatches(route,proxyEnvironment()) || !live()) throw new Error('unsupported_proxy');
      const answers = publicAnswers(await bounded(() => resolveHost(url.hostname)));
      if (!answers || !live()) throw new Error('non_public_dns');
      const pin = answers[0];
      const safe = scope.requestHeaders(detail);
      if (safe.cancel || !live()) throw new Error('request_denied');
      response = await bounded(() => openResponse({ url: fields.url, pin, route, headers: safe.requestHeaders,
        deadlineMs, signal: controller.signal }), late => late?.close?.());
      const approved = scope.responseHeaders({ ...detail, statusCode: response?.statusCode,
        responseHeaders: response?.responseHeaders });
      if (!live() || approved.cancel || typeof response?.body?.[Symbol.asyncIterator] !== 'function'
          || typeof response.complete !== 'function' || typeof response.close !== 'function') throw new Error('response_denied');
      const expected = Number(approved.responseHeaders['Content-Length'][0]);
      const iterator = response.body[Symbol.asyncIterator]();
      while (true) {
        const next = await bounded(() => iterator.next(), late => { if (Buffer.isBuffer(late?.value)) late.value.fill(0); });
        if (next.done) break;
        if (!Buffer.isBuffer(next.value) || !live()) throw new Error('invalid_chunk');
        const chunk = next.value;
        if (length + chunk.length > expected || length + chunk.length > MAX_RESPONSE_BYTES
            || totalBytes + length + chunk.length > MAX_DECLARED_BYTES) { chunk.fill(0); throw new Error('body_budget'); }
        length += chunk.length; chunks.push(chunk);
      }
      if (length !== expected || response.complete() !== true || !live()) throw new Error('incomplete_body');
      // Re-resolve through the same main-provided resolver before publishing;
      // any private answer, changed pin or proxy route discards the result.
      const after = publicAnswers(await bounded(() => resolveHost(url.hostname)));
      const routeAfter = proxyRoute(await bounded(() => resolveProxy(fields.url)));
      if (!after || JSON.stringify(after)!==JSON.stringify(answers) || JSON.stringify(routeAfter)!==JSON.stringify(route)
          || !proxyEnvironmentMatches(routeAfter,proxyEnvironment()) || !live()) throw new Error('network_changed');
      response.close(); responseClosed = true;
      if (!live()) throw new Error('cancelled');
      returned = Buffer.concat(chunks,length); bodies.add(returned); totalBytes += length;
      let released = false;
      const release = () => { if (!released) { released = true; returned.fill(0); bodies.delete(returned); } };
      success = true;
      // No raw stream/socket, URL, cookie, provider configuration or frame evidence leaks.
      const headers = Object.freeze(Object.fromEntries(Object.entries(approved.responseHeaders)
        .map(([name,values]) => [name,Object.freeze([...values])])));
      const result = Object.freeze({ bytes: length, headers, body: returned, release });
      RESPONSES.set(result, { scope, webContentsId, ...fields, used: false, released: () => released,
        digest: crypto.createHash('sha256').update(returned).digest('hex') });
      return result;
    } catch { return null; }
    finally {
      clearTimeout(timer);
      try { if (!responseClosed) response?.close?.(); } catch { close(); }
      for (const chunk of chunks) chunk.fill(0);
      chunks = []; busy = false; active = null;
      if (!success) { returned?.fill(0); close(); }
    }
  }
  return Object.freeze({ kind: 'browser-bounded-transport', fetch, close });
}
module.exports = { createComputerBrowserTransport, takeComputerBrowserResponse, MAX_FETCH_MS };
