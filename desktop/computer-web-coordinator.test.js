'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createWebCoordinator, semanticPacket, finishWebCoordination, selectSourceExcerpts, readWebCoordinationFailure } = require('./computer-web-coordinator');
const { PLAN_FAILURE_MESSAGES } = require('./computer-plan-diagnostics');
const { createWebTaskHost } = require('./computer-web-task-host');
const { createWebRequestAuthorizer, webDocumentTarget } = require('./computer-web-request-scope');
const { createBingResultsEvidence, bingResultsProposal } = require('./computer-web-bing-search');
const { createWebModelAuthorizer } = require('./computer-web-model-scope');
const { claimFormDraftPage, createFormDraftStore, createDraftEvidence } = require('./computer-web-form-draft');
const { createComputerClarifications } = require('./computer-clarification');
const { createPublicContentEvidence, publicContentProposal, releasePublicContentEvidence } = require('./computer-web-public-content');
const URL = 'https://docs.github.com/', TASK = '查看公开链接';
const id = char => char.repeat(48), recipient = { configured: true, recipient: 'https://synthetic.provider.org', model: 'synthetic-tools', revision: 'a'.repeat(64) };
function managerFixture({ contentConfirm, searchConfirm, now = Date.now } = {}) {
  let slots = 0, generation = 0, url = URL, target = null; const calls = [];
  return { calls, target: () => target, manager: { diagnostics: () => ({ reason: 'ready', activeSlots: slots, nativePending: 0 }),
    prepare: async (scope, options = {}) => { slots = 1; target = webDocumentTarget(scope, 'search');
      const draftScope = options.draftScope;
      const draftBinding = () => ({ pageId: id('b'), documentId: id('c'), generation, url });
      if (draftScope) assert.equal(claimFormDraftPage(draftScope, scope, id('b')), true);
      const store = draftScope && createFormDraftStore({ scope: draftScope, networkScope: scope, now, readBinding: async () => draftBinding(),
        readElement: async () => ({ tag: 'input', type: 'text', label: '标题', identity: 'synthetic-field', sensitive: false, visible: true, enabled: true, editable: true }) });
      const rows = [{ handle: {} }];
      return {
      observeDraft: async () => { calls.push('draft-observe'); return { ...await store.observe(rows), generation, url }; },
      fillDraft: async raw => { const proposal = await store.consume(raw); assert.ok(proposal); calls.push('draft-fill');
        const binding = draftBinding(); return { ok: true, status: 'draft_filled', generation, url, binding,
          evidence: createDraftEvidence(draftScope, scope, binding, proposal.text.length, now), localDraftOnly: true, submitted: false, goalVerified: false }; },
      navigate: async raw => { calls.push('navigate'); generation++; url = raw.mode === 'search' ? webDocumentTarget(scope, 'search') : raw.url;
        return { ok: true, outcome: 'document_loaded', goalVerified: false, generation, url }; },
      observe: async () => { calls.push('observe'); return { ok: true, generation, url, snapshotRef: id('e'),
        expiresAtMs: now() + 12000, elements: [
          { ref: 1, kind: 'link', name: 'guide', ambiguous: false, actionAvailable: false },
          { ref: 2, kind: 'searchbox', name: 'secret-field', ambiguous: false, value: 'private-value' }] }; },
      invalidateReferences: async () => { calls.push('invalidate'); return { ok: true, generation, url }; },
      live: () => slots === 1,
      readPublicContent: async () => {
        const binding = { pageId: id('b'), documentId: id('c'), generation, url };
        if (!contentConfirm || !await contentConfirm(publicContentProposal(scope, binding), { signal: new AbortController().signal })) return { ok: false };
        calls.push('read');
        const evidence = createPublicContentEvidence(scope, binding, { ok: true, title: '公开指南',
          blocks: [{ kind: 'p', text: '合成可见段落鲸🐳' }], coverage: 'visible-main-blocks', truncated: false }, now());
        return { ok: true, evidence, binding };
      },
      readSearchResults: async () => {
        // Real Bing 302s to the approved regional host, so the binding the evidence is minted
        // from carries the LANDED url while the approved target stays the canonical www form.
        // That is the shape the renderer actually has to display; it is the only place the two
        // ends of the contract meet, so it is exercised here rather than only in unit tests.
        // Only an actual Bing search target is rewritten - other navigation has no landing host.
        const binding = { pageId: id('b'), documentId: id('c'), generation,
          url: url.startsWith('https://www.bing.com/') ? url.replace('https://www.bing.com/', 'https://cn.bing.com/') : url };
        const proposal = bingResultsProposal(scope, binding);
        if (!searchConfirm || !await searchConfirm(proposal, { signal: new AbortController().signal })) return { ok: false };
        calls.push('search-read');
        const evidence = createBingResultsEvidence(scope, binding, { ok: true, query: proposal.query, title: '合成搜索',
          results: [{ rank: 1, title: '公开指南', url: URL, snippet: '合成摘要鲸🐳' }],
          coverage: 'visible-bing-organic-results', truncated: false }, now());
        return { ok: true, evidence, binding };
      },
      follow: async () => { calls.push('follow'); generation++; url = URL + 'guide';
        return { ok: true, outcome: 'document_loaded', goalVerified: false, generation, url }; },
      close: async () => { slots = 0; calls.push('close'); return { ok: true }; } }; },
    dispose: async () => ({ ok: true }) } };
}
async function scopes(maxSteps = 5, publicContent = false) {
  const deadline = Date.now() + 30000;
  const network = await createWebRequestAuthorizer({ current: () => true, confirm: async () => true })
    .authorize({ requestId: id('a'), task: TASK, url: URL, search: null, maxSteps, maxDurationSeconds: 30, expiresAtMs: deadline });
  const model = await createWebModelAuthorizer({ current: () => true, readRecipient: () => recipient, confirm: async () => true })
    .authorize({ requestId: id('a'), networkScope: network, recipient, publicContent });
  return { network, model, deadline };
}

test('only same-task branded explicit content grant can serialize fresh single-use local evidence', async () => {
  const f = await scopes(5, true), old = await scopes(), ledger = new Map();
  const binding = { pageId: id('b'), documentId: id('c'), generation: 1, url: URL };
  const evidence = createPublicContentEvidence(f.network, binding, { ok: true, title: 'Public guide',
    blocks: [{ kind: 'p', text: 'Public synthetic paragraph' }], coverage: 'visible-main-blocks', truncated: false }, Date.now());
  const result = { ok: true, evidence, binding }, options = { networkScope: f.network, modelScope: f.model,
    expiresAtMs: f.deadline, now: Date.now, ledger, requestId: id('b') };
  for (const modelScope of [old.model, { ...f.model }]) assert.throws(() => semanticPacket(result, 'web_read_public_content', { ...options, modelScope }));
  assert.throws(() => semanticPacket({ ...result, evidence: { ...evidence } }, 'web_read_public_content', options));
  const packet = semanticPacket(result, 'web_read_public_content', options);
  assert.equal(packet.hostReceipt.kind, 'public_content_read'); assert.equal(packet.publicContent.untrustedContent, true);
  assert.equal(packet.publicContent.goalVerified, false); assert.equal(packet.publicContent.modelUpload, false);
  assert.equal(packet.expiresAtMs, packet.hostReceipt.expiresAtMs); assert.equal(packet.expiresAtMs, packet.publicContent.expiresAtMs);
  assert.throws(() => semanticPacket(result, 'web_read_public_content', { ...options, requestId: id('c') }));
  f.network.revoke(); old.network.revoke();
});

test('source excerpt selection is branded, index-only, same current document and lifetime', async () => {
  const f = await scopes(5, true), ledger = new Map();
  const binding = { pageId: id('b'), documentId: id('c'), generation: 1, url: URL };
  const evidence = createPublicContentEvidence(f.network, binding, { ok: true, title: 'Guide',
    blocks: [{ kind: 'p', text: '<img onerror=unsafe> public excerpt' }, { kind: 'p', text: 'Second excerpt' }],
    coverage: 'visible-main-blocks', truncated: false }, Date.now());
  const packet = semanticPacket({ ok: true, evidence, binding }, 'web_read_public_content', {
    networkScope: f.network, modelScope: f.model, expiresAtMs: f.deadline, now: Date.now, ledger, requestId: id('b') });
  const options = { packet, ledger, networkScope: f.network, modelScope: f.model, generation: 1, now: Date.now };
  const selection = { sourceRef: packet.hostReceipt.ref, blockIndices: [0, 1] };
  const answer = selectSourceExcerpts(selection, options);
  assert.equal(answer.source.url, URL); assert.equal(answer.excerpts[0].text, packet.publicContent.blocks[0].text);
  assert.equal(answer.goalVerified, false); assert(Object.isFrozen(answer.excerpts));
  for (const bad of [{ ...selection, sourceRef: id('f') }, { ...selection, text: 'Model invented prose' },
    { ...selection, url: 'https://evil.org/' }, { ...selection, blockIndices: [] }, { ...selection, blockIndices: [true] },
    { ...selection, blockIndices: [0, 0] }, { ...selection, blockIndices: [1, 0] }, { ...selection, blockIndices: [2] },
    { ...selection, blockIndices: [0, 1, 2, 3, 4, 5, 6] }]) assert.throws(() => selectSourceExcerpts(bad, options));
  for (const extra of [{ packet: { ...packet } }, { generation: 2 }, { ledger: new Map() }, { modelScope: { ...f.model } },
    { now: () => packet.expiresAtMs }, { now: () => packet.publicContent.capturedAtMs - 1 }])
    assert.throws(() => selectSourceExcerpts(selection, { ...options, ...extra }));
  f.network.revoke(); assert.throws(() => selectSourceExcerpts(selection, options));
});

for (const condition of ['fresh', 'changed-document', 'expired-source', 'cancelled', 'changed-recipient', 'recipient-during-probe'])
test('final source presentation rechecks document, time, cancellation and recipient: ' + condition, async () => {
  const f = await scopes(5, true), signal = new AbortController(); let initial, read, offset = 0, polls = 0, probeChanged = false;
  const binding = { pageId: id('b'), documentId: id('c'), generation: 1, url: URL };
  const coordinator = createWebCoordinator({ now: () => Date.now() + offset,
    getBackend: () => ({ origin: 'http://127.0.0.1:18181', token: 'synthetic-token', epoch: 'answer-fixture' }),
    fetchImpl: async (url, options) => {
      const op = url.split('/').at(-1);
      if (op === 'recipient') return response({ ok: true, recipient: (condition === 'changed-recipient' && polls === 2) || probeChanged ? { ...recipient, revision: 'b'.repeat(64) } : recipient });
      if (op === 'start') { initial = JSON.parse(options.body).initial; return response({ ok: true }); }
      if (op === 'respond') { read = JSON.parse(options.body).result; return response({ ok: true }); }
      if (op === 'next') {
        if (polls++ === 0) return response({ ok: true, known: true, settling: true, result: null,
          event: { requestId: id('b'), kind: 'tool', sequence: 2, tool: 'web_read_public_content', args: {}, generation: 1, thinking: '' } });
        return response({ ok: true, known: true, settling: false, event: null, result: { ok: true, coordination: {
          version: 1, outcome: 'partial', goalVerified: false, plan: { goal: TASK, route: 'browser-semantic', planRevision: 1,
            nextDecision: 'finish', missingInformation: [], subgoals: [{ id: 'read', title: '读取段落', tool: 'web_read_public_content', successCriteria: 'public_content_read' }] },
          facts: [initial.hostReceipt, read.hostReceipt], subgoals: [{ id: 'read', evidenceRefs: [read.hostReceipt.ref] }],
          answerSelection: { sourceRef: read.hostReceipt.ref, blockIndices: [0] }, modelSummary: 'invented success' } } });
      }
      throw Error('unexpected operation');
    } });
  const task = coordinator.run({ request: { task: TASK, maxSteps: 5, maxDurationSeconds: 30 }, requestId: id('a'),
    networkScope: f.network, modelScope: f.model, recipient, signal: signal.signal, expiresAtMs: f.deadline,
    initial: { ok: true, outcome: 'document_loaded', generation: 1, url: URL },
    invoke: async () => ({ ok: true, binding, evidence: createPublicContentEvidence(f.network, binding, { ok: true, title: 'Guide',
      blocks: [{ kind: 'p', text: 'Actual source words' }], coverage: 'visible-main-blocks', truncated: false }, Date.now()) }),
    verifyDocument: async () => { if (condition === 'expired-source') offset = 15000;
      if (condition === 'cancelled') signal.abort();
      if (condition === 'recipient-during-probe') probeChanged = true;
      return { ok: true, generation: condition === 'changed-document' ? 2 : 1, url: URL }; } });
  if (condition === 'fresh') { const result = await task;
    assert.equal(result.coordination.answer.excerpts[0].text, 'Actual source words'); assert.equal(result.goalVerified, false);
    assert.doesNotMatch(JSON.stringify(result), /invented success|sourceRef|sha256/);
  } else await assert.rejects(task);
  assert.equal(coordinator.isBusy(), false); f.network.revoke();
});

test('changed actual recipient after native read stops before any content respond', async () => {
  const f = await scopes(5, true); let changed = false, uploaded = false;
  const binding = { pageId: id('b'), documentId: id('c'), generation: 1, url: URL };
  let evidence;
  const coordinator = createWebCoordinator({ getBackend: () => ({ origin: 'http://127.0.0.1:18181', token: 'synthetic-token', epoch: 'read-fixture' }),
    fetchImpl: async (url, options) => {
      const op = url.split('/').at(-1);
      if (op === 'recipient') return response({ ok: true, recipient: changed ? { ...recipient, revision: 'b'.repeat(64) } : recipient });
      if (op === 'start') return response({ ok: true });
      if (op === 'respond') { uploaded = /publicContent/.test(options.body); return response({ ok: true }); }
      if (op === 'next') return response({ ok: true, known: true, settling: true, result: null,
        event: { requestId: id('b'), kind: 'tool', sequence: 2, tool: 'web_read_public_content', args: {}, generation: 1, thinking: '' } });
      return response({ ok: true, known: true, settling: false, event: null, result: null });
    } });
  await assert.rejects(coordinator.run({ request: { task: TASK, maxSteps: 5, maxDurationSeconds: 30 }, requestId: id('a'),
    networkScope: f.network, modelScope: f.model, recipient, initial: { ok: true, outcome: 'document_loaded', generation: 1, url: URL },
    invoke: async () => { evidence = createPublicContentEvidence(f.network, binding, { ok: true, title: 'Guide',
      blocks: [{ kind: 'p', text: 'Never uploaded' }], coverage: 'visible-main-blocks', truncated: false }, Date.now());
      changed = true; return { ok: true, evidence, binding }; }, signal: new AbortController().signal, expiresAtMs: f.deadline }), error => {
        assert.deepEqual(readWebCoordinationFailure(error), { code: 'web_recipient_changed', stage: 'tool_dispatch' }); return true;
      });
  assert.equal(uploaded, false); assert.equal(coordinator.isBusy(), false);
  releasePublicContentEvidence(evidence); f.network.revoke();
});
test('semantic serialization discards DOM/value/searchbox/screenshot and brands host receipt', async () => {
  const { network, deadline } = await scopes(), ledger = new Map();
  const result = { ok: true, generation: 1, url: URL, snapshotRef: id('e'), expiresAtMs: Date.now() + 12000,
    html: 'private-html', observation: 'private-image', elements: [
      { ref: 1, kind: 'link', name: 'guide', ambiguous: false, value: 'private-value' },
      { ref: 2, kind: 'searchbox', name: 'private-field', ambiguous: false }] };
  const packet = semanticPacket(result, 'web_observe', { networkScope: network, expiresAtMs: deadline, now: Date.now, ledger, requestId: id('b') });
  assert.deepEqual(packet.elements, [{ ref: 1, kind: 'link', name: 'guide' }]);
  assert.doesNotMatch(JSON.stringify(packet), /private|html|observation"/);
  assert.equal(packet.hostReceipt.source, 'electron-main');
  assert.throws(() => semanticPacket(result, 'web_observe', { networkScope: network, expiresAtMs: deadline, now: Date.now, ledger, requestId: id('b') }));
  network.revoke();
});
test('private final ledger refuses forged receipts and cannot turn model success into verified goal', async () => {
  const { network, deadline } = await scopes(), ledger = new Map();
  const packet = semanticPacket({ ok: true, generation: 1, url: URL, outcome: 'document_loaded' }, 'web_navigate', {
    networkScope: network, expiresAtMs: deadline, now: Date.now, ledger, requestId: id('a') });
  const raw = { ok: true, coordination: { version: 1, goalVerified: false, outcome: 'partial', modelSummary: '已登录并全部成功',
    plan: { goal: TASK, route: 'browser-semantic', planRevision: 1, missingInformation: [], nextDecision: 'finish',
      subgoals: [{ id: 'load', title: '读取文档', tool: 'web_navigate', successCriteria: 'goal_verified' }] },
    facts: [packet.hostReceipt], subgoals: [{ id: 'load', evidenceRefs: [packet.hostReceipt.ref], status: 'goal_verified' }] } };
  const final = finishWebCoordination(raw, { task: TASK, ledger, generation: 1, now: Date.now });
  assert.equal(final.outcome, 'partial'); assert.equal(final.goalVerified, false);
  assert.equal(final.coordination.subgoals[0].status, 'document_loaded'); assert.doesNotMatch(final.text, /已登录/);
  assert.throws(() => finishWebCoordination({ ...raw, coordination: { ...raw.coordination,
    facts: [{ ...packet.hostReceipt, ref: id('f') }] } }, { task: TASK, ledger, generation: 1, now: Date.now }));
  assert.throws(() => finishWebCoordination({ ...raw, coordination: { ...raw.coordination,
    subgoals: [...raw.coordination.subgoals, { id: 'foreign', evidenceRefs: [] }] } }, { task: TASK, ledger, generation: 1, now: Date.now }));
  network.revoke();
});
test('host refuses model consent before launching browser and keeps default absent-runtime gate', async () => {
  const f = managerFixture(); let reads = 0, runs = 0;
  const host = createWebTaskHost({ managerFactory: () => f.manager, current: () => true, confirm: async () => true,
    coordinator: { recipient: async () => { reads++; return recipient; }, run: async () => { runs++; }, isBusy: () => false, diagnostics: () => ({}) },
    confirmModel: async () => false });
  const result = await host.run({ requestId: id('a'), url: URL, expiresAtMs: Date.now() + 30000,
    request: { protocolVersion: 2, mode: 'operate', task: TASK, maxSteps: 5, maxDurationSeconds: 30 } });
  assert.equal(result.code, 'cancelled'); assert.equal(reads, 1); assert.equal(runs, 0); assert.deepEqual(f.calls, []);
  assert.equal(host.isBusy(), false);
  const absent = createWebTaskHost({ current: () => true, coordinator: { isBusy: () => false } });
  assert.equal(absent.status().reason, 'runtime_unavailable');
});
function response(raw) { const bytes = Buffer.from(JSON.stringify(raw)); let done = false;
  return { status: 200, body: { getReader: () => ({ read: async () => done ? { done: true } : (done = true, { done: false, value: bytes }), cancel: async () => {} }) } }; }

for (const code of ['web_model_failed', 'web_protocol_denied', 'web_budget_exceeded', 'web_time_limit',
  'web_model_empty', 'web_model_multiple_calls', 'web_model_arguments_json', 'web_model_turn_denied',
  'web_plan_denied', 'web_initial_receipt_denied', 'web_progress_denied', 'web_permission_denied',
  'web_action_denied', 'web_tool_receipt_denied', 'web_selection_denied', 'web_session_protocol_denied',
  'web_execution_uncertain', 'web_configuration_denied', 'web_coordinator_stopped', 'cancelled', ...Object.keys(PLAN_FAILURE_MESSAGES)])
  test('R3l backend settled failure retains only finite diagnostic: ' + code, async () => {
    const { network, model, deadline } = await scopes(), operations = [];
    const coordinator = createWebCoordinator({ getBackend: () => ({ origin: 'http://127.0.0.1:18181', token: 'synthetic-token', epoch: 'fixture' }),
      fetchImpl: async url => {
        const op = url.split('/').at(-1); operations.push(op);
        if (op === 'start') return response({ ok: true });
        if (op === 'next') return response({ ok: true, known: true, settling: false, event: null,
          result: { ok: false, code, goalVerified: false } });
        throw Error('must_not_retry_or_fetch_recipient');
      } });
    await assert.rejects(coordinator.run({ request: { task: TASK, maxSteps: 5, maxDurationSeconds: 30 }, requestId: id('a'),
      networkScope: network, modelScope: model, recipient, initial: { ok: true, outcome: 'document_loaded', generation: 1, url: URL },
      invoke: async () => { throw Error('must_not_execute'); }, signal: new AbortController().signal, expiresAtMs: deadline }), error => {
        assert.deepEqual(readWebCoordinationFailure(error), { code, stage: 'bridge_poll' });
        assert.equal(error.message, 'web_coordination_failed'); return true;
      });
    assert.deepEqual(operations, ['start', 'next']); assert.equal(coordinator.isBusy(), false);
    assert.equal(model.diagnostics().pending, false); network.revoke();
  });

test('R3l arbitrary backend error detail and counterfeit diagnostics are not exposed', async () => {
  const { network, model, deadline } = await scopes();
  assert.equal(readWebCoordinationFailure({ message: 'web_model_failed', code: 'web_model_failed', stage: 'bridge_poll' }), null);
  const secret = 'synthetic-secret-page-query-token';
  const coordinator = createWebCoordinator({ getBackend: () => ({ origin: 'http://127.0.0.1:18181', token: 'synthetic-token', epoch: 'fixture' }),
    fetchImpl: async url => response(url.endsWith('/start') ? { ok: true } : { ok: true, known: true, settling: false,
      event: null, result: { ok: false, code: secret, error: secret, goalVerified: false } }) });
  await assert.rejects(coordinator.run({ request: { task: TASK, maxSteps: 5, maxDurationSeconds: 30 }, requestId: id('a'),
    networkScope: network, modelScope: model, recipient, initial: { ok: true, outcome: 'document_loaded', generation: 1, url: URL },
    invoke: async () => {}, signal: new AbortController().signal, expiresAtMs: deadline }), error => {
      assert.deepEqual(readWebCoordinationFailure(error), { code: 'web_coordinator_stopped', stage: 'bridge_poll' });
      assert(!JSON.stringify(readWebCoordinationFailure(error)).includes(secret)); assert(!String(error).includes(secret)); return true;
    });
  assert.equal(coordinator.isBusy(), false); network.revoke();
});

test('R3l recipient HTTP rejection is distinguished without reading provider/error response body', async () => {
  const coordinator = createWebCoordinator({ getBackend: () => ({ origin: 'http://127.0.0.1:18181', token: 'synthetic-token', epoch: 'fixture' }),
    fetchImpl: async () => ({ status: 503, get body() { throw Error('secret_body_must_not_be_read'); } }) });
  await assert.rejects(coordinator.recipient({ signal: new AbortController().signal, expiresAtMs: Date.now() + 30000 }), error => {
    assert.deepEqual(readWebCoordinationFailure(error), { code: 'web_backend_rejected', stage: 'recipient' }); return true;
  });
});

for (const code of ['web_model_failed', 'web_model_empty', 'web_model_multiple_calls', 'web_model_arguments_json',
  'web_model_turn_denied', 'web_plan_denied', 'web_initial_receipt_denied', 'web_progress_denied',
  'web_permission_denied', 'web_action_denied', 'web_tool_receipt_denied', 'web_selection_denied', 'web_session_protocol_denied',
  ...Object.keys(PLAN_FAILURE_MESSAGES)])
test('host displays and logs fixed post-navigation failure and closes the session once: ' + code, async () => {
  const f = managerFixture(), logs = [], published = [];
  const coordinator = createWebCoordinator({ getBackend: () => ({ origin: 'http://127.0.0.1:18181', token: 'synthetic-token', epoch: 'fixture' }),
    fetchImpl: async url => {
      const op = url.split('/').at(-1);
      return response(op === 'recipient' ? { ok: true, recipient } : op === 'start' ? { ok: true }
        : { ok: true, known: true, settling: false, event: null, result: { ok: false, code, goalVerified: false } });
    } });
  const host = createWebTaskHost({ coordinator, managerFactory: () => f.manager, current: () => true,
    confirm: async () => true, confirmModel: async () => true, onFailure: value => logs.push(value), publish: (...args) => published.push(args) });
  const result = await host.run({ requestId: id('a'), url: URL, expiresAtMs: Date.now() + 30000,
    request: { protocolVersion: 2, mode: 'operate', task: '在独立受控浏览器查看 ' + URL, maxSteps: 5, maxDurationSeconds: 30 } });
  assert.equal(result.code, code); assert.equal(result.goalVerified, false);
  assert(result.error.includes('阶段：bridge_poll；错误码：' + code));
  if (Object.hasOwn(PLAN_FAILURE_MESSAGES, code)) assert(result.error.includes(PLAN_FAILURE_MESSAGES[code]));
  assert.match(result.error, /浏览器会随本次任务结束关闭/);
  assert.equal(logs.length, 1); const failureLog = logs[0];
  assert.equal(failureLog.stage, 'bridge_poll'); assert.equal(failureLog.code, code); assert.equal(failureLog.steps, 1);
  // R5 per-stage timing rides along on every failure payload; pin its shape and the key set.
  assert(Array.isArray(failureLog.stageDurations));
  assert(failureLog.stageDurations.every(row => typeof row.stage === 'string' && row.durationMs > 0));
  // Required keys must exist; per-code optional fields (tlsReason/responseReason/readCheck/questionStatus) may also ride along.
  for (const key of ['code', 'stage', 'steps', 'stageDurations']) assert(Object.hasOwn(failureLog, key), 'missing ' + key);
  assert.deepEqual(f.calls, ['navigate', 'close']); assert.equal(host.isBusy(), false);
  assert.equal(published.at(-1)[1], result.error);
});
test('unknown provider settlement is sticky and only actual backend exit settles retained permit', async () => {
  const { network, model, deadline } = await scopes(); let polls = 0, cancelled = false;
  const coordinator = createWebCoordinator({ getBackend: () => ({ origin: 'http://127.0.0.1:18181', token: 'synthetic-token', epoch: 'fixture' }),
    fetchImpl: async (url, options) => {
      const op = url.split('/').at(-1);
      if (op === 'recipient') return response({ ok: true, recipient });
      if (op === 'start' || op === 'respond') return response({ ok: true });
      if (op === 'next' && polls++ === 0) return response({ ok: true, known: true, settling: true, result: null,
        event: { requestId: id('b'), kind: 'permit', sequence: 1, tool: '', args: {}, generation: 1, thinking: '' } });
      if (op === 'cancel') cancelled = true;
      throw Error('unknown synthetic provider');
    } });
  await assert.rejects(coordinator.run({ request: { task: TASK, maxSteps: 5, maxDurationSeconds: 30 }, requestId: id('a'),
    networkScope: network, modelScope: model, recipient, initial: { ok: true, outcome: 'document_loaded', generation: 1, url: URL },
    invoke: async () => { throw Error('no tool'); }, signal: new AbortController().signal, expiresAtMs: deadline }));
  assert(cancelled); assert.equal(coordinator.isBusy(), true); assert.equal(model.diagnostics().pending, true);
  coordinator.backendExited('other'); assert.equal(coordinator.isBusy(), true);
  coordinator.backendExited('fixture'); assert.equal(coordinator.isBusy(), false); assert.equal(model.diagnostics().pending, false);
  network.revoke();
});
// This case drives a real Python loop, so it needs the development venv. Skip it explicitly
// (with a visible reason) instead of throwing ENOENT on a clean checkout: a hard failure
// here reads as "the project is broken" when only the local environment is missing.
const bridgeVenvConfig = path.join(path.resolve(__dirname, '..'), 'engine', '.venv', 'pyvenv.cfg');
const bridgeVenvMissing = !fs.existsSync(bridgeVenvConfig);
const bridgeCases = [[false, false, false, 'none'], [true, false, false, 'none'], [false, true, false, 'none'], [false, false, true, 'none'],
  ...['receipt-future', 'receipt-expired', 'receipt-generation', 'receipt-replayed'].map(fault => [false, false, false, fault])];
for (const [publicContent, searchResults, formDraft, fault] of bridgeCases) test('main host and actual Python loop bridge interoperate, publicContent=' + publicContent + ',searchResults=' + searchResults + ',formDraft=' + formDraft + ',fault=' + fault, { timeout: 30000, skip: bridgeVenvMissing && 'engine/.venv (pyvenv.cfg) is required for the real Python loop bridge' }, async () => {
  const root = path.resolve(__dirname, '..'), venv = path.join(root, 'engine', '.venv');
  const cfg = fs.readFileSync(path.join(venv, 'pyvenv.cfg'), 'utf8');
  const home = /^home\s*=\s*(.+)$/m.exec(cfg)[1].trim(), python = path.join(home, 'python.exe');
  assert(fs.existsSync(python), 'development Python runtime required for bridge interoperability test');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'web-bridge-synthetic-'));
  // One explicit logical receipt clock in both synthetic runtimes. Real parent,
  // service deadline, model scope, asyncio and request timers remain unchanged.
  // Windows Date.now and Python time.time need not agree at sub-ms boundaries.
  const receiptTime = Date.now(), receiptNow = () => receiptTime;
  const apiToken = 'synthetic-web-fixture-token';
  const program = String.raw`
import asyncio, ast, hmac, json, os, socket, sys, threading
from pathlib import Path
import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from core import config, computer_model_config, computer_web_service, computer_assist_agent as agent, desktop_tool_model, owned_draft_service, computer_task_state, computer_web_protocol
config.BASE_URL='https://synthetic.provider.org/v1'; config.VISION_MODEL='synthetic-tools'; config.API_KEY='not-real'
agent.llm.usage.budget=lambda:0
receipt_time=int(os.environ['WEB_FIXTURE_RECEIPT_TIME'])
original_state_factory=computer_web_protocol.browser_task_state
def fixture_state(goal,**kwargs):
 return original_state_factory(goal,now_ms=lambda:receipt_time,**kwargs)
computer_web_protocol.browser_task_state=fixture_state
# Synthetic-process diagnostics only: observe the validator's actual clock read,
# never replace its value, accept an invalid receipt or print user/page fields.
trace_count=0
def trace_receipt(stage, name, result, generation, accepted, now=None, error=None, replayed=None):
 global trace_count
 if trace_count>=20: return
 trace_count+=1
 receipt=result.get('hostReceipt',{}) if isinstance(result,dict) else {}
 capture=receipt.get('capturedAtMs'); expiry=receipt.get('expiresAtMs')
 numeric=lambda value:type(value) in (int,float)
 bounded=lambda value:round(max(-60001,min(60001,value)),3)
 row={'stage':stage,'tool':name if name in computer_task_state.WEB_TOOLS else 'unknown','accepted':accepted,
      'packetGeneration':result.get('generation') if isinstance(result,dict) and type(result.get('generation')) is int and 0<=result['generation']<=40 else None,
      'expectedGeneration':generation if type(generation) is int and 0<=generation<=40 else None,
      'receiptGenerationMatches':receipt.get('generation')==generation,
      'referenceReplayed':replayed,
      'captureFuture':capture>now if numeric(capture) and numeric(now) else None,
      'expired':now>=expiry if numeric(expiry) and numeric(now) else None,
      'captureAgeMs':bounded(now-capture) if numeric(capture) and numeric(now) else None,
      'ttlMs':bounded(expiry-capture) if numeric(capture) and numeric(expiry) else None}
 if error is not None:
  frames=[]; tb=error.__traceback__
  while tb:
   if tb.tb_frame.f_code.co_name in {'validate_web_packet','accept','record'}: frames.append({'function':tb.tb_frame.f_code.co_name,'line':tb.tb_lineno})
   tb=tb.tb_next
  row['failureFrames']=frames[-3:]
 print('WEB_RECEIPT_FIXTURE '+json.dumps(row,allow_nan=False),file=sys.stderr,flush=True)
original_accept=computer_web_service.ComputerWebContext.accept
def observed_accept(self,name,result,generation,arguments=None):
 try:
  accepted=original_accept(self,name,result,generation,arguments)
 except Exception as error:
  trace_receipt('accept',name,result,generation,False,error=error); raise
 trace_receipt('accept',name,result,generation,True)
 return accepted
computer_web_service.ComputerWebContext.accept=observed_accept
original_record=computer_task_state.ComputerTaskState.record
def observed_record(self,name,result,generation):
 clock=self._now_ms; observed=[]
 replayed=isinstance(result.get('hostReceipt'),dict) and result['hostReceipt'].get('ref') in self._refs
 def read_now():
  value=clock(); observed.append(value); return value
 self._now_ms=read_now
 try:
  returned=original_record(self,name,result,generation)
 except Exception as error:
  trace_receipt('record',name,result,generation,False,observed[-1] if observed else None,error,replayed); raise
 else:
  trace_receipt('record',name,result,generation,True,observed[-1] if observed else None,replayed=replayed)
  return returned
 finally: self._now_ms=clock
computer_task_state.ComputerTaskState.record=observed_record
number=0; read_enabled=os.environ['WEB_FIXTURE_CONTENT']=='1'; search_enabled=os.environ['WEB_FIXTURE_SEARCH']=='1'; draft_enabled=os.environ['WEB_FIXTURE_DRAFT']=='1'
async def synthetic(messages, tools, **kwargs):
 global number
 number+=1
 print('WEB_MODEL_FIXTURE '+str(number),file=sys.stderr,flush=True)
 if draft_enabled:
  assert '临时页面副本' in messages[0]['content']
  assert not {'web_follow','web_observe','web_read_public_content','web_read_search_results','computer_click'} & {row['function']['name'] for row in tools}
  if number==1:
   name='computer_update_plan'; args={'goal':'在独立受控浏览器制作本地表单草稿 https://docs.github.com/ 标题填写合成草稿','route':'browser-semantic','planRevision':1,'missingInformation':[],'nextDecision':'observe','subgoals':[{'id':'load','title':'获取副本','tool':'web_navigate','successCriteria':'document_loaded'},{'id':'fields','title':'观察字段','tool':'web_observe_draft','successCriteria':'draft_fields_observed'},{'id':'fill','title':'填写草稿','tool':'web_fill_draft','successCriteria':'local_draft_filled'}]}
  elif number==2: name='web_observe_draft'; args={}
  elif number==3:
   observed=next(json.loads(row['content']) for row in messages if row['role']=='tool' and json.loads(row['content']).get('tool')=='web_observe_draft')
   assert observed['elements']==[{'ref':1,'kind':'draft-field','name':'标题'}]
   name='web_fill_draft'; args={'snapshotRef':observed['snapshotRef'],'ref':1,'text':'合成草稿🐳'}
  else:
   assert 'web_fill_draft' not in {row['function']['name'] for row in tools}
   return {'content':'只在临时副本核验，不提交'}
  assert name in {row['function']['name'] for row in tools}
  return {'content':'普通草稿步骤','tool_calls':[{'id':'fixture','type':'function','function':{'name':name,'arguments':json.dumps(args)}}]}
 if search_enabled:
  if number==1:
   assert 'computer_update_plan' not in {row['function']['name'] for row in tools}
   assert '程序已建立基础计划' in messages[0]['content']
   assert [row['role'] for row in messages]==['system','user']
   name='web_read_search_results'; args={}
  else:
   read=next(json.loads(row['content']) for row in messages if row['role']=='tool' and json.loads(row['content']).get('tool')=='web_read_search_results')
   assert read['searchResults']['query']=='公开文档 鲸🐳' and read['searchResults']['results'][0]['snippet']=='合成摘要鲸🐳'
   assert read['searchResults']['externalNavigation'] is False
   return {'content':json.dumps({'searchSelection':{'sourceRef':read['hostReceipt']['ref'],'resultIndices':[0]}})}
  assert name in {row['function']['name'] for row in tools}
  assert not {'web_observe','web_follow','web_read_public_content'} & {row['function']['name'] for row in tools}
  return {'content':'公开计划','tool_calls':[{'id':'fixture','type':'function','function':{'name':name,'arguments':json.dumps(args)}}]}
 if number==(7 if read_enabled else 6):
  if read_enabled:
   values=[json.loads(row['content']) for row in messages if row['role']=='tool']
   body=next(row['publicContent'] for row in values if row.get('tool')=='web_read_public_content')
   assert body['blocks'][0]['text']=='合成可见段落鲸🐳' and body['untrustedContent'] is True
   read=next(row for row in values if row.get('tool')=='web_read_public_content')
   return {'content':json.dumps({'answerSelection':{'sourceRef':read['hostReceipt']['ref'],'blockIndices':[0]}})}
  return {'content':'模型称全部成功'}
 if number==1:
  name='computer_update_plan'; args={'goal':'查看公开链接','route':'browser-semantic','planRevision':1,'missingInformation':[],'nextDecision':'observe','subgoals':[{'id':'load','title':'获取文档','tool':'web_navigate','successCriteria':'document_loaded'},{'id':'see','title':'观察链接','tool':'web_observe','successCriteria':'observation_available'},{'id':'ask','title':'补充范围','tool':'web_ask_user','successCriteria':'information_answered'},{'id':'follow','title':'查看链接','tool':'web_follow','successCriteria':'document_loaded'}]}
 elif number in (2,4): name='web_observe'; args={}
 elif number==3: name='web_ask_user'; args={'question':'哪个范围？','choices':['入门部分','详细部分']}
 elif number==6: name='web_read_public_content'; args={}
 else: name='web_follow'; args={'snapshotRef':'e'*48,'ref':1}
 if read_enabled and number==1: args['subgoals'].append({'id':'body','title':'读取段落','tool':'web_read_public_content','successCriteria':'public_content_read'})
 return {'content':'公开计划','tool_calls':[{'id':'fixture','type':'function','function':{'name':name,'arguments':json.dumps(args)}}]}
lock=threading.Lock()
service=computer_web_service.ComputerWebService(acquire=lambda:lock.acquire(False),release=lock.release,model_call=synthetic)
source=Path('engine/plugins/desktop_app.py'); tree=ast.parse(source.read_text(encoding='utf-8'))
names={'_authorized','_error','_computer_web_recipient','_computer_web_bridge'}
scope={'Request':Request,'JSONResponse':JSONResponse,'hmac':hmac,'_APP_TOKEN':os.environ['WEB_FIXTURE_TOKEN'],'computer_model_config':computer_model_config,'owned_draft_service':owned_draft_service,'desktop_tool_model':desktop_tool_model,'_WEB_COMPUTER_SERVICE':service}
exec(compile(ast.Module(body=[node for node in tree.body if isinstance(node,(ast.FunctionDef,ast.AsyncFunctionDef)) and node.name in names],type_ignores=[]),str(source),'exec'),scope)
app=FastAPI()
app.add_api_route('/app/api/computer/web/recipient',scope['_computer_web_recipient'],methods=['GET'])
app.add_api_route('/app/api/computer/web/{operation}',scope['_computer_web_bridge'],methods=['POST'])
async def main():
 sock=socket.socket(); sock.bind(('127.0.0.1',0)); sock.listen(16)
 server=uvicorn.Server(uvicorn.Config(app,log_level='error'))
 serving=asyncio.create_task(server.serve(sockets=[sock]))
 print(sock.getsockname()[1],flush=True)
 await asyncio.to_thread(sys.stdin.readline)
 service.shutdown(); server.should_exit=True
 await serving
asyncio.run(main())
`;
  const child = spawn(python, ['-u', '-c', program], { cwd: root, windowsHide: true,
    env: { ...process.env, PYTHONPATH: [path.join(root, 'engine'), path.join(venv, 'Lib', 'site-packages')].join(path.delimiter),
      BOT_DATA_DIR: path.join(temp, 'data'), BOT_ENV_FILE: path.join(temp, '.env'), WEB_FIXTURE_TOKEN: apiToken,
      WEB_FIXTURE_CONTENT: publicContent ? '1' : '0', WEB_FIXTURE_SEARCH: searchResults ? '1' : '0', WEB_FIXTURE_DRAFT: formDraft ? '1' : '0', WEB_FIXTURE_RECEIPT_TIME: String(receiptTime) }, stdio: ['pipe', 'pipe', 'pipe'] });
  const childClose=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk.toString(); });
  try {
    const port = await new Promise((resolve, reject) => {
      let text = ''; const timer = setTimeout(() => reject(Error('fixture startup timeout: ' + stderr)), 8000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(Error('fixture exited ' + code + ': ' + stderr)); });
      child.stdout.on('data', chunk => { text += chunk.toString(); const match = /^(\d+)\r?\n/.exec(text);
        if (match) { clearTimeout(timer); resolve(Number(match[1])); } });
    });
    const origin = 'http://127.0.0.1:' + port; let injected = 0, initialRef, originalExpiry;
    const coordinator = createWebCoordinator({ now: receiptNow, getBackend: () => ({ origin, token: apiToken, epoch: String(child.pid) }),
      fetchImpl: async (url, options) => {
        assert.equal(new globalThis.URL(url).origin, origin); // only this test's own loopback
        if (options?.body) {
          const body = JSON.parse(options.body);
          if (url.endsWith('/start')) {
            initialRef = body.initial.hostReceipt.ref; originalExpiry = body.expiresAtMs;
            assert(originalExpiry<=requestedExpiry);assert(originalExpiry>Date.now());
            assert.equal(body.maxSteps,7);assert.equal(body.maxDurationSeconds,20);
          }
          if (url.endsWith('/respond') && body.result?.tool === 'web_follow' && fault !== 'none') {
            injected++;
            if (fault === 'receipt-future') body.result.hostReceipt.capturedAtMs = receiptTime + 1;
            if (fault === 'receipt-expired') body.result.hostReceipt.expiresAtMs = receiptTime;
            if (fault === 'receipt-generation') body.result.hostReceipt.generation = 1;
            if (fault === 'receipt-replayed') body.result.hostReceipt.ref = initialRef;
            options = { ...options, body: JSON.stringify(body) };
          }
        }
        return globalThis.fetch(url, options);
      } });
    let f, elapsed = 0; const proposals = [], views = [], questions = [];
    const clarification = createComputerClarifications({ publish: q => {
      if (q) { questions.push(q); queueMicrotask(() => clarification.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[0].ref })); }
    } });
    const host = createWebTaskHost({ now: () => Date.now() + elapsed, managerFactory: options => { f = managerFixture({ ...options, now: receiptNow }); return f.manager; }, current: () => true, coordinator,
      clarify: (args, scope) => clarification.ask(args, scope), publishView: value => views.push(value),
      confirm: async p => { proposals.push(p); return true; }, confirmModel: async p => { proposals.push(p); return true; },
      confirmDraft: async p => { proposals.push(p); return true; },
      ...(publicContent ? { confirmContent: async p => { proposals.push(p); return true; } } : {}),
      ...(searchResults ? { confirmSearchResults: async p => { proposals.push(p); return true; } } : {}) });
    const requestedExpiry=Date.now()+20000;
    const result = await host.run({ requestId: id('a'), url: searchResults ? 'https://www.bing.com/' : URL,
      ...(formDraft ? { formDraft: true } : {}), ...(searchResults ? { search: { path: '/search', query: '公开文档 鲸🐳' } } : {}), expiresAtMs: requestedExpiry,
      request: { protocolVersion: 2, mode: 'operate', task: formDraft ? '在独立受控浏览器制作本地表单草稿 https://docs.github.com/ 标题填写合成草稿'
        : searchResults ? '帮我用Bing搜索 公开文档 鲸🐳' : TASK, maxSteps: 7, maxDurationSeconds: 20 } });
    const receiptTrace=stderr.split(/\r?\n/).filter(line=>line.startsWith('WEB_RECEIPT_FIXTURE ')).map(line=>JSON.parse(line.slice('WEB_RECEIPT_FIXTURE '.length)));
    const modelCalls=stderr.split(/\r?\n/).filter(line=>line.startsWith('WEB_MODEL_FIXTURE ')).map(line=>Number(line.slice('WEB_MODEL_FIXTURE '.length)));
    console.log('WEB_BRIDGE_RECEIPTS '+JSON.stringify({publicContent,searchResults,formDraft,fault,injected,modelCalls:modelCalls.at(-1),originalDeadlineRetained:originalExpiry<=requestedExpiry,trace:receiptTrace}));
    assert(receiptTrace.length>0&&receiptTrace.length<=20);
    assert(Buffer.byteLength(JSON.stringify(receiptTrace))<=12000);
    const traceFields=['stage','tool','accepted','packetGeneration','expectedGeneration','receiptGenerationMatches','referenceReplayed','captureFuture','expired','captureAgeMs','ttlMs'];
    for(const row of receiptTrace){
      assert.deepEqual(Object.keys(row).filter(key=>key!=='failureFrames').sort(),traceFields.toSorted());
      assert(['accept','record'].includes(row.stage));assert(['web_navigate','web_observe','web_ask_user','web_follow','web_read_public_content','web_read_search_results','web_observe_draft','web_fill_draft'].includes(row.tool));
      for(const key of ['captureAgeMs','ttlMs'])assert(row[key]===null||Number.isFinite(row[key])&&Math.abs(row[key])<=60001);
      if(row.failureFrames){assert(row.failureFrames.length<=3);assert(row.failureFrames.every(frame=>['accept','record','validate_web_packet'].includes(frame.function)&&Number.isSafeInteger(frame.line)&&frame.line>0&&frame.line<10000));}
    }
    assert.doesNotMatch(JSON.stringify(receiptTrace),/docs\.github|synthetic.provider|hostReceipt|snapshotRef|private-value|合成/);
    if (fault !== 'none') {
      assert.equal(injected,1); assert.equal(result.ok,false); assert.equal(result.code,'web_tool_receipt_denied'); assert.equal(result.goalVerified,false);
      assert.equal(host.isBusy(),false); assert.equal(f.calls.at(-1),'close'); assert.equal(f.calls.filter(v=>v==='follow').length,1);
      assert.equal(modelCalls.at(-1),5); const denied=receiptTrace.filter(row=>row.accepted===false); assert.equal(denied.length,1);
      assert.equal(denied[0].stage,'record'); assert.equal(denied[0].tool,'web_follow'); assert(denied[0].failureFrames.some(row=>row.function==='record'));
      if(fault==='receipt-future')assert.equal(denied[0].captureAgeMs,-1);
      if(fault==='receipt-expired')assert.equal(denied[0].expired,true);
      if(fault==='receipt-generation')assert.equal(denied[0].receiptGenerationMatches,false);
      if(fault==='receipt-replayed')assert.equal(denied[0].referenceReplayed,true);
      return;
    }
    assert.equal(injected,0);assert(receiptTrace.every(row=>row.accepted));assert.equal(result.ok, true, JSON.stringify(result) + stderr); assert.equal(result.outcome, 'partial'); assert.equal(result.goalVerified, false);
    assert.deepEqual(f.calls, formDraft ? ['navigate', 'draft-observe', 'draft-fill', 'close'] : searchResults ? ['navigate', 'search-read', 'invalidate', 'close'] : ['navigate', 'observe', 'invalidate', 'invalidate', 'observe', 'follow', ...(publicContent ? ['read', 'invalidate'] : []), 'close']); assert.equal(host.isBusy(), false);
    assert.deepEqual(proposals.map(p => p.operation), ['web-document-requests', ...(formDraft ? ['web-local-form-draft'] : []), 'web-semantic-model-upload', ...(searchResults ? ['web-bing-results-local-read'] : publicContent ? ['web-public-content-local-read'] : [])]);
    const modelProposal = proposals.find(p => p.operation === 'web-semantic-model-upload');
    assert.equal(modelProposal.publicContent, publicContent);
    assert.equal(modelProposal.screenshots, false); assert.equal(result.coordination.planRevision, 1);
    assert.equal(result.coordination.subgoals.at(-1).status, formDraft ? 'local_draft_filled' : searchResults ? 'search_results_read' : publicContent ? 'public_content_read' : 'document_loaded');
    assert.equal(questions.length, searchResults || formDraft ? 0 : 1); assert.equal(clarification.state(), null);
    if (!searchResults && !formDraft) assert(views.some(value => value?.phase === 'waiting')); assert.equal(views.at(-1).phase, 'partial');
    if (formDraft) {
      assert.equal(views.at(-1).draft.rows[0].text, '合成草稿🐳');
      assert.match(result.text, /未同步网站、未提交/);
      assert.ok(require('../ui/computer-public-plan-ui').normalize(views.at(-1)));
      host.cancel(); assert.equal(host.publicState(), null);
    }
    assert.doesNotMatch(JSON.stringify(views), /模型称全部成功|private-value|snapshotRef|hostReceipt|sourceRef/);
    if (publicContent) { assert.equal(views.at(-1).answer.excerpts[0].text, '合成可见段落鲸🐳');
      elapsed = 15000; assert.equal(host.publicState().answer, undefined);
      host.cancel(); assert.equal(host.publicState(), null); }
    if (searchResults) {
      assert.equal(proposals[1].searchResults, true); assert.equal(proposals[1].searchLimits.query, '公开文档 鲸🐳');
      assert.equal(views.at(-1).answer.kind, 'bing-search-results'); assert.equal(views.at(-1).answer.results[0].url, URL);
      const rendererView = require('../ui/computer-public-plan-ui').normalize(views.at(-1));
      assert(rendererView, '落地在 cn.bing.com 的搜索答案必须能被展示端接受');
      assert.equal(rendererView.answer.results[0].snippet, '合成摘要鲸🐳');
      // Landing on the regional host is accepted, but the source the user is shown stays the
      // approved canonical query address - never the redirect target.
      assert.equal(rendererView.answer.source.url, f.target());
      assert.ok(!JSON.stringify(views).includes('cn.bing.com'), '跳转目标不得随证据外传');
      assert.equal(rendererView.answer.externalNavigation, false); assert.equal(rendererView.goalVerified, false);
      assert.match(result.text, /源站未打开/); elapsed = 15000; assert.equal(host.publicState().answer, undefined);
      host.cancel(); assert.equal(host.publicState(), null);
    }
  } finally {
    let forced=false;
    if (child.exitCode === null) { child.stdin.end('\n'); await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]); }
    if (child.exitCode === null) { forced=true;child.kill(); await once(child, 'exit'); }
    const closed=await childClose;
    console.log('WEB_BRIDGE_EXIT '+JSON.stringify({publicContent,searchResults,formDraft,fault,actualClose:true,code:closed.code,signal:closed.signal,forced}));
    assert.equal(forced,false);assert.equal(closed.code,0);assert.equal(closed.signal,null);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
