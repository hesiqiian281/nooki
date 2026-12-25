'use strict';
// Phase 3 (v0.3.0): 0-Token cross-screen desktop reaction state machine.
// Consumes strictly sanitized metadata (window category, non-private process name,
// fullscreen flag, game name, battery %, system idle seconds) — NEVER reads clipboard
// or raw sensitive window titles.

const WORK_CATEGORIES = new Set(['dev', 'work', 'study', 'office', 'creative']);
const IGNORED_SWITCH_CATS = new Set(['', 'none', 'error', 'disabled', 'unsupported']);

const DEFAULT_CONFIG = Object.freeze({
  gameMinDurationMs: 15 * 60_000,         // 15m gaming before exit greeting
  gameExitCooldownMs: 2 * 3_600_000,      // 2h cooldown
  deepFlowMinMs: 40 * 60_000,             // 40m single work/IDE/doc window
  deepFlowCooldownMs: 60 * 60_000,        // 60m cooldown on water-break greeting
  rapidSwitchWindowMs: 60_000,            // 60s rolling window
  rapidSwitchThreshold: 14,               // >= 14 switches in 60s
  rapidSwitchCooldownMs: 60 * 60_000,     // 60m cooldown
  lowBatteryThresholdPct: 20,             // laptop unplugged < 20%
  lowBatteryRecoverPct: 25,               // hysteresis when battery rises
  unlockMinAwayMs: 20 * 60_000,           // >= 20m locked/suspended
  unlockCooldownMs: 20 * 60_000,
  sedentaryThresholdMs: 90 * 60_000,      // 90m continuous active time
  sedentaryResetIdleSec: 180,             // >= 3m idle resets sedentary timer
  sedentaryCooldownMs: 90 * 60_000,
  offlineTraceMinAwayMs: 2 * 3_600_000,   // >= 2h hidden/away spawns traces
  offlineTraceCooldownMs: 2 * 3_600_000,
  maxDeltaMs: 30_000,                     // cap single tick delta so sleep doesn't count
});

function createDesktopSignalTracker(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const cfg = { ...DEFAULT_CONFIG, ...(options.config || {}) };

  const lastFired = {
    game_exit: 0,
    deep_flow_greet: 0,
    rapid_switch: 0,
    unlock_welcome: 0,
    sedentary_90m: 0,
    offline_traces: 0,
  };

  let lastSampleAt = 0;

  // Rule 1: Gaming session tracking (silent during play; greets on exit)
  let gameStartAt = 0;
  let activeGameName = '';

  // Rule 2: Deep flow & rapid window switching
  let flowKey = '';
  let flowStartAt = 0;
  let inDeepFlow = false;
  let lastSwitchKey = '';
  let switchTimestamps = [];

  // Rule 3: Media fullscreen watching
  let inMediaFullscreen = false;

  // Rule 4: Low battery (laptop only) & unlock welcome
  let lowBatteryActive = false;
  let lowBatterySpokenThisCycle = false;
  let lockedAt = 0;

  // Rule 5: Sedentary 90m continuous activity
  let sedentaryActiveMs = 0;

  // Rule 6: Window hidden / offline traces
  let windowHiddenAt = 0;

  function canFire(key, cooldownMs, ts) {
    return lastFired[key] === 0 || (ts - lastFired[key]) >= cooldownMs;
  }

  function sanitizeText(val, maxLen = 36) {
    return String(val || '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, maxLen);
  }

  function ingest(sample = {}) {
    const ts = Number.isFinite(sample.ts) ? sample.ts : now();
    const events = [];
    if (!sample || sample.ok === false) return events;

    const deltaMs = lastSampleAt > 0
      ? Math.max(0, Math.min(cfg.maxDeltaMs, ts - lastSampleAt))
      : 0;
    lastSampleAt = ts;

    const category = sanitizeText(sample.category || 'other', 24).toLowerCase();
    const processName = category === 'private' ? '' : sanitizeText(sample.process || '', 48).toLowerCase();
    const isGaming = Boolean(sample.is_gaming);
    const gameName = isGaming ? sanitizeText(sample.game_name || '', 36) : '';
    const isWinFs = Boolean(sample.is_window_fullscreen);
    const isVideoPlayer = Boolean(sample.is_video_player);
    const isBrowser = Boolean(sample.is_browser);
    const mediaPlaying = Boolean(sample.media_playing);
    const idleSeconds = Math.max(0, Number(sample.idle_seconds) || 0);
    const batteryPct = typeof sample.battery_pct === 'number' && Number.isFinite(sample.battery_pct)
      ? Math.max(0, Math.min(100, Math.round(sample.battery_pct)))
      : null;
    const powerPlugged = typeof sample.power_plugged === 'boolean' ? sample.power_plugged : null;

    // ── Rule 1: Game Exit (strictly silent during play; greets within 5s after exit) ──
    if (isGaming) {
      if (!gameStartAt) {
        gameStartAt = ts;
      }
      if (gameName) activeGameName = gameName;
    } else if (gameStartAt > 0) {
      const playedMs = ts - gameStartAt;
      const finishedName = activeGameName;
      gameStartAt = 0;
      activeGameName = '';
      if (playedMs >= cfg.gameMinDurationMs && canFire('game_exit', cfg.gameExitCooldownMs, ts)) {
        lastFired.game_exit = ts;
        events.push({
          type: 'game_exit',
          gameName: finishedName,
          durationMin: Math.max(1, Math.round(playedMs / 60_000)),
          ts,
        });
      }
    }

    // ── Rule 3: Media Fullscreen (3-way check: fullscreen + video player OR browser w/ SMTC playing) ──
    const mediaFsNow = Boolean(
      !isGaming && isWinFs && (isVideoPlayer || (isBrowser && mediaPlaying)),
    );
    if (mediaFsNow !== inMediaFullscreen) {
      inMediaFullscreen = mediaFsNow;
      events.push({
        type: 'media_fullscreen',
        active: inMediaFullscreen,
        ts,
      });
    }

    // ── Rule 2a: Deep Flow (>= 40m on single work/IDE/doc window) ──
    const isWorkActive = WORK_CATEGORIES.has(category) && Boolean(processName) && idleSeconds < cfg.sedentaryResetIdleSec;
    const currentWorkKey = isWorkActive ? `${category}:${processName}` : '';
    if (isWorkActive) {
      if (flowKey === currentWorkKey) {
        const flowElapsed = ts - flowStartAt;
        if (!inDeepFlow && flowElapsed >= cfg.deepFlowMinMs) {
          inDeepFlow = true;
          events.push({
            type: 'deep_flow_start',
            category,
            durationMin: Math.round(flowElapsed / 60_000),
            ts,
          });
        }
      } else {
        if (inDeepFlow) {
          const flowElapsed = ts - flowStartAt;
          const shouldGreet = canFire('deep_flow_greet', cfg.deepFlowCooldownMs, ts);
          if (shouldGreet) lastFired.deep_flow_greet = ts;
          inDeepFlow = false;
          events.push({
            type: 'deep_flow_end',
            durationMin: Math.max(1, Math.round(flowElapsed / 60_000)),
            shouldGreet,
            ts,
          });
        }
        flowKey = currentWorkKey;
        flowStartAt = ts;
      }
    } else {
      if (inDeepFlow) {
        const flowElapsed = ts - flowStartAt;
        const shouldGreet = canFire('deep_flow_greet', cfg.deepFlowCooldownMs, ts);
        if (shouldGreet) lastFired.deep_flow_greet = ts;
        inDeepFlow = false;
        events.push({
          type: 'deep_flow_end',
          durationMin: Math.max(1, Math.round(flowElapsed / 60_000)),
          shouldGreet,
          ts,
        });
      }
      flowKey = '';
      flowStartAt = 0;
    }

    // ── Rule 2b: Rapid Window Switching (>= 14 switches in 60s -> subtle emote only) ──
    const switchKey = !IGNORED_SWITCH_CATS.has(category)
      ? `${category}:${processName || 'anon'}`
      : '';
    if (switchKey) {
      if (lastSwitchKey && switchKey !== lastSwitchKey) {
        switchTimestamps.push(ts);
      }
      lastSwitchKey = switchKey;
      const cutoff = ts - cfg.rapidSwitchWindowMs;
      if (switchTimestamps.length) {
        switchTimestamps = switchTimestamps.filter((t) => t >= cutoff);
      }
      if (
        switchTimestamps.length >= cfg.rapidSwitchThreshold
        && !inDeepFlow
        && !isGaming
        && !inMediaFullscreen
        && canFire('rapid_switch', cfg.rapidSwitchCooldownMs, ts)
      ) {
        const count = switchTimestamps.length;
        lastFired.rapid_switch = ts;
        switchTimestamps = [];
        events.push({
          type: 'rapid_switch',
          count,
          ts,
        });
      }
    }

    // ── Rule 4a: Low Battery (laptop unplugged < 20%; desktops with null auto-skip) ──
    if (batteryPct !== null && powerPlugged !== null) {
      if (powerPlugged === true) {
        lowBatterySpokenThisCycle = false;
        if (lowBatteryActive) {
          lowBatteryActive = false;
          events.push({
            type: 'low_battery',
            active: false,
            batteryPct,
            plugged: true,
            ts,
          });
        }
      } else if (batteryPct < cfg.lowBatteryThresholdPct) {
        if (!lowBatteryActive) {
          lowBatteryActive = true;
          const shouldSpeak = !lowBatterySpokenThisCycle;
          lowBatterySpokenThisCycle = true;
          events.push({
            type: 'low_battery',
            active: true,
            batteryPct,
            plugged: false,
            shouldSpeak,
            ts,
          });
        }
      } else if (lowBatteryActive && batteryPct >= cfg.lowBatteryRecoverPct) {
        lowBatteryActive = false;
        events.push({
          type: 'low_battery',
          active: false,
          batteryPct,
          plugged: false,
          ts,
        });
      }
    }

    // ── Rule 5: Sedentary 90m (continuous keyboard/mouse active without >= 3m idle break) ──
    if (idleSeconds >= cfg.sedentaryResetIdleSec) {
      sedentaryActiveMs = 0;
    } else if (deltaMs > 0 && lockedAt === 0) {
      sedentaryActiveMs += deltaMs;
      if (
        sedentaryActiveMs >= cfg.sedentaryThresholdMs
        && !isGaming
        && !inMediaFullscreen
        && canFire('sedentary_90m', cfg.sedentaryCooldownMs, ts)
      ) {
        const mins = Math.max(1, Math.round(sedentaryActiveMs / 60_000));
        lastFired.sedentary_90m = ts;
        sedentaryActiveMs = 0;
        events.push({
          type: 'sedentary_90m',
          minutes: mins,
          ts,
        });
      }
    }

    return events;
  }

  function onScreenLock(ts = now()) {
    if (!lockedAt) lockedAt = ts;
    sedentaryActiveMs = 0;
    if (inMediaFullscreen) {
      inMediaFullscreen = false;
      return [{ type: 'media_fullscreen', active: false, ts }];
    }
    return [];
  }

  function onScreenUnlock(ts = now()) {
    const events = [];
    const awayMs = lockedAt > 0 ? Math.max(0, ts - lockedAt) : 0;
    lockedAt = 0;
    sedentaryActiveMs = 0;
    lastSampleAt = ts;
    if (awayMs >= cfg.unlockMinAwayMs && canFire('unlock_welcome', cfg.unlockCooldownMs, ts)) {
      lastFired.unlock_welcome = ts;
      events.push({
        type: 'unlock_welcome',
        awayMinutes: Math.max(1, Math.round(awayMs / 60_000)),
        ts,
      });
    }
    if (awayMs >= cfg.offlineTraceMinAwayMs && canFire('offline_traces', cfg.offlineTraceCooldownMs, ts)) {
      lastFired.offline_traces = ts;
      events.push({
        type: 'offline_traces',
        awayMinutes: Math.max(1, Math.round(awayMs / 60_000)),
        count: awayMs >= 4 * 3_600_000 ? 2 : 1,
        ts,
      });
    }
    return events;
  }

  function onWindowHidden(ts = now()) {
    if (!windowHiddenAt) windowHiddenAt = ts;
    return [];
  }

  function onWindowVisible(ts = now()) {
    const events = [];
    const awayMs = windowHiddenAt > 0 ? Math.max(0, ts - windowHiddenAt) : 0;
    windowHiddenAt = 0;
    if (awayMs >= cfg.offlineTraceMinAwayMs && canFire('offline_traces', cfg.offlineTraceCooldownMs, ts)) {
      lastFired.offline_traces = ts;
      events.push({
        type: 'offline_traces',
        awayMinutes: Math.max(1, Math.round(awayMs / 60_000)),
        count: awayMs >= 4 * 3_600_000 ? 2 : 1,
        ts,
      });
    }
    return events;
  }

  function getSnapshot() {
    return {
      isGaming: gameStartAt > 0,
      activeGameName,
      inDeepFlow,
      inMediaFullscreen,
      lowBatteryActive,
      sedentaryActiveMs,
      lockedAt,
      windowHiddenAt,
    };
  }

  return {
    ingest,
    onScreenLock,
    onScreenUnlock,
    onWindowHidden,
    onWindowVisible,
    getSnapshot,
  };
}

module.exports = {
  createDesktopSignalTracker,
  WORK_CATEGORIES,
  DEFAULT_CONFIG,
};
