'use strict';
// Offline only: no Electron/GUI launch, profiles, credentials or sockets.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const vm = require('node:vm'), { spawnSync } = require('node:child_process'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), stage = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r18');
const prior = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r17');
const evidence = path.join(root, '.runtime-cache/companion-ph1/r18-evidence-20261107');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8')), hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function files(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    assert(!entry.isSymbolicLink()); const name = prefix + entry.name;
    return entry.isDirectory() ? files(path.join(dir, entry.name), name + '/') : [name];
  });
}
function main() {
  assert.equal(process.argv.length, 2);
  const manifest = read(path.join(stage, 'manifest.json')), sources = read(path.join(stage, 'source-hashes.json'));
  const bundle = path.join(stage, 'bundle/win-unpacked'), input = path.join(stage, 'input'), archive = path.join(bundle, 'resources/app.asar');
  assert.equal(files(bundle).length, Object.keys(manifest).length);
  for (const [name, digest] of Object.entries(manifest)) assert.equal(hash(fs.readFileSync(path.join(bundle, name))), digest, name);
  for (const [name, digest] of Object.entries(sources)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, name);
  for (const name of files(input)) assert(asar.extractFile(archive, path.normalize(name)).equals(fs.readFileSync(path.join(input, name))), 'ASAR:' + name);
  const oldArchive = path.join(prior, 'bundle/win-unpacked/resources/app.asar'), changed = [];
  const oldEntries = new Set(asar.listPackage(oldArchive).map(name => name.replace(/^[/\\]/, '').replaceAll('\\', '/')));
  for (const name of files(input)) if (!oldEntries.has(name) || !asar.extractFile(archive, path.normalize(name)).equals(asar.extractFile(oldArchive, path.normalize(name)))) changed.push(name);
  assert.deepEqual(changed.sort(), ['desktop/daily-release-launch.js', 'desktop/ipc-app.js', 'desktop/preload.js', 'desktop/runtime-status-export.js', 'package.json', 'ui/app.js', 'ui/index.html', 'ui/runtime-status-export.js']);
  const metadata = read(path.join(input, 'package.json')), oldMetadata = JSON.parse(asar.extractFile(oldArchive, 'package.json').toString());
  assert.deepEqual(metadata, { ...oldMetadata, whaleRuntimeStatusExport: 'r18-v1' });
  const identity = require(path.join(input, 'desktop/daily-release')).IDENTITY;
  assert.equal(identity.profileName, 'WhaleBuddy-Natural-Memory-Clean-20261102-4b0e6c12'); assert.equal(identity.port, 18281);
  const prompt = fs.readFileSync(path.join(bundle, 'resources/engine/core/prompt.py'));
  assert(prompt.equals(fs.readFileSync(path.join(prior, 'bundle/win-unpacked/resources/engine/core/prompt.py'))));
  const entry = asar.extractFile(archive, path.normalize('desktop/daily-release-launch.js')).toString(), env = { DESKTOP_RUNTIME_STATUS_EXPORT: 'inherited' };
  const helper = require(path.join(input, 'desktop/runtime-status-export')); let prepared = 0, mainLoads = 0;
  const note = () => {}; note.install = () => {};
  vm.runInNewContext(entry, { module: { exports: {} }, process: { argv: ['owned-exe'], env }, require: name => {
    if (name === './owned-boot-note.cjs') return note;
    if (name === 'electron') return { app: { isPackaged: true, exit: () => assert.fail('candidate entry refused') }, dialog: { showErrorBox: () => assert.fail('unexpected dialog') } };
    if (name === './daily-release') return { prepareDailyRelease: () => { prepared++; } };
    if (name === '../package.json') return metadata;
    if (name === './runtime-status-export') return helper;
    if (name === './main') { mainLoads++; return {}; }
    assert.fail('unexpected entry import: ' + name);
  } });
  assert.equal(prepared, 1); assert.equal(mainLoads, 1); assert.equal(env.DESKTOP_MEMORY_INTENT_ENABLED, '1'); assert.equal(env.DESKTOP_RUNTIME_STATUS_EXPORT, 'r18-v1');
  const html = asar.extractFile(archive, path.normalize('ui/index.html')).toString();
  for (const id of ['runtime-status-export-panel', 'runtime-status-export', 'runtime-status-export-result', 'runtime-status-export-copy', 'runtime-status-export-status']) assert.equal(html.split('id="' + id + '"').length, 2);
  assert(html.indexOf('src="runtime-status-export.js"') < html.indexOf('src="app.js"'));
  const app = asar.extractFile(archive, path.normalize('ui/app.js')).toString();
  assert(app.includes('whaleRuntimeStatusExport?.setEnabled(current.runtimeStatusExportEnabled === true)'));
  assert(app.includes('NL-PH1-R18 脱敏只读状态导出'));
  const nodeStage = fs.mkdtempSync(path.join(evidence, 'packaged-node-'));
  const tests = ['desktop/runtime-status-export.test.js', 'desktop/chat-original-menu.test.js', 'desktop/chat-copy-fallback.test.js', 'desktop/chat-code.test.js', 'desktop/chat-presentation.test.js'];
  const modules = ['desktop/runtime-status-export.js', 'desktop/ipc-app.js', 'desktop/preload.js', 'desktop/backend-bridge.js', 'desktop/chat-context-menu.js', 'ui/runtime-status-export.js', 'ui/chat-presentation.js', 'ui/chat-interactions.js'];
  for (const name of [...tests, ...modules]) {
    const target = path.join(nodeStage, name); fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, tests.includes(name) ? fs.readFileSync(path.join(root, name)) : asar.extractFile(archive, path.normalize(name)), { flag: 'wx' });
  }
  fs.writeFileSync(path.join(nodeStage, 'package.json'), JSON.stringify(metadata));
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...tests], { cwd: nodeStage, encoding: 'utf8', windowsHide: true });
  fs.writeFileSync(path.join(nodeStage, 'tests.log'), run.stdout + run.stderr, { flag: 'wx' });
  const count = key => Number(run.stdout.match(new RegExp('# ' + key + ' (\\d+)'))?.[1]);
  const node = { stage: nodeStage, exitCode: run.status, tests: count('tests'), failures: count('fail'), skipped: count('skipped') };
  fs.writeFileSync(path.join(nodeStage, 'result.json'), JSON.stringify(node, null, 2)); assert.equal(run.status, 0, 'package Node tests');
  const check = spawnSync(process.execPath, [path.join(stage, 'launch.cjs'), '--check-only'], { cwd: root, encoding: 'utf8', windowsHide: true });
  fs.writeFileSync(path.join(evidence, 'launcher-check.log'), check.stdout + check.stderr); assert.equal(check.status, 0); assert(check.stdout.includes('application not started'));
  assert(fs.readFileSync(path.join(root, 'Start-Companion-Clean-PH1-R18.cmd'), 'utf8').includes('candidate-ph1-r18\\launch.cjs'));
  const protectedFiles = read(path.join(evidence, 'protected-before.json'));
  for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, 'protected:' + name);
  const receipt = { artifacts: Object.keys(manifest).length, archiveFiles: files(input).length, sourceMappings: Object.keys(sources).length,
    archiveChanged: changed, node, launcherCheckExit: check.status, entryWithFakeElectron: true,
    cleanIdentityUnchanged: true, promptBytesUnchangedFromR17: true, naturalMemoryStartupFlagPreserved: true,
    protectedCount: Object.keys(protectedFiles).length, oldArtifactsAndLedgersUnchanged: true,
    realApiCalls: 0, appOrQqLaunched: false, realClipboardTouched: false, privateDataRead: false, humanAcceptance: false };
  fs.writeFileSync(path.join(nodeStage, 'verification.json'), JSON.stringify(receipt, null, 2)); console.log(JSON.stringify(receipt));
}
try { main(); } catch (error) { console.error(error.stack); process.exitCode = 1; }
