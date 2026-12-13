'use strict';
// Main-private adapter: a provisioned inventory is NOT a live task permission.
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { isWebRequestScope, readWebRequestScopeBinding } = require('./computer-web-request-scope');
const { isWebSiteScope, readWebSiteBinding, siteContextOptions } = require('./computer-web-site-scope');
const { createReviewedRuntimeDriver } = require('./computer-web-runtime-loader');
function baselineValid(value, mode) {
  const edge = value?.browser === 'edge' && mode === 'personal-test';
  return value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).sort().join('|') === (edge ? 'browser|distributionApproved|manifestPath|reviewedManifestSha256|root|usage'
      : 'distributionApproved|manifestPath|reviewedManifestSha256|root|usage') &&
    ['root', 'manifestPath'].every(key => typeof value[key] === 'string' && path.isAbsolute(value[key])) &&
    /^[a-f0-9]{64}$/.test(value.reviewedManifestSha256) &&
    (['local-fixture', 'personal-test'].includes(mode) ? value.usage === mode && value.distributionApproved === false
      : mode === 'production' && value.usage === 'production' && value.distributionApproved === true);
}
function createWebRuntimeBinding({ baseline = null, mode = 'production', current = () => false, browserVisibility = 'visible',
  driverFactory = createReviewedRuntimeDriver } = {}) {
  const config = baselineValid(baseline, mode) && ['visible', 'background'].includes(browserVisibility)
    && (browserVisibility === 'visible' || ['personal-test', 'local-fixture'].includes(mode)) ? Object.freeze({ ...baseline }) : null;
  const used = new WeakSet(); let active = null, loader = null, disposed = false, healthy = true;
  const live = () => {
    try { return !disposed && healthy && current() === true && active && active.scope.live(); }
    catch { return false; }
  };
  function status() {
    const state = loader?.diagnostics();
    const reason = disposed ? 'exiting' : !config ? 'runtime_unavailable' : !healthy || state?.reason === 'cleanup_failed'
      ? 'cleanup_failed' : active || state?.occupied ? 'busy' : state?.reason === 'profile_limit' ? 'profile_limit' : 'ready';
    return Object.freeze({ reason, available: reason === 'ready', provisioned: !!config,
      inventoryVerified: false, launchPermission: false });
  }
  const isBusy = () => Boolean(active || loader?.diagnostics().occupied);
  function finish(job) {
    clearTimeout(job.timer); clearTimeout(job.cleanupTimer); job.off?.();
    if (active === job) active = null;
  }
  function close(job) {
    if (job.closing) return job.closing;
    if (!job.browser) return Promise.resolve({ ok: false }); // Launch still pending, never release.
    clearTimeout(job.cleanupTimer);
    job.closing = Promise.resolve().then(() => job.browser.close()).then(() => {
      finish(job); return { ok: true };
    }, () => { healthy = false; throw Error('runtime_cleanup_failed'); });
    return job.closing;
  }
  async function launch(options, scope) {
    if (!status().available) throw Error('runtime_' + status().reason);
    if (!(isWebRequestScope(scope) || isWebSiteScope(scope)) || !scope.live() || used.has(scope)) throw Error('runtime_scope_rejected');
    const binding = isWebSiteScope(scope) ? readWebSiteBinding(scope) : readWebRequestScopeBinding(scope);
    if (binding?.visibleBrowser !== (browserVisibility === 'visible')
        || options?.headless !== (browserVisibility === 'background')) throw Error('runtime_visibility_rejected');
    try { if (current() !== true) throw Error('not_current'); } catch { throw Error('runtime_scope_rejected'); }
    const job = { scope, browser: null, closing: null }; active = job; used.add(scope);
    job.timer = setTimeout(() => scope.revoke(), Math.max(1, scope.remainingMs())); job.timer.unref?.();
    job.off = scope.onRevoked(() => {
      if (!job.ownerCleaning) void close(job).catch(() => { healthy = false; });
    });
    try {
      if (!loader) loader = driverFactory({ ...config, browserVisibility, authorized: live });
      job.browser = await loader.launch(options);
      if (!live()) { await close(job); throw Error('runtime_scope_rejected'); }
      return Object.freeze({ on: (...args) => job.browser.on(...args), beginCleanup: () => {
        if (job.ownerCleaning || job.closing) return;
        job.ownerCleaning = true;
        job.cleanupTimer = setTimeout(() => { healthy = false; void close(job).catch(() => {}); }, 2000);
        job.cleanupTimer.unref?.();
      }, newContext: value => {
        if (!live() || job.closing || job.ownerCleaning) throw Error('runtime_scope_rejected');
        if (isWebSiteScope(scope)) {
          if (job.siteContext || !isDeepStrictEqual(value, siteContextOptions())) throw Error('runtime_site_context_rejected');
          job.siteContext = true; return job.browser.newContext(siteContextOptions());
        }
        return job.browser.newContext(value);
      }, close: () => close(job) });
    } catch (error) {
      if (!job.browser && !loader?.diagnostics().occupied) finish(job);
      else if (!job.browser) healthy = false;
      throw error;
    }
  }
  return Object.freeze({ launch, status, isBusy, dispose: async () => {
    disposed = true; active?.scope.revoke();
    if (active?.browser) await close(active);
    const result = loader ? await loader.dispose() : { ok: true };
    return Object.freeze({ ok: result.ok === true && !active && !isBusy() && healthy });
  } });
}
module.exports = { baselineValid, createWebRuntimeBinding };
