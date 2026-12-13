'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const MODES = Object.freeze(['session', 'window', 'page']);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function comparisonMode(args, lane) {
  if (args.length === 0) return null;
  if (lane !== 'electron' || args.length !== 2 || args[0] !== '--comparison' || !MODES.includes(args[1])) {
    throw Error('comparison requires electron lane and fixed session|window|page mode');
  }
  return args[1];
}

function summarizeComparison(samples, events, mode) {
  const fail = reason => ({ covered: false, reason });
  const ready = events.find(row => row.curveEvent === 'comparison-ready');
  const result = events.find(row => row.curveEvent === 'electron-result')?.result;
  if (!MODES.includes(mode) || ready?.mode !== mode || result?.comparison !== mode || result.passed !== true
      || !Number.isSafeInteger(ready.electronPid) || ready.electronPid <= 0 || result.electronPid !== ready.electronPid
      || result.stages?.length !== 8 || result.shownOrFocused !== 0) return fail('comparison_result_missing');
  const main = samples.filter(row => row.event === 'sample' && row.pid === ready.electronPid
    && row.state === 'running' && row.name?.toLowerCase() === 'electron.exe' && Date.parse(row.ts) >= ready.ts);
  const valid = row => typeof row.started === 'string' && row.started.length > 0
    && ['cpuSeconds', 'workingSetMB', 'handleCount', 'gdiObjects'].every(key => Number.isFinite(row[key]) && row[key] >= 0);
  if (main.length < 2 || main.some(row => !valid(row)) || new Set(main.map(row => row.started)).size !== 1) return fail('main_counter_identity_missing');
  const starts = result.stages.map((stage, index) => events.find(row => row.curveEvent === 'begin' && row.scenario === mode + '-' + (index + 1)));
  const ends = result.stages.map((stage, index) => events.find(row => row.curveEvent === 'end' && row.scenario === mode + '-' + (index + 1)));
  const settled = events.find(row => row.curveEvent === 'comparison-settled');
  if (!settled || !starts.every(Boolean) || !ends.every(Boolean)) return fail('comparison_phases_missing');
  const inRange = (rows, start, end) => rows.filter(row => Date.parse(row.ts) > start && Date.parse(row.ts) < end);
  const metric = rows => {
    const selected = rows.slice(0, 2);
    const average = name => selected.reduce((sum, row) => sum + row[name], 0) / selected.length;
    return { samples: rows.length, handles: average('handleCount'), workingSetMB: average('workingSetMB'), gdi: average('gdiObjects') };
  };
  const baseline = inRange(main, ready.ts, starts[0].ts);
  if (baseline.length < 2) return fail('baseline_missing');
  const points = [{ profile: 0, ...metric(baseline.slice(-2)) }];
  for (let index = 0; index < 8; index++) {
    const stage = result.stages[index], start = starts[index], end = ends[index];
    if (stage.scenario !== mode + '-' + (index + 1) || stage.passed !== true || stage.windows !== 0
        || stage.cleanupCompleted !== true || stage.shownOrFocused !== 0 || !(start.ts < end.ts)
        || (index > 0 && !(ends[index - 1].ts < start.ts))) return fail('stage_cleanup_incomplete');
    if (mode !== 'session') {
      const observed = events.find(row => row.curveEvent === 'renderer-ready' && row.scenario === stage.scenario);
      const renderer = samples.filter(row => row.event === 'sample' && row.pid === stage.rendererPid
        && row.name?.toLowerCase() === 'electron.exe' && row.state === 'running');
      const active = observed ? inRange(renderer, observed.ts, end.ts) : [];
      if (!Number.isSafeInteger(stage.rendererPid) || stage.rendererPid <= 0 || stage.rendererPid === ready.electronPid
          || observed?.rendererPid !== stage.rendererPid || active.length < 2 || active.some(row => !valid(row))
          || new Set(active.map(row => row.started)).size !== 1) return fail('renderer_coverage_missing');
    }
    const idle = inRange(main, end.ts, index === 7 ? settled.ts : starts[index + 1].ts);
    if (!idle.length) return fail('idle_missing');
    points.push({ profile: index + 1, ...metric(idle) });
  }
  const finalIdle = inRange(main, ends[7].ts, settled.ts);
  if (settled.ts - ends[7].ts < 9500 || finalIdle.length < 4) return fail('settled_idle_missing');
  return { covered: true, reason: null, mode, mainPid: ready.electronPid, mainStarted: main[0].started, points,
    deltas: points.slice(1).map((row, i) => row.handles - points[i].handles),
    settled: metric(finalIdle.slice(-2)), settledWaitMs: settled.ts - ends[7].ts,
    boundary: 'Owned main handle counts; attribution comparison, not proof of native object ownership or long-term leak freedom.' };
}

async function runComparisonFixture({ mode, BrowserWindow, session, manager, prepareOwned, scopeForFixture, emit }) {
  assert(MODES.includes(mode));
  let shownOrFocused = 0, responses = 0;
  const stages = [];
  const protect = ses => {
    assert.equal(ses.isPersistent(), false);
    for (const name of ['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived']) {
      ses.webRequest[name]((_detail, callback) => callback({ cancel: true }));
    }
    ses.setPermissionCheckHandler(() => false);
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    ses.on('will-download', (event, item) => { event.preventDefault(); item.cancel(); });
  };
  const clearOwned = async ses => {
    for (const name of ['closeAllConnections', 'clearStorageData', 'clearCache', 'clearHostResolverCache']) {
      let timer;
      try { await Promise.race([ses[name](), new Promise((_, reject) => { timer = setTimeout(() => reject(Error('owned_cleanup_timeout')), 2000); })]); }
      finally { clearTimeout(timer); }
    }
  };
  emit('comparison-ready', { mode, electronPid: process.pid, electronVersion: process.versions.electron });
  await delay(3500);
  try {
    for (let index = 1; index <= 8; index++) {
      const scenario = mode + '-' + index;
      emit('begin', { scenario });
      let ses, win, view, rendererPid = null, cleaned = false;
      try {
        if (mode === 'page') {
          view = await prepareOwned(await scopeForFixture()); assert(view?.live());
          win = BrowserWindow.getAllWindows()[0]; assert(win);
          assert.equal(win.isVisible(), false); assert.equal(win.isFocused(), false);
          const titleDeadline = Date.now() + 2500;
          while (win.webContents.getTitle() !== 'Owned resource fixture' && Date.now() < titleDeadline) await delay(25);
          assert.equal(win.webContents.getTitle(), 'Owned resource fixture'); responses++;
        } else {
          ses = session.fromPartition('whale-comparison-' + crypto.randomBytes(24).toString('hex'), { cache: false });
          protect(ses);
          if (mode === 'window') {
            win = new BrowserWindow({ width: 960, height: 720, show: false, focusable: false, skipTaskbar: true,
              webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
                javascript: false, webSecurity: true, devTools: false, spellcheck: false, offscreen: true, backgroundThrottling: false } });
            win.setMenu(null); win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
            await win.loadURL('about:blank');
          }
        }
        if (win) {
          win.on('show', () => { shownOrFocused++; }); win.on('focus', () => { shownOrFocused++; });
          assert.equal(win.isVisible(), false); assert.equal(win.isFocused(), false);
          rendererPid = win.webContents.getOSProcessId(); assert(rendererPid > 0);
          emit('renderer-ready', { scenario, rendererPid });
        }
        await delay(3000); // Identical observation dwell; no product latency claim.
        if (view) { assert.equal((await view.close()).ok, true); assert.equal(view.live(), false); }
        else {
          if (win) { win.destroy(); await new Promise(resolve => setImmediate(resolve)); }
          await clearOwned(ses);
        }
        cleaned = true;
        if (mode === 'page') {
          const diag = manager.diagnostics();
          for (const name of ['activeViews', 'windows', 'cleaning', 'pendingNativeCleanup']) assert.equal(diag[name], 0);
          assert.equal(diag.profiles, index);
        }
        assert.equal(BrowserWindow.getAllWindows().length, 0); assert.equal(shownOrFocused, 0);
        const stage = { scenario, passed: true, windows: 0, cleanupCompleted: true, rendererPid, shownOrFocused };
        stages.push(stage); emit('end', stage);
      } finally {
        if (!cleaned) {
          if (view) await view.close();
          else { if (win && !win.isDestroyed()) win.destroy(); if (ses) await clearOwned(ses); }
        }
        view = null; win = null; ses = null;
      }
      if (index < 8) await delay(2000);
    }
    await delay(10000);
    emit('comparison-settled', { mode });
    if (mode === 'page') {
      const deniedScope = await scopeForFixture();
      assert.equal(await prepareOwned(deniedScope), null); deniedScope.invalidate();
      assert.equal(manager.status().reason, 'profile_limit'); assert.equal(responses, 8);
    }
    const result = { passed: true, comparison: mode, stages, shownOrFocused, responses,
      electronPid: process.pid, electronVersion: process.versions.electron, sessionsCreated: 8,
      realModelCalls: 0, realSiteRequests: 0, desktopInputs: 0, userWindowScans: 0, screenshots: 0 };
    emit('electron-result', { result });
  } finally { assert.equal((await manager.dispose()).ok, true); }
}
module.exports = { MODES, comparisonMode, summarizeComparison, runComparisonFixture };
