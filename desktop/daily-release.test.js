'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');
const rawPackage = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const { IDENTITY } = require('./daily-release');
function fixture(options = {}) {
  const calls = [], module = { exports: {} }, parent = path.resolve(ROOT, '.runtime-cache/owned-roaming');
  const profile = path.join(parent, IDENTITY.profileName);
  const io = {
    existsSync(file) { calls.push(['exists', file]); return options.exists ?? true; },
    mkdirSync(...args) { calls.push(['mkdir', ...args]); },
    lstatSync(file) { calls.push(['lstat', file]); return { isDirectory: () => !options.file, isSymbolicLink: () => Boolean(options.link) }; },
    realpathSync(file) { calls.push(['realpath', file]); return options.redirect && file === profile ? path.join(parent, 'wrong') : file; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'daily-release.js'), 'utf8'), { module, process: { env: {} },
    require(name) { if (name === 'node:fs') return io; if (name === 'node:path') return path; throw Error('unexpected_import'); } });
  const app = { isPackaged: options.packaged ?? true,
    getPath(name) { calls.push(['getPath', name]); assert.equal(name, 'appData'); return parent; },
    setPath(...args) { calls.push(['setPath', ...args]); }, setName(...args) { calls.push(['setName', ...args]); } };
  const environment = options.env || { Path: 'fixture', WHALE_ENGINE_PORT: '18181', WHALE_ISOLATED_TEST_PROFILE: '1', DESKTOP_QQ_ENABLED: '1', HTTPS_PROXY: 'fixture-proxy' };
  const metadata = options.metadata || { name: IDENTITY.name, main: IDENTITY.main, whaleReleaseChannel: IDENTITY.channel };
  return { calls, app, profile, environment, api: module.exports, run: () => module.exports.prepareDailyRelease(options.args || [], app, metadata, environment, io) };
}
test('daily packaged preparation pins separate identity/profile/port before main can lock or start', { skip: '旧 daily 通道已由 daily-dsh 取代：prepareDailyRelease 需要构建期 engine/r24-persona-seed.json（sha256 钉死 fb63e236…），本仓无该文件副本，无法构造前置条件' }, () => {
  const h = fixture({ exists: false });
  assert.equal(h.api.dailyReleaseState(), null);
  const state = h.run();
  assert.equal(state.appId, 'cn.whalebuddy.desktop.daily'); assert.equal(state.port, 18281);
  assert.equal(state.profile, h.profile); assert.equal(h.api.dailyReleaseState(), state);
  assert(Object.isFrozen(state));
  assert.deepEqual(h.calls.at(-1), ['setPath', 'userData', h.profile]);
  assert.deepEqual(Object.keys(h.environment).sort(), ['Path', 'WHALE_DAILY_PREVIEW', 'WHALE_ENGINE_PORT']);
  assert.equal(h.environment.WHALE_ENGINE_PORT, '18281');
  assert.throws(h.run, /already_prepared/);
});
test('packaged gate requires exact artifact metadata, not source flags or an environment switch', () => {
  for (const options of [{ packaged: false }, { metadata: rawPackage }, { metadata: {} },
    { metadata: { name: IDENTITY.name, main: IDENTITY.main, whaleReleaseChannel: 'other' } },
    { args: ['--daily-preview'] }, { args: ['--local-task-fixture-diagnostics'] }, { args: ['--dev'] },
    { args: ['--updated', '--updated'] }]) {
    const h = fixture(options); assert.throws(h.run); assert.equal(h.calls.length, 0); assert.equal(h.api.dailyReleaseState(), null);
  }
});
test('actual installed NSIS update flag is allowed without enabling other entry modes', { skip: '旧 daily 通道已由 daily-dsh 取代：prepareDailyRelease 需要构建期 engine/r24-persona-seed.json（sha256 钉死 fb63e236…），本仓无该文件副本，无法构造前置条件' }, () => {
  const h = fixture({ args: ['--updated'] }); assert.equal(h.run().port, 18281);
});
test('injection is rejected before filesystem access without displaying inherited values', () => {
  for (const key of ['NODE_OPTIONS', 'node_path', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_OVERRIDE_DIST_PATH', 'PYTHONPATH', 'PYTHONHOME']) {
    const h = fixture({ env: { [key]: 'owned-private-value' } });
    assert.throws(h.run, /environment_invalid/); assert.equal(h.calls.length, 0);
  }
});
test('credentials are discarded without their values being read', { skip: '旧 daily 通道已由 daily-dsh 取代：prepareDailyRelease 需要构建期 engine/r24-persona-seed.json（sha256 钉死 fb63e236…），本仓无该文件副本，无法构造前置条件' }, () => {
  const env = { Path: 'fixture' };
  Object.defineProperty(env, 'DEEPSEEK_API_KEY', { enumerable: true, configurable: true, get() { throw Error('credential_read'); } });
  const h = fixture({ env }); h.run(); assert.equal(Object.hasOwn(env, 'DEEPSEEK_API_KEY'), false);
});
test('linked, file or redirected profile never reaches main preparation', () => {
  for (const options of [{ link: true }, { file: true }, { redirect: true }]) {
    const h = fixture(options); assert.throws(h.run, /profile_invalid/);
    assert(!h.calls.some(c => c[0] === 'setPath')); assert.equal(h.api.dailyReleaseState(), null);
  }
});
test('packaged entry prepares first and never falls back on failure', { skip: 'daily-release-launch.js 现已改为 daily-dsh 准入，本用例断言的旧 prepareDailyRelease 入口已不存在' }, () => {
  const entry = fs.readFileSync(path.join(__dirname, 'daily-release-launch.js'), 'utf8');
  for (const fail of [false, true]) {
    const calls = [], module = { exports: {} };
    vm.runInNewContext(entry, { module, process: { argv: ['owned.exe'] }, require(name) {
      calls.push(name);
      if (name === 'electron') return { app: { exit: code => calls.push(['exit', code]) }, dialog: { showErrorBox: () => calls.push('error-box') } };
      if (name === '../package.json') return {};
      if (name === './daily-release') return { prepareDailyRelease() { calls.push('prepare'); if (fail) throw Error('private-value'); } };
      if (name === './main') return { started: true };
      throw Error('unexpected_import');
    } });
    assert.equal(calls.includes('./main'), !fail); assert(calls.indexOf('prepare') > 0);
    if (fail) { assert(calls.includes('error-box')); assert.deepEqual(calls.at(-1), ['exit', 2]); }
    else assert(calls.indexOf('prepare') < calls.indexOf('./main'));
  }
});
test('installed builder validates independent daily overlay and ordinary config remains byte-for-byte intact', async () => {
  const before = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8');
  const original = JSON.stringify(require('../package.json'));
  const build = require('../build/daily-candidate.cjs');
  await require('app-builder-lib/out/util/config/config').validateConfiguration(build, { isEnabled: false });
  assert.equal(JSON.stringify(require('../package.json')), original);
  assert.equal(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'), before);
  assert.notEqual(build.appId, rawPackage.build.appId); assert.equal(build.extraMetadata.main, IDENTITY.main);
  assert.equal(build.extraMetadata.name, IDENTITY.name); assert.equal(build.extraMetadata.whaleReleaseChannel, IDENTITY.channel);
  assert.equal(build.directories.output, 'release-daily-candidate'); assert.equal(build.publish, null);
  assert.equal(build.nsis.deleteAppDataOnUninstall, false); assert.equal(build.nsis.perMachine, false);
  assert.equal(build.nsis.allowElevation, false); assert.equal(build.nsis.allowToChangeInstallationDirectory, false);
  assert(build.electronDist.endsWith(path.join('node_modules', 'electron', 'dist')));
  const ordinaryResources = rawPackage.build.extraResources;
  assert.equal(build.extraResources.length, ordinaryResources.length);
  for (const [index, entry] of build.extraResources.entries()) {
    const ordinary = ordinaryResources[index];
    if (entry.from !== 'engine') assert.deepEqual(entry, ordinary);
    else assert.deepEqual(entry, { ...ordinary,
      filter: [...ordinary.filter, '!**/.ruff_cache/**', '!**/.pytest_cache/**'] });
  }
  assert(!build.files.some(x => x.startsWith('scripts/')));
});
test('actual builder metadata transformation feeds the real preparation helper without build metadata', { skip: '旧 daily 通道已由 daily-dsh 取代：prepareDailyRelease 需要构建期 engine/r24-persona-seed.json（sha256 钉死 fb63e236…），本仓无该文件副本，无法构造前置条件' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-daily-package-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'package.json'); fs.writeFileSync(file, JSON.stringify(rawPackage));
  const build = require('../build/daily-candidate.cjs');
  const transform = require('app-builder-lib/out/fileTransformer').createTransformer(root, build, build.extraMetadata);
  const metadata = JSON.parse(await transform(file));
  assert.equal(metadata.main, IDENTITY.main); assert.equal(metadata.whaleReleaseChannel, IDENTITY.channel);
  assert.equal(metadata.build, undefined); assert.equal(metadata.scripts, undefined);
  assert.equal(fixture({ metadata }).run().appId, IDENTITY.appId);
});
test('read-only material review refuses a missing runtime or existing output without mutating it', () => {
  const { inspect } = require('../scripts/check-daily-release.cjs');
  const output = path.join(ROOT, 'release-daily-candidate');
  const io = { existsSync: file => file === output || !file.endsWith(path.join('runtime', 'python.exe')), statSync: () => ({ isFile: () => true }) };
  const report = inspect(ROOT, io);
  assert(report.blockers.includes('output_already_exists'));
  assert(report.missing.includes('runtime/python.exe')); assert.equal(report.buildPerformed, false); assert.equal(report.packagingApproved, false);
});
test('actual settings refresh distinguishes packaged daily without changing source candidate identity', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'ui/app.js'), 'utf8');
  const body = source.slice(source.indexOf('async function refreshState()'), source.indexOf('function renderPersonas()'));
  const nodes = {}, document = {}, current = { version: '0.1.3', dailyPreview: true, packaged: true, baseUrl: 'http://127.0.0.1:18281', backendReady: false };
  await vm.runInNewContext(body + ';refreshState()', { document, state: {}, window: { whaleApp: { state: async () => current } },
    $: id => nodes[id] ||= {}, updateStatus() {}, signatureText: () => 'owned' });
  assert.match(nodes['app-version'].textContent, /R47 · 表情协议修复/);
  assert.equal(document.title, '鲸鱼娘 R47 · 表情协议修复');
  assert.equal(nodes['settings-service-address'].textContent, current.baseUrl);
});

test('packaged entry, real private state, main constants and trusted app state agree on daily identity', { skip: '旧 prepareDailyRelease 通道已退役；本用例的 main.js 常量切片也已过期' }, async () => {
  const h = fixture(), handlers = new Map();
  const metadata = require('../build/daily-candidate.cjs').extraMetadata;
  let mainIdentity;
  const mainSource = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const constants = mainSource.slice(mainSource.indexOf('const dailyRelease ='), mainSource.indexOf('const PET_URL ='));
  const process = { argv: ['owned-daily.exe'], env: h.environment, versions: { electron: 'owned' } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'daily-release-launch.js'), 'utf8'), {
    module: { exports: {} }, process,
    require(name) {
      if (name === 'electron') return { app: h.app, dialog: { showErrorBox() { assert.fail('unexpected refusal'); } } };
      if (name === '../package.json') return metadata;
      if (name === './daily-release') return h.api;
      if (name === './main') {
        mainIdentity = vm.runInNewContext(constants + ';({ appId: APP_ID, port: PORT, baseUrl: BASE_URL })', {
          require: () => h.api, process, resolveEnginePort() { assert.fail('daily must not consult inherited port'); },
        });
        return {};
      }
      throw Error('unexpected_import');
    },
  });
  assert.equal(mainIdentity.appId, IDENTITY.appId); assert.equal(mainIdentity.port, IDENTITY.port);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'ipc-app.js'), 'utf8'), { module, process, require(name) {
    if (name === './daily-release') return h.api;
    if (name === './runtime-status-export') return require('./runtime-status-export');
    if (['./feature-diagnostics', './trial-theme'].includes(name)) return require(name);
    if (name === '../package.json') return metadata;
    throw Error('unexpected_import');
  } });
  module.exports.registerAppIpc({ handle: (name, fn) => handlers.set(name, fn) }, {
    app: { ...h.app, getVersion: () => '0.1.3', getName: () => IDENTITY.productName },
    BASE_URL: mainIdentity.baseUrl, appDataDir: path.join(h.profile, '鲸鱼娘工作台'),
    isTrustedMainFrame: event => event.trusted === true, appBuildSignature: () => ({ reason: 'owned' }),
  });
  const response = await handlers.get('app:state')({ trusted: true });
  assert.equal(response.dailyPreview, true); assert.equal(response.packaged, true);
  assert.equal(response.appName, IDENTITY.productName); assert.equal(response.baseUrl, 'http://127.0.0.1:18281');
  assert.equal(response.dataDir, path.join(h.profile, '鲸鱼娘工作台'));
  const refused = await handlers.get('app:state')({ trusted: false });
  assert.equal(refused.dailyPreview, undefined); assert.equal(refused.backendReady, false);
});

test('ordinary main keeps its original app identity even if daily environment flags are forged', () => {
  const h = fixture(), source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const constants = source.slice(source.indexOf('const dailyRelease ='), source.indexOf('const PET_URL ='));
  const actual = vm.runInNewContext(constants + ';({ appId: APP_ID, port: PORT })', {
    require: () => h.api, resolveEnginePort: require('./engine-port').resolveEnginePort,
    process: { env: { WHALE_DAILY_PREVIEW: '1', WHALE_ENGINE_PORT: '19000' } },
  });
  assert.equal(actual.appId, rawPackage.build.appId);
  assert.equal(actual.port, 19000); assert.equal(h.calls.length, 0);
});
