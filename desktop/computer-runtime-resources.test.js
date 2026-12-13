'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const { computerRuntimeResourceSnapshot } = require('./computer-runtime-resources');
const { sliceBetween } = require('../scripts/test-slice.cjs');
test('resource diagnostics contain numeric allowlist only, never tasks paths frames or titles', () => {
  const raw = { watcher: { activeWatchers: 1, pendingChildren: 1, bufferedBytes: 10, title: 'private' },
    overlay: { windows: 1, dataUrl: 'private', task: 'private' }, preview: { frames: 1, retainedDataUrlChars: 32 },
    mainMemory: { rss: 123, heapUsed: 42, filePath: 'private' }, user: 'private' };
  const result = computerRuntimeResourceSnapshot(raw);
  assert.equal(result.watcher.activeWatchers, 1); assert.equal(result.mainMemory.rss, 123);
  assert.doesNotMatch(JSON.stringify(result), /private|title|filePath|dataUrl|"task"/);
  assert.ok(Object.isFrozen(result)); for (const section of Object.values(result)) assert.ok(Object.isFrozen(section));
});
test('missing or malformed measurements remain unavailable rather than being reported as zero', () => {
  for (const value of [-1, NaN, Infinity, 0.5, '10', Number.MAX_SAFE_INTEGER + 1, undefined])
    assert.equal(computerRuntimeResourceSnapshot({ mainMemory: { rss: value } }).mainMemory.rss, null);
  assert.equal(computerRuntimeResourceSnapshot().preview.frames, null);
  assert.equal(computerRuntimeResourceSnapshot({ preview: { frames: 0 } }).preview.frames, 0);
});
test('production resource collector calls readonly counters and process memory only', () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8'), calls = [];
  const chunk = sliceBetween(source, 'function collectComputerResourceDiagnostics()', 'function registerIpc()');
  const context = vm.createContext({ getOverlayWatchDiagnostics: () => { calls.push('watcher'); return { activeWatchers: 0 }; },
    computerTaskTelemetry: { snapshot: () => { calls.push('timing'); return { activeRuns: 0, lastRun: null }; } },
    computerEntryTelemetry: { snapshot: () => { calls.push('entryTiming'); return { activeRuns: 0, lastRun: null }; } },
    computerOverlay: { diagnostics: () => { calls.push('overlay'); return { windows: 0 }; } },
    computerTaskPreview: { diagnostics: () => { calls.push('preview'); return { frames: 0 }; } },
    computerBrowserIsolation: { diagnostics: () => { calls.push('browser'); return { activeViews: 0 }; } },
    getComputerBrowserObservationDiagnostics: () => { calls.push('browserPreview'); return { retainedBytes: 0 }; },
    getWindowsResourceHostDiagnostics: () => { calls.push('resourceHost'); return { activeHosts: 0 }; },
    process: { memoryUsage: () => { calls.push('memory'); return { rss: 123 }; } } });
  vm.runInContext(chunk, context); const result = context.collectComputerResourceDiagnostics();
  assert.deepEqual(calls, ['timing', 'entryTiming', 'watcher', 'overlay', 'preview', 'browser', 'browserPreview', 'resourceHost', 'memory']); assert.equal(result.mainMemory.rss, 123);
  assert.doesNotMatch(chunk, /capture|spawn|invoke|writeFile|dataUrl/);
});

test('production before-quit revokes the owned browser manager before task shutdown', async () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8'), handlers = new Map(), calls = [];
  const start = source.indexOf("  app.on('before-quit', (event) => {");
  const chunk = source.slice(start, source.indexOf("  app.on('window-all-closed'", start));
  const context = vm.createContext({ app: { on: (event, handler) => handlers.set(event, handler) }, quitting: false, devProjectReadEntry: null,
    computerWorkbenchAttention: { dispose: () => calls.push('attention-dispose') },
    napcatPanel: { dispose: () => calls.push('napcat-panel-dispose') },
    napcatStartHost: { dispose: () => calls.push('napcat-observer-dispose') },
    computerSemanticHost: { dispose: () => { calls.push('semantic-dispose'); return Promise.resolve({ ok: true }); } },
    computerOwnedDraftHost: { invalidate: () => calls.push('draft-revoke') },
    computerBrowserIsolation: { dispose: () => { calls.push('dispose'); return Promise.resolve({ ok: false }); } },
    log: text => calls.push(text), approvalPumpRecovery: { cancel() {} }, desktopToolPumpRecovery: { cancel() {} },
    clearBackendRecovery() {}, clearActiveScreenCapture() {}, clearActiveComputerTargetCapture() {}, clearComputerSelectableWindows() {},
    activeComputerAssist: null, computerV2Entry: { isBusy: () => false }, cancelActiveDesktopToolRequest() {},
    destroyComputerInputWorker: () => calls.push('input-worker-dispose'),
    allowQuit: true, backend: null, appLogSink: { flush() {} }, tray: null, globalShortcut: { unregisterAll() {} } });
  vm.runInContext(chunk, context); handlers.get('before-quit')({}); await Promise.resolve();
  assert.equal(context.quitting, true); assert.deepEqual(calls, ['attention-dispose', 'napcat-observer-dispose', 'semantic-dispose', 'draft-revoke', 'dispose', 'input-worker-dispose', 'Readonly browser cleanup incomplete during quit']);
  assert.doesNotMatch(chunk, /capturePage|sendInput|openExternal|kill\(/);
});

test('actual main quit handler waits for developer child before any legacy teardown', () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8'), handlers = new Map();
  const start = source.indexOf("  app.on('before-quit', (event) => {");
  const chunk = source.slice(start, source.indexOf("  app.on('window-all-closed'", start));
  let checks = 0;
  const context = vm.createContext({ app: { on: (event, handler) => handlers.set(event, handler) },
    devProjectReadEntry: { beforeQuit: event => { checks++; event.preventDefault(); return true; } },
    get computerWorkbenchAttention() { throw Error('legacy cleanup ran before developer child settled'); },
  });
  vm.runInContext(chunk, context);
  let prevented = false; handlers.get('before-quit')({ preventDefault() { prevented = true; } });
  assert.equal(checks, 1); assert.equal(prevented, true);
});
