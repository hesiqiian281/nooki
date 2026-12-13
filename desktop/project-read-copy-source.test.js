'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { EventEmitter } = require('node:events');
const { request, CASES, ASSETS, expectedExit, freezeConfiguration } = require('./project-read-copy-source-contract');
const { createCopySourceHost } = require('./project-read-copy-source-host');
const { VERSION } = require('./project-read-source-candidate');
const ROOT = path.resolve(__dirname, '..');
test('copy source defaults off and null reviewed scope refuses interactive', () => {
  assert.equal(request([], null).exitCode, 2);
  assert.equal(request(['--interactive'], null).enabled, false);
  assert.equal(request([], require('./project-read-copy-source-config').configuration).exitCode, 2);
  assert.equal(request(['--interactive'], null).reason, 'reviewed_scope_not_configured');
  assert.equal(request(['--interactive'], undefined).exitCode, 2);
  assert.equal(request(['--probe-all'], null).scenarios, CASES);
});
test('reviewed copy configuration is frozen data and matches the current code closure without target access', () => {
  const { configuration } = require('./project-read-copy-source-config');
  const { freezeCopyEntryPolicy } = require('./project-read-copy-entry-policy');
  const { codeDigest } = require('./project-read-copy-source-integrity');
  const config = freezeConfiguration(configuration);
  // Only lexical validation: never stat, resolve or open the configured source.
  const policy = freezeCopyEntryPolicy({ enabled: true, isPackaged: false, projectRoot: ROOT,
    maximumScope: config.maximumScope, deniedRoots: ['C:\\Windows'] });
  assert(Object.isFrozen(configuration)); assert(Object.isFrozen(configuration.maximumScope));
  assert(Object.isFrozen(configuration.maximumScope.relativeFiles));
  assert.equal(config.codeDigest, codeDigest());
  assert.deepEqual(policy.maximumScope, config.maximumScope);
  assert.equal(request(['--interactive'], configuration).enabled, true);
  assert.equal(request([], configuration).enabled, false);
});
for (const args of [['--root', 'R:\\Copy'], ['--interactive', '--files', 'README.md'], ['--interactive', '--interactive'], ['--probe', '../source'],
  ['--config', 'scope.json'], ['--approved'], ['--budget', '100'], ['--probe', 'interactive'], ['--owned-root']]) {
  test('copy source rejects caller authority and arbitrary parameters: ' + JSON.stringify(args), () => assert.throws(() => request(args, null), /copy_entry_arguments_invalid/));
}
for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_OVERRIDE_DIST_PATH']) {
  test('copy source refuses launch injection: ' + key, () => assert.throws(() => request(['--probe-all'], null, { [key]: 'injected' })));
}
test('copy source fixed probe outcomes preserve unknown/nonzero classifications', () => {
  assert.equal(CASES.length, 11); assert(Object.isFrozen(CASES)); assert.equal(expectedExit('audit-failure'), 3);
  assert.equal(expectedExit('source-denied'), 1); assert.equal(expectedExit('wrong-root'), 1); assert.equal(expectedExit('late-source-cancel'), 0);
  assert.throws(() => expectedExit('unknown')); assert.throws(() => freezeConfiguration({ maximumScope: {}, codeDigest: '0'.repeat(64), approved: true }));
});
function hostOptions() {
  const app = new EventEmitter(), powerMonitor = new EventEmitter(), window = new EventEmitter(), contents = new EventEmitter(), handlers = new Map();
  const frame = { parent: null, detached: false, processId: 2, routingId: 9, url: 'file:///copy-source-own.html' };
  contents.mainFrame = frame; contents.isDestroyed = () => false; window.webContents = contents; window.isDestroyed = () => false; window.isVisible = () => true;
  app.isPackaged = false;
  app.getPath = key => ({ home: 'C:\\Users\\Synthetic', userData: path.join(ROOT, '.runtime-cache', 'unit-profile'), sessionData: path.join(ROOT, '.runtime-cache', 'unit-session') })[key];
  return { options: { enabled: true, isPackaged: false, window, pageURL: frame.url, app, powerMonitor,
    ipcMain: { handle: (key, fn) => handlers.set(key, fn), removeHandler: key => handlers.delete(key) },
    dialog: { showOpenDialog: () => { throw Error('unexpected picker'); }, showMessageBox: () => { throw Error('unexpected confirmation'); } },
    configuration: { codeDigest: 'a'.repeat(64), maximumScope: { rootPath: 'R:\\IndependentCopy\\sample', relativeFiles: ['README.md'], candidateRevision: VERSION, policyRevision: 'p', recipientRevision: 'r' } },
    systemRoot: 'C:\\Windows', codeCurrent: () => 'a'.repeat(64) }, handlers, frame };
}
test('copy host defaults off without inspecting configuration or native ports', async () => {
  assert.equal(await createCopySourceHost(), null);
  assert.equal(await createCopySourceHost({ enabled: false, get configuration() { throw Error('accessed'); } }), null);
  await assert.rejects(createCopySourceHost({ enabled: true, isPackaged: true, get configuration() { throw Error('accessed'); } }), /copy_host_invalid/);
});
test('copy host joins actual entry policy, v2 and original idle parent without starting workers', async () => {
  const h = hostOptions(), host = await createCopySourceHost(h.options);
  assert.equal(host.describe().version, VERSION); assert.equal(host.state().parent.expiresAtMs, null);
  assert.equal(host.state().audit.started, false); assert.equal(host.state().source, null);
  assert.equal(h.handlers.size, 2);
  assert.equal(h.handlers.get('project-read-owned:state')({ sender: {}, senderFrame: h.frame }, {}).ok, false);
  await host.close(); assert.equal(h.handlers.size, 0); assert.equal(host.inspect().sourceAdmission.cleanup, 'complete');
});
for (const kind of ['project-root', 'project-docs', 'code-mismatch', 'app-packaged', 'extra-permit', 'old-version', 'missing-code', 'bad-system-root']) {
  test('copy host rejects unsafe or stale private assembly before IPC/parent: ' + kind, async () => {
    const h = hostOptions();
    if (kind === 'project-root') h.options.configuration.maximumScope.rootPath = ROOT;
    if (kind === 'project-docs') h.options.configuration.maximumScope.rootPath = path.join(ROOT, 'docs', 'examples');
    if (kind === 'code-mismatch') h.options.codeCurrent = () => 'b'.repeat(64);
    if (kind === 'app-packaged') h.options.app.isPackaged = true;
    if (kind === 'extra-permit') h.options.permit = {};
    if (kind === 'old-version') h.options.configuration.maximumScope.candidateRevision = 'r3d-source-candidate-v1';
    if (kind === 'missing-code') delete h.options.configuration.codeDigest;
    if (kind === 'bad-system-root') h.options.systemRoot = '..\\Windows';
    await assert.rejects(createCopySourceHost(h.options)); assert.equal(h.handlers.size, 0);
  });
}
function admissionStage() {
  const stage = fs.mkdtempSync(path.join(ROOT, '.runtime-cache', 'project-read-copy-source-'));
  for (const name of ['profile', 'session', 'crash', 'logs', 'temp']) fs.mkdirSync(path.join(stage, name));
  const paths = {}, calls = [], app = { isPackaged: false, isReady: () => false, getPath: key => paths[key],
    setPath: (key, value) => { paths[key] = value; calls.push(key); }, setAppLogsPath: value => { paths.logs = value; calls.push('logs'); } };
  delete require.cache[require.resolve('./project-read-copy-source-admission')];
  return { stage, app, calls, paths, api: require('./project-read-copy-source-admission'),
    args: ['--copy-source-entry', '--case', 'normal', '--stage', stage], environment: { TEMP: path.join(stage, 'temp'), TMP: path.join(stage, 'temp') } };
}
test('copy admission binds fresh isolated profile before ready, receipt cannot be copied or reused', () => {
  const h = admissionStage(), receipt = h.api.prepare(h.args, h.app, h.environment);
  assert.deepEqual(h.calls, ['userData', 'sessionData', 'crashDumps', 'logs']);
  assert.equal(h.api.verify(receipt, h.app).stage, h.stage); assert.throws(() => h.api.verify({}, h.app));
  assert.throws(() => h.api.prepare(h.args, h.app, h.environment));
  h.paths.userData = ROOT; assert.throws(() => h.api.verify(receipt, h.app), /copy_profile_changed/);
});
for (const kind of ['packaged', 'ready', 'argv-extra', 'bad-case', 'temp', 'injection', 'reused-profile', 'stage-prefix']) {
  test('copy admission rejects invalid launch without binding profiles: ' + kind, () => {
    const h = admissionStage();
    if (kind === 'packaged') h.app.isPackaged = true;
    if (kind === 'ready') h.app.isReady = () => true;
    if (kind === 'argv-extra') h.args.push('--root', 'R:\\Copy');
    if (kind === 'bad-case') h.args[2] = 'unknown';
    if (kind === 'temp') h.environment.TEMP = ROOT;
    if (kind === 'injection') h.environment.NODE_OPTIONS = '--require=x';
    if (kind === 'reused-profile') fs.writeFileSync(path.join(h.stage, 'profile', 'prior.txt'), 'prior');
    if (kind === 'stage-prefix') h.args[4] = ROOT;
    assert.throws(() => h.api.prepare(h.args, h.app, h.environment)); assert.equal(h.calls.length, 0);
  });
}
test('copy entry exact closure, assets and default config exclude real backend or renderer authority', () => {
  const { FILES, codeDigest } = require('./project-read-copy-source-integrity');
  assert.equal(FILES.length, 48); assert.equal(new Set(FILES).size, FILES.length); assert.match(codeDigest(), /^[a-f0-9]{64}$/);
  assert(FILES.includes('engine/core/__init__.py')); assert.match(require('./project-read-copy-source-integrity').configurationDigest(), /^[a-f0-9]{64}$/);
  assert(!FILES.includes('desktop/main.js')); assert(!FILES.includes('engine/bot.py')); assert(!FILES.includes('desktop/backend-bridge.js'));
  const { scanImports } = require('../scripts/lib/local-task-fixture-import-audit.cjs');
  for (const relative of FILES.filter(f => /\.(?:js|cjs)$/.test(f))) {
    for (const edge of scanImports(fs.readFileSync(path.join(ROOT, relative), 'utf8')).imports.filter(e => e.specifier.startsWith('.'))) {
      let dependency = path.posix.normalize(path.posix.join(path.posix.dirname(relative), edge.specifier));
      if (!fs.existsSync(path.join(ROOT, dependency))) dependency += '.js';
      assert(FILES.includes(dependency) || dependency === 'desktop/project-read-copy-source-config.js', relative + ' -> ' + dependency);
    }
  }
  const html = fs.readFileSync(path.join(ROOT, ASSETS[0]), 'utf8');
  assert(html.includes('先确认来源范围')); assert(html.includes('共用原任务60秒')); assert(!html.includes('当前不支持真实目录'));
  assert(html.includes("connect-src 'none'")); assert(!html.includes('onclick='));
  const declared = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => 'ui/' + m[1]);
  assert.deepEqual(declared.sort(), ASSETS.slice(1).slice().sort());
  for (const name of ['main.js', 'preload.js', 'source-launch.js']) assert(!fs.readFileSync(path.join(__dirname, name), 'utf8').includes('project-read-copy-source'));
});
test('copy integrity binds configuration separately and catches code/package-entry changes without executing modules', () => {
  const vm = require('node:vm'), changes = new Map(), module = { exports: {} };
  const fakeFS = { lstatSync: () => ({ isFile: () => true, isSymbolicLink: () => false, nlink: 1 }), realpathSync: f => f,
    readFileSync: f => Buffer.from(changes.get(f) || 'original source') };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'project-read-copy-source-integrity.js'), 'utf8'), {
    require: name => name === 'node:fs' ? fakeFS : require(name), module, __dirname, Buffer });
  const api = module.exports, originalCode = api.codeDigest(), originalConfig = api.configurationDigest();
  changes.set(path.join(__dirname, 'project-read-copy-source-config.js'), 'changed private scope');
  assert.notEqual(api.configurationDigest(), originalConfig); assert.equal(api.codeDigest(), originalCode);
  changes.set(path.join(ROOT, 'engine/core/__init__.py'), 'changed package initializer');
  assert.notEqual(api.codeDigest(), originalCode);
});
for (const kind of ['symlink', 'hardlink', 'canonical-mismatch']) test('copy integrity refuses ambiguous code identity: ' + kind, () => {
  const vm = require('node:vm'), module = { exports: {} }; let reads = 0;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'project-read-copy-source-integrity.js'), 'utf8'), {
    require: name => name === 'node:fs' ? { lstatSync: () => ({ isFile: () => true, isSymbolicLink: () => kind === 'symlink', nlink: kind === 'hardlink' ? 2 : 1 }),
      realpathSync: f => kind === 'canonical-mismatch' ? f + '-changed' : f, readFileSync: () => { reads++; return Buffer.from('text'); } } : require(name),
    module, __dirname, Buffer });
  assert.throws(() => module.exports.codeDigest(), /copy_code_changed/); assert.throws(() => module.exports.configurationDigest(), /copy_code_changed/); assert.equal(reads, 0);
});
