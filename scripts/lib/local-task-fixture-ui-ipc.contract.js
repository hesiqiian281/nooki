'use strict';

// Registration contract only: nothing is registered merely by loading this file.
const { projectFixtureUiView } = require('./local-task-fixture-ui-host.contract');
const CHANNELS = Object.freeze({ 'local-task:fixture-state': 'state', 'local-task:fixture-start': 'start',
  'local-task:fixture-cancel': 'cancel', 'local-task:fixture-clear': 'clear' });
const registrations = new WeakMap();

function registerFixtureUiIpc(ipcMain, host) {
  if (!ipcMain || typeof ipcMain.handle !== 'function' || typeof ipcMain.removeHandler !== 'function'
      || !host || ![...Object.values(CHANNELS), 'invalidate', 'dispose'].every(name => typeof host[name] === 'function')
      || registrations.has(ipcMain)) throw new Error('ipc_registration_failed');
  const added = [];
  let live = true;
  try {
    for (const [channel, method] of Object.entries(CHANNELS)) {
      ipcMain.handle(channel, (event, ...args) => {
        try {
          if (!live) return projectFixtureUiView(null);
          const result = method === 'state' ? args.length ? host.state(event, null) : host.state(event)
            : host[method](event, args.length === 1 ? args[0] : null);
          return projectFixtureUiView(result);
        } catch { return projectFixtureUiView(null); }
      });
      added.push(channel);
    }
  } catch {
    live = false;
    try { host.invalidate('disabled'); } catch { /* callbacks are already disabled */ }
    for (const channel of added) { try { ipcMain.removeHandler(channel); } catch { /* preserve other cleanup attempts */ } }
    try { Promise.resolve(host.dispose()).catch(() => {}); } catch { /* registration is a failure, never a cleanup success */ }
    throw new Error('ipc_registration_failed');
  }
  let closing = null;
  const token = {};
  registrations.set(ipcMain, token);
  return function unregister() {
    if (closing) return closing;
    live = false;
    // Keep the slot retired: hot registration must not create a fresh controller/budget by accident.
    let failed = false;
    for (const channel of added) { try { ipcMain.removeHandler(channel); } catch { failed = true; } }
    closing = Promise.resolve().then(() => host.dispose()).then(result => {
      if (failed) throw new Error('ipc_cleanup_failed');
      return result;
    });
    return closing;
  };
}

module.exports = { registerFixtureUiIpc };
