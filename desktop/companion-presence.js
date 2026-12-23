'use strict';
/**
 * 零子进程开销的桌面存在感监测器（Micro-Transition & Focus Dimming）。
 *
 * 仅依赖 Electron 原生 powerMonitor.getSystemIdleTime()：
 * - 连续活跃（idle <= 2s 持续 >= 30s）→ 判定进入专注模式，通知桌宠柔化半透明并静音；
 * - 离开 >= 15 分钟后刚返回（idle <= 5s）→ 触发 `idle_return` 微切换；
 * - 深夜 23:00–02:59 仍在电脑前 → 触发 `late_night`（后端每日限 1 次）；
 * - 刚忙完一段停手 8–45 秒 → 触发 `gentle_lull` 微切换（后端按冷却与冲动阈值门控）。
 */

const IDLE_RETURN_MIN_SECONDS = 15 * 60;
const FOCUS_ACTIVE_STREAK_TICKS = 3; // 3 * 10s = 30s 连续操作
const LULL_MIN_SECONDS = 8;
const LULL_MAX_SECONDS = 45;
const AGENT_POST_FINISH_GRACE_MS = 90_000;

function createPresenceMonitor(deps) {
  const {
    getIdleSeconds,
    isBackendReady,
    isScreenLocked,
    isMainFocused,
    isPetVisible,
    isChatBusy = () => false,
    getAgentActivity = () => null,
    getPersonaId,
    requestApi,
    sendPetBubble,
    sendChatProactive,
    sendPetFocusMode,
    quietCheckIntervalMs = 60000,
    agentPostFinishGraceMs = AGENT_POST_FINISH_GRACE_MS,
    every = setInterval,
    clear = clearInterval,
    now = () => new Date(),
  } = deps;

  let timer = null;
  let maxIdleSeen = 0;
  let activeStreak = 0;
  let wasRecentlyActive = false;
  let focusMuted = false;
  let manualFocus = false;
  let inFlight = false;
  let lastQuietProbeAt = 0;

  function applyFocus(next) {
    const effective = Boolean(manualFocus || next);
    if (effective !== focusMuted) {
      focusMuted = effective;
      try { sendPetFocusMode?.(focusMuted); } catch { /* ignore */ }
    }
  }

  function classifyTick(idleSec, currentDate) {
    const sec = Math.max(0, Number(idleSec) || 0);
    let trigger = '';

    if (sec <= 2) {
      activeStreak += 1;
      wasRecentlyActive = true;
      if (maxIdleSeen >= IDLE_RETURN_MIN_SECONDS) {
        trigger = 'idle_return';
        maxIdleSeen = 0;
      }
      if (activeStreak >= FOCUS_ACTIVE_STREAK_TICKS) {
        applyFocus(true);
      }
    } else if (sec <= 5) {
      if (maxIdleSeen >= IDLE_RETURN_MIN_SECONDS) {
        trigger = 'idle_return';
        maxIdleSeen = 0;
      }
      wasRecentlyActive = true;
    } else {
      activeStreak = 0;
      if (sec >= LULL_MIN_SECONDS) {
        applyFocus(false);
      }
      if (sec > maxIdleSeen) maxIdleSeen = sec;
      if (wasRecentlyActive && sec >= LULL_MIN_SECONDS && sec <= LULL_MAX_SECONDS) {
        trigger = 'gentle_lull';
        wasRecentlyActive = false;
      }
    }

    if (!trigger && sec <= 30) {
      const hour = currentDate.getHours();
      if (hour === 23 || hour <= 2) {
        trigger = 'late_night';
      }
    }
    return { trigger, focusMuted };
  }

  async function tick() {
    if (inFlight) return { skipped: true, reason: 'inflight' };
    if (!isBackendReady?.()) return { skipped: true, reason: 'backend_not_ready' };
    if (isChatBusy?.()) return { skipped: true, reason: 'chat_busy' };
    const locked = Boolean(isScreenLocked?.());
    if (locked) {
      activeStreak = 0;
      applyFocus(false);
      return { skipped: true, reason: 'locked' };
    }

    let idleSec = 0;
    try { idleSec = Number(getIdleSeconds?.() || 0); } catch { idleSec = 0; }
    const currentDate = now();
    const nowMs = currentDate.getTime();
    let agentActivity = null;
    try { agentActivity = getAgentActivity?.() || null; } catch { agentActivity = null; }
    const agentRunning = Boolean(agentActivity?.running);
    const lastAgentFinishedAt = Number(agentActivity?.lastFinishedAt || 0);
    const recentlyFinishedAgent = !agentRunning
      && lastAgentFinishedAt > 0
      && (nowMs - lastAgentFinishedAt) >= 0
      && (nowMs - lastAgentFinishedAt) < agentPostFinishGraceMs;

    let trigger = '';
    if (agentRunning || recentlyFinishedAgent) {
      // Agent GUI clicks must never masquerade as user activity/lull or dim the pet.
      activeStreak = 0;
      wasRecentlyActive = false;
      applyFocus(false);
      if (recentlyFinishedAgent) {
        return { skipped: true, reason: 'agent_just_finished' };
      }
      const hour = currentDate.getHours();
      const startedAt = Number(agentActivity?.startedAt || 0);
      const agentWarmedUp = Boolean(agentActivity?.awaitingApproval)
        || !startedAt
        || (nowMs - startedAt) >= 120_000;
      if (hour === 23 || hour <= 2) {
        trigger = 'late_night';
      } else if (!focusMuted && agentWarmedUp && (nowMs - lastQuietProbeAt) >= quietCheckIntervalMs) {
        trigger = 'quiet_checkin';
        lastQuietProbeAt = nowMs;
      }
      if (!trigger) return { skipped: true, reason: 'agent_running_wait' };
    } else {
      ({ trigger } = classifyTick(idleSec, currentDate));
      if (trigger && isMainFocused?.() && trigger !== 'late_night') {
        return { skipped: true, reason: 'main_focused' };
      }
      if (!trigger && !focusMuted && idleSec >= 6 && idleSec <= 180) {
        if ((!isMainFocused?.() || idleSec >= 25) && (nowMs - lastQuietProbeAt) >= quietCheckIntervalMs) {
          trigger = 'quiet_checkin';
          lastQuietProbeAt = nowMs;
        }
      }
      if (!trigger) return { skipped: true, reason: 'no_transition' };
    }

    inFlight = true;
    try {
      const personaId = String(getPersonaId?.() || '');
      const res = await requestApi('/app/api/companion/proactive/tick', {
        method: 'POST',
        timeoutMs: 20000,
        body: JSON.stringify({
          persona_id: personaId,
          trigger,
          focus_active: focusMuted,
          locked,
          deliver_to_chat: true,
          ...(agentRunning ? { agent_activity: agentActivity } : {}),
        }),
      });
      if (res?.ok && res.action === 'speak' && res.text) {
        const payload = {
          thoughtId: String(res.thought_id || ''),
          messageId: String(res.message_id || ''),
          createdAt: Number(res.created_at || Date.now() / 1000),
          text: String(res.text || ''),
          emotion: String(res.emotion || 'neutral'),
          trigger: String(res.trigger || trigger),
          personaId,
        };
        sendChatProactive?.(payload);
        if (isPetVisible?.()) {
          sendPetBubble?.(payload);
        }
      }
      return res || { ok: false };
    } catch {
      return { ok: false };
    } finally {
      inFlight = false;
    }
  }

  return {
    start(intervalMs = 10000) {
      if (timer) return;
      timer = every(() => { void tick(); }, intervalMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    },
    stop() {
      if (!timer) return;
      clear(timer);
      timer = null;
    },
    setManualFocus(enabled) {
      manualFocus = Boolean(enabled);
      applyFocus(manualFocus);
      return focusMuted;
    },
    getState() {
      return { focusMuted, manualFocus, maxIdleSeen, activeStreak };
    },
    tick,
    classifyTick,
  };
}

module.exports = {
  createPresenceMonitor,
  IDLE_RETURN_MIN_SECONDS,
  FOCUS_ACTIVE_STREAK_TICKS,
  LULL_MIN_SECONDS,
  LULL_MAX_SECONDS,
  AGENT_POST_FINISH_GRACE_MS,
};
