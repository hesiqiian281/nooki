'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createPresenceScheduler, resolveProactiveTitle } = require('./presence-scheduler');

function makeFakeWin({ focused = false, visible = true } = {}) {
  const sent = [];
  return {
    sent,
    isDestroyed: () => false,
    isFocused: () => focused,
    isVisible: () => visible,
    isMinimized: () => false,
    webContents: { send: (ch, payload) => sent.push({ ch, payload }) },
  };
}

test('deliverProactive enforces anti-collision OS toast cooldown while urgent reminders and hotkeys bypass it', () => {
  let clock = 100_000;
  const toasts = [];
  const mainWin = makeFakeWin({ focused: false });
  const petWin = makeFakeWin({ visible: true });

  const scheduler = createPresenceScheduler({
    getMainWindow: () => mainWin,
    getPetWindow: () => petWin,
    now: () => clock,
    notifyCooldownMs: 45_000,
    notifier: { notify: (n) => toasts.push(n), dismiss: () => {} },
    createPresenceMonitor: () => ({ start() {}, stop() {}, setManualFocus: (v) => v }),
  });

  // 1) First normal alert notifies both chat + OS toast + pet bubble
  const r1 = scheduler.deliverProactive(
    { text: '内存有点高了', trigger: 'system_monitor', systemAlert: { category: 'memory' } },
    { allowNotify: true, sendPetBubble: true },
  );
  assert.equal(r1.delivered, true);
  assert.equal(r1.notified, true);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].title, '鲸鱼娘 · 电脑状态提醒');
  assert.equal(petWin.sent.length, 1);

  // 2) Second normal alert 10s later still enters chat, but OS toast is suppressed (anti-collision!)
  clock += 10_000;
  const r2 = scheduler.deliverProactive(
    { text: '刚刷到一条好玩的新闻', trigger: 'surf_share', surfCard: { title: 't' } },
    { allowNotify: true },
  );
  assert.equal(r2.delivered, true);
  assert.equal(r2.notified, false);
  assert.equal(toasts.length, 1);
  assert.equal(mainWin.sent.length, 2);

  // 3) Urgent desktop_reminder and hotkey bypass cooldown immediately!
  const r3 = scheduler.deliverProactive(
    { text: '该关灯睡觉啦', trigger: 'desktop_reminder' },
    { allowNotify: true },
  );
  assert.equal(r3.notified, true);
  assert.equal(toasts.length, 2);
  assert.equal(toasts[1].title, '鲸鱼娘 · 定时提醒');

  const r4 = scheduler.deliverProactive(
    { text: '这车改得挺帅', trigger: 'hotkey' },
    { allowNotify: true },
  );
  assert.equal(r4.notified, true);
  assert.equal(toasts.length, 3);
  assert.equal(toasts[2].title, '鲸鱼娘 · 瞄了一眼屏幕');

  // 4) After cooldown window elapses, normal alerts notify again
  clock += 46_000;
  const r5 = scheduler.deliverProactive(
    { text: '又过一会儿啦', trigger: 'game_watch' },
    { allowNotify: true },
  );
  assert.equal(r5.notified, true);
  assert.equal(toasts[3].title, '鲸鱼娘 · 围观游戏');
});

test('manual focus mode mutes non-urgent toasts and stop() tears down timers and global hotkey', async () => {
  const registered = [];
  const unregistered = [];
  const cleared = [];
  let dismissed = false;
  let presenceStopped = false;
  let nextTimerId = 1;
  const toasts = [];

  const scheduler = createPresenceScheduler({
    getMainWindow: () => makeFakeWin({ focused: false }),
    notifier: { notify: (n) => toasts.push(n), dismiss: () => { dismissed = true; } },
    globalShortcut: {
      register: (accel) => { registered.push(accel); return true; },
      unregister: (accel) => { unregistered.push(accel); },
    },
    every: () => ({ id: nextTimerId++, unref() {} }),
    clear: (t) => cleared.push(t.id),
    createPresenceMonitor: () => ({
      start() {},
      stop() { presenceStopped = true; },
      setManualFocus: (v) => v,
    }),
  });

  scheduler.start();
  assert.deepEqual(registered, ['Alt+Shift+S']);

  scheduler.setManualFocus(true);
  const muted = scheduler.deliverProactive({ text: '闲聊一下', trigger: 'gentle_lull' }, { allowNotify: true });
  assert.equal(muted.notified, false);
  assert.equal(toasts.length, 0);

  const urgent = scheduler.deliverProactive({ text: '吃药提醒', trigger: 'desktop_reminder' }, { allowNotify: true });
  assert.equal(urgent.notified, true);
  assert.equal(toasts.length, 1);

  scheduler.stop();
  assert.deepEqual(unregistered, ['Alt+Shift+S']);
  assert.equal(cleared.length, 4);
  assert.equal(presenceStopped, true);
  assert.equal(dismissed, true);
  assert.equal(resolveProactiveTitle({ surfCard: { title: 'a' } }), '鲸鱼娘 · 冲浪分享');
});

test('single-flight guard prevents concurrent re-entry of a slow background job', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });

  const scheduler = createPresenceScheduler({
    isBackendReady: () => true,
    requestApi: async () => {
      calls += 1;
      await gate;
      return { ok: true, items: [] };
    },
    createPresenceMonitor: () => ({ start() {}, stop() {}, setManualFocus: (v) => v }),
  });

  const p1 = scheduler.runJobNow('desktopReminders');
  const p2 = scheduler.runJobNow('desktopReminders');
  release();
  await Promise.all([p1, p2]);
  assert.equal(calls, 1);
});

test('gameWatch job skips auto screen peek while Agent is actively running', async () => {
  let apiCalls = 0;
  const scheduler = createPresenceScheduler({
    isBackendReady: () => true,
    isScreenLocked: () => false,
    getAgentActivity: () => ({ running: true, phase: 'running', stepCount: 45 }),
    requestApi: async () => {
      apiCalls += 1;
      return { ok: true, settings: { game_watch_enabled: true } };
    },
    createPresenceMonitor: () => ({ start() {}, stop() {}, setManualFocus: (v) => v }),
  });

  await scheduler.runJobNow('gameWatch');
  assert.equal(apiCalls, 0, 'gameWatch must skip while Agent drives desktop GUI');
});
