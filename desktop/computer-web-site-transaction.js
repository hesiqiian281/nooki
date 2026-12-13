'use strict';
// G2 transaction kernel. The task host supplies trusted main-process adapters;
// default production has no selected business. No direct IPC or page API.
// readTransaction and send are trusted main-process adapters;
// computer-web-site-form supplies the opt-in DOM/own-edit source adapter; an
// independently scoped POST transport is separate from the frozen page relay.
// No bootstrap unfreeze.
const crypto = require('node:crypto');
const { normalizeWebResource } = require('./computer-resource-authorization');
const { classifyComputerTarget } = require('./computer-assist-policy');
const { textValid } = require('./computer-web-form-draft');
const { bindingKey } = require('./computer-web-semantic-refs');
const { readWebSiteBinding, matchesWebSiteNetwork } = require('./computer-web-site-scope');
const { isSiteInputScope } = require('./computer-web-site-input');
const { waitForComputerPreparation } = require('./computer-task-preparation');
const { takeSiteBusinessEvidence } = require('./computer-web-site-receipt');

const CLAIMED = new WeakSet(), APPROVALS = new WeakMap(), REQUESTS = new WeakMap();
const TTL_MS = 60000, MAX_FIELDS = 16, MAX_BODY_BYTES = 16384;
const CONTENT_TYPE = 'application/x-www-form-urlencoded;charset=UTF-8';
const token = value => typeof value === 'string' && /^[a-f0-9]{48}$/.test(value);
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
const ordinary = value => typeof value === 'string' && value.trim() === value && value.length > 0
  && value.length <= 120 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value)
  && classifyComputerTarget({ label: value }) === 'allow';
const digest = value => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

// Normalize by copying in a fixed order. Never serialize whole FormData, accept
// arbitrary headers/cookies, trust a risk label, or infer HTTP authority from GET.
function normalizeTransaction(raw, networkScope, siteBinding) {
  if (!exact(raw, ['binding', 'formIdentity', 'formVersion', 'action', 'method', 'enctype', 'effect', 'fields'])
      || !bindingKey(raw.binding, networkScope) || raw.binding.url !== siteBinding.url
      || raw.binding.generation < 1 || raw.binding.generation > siteBinding.maxSteps
      || !token(raw.formIdentity) || !Number.isSafeInteger(raw.formVersion) || raw.formVersion < 1
      || raw.formVersion > 1000000 || !raw.action || normalizeWebResource(raw.action) !== raw.action
      || new URL(raw.action).origin !== siteBinding.origin || raw.method !== 'POST' || raw.enctype !== CONTENT_TYPE
      || !['create-record', 'update-record'].includes(raw.effect) || !Array.isArray(raw.fields)
      || raw.fields.length < 1 || raw.fields.length > MAX_FIELDS) throw Error('site_transaction_denied');
  const names = new Set(), labels = new Set(), fields = [];
  for (const row of raw.fields) {
    if (!exact(row, ['name', 'label', 'text']) || typeof row.name !== 'string'
        || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(row.name) || !ordinary(row.name) || !ordinary(row.label)
        || names.has(row.name) || labels.has(row.label) || !textValid(row.text) || /\r/.test(row.text)) throw Error('site_transaction_denied');
    names.add(row.name); labels.add(row.label); fields.push(Object.freeze({ name: row.name, label: row.label, text: row.text }));
  }
  const body = new URLSearchParams(fields.map(row => [row.name, row.text])).toString();
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) throw Error('site_transaction_denied');
  const binding = Object.freeze({ pageId: raw.binding.pageId, documentId: raw.binding.documentId,
    generation: raw.binding.generation, url: raw.binding.url });
  const snapshot = Object.freeze({ binding, formIdentity: raw.formIdentity, formVersion: raw.formVersion,
    action: raw.action, method: 'POST', enctype: CONTENT_TYPE, effect: raw.effect, fields: Object.freeze(fields) });
  return Object.freeze({ snapshot, body, revision: digest(JSON.stringify(snapshot)), bodyDigest: digest(body) });
}

function createSiteTransactionSession({ scope, networkScope, inputScope, readTransaction, confirm, send,
  current, now = Date.now } = {}) {
  if (!isSiteInputScope(inputScope, scope, networkScope) || !matchesWebSiteNetwork(scope, networkScope)
      || scope.diagnostics().networkPhase !== 'frozen'
      || ![readTransaction, confirm, send, current, now].every(fn => typeof fn === 'function') || CLAIMED.has(inputScope)) {
    throw Error('site_transaction_denied');
  }
  CLAIMED.add(inputScope);
  const siteBinding = readWebSiteBinding(scope), controller = new AbortController(), createdAtMs = now();
  let state = 'idle', prepared = null, activeApproval = null, nativePending = 0, attempted = false, declineReason = null;
  const idleWaiters = new Set();
  const busy = () => nativePending > 0 || ['preparing', 'confirming', 'checking', 'sending'].includes(state);
  const notifyIdle = () => { if (!busy()) { for (const resolve of idleWaiters) resolve(); idleWaiters.clear(); } };
  // Counters deliberately describe real unresolved adapters, not just Promise.race.
  const live = () => {
    let ok = false;
    try { ok = !controller.signal.aborted && current() === true && now() >= createdAtMs
      && now() < siteBinding.expiresAtMs && isSiteInputScope(inputScope, scope, networkScope)
      && matchesWebSiteNetwork(scope, networkScope) && scope.diagnostics().networkPhase === 'frozen'; } catch { /* deny */ }
    if (!ok) controller.abort();
    return ok;
  };
  const offParent = scope.onRevoked(() => controller.abort());
  const timer = setTimeout(() => controller.abort(), Math.max(1, siteBinding.expiresAtMs - now())); timer.unref?.();
  const detach = () => { clearTimeout(timer); offParent(); };
  controller.signal.addEventListener('abort', () => { prepared = null;
    if (activeApproval) APPROVALS.delete(activeApproval); activeApproval = null;
    state = attempted ? 'uncertain' : 'stopped'; detach(); notifyIdle(); }, { once: true });
  if (controller.signal.aborted) detach();
  const stop = () => { if (state === 'response-received') return; controller.abort(); prepared = null; };
  const limits = () => Math.min(prepared?.preview.expiresAtMs ?? siteBinding.expiresAtMs, siteBinding.expiresAtMs);
  const valid = () => live() && now() < limits();
  async function adapter(operation, expiresAtMs) {
    return waitForComputerPreparation(signal => {
      nativePending++;
      return Promise.resolve().then(() => {
        if (!live() || now() >= expiresAtMs) throw Error('site_transaction_denied');
        return operation(signal);
      }).finally(() => { nativePending--; notifyIdle(); });
    }, { controller, expiresAtMs, current: live, now });
  }
  async function read(expiresAtMs) {
    const raw = await adapter(signal => readTransaction({ signal }), expiresAtMs);
    if (!live() || now() >= expiresAtMs) throw Error('site_transaction_denied');
    return normalizeTransaction(raw, networkScope, siteBinding);
  }
  async function unchanged(saved) {
    if (!valid() || prepared !== saved) throw Error('site_transaction_denied');
    const fresh = await read(saved.preview.expiresAtMs);
    if (prepared !== saved || !valid() || fresh.revision !== saved.data.revision
        || fresh.body !== saved.data.body) throw Error('site_transaction_denied');
  }
  const result = (status, responseStatus = null) => Object.freeze({ status, attempted,
    responseStatus, goalVerified: false }); // HTTP completion alone is NOT a business receipt.
  const session = Object.freeze({
    async prepare() {
      if (state !== 'idle' || nativePending || !live()) throw Error('site_transaction_denied');
      state = 'preparing';
      const atMs = now(), expiresAtMs = Math.min(atMs + TTL_MS, siteBinding.expiresAtMs);
      try {
        const data = await read(expiresAtMs);
        if (state !== 'preparing' || !live()) throw Error('site_transaction_denied');
        const preview = Object.freeze({ operation: 'web-exact-site-transaction', transactionId: crypto.randomBytes(24).toString('hex'),
          requestId: siteBinding.requestId, task: siteBinding.task, binding: data.snapshot.binding,
          formIdentity: data.snapshot.formIdentity, formVersion: data.snapshot.formVersion,
          url: data.snapshot.action, method: 'POST', contentType: CONTENT_TYPE, fields: data.snapshot.fields,
          effect: data.snapshot.effect, body: data.body, bodyDigest: data.bodyDigest,
          revision: data.revision, expiresAtMs, singleUse: true, siteStateMayChange: true,
          bootstrapRemainsFrozen: true, cookies: false, redirects: false, retries: false, modelUpload: false });
        prepared = { data, preview }; state = 'prepared'; notifyIdle(); return preview;
      } catch { stop(); throw Error('site_transaction_denied'); }
    },
    async approve(raw) {
      if (state !== 'prepared' || nativePending || !prepared
          || !exact(raw, ['transactionId', 'revision']) || raw.transactionId !== prepared.preview.transactionId
          || raw.revision !== prepared.preview.revision) return null;
      const saved = prepared; state = 'confirming';
      try {
        await unchanged(saved);
        let userDeclined = false;
        const approved = await adapter(signal => confirm(saved.preview, { signal, onDeclined: reason => {
          if (reason === 'user_cancelled' && state === 'confirming' && !signal.aborted && valid()) userDeclined = true;
        } }), saved.preview.expiresAtMs);
        if (approved !== true) {
          if (userDeclined && valid()) declineReason = 'user_cancelled';
          throw Error('site_transaction_denied');
        }
        await unchanged(saved);
        const approval = Object.freeze({});
        APPROVALS.set(approval, { session, saved, used: false }); activeApproval = approval; state = 'approved'; notifyIdle(); return approval;
      } catch { stop(); return null; }
    },
    async execute(approval) {
      const row = APPROVALS.get(approval);
      if (state !== 'approved' || nativePending || !row || row.session !== session || row.used || row.saved !== prepared) return result('denied');
      row.used = true; APPROVALS.delete(approval); activeApproval = null; state = 'checking'; // burn before any awaited work
      try {
        await unchanged(row.saved);
        const saved = row.saved;
        let sentRequest = null;
        const response = await adapter(signal => {
          if (!valid() || prepared !== saved) throw Error('site_transaction_denied');
          attempted = true; state = 'sending';
          const request = Object.freeze({ transactionId: saved.preview.transactionId, revision: saved.data.revision,
            url: saved.data.snapshot.action, method: 'POST', contentType: CONTENT_TYPE,
            body: saved.data.body, bodyDigest: saved.data.bodyDigest, expiresAtMs: saved.preview.expiresAtMs });
          sentRequest = request;
          REQUESTS.set(request, { scope, networkScope, inputScope, signal, claimed: false,
            binding: Object.freeze({ requestId: siteBinding.requestId, ...saved.data.snapshot.binding,
              formIdentity: saved.data.snapshot.formIdentity, formVersion: saved.data.snapshot.formVersion }),
            transaction: saved.data.snapshot,
            recheck: () => unchanged(saved).then(() => true),
            live: () => state === 'sending' && prepared === saved && valid() });
          return send(request, { signal });
        }, saved.preview.expiresAtMs);
        if (!valid() || !exact(response, ['statusCode', 'complete']) || response.complete !== true
            || !Number.isInteger(response.statusCode) || response.statusCode < 200 || response.statusCode > 299) throw Error('site_transaction_uncertain');
        // G2-H4-B：从**同一个真实返回对象**取一次性业务证据（该对象由 transport 发行、本模块只消费一次）。
        // 复制返回对象、JSON 克隆、旧事务或另一个响应都取不到；没有证据时仍然只是"收到响应"，
        // 绝不是业务成功，也不得据此升级 goalVerified。
        const business = takeSiteBusinessEvidence(response, { request: sentRequest, scope, networkScope, inputScope, now: now() });
        state = 'response-received'; prepared = null; detach(); notifyIdle();
        return Object.freeze({ ...result('response-received', response.statusCode), ...(business ? { business } : {}) });
      } catch { stop(); return result(attempted ? 'uncertain' : 'denied'); }
    },
    cancel: stop,
    whenIdle: () => busy() ? new Promise(resolve => idleWaiters.add(resolve)) : Promise.resolve(),
    diagnostics: () => Object.freeze({ state, nativePending, busy: busy(), attempted, declineReason }),
  });
  return session;
}
// MAIN-only handoff. Only a request minted inside execution after the final
// confirmed-content recheck can be claimed; neither preview nor JSON is a grant.
function claimSiteTransactionRequest(request, { scope, networkScope, inputScope, signal } = {}) {
  const row = REQUESTS.get(request);
  if (!row || row.claimed || row.scope !== scope || row.networkScope !== networkScope
      || row.inputScope !== inputScope || row.signal !== signal || !row.live()) return null;
  row.claimed = true;
  return Object.freeze({ binding: row.binding, transaction: row.transaction, live: row.live, recheck: row.recheck });
}
module.exports = { createSiteTransactionSession, claimSiteTransactionRequest, CONTENT_TYPE, TTL_MS, MAX_FIELDS, MAX_BODY_BYTES };
