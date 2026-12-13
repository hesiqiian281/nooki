'use strict';
const crypto = require('node:crypto');
const { normalizeWebResource } = require('./computer-resource-authorization');
const { MAX_REQUESTS } = require('./computer-browser-scope');
const { takeComputerBrowserResponse } = require('./computer-browser-transport');
const MAX_PENDING = 16;
const LIMITS = Object.freeze({ stylesheet: 256 * 1024, image: 2 * 1024 * 1024, font: 1024 * 1024 });

// Main-only request ledger. Protocol Request has no native request id: correlate
// it with one exact, never-reused URL admitted by OUR contents/main frame.
// Ambiguous/replayed URLs fail closed, not guessed by order or caller headers.
function createComputerBrowserResources({ scope, transport, webContentsId, readFrame, live }) {
  const url = scope.describe().url, origin = new URL(url).origin;
  const entries = new Map(), urls = new Map();
  let root, document, sealed = false, pending = 0, tail = Promise.resolve(), summary;
  const fail = () => { scope.invalidate(); return false; };
  const positive = value => Number.isSafeInteger(value) && value > 0;
  function frameIdentity(frame) {
    if (!frame || frame.parent !== null || frame.detached || frame.url !== url
        || !['null', origin].includes(frame.origin) || !positive(frame.processId)
        || !positive(frame.routingId) || !positive(frame.frameTreeNodeId)) return null;
    return JSON.stringify([frame.url, frame.origin, frame.processId, frame.routingId, frame.frameTreeNodeId]);
  }
  function stable() {
    try { return live() && (!document || frameIdentity(readFrame()) === document); }
    catch { return false; }
  }
  scope.onInvalidated(() => { entries.clear(); urls.clear(); root = null; document = null; summary = null; });
  function admit(detail) {
    if (!live()) return false;
    const main = detail?.resourceType === 'mainFrame', passive = Object.hasOwn(LIMITS, detail?.resourceType || '');
    try {
      if (!main && !passive) return false;
      if (detail.webContentsId !== webContentsId || detail.method !== 'GET'
          || detail.uploadData !== undefined && (!Array.isArray(detail.uploadData) || detail.uploadData.length)
          || !Number.isSafeInteger(detail.id) || detail.id < 0 || detail.frame !== readFrame() || detail.frame.parent !== null
          || normalizeWebResource(detail.url) !== detail.url || new URL(detail.url).origin !== origin) return main ? fail() : false;
      if (main ? root || detail.url !== url || detail.initiatorOrigin !== undefined
        : sealed || !root?.published || !frameIdentity(detail.frame) || detail.initiatorOrigin !== detail.frame.origin) return main ? fail() : false;
      if (!stable() || entries.has(detail.id) || urls.has(detail.url) || entries.size >= MAX_REQUESTS || pending >= MAX_PENDING) return fail();
      if (!main) document ||= frameIdentity(detail.frame);
      const entry = { id: detail.id, url: detail.url, resourceType: detail.resourceType,
        initiator: detail.initiatorOrigin, claimed: false, published: false, headerSeen: false };
      entries.set(entry.id, entry); urls.set(entry.url, entry); pending++;
      if (main) root = entry;
      return true;
    } catch { return main ? fail() : false; }
  }
  function match(detail) {
    const entry = entries.get(detail?.id);
    return live() && entry && detail.webContentsId === webContentsId && detail.url === entry.url
      && detail.resourceType === entry.resourceType && detail.method === 'GET' ? entry : null;
  }
  async function respond(incoming) {
    const entry = urls.get(incoming?.url);
    if (!entry || entry.claimed || !stable() || incoming.method !== 'GET' || incoming.body !== null
        || incoming.initiatorOrigin !== entry.initiator) { fail(); return new Response(null, { status: 403 }); }
    entry.claimed = true; // Burn before queueing; caller cannot race two protocol consumers.
    const operation = tail.then(async () => {
      let approved;
      try {
        if (!stable()) throw Error('identity_changed');
        const fields = { id: entry.id, url: entry.url, resourceType: entry.resourceType };
        const result = await transport.fetch(fields);
        approved = takeComputerBrowserResponse(result, { ...fields, scope, webContentsId });
        if (!approved || !stable() || LIMITS[entry.resourceType] && approved.bytes > LIMITS[entry.resourceType]) throw Error('response_denied');
        const response = new Response(approved.body, { status: 200,
          headers: Object.fromEntries(Object.entries(approved.headers).map(([name, values]) => [name, values[0]])) });
        entry.source = Object.freeze({ bytes: approved.bytes, digest: approved.digest, headers: approved.headers });
        entry.published = true;
        return response;
      } catch { fail(); return new Response(null, { status: 403 }); }
      finally { approved?.body.fill(0); pending--; }
    });
    // Only one underlying transport operation runs. Cancellation revokes the
    // shared scope, so queued operations make no late DNS/HTTP request.
    tail = operation.then(() => {});
    return operation;
  }
  return Object.freeze({ admit, respond, stable,
    requestHeaders(detail) {
      const entry = match(detail);
      return entry ? { requestHeaders: { Accept: entry.resourceType === 'mainFrame' ? 'text/html' : '*/*', 'Cache-Control': 'no-store' } } : { cancel: true };
    },
    responseHeaders(detail) {
      const entry = match(detail);
      if (!entry?.published || entry.headerSeen || detail.statusCode !== 200) { fail(); return { cancel: true }; }
      entry.headerSeen = true;
      return { responseHeaders: Object.fromEntries(Object.entries(entry.source.headers).map(([name, values]) => [name, [...values]])) };
    },
    seal() {
      if (sealed || !root?.published || pending !== 0 || !stable()
          || [...entries.values()].some(entry => !entry.published)) return fail();
      sealed = true;
      const manifest = [...entries.values()].map(entry => [entry.id, entry.url, entry.resourceType, entry.source.bytes, entry.source.digest]);
      summary = Object.freeze({ count: manifest.length, bytes: manifest.reduce((sum, row) => sum + row[3], 0),
        manifestDigest: crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex') });
      return true;
    },
    rootSource: () => live() && root?.published ? root.source : null,
    summary: () => sealed && stable() ? summary : null,
  });
}
module.exports = { createComputerBrowserResources, MAX_PENDING, LIMITS };
