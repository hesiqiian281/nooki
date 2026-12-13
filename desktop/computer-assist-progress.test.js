'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createComputerAssistProgress, computerProgressSession, waitForComputerState } = require('./computer-assist-progress');
const { readComputerAssistStatus } = require('./computer-assist-progress');

test('ownerless polling preserves terminal errors and counters, but never keeps a ghost live task', () => {
  const progress = createComputerAssistProgress({ now: () => 2000 });
  assert.equal(readComputerAssistStatus(progress, null, false).status, 'idle');
  for (const status of ['failed', 'stopped', 'partial', 'completed', 'business_verified', 'search_results', 'cancelled', 'uncertain', 'expired', 'needs_user', 'blocked']) {
    progress.publish(status, 'finite result', { steps: 3, maxSteps: 40, createdAtMs: 1000, expiresAtMs: 9000 });
    const snapshot = readComputerAssistStatus(progress, null, false);
    assert.equal(snapshot.status, status); assert.equal(snapshot.step, 3);
    assert.equal(snapshot.message, 'finite result'); assert.equal(snapshot.events.length, 0);
  }
  for (const status of ['running', 'resolving', 'authorizing', 'needs_permission', 'paused', 'needs_review']) {
    progress.publish(status, 'live');
    assert.equal(readComputerAssistStatus(progress, null, true).status, status);
    const snapshot = readComputerAssistStatus(progress, null, false);
    assert.equal(snapshot.status, 'stopped'); assert.equal(snapshot.remainingSeconds, 0);
    assert.equal(snapshot.events.length, 0);
  }
});

test('progress bounds summaries, omits authorization secrets and clears history at termination', () => {
  let now = 1000;
  const progress = createComputerAssistProgress({ now: () => now });
  const session = { steps: 2, maxSteps: 10, createdAtMs: 0, expiresAtMs: 10000,
    observationToken: 'private', sessionId: 'private', targetWindowId: 'window:1:0' };
  for (let i = 0; i < 65; i++) progress.publish('running', '检查窗口', session, 'computer_wait');
  assert.equal(progress.get().events.length, 50);
  assert.equal(progress.get().seq, 65);
  assert.equal(JSON.stringify(progress.get()).includes('private'), false);
  now = 9000;
  assert.equal(progress.get(session).remainingSeconds, 1);
  assert.equal(progress.publish('uncertain', '请核对', session).events.length, 0);
});

test('wait is interrupted without waiting out the deadline or sending input', async () => {
  let now = 0; let active = true; let checks = 0;
  const result = await waitForComputerState(1000, () => { checks++; return active; }, {
    now: () => now, sleep: async (ms) => { now += ms; active = false; },
  });
  assert.equal(result, false); assert.equal(now, 100); assert.equal(checks, 2);
});

test('B2 progress includes scheduling steps and task start time without changing executor budget', () => {
  const session = { steps: 3, maxSteps: 8, createdAtMs: 4000, expiresAtMs: 121000 };
  const grant = { schedulingSteps: 2, createdAtMs: 1000, expiresAtMs: 121000 };
  const shown = computerProgressSession(session, grant), progress = createComputerAssistProgress({ now: () => 6000 });
  const status = progress.publish('running', '检查', shown);
  assert.equal(status.step, 5); assert.equal(status.maxSteps, 10); assert.equal(status.elapsedMs, 5000);
  assert.equal(session.steps, 3); assert.equal(session.maxSteps, 8);
  assert.equal(computerProgressSession(session, null), session);
  assert.equal(progress.get(shown).elapsedMs, 5000);
});

test('a non-finite session number never reaches a snapshot as NaN', () => {
  const progress = createComputerAssistProgress({ now: () => 5000 });
  const sessions = [
    { steps: 1, maxSteps: 10, createdAtMs: 1000, expiresAtMs: NaN },
    { steps: 1, maxSteps: 10, createdAtMs: NaN, expiresAtMs: 95000 },
    { steps: 1, maxSteps: 10 },
    { steps: NaN, maxSteps: NaN, createdAtMs: NaN, expiresAtMs: NaN },
    { steps: '2', maxSteps: Infinity, createdAtMs: Infinity, expiresAtMs: undefined },
  ];
  for (const session of sessions) {
    const event = progress.publish('running', '检查', session);
    for (const key of ['step', 'maxSteps', 'elapsedMs', 'remainingSeconds']) {
      assert.ok(Number.isFinite(event[key]), key + ' must stay finite for session ' + JSON.stringify(session));
    }
    const shown = progress.get(session);
    assert.ok(Number.isFinite(shown.elapsedMs) && Number.isFinite(shown.remainingSeconds));
  }
  const sound = { steps: 1, maxSteps: 10, createdAtMs: 1000, expiresAtMs: 95000 };
  assert.equal(progress.publish('running', '检查', sound).remainingSeconds, 90);
  assert.equal(progress.publish('running', '检查', { ...sound, expiresAtMs: NaN }).remainingSeconds, 0);
  assert.equal(progress.publish('running', '检查', { ...sound, createdAtMs: NaN }).elapsedMs, 0);
  assert.equal(progress.get({ ...sound, expiresAtMs: NaN }).remainingSeconds, 0);
  // An unusable session number must not move the counters that were already known.
  progress.publish('running', '检查', sound);
  assert.equal(progress.publish('running', '检查', { ...sound, steps: NaN, maxSteps: NaN }).step, 1);
});

test('an authorisation with no usable deadline cannot erase the deadline the session already holds', () => {
  const session = { steps: 3, maxSteps: 8, createdAtMs: 4000, expiresAtMs: 121000 };
  for (const authorization of [{}, { expiresAtMs: NaN }, { expiresAtMs: undefined },
    { expiresAtMs: Infinity }, { expiresAtMs: '121000' }, { expiresAtMs: null }]) {
    assert.equal(computerProgressSession(session, authorization).expiresAtMs, 121000,
      'authorization ' + JSON.stringify(authorization) + ' must keep the validated session deadline');
  }
  assert.equal(computerProgressSession(session, { expiresAtMs: 99000 }).expiresAtMs, 99000);
  assert.equal(computerProgressSession(session, { createdAtMs: NaN, expiresAtMs: 121000 }).createdAtMs, 4000);
  // Scheduling steps are a real step count or nothing: garbage must not change the budget.
  for (const schedulingSteps of [NaN, -2, 1.5, Infinity, '2', null]) {
    const shown = computerProgressSession(session, { schedulingSteps, expiresAtMs: 121000 });
    assert.equal(shown.steps, 3, 'schedulingSteps ' + String(schedulingSteps) + ' must not add steps');
    assert.equal(shown.maxSteps, 8);
  }
  const added = computerProgressSession(session, { schedulingSteps: 2, expiresAtMs: 121000 });
  assert.equal(added.steps, 5); assert.equal(added.maxSteps, 10);
  const broken = computerProgressSession({ ...session, steps: NaN, maxSteps: undefined }, { schedulingSteps: 2 });
  assert.equal(broken.steps, 2); assert.equal(broken.maxSteps, 2);
  assert.equal(computerProgressSession(session, null), session);
});

test('scan wait retains live target, budget and history rather than looking like a finished task', () => {
  const progress = createComputerAssistProgress({ now: () => 5000 });
  const session = { steps: 2, maxSteps: 10, targetDisplayName: 'synthetic', createdAtMs: 1000, expiresAtMs: 95000 };
  progress.publish('running', 'observed', session);
  const waiting = progress.publish('scan_required', 'scan', session);
  assert.equal(waiting.events.length, 2); assert.equal(waiting.remainingSeconds, 90);
  const answered = progress.publish('needs_answer', 'answer');
  assert.equal(answered.targetDisplayName, 'synthetic'); assert.equal(answered.maxSteps, 10);
  assert.equal(progress.publish('stopped', 'stop').events.length, 0);
});
