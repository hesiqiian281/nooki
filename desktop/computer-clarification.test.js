'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createComputerClarifications, normalizeClarification, isTaskStopChoice } = require('./computer-clarification');
const proposal = { question: '要整理哪个部分？', choices: ['标题部分', '正文部分'] };
function host() {
  let time = 1000, live = true; const timers = [], publications = [], controller = new AbortController();
  const ledger = createComputerClarifications({ now: () => time, publish: value => publications.push(value),
    setTimer: (fn, ms) => { const value = { fn, ms, unref() {} }; timers.push(value); return value; }, clearTimer: value => { if (value) value.cleared = true; } });
  const scope = { sessionId: 'a'.repeat(48), requestId: 'b'.repeat(48), generation: 2, observationToken: 'c'.repeat(48),
    expiresAtMs: 61000, signal: controller.signal, current: () => live };
  return { ledger, scope, controller, timers, publications, tick: value => { time = value; }, revoke: () => { live = false; } };
}
const answer = value => ({ sessionId: value.sessionId, questionRef: value.ref, choiceRef: value.choices[0].ref });

test('explicit task-stop labels are exact, not unrelated cancel choices or model questions', () => {
  for (const text of ['取消任务', '停止本次任务', '取消原任务', ' Stop the task ']) assert.equal(isTaskStopChoice(text), true);
  for (const text of ['取消', '取消预约', '不取消任务', '是否取消任务', '取消任务然后输入', null]) assert.equal(isTaskStopChoice(text), false);
});

test('main-owned user-action wait allows 90 seconds but cannot extend the original deadline', async () => {
  for (const [flag, deadline, expected] of [[true, 200000, 91000], [true, 61000, 61000], ['true', 200000, 31000]]) {
    const h = host(), pending = h.ledger.ask(proposal, { ...h.scope, expiresAtMs: deadline, waitForUserAction: flag });
    assert.equal(h.ledger.state().expiresAtMs, expected);
    assert.equal(h.timers[0].ms, expected - 1000);
    h.tick(expected - 1); assert.equal(h.ledger.answer(answer(h.ledger.state())).ok, true);
    assert.equal((await pending).status, 'answered'); assert.equal(h.publications.at(-1), null);
  }
  const h = host(), pending = h.ledger.ask(proposal, { ...h.scope, expiresAtMs: 200000, waitForUserAction: true });
  h.tick(91000); h.timers[0].fn(); assert.equal((await pending).status, 'question_expired');
  assert.equal(h.ledger.state(), null);
});

test('R3v only main-owned local-stop scope can disclose local-only answer use', async () => {
  const h = host();
  assert.equal(normalizeClarification({ ...proposal, answerUse: 'local-stop' }), null);
  const waiting = h.ledger.ask(proposal, { ...h.scope, answerUse: 'local-stop' });
  assert.equal(h.ledger.state().answerUse, 'local-stop');
  assert.equal(h.ledger.answer(answer(h.ledger.state())).ok, true); await waiting;
  const second = h.ledger.ask(proposal, { ...h.scope, answerUse: 'unknown' });
  assert.equal(h.ledger.state().answerUse, undefined); h.ledger.cancel(); await second;
});
test('C3a question schema rejects secrets/commands, unknown grants, duplicates, controls and oversized Unicode before display', () => {
  assert.ok(normalizeClarification(proposal));
  for (const value of [{ ...proposal, approved: true }, { ...proposal, question: '请填写验证码' }, { ...proposal, question: 'x'.repeat(240) + 'password' },
    { ...proposal, choices: ['运行PowerShell', '取消'] }, { ...proposal, choices: ['一', '一 '] }, { ...proposal, choices: ['x'.repeat(81), '二'] },
    { ...proposal, choices: ['🐳'.repeat(41), '二'] }, { ...proposal, question: 'a\u202eb' }, { ...proposal, choices: ['一'] }, { ...proposal, question: '输入OTP' }]) assert.equal(normalizeClarification(value), null);
});
test('C3a the QR-login recipe passes verbatim: scan prompts name an action, not a secret', () => {
  // Locked to the exact wording of the engine recipe (computer_assist_agent.py). If this
  // ever fails again, the ask channel is silently refusing the scan prompt and the task
  // dies with "问题格式无效" - that is how the scan reminder was lost on 2026-10-12.
  assert.ok(normalizeClarification({
    question: '请用手机扫描屏幕上的二维码完成登录，登录后选择下方选项继续',
    choices: ['我已扫码登录完成', '取消任务'],
  }));
  assert.ok(normalizeClarification({ question: '屏幕上有登录窗口，请扫码后继续', choices: ['已扫码', '取消'] }));
  // Secrets are still refused even when phrased around login.
  assert.equal(normalizeClarification({ question: '请把登录密码告诉我', choices: ['好', '不好'] }), null);
  assert.equal(normalizeClarification({ question: '把手机收到的验证码发我', choices: ['好', '不好'] }), null);
});
test('C3a one main-owned question has opaque finite choices and one informational answer, never approval', async () => {
  const h = host(), pending = h.ledger.ask(proposal, h.scope), value = h.ledger.state();
  assert.equal(value.expiresAtMs, 31000); assert.equal(value.choices.length, 2); assert.match(value.choices[0].ref, /^[a-f0-9]{48}$/);
  assert.doesNotMatch(JSON.stringify(value), /observationToken|requestId|controller|generation/);
  assert.deepEqual(h.ledger.answer(answer(value)), { ok: true });
  assert.deepEqual(await pending, { ok: true, status: 'answered', selected: '标题部分' });
  assert.equal(h.ledger.state(), null); assert.equal(h.publications.at(-1), null);
  assert.equal(h.ledger.answer(answer(value)).ok, false);
});
test('C3a unknown answer fields/free text/ref cannot become scope or permission; another question is blocked', async () => {
  const h = host(), pending = h.ledger.ask(proposal, h.scope), value = h.ledger.state();
  for (const input of [{ ...answer(value), text: '秘密' }, { ...answer(value), approved: true }, { ...answer(value), expiresAtMs: 999999 },
    { ...answer(value), choiceRef: '8'.repeat(48) }, { ...answer(value), sessionId: '9'.repeat(48) }]) assert.equal(h.ledger.answer(input).ok, false);
  assert.equal((await h.ledger.ask(proposal, h.scope)).status, 'busy'); h.ledger.cancel(); assert.equal((await pending).ok, false);
});
test('C3a abort/expiry/scope change removes retained question and old answers cannot settle newer generation', async () => {
  for (const kind of ['abort', 'expire', 'scope']) {
    const h = host(), pending = h.ledger.ask(proposal, h.scope), old = h.ledger.state();
    if (kind === 'abort') h.controller.abort();
    else if (kind === 'expire') { h.tick(31000); h.timers[0].fn(); }
    else { h.revoke(); h.ledger.state(); }
    assert.equal((await pending).ok, false); assert.equal(h.ledger.state(), null);
    const next = h.ledger.ask(proposal, { ...h.scope, generation: 3, signal: new AbortController().signal, current: () => true });
    assert.equal(h.ledger.answer(answer(old)).ok, false); assert.ok(h.ledger.state()); h.ledger.cancel(); await next;
  }
});
test('C3a original deadline and cancellation bind even a question requested at the final budget step', async () => {
  const h = host(), pending = h.ledger.ask(proposal, { ...h.scope, expiresAtMs: 4000 });
  assert.equal(h.ledger.state().expiresAtMs, 4000); assert.equal(h.timers[0].ms, 3000);
  h.tick(4000); assert.equal(h.ledger.answer(answer(h.publications[0])).ok, false); assert.equal((await pending).ok, false);
  assert.equal((await h.ledger.ask(proposal, { ...h.scope, expiresAtMs: 4000 })).ok, false);
});
