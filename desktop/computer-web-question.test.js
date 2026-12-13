'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createWebTaskHost } = require('./computer-web-task-host');
const { createComputerClarifications } = require('./computer-clarification');
const URL = 'https://docs.github.com/', id = char => char.repeat(48), tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(action, { auto = true, clock } = {}) {
  let slots = 0; const calls = [], questions = [], views = [];
  const now = clock || Date.now;
  const clarification = createComputerClarifications({ now, publish: q => {
    if (q) { questions.push(q); if (auto) queueMicrotask(() => clarification.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[0].ref })); }
  } });
  const session = { navigate: async () => { calls.push('navigate'); return { ok: true, outcome: 'document_loaded', generation: 1, url: URL }; },
    invalidateReferences: async () => { calls.push('invalidate'); return { ok: true, generation: 1, url: URL }; },
    live: () => slots === 1, close: async () => { slots = 0; calls.push('close'); } };
  const coordinator = { isBusy: () => false, diagnostics: () => ({}),
    recipient: async () => ({ configured: true, recipient: 'https://synthetic.provider.org', model: 'fixture', revision: 'a'.repeat(64) }),
    run: action };
  const host = createWebTaskHost({ current: () => true, confirm: async () => true, confirmModel: async () => true,
    now, coordinator, clarify: (args, scope) => clarification.ask(args, scope), publishView: v => views.push(v),
    managerFactory: () => ({ prepare: async () => { slots = 1; return session; },
      diagnostics: () => ({ reason: 'ready', activeSlots: slots, nativePending: 0 }), dispose: async () => ({ ok: true }) }) });
  const raw = { requestId: id('a'), url: URL, expiresAtMs: now() + 30000,
    request: { protocolVersion: 2, mode: 'operate', task: '查看公开链接', maxSteps: 6, maxDurationSeconds: 30 } };
  return { host, raw, calls, clarification, questions, views };
}
const ask = (sequence, patch = {}) => ({ requestId: id(String(sequence)), sequence, tool: 'web_ask_user',
  args: { question: '查看哪个范围？', choices: ['入门部分', '详细部分'] }, ...patch });
function emptyTerminal(f, phase) {
  assert.deepEqual(f.host.publicState(), { version: 1, phase, goalVerified: false, planRevision: 0,
    nextDecision: 'finish', subgoals: [], missingInformation: [] });
  assert.deepEqual(f.views.at(-1), f.host.publicState());
}
test('web question answers are finite main-owned refs; two-question cap stops before third wait', async () => {
  const f = fixture(async ({ invoke }) => {
    assert.equal((await invoke(ask(2))).selected, '入门部分');
    assert.equal((await invoke(ask(3))).selected, '入门部分');
    assert.equal((await invoke(ask(4))).code, 'web_tool_denied');
    return { ok: false };
  });
  await f.host.run(f.raw); assert.equal(f.questions.length, 2);
  assert.equal(f.calls.filter(x => x === 'invalidate').length, 4); assert.equal(f.clarification.state(), null);
  emptyTerminal(f, 'uncertain'); assert.equal(f.host.isBusy(), false);
  assert.equal(f.clarification.answer({ sessionId: id('a'), questionRef: f.questions[0].ref, choiceRef: f.questions[0].choices[0].ref }).ok, false);
});
test('cancel clears question/source and retains only fixed stopped feedback; late answer cannot restart coordination', async () => {
  const f = fixture(async ({ invoke }) => { await invoke(ask(2)); return { ok: false }; }, { auto: false });
  const running = f.host.run(f.raw);
  while (!f.questions.length) await tick();
  const q = f.questions[0]; assert.equal(f.host.publicState().phase, 'waiting'); f.host.cancel();
  await running; await tick();
  assert.equal(f.clarification.state(), null); emptyTerminal(f, 'stopped');
  assert.equal(f.clarification.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[0].ref }).ok, false);
  assert.equal(f.calls.filter(x => x === 'invalidate').length, 1);
});
test('sensitive or expanded informational proposals never reach page revalidation or UI', async () => {
  for (const args of [{ question: '请输入密码', choices: ['a', 'b'] }, { question: '普通问题', choices: ['a', 'b'], grant: true }]) {
    const f = fixture(async ({ invoke }) => { assert.equal((await invoke(ask(2, { args }))).code, 'web_tool_denied'); return { ok: false }; });
    await f.host.run(f.raw); assert.equal(f.questions.length, 0); assert.equal(f.calls.includes('invalidate'), false);
  }
});
test('answer at original expiry stops instead of refreshing task budget or restoring old view', async () => {
  let time = Date.now(); const f = fixture(async ({ invoke }) => { await invoke(ask(2)); return { ok: false }; }, { auto: false, clock: () => time });
  const running = f.host.run(f.raw); while (!f.questions.length) await tick();
  const q = f.questions[0]; time = f.raw.expiresAtMs;
  assert.equal(f.clarification.answer({ sessionId: q.sessionId, questionRef: q.ref, choiceRef: q.choices[0].ref }).ok, false);
  await running; emptyTerminal(f, 'uncertain'); assert.equal(f.raw.expiresAtMs, time);
  assert.equal(f.calls.filter(x => x === 'invalidate').length, 1);
});
