'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const vm = require('node:vm'), { spawnSync } = require('node:child_process'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), base = path.join(root, '.runtime-cache/companion-ph1');
const prior = path.join(base, 'candidate-ph1-r18'), stage = path.join(base, 'candidate-ph1-r19');
const evidence = path.join(base, 'r19-evidence-20261108'), bundle = path.join(stage, 'bundle/win-unpacked');
const archive = path.join(bundle, 'resources/app.asar'), oldArchive = path.join(prior, 'bundle/win-unpacked/resources/app.asar');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function main() {
  assert.equal(process.argv.length, 2);
  const manifest = read(path.join(stage, 'manifest.json')), oldManifest = read(path.join(prior, 'manifest.json'));
  assert.deepEqual(Object.keys(manifest).sort(), Object.keys(oldManifest).sort());
  for (const [name, digest] of Object.entries(manifest)) assert.equal(hash(fs.readFileSync(path.join(bundle, name))), digest, name);
  const changed = Object.keys(manifest).filter(name => manifest[name] !== oldManifest[name]).sort();
  assert.deepEqual(changed, ['resources/app.asar', 'resources/engine/core/chatlog.py', 'resources/engine/core/prompt.py']);
  const entries = file => asar.listPackage(file).map(name => name.replace(/^[/\\]/, '').replaceAll('\\', '/'))
    .filter(name => !asar.statFile(file, path.normalize(name)).files);
  const members = entries(archive), beforeMembers = entries(oldArchive);
  assert.deepEqual(members, beforeMembers);
  const bytes = (file, name) => asar.extractFile(file, path.normalize(name));
  const archiveChanged = members.filter(name => !bytes(archive, name).equals(bytes(oldArchive, name))).sort();
  assert.deepEqual(archiveChanged, ['package.json', 'ui/app.js']);
  const extract = name => bytes(archive, name).toString('utf8');
  const metadata = JSON.parse(extract('package.json')), oldMetadata = JSON.parse(bytes(oldArchive, 'package.json'));
  assert.equal(metadata.whaleExperienceRevision, 'ph1-r19-history-preserve');
  const rest = { ...metadata }; delete rest.whaleExperienceRevision; assert.deepEqual(rest, oldMetadata);
  const prompt = fs.readFileSync(path.join(bundle, 'resources/engine/core/prompt.py'), 'utf8');
  assert.equal(prompt.replace('CHAT_PIPELINE_REVISION = "ph1-r19-history-preserve"', 'CHAT_PIPELINE_REVISION = "ph1-r17-context-copy"'), fs.readFileSync(path.join(prior, 'bundle/win-unpacked/resources/engine/core/prompt.py'), 'utf8'));
  assert(fs.readFileSync(path.join(bundle, 'resources/engine/core/chatlog.py')).equals(fs.readFileSync(path.join(root, 'engine/core/chatlog.py'))));
  const mappings = read(path.join(stage, 'source-hashes.json'));
  for (const [name, digest] of Object.entries(mappings)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, 'source:' + name);
  const identity = require(path.join(stage, 'input/desktop/daily-release')).IDENTITY;
  assert.equal(identity.profileName, 'WhaleBuddy-Natural-Memory-Clean-20261102-4b0e6c12'); assert.equal(identity.port, 18281);
  assert(extract('desktop/main.js').includes('const PORT = dailyRelease?.port ?? resolveEnginePort'));
  assert(extract('desktop/backend-bridge.js').includes("deps.path.join(process.resourcesPath, 'runtime', 'python.exe')"));
  assert(extract('desktop/backend-bridge.js').includes("BOT_ENV_FILE: envFile"));
  assert(extract('desktop/backend-bridge.js').includes("DESKTOP_QQ_ENABLED: deps.preferences.qqChannelEnabled === true ? '1' : '0'"));
  assert(extract('ui/app.js').includes('result.chat_pipeline_revision'));
  assert(extract('ui/app.js').includes("data?.onebot_connected"));
  assert(extract('ui/app.js').includes('NL-PH1-R19 历史保形体验'));
  assert.equal(extract('ui/app.js').replaceAll('NL-PH1-R19 历史保形体验', 'NL-PH1-R18 脱敏只读状态导出'), bytes(oldArchive, 'ui/app.js').toString());
  const environment = {}, helper = require(path.join(stage, 'input/desktop/runtime-status-export'));
  let prepared = 0, mainLoads = 0;
  const note = () => {}; note.install = () => {};
  vm.runInNewContext(extract('desktop/daily-release-launch.js'), { module: { exports: {} }, process: { argv: ['owned-exe'], env: environment }, require: name => {
    if (name === './owned-boot-note.cjs') return note;
    if (name === 'electron') return { app: { isPackaged: true, exit: () => assert.fail('entry rejected') }, dialog: { showErrorBox: () => assert.fail('entry rejected') } };
    if (name === './daily-release') return { prepareDailyRelease: () => { prepared++; } };
    if (name === '../package.json') return metadata;
    if (name === './runtime-status-export') return helper;
    if (name === './main') { mainLoads++; return {}; }
    assert.fail(name);
  } });
  assert.equal(prepared, 1); assert.equal(mainLoads, 1);
  assert.equal(environment.DESKTOP_MEMORY_INTENT_ENABLED, '1'); assert.equal(environment.DESKTOP_RUNTIME_STATUS_EXPORT, 'r18-v1');
  const owned = fs.mkdtempSync(path.join(evidence, 'packaged-node-'));
  const tests = ['desktop/runtime-status-export.test.js', 'desktop/chat-original-menu.test.js', 'desktop/chat-copy-fallback.test.js', 'desktop/chat-code.test.js', 'desktop/chat-presentation.test.js', 'desktop/backend-bridge-guards.test.js', 'desktop/python-runtime.test.js'];
  const modules = ['desktop/runtime-status-export.js', 'desktop/ipc-app.js', 'desktop/preload.js', 'desktop/backend-bridge.js', 'desktop/chat-context-menu.js', 'ui/runtime-status-export.js', 'ui/chat-presentation.js', 'ui/chat-interactions.js', 'desktop/python-runtime.js'];
  for (const name of [...tests, ...modules]) {
    const target = path.join(owned, name); fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, tests.includes(name) ? fs.readFileSync(path.join(root, name)) : bytes(archive, name), { flag: 'wx' });
  }
  fs.writeFileSync(path.join(owned, 'package.json'), JSON.stringify(metadata));
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...tests], { cwd: owned, encoding: 'utf8', windowsHide: true });
  fs.writeFileSync(path.join(owned, 'tests.log'), run.stdout + run.stderr, { flag: 'wx' });
  const count = name => Number(run.stdout.match(new RegExp('# ' + name + ' (\\d+)'))?.[1]);
  const node = { exitCode: run.status, tests: count('tests'), failures: count('fail'), skipped: count('skipped'), stage: owned };
  fs.writeFileSync(path.join(owned, 'result.json'), JSON.stringify(node, null, 2)); assert.equal(run.status, 0); assert.equal(node.skipped, 0);
  const check = spawnSync(process.execPath, [path.join(stage, 'launch.cjs'), '--check-only'], { cwd: root, encoding: 'utf8', windowsHide: true });
  fs.writeFileSync(path.join(evidence, 'launcher-check.log'), check.stdout + check.stderr, { flag: 'wx' }); assert.equal(check.status, 0); assert(check.stdout.includes('application not started'));
  for (const [name, digest] of Object.entries(read(path.join(evidence, 'protected-before.json')))) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, name);
  const result = { artifactCount: Object.keys(manifest).length, archiveFiles: members.length, sourceMappings: Object.keys(mappings).length,
    changedPayloads: changed, archiveChanged, promptOnlyRevisionConstantChanged: true, historyMatchesFixedSource: true,
    sameCleanIdentityAndPort: true, startupEntryWithFakeElectron: true, node, launcherCheckExit: check.status,
    realApiCalls: 0, appOrQqLaunched: false, userProfileRead: false };
  fs.writeFileSync(path.join(evidence, 'package-verification.json'), JSON.stringify(result, null, 2), { flag: 'wx' }); console.log(JSON.stringify(result));
}
try { main(); } catch (error) { console.error(error.stack); process.exitCode = 1; }
