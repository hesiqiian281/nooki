'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { EventEmitter } = require('node:events');
const { createSemanticNavigationBrowser, currentDocument, isCurrentDocument } = require('./computer-web-navigation');
const { createWebRequestAuthorizer, searchURL, allowsWebDocumentURL } = require('./computer-web-request-scope');
const { tlsFailure, readTlsFailure } = require('./computer-web-tls-diagnostic');
const { createWebTaskHost } = require('./computer-web-task-host');
const { createWebCoordinator } = require('./computer-web-coordinator');
const { createSemanticBrowserHttpClient, createBingDnsHttpClient } = require('./computer-browser-http');
const { BING_DNS_URL } = require('./computer-web-request-scope');
const { testBingDnsWire } = require('../scripts/test-bing-dns-wire.cjs');
const { createSemanticBrowserAuthorizer } = require('./computer-web-semantic-scope');
const { bindingKey, semanticDescriptor } = require('./computer-web-semantic-refs');
const { describeElement, hasSensitiveDocument } = require('./computer-web-semantic-reader');
const { createWebFormDraftAuthorizer, describeDraftField, hasSensitiveDraftDocument, draftValueMatches } = require('./computer-web-form-draft');
const { readVisiblePublicBlocks, takePublicContentEvidence } = require('./computer-web-public-content');
const { readVisibleBingResults, takeBingResultsEvidence, BASE } = require('./computer-web-bing-search');
const url = 'https://example.com/', token = n => n.toString(16).padStart(48, '0');
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
const envelope = (patch = {}) => ({ requestId: token(1), task: '查看公开帮助页面', url, search: null,
  maxSteps: 10, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000, ...patch });
const grant = patch => createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize(envelope(patch));

// R3s: run the real product scope/resolver/TLS factories/lease/transport/manager/
// host/coordinator against synthetic sockets, DOM handles and backend envelopes.
// No real network, browser SDK, model or local credentials are used.
function alidnsProductFixture(options = {}) {
  const io = [], chunks = [], sockets = [], operations = [], proposals = [], views = [], failures = [], questions = [], publications = [];
  const query = '公开文档 鲸🐳', task = '帮我用Bing搜索 ' + query;
  const recipient = { configured: true, recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64) };
  let dnsCount = 0, nextCount = 0, webCount = 0, initial, packet, elapsed = 0;
  const wire = () => testBingDnsWire({ Status: 0, RD: true, RA: true,
    Question: [{ name: 'www.bing.com.', type: 1 }], Answer: [{ name: 'www.bing.com.', type: 1, TTL: 300,
      data: ++dnsCount === 2 && options.changedAnswer ? '8.8.4.4' : '8.8.8.8' }] });
  const native = {
    tlsConnect(config) {
      const socket = new EventEmitter(); sockets.push(socket); socket.destroy = () => { socket.closed = true; };
      socket.authorized = true; socket.remoteAddress = config.host; socket.remotePort = config.port;
      socket.getPeerCertificate = () => ({ subjectaltname: 'DNS:' + config.servername });
      queueMicrotask(() => options.tlsAt === config.servername || config.servername === 'www.bing.com'
        && options.tlsOnWeb === io.filter(row => !row.dns).length
        ? socket.emit('error', Object.assign(Error('SECRET native message'), { code: 'ECONNRESET' }))
        : socket.emit('secureConnect'));
      return socket;
    },
    httpsRequest(config, onResponse) {
      const dns = config.hostname === 'dns.alidns.com';
      io.push({ dns, url: 'https://' + config.hostname + config.path, headers: config.headers });
      const request = new EventEmitter(); request.destroy = () => {};
      request.end = () => config.agent.createConnection({}, (error, socket) => {
        if (error) { request.emit('error', error); return; }
        const res = new EventEmitter(); res.socket = socket; res.complete = true; res.destroy = () => {};
        if (!dns) webCount++;
        const redirect = !dns && (options.redirect || webCount <= (options.redirects || 0));
        res.statusCode = redirect ? 302 : 200;
        if (redirect) res.complete = false; // header-only redirect proof, never reads body
        const body = dns ? options.badWire ? Buffer.from('{"SECRET":"not wire"}') : wire() : Buffer.from('<html>synthetic static Bing</html>');
        res.rawHeaders = ['Content-Type', dns ? 'application/dns-message' : 'text/html', 'Content-Length', String(body.length),
          ...!dns && options.compressed ? ['Content-Encoding', 'gzip'] : [],
          ...redirect && options.redirects ? ['Location', options.redirectTarget || '/search?q=' + encodeURIComponent(query) + '&FORM=R' + webCount] : []];
        res[Symbol.asyncIterator] = async function* () { chunks.push(body); yield body; };
        onResponse(res);
      });
      return request;
    },
    httpRequest() { assert.fail('DIRECT fixture must not open proxy or fallback'); }
  };
  const transportDependencies = { bingDnsEnabled: true, bingDirectLeaseEnabled: options.lease !== false,
    bingRedirectsEnabled: options.redirectsEnabled === true,
    resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    resolveHost: async () => assert.fail('Ali product must not call system DNS'),
    openResponse: async args => {
      const response = await createSemanticBrowserHttpClient(native).open(args);
      return options.cloneRedirect && response.statusCode === 302 ? Object.freeze({ ...response }) : response;
    },
    bingDnsDependencies: { openResponse: createBingDnsHttpClient(native).open } };
  const f = fixture({ results: q => options.badDom ? { ok: false, code: 'bing_structure_mismatch' }
    : { ok: true, query: q, title: '合成Bing', results: [{ rank: 1, title: '合成文档',
      url: 'https://example.com/help', snippet: '仅合成摘要鲸🐳' }], coverage: 'visible-bing-organic-results', truncated: false } });
  function response(raw) {
    const data = Buffer.from(JSON.stringify(raw)); let read = false;
    return { status: 200, body: { getReader: () => ({ read: async () => read ? { done: true }
      : (read = true, { done: false, value: data }), cancel: async () => {} }) } };
  }
  const coordinator = createWebCoordinator({ now: () => Date.now() + elapsed,
    getBackend: () => ({ origin: 'http://127.0.0.1:18181', token: 'synthetic-token', epoch: 'alidns-product' }),
    fetchImpl: async (target, request) => {
      const op = target.split('/').at(-1); operations.push(op);
      if (op === 'recipient') return response({ ok: true, recipient });
      if (op === 'start') { initial = JSON.parse(request.body).initial; return response({ ok: true }); }
      if (op === 'respond') { packet = JSON.parse(request.body).result; return response({ ok: true }); }
      if (op === 'next' && nextCount++ === 0) return response({ ok: true, known: true, settling: true, result: null,
        event: { requestId: token(991), kind: 'tool', sequence: 2, tool: 'web_read_search_results', args: {}, generation: 1, thinking: '' } });
      if (op === 'next') return response({ ok: true, known: true, settling: false, event: null,
        result: options.badModel ? { ok: false, code: 'web_model_arguments_json', goalVerified: false } : {
          ok: true, coordination: { version: 1, goalVerified: false, outcome: 'partial',
            plan: { goal: task, route: 'browser-semantic', planRevision: 1, missingInformation: [], nextDecision: 'finish',
              subgoals: [{ id: 'load', title: '加载文档', tool: 'web_navigate', successCriteria: 'document_loaded' },
                { id: 'read', title: '读取摘要', tool: 'web_read_search_results', successCriteria: 'search_results_read' }] },
            facts: [initial.hostReceipt, packet.hostReceipt],
            subgoals: [{ id: 'load', evidenceRefs: [initial.hostReceipt.ref] }, { id: 'read', evidenceRefs: [packet.hostReceipt.ref] }],
            searchSelection: { sourceRef: packet.hostReceipt.ref, resultIndices: [0] } } } });
      return response({ ok: true, known: true, settling: false, event: null, result: null });
    } });
  let manager;
  const host = createWebTaskHost({ driver: f.driver, coordinator, transportDependencies, current: () => true,
    publish: (phase, text) => publications.push({ phase, text }),
    clarify: async (args, context) => { questions.push({ args, context }); return options.clarify ? options.clarify(args, context) : { ok: true, status: 'answered', selected: args.choices[0] }; },
    now: () => Date.now() + elapsed, managerFactory: settings => { manager = createSemanticNavigationBrowser(settings); return manager; },
    confirm: async p => { proposals.push(p); return options.deny !== 'network'; },
    confirmModel: async p => { proposals.push(p); return options.deny !== 'model'; },
    confirmSearchResults: async p => { proposals.push(p); return options.deny !== 'read'; },
    onFailure: value => failures.push(value), publishView: value => views.push(value) });
  return { host, f, io, sockets, chunks, proposals, operations, views, failures, questions, publications, packet: () => packet,
    manager: () => manager, advance: ms => { elapsed += ms; },
    run: () => host.run({ requestId: token(990), url: 'https://www.bing.com/', search: { path: '/search', query },
      expiresAtMs: Date.now() + 30000, request: { protocolVersion: 2, mode: 'operate', task, maxSteps: options.maxSteps || 10, maxDurationSeconds: 30 } }) };
}

for (const lease of [true, false]) for (const hops of [1, 2]) test('R3u real product limited redirect chain reaches source with lease=' + lease + ' hops=' + hops, async () => {
  const h = alidnsProductFixture({ lease, redirectsEnabled: true, redirects: hops }), result = await h.run();
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.goalVerified, false); assert.equal(result.outcome, 'partial');
  assert.equal(h.io.filter(row => !row.dns).length, hops + 1); assert.equal(h.io.length, (hops + 1) * 3);
  assert.equal(h.proposals[0].redirects, true); assert.equal(h.proposals[0].redirectPolicy.maxHops, 2);
  assert.equal(h.questions.length, 0); assert.equal(h.chunks.length, (hops + 1) * 2 + 1); // DNS + only final HTML
  assert.equal(h.packet().url, h.io.find(row => !row.dns).url); // canonical offline render, not final live URL
  assert.match(h.publications.at(-1).text, /离线浏览器保留原查询地址/);
  assert.equal(h.f.calls.filter(call => call === 'browser-close').length, 1); assert.equal(h.host.isBusy(), false);
  assert.ok(h.chunks.every(chunk => chunk.every(byte => byte === 0))); assert.ok(h.sockets.every(socket => socket.closed));
});
for (const [target, reason] of [
  ['https://www2.bing.com/search?q=公开文档', 'redirect_cross_origin'],
  ['/search?q=changed', 'redirect_query_changed'],
  ['/account?secret=SECRET', 'redirect_target_denied'],
]) test('R3u disallowed target asks informationally without target request: ' + reason, async () => {
  const h = alidnsProductFixture({ redirectsEnabled: true, redirects: 1, redirectTarget: target }), result = await h.run();
  assert.equal(result.code, 'web_response_denied'); assert.equal(h.failures[0].responseReason, reason);
  assert.equal(h.io.filter(row => !row.dns).length, 1); assert.equal(h.operations.includes('start'), false);
  assert.equal(h.questions.length, 1); assert.equal(h.questions[0].context.generation, 0);
  assert.doesNotMatch(JSON.stringify(h.questions[0].args), /SECRET|account|cn\.bing/);
  assert.equal(h.packet(), undefined); assert.equal(h.host.isBusy(), false); assert.equal(h.host.publicState().phase, 'uncertain');
  assert.equal(h.f.calls.filter(call => call === 'browser-close').length, 1);
});
test('R3u third redirect stops before fourth HTTP request and cannot silently renew limits', async () => {
  const h = alidnsProductFixture({ redirectsEnabled: true, redirects: 3 }), result = await h.run();
  assert.equal(result.ok, false); assert.equal(h.failures[0].responseReason, 'redirect_limit');
  assert.equal(h.io.filter(row => !row.dns).length, 3); assert.equal(h.questions.length, 1);
  assert.equal(h.packet(), undefined); assert.equal(h.host.isBusy(), false);
});
test('R3u redirect response cloned from real TLS client cannot mint a child connection', async () => {
  const h = alidnsProductFixture({ redirectsEnabled: true, redirects: 1, cloneRedirect: true }), result = await h.run();
  assert.equal(result.code, 'web_connection_lease_denied'); assert.equal(h.io.filter(row => !row.dns).length, 1);
  assert.equal(h.packet(), undefined); assert.equal(h.questions.length, 0); assert.equal(h.host.isBusy(), false);
});
test('R3u second hop TLS failure preserves typed failure and never reads a final document or retries', async () => {
  const h = alidnsProductFixture({ redirectsEnabled: true, redirects: 1, tlsOnWeb: 2 }), result = await h.run();
  assert.equal(result.code, 'web_tls_error'); assert.equal(h.failures[0].tlsReason, 'connection_reset');
  assert.equal(h.io.filter(row => !row.dns).length, 2); assert.equal(h.operations.includes('start'), false);
  assert.equal(h.packet(), undefined); assert.equal(h.host.isBusy(), false); assert.ok(h.sockets.every(socket => socket.closed));
});
test('R3u original one-request budget stops without issuing a second HTTP request', async () => {
  const h = alidnsProductFixture({ redirectsEnabled: true, redirects: 1, maxSteps: 1 }), result = await h.run();
  assert.equal(result.code, 'web_response_denied'); assert.equal(h.failures[0].responseReason, 'redirect_limit');
  assert.equal(h.io.filter(row => !row.dns).length, 1); assert.equal(h.questions.length, 1); assert.equal(h.host.isBusy(), false);
});
test('R3u canonical redirect loop stops despite different query encoding and parameter order', async () => {
  const h = alidnsProductFixture({ redirectsEnabled: true, redirects: 1,
    redirectTarget: '/search?q=' + encodeURIComponent('公开文档 鲸🐳') }), result = await h.run();
  assert.equal(result.code, 'web_response_denied'); assert.equal(h.failures[0].responseReason, 'redirect_loop');
  assert.equal(h.io.filter(row => !row.dns).length, 1); assert.equal(h.host.isBusy(), false);
});
test('R3u real shared clarification answers are informational, never a new site grant', async () => {
  const questions = require('./computer-clarification').createComputerClarifications();
  let ready; const entered = new Promise(resolve => { ready = resolve; });
  const h = alidnsProductFixture({ redirectsEnabled: true, redirects: 1, redirectTarget: 'https://cn.bing.com/search?q=public',
    clarify: (args, scope) => { const pending = questions.ask(args, scope); ready(); return pending; } });
  const running = h.run(); await entered;
  const question = questions.state(); assert(question); assert.equal(h.host.publicState().phase, 'needs_user');
  assert.equal(question.answerUse, 'local-stop');
  assert.equal(h.publications.at(-1).phase, 'needs_answer');
  assert.match(h.publications.at(-1).text, /答复不交给模型/);
  assert.equal(h.host.isBusy(), true); assert.equal(h.io.filter(row => !row.dns).length, 1);
  assert.deepEqual(questions.answer({ sessionId: question.sessionId, questionRef: question.ref, choiceRef: question.choices[1].ref }), { ok: true });
  const result = await running; assert.equal(result.code, 'web_response_denied'); assert.equal(questions.state(), null);
  assert.match(result.error, /目标域名：cn\.bing\.com/); assert.match(result.error, /本机选择已处理/);
  assert.equal(h.failures.at(-1).questionStatus, 'answered');
  assert.equal(h.io.filter(row => !row.dns).length, 1); assert.equal(h.host.isBusy(), false);
});
test('R3v actual host/shared question/UI wiring shows local question before answer and settles without a new grant', async () => {
  const vm = require('node:vm'), fs = require('node:fs'), elements = new Map(), actions = [];
  let render, ready; const entered = new Promise(resolve => { ready = resolve; });
  const questions = require('./computer-clarification').createComputerClarifications({ publish: value => {
    render(value); if (value) ready();
  } });
  const sandbox = { module: { exports: {} }, Option: function (label, value) { this.text = label; this.value = value; } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../ui/computer-clarification-ui'), 'utf8'), sandbox);
  const element = id => {
    if (!elements.has(id)) elements.set(id, { hidden: true, disabled: false, value: '', textContent: '', options: [], handlers: {},
      replaceChildren() { this.options = []; this.value = ''; }, add(row) { this.options.push(row); },
      addEventListener(type, callback) { this.handlers[type] = callback; },
      scrollIntoView() { actions.push('scroll'); }, focus() { actions.push('focus'); } });
    return elements.get(id);
  };
  const ui = sandbox.module.exports.installComputerClarificationUI({ element, reveal: () => actions.push('computer-workspace'), toast: () => {},
    api: { onComputerQuestion(callback) { render = callback; return () => {}; }, computerQuestionState: async () => ({ question: questions.state() }),
      answerComputerQuestion: async value => questions.answer(value), stopComputerAssist: async () => h.host.cancel() } });
  await new Promise(resolve => setImmediate(resolve));
  const h = alidnsProductFixture({ redirectsEnabled: true, redirects: 1, redirectTarget: 'https://cn.bing.com/search?q=public',
    clarify: (args, scope) => questions.ask(args, scope) });
  const running = h.run(); await entered;
  assert.equal(element('computer-agent-question').hidden, false);
  assert.match(element('computer-agent-question-expiry').textContent, /仅本机处理，不交给模型/);
  assert.deepEqual(actions, ['computer-workspace', 'scroll', 'focus']);
  assert.equal(h.publications.at(-1).phase, 'needs_answer');
  const select = element('computer-agent-question-choices'); select.value = questions.state().choices[0].ref; select.handlers.change();
  await element('computer-agent-question-answer').handlers.click(); const result = await running;
  assert.equal(element('computer-agent-question').hidden, true); assert.equal(h.failures.at(-1).questionStatus, 'answered');
  assert.match(result.error, /cn\.bing\.com/); assert.equal(h.io.filter(row => !row.dns).length, 1);
  assert.equal(h.operations.includes('start'), false); assert.equal(h.host.isBusy(), false); ui.dispose();
});

test('R3v expired shared redirect question leaves a fixed terminal explanation, without another request', async () => {
  let expire, ready; const entered = new Promise(resolve => { ready = resolve; });
  const questions = require('./computer-clarification').createComputerClarifications({ setTimer: fn => { expire = fn; return { unref() {} }; }, clearTimer: () => {} });
  const h = alidnsProductFixture({ redirectsEnabled: true, redirects: 1, redirectTarget: 'https://cn.bing.com/search?q=public',
    clarify: (args, scope) => { const pending = questions.ask(args, scope); ready(); return pending; } });
  const running = h.run(); await entered; const old = questions.state(); assert(old); expire();
  const result = await running;
  assert.equal(h.failures.at(-1).questionStatus, 'question_expired'); assert.match(result.error, /等待已到期，提问已清除/);
  assert.equal(questions.state(), null); assert.equal(h.io.filter(row => !row.dns).length, 1); assert.equal(h.host.isBusy(), false);
  assert.equal(questions.answer({ sessionId: old.sessionId, questionRef: old.ref, choiceRef: old.choices[0].ref }).ok, false);
});

test('R3v refused local redirect question is distinguished from an unanswered timeout', async () => {
  const h = alidnsProductFixture({ redirectsEnabled: true, redirects: 1, redirectTarget: 'https://SECRET.evil.test/?q=SECRET',
    clarify: () => ({ ok: false, status: 'question_refused' }) });
  const result = await h.run(); assert.equal(h.failures.at(-1).questionStatus, 'question_refused');
  assert.match(result.error, /本机提问未建立/); assert.match(result.error, /其他域名/);
  assert.doesNotMatch(JSON.stringify([h.failures, result, h.questions.map(row => row.args)]), /SECRET|evil\.test/);
  assert.equal(h.io.filter(row => !row.dns).length, 1); assert.equal(h.host.isBusy(), false);
});

test('R3u cancel during real shared redirect question clears it and cannot resume or retain browser occupancy', async () => {
  const questions = require('./computer-clarification').createComputerClarifications();
  let ready; const entered = new Promise(resolve => { ready = resolve; });
  const h = alidnsProductFixture({ redirectsEnabled: true, redirects: 1, redirectTarget: '/account',
    clarify: (args, scope) => { const pending = questions.ask(args, scope); ready(); return pending; } });
  const running = h.run(); await entered; const old = questions.state(); assert(old); h.host.cancel();
  const result = await running; assert.equal(result.ok, false); await new Promise(resolve => setImmediate(resolve));
  assert.equal(questions.state(), null); assert.equal(h.host.isBusy(), false); assert.equal(h.io.filter(row => !row.dns).length, 1);
  assert.equal(h.failures.at(-1).questionStatus, 'cancelled');
  assert.equal(questions.answer({ sessionId: old.sessionId, questionRef: old.ref, choiceRef: old.choices[0].ref }).ok, false);
  assert.equal(h.f.calls.filter(call => call === 'browser-close').length, 1);
});
for (const lease of [true, false]) test('R3s Ali product full synthetic closure, direct lease=' + lease, async () => {
  const h = alidnsProductFixture({ lease }), result = await h.run();
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.outcome, 'partial'); assert.equal(result.goalVerified, false);
  assert.deepEqual(h.io.map(row => row.dns), [true, false, true]);
  assert.ok(h.io.filter(row => row.dns).every(row => row.url === BING_DNS_URL && row.headers.Accept === 'application/dns-message'));
  assert.equal(h.io[1].url, 'https://www.bing.com/search?q=%E5%85%AC%E5%BC%80%E6%96%87%E6%A1%A3+%E9%B2%B8%F0%9F%90%B3');
  assert.deepEqual(h.proposals.map(p => p.operation), ['web-document-requests', 'web-semantic-model-upload', 'web-bing-results-local-read']);
  assert.equal(h.packet().searchResults.externalNavigation, false);
  assert.equal(h.host.publicState().answer.results[0].snippet, '仅合成摘要鲸🐳');
  assert.equal(require('../ui/computer-public-plan-ui').normalize(h.host.publicState()).phase, 'partial');
  assert.equal(h.f.calls.filter(call => call === 'browser-close').length, 1);
  assert.equal(h.host.isBusy(), false); assert.equal(h.manager().diagnostics().activeSlots, 0);
  assert.ok(h.chunks.every(chunk => chunk.every(byte => byte === 0))); assert.ok(h.sockets.every(socket => socket.closed));
  assert.doesNotMatch(JSON.stringify(h.host.publicState()), /hostReceipt|sourceRef|snapshotRef/);
  h.advance(15000); assert.equal(h.host.publicState().answer, undefined); assert.equal(h.host.publicState().phase, 'partial');
  h.host.cancel(); assert.equal(h.host.publicState(), null);
});
for (const deny of ['network', 'model', 'read']) test('R3s real layered host respects separate ' + deny + ' consent before its effect', async () => {
  const h = alidnsProductFixture({ deny }), result = await h.run(); assert.equal(result.ok, false);
  assert.equal(h.io.length, deny === 'read' ? 3 : 0); assert.equal(h.packet(), undefined);
  assert.equal(h.operations.includes('start'), deny === 'read'); assert.equal(h.host.isBusy(), false);
  assert.equal(h.host.publicState().answer, undefined); assert.ok(h.chunks.every(chunk => chunk.every(byte => byte === 0)));
});
for (const [label, options, code, ioCount] of [
  ['bad wire', { badWire: true }, 'web_dns_alidns_denied', 1],
  ['DNS TLS', { tlsAt: 'dns.alidns.com' }, 'web_dns_alidns_failed', 1],
  ['Bing TLS', { tlsAt: 'www.bing.com' }, 'web_tls_error', 2],
  ['redirect', { redirect: true }, 'web_response_denied', 2],
  ['compression', { compressed: true }, 'web_response_denied', 2],
  ['changed answer without lease', { changedAnswer: true, lease: false }, 'web_network_changed', 3],
  ['bad DOM', { badDom: true }, 'bing_structure_mismatch', 3],
  ['backend protocol failure after navigation', { badModel: true }, 'web_model_arguments_json', 3]
]) test('R3s Ali-to-host closure stops distinctly on ' + label + ', no source or retry', async () => {
  const h = alidnsProductFixture(options), result = await h.run();
  assert.equal(result.ok, false); assert.equal(result.code, code, JSON.stringify(result)); assert.equal(result.goalVerified, false);
  assert.equal(h.io.length, ioCount); assert.equal(h.f.calls.filter(call => call === 'browser-close').length, 1);
  assert.equal(h.host.isBusy(), false); assert.equal(h.host.publicState().phase, 'uncertain'); assert.equal(h.host.publicState().answer, undefined);
  assert.equal(h.failures[0].tlsReason, options.tlsAt ? 'connection_reset' : undefined);
  if (options.redirect || options.compressed) {
    assert.equal(h.failures[0].responseReason, options.redirect ? 'http_redirect' : 'encoding_gzip');
    assert.equal(h.failures[0].httpStatus, options.redirect ? 302 : 200);
    assert.match(result.error, options.redirect ? /HTTP重定向响应；HTTP 302/ : /gzip压缩；HTTP 200/);
    assert.match(result.error, /临时浏览器已随任务停止关闭/);
  } else assert.equal(h.failures[0].responseReason, undefined);
  assert.doesNotMatch(JSON.stringify([result, h.failures, h.host.publicState()]), /SECRET|仅合成摘要|sourceRef/);
  if (options.redirect || options.compressed) assert.equal(h.chunks.length, 1); // rejected web body was never consumed
  assert.ok(h.chunks.every(chunk => chunk.every(byte => byte === 0))); assert.ok(h.sockets.every(socket => socket.closed));
});
test('public-content read needs an explicit local confirmation and returns only bound single-use evidence', async () => {
  const proposals = [], h = fixture({ manager: { contentConfirm: async proposal => { proposals.push(proposal); return true; } } });
  const scope = await grant(), session = await h.manager.prepare(scope); await session.navigate({ mode: 'navigate', url });
  const result = await session.readPublicContent(); assert(result.ok); assert.equal(h.requests.length, 1);
  assert.equal(proposals.length, 1); assert.equal(proposals[0].modelUpload, false);
  const content = takePublicContentEvidence(result.evidence, { scope, binding: result.binding }); assert(content);
  assert.equal(content.blocks[0].text, '这是公开帮助内容。'); assert.equal(content.goalVerified, false);
  assert.equal((await session.readPublicContent()).ok, false); assert.equal(proposals.length, 1); await session.close();
});
test('missing/denied content confirmation never calls the fixed content reader', async () => {
  for (const confirm of [null, async () => false]) {
    let reads = 0; const h = fixture({ manager: { contentConfirm: confirm }, content: () => { reads++; throw Error('must_not_read'); } });
    const session = await h.manager.prepare(await grant()); await session.navigate({ mode: 'navigate', url });
    assert.equal((await session.readPublicContent()).ok, false); assert.equal(reads, 0); await session.close();
  }
});
test('document changes during consent or native read discard content and stop without retry', async () => {
  for (const phase of ['confirm', 'read']) {
    let h, reads = 0; h = fixture({ manager: { contentConfirm: async () => { if (phase === 'confirm') h.replaceDocument(); return true; } },
      content: () => { reads++; h.replaceDocument(); return { ok: true, title: '公开标题', blocks: [{ kind: 'p', text: '正文' }], coverage: 'visible-main-blocks', truncated: false }; } });
    const session = await h.manager.prepare(await grant()); await session.navigate({ mode: 'navigate', url });
    assert.equal((await session.readPublicContent()).ok, false); assert.equal(reads, phase === 'confirm' ? 0 : 1);
    assert.equal(session.live(), false); await session.close();
  }
});
test('content quotas cover two different documents and cannot reset through navigation', async () => {
  let confirmations = 0; const h = fixture({ manager: { contentConfirm: async () => { confirmations++; return true; } } });
  const scope = await grant(), session = await h.manager.prepare(scope);
  for (const target of [url, 'https://example.com/help']) {
    await session.navigate({ mode: 'navigate', url: target }); assert((await session.readPublicContent()).ok);
  }
  await session.navigate({ mode: 'navigate', url: 'https://example.com/more' });
  assert.equal((await session.readPublicContent()).ok, false); assert.equal(confirmations, 2); await session.close();
});
test('navigation/reference invalidation/task close retire local content proof rather than retaining previous-page text', async () => {
  for (const operation of ['navigate', 'invalidate', 'close']) {
    const h = fixture({ manager: { contentConfirm: async () => true } }), scope = await grant(), session = await h.manager.prepare(scope);
    await session.navigate({ mode: 'navigate', url }); const result = await session.readPublicContent(); assert(result.ok);
    if (operation === 'navigate') await session.navigate({ mode: 'navigate', url: 'https://example.com/help' });
    else if (operation === 'invalidate') await session.invalidateReferences(); else {
      const closing = session.close();
      assert.equal(takePublicContentEvidence(result.evidence, { scope, binding: result.binding }), null);
      await closing;
    }
    assert.equal(takePublicContentEvidence(result.evidence, { scope, binding: result.binding }), null); await session.close();
  }
});
test('cancel-resistant content confirmation keeps shared native occupancy until its actual promise ends', async () => {
  const pending = deferred(), entered = deferred(); let reads = 0;
  const h = fixture({ manager: { contentConfirm: async () => { entered.resolve(); return pending.promise; } },
    content: () => { reads++; throw Error('must_not_read'); } }), scope = await grant(), session = await h.manager.prepare(scope);
  await session.navigate({ mode: 'navigate', url }); const running = session.readPublicContent(); await entered.promise;
  scope.revoke(); assert.equal((await running).ok, false); await session.close();
  assert(h.manager.diagnostics().nativePending > 0); assert.equal(h.manager.diagnostics().activeSlots, 1);
  assert.equal(await h.manager.prepare(await grant({ requestId: token(5) })), null);
  pending.resolve(true); await turn(); await turn(); assert.equal(reads, 0);
});
test('invalid native content fails closed before creating any host proof', async () => {
  const h = fixture({ manager: { contentConfirm: async () => true }, content: () => ({ ok: true, rawDOM: 'secret' }) });
  const session = await h.manager.prepare(await grant()); await session.navigate({ mode: 'navigate', url });
  const result = await session.readPublicContent(); assert.equal(result.ok, false); assert.equal(result.evidence, undefined); await session.close();
});
test('informational wait invalidates and releases old native link handles without navigating or injecting input', async () => {
  const f = fixture(), scope = await grant(), session = await f.manager.prepare(scope);
  assert((await session.navigate({ mode: 'navigate', url })).ok);
  const observed = await session.observe(); assert(observed.ok);
  const invalidated = await session.invalidateReferences(); assert(invalidated.ok);
  assert.equal(invalidated.generation, observed.generation); assert(f.handles.every(handle => handle.disposed));
  assert.equal((await session.follow({ snapshotRef: observed.snapshotRef, ref: 1 })).ok, false);
  assert.equal(f.requests.length, 1); await session.close(); scope.revoke();
});
function fixture(options = {}) {
  const calls = [], page = new EventEmitter(), context = new EventEmitter(), browser = new EventEmitter();
  const handles = [], documents = [], requests = [], buffers = [];
  let location = 'about:blank', documentGeneration = 0, frame = { url: () => location }, closed = false, sensitive = false;
  let descriptors = [{ kind: 'link', label: '帮助中心', href: 'https://example.com/help', visible: true, disabled: false, sensitive: false }];
  if (options.draft) descriptors = [{ tag: 'input', type: 'text', label: '标题', identity: '["fixture"]',
    sensitive: false, visible: true, enabled: true, editable: true }];
  page.url = () => location; page.mainFrame = () => frame; page.frames = () => [frame]; page.isClosed = () => closed;
  page.close = async () => { calls.push('page-close'); closed = true; page.emit('close'); };
  page.evaluate = async fn => { assert([hasSensitiveDocument, hasSensitiveDraftDocument].includes(fn)); return sensitive; };
  page.evaluateHandle = async fn => {
    assert.equal(fn, currentDocument); const gen = documentGeneration;
    const handle = { disposed: false, evaluate: async (operation, argument) => {
      if (operation === readVisibleBingResults) return options.results ? options.results(argument) : {
        ok: true, query: argument, title: '公开搜索', results: [{ rank: 1, title: '文档', url: 'https://example.com/help', snippet: '公开摘要' }],
        coverage: 'visible-bing-organic-results', truncated: false };
      if (operation === readVisiblePublicBlocks) return options.content ? options.content() : {
        ok: true, title: '公开帮助', blocks: [{ kind: 'p', text: '这是公开帮助内容。' }], coverage: 'visible-main-blocks', truncated: false };
      assert.equal(operation, isCurrentDocument); return !handle.disposed && gen === documentGeneration && !closed;
    }, dispose: async () => { handle.disposed = true; calls.push('document-dispose'); } }; documents.push(handle); return handle;
  };
  page.locator = selector => {
    assert.equal(selector, options.draft ? 'input,textarea' : 'a[href],input[type=search],input[role=searchbox]');
    return { count: async () => descriptors.length, nth: index => ({ elementHandle: async () => {
      const descriptor = descriptors[index], gen = documentGeneration; let value = 'synthetic-existing-value';
      const handle = { disposed: false, evaluate: async (operation, argument) => {
        if (operation === draftValueMatches) return !handle.disposed && gen === documentGeneration && value === argument && options.valueMismatch !== true;
        assert.equal(operation, options.draft ? describeDraftField : describeElement);
        return { ...descriptor, visible: descriptor.visible && gen === documentGeneration && !handle.disposed }; },
      fill: async (text, config) => { calls.push(['fill', config]); if (options.onFill) await options.onFill(); value = text; },
      dispose: async () => { handle.disposed = true; calls.push('element-dispose'); } }; handles.push(handle); return handle;
    } }) };
  };
  const request = (target, patch = {}) => ({ url: () => target, resourceType: () => 'document', method: () => 'GET',
    postData: () => null, redirectedFrom: () => null, isNavigationRequest: () => true, frame: () => frame, ...patch });
  function route(target, patch = {}) {
    return { request: () => request(target, patch), abort: async () => calls.push('route-abort'), fulfill: async payload => {
      calls.push(['fulfill', payload]); buffers.push(payload.body); location = target; documentGeneration++;
      page.emit('framenavigated', frame);
    } };
  }
  page.goto = async (target, config) => { calls.push(['goto', target, config]); await context.guard(route(target)); };
  context.route = async (_pattern, callback) => { context.guard = callback; };
  context.routeWebSocket = async (_pattern, callback) => { context.socketGuard = callback; };
  context.newPage = async () => { context.emit('page', page); return page; };
  context.close = async () => { closed = true; calls.push('context-close'); };
  browser.newContext = async config => { calls.push(['context-options', config]); return context; };
  browser.close = async () => { calls.push('browser-close'); browser.emit('disconnected'); };
  const driver = { launch: async config => { calls.push(['launch-options', config]); return browser; } };
  const dependencies = { resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    resolveHost: async () => [{ address: '1.1.1.1', family: 4 }], openResponse: async input => {
      requests.push(input); const bytes = Buffer.from('<html>公开资料</html>');
      return { statusCode: 200, responseHeaders: { 'content-type': ['text/html'], 'content-length': [String(bytes.length)] },
        body: { async *[Symbol.asyncIterator]() { yield bytes; } }, complete: () => true, close: () => calls.push('http-close') };
    }, ...options.dependencies };
  const manager = createSemanticNavigationBrowser({ driver, current: () => true, transportDependencies: dependencies, ...options.manager });
  return { manager, driver, page, frame: () => frame, context, browser, calls, requests, buffers, handles, documents, route, request,
    replaceDocument: () => { documentGeneration++; }, setSensitive: () => { sensitive = true; },
    descriptors: () => descriptors, setDescriptors: value => { descriptors = value; },
    changeFrame: () => { frame = { url: () => location }; },
    manualNavigate: target => { location = target; page.emit('framenavigated', frame); } };
}
async function draftFixture(options = {}) {
  const h = fixture({ ...options, draft: true }), network = await grant();
  const scope = await createWebFormDraftAuthorizer({ current: () => true, confirm: async () => true }).authorize(network);
  const session = await h.manager.prepare(network, { draftScope: scope }); assert(session);
  assert.equal((await session.navigate({ mode: 'navigate', url })).ok, true);
  return { ...h, network, scope, session };
}

test('readonly manager retires an SDK newPage orphan only after verified browser close, never on context event alone', async () => {
  const h = fixture(); let closeBrowser, latePage;
  const closing = new Promise(resolve => { closeBrowser = resolve; });
  const creating = new Promise(resolve => { latePage = resolve; });
  h.context.newPage = () => { queueMicrotask(() => h.context.emit('close')); return creating; };
  h.browser.close = async () => { h.calls.push('browser-close'); await closing; h.browser.emit('disconnected'); };
  const pending = h.manager.prepare(await grant());
  while (!h.calls.includes('browser-close')) await turn();
  assert.equal(h.manager.diagnostics().activeSlots, 1);
  assert(h.manager.diagnostics().nativePending >= 1);
  closeBrowser(); assert.equal(await pending, null);
  assert.equal(h.manager.diagnostics().activeSlots, 0); assert.equal(h.manager.diagnostics().nativePending, 0);
  assert.equal(h.requests.length, 0); assert.equal(h.calls.filter(row => row === 'browser-close').length, 1);
  latePage(h.page); await turn(); assert.equal(h.requests.length, 0); assert.equal((await h.manager.dispose()).ok, true);
});

test('ordinary read-only sessions do not expose editing; fake or copied draft scopes cannot allocate a browser', async () => {
  const h = fixture(), network = await grant(), scope = await createWebFormDraftAuthorizer({ current: () => true,
    confirm: async () => true }).authorize(network);
  for (const draftScope of [{}, network, { ...scope }, true]) assert.equal(await h.manager.prepare(network, { draftScope }), null);
  assert.equal(h.calls.length, 0);
  const session = await h.manager.prepare(network); assert(session); assert.equal(session.fillDraft, undefined);
  assert.equal(session.observeDraft, undefined); await session.close(); scope.revoke();
});

test('actual navigation manager fills an exactly bound local draft and verifies without returning field values', async () => {
  const h = await draftFixture(), observed = await h.session.observeDraft(); assert.equal(observed.ok, true);
  const result = await h.session.fillDraft({ snapshotRef: observed.snapshotRef, ref: 1, text: 'local-only draft' });
  assert.equal(result.ok, true); assert.equal(result.status, 'draft_filled'); assert.equal(result.submitted, false);
  assert.equal(result.networkWrites, false); assert.equal(result.goalVerified, false); assert.equal(result.textUnits, 16);
  assert.doesNotMatch(JSON.stringify(result), /local-only draft|synthetic-existing-value/);
  assert.equal(h.calls.filter(row => row[0] === 'fill').length, 1); assert.equal(h.requests.length, 1);
  const config = h.calls.find(row => row[0] === 'context-options')[1];
  assert.equal(config.javaScriptEnabled, false); assert.equal(config.offline, true); assert.equal(config.serviceWorkers, 'block');
  const replay = await h.session.fillDraft({ snapshotRef: observed.snapshotRef, ref: 1, text: 'replay' });
  assert.equal(replay.ok, false); assert.equal(h.calls.filter(row => row[0] === 'fill').length, 1); await h.session.close();
});

test('a question invalidates draft snapshots and disposes old field handles before continuation', async () => {
  const h = await draftFixture(), observed = await h.session.observeDraft();
  assert.equal((await h.session.invalidateReferences()).ok, true);
  const result = await h.session.fillDraft({ snapshotRef: observed.snapshotRef, ref: 1, text: 'must-not-write' });
  assert.equal(result.ok, false); assert.equal(h.calls.filter(row => row[0] === 'fill').length, 0);
  await h.session.close();
});

test('draft requests stay blocked for GET, POST and subresources; completed filling never grants site sync', async () => {
  const h = await draftFixture(), observed = await h.session.observeDraft();
  assert.equal((await h.session.fillDraft({ snapshotRef: observed.snapshotRef, ref: 1, text: 'draft' })).ok, true);
  for (const method of ['GET', 'POST']) await h.context.guard(h.route('https://example.com/autosave', {
    resourceType: () => 'fetch', isNavigationRequest: () => false, method: () => method, postData: () => method === 'POST' ? 'fixture' : null }));
  assert.equal(h.calls.filter(row => row === 'route-abort').length, 2); assert.equal(h.requests.length, 1);
  assert.equal((await h.session.navigate({ mode: 'navigate', url: 'https://example.com/help' })).ok, false);
  assert.equal(h.requests.length, 1); await h.session.close();
});

test('draft refuses changed document, ambiguity, hidden/read-only/password fields before fill', async () => {
  for (const mode of ['document', 'ambiguous', 'hidden', 'readonly', 'secret']) {
    const h = await draftFixture();
    if (mode === 'ambiguous') h.setDescriptors([h.descriptors()[0], { ...h.descriptors()[0] }]);
    const observed = await h.session.observeDraft();
    if (mode === 'ambiguous') {
      assert.equal(observed.ok, false); assert.equal(observed.code, 'draft_fields_ambiguous');
      assert.equal(h.calls.filter(row => row[0] === 'fill').length, 0); await h.session.close(); continue;
    }
    assert.equal(observed.ok, true);
    if (mode === 'document') h.replaceDocument();
    if (mode === 'hidden') h.descriptors()[0].visible = false;
    if (mode === 'readonly') h.descriptors()[0].editable = false;
    if (mode === 'secret') h.descriptors()[0].sensitive = true;
    const result = await h.session.fillDraft({ snapshotRef: observed.snapshotRef, ref: 1, text: 'draft' });
    assert.equal(result.ok, false, mode); assert.equal(h.calls.filter(row => row[0] === 'fill').length, 0, mode);
    await h.session.close(); assert.equal(h.scope.live(), false);
  }
});

test('possibly issued draft input with mismatch or provider failure stops as uncertain and is not retried', async () => {
  for (const mode of ['mismatch', 'throw']) {
    const h = await draftFixture({ valueMismatch: mode === 'mismatch', onFill: mode === 'throw' ? async () => { throw Error('private input'); } : null });
    const observed = await h.session.observeDraft();
    const result = await h.session.fillDraft({ snapshotRef: observed.snapshotRef, ref: 1, text: 'draft' });
    assert.equal(result.ok, false); assert.equal(result.uncertain, true); assert.equal(result.code, 'draft_input_uncertain');
    assert.equal(h.calls.filter(row => row[0] === 'fill').length, 1); assert.doesNotMatch(JSON.stringify(result), /private input/);
    await h.session.close();
  }
});

test('no ordinary writable fields stop before spending model rounds, and draft handles are counted then released', async () => {
  for (const mode of ['empty', 'readonly']) {
    const h = await draftFixture();
    if (mode === 'empty') h.setDescriptors([]); else h.descriptors()[0].editable = false;
    const observed = await h.session.observeDraft();
    assert.equal(observed.code, 'draft_no_writable_fields'); assert.equal(h.session.live(), false);
    await h.session.close(); assert.equal(h.manager.diagnostics().retainedHandles, 0);
  }
  const h = await draftFixture(); assert.equal((await h.session.observeDraft()).ok, true);
  assert.equal(h.manager.diagnostics().retainedHandles, 1); await h.session.close();
  assert.equal(h.manager.diagnostics().retainedHandles, 0);
});

test('known browser exit beyond the response fence remains occupied and may recover only on real close settlement', async () => {
  let fence; const pending = deferred(), entered = deferred();
  const h = fixture({ manager: { setTimer: (fn, ms) => { if (ms === 2000) fence = fn; return { unref() {} }; }, clearTimer: () => {} } });
  const originalClose = h.browser.close;
  h.browser.close = async () => { entered.resolve(); await pending.promise; await originalClose(); };
  const session = await h.manager.prepare(await grant()); await session.navigate({ mode: 'navigate', url });
  let idleSettled = false; const idle = h.manager.whenIdle().then(value => { idleSettled = true; return value; });
  const closing = session.close(); await entered.promise; fence();
  assert.deepEqual(await closing, { ok: false, pending: true });
  assert.equal(idleSettled, false);
  assert.equal(session.live(), false); assert.equal(h.manager.diagnostics().cleanupPending, true);
  assert.equal(h.manager.diagnostics().cleanupStage, 'browser'); assert.equal(h.manager.diagnostics().activeSlots, 1);
  assert.equal(await h.manager.prepare(await grant()), null);
  pending.resolve(); await turn(); await turn();
  assert.deepEqual(await idle, { ok: true });
  assert.equal(h.manager.diagnostics().cleanupPending, false); assert.equal(h.manager.diagnostics().reason, 'ready');
  assert.equal(h.manager.diagnostics().activeSlots, 0);
});

test('late browser close rejection after the response fence is still terminal, not recovered as a mere slow exit', async () => {
  let fence; const pending = deferred(), entered = deferred();
  const h = fixture({ manager: { setTimer: (fn, ms) => { if (ms === 2000) fence = fn; return { unref() {} }; }, clearTimer: () => {} } });
  h.browser.close = async () => { entered.resolve(); await pending.promise; throw Error('synthetic-close-failure'); };
  const session = await h.manager.prepare(await grant()); const idle = h.manager.whenIdle();
  const closing = session.close(); await entered.promise; fence();
  assert.equal((await closing).pending, true); pending.resolve(); await turn(); await turn();
  assert.deepEqual(await idle, { ok: false });
  assert.equal(h.manager.diagnostics().reason, 'cleanup_failed'); assert.equal(await h.manager.prepare(await grant()), null);
});

test('draft grant cancellation interrupts a pending fill and retains the busy gate until late work settles', async () => {
  const entered = deferred(), pending = deferred();
  const h = await draftFixture({ onFill: async () => { entered.resolve(); await pending.promise; } });
  const observed = await h.session.observeDraft();
  const running = h.session.fillDraft({ snapshotRef: observed.snapshotRef, ref: 1, text: 'draft' });
  await entered.promise; h.scope.revoke();
  const result = await running; assert.equal(result.ok, false); assert.equal(result.uncertain, true);
  assert(h.manager.diagnostics().nativePending > 0); assert.equal(await h.manager.prepare(await grant({ requestId: token(88) })), null);
  pending.resolve(); await h.session.close(); assert.equal(h.calls.filter(row => row[0] === 'fill').length, 1);
});

test('background navigation is bound to consent and keeps the offline static context', async () => {
  const h = fixture();
  const scope = await createWebRequestAuthorizer({ browserVisibility: 'background', current: () => true,
    confirm: async p => { assert.equal(p.visibleBrowser, false); return true; } }).authorize(envelope());
  const session = await h.manager.prepare(scope); assert(session);
  assert.equal(h.calls.find(row => row[0] === 'launch-options')[1].headless, true);
  const context = h.calls.find(row => row[0] === 'context-options')[1];
  assert.equal(context.offline, true); assert.equal(context.javaScriptEnabled, false);
  assert.equal(context.acceptDownloads, false); assert.deepEqual(context.permissions, []);
  assert((await session.navigate({ mode: 'navigate', url })).ok);
  await session.close(); assert.equal(h.manager.diagnostics().activeSlots, 0);
  assert(h.calls.indexOf('document-dispose') < h.calls.indexOf('context-close'));
  assert(h.calls.indexOf('context-close') < h.calls.indexOf('browser-close'));
});
test('context close failure still closes browser and prevents a fresh task', async () => {
  const h = fixture(), session = await h.manager.prepare(await grant());
  h.context.close = async () => { h.calls.push('context-failed'); throw Error('synthetic close failure'); };
  assert.equal((await session.close()).ok, false);
  assert.equal(h.calls.filter(row => row === 'browser-close').length, 1);
  assert.equal(h.manager.diagnostics().reason, 'cleanup_failed');
  assert.equal(await h.manager.prepare(await grant({ requestId: token(987) })), null);
});

for (const code of ['bing_no_results', 'bing_structure_mismatch', 'bing_read_limit']) test('Bing typed stop retires document without source fetch: ' + code, async () => {
  const h = fixture({ manager: { searchConfirm: async () => true }, results: () => ({ ok: false, code }) });
  const scope = await grant({ url: BASE, search: { path: '/search', query: '公开资料' } }), session = await h.manager.prepare(scope);
  assert((await session.navigate({ mode: 'search' })).ok); const result = await session.readSearchResults();
  assert.equal(result.ok, false); assert.equal(result.code, code); assert.equal(session.live(), false);
  assert.equal(h.requests.length, 1); assert.equal(result.evidence, undefined); await session.close();
});

test('actual transport DNS refusal survives navigation teardown without exposing address or fetching', async () => {
  const h = fixture({ dependencies: { resolveHost: async () => [{ address: '198.18.0.1', family: 4 }] } });
  const session = await h.manager.prepare(await grant());
  const result = await session.navigate({ mode: 'navigate', url });
  assert.deepEqual(result, { ok: false, code: 'navigation_uncertain', networkCode: 'dns_denied', goalVerified: false });
  assert.equal(h.requests.length, 0); assert.equal(session.live(), false);
  assert((await session.close()).ok); assert.equal(h.manager.diagnostics().activeSlots, 0);
  assert.doesNotMatch(JSON.stringify(result), /198\.18/);
});
test('R3r TLS diagnosis survives actual transport/navigation cleanup privately, not as model-owned fields', async () => {
  const h = fixture({ dependencies: { openResponse: async () => { throw tlsFailure('tls_error', 'connection_reset'); } } });
  const session = await h.manager.prepare(await grant()), result = await session.navigate({ mode: 'navigate', url });
  assert.deepEqual(result, { ok: false, code: 'navigation_uncertain', networkCode: 'tls_error', goalVerified: false });
  assert.equal(readTlsFailure(result), 'connection_reset'); assert.equal(readTlsFailure({ ...result }), null);
  assert.equal(result.tlsReason, undefined); assert.equal((await session.close()).ok, true);
});
test('Bing local native reader uses exact approved q and returns proof only, without fetching result links', async () => {
  const proposals = [], h = fixture({ manager: { searchConfirm: async value => { proposals.push(value); return true; } } });
  const scope = await grant({ url: BASE, search: { path: '/search', query: '公开资料' } }), session = await h.manager.prepare(scope);
  assert((await session.navigate({ mode: 'search' })).ok); const result = await session.readSearchResults(); assert(result.ok);
  assert.equal(proposals[0].query, '公开资料'); assert.equal(proposals[0].modelUpload, false); assert.equal(proposals[0].externalNavigation, false);
  const content = takeBingResultsEvidence(result.evidence, { scope, binding: result.binding }); assert(content);
  assert.equal(content.results[0].snippet, '公开摘要'); assert.equal(content.goalVerified, false);
  assert.equal(h.requests.length, 1); assert.equal(h.requests[0].url, searchURL(BASE, { path: '/search', query: '公开资料' }));
  assert.equal((await session.readSearchResults()).ok, false); assert.equal(proposals.length, 1); await session.close();
});
test('Bing read rejects missing/denied native confirmation, wrong page or invalid output before retaining proof', async () => {
  for (const phase of ['missing', 'denied', 'wrong-page', 'invalid-output']) {
    let reads = 0; const h = fixture({ manager: { searchConfirm: phase === 'missing' ? null : async () => phase !== 'denied' },
      results: () => { reads++; return { ok: true, rawDOM: 'private' }; } });
    const scope = await grant({ url: BASE, search: { path: '/search', query: '公开资料' } }), session = await h.manager.prepare(scope);
    await session.navigate(phase === 'wrong-page' ? { mode: 'navigate', url: BASE } : { mode: 'search' });
    const result = await session.readSearchResults(); assert.equal(result.ok, false); assert.equal(result.evidence, undefined);
    assert.equal(reads, phase === 'invalid-output' ? 1 : 0); await session.close();
  }
});
test('Bing document changes during confirmation or native extraction stop before minting source proof', async () => {
  for (const phase of ['confirm', 'read']) {
    let h; h = fixture({ manager: { searchConfirm: async () => { if (phase === 'confirm') h.replaceDocument(); return true; } },
      results: value => { h.replaceDocument(); return { ok: true, query: value, title: '搜索', coverage: 'visible-bing-organic-results', truncated: false,
        results: [{ rank: 1, title: '标题', url: 'https://example.com/help', snippet: '摘要' }] }; } });
    const session = await h.manager.prepare(await grant({ url: BASE, search: { path: '/search', query: '公开资料' } }));
    await session.navigate({ mode: 'search' }); assert.equal((await session.readSearchResults()).ok, false); assert.equal(session.live(), false); await session.close();
  }
});
test('Bing source proof is synchronously retired on close, navigation or reference invalidation', async () => {
  for (const phase of ['close', 'navigate', 'invalidate']) {
    const h = fixture({ manager: { searchConfirm: async () => true } }), scope = await grant({ url: BASE, search: { path: '/search', query: '公开资料' } });
    const session = await h.manager.prepare(scope); await session.navigate({ mode: 'search' }); const result = await session.readSearchResults(); assert(result.ok);
    if (phase === 'close') { const closing = session.close(); assert.equal(takeBingResultsEvidence(result.evidence, { scope, binding: result.binding }), null); await closing; }
    else {
      if (phase === 'navigate') await session.navigate({ mode: 'navigate', url: BASE }); else await session.invalidateReferences();
      assert.equal(takeBingResultsEvidence(result.evidence, { scope, binding: result.binding }), null); await session.close();
    }
  }
});
test('cancel-resistant Bing read confirmation keeps shared native occupancy and never reads after scope revocation', async () => {
  const pending = deferred(), entered = deferred(); let reads = 0;
  const h = fixture({ manager: { searchConfirm: () => { entered.resolve(); return pending.promise; } }, results: () => { reads++; throw Error('unexpected'); } });
  const scope = await grant({ url: BASE, search: { path: '/search', query: '公开资料' } }), session = await h.manager.prepare(scope);
  await session.navigate({ mode: 'search' }); const running = session.readSearchResults(); await entered.promise; scope.revoke();
  assert.equal((await running).ok, false); await session.close(); assert(h.manager.diagnostics().nativePending > 0);
  assert.equal(await h.manager.prepare(await grant({ requestId: token(8) })), null); pending.resolve(true); await turn(); await turn(); assert.equal(reads, 0);
});
test('Bing and ordinary local content reads share original per-task read and aggregate budgets', async () => {
  const h = fixture({ manager: { searchConfirm: async () => true, contentConfirm: async () => true } });
  const scope = await grant({ url: BASE, search: { path: '/search', query: '公开资料' } }), session = await h.manager.prepare(scope);
  await session.navigate({ mode: 'navigate', url: BASE }); assert((await session.readPublicContent()).ok);
  await session.navigate({ mode: 'search' }); assert((await session.readSearchResults()).ok);
  await session.navigate({ mode: 'navigate', url: BASE }); assert.equal((await session.readPublicContent()).ok, false); await session.close();
});
test('R3b2 separate headed private browser remains offline and exposes only narrow host session API', async () => {
  const h = fixture(), session = await h.manager.prepare(await grant()); assert.ok(session);
  const launch = h.calls.find(row => row[0] === 'launch-options')[1], config = h.calls.find(row => row[0] === 'context-options')[1];
  assert.equal(launch.headless, false); assert.equal(launch.chromiumSandbox, true); assert.equal(launch.channel, undefined);
  assert.equal(config.offline, true); assert.equal(config.javaScriptEnabled, false); assert.equal(config.serviceWorkers, 'block');
  assert.equal(config.acceptDownloads, false); assert.equal(config.ignoreHTTPSErrors, false); assert.deepEqual(config.permissions, []);
  assert.deepEqual(Object.keys(session).sort(), ['close', 'follow', 'invalidateReferences', 'kind', 'live', 'navigate', 'observe', 'readPublicContent', 'readSearchResults']);
  assert.equal((await session.close()).ok, true); assert.equal(h.manager.diagnostics().activeSlots, 0);
});
test('R3b2 scope-bound request fulfills exact main frame with sanitized verified bytes and zeroes them afterward', async () => {
  const h = fixture(), session = await h.manager.prepare(await grant()), result = await session.navigate({ mode: 'navigate', url });
  assert.equal(result.outcome, 'document_loaded'); assert.equal(result.goalVerified, false); assert.equal(result.generation, 1);
  assert.equal(h.requests.length, 1); assert.equal(h.requests[0].url, url);
  const payload = h.calls.find(row => row[0] === 'fulfill')[1]; assert.equal(payload.status, 200);
  assert.match(payload.headers['Content-Security-Policy'], /form-action 'none'/); assert.equal(payload.headers['Set-Cookie'], undefined);
  assert.equal(payload.body.every(byte => byte === 0), true); await session.close();
});
test('R3b2 document identity and scan leases enable href navigation without element click or form activation', async () => {
  const h = fixture(), session = await h.manager.prepare(await grant()); await session.navigate({ mode: 'navigate', url });
  const scan = await session.observe(); assert.equal(scan.elements.length, 1); assert.equal(scan.elements[0].name, '帮助中心');
  const result = await session.follow({ snapshotRef: scan.snapshotRef, ref: 1 }); assert.equal(result.ok, true);
  assert.equal(result.generation, 2); assert.equal(h.requests[1].url, 'https://example.com/help');
  assert.equal(h.handles.every(handle => handle.disposed), true); assert.equal(h.documents[0].disposed, true);
  await session.close(); assert.equal(h.documents.every(handle => handle.disposed), true);
});
test('R3b2 scoped search URL works without loosening legacy query references or authorizing arbitrary query', async () => {
  const search = { path: '/search', query: '公开资料' }, scope = await grant({ search }), target = searchURL(url, search);
  const binding = { pageId: token(10), documentId: token(11), generation: 1, url: target };
  assert.equal(bindingKey(binding), null); assert.ok(bindingKey(binding, scope));
  assert.equal(bindingKey({ ...binding, url: target + '&token=secret' }, scope), null);
  const h = fixture(), session = await h.manager.prepare(scope), result = await session.navigate({ mode: 'search' });
  assert.equal(result.ok, true); assert.equal(h.requests[0].url, target); assert.equal((await session.observe()).ok, true);
  assert.equal(allowsWebDocumentURL({ ...scope }, target), false); await session.close();
});
test('R3b2 caller cannot mutate navigation route during async document disposal', async () => {
  const h = fixture(), session = await h.manager.prepare(await grant()); await session.navigate({ mode: 'navigate', url });
  const pending = deferred(), entered = deferred(); h.documents[0].dispose = async () => { entered.resolve(); await pending.promise; };
  const raw = { mode: 'navigate', url: 'https://example.com/help' }, running = session.navigate(raw);
  await entered.promise; raw.mode = 'search'; raw.url = 'https://elsewhere.com/'; pending.resolve();
  assert.equal((await running).ok, true); assert.equal(h.requests[1].url, 'https://example.com/help'); await session.close();
});
test('R3b2 DOMContentLoaded before fulfill ACK waits for the owned route, not a timing-dependent success', async () => {
  const h = fixture(), pending = deferred(), entered = deferred(); let routeRun;
  h.page.goto = async target => {
    const route = h.route(target), original = route.fulfill;
    route.fulfill = async payload => { await original(payload); entered.resolve(); await pending.promise; };
    routeRun = h.context.guard(route); await entered.promise;
  };
  const session = await h.manager.prepare(await grant()); let finished = false;
  const run = session.navigate({ mode: 'navigate', url }).then(value => { finished = true; return value; });
  await entered.promise; await turn(); assert.equal(finished, false); pending.resolve();
  assert.equal((await run).ok, true); await routeRun; await session.close();
});
test('R3b2 replacement scans/close release all remote element and document handles, no histories', async () => {
  const h = fixture(), session = await h.manager.prepare(await grant()); await session.navigate({ mode: 'navigate', url });
  for (let i = 0; i < 20; i++) assert.equal((await session.observe()).ok, true);
  assert.equal(h.handles.filter(handle => !handle.disposed).length, 1); assert.equal(h.manager.diagnostics().retainedHandles, 1);
  await session.close(); assert.equal(h.handles.every(handle => handle.disposed), true); assert.equal(h.manager.diagnostics().retainedHandles, 0);
});
test('R3b2 stale/replayed/ambiguous/hidden refs cannot navigate or retry', async () => {
  for (const mode of ['stale', 'ambiguous', 'hidden', 'fields', 'replay']) {
    const h = fixture(), session = await h.manager.prepare(await grant()); await session.navigate({ mode: 'navigate', url });
    if (mode === 'ambiguous') h.setDescriptors([h.descriptors()[0], { ...h.descriptors()[0] }]);
    const scan = await session.observe(), raw = { snapshotRef: scan.snapshotRef, ref: 1 };
    if (mode === 'stale') await session.observe();
    if (mode === 'hidden') h.descriptors()[0].visible = false;
    if (mode === 'fields') raw.approved = true;
    if (mode === 'replay') assert.equal((await session.follow(raw)).ok, true);
    assert.equal((await session.follow(raw)).ok, false); assert.equal(session.live(), false); await session.close();
    assert.equal(h.requests.length, mode === 'replay' ? 2 : 1);
  }
});
test('R3b2 silent document replacement or native frame identity change is caught without URL change', async () => {
  for (const mode of ['document', 'frame']) {
    const h = fixture(), session = await h.manager.prepare(await grant()); await session.navigate({ mode: 'navigate', url });
    if (mode === 'document') h.replaceDocument(); else h.changeFrame();
    assert.equal((await session.observe()).ok, false); assert.equal(session.live(), false); await session.close();
  }
});
test('R3b2 secret/iframe pages never provide elements, source/body or input field values', async () => {
  for (const mode of ['secret', 'iframe']) {
    const h = fixture(), session = await h.manager.prepare(await grant()); await session.navigate({ mode: 'navigate', url });
    if (mode === 'secret') h.setSensitive(); else h.page.frames = () => [h.frame(), {}];
    const scan = await session.observe(); assert.equal(scan.ok, false); assert.equal(scan.elements, undefined); await session.close();
  }
});
test('R3b2 route mismatch/POST/redirect/subframe/double main request aborts without extra HTTP', async () => {
  for (const mode of ['url', 'post', 'body', 'redirect', 'frame', 'duplicate']) {
    const h = fixture(); h.page.goto = async target => {
      const patch = mode === 'post' ? { method: () => 'POST' } : mode === 'body' ? { postData: () => 'secret' }
        : mode === 'redirect' ? { redirectedFrom: () => ({}) } : mode === 'frame' ? { frame: () => ({}) } : {};
      await h.context.guard(h.route(mode === 'url' ? 'https://elsewhere.com/' : target, patch));
      if (mode === 'duplicate') await h.context.guard(h.route(target));
    };
    const session = await h.manager.prepare(await grant()); assert.equal((await session.navigate({ mode: 'navigate', url })).ok, false);
    await session.close(); assert.equal(h.requests.length, mode === 'duplicate' ? 1 : 0);
  }
});
test('R3b2 non-document resource is blocked without allowing browser networking or consuming a new HTTP request', async () => {
  const h = fixture(), session = await h.manager.prepare(await grant()); await session.navigate({ mode: 'navigate', url });
  for (const resource of ['script', 'stylesheet', 'image', 'font'])
    await h.context.guard(h.route(url + 'resource', { resourceType: () => resource, isNavigationRequest: () => false }));
  assert.ok(h.calls.includes('route-abort')); assert.equal(h.requests.length, 1); assert.equal(session.live(), true); await session.close();
});
test('R3b2 popup/worker/download/dialog/frame/manual navigation/crash stops own session only', async () => {
  for (const event of ['popup', 'worker', 'download', 'dialog', 'frameattached', 'manual', 'crash', 'serviceworker']) {
    const h = fixture(), session = await h.manager.prepare(await grant()); let effects = 0;
    if (event === 'popup') h.context.emit('page', { close: async () => { effects++; } });
    else if (event === 'download') h.page.emit(event, { cancel: async () => { effects++; } });
    else if (event === 'dialog') h.page.emit(event, { dismiss: async () => { effects++; } });
    else if (event === 'manual') h.manualNavigate('https://example.com/other');
    else if (event === 'serviceworker') h.context.emit(event); else h.page.emit(event);
    assert.equal(session.live(), false); await session.close();
    if (['popup', 'download', 'dialog'].includes(event)) assert.equal(effects, 1);
  }
});
test('R3b2 concurrent navigation cancels original instead of queuing or resetting budget', async () => {
  const pending = deferred(), entered = deferred(), h = fixture({ dependencies: { resolveHost: async () => { entered.resolve(); return pending.promise; } } });
  const session = await h.manager.prepare(await grant()), running = session.navigate({ mode: 'navigate', url }); await entered.promise;
  assert.equal((await session.navigate({ mode: 'navigate', url })).ok, false); assert.equal((await running).ok, false);
  await session.close(); pending.resolve([{ address: '1.1.1.1', family: 4 }]); await turn(); assert.equal(h.requests.length, 0);
});
test('R3b2 late DNS/native network retains shared manager occupancy and cannot spawn next scope', async () => {
  const pending = deferred(), entered = deferred(), h = fixture({ dependencies: { resolveHost: async () => { entered.resolve(); return pending.promise; } } });
  const scope = await grant(), session = await h.manager.prepare(scope), running = session.navigate({ mode: 'navigate', url });
  await entered.promise; scope.revoke(); assert.equal((await running).ok, false); await session.close();
  assert.equal(h.manager.diagnostics().reason, 'cleanup_failed'); assert.equal(h.manager.diagnostics().activeSlots, 1);
  assert.ok(h.manager.diagnostics().nativePending > 0); assert.equal(await h.manager.prepare(await grant()), null);
  pending.resolve([{ address: '1.1.1.1', family: 4 }]); await turn(); await turn();
  assert.equal(h.manager.diagnostics().nativePending, 0); assert.equal(h.manager.diagnostics().activeSlots, 0);
  assert.equal(h.manager.diagnostics().reason, 'cleanup_failed');
});
test('R3b2 cancellation while fulfill is pending retains bytes until native ACK then wipes once, no retry', async () => {
  const h = fixture(), pending = deferred(), entered = deferred();
  h.page.goto = async target => { const route = h.route(target), original = route.fulfill;
    route.fulfill = async payload => { await original(payload); entered.resolve(); await pending.promise; };
    await h.context.guard(route); };
  const scope = await grant(), session = await h.manager.prepare(scope), running = session.navigate({ mode: 'navigate', url });
  await entered.promise; scope.revoke(); assert.equal((await running).ok, false); await session.close();
  assert.equal(h.buffers[0].every(byte => byte === 0), false); assert.equal(h.manager.diagnostics().reason, 'cleanup_failed');
  pending.resolve(); await turn(); await turn(); assert.equal(h.buffers[0].every(byte => byte === 0), true); assert.equal(h.requests.length, 1);
});
test('R3b2 cancelled late browser launch is closed and does not enable replacement manager slot', async () => {
  const h = fixture(), pending = deferred(); h.driver.launch = () => pending.promise;
  const scope = await grant(), preparing = h.manager.prepare(scope); await turn(); scope.revoke();
  assert.equal(await preparing, null); assert.equal(h.manager.diagnostics().activeSlots, 1);
  pending.resolve(h.browser); await turn(); await turn(); assert.ok(h.calls.includes('browser-close'));
  assert.equal(h.manager.diagnostics().reason, 'cleanup_failed');
});
test('R3b2 original request budget still limits repeated navigation and does not reset on new documents', async () => {
  const h = fixture(), session = await h.manager.prepare(await grant({ maxSteps: 1 }));
  assert.equal((await session.navigate({ mode: 'navigate', url })).ok, true);
  assert.equal((await session.navigate({ mode: 'navigate', url })).ok, false); await session.close(); assert.equal(h.requests.length, 1);
});
test('R3b2 browser quota and exit are independent from system browser and preserve offline manager boundary', async () => {
  const h = fixture(), session = await h.manager.prepare(await grant()); await h.manager.dispose();
  assert.equal(session.live(), false); assert.equal(h.manager.diagnostics().reason, 'exiting'); assert.equal(await h.manager.prepare(await grant()), null);
  const raw = envelope(); delete raw.search;
  const offline = await createSemanticBrowserAuthorizer({ current: () => true, confirm: async () => true }).authorize(raw);
  assert.equal(await fixture().manager.prepare(offline), null); offline.revoke();
});
test('R3b2 default missing runtime and forged scope cannot launch, production capability remains unsupported', async () => {
  assert.equal(createSemanticNavigationBrowser().diagnostics().reason, 'runtime_unavailable');
  const h = fixture(); assert.equal(await h.manager.prepare({ live: () => true }), null); assert.equal(h.calls.length, 0);
  const fs = require('node:fs'); assert.doesNotMatch(fs.readFileSync(require.resolve('./main'), 'utf8'), /require\(['"]\.\/computer-web-navigation/);
  assert.equal(require('../package.json').dependencies?.['playwright-core'], undefined);
});
test('R3b2 revoked scope rejects online query bindings/descriptors without changing default strict URL policy', async () => {
  const search = { path: '/search', query: '公开' }, scope = await grant({ search }), target = searchURL(url, search);
  const raw = { kind: 'link', label: '帮助', href: url + 'help', visible: true, disabled: false, sensitive: false };
  assert.ok(semanticDescriptor(raw, target, scope)); assert.equal(semanticDescriptor(raw, target), null);
  scope.revoke(); assert.equal(semanticDescriptor(raw, target, scope), null);
});

test('R3b2 late collected scan after cancellation releases owned handles without creating successor refs', async () => {
  const h = fixture(), pending = deferred(), entered = deferred(), scope = await grant(), session = await h.manager.prepare(scope);
  await session.navigate({ mode: 'navigate', url }); const original = h.page.locator;
  h.page.locator = selector => { const locator = original(selector), nth = locator.nth;
    locator.nth = index => ({ elementHandle: async () => { entered.resolve(); await pending.promise; return nth(index).elementHandle(); } }); return locator; };
  const observing = session.observe(); await entered.promise; scope.revoke(); assert.equal((await observing).ok, false); await session.close();
  assert.equal(h.manager.diagnostics().reason, 'cleanup_failed'); pending.resolve(); await turn(); await turn();
  assert.equal(h.handles.every(handle => handle.disposed), true); assert.equal(h.manager.diagnostics().retainedHandles, 0);
});

test('R3b2 bounded browser creation quota is not reset after normal own-session cleanup', async () => {
  const h = fixture(); let launches = 0;
  h.driver.launch = async () => { launches++; return fixture().browser; };
  for (let i = 0; i < 8; i++) { const session = await h.manager.prepare(await grant()); assert.ok(session); await session.close(); }
  assert.equal(h.manager.diagnostics().reason, 'profile_limit'); assert.equal(await h.manager.prepare(await grant()), null); assert.equal(launches, 8);
});

test('R3b2 consent states isolated visible browser, and a revoked scope notifies late subscribers immediately', async () => {
  let proposal;
  const scope = await createWebRequestAuthorizer({ current: () => true, confirm: async raw => { proposal = raw; return true; } }).authorize(envelope());
  assert.equal(proposal.browser, 'playwright-isolated'); assert.equal(proposal.visibleBrowser, true); assert.equal(proposal.existingBrowserProfile, false);
  scope.revoke(); let notified = 0; const off = scope.onRevoked(() => { notified++; }); off(); assert.equal(notified, 1);
});

test('R3b2 document disposal failure stops current navigation as well as subsequent sessions', async () => {
  const h = fixture(), session = await h.manager.prepare(await grant());
  assert.equal((await session.navigate({ mode: 'navigate', url })).ok, true);
  h.documents[0].dispose = async () => { throw Error('native_dispose_failed'); };
  assert.equal((await session.navigate({ mode: 'navigate', url: url + 'help' })).ok, false);
  assert.equal(h.requests.length, 1); assert.equal(session.live(), false);
  await session.close(); assert.equal(h.manager.diagnostics().reason, 'cleanup_failed');
  assert.equal(await h.manager.prepare(await grant()), null);
});
