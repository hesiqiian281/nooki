'use strict';
// Compile actual main-process wiring with private dependencies. No production
// backend, user window, dialog, model, input injection or live data is used.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), http = require('node:http');
const { createComputerTaskEntry } = require('./computer-task-entry');
const { createComputerTaskTelemetry } = require('./computer-task-telemetry');
const authorization = require('./computer-authorization-policy');
const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
function between(start, end) {
  const from = main.indexOf(start), to = main.indexOf(end, from);
  assert.ok(from >= 0 && to > from); return main.slice(from, to);
}
const binding = between('const computerV2Entry = createComputerTaskEntry({', '\nfunction computerAuthorizationPath()');
const list = between('async function getComputerAppWindows(', '\nlet uiaScanInProgress');
// requestApi 搬进 desktop/backend-bridge.js（批次 4 第十七刀）：切片改读模块，vm 里补 deps 视图。
const bridge = fs.readFileSync(path.join(__dirname, 'backend-bridge.js'), 'utf8');
function betweenBridge(start, end) {
  const from = bridge.indexOf(start), to = bridge.indexOf(end, from);
  assert.ok(from >= 0 && to > from); return bridge.slice(from, to);
}
const api = betweenBridge('async function requestApi(', '\nasync function requestVideoUpload(');
// createTray 已搬进 desktop/app-windows.js（批次 4 第十三刀），buildTrayMenu 的结束锚点改用下一处顶层语句。
const menu = between('function buildTrayMenu()', '\nif (!gotLock) {');
const recipient = { configured: true, recipient: 'https://fixture.invalid', model: 'fixture', revision: 'b'.repeat(64) };
const first = { imagePath: 'C:\\Fixture\\notepad.exe', imageSha256: 'a'.repeat(64), processId: 23, processStarted: '133000000000000000' };
const second = { ...first, imagePath: 'C:\\Fixture\\editor.exe', imageSha256: 'd'.repeat(64), processId: 24 };
function fixture(extra = {}) {
  let dependencies;
  const calls = [], apps = [first, second].map(authorization.appRecord);
  const policy = { revision: 'c'.repeat(48), recipientRevision: recipient.revision, apps };
  const windows = [{ id: 'window:23:0', name: 'fixture' }, { id: 'window:24:0', name: 'fixture2' }];
  const context = vm.createContext({ computerOwnedDraftHost: { isBusy: () => false }, console, AbortController, AbortSignal, setTimeout, clearTimeout, fetch,
    computerSemanticHost: { isBusy: () => false, cancel: () => false, progress: () => null },
    computerEntryTelemetry: createComputerTaskTelemetry({ kind: 'entry' }),
    preferences: { computerAssistV2Enabled: true }, systemScreenLocked: false, quitting: false, backendReady: true, appToken: 'fixture-only',
    mainWindow: { isDestroyed: () => false, isVisible: () => true }, petWindow: null,
    computerNativeDialogDepth: 0, computerStartupFocusInProgress: false, activeComputerAssist: null, activeScreenAssistRun: null, screenAnalysisRequestInProgress: false,
    activeComputerTargetCapture: null, uiaActionInProgress: false, uiaScanInProgress: false, screenCaptureInProgress: false,
    computerAuthorization: { ...authorization, readAuthorizationPolicy: () => policy }, computerAuthorizationPath: () => 'unused-fixture',
    app: { isPackaged: false }, path, __dirname, parseWindowSourceHandle: value => value?.split(':')[1],
    getWindowHandleString: () => null, computerOverlay: { windows: () => [] }, findBlockedWindowSource: () => false,
    readWindowAppIdentity: async id => id === windows[0].id ? first : second,
    readInstalledApps: async () => [],
    computerAppHost: async (operation, _payload, signal) => { calls.push({ operation, signal }); return operation === 'inspectFile' ? { ok: true, identity: first } : { ok: true, windows }; },
    requestApi: async () => ({ computer_assist: recipient }), dialog: { showMessageBox: async () => ({ response: 0 }) },
    publishComputerAssistStatus() {}, openLocalComputerText() {}, openComputerWebPage() {},
    startAuthorizedComputerTask: async () => { calls.push('executor'); return { ok: true }; },
    tray: null, log() {},
    createComputerTaskEntry: value => { dependencies = value; return createComputerTaskEntry(value); }, ...extra });
  vm.runInContext(`${list}\n${menu}\n${binding}\nglobalThis.entry = computerV2Entry;`, context);
  return { context, calls, apps, entry: context.entry, dependencies };
}
const intent = { protocolVersion: 2, mode: 'operate', task: '在 notepad 和 editor 中整理文字' };
const turn = () => new Promise(resolve => setImmediate(resolve));

test('C2b actual main first-grant consent presents full original task and limits with default deny', async () => {
  let shown;
  const h = fixture({ dialog: { showMessageBox: async (_window, options) => { shown = options; return { response: 1 }; } } });
  const controller = new AbortController(), deadline = Date.now() + 10000;
  const taskContinuation = { task: '在指定应用写文字，不要发送', maxSteps: 7, maxDurationSeconds: 120, expiresAtMs: deadline };
  assert.equal(await h.dependencies.confirm(h.apps[0], recipient, null, { signal: controller.signal, expiresAtMs: deadline, taskContinuation }), false);
  assert.equal(shown.defaultId, 1); assert.equal(shown.cancelId, 1); assert.equal(shown.signal, controller.signal);
  assert.ok(shown.detail.includes(taskContinuation.task)); assert.match(shown.detail, /7步\/120秒/);
  assert.match(shown.message, /继续这次任务/); assert.match(shown.buttons[0], /继续本次任务/);
  assert.equal(h.calls.includes('executor'), false); assert.equal(h.context.computerNativeDialogDepth, 0);
});

test('B6j actual main entry binding passes its independent telemetry to preparation and private executor only', async () => {
  let received;
  const h = fixture({ startAuthorizedComputerTask: async (_request, _selected, _grant, telemetry) => {
    received = telemetry; return { ok: true };
  } });
  h.context.getInspectableWindowSources = async () => [{ id: 'window:23:0', name: 'private fixture title' }];
  assert.equal(h.dependencies.telemetry, h.context.computerEntryTelemetry);
  assert.equal((await h.entry.start({ ...intent, task: '在 notepad 中整理文字' })).ok, true);
  assert.ok(received); const row = h.context.computerEntryTelemetry.snapshot().lastRun;
  assert.equal(row.outcomeCode, 1); assert.equal(row.resolveMsCalls, 1); assert.equal(row.activationMsCalls, 1);
  assert.equal(row.executionMsCalls, 1); assert.equal(h.context.computerNativeDialogDepth, 0);
  assert.doesNotMatch(JSON.stringify(row), /fixture|notepad|window:|"recipient"/);
});
test('B6a actual main window enumeration and status request pass the original abort signal', async () => {
  let request;
  const h = fixture({ requestApi: async (route, options) => { request = { route, options }; return { computer_assist: recipient }; } });
  const controller = new AbortController();
  assert.equal((await h.dependencies.listWindows(controller.signal)).length, 2);
  assert.equal(h.calls[0].operation, 'list'); assert.equal(h.calls[0].signal, controller.signal);
  assert.equal(await h.dependencies.modelStatus(controller.signal), recipient);
  assert.equal(request.route, '/app/api/status'); assert.equal(request.options.signal, controller.signal); assert.equal(request.options.timeoutMs, 5000);
});

test('C2a actual main installed discovery uses fixed resource path and original cancellation, no model-selected path', async () => {
  let received;
  const h = fixture({ readInstalledApps: async options => { received = options; return []; } });
  const controller = new AbortController(); await h.dependencies.listInstalledApps(controller.signal);
  assert.equal(received.signal, controller.signal); assert.equal(received.scriptPath, path.join(__dirname, 'windows-installed-apps.ps1'));
  h.context.app.isPackaged = true; h.context.process = { resourcesPath: 'C:\\Fixture\\resources' };
  await h.dependencies.listInstalledApps(controller.signal);
  assert.equal(received.scriptPath, path.join('C:\\Fixture\\resources', 'desktop', 'windows-installed-apps.ps1'));
});
test('B6a actual main native scope confirmation aborts and retains busy gate until late dialog settlement', async () => {
  let native, resolve;
  const h = fixture({ dialog: { showMessageBox: (_window, options) => { native = options; return new Promise(done => { resolve = done; }); } } });
  const result = h.entry.start(intent); await turn();
  assert.ok(native); assert.equal(native.defaultId, 0); assert.equal(native.cancelId, 0);
  assert.equal(native.signal.aborted, false); assert.equal(h.context.computerNativeDialogDepth, 1);
  h.entry.cancel(); assert.equal((await result).code, 'cancelled'); assert.equal(native.signal.aborted, true);
  assert.equal(h.entry.isBusy(), false); assert.equal((await h.entry.start(intent)).code, 'busy');
  resolve({ response: 1 }); await turn();
  assert.equal(h.context.computerNativeDialogDepth, 0); assert.equal(h.calls.includes('executor'), false);
  assert.equal(h.calls.some(row => row.operation === 'activate'), false);
  // A future task can now prepare; the old native approval cannot authorize it.
  h.context.dialog = { showMessageBox: async () => ({ response: 0 }) };
  assert.equal((await h.entry.start(intent)).code, 'cancelled'); assert.equal(h.calls.includes('executor'), false);
});
test('B6a actual main requestApi cancellation interrupts a real private loopback HTTP wait before enumeration', async t => {
  let received, response, closed;
  const arriving = new Promise(done => { received = done; });
  const disconnected = new Promise(done => { closed = done; });
  const sockets = new Set();
  const server = http.createServer((request, reply) => {
    response = reply; reply.on('close', closed); received({ url: request.url, authorization: request.headers.authorization });
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); });
  const h = fixture({ BASE_URL: `http://127.0.0.1:${server.address().port}` });
  // 模块里的 requestApi 走 deps.X，把 deps 指回夹具的同名全局，等价于 main.js 的模块作用域。
  h.context.deps = new Proxy({}, { get: (_t, key) => h.context[key], set: (_t, key, value) => { h.context[key] = value; return true; } });
  vm.runInContext(api, h.context); // Replace mock with the actual production request function.
  const pending = h.entry.start({ ...intent, task: '在 notepad 中整理文字' });
  const incoming = await arriving; assert.equal(incoming.url, '/app/api/status'); assert.equal(incoming.authorization, 'Bearer fixture-only');
  h.entry.cancel(); assert.equal((await pending).code, 'cancelled');
  await disconnected; assert.equal(response.destroyed, true); assert.equal(h.entry.isBusy(), false);
  assert.equal(h.calls.length, 0); assert.equal(h.calls.includes('executor'), false);
});

test('B6b actual main inspection forwards signal and persistent consent is default-deny with a fixed deadline', async () => {
  let native;
  const h = fixture({ dialog: { showMessageBox: async (_window, options) => { native = options; return { response: 1 }; } } });
  const controller = new AbortController();
  assert.equal((await h.dependencies.inspectFile(first.imagePath, controller.signal)).ok, true);
  assert.equal(h.calls[0].operation, 'inspectFile'); assert.equal(h.calls[0].signal, controller.signal);
  assert.equal(await h.dependencies.confirm(h.apps[0], recipient, null, { signal: controller.signal, expiresAtMs: Date.now() + 45000 }), false);
  assert.equal(native.signal, controller.signal); assert.equal(native.defaultId, 1); assert.equal(native.cancelId, 1);
  assert.match(native.detail, /45秒/); assert.match(native.detail, /120秒/);
  assert.match(native.detail, /超时或停止不保存权限/); assert.equal(h.context.computerNativeDialogDepth, 0);
});
test('B6b actual main file picker cancellation returns but busy gate holds until native callback; late file saves nothing', async () => {
  let resolve, title; const saves = [];
  const h = fixture({ dialog: { showOpenDialog: (_window, options) => { title = options.title; return new Promise(done => { resolve = done; }); } },
    computerAuthorization: { ...authorization, readAuthorizationPolicy: () => ({ revision: 'c'.repeat(48) }), approveApplication: (...args) => saves.push(args) } });
  const pending = h.entry.registerFile(); await turn(); assert.match(title, /120秒/);
  assert.equal(h.context.computerNativeDialogDepth, 1); h.entry.cancel();
  assert.equal((await pending).code, 'cancelled'); assert.equal(h.entry.isBusy(), false);
  assert.equal((await h.entry.discover()).code, 'busy'); assert.equal((await h.entry.registerFile()).code, 'busy');
  resolve({ canceled: false, filePaths: [first.imagePath] }); await turn();
  assert.equal(h.context.computerNativeDialogDepth, 0); assert.equal(saves.length, 0);
  assert.equal(h.calls.length, 0); assert.equal((await h.entry.discover()).ok, true);
});
test('B6b actual main persistent confirmation passes abort and late allow cannot save or unlock another task', async () => {
  let native, resolve; const saves = [];
  const h = fixture({ dialog: { showMessageBox: (_window, options) => { native = options; return new Promise(done => { resolve = done; }); } },
    computerAuthorization: { ...authorization, readAuthorizationPolicy: () => ({ revision: 'c'.repeat(48) }), approveApplication: (...args) => saves.push(args) } });
  const ref = (await h.entry.discover()).candidates[0].ref;
  const pending = h.entry.configure(ref, { allowLaunch: true }); await turn(); assert.ok(native);
  assert.equal(native.signal.aborted, false); assert.equal(native.defaultId, 1);
  h.entry.cancel(); assert.equal((await pending).code, 'cancelled'); assert.equal(native.signal.aborted, true);
  assert.equal((await h.entry.discover()).code, 'busy'); assert.equal(saves.length, 0);
  resolve({ response: 0 }); await turn();
  assert.equal(h.context.computerNativeDialogDepth, 0); assert.equal(saves.length, 0);
  assert.equal(h.calls.filter(row => row.operation === 'inspectFile').length, 1); // No post-consent reinspection after cancel.
  assert.equal((await h.entry.discover()).ok, true);
});
test('B6b actual main scope receives configuration expiry and native confirmation is aborted on timer expiry', async () => {
  let native, resolve, time = 1000; const timers = [], saves = [];
  const h = fixture({ dialog: { showMessageBox: (_window, options) => { native = options; return new Promise(done => { resolve = done; }); } },
    computerAuthorization: { ...authorization, readAuthorizationPolicy: () => ({ revision: 'c'.repeat(48) }), approveApplication: (...args) => saves.push(args) } });
  h.dependencies.now = () => time; // Entry already captured Date.now; use a fresh real entry with the same actual wiring.
  h.dependencies.preparationClock = { setTimer: (callback, ms) => { const timer = { callback, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer() {} };
  const entry = createComputerTaskEntry(h.dependencies);
  const ref = (await entry.discover()).candidates[0].ref;
  time = 11000; const pending = entry.configure(ref); await turn();
  assert.equal(timers.at(-1).ms, 35000); time = 46000; timers.at(-1).callback();
  assert.equal((await pending).code, 'configuration_expired'); assert.equal(native.signal.aborted, true);
  assert.equal((await entry.registerFile()).code, 'busy'); resolve({ response: 0 }); await turn(); assert.equal(saves.length, 0);
});
test('B6b actual main tray stop is enabled at configuration start and refreshed after cancellation, without new UI privileges', async () => {
  for (const mode of ['discover', 'configure', 'registerFile']) {
    let h, resolve; const menus = [];
    h = fixture({ tray: { isDestroyed: () => false, setContextMenu: rows => menus.push(rows) },
      Menu: { buildFromTemplate: rows => rows }, createPetWindow() {}, petClickThrough: false, petClickThroughShortcutRegistered: true,
      cancelComputerAssist: () => h.entry.cancel() });
    let pending;
    if (mode === 'discover') { h.dependencies.listWindows = () => new Promise(done => { resolve = done; }); pending = h.entry.discover(); }
    if (mode === 'configure') {
      const ref = (await h.entry.discover()).candidates[0].ref;
      h.context.dialog = { showMessageBox: () => new Promise(done => { resolve = done; }) }; pending = h.entry.configure(ref);
    }
    if (mode === 'registerFile') { h.context.dialog = { showOpenDialog: () => new Promise(done => { resolve = done; }) }; pending = h.entry.registerFile(); }
    await turn(); const stop = menus.at(-1).find(row => row.label?.startsWith('停止电脑协助'));
    assert.ok(stop); assert.equal(stop.enabled, true); stop.click();
    assert.equal((await pending).code, 'cancelled');
    assert.equal(menus.at(-1).find(row => row.label === '电脑协助未运行').enabled, false);
    resolve(mode === 'discover' ? [] : mode === 'configure' ? { response: 0 } : { canceled: false, filePaths: [first.imagePath] });
    await turn(); assert.equal(h.calls.includes('executor'), false);
  }
});
