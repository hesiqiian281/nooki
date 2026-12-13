'use strict';
// Actual main.js function/IPC bodies, without importing/starting Electron or a
// real backend. These complement scope/renderer tests; not a native UI claim.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const { createComputerBrowserWorkflow } = require('./computer-browser-workflow');
const { createComputerTaskEntry } = require('./computer-task-entry');
const { createComputerTaskTelemetry } = require('./computer-task-telemetry');
const { confirmComputerScope } = require('./computer-confirmation');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const source = fs.readFileSync(require.resolve('./main'), 'utf8');
const appsSource = fs.readFileSync(require.resolve('./computer-task-apps'), 'utf8');
const fragment = sliceBetween(appsSource, 'async function openComputerWebPage(', '\nasync function openLocalComputerText(');
const turn = () => new Promise(resolve => setImmediate(resolve));
const recipient = { configured: true, recipient: 'https://model.invalid', model: 'fixture', revision: 'b'.repeat(64) };
const task = () => ({ request: { resource: 'web-page-observe', url: 'https://www.microsoft.com/', task: '看看可见内容',
  maxSteps: 10, maxDurationSeconds: 120 }, recipient, policyRevision: 'c'.repeat(48),
  expiresAtMs: Date.now() + 120000, current: () => true, verifyTask: async () => true,
  signal: new AbortController().signal, consumeStep: () => true });
function host(workflow = createComputerBrowserWorkflow) {
  const calls = [], published = [];
  const context = { createComputerBrowserWorkflow: workflow, activeComputerWebTask: null, computerNativeDialogDepth: 0,
    computerBrowserIsolation: { status: () => ({ available: true }), preparePage: async () => { calls.push('page'); throw Error('unexpected_page'); } },
    mainWindow: {}, dialog: { showMessageBox: async (_win, options) => { calls.push(options); return { response: 0 }; } },
    computerTaskPreview: { issue: () => ({ active: true }), clear: () => { calls.push('clear'); } },
    nativeImage: { createFromBuffer: () => ({}) }, encodeComputerObservation: () => ({ dataUrl: 'fixture' }),
    requestApi: async (route, options) => { calls.push({ route, options }); return { ok: true }; },
    publishComputerAssistStatus: (status, message) => { published.push({ status, message, progress: { ...context.activeComputerWebTask?.progress } }); },
  };
  context.deps = context; vm.runInNewContext(fragment, context);
  // Compile the real initial busy gate, not a handwritten substitute.
  const gate = source.match(/  busy: (\(\) => Boolean\(computerOwnedDraftHost\.isBusy\(\)[\s\S]*?\)),\r?\n/)[1];
  Object.assign(context, { computerOwnedDraftHost: { isBusy: () => false }, computerSemanticHost: { isBusy: () => false }, activeComputerAssist: null, activeScreenAssistRun: null, screenAnalysisRequestInProgress: false,
    activeComputerTargetCapture: null, computerStartupFocusInProgress: false, uiaActionInProgress: false, uiaScanInProgress: false, screenCaptureInProgress: false });
  vm.runInNewContext('this.actualBusy = ' + gate, context);
  return { context, calls, published };
}

test('B6j actual main web delegation preserves private receipt but sends no telemetry to model payload', async () => {
  const registry = createComputerTaskTelemetry({ kind: 'entry' }), telemetry = registry.begin();
  const original = { ...task(), telemetry };
  const h = host(deps => async value => {
    assert.equal(value.telemetry, telemetry);
    await value.telemetry.measure('webAnalysisMs', () => deps.analyze({ screenshot: 'fake-frame',
      task: 'private-task', observation_only: true, observation_source: 'browser' }, value.signal));
    return { ok: true, text: 'fixture answer' };
  });
  const result = await h.context.openComputerWebPage(original); telemetry.finish(result);
  const row = registry.snapshot().lastRun; assert.equal(row.webAnalysisMsCalls, 1); assert.equal(row.outcomeCode, 1);
  const call = h.calls.find(value => value.route === '/app/api/computer/start'); const body = JSON.parse(call.options.body);
  assert.equal(body.telemetry, undefined); assert.equal(body.tools, undefined); assert.equal(body.expires_at_ms, original.expiresAtMs);
  assert.equal(h.context.activeComputerWebTask, null); assert.doesNotMatch(JSON.stringify(row), /private-task|fake-frame/);
});
test('B5b3f main rejects unavailable browser before native dialog, page creation or model request', async () => {
  const h = host(); h.context.computerBrowserIsolation.status = () => ({ available: false, message: '页面配额已满' });
  const result = await h.context.openComputerWebPage(task());
  assert.equal(result.ok, false); assert.equal(result.code, 'browser_unavailable'); assert.match(result.error, /配额/);
  assert.equal(h.calls.length, 0); assert.equal(h.context.activeComputerWebTask, null);
});
test('B5b3f actual main passes child abort signals to both native dialogs and preserves original progress/payload', async () => {
  let dependencies;
  const h = host(deps => { dependencies = deps; return async value => {
    assert.equal(value.expiresAtMs, original.expiresAtMs);
    await confirmComputerScope(signal => deps.confirmOpen({ ...value, url: value.request.url, signal }),
      { signal: value.signal, expiresAtMs: value.expiresAtMs });
    deps.showPreview({ dataUrl: 'fixture' }, { expiresAtMs: original.expiresAtMs, step: 2 });
    await confirmComputerScope(signal => deps.confirmObservation({ ...value, url: value.request.url, signal,
      width: 960, height: 720, imageDigest: 'd'.repeat(64), previewExpiresAtMs: Date.now() + 15000 }),
      { signal: value.signal, expiresAtMs: Date.now() + 15000 });
    for (let i = 0; i < 3; i++) assert.equal(value.consumeStep(), true);
    await deps.analyze(Object.freeze({ screenshot: 'fixed-single-frame', configuration_revision: recipient.revision,
      observation_source: 'browser', observation_only: true, session_id: 'e'.repeat(48) }), value.signal);
    return { ok: true, text: '模拟本次回答' };
  }; });
  const original = task();
  h.context.dialog.showMessageBox = async (_window, options) => {
    assert.equal(h.context.computerNativeDialogDepth, 1); assert.equal(options.signal.aborted, false);
    h.calls.push(options); return { response: 1 };
  };
  const result = await h.context.openComputerWebPage(original); assert.equal(result.ok, true);
  const boxes = h.calls.filter(value => value.buttons); assert.equal(boxes.length, 2);
  assert.match(boxes[0].title, /本机/); assert.match(boxes[1].title, /截图回传/);
  assert.match(boxes[1].detail, /15 秒/); assert.match(boxes[1].detail, /fixture/);
  assert.equal(boxes[0].signal.aborted, true); assert.equal(boxes[1].signal.aborted, true);
  const upload = h.calls.find(value => value.route === '/app/api/computer/start');
  assert.equal(upload.options.signal, original.signal); const body = JSON.parse(upload.options.body);
  assert.equal(body.screenshot, 'fixed-single-frame'); assert.equal(body.configuration_revision, recipient.revision);
  assert.equal(body.tools, undefined); assert.equal(body.url, undefined);
  assert.ok(upload.options.timeoutMs <= 120000); assert.equal(h.published.at(-1).progress.steps, 3);
  assert.equal(h.published.at(-1).progress.expiresAtMs, original.expiresAtMs);
  assert.equal(h.context.activeComputerWebTask, null); assert.equal(h.context.computerNativeDialogDepth, 0);
  await dependencies.cancelModel('e'.repeat(48));
  assert.equal(JSON.parse(h.calls.at(-1).options.body).session_id, 'e'.repeat(48));
});
test('B5b3f cancellation through real entry/main/workflow stops waiting and late native dialog keeps new tasks blocked', async () => {
  const h = host(); let resolveNative, dialogSignal;
  h.context.dialog.showMessageBox = (_window, options) => {
    dialogSignal = options.signal; return new Promise(done => { resolveNative = done; });
  };
  const entry = createComputerTaskEntry({ enabled: () => true, unavailable: () => false, busy: h.context.actualBusy,
    readPolicy: () => ({ revision: 'c'.repeat(48), recipientRevision: recipient.revision, apps: [] }),
    modelStatus: async () => recipient, publish: () => {}, openWebResource: h.context.openComputerWebPage });
  const intent = { protocolVersion: 2, mode: 'operate', task: '只读查看', resource: 'web-page-observe', url: 'https://www.microsoft.com/' };
  const first = entry.start(intent);
  for (let attempt = 0; !dialogSignal && attempt < 100; attempt++) await turn();
  assert.ok(dialogSignal, 'Actual main task entry must reach its fixture consent');
  entry.cancel(); const outcome = await first;
  assert.equal(outcome.cancelled, true); assert.equal(dialogSignal.aborted, true); assert.equal(entry.isBusy(), false);
  assert.equal(h.context.activeComputerWebTask, null); assert.equal(h.context.actualBusy(), true);
  assert.equal((await entry.start(intent)).code, 'busy'); assert.equal(h.calls.includes('page'), false);
  resolveNative({ response: 1 }); await turn();
  assert.equal(h.context.computerNativeDialogDepth, 0); assert.equal(h.context.actualBusy(), false);
  assert.equal(h.calls.some(value => value.route === '/app/api/computer/start'), false);
});
test('B5b3f actual clear-preview IPC aborts only a live web task, never foreign or ordinary app preview', () => {
  const handlers = new Map(); let clears = 0, cancels = 0;
  const context = { ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, isTrustedMainFrame: event => event.trusted,
    activeComputerWebTask: null, computerV2Entry: { cancel: () => { cancels++; } },
    computerTaskPreview: { clear: () => { clears++; return { active: false }; } } };
  require('./ipc-computer').registerComputerIpc(context.ipcMain, context);
  const clear = handlers.get('computer:clear-preview');
  clear({ trusted: false }); assert.equal(clears + cancels, 0);
  clear({ trusted: true }); assert.equal(clears, 1); assert.equal(cancels, 0);
  context.activeComputerWebTask = { current: () => false }; clear({ trusted: true }); assert.equal(cancels, 0);
  context.activeComputerWebTask = { current: () => true }; clear({ trusted: true }); assert.equal(cancels, 1);
});
test('B5b3f actual settings IPC explains browser readiness without allocating a page or inheriting app permission', async () => {
  const handlers = new Map(); let statusReads = 0, requestCount = 0;
  const context = { ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, isTrustedMainFrame: event => event.trusted,
    computerTaskCapabilities: require('./computer-capabilities').computerTaskCapabilities,
    computerAuthorization: { readAuthorizationPolicy: () => ({ apps: [], revision: 'c'.repeat(48) }), normalizeRecipient: value => value },
    computerAuthorizationPath: () => 'fixture', requestApi: async () => { requestCount++; return { computer_assist: recipient }; },
    preferences: { computerAssistV2Enabled: true }, computerBrowserIsolation: { status: () => { statusReads++; return { available: false, reason: 'profile_limit', message: '页面配额已满' }; } } };
  require('./ipc-computer').registerComputerIpc(context.ipcMain, context);
  const settings = handlers.get('computer:v2-settings'); await settings({ trusted: false });
  assert.equal(statusReads + requestCount, 0);
  const result = await settings({ trusted: true });
  assert.equal(result.ready, false); assert.equal(result.webReady, false); assert.equal(result.webReadiness.reason, 'profile_limit');
  context.computerBrowserIsolation.status = () => ({ available: true, reason: 'ready' });
  assert.equal((await settings({ trusted: true })).webReady, true);
});
