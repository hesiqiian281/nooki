'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createWebRequestAuthorizer, webDocumentTarget } = require('./computer-web-request-scope');
const { createWebModelAuthorizer, takeWebModelTicket, settleWebModelTicket } = require('./computer-web-model-scope');
const { createBingResultsEvidence } = require('./computer-web-bing-search');
const { semanticPacket, selectSearchResults, finishWebCoordination, createWebCoordinator } = require('./computer-web-coordinator');
const id = c => c.repeat(48);
const recipient = { configured: true, recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64) };
async function fixture({ search = true, grant = true, publicContent = false } = {}) {
  let clock = 1000, actual = recipient; const proposals = [];
  const network = await createWebRequestAuthorizer({ now: () => clock, current: () => true, confirm: async () => true })
    .authorize({ requestId: id('a'), task: 'Bing搜索 公开文档', url: 'https://www.bing.com/',
      search: search ? { path: '/search', query: '公开文档' } : null, maxSteps: 5, maxDurationSeconds: 30, expiresAtMs: 31000 });
  const model = await createWebModelAuthorizer({ now: () => clock, current: () => true, readRecipient: () => actual,
    confirm: async p => { proposals.push(p); return true; } }).authorize({ requestId: id('a'), networkScope: network,
      recipient, searchResults: grant, publicContent });
  const url = webDocumentTarget(network, 'search'), binding = { pageId: id('b'), documentId: id('c'), generation: 1, url };
  const raw = { ok: true, query: '公开文档', title: '合成搜索', results: [
    { rank: 1, title: '<img onerror=unsafe>', snippet: '合成摘要鲸🐳', url: 'https://docs.github.com/' },
    { rank: 2, title: 'Second', snippet: 'Other excerpt', url: 'https://learn.microsoft.com/' }], coverage: 'visible-bing-organic-results', truncated: false };
  const result = { ok: true, evidence: createBingResultsEvidence(network, binding, raw, clock, () => clock), binding };
  const ledger = new Map(), options = { networkScope: network, modelScope: model, expiresAtMs: 31000, now: () => clock, ledger, requestId: id('d') };
  return { network, model, proposals, result, ledger, options, setClock: v => { clock = v; }, setRecipient: v => { actual = v; } };
}
test('search grant separately binds exact query and recipient, old article grant cannot inherit it', async () => {
  const f = await fixture(); assert(f.model); const p = f.proposals[0];
  assert.equal(p.publicContent, false); assert.equal(p.searchResults, true); assert.equal(p.contentLimits, null);
  assert.equal(p.searchLimits.query, '公开文档'); assert.equal(p.searchLimits.url, f.result.binding.url);
  assert.equal(p.content.at(-1), 'bounded-bing-search-results'); assert.equal(p.searchLimits.externalNavigation, false);
  assert.equal(f.model.allowsPublicContent(), false); assert.equal(f.model.allowsSearchResults({ ...f.network }), false);
  assert(f.model.claimTransport()); const ticket = f.model.issue({ requestId: id('e'), sequence: 1, url: f.result.binding.url, recipient });
  assert.deepEqual(takeWebModelTicket(ticket).searchLimits, p.searchLimits); settleWebModelTicket(ticket);
  f.setRecipient({ ...recipient, revision: 'b'.repeat(64) }); assert.equal(f.model.allowsSearchResults(), false);
  f.network.revoke();
  for (const args of [{ search: false }, { publicContent: true }]) {
    const denied = await fixture(args); assert.equal(denied.model, null); assert.equal(denied.proposals.length, 0); denied.network.revoke();
  }
  const old = await fixture({ grant: false, publicContent: true }); assert.equal(old.model.allowsSearchResults(), false);
  assert.throws(() => semanticPacket(old.result, 'web_read_search_results', old.options)); old.network.revoke();
});
test('main consumes actual one-use search evidence; copied permissions, packets and altered sources deny', async () => {
  const f = await fixture();
  assert.throws(() => semanticPacket({ ...f.result, evidence: { ...f.result.evidence } }, 'web_read_search_results', f.options));
  assert.throws(() => semanticPacket(f.result, 'web_read_search_results', { ...f.options, modelScope: { ...f.model } }));
  const packet = semanticPacket(f.result, 'web_read_search_results', f.options);
  assert.equal(packet.hostReceipt.kind, 'search_results_read'); assert.equal(packet.expiresAtMs, packet.searchResults.expiresAtMs);
  assert.throws(() => semanticPacket(f.result, 'web_read_search_results', { ...f.options, requestId: id('e') }));
  const selection = { sourceRef: packet.hostReceipt.ref, resultIndices: [0, 1] };
  const options = { ...f.options, packet, generation: 1 };
  const answer = selectSearchResults(selection, options); assert.equal(answer.results[0].snippet, '合成摘要鲸🐳');
  assert.equal(answer.externalNavigation, false); assert.equal(answer.goalVerified, false);
  for (const changed of [{ ...selection, resultIndices: [0, 0] }, { ...selection, resultIndices: [2] },
    { ...selection, resultIndices: [true] }, { ...selection, sourceRef: id('f') }, { ...selection, text: 'invented' }])
    assert.throws(() => selectSearchResults(changed, options));
  assert.throws(() => selectSearchResults(selection, { ...options, packet: { ...packet } }));
  assert.throws(() => selectSearchResults(selection, { ...options, generation: 2 }));
  f.setClock(packet.expiresAtMs); assert.throws(() => selectSearchResults(selection, options)); f.network.revoke();
});
test('final search presentation requires ledger facts and stays partial, never model prose or source navigation', async () => {
  const f = await fixture(), packet = semanticPacket(f.result, 'web_read_search_results', f.options);
  const plan = { goal: 'Bing搜索 公开文档', route: 'browser-semantic', planRevision: 1, missingInformation: [], nextDecision: 'finish',
    subgoals: [{ id: 'read', title: '读取有限摘要', tool: 'web_read_search_results', successCriteria: 'search_results_read' }] };
  const raw = { ok: true, coordination: { version: 1, goalVerified: false, outcome: 'partial', plan,
    facts: [packet.hostReceipt], subgoals: [{ id: 'read', evidenceRefs: [packet.hostReceipt.ref] }],
    searchSelection: { sourceRef: packet.hostReceipt.ref, resultIndices: [0] }, modelSummary: '已经验证并打开全部源站' } };
  const result = finishWebCoordination(raw, { ...f.options, task: plan.goal, generation: 1, contentPacket: packet });
  assert.equal(result.goalVerified, false); assert.match(result.text, /源站未打开/);
  assert.doesNotMatch(JSON.stringify(result), /已经验证并打开全部源站/);
  assert.throws(() => finishWebCoordination({ ...raw, coordination: { ...raw.coordination, facts: [] } },
    { ...f.options, task: plan.goal, generation: 1, contentPacket: packet })); f.network.revoke();
});
function response(raw) { const bytes = Buffer.from(JSON.stringify(raw)); let done = false;
  return { status: 200, body: { getReader: () => ({ read: async () => done ? { done: true } : (done = true, { done: false, value: bytes }), cancel: async () => {} }) } }; }
for (const phase of ['read-recipient', 'final-document', 'probe-recipient', 'cancelled', 'expired'])
  test('search upload/final selection stops on ' + phase + ' without new recipient or source navigation', async () => {
    const f = await fixture(), controller = new AbortController(); let changed = false, packet, initial, uploaded = 0, next = 0;
    const task = 'Bing搜索 公开文档';
    const coordinator = createWebCoordinator({ now: f.options.now,
      getBackend: () => ({ origin: 'http://127.0.0.1:18181', token: 'synthetic-token', epoch: 'search-fixture' }),
      fetchImpl: async (url, options) => {
        const operation = url.split('/').at(-1);
        if (operation === 'recipient') return response({ ok: true, recipient: changed ? { ...recipient, revision: 'b'.repeat(64) } : recipient });
        if (operation === 'start') { initial = JSON.parse(options.body).initial; return response({ ok: true }); }
        if (operation === 'respond') { packet = JSON.parse(options.body).result; uploaded++; return response({ ok: true }); }
        if (operation === 'next' && next++ === 0) return response({ ok: true, known: true, settling: true, result: null,
          event: { requestId: id('e'), kind: 'tool', sequence: 2, tool: 'web_read_search_results', args: {}, generation: 1, thinking: '' } });
        if (operation === 'next') return response({ ok: true, known: true, settling: false, event: null, result: { ok: true, coordination: {
          version: 1, goalVerified: false, outcome: 'partial', facts: [initial.hostReceipt, packet.hostReceipt],
          plan: { goal: task, route: 'browser-semantic', planRevision: 1, missingInformation: [], nextDecision: 'finish',
            subgoals: [{ id: 'read', title: '读取摘要', tool: 'web_read_search_results', successCriteria: 'search_results_read' }] },
          subgoals: [{ id: 'read', evidenceRefs: [packet.hostReceipt.ref] }], searchSelection: { sourceRef: packet.hostReceipt.ref, resultIndices: [0] } } } });
        return response({ ok: true, known: true, settling: false, event: null, result: null });
      } });
    await assert.rejects(coordinator.run({ request: { task, maxSteps: 5, maxDurationSeconds: 30 }, requestId: id('a'),
      networkScope: f.network, modelScope: f.model, recipient, signal: controller.signal, expiresAtMs: 31000,
      initial: { ok: true, outcome: 'document_loaded', generation: 1, url: f.result.binding.url },
      invoke: async () => { if (phase === 'read-recipient') changed = true; return f.result; },
      verifyDocument: async () => {
        if (phase === 'probe-recipient') changed = true;
        if (phase === 'cancelled') controller.abort();
        if (phase === 'expired') f.setClock(16000);
        return { ok: true, generation: phase === 'final-document' ? 2 : 1, url: f.result.binding.url };
      } }));
    assert.equal(uploaded, phase === 'read-recipient' ? 0 : 1); assert.equal(coordinator.isBusy(), false); f.network.revoke();
  });
for (const flag of [1, 'true', null, {}, []]) test('search upload flag is strict boolean: ' + JSON.stringify(flag), async () => {
  const f = await fixture({ grant: flag }); assert.equal(f.model, null); assert.equal(f.proposals.length, 0); f.network.revoke();
});
