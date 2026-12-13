'use strict';

function restorePendingWindows(pendingWindows, { isLocked, showWindow, onError } = {}) {
  if (!(pendingWindows instanceof Set) || typeof showWindow !== 'function' || isLocked) {
    return { restored: 0, pending: pendingWindows instanceof Set ? pendingWindows.size : 0 };
  }
  let restored = 0;
  for (const window of [...pendingWindows]) {
    if (!window || window.isDestroyed?.()) {
      pendingWindows.delete(window);
      continue;
    }
    try {
      showWindow(window);
      pendingWindows.delete(window);
      restored += 1;
    } catch (error) {
      try { onError?.(error, window); } catch { /* logging must not interrupt recovery */ }
    }
  }
  return { restored, pending: pendingWindows.size };
}

module.exports = { restorePendingWindows };
