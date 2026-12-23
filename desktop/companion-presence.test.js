'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPresenceMonitor } = require('./companion-presence');

test('presence monitor dims pet during continuous focus and releases on lull', async () => {
  const focusEvents = [];
  const bubbles = [];
  let idle = 0;
  let calls = 0;

  const monitor = createPresenceMonitor({
    getIdleSeconds: () => idle,
    isBackendReady: () => true,
    isScreenLocked: () => false,
    isMainFocused: () => false,
    isPetVisible: () => true,
    getPersonaId: () => 'p_12345678',
    requestApi: async (_route, opts) => {
      calls += 1;
      const body = JSON.parse(opts.body);
      return { ok: true, action: 'speak', thought_id: 'th_1', text: '歇口气吧', trigger: body.trigger };
    },
    sendPetBubble: (payload) => bubbles.push(payload),
    sendPetFocusMode: (muted) => focusEvents.push(muted),
    now: () => new Date(2026, 10, 30, 15, 0, 0),
  });

  // 3 consecutive active ticks (idle <= 2s) -> enters focus mute
  idle = 1;
  await monitor.tick();
  await monitor.tick();
  assert.deepEqual(focusEvents, []);
  await monitor.tick();
  assert.deepEqual(focusEvents, [true]);
  assert.equal(calls, 0);

  // User pauses for 12s -> exits focus mute and fires gentle_lull micro-transition
  idle = 12;
  await monitor.tick();
  assert.deepEqual(focusEvents, [true, false]);
  assert.equal(calls, 1);
  assert.equal(bubbles.length, 1);
  assert.equal(bubbles[0].trigger, 'gentle_lull');
});

test('presence monitor detects idle_return after >= 15 min away and skips when main window focused', async () => {
  let idle = 960;
  let mainFocused = true;
  const triggers = [];

  const monitor = createPresenceMonitor({
    getIdleSeconds: () => idle,
    isBackendReady: () => true,
    isScreenLocked: () => false,
    isMainFocused: () => mainFocused,
    isPetVisible: () => true,
    getPersonaId: () => 'p_12345678',
    requestApi: async (_route, opts) => {
      triggers.push(JSON.parse(opts.body).trigger);
      return { ok: true, action: 'hold' };
    },
    sendPetBubble: () => {},
    sendPetFocusMode: () => {},
    now: () => new Date(2026, 10, 30, 16, 0, 0),
  });

  // Away for 16 minutes
  await monitor.tick();
  // Returns while main chat window is focused -> suppressed
  idle = 1;
  const skipped = await monitor.tick();
  assert.equal(skipped.reason, 'main_focused');
  assert.deepEqual(triggers, []);

  // Away again and returns while working outside chat -> triggers idle_return
  mainFocused = false;
  idle = 1000;
  await monitor.tick();
  idle = 2;
  await monitor.tick();
  assert.deepEqual(triggers, ['idle_return']);
});

test('manual focus mode overrides automatic release until turned off', () => {
  const focusEvents = [];
  const monitor = createPresenceMonitor({
    getIdleSeconds: () => 20,
    isBackendReady: () => true,
    isScreenLocked: () => false,
    isMainFocused: () => false,
    isPetVisible: () => true,
    getPersonaId: () => '',
    requestApi: async () => ({ ok: true }),
    sendPetBubble: () => {},
    sendPetFocusMode: (muted) => focusEvents.push(muted),
    now: () => new Date(2026, 10, 30, 14, 0, 0),
  });

  assert.equal(monitor.setManualFocus(true), true);
  monitor.classifyTick(20, new Date(2026, 10, 30, 14, 0, 0));
  assert.equal(monitor.getState().focusMuted, true);
  assert.equal(monitor.setManualFocus(false), false);
  assert.deepEqual(focusEvents, [true, false]);
});

test('presence monitor delivers quiet_checkin to chat even when pet window is hidden', async () => {
  const chatDelivered = [];
  const petBubbles = [];
  let idle = 30;
  let nowMs = new Date(2026, 11, 1, 15, 0, 0).getTime();

  const monitor = createPresenceMonitor({
    getIdleSeconds: () => idle,
    isBackendReady: () => true,
    isScreenLocked: () => false,
    isMainFocused: () => false,
    isPetVisible: () => false,
    isChatBusy: () => false,
    getPersonaId: () => 'p_12345678',
    quietCheckIntervalMs: 60000,
    requestApi: async (_route, opts) => {
      const body = JSON.parse(opts.body);
      assert.equal(body.deliver_to_chat, true);
      return {
        ok: true,
        action: 'speak',
        thought_id: 'th_q1',
        message_id: 'a'.repeat(32),
        created_at: 1796100000,
        text: '好一会儿没聊天啦，在忙什么呢？',
        emotion: 'neutral',
        trigger: body.trigger,
      };
    },
    sendPetBubble: (payload) => petBubbles.push(payload),
    sendChatProactive: (payload) => chatDelivered.push(payload),
    sendPetFocusMode: () => {},
    now: () => new Date(nowMs),
  });

  const first = await monitor.tick();
  assert.equal(first.action, 'speak');
  assert.equal(first.trigger, 'quiet_checkin');
  assert.equal(chatDelivered.length, 1);
  assert.equal(chatDelivered[0].text, '好一会儿没聊天啦，在忙什么呢？');
  assert.equal(petBubbles.length, 0);

  // Within quietCheckIntervalMs it does not re-probe immediately
  idle = 40;
  nowMs += 15000;
  const second = await monitor.tick();
  assert.equal(second.skipped, true);
  assert.equal(second.reason, 'no_transition');
});

test('presence monitor blocks false gentle_lull/focus during Agent runs, forwards agent_activity on quiet_checkin, and honors post-finish grace', async () => {
  const focusEvents = [];
  const sentBodies = [];
  let idle = 1;
  let nowMs = new Date(2026, 11, 22, 15, 48, 0).getTime();
  let agentActivity = {
    running: true,
    phase: 'running',
    projectTitle: '12-虚拟局域网配置',
    prompt: '按连线方案完成 21 台设备连线',
    stepCount: 132,
    startedAt: nowMs - 20 * 60_000,
    elapsedMin: 20,
    awaitingApproval: false,
  };

  const monitor = createPresenceMonitor({
    getIdleSeconds: () => idle,
    isBackendReady: () => true,
    isScreenLocked: () => false,
    isMainFocused: () => false,
    isPetVisible: () => true,
    getAgentActivity: () => agentActivity,
    getPersonaId: () => 'p_12345678',
    quietCheckIntervalMs: 60000,
    agentPostFinishGraceMs: 90000,
    requestApi: async (_route, opts) => {
      const body = JSON.parse(opts.body);
      sentBodies.push(body);
      return { ok: true, action: 'hold', reason: 'cooldown' };
    },
    sendPetBubble: () => {},
    sendChatProactive: () => {},
    sendPetFocusMode: (muted) => focusEvents.push(muted),
    now: () => new Date(nowMs),
  });

  // Agent simulates mouse activity (idle=1) then thinks (idle=12):
  // must NEVER dim pet or emit gentle_lull; first probe is quiet_checkin carrying agent_activity.
  await monitor.tick();
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0].trigger, 'quiet_checkin');
  assert.equal(sentBodies[0].agent_activity.running, true);
  assert.equal(sentBodies[0].agent_activity.stepCount, 132);

  nowMs += 10_000;
  await monitor.tick();
  nowMs += 10_000;
  await monitor.tick();
  idle = 15;
  nowMs += 10_000;
  const duringPause = await monitor.tick();
  assert.equal(duringPause.skipped, true);
  assert.equal(duringPause.reason, 'agent_running_wait');
  assert.deepEqual(focusEvents, [], 'Agent GUI clicks must never toggle focus mute');
  assert.equal(sentBodies.length, 1, 'must never emit gentle_lull while Agent runs');

  // Agent finishes: within 90s grace period, pauses must still be skipped cleanly
  agentActivity = { running: false, phase: 'idle', lastFinishedAt: nowMs };
  nowMs += 20_000;
  idle = 15;
  const graceSkip = await monitor.tick();
  assert.equal(graceSkip.skipped, true);
  assert.equal(graceSkip.reason, 'agent_just_finished');
  assert.equal(sentBodies.length, 1);
});
