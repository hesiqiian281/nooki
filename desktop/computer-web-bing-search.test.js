'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm');
const { bingSearchIntent, bingSearchBinding, bingResultsProposal, readVisibleBingResults, normalizeBingResults,
  createBingResultsEvidence, takeBingResultsEvidence, BASE, ALLOWED_ORIGINS } = require('./computer-web-bing-search');
const { createWebRequestAuthorizer, searchURL, webDocumentTarget } = require('./computer-web-request-scope');
const { resolveComputerIntent } = require('./computer-intent-router');
const token = n => n.toString(16).padStart(48, '0'), query = 'Live2D 文档', search = { path: '/search', query }, url = searchURL(BASE, search);
const raw = patch => ({ ok: true, query, title: '公开搜索', coverage: 'visible-bing-organic-results', truncated: false,
  results: [{ rank: 1, title: '文档', url: 'https://www.live2d.com/', snippet: 'Live2D 的公开资料。' }], ...patch });
const binding = patch => ({ pageId: token(2), documentId: token(3), generation: 1, url, ...patch });
const grant = patch => createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize({ requestId: token(1),
  task: '用Bing搜索 ' + query, url: BASE, search, maxSteps: 10, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000, ...patch });

test('Bing task grammar chooses exact q from human text without changing legacy opens or ordinary app tasks', () => {
  for (const task of ['帮我用Bing搜索 ' + query, '必应搜索 ' + query, '用浏览器搜索 ' + query, '在独立受控浏览器搜索 ' + query, '搜索 ' + query]) {
    assert.deepEqual(resolveComputerIntent(task), { kind: 'browser-semantic', url: BASE, search });
    assert.equal(bingSearchIntent(task).search.query, query);
  }
  assert.equal(resolveComputerIntent('打开 B 站').kind, 'browser-open');
  assert.equal(resolveComputerIntent('帮我在QQ搜索联系人').kind, 'native-app');
  assert.equal(bingSearchIntent('用百度搜索 ' + query), null);
  assert.equal(bingSearchIntent('在独立受控浏览器查看 https://example.com/'), null);
});
test('Bing rejects empty, secret, address, operators, malformed Unicode and long queries before network', () => {
  for (const value of ['', 'a'.repeat(121), 'owner@example.com', 'https://example.com/', 'api_key secret', '密码', '12345678901', '\ud800', 'site:example.com', 'bearer abc', '测试\u202e'])
    assert.equal(bingSearchIntent('Bing搜索 ' + value).code, 'bing_query_denied');
  assert(Object.isFrozen(bingSearchIntent('搜索 ' + query).search));
});
test('Bing local read proposal needs branded exact query scope and actual document identity; no external or upload grant', async () => {
  const scope = await grant(), proposal = bingResultsProposal(scope, binding()); assert(proposal);
  assert.equal(proposal.query, query); assert.equal(proposal.url, url); assert.equal(proposal.modelUpload, false); assert.equal(proposal.externalNavigation, false);
  for (const target of [binding({ url: BASE }), binding({ url: url + '&form=x' }), binding({ pageId: 'fake' }), binding({ generation: 0 }), { ...binding(), query }])
    assert.equal(bingSearchBinding(scope, target), null);
  assert.equal(bingResultsProposal({ ...scope }, binding()), null);
  const other = await grant({ url: 'https://example.com/' }); assert.equal(bingResultsProposal(other, binding()), null); other.revoke(); scope.revoke();
});
test('host result projection rejects tracking URLs, unsafe destinations, duplicate rows, secrets and false coverage', () => {
  for (const target of ['http://example.com/', 'https://www.bing.com/ck/a', 'https://example.com/?q=x', 'https://127.0.0.1/', 'https://owner@example.com/', 'https://private.local/', 'https://example.com/login'])
    assert.equal(normalizeBingResults(raw({ results: [{ ...raw().results[0], url: target }] }), query), null);
  // R3o: a bare-host result URL gains only a WHATWG trailing slash - a lossless equivalence the
  // reader must accept (observed live on cn.bing.com). Any other rewrite is still refused above.
  for (const accepted of ['https://playwright.dev', 'https://playwright.dev/'])
    assert(normalizeBingResults(raw({ results: [{ ...raw().results[0], url: accepted }] }), query));
  for (const patch of [{ query: 'changed' }, { coverage: 'all-search-results' }, { truncated: true }, { rawDOM: 'private' }, { results: [] },
    { title: 'password' }, { results: [{ ...raw().results[0], snippet: '邮箱 owner@example.com' }] },
    { results: [{ ...raw().results[0], rank: 2 }] }, { results: [{ ...raw().results[0], extra: 'html' }] },
    { results: [raw().results[0], { ...raw().results[0], rank: 2 }] }]) assert.equal(normalizeBingResults(raw(patch), query), null);
  const value = normalizeBingResults(raw(), query); assert(value); assert(Object.isFrozen(value.normalized.results[0]));
});

test('R3o one unusable destination is skipped, not the whole result set', () => {
  const first = raw().results[0];
  // A real search page links to installers; policy blocks that path word, but the other rows stand.
  const mixed = normalizeBingResults(raw({ results: [first,
    { ...first, rank: 2, url: 'https://www.runoob.com/playwright/playwright-install.html' }] }), query);
  assert(mixed); assert.equal(mixed.normalized.results.length, 1); assert.equal(mixed.normalized.results[0].url, first.url);
  // If every destination is unusable the set is still refused.
  assert.equal(normalizeBingResults(raw({ results: [{ ...first, url: 'https://example.com/login' }] }), query), null);
  assert.equal(normalizeBingResults(raw({ results: [{ ...first, url: 'https://example.com/x/../y' }] }), query), null);
  // Rank is renumbered after a skip: the host receipt requires rank === index + 1 with no gaps.
  const three = normalizeBingResults(raw({ results: [first,
    { ...first, rank: 2, url: 'https://www.runoob.com/playwright/playwright-install.html' },
    { ...first, rank: 3, url: 'https://playwright.dev/docs/intro' }] }), query);
  assert(three); assert.deepEqual(three.normalized.results.map(row => row.rank), [1, 2]);
  assert.deepEqual(three.normalized.results.map(row => row.url), [first.url, 'https://playwright.dev/docs/intro']);
});
test('host result projection has independent row, character and canonical byte limits, never truncates', () => {
  const rows = n => Array.from({ length: n }, (_, index) => ({ rank: index + 1, title: '文'.repeat(160), snippet: '文'.repeat(300), url: 'https://example.com/help/' + index }));
  assert.equal(normalizeBingResults(raw({ results: rows(11) }), query), null);
  assert.equal(normalizeBingResults(raw({ results: rows(10) }), query), null);
  assert.equal(normalizeBingResults(raw({ results: [{ ...raw().results[0], title: 'a'.repeat(161) }] }), query), null);
  assert.equal(normalizeBingResults(raw({ results: rows(8).map(row => ({ ...row, url: 'https://example.com/' + 'x'.repeat(1900) + row.rank })) }), query), null);
});
test('Bing result evidence is actual-document bound, single consume, short-lived and not search or goal success', async () => {
  const scope = await grant(), captured = Date.now(), evidence = createBingResultsEvidence(scope, binding(), raw(), captured);
  assert(evidence); assert.deepEqual(Object.keys(evidence), ['kind']);
  assert.equal(takeBingResultsEvidence({ ...evidence }, { scope, binding: binding() }), null);
  const result = takeBingResultsEvidence(evidence, { scope, binding: binding() }); assert(result);
  assert.equal(result.results[0].url, raw().results[0].url); assert.equal(result.goalVerified, false); assert.equal(result.modelUpload, false);
  assert.equal(result.externalNavigation, false); assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.equal(takeBingResultsEvidence(evidence, { scope, binding: binding() }), null); scope.revoke();
});
test('Bing proof rejects copies of scope, document/query changes, time rollback, expiry and revocation', async () => {
  for (const phase of ['scope', 'document', 'url', 'rollback', 'expired', 'revoke']) {
    const scope = await grant(), captured = Date.now(), evidence = createBingResultsEvidence(scope, binding(), raw(), captured); assert(evidence);
    if (phase === 'revoke') scope.revoke();
    const target = binding(phase === 'document' ? { documentId: token(4) } : phase === 'url' ? { url: BASE } : {});
    assert.equal(takeBingResultsEvidence(evidence, { scope: phase === 'scope' ? { ...scope } : scope, binding: target,
      now: () => captured + (phase === 'expired' ? 15000 : phase === 'rollback' ? -1 : 0) }), null);
    assert.equal(takeBingResultsEvidence(evidence, { scope, binding: binding() }), null); scope.revoke();
  }
});

function domFixture() {
  const element = (tag, parent = null) => ({ tagName: tag, parentElement: parent, isConnected: true, hidden: false,
    getAttribute: () => null, getBoundingClientRect: () => ({ width: 40, height: 40, left: 0, top: 0, right: 40, bottom: 40 }),
    contains(other) { for (let item = other; item; item = item.parentElement) if (item === this) return true; return false; } });
  const body = element('BODY'), form = element('FORM', body), box = element('INPUT', form), root = element('OL', body);
  Object.assign(form, { id: 'sb_form', method: 'get', action: 'https://www.bing.com/search' }); Object.assign(box, { name: 'q', type: 'text', value: query });
  const row = element('LI', root), link = element('A', row), snippet = element('P', row), invisible = element('SPAN', snippet); invisible.hidden = true;
  link.href = 'https://example.com/help'; link.textNodes = [{ parentElement: link, nodeValue: '公开标题' }];
  snippet.textNodes = [{ parentElement: snippet, nodeValue: '公开摘要' }, { parentElement: invisible, nodeValue: 'hidden api-key secret' }];
  let rows = [row], empty = [], links = [link], snippets = [snippet], fields = [box], forms = [form], roots = [root], boxes = [box], sensitive = false, overflow = false;
  root.querySelectorAll = selector => { assert([':scope > li.b_algo', ':scope > li.b_no'].includes(selector)); return selector === ':scope > li.b_algo' ? rows : empty; };
  row.querySelectorAll = selector => selector === 'h2 > a[href]' ? links : snippets;
  const document = { readyState: 'complete', title: '公开搜索', body, querySelector: () => sensitive ? {} : null,
    querySelectorAll: selector => selector === 'iframe,textarea,select,[contenteditable]:not([contenteditable="false"])'
      ? (sensitive ? [form] : [])
      : ({ '#b_results': roots, form: forms, '#sb_form_q': boxes, input: fields })[selector],
    createTreeWalker(node, type) { const list = type === 4 ? node.textNodes : overflow ? Array(2001).fill(row) : [form, box, root, row, link, snippet]; let index = 0;
      return { nextNode: () => list[index++] || null }; } };
  const context = vm.createContext({ document, NodeFilter: { SHOW_ALL: -1, SHOW_TEXT: 4 }, innerWidth: 1024, innerHeight: 720,
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
    // The reader decodes Bing's /ck/a redirect locally; a real page context provides these.
    atob: value => Buffer.from(value, 'base64').toString('binary'), TextDecoder, URL });
  return { document, form, box, root, row, link, snippet,
    change: (field, value) => { if (field === 'rows') rows = value; if (field === 'links') links = value; if (field === 'snippets') snippets = value;
      if (field === 'fields') fields = value; if (field === 'forms') forms = value; if (field === 'roots') roots = value;
      if (field === 'boxes') boxes = value; if (field === 'sensitive') sensitive = value; if (field === 'overflow') overflow = value;
      if (field === 'empty') empty = value; },
    read: () => JSON.parse(JSON.stringify(vm.runInContext(`(${readVisibleBingResults.toString()})(${JSON.stringify(query)})`, context))) };
}
test('fixed candidate Bing reader reads organic visible text only; hidden field/descendant data never returned', () => {
  const f = domFixture(), result = f.read(); assert(result.ok); assert(normalizeBingResults(result, query));
  assert.equal(result.results[0].snippet, '公开摘要'); assert(!JSON.stringify(result).includes('hidden api-key'));
  assert.deepEqual(Object.keys(result).sort(), ['coverage', 'ok', 'query', 'results', 'title', 'truncated']);
});
test('fixed Bing reader refuses query/form/structure ambiguity, protected fields and overlarge DOM', () => {
  const changes = [f => { f.box.value = 'changed'; }, f => { f.form.method = 'post'; }, f => { f.form.action += '?tracking=x'; },
    f => f.change('forms', []), f => f.change('roots', [f.root, f.root]), f => f.change('boxes', [f.box, f.box]),
    f => f.change('links', [f.link, f.link]), f => f.change('snippets', []), f => f.change('sensitive', true), f => f.change('overflow', true),
    f => { f.box.type = 'password'; }, f => f.change('fields', [f.box, { type: 'text', name: 'secret', parentElement: f.root }])];
  for (const change of changes) { const f = domFixture(); change(f); const result = f.read(); assert.equal(result.ok, false);
    assert(result.code === 'bing_read_limit' || result.code.startsWith('bing_denied_')); }
});
test('fixed Bing reader denies invisible, sensitive or overbound selected result rather than returning partial evidence', () => {
  for (const change of [f => { f.root.hidden = true; }, f => { f.box.hidden = true; }, f => { f.link.hidden = true; },
    f => { f.snippet.textNodes[0].nodeValue = '验证码'; }, f => { f.link.textNodes[0].nodeValue = 'a'.repeat(161); },
    f => f.change('rows', Array(11).fill(f.row)), f => { f.document.readyState = 'loading'; }]) {
    const f = domFixture(); change(f); const result = f.read(); assert.equal(result.ok, false);
    assert(result.code === 'bing_read_limit' || result.code.startsWith('bing_denied_'));
  }
});
test('Bing wrapped /ck/a result links are decoded locally into the real https source', () => {
  const f = domFixture(), real = 'https://playwright.dev/docs/intro';
  // Exactly the shape real Bing serves: unpadded base64url behind an "a1" marker.
  f.link.href = 'https://www.bing.com/ck/a?!&&p=abc&u=a1' + Buffer.from(real).toString('base64url').replace(/=+$/, '');
  const result = f.read();
  assert.equal(result.ok, true);
  assert.equal(result.results[0].url, real);
  // A link that is not Bing's own redirect is passed through untouched.
  f.link.href = 'https://nodejs.org/api/';
  assert.equal(f.read().results[0].url, 'https://nodejs.org/api/');
  // A malformed wrapper is refused rather than guessed.
  f.link.href = 'https://www.bing.com/ck/a?!&&p=abc&u=zzNOTBASE64';
  assert.equal(f.read().ok, false);
});
test('the /ck/a unwrap works on either approved landing origin, not just www', () => {
  const f = domFixture(), real = 'https://playwright.dev/docs/intro';
  for (const origin of ALLOWED_ORIGINS) {
    f.link.href = origin + '/ck/a?!&&p=abc&u=a1' + Buffer.from(real).toString('base64url').replace(/=+$/, '');
    const result = f.read();
    assert.equal(result.ok, true, `${origin} 落地页的跟踪链接应被本地解包`);
    assert.equal(result.results[0].url, real);
  }
  // An unapproved host is never unwrapped: the wrapper is passed through untouched, so no
  // target is fabricated here. It is then refused downstream - the renderer bans candidate
  // URLs carrying a query string, and the network scope never navigates an unapproved host.
  const wrapper = 'https://www2.bing.com/ck/a?!&&p=abc&u=a1' + Buffer.from(real).toString('base64url').replace(/=+$/, '');
  f.link.href = wrapper;
  const passed = f.read();
  assert.notEqual(passed.results[0].url, real);
  assert.match(passed.results[0].url, /^https:\/\/www2\.bing\.com\//);
});

test('candidate reader distinguishes explicit visible empty-state witness from missing DOM and quota', () => {
  const f = domFixture(); f.change('rows', []); assert.equal(f.read().code, 'bing_denied_no_rows');
  f.snippet.textNodes = [{ parentElement: f.snippet, nodeValue: 'There are no results for ' + query }]; f.change('empty', [f.snippet]);
  assert.equal(f.read().code, 'bing_no_results'); f.snippet.hidden = true; assert.equal(f.read().code, 'bing_denied_no_rows');
  f.snippet.hidden = false; f.snippet.textNodes[0].nodeValue = 'There are no results for another query'; assert.equal(f.read().code, 'bing_denied_no_rows');
  f.change('overflow', true); assert.equal(f.read().code, 'bing_read_limit');
});

test('Bing denial diagnostics never copy arbitrary DOM identifiers, classes or custom tags', () => {
  const marker = 'synthetic-private-marker-' + 'x'.repeat(4096);
  const form = domFixture(); form.form.id = marker;
  const rejectedForm = form.read(); assert.equal(rejectedForm.code, 'bing_denied_container');
  assert.equal(rejectedForm.detail.formIdOk, false);
  assert(!Object.hasOwn(rejectedForm.detail, 'formIds')); assert(!JSON.stringify(rejectedForm).includes(marker));
  const children = domFixture(); children.change('rows', []); children.root.children = [{ className: marker }];
  const rejectedChildren = children.read(); assert.equal(rejectedChildren.code, 'bing_denied_no_rows');
  assert.equal(rejectedChildren.detail.children, 1);
  assert(!Object.hasOwn(rejectedChildren.detail, 'childClasses')); assert(!JSON.stringify(rejectedChildren).includes(marker));
  const tag = domFixture(); tag.document.querySelector = () => ({ tagName: marker });
  assert.deepEqual(tag.read(), { ok: false, code: 'bing_denied_interactive', detail: { element: 'other' } });
  const type = domFixture(); type.change('fields', [type.box, { type: marker, name: '', parentElement: type.form }]);
  const rejectedType = type.read(); assert.equal(rejectedType.code, 'bing_denied_inputs');
  assert.equal(rejectedType.detail.type, 'other'); assert(!JSON.stringify(rejectedType).includes(marker));
});

test('Bing missing-row diagnostics read bounded HTMLCollection length without inspecting children', () => {
  for (const [length, expected] of [[0, 0], [1, 1], [2000, 2000], [2001, -1], [-1, -1], [Infinity, -1], ['1', -1]]) {
    const f = domFixture(); f.change('rows', []);
    f.root.children = { length, get 0() { throw new Error('Must not inspect child content'); },
      [Symbol.iterator]() { throw new Error('Must not iterate children'); } };
    const result = f.read(); assert.equal(result.code, 'bing_denied_no_rows');
    assert.equal(result.detail.children, expected); assert.equal(result.detail.algoRows, 0);
    assert.equal(result.detail.emptyRows, 0); assert(!Object.hasOwn(result.detail, 'childClasses'));
  }
});

test('Bing wrapped destinations reject duplicate u including encoded names and identical targets', () => {
  const a = 'a1' + Buffer.from('https://example.com/help').toString('base64url');
  const b = 'a1' + Buffer.from('https://example.org/help').toString('base64url');
  for (const parameters of [`u=${a}&u=${b}`, `u=${a}&u=${a}`, `u=${a}&%75=${b}`, `u=${a}&u=`, `u=&u=${a}`]) {
    const f = domFixture(); f.link.href = 'https://www.bing.com/ck/a?' + parameters;
    assert.equal(f.read().code, 'bing_denied_row_text');
  }
});

test('Bing wrapped destinations reject missing, malformed or credential/fragment-bearing wrappers', () => {
  const value = 'a1' + Buffer.from('https://example.com/help').toString('base64url');
  for (const target of ['https://www.bing.com/ck/a', 'https://www.bing.com/ck/a?u=',
    'https://www.bing.com/ck/a?u=a1NOT_VALID', 'https://www.bing.com/ck/a?u=' + value + '#extra',
    'https://user:pass@www.bing.com/ck/a?u=' + value]) {
    const f = domFixture(); f.link.href = target; assert.equal(f.read().code, 'bing_denied_row_text');
  }
});

test('locally decoded Bing URLs still pass the original independent destination gates', () => {
  for (const target of ['http://example.com/', 'https://www.bing.com/help', 'https://127.0.0.1/',
    'https://private.local/', 'https://user:pass@example.com/', 'https://example.com/login', 'https://example.com/?q=x']) {
    const f = domFixture(); f.link.href = 'https://www.bing.com/ck/a?u=a1' + Buffer.from(target).toString('base64url');
    const read = f.read(); assert(read.ok === false || normalizeBingResults(read, query) === null);
  }
  const f = domFixture(); f.link.href = 'https://www.bing.com/ck/a?u=a1' + Buffer.from('https://playwright.dev/docs/intro').toString('base64url');
  assert(normalizeBingResults(f.read(), query));
});
