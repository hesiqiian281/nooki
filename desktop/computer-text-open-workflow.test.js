'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { createComputerTextOpenWorkflow } = require('./computer-text-open-workflow');
const { createComputerTaskTelemetry } = require('./computer-task-telemetry');
const { openAuthorizedTextResource } = require('./windows-resource-host');
const { sliceBetween } = require('../scripts/test-slice.cjs');
// 电脑任务启动 / 应用族五段已整段搬进 desktop/computer-task-apps.js，切片锚点和 deps 视图都换成模块源码。
const appsSource = fs.readFileSync(require.resolve('./computer-task-apps'), 'utf8');
const marker = 'WhaleResource-' + 'a'.repeat(48);
const filePath = 'D:\\fixtures\\说明.txt';
const application = { id: 'app_fixture', name: 'Notepad++', imagePath: 'D:\\fixtures\\notepad++.exe', imageSha256: 'b'.repeat(64) };
const identity = { ...application, processId: 52, processStarted: '134000000000000000' };
const clone = row => JSON.parse(JSON.stringify(row));
function host() {
  const calls = [], controller = new AbortController(), start = Date.now(); let time = start, current = true, pins = true, steps = 0;
  const resource = { kind: 'file', path: filePath, bytes: 12, sha256: 'c'.repeat(64), identity: 'fixed-file-id' };
  const root = { handle: '521', processId: 52, className: 'Notepad++', runtimeId: [42, 521],
    title: filePath + ' - Notepad++ - ' + marker, dpi: 144, visible: true, foreground: true, enabled: true,
    windowRect: { x: -900, y: 0, width: 700, height: 500 }, clientRect: { x: -900, y: 30, width: 700, height: 470 } };
  const snapshot = { ok: true, root, target: root, ownerChain: [], labels: [], password: false, truncated: false };
  const result = { ok: true, launched: true, processId: 52, processStarted: identity.processStarted, titleMarker: marker,
    live: () => pins, release: () => { pins = false; calls.push('release'); } };
  const deps = {
    now: () => time, sleep: async ms => { time += ms; calls.push('wait'); },
    chooseText: async () => { calls.push('choose'); return filePath; },
    inspectText: async () => { calls.push('inspect'); return clone(resource); },
    confirmText: async value => { calls.push('confirm'); assert.equal(value.resource.path, filePath); assert.equal(value.application, application); return true; },
    openResource: (args, options) => openAuthorizedTextResource(args, { ...options, now: () => time,
      runHost: async (mode, payload, opts) => {
        calls.push('host'); assert.equal(mode, 'open'); assert.equal(payload.holdUntilMs, args.expiresAtMs);
        assert.equal(payload.filePath, filePath); assert.equal(payload.imagePath, application.imagePath);
        if (!await opts.beforeIssue()) return { ok: false, uncertain: false, code: 'denied' };
        calls.push('go'); return result;
      } }),
    listWindows: async () => { calls.push('list'); return [{ id: 'window:521:0', processId: 52, name: root.title }]; },
    identity: async () => { calls.push('identity'); return clone(identity); },
    readLease: async (_window, _identity, _signal, foreground) => { calls.push(foreground ? 'foreground-lease' : 'initial-lease'); return clone(snapshot); },
    activate: async () => { calls.push('activate'); return { ok: true }; },
    publish: () => {},
  };
  const args = { application, request: { resource: 'text-file', task: '只本地打开', maxSteps: 2, maxDurationSeconds: 60 },
    recipient: { revision: 'd'.repeat(64) }, policyRevision: 'e'.repeat(48), expiresAtMs: start + 60000,
    signal: controller.signal, current: () => current,
    verifyTask: async target => { calls.push('verify'); return current && target.imagePath === application.imagePath && target.imageSha256 === application.imageSha256; },
    consumeStep: () => { if (!current || steps >= args.request.maxSteps) return false; steps++; return true; } };
  return { deps, args, calls, result, root, snapshot, resource, controller, steps: () => steps,
    tick: value => { time = start + value - 1000; }, invalidate: () => { current = false; }, unpin: () => { pins = false; },
    run: () => createComputerTextOpenWorkflow(deps)(args) };
}
function observerHost() {
  const h = host();
  Object.assign(h.args.request, { resource: 'text-file-observe', task: '解释当前可见文本', maxSteps: 10 });
  h.deps.confirmObservation = async value => {
    h.calls.push('observe-confirm'); assert.equal(value.resource.path, filePath);
    assert.equal(value.expiresAtMs, h.args.expiresAtMs); assert.equal(value.recipient, h.args.recipient); return true;
  };
  h.deps.inspectDocumentText = async () => ({ textSha256: 'c'.repeat(64), utf8Bytes: 12, utf16Length: 12 });
  h.deps.readDocument = async () => {
    h.calls.push('document-read'); return { ok: true, editorHandle: '522', editorRuntimeId: [42, 522],
      documentId: '123', textSha256: 'c'.repeat(64), utf8Bytes: 12, utf16Length: 12,
      readOnly: true, modified: false, codePage: 65001 };
  };
  h.args.continueObservation = async value => {
    h.calls.push('continue'); h.scope = value.documentScope;
    assert.equal(h.result.live(), true); assert.equal(h.scope.live(), true);
    assert.equal(h.steps(), 3); assert.equal(await h.scope.check(), true);
    assert.equal(h.scope.permitsTool('computer_screenshot'), true); assert.equal(h.scope.permitsTool('computer_scroll'), false);
    return { ok: true, text: '仅解释可见区域' };
  };
  return h;
}

test('B6j local text phases measure actual picker consent host identity activation and release, without adding observation', async () => {
  const h = host(), registry = createComputerTaskTelemetry({ kind: 'entry' }); h.args.telemetry = registry.begin();
  const result = await h.run(); h.args.telemetry.finish(result); const row = registry.snapshot().lastRun;
  assert.equal(result.localOnly, true); assert.equal(row.outcomeCode, 1); assert.equal(row.pendingStages, 0);
  for (const stage of ['resourcePickerMs', 'resourceInspectionMs', 'resourceConsentMs', 'resourceOpenMs', 'resourceIdentityMs', 'activationMs', 'resourceCleanupMs'])
    assert.ok(row[`${stage}Calls`] >= 1, stage);
  assert.equal(row.observationConsentMs, null); assert.equal(row.resourceContinuationMs, null);
  assert.equal(h.calls.includes('release'), true); assert.equal(h.calls.includes('document-read'), false);
  assert.doesNotMatch(JSON.stringify(row), /fixtures|说明|WhaleResource|imagePath|snapshotToken/);
});

test('B6j observed text retains distinct observation consent, document proof and continuation under original steps', async () => {
  const h = observerHost(), registry = createComputerTaskTelemetry({ kind: 'entry' }); h.args.telemetry = registry.begin();
  const result = await h.run(); h.args.telemetry.finish(result); const row = registry.snapshot().lastRun;
  assert.equal(result.ok, true); assert.equal(row.observationConsentMsCalls, 1); assert.equal(row.resourceContinuationMsCalls, 1);
  assert.ok(row.documentScopeMsCalls >= 1); assert.equal(row.activationMsCalls, 2); assert.equal(h.steps(), 3);
  assert.equal(row.webAnalysisMs, null); assert.equal(row.pendingStages, 0); assert.equal(h.result.live(), false);
});

test('B6j text cancel before and after potential opening preserves uncertainty and late pin release, without changing final telemetry', async () => {
  for (const phase of ['chooseText', 'openResource']) {
    const h = host(), registry = createComputerTaskTelemetry({ kind: 'entry' }); h.args.telemetry = registry.begin();
    let resolve, entered; const started = new Promise(done => { entered = done; });
    h.deps[phase] = () => { entered(); return new Promise(done => { resolve = done; }); };
    const running = h.run(); await started; h.controller.abort(); const result = await running;
    h.args.telemetry.finish(result); const before = registry.snapshot();
    assert.equal(before.lastRun.outcomeCode, phase === 'chooseText' ? 3 : 4);
    assert.equal(before.lastRun.pendingStages, 0); assert.equal(h.calls.includes('continue'), false);
    resolve(phase === 'chooseText' ? filePath : h.result); await new Promise(done => setImmediate(done));
    assert.deepEqual(registry.snapshot(), before);
    assert.equal(h.calls.includes('activate'), false);
    if (phase === 'openResource') assert.equal(h.result.live(), false);
  }
});

test('B5b4 cancelling hung picker, inspection, task verification or local consent stops before any GO', async () => {
  for (const phase of ['chooseText', 'inspectText', 'verifyTask', 'confirmText']) {
    const h = host(); let finish, value, entered = false;
    const hang = supplied => { value = supplied; entered = true; return new Promise(resolve => { finish = resolve; }); };
    if (phase === 'verifyTask') h.args.verifyTask = hang; else h.deps[phase] = hang;
    const pending = h.run(); while (!entered) await new Promise(resolve => setImmediate(resolve));
    h.controller.abort(); const outcome = await pending;
    assert.equal(outcome.cancelled, true, phase); assert.equal(outcome.uncertain, false, phase);
    assert.equal(h.calls.includes('go'), false, phase); assert.equal(h.steps(), 0, phase);
    if (phase === 'confirmText') assert.equal(value.signal.aborted, true);
    finish(phase === 'chooseText' ? filePath : phase === 'inspectText' ? h.resource : true);
    await new Promise(resolve => setImmediate(resolve)); assert.equal(h.calls.includes('go'), false, phase);
  }
});

test('B5b4 file confirmation expires at candidate lifetime without extending original 120-second task', async () => {
  const h = host(), timers = new Set(); let value, finish;
  h.args.expiresAtMs += 60000; h.args.request.maxDurationSeconds = 120;
  h.deps.confirmationClock = { setTimer(fn) { const row = { fn }; timers.add(row); return row; }, clearTimer: row => timers.delete(row) };
  h.deps.confirmText = supplied => { value = supplied; return new Promise(resolve => { finish = resolve; }); };
  const pending = h.run(); while (!value) await new Promise(resolve => setImmediate(resolve));
  assert.equal(value.expiresAtMs, h.args.expiresAtMs - 60000); assert.equal(value.signal.aborted, false);
  h.tick(61000); for (const row of timers) row.fn();
  const result = await pending; assert.equal(result.code, 'confirmation_expired'); assert.equal(result.uncertain, false);
  assert.equal(h.controller.signal.aborted, false); assert.equal(value.signal.aborted, true); assert.equal(timers.size, 0);
  finish(true); await new Promise(resolve => setImmediate(resolve)); assert.equal(h.calls.includes('go'), false);
});

test('B5b4 original deadline ends unresponsive picker; late selection never inspects or opens', async () => {
  const h = host(), timers = new Set(); let finish;
  h.deps.lifecycleClock = { setTimer(fn) { const row = { fn }; timers.add(row); return row; }, clearTimer: row => timers.delete(row) };
  h.deps.chooseText = () => new Promise(resolve => { finish = resolve; });
  const pending = h.run(); while (!finish) await new Promise(resolve => setImmediate(resolve));
  h.tick(61000); for (const row of timers) row.fn(); const result = await pending;
  assert.equal(result.code, 'resource_expired'); assert.equal(result.uncertain, false); assert.equal(timers.size, 0);
  finish(filePath); await new Promise(resolve => setImmediate(resolve)); assert.equal(h.calls.includes('inspect'), false);
  assert.equal(h.calls.includes('go'), false);
});

test('B5b4 canceled in-flight open stays uncertain and releases late pins without activation, retry or window close', async () => {
  const h = host(); let finish, signal;
  h.deps.openResource = args => { signal = args.signal; return new Promise(resolve => { finish = resolve; }); };
  const pending = h.run(); while (!finish) await new Promise(resolve => setImmediate(resolve));
  h.controller.abort(); const result = await pending;
  assert.equal(result.uncertain, true); assert.equal(signal.aborted, true); assert.equal(h.calls.includes('activate'), false);
  finish(h.result); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.result.live(), false); assert.equal(h.calls.filter(row => row === 'release').length, 1);
  assert.equal(h.calls.includes('go'), false); assert.equal(h.calls.includes('list'), false);
});

test('B5b4 hung post-open metadata, activation, screenshot consent or model continuation releases pins promptly', async () => {
  for (const phase of ['listWindows', 'identity', 'readLease', 'activate', 'confirmObservation', 'continueObservation']) {
    const h = observerHost(); let finish, value, entered = false;
    const hang = supplied => { value = supplied; entered = true; return new Promise(resolve => { finish = resolve; }); };
    if (phase === 'continueObservation') h.args.continueObservation = hang; else h.deps[phase] = hang;
    const pending = h.run(); while (!entered) await new Promise(resolve => setImmediate(resolve));
    h.controller.abort(); const result = await pending;
    assert.equal(result.uncertain, true, phase); assert.equal(h.result.live(), false, phase);
    assert.equal(h.calls.filter(row => row === 'go').length, 1, phase); assert.equal(h.calls.at(-1), 'release', phase);
    if (phase === 'confirmObservation') { assert.equal(value.signal.aborted, true); assert.equal(h.calls.includes('document-read'), false); }
    if (phase === 'continueObservation') assert.equal(value.documentScope.live(), false);
    const before = h.calls.length; finish(true); await new Promise(resolve => setImmediate(resolve)); assert.equal(h.calls.length, before, phase);
  }
});

test('B5b4 cancellation during native document read invalidates late scope without continuing model', async () => {
  const h = observerHost(); let finish;
  h.deps.readDocument = () => new Promise(resolve => { finish = resolve; });
  const pending = h.run(); while (!finish) await new Promise(resolve => setImmediate(resolve));
  h.controller.abort(); assert.equal((await pending).uncertain, true); assert.equal(h.result.live(), false);
  finish({ ok: true }); await new Promise(resolve => setImmediate(resolve)); assert.equal(h.calls.includes('continue'), false);
});

test('B5b4 actual main/native gate discards late chooser or consent and blocks new tasks until dialog settles', async () => {
  const { createComputerTaskEntry } = require('./computer-task-entry');
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const code = sliceBetween(appsSource, 'async function openLocalComputerText(', '\nasync function startAuthorizedComputerTask(');
  const busyGate = source.match(/  busy: (\(\) => Boolean\(computerOwnedDraftHost\.isBusy\(\)[\s\S]*?\)),\r?\n/)[1];
  for (const phase of ['picker', 'local-confirm', 'observe-confirm']) {
    const h = phase === 'observe-confirm' ? observerHost() : host(); let finish, childSignal;
    const defer = signal => { childSignal = signal; return new Promise(resolve => { finish = resolve; }); };
    const context = vm.createContext({ computerOwnedDraftHost: { isBusy: () => false }, path, __dirname, app: { isPackaged: false }, helperPath: name => path.join(__dirname, name), mainWindow: {}, preferences: {},
      computerNativeDialogDepth: 0, computerStartupFocusInProgress: false, parseWindowSourceHandle: () => '521', findBlockedWindowSource: () => null,
      activeComputerAssist: null, activeScreenAssistRun: null, activeComputerWebTask: null, screenAnalysisRequestInProgress: false,
      activeComputerTargetCapture: null, uiaActionInProgress: false, uiaScanInProgress: false, screenCaptureInProgress: false,
      dialog: { showOpenDialog: async () => phase === 'picker' ? defer() : { canceled: false, filePaths: [filePath] },
        showMessageBox: async (_window, options) => {
          const held = phase === 'local-confirm' ? /本地文本打开/.test(options.title) : phase === 'observe-confirm' && /截图回传/.test(options.title);
          if (held) { assert.equal(options.signal.aborted, false); return defer(options.signal); }
          return { response: 1 };
        } },
      createComputerTextOpenWorkflow: nativeDeps => createComputerTextOpenWorkflow({ ...h.deps, ...nativeDeps }),
      computerAppHost: (mode, _payload, signal) => mode === 'list' ? h.deps.listWindows(signal).then(windows => ({ ok: true, windows })) : h.deps.activate(),
      readWindowAppIdentity: h.deps.identity, readWindowLease: h.deps.readLease, readWindowsDocument: h.deps.readDocument,
      publishComputerAssistStatus: () => {} });
    context.deps = context; vm.runInContext(code + '\nthis.actualBusy = ' + busyGate, context);
    const recipient = { configured: true, recipient: 'https://model.invalid', model: 'fixture', revision: 'd'.repeat(64) };
    // Real entry cancellation is also exercised, but select/open continuation is
    // delegated to our real workflow with fixture metadata and no Windows GO.
    const entry = createComputerTaskEntry({ enabled: () => true, unavailable: () => false, busy: context.actualBusy,
      modelStatus: async () => recipient, readPolicy: () => ({ revision: 'e'.repeat(48), recipientRevision: recipient.revision, apps: [{ ...application, aliases: ['Notepad++'] }] }),
      publish: () => {}, openTextResource: value => context.openLocalComputerText({ ...value,
        ...(phase === 'observe-confirm' ? { continueObservation: h.args.continueObservation } : {}) }) });
    const raw = { protocolVersion: 2, mode: 'operate', task: '本地资源取消夹具', resource: h.args.request.resource };
    const pending = entry.start(raw);
    for (let attempt = 0; !finish && attempt < 100; attempt++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof finish, 'function', 'Native fixture must enter its bounded preparation stage');
    entry.cancel(); const result = await pending;
    assert.equal(result.ok, false, phase); assert.equal(result.uncertain, phase === 'observe-confirm', phase);
    assert.equal(entry.isBusy(), false); assert.equal(context.actualBusy(), true);
    assert.equal((await entry.start(raw)).code, 'busy');
    if (phase !== 'picker') assert.equal(childSignal.aborted, true);
    const after = h.calls.length;
    finish(phase === 'picker' ? { canceled: false, filePaths: [filePath] } : { response: 1 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(context.computerNativeDialogDepth, 0); assert.equal(context.actualBusy(), false); assert.equal(h.calls.length, after);
    if (phase === 'observe-confirm') assert.equal(h.result.live(), false);
    else assert.equal(h.calls.includes('go'), false);
    assert.equal(h.calls.includes('continue'), false);
  }
});

test('B5b2e separate screenshot consent precedes native document reads and preserves pins through continuation', async () => {
  const h = observerHost(), result = await h.run();
  assert.equal(result.ok, true); assert.equal(result.modelContinue, true); assert.equal(result.localOnly, undefined);
  assert.equal(h.calls.filter(x => x === 'activate').length, 2); assert.equal(h.calls.filter(x => x === 'go').length, 1);
  assert.ok(h.calls.indexOf('observe-confirm') < h.calls.indexOf('document-read'));
  assert.equal(h.scope.live(), false); assert.equal(h.result.live(), false); assert.equal(h.calls.at(-1), 'release');
  assert.doesNotMatch(JSON.stringify(result), /D:|WhaleResource|scope|grant|documentId/);
});

test('B5b2e refused, truthy or stale screenshot consent never reads the editor or continues the model', async () => {
  for (const mode of ['deny', 'truthy', 'cancel', 'expired', 'policy', 'pins']) {
    const h = observerHost();
    h.deps.confirmObservation = async () => {
      if (mode === 'cancel') h.controller.abort();
      if (mode === 'expired') h.tick(61000);
      if (mode === 'policy') h.invalidate();
      if (mode === 'pins') h.unpin();
      return mode === 'deny' ? false : mode === 'truthy' ? { approved: true } : true;
    };
    assert.equal((await h.run()).ok, false, mode); assert.equal(h.calls.includes('document-read'), false, mode);
    assert.equal(h.calls.includes('continue'), false, mode); assert.equal(h.calls.at(-1), 'release');
  }
});

test('B5b2e insufficient budget or unavailable readonly infrastructure refuses even local launch', async () => {
  for (const mode of ['three-steps', 'consent', 'reader', 'continuation']) {
    const h = observerHost();
    if (mode === 'three-steps') h.args.request.maxSteps = 3;
    if (mode === 'consent') delete h.deps.confirmObservation;
    if (mode === 'reader') delete h.deps.readDocument;
    if (mode === 'continuation') delete h.args.continueObservation;
    assert.equal((await h.run()).ok, false, mode); assert.equal(h.calls.includes('go'), false, mode);
  }
});

test('B5b2e post-consent identity/foreground/geometry/document/readonly changes stop without continuation or relaunch', async () => {
  for (const mode of ['identity', 'focus', 'geometry', 'hash', 'writable', 'document-timeout']) {
    const h = observerHost(), original = h.deps.confirmObservation;
    h.deps.confirmObservation = async value => {
      await original(value);
      if (mode === 'focus') h.root.foreground = false;
      if (mode === 'geometry') h.root.clientRect.x++;
      return true;
    };
    // Dependencies captured at workflow creation are tested through mutable evidence, not a replacement adapter.
    if (mode === 'identity') h.deps.identity = async () => ({ ...identity, processStarted: h.calls.includes('observe-confirm') ? '134000000000000001' : identity.processStarted });
    if (mode === 'hash' || mode === 'writable' || mode === 'document-timeout') {
      const read = h.deps.readDocument;
      h.deps.readDocument = async () => {
        if (mode === 'document-timeout') throw new Error('timeout');
        return { ...await read(), ...(mode === 'hash' ? { textSha256: 'f'.repeat(64) } : { readOnly: false }) };
      };
    }
    assert.equal((await h.run()).ok, false, mode); assert.equal(h.calls.includes('continue'), false, mode);
    assert.equal(h.calls.filter(x => x === 'go').length, 1, mode); assert.equal(h.result.live(), false);
  }
});

test('B5b2e cancellation while model pending invalidates scope and keeps pins until workflow settles', async () => {
  const h = observerHost(); let finish, started;
  const pending = new Promise(resolve => { finish = resolve; }), entered = new Promise(resolve => { started = resolve; });
  h.args.continueObservation = async ({ documentScope }) => { h.scope = documentScope; started(); await pending; return { ok: false, cancelled: true }; };
  const running = h.run(); await entered; h.controller.abort();
  assert.equal(h.scope.live(), false); assert.equal(h.result.live(), true); finish(); await running;
  assert.equal(h.result.live(), false); assert.equal(h.scope.live(), false);
});

test('B5b2e post-launch thrown continuation is uncertain, releases scope and never retries', async () => {
  const h = observerHost();
  h.args.continueObservation = async ({ documentScope }) => { h.scope = documentScope; throw new Error('private-model-error'); };
  const result = await h.run(); assert.equal(result.ok, false); assert.equal(result.uncertain, true);
  assert.equal(h.scope.live(), false); assert.equal(h.result.live(), false);
  assert.equal(h.calls.filter(x => x === 'go').length, 1); assert.doesNotMatch(JSON.stringify(result), /private-model-error/);
});

test('B5b2e actual main second consent is default-cancel and names exact scope/recipient, packaged getter stays independent', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const code = sliceBetween(appsSource, 'async function openLocalComputerText(', '\nasync function startAuthorizedComputerTask(');
  const calls = [], readerCalls = [];
  const context = vm.createContext({ path, process: { resourcesPath: 'D:\\fixtures\\resources' }, app: { isPackaged: true }, helperPath: name => path.join('D:\\fixtures\\resources', 'desktop', name), mainWindow: {},
    computerNativeDialogDepth: 0, publishComputerAssistStatus() {},
    readWindowsDocument: async (...args) => { readerCalls.push(args); return { ok: true }; },
    dialog: { showMessageBox: async (_owner, options) => { calls.push(options); return { response: 0 }; } },
    createComputerTextOpenWorkflow: deps => async task => {
      assert.equal(await deps.confirmObservation({ selected: { identity, snapshot: { root: { title: filePath } } },
        resource: { path: filePath, bytes: 12, sha256: 'c'.repeat(64) }, request: { task: '解释', maxSteps: 10, maxDurationSeconds: 60 },
        recipient: { recipient: 'https://model.example', model: 'fixture' }, expiresAtMs: Date.now() + 60000, signal: task.signal }), false);
      assert.equal(readerCalls.length, 0); await deps.readDocument({ root: { handle: '521' }, signal: task.signal }); return { ok: true };
    } });
  context.deps = context; vm.runInContext(code, context); const parent = new AbortController(); await context.openLocalComputerText({ signal: parent.signal });
  assert.equal(calls[0].signal, parent.signal);
  assert.equal(context.computerNativeDialogDepth, 0); assert.equal(calls[0].defaultId, 0); assert.equal(calls[0].cancelId, 0);
  assert.match(calls[0].detail, /https:\/\/model\.example/); assert.match(calls[0].detail, /fixture/);
  assert.ok(calls[0].detail.includes(filePath)); assert.match(calls[0].detail, /不是上传文件全文/);
  assert.match(calls[0].detail, /不允许滚动/); assert.match(calls[0].detail, /不重置/);
  assert.equal(readerCalls[0][1].scriptPath, path.join('D:\\fixtures\\resources', 'desktop', 'windows-document-read.ps1'));
});

test('B5b2c real authorizer/adapter orchestration verifies new process and metadata, hands off without model/screenshot/grant', async () => {
  const h = host(), result = await h.run();
  assert.equal(result.ok, true); assert.equal(result.localOnly, true); assert.equal(result.modelContinue, false);
  assert.equal(h.steps(), 2); assert.equal(h.calls.filter(x => x === 'go').length, 1);
  assert.equal(h.calls.filter(x => x === 'foreground-lease').length, 2); assert.equal(h.calls.at(-1), 'release');
  assert.doesNotMatch(JSON.stringify(result), /D:|521|134000|WhaleResource|resourceRef|appRef|snapshotToken|grant/);
});
test('B5b2c native chooser/confirmation cannot be truthy, cancelled, late, or replaced by renderer paths', async () => {
  for (const mode of ['no-file', 'bad-file', 'long-path', 'binary', 'deny', 'truthy', 'cancel', 'expired', 'revision']) {
    const h = host();
    if (mode === 'no-file') h.deps.chooseText = async () => null;
    if (mode === 'bad-file') h.deps.chooseText = async () => 'D:\\fixtures\\note.ps1';
    if (mode === 'long-path') h.deps.chooseText = async () => 'D:\\' + 'a'.repeat(180) + '.txt';
    if (mode === 'binary') h.deps.inspectText = async () => null;
    h.deps.confirmText = async () => {
      if (mode === 'cancel') h.controller.abort();
      if (mode === 'expired') h.tick(61000);
      if (mode === 'revision') h.invalidate();
      return mode === 'deny' ? false : mode === 'truthy' ? { approved: true } : true;
    };
    assert.equal((await h.run()).ok, false, mode); assert.equal(h.calls.includes('host'), false, mode); assert.equal(h.steps(), 0);
  }
});
test('B5b2c file changes at confirmation burn one-use consent before any launch', async () => {
  const h = host(); h.deps.confirmText = async () => { h.resource.sha256 = 'f'.repeat(64); return true; };
  const result = await h.run(); assert.equal(result.ok, false); assert.equal(h.calls.includes('go'), false);
});
test('B5b2c changed task after pins and insufficient original step budget never authorize GO', async () => {
  for (const mode of ['provider', 'budget']) {
    const h = host();
    if (mode === 'provider') {
      const original = h.args.verifyTask; let checks = 0;
      h.args.verifyTask = async target => ++checks === 1 && original(target);
    } else h.args.consumeStep = () => false;
    assert.equal((await h.run()).ok, false); assert.equal(h.calls.includes('go'), false); assert.equal(h.calls.includes('activate'), false);
  }
});
test('B5b2c unknown outcome, old instance, wrong executable, document/title/class, popup and ambiguous roots fail closed after launch', async () => {
  for (const mode of ['unknown', 'old-pid', 'start', 'image', 'hash', 'title', 'basename-only', 'marker', 'class', 'hidden', 'disabled', 'owner', 'popup', 'password', 'truncated', 'ambiguous', 'pins', 'bad-result']) {
    const h = host();
    if (mode === 'unknown') h.deps.openResource = async () => { throw new Error('private exception'); };
    if (mode === 'old-pid') h.deps.listWindows = async () => [{ id: 'window:9:0', processId: 9 }];
    if (mode === 'start') h.deps.identity = async () => ({ ...identity, processStarted: '134000000000000001' });
    if (mode === 'image') h.deps.identity = async () => ({ ...identity, imagePath: 'D:\\other\\notepad++.exe' });
    if (mode === 'hash') h.deps.identity = async () => ({ ...identity, imageSha256: 'f'.repeat(64) });
    if (mode === 'title') h.root.title = 'D:\\other.txt - Notepad++ - ' + marker;
    if (mode === 'basename-only') h.root.title = '说明.txt - Notepad++ - ' + marker;
    if (mode === 'marker') h.root.title = filePath + ' - Notepad++ - WhaleResource-' + 'f'.repeat(48);
    if (mode === 'class') h.root.className = '#32770';
    if (mode === 'hidden') h.root.visible = false;
    if (mode === 'disabled') h.root.enabled = false;
    if (mode === 'owner') h.snapshot.ownerChain = ['999'];
    if (mode === 'popup') h.snapshot.target = { ...h.root, handle: '555', className: '#32770' };
    if (mode === 'password') h.snapshot.password = true;
    if (mode === 'truncated') h.snapshot.truncated = true;
    if (mode === 'ambiguous') h.deps.listWindows = async () => [{ id: 'window:521:0', processId: 52 }, { id: 'window:522:0', processId: 52 }];
    if (mode === 'pins') h.deps.listWindows = async () => { h.unpin(); return []; };
    if (mode === 'bad-result') h.result.titleMarker = 'renderer-value';
    const result = await h.run(); assert.equal(result.ok, false, mode); assert.equal(result.uncertain, true, mode);
    assert.equal(h.calls.includes('activate'), false, mode); assert.ok(h.calls.filter(x => x === 'go').length <= 1);
    assert.doesNotMatch(JSON.stringify(result), /private exception|D:|WhaleResource/);
  }
});
test('B5b2c cancel/lock/deadline/provider change after GO do not activate or retry, release pins', async () => {
  for (const mode of ['cancel', 'lock', 'deadline', 'provider']) {
    const h = host(), original = h.deps.listWindows;
    let providerCurrent = true; const verify = h.args.verifyTask;
    h.args.verifyTask = target => providerCurrent && verify(target);
    h.deps.listWindows = async () => {
      if (mode === 'cancel') h.controller.abort();
      if (mode === 'lock') h.invalidate();
      if (mode === 'deadline') h.tick(61000);
      if (mode === 'provider') providerCurrent = false;
      return original();
    };
    const result = await h.run(); assert.equal(result.uncertain, true); assert.equal(h.calls.includes('activate'), false);
    assert.equal(h.calls.filter(x => x === 'go').length, 1); assert.equal(h.calls.at(-1), 'release');
  }
});
test('B5b2c focus/geometry/runtime/title/pin changes during final lease never report a successful handoff', async () => {
  for (const mode of ['activate', 'focus', 'geometry', 'runtime', 'title', 'cancel', 'pins', 'budget']) {
    const h = host(); let reads = 0;
    if (mode === 'activate') h.deps.activate = async () => ({ ok: false });
    if (mode === 'budget') { let steps = 0; h.args.consumeStep = () => ++steps === 1; }
    const original = h.deps.readLease;
    h.deps.readLease = async (...args) => {
      const snapshot = await original(...args);
      if (++reads === 3) {
        if (mode === 'focus') snapshot.target.foreground = false;
        if (mode === 'geometry') snapshot.target.clientRect.x++;
        if (mode === 'runtime') snapshot.target.runtimeId = [42, 700];
        if (mode === 'title') snapshot.target.title = 'Untitled - Notepad++ - ' + marker;
        if (mode === 'cancel') h.controller.abort();
        if (mode === 'pins') h.unpin();
      }
      return snapshot;
    };
    const result = await h.run(); assert.equal(result.ok, false, mode); assert.equal(result.uncertain, true, mode);
    assert.equal(h.calls.filter(x => x === 'go').length, 1); assert.equal(h.calls.at(-1), 'release');
  }
});
test('B5b2c startup timeout is metadata-only and preserves original deadline; no relaunch', async () => {
  const h = host(); h.deps.listWindows = async () => [];
  const result = await h.run(); assert.equal(result.uncertain, true); assert.equal(h.calls.filter(x => x === 'go').length, 1);
  assert.equal(h.calls.includes('activate'), false); assert.equal(h.steps(), 1);
});
test('B5b2c pre-GO cancellation is stopped, unsafe enumeration and final recipient change stay uncertain', async () => {
  const cancelled = host(); cancelled.deps.openResource = async () => ({ ok: false, status: 'cancelled', uncertain: false });
  const result = await cancelled.run(); assert.equal(result.cancelled, true); assert.equal(result.uncertain, false);
  for (const mode of ['oversized', 'missing', 'final-provider']) {
    const h = host();
    if (mode === 'oversized') h.deps.listWindows = async () => Array.from({ length: 101 }, () => ({ processId: 52 }));
    if (mode === 'missing') h.deps.listWindows = async () => null;
    if (mode === 'final-provider') { const verify = h.args.verifyTask; let count = 0; h.args.verifyTask = target => ++count < 4 && verify(target); }
    const outcome = await h.run(); assert.equal(outcome.ok, false, mode); assert.equal(outcome.uncertain, true, mode);
    assert.equal(h.calls.filter(x => x === 'go').length, 1); assert.equal(h.calls.at(-1), 'release');
  }
});
test('B5b2c main production wiring uses native dialogs and metadata helpers, never capture or ordinary model executor', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const code = sliceBetween(appsSource, 'async function openLocalComputerText(', '\nasync function startAuthorizedComputerTask(');
  const calls = [], tasks = []; let depth = 0;
  const context = vm.createContext({ path, __dirname, app: { isPackaged: false }, helperPath: name => path.join(__dirname, name), mainWindow: {}, preferences: {},
    computerNativeDialogDepth: depth, parseWindowSourceHandle: () => '521', findBlockedWindowSource: () => null,
    dialog: { showOpenDialog: async (_owner, options) => { calls.push(options); return { canceled: false, filePaths: [filePath] }; },
      showMessageBox: async (_owner, options) => { calls.push(options); return { response: 1 }; } },
    createComputerTextOpenWorkflow: deps => async task => { tasks.push(task); assert.equal(await deps.chooseText(), filePath);
      assert.equal(await deps.confirmText({ application, resource: { path: filePath, bytes: 12, sha256: 'c'.repeat(64) }, request: { task: 'local', maxSteps: 2, maxDurationSeconds: 60 } }), true);
      await deps.listWindows(task.signal); await deps.identity('window:521:0', task.signal);
      await deps.readLease({ id: 'window:521:0' }, identity, task.signal, false);
      await deps.readLease({ id: 'window:521:0' }, identity, task.signal, true);
      await deps.activate({ window: { id: 'window:521:0' }, identity }, task.signal, () => true);
      assert.match(deps.hostOptions.scriptPath, /windows-resource-host\.ps1$/); return { ok: true, localOnly: true }; },
    computerAppHost: async (mode, payload) => { calls.push({ mode, payload }); return { ok: true, windows: [] }; },
    readWindowAppIdentity: async (...args) => calls.push({ identity: args }),
    readWindowLease: async (...args) => calls.push({ lease: args }), publishComputerAssistStatus: () => {} });
  context.deps = context; vm.runInContext(code, context); const task = { signal: new AbortController().signal };
  assert.equal((await context.openLocalComputerText(task)).localOnly, true); assert.equal(tasks[0], task);
  assert.equal(context.computerNativeDialogDepth, 0); assert.equal(calls[1].defaultId, 0); assert.equal(calls[1].cancelId, 0);
  assert.match(calls[1].detail, /不会截图/); assert.match(calls[1].detail, /SHA-256/); assert.match(calls[1].detail, /停止被关闭/);
  const leases = calls.filter(row => row.lease); assert.equal(leases[0].lease[2].targetHandle, '521');
  assert.equal(leases[1].lease[2].targetHandle, undefined);
  assert.doesNotMatch(code, /desktopCapturer|captureComputer|startAuthorizedComputerTask|requestApi|executeComputer|shell\./);
});
