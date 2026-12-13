'use strict';

import { PET_INTERACTION_MOTIONS } from './pet-interactions.mjs';

const petWindow = document.getElementById('pet-window');
const bubble = document.getElementById('bubble');
const petLabel = document.getElementById('pet-label');
const petLoading = document.getElementById('pet-loading');
const petMenuStatus = document.getElementById('pet-menu-status');
const activities = {
  idle: { label: '待机中', bubble: '我在这儿，想做什么？' },
  thinking: { label: '想一想', bubble: '让我理一下，马上回你。' },
  speaking: { label: '刚回复你', bubble: '好啦，回你了。' },
  error: { label: '卡了一下', bubble: '刚刚没连上，等会儿再试试。' },
};

let clickThrough = false;
let currentActivity = 'idle';
let currentEmotion = 'neutral';
let companionLife = null;
let activeProactiveThought = null;
let focusMuted = false;
const touchExpressions = [...document.querySelectorAll('[data-expression]')]
  .map((button) => button.dataset.expression)
  .filter(Boolean);
const expressionScheduler = window.whaleExpression.createScheduler(Date.now, touchExpressions);
let lastExpressionAppliedAt = 0;
let motionToken = 0;
let idleDeadline = Date.now() + 20000;
let lastTouchExpression = null;
let interactionTimer;
let activePointerId = null;
let pointerOrigin = null;
let pointerCaptureTarget = null;
let dragStarted = false;
let suppressFaceClick = false;

function idleBubbleText() {
  if (companionLife?.now) {
    return companionLife.slotLabel
      ? `${companionLife.slotLabel} · ${companionLife.now}`
      : companionLife.now;
  }
  return activities.idle.bubble;
}

function idleLabelText() {
  if (companionLife?.moodLabel) {
    return companionLife.slotLabel
      ? `${companionLife.slotLabel} · ${companionLife.moodLabel}`
      : companionLife.moodLabel;
  }
  return activities.idle.label;
}

function clearProactiveBubble(reportOutcome = '') {
  const prev = activeProactiveThought;
  activeProactiveThought = null;
  bubble.classList.remove('is-proactive');
  if (prev && reportOutcome && prev.trigger !== 'manual_test') {
    window.whaleApp.reportPetProactiveFeedback?.({
      thoughtId: prev.thoughtId,
      personaId: prev.personaId || '',
      outcome: reportOutcome,
    }).catch(() => {});
  }
}

function showBubble(message, duration = 1900, proactive = null) {
  petMenuStatus.textContent = '';
  clearProactiveBubble('');
  bubble.textContent = message;
  if (proactive) {
    activeProactiveThought = proactive;
    bubble.classList.add('is-proactive');
  }
  petWindow.classList.add('bubble-visible');
  clearTimeout(interactionTimer);
  interactionTimer = setTimeout(() => {
    petWindow.classList.remove('bubble-visible');
    clearProactiveBubble(proactive ? 'ignored' : '');
    bubble.textContent = currentActivity === 'idle' ? idleBubbleText() : activities[currentActivity].bubble;
  }, duration);
}

function renderExpression(force = false) {
  const next = expressionScheduler.current();
  if (!force && !next.changed) return true;
  if (!force && next.expression !== 'error' && Date.now() - lastExpressionAppliedAt < 350) {
    expressionScheduler.retry();
    return true;
  }
  if (next.expression === 'error') window.whaleLive2D?.cancelInteraction();
  if (!window.whaleLive2D?.setExpression(next.expression)) {
    expressionScheduler.retry();
    return false;
  }
  lastExpressionAppliedAt = Date.now();
  document.querySelectorAll('[data-expression]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.expression === next.expression));
  });
  return true;
}

function interact(expression, message, manual = false) {
  if (currentActivity === 'error') return false;
  if (!window.whaleLive2D || petWindow.dataset.live2d !== 'ready') {
    petMenuStatus.textContent = petWindow.dataset.live2d === 'ready'
      ? '这个表情暂时无法应用，请重开桌宠后再试。'
      : 'Live2D 还在加载，请稍等片刻再选择。';
    return false;
  }
  motionToken++;
  window.whaleLive2D.cancelInteraction();
  if (manual) expressionScheduler.manual(expression);
  else expressionScheduler.interact(expression);
  renderExpression();
  showBubble(message);
  return true;
}

function playInteraction(interactionId) {
  const action = PET_INTERACTION_MOTIONS.find(({ id }) => id === interactionId);
  if (currentActivity === 'error') return false;
  const token = ++motionToken;
  if (!action || !window.whaleLive2D?.playInteraction(interactionId, token)) {
    petMenuStatus.textContent = petWindow.dataset.live2d === 'ready'
      ? '这个动作暂时无法播放，请重开桌宠后再试。'
      : 'Live2D 还在加载，请稍等片刻再选择。';
    return false;
  }
  expressionScheduler.interact('neutral', 15000);
  renderExpression();
  showBubble(action.bubble, 2400);
  return true;
}

function updateClickThrough(enabled) {
  clickThrough = Boolean(enabled);
  petWindow.classList.toggle('click-through', clickThrough);
  const button = document.getElementById('click-through');
  button.textContent = clickThrough ? '⊘' : '◉';
  button.setAttribute('aria-pressed', String(clickThrough));
  button.title = clickThrough
    ? '鼠标穿透中；可从系统托盘或主窗口恢复交互'
    : '切换鼠标穿透（也可从系统托盘恢复交互）';
}

function updateActivity(state) {
  const theme = state?.theme === 'light' || state?.theme === 'pearl' ? 'light' : 'deepsea';
  document.documentElement.dataset.theme = theme;
  const activity = Object.hasOwn(activities, state?.activity) ? state.activity : 'idle';
  const emotion = window.whalePetBehavior.normalizeEmotion(state?.emotion);
  expressionScheduler.update(state);
  if (state?.reset) { motionToken++; window.whaleLive2D?.cancelInteraction(); }
  window.whaleLive2D?.setSpeechActive(Boolean(state?.speech_active));
  currentActivity = activity;
  currentEmotion = emotion;
  const copy = activities[activity];
  if (state?.reset || activity === 'error') petWindow.classList.remove('bubble-visible');
  petWindow.dataset.activity = activity;
  petWindow.dataset.emotion = emotion;
  petLabel.textContent = activity === 'idle' ? idleLabelText() : copy.label;
  if (!petWindow.classList.contains('bubble-visible')) {
    bubble.textContent = activity === 'idle' ? idleBubbleText() : copy.bubble;
  }
  renderExpression();
}

function updateMouthLevel(value) {
  const level = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  petWindow.style.setProperty('--mouth-level', String(level));
  window.whaleLive2D?.setMouthLevel(level);
}

window.whaleApp.onComputerAssistStatus((payload) => {
  const status = payload?.status;
  if (['running', 'resume_pending'].includes(status)) petLabel.textContent = '正在协助';
  else if (['paused', 'pause_requested'].includes(status)) petLabel.textContent = '协助已暂停';
  else if (['uncertain', 'blocked', 'failed'].includes(status)) petLabel.textContent = '请核对目标窗口';
  else if (['completed', 'business_verified', 'search_results', 'cancelled', 'stopped', 'expired'].includes(status)) petLabel.textContent = '待机中';
});

function loadLive2DRuntime() {
  if (typeof window.Live2DCubismCore === 'undefined') {
    petWindow.dataset.live2d = 'disabled';
    petLoading.textContent = '开源版未内置第三方 Live2D 模型 · 原创桌宠筹备中';
    petLabel.textContent = '轻量待机';
    return;
  }
  petLabel.textContent = '正在加载…';
  const script = document.createElement('script');
  script.src = 'live2d/runtime/pet-live2d.bundle.js';
  script.addEventListener('error', () => {
    petWindow.dataset.live2d = 'disabled';
    petLoading.textContent = '未检测到 Live2D 运行时（开源版已屏蔽）· 原创桌宠筹备中';
    petLabel.textContent = '轻量待机';
    console.warn('Live2D bundle could not be loaded.');
  }, { once: true });
  document.head.appendChild(script);
}

document.getElementById('open-chat').addEventListener('click', () => window.whaleApp.openChat());
document.getElementById('open-computer-assist').addEventListener('click', () => window.whaleApp.openComputerAssistPanel());
document.getElementById('pet-face-touch').addEventListener('click', (event) => {
  if (suppressFaceClick) {
    suppressFaceClick = false;
    event.preventDefault();
    return;
  }
  const expression = window.whalePetBehavior.randomExpression(
    window.whalePetBehavior.suitableExpressions(currentEmotion, currentActivity)
      .filter(value => touchExpressions.includes(value)), lastTouchExpression,
  );
  if (expression && interact(expression, '嘿嘿，看到你啦。')) lastTouchExpression = expression;
});
document.getElementById('pet-expression-toggle').addEventListener('click', async () => {
  const menu = document.getElementById('pet-expression-menu');
  const opening = menu.hidden;
  const button = document.getElementById('pet-expression-toggle');
  button.disabled = true;
  try {
    const layout = await window.whaleApp.setPetMenuOpen(opening);
    if (!layout || layout.open !== opening) {
      petMenuStatus.textContent = '表情面板暂时无法调整位置，请重新打开桌宠后再试。';
      return;
    }
    menu.hidden = !opening;
    petWindow.classList.toggle('menu-open', opening);
    petWindow.classList.toggle('menu-left', opening && layout.side === 'left');
    petWindow.classList.toggle('menu-overlay', opening && layout.menuOverlay === true);
    petWindow.style.setProperty('--pet-menu-shift', `${Math.max(0, Number(layout.shift) || 0)}px`);
    button.setAttribute('aria-expanded', String(opening));
    petMenuStatus.textContent = '';
  } catch {
    petMenuStatus.textContent = '表情面板暂时无法调整位置，请重新打开桌宠后再试。';
  } finally {
    button.disabled = false;
  }
});
document.querySelectorAll('[data-menu-tab]').forEach((button) => button.addEventListener('click', () => {
  const selected = button.dataset.menuTab;
  document.querySelectorAll('[data-menu-tab]').forEach((tab) => {
    tab.setAttribute('aria-selected', String(tab === button));
  });
  document.querySelectorAll('[data-menu-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.menuPanel !== selected;
  });
  petMenuStatus.textContent = '';
}));
document.querySelectorAll('[data-expression]').forEach((button) => button.addEventListener('click', () => {
  interact(button.dataset.expression, button.dataset.expression === 'neutral'
    ? '恢复自动表情啦。' : '这个表情保持两分钟；点“自然”恢复自动。', true);
}));
document.querySelectorAll('[data-motion]').forEach((button) => button.addEventListener('click', () => {
  playInteraction(button.dataset.motion);
}));
document.querySelectorAll('[data-appearance]').forEach((button) => button.addEventListener('click', () => {
  const enabled = button.getAttribute('aria-pressed') !== 'true';
  if (!window.whaleLive2D?.setAppearance(button.dataset.appearance, enabled)) {
    petMenuStatus.textContent = petWindow.dataset.live2d === 'ready'
      ? '这个外观选项暂时无法应用。'
      : 'Live2D 还在加载，请稍等片刻再选择。';
    return;
  }
  button.setAttribute('aria-pressed', String(enabled));
  petMenuStatus.textContent = '';
  try { localStorage.setItem(`pet-appearance-${button.dataset.appearance}`, enabled ? '1' : '0'); } catch { /* optional */ }
}));
document.getElementById('hide-pet').addEventListener('click', () => window.close());
document.getElementById('click-through').addEventListener('click', async () => {
  await window.whaleApp.setPetClickThrough(!clickThrough);
});
function finishPetPointer(event) {
  if (activePointerId === null || (event && event.pointerId !== activePointerId)) return;
  if (dragStarted && pointerOrigin?.faceTouch) {
    suppressFaceClick = true;
    setTimeout(() => { suppressFaceClick = false; }, 120);
  }
  try {
    if (pointerCaptureTarget?.hasPointerCapture?.(activePointerId)) {
      pointerCaptureTarget.releasePointerCapture(activePointerId);
    }
  } catch { /* The window may close while a pointer gesture is ending. */ }
  window.whaleApp.endPetDrag();
  petWindow.classList.remove('dragging');
  activePointerId = null;
  pointerOrigin = null;
  pointerCaptureTarget = null;
  dragStarted = false;
}

petWindow.addEventListener('pointerdown', (event) => {
  if (clickThrough || event.button !== 0 || activePointerId !== null) return;
  const faceTouch = event.target.closest?.('#pet-face-touch');
  if (event.target.closest?.('button, .pet-expression-menu') && !faceTouch) return;
  activePointerId = event.pointerId;
  pointerOrigin = { x: event.clientX, y: event.clientY, faceTouch: Boolean(faceTouch) };
  dragStarted = false;
  window.whaleApp.beginPetDrag();
  pointerCaptureTarget = faceTouch || petWindow;
  try { pointerCaptureTarget.setPointerCapture(event.pointerId); } catch { /* Optional for synthetic events. */ }
}, true);

petWindow.addEventListener('pointermove', (event) => {
  if (activePointerId !== event.pointerId || !pointerOrigin) return;
  if (!dragStarted && Math.hypot(event.clientX - pointerOrigin.x, event.clientY - pointerOrigin.y) >= 4) {
    dragStarted = true;
    petWindow.classList.add('dragging');
  }
  if (dragStarted) window.whaleApp.movePetDrag();
}, true);

petWindow.addEventListener('pointerup', finishPetPointer, true);
petWindow.addEventListener('pointercancel', finishPetPointer, true);
window.addEventListener('blur', () => finishPetPointer());
window.whaleApp.onPetClickThroughState(updateClickThrough);
window.whaleApp.onPetActivityState(updateActivity);
window.whaleApp.onPetMouthLevel(updateMouthLevel);
window.whaleApp.onPetDragged(() => interact('thinking', '带我到哪里去呀？'));
window.whaleApp.onPetPowerMode?.((mode) => window.whaleLive2D?.setPowerMode?.(mode));
window.whaleApp.onPetCompanionLife?.((life) => {
  if (!life || typeof life !== 'object') return;
  companionLife = life;
  if (currentActivity === 'idle' && petWindow.dataset.live2d === 'ready') {
    petLabel.textContent = focusMuted ? '专注免打扰' : idleLabelText();
    if (!petWindow.classList.contains('bubble-visible')) {
      bubble.textContent = idleBubbleText();
    }
  }
});
window.whaleApp.onPetFocusMode?.((muted) => {
  focusMuted = Boolean(muted);
  petWindow.classList.toggle('focus-muted', focusMuted);
  if (focusMuted) {
    petWindow.classList.remove('bubble-visible');
    clearProactiveBubble('');
    if (currentActivity === 'idle' && petWindow.dataset.live2d === 'ready') {
      petLabel.textContent = '专注免打扰';
    }
    window.whaleLive2D?.setPowerMode?.('idle');
  } else if (currentActivity === 'idle' && petWindow.dataset.live2d === 'ready') {
    petLabel.textContent = idleLabelText();
  }
});
window.whaleApp.onPetProactiveBubble?.((payload) => {
  if (!payload || !payload.text) return;
  if (currentActivity !== 'idle' || (focusMuted && payload.trigger !== 'manual_test')) return;
  showBubble(payload.text, 9000, {
    thoughtId: String(payload.thoughtId || ''),
    personaId: String(payload.personaId || ''),
    trigger: String(payload.trigger || ''),
  });
});
bubble.addEventListener('click', (event) => {
  if (!activeProactiveThought) return;
  event.stopPropagation();
  clearTimeout(interactionTimer);
  petWindow.classList.remove('bubble-visible');
  clearProactiveBubble('engaged');
  bubble.textContent = idleBubbleText();
  window.whaleApp.openChat?.();
});
window.addEventListener('whale-live2d-interaction-end', (event) => {
  if (event.detail?.token !== motionToken) return;
  expressionScheduler.finishInteraction();
  renderExpression(true);
});
window.addEventListener('whale-live2d-ready', () => {
  petWindow.dataset.live2d = 'ready';
  petMenuStatus.textContent = '';
  petLabel.textContent = activities[currentActivity].label;
  expressionScheduler.retry();
  renderExpression(true);
  document.querySelectorAll('[data-appearance]').forEach((button) => {
    try {
      const stored = localStorage.getItem(`pet-appearance-${button.dataset.appearance}`);
      if (stored === null) return;
      const enabled = stored === '1';
      if (window.whaleLive2D?.setAppearance(button.dataset.appearance, enabled)) {
        button.setAttribute('aria-pressed', String(enabled));
      }
    } catch { /* optional */ }
  });
});
window.addEventListener('whale-live2d-error', (event) => {
  petWindow.dataset.live2d = 'failed';
  petLoading.textContent = 'Live2D 模型未能加载，请重开桌宠';
  petLabel.textContent = '模型未就绪';
  console.warn('Live2D did not start.', event.detail?.stage || 'unknown');
});

const expressionTimer = setInterval(() => {
  if (document.hidden || petWindow.dataset.live2d !== 'ready') return;
  if (Date.now() >= idleDeadline) {
    idleDeadline = Date.now() + 20000 + Math.random() * 10000;
    const next = expressionScheduler.current();
    if (next.activity === 'idle' && !next.manual) {
      const chosen = window.whalePetBehavior.randomExpression(
        window.whalePetBehavior.suitableExpressions(next.emotion).filter(value => touchExpressions.includes(value)),
        lastTouchExpression);
      if (chosen) { expressionScheduler.idle(chosen); lastTouchExpression = chosen; }
      expressionScheduler.retry();
    }
  }
  renderExpression();
}, 500);
window.addEventListener('beforeunload', () => {
  clearInterval(expressionTimer); clearTimeout(interactionTimer);
  expressionScheduler.reset(); motionToken++;
  window.whaleLive2D?.cancelInteraction();
  window.whaleLive2D?.setPowerMode?.('paused');
}, { once: true });
loadLive2DRuntime();
