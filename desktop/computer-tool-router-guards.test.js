'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createComputerToolRouter } = require('./computer-tool-router');

// Tripwire at the first dependency after the early guards. A removed guard must not
// turn a zero-input test green just because a permissive stub returns success later.
function fixture() {
  const ledger = { audited: 0, currentChecks: 0, afterGuard: 0 };
  const context = { sessionId: 'fixture-run', cancelled: false, toolInFlight: false, inputInFlight: false,
    session: { get: () => ({ status: 'active', generation: 0 }) } };
  const request = { runId: 'fixture-run', requestId: 'request-1', generation: 0, toolName: 'computer_click' };
  const deps = {
    activeComputerAssist: context,
    activeDesktopToolRequest: { requestId: request.requestId, expiresAtMs: Date.now() + 60000 },
    RESUME_PENDING_WAIT_MS: 1000,
    log() { ledger.audited += 1; },
    formatComputerStepAudit: () => 'fixture-audit',
    computerRequestIsCurrent() { ledger.currentChecks += 1; return false; },
    createComputerResourceLifecycle() { ledger.afterGuard += 1; throw Error('passed-early-guards'); },
  };
  return { ledger, context, request, deps, router: createComputerToolRouter(deps) };
}

test('a foreign run is refused before checking or modifying the current request', async () => {
  const h = fixture(), before = { ...h.context };
  h.request.runId = 'another-run';
  const result = await h.router.handleComputerToolRequest({}, h.request);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'cancelled');
  assert.equal(h.ledger.audited, 1);
  assert.equal(h.ledger.currentChecks, 0);
  assert.equal(h.ledger.afterGuard, 0);
  assert.deepEqual(h.context, before);
});

test('an outdated request is refused without consuming a step or opening the action lifecycle', async () => {
  const h = fixture(), before = { ...h.context };
  const result = await h.router.handleComputerToolRequest({}, h.request);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.stepConsumed, false);
  assert.equal(h.ledger.currentChecks, 1);
  assert.equal(h.ledger.afterGuard, 0);
  assert.deepEqual(h.context, { ...before, activeGeneration: 0 },
    'recording the request generation is allowed; action tokens, steps and input must remain untouched');
});

test('a non-finite request deadline is refused even when request identity is current', async () => {
  const h = fixture();
  h.deps.computerRequestIsCurrent = () => true;
  h.deps.activeDesktopToolRequest.expiresAtMs = NaN;
  const result = await h.router.handleComputerToolRequest({}, h.request);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.stepConsumed, false);
  assert.equal(h.ledger.afterGuard, 0);
  assert.equal(h.context.toolInFlight, false);
});

test('a current request with a finite deadline really passes the guards', async () => {
  const h = fixture();
  h.deps.computerRequestIsCurrent = () => true;
  await assert.rejects(h.router.handleComputerToolRequest({}, h.request), /passed-early-guards/);
  assert.equal(h.ledger.afterGuard, 1, 'positive control must reach the same action lifecycle');
});

for (const [reason, expected] of [
  ['irreversible', '坐标命中不可逆目标（焦点核验）；任务已停止。'],
  ['sensitive', '坐标命中敏感目标（焦点核验）；任务已停止。'],
  ['clipboard', '坐标命中跨应用剪贴板控件（焦点核验）；任务已停止。'],
]) {
  test('target stop message preserves the ' + reason + ' policy reason', () => {
    const h = fixture();
    assert.equal(h.router.computerTargetStopMessage(reason, '焦点核验'), expected);
  });
}
