'use strict';
// Main-only, separately confirmed script-session authority. Nothing in a model
// packet, readonly grant or local-draft grant can manufacture this capability.
const { normalizeWebResource } = require('./computer-resource-authorization');
const { isWebRequestScope, readWebRequestScopeBinding } = require('./computer-web-request-scope');
const { waitForComputerPreparation } = require('./computer-task-preparation');
const SCOPES = new WeakMap(), TICKETS = new WeakMap();
const LIMITS = Object.freeze({ maxRequests: 64, maxResponseBytes: 2 * 1024 * 1024,
  maxTotalBytes: 8 * 1024 * 1024, maxConcurrent: 4 });
const ACCEPT = Object.freeze({ document: 'text/html', script: 'application/javascript',
  stylesheet: 'text/css', fetch: 'application/json' });
const siteContextOptions = () => ({ offline: true, javaScriptEnabled: true, serviceWorkers: 'block',
  acceptDownloads: false, permissions: [], ignoreHTTPSErrors: false, bypassCSP: false,
  viewport: { width: 1024, height: 720 } });
const exact = (x, keys) => x && typeof x === 'object' && !Array.isArray(x)
  && Object.keys(x).sort().join(',') === keys.slice().sort().join(',');
function isWebSiteScope(scope) { return !!scope && SCOPES.has(scope); }
function matchesWebSiteNetwork(scope, network) { return isWebSiteScope(scope) && SCOPES.get(scope).network === network && scope.live(); }
function readWebSiteBinding(scope) { return isWebSiteScope(scope) && scope.live() ? SCOPES.get(scope).binding : null; }
function readWebSiteTicket(ticket) {
  const grant = TICKETS.get(ticket);
  return grant?.scope.canRequest() ? grant : null;
}
function takeWebSiteHttpTicket(ticket, url) {
  const grant = readWebSiteTicket(ticket);
  if (!grant || grant.used || grant.url !== url) return null;
  grant.used = true; return url;
}
function createWebSiteAuthorizer({ confirm, current, now = Date.now } = {}) {
  if (![confirm, current, now].every(fn => typeof fn === 'function')) throw Error('invalid_site_authorizer');
  const used = new WeakSet(); let active = null;
  const currentTask = () => { try { return current() === true; } catch { return false; } };
  async function authorize(raw) {
    const automatic = raw?.automaticAssets === 'same-origin-bootstrap-v1';
    const ordinaryInput = raw?.ordinaryInput === true;
    if (active || !exact(raw, ['networkScope', 'resources', ...(Object.hasOwn(raw || {}, 'automaticAssets') ? ['automaticAssets'] : []),
        ...(Object.hasOwn(raw || {}, 'ordinaryInput') ? ['ordinaryInput'] : [])])
        || Object.hasOwn(raw || {}, 'ordinaryInput') && (!ordinaryInput || !automatic)
        || Object.hasOwn(raw || {}, 'automaticAssets') && !automatic || !isWebRequestScope(raw.networkScope)
        || used.has(raw.networkScope) || !currentTask()) return null;
    const network = raw.networkScope, binding = readWebRequestScopeBinding(network);
    if (!binding || !Array.isArray(raw.resources) || !raw.resources.length || raw.resources.length > LIMITS.maxRequests) return null;
    const seen = new Set(), resources = [];
    for (const row of raw.resources) {
      if (!exact(row, ['url', 'type']) || !Object.hasOwn(ACCEPT, row.type)
          || !row.url || normalizeWebResource(row.url) !== row.url
          || new URL(row.url).origin !== binding.origin || seen.has(row.url)) return null;
      seen.add(row.url); resources.push(Object.freeze({ url: row.url, type: row.type }));
    }
    if (resources.filter(row => row.type === 'document').length !== 1
        || !resources.some(row => row.type === 'document' && row.url === binding.url)
        || !automatic && !resources.some(row => row.type === 'script')) return null;
    used.add(network);
    const controller = new AbortController(), job = { controller, pending: false, finished: false }; active = job;
    const live = () => {
      if (controller.signal.aborted) return false;
      if (!network.live() || !currentTask() || now() >= binding.expiresAtMs) { controller.abort(); return false; }
      return true;
    };
    const offParent = network.onRevoked(() => controller.abort());
    const clearJob = () => { if (job.finished && !job.pending && active === job) active = null; };
    let transferred = false;
    try {
      const approved = await waitForComputerPreparation(signal => {
        job.pending = true;
        return Promise.resolve().then(() => confirm(Object.freeze({ operation: 'web-script-site-session',
          ...binding, resources: Object.freeze(resources.slice()), limits: LIMITS,
          browserOffline: true, javaScript: true, exactManifestOnly: !automatic,
          siteRequestsMayAffectServer: true, input: ordinaryInput, submission: false, modelUpload: false,
          ...(ordinaryInput ? { ordinaryInput: true, freezeBeforeInput: true, networkWrites: false, maxTextUnits: 280 } : {}),
          cookies: false, existingBrowserProfile: false, redirects: false,
          ...(automatic ? { automaticAssets: 'same-origin-bootstrap-v1', automaticTypes: Object.freeze(['script', 'stylesheet', 'fetch']),
            query: false, optionalResources: 'block-without-loading' } : {}),
          automaticUnknownRequests: 'stop-before-send', additionalOrigins: false }), { signal }))
          .finally(() => { job.pending = false; clearJob(); });
      }, { controller, expiresAtMs: binding.expiresAtMs, current: live, now });
      // An already running readonly transport cannot be converted into a script
      // session. Conversely, approving this path reserves its parent network
      // grant so the readonly transport cannot consume it in parallel.
      if (approved !== true || !live() || !network.claimTransport()) return null;
      let claimed = false, issued = 0, timer, frozen = false;
      const issuedURLs = new Set(), admitted = new Map(resources.map(row => [row.url, row]));
      const scope = Object.freeze({ kind: 'web-script-site-scope', live,
        // One-way host boundary. Bootstrap permission is never input/autosave
        // permission, even for an already admitted same-origin URL or ticket.
        canRequest: () => !frozen && live(),
        freezeBootstrap: () => { if (!claimed || !live()) return false; frozen = true; return true; },
        remainingMs: () => live() ? Math.max(0, binding.expiresAtMs - now()) : 0,
        claimRelay: () => { if (claimed || !live()) return false; claimed = true; return true; },
        resource(url, type) {
          if (frozen || !live() || typeof url !== 'string' || !Object.hasOwn(ACCEPT, type)) return null;
          const row = admitted.get(url); return row?.type === type ? row : null;
        },
        // Host route only. The explicit bootstrap grant covers anonymous GETs
        // of these types at this origin, NOT future field/input or model data.
        admit(url, type) {
          if (scope.resource(url, type)) return true;
          if (frozen || !automatic || !live() || !['script', 'stylesheet', 'fetch'].includes(type)
              || admitted.has(url) || admitted.size >= LIMITS.maxRequests || !url
              || normalizeWebResource(url) !== url || new URL(url).origin !== binding.origin) return false;
          admitted.set(url, Object.freeze({ url, type })); return true;
        },
        ignoresOptional: type => automatic && ['image', 'font', 'media', 'other'].includes(type),
        issue(url, type) {
          if (!claimed || !scope.resource(url, type) || issuedURLs.has(url) || issued >= LIMITS.maxRequests) return null;
          issued++; issuedURLs.add(url);
          const ticket = Object.freeze({}); TICKETS.set(ticket, { scope, url, type, used: false }); return ticket;
        },
        revoke() { controller.abort(); network.revoke(); },
        onRevoked(listener) {
          if (typeof listener !== 'function') throw Error('invalid_listener');
          if (!live()) { listener(); return () => {}; }
          controller.signal.addEventListener('abort', listener, { once: true });
          return () => controller.signal.removeEventListener('abort', listener);
        },
        diagnostics: () => Object.freeze({ issued, admitted: admitted.size, maxRequests: LIMITS.maxRequests,
          networkPhase: frozen ? 'frozen' : 'bootstrap' }) });
      SCOPES.set(scope, { network, binding: Object.freeze({ ...binding, resources: Object.freeze(resources.slice()),
        ...(ordinaryInput ? { ordinaryInput: true } : {}),
        ...(automatic ? { automaticAssets: 'same-origin-bootstrap-v1' } : {}) }) });
      timer = setTimeout(() => scope.revoke(), Math.max(1, scope.remainingMs())); timer.unref?.();
      controller.signal.addEventListener('abort', () => { clearTimeout(timer); offParent(); }, { once: true });
      transferred = true; return scope;
    } catch { return null; }
    finally {
      if (!transferred) { controller.abort(); offParent(); }
      job.finished = true; clearJob();
    }
  }
  return Object.freeze({ authorize, cancel: () => active?.controller.abort() });
}
module.exports = { createWebSiteAuthorizer, isWebSiteScope, readWebSiteBinding, matchesWebSiteNetwork,
  readWebSiteTicket, takeWebSiteHttpTicket, siteContextOptions, LIMITS, ACCEPT };
