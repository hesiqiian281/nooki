'use strict';
// Explicit isolated source entry. Never imported by ordinary package.main.
if (!process.versions.electron) process.exitCode = 2;
else {
  const { app, BrowserWindow, ipcMain, session, powerMonitor, dialog } = require('electron');
  const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
  const { pathToFileURL } = require('node:url');
  const { prepare, verify } = require('../desktop/project-read-copy-source-admission');
  const { ASSETS, expectedExit } = require('../desktop/project-read-copy-source-contract');
  const { codeDigest, configurationDigest } = require('../desktop/project-read-copy-source-integrity');
  const { createCopySourceHost } = require('../desktop/project-read-copy-source-host');
  const { classifyBodyUIClose } = require('../desktop/project-read-close-evidence');
  const ROOT = path.resolve(__dirname, '..');
  let receipt;
  try { receipt = prepare(process.argv.slice(2), app, process.env); } catch { app.exit(2); }
  if (receipt) {
    const { stage, scenario } = verify(receipt, app), probe = scenario !== 'interactive';
    const configuration = require('../desktop/project-read-copy-source-config').configuration;
    if (!probe && configuration === null) app.exit(2);
    else {
      for (const flag of ['disable-background-networking', 'disable-component-update', 'disable-domain-reliability']) app.commandLine.appendSwitch(flag);
      app.commandLine.appendSwitch('disable-features', 'MediaRouter');
      app.on('window-all-closed', () => {});
      let window, foreign, host, fixture, closing, release, entered;
      let stopped = false, ready = false, disconnected = false, revisionChanged = false, sequence = 0, pendingSample = null;
      let sourceConsents = 0, metadataConsents = 0, bodyConsents = 0, pickerCalls = 0, focusEvents = 0, blockedRequests = 0;
      const sourceReady = new Promise(resolve => { entered = resolve; });
      const checks = [], samples = [], errors = [];
      process.on('disconnect', () => { disconnected = true; stopped = true; pendingSample?.reject(Error('owner_disconnected')); pendingSample = null; if (ready) void finish('owner_disconnected', true); });
      process.on('message', ack => {
        if (ack && Object.keys(ack).length === 1 && ack.event === 'owned-stop') { stopped = true; if (ready) void finish('owner_stopped'); return; }
        if (disconnected) return;
        if (!pendingSample || !ack || Object.keys(ack).length !== 2 || ack.sequence !== pendingSample.sequence || ack.ok !== true) {
          stopped = true; if (ready) void finish('witness_protocol_failed', true); return;
        }
        pendingSample.resolve(); pendingSample = null;
      });
      let sampleTail = Promise.resolve();
      function sample(label) {
        const job = sampleTail.then(async () => {
          const rows = app.getAppMetrics();
          const status = host?.inspect(), extra = status ? [status.source, status.audit].filter(v => v && !v.exited && Number.isSafeInteger(v.pid)).map(v => v.pid) : [];
          samples.push({ label, atMs: Date.now(), processes: rows.map(r => ({ pid: r.pid, type: r.type, memory: r.memory })) });
          if (disconnected) return;
          await new Promise((resolve, reject) => {
            const id = ++sequence, timer = setTimeout(() => reject(Error('witness_timeout')), 4500);
            pendingSample = { sequence: id, resolve: () => { clearTimeout(timer); resolve(); }, reject: e => { clearTimeout(timer); reject(e); } };
            process.stdout.write(JSON.stringify({ event: 'owned-metrics', sequence: id, label, pids: [...new Set([...rows.map(r => r.pid), ...extra])] }) + '\n');
          });
        });
        sampleTail = job.catch(() => {}); return job;
      }
      const watchdog = setTimeout(() => { void finish('copy_source_watchdog', true); }, probe ? 20000 : 130000);
      function finish(termination, failed = false) {
        if (closing) return closing;
        closing = (async () => {
          try { await sample('before-close'); } catch { failed = true; }
          const before = host?.inspect(), cleanup = host?.close();
          if (release) { release(); release = null; }
          await cleanup; await sample('native-resources-closed');
          const after = host?.inspect(), closeVerdict = classifyBodyUIClose(after);
          let fixtureCleanup = null;
          if (fixture && (!after?.source || after.source.exited) && (!after?.audit.started || after.audit.exited)) fixtureCleanup = fixture.close();
          for (const own of [foreign, window]) if (own && !own.isDestroyed()) own.destroy();
          await sample('own-windows-destroyed');
          assert.equal(require.cache[path.join(ROOT, 'desktop/main.js')], undefined);
          assert.equal(require.cache[path.join(ROOT, 'desktop/backend-bridge.js')], undefined);
          if (probe) {
            assert.equal(focusEvents, 0); assert.equal(fixtureCleanup?.removed, true); assert.equal(fixtureCleanup?.sourceUnchanged, true);
            assert.equal(after.handlers, 0); assert.equal(after.listeners, 0); assert.equal(after.sourceAdmission.pendingJobs, 0);
            assert.equal(after.parent.maxActions, 30); assert.equal(after.parent.modelSlots, 0);
            assert.equal(closeVerdict.exitCode, expectedExit(scenario)); checks.push('original-budget-close-classification-owned-source-unchanged-and-removed');
          }
          const actualExit = closeVerdict.exitCode === 3 ? 3 : failed ? 1 : closeVerdict.exitCode;
          const report = { scenario, termination, checks, before, after, closeVerdict, actualExit,
            passed: !failed && actualExit === 0, probeChecksPassed: probe && !failed,
            sourceConsents, metadataConsents, bodyConsents, pickerCalls, focusEvents, blockedRequests, consoleErrorCount: errors.length,
            fixtureCleanup, samples, fakeDialogs: probe, fakePicker: probe, localHostIdentityOnly: true,
            realUserDirectoryRead: probe ? false : null,
            userSourceAccessAttempted: !probe && (pickerCalls > 0 || Boolean(after?.source?.attempted)), realUserAcceptance: false, productionReady: false };
          fs.writeFileSync(path.join(stage, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
          clearTimeout(watchdog); app.exit(actualExit);
        })().catch(() => { fs.writeFileSync(path.join(stage, 'cleanup-failure.json'), JSON.stringify({ code: 'copy_cleanup_unverified' }), { flag: 'wx' }); clearTimeout(watchdog); app.exit(3); });
        return closing;
      }
      app.whenReady().then(async () => {
        verify(receipt, app);
        const digest = codeDigest(), configDigest = configurationDigest();
        const bindingFile = path.join(stage, 'source-launch-binding.json'), bindingStat = fs.lstatSync(bindingFile);
        if (!bindingStat.isFile() || bindingStat.isSymbolicLink() || bindingStat.nlink !== 1 || bindingStat.size > 512) throw Error('copy_launch_binding_invalid');
        const binding = JSON.parse(fs.readFileSync(bindingFile, 'utf8'));
        if (Object.keys(binding).sort().join(',') !== 'codeDigest,configurationDigest,version'
            || binding.version !== 'copy-source-launch-binding-v1' || binding.codeDigest !== digest || binding.configurationDigest !== configDigest) throw Error('copy_launch_binding_changed');
        if (probe) fixture = require('./fixtures/project-read-copy-source-owned.cjs').createOwnedCopy(digest);
        const selected = probe ? fixture.configuration : configuration;
        if (!selected || selected.codeDigest !== digest) throw Error('copy_code_changed');
        const page = path.join(ROOT, 'ui/project-read-copy-source.html'), url = pathToFileURL(page).href;
        const allowed = new Set(ASSETS.map(relative => pathToFileURL(path.join(ROOT, relative)).href));
        const ses = session.fromPartition('copy-source-' + path.basename(stage));
        ses.webRequest.onBeforeRequest((detail, callback) => { const accept = allowed.has(detail.url); if (!accept) blockedRequests++; callback({ cancel: !accept }); });
        ses.setPermissionCheckHandler(() => false); ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
        ses.setDevicePermissionHandler(() => false); ses.setDisplayMediaRequestHandler((_r, cb) => cb({})); ses.on('will-download', event => event.preventDefault());
        window = new BrowserWindow({ show: false, opacity: probe ? 0 : 1, focusable: !probe, skipTaskbar: probe, width: 1000, height: 850,
          webPreferences: { session: ses, preload: path.join(ROOT, 'desktop/project-read-owned-preload.cjs'), sandbox: true, contextIsolation: true,
            nodeIntegration: false, devTools: false, spellcheck: false, backgroundThrottling: false } });
        window.setMenu(null); window.on('focus', () => { focusEvents++; });
        window.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); window.webContents.on('will-attach-webview', event => event.preventDefault());
        window.webContents.on('will-navigate', (event, destination) => { if (destination !== url) event.preventDefault(); });
        window.webContents.on('console-message', (_event, detail) => { if (detail?.level === 'error') errors.push('renderer_error'); });
        window.on('close', event => { if (!closing) { event.preventDefault(); void finish('window_closed'); } });
        await window.loadFile(page);
        const countDialog = detail => {
          if (detail.title === '本次副本来源范围') sourceConsents++;
          else if (detail.message.includes('元数据')) metadataConsents++; else bodyConsents++;
        };
        const nativeDialog = { showMessageBox: (parent, detail) => { countDialog(detail); return dialog.showMessageBox(parent, detail); },
          showOpenDialog: (parent, detail) => { pickerCalls++; return dialog.showOpenDialog(parent, detail); } };
        const testDialog = { showMessageBox: async (_w, detail) => {
          assert.equal(detail.defaultId, 0); assert.equal(detail.cancelId, 0);
          const source = detail.title === '本次副本来源范围';
          if (source) assert.equal(pickerCalls, 0);
          countDialog(detail);
          if (source && scenario === 'late-source-cancel' || !source && !detail.message.includes('元数据') && scenario === 'late-body-cancel') {
            entered(); await new Promise(resolve => { release = resolve; });
          }
          return { response: source && scenario === 'source-denied' || detail.message.includes('元数据') && scenario === 'metadata-denied'
            || !source && !detail.message.includes('元数据') && scenario === 'body-denied' ? 0 : 1, checkboxChecked: false };
        }, showOpenDialog: async () => { pickerCalls++; assert.equal(sourceConsents, 1);
          return { canceled: false, filePaths: [scenario === 'wrong-root' ? ROOT : fixture.root] }; } };
        host = await createCopySourceHost({ enabled: true, isPackaged: app.isPackaged, window, pageURL: url, ipcMain, app, powerMonitor,
          dialog: probe ? testDialog : nativeDialog, configuration: selected, systemRoot: process.env.SystemRoot,
          codeCurrent: () => revisionChanged || configurationDigest() !== configDigest ? '0'.repeat(64) : codeDigest() });
        ready = true;
        if (stopped) { await finish('owner_stopped'); return; }
        if (probe) window.showInactive(); else window.show();
        await sample('host-ready');
        if (!probe) return;
        assert.equal(window.isFocusable(), false);
        const js = code => window.webContents.executeJavaScript(code), documentRef = host.state().documentRef;
        const action = (operation, args = {}) => js(`window.ownedProjectRead.action(${JSON.stringify(documentRef)},${JSON.stringify(operation)},${JSON.stringify(args)})`);
        async function until(predicate) { const end = Date.now() + 5000; while (!await predicate()) { if (Date.now() > end) throw Error('copy_probe_timeout'); await new Promise(r => setTimeout(r, 15)); } }
        assert.equal(await js('typeof require'), 'undefined'); assert.equal(await js('typeof process'), 'undefined');
        assert(await js('document.body.textContent.includes("先确认来源范围")')); checks.push('accurate-copy-page-sandboxed');
        foreign = new BrowserWindow({ show: false, focusable: false, webPreferences: { session: ses, preload: path.join(ROOT, 'desktop/project-read-owned-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
        await foreign.loadFile(page); assert.equal((await foreign.webContents.executeJavaScript('window.ownedProjectRead.state()')).ok, false); foreign.destroy(); checks.push('foreign-main-frame-denied');
        assert.equal(host.state().parent.expiresAtMs, null); assert.equal(host.state().audit.started, false);
        if (scenario === 'close-idle') { checks.push('idle-no-parent-or-audit'); await finish('probe_complete'); return; }
        if (['late-source-cancel', 'late-body-cancel'].includes(scenario)) {
          if (scenario === 'late-body-cancel') assert.equal((await action('begin')).ok, true);
          const pending = action(scenario === 'late-source-cancel' ? 'begin' : 'confirm'); await sourceReady;
          const expiry = host.state().parent.expiresAtMs, stopped = action('cancel'); await until(() => host.state().parent.reason === 'cancelled');
          assert.equal(host.state().parent.cleanup, 'pending'); release(); release = null;
          assert.equal((await pending).ok, false); await stopped;
          assert.equal(host.state().parent.expiresAtMs, expiry); assert.equal(host.state().parent.io.readBytes, 0);
          if (scenario === 'late-source-cancel') assert.equal(pickerCalls, 0);
          checks.push('late-consent-never-renews-or-reads'); await finish('probe_complete'); return;
        }
        const begin = await action('begin'); await sample('metadata-stage');
        if (['source-denied', 'wrong-root', 'metadata-denied'].includes(scenario)) {
          assert.equal(begin.ok, false); assert.equal(host.state().parent.io.readBytes, 0);
          if (scenario === 'source-denied') { assert.equal(pickerCalls, 0); assert.equal(host.state().source, null); }
          checks.push('denied-stage-zero-body');
        } else {
          assert.equal(begin.ok, true); assert.equal(host.state().parent.io.readBytes, 0); assert.equal(sourceConsents, 1); assert.equal(metadataConsents, 1);
          if (scenario === 'renderer-crash') { window.webContents.forcefullyCrashRenderer(); await until(() => host.state().parent.reason === 'owner_gone'); checks.push('actual-renderer-crash-revokes-parent'); }
          else if (scenario === 'revision-change') { revisionChanged = true; assert.equal((await action('confirm')).ok, false); assert.equal(bodyConsents, 0); checks.push('code-revision-change-retires-original-parent'); }
          else if (scenario === 'audit-failure') { const pid = host.inspect().audit.pid; assert(Number.isSafeInteger(pid)); await sample('owned-audit-before-death'); process.kill(pid); await until(() => host.inspect().audit.exited); await action('confirm'); checks.push('actual-owned-audit-death-keeps-unknown'); }
          else {
            const confirmed = await action('confirm');
            if (scenario === 'body-denied') { assert.equal(confirmed.ok, false); assert.equal(host.state().parent.io.readBytes, 0); checks.push('body-denied-zero-bytes'); }
            else {
              assert.equal(confirmed.ok, true); assert.equal(bodyConsents, 1); const root = host.state().view.rootDirRef;
              const listing = await action('list', { dirRef: root, pageSize: 8, cursor: null });
              assert.deepEqual(listing.result.result.entries.map(row => row.name), ['README.md', 'notes.txt']);
              const read = await action('read', { fileRef: listing.result.result.entries[0].ref, offset: 0, maxBytes: 4096 }); assert.equal(read.result.result.text, fixture.text);
              const search = await action('search', { dirRef: root, query: 'R3_ENTRY_MARKER', maxMatches: 8, cursor: null }); assert.equal(search.result.result.matches.length, 2);
              await until(async () => !await js('document.getElementById("root").disabled')); await js('document.getElementById("root").click()');
              await until(async () => await js('document.querySelectorAll("#entries button").length===2')); await js('document.querySelector("#entries button").click()');
              await until(async () => await js('document.getElementById("text").textContent.includes("鲸鱼娘")'));
              assert.equal(await js('document.querySelector("#text img")===null && window.injected===undefined'), true);
              await js('document.getElementById("clear").click()'); await until(() => host.state().phase === 'stopped'); assert.equal(await js('document.getElementById("text").textContent'), '');
              checks.push('actual-ntfs-body-two-exact-files-literal-dom-search-and-clear');
            }
          }
        }
        if (scenario !== 'renderer-crash') assert.equal(errors.length, 0);
        await sample('scenario-ended'); await finish('probe_complete');
      }).catch(async error => {
        const code = /^[a-z_]{1,80}$/.test(error.code || '') ? error.code : /^[a-z_]{1,80}$/.test(error.message || '') ? error.message : 'probe_assertion_failed';
        const sourceLine = String(error.stack || '').match(/project-read-copy-source-electron\.cjs:(\d+)/)?.[1] || null;
        fs.writeFileSync(path.join(stage, 'failure.json'), JSON.stringify({ code, sourceLine, host: host?.inspect() }), { flag: 'wx' });
        await finish('startup_or_probe_failed', true);
      });
    }
  }
}
