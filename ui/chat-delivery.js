'use strict';
(function (root) {
  // Presentation only. One canonical host reply, no extra request or write.
  const PARAGRAPH_SPLIT_MAX_CHARS = 600;
  const SINGLE_PARA_HOLD_MAX_CHARS = 285;
  const MAX_LIVE_STREAM_BUBBLES = 2;
  const MIN_LIVE_BUBBLE_GAP_MS = 360;
  const LIVE_LOOKAHEAD_CHARS = 6;
  const UNFENCED_CODE_LINE_RE = /^\s*(?:>>>|\.\.\.\s|(?:async\s+)?def\s+\w+|class\s+\w+|(?:from\s+[\w.]+\s+import|import\s+[\w.]+)|(?:if|elif|for|while|with|try|except)\b.*:\s*$|(?:const|let|var)\s+\w+|\w+(?:\[[^\]]+\]|\.\w+)*\s*(?:=(?!=)|\+=|-=)|(?:print|console\.log)\s*\(|(?:return|raise)\s+)/;
  const MAYBE_STRUCTURED_START_RE = /^(?:`{1,2}|~{1,2}|https?:?\/?\/?|w(?:ww?)?\.?|\d+[.)、]?|[-*+•·]|#|\[(?:CQ)?)/i;
  function isStructuredStreamText(text) {
    const value = String(text || '');
    if (/```|~~~|https?:\/\/|www\.|\r|\[CQ:/i.test(value)) return true;
    if (/(?:^|\n)\s*(?:[-*+•·]\s|\d+[.)、]\s*|[#>|])/.test(value)) return true;
    const lines = value.split('\n');
    if (lines.length >= 2 && lines.some(line => UNFENCED_CODE_LINE_RE.test(line))) return true;
    return false;
  }
  function measureRect(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    const rect = el.getBoundingClientRect();
    if (!(rect && rect.width > 0 && rect.height > 0)) return null;
    return { width: rect.width, height: rect.height };
  }
  function popFromRect(bubble, originRect) {
    if (!bubble) return;
    if (originRect && bubble.style && typeof bubble.getBoundingClientRect === 'function') {
      const rect = bubble.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0 && originRect.width > 0 && originRect.height > 0) {
        let sx = Math.min(0.88, Math.max(0.58, originRect.width / rect.width));
        let sy = Math.min(0.90, Math.max(0.66, originRect.height / rect.height));
        // Keep horizontal and vertical start scales harmonious so text never looks squashed.
        if (sy - sx > 0.14) sy = sx + 0.14;
        else if (sx - sy > 0.14) sx = sy + 0.14;
        bubble.style.setProperty('--pop-sx', sx.toFixed(3));
        bubble.style.setProperty('--pop-sy', sy.toFixed(3));
      }
    }
    bubble.classList?.remove('bubble-arriving');
    bubble.classList?.add('bubble-arriving');
  }
  function createContinuationTyping(doc, { steady = false } = {}) {
    if (!doc || typeof doc.createElement !== 'function') return null;
    const pill = doc.createElement('div');
    pill.className = steady ? 'bubble typing-bubble is-continuation is-steady' : 'bubble typing-bubble is-continuation';
    pill.setAttribute?.('aria-hidden', 'true');
    const dots = doc.createElement('span');
    dots.className = 'typing-dots';
    for (let i = 0; i < 3; i++) dots.append(doc.createElement('i'));
    pill.append(dots);
    return pill;
  }
  function createStreamSplitter({
    enabled = true,
    mode = 'hybrid',
    maxChars = PARAGRAPH_SPLIT_MAX_CHARS,
    singleParaHoldChars = SINGLE_PARA_HOLD_MAX_CHARS,
    maxLiveBubbles = MAX_LIVE_STREAM_BUBBLES,
    minGapMs = MIN_LIVE_BUBBLE_GAP_MS,
    lookaheadChars = LIVE_LOOKAHEAD_CHARS,
    now = () => Date.now(),
    schedule = setTimeout,
    clear = clearTimeout,
    onCommitBubble = () => {},
    onFallbackLive = () => {},
    onLiveUpdate = () => {},
  } = {}) {
    let rawBuffer = '';
    let leadingWsLen = null;
    const committed = [];
    let cursor = 0;
    let bailedToLive = false;
    let lastPopTimestamp = 0;
    let pendingTimer = null;
    let stopped = false;
    const clearPending = () => {
      if (pendingTimer !== null) {
        clear(pendingTimer);
        pendingTimer = null;
      }
    };
    const enterLiveFallback = (text) => {
      clearPending();
      const tail = text.slice(cursor);
      if (!bailedToLive) {
        bailedToLive = true;
        onFallbackLive(tail, committed.length);
      } else {
        onLiveUpdate(tail, committed.length);
      }
    };
    const tryDrain = () => {
      if (stopped || bailedToLive || leadingWsLen === null) return;
      const text = rawBuffer.slice(leadingWsLen);
      if (text.length > maxChars || isStructuredStreamText(text)) {
        enterLiveFallback(text);
        return;
      }
      const remaining = text.slice(cursor);
      const sepMatch = /\n{2,}/.exec(remaining);
      if (committed.length === 0 && text.length > singleParaHoldChars) {
        if (!sepMatch
            || sepMatch.index < 3
            || remaining.slice(0, sepMatch.index) !== remaining.slice(0, sepMatch.index).trim()
            || /^[ \t]/.test(remaining.slice(sepMatch.index + sepMatch[0].length))) {
          enterLiveFallback(text);
          return;
        }
      }
      if (committed.length >= maxLiveBubbles || !sepMatch) return;
      const candidate = remaining.slice(0, sepMatch.index);
      const afterSep = remaining.slice(sepMatch.index + sepMatch[0].length);
      if (!afterSep || /^[ \t]/.test(afterSep)) return;
      const needed = MAYBE_STRUCTURED_START_RE.test(afterSep) ? Math.max(lookaheadChars, 10) : lookaheadChars;
      if (afterSep.length < needed) return;
      if (candidate.length < 3 || candidate !== candidate.trim()) return;
      if (committed.length > 0 && minGapMs > 0) {
        const elapsed = Math.max(0, now() - lastPopTimestamp);
        if (elapsed < minGapMs) {
          if (pendingTimer === null) {
            pendingTimer = schedule(() => {
              pendingTimer = null;
              tryDrain();
            }, minGapMs - elapsed);
          }
          return;
        }
      }
      const nextIndex = committed.length;
      committed.push(candidate);
      cursor += sepMatch.index + sepMatch[0].length;
      lastPopTimestamp = now();
      onCommitBubble(candidate, nextIndex);
      if (committed.length < maxLiveBubbles && /\n{2,}/.test(text.slice(cursor))) {
        if (minGapMs > 0) {
          if (pendingTimer === null) {
            pendingTimer = schedule(() => {
              pendingTimer = null;
              tryDrain();
            }, minGapMs);
          }
        } else {
          tryDrain();
        }
      }
    };
    return {
      feed(delta) {
        if (stopped) return;
        rawBuffer += String(delta || '');
        if (leadingWsLen === null) {
          const firstNonWs = /\S/.exec(rawBuffer);
          if (!firstNonWs) return;
          leadingWsLen = firstNonWs.index;
        }
        const text = rawBuffer.slice(leadingWsLen);
        if (!enabled || (mode !== 'companion' && mode !== 'hybrid')) {
          enterLiveFallback(text);
          return;
        }
        if (bailedToLive) {
          onLiveUpdate(text.slice(cursor), committed.length);
          return;
        }
        tryDrain();
      },
      dispose() {
        stopped = true;
        clearPending();
      },
      committedParts: () => committed.slice(),
      isLiveFallback: () => bailedToLive,
      lastPopAt: () => lastPopTimestamp,
    };
  }
  function createDelivery({ schedule = setTimeout, clear = clearTimeout, reduced = () => false } = {}) {
    const active = new Set();
    function present(row, bubbles, actions, {
      list,
      current = () => true,
      fromRect = null,
      alreadyShownCount = 0,
      initialDelayMs = 0,
    } = {}) {
      if (!bubbles.length) return { finished: Promise.resolve(false), cancel() {}, flush() {} };
      const shown = Math.max(0, Math.min(Math.floor(Number(alreadyShownCount) || 0), bubbles.length));
      const waitFirst = shown > 0 && !reduced() ? Math.max(0, Math.min(1150, Math.floor(Number(initialDelayMs) || 0))) : 0;
      let timer = null, next = shown + 1, closed = false, continuation = null;
      let settle; const finished = new Promise(resolve => { settle = resolve; });
      const live = () => row.isConnected !== false && current();
      const clearContinuation = () => {
        const rect = measureRect(continuation);
        continuation?.remove?.();
        continuation = null;
        return rect;
      };
      const stop = (presented = false) => {
        closed = true;
        if (timer !== null) clear(timer);
        clearContinuation();
        active.delete(control);
        settle(presented);
      };
      const show = (bubble, originRect = null, animate = true) => {
        const follow = list && root.whaleChatScroll?.shouldFollowChatAppend(list);
        bubble.hidden = false;
        if (animate && !reduced()) popFromRect(bubble, originRect);
        else bubble.classList?.add('bubble-arriving');
        if (follow) list.scrollTop = list.scrollHeight;
      };
      const mountContinuation = (beforeBubble, steady = false) => {
        clearContinuation();
        const parent = beforeBubble?.parentNode;
        const doc = row?.ownerDocument || beforeBubble?.ownerDocument;
        if (!parent || typeof parent.insertBefore !== 'function' || !doc) return;
        const follow = list && root.whaleChatScroll?.shouldFollowChatAppend(list);
        continuation = createContinuationTyping(doc, { steady });
        if (!continuation) return;
        parent.insertBefore(continuation, beforeBubble);
        if (follow) list.scrollTop = list.scrollHeight;
      };
      const revealActions = () => {
        actions.hidden = false;
        actions.classList?.add('actions-arriving');
      };
      const flush = () => {
        clearContinuation();
        if (live()) {
          for (; next < bubbles.length; next++) show(bubbles[next], null, false);
          revealActions();
        }
        stop(live());
      };
      const step = () => {
        if (closed) return;
        if (!live()) { stop(false); return; }
        const contRect = clearContinuation();
        show(bubbles[next++], contRect, true);
        if (next >= bubbles.length) {
          revealActions();
          stop(true);
        } else {
          mountContinuation(bubbles[next], false);
          timer = schedule(step, delay(bubbles[next - 1].textContent));
        }
      };
      const control = { cancel: () => stop(false), flush, finished };
      if (reduced()) {
        if (live()) {
          for (let i = shown; i < bubbles.length; i++) show(bubbles[i], null, false);
          revealActions();
          stop(true);
        } else stop(false);
        return control;
      }
      if (shown >= bubbles.length) {
        if (live()) {
          revealActions();
          stop(true);
        } else stop(false);
        return control;
      }
      if (waitFirst > 0) {
        next = shown;
        bubbles.slice(shown).forEach(bubble => { bubble.hidden = true; });
        actions.hidden = true;
        mountContinuation(bubbles[shown], true);
        active.add(control);
        timer = schedule(step, waitFirst);
        return control;
      }
      next = shown + 1;
      if (next >= bubbles.length) {
        if (live()) {
          show(bubbles[shown], fromRect, true);
          revealActions();
          stop(true);
        } else stop(false);
        return control;
      }
      bubbles.slice(next).forEach(bubble => { bubble.hidden = true; });
      actions.hidden = true;
      show(bubbles[shown], fromRect, true);
      mountContinuation(bubbles[next], false);
      active.add(control);
      timer = schedule(step, delay(bubbles[shown].textContent));
      return control;
    }
    return {
      present,
      cancelAll: () => [...active].forEach(item => item.cancel()),
      flushAll: () => [...active].forEach(item => item.flush()),
      pending: () => active.size,
    };
  }
  function delay(text) {
    const len = String(text || '').trim().length;
    return Math.min(1150, Math.max(420, 260 + len * 18));
  }
  function waiting(document, list, name, labelText = '正在回复') {
    const cleanLabel = String(labelText || '正在回复');
    const row = document.createElement('article'); row.className = 'message assistant is-pending';
    row.setAttribute('aria-busy', 'true'); row.setAttribute('aria-label', `${name}${cleanLabel}`);
    const avatar = document.createElement('div'); avatar.className = 'message-avatar'; avatar.textContent = name.slice(0, 1);
    const wrap = document.createElement('div'); wrap.className = 'bubble-wrap';
    const bubble = document.createElement('div'); bubble.className = 'bubble typing-bubble';
    const label = document.createElement('span'); label.className = 'typing-label'; label.textContent = cleanLabel;
    const dots = document.createElement('span'); dots.className = 'typing-dots'; dots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i++) dots.append(document.createElement('i'));
    bubble.append(label, dots); wrap.append(bubble); row.append(avatar, wrap); list.append(row); return row;
  }
  const api = {
    PARAGRAPH_SPLIT_MAX_CHARS,
    SINGLE_PARA_HOLD_MAX_CHARS,
    MAX_LIVE_STREAM_BUBBLES,
    MIN_LIVE_BUBBLE_GAP_MS,
    createDelivery,
    createStreamSplitter,
    createContinuationTyping,
    isStructuredStreamText,
    waiting,
    delay,
    measureRect,
    popFromRect,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    const controller = createDelivery({ reduced: () => root.document.hidden || root.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true });
    root.whaleChatDelivery = Object.freeze({ ...api, ...controller });
    root.document.addEventListener('visibilitychange', () => { if (root.document.hidden) controller.flushAll(); });
    root.addEventListener('beforeunload', controller.cancelAll, { once: true });
  }
})(typeof window !== 'undefined' ? window : globalThis);
