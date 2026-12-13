'use strict';

// Main-only opt-in. No renderer-supplied paths, cases, grants or budgets.
function devReadRequested({ packaged, args }) {
  return packaged === false && Array.isArray(args) && args.includes('--dev')
    && args.filter(v => v === '--dev-project-read-owned').length === 1;
}

function createDevReadEntry(options = {}) {
  if (options.enabled !== true) return null;
  const { app, ipcMain, isTrustedMainFrame, launch, attachQuitListener = true } = options;
  if (app?.isPackaged !== false || typeof isTrustedMainFrame !== 'function') throw Error('dev_entry_invalid');
  const run = launch || (options => require('../scripts/lib/project-read-body-launch.cjs').launchBodyUI(options));
  let pending = null, controller = null, retiring = false, quitting = false, quitPending = false;
  let phase = 'idle', stageName = null, outcome = null, error = null, evidenceComplete = null;
  const state = () => ({ enabled: true, phase, busy: pending !== null, stageName, outcome, error,
    evidenceComplete, fixedFixtureOnly: true, productionReady: false });
  const authorized = (event, args) => {
    try { return !retiring && args.length === 0 && isTrustedMainFrame(event) === true; } catch { return false; }
  };
  const stateChannel = 'project-read-dev:state', openChannel = 'project-read-dev:open';
  ipcMain.handle(stateChannel, (event, ...args) => authorized(event, args) ? state() : { enabled: false, error: 'source_denied' });
  ipcMain.handle(openChannel, (event, ...args) => {
    if (!authorized(event, args) || quitting) return { ok: false, error: 'source_denied' };
    if (pending) return { ok: false, error: 'already_open' };
    if (evidenceComplete === false) return { ok: false, error: 'cleanup_unverified' };
    controller = new AbortController();
    phase = 'opening'; stageName = null; outcome = null; error = null; evidenceComplete = null;
    pending = Promise.resolve().then(() => run({ scenario: 'interactive', quiet: true, signal: controller.signal,
      onStage: name => { if (typeof name === 'string' && /^project-read-r2c4-[A-Za-z0-9]+$/.test(name)) stageName = name; },
    })).then(result => {
      if (result?.exitCode !== 0 || result?.evidenceComplete !== true) throw Error('cleanup_unverified');
      phase = 'closed'; outcome = typeof result.taskOutcome === 'string' ? result.taskOutcome : null; evidenceComplete = true;
    }).catch(failure => {
      phase = 'failed';
      const reason = String(failure?.message || '').split(':').at(-1);
      error = /^[a-z_]{1,64}$/.test(reason) ? reason : 'diagnostic_failed';
      evidenceComplete = false;
    })
      .finally(() => { pending = null; controller = null; });
    phase = 'running';
    return { ok: true, ...state() };
  });
  const stop = async () => { controller?.abort(); await pending; return evidenceComplete !== false; };
  const beforeQuit = event => {
    if (!pending && evidenceComplete !== false) return false;
    event.preventDefault(); quitting = true;
    if (quitPending) return true;
    quitPending = true;
    void stop().then(ok => { quitPending = false; if (ok) app.quit(); });
    return true;
  };
  if (attachQuitListener) app.on('before-quit', beforeQuit);
  return Object.freeze({ state, stop, beforeQuit, dispose: async () => {
    retiring = true;
    if (!await stop()) return false;
    ipcMain.removeHandler(stateChannel); ipcMain.removeHandler(openChannel); app.removeListener('before-quit', beforeQuit);
    return true;
  } });
}
module.exports = { devReadRequested, createDevReadEntry };
