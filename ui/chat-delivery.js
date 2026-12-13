'use strict';
(function (root) {
  // Presentation only. One canonical host reply, no extra request or write.
  function createDelivery({ schedule = setTimeout, clear = clearTimeout, reduced = () => false } = {}) {
    const active = new Set();
    function present(row, bubbles, actions, { list, current = () => true } = {}) {
      if (!bubbles.length) return { finished:Promise.resolve(false), cancel() {}, flush() {} };
      let timer = null, next = 1, closed = false;
      let settle; const finished = new Promise(resolve => { settle = resolve; });
      const live = () => row.isConnected !== false && current();
      const stop = (presented = false) => { closed = true; if (timer !== null) clear(timer); active.delete(control); settle(presented); };
      const show = bubble => {
        const follow = list && root.whaleChatScroll?.shouldFollowChatAppend(list);
        bubble.hidden = false; bubble.classList?.add('bubble-arriving');
        if (follow) list.scrollTop = list.scrollHeight;
      };
      const flush = () => {
        if (live()) { for (; next < bubbles.length; next++) show(bubbles[next]); actions.hidden = false; }
        stop(live());
      };
      const step = () => {
        if (closed) return;
        if (!live()) { stop(); return; }
        show(bubbles[next++]);
        if (next >= bubbles.length) { actions.hidden = false; stop(true); }
        else timer = schedule(step, delay(bubbles[next - 1].textContent));
      };
      const control = { cancel: () => stop(false), flush, finished };
      if (reduced() || bubbles.length === 1) { if(live()){bubbles.forEach(show); actions.hidden = false; stop(true);}else stop(false); return control; }
      bubbles.slice(1).forEach(bubble => { bubble.hidden = true; });
      actions.hidden = true; show(bubbles[0]); active.add(control);
      timer = schedule(step, delay(bubbles[0].textContent));
      return control;
    }
    return { present, cancelAll: () => [...active].forEach(item => item.cancel()),
      flushAll: () => [...active].forEach(item => item.flush()), pending: () => active.size };
  }
  function delay(text) { return Math.min(3500, Math.max(1500, String(text || '').length * 45)); }
  function waiting(document, list, name) {
    const row = document.createElement('article'); row.className = 'message assistant is-pending';
    row.setAttribute('aria-busy', 'true'); row.setAttribute('aria-label', `${name}正在回复`);
    const avatar = document.createElement('div'); avatar.className = 'message-avatar'; avatar.textContent = name.slice(0, 1);
    const wrap = document.createElement('div'); wrap.className = 'bubble-wrap';
    const bubble = document.createElement('div'); bubble.className = 'bubble typing-bubble';
    const label = document.createElement('span'); label.className = 'typing-label'; label.textContent = '正在回复';
    const dots = document.createElement('span'); dots.className = 'typing-dots'; dots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i++) dots.append(document.createElement('i'));
    bubble.append(label, dots); wrap.append(bubble); row.append(avatar, wrap); list.append(row); return row;
  }
  const api = { createDelivery, waiting, delay };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    const controller = createDelivery({ reduced: () => root.document.hidden || root.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true });
    root.whaleChatDelivery = Object.freeze({ ...api, ...controller });
    root.document.addEventListener('visibilitychange', () => { if (root.document.hidden) controller.flushAll(); });
    root.addEventListener('beforeunload', controller.cancelAll, { once: true });
  }
})(typeof window !== 'undefined' ? window : globalThis);
