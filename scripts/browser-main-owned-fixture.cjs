'use strict';
// Test-only source wiring: execute the actual main constructor/callbacks, not a
// second host configuration. Electron window/dialog/IPC and renderer DOM remain
// explicit substitutes. Nothing is launched simply by importing this module.
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), { createRequire } = require('node:module');
const mainPath = require.resolve('../desktop/main');
const mainRequire = createRequire(mainPath);
const { createWebTaskHost } = require('../desktop/computer-web-task-host');
const { createWebCoordinator } = require('../desktop/computer-web-coordinator');
const { createSiteTransactionConfirmer } = require('../desktop/computer-web-site-confirmation');
const { installPublicPlanUI, normalize } = require('../ui/computer-public-plan-ui');

function rendererFixture() {
  const elements = new Map(); let listener;
  const node = () => ({ hidden: true, textContent: '', children: [], append(...rows) { this.children.push(...rows); },
    replaceChildren() { this.children = []; } });
  const element = id => { if (!elements.has(id)) elements.set(id, node()); return elements.get(id); };
  const ui = installPublicPlanUI({ element, document: { createElement: node }, api: {
    onComputerWebTaskView(fn) { listener = fn; return () => { listener = null; }; },
    computerWebTaskView: async () => ({ ok: true, view: null }),
  } });
  return { element, ui, emit(value) { if (value !== null) assert(normalize(value), 'main IPC view must satisfy the actual renderer'); listener(value); } };
}

function mainHostFixture({ driver, backend, manifest = null, show, readTransport = null } = {}) {
  assert(driver && backend && typeof show === 'function');
  assert(!(manifest && readTransport), 'business transport must use actual main TLS mapping, never a mock response');
  const renderer = rendererFixture(), views = [], statuses = [], logs = [], dialogs = [];
  let deps, host, focused = 0, tlsConnections = 0;
  const context = {
    process: { argv: ['electron', '.', ...(manifest ? ['--synthetic-business-fixture', 'owned-public-manifest'] : [])] },
    app: { isPackaged: false }, ISOLATED_TEST_PROFILE: true,
    ISOLATED_TEST_VARIANT: manifest ? 'personal-web-synthetic' : 'personal-web',
    PERSONAL_WEB_RUNTIME_CONFIG: { mode: 'personal-test', browserVisibility: 'background' },
    computerSemanticRuntime: driver, computerSemanticCurrent: () => true,
    backendReady: true, appToken: backend.token, backend: { pid: Number(backend.epoch) }, hasExited: () => false, BASE_URL: backend.origin,
    computerNativeDialogDepth: 0, computerOwnedDraftHost: { isBusy: () => false },
    activeComputerAssist: null, activeScreenAssistRun: null, screenAnalysisRequestInProgress: false,
    activeComputerTargetCapture: null, computerStartupFocusInProgress: false, uiaActionInProgress: false,
    uiaScanInProgress: false, screenCaptureInProgress: false, tray: null,
    mainWindow: { isDestroyed: () => false, isMinimized: () => false, show() {}, focus() { focused++; },
      webContents: { send(channel, value) { assert.equal(channel, 'computer:web-task-view'); views.push(value); renderer.emit(value); } } },
    dialog: { showMessageBox: async (_window, options) => {
      assert.equal(options.defaultId, 1); assert.equal(options.cancelId, 1); dialogs.push(options);
      return show(options, () => host);
    } },
    computerClarifications: { ask: async () => { throw Error('known owned task must not ask for already supplied information'); } },
    session: { defaultSession: { resolveProxy: async () => { throw Error('owned probe must never query system proxy or public network'); } } },
    log: value => logs.push(value), publishComputerAssistStatus: (...args) => statuses.push(args),
    createWebCoordinator, createSiteTransactionConfirmer,
    createWebTaskHost(value) {
      deps = value;
      // A uses synthetic HTML instead of public Bing traffic; B has NO override.
      host = createWebTaskHost(readTransport ? { ...value, transportDependencies: readTransport } : value); return host;
    },
    require: name => name === 'node:fs' ? { readFileSync(file) { assert.equal(file, 'owned-public-manifest'); return JSON.stringify(manifest); } }
      : name === 'node:tls' ? { connect(options) {
        assert(options.socket, 'owned main TLS must use its already verified loopback CONNECT socket');
        assert.equal(options.host, undefined); assert.equal(options.port, undefined); assert.equal(options.rejectUnauthorized, true);
        tlsConnections++; return mainRequire(name).connect(options);
      } } : mainRequire(name),
  };
  const source = fs.readFileSync(mainPath, 'utf8');
  const begin = source.indexOf('const syntheticFixtureIndex ='), end = source.indexOf('const computerV2Entry =');
  assert(begin >= 0 && end > begin);
  vm.runInNewContext(source.slice(begin, end), context, { filename: mainPath, timeout: 2000 });
  return { host, deps, renderer, views, statuses, logs, dialogs, nativeDepth: () => context.computerNativeDialogDepth,
    focused: () => focused, tlsConnections: () => tlsConnections };
}
module.exports = { mainHostFixture, rendererFixture };
