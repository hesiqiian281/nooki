'use strict';
(function (root) {
  // One queue for text and existing draft attachments; one serial host send.
  function createBurst({ dispatch, canSend = () => true, changed = () => {}, context = () => '',
    accept = () => true, maxSingleChars = 4000, schedule = setTimeout, clear = clearTimeout, quietMs = 1800 }) {
    let items = [], timer = null, running = false, composing = false, draft = false, paused = false, disposed = false;
    const cancelTimer = () => { if (timer !== null) clear(timer); timer = null; };
    const state = () => ({ count: items.length, characters: items.map(x => x.text).join('\n\n').length, running, composing, draft, paused });
    const publish = () => changed(state());
    function arm() {
      cancelTimer(); publish();
      if (disposed || paused || running || draft || composing || !items.length || !canSend()) return;
      timer = schedule(() => { timer = null; void flush(); }, quietMs);
    }
    async function flush() {
      cancelTimer();
      if (disposed || paused || running || draft || composing || !items.length || !canSend()) { publish(); return; }
      if (items.some(item => item.context !== context())) { paused = true; publish(); return; }
      const batch = Object.freeze(items); items = []; running = true; publish();
      try { if (await dispatch(batch) !== true) paused = true; }
      catch { paused = true; }
      finally { running = false; if (!disposed) arm(); }
    }
    return {
      enqueue(text, extra = {}) {
        if (disposed || typeof text !== 'string' || (!text.trim() && !extra.attachments?.length && !extra.surfCard)) return false;
        const key = context();
        if (items.some(item => item.context !== key)) return false;
        const item = { ...extra, text: text.trim(), context: key,
          attachments: Object.freeze((extra.attachments || []).map(attachment => Object.freeze({ ...attachment }))) };
        const next = [...items, Object.freeze(item)];
        if (next.length > 8 || next.map(x => x.text).filter(Boolean).join('\n\n').length > (next.length === 1 ? maxSingleChars : 4000)
          || accept(next) !== true) return false;
        items = next; draft = false; arm(); return true;
      },
      input(value, isComposing = composing) { draft = Boolean(value); composing = isComposing; arm(); },
      resume() { paused = false; arm(); }, touch: arm, flush, state,
      remove(row) { const index = items.findIndex(item => item.row === row); if (index < 0) return null;
        const [item] = items.splice(index, 1); arm(); return item; },
      cancel() { cancelTimer(); const old = items; items = []; publish(); return old; },
      dispose() { disposed = true; cancelTimer(); const old = items; items = []; publish(); return old; },
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { createBurst };
  else root.whaleChatBurst = Object.freeze({ createBurst });
})(typeof window !== 'undefined' ? window : globalThis);
