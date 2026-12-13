'use strict';
// Seal only this unpublished R32. Old candidates and their stages are immutable.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict'), { spawnSync } = require('node:child_process'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), home = path.join(root, '.runtime-cache/companion-ph1');
const prior = path.join(home, 'candidate-ph1-r31-history-startup'), candidate = path.join(home, 'candidate-ph1-r32-chat-repairs');
const evidence = path.join(root, '.runtime-cache/r32-chat-repairs-20261112');
const app = path.join(candidate, 'stage/app'), bundle = path.join(candidate, 'bundle/win-unpacked');
const read = name => JSON.parse(fs.readFileSync(name, 'utf8'));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function files(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(item => {
    assert(!item.isSymbolicLink()); const name = prefix + item.name;
    return item.isDirectory() ? files(path.join(directory, item.name), name + '/') : [name];
  });
}
async function main() {
  assert(!fs.existsSync(path.join(candidate, 'manifest.json')), 'R32 already sealed');
  assert(!fs.existsSync(path.join(root, 'Start-Companion-R32-Chat-Repairs.cmd')), 'R32 entry occupied');
  const owner = read(path.join(evidence, 'owner.json')); assert.equal(owner.status, 'in_progress');
  assert.equal(owner.taskId, 'whale-r32-chat-repairs-20261112');
  const protectedFiles = read(path.join(evidence, 'protected-before.json'));
  for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, 'old artifact ' + name);
  const baseline = read(path.join(candidate, 'baseline-manifest.json'));
  const engineChanges = new Set(['core/chat_presentation.py', 'core/memes.py', 'core/r29_gallery_host.py', 'core/r29_legacy_gallery.py',
    'core/desktop_memory_natural.py', 'core/natural_capability_router.py', 'core/desktop_daily_delivery.py',
    'core/r26_capability_host.py', 'plugins/desktop_app.py'].map(name => 'resources/engine/' + name));
  for (const name of files(bundle)) if (name !== 'resources/app.asar' && !engineChanges.has(name))
    assert.equal(hash(fs.readFileSync(path.join(bundle, name))), baseline[name], 'unrelated payload ' + name);
  const proofBefore = read(path.join(prior, 'asar-stage-proof.json')), stageFiles = files(app);
  assert.deepEqual(stageFiles.slice().sort(), Object.keys(proofBefore).sort(), 'no new application framework or files');
  const allowed = new Set(['package.json', 'desktop/daily-release.js', 'desktop/runtime-status-export.js', 'desktop/app-windows.js',
    'desktop/ipc-chat.js', 'desktop/preload.js', 'desktop/r29-gallery-ipc.js', 'ui/app.js', 'ui/index.html',
    'ui/chat-presentation.js', 'ui/r29-gallery-ui.js', 'ui/r29-gallery.css']);
  const changes = {}, pairs = [];
  for (const name of stageFiles) {
    const bytes = fs.readFileSync(path.join(app, name)), digest = hash(bytes);
    if (digest !== proofBefore[name]) {
      assert(allowed.has(name), 'unrelated ASAR ' + name);
      const before = asar.extractFile(path.join(prior, 'bundle/win-unpacked/resources/app.asar'), name.split('/').join(path.sep));
      assert.equal(hash(before), proofBefore[name]);
      changes[name] = { before: proofBefore[name], after: digest };
      pairs.push({ name, before: before.toString('utf8'), after: bytes.toString('utf8') });
    }
  }
  assert.equal(Object.keys(changes).length, allowed.size);
  for (const name of engineChanges) {
    const before = fs.readFileSync(path.join(prior, 'bundle/win-unpacked', name));
    const after = fs.readFileSync(path.join(bundle, name)); assert.notEqual(hash(after), baseline[name], name);
    pairs.push({ name, before: before.toString('utf8'), after: after.toString('utf8') });
  }
  const metadata = read(path.join(app, 'package.json'));
  assert.equal(metadata.whaleExperienceRevision, 'ph1-r32-chat-repairs');
  const release = fs.readFileSync(path.join(app, 'desktop/daily-release.js'), 'utf8');
  for (const value of ['WhaleBuddy-R28-Unified-Daily-20261112', 'port: 18298', "appId: 'cn.whalebuddy.desktop.r28'"]) assert(release.includes(value));
  const code = 'import sys,json,difflib\nsys.stdout.reconfigure(encoding="utf-8")\nfor p in json.loads(sys.stdin.buffer.read().decode("utf-8")):\n sys.stdout.writelines(difflib.unified_diff(p["before"].splitlines(True),p["after"].splitlines(True),fromfile="R31/"+p["name"],tofile="R32/"+p["name"]))\n';
  const diff = spawnSync(path.join(bundle, 'resources/runtime/python.exe'), ['-I', '-B', '-c', code], {
    cwd: root, encoding: 'utf8', input: JSON.stringify(pairs), windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024,
  });
  assert.equal(diff.status, 0, diff.error?.message || diff.stderr);
  fs.writeFileSync(path.join(evidence, 'candidate-vs-r31.patch'), diff.stdout, { flag: 'wx' });
  await asar.createPackage(app, path.join(bundle, 'resources/app.asar'));
  const proof = {};
  for (const name of stageFiles) {
    proof[name] = hash(fs.readFileSync(path.join(app, name)));
    assert.equal(hash(asar.extractFile(path.join(bundle, 'resources/app.asar'), name.split('/').join(path.sep))), proof[name], name);
  }
  const manifest = Object.fromEntries(files(bundle).map(name => [name, hash(fs.readFileSync(path.join(bundle, name)))]));
  assert.deepEqual(Object.keys(manifest).sort(), Object.keys(baseline).sort());
  const changed = Object.keys(manifest).filter(name => manifest[name] !== baseline[name]);
  assert.deepEqual(changed.slice().sort(), ['resources/app.asar', ...engineChanges].sort());
  for (const name of Object.keys(manifest)) assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\/|__pycache__/i.test(name));
  const result = { taskId: owner.taskId, revision: metadata.whaleExperienceRevision, artifactCount: Object.keys(manifest).length,
    asarFileCount: stageFiles.length, protectedCount: Object.keys(protectedFiles).length, changed, asarChanged: changes,
    profile: 'WhaleBuddy-R28-Unified-Daily-20261112', port: 18298, privateDataCopied: false, realApiCalls: 0, userApplicationsStarted: false, qqSends: 0 };
  for (const [name, value] of [['pack-result.json', result], ['asar-stage-proof.json', proof], ['manifest.json', manifest]])
    fs.writeFileSync(path.join(candidate, name), JSON.stringify(value, null, 2), { flag: 'wx' });
  fs.writeFileSync(path.join(root, 'Start-Companion-R32-Chat-Repairs.cmd'), '@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r32-chat-repairs\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n', { flag: 'wx' });
  console.log(JSON.stringify({ artifacts: result.artifactCount, asar: result.asarFileCount, protected: result.protectedCount,
    changed, asarSourceCount: Object.keys(changes).length, realApiCalls: 0 }));
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
