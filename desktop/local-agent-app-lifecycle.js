'use strict';

// Main-only adapter. No configuration, IPC, model, or user-data access occurs here.
// The disabled branch deliberately does not read any host ports.
function createLocalAgentAppLifecycle(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  const { window, backend, powerMonitor, app, mainUrl, isCurrent } = options;
  const contents = window?.webContents;
  if (!window || !contents || !backend || !powerMonitor || !app || typeof mainUrl !== 'string'
      || !mainUrl.startsWith('file:') || typeof contents.getURL !== 'function' || typeof isCurrent !== 'function'
      || ![window, contents, backend, powerMonitor, app].every(value =>
        typeof value.on === 'function' && typeof value.removeListener === 'function')) {
    throw Error('lifecycle_ports_invalid');
  }

  let lease = null, leaseFrame = null, closed = false, failed = false, locked = false, backendClosed = false;
  let backendExited = false, stopped = false, migrating = false, documentLoaded = false;
  const subscribers = new Set(), registrations = [];
  let resolveExit;
  const ownerExit = new Promise(resolve => { resolveExit = resolve; });
  const snapshot = () => Object.freeze({ enabled: true, closed, failed, locked, backendExited, backendClosed,
    stopped, migrating, documentReady: lease !== null, listeners: registrations.length, subscribers: subscribers.size });
  function notify(reason) {
    lease = null; leaseFrame = null;
    for (const callback of [...subscribers]) {
      try { callback(reason); } catch { failed = true; }
    }
  }
  function attach(target, name, callback) {
    // Register before invoking on(): a throwing port may have partially installed it.
    registrations.push({ target, name, callback });
    target.on(name, callback);
  }
  function detach(entry) {
    try { entry.target.removeListener(entry.name, entry.callback); return true; }
    catch { failed = true; return false; }
  }
  function usable() {
    try {
      return !closed && !failed && !locked && !stopped && !migrating && !backendExited && !backendClosed
        && backend.exitCode === null && backend.signalCode === null
        && isCurrent() === true
        && !window.isDestroyed() && window.isVisible() && !contents.isDestroyed()
        && contents.getURL() === mainUrl && contents.mainFrame && contents.mainFrame.parent == null;
    } catch { failed = true; return false; }
  }
  const onLoading = () => { try { if (contents.isLoadingMainFrame()) { documentLoaded = false; notify('frame_changed'); } } catch { failed = true; notify('frame_changed'); } };
  const onNavigation = (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame !== false) { documentLoaded = false; notify('frame_changed'); } };
  const mintLease = () => { leaseFrame = contents.mainFrame; lease = Object.freeze(Object.create(null)); };
  const onLoaded = () => { documentLoaded = true; if (usable()) mintLease(); };
  const onShow = () => { try { if (documentLoaded && !contents.isLoadingMainFrame() && usable()) mintLease(); } catch { failed = true; notify('frame_changed'); } };
  const onGone = () => { documentLoaded = false; notify('frame_changed'); };
  const onHidden = () => notify('hidden');
  const onWindowClosed = () => { stopped = true; notify('hidden'); };
  const onLock = () => { locked = true; notify('locked'); };
  const onUnlock = () => { locked = false; }; // Never restores an old lease.
  const onQuit = () => { stopped = true; notify('quitting'); };
  const onExit = () => { backendExited = true; notify('backend_exited'); };
  const onError = () => { failed = true; notify('backend_exited'); }; // Error is not proof of exit.
  const onClose = () => { backendClosed = true; notify('backend_exited'); resolveExit(); };
  try {
    for (const [target, name, callback] of [
      [contents, 'did-start-loading', onLoading], [contents, 'did-start-navigation', onNavigation],
      [contents, 'did-finish-load', onLoaded], [contents, 'render-process-gone', onGone],
      [window, 'hide', onHidden], [window, 'show', onShow], [window, 'closed', onWindowClosed],
      [powerMonitor, 'lock-screen', onLock], [powerMonitor, 'unlock-screen', onUnlock],
      [app, 'before-quit', onQuit], [backend, 'error', onError], [backend, 'exit', onExit], [backend, 'close', onClose],
    ]) attach(target, name, callback);
  } catch {
    failed = true; notify('lifecycle_invalid');
    for (const entry of registrations.splice(0).reverse()) detach(entry);
    throw Error('lifecycle_registration_failed');
  }
  return Object.freeze({
    enabled: true, ownerExit,
    // For an adapter attached after backend startup: recheck the actual document.
    adoptLoadedDocument() {
      try {
        if (!contents.isLoadingMainFrame() && usable()) { documentLoaded = true; mintLease(); return true; }
      } catch { failed = true; }
      return false;
    },
    // Only the actual current top-level frame can obtain the uncloneable lease.
    documentLease(event) {
      if (!usable() || !lease || leaseFrame !== contents.mainFrame || event?.sender !== contents || event?.senderFrame !== contents.mainFrame
          || event.senderFrame.parent != null || event.senderFrame.url !== mainUrl) return null;
      return lease;
    },
    subscribeSafety(callback) {
      if (typeof callback !== 'function' || closed || failed) throw Error('lifecycle_unavailable');
      subscribers.add(callback);
      return () => { subscribers.delete(callback); };
    },
    // Called by the owning main process before backend replacement or data migration.
    backendStopping() { stopped = true; notify('backend_changed'); },
    migrationStarting() { migrating = true; notify('migrating'); },
    status: snapshot,
    dispose() {
      if (!closed) { closed = true; notify('quitting'); subscribers.clear(); }
      // Do not detach the actual close observer while the backend is still live.
      const keep = [];
      for (const entry of registrations.splice(0).reverse()) {
        if (entry.target === backend && entry.name === 'close' && !backendClosed) keep.push(entry);
        else if (!detach(entry)) keep.push(entry);
      }
      registrations.push(...keep);
      return snapshot();
    },
  });
}
module.exports = { createLocalAgentAppLifecycle };
