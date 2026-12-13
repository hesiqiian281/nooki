'use strict';
const { carryTlsFailure } = require('./computer-web-tls-diagnostic');
const { carryResponseFailure } = require('./computer-web-response-diagnostic');
const { tagDocumentRedirectReceipt } = require('./computer-web-redirect-policy');
const crypto = require('node:crypto');
const { createPageCreationLease } = require('./computer-browser-page-creation');
const { isWebRequestScope, webDocumentTarget, readWebRequestScopeBinding } = require('./computer-web-request-scope');
const { createWebDocumentTransport, takeWebDocumentResponse } = require('./computer-web-request-transport');
const { createSemanticReferenceStore } = require('./computer-web-semantic-refs');
const { collectSemanticElements, readSemanticElement } = require('./computer-web-semantic-reader');
const { MAX_PROFILES } = require('./computer-web-playwright');
const { isFormDraftScope, claimFormDraftPage, draftBinding, collectDraftFields, createFormDraftStore,
  readDraftField, draftValueMatches, createDraftEvidence, releaseDraftEvidence } = require('./computer-web-form-draft');
const { readVisiblePublicBlocks, normalizePublicContent, publicContentProposal, createPublicContentEvidence,
  releasePublicContentEvidence, MAX_READS, MAX_TOTAL_CHARS, MAX_TOTAL_BYTES } = require('./computer-web-public-content');
const { readVisibleBingResults, bingResultsProposal, normalizeBingResults, createBingResultsEvidence,
  releaseBingResultsEvidence } = require('./computer-web-bing-search');
const releaseEvidence = evidence => { releasePublicContentEvidence(evidence); releaseBingResultsEvidence(evidence); };
const token = () => crypto.randomBytes(24).toString('hex');
// Only these fixed host functions run in the page. Never accept model JS/selectors.
const currentDocument = () => document;
const isCurrentDocument = value => value === document && ['interactive', 'complete'].includes(document.readyState);

// Separate from the immutable R3a offline manager. R3e3b wires a private main
// binding, still unprovisioned by default. Browser remains offline; only approved
// main-process document bytes reach a single expected route through fulfill.
function createSemanticNavigationBrowser({ driver = null, current = () => false, contentConfirm = null, searchConfirm = null,
  transportDependencies = {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, onSettled = () => {} } = {}) {
  let active = null, disposed = false, healthy = true, profiles = 0;
  const host = () => { try { return current() === true; } catch { return false; } };
  function release(job) {
    if (job.closed && job.cleanupDone && job.pending === 0 && job.transport.diagnostics().nativePending === 0 && active === job) {
      active = null; job.settleExit(Object.freeze({ ok: healthy }));
      try { onSettled(); } catch { /* lifecycle notification cannot grant authority */ }
    }
  }
  function diagnostics() {
    if (active) release(active);
    const reason = disposed ? 'exiting' : !healthy ? 'cleanup_failed' : active ? 'busy'
      : profiles >= MAX_PROFILES ? 'profile_limit' : !driver?.launch ? 'runtime_unavailable'
        : typeof driver.status === 'function' ? driver.status().reason : 'ready';
    return Object.freeze({ reason, profiles, activeSlots: active || driver?.isBusy?.() === true ? 1 : 0,
      nativePending: (active?.pending || 0) + (active?.transport.diagnostics().nativePending || 0),
      retainedHandles: (active?.scan?.rows.length || 0) + (active?.draftScan?.rows.length || 0), browserOffline: true,
      cleanupStage: active?.cleanupStage || 'idle', cleanupPending: active?.exitPending === true });
  }
  function track(job, operation) {
    job.pending++;
    return Promise.resolve().then(operation).finally(() => { job.pending--; release(job); });
  }
  function live(job) { return healthy && !job.closed && host() && job.scope.live() && (!job.draftScope || job.draftScope.live()); }
  function bounded(job, operation, cleanupLate, capture) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const abort = () => { if (!settled) { settled = true; reject(Error('stopped')); } };
      job.controller.signal.addEventListener('abort', abort, { once: true });
      if (!live(job)) { abort(); job.controller.signal.removeEventListener('abort', abort); return; }
      const pending = track(job, () => { if (!live(job)) throw Error('stopped'); return operation(); });
      capture?.(pending);
      pending.then(value => {
        if (settled || !live(job)) {
          if (cleanupLate) void nativeCleanup(job, () => cleanupLate(value));
          if (!settled) { settled = true; reject(Error('stopped')); } return;
        }
        settled = true; resolve(value);
      }, error => { if (!settled) { settled = true; reject(error); } }).finally(() => job.controller.signal.removeEventListener('abort', abort));
    });
  }
  async function nativeCleanup(job, operation) {
    try { await track(job, operation); } catch { healthy = false; }
  }
  async function clearDocument(job) {
    for (const evidence of job.draftEvidence) releaseDraftEvidence(evidence);
    job.draftEvidence.clear();
    for (const evidence of job.contentEvidence) releaseEvidence(evidence);
    job.contentEvidence.clear();
    job.store?.clear(); job.draftStore?.clear();
    const scan = job.scan, draftScan = job.draftScan, document = job.document;
    job.scan = null; job.draftScan = null; job.document = null;
    await Promise.all([scan ? nativeCleanup(job, () => scan.release()) : null,
      draftScan ? nativeCleanup(job, () => draftScan.release()) : null,
      document ? nativeCleanup(job, () => document.handle.dispose()) : null]);
  }
  function close(job) {
    if (job.cleanup) return job.cleanup;
    for (const evidence of job.draftEvidence) releaseDraftEvidence(evidence);
    job.draftEvidence.clear();
    // Retire readable proof synchronously, before asynchronous native teardown.
    for (const evidence of job.contentEvidence) releaseEvidence(evidence);
    job.contentEvidence.clear();
    job.closed = true; job.offDraft?.(); job.draftScope?.revoke(); job.controller.abort(); clearTimer(job.timer); job.off?.();
    // The binding otherwise closes its browser on scope revocation before this
    // owner has disposed DOM handles/context. Transfer only cleanup ordering,
    // never live authority; its independent watchdog still closes on a hang.
    job.pageCreation?.beginCleanup(); job.browser?.beginCleanup?.();
    const context = job.context, browser = job.browser;
    job.cleanup = Promise.resolve().then(async () => {
      job.transport.close(); job.scope.revoke();
      let timeout;
      // Playwright recommends closing contexts before the browser. Parallel close
      // can destroy the transport while handles/context are still being disposed.
      // A failure remains terminal, but MUST still attempt browser cleanup.
      const closing = (async () => {
        job.cleanupStage = 'handles';
        await clearDocument(job);
        job.cleanupStage = 'context';
        if (context) await nativeCleanup(job, () => context.close());
        job.cleanupStage = 'browser';
        if (browser) {
          try {
            await track(job, () => browser.close()); job.pageCreation?.browserExitConfirmed();
            if (job.pageAttempt) await job.pageAttempt.catch(() => {});
          }
          catch { healthy = false; }
        }
        job.cleanupStage = 'settled';
      })();
      const drained = await Promise.race([closing.then(() => true), new Promise(resolve => {
        timeout = setTimer(() => resolve(false), 2000);
      })]); clearTimer(timeout);
      const finishCleanup = () => {
        job.exitPending = false; job.cleanupDone = true;
        job.navigation = null; job.page = null; job.frame = null; job.context = null; job.browser = null;
        release(job);
      };
      // The context/handles are already gone and the ONLY original promise
      // left is our own browser.close. Two seconds is a response fence, not
      // proof of failure. Keep the slot occupied until that promise settles.
      // Late DNS/input/context operations remain terminal failures below.
      if (!drained && healthy && job.cleanupStage === 'browser' && job.pending === 1
          && job.transport.diagnostics().nativePending === 0) {
        job.exitPending = true;
        void closing.then(finishCleanup, () => { healthy = false; finishCleanup(); });
        return Object.freeze({ ok: false, pending: true });
      }
      if (!drained || job.pending > 0 || job.transport.diagnostics().nativePending > 0) healthy = false;
      finishCleanup(); return Object.freeze({ ok: drained && healthy });
    });
    return job.cleanup;
  }
  async function binding(job) {
    const doc = job.document;
    if (!live(job) || job.navigation || !doc || !job.page || job.page.isClosed() || job.page.frames().length !== 1
        || job.page.mainFrame() !== job.frame || job.page.url() !== doc.url
        || await doc.handle.evaluate(isCurrentDocument) !== true || !live(job) || doc !== job.document) return null;
    return { pageId: job.pageId, documentId: doc.id, generation: doc.generation, url: doc.url };
  }
  async function routeDocument(job, route) {
    let body, handled;
    try {
      const request = route.request(), nav = job.navigation;
      if (request.resourceType() !== 'document') { await track(job, () => route.abort('blockedbyclient')); return; }
      if (!live(job) || !nav || nav.matched || !request.isNavigationRequest() || request.method() !== 'GET'
          || request.postData() !== null || request.redirectedFrom() !== null || request.frame() !== job.frame
          || request.url() !== nav.url) throw Error('unexpected_navigation');
      nav.matched = true;
      handled = nav;
      const response = await bounded(job, () => job.transport.fetch({ id: nav.id, mode: nav.mode, url: nav.url }), late => late?.release());
      body = takeWebDocumentResponse(response, { scope: job.scope, id: nav.id, url: nav.url });
      if (!body || !live(job) || nav !== job.navigation) throw Error('response_unbound');
      const payload = body; body = null;
      nav.redirect = payload.redirect;
      // Buffer stays alive until native fulfill settles, even if cancellation wins.
      let payloadStarted = false;
      try {
        await bounded(job, () => { payloadStarted = true;
          return Promise.resolve().then(() => {
            if (!live(job) || nav !== job.navigation) throw Error('stopped');
            return route.fulfill({ status: 200, headers: payload.headers, body: payload.body });
          })
            .finally(() => payload.body.fill(0)); });
      } finally { if (!payloadStarted) payload.body.fill(0); }
      if (!live(job) || nav !== job.navigation) throw Error('stopped');
      nav.fulfilled = true;
    } catch {
      body?.body.fill(0);
      void nativeCleanup(job, () => route.abort('blockedbyclient')); void close(job);
    } finally { handled?.finish(); }
  }
  async function navigate(job, raw) {
    if (!live(job) || job.busy || !raw || Object.keys(raw).sort().join(',') !== (raw.mode === 'search' ? 'mode' : 'mode,url')) {
      void close(job); return { ok: false, code: 'navigation_denied' };
    }
    const target = webDocumentTarget(job.scope, raw.mode, raw.url);
    if (!target) { void close(job); return { ok: false, code: 'navigation_denied' }; }
    if (job.draftScope && (job.document || target !== readWebRequestScopeBinding(job.scope)?.url)) {
      void close(job); return { ok: false, code: 'draft_navigation_denied', goalVerified: false };
    }
    const mode = raw.mode; job.busy = true;
    try {
      await bounded(job, () => clearDocument(job));
      let finish; const done = new Promise(resolve => { finish = resolve; });
      const nav = { id: token(), url: target, mode, generation: ++job.generation,
        matched: false, fulfilled: false, committed: false, done, finish }; job.navigation = nav;
      await bounded(job, () => job.page.goto(target, { waitUntil: 'domcontentloaded', timeout: Math.min(15000, job.scope.remainingMs()) }));
      await bounded(job, () => nav.done);
      if (!live(job) || nav !== job.navigation || !nav.matched || !nav.fulfilled || !nav.committed
          || job.page.url() !== target || job.page.frames().length !== 1 || job.page.mainFrame() !== job.frame) throw Error('navigation_unverified');
      const handle = await bounded(job, () => job.page.evaluateHandle(currentDocument), late => late.dispose());
      if (!live(job)) { void nativeCleanup(job, () => handle.dispose()); throw Error('stopped'); }
      job.document = { handle, id: token(), generation: nav.generation, url: target };
      job.navigation = null;
      if (!await bounded(job, () => binding(job))) throw Error('document_changed');
      // Loaded host-owned document != a search result or the user's overall goal.
      // The isolated browser renders sanitized bytes at the original query URL;
      // the private receipt records the actual fetched URL, not live navigation.
      return tagDocumentRedirectReceipt(Object.freeze({ ok: true, outcome: 'document_loaded', generation: nav.generation, url: target, goalVerified: false }), nav.redirect);
    } catch {
      const diagnostic = job.transport.diagnostics(), networkCode = diagnostic.lastFailure;
      void close(job); return carryResponseFailure(carryTlsFailure(Object.freeze({ ok: false, code: 'navigation_uncertain',
        ...(networkCode ? { networkCode } : {}), goalVerified: false }), diagnostic), diagnostic);
    }
    finally { job.busy = false; }
  }
  async function observe(job) {
    if (!live(job) || job.busy) { void close(job); return { ok: false, code: 'stopped' }; }
    job.busy = true;
    try {
      const before = await bounded(job, () => binding(job)); if (!before) throw Error('document_changed');
      job.store.clear(); const old = job.scan; job.scan = null;
      if (old) await bounded(job, () => old.release());
      const scan = await bounded(job, () => collectSemanticElements(job.page), late => late?.release?.());
      if (!live(job)) { void nativeCleanup(job, () => scan?.release?.()); throw Error('stopped'); }
      if (!scan.ok) throw Error('scan_denied'); job.scan = scan;
      const after = await bounded(job, () => binding(job));
      if (JSON.stringify(before) !== JSON.stringify(after)) throw Error('document_changed');
      const result = await bounded(job, () => job.store.observe(scan.rows));
      if (!result.ok) throw Error('scan_denied'); return Object.freeze({ ...result, generation: after.generation, url: after.url });
    } catch { void close(job); return { ok: false, code: 'observation_denied' }; }
    finally { job.busy = false; }
  }
  async function follow(job, raw) {
    if (!live(job) || job.busy) { void close(job); return { ok: false, code: 'stopped' }; }
    job.busy = true; let ref;
    try { ref = await bounded(job, () => job.store.consume(raw)); }
    catch { /* cannot use stale document */ }
    finally { job.busy = false; }
    if (!ref || ref.kind !== 'link') { void close(job); return { ok: false, code: 'reference_denied' }; }
    // No element.click, JS handler or form activation: fetch the approved href.
    return webDocumentTarget(job.scope, 'navigate', ref.href) ? navigate(job, { mode: 'navigate', url: ref.href })
      : navigate(job, { mode: 'search' });
  }
  async function invalidateReferences(job) {
    if (!live(job) || job.busy) { void close(job); return { ok: false }; }
    job.busy = true;
    try {
      const before = await bounded(job, () => binding(job)); if (!before) throw Error('document_changed');
      for (const evidence of job.contentEvidence) releaseEvidence(evidence);
      job.contentEvidence.clear();
      for (const evidence of job.draftEvidence) releaseDraftEvidence(evidence);
      job.draftEvidence.clear(); job.draftStore?.clear();
      const draftScan = job.draftScan; job.draftScan = null;
      if (draftScan) await bounded(job, () => draftScan.release());
      job.store.clear(); const scan = job.scan; job.scan = null;
      if (scan) await bounded(job, () => scan.release());
      const after = await bounded(job, () => binding(job));
      if (JSON.stringify(before) !== JSON.stringify(after)) throw Error('document_changed');
      return Object.freeze({ ok: true, generation: after.generation, url: after.url });
    } catch { void close(job); return { ok: false }; }
    finally { job.busy = false; }
  }
  async function readPublicContent(job) {
    if (!live(job) || job.busy || typeof contentConfirm !== 'function' || job.contentReads >= MAX_READS) {
      void close(job); return { ok: false, code: 'public_content_denied' };
    }
    job.busy = true;
    try {
      const before = await bounded(job, () => binding(job)), proposal = publicContentProposal(job.scope, before);
      if (!proposal || job.readDocuments.has(before.documentId)) throw Error('content_denied');
      job.contentReads++; job.readDocuments.add(before.documentId);
      // Cancel-resistant native confirmations stay in the shared pending count.
      if (await bounded(job, () => contentConfirm(proposal, { signal: job.controller.signal })) !== true) throw Error('content_denied');
      const approved = await bounded(job, () => binding(job));
      if (JSON.stringify(before) !== JSON.stringify(approved)) throw Error('document_changed');
      const capturedAtMs = now();
      const raw = await bounded(job, () => job.document.handle.evaluate(readVisiblePublicBlocks));
      const after = await bounded(job, () => binding(job)), content = normalizePublicContent(raw);
      if (JSON.stringify(before) !== JSON.stringify(after) || !content
          || job.contentChars + content.chars > MAX_TOTAL_CHARS || job.contentBytes + content.bytes > MAX_TOTAL_BYTES) throw Error('content_denied');
      const evidence = createPublicContentEvidence(job.scope, after, raw, capturedAtMs, now);
      if (!evidence) throw Error('content_denied');
      job.contentEvidence.add(evidence);
      job.contentChars += content.chars; job.contentBytes += content.bytes;
      return Object.freeze({ ok: true, evidence, binding: Object.freeze({ ...after }), goalVerified: false, modelUpload: false });
    } catch { void close(job); return { ok: false, code: 'public_content_denied' }; }
    finally { job.busy = false; }
  }
  async function readSearchResults(job) {
    if (!live(job) || job.busy || typeof searchConfirm !== 'function' || job.contentReads >= MAX_READS) {
      void close(job); return { ok: false, code: 'search_results_denied' };
    }
    job.busy = true;
    try {
      const before = await bounded(job, () => binding(job)), proposal = bingResultsProposal(job.scope, before);
      if (!proposal || job.readDocuments.has(before.documentId)) throw Error('search_denied');
      job.contentReads++; job.readDocuments.add(before.documentId);
      if (await bounded(job, () => searchConfirm(proposal, { signal: job.controller.signal })) !== true) throw Error('search_denied');
      const approved = await bounded(job, () => binding(job));
      if (JSON.stringify(before) !== JSON.stringify(approved)) throw Error('document_changed');
      const capturedAtMs = now();
      const raw = await bounded(job, () => job.document.handle.evaluate(readVisibleBingResults, proposal.query));
      const after = await bounded(job, () => binding(job)), normalizeDiagnosis = {},
        content = normalizeBingResults(raw, proposal.query, normalizeDiagnosis);
      if (JSON.stringify(before) !== JSON.stringify(after)) throw Error('document_changed');
      // Any typed bing_* stop (including the diagnosis-carrying sub-codes) must reach the
      // caller unchanged: normalising an unrecognised code to a generic one hides which
      // structural gate actually fired. The attached detail is structural only.
      if (raw?.ok === false && typeof raw.code === 'string' && raw.code.startsWith('bing_')) {
        const stop = Error(raw.code); if (raw.detail) stop.detail = raw.detail; throw stop;
      }
      if (!content) {
        const stop = Error('bing_structure_mismatch');
        if (normalizeDiagnosis.check) stop.detail = { check: normalizeDiagnosis.check };
        throw stop;
      }
      if (job.contentChars + content.chars > MAX_TOTAL_CHARS || job.contentBytes + content.bytes > MAX_TOTAL_BYTES) throw Error('bing_read_limit');
      const evidence = createBingResultsEvidence(job.scope, after, raw, capturedAtMs, now);
      if (!evidence) throw Error('search_denied');
      job.contentEvidence.add(evidence); job.contentChars += content.chars; job.contentBytes += content.bytes;
      return Object.freeze({ ok: true, evidence, binding: Object.freeze({ ...after }), goalVerified: false, modelUpload: false, externalNavigation: false });
    } catch (error) { void close(job);
      const code = typeof error?.message === 'string' && error.message.startsWith('bing_') ? error.message : 'search_results_denied';
      return { ok: false, code, ...(error?.detail ? { detail: error.detail } : {}) }; }
    finally { job.busy = false; }
  }
  async function observeDraft(job) {
    if (!live(job) || job.busy || !isFormDraftScope(job.draftScope, job.scope)) {
      void close(job); return { ok: false, code: 'draft_scope_denied' };
    }
    job.busy = true;
    try {
      const before = await bounded(job, () => binding(job));
      if (!before) throw Error('draft_document_changed');
      job.draftStore.clear(); const old = job.draftScan; job.draftScan = null;
      if (old) await bounded(job, () => old.release());
      const scan = await bounded(job, () => collectDraftFields(job.page), late => late?.release?.());
      if (!scan?.ok) throw Error('draft_fields_denied'); job.draftScan = scan;
      const answer = await bounded(job, () => job.draftStore.observe(scan.rows));
      if (!answer.ok || JSON.stringify(before) !== JSON.stringify(await bounded(job, () => binding(job)))) throw Error('draft_document_changed');
      if (!answer.elements.some(row => row.actionAvailable === true)) {
        const code = answer.elements.some(row => row.ambiguous) ? 'draft_fields_ambiguous' : 'draft_no_writable_fields';
        void close(job); return { ok: false, code, goalVerified: false };
      }
      return Object.freeze({ ...answer, generation: before.generation, url: before.url });
    } catch { void close(job); return { ok: false, code: 'draft_observation_denied', goalVerified: false }; }
    finally { job.busy = false; }
  }
  async function fillDraft(job, raw) {
    if (!live(job) || job.busy || !isFormDraftScope(job.draftScope, job.scope)) {
      void close(job); return { ok: false, code: 'draft_scope_denied', goalVerified: false };
    }
    job.busy = true; let issued = false;
    try {
      const proposal = await bounded(job, () => job.draftStore.consume(raw));
      if (!proposal || !draftBinding(job.draftScope, job.scope, await bounded(job, () => binding(job)))) throw Error('draft_reference_denied');
      const descriptor = await bounded(job, () => readDraftField(proposal.handle));
      if (JSON.stringify(descriptor) !== JSON.stringify(proposal.descriptor)) throw Error('draft_field_changed');
      await bounded(job, () => {
        if (!draftBinding(job.draftScope, job.scope, proposal.binding)) throw Error('draft_scope_denied');
        issued = true;
        return proposal.handle.fill(proposal.text, { timeout: Math.max(1, Math.min(3000, job.scope.remainingMs())) });
      });
      const sameValue = await bounded(job, () => proposal.handle.evaluate(draftValueMatches, proposal.text));
      const after = await bounded(job, () => binding(job));
      if (sameValue !== true || JSON.stringify(proposal.binding) !== JSON.stringify(after)
        || !draftBinding(job.draftScope, job.scope, after)
        || JSON.stringify(await bounded(job, () => readDraftField(proposal.handle))) !== JSON.stringify(proposal.descriptor)) throw Error('draft_verification_failed');
      // Only a local editing receipt, never proof that a live site accepted or saved anything.
      const evidence = createDraftEvidence(job.draftScope, job.scope, after, proposal.text.length, now);
      if (!evidence) throw Error('draft_evidence_denied');
      job.draftEvidence.add(evidence);
      return Object.freeze({ ok: true, status: 'draft_filled', generation: after.generation, url: after.url,
        evidence, binding: Object.freeze({ ...after }),
        localDraftOnly: true, networkWrites: false, submitted: false, goalVerified: false,
        textUnits: proposal.text.length });
    } catch {
      void close(job);
      return Object.freeze({ ok: false, code: issued ? 'draft_input_uncertain' : 'draft_input_denied',
        uncertain: issued, localDraftOnly: true, submitted: false, goalVerified: false });
    } finally { job.busy = false; }
  }
  async function prepare(scope, options = {}) {
    if (!options || Array.isArray(options) || Object.keys(options).some(key => key !== 'draftScope')) return null;
    const draftScope = options.draftScope;
    if (Object.hasOwn(options, 'draftScope') && !isFormDraftScope(draftScope, scope)) return null;
    if (diagnostics().reason !== 'ready' || !host() || !isWebRequestScope(scope) || !scope.live()) return null;
    const transport = createWebDocumentTransport({ ...transportDependencies, scope, now }); if (!transport) return null;
    const job = { scope, transport, draftScope, draftScan: null, draftEvidence: new Set(), pageId: token(), generation: 0, pending: 0, busy: false, closed: false,
      cleanupDone: false, controller: new AbortController(), scan: null, document: null, navigation: null,
      contentReads: 0, contentChars: 0, contentBytes: 0, readDocuments: new Set(), contentEvidence: new Set() };
    job.exitSettlement = new Promise(resolve => { job.settleExit = resolve; });
    if (draftScope && !claimFormDraftPage(draftScope, scope, job.pageId)) return null;
    active = job; profiles++;
    job.timer = setTimer(() => { void close(job); }, Math.max(1, scope.remainingMs())); job.timer.unref?.();
    job.off = scope.onRevoked(() => { void close(job); });
    if (draftScope) job.offDraft = draftScope.onRevoked(() => { if (!job.closed) void close(job); });
    job.store = createSemanticReferenceStore({ scope, now, readBinding: () => binding(job), readElement: readSemanticElement });
    if (draftScope) job.draftStore = createFormDraftStore({ scope: draftScope, networkScope: scope, now, readBinding: () => binding(job) });
    try {
      const browser = await bounded(job, () => driver.launch({ headless: readWebRequestScopeBinding(scope)?.visibleBrowser === false, chromiumSandbox: true,
        timeout: Math.min(15000, scope.remainingMs()), args: ['--disable-background-networking', '--disable-component-update', '--disable-sync',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] }, scope), late => late.close());
      if (!live(job)) { void nativeCleanup(job, () => browser.close()); throw Error('stopped'); }
      job.browser = browser;
      job.browser.on('disconnected', () => { void close(job); });
      const context = await bounded(job, () => job.browser.newContext({ offline: true, javaScriptEnabled: false, serviceWorkers: 'block',
        acceptDownloads: false, permissions: [], ignoreHTTPSErrors: false, bypassCSP: false, viewport: { width: 1024, height: 720 } }), late => late.close());
      if (!live(job)) { void nativeCleanup(job, () => context.close()); throw Error('stopped'); }
      job.context = context;
      job.pageCreation = createPageCreationLease({ context, onUnexpectedClose: () => { void close(job); } });
      await bounded(job, () => job.context.route('**/*', route => track(job, () => routeDocument(job, route))));
      if (typeof job.context.routeWebSocket !== 'function') throw Error('missing_websocket_guard');
      await bounded(job, () => job.context.routeWebSocket('**/*', socket => { void nativeCleanup(job, () => socket.close()); }));
      job.context.on('serviceworker', () => { void close(job); });
      job.context.on('page', page => {
        if (job.creatingPage && !job.page) job.page = page;
        else if (page !== job.page) { void nativeCleanup(job, () => page.close()); void close(job); }
      });
      job.creatingPage = true;
      const page = await bounded(job, () => job.pageCreation.create(), late => late.close(), pending => { job.pageAttempt = pending; }); job.creatingPage = false;
      if (!live(job)) { void nativeCleanup(job, () => page.close()); throw Error('stopped'); }
      if (job.page && job.page !== page || page.url() !== 'about:blank' || page.isClosed() || page.frames().length !== 1) throw Error('unexpected_page');
      job.page = page; job.frame = page.mainFrame();
      for (const event of ['close', 'crash', 'worker', 'filechooser', 'frameattached', 'framedetached']) page.on(event, () => { void close(job); });
      page.on('download', value => { void nativeCleanup(job, () => value.cancel()); void close(job); });
      page.on('dialog', value => { void nativeCleanup(job, () => value.dismiss()); void close(job); });
      page.on('framenavigated', frame => {
        const nav = job.navigation;
        if (!live(job) || frame !== job.frame || !nav?.matched || nav.committed || frame.url() !== nav.url || page.url() !== nav.url) void close(job);
        else nav.committed = true;
      });
      if (!live(job)) throw Error('stopped');
      return Object.freeze({ kind: 'semantic-navigation-browser', navigate: raw => navigate(job, raw), observe: () => observe(job),
        ...(draftScope ? { observeDraft: () => observeDraft(job), fillDraft: raw => fillDraft(job, raw) } : {}),
        follow: raw => follow(job, raw), invalidateReferences: () => invalidateReferences(job), readPublicContent: () => readPublicContent(job),
        readSearchResults: () => readSearchResults(job), close: () => close(job), live: () => {
          if (!live(job)) { void close(job); return false; } return true;
        } });
    } catch { await close(job); return null; }
  }
  return Object.freeze({ prepare, diagnostics,
    // MAIN-only settlement signal, not an action or renewed permission. Capture
    // the current owner; cancellation alone never resolves its native work.
    whenIdle: () => active ? active.exitSettlement : Promise.resolve(Object.freeze({ ok: healthy })),
    dispose: async () => {
    disposed = true;
    const closed = active ? await close(active) : { ok: healthy };
    const runtime = typeof driver?.dispose === 'function' ? await driver.dispose() : { ok: true };
    return { ok: (closed.ok === true || closed.pending === true && !active) && runtime.ok === true && healthy };
  } });
}
module.exports = { createSemanticNavigationBrowser, currentDocument, isCurrentDocument };
