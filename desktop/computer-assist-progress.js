'use strict';

const ACTION_LABELS = Object.freeze({
  computer_ask_user: '询问任务细节',
  computer_switch_app: '切换批准应用',
  computer_transfer_text: '确认跨应用文字传输',
  computer_inspect_ui: '检查窗口控件', computer_invoke_element: '触发控件',
  computer_set_text: '填写文本', computer_click: '单击', computer_double_click: '双击',
  computer_scroll: '滚动', computer_drag: '拖动', computer_type_text: '填写文本',
  computer_hotkey: '快捷键', computer_wait: '等待页面', computer_screenshot: '重新观察',
  computer_wait_for: '等待条件', computer_zoom: '局部放大',
});
const LIVE_STATUSES = new Set(['resolving', 'launching', 'activating', 'running', 'needs_answer', 'needs_review', 'scan_required', 'pause_requested', 'paused', 'resume_pending', 'stopping']);

// Every number below reaches a status snapshot or an expiry comparison. Math.max(0, NaN) and
// undefined + 2 are both NaN, and NaN is neither >= nor <= anything, so a single bad input froze
// the counters and, for a deadline, made a live session look unexpired forever. An input that is
// not a real number is therefore never carried forward; it collapses to the conservative value
// named at each call site (0 = nothing to show, no time granted, no step granted).
const finiteNumber = (value, fallback) => (Number.isFinite(value) ? value : fallback);
const stepCount = (value, fallback) => (Number.isSafeInteger(value) && value >= 0 ? value : fallback);

// Seconds left, floored at 0. A deadline or clock that is not a finite number is not a
// measurable deadline, so no remaining time is claimed.
function remainingSecondsOf(expiresAtMs, nowMs) {
  if (!Number.isFinite(expiresAtMs) || !Number.isFinite(nowMs)) return 0;
  return Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
}

// Elapsed milliseconds, floored at 0; an unusable start time claims no elapsed time.
function elapsedMsSince(createdAtMs, nowMs) {
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(nowMs)) return 0;
  return Math.max(0, nowMs - createdAtMs);
}

function computerProgressSession(session, authorization) {
  if (!session || !authorization) return session;
  const schedulingSteps = stepCount(authorization.schedulingSteps, 0);
  // An authorisation without a usable deadline must not erase the one the session was created
  // with (desktop/computer-assist-session.js:29 already refuses a non-finite expiry, so the
  // session value is the validated one). Writing undefined/NaN here left every later
  // now() >= expiresAtMs test false, i.e. a session that never expires.
  return { ...session, steps: finiteNumber(session.steps, 0) + schedulingSteps,
    maxSteps: finiteNumber(session.maxSteps, 0) + schedulingSteps,
    createdAtMs: finiteNumber(authorization.createdAtMs, session.createdAtMs),
    expiresAtMs: finiteNumber(authorization.expiresAtMs, session.expiresAtMs) };
}

function createComputerAssistProgress({ now = Date.now } = {}) {
  let seq = 0;
  let events = [];
  let current = { status: 'idle', message: '', seq: 0, events: [] };
  return {
    publish(status, message, session, actionKind = '') {
      const live = LIVE_STATUSES.has(status);
      // A new accepted run must not inherit the previous target or budget.
      // Within one live run, preparation and pause notifications may omit a session.
      const previous = live && !LIVE_STATUSES.has(current.status) ? {} : current;
      const event = Object.freeze({
        seq: ++seq, status, message: String(message || '').slice(0, 500),
        step: finiteNumber(session?.steps, previous.step ?? 0),
        maxSteps: finiteNumber(session?.maxSteps, previous.maxSteps ?? 0),
        targetDisplayName: String(session?.targetDisplayName ?? previous.targetDisplayName ?? '').slice(0, 120),
        elapsedMs: session ? elapsedMsSince(session.createdAtMs, now()) : 0,
        remainingSeconds: session ? remainingSecondsOf(session.expiresAtMs, now()) : 0,
        actionKind: Object.hasOwn(ACTION_LABELS, actionKind) ? actionKind : '',
      });
      // Keep only local, bounded summaries; terminal messages carry no task history.
      events = live ? [...events, event].slice(-50) : [];
      current = Object.freeze({ ...event, events: [...events] });
      return current;
    },
    get(session) {
      return { ...current, events: [...events], ...(session ? {
        remainingSeconds: remainingSecondsOf(session.expiresAtMs, now()),
        elapsedMs: elapsedMsSince(session.createdAtMs, now()),
      } : {}) };
    },
  };
}

// Presentation only: no owner means no live execution, not that the last result vanished.
function readComputerAssistStatus(progress, session, hasOwner) {
  const snapshot = progress.get(hasOwner ? session : null);
  if (hasOwner || ['idle', 'stopped', 'failed', 'expired', 'uncertain', 'completed', 'business_verified', 'search_results', 'cancelled', 'partial', 'needs_user', 'blocked'].includes(snapshot.status)) return snapshot;
  return { ...snapshot, status: 'stopped', message: '任务会话已结束，未继续操作；最后的运行状态不代表任务成功。',
    remainingSeconds: 0, events: [] };
}

async function waitForComputerState(milliseconds, isCurrent, { now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  const deadline = now() + milliseconds;
  while (now() < deadline) {
    if (!isCurrent()) return false;
    await sleep(Math.min(100, deadline - now()));
  }
  return Boolean(isCurrent());
}

module.exports = { ACTION_LABELS, createComputerAssistProgress, computerProgressSession, waitForComputerState, readComputerAssistStatus };
