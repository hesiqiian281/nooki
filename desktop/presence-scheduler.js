'use strict';
// Unified background presence, polling & anti-collision notification scheduler
// extracted from desktop/ipc-chat.js (v0.2.5 Phase 2).

const URGENT_TRIGGERS = new Set(['desktop_reminder', 'hotkey']);

function resolveProactiveTitle(payload) {
  if (!payload || typeof payload !== 'object') return '鲸鱼娘给你发了条消息';
  if (payload.trigger === 'desktop_reminder') return '鲸鱼娘 · 定时提醒';
  if (payload.trigger === 'game_watch') return '鲸鱼娘 · 围观游戏';
  if (payload.trigger === 'hotkey') return '鲸鱼娘 · 瞄了一眼屏幕';
  if (payload.surfCard) return '鲸鱼娘 · 冲浪分享';
  if (payload.systemAlert) return '鲸鱼娘 · 电脑状态提醒';
  return '鲸鱼娘给你发了条消息';
}

function createPresenceScheduler(options = {}) {
  const {
    getMainWindow = () => null,
    getPetWindow = () => null,
    isBackendReady = () => false,
    isScreenLocked = () => false,
    isChatBusy = () => false,
    getAgentActivity = () => ({ running: false, phase: 'idle', lastFinishedAt: 0 }),
    getPersonaId = () => '',
    getPreferences = () => ({}),
    requestApi = async () => null,
    powerMonitor = null,
    desktopCapturer = null,
    globalShortcut = null,
    notifier = null,
    screenPeek = require('./screen-peek'),
    createPresenceMonitor = require('./companion-presence').createPresenceMonitor,
    createDesktopSignalTracker = require('./desktop-signals').createDesktopSignalTracker,
    mediaControl = require('./media-control'),
    now = () => Date.now(),
    every = setInterval,
    clear = clearInterval,
    notifyCooldownMs = 45_000,
    gameWatchCooldownMs = 210_000,
    intervals = {},
  } = options;

  let peekSettings = {
    screen_peek_on_mention: true,
    screen_peek_hotkey: 'Alt+Shift+S',
    game_watch_enabled: false,
  };
  let registeredPeekHotkey = '';
  let peekInFlight = false;
  let peekBootSynced = false;
  let lastGameWatchSpeakAt = 0;
  let lastGameWatchHash = '';
  let lastGameWatchActive = false;
  let lastGameWatchLabel = '';
  let lastNormalNotifyAt = 0;
  let manualFocusMuted = false;
  let lastMainHidden = false;
  let powerListenersBound = false;
  let schedulerRunning = false;
  let lastEveningMusicProbeAt = now();
  let lastReportedEveningArtistKey = '';

  const jobs = new Map();
  const signalTracker = createDesktopSignalTracker({ now });

  function reportSensorySignal(kind, label, minutes = 0) {
    const clean = String(label || '').trim().slice(0, 36);
    if (!clean || !isBackendReady()) return;
    void requestApi('/app/api/companion/memory/sensory-signal', {
      method: 'POST',
      timeoutMs: 5000,
      body: JSON.stringify({
        persona_id: getPersonaId(),
        kind,
        label: clean,
        minutes: Number(minutes) || 0,
      }),
    }).catch(() => {});
  }

  function broadcastDesktopReaction(ev) {
    if (!ev || typeof ev !== 'object' || !ev.type) return;
    if (ev.type === 'game_exit' && ev.gameName && Number(ev.durationMin) > 0) {
      reportSensorySignal('game_session', ev.gameName, ev.durationMin);
    }
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('companion:desktop-reaction', ev);
    }
  }

  function emitDesktopReactions(events) {
    if (!Array.isArray(events) || !events.length) return;
    for (const ev of events) broadcastDesktopReaction(ev);
  }

  function onPowerLockOrSuspend() {
    emitDesktopReactions(signalTracker.onScreenLock(now()));
  }

  function onPowerUnlockOrResume() {
    emitDesktopReactions(signalTracker.onScreenUnlock(now()));
  }

  function sendPetBubbleIfVisible(payload) {
    const petWin = getPetWindow();
    if (petWin && !petWin.isDestroyed() && petWin.isVisible?.()) {
      petWin.webContents.send('pet:proactive-bubble', payload);
    }
  }

  function deliverProactive(payload, { allowNotify = true, sendPetBubble = false } = {}) {
    if (!payload?.text) return { delivered: false, notified: false };
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('companion:proactive-message', payload);
    }
    if (sendPetBubble) {
      sendPetBubbleIfVisible(payload);
    }
    const prefs = getPreferences() || {};
    const mainFocused = Boolean(
      win && !win.isDestroyed() && win.isVisible?.() === true && win.isMinimized?.() !== true && win.isFocused?.() === true,
    );
    const isUrgent = URGENT_TRIGGERS.has(String(payload.trigger || ''));
    const nowMs = now();
    const withinCooldown = !isUrgent && lastNormalNotifyAt > 0 && (nowMs - lastNormalNotifyAt) < notifyCooldownMs;
    const blockedByFocus = !isUrgent && manualFocusMuted;

    let notified = false;
    if (
      allowNotify
      && notifier
      && !mainFocused
      && !isScreenLocked()
      && prefs.r37Notify_proactive !== false
      && !withinCooldown
      && !blockedByFocus
    ) {
      const body = String(payload.text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, 140);
      notifier.notify({
        key: `proactive-${payload.thoughtId || payload.messageId || nowMs}`,
        title: resolveProactiveTitle(payload),
        body,
        onActivate() {
          try {
            const w = getMainWindow();
            if (!w || w.isDestroyed()) return;
            if (w.isMinimized?.()) w.restore();
            w.show();
            w.focus();
            w.webContents?.send('app:navigate', 'chat');
          } catch { /* ignore focus errors */ }
        },
      });
      notified = true;
      if (!isUrgent) lastNormalNotifyAt = nowMs;
    }
    return { delivered: true, notified };
  }

  function broadcastGameWatchStatus(watching, gameLabel = '') {
    const cleanWatch = Boolean(watching);
    const cleanLabel = String(gameLabel || '');
    if (cleanWatch === lastGameWatchActive && cleanLabel === lastGameWatchLabel) return;
    lastGameWatchActive = cleanWatch;
    lastGameWatchLabel = cleanLabel;
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('companion:game-watch-status', { watching: cleanWatch, gameLabel: cleanLabel });
    }
  }

  function syncPeekSettings(next) {
    if (!next || typeof next !== 'object') return { ...peekSettings };
    if (typeof next.screen_peek_on_mention === 'boolean') {
      peekSettings.screen_peek_on_mention = next.screen_peek_on_mention;
    }
    if (typeof next.game_watch_enabled === 'boolean') {
      peekSettings.game_watch_enabled = next.game_watch_enabled;
      if (!peekSettings.game_watch_enabled) {
        lastGameWatchHash = '';
        broadcastGameWatchStatus(false, '');
      }
    }
    if (typeof next.screen_peek_hotkey === 'string') {
      const want = next.screen_peek_hotkey.trim().slice(0, 32);
      peekSettings.screen_peek_hotkey = want;
      if (want !== registeredPeekHotkey && globalShortcut?.register) {
        if (registeredPeekHotkey) {
          try { globalShortcut.unregister(registeredPeekHotkey); } catch { /* ignore */ }
          registeredPeekHotkey = '';
        }
        if (want) {
          try {
            const ok = globalShortcut.register(want, () => {
              void runDirectScreenPeek('hotkey');
            });
            if (ok) registeredPeekHotkey = want;
          } catch { /* ignore invalid/occupied hotkey */ }
        }
      }
    }
    return { ...peekSettings };
  }

  async function runDirectScreenPeek(trigger = 'hotkey') {
    if (peekInFlight || !isBackendReady() || isScreenLocked()) return;
    const requireGaming = trigger === 'game_watch';
    if (requireGaming && (isChatBusy() || !peekSettings.game_watch_enabled)) return;
    peekInFlight = true;
    try {
      const fg = await requestApi(
        `/app/api/system/monitor/foreground${requireGaming ? '?require_gaming=1' : ''}`,
        { timeoutMs: 5000 },
      );
      if (fg?.settings && typeof fg.settings === 'object') {
        syncPeekSettings(fg.settings);
      }
      if (requireGaming) {
        broadcastGameWatchStatus(Boolean(peekSettings.game_watch_enabled && fg?.eligible), fg?.target?.label || '');
      }
      if (!fg?.ok || !fg.eligible || !fg.target) return;
      if (requireGaming && (now() - lastGameWatchSpeakAt) < gameWatchCooldownMs) return;
      const cap = await screenPeek.captureTargetWindow({
        desktopCapturer,
        target: fg.target,
      });
      if (!cap?.ok || !cap.dataUrl) return;
      if (requireGaming && lastGameWatchHash && cap.dhash) {
        const diff = screenPeek.hammingDistanceHex(lastGameWatchHash, cap.dhash);
        if (diff < 6) return;
      }
      if (cap.dhash) lastGameWatchHash = cap.dhash;
      const res = await requestApi('/app/api/companion/screen-peek', {
        method: 'POST',
        timeoutMs: 35000,
        body: JSON.stringify({
          persona_id: getPersonaId(),
          image_data_url: cap.dataUrl,
          target_label: fg.target.label || fg.target.title || '屏幕画面',
          target_title: fg.target.title || '',
          is_gaming: Boolean(fg.target.is_gaming),
          trigger,
        }),
      });
      if (res?.ok && res.action === 'speak' && res.text) {
        if (requireGaming) lastGameWatchSpeakAt = now();
        const payload = {
          thoughtId: `peek-${res.message_id || now()}`,
          messageId: String(res.message_id || ''),
          createdAt: Number(res.created_at || now() / 1000),
          text: String(res.text || ''),
          emotion: String(res.emotion || 'neutral'),
          trigger,
          personaId: String(res.persona_id || getPersonaId() || ''),
          screenPeek: String(res.screen_peek || fg.target.label || ''),
        };
        deliverProactive(payload, { allowNotify: true, sendPetBubble: true });
      }
    } catch { /* non-fatal screen peek */ } finally {
      peekInFlight = false;
    }
  }

  const companionPresence = createPresenceMonitor({
    getIdleSeconds: () => {
      try { return powerMonitor?.getSystemIdleTime?.() || 0; } catch { return 0; }
    },
    isBackendReady,
    isScreenLocked,
    isMainFocused: () => {
      const win = getMainWindow();
      return Boolean(win && !win.isDestroyed() && win.isFocused?.());
    },
    isPetVisible: () => {
      const petWin = getPetWindow();
      return Boolean(petWin && !petWin.isDestroyed() && petWin.isVisible?.());
    },
    isChatBusy,
    getAgentActivity,
    getPersonaId,
    requestApi: (route, opts) => requestApi(route, { timeoutMs: 20000, ...opts }),
    sendPetBubble: (payload) => {
      const petWin = getPetWindow();
      if (petWin && !petWin.isDestroyed()) {
        petWin.webContents.send('pet:proactive-bubble', payload);
      }
    },
    sendChatProactive: (payload) => deliverProactive(payload, { allowNotify: true }),
    sendPetFocusMode: (muted) => {
      const petWin = getPetWindow();
      if (petWin && !petWin.isDestroyed()) {
        petWin.webContents.send('pet:focus-mode', Boolean(muted));
      }
    },
  });

  function registerJob(name, intervalMs, handler) {
    const job = { inFlight: false, timer: null, intervalMs, handler };
    job.run = async () => {
      if (job.inFlight) return;
      job.inFlight = true;
      try {
        await handler();
      } catch { /* isolated background job error */ } finally {
        job.inFlight = false;
      }
    };
    jobs.set(name, job);
    return job;
  }

  registerJob('systemMonitor', intervals.systemMonitor || 20_000, async () => {
    if (!isBackendReady() || isScreenLocked()) return;
    const pid = getPersonaId();
    const res = await requestApi('/app/api/system/monitor/tick', {
      method: 'POST',
      timeoutMs: 15000,
      body: JSON.stringify({ persona_id: pid }),
    });
    if (res?.ok && res.action === 'alert' && res.text) {
      deliverProactive({
        thoughtId: String(res.alert_id || ''),
        messageId: String(res.message_id || ''),
        createdAt: Number(res.created_at || now() / 1000),
        text: String(res.text || ''),
        emotion: String(res.emotion || 'calm'),
        trigger: 'system_monitor',
        personaId: pid,
        systemAlert: res.system_alert || null,
      }, { allowNotify: true, sendPetBubble: true });
    }
  });

  registerJob('desktopReminders', intervals.desktopReminders || 20_000, async () => {
    if (!isBackendReady()) return;
    const res = await requestApi('/app/api/reminders/tick', {
      method: 'POST',
      timeoutMs: 12000,
      body: '{}',
    });
    if (res?.ok && Array.isArray(res.items)) {
      for (const item of res.items) {
        if (!item?.text) continue;
        deliverProactive({
          thoughtId: String(item.reminder_id || ''),
          messageId: String(item.message_id || ''),
          createdAt: Number(item.created_at || now() / 1000),
          text: String(item.text || ''),
          emotion: 'joy',
          trigger: 'desktop_reminder',
          personaId: String(item.persona_id || getPersonaId() || ''),
        }, { allowNotify: true, sendPetBubble: true });
      }
    }
  });

  registerJob('surfIdle', intervals.surfIdle || 300_000, async () => {
    if (!isBackendReady() || isScreenLocked() || isChatBusy()) return;
    const pid = getPersonaId();
    const res = await requestApi('/app/api/surf/tick', {
      method: 'POST',
      timeoutMs: 35000,
      body: JSON.stringify({ persona_id: pid, force: false }),
    });
    if (res?.ok && res.action === 'shared' && res.text) {
      deliverProactive({
        thoughtId: String(res.item?.id || ''),
        messageId: String(res.message_id || ''),
        createdAt: Number(res.created_at || now() / 1000),
        text: String(res.text || ''),
        emotion: String(res.emotion || 'neutral'),
        trigger: 'surf_share',
        personaId: String(res.persona_id || pid || ''),
        surfCard: res.surf_card || null,
      }, { allowNotify: true, sendPetBubble: true });
    }
  });

  registerJob('gameWatch', intervals.gameWatch || 60_000, async () => {
    if (!isBackendReady() || isScreenLocked()) return;
    if (getAgentActivity?.()?.running) return;
    if (!peekBootSynced) {
      peekBootSynced = true;
      try {
        const st = await requestApi('/app/api/system/monitor/status', { timeoutMs: 6000 });
        if (st?.settings) syncPeekSettings(st.settings);
      } catch {
        peekBootSynced = false;
      }
    }
    if (!peekSettings.game_watch_enabled) {
      broadcastGameWatchStatus(false, '');
      return;
    }
    await runDirectScreenPeek('game_watch');
  });

  registerJob('desktopSignals', intervals.desktopSignals || 5_000, async () => {
    const win = getMainWindow();
    const isHiddenNow = Boolean(
      !win || win.isDestroyed() || win.isVisible?.() === false || win.isMinimized?.() === true,
    );
    if (isHiddenNow && !lastMainHidden) {
      lastMainHidden = true;
      emitDesktopReactions(signalTracker.onWindowHidden(now()));
    } else if (!isHiddenNow && lastMainHidden) {
      lastMainHidden = false;
      emitDesktopReactions(signalTracker.onWindowVisible(now()));
    }
    if (!isBackendReady() || isScreenLocked()) return;
    const sig = await requestApi('/app/api/system/monitor/desktop-signals', { timeoutMs: 4000 });
    if (!sig || sig.ok === false) return;
    let mediaPlaying = false;
    if (sig.is_window_fullscreen && sig.is_browser && !sig.is_video_player && !sig.is_gaming && mediaControl?.getMediaStatus) {
      try {
        const ms = await mediaControl.getMediaStatus();
        mediaPlaying = Boolean(ms?.ok && ms.hasSession && ms.status === 'playing');
      } catch { /* non-fatal SMTC probe */ }
    }
    let idleSeconds = 0;
    try { idleSeconds = powerMonitor?.getSystemIdleTime?.() || 0; } catch { idleSeconds = 0; }
    const nowMs = now();
    // Phase 4: Low-frequency (every 30m) evening SMTC artist sensing for 0-Token music preference
    if (mediaControl?.getMediaStatus && (nowMs - lastEveningMusicProbeAt) >= 30 * 60_000) {
      const hr = new Date(nowMs).getHours();
      if (hr >= 18 || hr < 4) {
        lastEveningMusicProbeAt = nowMs;
        try {
          const ms = await mediaControl.getMediaStatus();
          const artist = String(ms?.artist || '').trim().slice(0, 36);
          const dayTag = new Date(nowMs).toISOString().slice(0, 10);
          const dedupKey = `${dayTag}:${artist.toLowerCase()}`;
          if (ms?.ok && ms.hasSession && ms.status === 'playing' && artist && dedupKey !== lastReportedEveningArtistKey) {
            lastReportedEveningArtistKey = dedupKey;
            reportSensorySignal('evening_music', artist, 0);
          }
        } catch { /* non-fatal evening music probe */ }
      } else {
        lastEveningMusicProbeAt = nowMs;
      }
    }
    emitDesktopReactions(signalTracker.ingest({
      ...sig,
      media_playing: mediaPlaying,
      idle_seconds: idleSeconds,
      ts: nowMs,
    }));
  });

  function bindPowerListeners() {
    if (!schedulerRunning || powerListenersBound || !powerMonitor?.on) return;
    powerListenersBound = true;
    try {
      powerMonitor.on('lock-screen', onPowerLockOrSuspend);
      powerMonitor.on('suspend', onPowerLockOrSuspend);
      powerMonitor.on('unlock-screen', onPowerUnlockOrResume);
      powerMonitor.on('resume', onPowerUnlockOrResume);
    } catch { powerListenersBound = false; }
  }

  function start({ appWhenReady = null } = {}) {
    schedulerRunning = true;
    companionPresence.start(intervals.presence || 10_000);
    for (const job of jobs.values()) {
      if (job.timer) continue;
      job.timer = every(() => { void job.run(); }, job.intervalMs);
      job.timer.unref?.();
    }
    if (appWhenReady) {
      Promise.resolve(appWhenReady).then(() => {
        if (!schedulerRunning) return;
        bindPowerListeners();
        if (peekSettings.screen_peek_hotkey && !registeredPeekHotkey) {
          syncPeekSettings(peekSettings);
        }
      }).catch(() => {});
    } else {
      bindPowerListeners();
      if (peekSettings.screen_peek_hotkey && !registeredPeekHotkey) {
        syncPeekSettings(peekSettings);
      }
    }
  }

  function stop() {
    schedulerRunning = false;
    for (const job of jobs.values()) {
      if (job.timer) {
        clear(job.timer);
        job.timer = null;
      }
    }
    if (powerListenersBound && powerMonitor) {
      const off = powerMonitor.removeListener?.bind(powerMonitor) || powerMonitor.off?.bind(powerMonitor);
      if (off) {
        try {
          off('lock-screen', onPowerLockOrSuspend);
          off('suspend', onPowerLockOrSuspend);
          off('unlock-screen', onPowerUnlockOrResume);
          off('resume', onPowerUnlockOrResume);
        } catch { /* ignore */ }
      }
      powerListenersBound = false;
    }
    if (registeredPeekHotkey && globalShortcut?.unregister) {
      try { globalShortcut.unregister(registeredPeekHotkey); } catch { /* ignore */ }
      registeredPeekHotkey = '';
    }
    companionPresence.stop();
    notifier?.dismiss?.();
  }

  return {
    start,
    stop,
    deliverProactive,
    syncPeekSettings,
    getPeekSettings: () => ({ ...peekSettings }),
    runDirectScreenPeek,
    notifyScreenLock: () => onPowerLockOrSuspend(),
    notifyScreenUnlock: () => onPowerUnlockOrResume(),
    notifyWindowVisibility: (visible) => {
      if (visible) {
        lastMainHidden = false;
        emitDesktopReactions(signalTracker.onWindowVisible(now()));
      } else {
        lastMainHidden = true;
        emitDesktopReactions(signalTracker.onWindowHidden(now()));
      }
    },
    getDesktopSignalSnapshot: () => signalTracker.getSnapshot(),
    setManualFocus(enabled) {
      manualFocusMuted = Boolean(enabled);
      return companionPresence.setManualFocus(manualFocusMuted);
    },
    runJobNow: (name) => jobs.get(name)?.run?.(),
    _jobs: jobs,
  };
}

module.exports = {
  createPresenceScheduler,
  resolveProactiveTitle,
};
