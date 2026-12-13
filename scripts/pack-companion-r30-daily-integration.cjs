'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), home = path.join(root, '.runtime-cache/companion-ph1');
const candidate = path.join(home, 'candidate-ph1-r30-daily-integration'), prior = path.join(home, 'candidate-ph1-r29-existing-gallery');
const evidence = path.join(root, '.runtime-cache/r30-daily-integration-20261112'), app = path.join(candidate, 'stage/app'), bundle = path.join(candidate, 'bundle/win-unpacked');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex'), read = name => JSON.parse(fs.readFileSync(name, 'utf8'));
const archive = (file, name) => asar.extractFile(file, name.split('/').join(path.sep));
function files(directory, prefix = '') { return fs.readdirSync(directory, { withFileTypes: true }).flatMap(item => {
  assert(!item.isSymbolicLink()); const name = prefix + item.name;
  return item.isDirectory() ? files(path.join(directory, item.name), name + '/') : [name];
}); }
async function main() {
  assert(!fs.existsSync(path.join(candidate, 'manifest.json')), 'R30 already sealed');
  assert(!fs.existsSync(path.join(root, 'Start-Companion-R30-Daily-Integration.cmd')), 'launcher exists');
  const owner = read(path.join(evidence, 'owner.json')); assert.equal(owner.taskId, 'whale-r30-daily-integration-20261112'); assert.equal(owner.status, 'in_progress');
  const protectedFiles = read(path.join(evidence, 'protected-before.json'));
  for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(sha(fs.readFileSync(path.join(root, name))), digest, 'old artifact ' + name);
  const oldStage = read(path.join(prior, 'asar-stage-proof.json'));
  for (const [name, digest] of Object.entries(oldStage)) assert.equal(sha(fs.readFileSync(path.join(prior, 'stage/app', name))), digest, 'R29 stage ' + name);
  const baseline = read(path.join(candidate, 'baseline-manifest.json'));
  const backendAllowed = new Set(['core/r29_legacy_gallery.py', 'core/r29_gallery_host.py', 'core/r26_capability_host.py', 'core/r28_runtime.py', 'plugins/desktop_app.py'].map(name => 'resources/engine/' + name));
  for (const name of files(bundle).filter(name => name !== 'resources/app.asar' && !backendAllowed.has(name))) {
    assert.equal(sha(fs.readFileSync(path.join(bundle, name))), baseline[name], 'unrelated artifact changed ' + name);
  }
  const metadata = read(path.join(app, 'package.json')); assert.equal(metadata.whaleExperienceRevision, 'ph1-r30-daily-integration');
  const identity = fs.readFileSync(path.join(app, 'desktop/daily-release.js'), 'utf8');
  for (const text of ['WhaleBuddy-R28-Unified-Daily-20261112', 'port: 18298', "environment.WHALE_R29_EXISTING_GALLERY = '1'"]) assert(identity.includes(text));
  const maps = Object.fromEntries(['r29_legacy_gallery.py', 'r29_gallery_host.py', 'r26_capability_host.py', 'r28_runtime.py']
    .map(name => ['engine/core/' + name, 'resources/engine/core/' + name]));
  Object.assign(maps, Object.fromEntries(['ui/chat-burst.js', 'ui/r29-gallery-ui.js', 'ui/r27-daily-ui.js', 'desktop/r29-gallery-ipc.js'].map(name => [name, 'app.asar/' + name])));
  for (const [from, to] of Object.entries(maps)) assert.equal(sha(fs.readFileSync(path.join(root, from))), sha(fs.readFileSync(to.startsWith('app.asar/') ? path.join(app, to.slice(9)) : path.join(bundle, to))), from);
  const stageFiles = files(app), allowed = new Set(['package.json', 'desktop/daily-release.js', 'desktop/runtime-status-export.js', 'desktop/app-windows.js',
    'desktop/r28-daily-ipc.js', 'desktop/ipc-chat.js', 'desktop/preload.js', 'desktop/r24-readonly-task.js', 'desktop/r29-gallery-ipc.js', 'desktop/r27-daily-ipc.js',
    'ui/index.html', 'ui/app.js', 'ui/chat-burst.js', 'ui/r29-gallery-ui.js', 'ui/r27-daily-ui.js', 'ui/r28-work-progress-ui.js']);
  const changes = {};
  for (const name of stageFiles) {
    assert(!/(^|\/)\.env($|\.)|__pycache__/.test(name));
    const bytes = fs.readFileSync(path.join(app, name)), old = archive(path.join(prior, 'bundle/win-unpacked/resources/app.asar'), name);
    if (sha(old) !== sha(bytes)) { assert(allowed.has(name), 'unrelated ASAR change ' + name); changes[name] = { before: sha(old), after: sha(bytes) }; }
  }
  await asar.createPackage(app, path.join(bundle, 'resources/app.asar'));
  const proof = {};
  for (const name of stageFiles) { const digest = sha(fs.readFileSync(path.join(app, name))); assert.equal(sha(archive(path.join(bundle, 'resources/app.asar'), name)), digest, name); proof[name] = digest; }
  const manifest = Object.fromEntries(files(bundle).map(name => [name, sha(fs.readFileSync(path.join(bundle, name)))]));
  for (const name of Object.keys(manifest)) assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\/|__pycache__/i.test(name), name);
  const result = { taskId: owner.taskId, revision: metadata.whaleExperienceRevision, artifactCount: Object.keys(manifest).length, asarFileCount: stageFiles.length,
    protectedCount: Object.keys(protectedFiles).length, r29StageProtectedCount: Object.keys(oldStage).length,
    changed: Object.keys(manifest).filter(name => manifest[name] !== baseline[name]), asarChanged: changes, rootModuleMappings: maps,
    profile: 'WhaleBuddy-R28-Unified-Daily-20261112', port: 18298, reusesR28Profile: true,
    privateDataCopied: false, applicationStarted: false, realApiCalls: 0, qqSends: 0 };
  for (const [name, value] of [['pack-result.json', result], ['asar-stage-proof.json', proof], ['manifest.json', manifest]]) fs.writeFileSync(path.join(candidate, name), JSON.stringify(value, null, 2), { flag: 'wx' });
  fs.writeFileSync(path.join(root, 'Start-Companion-R30-Daily-Integration.cmd'), '@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r30-daily-integration\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n', { flag: 'wx' });
  const status = read(path.join(candidate, 'stage-status.json')); Object.assign(status, { packaged: true, revision: result.revision }); fs.writeFileSync(path.join(candidate, 'stage-status.json'), JSON.stringify(status, null, 2));
  console.log(JSON.stringify({ artifacts: result.artifactCount, asar: result.asarFileCount, protected: result.protectedCount, oldR29Stage: result.r29StageProtectedCount, changed: result.changed, applicationStarted: false }));
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
