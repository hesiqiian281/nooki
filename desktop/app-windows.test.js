'use strict';
// desktop/app-windows.js holds createMainWindow / createPetWindow / createTray and never
// requires electron: every window, tray and menu surface arrives through the injected deps.
// The fakes below are therefore the whole runtime. Each test counts the calls that prove the
// normal path ran before it asserts the guarded branch next to it, so a flipped condition
// (if (deps.quitting) instead of if (!deps.quitting), or an idempotency check that became
// if (false)) turns into a red test instead of a silently green suite.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { createAppWindows } = require('./app-windows');

const BASE_URL = 'http://127.0.0.1:18080';
const PET_URL = 'http://127.0.0.1:18080/pet';
const WORKBENCH_HTML = path.resolve(__dirname, '..', 'ui', 'index.html');
const PRELOAD_JS = path.join(__dirname, 'preload.js');
const NAPCAT_ORIGIN = 'http://127.0.0.1:6099';
const NAPCAT_WEBUI = NAPCAT_ORIGIN + '/webui';
const isNapcatWebui = (url) => url.startsWith(NAPCAT_ORIGIN);

// The eight slots app-windows.js assigns and later reads back. They are real accessors here,
// so a test can prove the pair is wired: a write from the factory must be visible to the next
// read, and a write from the test must be visible to the factory.
const STATE_SLOTS = [
  'mainWindow', 'quitting', 'activePetDragSession', 'petMenuOpen',
  'petMenuOverlay', 'petMenuSide', 'petWindow', 'tray',
];

function createTrace() {
  const entries = [];
  const trace = (name) => {
    entries.push(name);
    return name;
  };
  trace.entries = entries;
  trace.count = (name) => entries.filter((entry) => entry === name).length;
  return trace;
}

function createFakeWebContents(trace) {
  const handlers = new Map();
  const sent = [];
  const contents = {
    loadingMainFrame: false,
    windowOpenHandler: null,
    handlers,
    sent,
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
      return contents;
    },
    once(event, handler) {
      return contents.on(event, handler);
    },
    send(channel, ...args) {
      sent.push({ channel, args });
      trace('send:' + channel);
    },
    isLoadingMainFrame() {
      return contents.loadingMainFrame;
    },
    setWindowOpenHandler(handler) {
      contents.windowOpenHandler = handler;
    },
    fire(event, ...args) {
      for (const handler of handlers.get(event) || []) handler(...args);
    },
  };
  return contents;
}

function createFakeWindow(options, trace) {
  const handlers = new Map();
  const win = {
    options,
    webContents: createFakeWebContents(trace),
    destroyed: false,
    shown: 0,
    focused: 0,
    hidden: 0,
    loadFileCalls: [],
    loadURLCalls: [],
    ignoreMouseEvents: [],
    handlers,
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
      return win;
    },
    once(event, handler) {
      return win.on(event, handler);
    },
    show() {
      win.shown += 1;
    },
    focus() {
      win.focused += 1;
    },
    hide() {
      win.hidden += 1;
    },
    isDestroyed() {
      return win.destroyed;
    },
    loadFile(file) {
      win.loadFileCalls.push(file);
    },
    loadURL(url) {
      win.loadURLCalls.push(url);
    },
    setIgnoreMouseEvents(ignore, extra) {
      win.ignoreMouseEvents.push([ignore, extra]);
    },
    fire(event, ...args) {
      for (const handler of handlers.get(event) || []) handler(...args);
    },
  };
  return win;
}

function createFakeBrowserWindow(created, trace) {
  function BrowserWindow(options) {
    trace('new BrowserWindow');
    const win = createFakeWindow(options, trace);
    created.push(win);
    return win;
  }
  BrowserWindow.created = created;
  return BrowserWindow;
}

function createFakeTray(created, trace) {
  function Tray(icon) {
    trace('new Tray');
    const handlers = new Map();
    const tray = {
      icon,
      tooltips: [],
      contextMenus: [],
      handlers,
      on(event, handler) {
        if (!handlers.has(event)) handlers.set(event, []);
        handlers.get(event).push(handler);
        return tray;
      },
      setToolTip(text) {
        tray.tooltips.push(text);
      },
      setContextMenu(menu) {
        tray.contextMenus.push(menu);
      },
      fire(event, ...args) {
        for (const handler of handlers.get(event) || []) handler(...args);
      },
    };
    created.push(tray);
    return tray;
  }
  Tray.created = created;
  return Tray;
}

function makeHarness(overrides = {}) {
  const trace = createTrace();
  const windows = [];
  const trays = [];
  const state = {
    mainWindow: null,
    quitting: false,
    activePetDragSession: null,
    petMenuOpen: false,
    petMenuOverlay: false,
    petMenuSide: 'right',
    petWindow: null,
    tray: null,
  };
  const calls = {
    log: [],
    invalidate: 0,
    revoke: 0,
    clearCapture: 0,
    cancelAssist: [],
    cancelTool: [],
    restore: [],
    openExternal: [],
    quit: 0,
    fileIcon: [],
    menuBuilt: 0,
    petBoundsArea: null,
  };
  const trayMenu = { id: 'injected-tray-menu' };
  const fileIcon = { id: 'injected-file-icon' };
  const app = {
    quit() {
      calls.quit += 1;
    },
    async getFileIcon(execPath, options) {
      calls.fileIcon.push({ execPath, options });
      return fileIcon;
    },
  };
  const deps = {
    BASE_URL,
    PET_URL,
    BrowserWindow: createFakeBrowserWindow(windows, trace),
    Tray: createFakeTray(trays, trace),
    app,
    activeComputerAssist: null,
    computerV2Entry: { isBusy: () => false },
    computerOwnedDraftHost: {
      invalidate() {
        calls.invalidate += 1;
        trace('computerOwnedDraftHost.invalidate');
      },
    },
    revokePetPresentation() {
      calls.revoke += 1;
      trace('revokePetPresentation');
    },
    clearActiveScreenCapture() {
      calls.clearCapture += 1;
      trace('clearActiveScreenCapture');
    },
    cancelComputerAssist(reason) {
      calls.cancelAssist.push(reason);
    },
    cancelActiveDesktopToolRequest(reason) {
      calls.cancelTool.push(reason);
      trace('cancelActiveDesktopToolRequest:' + reason);
    },
    log(...args) {
      calls.log.push(args.join(' '));
    },
    isNapcatWebuiUrl: () => false,
    shell: {
      openExternal(url) {
        calls.openExternal.push(url);
        return Promise.resolve();
      },
    },
    petClickThrough: false,
    ignorePetMoveReactionUntil: 0,
    preferredPetDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
    petWindowBounds(area) {
      calls.petBoundsArea = area;
      return { x: area.width - 300, y: area.height - 300, width: 260, height: 260 };
    },
    restoreDeferredWindows(payload) {
      calls.restore.push(payload);
      trace('restoreDeferredWindows');
    },
    getPetPresentation: () => ({ activity: 'idle' }),
    preferences: { closeBehavior: 'close' },
    buildTrayMenu() {
      calls.menuBuilt += 1;
      return trayMenu;
    },
    path: {
      join(...parts) {
        return path.join(...parts);
      },
      resolve(...parts) {
        return path.resolve(...parts);
      },
    },
    pathToFileURL(file) {
      return pathToFileURL(file);
    },
  };
  for (const slot of STATE_SLOTS) {
    Object.defineProperty(deps, slot, {
      enumerable: true,
      configurable: true,
      get() {
        return state[slot];
      },
      set(value) {
        state[slot] = value;
      },
    });
  }
  Object.assign(deps, overrides);
  return { deps, state, calls, trace, trayMenu, fileIcon, windows, trays, api: createAppWindows(deps) };
}

function closeEvent() {
  const event = {
    prevented: 0,
    preventDefault() {
      event.prevented += 1;
    },
  };
  return event;
}

function navigationEvent(url, isMainFrame = false) {
  const event = {
    url,
    isMainFrame,
    prevented: 0,
    preventDefault() {
      event.prevented += 1;
    },
  };
  return event;
}

function sentChannels(contents) {
  return contents.sent.map((entry) => entry.channel);
}

test('building the factory takes no dependency value at all', () => {
  const harness = makeHarness();
  const reads = [];
  const spy = new Proxy(harness.deps, {
    get(target, property, receiver) {
      reads.push(String(property));
      return Reflect.get(target, property, receiver);
    },
  });
  const api = createAppWindows(spy);
  assert.deepEqual(Object.keys(api).sort(), ['createMainWindow', 'createPetWindow', 'createTray']);
  assert.deepEqual(reads, [], 'main.js slots must stay untouched until a window is actually built');
  // The proxy is not vacuous: calling a function does reach through it.
  api.createMainWindow();
  assert.ok(reads.includes('BrowserWindow'), 'reads went through the proxy: ' + reads.join(','));
});

test('createMainWindow builds the workbench window from the injected BrowserWindow', () => {
  const harness = makeHarness();
  harness.api.createMainWindow();
  assert.equal(harness.windows.length, 1, 'exactly one window is constructed');
  assert.equal(harness.trace.count('new BrowserWindow'), 1);
  const win = harness.windows[0];
  assert.equal(harness.deps.mainWindow, win, 'the injected mainWindow slot holds the new window');
  assert.equal(harness.state.mainWindow, win);
  assert.equal(win.options.width, 1280);
  assert.equal(win.options.height, 820);
  assert.equal(win.options.minWidth, 900);
  assert.equal(win.options.minHeight, 620);
  assert.equal(win.options.show, false);
  assert.equal(win.options.title, '栖隅 · Nooki');
  assert.equal(win.options.backgroundColor, '#0d1117');
  assert.deepEqual(win.options.webPreferences, {
    preload: PRELOAD_JS,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
  });
  assert.deepEqual(win.loadFileCalls, [WORKBENCH_HTML], 'the injected path.resolve decides the file');
  win.fire('ready-to-show');
  assert.equal(win.shown, 1, 'ready-to-show shows the window');
});

test('the workbench hide handler invalidates the computer draft host first', () => {
  const harness = makeHarness();
  harness.api.createMainWindow();
  const win = harness.windows[0];
  harness.trace.entries.length = 0;
  win.fire('hide');
  assert.equal(harness.calls.invalidate, 1, 'the hide path really runs the invalidate call');
  assert.equal(harness.trace.entries[0], 'computerOwnedDraftHost.invalidate',
    'invalidate must be the first thing the hide handler does, got: ' + harness.trace.entries.join(','));
  assert.equal(harness.trace.entries[1], 'revokePetPresentation');
  assert.equal(harness.calls.revoke, 1);
  assert.equal(harness.calls.clearCapture, 1);
  assert.deepEqual(harness.calls.cancelTool, ['main_window_hidden']);
  assert.deepEqual(sentChannels(win.webContents), ['pet:presentation-revoked', 'screen:cleared']);
});

test('a destroyed workbench is no longer sent the screen:cleared event on hide', () => {
  const harness = makeHarness();
  harness.api.createMainWindow();
  const win = harness.windows[0];
  win.destroyed = true;
  win.fire('hide');
  assert.equal(harness.calls.invalidate, 1, 'the normal path still runs on a destroyed window');
  assert.deepEqual(sentChannels(win.webContents), ['pet:presentation-revoked'],
    'screen:cleared is guarded by isDestroyed');
});

test('the workbench closed handler invalidates, revokes and clears the mainWindow slot', () => {
  const harness = makeHarness();
  harness.api.createMainWindow();
  const win = harness.windows[0];
  win.fire('closed');
  assert.equal(harness.calls.invalidate, 1, 'closed really invalidates the draft host');
  assert.equal(harness.calls.revoke, 1);
  assert.equal(harness.calls.clearCapture, 1);
  assert.equal(harness.deps.mainWindow, null, 'the mainWindow setter really writes the shared slot');
  assert.equal(harness.state.mainWindow, null);
});

test('a close while the app is not quitting is deflected into a hide', () => {
  const harness = makeHarness();
  harness.api.createMainWindow();
  const win = harness.windows[0];
  const event = closeEvent();
  win.fire('close', event);
  assert.equal(event.prevented, 1, 'not quitting means the close is cancelled');
  assert.equal(win.hidden, 1, 'and the workbench is hidden instead');
  assert.equal(harness.calls.quit, 0);
  assert.equal(harness.deps.quitting, false);
});

test('a close with the exit behavior flips the shared quitting flag and quits', () => {
  const harness = makeHarness({ preferences: { closeBehavior: 'exit' } });
  harness.api.createMainWindow();
  const win = harness.windows[0];
  const event = closeEvent();
  win.fire('close', event);
  assert.equal(event.prevented, 1, 'the exit path still cancels the native close');
  assert.equal(harness.deps.quitting, true, 'the setter and the getter are the same slot');
  assert.equal(harness.state.quitting, true);
  assert.equal(harness.calls.quit, 1);
  assert.equal(win.hidden, 0, 'the exit path never hides the window');
});

test('a close while quitting is already set passes straight through', () => {
  const harness = makeHarness({ quitting: true });
  harness.api.createMainWindow();
  const win = harness.windows[0];
  const event = closeEvent();
  win.fire('close', event);
  assert.equal(event.prevented, 0, 'a quitting app must let the close happen');
  assert.equal(win.hidden, 0);
  assert.equal(harness.calls.quit, 0);
  assert.equal(harness.deps.quitting, true, 'the factory reads the slot it was handed');
});

test('the workbench denies every popup and only hands https or NapCat links to the shell', () => {
  const harness = makeHarness({ isNapcatWebuiUrl: isNapcatWebui });
  harness.api.createMainWindow();
  const win = harness.windows[0];
  const handler = win.webContents.windowOpenHandler;
  assert.equal(typeof handler, 'function', 'setWindowOpenHandler was registered');
  assert.deepEqual(handler({ url: 'https://example.com/console' }), { action: 'deny' });
  assert.deepEqual(handler({ url: NAPCAT_WEBUI }), { action: 'deny' });
  assert.deepEqual(handler({ url: BASE_URL + '/console' }), { action: 'deny' });
  assert.deepEqual(harness.calls.openExternal, ['https://example.com/console', NAPCAT_WEBUI],
    'a plain http console link is denied without being opened outside');
});

test('will-navigate keeps the workbench on its own file', () => {
  const harness = makeHarness();
  harness.api.createMainWindow();
  const contents = harness.windows[0].webContents;
  assert.equal(contents.handlers.get('will-navigate').length, 1, 'will-navigate is registered on webContents');
  const allowed = navigationEvent(pathToFileURL(WORKBENCH_HTML).href);
  contents.fire('will-navigate', allowed, allowed.url);
  assert.equal(allowed.prevented, 0, 'the workbench file itself is allowed');
  const blocked = navigationEvent('https://example.com/elsewhere');
  contents.fire('will-navigate', blocked, blocked.url);
  assert.equal(blocked.prevented, 1, 'anything else is prevented');
});

test('embedded console frames allow the console origin and punt the rest outward', () => {
  const harness = makeHarness({ isNapcatWebuiUrl: isNapcatWebui });
  harness.api.createMainWindow();
  const win = harness.windows[0];
  const contents = win.webContents;

  const mainFrame = navigationEvent('https://example.com/x', true);
  contents.fire('will-frame-navigate', mainFrame);
  assert.equal(mainFrame.prevented, 0, 'the main frame is left to will-navigate');

  const sameOrigin = navigationEvent(BASE_URL + '/console');
  contents.fire('will-frame-navigate', sameOrigin);
  assert.equal(sameOrigin.prevented, 0, 'the embedded console origin stays inside');

  const external = navigationEvent('https://example.com/docs');
  contents.fire('will-frame-navigate', external);
  assert.equal(external.prevented, 1);
  assert.ok(harness.calls.openExternal.includes('https://example.com/docs'));

  const napcat = navigationEvent(NAPCAT_WEBUI);
  contents.fire('will-frame-navigate', napcat);
  assert.equal(napcat.prevented, 1);
  assert.ok(harness.calls.openExternal.includes(NAPCAT_WEBUI));
  assert.ok(harness.calls.log.some((line) => line.includes('Opened the configured NapCat WebUI')),
    'the napcat open is logged: ' + harness.calls.log.join(' | '));

  const plain = navigationEvent('http://example.com/plain');
  contents.fire('will-frame-navigate', plain);
  assert.equal(plain.prevented, 1);
  assert.equal(harness.calls.openExternal.includes('http://example.com/plain'), false,
    'a non https link is blocked instead of opened');
  assert.ok(harness.calls.log.some((line) => line.includes('Blocked unexpected embedded console navigation')));

  const broken = navigationEvent('http://[not a url');
  contents.fire('will-frame-navigate', broken);
  assert.equal(broken.prevented, 1, 'an unparsable url is prevented outright');
});

test('a workbench renderer reload invalidates the draft host and cancels a running assist', () => {
  const harness = makeHarness({ activeComputerAssist: { id: 'assist-1' } });
  harness.api.createMainWindow();
  const contents = harness.windows[0].webContents;
  contents.loadingMainFrame = true;
  contents.fire('did-start-loading');
  assert.equal(harness.calls.invalidate, 1);
  assert.deepEqual(harness.calls.cancelAssist, ['renderer_reloaded']);
  contents.loadingMainFrame = false;
  contents.fire('did-start-loading');
  assert.equal(harness.calls.invalidate, 1, 'a subframe load does not touch the draft host');
  assert.deepEqual(harness.calls.cancelAssist, ['renderer_reloaded'], 'and cancels nothing');
});

test('a gone renderer process invalidates, revokes and cancels the assist', () => {
  const harness = makeHarness({ activeComputerAssist: { id: 'assist-2' } });
  harness.api.createMainWindow();
  harness.windows[0].webContents.fire('render-process-gone');
  assert.equal(harness.calls.invalidate, 1);
  assert.equal(harness.calls.revoke, 1);
  assert.deepEqual(harness.calls.cancelAssist, ['renderer_gone']);
});

test('createPetWindow builds one frameless pet window from the injected display bounds', () => {
  const harness = makeHarness();
  harness.api.createPetWindow();
  assert.equal(harness.windows.length, 1, 'exactly one pet window is constructed');
  const win = harness.windows[0];
  assert.equal(harness.deps.petWindow, win, 'the injected petWindow slot holds the new window');
  assert.deepEqual(harness.calls.restore, [{ refreshLockState: true }],
    'deferred windows are restored on the create path too');
  assert.deepEqual(harness.calls.petBoundsArea, { x: 0, y: 0, width: 1920, height: 1040 });
  assert.equal(win.options.x, 1620);
  assert.equal(win.options.y, 740);
  assert.equal(win.options.width, 260);
  assert.equal(win.options.height, 260);
  assert.equal(win.options.frame, false);
  assert.equal(win.options.transparent, true);
  assert.equal(win.options.backgroundColor, '#00000000');
  assert.equal(win.options.alwaysOnTop, true);
  assert.equal(win.options.skipTaskbar, true);
  assert.equal(win.options.resizable, false);
  assert.equal(win.options.hasShadow, false);
  assert.deepEqual(win.options.webPreferences, {
    preload: PRELOAD_JS,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
  });
  assert.deepEqual(win.loadURLCalls, [PET_URL]);
});

test('an existing live pet window is reused instead of rebuilt', () => {
  const harness = makeHarness();
  harness.api.createPetWindow();
  const first = harness.windows[0];
  harness.api.createPetWindow();
  assert.equal(harness.windows.length, 1, 'no second BrowserWindow for a live pet window');
  assert.equal(harness.trace.count('new BrowserWindow'), 1);
  assert.equal(harness.deps.petWindow, first, 'the slot still points at the same window');
  assert.equal(first.shown, 1, 'the reuse branch really ran and showed it');
  assert.equal(first.focused, 1);
  assert.deepEqual(first.loadURLCalls, [PET_URL], 'the reused window is not reloaded');
  assert.equal(harness.calls.restore.length, 2, 'both calls still restore the deferred windows');
});

test('a destroyed pet window is replaced on the next call', () => {
  const harness = makeHarness();
  harness.api.createPetWindow();
  const first = harness.windows[0];
  const firstNumber = harness.windows.length;
  first.destroyed = true;
  harness.api.createPetWindow();
  assert.equal(harness.windows.length, firstNumber + 1, 'a destroyed window is not reused');
  const second = harness.windows[1];
  assert.notEqual(harness.deps.petWindow, first);
  assert.equal(harness.deps.petWindow, second);
  assert.equal(first.shown, 0, 'the destroyed window is never shown again');
  assert.deepEqual(second.loadURLCalls, [PET_URL]);
});

test('the pet window denies popups and keeps its navigation on the pet url', () => {
  const harness = makeHarness();
  harness.api.createPetWindow();
  const win = harness.windows[0];
  assert.equal(typeof win.webContents.windowOpenHandler, 'function');
  assert.deepEqual(win.webContents.windowOpenHandler({ url: 'https://example.com/x' }), { action: 'deny' });
  const contents = win.webContents;
  assert.equal(contents.handlers.get('will-navigate').length, 1, 'will-navigate is registered on webContents');
  const blocked = navigationEvent('https://example.com/x');
  contents.fire('will-navigate', blocked, blocked.url);
  assert.equal(blocked.prevented, 1);
  const allowed = navigationEvent(PET_URL);
  contents.fire('will-navigate', allowed, allowed.url);
  assert.equal(allowed.prevented, 0, 'the pet url itself is allowed');
});

test('the pet window sends the click-through state once it has finished loading', () => {
  const harness = makeHarness({ petClickThrough: true });
  harness.api.createPetWindow();
  const contents = harness.windows[0].webContents;
  contents.fire('did-finish-load');
  assert.deepEqual(harness.windows[0].ignoreMouseEvents, [[true, { forward: true }]],
    'click-through is armed with forwarding');
  assert.deepEqual(sentChannels(contents), ['pet:click-through-state', 'pet:activity-state']);
  assert.deepEqual(contents.sent[0].args, [true]);
  assert.deepEqual(contents.sent[1].args, [{ activity: 'idle' }]);

  const passive = makeHarness();
  passive.api.createPetWindow();
  const passiveContents = passive.windows[0].webContents;
  passiveContents.fire('did-finish-load');
  assert.deepEqual(passive.windows[0].ignoreMouseEvents, [], 'no click-through without the flag');
  assert.deepEqual(sentChannels(passiveContents), ['pet:click-through-state', 'pet:activity-state']);
  assert.deepEqual(passiveContents.sent[0].args, [false]);
});

test('the pet drag reaction fires once per cooldown and never while click-through', () => {
  const dragged = (harness) => sentChannels(harness.windows[0].webContents)
    .filter((channel) => channel === 'pet:dragged').length;

  const harness = makeHarness();
  harness.api.createPetWindow();
  harness.windows[0].fire('move');
  assert.equal(dragged(harness), 1, 'the first drag sends the reaction');
  harness.windows[0].fire('move');
  assert.equal(dragged(harness), 1, 'a second move inside 1800ms stays silent');

  const clickThrough = makeHarness({ petClickThrough: true });
  clickThrough.api.createPetWindow();
  clickThrough.windows[0].fire('move');
  assert.equal(dragged(clickThrough), 0, 'click-through mode never reacts');

  const suppressed = makeHarness({ ignorePetMoveReactionUntil: Date.now() + 60000 });
  suppressed.api.createPetWindow();
  suppressed.windows[0].fire('move');
  assert.equal(dragged(suppressed), 0, 'a suppressed window never reacts');

  const destroyed = makeHarness();
  destroyed.api.createPetWindow();
  destroyed.windows[0].destroyed = true;
  destroyed.windows[0].fire('move');
  assert.equal(dragged(destroyed), 0, 'a destroyed window never reacts');
});

test('the pet window closed handler releases the drag and menu state it owns', () => {
  const harness = makeHarness();
  harness.api.createMainWindow();
  harness.api.createPetWindow();
  const pet = harness.windows[1];
  const main = harness.windows[0];
  harness.deps.activePetDragSession = { id: 'drag-1' };
  harness.deps.petMenuOpen = true;
  harness.deps.petMenuSide = 'left';
  harness.deps.petMenuOverlay = true;
  pet.fire('closed');
  assert.equal(harness.deps.activePetDragSession, null, 'activePetDragSession setter is wired');
  assert.equal(harness.deps.petMenuOpen, false, 'petMenuOpen setter is wired');
  assert.equal(harness.deps.petMenuSide, 'right', 'petMenuSide setter is wired');
  assert.equal(harness.deps.petMenuOverlay, false, 'petMenuOverlay setter is wired');
  assert.equal(harness.deps.petWindow, null, 'petWindow setter is wired');
  assert.equal(harness.calls.revoke, 1);
  assert.deepEqual(harness.calls.cancelTool, ['pet_window_closed']);
  assert.deepEqual(sentChannels(main.webContents), ['pet:presentation-revoked'],
    'a live workbench is told the presentation is gone');
});

test('createTray uses the injected icon, tooltip and menu builder', async () => {
  const harness = makeHarness();
  await harness.api.createTray();
  assert.equal(harness.trays.length, 1, 'one tray is constructed');
  const tray = harness.trays[0];
  assert.equal(tray.icon, harness.fileIcon, 'the window icon from app.getFileIcon is the tray icon');
  assert.deepEqual(harness.calls.fileIcon, [{ execPath: process.execPath, options: { size: 'small' } }]);
  assert.equal(harness.deps.tray, tray, 'the injected tray slot holds the new tray');
  assert.deepEqual(tray.tooltips, ['栖隅 · Nooki']);
  assert.equal(harness.calls.menuBuilt, 1, 'the menu really came from deps.buildTrayMenu');
  assert.deepEqual(tray.contextMenus, [harness.trayMenu], 'setContextMenu got exactly that menu');
});

test('a failing tray icon logs and leaves the tray slot empty', async () => {
  const harness = makeHarness({
    app: {
      quit() {},
      async getFileIcon() {
        throw new Error('no icon');
      },
    },
  });
  await harness.api.createTray();
  assert.equal(harness.trays.length, 0, 'no tray without an icon');
  assert.equal(harness.deps.tray, null);
  assert.equal(harness.calls.menuBuilt, 0, 'the menu builder is never reached');
  assert.deepEqual(harness.calls.log, ['Could not load tray icon; tray is disabled.']);
});

test('a tray double-click restores the deferred windows and focuses the workbench', async () => {
  const harness = makeHarness();
  harness.api.createMainWindow();
  await harness.api.createTray();
  harness.trays[0].fire('double-click');
  assert.deepEqual(harness.calls.restore, [{ refreshLockState: true }]);
  const main = harness.windows[0];
  assert.equal(main.shown, 1, 'the workbench is shown');
  assert.equal(main.focused, 1, 'and focused');
});

// The workbench hide handler is the third place that has to stop a running computer assist.
// Its own guarded condition (an active assist OR a busy computer-v2 entry) is pinned from both
// sides: the two branches that must cancel, and the case that must not cancel at all.
test('hiding the workbench cancels a running computer assist exactly once with workbench_hidden', () => {
  const harness = makeHarness({ activeComputerAssist: { id: 'assist-hide' } });
  harness.api.createMainWindow();
  const win = harness.windows[0];

  win.fire('hide');

  assert.deepEqual(harness.calls.cancelAssist, ['workbench_hidden'],
    'one call, and the reason is the literal the hide handler passes');
  assert.deepEqual(sentChannels(win.webContents), ['pet:presentation-revoked', 'screen:cleared'],
    'the handler kept going after the cancel, so the call was not a dead tail');
});

test('a busy computer-v2 entry alone still cancels the assist on hide', () => {
  let isBusyCalls = 0;
  const harness = makeHarness({
    activeComputerAssist: null,
    computerV2Entry: {
      isBusy() {
        isBusyCalls += 1;
        return true;
      },
    },
  });
  harness.api.createMainWindow();

  harness.windows[0].fire('hide');

  assert.equal(isBusyCalls, 1, 'the isBusy() arm is consulted exactly once per hide');
  assert.deepEqual(harness.calls.cancelAssist, ['workbench_hidden']);
});

test('hiding the workbench with nothing running cancels no assist at all', () => {
  const harness = makeHarness();
  harness.api.createMainWindow();
  const win = harness.windows[0];

  win.fire('hide');

  assert.equal(harness.calls.invalidate, 1, 'the hide handler really ran');
  assert.deepEqual(sentChannels(win.webContents), ['pet:presentation-revoked', 'screen:cleared']);
  assert.deepEqual(harness.calls.cancelAssist, [], 'no active assist and no busy entry means no call');
  assert.deepEqual(harness.calls.cancelTool, ['main_window_hidden'], 'the neighbouring cancel still runs');
});
