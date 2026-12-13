'use strict';
// MAIN-only single confirmed POST. This never unfreezes the browser relay and
// is called only by the MAIN task host after exact approval; no direct Agent/IPC
// authority. Default production has no selected business. Overrides are fixtures.
const dns = require('node:dns').promises;
const { performance } = require('node:perf_hooks');
const { createSiteTransactionRequestScope } = require('./computer-web-site-transaction-scope');
const { createSiteTransactionHttpClient } = require('./computer-browser-http');
const { isSiteInputScope } = require('./computer-web-site-input');
const { responseHeaders: siteResponseHeaders } = require('./computer-web-site-relay');
const { publicAnswers, proxyRoute, proxyEnvironmentMatches } = require('./computer-browser-network');
const { CONTENT_TYPE } = require('./computer-web-site-transaction');
const { issueSiteBusinessEvidence } = require('./computer-web-site-receipt');
const MAX_RESPONSE_BYTES = 65536;
function responsePolicy(response) {
  if (![200, 201, 202, 204].includes(response?.statusCode)) return null;
  const headers = response.responseHeaders;
  if (!headers || Object.keys(headers).some(name => /^(set-cookie|content-range)$/i.test(name))) return null;
  // Share the existing strict header parser; 204 has an empty, untyped body.
  const policy = siteResponseHeaders({ statusCode: 200, responseHeaders: response.statusCode === 204 && !Object.keys(headers).some(name => name.toLowerCase() === 'content-type')
    ? { ...headers, 'content-type': ['application/json'] } : headers }, 'fetch');
  if (!policy || policy.declared > MAX_RESPONSE_BYTES || response.statusCode === 204 && policy.declared !== 0) return null;
  return policy;
}
function createSiteTransactionTransport({ scope, networkScope, inputScope, resolveProxy,
  resolveHost = host => dns.lookup(host, { all: true, verbatim: true }), proxyEnvironment = () => process.env,
  openResponse, httpDependencies = {}, now = Date.now, monotonicNow = () => performance.now(), onSettled = () => {},
  businessContract = null } = {}) {
  if (!isSiteInputScope(inputScope, scope, networkScope) || scope.diagnostics().networkPhase !== 'frozen'
      || ![resolveProxy, resolveHost, proxyEnvironment, now, monotonicNow, onSettled].every(fn => typeof fn === 'function')
      || openResponse !== undefined && typeof openResponse !== 'function') throw Error('site_transaction_transport_denied');
  let closed = false, used = false, active = 0, nativePending = 0, httpAttempts = 0, responseBytes = 0,
    lastFailure = null, cleanupFailed = false, businessFailure = null;
  const controller = new AbortController();
  const idleWaiters = new Set();
  const notify = () => {
    if (!active && !nativePending && !client?.diagnostics().nativePending) { for (const resolve of idleWaiters) resolve(); idleWaiters.clear(); }
    try { onSettled(); } catch { /* no authority */ }
  };
  const client = openResponse ? null : createSiteTransactionHttpClient({ ...httpDependencies, now, onSettled: notify });
  const open = openResponse || client.open;
  function closeResponse(value) {
    if (!value) return;
    try {
      const pending = value.close();
      if (pending && typeof pending.then === 'function') { nativePending++;
        Promise.resolve(pending).catch(() => { cleanupFailed = true; lastFailure = 'site_transaction_cleanup_failed'; })
          .finally(() => { nativePending--; notify(); }); }
    } catch { cleanupFailed = true; lastFailure = 'site_transaction_cleanup_failed'; }
  }
  const close = () => { closed = true; controller.abort(); notify(); };
  async function send(request, { signal: parentSignal } = {}) {
    if (closed || used || active || !parentSignal || parentSignal.aborted) throw Error('site_transaction_transport_denied');
    used = true; active++;
    const task = new AbortController(), abort = () => task.abort();
    controller.signal.addEventListener('abort', abort, { once: true }); parentSignal.addEventListener('abort', abort, { once: true });
    // G2-H4-D：显式记录**发送开始时刻**。业务回执的接受时间窗口是 [发送开始, min(now, 事务期限)]；
    // 早前从局部 deadline 反推（deadlineMs - duration）在"局部 deadline 被事务期限限制"时会得到
    // 晚于真实发送时刻的值，导致真实服务稍慢返回就被误判为窗口外（表现为时好时坏的竞态）。
    const issuedAtMs = now();
    const duration = Math.max(0, Math.min(15000, request?.expiresAtMs - now(), scope.remainingMs())),
      deadlineMs = Math.min(request?.expiresAtMs, now() + duration), monotonicDeadline = monotonicNow() + duration;
    const permit = createSiteTransactionRequestScope(request, { scope, networkScope, inputScope, parentSignal,
      signal: task.signal, deadlineMs, now });
    let response, chunks = [], bytes = 0, stage = 'site_transaction_request_denied';
    const timeout = setTimeout(abort, Math.max(1, duration)); timeout.unref?.();
    const live = () => !closed && !task.signal.aborted && permit?.live() && monotonicNow() < monotonicDeadline;
    function bounded(operation, late) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const stopped = () => { if (!settled) { settled = true; reject(Error('stopped')); } };
        task.signal.addEventListener('abort', stopped, { once: true });
        if (!live()) { stopped(); task.signal.removeEventListener('abort', stopped); return; }
        nativePending++;
        Promise.resolve().then(() => { if (!live()) throw Error('stopped'); return operation(); }).then(value => {
          if (settled || !live()) { try { late?.(value); } catch { cleanupFailed = true; }
            if (!settled) { settled = true; reject(Error('stopped')); } return; }
          settled = true; resolve(value);
        }, error => { if (!settled) { settled = true; reject(error); } }).finally(() => {
          nativePending--; task.signal.removeEventListener('abort', stopped); notify();
        });
      });
    }
    try {
      if (!permit || !live()) throw Error('denied');
      stage = 'site_transaction_proxy_denied';
      const route = proxyRoute(await bounded(() => resolveProxy(request.url)));
      if (!route || !proxyEnvironmentMatches(route, proxyEnvironment())) throw Error('denied');
      stage = 'site_transaction_dns_denied';
      const host = new URL(request.url).hostname, before = publicAnswers(await bounded(() => resolveHost(host)));
      if (!before || !live()) throw Error('denied');
      const ticket = permit.issue({ pin: before[0], route }); if (!ticket) throw Error('denied');
      stage = 'site_transaction_network_changed';
      const preRoute = proxyRoute(await bounded(() => resolveProxy(request.url)));
      if (JSON.stringify(preRoute) !== JSON.stringify(route) || !proxyEnvironmentMatches(preRoute, proxyEnvironment()) || !live()) throw Error('denied');
      stage = 'site_transaction_content_changed';
      if (!await bounded(() => permit.verifyBeforeSend()) || !live()) throw Error('denied');
      stage = 'site_transaction_http_failed';
      response = await bounded(() => { httpAttempts++; return open({ url: request.url, method: 'POST', body: request.body,
        ticket, pin: before[0], route, deadlineMs, signal: task.signal,
        headers: { Accept: 'application/json', 'Cache-Control': 'no-store', 'Content-Type': CONTENT_TYPE } }); }, closeResponse);
      stage = 'site_transaction_response_denied';
      const policy = responsePolicy(response);
      if (!policy || typeof response?.body?.[Symbol.asyncIterator] !== 'function'
          || typeof response.complete !== 'function' || typeof response.close !== 'function') throw Error('denied');
      const iterator = response.body[Symbol.asyncIterator]();
      for (;;) {
        const part = await bounded(() => iterator.next(), late => { if (Buffer.isBuffer(late?.value)) late.value.fill(0); });
        if (part.done) break;
        if (!Buffer.isBuffer(part.value)) throw Error('denied');
        const chunk = part.value;
        if (chunks.length >= 512 || bytes + chunk.length > MAX_RESPONSE_BYTES
            || policy.declared !== null && bytes + chunk.length > policy.declared || response.statusCode === 204 && chunk.length) {
          chunk.fill(0); stage = 'site_transaction_body_budget'; throw Error('denied');
        }
        bytes += chunk.length; responseBytes += chunk.length; chunks.push(chunk);
      }
      if (!live() || response.complete() !== true || policy.declared !== null && bytes !== policy.declared) throw Error('denied');
      const body = Buffer.concat(chunks, bytes);
      let bodyText = '';
      try { bodyText = new TextDecoder('utf-8', { fatal: true }).decode(body); } finally { body.fill(0); }
      stage = 'site_transaction_network_changed';
      const after = publicAnswers(await bounded(() => resolveHost(host))), afterRoute = proxyRoute(await bounded(() => resolveProxy(request.url)));
      if (!after || JSON.stringify(before) !== JSON.stringify(after) || JSON.stringify(afterRoute) !== JSON.stringify(route)
          || !proxyEnvironmentMatches(afterRoute, proxyEnvironment()) || !live()) throw Error('denied');
      // G2-H4-B：只有当本次真实请求品牌、精确正文/方法/目标、发送前后 DNS/代理/TLS 复核全部通过之后，
      // 才用**当前可信合同**核验这一份真实响应，并发行一次性主机私有业务证据。
      // 证据以**真实响应对象**为键（本进程 WeakMap）——复制对象、JSON 克隆、另一个响应都拿不到；
      // 返回形状保持不变（证据不走返回值），正文文本用完立即释放引用。
      // 核验失败**不影响**传输事实本身：那只是"没有业务证据"，不是发送失败。
      const returned = Object.freeze({ statusCode: response.statusCode, complete: true });
      // G2-H4-B：证据以**本次发送的真实返回对象**为键（计划 §3.4-6：kernel 从同一个实际返回
      // 对象取证）。因此返回值形状保持不变，证据本身不出现在返回值里；核验失败只意味着"没有
      // 业务证据"，不影响传输事实。
      if (businessContract) {
        try {
          issueSiteBusinessEvidence(returned, { bodyText, bodyDigest: request.bodyDigest, request, permit,
            contract: businessContract, issuedAtMs, deadlineMs, now: now(),
            onFailure: code => { businessFailure ||= code; } });
        } catch { /* 业务核验绝不改变传输结果 */ }
      }
      bodyText = '';
      return returned;
    } catch { lastFailure ||= task.signal.aborted ? 'site_transaction_stopped' : stage;
      throw Error('site_transaction_transport_failed'); }
    finally {
      task.abort(); // stop unresolved adapters too, not only already returned responses
      clearTimeout(timeout); controller.signal.removeEventListener('abort', abort); parentSignal.removeEventListener('abort', abort);
      closeResponse(response); for (const chunk of chunks) chunk.fill(0); chunks = []; active--; close();
    }
  }
  return Object.freeze({ send, close,
    whenIdle: () => active || nativePending || client?.diagnostics().nativePending
      ? new Promise(resolve => idleWaiters.add(resolve)) : Promise.resolve(),
    diagnostics: () => {
    const pending = nativePending + (client?.diagnostics().nativePending || 0);
    return Object.freeze({ closed, used, active, nativePending: pending, busy: active > 0 || pending > 0 || cleanupFailed,
      httpAttempts, responseBytes, lastFailure, cleanupFailed, businessFailure });
  } });
}
module.exports = { createSiteTransactionTransport, MAX_RESPONSE_BYTES };
