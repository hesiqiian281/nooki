'use strict';
const crypto = require('node:crypto');
const { BLOCKED_TARGET_LABELS } = require('./computer-assist-policy');
const refValid = value => typeof value === 'string' && /^[a-f0-9]{48}$/.test(value);
const isTaskStopChoice = text => typeof text === 'string'
  && /^(?:取消(?:本次|原)?任务|停止(?:本次|原)?任务|cancel(?: the)? task|stop(?: the)? task)$/i.test(text.trim());
const validInformationalText = (text, limit = 80) => typeof text === 'string' && text.trim().length > 0 && text.length <= limit
  && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text)
  && !BLOCKED_TARGET_LABELS.some(pattern => pattern.test(text))
  // "登录/sign-in" are deliberately NOT on this list: the QR-login recipe must ask the
  // user to scan and log in, and naming an action is not requesting a secret. Everything
  // that actually IS a secret (codes, keys, seeds, passwords via BLOCKED_TARGET_LABELS)
  // stays rejected.
  && !/验证码|动态码|认证码|助记词|口令|API.?key|\bOTP\b|verification.?code|seed.?phrase/i.test(text);
function normalizeClarification(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== 2 || !Object.hasOwn(value, 'question') || !Object.hasOwn(value, 'choices')) return null;
  const safe = validInformationalText;
  if (!safe(value.question, 300) || !Array.isArray(value.choices) || value.choices.length < 2 || value.choices.length > 4
      || value.choices.some(text => !safe(text, 80))) return null;
  const choices = value.choices.map(text => text.trim());
  if (new Set(choices).size !== choices.length) return null;
  return Object.freeze({ question: value.question.trim(), choices: Object.freeze(choices) });
}

// One main-owned informational question. An answer is NEVER an action grant.
function createComputerClarifications({ publish = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let pending = null;
  function live(row) { return pending === row && !row.scope.signal.aborted && row.scope.current()
    && now() < row.expiresAtMs; }
  function settle(row, result) {
    clearTimer(row.timer); row.scope.signal.removeEventListener('abort', row.abort);
    if (pending === row) pending = null;
    row.resolve(result); row.public = null; row.options.clear(); publish(null);
  }
  function cancel(sessionId) {
    if (pending && (!sessionId || pending.scope.sessionId === sessionId)) settle(pending, { ok: false, status: 'cancelled' });
  }
  function state() {
    if (pending && !live(pending)) settle(pending, { ok: false, status: 'question_expired' });
    return pending?.public || null;
  }
  function ask(value, scope) {
    const proposal = normalizeClarification(value);
    if (!proposal || !scope || !refValid(scope.sessionId) || !refValid(scope.requestId) || !refValid(scope.observationToken)
        || !Number.isSafeInteger(scope.generation) || scope.generation < 0 || !scope.signal || scope.signal.aborted
        || typeof scope.current !== 'function' || !scope.current() || !Number.isFinite(scope.expiresAtMs)
        || scope.expiresAtMs <= now()) return Promise.resolve({ ok: false, status: 'question_refused' });
    if (pending) return Promise.resolve({ ok: false, status: 'busy' });
    const row = { scope, options: new Map(), expiresAtMs: Math.min(scope.expiresAtMs,
      now() + (scope.waitForUserAction === true ? 90000 : 30000)) };
    const choices = proposal.choices.map(label => { const ref = crypto.randomBytes(24).toString('hex'); row.options.set(ref, label); return { ref, label }; });
    row.public = Object.freeze({ sessionId: scope.sessionId, ref: crypto.randomBytes(24).toString('hex'),
      question: proposal.question, choices: Object.freeze(choices.map(Object.freeze)), expiresAtMs: row.expiresAtMs,
      ...(scope.answerUse === 'local-stop' ? { answerUse: 'local-stop' } : {}) });
    const promise = new Promise(resolve => { row.resolve = resolve; }); pending = row;
    row.abort = () => { if (pending === row) settle(row, { ok: false, status: 'cancelled' }); };
    scope.signal.addEventListener('abort', row.abort, { once: true });
    row.timer = setTimer(() => { if (pending === row) settle(row, { ok: false, status: 'question_expired' }); }, Math.max(1, row.expiresAtMs - now()));
    row.timer?.unref?.(); publish(row.public);
    if (!live(row)) row.abort();
    return promise;
  }
  function answer(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3
        || !['sessionId', 'questionRef', 'choiceRef'].every(key => refValid(value[key]))) return { ok: false, status: 'invalid_answer' };
    const row = pending;
    if (!row || value.sessionId !== row.scope.sessionId || value.questionRef !== row.public.ref) return { ok: false, status: 'stale_question' };
    if (!live(row)) { settle(row, { ok: false, status: 'question_expired' }); return { ok: false, status: 'question_expired' }; }
    const selected = row.options.get(value.choiceRef);
    if (!selected) return { ok: false, status: 'invalid_answer' };
    settle(row, { ok: true, status: 'answered', selected });
    return { ok: true }; // No selected text, tokens, path or approval returned to renderer.
  }
  return Object.freeze({ ask, answer, state, cancel });
}
module.exports = { normalizeClarification, validInformationalText, createComputerClarifications, isTaskStopChoice };
