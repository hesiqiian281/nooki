'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { installPublicPlanUI, normalize, SEARCH_ORIGINS } = require('../ui/computer-public-plan-ui');
const { BING_ORIGINS } = require('./computer-web-redirect-policy');
function sample() { return { version: 1, phase: 'running', planRevision: 1, nextDecision: 'observe', goalVerified: false,
  missingInformation: ['待明确范围'], subgoals: [{ id: 'see', title: '<img onerror=unsafe>链接', tool: 'web_observe', status: 'observation_available', goalVerified: false }] }; }
function fixture(initial = Promise.resolve({ ok: true, view: null }), options = {}) {
  const elements = new Map(); let listener, off = 0;
  const node = () => ({ hidden: true, textContent: '', children: [], append(...rows) { this.children.push(...rows); }, replaceChildren() { this.children = []; } });
  const element = id => { if (!elements.has(id)) elements.set(id, node()); return elements.get(id); };
  const api = { onComputerWebTaskView: fn => { listener = fn; return () => { off++; listener = null; }; }, computerWebTaskView: () => initial };
  const ui = installPublicPlanUI({ api, element, document: { createElement: node }, ...options });
  return { element, ui, emit: value => listener(value), off: () => off };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('ordinary search reading sink receives only fresh normalized results; later host expiry does not replace them with an expired panel', async () => {
  const retained = [], h = fixture(undefined,{retainSearch: answer => { retained.push(answer); return true; }}); await tick();
  const value={...sample(),phase:'partial',answer:searchAnswer()};value.answer.expiresAtMs=Date.now()+50;
  h.emit(value);assert.equal(retained.length,1);assert.equal(h.element('computer-source-answer').hidden,true);
  await new Promise(resolve=>setTimeout(resolve,90));
  h.emit({...value,answer:{kind:'bing-search-results',expired:true}});
  assert.equal(h.element('computer-source-answer').hidden,true);assert.equal(retained.length,1);
  const {answer,...withoutAnswer}=value;h.emit(withoutAnswer);
  assert.equal(h.element('computer-source-answer').hidden,true);h.ui.dispose();
});

test('search retention never receives stale/malformed answers or arbitrary page excerpts, and failure falls back to transient UI', async () => {
  let calls=0;const h=fixture(undefined,{retainSearch:()=>{calls++;throw Error('sink unavailable');}});await tick();
  const answer=searchAnswer();
  h.emit({...sample(),phase:'partial',answer:{...answer,expiresAtMs:Date.now()-1}});assert.equal(calls,0);
  h.emit({...sample(),phase:'partial',answer:{...answer,externalNavigation:true}});assert.equal(calls,0);
  const now=Date.now();h.emit({...sample(),phase:'partial',answer:{kind:'source-excerpts',coverage:'visible-main-blocks',untrustedContent:true,
    goalVerified:false,source:{title:'页面',url:'https://playwright.dev/docs/intro',generation:1,capturedAtMs:now},expiresAtMs:now+1000,excerpts:[{blockIndex:0,text:'PAGE-NOT-FOR-RETENTION'}]}});
  assert.equal(calls,0);assert.equal(h.element('computer-source-answer').hidden,false);
  h.emit({...sample(),phase:'partial',answer:searchAnswer()});assert.equal(calls,1);assert.equal(h.element('computer-source-answer').hidden,false);h.ui.dispose();
});

test('H3 finite transaction UI distinguishes native review/send/response/not-sent/uncertain and clears on next task', async () => {
  const h = fixture(); await tick();
  for (const [status, phase, text] of [['confirming', 'waiting', '尚未发送'], ['sending', 'running', '重新核验'],
    ['response-received', 'partial', '业务结果尚未核验'], ['not-sent', 'stopped', '未发送'], ['uncertain', 'uncertain', '可能已经发出']]) {
    const value = { ...sample(), phase, transaction: { status, attempted: ['response-received', 'uncertain'].includes(status),
      responseStatus: status === 'response-received' ? 201 : null, goalVerified: false } };
    assert(normalize(value)); h.emit(value);
    assert.equal(h.element('computer-site-transaction').hidden, false);
    assert(h.element('computer-site-transaction').textContent.includes(text));
    for (const patch of [{ body: 'PRIVATE' }, { serverRevision: 'v1' }, { goalVerified: true }, { attempted: !value.transaction.attempted }]) {
      assert.equal(normalize({ ...value, transaction: { ...value.transaction, ...patch } }), null);
    }
  }
  h.emit(sample()); assert.equal(h.element('computer-site-transaction').hidden, true);
  assert.equal(h.element('computer-site-transaction').textContent, ''); h.ui.dispose();
});

test('only the finite not-sent user-cancel reason renders cancellation, and search headings remain source-limited', async () => {
  const h = fixture(); await tick();
  const transaction = { status: 'not-sent', attempted: false, responseStatus: null, goalVerified: false, reason: 'user_cancelled' };
  const value = { ...sample(), phase: 'stopped', transaction };
  assert(normalize(value)); h.emit(value);
  assert.match(h.element('computer-public-plan-summary').textContent, /^已取消，未提交/);
  assert.match(h.element('computer-site-transaction').textContent, /你已取消/);
  assert.doesNotMatch(h.element('computer-site-transaction').textContent, /预算不足|状态变化/);
  for (const patch of [{ reason: 'private' }, { reason: null }, { status: 'confirming' }, { status: 'business-verified' }]) {
    assert.equal(normalize({ ...value, transaction: { ...transaction, ...patch } }), null);
  }
  h.emit({ ...sample(), phase: 'partial', answer: searchAnswer() });
  assert.match(h.element('computer-public-plan-summary').textContent, /^搜索摘要已返回，源站未打开/);
  assert.doesNotMatch(h.element('computer-public-plan-summary').textContent, /部分完成|业务已核验/);
  assert.equal(normalize({ ...sample(), phase: 'partial', answer: searchAnswer() }).goalVerified, false);
  h.emit({ ...sample(), phase: 'partial', answer: { kind: 'bing-search-results', expired: true } });
  assert.match(h.element('computer-public-plan-summary').textContent, /^搜索摘要证据已过期/);
  assert.doesNotMatch(h.element('computer-public-plan-summary').textContent, /摘要已返回/);
  h.ui.dispose();
});

test('G2-H4-C the business-verified state needs finite facts and never claims goal completion', async () => {
  const h = fixture(); await tick();
  const value = { ...sample(), phase: 'partial',
    transaction: { status: 'business-verified', attempted: true, responseStatus: 201, goalVerified: false, recordId: 'rec_42' } };
  assert(normalize(value)); h.emit(value);
  assert.equal(h.element('computer-site-transaction').hidden, false);
  assert(h.element('computer-site-transaction').textContent.includes('本次业务已核验'));
  assert(h.element('computer-site-transaction').textContent.includes('记录号：rec_42'));
  assert.match(h.element('computer-public-plan-summary').textContent, /^本次提交已核验/);
  assert.doesNotMatch(h.element('computer-public-plan-summary').textContent, /部分完成|目标未验证/);
  assert.equal(normalize(value).goalVerified, false);
  for (const phase of ['stopped', 'uncertain', 'running', 'waiting']) {
    h.emit({ ...value, phase });
    assert.equal(h.element('computer-public-plan').hidden, true);
    assert.equal(h.element('computer-site-transaction').textContent, '');
  }
  h.emit(value);
  assert(!h.element('computer-site-transaction').textContent.includes('服务版本：'));
  // 服务自己的版本号可选，但格式必须合法
  assert(normalize({ ...value, transaction: { ...value.transaction, serverRevision: 'rev_9' } }));
  h.emit({ ...value, transaction: { ...value.transaction, serverRevision: 'rev_9' } });
  assert(h.element('computer-site-transaction').textContent.includes('服务版本：rev_9'));
  for (const patch of [{ recordId: undefined }, { recordId: 'a b' }, { recordId: 'a'.repeat(129) }, { recordId: 7 },
    { serverRevision: 7 }, { invoice: 'x' }, { goalVerified: true }, { status: 'goal_verified' },
    { responseStatus: null }, { responseStatus: 500 }, { attempted: false }]) {
    assert.equal(normalize({ ...value, transaction: { ...value.transaction, ...patch } }), null, JSON.stringify(patch));
  }
  // 普通响应状态不得携带任何业务字段（不全局放开）
  const plain = { ...value, transaction: { status: 'response-received', attempted: true, responseStatus: 201, goalVerified: false } };
  assert(normalize(plain));
  assert.equal(normalize({ ...value, transaction: { ...plain.transaction, recordId: 'rec_42' } }), null, '普通响应不得携带业务事实');
  h.emit(plain); assert(!h.element('computer-site-transaction').textContent.includes('rec_42'));
  assert(!h.element('computer-site-transaction').textContent.includes('rev_9'));
  assert.match(h.element('computer-public-plan-summary').textContent, /^部分完成，目标未验证/);
  h.emit({ ...value, transaction: { ...value.transaction, attempted: false } });
  assert.equal(h.element('computer-public-plan').hidden, true);
  assert.equal(h.element('computer-public-plan-summary').textContent, '');
  assert.equal(h.element('computer-site-transaction').textContent, '');
  h.ui.dispose();
});

test('verified transaction replaces historical unsubmitted field copy without changing receipt facts', async () => {
  const h = fixture(); await tick();
  const value = { ...sample(), phase: 'partial', nextDecision: 'finish', missingInformation: [],
    subgoals: [{ id: 'fill', title: '填写字段', tool: 'web_fill_site', status: 'site_field_filled', goalVerified: false }],
    transaction: { status: 'business-verified', attempted: true, responseStatus: 201, goalVerified: false, recordId: 'rec_42' } };
  h.emit(value);
  assert.match(h.element('computer-public-plan-rows').children[0].children[1].textContent, /本次提交已核验/);
  h.emit({ ...value, transaction: { status: 'response-received', attempted: true, responseStatus: 201, goalVerified: false } });
  assert.match(h.element('computer-public-plan-rows').children[0].children[1].textContent, /未保存或提交/);
  h.emit(sample()); assert.doesNotMatch(h.element('computer-public-plan-summary').textContent, /本次提交已核验/);
  h.ui.dispose();
});

test('dynamic ordinary input receipt renders as DOM verification, never as a saved draft or submitted goal', async () => {
  const f = fixture(); await tick();
  const value = { ...sample(), phase: 'partial', subgoals: [{ id: 'fill', title: '填写普通字段',
    tool: 'web_fill_site', status: 'site_field_filled', goalVerified: false }] };
  assert(normalize(value)); f.emit(value);
  const row = f.element('computer-public-plan-rows').children[0];
  assert(row.children[0].textContent.includes('填写动态普通字段'));
  assert(row.children[1].textContent.includes('网络冻结，未保存或提交'));
  assert.equal(f.element('computer-form-draft').hidden, true);
  assert.equal(normalize({ ...value, goalVerified: true }), null); f.ui.dispose();
});

test('dynamic bootstrap receipt is finite non-model metadata, expires and clears without page text', async () => {
  const h = fixture(); await tick();
  const value = { ...sample(), phase: 'partial', site: { javaScript: true, input: false, submitted: false,
    modelUpload: false, resources: 12, optionalBlocked: 3, expiresAtMs: Date.now() + 45 } };
  h.emit(value); assert.equal(h.element('computer-site-load').hidden, false);
  assert(h.element('computer-site-load').textContent.includes('12项')); assert(h.element('computer-site-load').textContent.includes('未回传模型'));
  for (const patch of [{ input: true }, { modelUpload: true }, { submitted: true }, { resources: 65 }, { optionalBlocked: 257 },
    { title: 'SECRET_PAGE' }, { expiresAtMs: Date.now() - 1 }]) assert.equal(normalize({ ...value, site: { ...value.site, ...patch } }), null);
  await new Promise(resolve => setTimeout(resolve, 70)); assert.equal(h.element('computer-site-load').hidden, true);
  h.emit({ ...value, site: { ...value.site, expiresAtMs: Date.now() + 12000 } }); h.ui.clear();
  assert.equal(h.element('computer-site-load').textContent, ''); h.ui.dispose();
});
test('local draft preview is plain text, never a saved-site claim, and clears on cancellation', async () => {
  const f = fixture(); await tick();
  const draft = { localDraftOnly: true, networkWrites: false, submitted: false, goalVerified: false,
    expiresAtMs: Date.now() + 12000, rows: [{ label: '标题', text: '<img onerror=unsafe>\n第二行' }] };
  const value = { ...sample(), draft, subgoals: [{ id: 'fill', title: '本地草稿', tool: 'web_fill_draft', status: 'local_draft_filled', goalVerified: false }] };
  f.emit(value); assert.equal(f.element('computer-form-draft').hidden, false);
  assert.equal(f.element('computer-form-draft-rows').children[0].textContent, '标题：<img onerror=unsafe>\n第二行');
  for (const change of [{ submitted: true }, { networkWrites: true }, { expiresAtMs: Date.now() },
    { rows: [{ ...draft.rows[0], value: 'existing' }] }]) assert.equal(normalize({ ...value, draft: { ...draft, ...change } }), null);
  f.ui.clear(); assert.equal(f.element('computer-form-draft').hidden, true);
  assert.equal(f.element('computer-form-draft-rows').children.length, 0); f.ui.dispose();
});
function searchAnswer() { const now = Date.now(); return { kind: 'bing-search-results', coverage: 'visible-bing-organic-results',
  untrustedContent: true, goalVerified: false, externalNavigation: false, query: '公开文档',
  source: { title: '合成搜索', url: 'https://www.bing.com/search?' + new URLSearchParams({ q: '公开文档' }), generation: 1, capturedAtMs: now },
  expiresAtMs: now + 10000, results: [{ rank: 1, title: '<img onerror=unsafe>', snippet: '公开摘要', url: 'https://docs.github.com/' }] }; }
test('Bing result UI is transient plain text and explicitly not visited source or clickable link', async () => {
  const f = fixture(); await tick(); const value = { ...sample(), phase: 'partial', answer: searchAnswer() };
  f.emit(value); assert.equal(f.element('computer-source-answer').hidden, false);
  assert.match(f.element('computer-source-answer-source').textContent, /Bing搜索摘要，源站未打开/);
  const row = f.element('computer-source-answer-excerpts').children[0]; assert.match(row.textContent, /^<img/);
  assert.equal(row.href, undefined); assert.equal(row.children.length, 0); f.ui.clear();
  assert.equal(f.element('computer-source-answer-source').textContent, ''); f.ui.dispose();
});
test('Bing result UI rejects mutated query, external grant, invented prose, unsafe URLs and stale evidence', () => {
  const value = { ...sample(), phase: 'partial', answer: searchAnswer() }; assert(normalize(value));
  for (const changes of [{ query: 'other' }, { externalNavigation: true }, { text: 'invented' }, { expiresAtMs: Date.now() },
    { results: [{ ...value.answer.results[0], url: 'https://www.bing.com/ck/a' }] },
    { results: [{ ...value.answer.results[0], url: 'https://127.0.0.1/' }] }, { results: [{ ...value.answer.results[0], rank: true }] }])
    assert.equal(normalize({ ...value, answer: { ...value.answer, ...changes } }), null);
});

// The display contract must accept every origin the host is allowed to land on. Widening the
// host whitelist without this left the whole panel hidden while the host happily reported a
// live answer - the failure was invisible from the host side.
test('R3 the display contract accepts every approved Bing landing origin, and only those', () => {
  const value = { ...sample(), phase: 'partial', answer: searchAnswer() };
  assert(normalize(value));
  for (const origin of SEARCH_ORIGINS) {
    const answer = { ...searchAnswer(), source: { ...searchAnswer().source,
      url: origin + '/search?' + new URLSearchParams({ q: '公开文档' }) } };
    const shown = normalize({ ...value, answer });
    assert(shown, `来源 ${origin} 应被接受`);
    assert.equal(shown.answer.source.url, answer.source.url);
  }
  for (const origin of ['https://www2.bing.com', 'https://bing.com', 'https://cn.bing.com.evil.test',
    'http://cn.bing.com', 'https://cn.bing.com:8443']) {
    const answer = { ...searchAnswer(), source: { ...searchAnswer().source,
      url: origin + '/search?' + new URLSearchParams({ q: '公开文档' }) } };
    assert.equal(normalize({ ...value, answer }), null, `来源 ${origin} 必须被拒绝`);
  }
  // A candidate result may not point back at either approved origin - it would be displayed
  // as an unvisited external source while actually being the source host itself.
  for (const origin of SEARCH_ORIGINS)
    assert.equal(normalize({ ...value, answer: { ...searchAnswer(),
      results: [{ ...searchAnswer().results[0], url: origin + '/x' }] } }), null);
});

test('R3 the display origin set and the host redirect whitelist cannot drift apart', () => {
  assert.deepEqual([...SEARCH_ORIGINS], [...BING_ORIGINS]);
});

test('R3o expired Bing sources are explained instead of vanishing silently', async () => {
  const f = fixture(); await tick(); const answer = searchAnswer(); answer.expiresAtMs = Date.now() + 50;
  f.emit({ ...sample(), phase: 'partial', answer });
  assert.equal(f.element('computer-source-answer').hidden, false);
  await new Promise(resolve => setTimeout(resolve, 100));
  // R3o: the window closed on its own - the panel stays and says why, and nothing original is kept.
  assert.equal(f.element('computer-source-answer').hidden, false);
  assert.match(f.element('computer-source-answer-source').textContent, /已过期并清除/);
  assert.match(f.element('computer-source-answer-source').textContent, /不保留原文与候选链接/);
  assert.equal(f.element('computer-source-answer-excerpts').children.length, 0); f.ui.dispose();
});

test('R3o a terminal partial card states the outcome and that the temporary session closed', async () => {
  const f = fixture(); await tick();
  f.emit({ ...sample(), phase: 'partial', answer: searchAnswer() });
  assert.equal(f.element('computer-public-plan').hidden, false);
  assert.match(f.element('computer-public-plan-summary').textContent, /搜索摘要已返回，源站未打开/);
  assert.match(f.element('computer-public-plan-summary').textContent, /临时浏览器会话已关闭/);
  f.ui.dispose();
});

test('R3o stopped and uncertain render as terminal states instead of hiding the card', async () => {
  for (const [phase, text] of [['stopped', /已停止/], ['uncertain', /结果不确定/]]) {
    const f = fixture(); await tick();
    f.emit({ ...sample(), phase });
    assert.equal(f.element('computer-public-plan').hidden, false);
    assert.match(f.element('computer-public-plan-summary').textContent, text);
    assert.match(f.element('computer-public-plan-summary').textContent, /任务会话已结束，未继续操作/);
    f.ui.dispose();
  }
});

test('R3o a stale expiry timer cannot clear a newer answer (generation guard)', async () => {
  const f = fixture(); await tick();
  const first = searchAnswer(); first.expiresAtMs = Date.now() + 40;
  f.emit({ ...sample(), phase: 'partial', answer: first });
  await new Promise(resolve => setTimeout(resolve, 10));
  f.emit({ ...sample(), phase: 'partial', answer: searchAnswer() });   // newer, longer-lived answer
  await new Promise(resolve => setTimeout(resolve, 80));                // the stale timer would have fired by now
  assert.equal(f.element('computer-source-answer').hidden, false);
  assert.match(f.element('computer-source-answer-source').textContent, /Bing搜索摘要/);
  f.ui.dispose();
});

test('R3k Bing workspace replacement, cancellation and stale initial response cannot revive sources', async () => {
  let resolveInitial; const f = fixture(new Promise(resolve => { resolveInitial = resolve; }));
  const old = { ...sample(), phase: 'partial', answer: searchAnswer() };
  f.emit(old); assert.equal(f.element('computer-source-answer').hidden, false);
  f.emit(sample()); assert.equal(f.element('computer-source-answer').hidden, true);
  assert.equal(f.element('computer-source-answer-source').textContent, '');
  f.emit(old); f.ui.clear(); resolveInitial({ ok: true, view: old }); await tick();
  assert.equal(f.element('computer-source-answer').hidden, true);
  assert.equal(f.element('computer-source-answer-excerpts').children.length, 0);
  assert.equal(f.element('computer-public-plan').hidden, true); f.ui.dispose(); assert.equal(f.off(), 1);
});
function answer(expiresAtMs = Date.now() + 10000) { return { kind: 'source-excerpts', coverage: 'visible-main-blocks', untrustedContent: true,
  goalVerified: false, source: { title: 'Public guide', url: 'https://docs.github.com/', generation: 1, capturedAtMs: Date.now() },
  expiresAtMs, excerpts: [{ blockIndex: 0, text: '<img onerror=unsafe> Original source words' }] }; }
test('excerpt UI is exact finite text with source metadata, not model HTML or success', async () => {
  const f = fixture(); await tick(); const value = { ...sample(), phase: 'partial', answer: answer() };
  assert(normalize(value)); f.emit(value);
  assert.equal(f.element('computer-source-answer').hidden, false);
  assert.equal(f.element('computer-source-answer-excerpts').children[0].textContent, value.answer.excerpts[0].text);
  assert.match(f.element('computer-source-answer-source').textContent, /https:\/\/docs.github.com\//);
  const changed = normalize(value); changed.answer.excerpts[0].text = 'changed';
  assert.notEqual(value.answer.excerpts[0].text, 'changed');
  f.ui.clear(); assert.equal(f.element('computer-source-answer-excerpts').children.length, 0);
  assert.equal(f.element('computer-source-answer-source').textContent, ''); f.ui.dispose();
});
test('excerpt UI rejects extra fields, unsafe URL, wrong phase, invented success and oversized or reordered blocks', () => {
  const value = { ...sample(), phase: 'partial', answer: answer() };
  for (const a of [{ ...value.answer, summary: 'invented' }, { ...value.answer, goalVerified: true },
    { ...value.answer, untrustedContent: false }, { ...value.answer, coverage: 'full' },
    { ...value.answer, source: { ...value.answer.source, url: 'javascript:alert(1)' } },
    { ...value.answer, source: { ...value.answer.source, url: 'https://secret@docs.github.com/' } },
    { ...value.answer, excerpts: [{ blockIndex: 0, text: 'x'.repeat(501) }] },
    { ...value.answer, excerpts: [{ blockIndex: 0, text: 'x' }, { blockIndex: 0, text: 'y' }] },
    { ...value.answer, expiresAtMs: Date.now() - 1 }]) assert.equal(normalize({ ...value, answer: a }), null);
  assert.equal(normalize({ ...value, phase: 'running' }), null);
});
test('excerpt text expires locally without another host notification; dispose cancels retained timer', async () => {
  const f = fixture(); await tick(); f.emit({ ...sample(), phase: 'partial', answer: answer(Date.now() + 30) });
  assert.equal(f.element('computer-source-answer').hidden, false);
  await new Promise(resolve => setTimeout(resolve, 60));
  // R3o: expiry is explained rather than silent, and nothing original is retained either way.
  assert.equal(f.element('computer-source-answer').hidden, false);
  assert.match(f.element('computer-source-answer-source').textContent, /已过期并清除/);
  assert.equal(f.element('computer-source-answer-excerpts').children.length, 0); f.ui.dispose();
});
test('public plan normalizer refuses arbitrary tools, hidden data, forged goal success and unbounded lists', () => {
  assert(normalize(sample()));
  for (const raw of [{ ...sample(), screenshot: 'private' }, { ...sample(), goalVerified: true },
    { ...sample(), missingInformation: ['x'.repeat(121)] }, { ...sample(), subgoals: Array(7).fill(sample().subgoals[0]) },
    { ...sample(), subgoals: [{ ...sample().subgoals[0], tool: 'computer_click' }] },
    { ...sample(), subgoals: [{ ...sample().subgoals[0], status: 'goal_verified' }] }]) assert.equal(normalize(raw), null);
});
test('plan and evidence are text nodes, not HTML, and updates retain no prior history', async () => {
  const f = fixture(); await tick(); f.emit(sample());
  const rows = f.element('computer-public-plan-rows'); assert.equal(rows.children.length, 1);
  assert.match(rows.children[0].children[0].textContent, /^<img/);
  assert.equal(rows.children[0].children[1].textContent, '链接观察已返回');
  f.emit({ ...sample(), phase: 'partial', subgoals: [{ ...sample().subgoals[0], status: 'stale_evidence' }] });
  assert.equal(rows.children.length, 1); assert.match(f.element('computer-public-plan-summary').textContent, /目标未验证/);
  assert.equal(rows.children[0].children[1].textContent, '旧证据已失效');
  f.ui.dispose(); assert.equal(f.off(), 1); assert.equal(rows.children.length, 0);
  assert.equal(f.element('computer-public-plan-missing').textContent, '');
});
test('late initial view cannot resurrect cancelled task; invalid snapshot clears old labels', async () => {
  let resolve; const f = fixture(new Promise(done => { resolve = done; }));
  f.emit(sample()); f.ui.clear(); resolve({ ok: true, view: sample() }); await tick();
  assert.equal(f.element('computer-public-plan').hidden, true);
  f.emit(sample()); f.emit({ ...sample(), goalVerified: true });
  assert.equal(f.element('computer-public-plan-rows').children.length, 0);
});
test('actual fixed IPC checks main frame and preload view subscription is removable with no write API', async () => {
  const handlers = new Map(); let reads = 0;
  const context = { ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, isTrustedMainFrame: event => event.trusted,
    computerSemanticHost: { publicState: () => { reads++; return sample(); } } };
  require('./ipc-computer').registerComputerIpc(context.ipcMain, context);
  assert.equal(handlers.get('computer:web-task-view')({ trusted: false }).ok, false); assert.equal(reads, 0);
  assert.equal(handlers.get('computer:web-task-view')({ trusted: true }).view.planRevision, 1);
  const preload = fs.readFileSync(require.resolve('./preload'), 'utf8');
  assert.match(preload, /removeListener\('computer:web-task-view', listener\)/);
  assert.doesNotMatch(preload, /web-task-view.*(?:payload|grant|permit)/);
  const html = fs.readFileSync(require.resolve('../ui/index.html'), 'utf8');
  assert(html.indexOf('computer-public-plan-ui.js') < html.indexOf('src="app.js"'));
  assert(html.indexOf('id="computer-agent-question"') < html.indexOf('id="computer-public-plan"'));
});

test('R5 an expired-answer stub renders the expiry notice instead of staying silent', () => {
  // The evidence window can close before the task ends. The host then keeps only the kind, and
  // the workspace must explain the expiry rather than show nothing at all.
  const f = fixture();
  const value = normalize({ ...sample(), phase: 'partial', answer: { kind: 'bing-search-results', expired: true } });
  assert(value); assert.deepEqual(value.answer, { kind: 'bing-search-results', expired: true });
  f.emit(value);
  assert.equal(f.element('computer-source-answer').hidden, false);
  assert.match(f.element('computer-source-answer-source').textContent, /搜索摘要已过期并清除/);
  // The stub must never smuggle content, and near-miss shapes stay rejected.
  for (const bad of [{ kind: 'bing-search-results', expired: false }, { kind: 'other', expired: true },
    { kind: 'bing-search-results', expired: true, query: 'x' }])
    assert.equal(normalize({ ...sample(), phase: 'partial', answer: bad }), null);
});
