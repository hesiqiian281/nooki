'use strict';
// Own-workbench presentation only. Never focuses an external app or grants input.
function createWorkbenchAttention({ getWindow, current = () => false, onFailure = () => {} } = {}) {
  const owners = new Map(); let lease = null;
  const report = reason => { try { onFailure(reason); } catch { /* no authority */ } };
  function release() {
    const old = lease; lease = null;
    if (!old) return;
    try { if (!old.window.isDestroyed()) {
      if (!old.alwaysOnTop) old.window.setAlwaysOnTop(false);
      old.window.flashFrame?.(false);
    } } catch { report('restore_failed'); }
  }
  function clear(kind) { owners.delete(kind); if (!owners.size) release(); }
  function present(kind, ref) {
    if (!['question', 'review'].includes(kind) || typeof ref !== 'string' || !/^[a-f0-9]{48}$/.test(ref)) return false;
    try {
      if (!current()) return false;
      const window = getWindow(); if (!window || window.isDestroyed()) return false;
      if (owners.get(kind) === ref && lease?.window === window) return true;
      if (lease && lease.window !== window) { owners.clear(); release(); }
      if (!lease) lease = { window, alwaysOnTop: window.isAlwaysOnTop() };
      owners.set(kind, ref);
      if (window.isMinimized()) window.restore();
      window.show();
      // Hold above the target only while an actual question/review is pending.
      // Windows can deny focus; visibility plus a taskbar cue still lets the user answer.
      if (!lease.alwaysOnTop) window.setAlwaysOnTop(true);
      window.moveTop(); window.focus();
      window.webContents.send('navigate', 'computer');
      if (!window.isFocused()) window.flashFrame?.(true);
      return true;
    } catch { report('present_failed'); clear(kind); return false; }
  }
  return Object.freeze({ present, clear, dispose: () => { owners.clear(); release(); },
    diagnostics: () => ({ pending: owners.size, presenting: Boolean(lease) }) });
}
module.exports = { createWorkbenchAttention };
