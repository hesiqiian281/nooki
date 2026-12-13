'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const daily = require('./daily-preview');
const { launchEnvironment } = require('../scripts/start-daily-preview.cjs');
const ROOT = path.resolve(__dirname, '..');
const env = () => ({ WHALE_DAILY_PREVIEW: '1', WHALE_ENGINE_PORT: '18281' });
function preparation(options = {}) {
  const calls = [];
  const app = { isPackaged: options.packaged ?? false, setPath: (...args) => calls.push(['setPath', ...args]) };
  const io = {
    existsSync: () => options.exists ?? true,
    mkdirSync: (...args) => calls.push(['mkdir', ...args]),
    lstatSync: () => ({ isDirectory: () => !options.file, isSymbolicLink: () => Boolean(options.link) }),
    realpathSync: () => options.real || daily.PROFILE,
  };
  return { calls, run: () => daily.prepareDailyPreview(options.args || ['--dev', '--daily-preview'], app, options.env || env(), io) };
}
test('daily source preparation binds dedicated profile before ordinary main', () => {
  for (const exists of [true, false]) {
    const h = preparation({ exists }); const receipt = h.run();
    assert.equal(receipt.profile, path.resolve(ROOT, '..', 'WhaleBuddy-Daily-Preview'));
    assert.equal(receipt.port, 18281);
    assert.equal(h.calls.at(-1)[0], 'setPath');
    assert.equal(h.calls.filter(c => c[0] === 'mkdir').length, exists ? 0 : 1);
  }
});
test('daily rejects packaged, malformed or conflicting intent before profile write', () => {
  for (const options of [{ packaged: true }, { args: ['--daily-preview'] }, { args: ['--dev', '--daily-preview=true'] },
    { args: ['--dev', '--daily-preview', '--local-task-fixture-diagnostics'] }, { env: {} }, { env: { ...env(), WHALE_ENGINE_PORT: '18181' } }]) {
    const h = preparation(options); assert.throws(h.run); assert.equal(h.calls.length, 0);
  }
});
test('daily denies injection and legacy modes without changing original environment', () => {
  for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_OVERRIDE_DIST_PATH', 'PYTHONPATH', 'PYTHONHOME',
    'WHALE_ISOLATED_TEST_PROFILE', 'WHALE_ISOLATED_TEST_VARIANT', 'WHALE_ISOLATED_TEST_SYNTHETIC', 'WHALE_PERSONAL_WEB_RUNTIME']) {
    const source = { ...env(), [key]: 'fixture' }, h = preparation({ env: source });
    assert.throws(h.run, /environment_invalid/); assert.equal(h.calls.length, 0); assert.equal(source[key], 'fixture');
  }
});
test('daily never reuses linked, redirected or file profile, including newly-created path validation', () => {
  for (const options of [{ link: true }, { file: true }, { real: path.join(ROOT, 'wrong') }, { exists: false, link: true }]) {
    const h = preparation(options); assert.throws(h.run, /profile_invalid/); assert(!h.calls.some(c => c[0] === 'setPath'));
  }
});
test('daily child environment reads only allowed runtime essentials, never credential values', () => {
  const source = { Path: 'fixture-path', TEMP: 'fixture-temp', HTTPS_PROXY: 'fixture-proxy', NODE_OPTIONS: 'fixture-injection',
    PYTHONPATH: 'fixture-python', WHALE_ENGINE_PORT: '18181', WHALE_ISOLATED_TEST_PROFILE: '1', DESKTOP_QQ_ENABLED: '1' };
  Object.defineProperty(source, 'DEEPSEEK_API_KEY', { enumerable: true, get() { throw Error('credential_read_forbidden'); } });
  const result = launchEnvironment(source);
  assert.deepEqual(result, { Path: 'fixture-path', TEMP: 'fixture-temp', WHALE_DAILY_PREVIEW: '1', WHALE_ENGINE_PORT: '18281' });
  assert.equal(source.WHALE_ENGINE_PORT, '18181'); assert.equal(source.DESKTOP_QQ_ENABLED, '1');
});
function launcher(options = {}) {
  const calls = [], output = [], module = { exports: {} };
  const fakeFs = { existsSync: () => !options.missing, statSync: () => ({ isFile: () => true }) };
  const fakeNet = { createServer() {
    const server = new EventEmitter();
    server.listen = (spec, ready) => { calls.push(['listen', spec]); queueMicrotask(() => options.busy ? server.emit('error', Error('occupied')) : ready()); };
    server.close = cb => { calls.push(['close']); cb(options.closeError ? Error('failed') : undefined); };
    return server;
  } };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'scripts/start-daily-preview.cjs'), 'utf8'), {
    module, __dirname: path.join(ROOT, 'scripts'), process: { argv: ['node', 'script'], env: { Path: 'fixture', DEEPSEEK_API_KEY: 'fixture-secret' } },
    console: { log: value => output.push(value) },
    require(name) {
      if (name === 'node:fs') return fakeFs;
      if (name === 'node:path') return path;
      if (name === 'node:net') return fakeNet;
      if (name === '../desktop/daily-preview') return daily;
      if (name === 'node:child_process') return { spawn(...args) {
        calls.push(['spawn', ...args]); const child = new EventEmitter();
        queueMicrotask(() => options.spawnError ? child.emit('error', Error('fixture')) : child.emit('close', options.exitCode ?? 0)); return child;
      } };
      throw Error('unexpected_import');
    },
  });
  return { calls, output, main: module.exports.main };
}
test('daily check binds and closes only candidate loopback port without spawn or profile writes', async () => {
  const h = launcher(); assert.equal(await h.main(['--check']), 0);
  assert.deepEqual(h.calls.map(c => c[0]), ['listen', 'close']);
  assert.equal(h.calls[0][1].port, 18281); assert.equal(h.calls[0][1].host, '127.0.0.1'); assert.equal(h.calls[0][1].exclusive, true);
});
test('daily argument/runtime failures happen before network; busy or close failure never spawn', async () => {
  const invalid = launcher(); await assert.rejects(invalid.main(['--root', 'fixture']), /arguments_invalid/); assert.equal(invalid.calls.length, 0);
  const missing = launcher({ missing: true }); await assert.rejects(missing.main([]), /runtime_missing/); assert.equal(missing.calls.length, 0);
  for (const options of [{ busy: true }, { closeError: true }]) {
    const h = launcher(options); await assert.rejects(h.main([]), /daily_port_/); assert(!h.calls.some(c => c[0] === 'spawn'));
  }
});
test('daily launcher uses exact installed Electron and propagates child exits without shell or fallback', async () => {
  for (const options of [{ exitCode: 0 }, { exitCode: 7 }, { spawnError: true }]) {
    const h = launcher(options); assert.equal(await h.main([]), options.spawnError ? 2 : options.exitCode);
    const launches = h.calls.filter(c => c[0] === 'spawn'); assert.equal(launches.length, 1);
    const [, file, args, opts] = launches[0];
    assert.equal(file, path.join(ROOT, 'node_modules/electron/dist/electron.exe'));
    assert.deepEqual(Array.from(args), [ROOT, '--dev', '--daily-preview']); assert.equal(opts.shell, false); assert.equal(opts.cwd, ROOT);
    assert.equal(opts.env.WHALE_ENGINE_PORT, '18281'); assert.equal(opts.env.DEEPSEEK_API_KEY, undefined);
  }
});
test('source entry validates daily preparation before main, and refuses instead of falling back', () => {
  const source = fs.readFileSync(path.join(__dirname, 'source-launch.js'), 'utf8');
  for (const reject of [false, true]) {
    const calls = [], exits = [];
    vm.runInNewContext(source, { module: { exports: {} }, process: { argv: ['electron', ROOT, '--dev', '--daily-preview'], env: env(), stderr: { write() {} } },
      require(name) {
        calls.push(name);
        if (name === 'electron') return { app: { exit: code => exits.push(code) } };
        if (name === './daily-preview') return { prepareDailyPreview() { calls.push('prepare'); if (reject) throw Error('fixture'); } };
        if (name === './main') return {};
        throw Error('unexpected_import');
      },
    });
    assert.deepEqual(calls, reject ? ['electron', './daily-preview', 'prepare'] : ['electron', './daily-preview', 'prepare', './main']);
    assert.deepEqual(exits, reject ? [2] : []);
  }
});
test('actual renderer refresh labels daily and packaged modes with actual service origin', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'ui/app.js'), 'utf8');
  const body = source.slice(source.indexOf('async function refreshState()'), source.indexOf('function renderPersonas()'));
  for (const dailyPreview of [true, false]) {
    const nodes = {}, document = {}, state = {}, statuses = [];
    const current = { version: '0.1.3', dailyPreview, packaged: !dailyPreview, baseUrl: dailyPreview ? 'http://127.0.0.1:18281' : 'http://127.0.0.1:18181', backendReady: false };
    const refresh = vm.runInNewContext(body + ';refreshState', { document, state, window: { whaleApp: { state: async () => current } },
      $: id => nodes[id] ||= {}, updateStatus: s => statuses.push(s), signatureText: () => 'fixture-signature' });
    await refresh(); assert.equal(statuses[0], current); assert.equal(nodes['daily-preview-note'].hidden, !dailyPreview);
    assert.equal(nodes['settings-service-address'].textContent, current.baseUrl); assert.equal(state.baseUrl, current.baseUrl);
    assert.match(nodes['app-version'].textContent, dailyPreview ? /日常候选/ : /打包版/);
    assert.equal(document.title, dailyPreview ? '鲸鱼娘工作台 · 日常候选' : undefined);
  }
});
