'use strict';
const crypto = require('node:crypto');
const { readWebSiteBinding, matchesWebSiteNetwork } = require('./computer-web-site-scope');
const { readSemanticElement, hasSensitiveDocument } = require('./computer-web-semantic-reader');
const { createSemanticReferenceStore } = require('./computer-web-semantic-refs');
const { describeDraftField, validDraftDescriptor, hasSensitiveDraftDocument } = require('./computer-web-form-draft');
const { createSiteInputSession } = require('./computer-web-site-input');
const EVIDENCE = new WeakMap();
const sameRoot = root => root === document.documentElement;

// Fixed host reader, not page-provided JavaScript or a model selector. These
// references are observation-only: there is deliberately no consume/click API.
async function createWebSiteObserver({ page, scope, networkScope, includeFields = false, inputScope = null, relay = null, now = Date.now,
  onInputReady = null } = {}) {
  const binding = readWebSiteBinding(scope);
  if (!binding || !page || typeof includeFields !== 'boolean' || !matchesWebSiteNetwork(scope, networkScope)) throw Error('site_observation_denied');
  let closed = false, busy = false, epoch = 0, scans = 0;
  const pageId = crypto.randomBytes(24).toString('hex'), documentId = crypto.randomBytes(24).toString('hex');
  const root = await page.locator('html').elementHandle();
  if (!root) throw Error('site_observation_denied');
  const invalidate = frame => { if (!frame || frame === page.mainFrame()) { closed = true; epoch++; } };
  page.on('framenavigated', invalidate); page.on('close', invalidate);
  const off = scope.onRevoked(() => invalidate());
  async function readBinding() {
    if (closed || !scope.live() || !networkScope.live() || page.isClosed() || page.frames().length !== 1
        || includeFields && scope.diagnostics().networkPhase !== 'frozen'
        || page.url() !== binding.url || !await root.evaluate(sameRoot) || closed || !scope.live()) return null;
    return { pageId, documentId, generation: 1, url: binding.url };
  }
  const store = createSemanticReferenceStore({ readBinding, readElement: readSemanticElement, scope: networkScope, now });
  const input = inputScope && includeFields ? createSiteInputSession({ page, scope, networkScope, inputScope, relay, readBinding, now }) : null;
  // G2-H1-3（2026-10-16）：把私有输入会话与"读当前绑定"交给宿主，供表单 reader 与事务会话使用
  // ——claimSiteInputEdits 依据 WeakMap 身份，宿主必须拿到同一个对象。这里只是只读通知，
  // 不改变任何观察/填写/授权语义；通知失败不影响既有行为。
  if (input && typeof onInputReady === 'function') {
    try { onInputReady(Object.freeze({ inputSession: input, readBinding })); } catch { /* notification is not authority */ }
  }
  function receipt(result) {
    const receiptEpoch = epoch;
    const evidence = Object.freeze({});
    EVIDENCE.set(evidence, { scope, networkScope, result: Object.freeze(result), used: false,
      live: () => !closed && scope.live() && networkScope.live() && receiptEpoch === epoch });
    return Object.freeze({ ...result, evidence });
  }
  return Object.freeze({
    async navigation() {
      if (!await readBinding()) throw Error('site_document_changed');
      return receipt({ ok: true, generation: 1, url: binding.url, outcome: 'document_loaded' });
    },
    async observe() {
      if (busy || closed || scans >= binding.maxSteps) throw Error('site_observation_denied');
      busy = true; scans++; const issuedEpoch = ++epoch; const handles = [], retained = new Set();
      try {
        if (input) await input.clear();
        if (!await readBinding()) throw Error('site_document_changed');
        const sensitiveDocument = includeFields ? hasSensitiveDraftDocument : hasSensitiveDocument;
        if (await page.evaluate(sensitiveDocument)) throw Error('site_observation_denied');
        const locator = page.locator('a[href]'), count = await locator.count();
        if (!Number.isSafeInteger(count) || count < 0 || count > 60) throw Error('site_observation_denied');
        for (let index = 0; index < count; index++) {
          const handle = await locator.nth(index).elementHandle();
          if (!handle) throw Error('site_document_changed'); handles.push(handle);
        }
        const result = await store.observe(handles.map(handle => ({ handle })));
        if (!result.ok) throw Error('site_document_changed');
        const fields = [], descriptions = [], fieldHandles = [];
        if (includeFields) {
          const locator = page.locator('input,textarea'), fieldCount = await locator.count();
          if (!Number.isSafeInteger(fieldCount) || fieldCount < 0 || fieldCount + count > 60) throw Error('site_observation_denied');
          for (let index = 0; index < fieldCount; index++) {
            const handle = await locator.nth(index).elementHandle();
            if (!handle) throw Error('site_document_changed');
            handles.push(handle); fieldHandles.push(handle);
            const descriptor = await handle.evaluate(describeDraftField);
            descriptions.push(descriptor);
            if (validDraftDescriptor(descriptor)) fields.push({ ref: count + index + 1, kind: 'field', name: descriptor.label, handle, descriptor });
          }
          // A replacement/relabelling during inspection cannot acquire a fresh
          // reference. Identity remains main-private and never enters packets.
          for (let index = 0; index < fieldHandles.length; index++) {
            const fresh = await fieldHandles[index].evaluate(describeDraftField);
            if (JSON.stringify(fresh) !== JSON.stringify(descriptions[index])) throw Error('site_document_changed');
          }
        }
        if (await page.evaluate(sensitiveDocument) || !await readBinding()
            || closed || epoch !== issuedEpoch) throw Error('site_document_changed');
        const counts = new Map();
        for (const field of fields) counts.set(field.name, (counts.get(field.name) || 0) + 1);
        const expiresAtMs = Math.min(result.expiresAtMs, binding.expiresAtMs);
        if (input) {
          await input.capture({ snapshotRef: result.snapshotRef, expiresAtMs, binding: await readBinding(),
            rows: fields.map(({ ref, handle, descriptor }) => ({ ref, handle, descriptor })) });
          for (const field of fields) retained.add(field.handle);
        }
        // Fields are descriptive one-scan references, NOT input capabilities.
        // Values, private identity, raw href, DOM and screenshots stay absent.
        return receipt({ ...result, expiresAtMs, elements: Object.freeze([...result.elements.filter(row => row.kind === 'link'),
          ...fields.map(({ ref, kind, name }) => Object.freeze({ ref, kind, name, ambiguous: counts.get(name) !== 1, actionAvailable: false }))]),
          generation: 1, url: binding.url });
      } finally {
        store.clear();
        try { await Promise.all(handles.filter(handle => !retained.has(handle)).map(handle => handle.dispose())); } finally { busy = false; }
      }
    },
    async fill(args) {
      if (!input || busy || closed) throw Error('site_input_denied');
      busy = true; epoch++;
      try { return await input.fill(args); } finally { busy = false; }
    },
    verify: async () => await readBinding() ? { ok: true, generation: 1, url: binding.url } : { ok: false },
    async dispose() {
      closed = true; epoch++; store.clear(); off();
      page.off('framenavigated', invalidate); page.off('close', invalidate);
      if (input) await input.dispose();
      await root.dispose();
    },
  });
}
function takeSiteObservation(result, { scope, networkScope, now = Date.now }) {
  const row = EVIDENCE.get(result?.evidence);
  if (!row || row.used || row.scope !== scope || row.networkScope !== networkScope || !row.live()
      || row.result.expiresAtMs !== undefined && now() >= row.result.expiresAtMs) return null;
  row.used = true; return row.result;
}
module.exports = { createWebSiteObserver, takeSiteObservation };
