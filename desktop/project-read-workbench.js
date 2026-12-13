'use strict';
// Explicit pre-main source assembly. Real index/preload, no business main/backend/user data.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { verifyWorkbench } = require('./project-read-workbench-admission');
const { createDevReadEntry } = require('./project-read-dev-entry');
const { isTrustedWebContentsFrame } = require('./ipc-trust');
const { classifyWorkbenchClose, classifyWorkbenchRun, workbenchFailureCode, isExpectedWorkbenchWatchdog,
  WORKBENCH_WATCHDOG_MS, WORKBENCH_PROBE_WATCHDOG_MS } = require('./project-read-workbench-verdict');
const ROOT = path.resolve(__dirname, '..');
const ASSETS = ['index.html', 'tokens.css', 'app.css', 'chat.css', 'preferences.css', 'memory.css', 'screen.css', 'layout-fixes.css',
  'workspace.css', 'daily-layout.css', 'computer-owned-draft.css', 'computer-workspace.css', 'attachment-limits.js', 'video-preview-policy.js',
  'attachment-state.js', 'chat-scroll.js', 'chat-presentation.js', 'chat-delivery.js', 'memory-panel.js', 'computer-task-ui.js', 'computer-budget.js', 'computer-clarification-ui.js',
  'r29-gallery.css', 'daily-dsh.css', 'daily-dsh.js', 'agent-drawer.css', 'agent-drawer.js',
  'runtime-status-export.js', 'r26-capabilities.js', 'feature-diagnostics.js',
  'computer-public-plan-ui.js', 'computer-action-review-ui.js', 'computer-preview-ui.js', 'computer-owned-draft-ui.js',
  'computer-workspace-ui.js', 'app.js', 'project-read-dev-entry.js', 'chat-burst.js', 'chat-interactions.js', 'qq-page.js', 'sidebar-order.js', 'assets/whalebuddy-icon.png'];
let started = false;
async function startWorkbench(receipt) {
  const { stage, scenario } = verifyWorkbench(receipt, app);
  if (started || app.isReady() !== false) throw Error('workbench_already_started'); started = true;
  // All four profile paths were bound before this lock, and before ready.
  if (!app.requestSingleInstanceLock()) throw Error('workbench_lock_denied');
  const probe = scenario !== 'interactive', checks = [], samples = [], errors = [], channels = [];
  let win, foreign, entry, finishing = null, nestedPids = [], stopped = false, pendingMetric = null, sequence = 0, focusCount = 0;
  let networkAllowed = 0, networkDenied = 0, disconnected = false, sampleTail = Promise.resolve();
  const trusted = event => isTrustedWebContentsFrame(event, win) && event.sender === win.webContents
    && event.senderFrame === win.webContents.mainFrame && event.senderFrame.url === pathToFileURL(path.join(ROOT, 'ui/index.html')).href;
  for (const flag of ['disable-background-networking', 'disable-component-update', 'disable-domain-reliability']) app.commandLine.appendSwitch(flag);
  app.commandLine.appendSwitch('disable-features', 'MediaRouter');
  app.on('window-all-closed', () => {});
  process.on('message', message => {
    if (message && Object.keys(message).length === 1 && message.event === 'owned-stop') { stopped = true; if (entry) void finish('launcher_stopped'); return; }
    if (pendingMetric && message?.sequence === pendingMetric.sequence && message.ok === true && Object.keys(message).length === 2) {
      pendingMetric.resolve(); pendingMetric = null;
    } else { void finish('metrics_protocol_failed', Error('metrics_protocol_failed')); }
  });
  process.on('disconnect', () => { disconnected = true; pendingMetric?.reject(Error('owner_disconnected')); pendingMetric = null; stopped = true; if (entry) void finish('launcher_disconnected', Error('owner_disconnected')); });
  function sample(label) {
    const next = sampleTail.then(() => takeSample(label)); sampleTail = next.catch(() => {}); return next;
  }
  async function takeSample(label) {
    const rows = app.getAppMetrics().map(r => ({ pid: r.pid, type: r.type, memory: r.memory }));
    samples.push({ label, ownAppProcesses: rows, nestedPids: [...nestedPids], atMs: Date.now() });
    if (disconnected) return;
    await new Promise((resolve, reject) => {
      const id = ++sequence, timer = setTimeout(() => reject(Error('metrics_timeout')), 4500);
      pendingMetric = { sequence: id, resolve: () => { clearTimeout(timer); resolve(); }, reject: e => { clearTimeout(timer); reject(e); } };
      process.stdout.write(JSON.stringify({ event: 'owned-metrics', sequence: id, label, pids: [...new Set([...rows.map(r => r.pid), ...nestedPids])] }) + '\n');
    });
  }
  function handle(name, fn) { channels.push(name); ipcMain.handle(name, (event, ...args) => trusted(event) ? fn(...args) : { ok: false, error: 'source_denied' }); }
  const watchdog = setTimeout(() => { void finish('watchdog', Error('workbench_watchdog')); }, probe ? WORKBENCH_PROBE_WATCHDOG_MS : WORKBENCH_WATCHDOG_MS);
  async function finish(termination, failure = null) {
    if (finishing) return finishing;
    finishing = (async () => {
      try { await sample('before-close'); } catch (e) { failure ||= e; }
      await entry?.stop(); const state = entry?.state() || { busy: false, evidenceComplete: null, outcome: null };
      const disposed = entry ? await entry.dispose() : true;
      for (const name of channels.splice(0)) ipcMain.removeHandler(name);
      for (const w of [foreign, win]) if (w && !w.isDestroyed()) w.destroy();
      // No diagnostic IPC remains usable once its owning window has gone, including failed evidence.
      if (!disposed) for (const name of ['project-read-dev:state', 'project-read-dev:open']) ipcMain.removeHandler(name);
      try { await sample('windows-closed'); } catch (e) { failure ||= e; }
      const report = { scenario, termination, entry: state, disposed, windows: BrowserWindow.getAllWindows().length,
        handlers: channels.length, networkAllowed, networkDenied, focusCount, checks, samples, errors,
        failureCode: failure ? workbenchFailureCode(failure, termination) : null,
        actualWorkbenchHTML: true, actualWorkbenchPreload: true, businessMainLoaded: false, backendStarted: false,
        fakeBackend: true, fakeDialogs: probe, realDirectoryRead: false, realAPI: false, productionReady: false };
      report.closeVerdict = classifyWorkbenchClose(report); report.runVerdict = classifyWorkbenchRun(report);
      report.passed = report.runVerdict.exitCode === 0;
      report.probeChecksPassed = probe && (!failure || isExpectedWorkbenchWatchdog(report, report.runVerdict));
      if (probe && isExpectedWorkbenchWatchdog(report, report.runVerdict)) checks.push('original-probe-watchdog-fired-nonzero-with-separate-cleanup');
      fs.writeFileSync(path.join(stage, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
      clearTimeout(watchdog); app.exit(report.runVerdict.exitCode);
    })().catch(e => { fs.writeFileSync(path.join(stage, 'cleanup-failure.json'), JSON.stringify({ reason: e.message, samples })); clearTimeout(watchdog); app.exit(3); });
    return finishing;
  }
  app.on('before-quit', event => { event.preventDefault(); void finish('app_quit'); });
  await app.whenReady();
  verifyWorkbench(receipt, app); await sample('app-ready');
  const ses = session.fromPartition('dev-read-' + path.basename(stage)), page = path.join(ROOT, 'ui/index.html');
  const allowed = new Set(ASSETS.map(name => pathToFileURL(path.join(ROOT, 'ui', name)).href));
  ses.webRequest.onBeforeRequest((request, done) => { const allow = allowed.has(request.url); if (/^https?:/.test(request.url)) { if (allow) networkAllowed++; else networkDenied++; } done({ cancel: !allow }); });
  ses.setPermissionCheckHandler(() => false); ses.setPermissionRequestHandler((_wc, _p, done) => done(false));
  ses.setDevicePermissionHandler(() => false); ses.setDisplayMediaRequestHandler((_r, done) => done({})); ses.on('will-download', e => e.preventDefault());
  win = new BrowserWindow({ title: '鲸鱼娘开发测试 · 隔离只读（无真实后端）', show: false, width: 1280, height: 900,
    opacity: probe ? 0 : 1, focusable: !probe, skipTaskbar: probe,
    webPreferences: { session: ses, preload: path.join(ROOT, 'desktop/preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, backgroundThrottling: false } });
  win.setMenu(null); win.on('focus', () => { focusCount++; });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); win.webContents.on('will-attach-webview', e => e.preventDefault());
  win.webContents.on('will-navigate', e => e.preventDefault()); win.webContents.on('will-frame-navigate', e => e.preventDefault());
  win.webContents.on('console-message', (_event, details) => { if (details?.level === 'error') errors.push(String(details.message).slice(0, 300)); });
  win.on('close', event => { event.preventDefault(); void finish('window_closed'); });
  const enabled = scenario !== 'default-hidden';
  handle('app:state', () => ({ backendReady: false, error: '隔离只读测试：真实后端、QQ和模型调用均关闭。', packaged: false, version: 'DEV-R2', devProjectReadEnabled: enabled }));
  handle('chat:history', () => ({ ok: false, error: 'isolated_offline' }));
  handle('app:preferences', () => ({ ok: false, error: 'isolated_offline' }));
  handle('background:status', () => ({ ok: true, tasks: [] }));
  handle('computer:status', () => ({ ok: true, status: 'idle', running: false }));
  handle('computer:owned-draft-state', () => ({ ok: false, error: 'isolated_offline' }));
  handle('computer:action-review-state', () => ({ ok: false, error: 'isolated_offline' }));
  handle('app:quit', () => { app.quit(); return { ok: true }; });
  if (enabled) entry = createDevReadEntry({ enabled: true, app, ipcMain, isTrustedMainFrame: trusted, attachQuitListener: false,
    launch: options => require('../scripts/lib/project-read-body-launch.cjs').launchBodyUI({ ...options,
      scenario: probe ? scenario === 'audit-failure' ? 'audit-failure' : ['owner-death', 'quit-after-metadata'].includes(scenario) ? 'hold-for-owner-death' : scenario === 'quit-during-launch' ? 'close-idle' : 'normal' : 'interactive',
      onStage: name => { options.onStage(name); fs.writeFileSync(path.join(stage, 'nested-stage.json'), JSON.stringify({ name }));
        fs.appendFileSync(path.join(stage, 'nested-stages.jsonl'), JSON.stringify({ name }) + '\n'); },
      onProcesses: async (pids, label) => {
        nestedPids = pids; await sample('nested-' + label);
        if (scenario === 'owner-death' && label === 'metadata-complete') process.stdout.write(JSON.stringify({ event: 'owned-kill-ready' }) + '\n');
        if (scenario === 'quit-after-metadata' && label === 'metadata-complete') app.quit();
      },
    }),
  });
  await win.loadFile(page); win.show(); await sample('workbench-page-loaded');
  const js = code => win.webContents.executeJavaScript(code);
  const until = async fn => { const end = Date.now() + 15000; while (!await fn()) { if (Date.now() > end) throw Error('workbench_condition_timeout'); await new Promise(r => setTimeout(r, 25)); } };
  await js("document.title='鲸鱼娘开发测试 · 隔离只读（无真实后端）';document.getElementById('page-title').textContent='隔离只读开发测试';");
  await js("document.querySelectorAll('input,textarea,select').forEach(e=>{e.disabled=true});document.querySelectorAll('button').forEach(e=>{if(!['dev-project-read-open','refresh-state','quit-app'].includes(e.id)&&e.dataset.page!=='settings')e.disabled=true});");
  if (enabled) { await until(() => js("document.getElementById('dev-project-read').hidden===false")); await js("document.getElementById('dev-project-read').scrollIntoView({block:'center'})"); }
  if (stopped) { await finish('launcher_stopped'); return; }
  if (!probe) return;
  try {
    assert.equal(await js('typeof require'), 'undefined'); assert.equal(await js('typeof process'), 'undefined'); checks.push('actual-index-and-original-sandbox-preload');
    if (!enabled) { assert.equal(await js("document.getElementById('dev-project-read').hidden"), true); checks.push('default-entry-hidden'); await finish('probe_complete'); return; }
    if (scenario === 'watchdog-idle') { checks.push('idle-no-child-awaits-original-watchdog'); await sample('idle-awaiting-watchdog'); return; }
    const bounds = await js("(()=>{const r=document.getElementById('dev-project-read-open').getBoundingClientRect();return {width:r.width,height:r.height,top:r.top,bottom:r.bottom,viewport:innerHeight}})()");
    assert(bounds.width > 0 && bounds.height > 0 && bounds.top >= 0 && bounds.bottom <= bounds.viewport); checks.push('entry-button-rendered-inside-viewport');
    foreign = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true,
      webPreferences: { session: ses, preload: path.join(ROOT, 'desktop/preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await foreign.loadFile(page); await sample('foreign-frame-live');
    assert.equal((await foreign.webContents.executeJavaScript('window.whaleApp.openDevProjectRead()')).error, 'source_denied');
    foreign.destroy(); checks.push('actual-foreign-window-denied');
    await js("document.getElementById('dev-project-read-open').click()");
    await until(() => entry.state().busy); checks.push('actual-workbench-button-starts-fixed-window');
    assert.equal((await js("window.whaleApp.openDevProjectRead({root:'C:/Users',approved:true})")).error, 'already_open');
    checks.push('actual-preload-does-not-forward-path-or-consent');
    if (scenario === 'quit-during-launch') { await sample('quit-pending'); app.quit(); return; }
    if (['owner-death', 'quit-after-metadata'].includes(scenario)) return;
    assert.equal((await js('window.whaleApp.openDevProjectRead()')).error, 'already_open'); checks.push('actual-main-duplicate-launch-denied');
    await until(() => !entry.state().busy);
    if (scenario === 'audit-failure') { assert.equal(entry.state().phase, 'failed'); assert.equal(entry.state().evidenceComplete, false); checks.push('audit-failure-remains-failure'); }
    else { assert.equal(entry.state().outcome, 'body_captured'); assert.equal(entry.state().evidenceComplete, true); checks.push('actual-workbench-to-native-source-audit-and-receipt'); }
    await until(() => js("document.getElementById('dev-project-read-status').textContent.includes('" + (scenario === 'audit-failure' ? '诊断失败' : '资源回收证据完整') + "')"));
    assert.equal(focusCount, 0); assert.equal(networkAllowed, 0); checks.push('no-user-focus-or-network');
    assert.equal(errors.length, 0); checks.push('actual-workbench-no-console-errors');
    await sample('probe-done'); if (scenario === 'watchdog-completed') return;
    await finish('probe_complete');
  } catch (e) { fs.writeFileSync(path.join(stage, 'failure.json'), JSON.stringify({ message: e.message, stack: e.stack, state: entry?.state(), errors }, null, 2)); await finish('probe_failed', e); }
}
module.exports = { startWorkbench, ASSETS };
