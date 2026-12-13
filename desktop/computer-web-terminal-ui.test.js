'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const { createWebTaskHost } = require('./computer-web-task-host');

// Current renderer source with a deterministic clock; no browser, network or model.
function renderer() {
  let time = 100000, listener;
  const timers = new Map(), elements = new Map();
  const node = () => ({ hidden: true, textContent: '', children: [],
    append(...rows) { this.children.push(...rows); }, replaceChildren() { this.children = []; } });
  const element = id => { if (!elements.has(id)) elements.set(id, node()); return elements.get(id); };
  const box = { module: { exports: {} }, Date: { now: () => time }, URL, URLSearchParams, TextEncoder,
    setTimeout(fn, delay) { const handle = { fn, at: time + delay, unref() {} }; timers.set(handle, handle); return handle; },
    clearTimeout(handle) { timers.delete(handle); } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../ui/computer-public-plan-ui'), 'utf8'), box);
  const ui = box.module.exports.installPublicPlanUI({ element, document: { createElement: node }, api: {
    onComputerWebTaskView(fn) { listener = fn; return () => { listener = null; }; },
    computerWebTaskView: () => new Promise(() => {}) } });
  return { ui, element, emit: value => listener(value), timers, now: () => time,
    advance(ms) { time += ms; }, fire() { for (const handle of [...timers.values()]) {
      if (handle.at <= time) { timers.delete(handle); handle.fn(); }
    } } };
}
const plan = (phase = 'partial') => ({ version: 1, phase, goalVerified: false, planRevision: 0,
  nextDecision: 'finish', subgoals: [], missingInformation: [] });
const answer = f => ({ kind: 'bing-search-results', coverage: 'visible-bing-organic-results',
  untrustedContent: true, goalVerified: false, externalNavigation: false, query: 'synthetic',
  source: { title: 'synthetic', url: 'https://www.bing.com/search?q=synthetic', generation: 1, capturedAtMs: f.now() },
  expiresAtMs: f.now() + 15000, results: [{ rank: 1, title: 'private-source-title', snippet: 'private-source-snippet', url: 'https://docs.github.com/' }] });
function expired(f) {
  assert.equal(f.element('computer-source-answer').hidden, false);
  assert.match(f.element('computer-source-answer-source').textContent, /已过期并清除/);
  assert.doesNotMatch(f.element('computer-source-answer-source').textContent, /synthetic|https:|private-source/);
  assert.equal(f.element('computer-source-answer-excerpts').children.length, 0);
  assert.doesNotMatch(JSON.stringify([...f.element('computer-source-answer-excerpts').children]), /private-source/);
}
test('host-first expiry retains only a non-content explanation', () => {
  const f = renderer(); f.emit({ ...plan(), answer: answer(f) }); f.advance(15000);
  f.emit(plan()); expired(f); assert.equal(f.timers.size, 0); f.ui.dispose();
});
test('renderer-first expiry followed by host stripping retains the same explanation', () => {
  const f = renderer(); f.emit({ ...plan(), answer: answer(f) }); f.advance(15000); f.fire();
  expired(f); f.emit(plan()); expired(f); f.advance(70000); f.emit(plan()); expired(f); f.ui.dispose();
});
test('clear and new task phases discard the old expiry context', () => {
  for (const phase of ['planning', 'running', 'waiting']) for (const explicitClear of [false, true]) {
    const f = renderer(); f.emit({ ...plan(), answer: answer(f) }); f.advance(15000); f.fire();
    if (explicitClear) f.ui.clear();
    f.emit(plan(phase)); assert.equal(f.element('computer-source-answer').hidden, true);
    assert.equal(f.element('computer-source-answer-source').textContent, ''); f.emit(plan());
    assert.equal(f.element('computer-source-answer').hidden, true); f.ui.dispose();
  }
});
test('early body removal, invalid packets and changed terminal plans cannot resurrect expiry', () => {
  for (const replacement of [plan(), { ...plan(), arbitrary: true }, { ...plan(), phase: 'uncertain' }]) {
    const f = renderer(); f.emit({ ...plan(), answer: answer(f) }); f.emit(replacement);
    f.advance(15000); f.fire(); f.emit(plan());
    assert.equal(f.element('computer-source-answer').hidden, true); f.ui.dispose();
  }
});
test('a dequeued old timer cannot clear a replacement or new-task view', () => {
  const f = renderer(); f.emit({ ...plan(), answer: answer(f) }); const old = [...f.timers.values()][0];
  f.advance(500); f.emit({ ...plan(), answer: answer(f) }); old.fn();
  assert.match(f.element('computer-source-answer-source').textContent, /Bing搜索摘要/);
  f.ui.clear(); f.emit(plan('planning')); old.fn();
  assert.equal(f.element('computer-source-answer').hidden, true); f.ui.dispose();
});
test('ordinary excerpts get an excerpt expiry label and needs_user explains ended session', () => {
  const f = renderer(); f.emit({ ...plan('needs_user'), answer: { kind: 'source-excerpts',
    coverage: 'visible-main-blocks', untrustedContent: true, goalVerified: false,
    source: { title: 'synthetic', url: 'https://docs.github.com/', generation: 1, capturedAtMs: f.now() },
    expiresAtMs: f.now() + 15000, excerpts: [{ blockIndex: 0, text: 'private-source-snippet' }] } });
  assert.equal(f.element('computer-public-plan').hidden, false);
  assert.match(f.element('computer-public-plan-summary').textContent, /临时浏览器会话已关闭/);
  f.advance(15000); f.fire(); expired(f);
  assert.match(f.element('computer-source-answer-source').textContent, /摘录/);
  assert.doesNotMatch(f.element('computer-source-answer-source').textContent, /搜索摘要/); f.ui.dispose();
});

function taskHost(f, options = {}) {
  let slot = 0, closeCount = 0;
  const manager = { diagnostics: () => ({ reason: 'ready', activeSlots: slot, nativePending: 0 }),
    prepare: async () => { slot = 1; return {
      navigate: async () => ({ ok: true, outcome: 'document_loaded', goalVerified: false }),
      close: async () => { closeCount++; const result = await options.close?.(); slot = 0; return result; } }; }, dispose: async () => {} };
  const host = createWebTaskHost({ managerFactory: () => manager, current: () => options.current?.() ?? true,
    now: f.now, confirm: async () => true, confirmModel: async () => true,
    coordinator: options.coordinator, localCoordinator: options.coordinate || (async () => {}),
    publishView: f.emit });
  return { host, closeCount: () => closeCount };
}
const envelope = f => ({ requestId: 'a'.repeat(48), url: 'https://example.com/', expiresAtMs: f.now() + 120000,
  request: { protocolVersion: 2, mode: 'operate', task: '查看 https://example.com/', maxSteps: 10, maxDurationSeconds: 120 } });
test('real host cleanup publishes partial into the renderer even without a public plan', async () => {
  const f = renderer(), h = taskHost(f); const result = await h.host.run(envelope(f));
  assert.equal(result.outcome, 'partial'); assert.equal(h.closeCount(), 1);
  assert.equal(h.host.publicState().phase, 'partial');
  assert.match(f.element('computer-public-plan-summary').textContent, /部分完成，目标未验证.*已关闭/); f.ui.dispose();
});
test('real host failures publish only fixed uncertain metadata, not stale plan or provider contents', async () => {
  const f = renderer(), h = taskHost(f, { coordinate: async () => { throw Error('private-source-snippet'); } });
  const result = await h.host.run(envelope(f)); assert.equal(result.ok, false);
  assert.equal(h.closeCount(), 1); assert.equal(h.host.publicState().phase, 'uncertain');
  assert.equal(h.host.publicState().subgoals.length, 0); assert.equal(h.host.publicState().answer, undefined);
  assert.doesNotMatch(JSON.stringify(h.host.publicState()), /private-source/);
  assert.match(f.element('computer-public-plan-summary').textContent, /结果不确定/); f.ui.dispose();
});
test('repeated cancel and finally close once; stopped feedback cannot restore source content', async () => {
  const f = renderer(); let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const h = taskHost(f, { coordinate: async () => { entered(); await new Promise(() => {}); } });
  const running = h.host.run(envelope(f)); await ready; h.host.cancel(); h.host.cancel();
  const result = await running; assert.equal(result.code, 'cancelled'); assert.equal(h.closeCount(), 1);
  assert.equal(h.host.publicState().phase, 'stopped'); assert.equal(h.host.publicState().answer, undefined);
  assert.match(f.element('computer-public-plan-summary').textContent, /已停止/);
  assert.equal(f.element('computer-source-answer').hidden, true); f.ui.dispose();
});
test('hidden owner and failed cleanup cannot publish a closed terminal card', async () => {
  for (const failure of ['hidden', 'cleanup', 'cleanup-receipt']) {
    const f = renderer(); let current = true;
    const h = taskHost(f, { current: () => current,
      coordinate: async () => { if (failure === 'hidden') current = false; },
      close: async () => { if (failure === 'cleanup') throw Error('synthetic cleanup');
        if (failure === 'cleanup-receipt') return { ok: false }; } });
    if (failure === 'cleanup') await assert.rejects(h.host.run(envelope(f)), /synthetic cleanup/);
    else await h.host.run(envelope(f));
    assert.equal(h.host.publicState(), null); assert.equal(f.element('computer-public-plan').hidden, true);
    assert.equal(h.closeCount(), 1); f.ui.dispose();
  }
});
test('terminal card is not published while actual browser close is still pending', async () => {
  const f = renderer(); let entered, release;
  const closing = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const h = taskHost(f, { close: async () => { entered(); await pending; } });
  const running = h.host.run(envelope(f)); await closing;
  assert.equal(h.host.publicState(), null); assert.equal(f.element('computer-public-plan').hidden, true);
  assert.equal(h.host.isBusy(), true); release(); await running;
  assert.equal(h.closeCount(), 1); assert.equal(h.host.publicState().phase, 'partial'); f.ui.dispose();
});
test('actual host strips expired source before the renderer timer; needs_user and partial retain explanation', async () => {
  for (const outcome of ['partial', 'needs_user']) {
    const f = renderer(), coordinator = {
      recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org', model: 'fixture', revision: 'a'.repeat(64) }),
      isBusy: () => false,
      run: async () => ({ ok: true, outcome, goalVerified: false, coordination: { ...plan(outcome), answer: answer(f) } }) };
    const h = taskHost(f, { coordinator }); await h.host.run(envelope(f));
    assert.equal(h.host.publicState().phase, outcome); assert.equal(h.closeCount(), 1);
    f.advance(15000); assert.equal(h.host.publicState().answer, undefined); expired(f);
    assert.equal(f.timers.size, 0); h.host.cancel();
    assert.equal(f.element('computer-source-answer').hidden, true); f.ui.dispose();
  }
});
test('original deadline publishes uncertain feedback without reauthorizing or retrying', async () => {
  const f = renderer(), h = taskHost(f, { coordinate: async () => { f.advance(120000); } });
  const result = await h.host.run(envelope(f)); assert.equal(result.code, 'time_limit');
  assert.equal(h.host.publicState().phase, 'uncertain'); assert.equal(h.host.publicState().goalVerified, false);
  assert.equal(h.closeCount(), 1); assert.equal(h.host.isBusy(), false);
  assert.equal(f.element('computer-source-answer').hidden, true); f.ui.dispose();
});
