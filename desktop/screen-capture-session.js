function isLiveVisibleWindow(window) {
  return Boolean(window
    && !window.isDestroyed()
    && window.isVisible()
    && !window.isMinimized());
}

async function withAppWindowsHiddenForCapture(windows, capture, {
  settleMs = 250,
  wait = (duration) => new Promise((resolve) => setTimeout(resolve, duration)),
  restoreWindow = (window) => window.showInactive(),
} = {}) {
  if (typeof capture !== 'function') throw new TypeError('A capture callback is required.');
  const visibleWindows = [...new Set(Array.isArray(windows) ? windows : [])]
    .filter(isLiveVisibleWindow);
  const hiddenWindows = [];
  let result;
  let captureError;
  const restoreErrors = [];

  try {
    for (const window of visibleWindows) {
      hiddenWindows.push(window);
      window.hide();
    }
    if (hiddenWindows.length) await wait(Math.max(0, Number(settleMs) || 0));
    result = await capture();
  } catch (error) {
    captureError = error;
  } finally {
    for (const window of hiddenWindows.reverse()) {
      if (window.isDestroyed()) continue;
      try {
        restoreWindow(window);
      } catch (error) {
        restoreErrors.push(error);
      }
    }
  }

  if (captureError) throw captureError;
  if (restoreErrors.length) {
    throw new Error(`Could not restore ${restoreErrors.length} application window(s) after capture.`);
  }
  return result;
}

module.exports = { withAppWindowsHiddenForCapture };
