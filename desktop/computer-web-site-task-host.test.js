'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWebSiteTaskHost } = require('./computer-web-site-task-host');
const { createWebTaskHost } = require('./computer-web-task-host');
const { createComputerTaskEntry } = require('./computer-task-entry');
const { resolveComputerIntent } = require('./computer-intent-router');
const { isWebSiteScope, takeWebSiteHttpTicket, readWebSiteTicket } = require('./computer-web-site-scope');
const { normalize } = require('../ui/computer-public-plan-ui');
const { createSyntheticContract } = require('./computer-web-site-contract');
const { takeSiteTransactionHttpTicket } = require('./computer-web-site-transaction-scope');
const root = 'https://example.com/', tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const task = () => '在独立受控浏览器加载动态页面 ' + root;
const envelope = (patch = {}) => ({ requestId: 'a'.repeat(48), siteRender: true, url: root, expiresAtMs: Date.now() + 60000,
  request: { protocolVersion: 2, mode: 'operate', task: task(), maxSteps: 10, maxDurationSeconds: 120 }, ...patch });
function fixture(options = {}) {
  const calls = [], views = [], states = [], frame = {}, context = new EventEmitter(), page = new EventEmitter();
  let handler, occupied = false, activeUpstream = 0, peak = 0, current = true, contexts = 0;
  const route = async (url, type, overrides = {}) => {
    const request = { url: () => url, resourceType: () => type, method: () => 'GET', postData: () => null,
      frame: () => frame, isNavigationRequest: () => type === 'document', ...overrides };
    const result = { fulfilled: false, aborted: false };
    await handler({ request: () => request, fulfill: async () => { result.fulfilled = true; }, abort: async () => { result.aborted = true; } });
    return result;
  };
  context.routeWebSocket = async () => {}; context.route = async (_pattern, fn) => { handler = fn; };
  context.newPage = async () => { calls.push('page'); return options.newPage ? options.newPage(context) : page; };
  context.close = async () => { calls.push('context-close'); await options.contextClose?.(); contexts--; };
  page.context = () => context; page.mainFrame = () => frame; page.close = async () => {};
  page.url = () => root;
  options.pageSetup?.(page, frame);
  page.goto = async () => {
    calls.push('goto'); await route(root, 'document');
    if (options.onGoto) await options.onGoto(route);
    else await Promise.all(Array.from({ length: 8 }, (_, i) => route(root + `app${i}.js`, 'script')));
  };
  const browser = { on() {}, beginCleanup() { calls.push('begin-cleanup'); }, newContext: async config => {
    assert.equal(config.offline, true); assert.equal(config.javaScriptEnabled, true); calls.push('context'); contexts++; return context;
  }, close: async () => { calls.push('browser-close'); await options.browserClose?.(); occupied = false; } };
  const driver = { status: () => ({ available: !occupied, reason: occupied ? 'busy' : 'ready' }), isBusy: () => occupied,
    launch: async (_options, scope) => { assert(isWebSiteScope(scope)); assert(scope.live()); calls.push('launch'); occupied = true; return browser; } };
  const config = { driver, current: () => current, busy: () => false,
    ...(options.now ? { now: options.now } : {}),
    syntheticContract: options.syntheticContract === false ? null : options.syntheticContract
      || createSyntheticContract({ pageUrl: root, actionUrl: root + 'synthetic/order' }),
    ...(options.coordinator ? { coordinator: options.coordinator } : {}),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    ...(options.confirmTransaction ? { confirmTransaction: options.confirmTransaction,
      transactionTransportDependencies: options.transactionTransportDependencies } : {}),
    confirmModel: async proposal => { calls.push('model-confirm'); assert.equal(proposal.siteObservation, true);
      return options.modelConfirm ? options.modelConfirm(proposal) : true; },
    confirm: async (proposal, { signal }) => { calls.push('confirm'); assert.equal(signal.aborted, false);
      assert.equal(proposal.automaticAssets, 'same-origin-bootstrap-v1'); assert.equal(proposal.input, options.editing === true);
      return options.confirm ? options.confirm(proposal) : true; },
    browserVisibility: 'background', publishView: view => views.push(view), publish: (...args) => {
      states.push(args); options.onPublish?.(...args);
    },
    transportDependencies: { resolveProxy: async () => 'DIRECT', resolveHost: async () => {
      calls.push('dns'); return options.dns ? options.dns() : [{ address: '1.1.1.1', family: 4 }];
    }, proxyEnvironment: () => ({}), openResponse: async args => {
      assert.equal(takeWebSiteHttpTicket(args.ticket, args.url), args.url);
      activeUpstream++; peak = Math.max(peak, activeUpstream); calls.push(['http', args.url]);
      const type = readWebSiteTicket(args.ticket).type;
      return { statusCode: options.statusCode || 200, responseHeaders: { 'content-type': [{ document: 'text/html', script: 'application/javascript',
        stylesheet: 'text/css', fetch: 'application/json' }[type]] }, body: (async function* () {
        if (options.delayBody) await new Promise(resolve => setTimeout(resolve, 4)); yield Buffer.from('{}');
      })(), complete: () => true, close() { activeUpstream--; } };
    } } };
  const host = createWebSiteTaskHost(config);
  return { host, config, driver, calls, views, states, route, peak: () => peak, lock: () => { current = false; },
    resources: () => ({ browsers: Number(occupied), contexts, upstream: activeUpstream }) };
}
test('explicit site load intent routes exactly; old view/open/draft/search are not upgraded', () => {
  assert.deepEqual(resolveComputerIntent(task()), { kind: 'browser-semantic', url: root, siteRender: true });
  for (const text of [task() + ' 并填写标题', task() + '?token=secret', task().replace(root, 'http://example.com/'),
    task().replace(root, 'https://example.com/login'), '在独立受控浏览器加载动态页面']) assert.equal(resolveComputerIntent(text).kind, 'needs-information');
  for (const text of ['打开 ' + root, '在独立受控浏览器查看 ' + root, '用Bing搜索文档',
    '在独立受控浏览器制作本地表单草稿 ' + root + ' 标题']) assert.notEqual(resolveComputerIntent(text).siteRender, true);
});

function observationSetup(page, frame) {
  page.isClosed = () => false; page.frames = () => [frame]; page.evaluate = async () => false;
  page.locator = selector => selector === 'html' ? { elementHandle: async () => ({ evaluate: async () => true, dispose: async () => {} }) }
    : { count: async () => 1, nth: () => ({ elementHandle: async () => ({ evaluate: async () => ({ kind: 'link',
      label: 'Owned Guide', href: root, visible: true, disabled: false, sensitive: false }), dispose: async () => {} }) }) };
}
function observingEnvelope(patch = {}) {
  const value = envelope({ siteObserve: true, ...patch });
  value.request = { ...value.request, task: '在独立受控浏览器观察动态页面 ' + root }; return value;
}
function inputEnvelope(patch = {}) {
  const value = observingEnvelope({ siteInput: true, ...patch });
  value.request = { ...value.request, task: '在独立受控浏览器填写动态页面 ' + root + ' 将Name填写为Whale' }; return value;
}
test('input intent derives from original text, never a renderer flag, and refused task is zero-launch', async () => {
  const task = inputEnvelope().request.task;
  assert.equal(resolveComputerIntent(task).siteInput, true);
  assert.equal(resolveComputerIntent('在独立受控浏览器填写动态页面 ' + root).kind, 'needs-information');
  const h = fixture({ editing: true, coordinator: { recipient: async () => fixedRecipient, isBusy: () => false }, confirm: async () => false });
  try {
    assert.equal((await h.host.run(observingEnvelope({ siteInput: true }))).code, 'invalid_request');
    assert.equal((await h.host.run(inputEnvelope())).code, 'site_authorization_denied');
    assert.deepEqual(h.calls, ['confirm']);
  } finally { await h.host.dispose(); }
});
test('host input and UI consume a branded write receipt without upgrading observation-only tools', async () => {
  const { semanticPacket } = require('./computer-web-coordinator');
  let text = 'old', fills = 0;
  const desc = { tag: 'input', type: 'text', label: 'Name', identity: '["name"]', sensitive: false, visible: true, enabled: true, editable: true };
  const h = fixture({ editing: true, onGoto: async route => { await route(root + 'app.js', 'script'); },
    pageSetup(page, frame) {
      page.isClosed = () => false; page.frames = () => [frame]; page.evaluate = async () => false;
      page.locator = selector => selector === 'html' ? { elementHandle: async () => ({ evaluate: async () => true, dispose: async () => {} }) }
        : { count: async () => selector === 'input,textarea' ? 1 : 0,
          nth: () => ({ elementHandle: async () => ({
            evaluate: async (fn, proposal) => {
              const name = fn.name;
              if (name === 'describeDraftField') return structuredClone(desc);
              if (name === 'sameSiteInputForm' || name === 'sameSiteInputNode') return true;
              return text === proposal;
            },
            // claim 之后 fill 会要求输入元素位于真实 form 内（computer-web-site-input.js:107-110），
            // 因此夹具必须提供 evaluateHandle→asElement 的 form 句柄。
            evaluateHandle: async () => ({ asElement: () => ({ dispose: async () => {} }), dispose: async () => {} }),
            fill: async value => { text = value; fills++; }, dispose: async () => {} }) }) };
    }, coordinator: { recipient: async () => fixedRecipient, isBusy: () => false, run: async args => {
      const options = { networkScope: args.networkScope, siteScope: args.siteScope, siteInputScope: args.siteInputScope,
        modelScope: args.modelScope, now: Date.now, expiresAtMs: args.expiresAtMs, ledger: new Map() };
      const observed = await args.invoke({ requestId: 'c'.repeat(48), sequence: 2, tool: 'web_observe', args: {} });
      const packet = semanticPacket(observed, 'web_observe', { ...options, requestId: 'c'.repeat(48) });
      const written = await args.invoke({ requestId: 'd'.repeat(48), sequence: 3, tool: 'web_fill_site',
        args: { snapshotRef: packet.snapshotRef, ref: 1, text: 'Whale' } });
      const proof = semanticPacket(written, 'web_fill_site', { ...options, requestId: 'd'.repeat(48) });
      assert.equal(proof.hostReceipt.kind, 'site_field_filled');
      return { ok: true, goalVerified: false, coordination: { version: 1, planRevision: 1, nextDecision: 'finish', missingInformation: [],
        subgoals: [{ id: 'fill', title: '填写普通字段', tool: 'web_fill_site', status: 'site_field_filled', goalVerified: false }], goalVerified: false } };
    } } });
  try {
    const result = await h.host.run(inputEnvelope()); assert(result.ok, JSON.stringify(result));
    assert.equal(fills, 1); assert.equal(text, 'Whale'); assert.equal(result.goalVerified, false);
    assert(normalize(h.host.publicState())); assert.equal(h.host.isBusy(), false);
    assert.equal(h.calls.filter(row => row === 'confirm').length, 1); assert.equal(h.calls.filter(row => row === 'model-confirm').length, 1);
  } finally { await h.host.dispose(); }
});
const fixedRecipient = { configured: true, recipient: 'https://model.provider.org', model: 'synthetic', revision: 'c'.repeat(64) };
function submitEnvelope(patch = {}) {
  const value = observingEnvelope({ siteInput: true, siteSubmit: true, ...patch });
  value.request = { ...value.request, task: '在独立受控浏览器提交动态页面 ' + root + ' 将Name填写为Whale并提交' }; return value;
}
function submitFixture(options = {}) {
  const { semanticPacket } = require('./computer-web-coordinator');
  const events = [], state = { fills: 0, reads: 0, disposed: 0,
    form: { action: root + 'synthetic/order', method: 'POST', enctype: 'application/x-www-form-urlencoded', submitLabel: 'Create record' } };
  state.rows = ['item', 'note'].map((name, index) => ({ name, form: state.form, connected: true, text: 'OLD_NOT_TRANSMITTED',
    descriptor: { tag: index ? 'textarea' : 'input', type: index ? 'textarea' : 'text', label: index ? 'Notes' : 'Name',
      identity: JSON.stringify([name]), sensitive: false, visible: true, enabled: true, editable: true } }));
  const formHandle = form => ({ _form: form, async evaluate(fn) {
    assert.equal(fn.name, 'describeSiteForm'); state.reads++;
    await options.onFormRead?.(state);
    return { ...state.form, fields: state.rows.map(row => row.name) };
  }, async dispose() { state.disposed++; } });
  const handle = row => ({ _row: row, async evaluate(fn, proposal) {
    if (fn.name === 'describeDraftField') return { ...row.descriptor, visible: row.connected && row.descriptor.visible };
    if (fn.name === 'sameSiteInputNode') return row.connected && proposal._row === row;
    if (fn.name === 'sameSiteInputForm' || fn.name === 'belongsToInputForm') return row.connected && proposal._form === row.form;
    if (fn.name === 'inputFormName') return row.name;
    if (fn.name === 'draftValueMatches') return row.connected && row.text === proposal;
    throw Error('unexpected fixed reader');
  }, async evaluateHandle() { const form = formHandle(row.form); return { asElement: () => form, dispose: async () => {} }; },
  async fill(text) { row.text = text; state.fills++; }, async dispose() { state.disposed++; } });
  let h;
  h = fixture({ ...options, editing: true, onEvent: row => { events.push(row); options.onEvent?.(row); },
    onGoto: async route => { await route(root + 'app.js', 'script'); },
    pageSetup(page, frame) {
      page.isClosed = () => false; page.frames = () => [frame]; page.evaluate = async () => false;
      page.locator = selector => selector === 'html' ? { elementHandle: async () => ({ evaluate: async () => true, dispose: async () => {} }) }
        : { count: async () => selector === 'input,textarea' ? state.rows.length : 0,
          nth: index => ({ elementHandle: async () => handle(state.rows[index]) }) };
      state.page = page; state.frame = frame;
    }, coordinator: { recipient: async () => fixedRecipient, isBusy: () => false, run: async args => {
      const packetOptions = { networkScope: args.networkScope, siteScope: args.siteScope, siteInputScope: args.siteInputScope,
        modelScope: args.modelScope, now: Date.now, expiresAtMs: args.expiresAtMs, ledger: new Map() };
      let sequence = 1;
      for (const [index, text] of ['Whale', 'Line one\nLine two'].entries()) {
        const id = (++sequence).toString(16).padStart(48, '0');
        const observed = await args.invoke({ requestId: id, sequence, tool: 'web_observe', args: {} });
        const packet = semanticPacket(observed, 'web_observe', { ...packetOptions, requestId: id });
        await args.invoke({ requestId: (++sequence).toString(16).padStart(48, '0'), sequence, tool: 'web_fill_site',
          args: { snapshotRef: packet.snapshotRef, ref: index + 1, text } });
      }
      await afterFill(args);
      if (!options.coordinationResult && !options.skipPrepare) {
        const proof = await args.invoke({ requestId: (++sequence).toString(16).padStart(48, '0'), sequence,
          tool: 'web_prepare_site_submit', args: {} });
        const packet = semanticPacket(proof, 'web_prepare_site_submit', { ...packetOptions,
          sitePreparationScope: args.sitePreparationScope, requestId: 'a'.repeat(48) });
        assert.deepEqual(packet.sitePreparation, { fieldCount: 2, formVersion: 2, networkFrozen: true,
          prepared: true, submitted: false, goalVerified: false });
        await options.afterPrepare?.({ ...h, state, args, sequence });
      }
      return afterCoordination();
    } } });
  const afterFill = args => options.afterFill?.({ ...h, state, args });
  const afterCoordination = () => options.finalCoordinationResult || options.coordinationResult || { ok: true, goalVerified: false,
    coordination: { version: 1, planRevision: 1, nextDecision: 'finish', missingInformation: [], subgoals: [], goalVerified: false } };
  return { ...h, state, events };
}
function sendingFixture(options = {}) {
  let confirmations = 0, posts = 0, responseClosed = 0; const reviews = [];
  const h = submitFixture({ ...options, confirmTransaction: async (preview, context) => {
    confirmations++; reviews.push(preview); return options.confirmTransaction ? options.confirmTransaction(preview, context) : true;
  }, transactionTransportDependencies: {
    resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    resolveHost: options.postDNS || (async () => [{ address: '1.1.1.1', family: 4 }]),
    openResponse: async args => {
      assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), args.url);
      assert.equal(args.method, 'POST'); assert.equal(args.url, root + 'synthetic/order');
      assert.equal(args.body, 'item=Whale&note=Line+one%0ALine+two'); posts++;
      await options.beforeResponse?.();
      if (options.throwResponse === true || typeof options.throwResponse === 'function' && options.throwResponse()) throw Error('untrusted raw network failure');
      const payload = options.businessReceipt ? JSON.stringify({ version: 2, status: 'created', recordId: 'own_record_1',
        serverRevision: 'v1', acceptedAt: Date.now(), echoDigest: require('./computer-web-site-contract').receiptEcho(args.body) }) : '{}';
      return { statusCode: 201, responseHeaders: { 'content-type': ['application/json'], 'content-length': [String(Buffer.byteLength(payload))] },
        body: options.responseBody ? options.responseBody(payload) : (async function* () { yield Buffer.from(payload); })(), complete: () => true,
        close: () => { responseClosed++; return options.closeResponse?.(); } };
    },
  } });
  return { ...h, confirmations: () => confirmations, posts: () => posts, responseClosed: () => responseClosed, reviews };
}

test('actual native confirmer cancellation reaches host DTO and terminal label with zero POST and released resources', async () => {
  const { createSiteTransactionConfirmer } = require('./computer-web-site-confirmation');
  const window = { isDestroyed: () => false, show() {}, focus() {} };
  let dialogs = 0;
  const confirmTransaction = createSiteTransactionConfirmer({ parent: () => window, current: () => true,
    show: async () => { dialogs++; return { response: 1 }; } });
  const h = sendingFixture({ confirmTransaction });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.code, 'site_transaction_cancelled'); assert.equal(result.ok, false);
    assert.equal(result.goalVerified, false); assert.match(result.error, /你已取消.*没有发送/);
    assert.equal(dialogs, 1); assert.equal(h.posts(), 0);
    assert.equal(h.states.at(-1)[0], 'cancelled');
    assert.deepEqual(h.host.publicState().transaction, { status: 'not-sent', attempted: false,
      responseStatus: null, goalVerified: false, reason: 'user_cancelled' });
    assert(h.views.filter(Boolean).every(view => normalize(view)));
    assert.equal(h.host.isBusy(), false); assert.equal(h.host.status().reason, 'ready');
    assert.deepEqual(h.resources(), { browsers: 0, contexts: 0, upstream: 0 });
  } finally { await h.host.dispose(); }
});

test('generic refusal and invalidated native review stay distinct from an actual user cancellation', async () => {
  for (const mode of ['generic', 'changed']) {
    let h;
    const confirmTransaction = mode === 'generic' ? async () => false
      : require('./computer-web-site-confirmation').createSiteTransactionConfirmer({
        parent: () => ({ isDestroyed: () => false, show() {}, focus() {} }), current: () => true,
        show: async () => { h.state.rows[0].text = 'changed while reviewing'; return { response: 0 }; } });
    h = sendingFixture({ confirmTransaction });
    try {
      const result = await h.host.run(submitEnvelope());
      assert.equal(result.code, 'site_transaction_not_sent'); assert.equal(h.posts(), 0);
      assert.doesNotMatch(result.error, /你已取消/);
      assert.equal(h.host.publicState().transaction.reason, undefined);
      assert.equal(h.host.status().reason, 'ready');
      assert.deepEqual(h.resources(), { browsers: 0, contexts: 0, upstream: 0 });
    } finally { await h.host.dispose(); }
  }
});

test('one host recovers across success, lost response, refusal and fresh success without accumulating owners', async () => {
  let mode = 'success';
  const h = sendingFixture({ businessReceipt: true, throwResponse: () => mode === 'lost',
    confirmTransaction: async () => mode !== 'declined' });
  try {
    let expectedPosts = 0;
    for (const [index, next] of ['success', 'lost', 'declined', 'success'].entries()) {
      mode = next;
      const raw = submitEnvelope(); raw.requestId = (index + 10).toString(16).padStart(48, '0');
      const result = await h.host.run(raw);
      if (mode !== 'declined') expectedPosts++;
      assert.equal(h.posts(), expectedPosts);
      assert.equal(result.code, mode === 'success' ? 'site_transaction_business_verified'
        : mode === 'lost' ? 'site_transaction_uncertain' : 'site_transaction_not_sent');
      assert.equal(result.goalVerified, false);
      assert.equal(h.host.isBusy(), false); assert.equal(h.host.status().reason, 'ready');
      assert.deepEqual(h.resources(), { browsers: 0, contexts: 0, upstream: 0 }, mode);
      assert.equal(h.calls.filter(row => row === 'browser-close').length, index + 1);
      assert.equal(h.calls.filter(row => row === 'context-close').length, index + 1);
      if (mode !== 'success') {
        assert.equal(h.host.publicState().transaction.recordId, undefined);
        assert.notEqual(h.states.at(-1)[0], 'business_verified');
      }
      const posts = h.posts(), calls = h.calls.length;
      assert.equal((await h.host.run(raw)).ok, false, 'old requestId cannot reopen a fresh owner');
      assert.equal(h.posts(), posts); assert.equal(h.calls.length, calls);
    }
    assert.equal(h.confirmations(), 4); assert.equal(h.responseClosed(), 2);
  } finally { assert.equal((await h.host.dispose()).ok, true); }
});

test('truncated response streams close the original owner and allow a fresh task without a second POST', async () => {
  let truncated = true, closes = 0;
  const h = sendingFixture({ businessReceipt: true, closeResponse: () => { closes++; },
    responseBody: payload => (async function* () {
      yield Buffer.from(truncated ? payload.slice(0, 12) : payload);
      if (truncated) throw Error('PRIVATE_DROPPED_RESPONSE');
    })() });
  try {
    const first = await h.host.run(submitEnvelope());
    assert.equal(first.code, 'site_transaction_uncertain'); assert.equal(h.posts(), 1); assert.equal(closes, 1);
    assert.doesNotMatch(JSON.stringify(first), /PRIVATE_DROPPED_RESPONSE|own_record_1/);
    assert.equal(h.host.status().reason, 'ready'); assert.deepEqual(h.resources(), { browsers: 0, contexts: 0, upstream: 0 });
    truncated = false;
    const raw = submitEnvelope(); raw.requestId = 'e'.repeat(48);
    assert.equal((await h.host.run(raw)).code, 'site_transaction_business_verified');
    assert.equal(h.posts(), 2); assert.equal(closes, 2);
    assert.equal(h.host.isBusy(), false); assert.deepEqual(h.resources(), { browsers: 0, contexts: 0, upstream: 0 });
  } finally { await h.host.dispose(); }
});

test('a pending original response close blocks replacement until it settles and late completion cannot restore success', async () => {
  const entered = deferred(), hold = deferred(); let delaying = true;
  const h = sendingFixture({ businessReceipt: true, closeResponse: async () => {
    if (delaying) { entered.resolve(); await hold.promise; }
  } });
  const pending = h.host.run(submitEnvelope());
  try {
    await entered.promise; h.host.cancel(); await tick();
    assert.equal(h.host.isBusy(), true); assert(h.host.diagnostics().transactionTransport.nativePending > 0);
    const raw = submitEnvelope(); raw.requestId = 'f'.repeat(48);
    const calls = h.calls.length;
    assert.equal((await h.host.run(raw)).ok, false); assert.equal(h.calls.length, calls);
    assert.equal(h.posts(), 1);
    delaying = false; hold.resolve();
    const result = await pending; await tick();
    assert.equal(result.ok, false); assert.notEqual(h.states.at(-1)[0], 'business_verified');
    assert.equal(h.host.isBusy(), false); assert.equal(h.host.status().reason, 'ready');
    assert.deepEqual(h.resources(), { browsers: 0, contexts: 0, upstream: 0 });
    assert.equal((await h.host.run(raw)).code, 'site_transaction_business_verified');
    assert.equal(h.posts(), 2);
  } finally { hold.resolve(); await pending; await h.host.dispose(); }
});

test('failed response reclamation poisons readiness instead of releasing a successful receipt or starting again', async () => {
  const h = sendingFixture({ businessReceipt: true, closeResponse: async () => { throw Error('PRIVATE_CLOSE_ERROR'); } });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.code, 'browser_cleanup_uncertain'); assert.equal(result.ok, false);
    assert.equal(result.coordination, undefined); assert.notEqual(h.states.at(-1)[0], 'business_verified');
    assert.equal(h.host.status().reason, 'cleanup_failed'); assert.equal(h.posts(), 1);
    const calls = h.calls.length, raw = submitEnvelope(); raw.requestId = 'f'.repeat(48);
    assert.equal((await h.host.run(raw)).ok, false); assert.equal(h.calls.length, calls);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_CLOSE_ERROR|own_record_1/);
    assert.deepEqual(h.resources(), { browsers: 0, contexts: 0, upstream: 0 });
  } finally { assert.equal((await h.host.dispose()).ok, false); }
});
test('G2-H3 a wired native confirmer without a private business still has zero resources or prompts', async () => {
  const h = sendingFixture({ syntheticContract: false });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.code, 'site_submit_unavailable'); assert.equal(h.confirmations(), 0); assert.equal(h.posts(), 0);
    assert.equal(h.calls.length, 0);
  } finally { await h.host.dispose(); }
});

test('G4 early model stop publishes the owned final counters before releasing the run, with zero confirmation/POST', async () => {
  const snapshots = [];
  let h;
  h = sendingFixture({ coordinationResult: { ok: true, coordination: { nextDecision: 'observe' } },
    onPublish: (phase, message) => snapshots.push({ phase, message, progress: h?.host.progress() }) });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.code, 'site_coordination_incomplete');
    assert.match(result.error, /模型提前结束/);
    assert.equal(h.confirmations(), 0); assert.equal(h.posts(), 0);
    const final = snapshots.at(-1);
    assert.equal(final.phase, 'stopped');
    assert.equal(final.progress.steps, 5); // navigation + two observation/fill pairs
    assert.equal(final.progress.maxSteps, submitEnvelope().request.maxSteps);
    assert(final.progress.expiresAtMs > final.progress.createdAtMs);
    assert.equal(h.host.progress(), null); // presentation never retains execution authority
  } finally { await h.host.dispose(); }
});

test('H4 actual host publishes finite business-verified only from the approved real-request evidence path', async () => {
  const snapshots = []; let h;
  h = sendingFixture({ businessReceipt: true,
    onPublish: (phase, message) => snapshots.push({ phase, message, progress: h?.host.progress() }) });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.code, 'site_transaction_business_verified'); assert.equal(result.goalVerified, false);
    assert.equal(snapshots.at(-1).phase, 'business_verified');
    assert.equal(snapshots.at(-1).progress.targetDisplayName, '本次提交已核验');
    assert.equal(snapshots.at(-1).progress.steps, 7); // navigation + two observe/fill pairs + preparation + confirmation
    assert.equal(h.confirmations(), 1); assert.equal(h.posts(), 1);
    const transaction = h.host.publicState().transaction;
    assert.deepEqual(transaction, { status: 'business-verified', attempted: true, responseStatus: 201, goalVerified: false,
      recordId: 'own_record_1', serverRevision: 'v1' });
    assert(h.views.filter(Boolean).every(view => normalize(view)));
    for (const secret of ['item=Whale', 'Line one', 'bodyDigest', 'acceptedAt', 'transactionId']) {
      assert(!JSON.stringify(h.views).includes(secret)); assert(!JSON.stringify(h.events).includes(secret));
    }
    assert.equal(h.host.isBusy(), false);
  } finally { await h.host.dispose(); }
});

test('verified business status survives actual V3 entry settlement, while HTTP-only response stays partial', async () => {
  for (const businessReceipt of [true, false]) {
    const h = sendingFixture({ businessReceipt }), published = [];
    const forbidden = () => { throw Error('no app discovery'); };
    const entry = createComputerTaskEntry({ current: () => true, unavailable: () => false, busy: () => false,
      routingEnabled: () => true, enabled: () => true, now: Date.now, semanticBrowser: h.host,
      publish: (...args) => published.push(args), readPolicy: forbidden, listWindows: forbidden,
      listInstalledApps: forbidden, modelStatus: forbidden });
    try {
      const result = await entry.prepareTask({ requestId: 'a'.repeat(48), request: { ...submitEnvelope().request, protocolVersion: 3 } });
      assert.equal(result.ok, true); assert.equal(result.goalVerified, false);
      assert.equal(published.at(-1)[0], businessReceipt ? 'business_verified' : 'partial');
      assert.equal(h.confirmations(), 1); assert.equal(h.posts(), 1); assert.equal(entry.isBusy(), false);
    } finally { await h.host.dispose(); }
  }
});

test('a verified response followed by failed cleanup never publishes a successful terminal', async () => {
  const h = sendingFixture({ businessReceipt: true, browserClose: async () => { throw Error('owned close failure'); } });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.ok, false); assert.equal(result.code, 'browser_cleanup_uncertain');
    assert.equal(h.states.some(([phase]) => phase === 'business_verified'), false);
    assert.equal(h.host.publicState().transaction, undefined);
    assert.equal(h.confirmations(), 1); assert.equal(h.posts(), 1);
  } finally { await h.host.dispose(); }
});
test('G2-H3 one exact review sends once through private POST scope; response is not business completion', async () => {
  const h = sendingFixture();
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.code, 'site_transaction_response_received', JSON.stringify(result));
    assert.equal(result.goalVerified, false); assert.equal(h.confirmations(), 1); assert.equal(h.posts(), 1);
    assert.equal(h.responseClosed(), 1); assert.equal(h.reviews[0].fields.length, 2);
    assert(h.views.filter(Boolean).every(view => normalize(view)));
    assert(h.views.some(view => view?.transaction?.status === 'confirming' && view.phase === 'waiting'));
    assert(h.views.some(view => view?.transaction?.status === 'sending' && view.phase === 'running'));
    assert.equal(h.host.publicState().transaction.status, 'response-received');
    assert(!JSON.stringify(h.views).includes('Line one')); assert(!JSON.stringify(h.events).includes('Whale'));
    assert.equal((await h.host.run(submitEnvelope())).code, 'expired_request');
    assert.equal(h.confirmations(), 1); assert.equal(h.posts(), 1); assert.equal(h.host.isBusy(), false);
  } finally { await h.host.dispose(); }
});
for (const change of ['declined', 'text', 'action', 'navigation']) test('G2-H3 review refuses or changes ' + change + ': zero POST', async () => {
  let h;
  h = sendingFixture({ confirmTransaction: async () => {
    if (change === 'text') h.state.rows[0].text = 'unapproved';
    if (change === 'action') h.state.form.action = root + 'order';
    if (change === 'navigation') h.state.page.emit('framenavigated', h.state.frame);
    return change !== 'declined';
  } });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.ok, false); assert.equal(h.confirmations(), 1); assert.equal(h.posts(), 0);
    assert.equal(h.host.publicState().transaction.status, 'not-sent'); assert.equal(h.host.isBusy(), false);
  } finally { await h.host.dispose(); }
});
test('G2-H3 original budget prevents the review and POST without a new child allowance', async () => {
  const h = sendingFixture(), raw = submitEnvelope(); raw.request.maxSteps = 6;
  try {
    const result = await h.host.run(raw);
    assert.equal(result.code, 'site_transaction_budget_exceeded'); assert.equal(h.confirmations(), 0); assert.equal(h.posts(), 0);
    assert.equal(h.host.publicState().transaction.status, 'not-sent');
  } finally { await h.host.dispose(); }
});
test('G2-H3 original deadline expiring in review cannot create an approval or POST', async () => {
  let offset = 0, h;
  h = sendingFixture({ now: () => Date.now() + offset, confirmTransaction: async () => {
    assert.match(h.host.progress().targetDisplayName, /待核对/); offset = 120001; return true;
  } });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.ok, false); assert.equal(h.confirmations(), 1); assert.equal(h.posts(), 0);
    assert.equal(h.host.publicState().transaction.status, 'not-sent'); assert.equal(h.host.isBusy(), false);
  } finally { await h.host.dispose(); }
});
test('G2-H3 cancel during original native review retains occupancy; late yes cannot send', async () => {
  const entered = deferred(), hold = deferred();
  const h = sendingFixture({ confirmTransaction: async () => { entered.resolve(); return hold.promise; } });
  const pending = h.host.run(submitEnvelope());
  try {
    await entered.promise; h.host.cancel(); await tick(); assert(h.host.isBusy());
    assert.equal((await h.host.run({ ...submitEnvelope(), requestId: '9'.repeat(48) })).code, 'busy');
    hold.resolve(true); const result = await pending;
    assert.equal(result.code, 'cancelled'); assert.equal(h.posts(), 0); assert.equal(h.host.isBusy(), false);
  } finally { hold.resolve(false); await pending; await h.host.dispose(); }
});
test('G2-H3 a lost response after POST is uncertain and never retried or logged raw', async () => {
  const h = sendingFixture({ throwResponse: true });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.code, 'site_transaction_uncertain'); assert.equal(h.posts(), 1); assert.equal(h.confirmations(), 1);
    assert.equal(h.host.publicState().transaction.status, 'uncertain');
    assert(!JSON.stringify(result).includes('untrusted raw')); assert.equal(h.host.isBusy(), false);
  } finally { await h.host.dispose(); }
});
test('G2-H3 cancellation retains the same unresolved POST DNS and never opens HTTP late', async () => {
  const entered = deferred(), hold = deferred();
  const h = sendingFixture({ postDNS: async () => { entered.resolve(); return hold.promise; } });
  const pending = h.host.run(submitEnvelope());
  try {
    await entered.promise; h.host.cancel(); await tick(); assert(h.host.isBusy());
    hold.resolve([{ address: '1.1.1.1', family: 4 }]); const result = await pending; await tick();
    assert.equal(result.code, 'site_transaction_uncertain'); assert.equal(h.posts(), 0); assert.equal(h.host.isBusy(), false);
  } finally { hold.resolve([]); await pending; await h.host.dispose(); }
});
test('G2-H3 transport cleanup remains occupied until the actual response close settles', async () => {
  const entered = deferred(), hold = deferred();
  const h = sendingFixture({ closeResponse: () => { entered.resolve(); return hold.promise; } });
  const pending = h.host.run(submitEnvelope());
  try {
    await entered.promise; await tick(); assert(h.host.isBusy());
    hold.resolve(); const result = await pending; await tick();
    assert.equal(result.code, 'site_transaction_response_received'); assert.equal(h.posts(), 1); assert.equal(h.host.isBusy(), false);
  } finally { hold.resolve(); await pending; await h.host.dispose(); }
});
test('G2-H2 omitting the Agent tool cannot trigger automatic preparation at task end', async () => {
  const h = submitFixture({ skipPrepare: true });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.ok, false); assert.equal(result.code, 'site_transaction_not_prepared');
    assert.equal(h.state.fills, 2); assert.equal(h.state.reads, 0);
    assert(!h.events.some(row => row.phase === 'transaction_prepared'));
  } finally { await h.host.dispose(); }
});
test('G2-H2 prepared host blocks replay, further observation and input without a second prepare', async () => {
  let checked = false;
  const h = submitFixture({ afterPrepare: async ({ state, args, sequence }) => {
    const reads = state.reads;
    for (const tool of ['web_prepare_site_submit', 'web_observe', 'web_fill_site']) {
      await assert.rejects(args.invoke({ requestId: (++sequence).toString(16).padStart(48, '0'), sequence,
        tool, args: tool === 'web_fill_site' ? { snapshotRef: 'b'.repeat(48), ref: 1, text: 'No second edit' } : {} }), /site_tool_denied/);
    }
    assert.equal(state.reads, reads); assert.equal(state.fills, 2); checked = true;
  } });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.code, 'site_transaction_prepared'); assert(checked);
    assert.equal(h.events.filter(row => row.phase === 'transaction_prepare_started').length, 1);
    assert.equal(h.events.filter(row => row.phase === 'transaction_prepared').length, 1);
    for (const event of h.events) {
      assert.match(event.run, /^[a-f0-9]{12}$/); assert.equal(event.v, 1);
      assert(Number.isInteger(event.step)); assert(Number.isInteger(event.sequence));
    }
  } finally { await h.host.dispose(); }
});
test('G2-H2 a prepared transaction is not business success when coordination fails afterwards', async () => {
  const h = submitFixture({ finalCoordinationResult: { ok: false } });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.code, 'site_coordination_incomplete'); assert.equal(result.goalVerified, false);
    assert.match(result.error, /已准备/); assert.match(result.error, /没有批准或发送/);
    assert.equal(h.events.filter(row => row.phase === 'transaction_prepared').length, 1);
    assert.equal(h.calls.filter(row => Array.isArray(row) && row[0] === 'http').length, 2);
  } finally { await h.host.dispose(); }
});
test('G2-H1 actual host prepares a valid precise transaction, never merely attempts it or sends', async () => {
  const h = submitFixture();
  try {
    const result = await h.host.run(submitEnvelope());
    assert(result.ok, JSON.stringify(result));
    assert.equal(result.code, 'site_transaction_prepared');
    assert.equal(h.state.fills, 2); assert(h.state.reads >= 3);
    assert.equal(h.events.some(row => row.phase === 'transaction_setup_failed' || row.phase === 'transaction_prepare_failed'), false);
    const prepared = h.events.filter(row => row.phase === 'transaction_prepared');
    assert.equal(prepared.length, 1); assert.equal(prepared[0].code, null);
    assert.equal(result.goalVerified, false);
    assert.match(result.text, /尚未批准或发送/);
    assert(!JSON.stringify(h.events).includes('Whale')); assert(!JSON.stringify(h.events).includes('OLD_NOT_TRANSMITTED'));
    assert.equal(h.calls.filter(row => row === 'confirm').length, 1, '仍只有一次站点范围确认');
    assert.equal(h.calls.filter(row => Array.isArray(row) && row[0] === 'http').length, 2, 'only bootstrap GETs, no POST');
    assert.equal(h.host.isBusy(), false);
  } finally { await h.host.dispose(); }
});
test('G2-H1 actual V3 entry forwards the text-derived submit mode into the selected private business', async () => {
  const h = submitFixture();
  const web = createWebTaskHost({ ...h.config, confirmSite: h.config.confirm,
    managerFactory: () => ({ diagnostics: () => ({ reason: 'ready', activeSlots: 0, nativePending: 0 }), dispose: async () => ({ ok: true }) }) });
  const forbidden = () => { throw Error('no app discovery or desktop input'); };
  const entry = createComputerTaskEntry({ current: () => true, unavailable: () => false, busy: () => false,
    routingEnabled: () => true, enabled: () => true, semanticBrowser: web, publish() {},
    readPolicy: forbidden, listWindows: forbidden, listInstalledApps: forbidden, modelStatus: forbidden });
  try {
    const result = await entry.prepareTask({ requestId: '8'.repeat(48), request: { ...submitEnvelope().request, protocolVersion: 3 } });
    assert.equal(result.code, 'site_transaction_prepared', JSON.stringify(result));
    assert.equal(h.state.fills, 2); assert.equal(result.goalVerified, false);
    assert.equal(entry.isBusy(), false); assert.equal(web.isBusy(), false);
  } finally { await web.dispose(); await h.host.dispose(); }
});
test('G2-H1 unavailable or copied synthetic business stops before any scope prompt or resources', async () => {
  const genuine = createSyntheticContract({ pageUrl: root, actionUrl: root + 'synthetic/order' });
  for (const syntheticContract of [false, structuredClone(genuine),
    createSyntheticContract({ pageUrl: 'https://github.com/', actionUrl: 'https://github.com/order' })]) {
    const h = submitFixture({ syntheticContract });
    try {
      const result = await h.host.run(submitEnvelope());
      assert.equal(result.code, 'site_submit_unavailable'); assert.equal(h.calls.length, 0); assert.equal(h.state.fills, 0);
    } finally { await h.host.dispose(); }
  }
});
for (const [name, change] of [
  ['changed action', state => { state.form.action = root + 'order'; }],
  ['unknown field', state => { state.rows[0].name = 'email'; }],
  ['moved field', state => { state.rows[0].form = {}; }],
  ['modified text', state => { state.rows[0].text = 'UNAPPROVED'; }],
]) test(`G2-H1 ${name} fails preparation, never reports ordinary-fill success or leaks content`, async () => {
  const h = submitFixture({ afterFill: ({ state }) => change(state) });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(h.state.fills, 2); assert.equal(result.ok, false); assert.equal(result.code, 'site_transaction_not_prepared');
    assert(h.events.some(row => row.phase === 'transaction_prepare_failed'));
    assert(!h.events.some(row => row.phase === 'transaction_prepared'));
    assert(!JSON.stringify(result).includes('UNAPPROVED')); assert(!JSON.stringify(result).includes('Whale'));
    assert.equal(h.host.isBusy(), false);
  } finally { await h.host.dispose(); }
});
test('G2-H1 navigation after input invalidates the old document before preparation', async () => {
  const h = submitFixture({ afterFill: ({ state }) => state.page.emit('framenavigated', state.frame) });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.ok, false); assert(!h.events.some(row => row.phase === 'transaction_prepared'));
    assert.equal(h.host.isBusy(), false);
  } finally { await h.host.dispose(); }
});
test('G2-H1 transaction preparation spends the original step budget without extending it', async () => {
  const h = submitFixture(); const raw = submitEnvelope(); raw.request.maxSteps = 5;
  try {
    const result = await h.host.run(raw);
    assert.equal(h.state.fills, 2); assert.equal(result.code, 'site_transaction_budget_exceeded');
    assert.equal(h.state.reads, 0); assert(!h.events.some(row => row.phase === 'transaction_prepared'));
  } finally { await h.host.dispose(); }
});
test('G2-H1 failed or unfinished coordinator result cannot be upgraded to preparation success', async () => {
  for (const coordinationResult of [{ ok: false }, { ok: true, coordination: { nextDecision: 'ask_user' } }]) {
    const h = submitFixture({ coordinationResult });
    try {
      const result = await h.host.run(submitEnvelope());
      assert.equal(result.code, 'site_coordination_incomplete'); assert.equal(result.ok, false);
      assert.equal(h.state.fills, 2); assert.equal(h.state.reads, 0);
      assert(!h.events.some(row => row.phase === 'transaction_prepared'));
    } finally { await h.host.dispose(); }
  }
});
test('G2-H1 original deadline expiring after input blocks prepare without renewing a child deadline', async () => {
  let offset = 0; const raw = submitEnvelope();
  // Bootstrap quiet measurement needs an advancing clock. Advance its offset
  // only AFTER the verified writes, not by a short real-time timeout.
  const h = submitFixture({ now: () => Date.now() + offset, afterFill: () => { offset = 120001; } });
  try {
    const result = await h.host.run(raw);
    assert.equal(result.ok, false); assert.equal(h.state.fills, 2); assert.equal(h.state.reads, 0);
    assert(!h.events.some(row => row.phase === 'transaction_prepared')); assert.equal(h.host.isBusy(), false);
  } finally { await h.host.dispose(); }
});
test('G2-H1 unconfigured production facade rejects submit mode, not a missing renderer flag', async () => {
  const h = submitFixture({ syntheticContract: false });
  const web = createWebTaskHost({ ...h.config, confirmSite: h.config.confirm,
    managerFactory: () => ({ diagnostics: () => ({ reason: 'ready', activeSlots: 0, nativePending: 0 }), dispose: async () => ({ ok: true }) }) });
  const entry = createComputerTaskEntry({ current: () => true, unavailable: () => false, busy: () => false,
    routingEnabled: () => true, enabled: () => true, semanticBrowser: web, publish() {} });
  try {
    const result = await entry.prepareTask({ requestId: '8'.repeat(48), request: { ...submitEnvelope().request, protocolVersion: 3 } });
    assert.equal(result.code, 'site_submit_unavailable'); assert.equal(h.calls.length, 0); assert.equal(entry.isBusy(), false);
  } finally { await web.dispose(); await h.host.dispose(); }
});
test('G2-H1 cancelled actual reader stays occupied until its original read settles, with no late preview or retry', async () => {
  const entered = deferred(), hold = deferred();
  const h = submitFixture({ onFormRead: async () => { entered.resolve(); await hold.promise; } });
  const pending = h.host.run(submitEnvelope());
  try {
    await entered.promise; h.host.cancel(); await tick();
    assert(h.host.isBusy()); assert(h.host.diagnostics().taskPending > 0);
    assert.equal((await h.host.run({ ...submitEnvelope(), requestId: '9'.repeat(48) })).code, 'busy');
    hold.resolve(); const result = await pending;
    assert.equal(result.code, 'cancelled'); assert.equal(h.host.isBusy(), false);
    assert(!h.events.some(row => row.phase === 'transaction_prepared'));
    assert.equal(h.calls.filter(row => row === 'launch').length, 1);
  } finally { hold.resolve(); await pending; await h.host.dispose(); }
});
// —— G2-H1-4 深度反例：提交任务在拒绝 / 过期 / 重放三种情形下不得产生任何资源或请求 ——
const minimalCoordinator = () => ({ recipient: async () => fixedRecipient, isBusy: () => false,
  run: async () => ({ ok: true, goalVerified: false, coordination: { version: 1, planRevision: 1, nextDecision: 'finish', missingInformation: [], subgoals: [], goalVerified: false } }) });
const zeroResourceCalls = calls => calls.filter(row => typeof row === 'string'
  ? ['launch', 'context', 'page', 'goto', 'dns', 'browser-close'].includes(row)
  : Array.isArray(row) && row[0] === 'http');
test('G2-H1-4 a refused submit authorization never creates resources or network calls', async () => {
  const h = fixture({ editing: true, coordinator: minimalCoordinator(), confirm: async () => false });
  try {
    const result = await h.host.run(submitEnvelope());
    assert.equal(result.ok, false);
    assert.equal(result.code, 'site_authorization_denied');
    assert.equal(zeroResourceCalls(h.calls).length, 0, '拒绝后不得启动浏览器/页面/DNS/HTTP：' + JSON.stringify(h.calls));
    assert.equal(h.host.isBusy(), false);
  } finally { await h.host.dispose(); }
});
test('G2-H1-4 an expired submit task is rejected before any resource', async () => {
  const h = fixture({ editing: true, coordinator: minimalCoordinator() });
  try {
    const result = await h.host.run(submitEnvelope({ expiresAtMs: Date.now() - 1000 }));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'invalid_request');
    assert.equal(h.calls.length, 0, '过期任务不得启动任何东西：' + JSON.stringify(h.calls));
  } finally { await h.host.dispose(); }
});
test('G2-H1-4 a replayed submit requestId is refused and never re-sends', async () => {
  const h = fixture({ editing: true, coordinator: minimalCoordinator() });
  try {
    await h.host.run(submitEnvelope());
    const replay = await h.host.run(submitEnvelope());
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'expired_request', '同一任务标识不得重放');
    assert.equal(h.calls.filter(row => typeof row === 'string' && row === 'launch').length, 1, '重放不得再启动一次浏览器');
  } finally { await h.host.dispose(); }
});
test('actual V3 entry routes dynamic observation into recipient-bound host, observer and public workbench result', async () => {
  const { semanticPacket } = require('./computer-web-coordinator');
  let invocations = 0;
  const coordinator = { recipient: async () => fixedRecipient, isBusy: () => false, run: async args => {
    invocations++; assert.equal(args.modelScope.allowsSiteObservation(args.siteScope), true);
    const ledger = new Map(), options = { networkScope: args.networkScope, siteScope: args.siteScope,
      modelScope: args.modelScope, expiresAtMs: args.expiresAtMs, now: Date.now, ledger };
    assert.equal(semanticPacket(args.initial, 'web_navigate', { ...options, requestId: 'd'.repeat(48) }).generation, 1);
    const observed = await args.invoke({ requestId: 'c'.repeat(48), sequence: 2, tool: 'web_observe', args: {} });
    const packet = semanticPacket(observed, 'web_observe', { ...options, requestId: 'c'.repeat(48) });
    assert.deepEqual(packet.elements, [{ ref: 1, kind: 'link', name: 'Owned Guide' }]);
    await assert.rejects(args.invoke({ requestId: 'c'.repeat(48), sequence: 3, tool: 'web_observe', args: {} }));
    await assert.rejects(args.invoke({ requestId: 'f'.repeat(48), sequence: 2, tool: 'web_observe', args: {} }));
    await assert.rejects(args.invoke({ requestId: 'f'.repeat(48), sequence: 3, tool: 'web_follow', args: {} }));
    const coordination = { version: 1, planRevision: 1, subgoals: [], missingInformation: [], nextDecision: 'finish', goalVerified: false };
    args.onProgress(coordination); return { ok: true, goalVerified: false, outcome: 'partial', coordination };
  } };
  const h = fixture({ coordinator, pageSetup: observationSetup });
  const host = createWebTaskHost({ ...h.config, confirmSite: h.config.confirm });
  const forbidden = () => { throw Error('must not inspect user applications'); };
  const entry = createComputerTaskEntry({ current: () => true, unavailable: () => false, busy: () => false,
    routingEnabled: () => true, enabled: () => true, semanticBrowser: host, publish() {}, readPolicy: forbidden,
    listWindows: forbidden, listInstalledApps: forbidden, modelStatus: forbidden });
  try {
    const result = await entry.prepareTask({ requestId: 'a'.repeat(48), request: { ...observingEnvelope().request, protocolVersion: 3 } });
    assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(invocations, 1); assert.equal(result.goalVerified, false);
    assert.equal(h.calls.filter(x => x === 'model-confirm').length, 1); assert(h.calls.indexOf('model-confirm') < h.calls.indexOf('launch'));
    assert.equal(host.isBusy(), false); assert(normalize(host.publicState())); assert.equal(host.publicState().planRevision, 1);
  } finally { await host.dispose(); await h.host.dispose(); }
});
test('dynamic model refusal is zero launch/HTTP and bootstrap cannot be upgraded by a renderer flag', async () => {
  let called = 0;
  const h = fixture({ coordinator: { recipient: async () => fixedRecipient, isBusy: () => false, run: async () => { called++; } },
    modelConfirm: async () => false });
  try {
    assert.equal((await h.host.run(envelope({ siteObserve: true }))).code, 'invalid_request');
    assert.equal((await h.host.run(observingEnvelope())).code, 'site_model_denied');
    assert.equal(called, 0); assert.deepEqual(h.calls, ['confirm', 'model-confirm']);
  } finally { await h.host.dispose(); }
});
test('whole bootstrap owner has one scope prompt, auto-admits assets and publishes finite non-model receipt', async () => {
  const h = fixture({ delayBody: true });
  try {
    const result = await h.host.run(envelope()); assert.equal(result.ok, true); assert.equal(result.code, 'site_bootstrap_loaded');
    assert.equal(result.goalVerified, false); assert.equal(result.site.resources, 9); assert.equal(result.site.modelUpload, false);
    assert.equal(h.calls.filter(x => x === 'confirm').length, 1); assert.equal(h.calls.filter(x => x === 'launch').length, 1);
    assert(h.peak() <= 4); assert(h.calls.indexOf('confirm') < h.calls.indexOf('launch')); assert.equal(h.host.isBusy(), false);
    assert(normalize(h.host.publicState())); assert.equal(h.host.publicState().phase, 'partial');
    const diagnostic = JSON.stringify(h.host.diagnostics()); assert(!diagnostic.includes(root)); assert(!diagnostic.includes('app0.js'));
    assert.equal(h.calls.filter(x => x === 'browser-close').length, 1); assert.equal(h.calls.filter(x => x === 'context-close').length, 1);
    assert.equal((await h.host.run(envelope())).code, 'expired_request');
  } finally { await h.host.dispose(); }
});
test('scope denial has zero network/launch and cannot be forged by a siteRender boolean', async () => {
  const h = fixture({ confirm: async () => false });
  for (const request of [envelope({ siteRender: false }), envelope({ url: root + 'other' }), envelope({ automaticAssets: true }),
    envelope({ request: { ...envelope().request, task: '打开 ' + root } })]) assert.equal((await h.host.run(request)).code, 'invalid_request');
  assert.deepEqual(h.calls, []);
  const result = await h.host.run(envelope()); assert.equal(result.code, 'site_authorization_denied');
  assert.deepEqual(h.calls, ['confirm']); assert.equal(h.host.isBusy(), false); await h.host.dispose();
});

test('unexpected browser context exit stops a hung newPage and keeps busy until the actual browser close settles', async () => {
  const close = deferred(), page = deferred();
  const h = fixture({ newPage: context => {
    queueMicrotask(() => context.emit('close')); return page.promise;
  }, browserClose: () => close.promise });
  try {
    const pending = h.host.run(envelope());
    while (!h.calls.includes('browser-close')) await tick();
    assert(h.host.isBusy()); assert.equal(h.host.diagnostics().pageCreation.pending, 1);
    assert.equal(h.host.diagnostics().pageCreation.exitConfirmed, false);
    close.resolve(); const result = await pending;
    assert.equal(result.code, 'browser_context_closed'); assert.equal(result.ok, false);
    assert.equal(h.host.isBusy(), false); assert(!h.calls.includes('goto'));
    assert.equal(h.calls.filter(x => x === 'browser-close').length, 1);
    page.reject(Error('late sdk failure')); await tick(); assert.equal(h.host.publicState().phase, 'stopped');
  } finally { close.resolve(); page.resolve(); await h.host.dispose(); }
});
test('optional assets are not loaded, ordinary JSON is admitted, no user asset list or extra consent', async () => {
  const h = fixture({ onGoto: async route => {
    assert((await route(root + 'read', 'fetch')).fulfilled);
    assert((await route('https://elsewhere.com/logo.png', 'image')).aborted);
    assert((await route(root + 'font.woff', 'font')).aborted);
  } });
  const result = await h.host.run(envelope()); assert(result.ok); assert.equal(result.site.resources, 2); assert.equal(result.site.optionalBlocked, 2);
  assert.equal(h.calls.filter(row => Array.isArray(row)).length, 2); await h.host.dispose();
});
for (const [name, url, patch] of [['query GET', root + 'read?value=SECRET', {}], ['POST', root + 'save', { method: () => 'POST' }],
  ['external script', 'https://elsewhere.com/app.js', {}]]) test(name + ' stops new owner with zero unauthorized upstream', async () => {
    const h = fixture({ onGoto: async route => { assert((await route(url, 'fetch', patch)).aborted); } });
    const result = await h.host.run(envelope()); assert.equal(result.ok, false); assert.equal(result.code, 'site_outbound_denied');
    assert.equal(h.calls.filter(row => Array.isArray(row)).length, 1); assert.equal(h.host.publicState().site, undefined);
    assert.equal(JSON.stringify(result).includes('SECRET'), false); await h.host.dispose();
  });
test('cancelled original native dialog retains busy until it actually settles and never launches', async () => {
  const hold = deferred(), h = fixture({ confirm: () => hold.promise }); const run = h.host.run(envelope());
  await tick(); h.host.cancel(); const result = await run; assert.equal(result.ok, false);
  assert(h.host.isBusy()); assert.equal(h.host.diagnostics().taskPending > 0, true);
  assert.equal((await h.host.run(envelope({ requestId: 'b'.repeat(48) }))).code, 'busy');
  hold.resolve(true); await tick(); assert.equal(h.host.isBusy(), false); assert(!h.calls.includes('launch'));
  assert.equal(h.host.status().reason, 'cleanup_failed'); await h.host.dispose();
});
test('cancelled pending DNS cannot release slot early; late result does not issue any HTTP', async () => {
  const hold = deferred(), h = fixture({ dns: () => hold.promise }); const run = h.host.run(envelope());
  while (!h.calls.includes('dns')) await tick(); h.host.cancel(); const result = await run; assert.equal(result.ok, false);
  assert(h.host.isBusy()); assert.equal(h.host.diagnostics().transport.nativePending, 1);
  hold.resolve([{ address: '1.1.1.1', family: 4 }]); await tick(); assert.equal(h.host.isBusy(), false);
  assert.equal(h.calls.filter(row => Array.isArray(row)).length, 0); assert.equal(h.host.status().reason, 'cleanup_failed'); await h.host.dispose();
});
test('cancel drains queued assets, keeps unresolved native DNS occupied, and never starts queued HTTP', async () => {
  let dnsCalls = 0; const hold = deferred();
  const h = fixture({ dns: () => ++dnsCalls <= 2 ? [{ address: '1.1.1.1', family: 4 }] : hold.promise });
  const pending = h.host.run(envelope());
  while ((h.host.diagnostics().relay?.queued || 0) < 4) await tick();
  h.host.cancel(); assert.equal((await pending).ok, false);
  assert.equal(h.host.diagnostics().transport.nativePending, 4); assert.equal(h.host.diagnostics().relay.queued, 0);
  assert.equal(h.calls.filter(row => Array.isArray(row)).length, 1); assert(h.host.isBusy());
  hold.resolve([{ address: '1.1.1.1', family: 4 }]); await tick(); assert.equal(h.host.isBusy(), false);
  assert.equal(h.calls.filter(row => Array.isArray(row)).length, 1); await h.host.dispose();
});
test('only known browser-close pending may recover; late completion never resurrects receipt', async () => {
  const hold = deferred(), h = fixture({ browserClose: () => hold.promise });
  const result = await h.host.run(envelope()); assert.equal(result.code, 'browser_cleanup_pending'); assert.equal(result.ok, false);
  assert.equal(result.text, undefined); // entry prefers text over error; never leak old success wording
  assert.equal(result.site, undefined); assert(h.host.isBusy()); assert.equal(h.host.publicState().phase, 'stopping');
  hold.resolve(); await tick(); assert.equal(h.host.isBusy(), false); assert.equal(h.host.publicState().phase, 'stopped');
  assert.equal(h.host.publicState().site, undefined); assert.equal(h.host.status().reason, 'ready'); await h.host.dispose();
});
test('context close failure discards success and poisons future readiness', async () => {
  const h = fixture({ contextClose: async () => { throw Error('PRIVATE_CONTEXT'); } });
  const result = await h.host.run(envelope()); assert.equal(result.ok, false); assert.equal(result.site, undefined);
  assert.equal(result.text, undefined);
  assert.equal(result.code, 'browser_cleanup_uncertain'); assert.equal(h.host.status().reason, 'cleanup_failed');
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false); assert.equal((await h.host.dispose()).ok, false);
});
test('existing web host facade shares site occupancy and never invokes agent or ordinary manager for bootstrap', async () => {
  const hold = deferred(), h = fixture({ confirm: () => hold.promise }); let forbidden = 0;
  const web = createWebTaskHost({ ...h.config, confirmSite: h.config.confirm, coordinator: { isBusy: () => false,
    coordinate() { forbidden++; throw Error('no model'); }, diagnostics: () => ({}) },
    managerFactory: () => ({ diagnostics: () => ({ reason: 'ready', activeSlots: 0, nativePending: 0 }),
      prepare() { forbidden++; }, dispose: async () => ({ ok: true }) }) });
  const pending = web.run(envelope()); await tick(); assert(web.isBusy()); assert(web.progress());
  assert.equal((await web.run(envelope({ siteRender: false }))).code, 'browser_busy'); hold.resolve(true);
  assert((await pending).ok); assert(web.publicState().site); assert.equal(forbidden, 0);
  await web.dispose(); await h.host.dispose();
});
test('combined disposal must fail when site cleanup failed even if readonly manager claims successful disposal', async () => {
  const h = fixture({ contextClose: async () => { throw Error('synthetic context failure'); } });
  const web = createWebTaskHost({ ...h.config, confirmSite: h.config.confirm, localCoordinator: async () => {},
    managerFactory: () => ({ diagnostics: () => ({ reason: 'ready', activeSlots: 0, nativePending: 0 }),
      dispose: async () => ({ ok: true }) }) });
  assert.equal((await web.run(envelope())).code, 'browser_cleanup_uncertain');
  assert.equal(web.status().reason, 'cleanup_failed');
  assert.equal((await web.dispose()).ok, false); await h.host.dispose();
});
test('actual V3 workbench entry derives site mode internally and needs no app/window/model picker', async () => {
  const h = fixture(), web = createWebTaskHost({ ...h.config, confirmSite: h.config.confirm,
    localCoordinator: async () => { throw Error('not used'); }, managerFactory: () => ({
      diagnostics: () => ({ reason: 'ready', activeSlots: 0, nativePending: 0 }), dispose: async () => ({ ok: true }) }) });
  const forbidden = () => { throw Error('no app/model discovery'); };
  const entry = createComputerTaskEntry({ current: () => true, unavailable: () => false, busy: () => false,
    routingEnabled: () => true, enabled: () => true, now: Date.now, semanticBrowser: web, publish() {},
    readPolicy: forbidden, listWindows: forbidden, listInstalledApps: forbidden, modelStatus: forbidden });
  const raw = { requestId: 'd'.repeat(48), request: { ...envelope().request, protocolVersion: 3 } };
  const result = await entry.prepareTask(raw); assert(result.ok); assert(result.site); assert.equal(entry.isBusy(), false);
  await web.dispose(); await h.host.dispose();
});

test('G2-H1-3 a forged submit flag is rejected; only the user text can raise the intent', async () => {
  // ① renderer 伪造 siteSubmit（原文仍是"加载动态页面"）→ 校验层拒绝，不得启动任何资源
  const forged = fixture();
  const bad = await forged.host.run({ ...envelope(), siteSubmit: true });
  assert.equal(bad.ok, false); assert.equal(bad.code, 'invalid_request');
  assert.equal(forged.calls.length, 0, '伪造旗标不得启动浏览器/页面/请求');
  // ② 原文是提交意图但 raw 缺旗标 → 同样拒绝（不能靠缺省升级）
  const absent = fixture();
  const gap = await absent.host.run({ ...envelope(), request: { ...envelope().request,
    task: '在独立受控浏览器提交动态页面 https://example.com/ 填写并提交' } });
  assert.equal(gap.ok, false); assert.equal(gap.code, 'invalid_request');
  assert.equal(absent.calls.length, 0);
  // ③ 提交必须同时具备输入能力：只有 siteObserve+siteSubmit 而缺 siteInput → 拒绝
  const noInput = fixture();
  const incomplete = await noInput.host.run({ ...envelope({ siteObserve: true, siteSubmit: true }) });
  assert.equal(incomplete.ok, false); assert.equal(incomplete.code, 'invalid_request');
  assert.equal(noInput.calls.length, 0);
  // ④ 普通加载任务仍照常进入（新增旗标不得收窄旧类别）
  const normal = fixture();
  assert.equal((await normal.host.run(envelope())).ok, true);
});
