'use strict';

// Recovery policy only; side effects are injected by replay.cjs. No cache program is executable.
function normalReady(sample, runId, profile) {
  return Boolean(sample && sample.statusReadable === true && sample.runId === runId && sample.profile === profile
    && sample.normalReady === true && sample.engineListening === true && sample.normalIdentityVerified === true
    && Number.isInteger(sample.normalAppPid) && sample.normalAppPid > 0
    && Number.isInteger(sample.listenerPid) && sample.listenerPid > 0);
}

async function recoverReplay(input, deps) {
  const out = { exitCode: 5, ok: false, code: 'recovery_failed', keepApp: input.keepApp === true,
    envRestored: false, productionRestored: null, appNotUp: false, startedByCleanup: false,
    enginePort: 18181, engineListening: false, listenerPid: 0, repoProcesses: [], electronProcesses: 0,
    debugPortClosed: false, stubPortClosed: false, manualStart: '', detail: null };
  try {
    if (!input.launchAttempted) {
      // Stub/preflight failure has no authority to start, stop, sample or rewrite the workbench.
      out.stubPortClosed = !(await deps.probe(input.stubPort));
      out.debugPortClosed = !(await deps.probe(input.debugPort));
      return { ...out, ok: out.stubPortClosed && out.debugPortClosed,
        exitCode: out.stubPortClosed && out.debugPortClosed ? 0 : 5,
        code: 'app_untouched', skipped: true, envRestoreRequired: false };
    }
    const restore = await deps.restore(input.keepApp);
    out.detail = restore.json || null;
    out.envRestored = Boolean(restore.json && restore.json.envRestored === true);
    out.debugPortClosed = !(await deps.probe(input.debugPort));
    out.stubPortClosed = !(await deps.probe(input.stubPort));
    if (!out.envRestored || restore.code !== 0 || !restore.json || restore.json.ok !== true) {
      out.code = restore.json && restore.json.code || 'restore_unconfirmed';
      return out;
    }
    if (restore.json.normalStartRequired === false) {
      out.ok = out.stubPortClosed && out.debugPortClosed;
      out.exitCode = out.ok ? 0 : 5;
      out.code = 'configuration_restored_app_untouched';
      return out;
    }
    if (input.keepApp) {
      // An intentionally kept debug instance is not a restored normal app. Env still must be restored.
      out.ok = out.stubPortClosed;
      out.exitCode = out.ok ? 0 : 5;
      out.code = out.ok ? 'debug_app_kept' : 'stub_port_still_open';
      return out;
    }
    const sample = await deps.sample();
    out.lastSample = sample;
    out.engineListening = Boolean(sample && sample.engineListening);
    out.listenerPid = sample && sample.listenerPid || 0;
    out.repoProcesses = sample && sample.repoProcesses || [];
    out.electronProcesses = sample && sample.electronCount || 0; // Diagnostic only; never a readiness threshold.
    out.relaunchedPid = restore.json.relaunchedPid || 0;
    out.startedByCleanup = Boolean(restore.json.normalStartRequested);
    out.productionRestored = normalReady(sample, input.runId, input.profile);
    out.appNotUp = !out.productionRestored;
    out.ok = out.productionRestored && out.debugPortClosed && out.stubPortClosed;
    out.exitCode = out.ok ? 0 : 5;
    out.code = !out.productionRestored ? 'normal_identity_unconfirmed'
      : !out.debugPortClosed ? 'debug_port_still_open' : !out.stubPortClosed ? 'stub_port_still_open' : 'restored';
    if (out.appNotUp) out.manualStart = '恢复未核验；请保留本次记录并人工检查。仓库入口：scripts/replay-launch.ps1 -Action restore -RunId '
      + input.runId + ' -Profile ' + input.profile + ' -RelaunchNormal（只认本次记录，不重复创建已请求的启动）。';
  } catch {
    out.code = 'recovery_probe_failed';
  }
  return out;
}

module.exports = { normalReady, recoverReplay };
