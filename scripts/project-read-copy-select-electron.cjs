'use strict';
// Dedicated entry, never reached by package.main/source-launch/the ordinary QQ app.
const { app, BrowserWindow, ipcMain, dialog, session, powerMonitor } = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { createOwnedCopySelectionHostForTest } = require('../desktop/project-read-owned-host');
const { createOwnedCopySourceSelection } = require('../desktop/project-read-copy-selection');
const { installOwnedCopyReadIPCForTest } = require('../desktop/project-read-owned-ipc');
const delivery = require('../desktop/project-read-copy-delivery');
const ROOT = path.resolve(__dirname, '..'), args = process.argv.slice(2);
const probe = args[1] === '--probe';
const scenario = probe ? args[3] : 'interactive';
if (app.isPackaged || args[0] !== '--owned-copy-select' || args.length !== (probe ? 6 : 3) || args[probe ? 4 : 1] !== '--stage'
    || probe && (args[2] !== '--case' || !delivery.SCENARIOS.includes(scenario))) {
  app.exit(2);
} else {
  const stage = path.resolve(args.at(-1)), base = path.join(ROOT, '.runtime-cache');
  assert.equal(path.dirname(stage), base); assert(/^project-read-t2c2-ui-[A-Za-z0-9]+$/.test(path.basename(stage)));
  assert.equal(fs.realpathSync(stage), stage); assert(!fs.lstatSync(stage).isSymbolicLink());
  const profile = path.join(stage, 'profile'); fs.mkdirSync(profile);
  app.setPath('userData', profile); app.setPath('sessionData', profile);
  fs.mkdirSync(path.join(stage, 'crash')); app.setPath('crashDumps', path.join(stage, 'crash')); app.setAppLogsPath(path.join(stage, 'logs'));
  for (const flag of ['disable-background-networking', 'disable-component-update', 'disable-domain-reliability']) app.commandLine.appendSwitch(flag);
  app.commandLine.appendSwitch('disable-features', 'MediaRouter');
  app.on('window-all-closed', () => {});
  const page = path.join(ROOT, 'ui/project-read-owned.html'), pageURL = pathToFileURL(page).href;
  const allowed = new Set(['html', 'css', 'js'].map(ext => pathToFileURL(path.join(ROOT, `ui/project-read-owned.${ext}`)).href));
  let sourceGate, admission, delayed, pickerDetail, host, window, ipc, closing = false, shown = 0, networkDenied = 0, networkAllowed = 0;
  const errors = [], checks = [];
  let startupTimer = null;
  const presentation = { ready: false, requested: false, showEvents: 0, visibleAfterShow: null, focusedAfterShow: null };
  function startupStep(step) {
    fs.appendFileSync(path.join(stage,'startup.jsonl'),JSON.stringify({step,atMs:Date.now()})+'\n');
  }
  startupStep('entry');
  async function shutdown(termination = 'app_quit', failed = false) {
    if (closing) return;
    closing = true;
    clearTimeout(watchdog);
    clearTimeout(startupTimer);
    const before = host?.state(), sourceBefore = sourceGate?.state();
    sourceGate?.revoke('released');
    if (window && !window.isDestroyed()) window.destroy();
    if (delayed) delayed({ canceled: true, filePaths: [] });
    try {
      await ipc?.close(); await host?.close(); await sourceGate?.settled();
      const summary = delivery.buildSummary({ stageName: path.basename(stage), scenario, termination, failed, presentation,
        before, after: host?.state(), sourceBefore, sourceAfter: sourceGate?.state(), evidence: host?.inspectForTest() });
      delivery.writeRecord(ROOT,path.basename(stage),'session-summary.json',summary);
      app.exit(failed ? 1 : summary.evidenceComplete ? 0 : 3);
    } catch {
      process.stderr.write('diagnostic_summary_unavailable\n'); app.exit(3);
    }
  }
  app.on('before-quit', e => { if (!closing) { e.preventDefault(); void shutdown(); } });
  const watchdog = setTimeout(() => { void shutdown('watchdog',true); }, probe ? 45000 : 125000);
  if (!probe) startupTimer = setTimeout(() => { startupStep('startup_timeout'); void shutdown('diagnostic_failed',true); },10000);
  app.whenReady().then(async () => {
    if (closing) return;
    startupStep('app_ready');
    const ses = session.fromPartition('owned-project-read-'+path.basename(stage));
    ses.webRequest.onBeforeRequest((detail, callback) => { const allow = allowed.has(detail.url); if (!allow) networkDenied++; if (allow && /^https?:/.test(detail.url)) networkAllowed++; callback({ cancel: !allow }); });
    ses.setPermissionCheckHandler(() => false); ses.setPermissionRequestHandler((_w, _p, cb) => cb(false)); ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler((_r, cb) => cb({})); ses.on('will-download', (e, item) => { e.preventDefault(); item.cancel(); });
    host = createOwnedCopySelectionHostForTest({ enabled: true, selectOwnedFiles: detail => sourceGate.select(admission, detail) });
    window = new BrowserWindow({ show: false, width: 1050, height: 840, focusable: !probe, skipTaskbar: probe,
      webPreferences: { session: ses, preload: path.join(ROOT, 'desktop/project-read-owned-preload.cjs'),
        contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, devTools: false, spellcheck: false, backgroundThrottling: false } });
    window.setMenu(null); window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const event of ['show', 'focus']) window.on(event, () => { shown++; if(event==='show')presentation.showEvents++; });
    window.webContents.on('will-navigate', e => e.preventDefault()); window.webContents.on('will-attach-webview', e => e.preventDefault());
    window.webContents.on('console-message', (_e, level, message) => { if (level >= 3) errors.push(message); });
    window.on('close', e => { if (!closing) { e.preventDefault(); void shutdown('window_closed'); } });
    window.on('hide', () => { if (!probe) void ipc?.revoke('hidden'); });
    powerMonitor.on('lock-screen', () => { void ipc?.revoke('locked'); });
    ipcMain.handle('project-read-owned:state', () => ({ ok: false, code: 'loading' }));
    await window.loadFile(page);
    if (closing) return;
    startupStep('page_loaded');
    ipcMain.removeHandler('project-read-owned:state');
    sourceGate = createOwnedCopySourceSelection({ enabled: true, window, pageURL, task: host,
      expiresAtMs: host.state().expiresAtMs,
      current: () => ({ task: host, expiresAtMs: host.state().expiresAtMs,
        active: !host.state().exited && !['closed','stopped','failed'].includes(host.state().phase) }),
      onStop: () => host.close(),
      chooseFiles: async detail => {
        if (!probe) return dialog.showOpenDialog(window, { title: '仅选择本次自有样例内的明确文件',
          defaultPath: detail.rootPath, properties: ['openFile','multiSelections','dontAddToRecent'],
          filters: [{ name: '本地只读文本', extensions: ['txt','md','py','js','json'] }] });
        pickerDetail = detail;
        if (scenario === 'cancel') return { canceled: true, filePaths: [] };
        if (scenario === 'late') return new Promise(resolve => { delayed = resolve; });
        if (scenario === 'outside') return { canceled: false, filePaths: [path.resolve(detail.rootPath,'../outside.js')] };
        return { canceled: false, filePaths: detail.relativeFiles.filter(p => p !== 'src/tail.txt').map(p => path.join(detail.rootPath,p)) };
      } });
    ipc = installOwnedCopyReadIPCForTest({ enabled: true, window, ipcMain, host, pageURL,
      admitSelection: event => { admission = sourceGate.admit(event); return true; },
      sourceState: () => sourceGate.state(), revokeSource: code => sourceGate.revoke(code),
      confirmRead: probe ? async detail => ({ accepted: scenario !== 'confirm-cancel', contractVersion: detail.contractVersion, metadataDigest: detail.metadataDigest }) : async detail => {
        const result = await dialog.showMessageBox(window, { type: 'question', title: '仅允许本次合作式自有副本只读',
          message: '允许在本地读取本次自动生成的固定测试项目吗？',
          detail: `合作式合同：${detail.contractVersion}；清单摘要：${detail.metadataDigest}\n${detail.files.map(f => `${f.relative} (${f.byteCount} 字节)`).join('\n')}\n不保证并发链接/移动下零物理读；不打开真实用户目录，不执行/修改或回传模型。原期限：${new Date(detail.expiresAtMs).toLocaleTimeString()}；不续期。`,
          buttons: ['取消', '允许本地只读'], defaultId: 0, cancelId: 0, noLink: true });
        return { accepted: result.response === 1, contractVersion: detail.contractVersion, metadataDigest: detail.metadataDigest };
      } });
    presentation.ready = true; startupStep('ipc_ready'); clearTimeout(startupTimer);
    if (!probe) {
      presentation.requested = true; startupStep('show_requested');
      Object.assign(presentation,delivery.presentOwnedWindow(window,true));
      startupStep('show_verified');process.stdout.write('诊断窗口已请求显示并通过自身可见性检查。\n');return;
    }
    if (scenario === 'idle-close') { window.close(); return; }
    const js = text => window.webContents.executeJavaScript(text);
    const get = () => js('window.ownedProjectRead.state()');
    const action = async (operation, data = {}) => {
      const s = await get();
      const result = await js(`window.ownedProjectRead.action(${JSON.stringify(s.state.documentRef)},${JSON.stringify(operation)},${JSON.stringify(data)})`);
      fs.appendFileSync(path.join(stage, 'trace.jsonl'), JSON.stringify({ operation, ok: result.ok, phase: result.state?.phase, reason: result.state?.reason, io: result.state?.io })+'\n'); // no body/relative file list in diagnostic logs
      return result;
    };
    assert.equal(await js('typeof require'), 'undefined'); assert.equal(await js('typeof process'), 'undefined');
    checks.push('sandbox-no-node');
    assert.equal((await action('confirm', { nativeDecision: true })).ok, false); checks.push('renderer-approval-boolean-denied');
    const foreign = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, webPreferences: {
      session: ses, preload: path.join(ROOT, 'desktop/project-read-owned-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await foreign.loadFile(page);
    const mainRef = (await get()).state.documentRef;
    const rejected = await foreign.webContents.executeJavaScript(`window.ownedProjectRead.action(${JSON.stringify(mainRef)},'select',{})`);
    assert.equal(rejected.ok,false); assert.equal(host.state().started,false); assert.equal(sourceGate.state().admitted,false);
    foreign.destroy(); checks.push('same-url-foreign-frame-cannot-admit-or-spawn');
    assert.equal((await action('select',{rootPath:'D:/not-authorized'})).ok,false);
    assert.equal(host.state().started,false); checks.push('renderer-cannot-select-path-or-mint-admission');
    if (scenario === 'late') {
      const pending = action('select');
      for (let i=0;i<200 && !delayed;i++) await new Promise(r=>setTimeout(r,10));
      assert(delayed); assert.equal(sourceGate.state().pending,true);
      await action('cancel'); assert.equal(host.state().root,null);
      assert.equal(sourceGate.state().cleanup,'pending'); checks.push('pending-picker-is-not-cleanup-success');
      delayed({ canceled:false,filePaths:[path.join(pickerDetail.rootPath,'src/a.js')] });
      await pending; await sourceGate.settled();
      for(let i=0;i<100 && host.state().fileSelectionPending;i++) await new Promise(r=>setTimeout(r,10));
      assert.equal(sourceGate.state().selectedFiles,0); assert.equal(host.state().cleanup,'complete');
      assert.equal(host.inspectForTest().receipt.receipt.parent.sourceImport.io.readBytes,0);
      checks.push('late-picker-acceptance-burned-zero-read-actual-owner-exit');
    } else {
      const selected = await action('select');
      if (['subset','close-ready','confirm-cancel'].includes(scenario)) {
        assert.equal(selected.state.phase,'awaiting_confirmation'); assert.equal(selected.state.io.readBytes,0);
        assert.deepEqual(selected.state.confirmation.files.map(f=>f.relative),['docs/info.md','src/a.js']);
        assert.equal(sourceGate.state().admitted,true); checks.push('actual-main-admission-private-subset-zero-body');
        const ready = await action('confirm');
        if (scenario === 'confirm-cancel') {
          assert.notEqual(ready.state.phase,'ready'); assert.equal(ready.state.root,null);
          assert.equal(ready.state.io.readBytes,0); assert.equal(ready.state.native.exited,true);
          checks.push('native-confirmation-refusal-no-body-no-snapshot');
        } else {
        assert.equal(ready.state.phase,'ready');
        assert.equal(ready.state.io.readBytes,44); assert.equal(ready.state.actionsUsed,8);
        assert.equal(ready.state.originalBudget.modelRequestsReserved,0); assert.equal(ready.state.native.exited,true);
        checks.push('exact-subset-confirmation-budget-audit-worker-exit');
        if (scenario === 'close-ready') { window.close(); return; }
        let listing=await action('list',{dirRef:ready.state.root.rootDirRef,pageSize:32,cursor:null});
        const directory=listing.result.result.entries.find(r=>r.kind==='directory'); assert(directory);
        listing=await action('list',{dirRef:directory.ref,pageSize:32,cursor:null});
        const file=listing.result.result.entries.find(r=>r.kind==='file'); assert(file);
        const read=await action('read',{fileRef:file.ref,offset:0,maxBytes:64}); assert.equal(read.result.ok,true);
        assert.equal(read.result.result.text,'# fixed owned copy\n');
        const found=await action('search',{dirRef:ready.state.root.rootDirRef,query:'fixed',maxMatches:4,cursor:null});
        assert.equal(found.result.ok,true);
        assert.equal((await action('write',{path:'../outside'})).ok,false);
        checks.push('actual-preload-bounded-text-search-write-denied');
        for(let i=0;i<100 && await js('document.getElementById("root").disabled');i++) await new Promise(r=>setTimeout(r,10));
        await js('document.getElementById("root").click()');
        for(let i=0;i<100 && !await js('document.querySelectorAll("#entries li").length');i++) await new Promise(r=>setTimeout(r,10));
        assert.equal(await js('document.querySelectorAll("#entries li").length'),2);
        checks.push('actual-ui-only-selected-directories');
        }
      } else {
        assert.notEqual(selected.state.phase,'ready'); assert.equal(sourceGate.state().selectedFiles,0);
        if(scenario==='cancel') {
          assert.equal(selected.state.io.readBytes,0); assert.equal(selected.state.io.openAttempts,0);
          assert.equal(sourceGate.state().reason,'selection_cancelled');
        } else assert.equal(sourceGate.state().reason,'selection_invalid');
        checks.push('picker-'+scenario+'-zero-metadata-body-and-no-snapshot');
      }
      await action('clear'); await host.close();
      assert.equal(host.state().cleanup,'complete'); assert.equal(host.state().root,null);
      assert.equal(host.inspectForTest().receipt.receipt.parent.sourceImport.io.readBytes,scenario==='subset'?44:0);
      checks.push('clear-original-owner-and-registered-workers-exited');
    }
    assert.equal(shown,0); assert.equal(networkAllowed,0); assert.equal(errors.length,0,errors.join('\n'));
    const report={passed:true,scenario,checks,shownOrFocused:shown,networkAllowed,networkDenied,errors,
      fakeNativePicker:true,fakeNativeDialog:true,realUserAcceptance:false,ordinaryMainLoaded:false,
      sourceSelection:sourceGate.state(),stage:path.relative(ROOT,stage),state:host.state(),evidence:host.inspectForTest()};
    fs.writeFileSync(path.join(stage, 'result.json'), JSON.stringify(report, null, 2)+'\n');
    process.stdout.write(JSON.stringify(report)+'\n'); await shutdown('probe_complete');
  }).catch(async e => {
    fs.writeFileSync(path.join(stage, 'failure.txt'), e.stack || String(e)); process.stderr.write((e.stack || String(e))+'\n');
    await shutdown('diagnostic_failed',true);
  });
}
