'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const { createWebTaskHost } = require('./computer-web-task-host');
const { createComputerTaskEntry } = require('./computer-task-entry');
const { resolveComputerIntent } = require('./computer-intent-router');
const { computerTaskCapabilities } = require('./computer-capabilities');
const { isWebRequestScope, webDocumentTarget } = require('./computer-web-request-scope');
const { publicContentProposal } = require('./computer-web-public-content');
const { bingResultsProposal } = require('./computer-web-bing-search');
const { carryTlsFailure, tlsFailure } = require('./computer-web-tls-diagnostic');
const { tagResponseFailure } = require('./computer-web-response-diagnostic');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const url = 'https://example.com/', token = n => n.toString(16).padStart(48, '0');
const turn = () => new Promise(resolve => setImmediate(resolve));

test('draft routing is explicit; missing instructions never fall back to native control or accept a forged flag', async () => {
  const task = '在独立受控浏览器制作本地表单草稿 https://example.com/ 标题填写合成草稿';
  assert.deepEqual(resolveComputerIntent(task), { kind: 'browser-semantic', url, formDraft: true });
  assert.equal(resolveComputerIntent('在独立受控浏览器制作本地表单草稿 https://example.com/').kind, 'needs-information');
  assert.equal(resolveComputerIntent('在独立受控浏览器制作本地表单草稿 http://example.com/ 标题').kind, 'needs-information');
  const h = fixture();
  assert.equal((await h.host.run(envelope({ formDraft: true }))).code, 'invalid_request');
  assert.equal((await h.host.run(envelope({ request: { ...envelope().request, task } }))).code, 'invalid_request');
  assert.equal(h.proposals.length, 0); assert.equal(h.calls.length, 0);
  assert.equal((await h.host.run(envelope({ request: { ...envelope().request, task: null } }))).code, 'invalid_request');
});

test('declining draft permission prevents browser preparation, model upload and agent execution', async () => {
  let model = 0, prepared = 0, draft = 0;
  const h = fixture({ coordinator: { isBusy: () => false, recipient: async () => { throw Error('must_not_reach_model'); } },
    confirmDraft: async () => { draft++; return false; }, confirmModel: async () => { model++; return true; },
    managerFactory: () => ({ diagnostics: () => ({ reason: 'ready', activeSlots: 0, nativePending: 0 }),
      prepare: async () => { prepared++; }, dispose: async () => ({ ok: true }) }) });
  const request = { ...envelope().request, task: '在独立受控浏览器制作本地表单草稿 https://example.com/ 标题填写合成草稿' };
  const result = await h.host.run(envelope({ request, formDraft: true }));
  assert.equal(result.code, 'cancelled'); assert.equal(draft, 1); assert.equal(model, 0); assert.equal(prepared, 0);
  assert.equal(h.host.isBusy(), false);
});

test('R3l unbranded errors and failing diagnostic sink do not leak content or block cleanup', async () => {
  const seen = [], secret = 'synthetic-secret-task-page-provider';
  const h = fixture({ localCoordinator: async () => { throw { message: secret, code: 'web_model_failed', stage: secret }; },
    onFailure: value => { seen.push(value); throw Error(secret); } });
  const result = await h.host.run(envelope());
  assert.equal(result.code, 'browser_task_stopped'); assert.equal(result.goalVerified, false);
  assert(!JSON.stringify(result).includes(secret));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].stage, 'local_coordination'); assert.equal(seen[0].code, 'browser_task_stopped'); assert.equal(seen[0].steps, 1);
  assert(Array.isArray(seen[0].stageDurations));
  for (const key of ['code', 'stage', 'steps', 'stageDurations']) assert(Object.hasOwn(seen[0], key), 'missing ' + key);
  assert.equal(h.calls.filter(row => row[0] === 'close').length, 1); assert.equal(h.host.isBusy(), false);
});
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function envelope(patch = {}) { return { requestId: token(1), url, expiresAtMs: Date.now() + 100000,
  request: { protocolVersion: 2, mode: 'operate', task: '在独立受控浏览器查看 ' + url, maxSteps: 10, maxDurationSeconds: 120 }, ...patch }; }
function fixture(options = {}) {
  const calls = [], proposals = [], published = []; let managerPending = 0, slot = 0, liveScope;
  const state = { current: true, busy: false, time: Date.now() };
  const manager = { diagnostics: () => ({ reason: 'ready', activeSlots: slot, nativePending: managerPending }),
    prepare: async scope => {
      assert.equal(isWebRequestScope(scope), true); liveScope = scope; slot = 1;
      return { navigate: async args => { calls.push(['navigate', args]); return { ok: true, outcome: 'document_loaded', goalVerified: false }; },
        observe: async () => { calls.push(['observe']); return { ok: true, elements: [], observationOnly: true }; },
        follow: async args => { calls.push(['follow', args]); return { ok: true, goalVerified: false }; },
        close: async () => { calls.push(['close']); slot = 0; return { ok: true }; } };
    }, dispose: async () => { slot = 0; return { ok: true }; } };
  const host = createWebTaskHost({ managerFactory: () => manager, current: () => state.current, busy: () => state.busy,
    now: () => state.time, confirm: async proposal => { proposals.push(proposal); return true; },
    localCoordinator: async () => {}, publish: (...args) => published.push(args), ...options });
  return { host, manager, state, proposals, calls, published, scope: () => liveScope,
    pending: value => { managerPending = value; } };
}

test('uncertain cleanup downgrades a frozen coordinator success before caller delivery and removes result contents', async () => {
  let slot = 0; const published = [], views = [];
  const host = createWebTaskHost({ current: () => true, confirm: async () => true, confirmModel: async () => true,
    publish: (...args) => published.push(args), publishView: value => views.push(value),
    coordinator: { isBusy: () => false, recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64) }),
      run: async () => Object.freeze({ ok: true, outcome: 'partial', goalVerified: false,
        text: 'unsettled-preview-must-not-escape', coordination: { planRevision: 0, nextDecision: 'finish', subgoals: [], missingInformation: [] } }) },
    managerFactory: () => ({ diagnostics: () => ({ reason: slot ? 'cleanup_failed' : 'ready', activeSlots: slot, nativePending: slot }),
      prepare: async () => { slot = 1; return {
        navigate: async () => ({ ok: true, generation: 1, url, outcome: 'document_loaded' }),
        close: async () => ({ ok: false }),
      }; }, dispose: async () => ({ ok: false }) }) });
  const result = await host.run(envelope());
  assert.equal(result.ok, false); assert.equal(result.code, 'browser_cleanup_uncertain');
  assert.equal(result.coordination, undefined); assert.doesNotMatch(JSON.stringify(result), /unsettled-preview/);
  assert.equal(views.at(-1), null); assert.equal(published.at(-1)[0], 'uncertain');
  assert.equal(host.isBusy(), true); assert.equal((await host.run(envelope({ requestId: token(2) }))).ok, false);
});

test('uncertain cleanup also downgrades local-only navigation without a model coordinator', async () => {
  const base = fixture();
  const h = fixture({ managerFactory: () => ({ ...base.manager, prepare: async scope => {
    const session = await base.manager.prepare(scope); return { ...session, close: async () => { await session.close(); return { ok: false }; } };
  } }) });
  const result = await h.host.run(envelope()); assert.equal(result.ok, false);
  assert.equal(result.code, 'browser_cleanup_uncertain'); assert.equal(result.coordination, undefined);
});

test('known exit wait is reported as pending, never partial success, until the same original slot settles', async () => {
  const base = fixture();
  const h = fixture({ managerFactory: () => ({ ...base.manager, prepare: async scope => {
    const session = await base.manager.prepare(scope); return { ...session, close: async () => ({ ok: false, pending: true }) };
  } }) });
  const result = await h.host.run(envelope());
  assert.equal(result.ok, false); assert.equal(result.code, 'browser_cleanup_pending');
  assert.equal(h.host.publicState(), null); assert.equal(h.host.isBusy(), true);
  assert.equal((await h.host.run(envelope({ requestId: token(2) }))).ok, false);
  assert.equal(base.calls.filter(row => row[0] === 'navigate').length, 1);
});

test('late native settlement updates the workspace automatically without reviving a result or action', async () => {
  for (const failed of [false, true]) {
    let slot = 0, settled, nativeFailed = false; const statuses = [];
    const host = createWebTaskHost({ current: () => true, confirm: async () => true, localCoordinator: async () => {},
      publish: status => statuses.push(status), managerFactory: options => { settled = options.onSettled; return {
        diagnostics: () => ({ reason: nativeFailed ? 'cleanup_failed' : 'ready', activeSlots: slot, nativePending: slot }),
        prepare: async () => { slot = 1; return { navigate: async () => ({ ok: true, outcome: 'document_loaded' }), close: async () => ({ ok: false, pending: true }) }; },
        dispose: async () => ({ ok: true }),
      }; } });
    const result = await host.run(envelope()); assert.equal(result.code, 'browser_cleanup_pending');
    assert.equal(statuses.at(-1), 'stopping'); slot = 0; nativeFailed = failed; settled();
    assert.equal(host.isBusy(), false); assert.equal(statuses.at(-1), failed ? 'uncertain' : 'stopped');
    assert.equal(host.publicState().phase, failed ? 'uncertain' : 'stopped');
    assert.equal(host.publicState().draft, undefined); assert.equal(result.ok, false); assert.equal(result.coordination, undefined);
  }
});

test('task entry does not overwrite an already settled exit with a stale stopping or failure status', async () => {
  for (const stillPending of [false, true]) {
    let nativeBusy = false; const statuses = [];
    const entry = createComputerTaskEntry({ now: Date.now, routingEnabled: () => true, browserUnavailable: () => false,
      busy: () => false, unavailable: () => false, enabled: () => true, readPolicy: () => ({ revision: 'x' }), publish: status => statuses.push(status),
      semanticBrowser: { isBusy: () => nativeBusy, cancel() {}, run: async () => {
        nativeBusy = stillPending; return { ok: false, code: 'browser_cleanup_pending', error: 'synthetic cleanup wait', goalVerified: false };
      } } });
    const raw = envelope(); await entry.prepareTask({ requestId: raw.requestId, request: { ...raw.request, protocolVersion: 3 } });
    assert.equal(statuses.at(-1), stillPending ? 'stopping' : 'stopped');
  }
});
test('a repeated public-content read in the same task asks only once (efficiency, 2026-10-14)', async () => {
  // 与搜索结果读取同一模式：同任务内批准一次即覆盖后续同档读取（额度与只读约束仍由授权层把关）。
  const base = fixture();
  const asks = [], outcomes = [];
  const h = fixture({
    confirmModel: async () => true,
    confirmContent: async () => { asks.push(true); return true; },
    coordinator: { isBusy: () => false,
      recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org',
        model: 'synthetic-tools', revision: 'a'.repeat(64) }),
      run: async () => ({ ok: true, status: 'partial', outcome: 'partial',
        documentOutcome: 'document_loaded', goalVerified: false, text: '已停止' }) },
    managerFactory: inner => ({ ...base.manager,
      prepare: async scope => {
        const session = await base.manager.prepare(scope);
        // 非搜索任务才会启用 publicContent 通道（host.js "recipient" 分支的 publicContent 条件）。
        outcomes.push(await inner.contentConfirm({}, {}));
        outcomes.push(await inner.contentConfirm({}, {}));
        return session;
      } }),
  });
  const result = await h.host.run(envelope());
  assert.equal(result.ok, true);
  assert.equal(asks.length, 1, 'the same task must ask at most once');
  assert.deepEqual(outcomes, [true, true], 'the cached approval still allows the second read');
});

test('a repeated search-results read in the same task asks only once (efficiency, 2026-10-14)', async () => {
  // 用户批准的效率改造：同一任务内"读取搜索结果"这一档批准一次即覆盖后续同档读取；
  // 每任务 2 次的额度、只读范围、不回传外站等约束仍由授权层把关。任务结束即失效。
  const base = fixture();
  const asks = [], outcomes = [];
  const h = fixture({
    confirmModel: async () => true,
    confirmSearchResults: async () => { asks.push(true); return true; },
    // 搜索任务的 modelScope 只有在 coordinator 存在时才会建立（host.js "recipient" 分支），
    // 否则 first searchConfirm 会在 allowsSearchResults() 前置检查处直接返回 false。
    coordinator: { isBusy: () => false,
      recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org',
        model: 'synthetic-tools', revision: 'a'.repeat(64) }),
      run: async () => ({ ok: true, status: 'partial', outcome: 'partial',
        documentOutcome: 'document_loaded', goalVerified: false, text: '已停止' }) },
    managerFactory: inner => ({ ...base.manager,
      prepare: async scope => {
        const session = await base.manager.prepare(scope);
        // 任务此刻已持有 run 与 modelScope：借 prepare 驱动两次同档读取。
        outcomes.push(await inner.searchConfirm({}, {}));
        outcomes.push(await inner.searchConfirm({}, {}));
        return session;
      } }),
  });
  const result = await h.host.run(bingEnvelope());
  assert.equal(result.ok, true);
  assert.equal(asks.length, 1, 'the same task must ask at most once');
  assert.deepEqual(outcomes, [true, true], 'the cached approval still allows the second read');
});

test('cached read consent cannot survive scope expiry or host revocation and never grants the other read tier', async () => {
  for (const search of [false, true]) for (const change of ['expiry', 'revoke']) {
    const base = fixture(), outcomes = []; let asks = 0, callbacks;
    const own = search ? 'searchConfirm' : 'contentConfirm', other = search ? 'contentConfirm' : 'searchConfirm';
    const h = fixture({ now: () => base.state.time, current: () => base.state.current,
      confirmModel: async () => true,
      ...(search ? { confirmSearchResults: async () => { asks++; return true; } }
        : { confirmContent: async () => { asks++; return true; } }),
      coordinator: { isBusy: () => false,
        recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org',
          model: 'synthetic-tools', revision: 'a'.repeat(64) }),
        run: async () => { throw Error('revoked task must not reach model'); } },
      managerFactory: inner => {
        callbacks = inner;
        return { ...base.manager, prepare: async scope => {
          const session = await base.manager.prepare(scope);
          outcomes.push(await inner[own]({}, {}));
          outcomes.push(await inner[other]({}, {}));
          if (change === 'expiry') base.state.time += 200000; else base.state.current = false;
          outcomes.push(await inner[own]({}, {}));
          return session;
        } };
      } });
    const result = await h.host.run(search ? bingEnvelope() : envelope());
    assert.equal(result.ok, false); assert.deepEqual(outcomes, [true, false, false]); assert.equal(asks, 1);
    assert.equal(await callbacks[own]({}, {}), false); assert.equal(asks, 1);
  }
});

test('read consent is task-local: a new request must ask again even on the same host', async () => {
  const base = fixture(); let asks = 0;
  const h = fixture({ confirmModel: async () => true, confirmContent: async () => { asks++; return true; },
    coordinator: { isBusy: () => false,
      recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org',
        model: 'synthetic-tools', revision: 'a'.repeat(64) }),
      run: async () => ({ ok: true, status: 'partial', outcome: 'partial',
        documentOutcome: 'document_loaded', goalVerified: false, text: '已停止' }) },
    managerFactory: inner => ({ ...base.manager, prepare: async scope => {
      const session = await base.manager.prepare(scope);
      assert.equal(await inner.contentConfirm({}, {}), true);
      assert.equal(await inner.contentConfirm({}, {}), true); return session;
    } }) });
  assert.equal((await h.host.run(envelope())).ok, true); await turn();
  assert.equal((await h.host.run(envelope({ requestId: token(99) }))).ok, true);
  assert.equal(asks, 2);
});

test('combined task consent removes the extra local read dialog only after explicit bounded model approval', async () => {
  for (const search of [true, false]) for (const approved of [true, false]) {
    const base = fixture(), proposals = [], reads = []; let localAsks = 0, preparations = 0;
    const h = fixture({ combineReadConsent: true,
      confirmModel: async p => { proposals.push(p); return approved; },
      confirmContent: async () => { localAsks++; return true; }, confirmSearchResults: async () => { localAsks++; return true; },
      coordinator: { isBusy: () => false,
        recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org',
          model: 'synthetic-tools', revision: 'a'.repeat(64) }),
        run: async () => ({ ok: true, status: 'partial', outcome: 'partial',
          documentOutcome: 'document_loaded', goalVerified: false, text: '已停止' }) },
      managerFactory: inner => ({ ...base.manager, prepare: async scope => {
        preparations++; const session = await base.manager.prepare(scope);
        const own = search ? 'searchConfirm' : 'contentConfirm', other = search ? 'contentConfirm' : 'searchConfirm';
        const target = { pageId: token(20), documentId: token(21), generation: 1,
          url: search ? webDocumentTarget(scope, 'search') : url };
        const proposal = search ? bingResultsProposal(scope, target) : publicContentProposal(scope, target);
        assert.ok(proposal);
        assert.equal(await inner[own](proposal, { signal: AbortSignal.abort() }), false);
        reads.push(await inner[own](proposal, {}), await inner[own](proposal, {}), await inner[other](proposal, {}));
        for (const change of [{}, { ...proposal, input: true }, { ...proposal, maxChars: 99999 },
          { ...proposal, url: 'https://unapproved.example/' }, { ...proposal, requestId: token(91) },
          { ...proposal, expiresAtMs: proposal.expiresAtMs + 1 }, { ...proposal, approved: true }]) {
          assert.equal(await inner[own](change, {}), false);
        }
        return session;
      } }) });
    const result = await h.host.run(search ? bingEnvelope() : envelope());
    assert.equal(result.ok, approved); assert.equal(proposals.length, 1);
    assert.equal(proposals[0].localRead, true); assert.equal(proposals[0].input, false); assert.equal(proposals[0].screenshots, false);
    assert.equal(preparations, approved ? 1 : 0); assert.equal(localAsks, 0);
    assert.deepEqual(reads, approved ? [true, true, false] : []);
  }
});

test('background task consent preserves network/model/input isolation and refuses without launching', async () => {
  const h = fixture({ browserVisibility: 'background' });
  const result = await h.host.run(envelope());
  assert.equal(result.ok, true); assert.equal(result.goalVerified, false);
  assert.equal(h.proposals[0].visibleBrowser, false);
  for (const key of ['modelUpload', 'input', 'cookies', 'existingBrowserProfile']) assert.equal(h.proposals[0][key], false);
  const denied = fixture({ browserVisibility: 'background', confirm: async () => false });
  assert.equal((await denied.host.run(envelope())).ok, false);
  assert.equal(denied.calls.length, 0); assert.equal(denied.host.isBusy(), false);
  assert.throws(() => fixture({ browserVisibility: 'silent' }), /invalid_browser_visibility/);
});
const tool = (sequence, name = 'web_observe', args = {}) => ({ requestId: token(sequence + 100), sequence, tool: name, args });
function emptyTerminal(host, phase) {
  assert.deepEqual(host.publicState(), { version: 1, phase, goalVerified: false, planRevision: 0,
    nextDecision: 'finish', subgoals: [], missingInformation: [] });
}

const bingEnvelope = () => envelope({ url: 'https://www.bing.com/', search: { path: '/search', query: '公开资料' },
  request: { protocolVersion: 2, mode: 'operate', task: '帮我用Bing搜索 公开资料', maxSteps: 10, maxDurationSeconds: 120 } });

function slowSearchExitFixture({ pendingClose = true } = {}) {
  const idle = deferred(), entered = deferred(), views = [], states = [], timers = [];
  let slot = 0, failed = false, settled, closes = 0, models = 0, reads = 0, current = true, clock = Date.now();
  const answer = { kind: 'bing-search-results', coverage: 'visible-bing-organic-results', untrustedContent: true, goalVerified: false,
    externalNavigation: false, query: '公开资料', source: { title: 'Owned result', url: 'https://www.bing.com/search?' + new URLSearchParams({ q: '公开资料' }),
      generation: 1, capturedAtMs: clock }, expiresAtMs: clock + 15000,
    results: [{ rank: 1, title: 'Owned result', snippet: 'OWNED_VERIFIED_SUMMARY', url: 'https://playwright.dev/' }] };
  const host = createWebTaskHost({ current: () => current, now: () => clock, confirm: async () => true,
    confirmModel: async () => true, confirmSearchResults: async () => true,
    publishView: value => views.push(value), publish: (...value) => states.push(value),
    preparationClock: { setTimer(fn, ms) { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer(timer) { timer.cleared = true; } },
    coordinator: { isBusy: () => false, recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64) }),
      run: async () => { models++; return Object.freeze({ ok: true, outcome: 'partial', goalVerified: false,
        coordination: { planRevision: 1, nextDecision: 'finish', subgoals: [], missingInformation: [], answer } }); } },
    managerFactory: options => { settled = options.onSettled; return {
      diagnostics: () => ({ reason: failed ? 'cleanup_failed' : 'ready', activeSlots: slot, nativePending: slot }),
      whenIdle: () => { entered.resolve(); return idle.promise; },
      prepare: async () => { slot = 1; return {
        navigate: async () => { reads++; return { ok: true, generation: 1, url: answer.source.url, outcome: 'document_loaded', goalVerified: false }; },
        close: async () => { closes++;
          if (!pendingClose) { entered.resolve(); return idle.promise; }
          return { ok: false, pending: true };
        },
      }; }, dispose: async () => ({ ok: !slot && !failed }),
    }; },
  });

  return { host, entered: entered.promise, views, states, answer, timers,
    advance(ms) { clock += ms; }, hide() { current = false; },
    finish(ok = true) { slot = 0; failed = !ok; idle.resolve({ ok }); settled(); },
    counts: () => ({ closes, models, reads }),
    start: patch => host.run({ ...bingEnvelope(), ...patch }),
  };
}

test('user cancellation during a normal close also discards the already verified search answer', async () => {
  const h = slowSearchExitFixture({ pendingClose: false }), pending = h.start(); await h.entered;
  h.host.cancel(); h.finish(); const result = await pending;
  assert.equal(result.code, 'cancelled'); assert.equal(result.coordination, undefined);
  assert(!h.views.some(value => value?.answer)); assert.equal(h.host.isBusy(), false);
  assert.deepEqual(h.counts(), { closes: 1, models: 1, reads: 1 });
});

test('normal verified search waits for the same slow exit, stays busy and delivers the original still-fresh summary once', async () => {
  const h = slowSearchExitFixture(); let returned = false;
  const pending = h.start().then(value => { returned = true; return value; }); await h.entered;
  assert.equal(returned, false); assert.equal(h.host.isBusy(), true);
  assert.equal(h.host.publicState().phase, 'stopping'); assert.equal(h.host.publicState().answer, undefined);
  assert.equal((await h.host.run(bingEnvelope())).code, 'browser_busy');
  h.advance(2800); h.finish(); const result = await pending;
  assert.equal(result.ok, true); assert.equal(result.goalVerified, false);
  assert.equal(result.code, 'web_search_results_read'); assert.equal(result.outcome, 'partial');
  assert.equal(h.states.at(-1)[0], 'search_results');
  assert.equal(h.host.publicState().phase, 'partial'); assert.equal(h.host.publicState().answer.expiresAtMs, h.answer.expiresAtMs);
  assert.equal(h.host.publicState().answer.results[0].snippet, 'OWNED_VERIFIED_SUMMARY');
  assert.equal(h.views.filter(value => value?.answer).length, 1);
  assert.deepEqual(h.counts(), { closes: 1, models: 1, reads: 1 }); assert.equal(h.host.isBusy(), false); h.host.cancel();
});

for (const phase of ['cancel', 'evidence-expiry', 'task-expiry', 'hidden', 'failed-exit'])
  test('slow verified-search exit never revives an old result after ' + phase, async () => {
    const h = slowSearchExitFixture(), pending = h.start(phase === 'task-expiry' ? { expiresAtMs: Date.now() + 10000 } : {});
    await h.entered;
    if (phase === 'cancel') h.host.cancel();
    else if (phase.endsWith('expiry')) {
      h.advance(phase === 'task-expiry' ? 11000 : 16000);
      assert.equal(h.timers.at(-1).cleared, undefined); h.timers.at(-1).fn();
    } else if (phase === 'hidden') { h.hide(); h.finish(); }
    else h.finish(false);
    const result = await pending;
    assert.equal(result.ok, false); assert.equal(result.goalVerified, false);
    assert.equal(result.code, { cancel: 'cancelled', 'evidence-expiry': 'web_source_expired_or_changed',
      'task-expiry': 'time_limit', hidden: 'browser_task_stopped', 'failed-exit': 'browser_cleanup_uncertain' }[phase]);
    assert.equal(result.coordination, undefined); assert(!JSON.stringify(result).includes('OWNED_VERIFIED_SUMMARY'));
    assert(!h.states.some(([phase]) => phase === 'search_results'));
    if (['cancel', 'evidence-expiry', 'task-expiry'].includes(phase)) {
      assert.equal(h.host.isBusy(), true); assert.equal((await h.host.run(bingEnvelope())).code, 'browser_busy'); h.finish();
      await new Promise(resolve => setImmediate(resolve));
    }
    assert(!h.views.some(value => value?.answer)); assert.deepEqual(h.counts(), { closes: 1, models: 1, reads: 1 });
    assert.equal(h.host.isBusy(), false);
  });

test('actual task entry preserves finite search/cancel/not-sent/uncertain labels after browser settlement', async () => {
  const cases = [
    [{ ok: true, code: 'web_search_results_read', outcome: 'partial', goalVerified: false }, 'search_results'],
    [{ ok: false, code: 'site_transaction_cancelled', goalVerified: false }, 'cancelled'],
    [{ ok: false, code: 'site_transaction_not_sent', goalVerified: false }, 'stopped'],
    [{ ok: false, code: 'site_transaction_uncertain', goalVerified: false }, 'uncertain'],
    [{ ok: false, code: 'browser_cleanup_uncertain', goalVerified: false }, 'uncertain'],
    [{ ok: false, code: 'site_input_uncertain', goalVerified: false }, 'uncertain'],
  ];
  for (const [result, expected] of cases) {
    const statuses = [];
    const entry = createComputerTaskEntry({ now: Date.now, routingEnabled: () => true, browserUnavailable: () => false,
      busy: () => false, unavailable: () => false, enabled: () => true, readPolicy: () => ({ revision: 'x' }),
      publish: value => statuses.push(value), semanticBrowser: { isBusy: () => false, cancel() {}, run: async () => result } });
    const raw = envelope();
    const actual = await entry.prepareTask({ requestId: raw.requestId, request: { ...raw.request, protocolVersion: 3 } });
    assert.equal(actual.code, result.code); assert.equal(statuses.at(-1), expected);
  }
});

// The stub is the renderer's only explanation for "the evidence window closed before the task
// ended". If the strip timer (meant for live answers only) ever consumed a stub, the card would
// silently vanish instead of saying why - exactly the failure mode this round was built against.
test('R3 an already-expired answer is downgraded to a content-free stub that no timer strips', async () => {
  const timings = [];
  const h = fixture({ confirmModel: async proposal => { h.proposals.push(proposal); return true; },
    // The search model path is gated on a dedicated search-results consent (host.js "recipient"
    // branch): without it the run short-circuits before the coordinator is ever consulted.
    confirmSearchResults: async proposal => { h.proposals.push(proposal); return true; },
    // Successful runs must emit the approved per-stage timing too - the R5/R6 baseline is
    // collected from ordinary runs, which previously logged nothing at all.
    onTiming: value => timings.push(value),
    coordinator: { isBusy: () => false,
      recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org',
        model: 'synthetic-tools', revision: 'a'.repeat(64) }),
      run: async options => {
        const coordination = { planRevision: 1, nextDecision: 'finish', subgoals: [], missingInformation: [],
          answer: { kind: 'bing-search-results', coverage: 'visible-bing-organic-results', untrustedContent: true,
            goalVerified: false, source: { title: '过期来源', url: 'https://www.bing.com/search?q=' + encodeURIComponent('公开'),
              generation: 1, capturedAtMs: h.state.time - 20000 }, query: '公开', externalNavigation: false,
            expiresAtMs: h.state.time - 5000,
            results: [{ rank: 1, title: '旧标题', url: 'https://docs.github.com/', snippet: '旧摘要' }] } };
        options.onProgress(coordination);
        // The fixture clock is frozen by default; stage durations are differences between
        // marks on that clock, so advance it once or every stage measures as 0ms.
        h.state.time += 250;
        // The terminal publication re-uses the coordination result, so the expiry path is
        // exercised twice: mid-task (onProgress) and after cleanup (terminal show).
        return { ok: true, status: 'partial', outcome: 'partial', documentOutcome: 'document_loaded',
          goalVerified: false, text: '已停止', coordination };
      } } });
  const result = await h.host.run(bingEnvelope());
  assert.equal(result.ok, true);
  // Timing arrived exactly once, structural only, with at least the navigation stage measured.
  assert.equal(timings.length, 1);
  assert.equal(typeof timings[0].steps, 'number');
  assert(Array.isArray(timings[0].stageDurations) && timings[0].stageDurations.length > 0);
  for (const row of timings[0].stageDurations) {
    assert(typeof row.stage === 'string' && Number.isFinite(row.durationMs) && row.durationMs >= 0);
  }
  assert(!JSON.stringify(timings).includes('公开资料'), '计时不得携带任务文本');
  // No content rides along, and advancing far past any would-be deadline cannot remove it.
  // The event loop must actually turn: a regressed guard schedules a 1ms (NaN) timer, and this
  // assertion is only a real guard if that timer had the chance to fire.
  assert.deepEqual(h.host.publicState().answer, { kind: 'bing-search-results', expired: true });
  await new Promise(resolve => setTimeout(resolve, 5));
  h.state.time += 60000;
  assert.deepEqual(h.host.publicState().answer, { kind: 'bing-search-results', expired: true });
});

for (const branded of [true, false]) test('R3t host only publishes privately branded response reason, branded=' + branded, async () => {
  const events = [], h = fixture({ onFailure: value => { events.push(value); throw Error('SECRET sink'); },
    localCoordinator: () => assert.fail('initial refusal must not reach model') });
  const prepare = h.manager.prepare;
  h.manager.prepare = async scope => ({ ...await prepare(scope), navigate: async () => {
    const answer = { ok: false, code: 'navigation_uncertain', networkCode: 'response_denied',
      responseReason: 'encoding_gzip', httpStatus: 200, error: 'SECRET cookie', goalVerified: false };
    return branded ? tagResponseFailure(answer, 'encoding_gzip', 200) : answer;
  } });
  const result = await h.host.run(bingEnvelope()); assert.equal(result.code, 'web_response_denied');
  assert.equal(result.error.includes('gzip'), branded); assert.equal(result.error.includes('HTTP 200'), branded);
  assert.equal(result.error.includes('临时浏览器已随任务停止关闭'), branded);
  assert.equal(events.length, 1); assert.equal(events[0].stage, 'initial_navigation');
  assert.equal(events[0].code, 'web_response_denied'); assert.equal(events[0].steps, 1);
  if (branded) { assert.equal(events[0].responseReason, 'encoding_gzip'); assert.equal(events[0].httpStatus, 200); }
  assert(Array.isArray(events[0].stageDurations));
  assert.doesNotMatch(JSON.stringify([result, events]), /SECRET|cookie/);
  assert.equal(h.calls.filter(row => row[0] === 'close').length, 1); assert.equal(h.host.isBusy(), false);
  emptyTerminal(h.host, 'uncertain');
});

test('R3r owner publishes private TLS category and fixed explanation; forged fields never affect presentation', async () => {
  for (const branded of [true, false]) {
    const events = [], h = fixture({ onFailure: value => events.push(value), localCoordinator: () => { throw Error('must not call model'); } });
    const prepare = h.manager.prepare;
    h.manager.prepare = async scope => ({ ...await prepare(scope), navigate: async () => {
      const answer = { ok: false, code: 'navigation_uncertain', networkCode: 'dns_alidns_failed',
        tlsReason: 'connection_reset', message: 'SECRET issuer', goalVerified: false };
      return branded ? carryTlsFailure(answer, tlsFailure('tls_error', 'connection_reset')) : answer;
    } });
    const result = await h.host.run(bingEnvelope()); assert.equal(result.code, 'web_dns_alidns_failed');
    assert.equal(result.error.includes('连接被重置'), branded); assert.doesNotMatch(JSON.stringify(result), /SECRET|issuer/);
    assert.equal(events[0].tlsReason, branded ? 'connection_reset' : undefined); assert.equal(events[0].stage, 'initial_navigation');
    assert.equal(h.calls.filter(row => row[0] === 'close').length, 1); assert.equal(h.host.isBusy(), false);
  }
});

for (const networkCode of ['dns_denied', 'dns_failed', 'dns_alidns_denied', 'dns_alidns_failed', 'dns_alidns_timeout', 'proxy_denied', 'private-error-with-credentials'])
  test('owner publishes a bounded actionable network failure and never calls coordinator: ' + networkCode, async () => {
    const forbidden = () => { throw Error('must_not_retry_or_call_model'); };
    const h = fixture({ localCoordinator: forbidden });
    const prepare = h.manager.prepare;
    h.manager.prepare = async scope => ({ ...await prepare(scope), navigate: async args => {
      h.calls.push(['navigate', args]); return { ok: false, code: 'navigation_uncertain', networkCode, goalVerified: false };
    } });
    const result = await h.host.run(bingEnvelope());
    assert.equal(result.ok, false); assert.equal(result.goalVerified, false);
    assert.equal(result.code, networkCode.startsWith('private-') ? 'web_tool_stopped' : 'web_' + networkCode);
    if (networkCode === 'dns_denied') assert.match(result.error, /Fake-IP.*Clash/);
    assert.doesNotMatch(JSON.stringify(result), /private-error-with-credentials/);
    assert.equal(h.calls.filter(row => row[0] === 'navigate').length, 1);
    assert.equal(h.host.isBusy(), false); emptyTerminal(h.host, 'uncertain');
    assert.equal(h.published.at(-1)[1], result.error);
  });
test('Bing task routes confirmed exact search without agent, app discovery or external navigation', async () => {
  const forbidden = () => { throw Error('must not call models or another coordinator'); };
  const h = fixture({ coordinator: { recipient: forbidden, run: forbidden, isBusy: () => false }, confirmModel: forbidden, localCoordinator: forbidden });
  const result = await h.host.run(bingEnvelope()); assert(result.ok); assert.equal(result.goalVerified, false); assert.equal(result.outcome, 'partial');
  assert.deepEqual(h.calls, [['navigate', { mode: 'search' }], ['close']]);
  assert.equal(h.proposals[0].search.query, '公开资料'); assert.equal(h.proposals[0].searchURL, 'https://www.bing.com/search?q=%E5%85%AC%E5%BC%80%E8%B5%84%E6%96%99');
  assert.equal(h.proposals[0].modelUpload, false); assert.equal(h.host.isBusy(), false); emptyTerminal(h.host, 'partial');
});
test('Bing host denies caller-supplied search, path, origin, omission and task changes before native consent', async () => {
  for (const change of [raw => { raw.search.query = 'changed'; }, raw => { raw.search.path = '/other'; }, raw => { raw.url = url; },
    raw => { delete raw.search; }, raw => { raw.search.extra = 'value'; }, raw => { raw.request.task = '查看文档'; }]) {
    const raw = bingEnvelope(), h = fixture(); change(raw); assert.equal((await h.host.run(raw)).ok, false); assert.equal(h.proposals.length, 0); assert.equal(h.calls.length, 0);
  }
});
test('real entry derives Bing query internally and never requires QQ, app/window or visual model discovery', async () => {
  const h = fixture(), forbidden = () => { throw Error('unexpected app discovery'); };
  const entry = createComputerTaskEntry({ now: () => h.state.time, semanticBrowser: h.host, routingEnabled: () => true, browserUnavailable: () => false,
    busy: () => false, unavailable: () => false, enabled: () => true, readPolicy: () => ({ revision: 'x' }),
    modelStatus: forbidden, listWindows: forbidden, listInstalledApps: forbidden, publish: () => {} });
  const raw = bingEnvelope(), request = { ...raw.request, protocolVersion: 3 };
  assert((await entry.prepareTask({ requestId: raw.requestId, request })).ok); assert.equal(h.proposals.length, 1);
  assert.equal((await entry.prepareTask({ requestId: raw.requestId, request })).code, 'expired_preparation');
});
for (const code of ['bing_no_results', 'bing_structure_mismatch', 'bing_read_limit']) test('Bing owner preserves typed stop and does not pretend to finish: ' + code, async () => {
  const coordinator = { recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64) }),
    isBusy: () => false, run: async ({ invoke }) => { assert.equal((await invoke(tool(2, 'web_read_search_results'))).code, code); throw Error('stopped'); } };
  const h = fixture({ coordinator, confirmModel: async () => true, confirmSearchResults: async () => true });
  const prepare = h.manager.prepare;
  h.manager.prepare = async scope => ({ ...await prepare(scope), readSearchResults: async () => ({ ok: false, code }) });
  const result = await h.host.run(bingEnvelope()); assert.equal(result.ok, false); assert.equal(result.code, code);
  assert.equal(result.goalVerified, false); assert.equal(h.host.isBusy(), false); emptyTerminal(h.host, 'uncertain');
});

test('R3o the named read check reaches the failure payload without page content', async () => {
  const code = 'bing_structure_mismatch';
  const coordinator = { recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64) }),
    isBusy: () => false, run: async ({ invoke }) => { assert.equal((await invoke(tool(2, 'web_read_search_results'))).code, code); throw Error('stopped'); } };
  const events = [];
  const h = fixture({ coordinator, confirmModel: async () => true, confirmSearchResults: async () => true,
    onFailure: value => events.push(value) });
  const prepare = h.manager.prepare;
  h.manager.prepare = async scope => ({ ...await prepare(scope),
    readSearchResults: async () => ({ ok: false, code, detail: { check: 'row_chars' } }) });
  const result = await h.host.run(bingEnvelope());
  assert.equal(result.ok, false); assert.equal(result.code, code);
  assert.deepEqual(events.map(row => row.readCheck), ['row_chars']);
  assert(!JSON.stringify(events).includes('SECRET'));
});

test('R5 per-stage timing reaches the failure payload as stage names and millisecond counts only', async () => {
  const events = [];
  // A strictly advancing clock: the default fixture time is frozen, which would make every
  // stage duration zero and exercise nothing. Starts at the real epoch so the envelope deadline
  // (Date.now() + 100000) still holds.
  let clock = Date.now();
  const h = fixture({ now: () => (clock += 25), localCoordinator: async () => { throw Error('synthetic stop'); },
    onFailure: value => events.push(value) });
  await h.host.run(envelope());
  const row = events[0]; assert(row);
  assert(Array.isArray(row.stageDurations) && row.stageDurations.length >= 1);
  for (const mark of row.stageDurations) {
    assert.equal(typeof mark.stage, 'string'); assert(mark.stage.length > 0 && mark.stage.length <= 40);
    assert(Number.isFinite(mark.durationMs) && mark.durationMs > 0);
  }
  // Only stage names and numbers: no task text, URL, page or credential may ride along.
  const leak = /https?:|SECRET|\.[a-z]{2,4}\//i;
  assert(!leak.test(JSON.stringify(row.stageDurations.map(mark => mark.stage))));
});
test('Bing missing runtime or declined native query consent never queries or falls back to system browser', async () => {
  const missing = createWebTaskHost({ current: () => true, confirm: () => { throw Error('unexpected consent'); } });
  assert.equal((await missing.run(bingEnvelope())).code, 'browser_runtime_unavailable');
  const h = fixture({ confirm: async () => false }); assert.equal((await h.host.run(bingEnvelope())).ok, false); assert.equal(h.calls.length, 0);
});

test('R3c1 missing runtime or coordinator cannot consent, launch or silently borrow a browser', async () => {
  let confirms = 0;
  const host = createWebTaskHost({ current: () => true, confirm: () => { confirms++; return true; } });
  assert.equal(host.status().reason, 'runtime_unavailable');
  assert.equal((await host.run(envelope())).code, 'browser_runtime_unavailable'); assert.equal(confirms, 0);
  const h = fixture({ localCoordinator: null }); assert.equal(h.host.status().reason, 'coordinator_unavailable');
  assert.equal((await h.host.run(envelope())).code, 'browser_coordinator_unavailable'); assert.equal(h.proposals.length, 0);
});
test('R3c1 private network consent, initial step and local coordinator never become model permission or goal proof', async () => {
  const h = fixture({ localCoordinator: async ({ invoke, remaining }) => {
    assert.equal(remaining().steps, 9); assert.equal((await invoke(tool(2))).ok, true);
    return { goalVerified: true, text: 'fake success' };
  } });
  const result = await h.host.run(envelope());
  assert.equal(h.proposals[0].modelUpload, false); assert.equal(h.proposals[0].input, false);
  assert.equal(h.proposals[0].visibleBrowser, true); assert.equal(result.goalVerified, false);
  assert.equal(result.outcome, 'partial'); assert.equal(result.documentOutcome, 'document_loaded');
  assert.equal(h.host.isBusy(), false); assert.equal(h.published.at(-1)[0], 'partial');
  assert.deepEqual(h.calls.map(row => row[0]), ['navigate', 'observe', 'close']);
  assert.equal(h.scope().live(), false);
});
test('R3c1 strict request envelope and original bounds reject renderer grants and request mutation', async () => {
  const h = fixture();
  for (const patch of [{ url: 'https://127.0.0.1/' }, { url: 'https://example.com/?q=x' }, { input: true },
    { expiresAtMs: h.state.time + 121000 }, { expiresAtMs: h.state.time - 1 }, { requestId: 'fake' },
    { request: { ...envelope().request, maxSteps: 41 } }, { request: { ...envelope().request, resource: 'text-file' } }])
    assert.equal((await h.host.run(envelope(patch))).ok, false);
  assert.equal(h.proposals.length, 0); assert.equal(h.calls.length, 0);
});
test('R3c1 tool whitelist, exact fields, origin, sequence and old request replay stop before native delegation', async () => {
  for (const invalid of [tool(2, 'web_click'), tool(3), { ...tool(2), input: true },
    tool(2, 'web_navigate', { url: 'https://foreign.example/' }), tool(2, 'web_navigate', { url: url + '?q=secret' }),
    tool(2, 'web_observe', { selector: '*' }), tool(2, 'web_follow', { snapshotRef: 'fake', ref: 1 }),
    tool(2, 'web_follow', { snapshotRef: token(9), ref: 61 })]) {
    let response;
    const h = fixture({ localCoordinator: async ({ invoke }) => { response = await invoke(invalid); } });
    assert.equal((await h.host.run(envelope())).ok, false); assert.equal(response.code, 'web_tool_denied');
    assert.equal(h.calls.filter(row => row[0] !== 'close').length, 1); assert.equal(h.scope().live(), false);
  }
});
test('R3c1 atomic tools count against initial shared budget and cannot reset it by observing', async () => {
  let answer;
  const raw = envelope(); raw.request.maxSteps = 2;
  const h = fixture({ localCoordinator: async ({ invoke }) => {
    assert.equal((await invoke(tool(2))).ok, true); answer = await invoke(tool(3));
  } });
  assert.equal((await h.host.run(raw)).ok, false); assert.equal(answer.code, 'step_limit');
  assert.equal(h.calls.filter(row => row[0] === 'observe').length, 1);
});
test('R3c1 repeated tool ID cannot be reused and completed task ID cannot be replayed', async () => {
  const h = fixture(); assert.equal((await h.host.run(envelope())).ok, true);
  assert.equal((await h.host.run(envelope())).code, 'expired_request'); assert.equal(h.proposals.length, 1);
  const replay = fixture({ localCoordinator: async ({ invoke }) => {
    const request = tool(2); assert.equal((await invoke(request)).ok, true);
    assert.equal((await invoke({ ...request, sequence: 3 })).code, 'web_tool_denied');
  } }); assert.equal((await replay.host.run(envelope())).ok, false);
});
test('R3c1 pending native consent cancelled promptly keeps shared task slot until actual settlement', async () => {
  const pending = deferred(), entered = deferred();
  const h = fixture({ confirm: () => { entered.resolve(); return pending.promise; } });
  const running = h.host.run(envelope()); await entered.promise; h.host.cancel();
  assert.equal((await running).ok, false); assert.equal(h.host.isBusy(), true);
  assert.equal((await h.host.run(envelope({ requestId: token(2) }))).code, 'browser_busy');
  pending.resolve(true); await turn(); await turn(); assert.equal(h.host.isBusy(), false); assert.equal(h.calls.length, 0);
});
test('R3c1 late local coordination and native manager pending both retain occupancy after cancellation', async () => {
  const pending = deferred(), entered = deferred(); let owned;
  const h = fixture({ localCoordinator: args => { owned = args; entered.resolve(); return pending.promise; } });
  const running = h.host.run(envelope()); await entered.promise; h.pending(1); h.host.cancel();
  assert.equal((await running).ok, false); assert.equal(h.scope().live(), false); assert.equal(h.host.isBusy(), true);
  assert.equal((await owned.invoke(tool(2))).ok, false); pending.resolve(); await turn(); assert.equal(h.host.isBusy(), true);
  h.pending(0); assert.equal(h.host.isBusy(), false); assert.equal(h.calls.filter(row => row[0] === 'observe').length, 0);
});
test('R3c1 changing host state while waiting prevents late consent from creating a browser', async () => {
  const entered = deferred(), pending = deferred(); const h = fixture({ confirm: () => { entered.resolve(); return pending.promise; } });
  const running = h.host.run(envelope()); await entered.promise; h.state.current = false; pending.resolve(true);
  assert.equal((await running).ok, false); assert.equal(h.calls.length, 0); assert.equal(h.host.isBusy(), false);
});
test('R3c1 original deadline stops local coordination without extending or retrying', async () => {
  const entered = deferred(), pending = deferred(), timers = new Set();
  const h = fixture({ localCoordinator: () => { entered.resolve(); return pending.promise; },
    preparationClock: { setTimer: (fn, ms) => { const item = { fn, ms }; timers.add(item); return item; }, clearTimer: item => timers.delete(item) } });
  const original = envelope(), running = h.host.run(original); await entered.promise;
  h.state.time = original.expiresAtMs; [...timers][0].fn(); assert.equal((await running).code, 'time_limit');
  assert.equal(h.host.isBusy(), true); pending.resolve(); await turn(); assert.equal(h.host.isBusy(), false);
});
test('R3c1 disposal and publication failure cannot enable retries or leave a live scope', async () => {
  const entered = deferred(), pending = deferred();
  const h = fixture({ localCoordinator: () => { entered.resolve(); return pending.promise; }, publish: () => { throw Error('renderer gone'); } });
  const running = h.host.run(envelope()); await entered.promise; await h.host.dispose(); assert.equal((await running).ok, false);
  pending.resolve(); await turn(); assert.equal(h.host.status().reason, 'exiting'); assert.equal(h.scope().live(), false);
});
test('R3c1 explicit route preserves R1 system opening and refuses unsafe/compound independent URL tasks', () => {
  assert.deepEqual(resolveComputerIntent('在独立受控浏览器查看 ' + url), { kind: 'browser-semantic', url });
  assert.equal(resolveComputerIntent('帮我用浏览器打开 B 站').kind, 'browser-open');
  for (const task of ['在独立受控浏览器查看 https://example.com/?q=x', '在独立受控浏览器查看 ' + url + ' 然后登录',
    '用浏览器填写账号']) assert.equal(resolveComputerIntent(task).kind, 'needs-information');
  assert.equal(resolveComputerIntent('在浏览器搜索公开资料').search.query, '公开资料');
  assert.equal(computerTaskCapabilities(true).routes.find(row => row.id === 'browser-semantic').status, 'temporarily_unavailable');
  assert.equal(computerTaskCapabilities(false, { available: true }).routes.find(row => row.id === 'browser-semantic').status, 'disabled');
});
test('R3c1 real entry delegates without app/model discovery and shares pending cleanup with legacy gates', async () => {
  const h = fixture({ localCoordinator: null }); const forbidden = () => { throw Error('unexpected app/model discovery'); };
  const entry = createComputerTaskEntry({ now: () => h.state.time, semanticBrowser: h.host, routingEnabled: () => true, browserUnavailable: () => false,
    busy: () => false, unavailable: () => false, enabled: () => true, readPolicy: () => ({ revision: 'x' }),
    modelStatus: forbidden, listWindows: forbidden, listInstalledApps: forbidden, publish: () => {} });
  const raw = envelope(), request = { ...raw.request, protocolVersion: 3 };
  assert.equal((await entry.prepareTask({ requestId: raw.requestId, request })).code, 'browser_coordinator_unavailable');
  assert.equal((await entry.prepareTask({ requestId: raw.requestId, request })).code, 'expired_preparation');
  h.pending(1); assert.equal(entry.isBusy(), true); assert.equal((await entry.start(raw.request)).code, 'busy');
  assert.equal((await entry.discover()).code, 'busy'); assert.equal((await entry.registerFile()).code, 'busy');
  h.pending(0); assert.equal(entry.isBusy(), false);
});

test('completed semantic entry removes abort listener before cleanup; explicit user stop still reaches host', async () => {
  let stops = 0;
  const entry = createComputerTaskEntry({ routingEnabled: () => true, browserUnavailable: () => false,
    busy: () => false, unavailable: () => false, enabled: () => true, readPolicy: () => ({ revision: 'x' }), publish: () => {},
    semanticBrowser: { status: () => ({ available: true }), isBusy: () => false, cancel: () => { stops++; },
      run: async () => ({ ok: true, outcome: 'partial', goalVerified: false, text: 'Source result stays visible' }) } });
  const request = { ...envelope().request, protocolVersion: 3, task: '在独立受控浏览器查看 ' + url };
  const result = await entry.prepareTask({ requestId: token(77), request });
  assert.equal(result.ok, true); assert.equal(stops, 0); assert.equal(entry.isBusy(), false);
  entry.cancel(); assert.equal(stops, 1);
});
function mainConsentFixture(mode = 'production') {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8'); let deps; const boxes = [];
  const context = { SYNTHETIC_BUSINESS_ENABLED: false, createWebRuntimeBinding: require('./computer-web-runtime-binding').createWebRuntimeBinding,
    createSiteTransactionConfirmer: require('./computer-web-site-confirmation').createSiteTransactionConfirmer,
    PERSONAL_WEB_RUNTIME_CONFIG: mode === 'personal-test'
      ? { baseline: require('./computer-web-runtime-personal').fixedPersonalBaseline(), mode }
      : { baseline: null, mode: 'production' },
    createWebTaskHost: value => { deps = value; return {}; }, createWebCoordinator: () => ({ isBusy: () => false }), process: { platform: 'win32' },
    systemScreenLocked: false, quitting: false, dataMigrationInProgress: false, preferences: { computerTaskRoutingEnabled: true },
    mainWindow: { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, show() {}, focus() {} }, computerNativeDialogDepth: 0,
    computerOwnedDraftHost: { isBusy: () => false }, activeComputerAssist: null, activeScreenAssistRun: null,
    screenAnalysisRequestInProgress: false, activeComputerTargetCapture: null, computerStartupFocusInProgress: false,
    uiaActionInProgress: false, uiaScanInProgress: false, screenCaptureInProgress: false,
    publishComputerAssistStatus() {}, tray: null,
    session: { defaultSession: { resolveProxy: async value => value === url ? 'DIRECT' : 'unsupported' } },
    dialog: { showMessageBox: async (_window, options) => { boxes.push(options); return { response: 0 }; } } };
  vm.runInNewContext(sliceBetween(source, 'const computerSemanticCurrent =', 'const computerOwnedDraftHost =') +
    sliceBetween(source, 'const computerSemanticHost =', 'const computerV2Entry ='), context);
  return { source, deps, boxes, context };
}
test('H3 actual main wires the central native review with full content and cancellation defaults, not a renderer permission', async () => {
  const h = mainConsentFixture();
  assert.equal(h.deps.syntheticContract, undefined, 'production has no selected synthetic business');
  assert.equal(typeof h.deps.confirmSiteTransaction, 'function');
  const approved = await h.deps.confirmSiteTransaction({ operation: 'web-exact-site-transaction', method: 'POST', singleUse: true,
    bootstrapRemainsFrozen: true, cookies: false, redirects: false, retries: false, modelUpload: false, effect: 'create-record',
    task: 'Owned synthetic test', binding: { url, generation: 1 }, url: url + 'order', formVersion: 1,
    expiresAtMs: Date.now() + 10000, bodyDigest: 'a'.repeat(64), revision: 'b'.repeat(64),
    fields: [{ name: 'item', label: 'Item', text: 'OWN_FULL_TEXT' }] }, { signal: new AbortController().signal });
  assert.equal(approved, true); assert.equal(h.boxes.length, 1);
  assert.equal(h.boxes[0].defaultId, 1); assert.equal(h.boxes[0].cancelId, 1);
  assert(h.boxes[0].detail.includes('OWN_FULL_TEXT')); assert(h.boxes[0].detail.includes(url + 'order'));
  assert.equal(h.context.computerNativeDialogDepth, 0);
});
test('production owner has no runtime and only a main-private coordinator, native dialogs default to cancel', async () => {
  const { source, deps, boxes, context } = mainConsentFixture();
  assert.equal(deps.driver.status().reason, 'runtime_unavailable');
  assert.equal(deps.driver.status().provisioned, false); assert.equal(deps.localCoordinator, undefined); assert.equal(deps.current(), true);
  assert.equal(await deps.transportDependencies.resolveProxy(url), 'DIRECT');
  assert.equal(typeof deps.coordinator.isBusy, 'function');
  context.systemScreenLocked = true; assert.equal(deps.current(), false); context.systemScreenLocked = false;
  const signal = new AbortController().signal, proposal = { operation: 'web-document-requests', task: 'local task', origin: url,
    url, expiresAtMs: Date.now() + 10000, maxRequests: 10 };
  assert.equal(await deps.confirm(proposal, { signal }), true); assert.equal(boxes[0].defaultId, 1);
  assert.match(boxes[0].detail, /不向模型回传/); assert.equal(context.computerNativeDialogDepth, 0);
  assert.equal(await deps.confirm({ ...proposal, operation: 'other' }, { signal }), false); assert.equal(boxes.length, 1);
  assert.equal(await deps.confirmModel({ ...proposal, operation: 'web-semantic-model-upload', recipient: 'https://synthetic.provider.org',
    model: 'synthetic', revision: 'a'.repeat(64) }, { signal }), true);
  assert.equal(boxes[1].defaultId, 1); assert.equal(boxes[1].cancelId, 1);
  assert.match(boxes[1].detail, /最多提问两次/); assert.match(boxes[1].detail, /等待不延长期限/);
  assert.equal(context.computerNativeDialogDepth, 0);
  assert.equal(await deps.confirmModel({ ...proposal, operation: 'web-semantic-model-upload', recipient: 'https://synthetic.provider.org',
    model: 'synthetic', publicContent: true }, { signal }), true);
  assert.match(boxes[2].detail, /4000/); assert.match(boxes[2].detail, /24000/);
  assert.equal(await deps.confirmContent({ ...proposal, operation: 'web-public-content-local-read', modelUpload: false,
    recipient: 'https://synthetic.provider.org', model: 'synthetic', generation: 1 }, { signal }), true);
  assert.equal(boxes[3].defaultId, 1); assert.equal(boxes[3].cancelId, 1);
  assert.match(boxes[3].detail, /不可信/); assert.match(boxes[3].detail, /synthetic/);
  assert.equal(await deps.confirmContent({ ...proposal, operation: 'web-public-content-local-read', modelUpload: true }, { signal }), false);
  assert.equal(boxes.length, 4); assert.equal(context.computerNativeDialogDepth, 0);
  assert.equal(await deps.confirmModel({ ...proposal, operation: 'web-semantic-model-upload', searchResults: true,
    searchLimits: { query: '公开文档', url: 'https://www.bing.com/search?q=public' }, recipient: 'https://synthetic.provider.org',
    model: 'synthetic', revision: 'a'.repeat(64) }, { signal }), true);
  assert.match(boxes[4].detail, /完整搜索词：公开文档/); assert.match(boxes[4].detail, /源站未打开/);
  assert.equal(boxes[4].defaultId, 1); assert.equal(boxes[4].cancelId, 1);
  const searchProposal = { ...proposal, operation: 'web-bing-results-local-read', modelUpload: false, externalNavigation: false,
    query: '公开文档', url: 'https://www.bing.com/search?q=public', generation: 1, recipient: 'https://synthetic.provider.org', model: 'synthetic' };
  assert.equal(await deps.confirmSearchResults(searchProposal, { signal }), true);
  assert.match(boxes[5].detail, /不可信数据/); assert.match(boxes[5].detail, /仅本机核对搜索词，不回传搜索框原值/);
  assert.equal(boxes[5].defaultId, 1); assert.equal(boxes[5].cancelId, 1);
  assert.equal(await deps.confirmSearchResults({ ...searchProposal, externalNavigation: true }, { signal }), false);
  assert.equal(await deps.confirmSearchResults({ ...searchProposal, modelUpload: true }, { signal }), false);
  assert.equal(boxes.length, 6); assert.equal(context.computerNativeDialogDepth, 0);
  assert.doesNotMatch(sliceBetween(source, 'const computerSemanticHost =', 'const computerV2Entry ='), /loadFixedPlaywright|require\('playwright|requestApi|openExternal/);
});

function personalProposals() {
  const base = { task: '搜索公开文档', origin: 'https://www.bing.com', url: 'https://www.bing.com/',
    search: { path: '/search', query: '公开文档' }, searchURL: 'https://www.bing.com/search?' + new URLSearchParams({ q: '公开文档' }),
    expiresAtMs: Date.now() + 30000, maxRequests: 2 };
  return [
    ['confirm', { ...base, operation: 'web-document-requests' }],
    ['confirmModel', { ...base, operation: 'web-semantic-model-upload', searchResults: true,
      searchLimits: { query: '公开文档', url: base.searchURL }, recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64) }],
    ['confirmSearchResults', { ...base, operation: 'web-bing-results-local-read', query: '公开文档', url: base.searchURL,
      modelUpload: false, externalNavigation: false, recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64), generation: 1 }]
  ];
}

test('actual main site bootstrap prompt is once-per-scope, defaults cancel and rejects upgrades/late approval', async () => {
  const f = mainConsentFixture('personal-test'), base = { operation: 'web-script-site-session',
    automaticAssets: 'same-origin-bootstrap-v1', input: false, submission: false, modelUpload: false,
    task: '合成动态加载', origin: 'https://example.com', url: 'https://example.com/', expiresAtMs: Date.now() + 30000 };
  const signal = new AbortController().signal;
  assert.equal(await f.deps.confirmSite(base, { signal }), true);
  const box = f.boxes[0]; assert.equal(box.defaultId, 1); assert.equal(box.cancelId, 1);
  assert.match(box.detail, /不逐文件提问/); assert.match(box.detail, /GET也可能影响/); assert.match(box.detail, /不回传模型/);
  assert.match(box.detail, /不填写|不操作字段/); assert.equal(f.context.computerNativeDialogDepth, 0);
  for (const patch of [{ automaticAssets: true }, { input: true }, { submission: true }, { modelUpload: true }])
    assert.equal(await f.deps.confirmSite({ ...base, ...patch }, { signal }), false);
  assert.equal(f.boxes.length, 1);
  f.context.dialog.showMessageBox = async () => ({ response: 1 }); assert.equal(await f.deps.confirmSite(base, { signal }), false);
  const abort = new AbortController(); f.context.dialog.showMessageBox = async () => { abort.abort(); return { response: 0 }; };
  assert.equal(await f.deps.confirmSite(base, { signal: abort.signal }), false);
  f.context.dialog.showMessageBox = async () => { throw Error('synthetic dialog failure'); };
  await assert.rejects(f.deps.confirmSite(base, { signal })); assert.equal(f.context.computerNativeDialogDepth, 0);
});

test('actual main combined consent names local read and upload together without promising per-page prompts', async () => {
  const f = mainConsentFixture('personal-test'), signal = new AbortController().signal;
  assert.equal(f.deps.combineReadConsent, true);
  const [, proposal] = personalProposals().find(([callback]) => callback === 'confirmModel');
  assert.equal(await f.deps.confirmModel({ ...proposal, localRead: true }, { signal }), true);
  assert.match(f.boxes[0].message, /本机读取/); assert.match(f.boxes[0].detail, /不再重复询问/);
  assert.match(f.boxes[0].detail, /4000字符\/12000字节/); assert.match(f.boxes[0].detail, /原截止/);
  assert.doesNotMatch(f.boxes[0].detail, /逐页确认后/);
  assert.equal(f.boxes[0].defaultId, 1); assert.equal(f.boxes[0].cancelId, 1);
});
test('R3k personal main consent shows exact Bing/DNS/transaction and separately bound model/local read scopes', async () => {
  const f = mainConsentFixture('personal-test'), signal = new AbortController().signal;
  assert.equal(f.deps.driver.status().reason, 'ready'); assert.equal(f.deps.driver.status().launchPermission, false);
  assert.equal(f.deps.transportDependencies.bingDnsEnabled, true); assert.equal(f.deps.transportDependencies.bingDirectLeaseEnabled, true);
  assert.equal(f.deps.transportDependencies.bingRedirectsEnabled, true);
  const production = mainConsentFixture(); assert.equal(production.deps.transportDependencies.bingDnsEnabled, false);
  assert.equal(production.deps.transportDependencies.bingDirectLeaseEnabled, false);
  assert.equal(production.deps.transportDependencies.bingRedirectsEnabled, false);
  for (const [callback, proposal] of personalProposals()) assert.equal(await f.deps[callback](proposal, { signal }), true);
  assert.match(f.boxes[0].detail, /阿里公共DNS/); assert.match(f.boxes[0].detail, /不改系统DNS\/Clash/);
  assert.match(f.boxes[0].detail, /15秒/); assert.match(f.boxes[0].detail, /不向模型回传/);
  assert.match(f.boxes[1].detail, /synthetic.provider.org/); assert.match(f.boxes[1].detail, /synthetic/);
  assert.match(f.boxes[1].detail, /完整搜索词：公开文档/); assert.match(f.boxes[1].detail, /可能超出.*视口/);
  assert.match(f.boxes[2].detail, /可能超出.*视口/); assert.match(f.boxes[2].detail, /等待计入原截止/);
  for (const box of f.boxes) { assert.equal(box.defaultId, 1); assert.equal(box.cancelId, 1); assert.equal(box.signal, signal); }
  assert.equal(f.context.computerNativeDialogDepth, 0);
});
test('R3k personal network/model/read native cancellation never turns into consent', async () => {
  const f = mainConsentFixture('personal-test'); let called = 0;
  f.context.dialog.showMessageBox = async () => { called++; return { response: 1 }; };
  for (const [callback, proposal] of personalProposals()) assert.equal(await f.deps[callback](proposal, { signal: new AbortController().signal }), false);
  assert.equal(called, 3); assert.equal(f.context.computerNativeDialogDepth, 0);
});
test('R3k personal native dialog abort, deadline and exception release occupancy without a late grant', async () => {
  for (const phase of ['already-aborted', 'aborted-in-dialog', 'deadline', 'exception']) {
    const f = mainConsentFixture('personal-test'); let called = 0;
    for (const [callback, proposal] of personalProposals()) {
      const controller = new AbortController(); if (phase === 'already-aborted') controller.abort();
      f.context.dialog.showMessageBox = async () => {
        called++; assert.equal(f.context.computerNativeDialogDepth, 1);
        if (phase === 'aborted-in-dialog') controller.abort();
        if (phase === 'deadline') proposal.expiresAtMs = Date.now() - 1;
        if (phase === 'exception') throw Error('synthetic-dialog-error');
        return { response: 0 };
      };
      if (phase === 'exception') await assert.rejects(f.deps[callback](proposal, { signal: controller.signal }), /synthetic-dialog-error/);
      else assert.equal(await f.deps[callback](proposal, { signal: controller.signal }), false);
      assert.equal(f.context.computerNativeDialogDepth, 0);
    }
    assert.equal(called, phase === 'already-aborted' ? 0 : 3);
  }
});
test('R3c1 entry cancellation reaches shared browser host, diagnostics never leak task or URL', async () => {
  let cancelled = 0;
  const entry = createComputerTaskEntry({ semanticBrowser: { isBusy: () => true, cancel: () => { cancelled++; } } });
  assert.equal(entry.cancel(), true); assert.equal(cancelled, 1);
  const h = fixture(); await h.host.run(envelope()); assert.doesNotMatch(JSON.stringify(h.host.diagnostics()), /example\.com|查看|task:|html/);
});

test('R3c1 concurrent atomic tool calls stop original rather than queuing or resetting sequence', async () => {
  const entered = deferred(), pending = deferred(); let h;
  h = fixture({ localCoordinator: async ({ invoke }) => {
    const first = invoke(tool(2)); await entered.promise;
    assert.equal((await invoke(tool(3))).code, 'web_tool_denied');
    assert.equal((await first).ok, false);
  } });
  const prepare = h.manager.prepare;
  h.manager.prepare = async scope => { const session = await prepare(scope);
    session.observe = async () => { entered.resolve(); return pending.promise; }; return session; };
  const running = h.host.run(envelope()); assert.equal((await running).ok, false);
  assert.equal(h.host.isBusy(), true); pending.resolve({ ok: true }); await turn(); assert.equal(h.host.isBusy(), false);
});

test('R3c1 actual settings IPC publishes missing-runtime capability without browser allocation or approval', async () => {
  const handlers = new Map();
  let statuses = 0;
  const host = createWebTaskHost(); const context = {
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, isTrustedMainFrame: event => event.trusted,
    computerTaskCapabilities, computerSemanticHost: { status: () => { statuses++; return host.status(); } },
    computerBrowserIsolation: { status: () => ({ available: false }) },
    computerAuthorization: { readAuthorizationPolicy: () => ({ apps: [], revision: token(1) }), normalizeRecipient: () => null },
    computerAuthorizationPath: () => '', requestApi: async () => ({}), preferences: { computerTaskRoutingEnabled: true } };
  require('./ipc-computer').registerComputerIpc(context.ipcMain, context);
  const settings = handlers.get('computer:v2-settings'); assert.equal((await settings({ trusted: false })).ok, false);
  assert.equal(statuses, 0); const result = await settings({ trusted: true });
  assert.equal(result.semanticBrowserReadiness.reason, 'runtime_unavailable');
  assert.equal(result.taskRouting.routes.find(row => row.id === 'browser-semantic').status, 'temporarily_unavailable');
  assert.equal(result.taskRouting.routes.find(row => row.id === 'browser-control').status, 'unsupported');
});
