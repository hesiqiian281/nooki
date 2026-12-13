'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const feature = require('./runtime-status-export');
// 出货候选身份（r47-sticker-protocol）。原先是已退役的 daily-candidate-v1，
// 会让 enabledFor 直接 false，后面 4 项断言全部连锁失败。
const metadata = { name: 'whalebuddy-r47-sticker-protocol', main: 'desktop/daily-release-launch.js',
  whaleReleaseChannel: 'r47-sticker-protocol-v1', whaleRuntimeStatusExport: 'r18-v1', version: '0.1.3' };
function snapshot() { return { schema: 1, scope: 'loaded_configuration_only', complete: true, unavailable: [], values: {
  desktop_memory_intent_enabled: true, provider: 'deepseek', model: 'deepseek-flash', public_base_url: 'https://api.deepseek.com',
  temperature: .7, sampling_extras: true, top_p: .9, frequency_penalty: .2, presence_penalty: .1, max_output_tokens: 1536, transport_retries: 0,
} }; }
test('candidate metadata gate clears inherited flag and keeps unrelated environment', () => {
  for (const [app, meta, allowed] of [[{ isPackaged: true }, metadata, true], [{ isPackaged: false }, metadata, false],
    [{ isPackaged: true }, { ...metadata, whaleRuntimeStatusExport: undefined }, false],
    [{ isPackaged: true }, { ...metadata, main: 'desktop/source-launch.js' }, false]]) {
    const env = { DESKTOP_RUNTIME_STATUS_EXPORT: 'inherited', DESKTOP_MEMORY_INTENT_ENABLED: '1', KEEP: 'same' };
    assert.equal(feature.installCandidateEnvironment(app, meta, env), allowed);
    assert.equal(env.DESKTOP_RUNTIME_STATUS_EXPORT, allowed ? 'r18-v1' : undefined);
    assert.equal(env.DESKTOP_MEMORY_INTENT_ENABLED, '1'); assert.equal(env.KEEP, 'same');
  }
});
test('IPC validation rejects extra keys, getters, mismatched nulls and unsafe fields without exposing values', () => {
  assert.deepEqual(feature.validateSnapshot(snapshot()), snapshot());
  const changes = [v => { v.API_KEY = 'synthetic-secret'; }, v => { v.values.API_KEY = 'synthetic-secret'; },
    v => { v.values.model = 'deepseek-synthetic-secret'; }, v => { v.values.public_base_url += '?key=synthetic-secret'; },
    v => { v.values.max_output_tokens = true; }, v => { v.values.temperature = NaN; },
    v => { v.values.provider = null; v.unavailable = ['provider']; v.complete = false; }];
  for (const change of changes) { const row = snapshot(); change(row); assert.equal(feature.validateSnapshot(row), null); }
  const row = snapshot(); Object.defineProperty(row.values, 'model', { get: () => assert.fail('getter executed'), enumerable: true });
  assert.equal(feature.validateSnapshot(row), null);
  const missing = snapshot(); missing.values.model = null; missing.complete = false; missing.unavailable = ['model'];
  assert.deepEqual(feature.validateSnapshot(missing), missing);
});
function bridge(reply = snapshot()) {
  const handlers = new Map(), calls = [];
  const deps = { app: { isPackaged: true }, isTrustedMainFrame: event => event === 'trusted',
    requestApi: async (...args) => { calls.push(args); if (reply instanceof Error) throw reply; return reply; } };
  feature.registerIpc({ handle: (name, handler) => handlers.set(name, handler) }, deps, metadata);
  return { handlers, calls, deps };
}
test('IPC is manual-only, trusted-frame only, no payload and one fixed request with no automatic retry', async () => {
  const { handlers, calls } = bridge(), run = handlers.get('app:runtime-status-export');
  assert.equal(calls.length, 0);
  assert.equal((await run('untrusted')).ok, false); assert.equal((await run('trusted', {})).ok, false);
  assert.equal(calls.length, 0);
  assert.deepEqual(await run('trusted'), { ok: true, snapshot: snapshot() });
  assert.deepEqual(calls, [['/app/api/runtime-status-export', { timeoutMs: 5000 }]]);
  const bad = bridge(Error('synthetic-secret')); const result = await bad.handlers.get('app:runtime-status-export')('trusted');
  assert.equal(result.ok, false); assert(!JSON.stringify(result).includes('synthetic-secret')); assert.equal(bad.calls.length, 1);
  const off = new Map(); assert.equal(feature.registerIpc({ handle: (n, fn) => off.set(n, fn) }, { app: { isPackaged: false } }, metadata), false);
  assert.equal(off.size, 0);
});
test('actual app IPC registration and actual preload expose only the no-argument status operation', async () => {
  const { calls, deps } = bridge(), handlers = new Map(), exposed = {};
  const ipcMain = { handle: (n, fn) => handlers.set(n, fn) };
  // preload/ipc-app 现在会读 process.argv（日用通道标记），沙箱里必须有 process
  const processStub = { argv: ['electron.exe'], env: {}, versions: { electron: 'owned' } };
  const context = { module: { exports: {} }, process: processStub, require: name => name === './runtime-status-export' ? {
    ...feature, registerIpc: (ipc, ports) => feature.registerIpc(ipc, ports, metadata),
  } : ['./feature-diagnostics', './trial-theme'].includes(name) ? require(name)
    // ipc-app 现在还会挂 r27 日常 IPC、r26 能力 IPC 与 daily-release 身份；
    // 本用例只关心状态导出通道，其余按最小桩注入。
    : name === './r27-daily-ipc' ? { registerIpc() {} }
    : name === './r26-capability-ipc' ? { registerIpc() {} }
    : name === './r26-dsh-session' ? { decision: async () => null, invalidate: async () => {}, bind() {} }
    : name === './daily-release' ? { dailyReleaseState: () => null }
    : name === '../package.json' ? metadata : assert.fail('unexpected import: ' + name) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'ipc-app.js'), 'utf8'), context);
  context.module.exports.registerAppIpc(ipcMain, deps);
  assert(handlers.has('app:runtime-status-export')); assert(handlers.has('app:feature-diagnostics')); assert.equal(calls.length, 0);
  const invoked = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8'), { process: processStub, require: name => {
    assert.equal(name, 'electron'); return { contextBridge: { exposeInMainWorld: (n, value) => { exposed[n] = value; } },
      ipcRenderer: { invoke: async (...args) => { invoked.push(args); return handlers.get(args[0])('trusted', ...args.slice(1)); } } };
  } });
  assert.equal((await exposed.whaleApp.exportRuntimeStatus()).ok, true);
  assert.deepEqual(invoked, [['app:runtime-status-export']]); assert.equal(calls.length, 1);
});
test('existing authenticated backend transport sends one GET with the host session auth, never model credentials', async () => {
  const requests = [];
  const source = fs.readFileSync(path.join(__dirname, 'backend-bridge.js'), 'utf8').replace(/^module\.exports = .*;?$/mu, '');
  const create = new Function('fetch', 'AbortSignal', source + '\nreturn createBackendBridge;\n')(
    async (url, options) => { requests.push({ url, options }); return { ok: true, status: 200, json: async () => snapshot() }; },
    { timeout: () => ({ fake: true }) });
  const { requestApi } = create({ backendReady: true, appToken: 'synthetic-session-auth', BASE_URL: 'http://127.0.0.1:54321', log() {} });
  const fixture = bridge(); fixture.deps.requestApi = requestApi;
  assert.equal((await fixture.handlers.get('app:runtime-status-export')('trusted')).ok, true);
  assert.equal(requests.length, 1); assert.equal(requests[0].url, 'http://127.0.0.1:54321/app/api/runtime-status-export');
  assert.equal(requests[0].options.method ?? 'GET', 'GET');
  assert.equal(requests[0].options.headers.authorization, 'Bearer synthetic-session-auth');
  assert.equal(requests[0].options.body, undefined);
});
function ui(readSnapshot, copyText = async () => {}) {
  const elements = new Map();
  for (const id of ['panel', '', 'result', 'copy', 'status']) {
    const name = id ? 'runtime-status-export-' + id : 'runtime-status-export';
    elements.set(name, { hidden: true, disabled: id === '' || id === 'copy', textContent: '', handlers: {},
      addEventListener(event, fn) { this.handlers[event] = fn; } });
  }
  const document = { getElementById: id => elements.get(id) };
  const controller = require('../ui/runtime-status-export').install({ document, readSnapshot, copyText });
  return { elements, controller, click: id => elements.get(id ? 'runtime-status-export-' + id : 'runtime-status-export').handlers.click() };
}
test('actual renderer helper starts hidden, reads only on click, copies only on explicit copy and never retains stale data', async () => {
  let reads = 0, copies = [], response = { ok: true, snapshot: snapshot() };
  const view = ui(async () => { reads++; return response; }, async text => copies.push(text));
  await view.click(''); assert.equal(reads, 0);
  view.controller.setEnabled(true); await view.click(''); assert.equal(reads, 1); assert.equal(copies.length, 0);
  assert.equal(view.elements.get('runtime-status-export-result').textContent, JSON.stringify(snapshot(), null, 2));
  await view.click('copy'); assert.equal(copies[0], JSON.stringify(snapshot(), null, 2));
  response = { ok: false, error: 'synthetic-secret' }; await view.click('');
  assert.equal(reads, 2); assert.equal(view.elements.get('runtime-status-export-result').textContent, '');
  assert.equal(view.elements.get('runtime-status-export-copy').disabled, true);
  assert(!view.elements.get('runtime-status-export-status').textContent.includes('synthetic-secret'));
});
test('renderer pending export cannot reappear after disable and copy failure has a manual fallback', async () => {
  let finish; const view = ui(() => new Promise(resolve => { finish = resolve; }));
  view.controller.setEnabled(true); const pending = view.click(''); view.controller.setEnabled(false);
  finish({ ok: true, snapshot: snapshot() }); await pending;
  assert.equal(view.elements.get('runtime-status-export-result').textContent, '');
  const copyFail = ui(async () => ({ ok: true, snapshot: snapshot() }), async () => { throw Error('synthetic-secret'); });
  copyFail.controller.setEnabled(true); await copyFail.click(''); await copyFail.click('copy');
  assert(copyFail.elements.get('runtime-status-export-status').textContent.includes('手动复制'));
});
