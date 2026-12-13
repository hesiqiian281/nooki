'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { normalizePreferences, DEFAULT_PREFERENCES, readPreferences, writePreferences } = require('./preferences');
const { isTrustedWebContentsFrame } = require('./ipc-trust');
const { normalizeComputerTaskRequest, computerTaskReadiness, computerTaskDiagnostics, taskError } = require('./computer-task-protocol');
const { createComputerTaskState, runComputerTaskDryRun } = require('./computer-task-router.contract');
const { sliceBetween } = require('../scripts/test-slice.cjs');

const intent = (overrides = {}) => ({ protocolVersion: 2, mode: 'operate', task: '在测试窗口填写你好，不保存', ...overrides });
const enabled = { computerAssistV2Enabled: true, computerAssistPolicyVersion: 1 };

test('B6c startup cancellation advertises no additional execution or resource authority', () => {
  const before = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6b-configuration-lifecycle' });
  const after = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6c-session-startup' });
  assert.equal(before.capabilities.boundedSessionStartup, false); assert.equal(after.capabilities.boundedSessionStartup, true);
  for (const [key, value] of Object.entries(before.capabilities)) if (key !== 'boundedSessionStartup') assert.equal(after.capabilities[key], value, key);
  assert.equal(after.canStart, false); assert.equal(after.capabilities.resourceOpening, false);
  assert.equal(after.limits.hardMaxSteps, 40); assert.equal(after.limits.hardMaxDurationSeconds, 600);
});

test('B6b bounded configuration inherits previous capabilities without enabling execution or extending permission', () => {
  const before = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B6a-task-preparation' });
  const after = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B6b-configuration-lifecycle' });
  assert.equal(after.implementationStage, 'B6b-configuration-lifecycle');
  assert.equal(before.capabilities.boundedConfigurationWait, false); assert.equal(after.capabilities.boundedConfigurationWait, true);
  for (const [name, value] of Object.entries(before.capabilities)) if (name !== 'boundedConfigurationWait') assert.equal(after.capabilities[name], value, name);
  assert.equal(after.capabilities.resourceOpening, false); assert.equal(after.capabilities.clipboardTransfer, false);
  assert.equal(after.canStart, false); assert.equal(after.limits.hardMaxSteps, 40); assert.equal(after.limits.hardMaxDurationSeconds, 600);
  assert.equal(computerTaskDiagnostics({ implementationStage: 'B6b-configuration-lifecycle' }).enabled, false);
});

test('B6a bounded preparation advertises no new permissions and inherits limited B5 capabilities', () => {
  const previous = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B5b4-resource-lifecycle' });
  const current = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B6a-task-preparation' });
  assert.equal(current.implementationStage, 'B6a-task-preparation');
  assert.equal(previous.capabilities.boundedTaskPreparation, false); assert.equal(current.capabilities.boundedTaskPreparation, true);
  for (const [name, value] of Object.entries(previous.capabilities)) if (name !== 'boundedTaskPreparation') assert.equal(current.capabilities[name], value, name);
  assert.equal(current.canStart, false); assert.equal(current.capabilities.resourceOpening, false);
  assert.equal(current.capabilities.clipboardTransfer, false); assert.equal(current.limits.hardMaxSteps, 40);
  assert.equal(current.limits.hardMaxDurationSeconds, 600);
  assert.equal(computerTaskDiagnostics({ platform: 'win32', backendReady: true, implementationStage: 'B6a-task-preparation' }).enabled, false);
});

test('B5b4 resource lifecycle diagnostics preserve limited capabilities without arbitrary input/clipboard grant', () => {
  const diagnostic = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B5b4-resource-lifecycle' });
  assert.equal(diagnostic.implementationStage, 'B5b4-resource-lifecycle');
  for (const flag of ['boundedWebConfirmation', 'boundedTextResourceWait', 'webResourceObservation', 'textResourceObservation', 'localTextOpening', 'textTransfer', 'crossApplication', 'ownedPopups']) {
    assert.equal(diagnostic.capabilities[flag], true, flag);
  }
  assert.equal(diagnostic.capabilities.resourceOpening, false); assert.equal(diagnostic.capabilities.clipboardTransfer, false);
  assert.equal(diagnostic.canStart, false); assert.equal(diagnostic.limits.hardMaxSteps, 40); assert.equal(diagnostic.limits.hardMaxDurationSeconds, 600);
});
test('web intent is an exact URL, never an app/input/upload grant', () => {
  const base = { resource: 'web-page-observe', url: 'https://www.microsoft.com/' };
  assert.equal(normalizeComputerTaskRequest(intent(base)).request.url, base.url);
  for (const extra of [{ choiceRef: 'a'.repeat(48) }, { tools: [] }, { observation_only: true },
    { url: 'https://www.microsoft.com/?token=secret' }, { url: 'file:///D:/private.txt' }, { url: 'https://127.0.0.1/' }]) {
    assert.equal(normalizeComputerTaskRequest(intent({ ...base, ...extra })).ok, false);
  }
  assert.equal(normalizeComputerTaskRequest(intent({ url: base.url })).ok, false);
  const diagnostic = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B5b3e-web-observe' });
  assert.equal(diagnostic.capabilities.webResourceObservation, true);
  assert.equal(diagnostic.capabilities.resourceOpening, false);
  const lifecycle = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B5b3f-web-lifecycle' });
  assert.equal(lifecycle.capabilities.webResourceObservation, true); assert.equal(lifecycle.capabilities.boundedWebConfirmation, true);
  assert.equal(lifecycle.capabilities.crossApplication, true); assert.equal(lifecycle.capabilities.resourceOpening, false);
});
test('B5b2e readonly resource is explicit and never advertises arbitrary resource operation', () => {
  assert.equal(normalizeComputerTaskRequest(intent({ resource: 'text-file-observe' })).request.resource, 'text-file-observe');
  for (const extra of [{ choiceRef: 'a'.repeat(48) }, { observation_only: true }, { filePath: 'D:\\file.txt' }, { documentScope: {} }]) {
    assert.equal(normalizeComputerTaskRequest(intent({ resource: 'text-file-observe', ...extra })).ok, false);
  }
  const diagnostic = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B5b2e-observe' });
  assert.equal(diagnostic.capabilities.textResourceObservation, true); assert.equal(diagnostic.capabilities.localTextOpening, true);
  assert.equal(diagnostic.capabilities.resourceOpening, false); assert.equal(diagnostic.canStart, false);
});

test('B5b2c explicit local text intent carries no path, grant or reusable window choice', () => {
  assert.equal(normalizeComputerTaskRequest(intent({ resource: 'text-file' })).request.resource, 'text-file');
  for (const extra of [{ resource: 'url' }, { resource: undefined }, { resource: { path: 'D:\\file.txt' } },
    { resource: 'text-file', choiceRef: 'a'.repeat(48) }, { resource: 'text-file', filePath: 'D:\\file.txt' }]) {
    assert.equal(normalizeComputerTaskRequest(intent(extra)).ok, false);
  }
  const diagnostics = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B5b2c-local' });
  assert.equal(diagnostics.capabilities.localTextOpening, true); assert.equal(diagnostics.capabilities.resourceOpening, false);
  assert.equal(diagnostics.capabilities.crossApplication, true); assert.equal(diagnostics.capabilities.textTransfer, true);
});
function preparation(overrides = {}) {
  let time = 0;
  const task = createComputerTaskState(intent(overrides), { now: () => time, createId: () => 'a'.repeat(48) });
  const move = status => task.transition(status, task.get().generation);
  return { task, move, tick: value => { time = value; } };
}

test('v2 defaults are opt-in and incompatible policy versions revoke the enabled preference', () => {
  assert.equal(DEFAULT_PREFERENCES.computerAssistV2Enabled, false);
  assert.equal(DEFAULT_PREFERENCES.computerAssistPolicyVersion, 1);
  assert.equal(normalizePreferences(enabled).computerAssistV2Enabled, true);
  for (const version of [undefined, 0, 2, '1', null]) {
    assert.equal(normalizePreferences({ ...enabled, computerAssistPolicyVersion: version }).computerAssistV2Enabled, false);
  }
  for (const flag of [1, 'true', {}, null]) assert.equal(normalizePreferences({ ...enabled, computerAssistV2Enabled: flag }).computerAssistV2Enabled, false);
});

test('v2 flag round trips only in disposable preferences and stores no session grants', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-task-b0-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'preferences.json');
  writePreferences(file, { ...enabled, grant: 'private', sessionId: 'secret', observationToken: 'secret' });
  assert.equal(readPreferences(file).computerAssistV2Enabled, true);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /grant|sessionId|observationToken|secret/);
  writePreferences(file, { ...enabled, computerAssistV2Enabled: false });
  assert.equal(readPreferences(file).computerAssistV2Enabled, false);
});

test('task intent requires exact protocol and explicit computer mode, with safe defaults', () => {
  const value = normalizeComputerTaskRequest(intent({ task: '  你好\n第二行\t示例  ' }));
  assert.equal(value.ok, true); assert.equal(value.request.task, '你好\n第二行\t示例');
  assert.equal(value.request.maxSteps, 10); assert.equal(value.request.maxDurationSeconds, 120);
  for (const mode of [undefined, 'chat', 'screen', true]) {
    assert.equal(normalizeComputerTaskRequest(intent({ mode })).code, 'explicit_mode_required');
  }
  for (const protocolVersion of [undefined, 1, 3, '2']) {
    assert.equal(normalizeComputerTaskRequest(intent({ protocolVersion })).code, 'unsupported_protocol');
  }
});

test('renderer cannot smuggle model grants, app targets, capture tokens or execution options into intent', () => {
  for (const field of ['grant', 'policyVersion', 'appId', 'path', 'exe', 'args', 'captureId', 'observationToken',
    'risk', 'confirmed', 'sessionId', 'generation', 'tools', 'autoStart']) {
    assert.equal(normalizeComputerTaskRequest(intent({ [field]: 'untrusted' })).code, 'invalid_request', field);
  }
  for (const value of [null, [], true, 'task']) assert.equal(normalizeComputerTaskRequest(value).ok, false);
  assert.equal(normalizeComputerTaskRequest(Object.create(intent())).ok, false);
});

test('task text and budgets are strictly bounded without coercing model/renderer strings', () => {
  for (const task of ['', ' ', 'a'.repeat(1001), '\u0000', 'hello\u007f', 42]) {
    assert.equal(normalizeComputerTaskRequest(intent({ task })).code, 'invalid_task');
  }
  assert.equal(normalizeComputerTaskRequest(intent({ task: '你'.repeat(1000), maxSteps: 40, maxDurationSeconds: 600 })).ok, true);
  for (const maxSteps of [0, 41, 1.1, '10', NaN, Infinity, null]) {
    assert.equal(normalizeComputerTaskRequest(intent({ maxSteps })).code, 'invalid_limits');
  }
  for (const maxDurationSeconds of [0, 601, 1.1, '120', NaN, null]) {
    assert.equal(normalizeComputerTaskRequest(intent({ maxDurationSeconds })).code, 'invalid_limits');
  }
});

test('foundation diagnostics never promise a live executor, including enabled flag and ready backend', () => {
  assert.equal(computerTaskReadiness({ preferences: DEFAULT_PREFERENCES }), 'feature_disabled');
  assert.equal(computerTaskReadiness({ preferences: enabled, platform: 'linux', backendReady: true }), 'unsupported_platform');
  assert.equal(computerTaskReadiness({ preferences: { ...enabled, computerAssistPolicyVersion: 2 } }), 'policy_changed');
  for (const [field, value, code] of [['locked', true, 'locked'], ['exiting', true, 'exiting'],
    ['busy', true, 'busy'], ['backendReady', false, 'backend_unavailable']]) {
    assert.equal(computerTaskReadiness({ preferences: enabled, platform: 'win32', backendReady: true, [field]: value }), code);
  }
  const diagnostic = computerTaskDiagnostics({ preferences: { ...enabled, secret: 'private' }, platform: 'win32', backendReady: true,
    task: 'private task', screenshot: 'data:image/png;base64,private', token: 'private' });
  assert.equal(diagnostic.readiness, 'foundation_only'); assert.equal(diagnostic.canStart, false);
  assert.equal(Object.values(diagnostic.capabilities).every(value => value === false), true);
  assert.doesNotMatch(JSON.stringify(diagnostic), /private|data:image/);
  assert.equal(taskError('unknown-secret-error').code, 'invalid_request');
});

test('B2 diagnostics advertise only approved launch support, not unchecked canStart or cross-app/overlay', () => {
  const diagnostic = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B2' });
  assert.equal(diagnostic.implementationStage, 'B2'); assert.equal(diagnostic.capabilities.applicationLaunch, true);
  assert.equal(diagnostic.canStart, false); assert.equal(diagnostic.readiness, 'recipient_check_required');
  assert.equal(diagnostic.capabilities.crossApplication, false); assert.equal(diagnostic.capabilities.targetOverlay, false);
});

test('B3 diagnostics disclose decoration capability without granting execution or cross-application access', () => {
  const diagnostic = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B3' });
  assert.equal(diagnostic.implementationStage, 'B3'); assert.equal(diagnostic.capabilities.targetOverlay, true);
  assert.equal(diagnostic.capabilities.crossApplication, false); assert.equal(diagnostic.canStart, false);
});

test('B4a diagnostics enable same-window refresh but not popup or cross-app inheritance', () => {
  const diagnostic = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B4a' });
  assert.equal(diagnostic.implementationStage, 'B4a'); assert.equal(diagnostic.capabilities.windowLeaseRefresh, true);
  assert.equal(diagnostic.capabilities.ownedPopups, false); assert.equal(diagnostic.capabilities.crossApplication, false);
  assert.equal(diagnostic.capabilities.targetOverlay, true); assert.equal(diagnostic.canStart, false);
});

test('B4b reports controlled owned popup capability, never cross-app or an execution grant', () => {
  const result = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B4b' });
  assert.equal(result.implementationStage, 'B4b'); assert.equal(result.capabilities.ownedPopups, true);
  assert.equal(result.capabilities.crossApplication, false); assert.equal(result.canStart, false);
});

test('dry run is explicitly synthetic and records zero external effects', () => {
  const result = runComputerTaskDryRun(intent());
  assert.equal(result.ok, true); assert.equal(result.simulated, true);
  assert.deepEqual(result.events.map(row => row.status), ['resolving', 'activating', 'observing', 'running', 'verifying', 'completed']);
  assert.deepEqual(result.effects, { appLaunches: 0, captures: 0, uploads: 0, modelCalls: 0, nativeInputs: 0 });
  assert.doesNotMatch(JSON.stringify(result), /填写你好|task"|authorization|observationToken/);
  assert.equal(runComputerTaskDryRun(intent({ mode: 'chat' })).ok, false);
});

test('bookkeeping does not accept skipped phases or arbitrary terminal success', () => {
  const { task, move } = preparation();
  assert.equal(move('running').code, 'invalid_transition'); assert.equal(move('completed').ok, false);
  assert.equal(move('made_up').ok, false); assert.equal(task.get().seq, 1);
  assert.equal(move('awaiting_scope').ok, true); assert.equal(move('resolving').ok, true);
  assert.equal(move('launching').ok, true); assert.equal(move('observing').ok, true);
  assert.equal(move('running').ok, true); assert.equal(move('verifying').ok, true);
  assert.equal(move('completed').ok, true); assert.equal(move('observing').ok, false);
});

test('cancel and failed/uncertain terminal states never resurrect on a late event', () => {
  for (const status of ['stopped', 'blocked', 'failed', 'uncertain']) {
    const { task, move } = preparation(); const old = task.get().generation;
    assert.equal(move(status).ok, true);
    assert.equal(task.transition('activating', old).code, 'stale_generation');
    assert.equal(move('resolving').code, 'invalid_transition');
    assert.equal(task.get().remainingSeconds, 0);
  }
  const { task, move } = preparation();
  assert.equal(move('stopping').ok, true); assert.equal(move('paused_by_user').ok, false);
  assert.equal(move('resolving').ok, false); assert.equal(move('uncertain').ok, true);
  assert.equal(task.get().status, 'uncertain');
});

test('pauses, target changes and confirmation invalidate proposals but never reset deadlines or steps', () => {
  const { task, move, tick } = preparation();
  move('activating'); move('observing'); move('running');
  const generation = task.get().generation;
  assert.equal(task.consumeStep(generation).ok, true);
  move('paused_by_user'); tick(3000);
  assert.equal(task.consumeStep(generation).code, 'stale_generation');
  assert.equal(task.consumeStep(task.get().generation).code, 'invalid_transition');
  move('resuming'); move('observing'); move('running'); move('awaiting_commit');
  move('observing'); move('running'); move('switching_target'); move('observing'); move('running');
  assert.equal(task.get().steps, 1); assert.equal(task.get().expiresAtMs, 120000);
  assert.equal(task.get().remainingSeconds, 117); assert.ok(task.get().generation > generation);
});

test('all waiting phases expire on the same wall clock budget and final step cannot be reused', () => {
  for (const status of ['resolving', 'awaiting_scope', 'launching', 'activating', 'paused_focus', 'stopping']) {
    const { task, move, tick } = preparation({ maxDurationSeconds: 1 });
    if (status !== 'resolving') assert.equal(move(status).ok, true);
    tick(1000); assert.equal(task.get().status, 'expired'); assert.equal(move('observing').ok, false);
  }
  const { task, move } = preparation({ maxSteps: 1 });
  move('activating'); move('observing'); move('running');
  assert.equal(task.consumeStep(task.get().generation).ok, true);
  assert.equal(task.consumeStep(task.get().generation).code, 'step_limit');
  move('verifying'); move('completed'); assert.equal(task.get().steps, 1);
});

test('readonly v2 diagnostics IPC excludes iframe, pet and other webcontents before dependencies', () => {
  const handlers = new Map(); let diagnosticCalls = 0;
  const mainWindow = { webContents: { id: 8, getURL: () => 'file:///workbench/index.html' }, isDestroyed: () => false };
  const event = (id = 8, parent = null, url = 'file:///workbench/index.html') => ({
    sender: { id, isDestroyed: () => false }, senderFrame: { parent, url },
  });
  const sandbox = vm.createContext({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    isTrustedMainFrame: e => isTrustedWebContentsFrame(e, mainWindow), preferences: DEFAULT_PREFERENCES,
    systemScreenLocked: false, quitting: false, activeComputerAssist: null, activeScreenAssistRun: null,
    screenAnalysisRequestInProgress: false, backendReady: true,
    computerV2Entry: { isBusy: () => false },
    computerTaskDiagnostics: context => { diagnosticCalls++; return computerTaskDiagnostics(context); },
  });
  const ipcSource = fs.readFileSync(path.join(__dirname, 'ipc-computer.js'), 'utf8');
  require('./ipc-computer').registerComputerIpc(sandbox.ipcMain, sandbox);
  const handler = handlers.get('computer:v2-diagnostics');
  for (const untrusted of [event(9), event(8, {}), event(8, null, 'http://localhost/console'), {}]) assert.equal(handler(untrusted).ok, false);
  assert.equal(diagnosticCalls, 0);
  assert.equal(handler(event()).readiness, 'feature_disabled'); assert.equal(diagnosticCalls, 1);
  assert.equal(handlers.size, 27);
  assert.doesNotMatch(sliceBetween(ipcSource, "  ipcMain.handle('computer:v2-diagnostics'", "  ipcMain.handle('computer:v2-settings'"), /startComputer|captureComputer|runWindows/);
});

test('preload diagnostics bridge forwards no payload and exposes no dry-run or grant minter', async () => {
  let api; const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8'), {
    // preload 现在读 process.argv（日用通道标记），沙箱要提供 process
    process: { argv: ['electron.exe'], env: {}, versions: { electron: 'owned' } }, require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
      ipcRenderer: { invoke: (...args) => { calls.push(args); return Promise.resolve({ ok: true }); } } }),
  });
  await api.computerV2Diagnostics({ grant: 'untrusted' });
  assert.deepEqual(calls, [['computer:v2-diagnostics']]);
  assert.equal(api.runComputerTaskDryRun, undefined); assert.equal(api.mintComputerTaskGrant, undefined);
});

test('B6d diagnostics add bounded action waits without adding operating authority', () => {
  const before = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6c-session-startup' });
  const after = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6d-action-lifecycle' });
  assert.equal(before.capabilities.boundedActionWait, false); assert.equal(after.capabilities.boundedActionWait, true);
  for (const [key, value] of Object.entries(before.capabilities)) if (key !== 'boundedActionWait') assert.equal(after.capabilities[key], value, key);
  assert.equal(after.canStart, false); assert.equal(after.capabilities.resourceOpening, false);
});

test('B6e resource diagnostics inherit previous authority and never authorize execution', () => {
  const before = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6d-action-lifecycle' });
  const after = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6e-resource-lifecycle',
    runtimeResources: { watcher: { activeWatchers: 0 }, preview: { frames: 0 } } });
  assert.equal(before.capabilities.boundedResourceRetention, false); assert.equal(after.capabilities.boundedResourceRetention, true);
  for (const [key, value] of Object.entries(before.capabilities)) if (key !== 'boundedResourceRetention') assert.equal(after.capabilities[key], value, key);
  assert.equal(after.runtimeResources.watcher.activeWatchers, 0); assert.equal(after.runtimeResources.preview.frames, 0);
  assert.equal(after.canStart, false); assert.equal(after.capabilities.resourceOpening, false);
  assert.equal(after.limits.hardMaxSteps, 40); assert.equal(after.limits.hardMaxDurationSeconds, 600);
});

test('B6f owned-host cleanup diagnostics add no operation authority and sanitize counters', () => {
  const before = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6e-resource-lifecycle' });
  const after = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6f-owned-host-lifecycle',
    runtimeResources: { browser: { activeViews: 0, url: 'private' }, browserPreview: { retainedBytes: 0 }, resourceHost: { pendingChildren: 1, filePath: 'private' } } });
  assert.equal(before.capabilities.boundedOwnedHostCleanup, false); assert.equal(after.capabilities.boundedOwnedHostCleanup, true);
  for (const [key, value] of Object.entries(before.capabilities)) if (key !== 'boundedOwnedHostCleanup') assert.equal(after.capabilities[key], value, key);
  assert.equal(after.runtimeResources.resourceHost.pendingChildren, 1); assert.equal(after.runtimeResources.browserPreview.retainedBytes, 0);
  assert.doesNotMatch(JSON.stringify(after.runtimeResources), /private|filePath|url/); assert.equal(after.canStart, false);
  assert.equal(after.capabilities.resourceOpening, false); assert.equal(after.capabilities.clipboardTransfer, false);
});

test('B5b1 diagnostics report limited cross-app text, never file/URL opening or system clipboard', () => {
  const diagnostic = computerTaskDiagnostics({ preferences: enabled, platform: 'win32', backendReady: true, implementationStage: 'B5b1' });
  assert.equal(diagnostic.implementationStage, 'B5b1'); assert.equal(diagnostic.capabilities.crossApplication, true);
  assert.equal(diagnostic.capabilities.textTransfer, true); assert.equal(diagnostic.capabilities.ownedPopups, true);
  assert.equal(diagnostic.capabilities.resourceOpening, false); assert.equal(diagnostic.capabilities.clipboardTransfer, false);
  assert.equal(diagnostic.canStart, false, 'read-only diagnostics are not an authorization');
});

test('B6g model request budget does not extend operating scope or task limits', () => {
  const before = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6f-owned-host-lifecycle' });
  const after = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6g-model-budget' });
  assert.equal(before.capabilities.boundedModelRequests, false); assert.equal(after.capabilities.boundedModelRequests, true);
  for (const [key, value] of Object.entries(before.capabilities)) if (key !== 'boundedModelRequests') assert.equal(after.capabilities[key], value, key);
  assert.deepEqual(after.limits, before.limits); assert.equal(after.canStart, false);
  assert.equal(after.capabilities.resourceOpening, false); assert.equal(after.capabilities.clipboardTransfer, false);
});

test('B6h usage receipt diagnostics inherit limits and do not grant resource/input authority', () => {
  const before = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6g-model-budget' });
  const after = computerTaskDiagnostics({ preferences: enabled, implementationStage: 'B6h-model-usage' });
  assert.equal(before.capabilities.modelUsageReceipts, false); assert.equal(after.capabilities.modelUsageReceipts, true);
  for (const [key, value] of Object.entries(before.capabilities)) if (key !== 'modelUsageReceipts') assert.equal(after.capabilities[key], value, key);
  assert.deepEqual(after.limits, before.limits); assert.equal(after.canStart, false);
  assert.equal(after.capabilities.resourceOpening, false); assert.equal(after.capabilities.clipboardTransfer, false);
});
