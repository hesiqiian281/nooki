'use strict';
// Dedicated entry, never reached by package.main/source-launch/the ordinary QQ app.
const { app, BrowserWindow, ipcMain, dialog, session, powerMonitor } = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { createOwnedCopyReadHostForTest } = require('../desktop/project-read-owned-host');
const { installOwnedCopyReadIPCForTest } = require('../desktop/project-read-owned-ipc');
const ROOT = path.resolve(__dirname, '..'), args = process.argv.slice(2);
const probe = args[1] === '--probe';
if (app.isPackaged || args[0] !== '--owned-copy-read' || args.length !== (probe ? 4 : 3) || args[probe ? 2 : 1] !== '--stage') {
  app.exit(2);
} else {
  const stage = path.resolve(args.at(-1)), base = path.join(ROOT, '.runtime-cache');
  assert.equal(path.dirname(stage), base); assert(/^project-read-t2c-ui-[A-Za-z0-9]+$/.test(path.basename(stage)));
  assert.equal(fs.realpathSync(stage), stage); assert(!fs.lstatSync(stage).isSymbolicLink());
  const profile = path.join(stage, 'profile'); fs.mkdirSync(profile);
  app.setPath('userData', profile); app.setPath('sessionData', profile);
  fs.mkdirSync(path.join(stage, 'crash')); app.setPath('crashDumps', path.join(stage, 'crash')); app.setAppLogsPath(path.join(stage, 'logs'));
  for (const flag of ['disable-background-networking', 'disable-component-update', 'disable-domain-reliability']) app.commandLine.appendSwitch(flag);
  app.commandLine.appendSwitch('disable-features', 'MediaRouter');
  app.on('window-all-closed', () => {});
  const page = path.join(ROOT, 'ui/project-read-owned.html'), pageURL = pathToFileURL(page).href;
  const allowed = new Set(['html', 'css', 'js'].map(ext => pathToFileURL(path.join(ROOT, `ui/project-read-owned.${ext}`)).href));
  let host, window, ipc, closing = false, shown = 0, networkDenied = 0, networkAllowed = 0;
  const errors = [], checks = [];
  async function shutdown() {
    if (closing) return;
    closing = true;
    await ipc?.close(); await host?.close();
    if (window && !window.isDestroyed()) window.destroy();
    app.exit(host && host.state().cleanup !== 'complete' ? 3 : 0);
  }
  app.on('before-quit', e => { if (!closing) { e.preventDefault(); void shutdown(); } });
  const watchdog = setTimeout(() => { void shutdown(); }, probe ? 45000 : 125000);
  app.whenReady().then(async () => {
    const ses = session.fromPartition('owned-project-read-'+path.basename(stage));
    ses.webRequest.onBeforeRequest((detail, callback) => { const allow = allowed.has(detail.url); if (!allow) networkDenied++; if (allow && /^https?:/.test(detail.url)) networkAllowed++; callback({ cancel: !allow }); });
    ses.setPermissionCheckHandler(() => false); ses.setPermissionRequestHandler((_w, _p, cb) => cb(false)); ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler((_r, cb) => cb({})); ses.on('will-download', (e, item) => { e.preventDefault(); item.cancel(); });
    host = createOwnedCopyReadHostForTest({ enabled: true });
    window = new BrowserWindow({ show: false, width: 1050, height: 840, focusable: !probe, skipTaskbar: probe,
      webPreferences: { session: ses, preload: path.join(ROOT, 'desktop/project-read-owned-preload.cjs'),
        contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, devTools: false, spellcheck: false, backgroundThrottling: false } });
    window.setMenu(null); window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const event of ['show', 'focus']) window.on(event, () => { shown++; });
    window.webContents.on('will-navigate', e => e.preventDefault()); window.webContents.on('will-attach-webview', e => e.preventDefault());
    window.webContents.on('console-message', (_e, level, message) => { if (level >= 3) errors.push(message); });
    window.on('close', e => { if (!closing) { e.preventDefault(); void shutdown(); } });
    window.on('hide', () => { if (!probe) void ipc?.revoke('hidden'); });
    powerMonitor.on('lock-screen', () => { void ipc?.revoke('locked'); });
    ipcMain.handle('project-read-owned:state', () => ({ ok: false, code: 'loading' }));
    await window.loadFile(page);
    ipcMain.removeHandler('project-read-owned:state');
    ipc = installOwnedCopyReadIPCForTest({ enabled: true, window, ipcMain, host, pageURL,
      confirmRead: probe ? async detail => ({ accepted: true, contractVersion: detail.contractVersion, metadataDigest: detail.metadataDigest }) : async detail => {
        const result = await dialog.showMessageBox(window, { type: 'question', title: '仅允许本次合作式自有副本只读',
          message: '允许在本地读取本次自动生成的固定测试项目吗？',
          detail: `合作式合同：${detail.contractVersion}；清单摘要：${detail.metadataDigest}\n${detail.files.map(f => `${f.relative} (${f.byteCount} 字节)`).join('\n')}\n不保证并发链接/移动下零物理读；不打开真实用户目录，不执行/修改或回传模型。原期限：${new Date(detail.expiresAtMs).toLocaleTimeString()}；不续期。`,
          buttons: ['取消', '允许本地只读'], defaultId: 0, cancelId: 0, noLink: true });
        return { accepted: result.response === 1, contractVersion: detail.contractVersion, metadataDigest: detail.metadataDigest };
      } });
    if (!probe) { window.show(); return; }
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
    const selected = await action('select'); assert.equal(selected.state.phase, 'awaiting_confirmation'); assert.equal(selected.state.io.readBytes, 0);
    assert.equal(selected.state.confirmation.files.length, 3); assert.equal(selected.state.confirmation.contractVersion, 'cooperative-local-copy-v1');
    checks.push('real-python-node-native-metadata-zero-body');
    const ready = await action('confirm'); assert.equal(ready.state.phase, 'ready'); assert.equal(ready.state.native.exited, true);
    assert.equal(ready.state.originalBudget.modelRequestsReserved, 0);
    assert.equal(ready.state.actionsUsed, 8); assert.equal(ready.state.contractVersion, 'cooperative-local-copy-v1');
    checks.push('private-test-dialog-original-budget-audit-exit');
    let listed = await action('list', { dirRef: ready.state.root.rootDirRef, pageSize: 32, cursor: null });
    const directory = listed.result.result.entries.find(row => row.kind === 'directory'); assert(directory);
    listed = await action('list', { dirRef: directory.ref, pageSize: 32, cursor: null });
    const file = listed.result.result.entries.find(row => row.kind === 'file'); assert(file);
    const read = await action('read', { fileRef: file.ref, offset: 0, maxBytes: 64 }); assert.equal(read.result.ok, true);
    const search = await action('search', { dirRef: ready.state.root.rootDirRef, query: 'fixed', maxMatches: 4, cursor: null }); assert.equal(search.result.ok, true);
    checks.push('actual-preload-directory-chunk-literal-search');
    const write = await action('write', { path: '../outside' }); assert.equal(write.ok, false); checks.push('write-and-caller-path-denied');
    for (let i=0; i<100 && await js('document.getElementById("root").disabled'); i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(await js('document.getElementById("root").disabled'), false);
    await js('document.getElementById("root").click()');
    for (let i=0; i<100 && !await js('document.querySelectorAll("#entries li").length > 0'); i++) await new Promise(r => setTimeout(r, 20));
    assert(await js('document.querySelectorAll("#entries li").length > 0')); checks.push('real-ui-root-button');
    const foreign = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, webPreferences: {
      session: ses, preload: path.join(ROOT, 'desktop/project-read-owned-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await foreign.loadFile(page); assert.equal((await foreign.webContents.executeJavaScript('window.ownedProjectRead.state()')).ok, false); foreign.destroy();
    checks.push('same-url-foreign-window-denied');
    const cleared = await action('clear'); assert.equal(cleared.state.cleanup, 'complete'); assert.equal(cleared.state.root, null);
    assert.equal(host.inspectForTest().receipt.closed.nativeWorkers.every(w => w.exited), true);
    assert.equal(cleared.state.actionsUsed, host.inspectForTest().receipt.receipt.parent.used);
    checks.push('clear-original-owner-and-all-workers-exited');
    assert.equal(shown, 0); assert.equal(networkAllowed, 0); assert.equal(errors.length, 0, errors.join('\n'));
    const report = { passed: true, checks, shownOrFocused: shown, networkAllowed, networkDenied, errors,
      fakeNativeDialog: true, realUserAcceptance: false, ordinaryMainLoaded: false, stage: path.relative(ROOT, stage),
      state: host.state(), evidence: host.inspectForTest() };
    fs.writeFileSync(path.join(stage, 'result.json'), JSON.stringify(report, null, 2)+'\n');
    process.stdout.write(JSON.stringify(report)+'\n'); clearTimeout(watchdog); await shutdown();
  }).catch(async e => {
    fs.writeFileSync(path.join(stage, 'failure.txt'), e.stack || String(e)); process.stderr.write((e.stack || String(e))+'\n');
    clearTimeout(watchdog); await ipc?.close(); await host?.close(); if (window && !window.isDestroyed()) window.destroy(); closing = true; app.exit(1);
  });
}
