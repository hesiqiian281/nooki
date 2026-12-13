'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), { EventEmitter } = require('node:events');
const { createComputerOverlay, overlayLayout, overlayLayoutFailure, markerPoints } = require('./computer-overlay');
const { createComputerTaskPreview } = require('./computer-task-preview');
const { watchOverlayTarget, normalizeOverlayState } = require('./windows-overlay-watch');
const { installComputerPreviewUI } = require('../ui/computer-preview-ui');
const { build } = require('../package.json');
const { sliceBetween } = require('../scripts/test-slice.cjs');
function sliceFunction(source, header) {
  const from = source.indexOf(header);
  assert.ok(from >= 0, 'anchor moved: ' + header);
  const stops = ['\nfunction ', '\nasync function ', '\n// '];
  const next = stops.reduce((best, token) => {
    const at = source.indexOf(token, from + header.length);
    return at < 0 ? best : Math.min(best, at);
  }, Number.MAX_SAFE_INTEGER);
  return source.slice(from, next === Number.MAX_SAFE_INTEGER ? source.length : next);
}
const binding = { sourceId: 'window:25:0', processId: 25, title: 'Fixture', dpi: 96,
  windowRect: { x: 100, y: 100, width: 400, height: 300 }, clientRect: { x: 100, y: 130, width: 400, height: 270 } };
const native = { alive: true, visible: true, foreground: true, locked: false, windowRect: binding.windowRect, clientRect: binding.clientRect, dpi: 96 };
const jpeg = Buffer.from([255,216,1,2,255,217]);
const observation = { dataUrl: 'data:image/jpeg;base64,' + jpeg.toString('base64'), imageWidth: 20, imageHeight: 20 };
function fakeOverlay(timerDeps = {}) {
  let handlers, options, stopped = 0; const sent = [], rows = [];
  class Window extends EventEmitter {
    constructor() { super(); this.visible = false; this.destroyed = false; this.webContents = new EventEmitter();
      this.webContents.send = (_channel, payload) => sent.push(payload); this.webContents.setWindowOpenHandler = fn => { this.open = fn; }; }
    isDestroyed() { return this.destroyed; } isVisible() { return this.visible; }
    setIgnoreMouseEvents(value) { this.ignore = value; } setFocusable(value) { this.focusable = value; }
    setContentProtection(value) { this.protected = value; } setMenu() {} setBounds(bounds) { this.bounds = bounds; }
    showInactive() { this.visible = true; } hide() { this.visible = false; }
    destroy() { this.destroyed = true; this.visible = false; this.emit('closed'); }
    async loadFile() {}
  }
  const deps = { ...timerDeps, createWindow: config => { options = config; const row = new Window(); rows.push(row); return row; },
    toDipRect: rect => ({ ...rect }), toPhysicalRect: rect => ({ ...rect }),
    workArea: () => ({ x: 0, y: 0, width: 1600, height: 900 }), wait: async () => {},
    watchTarget: (_binding, _deadline, callbacks) => { handlers = callbacks; callbacks.onState({ ...native });
      return { ready: Promise.resolve(true), stop: () => { stopped++; } }; } };
  const overlay = createComputerOverlay(deps);
  return { deps, overlay, rows, sent, options: () => options, emit: value => handlers.onState(value), stopped: () => stopped };
}

function fakeTimers() {
  const active = new Set(), callbacks = [];
  return { active, callbacks, setTimer(fn) { const handle = { fn, unref() {} }; active.add(handle); callbacks.push(fn); return handle; },
    clearTimer(handle) { active.delete(handle); } };
}

test('unchanged native polls do not repeatedly publish or reposition the decoration', async t => {
  const h = fakeOverlay(); t.after(() => h.overlay.dispose()); await h.overlay.start(binding, Date.now() + 60000);
  const win = h.rows[0]; let bounds = 0, shows = 0;
  win.setBounds = () => bounds++; win.showInactive = () => { shows++; win.visible = true; };
  for (let i = 0; i < 1200; i++) h.emit({ ...native });
  assert.equal(h.sent.length, 1); assert.equal(bounds, 0); assert.equal(shows, 0);
  assert.equal(h.overlay.diagnostics().skippedFrames, 1200);
  h.overlay.phase('prepared'); assert.equal(h.sent.length, 2);
  await h.overlay.withoutDecoration(async () => {});
  assert.equal(shows, 1); assert.equal(h.sent.length, 2, 'restore visibility without duplicating the frame');
  h.emit({ ...native, windowRect: { ...binding.windowRect, x: 120 } });
  assert.equal(bounds, 1); assert.equal(h.sent.length, 2, 'pure window translation preserves relative decoration content');
});

test('disposing a pending load settles startup and late load success cannot start a watcher', async () => {
  const timers = fakeTimers(), h = fakeOverlay(timers);
  let resolveLoad; const create = h.deps.createWindow;
  h.deps.createWindow = config => { const win = create(config); win.loadFile = () => new Promise(resolve => { resolveLoad = resolve; }); return win; };
  const starting = h.overlay.start(binding, Date.now() + 60000);
  assert.equal(timers.active.size, 1); h.overlay.dispose(); assert.equal(await starting, false);
  resolveLoad(); await Promise.resolve(); assert.equal(h.stopped(), 0);
  assert.equal(timers.active.size, 0); assert.equal(h.overlay.diagnostics().windows, 0);
});

test('disposing a pending watcher settles startup and late ready/state cannot resurrect it', async () => {
  const timers = fakeTimers(), h = fakeOverlay(timers);
  let callbacks, resolveReady, stopped = 0;
  h.deps.watchTarget = (_b, _d, handlers) => { callbacks = handlers; return { ready: new Promise(resolve => { resolveReady = resolve; }), stop() { stopped++; } }; };
  const starting = h.overlay.start(binding, Date.now() + 60000); await new Promise(resolve => setImmediate(resolve));
  assert.ok(callbacks); h.overlay.dispose(); assert.equal(await starting, false);
  callbacks.onState(native); resolveReady(true); await Promise.resolve();
  assert.equal(stopped, 1); assert.equal(h.sent.length, 0); assert.equal(timers.active.size, 0);
});

test('repeated overlay start/action/dispose cycles release own windows timers and watches', async () => {
  const timers = fakeTimers(), h = fakeOverlay(timers);
  for (let i = 0; i < 200; i++) {
    assert.equal(await h.overlay.start(binding, Date.now() + 60000), true);
    h.overlay.action('computer_click', { point: { screenX: 150, screenY: 150 } }, 'prepared');
    assert.equal(timers.active.size, 1); h.overlay.dispose();
    assert.equal(timers.active.size, 0); assert.equal(h.overlay.diagnostics().windows, 0);
    assert.equal(h.overlay.diagnostics().watchers, 0); assert.equal(h.overlay.diagnostics().timers, 0);
  }
  assert.equal(h.stopped(), 200); assert.ok(h.rows.every(win => win.destroyed));
  for (const late of timers.callbacks) late(); assert.equal(h.overlay.windows().length, 0);
});

test('queued marker expiry belongs to its marker rather than a later action', async t => {
  const timers = fakeTimers(), h = fakeOverlay(timers); t.after(() => h.overlay.dispose());
  await h.overlay.start(binding, Date.now() + 60000);
  h.overlay.action('computer_click', { point: { screenX: 150, screenY: 150 } }, 'prepared');
  const old = timers.callbacks.at(-1);
  h.overlay.action('computer_scroll', { point: { screenX: 160, screenY: 160 } }, 'issued');
  const sent = h.sent.length; old(); assert.equal(h.sent.length, sent); assert.equal(timers.active.size, 1);
  assert.equal(h.sent.at(-1).action, 'computer_scroll');
  timers.callbacks.at(-1)(); assert.deepEqual(h.sent.at(-1).points, []);
});

test('watcher stop exception does not strand a decoration window or marker timer', async () => {
  const timers = fakeTimers(), h = fakeOverlay(timers);
  const watch = h.deps.watchTarget; h.deps.watchTarget = (...args) => ({ ...watch(...args), stop() { throw new Error('synthetic stop failure'); } });
  await h.overlay.start(binding, Date.now() + 60000); h.overlay.action('computer_click', null, 'issued');
  h.overlay.dispose(); assert.equal(timers.active.size, 0); assert.equal(h.overlay.windows().length, 0);
});

test('preview replacement remains one frame and one timer and diagnostic reads have no side effects', () => {
  const timers = fakeTimers(); let published = 0;
  const preview = createComputerTaskPreview({ ...timers, now: () => 1000, publish() { published++; } });
  for (let i = 0; i < 400; i++) {
    preview.issue(observation, { expiresAtMs: 20000 }); assert.equal(timers.active.size, 1);
    assert.deepEqual(preview.diagnostics(), { frames: 1, timers: 1, retainedDataUrlChars: observation.dataUrl.length });
  }
  for (const late of timers.callbacks.slice(0, -1)) late(); assert.equal(preview.get().active, true);
  assert.equal(published, 400); preview.clear(); assert.equal(timers.active.size, 0);
  assert.deepEqual(preview.diagnostics(), { frames: 0, timers: 0, retainedDataUrlChars: 0 });
  assert.equal(published, 401); assert.ok(Object.isFrozen(preview.diagnostics()));
});

test('renderer queued old preview expiry cannot clear the replacement or paused successor', () => {
  const timers = fakeTimers(), elements = new Map();
  const element = id => { if (!elements.has(id)) elements.set(id, { open: true, addEventListener() {}, removeAttribute() { delete this.src; } }); return elements.get(id); };
  const ui = installComputerPreviewUI({ ...timers, api: {}, element, now: () => 1000 });
  assert.equal(element('computer-observation-details').hidden, true);
  ui.status('running'); ui.accept({ seq: 1, active: true, ...observation, expiresAtMs: 5000 }); const old = timers.callbacks.at(-1);
  assert.equal(element('computer-observation-details').hidden, false);
  const next = { ...observation, dataUrl: 'data:image/jpeg;base64,/9gDBP/Z' };
  ui.accept({ seq: 2, active: true, ...next, expiresAtMs: 6000 }); old();
  assert.equal(element('computer-observation-image').src, next.dataUrl); assert.equal(timers.active.size, 1);
  ui.status('paused_by_user'); assert.equal(element('computer-observation-image').src, undefined);
  assert.equal(element('computer-observation-details').hidden, true);
  assert.equal(timers.active.size, 0); timers.callbacks.at(-1)(); assert.equal(element('computer-observation-image').src, undefined);
});
test('overlay geometry uses physical/DIP roundtrip, handles negative coordinates and hides label on maximized targets', () => {
  const deps = { toDipRect: r => ({ ...r, x: r.x / 2, y: r.y / 2, width: r.width / 2, height: r.height / 2 }),
    toPhysicalRect: r => ({ x: r.x * 2, y: r.y * 2, width: r.width * 2, height: r.height * 2 }),
    workArea: { x: -1000, y: 0, width: 1000, height: 600 } };
  assert.ok(overlayLayout({ x: -1900, y: 100, width: 800, height: 600 }, deps));
  assert.equal(overlayLayout(binding.windowRect, { ...deps, toPhysicalRect: () => binding.clientRect }), null);
  const full = overlayLayout({ x: 0, y: 0, width: 1600, height: 900 }, { toDipRect: r => r, toPhysicalRect: r => r, workArea: { x: 0, y: 0, width: 1600, height: 900 } });
  assert.equal(full.labelTop, null);
});
test('marker mapping is decorative only and bounds drag endpoints without taking model coordinates', () => {
  const layout = { bounds: { x: -50, y: 0, width: 500, height: 300 } };
  assert.deepEqual(markerPoints({ start: { screenX: -10, screenY: 20 }, end: { screenX: 90, screenY: 100 } }, layout, r => r), [{ x: 40, y: 20 }, { x: 140, y: 100 }]);
  assert.deepEqual(markerPoints({ point: { screenX: 5000, screenY: 20 } }, layout, r => r), []);
});
test('overlay is sandboxed nonactivating clickthrough with receive-only preload and denies navigation', async t => {
  const h = fakeOverlay(); t.after(() => h.overlay.dispose()); assert.equal(await h.overlay.start(binding, Date.now() + 60000), true);
  const win = h.rows[0]; assert.equal(win.ignore, true); assert.equal(win.focusable, false); assert.equal(win.protected, true);
  assert.equal(h.options().focusable, false); assert.equal(h.options().webPreferences.sandbox, true);
  assert.equal(h.options().webPreferences.nodeIntegration, false); assert.deepEqual(win.open(), { action: 'deny' });
  const preload = fs.readFileSync(require.resolve('./computer-overlay-preload'), 'utf8');
  assert.doesNotMatch(preload, /ipcRenderer\.(invoke|send)\s*\(/);
  assert.equal(win.visible, true);
});
test('capture lease hides decoration, including watcher updates and nested captures, before restoring inactive', async t => {
  const h = fakeOverlay(); t.after(() => h.overlay.dispose()); await h.overlay.start(binding, Date.now() + 60000);
  await h.overlay.withoutDecoration(async () => {
    h.emit({ ...native }); assert.equal(h.rows[0].visible, false);
    await h.overlay.withoutDecoration(async () => assert.equal(h.rows[0].visible, false));
    assert.equal(h.rows[0].visible, false);
  });
  assert.equal(h.rows[0].visible, true);
});
test('capture failure or cancellation releases lease but cannot resurrect a disposed old window', async () => {
  const h = fakeOverlay(); await h.overlay.start(binding, Date.now() + 60000);
  await assert.rejects(h.overlay.withoutDecoration(async () => { h.overlay.dispose(); throw new Error('synthetic failure'); }));
  assert.equal(h.overlay.windows().length, 0); assert.equal(h.rows[0].visible, false); assert.equal(h.stopped(), 1);
});
test('window geometry/focus/minimize changes invalidate hints and hide out-of-focus target; watcher failure destroys layer', async () => {
  const h = fakeOverlay(); let changes = 0, failures = 0;
  h.deps.onTargetChanged = () => { changes++; }; h.deps.onUnavailable = () => { failures++; };
  await h.overlay.start(binding, Date.now() + 60000); h.overlay.action('computer_click', { point: { screenX: 150, screenY: 150 } }, 'prepared');
  h.emit({ ...native, foreground: false }); h.emit({ ...native, foreground: false });
  assert.equal(h.rows[0].visible, false); assert.equal(changes, 1);
  h.emit({ ...native, windowRect: { ...binding.windowRect, x: 200 } }); assert.equal(changes, 2); assert.deepEqual(h.sent.at(-1).points, []);
  h.rows[0].webContents.emit('render-process-gone'); assert.equal(failures, 1); assert.equal(h.overlay.windows().length, 0);
});
test('prepared and issued are distinct; UIA feedback has no fictitious click coordinates', async t => {
  const h = fakeOverlay(); t.after(() => h.overlay.dispose()); await h.overlay.start(binding, Date.now() + 60000);
  await h.overlay.prepare('computer_click', { point: { screenX: 150, screenY: 150 } });
  assert.equal(h.sent.at(-1).phase, 'prepared'); assert.match(h.sent.at(-1).label, /尚未发出/);
  h.overlay.action('computer_set_text', null, 'issued'); assert.equal(h.sent.at(-1).phase, 'issued'); assert.deepEqual(h.sent.at(-1).points, []);
  assert.match(h.sent.at(-1).label, /等待核验/);
  h.overlay.action('computer_scroll', { point: { screenX: 150, screenY: 150 } }, 'prepared');
  assert.match(h.sent.at(-1).label, /滚动/);
});

test('decoration rendering failure destroys layer and watcher instead of leaving a stale border', async () => {
  const h = fakeOverlay(); let failures = 0; h.deps.onUnavailable = () => failures++;
  await h.overlay.start(binding, Date.now() + 60000);
  h.rows[0].webContents.send = () => { throw new Error('native failure'); };
  h.overlay.phase('prepared'); assert.equal(failures, 1); assert.equal(h.overlay.windows().length, 0); assert.equal(h.stopped(), 1);
});

test('native rectangle JSON field order cannot falsely pause the task', async t => {
  const h = fakeOverlay(); t.after(() => h.overlay.dispose()); let changes = 0; h.deps.onTargetChanged = () => changes++;
  await h.overlay.start(binding, Date.now() + 60000);
  const reorder = rect => ({ height: rect.height, width: rect.width, y: rect.y, x: rect.x });
  h.emit({ ...native, windowRect: reorder(native.windowRect), clientRect: reorder(native.clientRect) });
  assert.equal(changes, 0); assert.equal(h.rows[0].visible, true);
});

test('issued feedback gets a visible paint interval before the capture lease hides the layer', async t => {
  const h = fakeOverlay(); t.after(() => h.overlay.dispose()); const phases = [];
  await h.overlay.start(binding, Date.now() + 60000);
  h.deps.wait = async ms => { phases.push({ ms, phase: h.sent.at(-1).phase, visible: h.rows[0].visible }); };
  await h.overlay.issued('computer_click', { point: { screenX: 150, screenY: 150 } });
  await h.overlay.withoutDecoration(async () => assert.equal(h.rows[0].visible, false));
  assert.deepEqual(phases[0], { ms: 120, phase: 'issued', visible: true });
  assert.equal(phases[1].ms, 100); assert.equal(phases[1].visible, false);
});

test('native decoration construction failure returns a clean startup refusal', async () => {
  const h = fakeOverlay(); h.deps.createWindow = () => { throw new Error('window creation failed'); };
  assert.equal(await h.overlay.start(binding, Date.now() + 60000), false);
  assert.equal(h.overlay.windows().length, 0); assert.equal(h.stopped(), 0);
});

test('explicit preview clear blocks queued frames until the main-process clear acknowledgement', async () => {
  const elements = new Map(); let reply;
  function element(id) { if (!elements.has(id)) elements.set(id, { hidden: true, open: true,
    addEventListener(name, fn) { this[name] = fn; }, removeAttribute() { delete this.src; } }); return elements.get(id); }
  const ui = installComputerPreviewUI({ api: { clearComputerPreview: () => new Promise(resolve => { reply = resolve; }) },
    element, now: () => 1000, setTimer: () => null, clearTimer() {} });
  ui.status('running'); ui.accept({ seq: 1, active: true, ...observation, expiresAtMs: 5000 });
  const clearing = element('clear-computer-observation').click();
  ui.accept({ seq: 2, active: true, ...observation, expiresAtMs: 5000 });
  assert.equal(element('computer-observation-image').src, undefined);
  reply({ seq: 3, active: false }); await clearing;
  ui.accept({ seq: 2, active: true, ...observation, expiresAtMs: 5000 }); assert.equal(element('computer-observation-image').src, undefined);
  ui.accept({ seq: 4, active: true, ...observation, expiresAtMs: 5000 }); assert.equal(element('computer-observation-image').src, observation.dataUrl); ui.release();
});
test('preview is one bounded JPEG and termination/expiry advances sequence, never stores grant/control metadata', () => {
  let time = 1000; const events = []; const store = createComputerTaskPreview({ now: () => time, publish: p => events.push(p), setTimer: () => null, clearTimer: () => {} });
  const first = store.issue({ ...observation, token: 'private', controlText: 'private' }, { expiresAtMs: 60000, step: 2 });
  assert.equal(first.expiresAtMs, 16000); assert.doesNotMatch(JSON.stringify(first), /private|token|controlText/);
  const second = store.issue(observation, { expiresAtMs: 7000 }); assert.ok(second.seq > first.seq); assert.equal(store.get().expiresAtMs, 7000);
  time = 7000; assert.equal(store.get().active, false); assert.equal(store.get().dataUrl, undefined);
  assert.ok(events.at(-1).seq > second.seq);
});
test('preview rejects tool-result URL injection, malformed JPEG, oversize and expired images', () => {
  const store = createComputerTaskPreview();
  for (const dataUrl of ['file:///private.png', 'https://model.example/private.png', 'data:image/png;base64,aA==', 'data:image/jpeg;base64,aA==', 'data:image/jpeg;base64,' + 'A'.repeat(710000)]) {
    assert.equal(store.issue({ ...observation, dataUrl }, { expiresAtMs: Date.now() + 60000 }).active, false);
  }
  assert.equal(store.issue(observation, { expiresAtMs: Date.now() - 1 }).active, false);
});
test('renderer decodes only expanded latest preview and clears source on fold, pause, terminal and expiry', () => {
  const elements = new Map(), timers = [];
  function element(id) { if (!elements.has(id)) elements.set(id, { hidden: true, open: false,
    addEventListener(name, fn) { this[name] = fn; }, removeAttribute() { delete this.src; } }); return elements.get(id); }
  const ui = installComputerPreviewUI({ api: { onComputerPreview() {} }, element, now: () => 1000, setTimer: fn => { timers.push(fn); }, clearTimer() {} });
  ui.status('running'); ui.accept({ seq: 1, active: true, ...observation, expiresAtMs: 5000 });
  assert.equal(element('computer-observation-image').src, undefined);
  element('computer-observation-details').open = true; element('computer-observation-details').toggle();
  assert.equal(element('computer-observation-image').src, observation.dataUrl);
  ui.status('paused'); assert.equal(element('computer-observation-image').src, undefined);
  ui.accept({ seq: 2, active: true, ...observation, expiresAtMs: 5000 }); assert.equal(element('computer-observation-image').src, undefined);
  ui.status('running'); ui.accept({ seq: 3, active: true, ...observation, expiresAtMs: 5000 }); timers.at(-1)();
  assert.equal(element('computer-observation-image').src, undefined);
  ui.accept({ seq: 2, active: true, ...observation, expiresAtMs: 5000 }); assert.equal(element('computer-observation-image').src, undefined);
  ui.release();
});
test('watch packets are bounded read-only geometry and helper has no injection/activation API', async () => {
  assert.equal(normalizeOverlayState({ ok: true, ...native }).dpi, 96);
  assert.equal(normalizeOverlayState({ ok: true, ...native, dpi: 9999 }), null);
  const text = fs.readFileSync(require.resolve('./windows-overlay-watch.ps1'), 'utf8');
  assert.doesNotMatch(text, /SendInput|SetCursorPos|SetForegroundWindow|ShellExecute|CreateProcess/);
  let received, killed = 0, failed = 0;
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
  child.stdin = new EventEmitter(); child.stdin.end = value => { received = JSON.parse(value); queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ ok: true, ...native }) + '\n')); };
  child.kill = () => killed++;
  const watch = watchOverlayTarget(binding, Date.now() + 50000, { onState: () => {}, onFailure: () => failed++, spawnImpl: (_binary, args, options) => {
    assert.equal(options.windowsHide, true); assert.equal(options.shell, undefined); assert.equal(args.includes(binding.title), false); return child; } });
  assert.equal(await watch.ready, true); assert.deepEqual(Object.keys(received).sort(), ['handle','maxDurationMs','processId','titleBase64']);
  child.stdout.emit('data', 'x'.repeat(17000)); assert.equal(failed, 1); assert.equal(killed, 1);
});
test('the decoration watcher judges a window by handle, process and destroy events, never by its caption', () => {
  // 真机证据：run 854837f77bea 在 05:08:21.786 更新标题（记事本加 "*"）后 5ms 就收到了
  // pause_state reason=window_refresh；装饰监视器把「标题不再等于绑定时标题」当成 alive=false，
  // 而 desktop/computer-overlay.js 的 changed 只看 alive/visible/foreground/locked/几何/dpi，
  // 于是这条伪死信号经 main.js 的 onTargetChanged 触发了续约与暂停，任务卡在 paused。
  const text = fs.readFileSync(require.resolve('./windows-overlay-watch.ps1'), 'utf8');
  const aliveLine = text.split(/\r?\n/).find(line => line.trim().startsWith('$alive='));
  assert.ok(aliveLine, 'watcher 必须有一条显式的存活判据');
  assert.match(aliveLine, /IsWindow\(\$handle\)/); assert.match(aliveLine, /Pid\(\$handle\) -eq \$payload\.processId/);
  assert.match(aliveLine, /Destroyed/);
  assert.doesNotMatch(aliveLine, /Title\(|titleBase64|\$title/, '标题是显示文本，不是存活证据；编辑器的 "*" 变的是标题，不是窗口');
  assert.match(text, /-not \[WhaleOverlayRead\]::Destroyed/); assert.match(text, /SetWinEventHook\(0x8000,0x8001/);
  assert.match(text, /if \(-not \$alive -or \$locked\) \{ break \}/);
});
test('preview IPC refuses foreign/iframe readers before dependencies; inactive task cannot return image', async () => {
  const handlers = new Map(); let reads = 0, clears = 0;
  const context = { ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, isTrustedMainFrame: e => e.trusted,
    isTrustedPetFrame: () => false,
    activeComputerAssist: null, activeComputerWebTask: null, systemScreenLocked: false, quitting: false,
    computerTaskPreview: { get: () => { reads++; return observation; }, clear: () => { clears++; return { active: false }; } } };
  require('./ipc-computer').registerComputerIpc(context.ipcMain, context);
  for (const handler of handlers.values()) {
    const refused = await handler({ trusted: false });
    assert.ok(refused === false || refused.ok === false, 'every computer IPC must refuse an untrusted frame');
  }
  assert.equal(reads + clears, 0); assert.equal(handlers.get('computer:task-preview')({ trusted: true }).active, false);
  assert.equal(reads, 0);
  context.activeComputerWebTask = { current: () => true };
  handlers.get('computer:task-preview')({ trusted: true }); assert.equal(reads, 1);
  context.systemScreenLocked = true;
  assert.equal(handlers.get('computer:task-preview')({ trusted: true }).active, false); assert.equal(reads, 1);
});
test('production capture/input/UIA paths use decoration suspension and both window enumerators exclude own layer', async () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8');
  const captureSource = fs.readFileSync(require.resolve('./computer-window-capture'), 'utf8');
  const captureWrapper = sliceBetween(captureSource, 'async function captureComputerWindowObservation(', 'function padComputerObservation(');
  assert.match(captureWrapper, /return deps\.computerOverlay\.withoutDecoration\(async \(\) =>/);
  // 模块把实现取成 captureRaw（deps 可注入替身，不注入时用模块内实现）。
  assert.match(captureWrapper, /const captureRaw = deps\.captureComputerWindowObservationRaw \|\| captureComputerWindowObservationRaw;/);
  assert.match(captureWrapper, /await captureRaw\(/);
  // Behaviour instead of source text: the raw helper has to run while the overlay is
  // suspended, and the overlay has to come back when it returns.
  const inputWrapper = sliceFunction(source, 'async function runWindowsInputScript(');
  const depth = [], seen = [];
  const scope = { activeComputerAssist: null, activeDesktopToolRequest: null,
    computerOverlay: { withoutDecoration: async fn => { depth.push(1); try { return await fn(); } finally { depth.pop(); } } },
    runWindowsInputScriptRaw: async mode => { seen.push([mode, depth.length]); return { ok: true }; },
    logComputerDiagnostic: () => {}, nativeHitDiagnostic: () => null };
  vm.runInNewContext(inputWrapper, scope);
  const nativeReceipt = await scope.runWindowsInputScript('inspect', {}, {});
  assert.deepEqual(seen, [['inspect', 1]], 'the helper ran outside the decoration suspension');
  assert.equal(depth.length, 0, 'the overlay was left suspended');
  assert.equal(nativeReceipt.ok, true);
  const approvalSource = fs.readFileSync(require.resolve('./desktop-tool-approval'), 'utf8');
  assert.ok(approvalSource.indexOf('await deps.computerOverlay.withoutDecoration(() => deps.performUiaActionRequest') >= 0, 'the UIA path must suspend the overlay too');
  // 两个窗口枚举器现在分居两处：可检窗口源随输入支撑搬进 desktop/computer-input-support.js
  // （批次 4 第二十三刀，源码里的依赖名前缀是 deps.），main.js 里还剩另一个。两边一起数。
  const supportSource = fs.readFileSync(require.resolve('./computer-input-support'), 'utf8');
  const windowsEnumerator = /\.\.\.(?:deps\.)?computerOverlay\.windows\(\)\.map\((?:deps\.)?getWindowHandleString\)/g;
  assert.equal((source.match(windowsEnumerator) || []).length, 1, 'main.js keeps one own-layer-free enumerator');
  assert.equal((supportSource.match(windowsEnumerator) || []).length, 1, 'the moved enumerator still excludes the own layer');
  assert.equal(build.extraResources.some(r => r.from === 'desktop/windows-overlay-watch.ps1' && r.to === r.from), true);
});

test('overlay layout tolerates DIP round-trip drift scaled to the display, and still refuses real drift', () => {
  const scaled = drift => ({ toDipRect: r => ({ x: Math.round(r.x / 2), y: Math.round(r.y / 2), width: Math.round(r.width / 2), height: Math.round(r.height / 2) }),
    toPhysicalRect: r => ({ x: Math.round(r.x * 2) + drift, y: Math.round(r.y * 2), width: Math.round(r.width * 2), height: Math.round(r.height * 2) }),
    workArea: { x: 0, y: 0, width: 4000, height: 2000 } });
  const wide = { x: 1514, y: 543, width: 1509, height: 991 };
  // 1.75 缩放下 screenToDipRect 仍按主屏比例换算，4px 往返误差是正常的（真机 run 84a47a1049b2）。
  assert.ok(overlayLayout(wide, scaled(4)), 'drift 4 at scale 2 must still lay out');
  assert.equal(overlayLayoutFailure(wide, scaled(4)), '');
  assert.equal(overlayLayout(wide, scaled(5)), null);
  const detail = overlayLayoutFailure(wide, scaled(5));
  assert.match(detail, /round_trip_drift=5>tolerance=4/, detail);
  assert.match(detail, /physical=1514,543 1509x991/, detail);
  assert.equal(overlayLayoutFailure({ x: 0, y: 0, width: 0, height: 10 }, scaled(0)), 'physical_rect_invalid');
  assert.equal(overlayLayoutFailure(wide, { ...scaled(0), workArea: null }), 'work_area_invalid');
});

test('a rejected overlay layout hands the failing criterion to the log dependency', () => {
  const overlaySource = fs.readFileSync(require.resolve('./computer-overlay'), 'utf8');
  assert.ok(overlaySource.includes("const layoutFailure = overlayLayoutFailure(row.native.windowRect, layoutDeps);"));
  assert.ok(overlaySource.includes("deps.log && deps.log('Computer overlay layout rejected', layoutFailure)"));
  const mainSource = fs.readFileSync(require.resolve('./main'), 'utf8');
  assert.ok(mainSource.includes('  log, // 高亮框布局被拒时把具体是哪一条判据写进 desktop.log'));
  // 这句「布局被拒」的用户可见提示跟着「继续」的续跑函数一起搬进了 desktop/computer-resume.js，
  // 判据仍然只写在一个地方，只是不再在 main.js 里。
  const resumeSource = fs.readFileSync(require.resolve('./computer-resume'), 'utf8');
  assert.ok(resumeSource.includes('窗口跨两块缩放不同的屏幕时最容易出现'));
});
