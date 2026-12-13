'use strict';

// Independent C2 client, not loaded by the production UI. The preload supplies projected metadata only.
(function (root) {
  function createLocalFixtureDiagnostic({ api, onView, isActive, now = () => performance.now(),
    setTimer = setTimeout, clearTimer = clearTimeout,
    makeIntent = () => Array.from(root.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('') }) {
    let disposed = false, spent = false, blocked = false, current = null, documentRef = null, terminal = false;
    let polling = null, deadlineTimer = null, deadline = null, lastNow = -Infinity, flights = 0, querying = false;
    const activePhase = value => ['running', 'stopping'].includes(value?.phase);
    function live() {
      if (disposed || blocked || isActive() !== true) return false;
      if (deadline !== null && !terminal) {
        try { if (clock() >= deadline) { stop(); inform('deadline'); return false; } }
        catch { stop(); inform('clock_invalid'); return false; }
      }
      return true;
    }
    function clearTimers() {
      if (polling !== null) clearTimer(polling);
      if (deadlineTimer !== null) clearTimer(deadlineTimer);
      polling = null; deadlineTimer = null;
    }
    function clock() {
      const value = now();
      if (!Number.isFinite(value) || value < 0 || value < lastNow) throw new Error('clock_invalid');
      lastNow = value; return value;
    }
    function inform(notice) { if (!disposed) onView(current, notice); }
    function accept(value) {
      if (!live()) return false;
      if (!value?.documentRef) {
        // A metadata query during initial loading/hidden startup spends no read. Permit an explicit fresh query only.
        if (spent || current || value?.enabled !== true || value?.phase !== 'unavailable') blocked = true;
        clearTimers(); inform('unavailable'); return false;
      }
      if (documentRef && value.documentRef !== documentRef) return false;
      if (current && (value.viewSeq <= current.viewSeq || (terminal && (activePhase(value) || value.phase === 'ready'))
          || (current.phase === 'cleared' && value.phase !== 'cleared'))) return false;
      documentRef = value.documentRef; current = value;
      if (value.runId) spent = true;
      if (!['ready', 'running', 'stopping'].includes(value.phase)) { terminal = true; clearTimers(); }
      inform(null); return true;
    }
    function schedule() {
      if (!live() || terminal || !spent || polling !== null || querying || deadline === null) return;
      let remaining;
      try { remaining = deadline - clock(); } catch { stop(); inform('clock_invalid'); return; }
      if (remaining <= 0) { stop(); inform('deadline'); return; }
      // Never accelerate polling to fit the remaining time; deadline owns the final stop.
      if (remaining < 1000) return;
      polling = setTimer(() => { polling = null; void refresh(); }, 1000);
    }
    async function invoke(action, payload) {
      flights++;
      try { const value = await api[action](...(payload ? [payload] : [])); accept(value); return value; }
      catch { if (live()) inform('response_unconfirmed'); return null; }
      finally { flights--; schedule(); }
    }
    async function refresh() {
      if (!live() || querying) return null;
      querying = true;
      try { return await invoke('state'); }
      finally { querying = false; schedule(); }
    }
    function start() {
      if (!live() || spent || current?.phase !== 'ready' || querying) return Promise.resolve(null);
      spent = true; // Even a lost acceptance response cannot trigger automatic replay.
      try {
        deadline = clock() + 30000;
        deadlineTimer = setTimer(() => { deadlineTimer = null; stop(); inform('deadline'); }, 30000);
        return invoke('start', { documentRef, intentId: makeIntent() });
      } catch { stop(); inform('clock_invalid'); return Promise.resolve(null); }
    }
    function target(action) {
      if (!live() || !current?.runId) return Promise.resolve(null);
      if (action === 'clear' && !terminal) return Promise.resolve(null);
      return invoke(action, { documentRef, runId: current.runId });
    }
    function stop() { blocked = true; clearTimers(); }
    function dispose() { disposed = true; stop(); current = null; documentRef = null; }
    return Object.freeze({ refresh, start, cancel: () => target('cancel'), clear: () => target('clear'), stop, dispose,
      snapshot: () => current, diagnostics: () => ({ disposed, blocked, spent, flights, polling: polling !== null, deadlineTimer: deadlineTimer !== null }) });
  }
  if (typeof module === 'object' && module.exports) module.exports = { createLocalFixtureDiagnostic };
  else root.createLocalFixtureDiagnostic = createLocalFixtureDiagnostic;
})(globalThis);
