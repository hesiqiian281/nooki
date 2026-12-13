'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), home = path.join(root, '.runtime-cache/companion-ph1');
const candidate = path.join(home, 'candidate-ph1-r31-history-startup'), prior = path.join(home, 'candidate-ph1-r30-daily-integration');
const evidence = path.join(root, '.runtime-cache/r31-history-startup-20261112');
const app = path.join(candidate, 'stage/app'), bundle = path.join(candidate, 'bundle/win-unpacked');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const read = name => JSON.parse(fs.readFileSync(name, 'utf8'));
function files(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(item => {
    assert(!item.isSymbolicLink()); const name = prefix + item.name;
    return item.isDirectory() ? files(path.join(directory, item.name), name + '/') : [name];
  });
}
async function main() {
  assert(!fs.existsSync(path.join(candidate, 'manifest.json')), 'R31 already sealed');
  const owner = read(path.join(evidence, 'owner.json')); assert.equal(owner.status, 'in_progress');
  const launcher = path.join(root, 'Start-Companion-R31-History-Startup.cmd');
  const launcherText = '@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r31-history-startup\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n';
  if (fs.existsSync(launcher)) {
    assert.equal(owner.delivered, false); assert(owner.firstBuildPreservedAt);
    assert.equal(fs.readFileSync(launcher, 'utf8'), launcherText, 'only this unpublished task launcher');
    assert(fs.existsSync(path.join(root, owner.firstBuildPreservedAt, 'manifest.json')));
  }
  const protectedFiles = read(path.join(evidence, 'protected-before.json'));
  for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(sha(fs.readFileSync(path.join(root, name))), digest, name);
  const baseline = read(path.join(candidate, 'baseline-manifest.json'));
  for (const name of files(bundle)) assert.equal(sha(fs.readFileSync(path.join(bundle, name))), baseline[name], 'unrelated prepack artifact: ' + name);
  const oldStage = read(path.join(prior, 'asar-stage-proof.json'));
  const stageFiles = files(app);
  assert.deepEqual([...stageFiles].sort(), Object.keys(oldStage).sort(), 'no additional business modules/files');
  const allowed = new Set(['package.json', 'desktop/daily-release.js', 'desktop/runtime-status-export.js',
    'desktop/app-windows.js', 'desktop/ipc-chat.js', 'ui/index.html', 'ui/app.js']);
  const changes = {}, pairs = [];
  for (const name of stageFiles) {
    const bytes = fs.readFileSync(path.join(app, name)), digest = sha(bytes);
    if (digest !== oldStage[name]) {
      assert(allowed.has(name), 'unexpected ASAR delta ' + name);
      const before = asar.extractFile(path.join(prior, 'bundle/win-unpacked/resources/app.asar'), name.split('/').join(path.sep));
      assert.equal(sha(before), oldStage[name]);
      changes[name] = { before: oldStage[name], after: digest };
      pairs.push({ name, before: before.toString('utf8'), after: bytes.toString('utf8') });
    }
  }
  assert.equal(Object.keys(changes).length, allowed.size);
  const metadata = read(path.join(app, 'package.json'));
  assert.equal(metadata.whaleExperienceRevision, 'ph1-r31-history-startup');
  const identity = fs.readFileSync(path.join(app, 'desktop/daily-release.js'), 'utf8');
  for (const literal of ['WhaleBuddy-R28-Unified-Daily-20261112', 'port: 18298', "appId: 'cn.whalebuddy.desktop.r28'"]) assert(identity.includes(literal));
  const ipc = fs.readFileSync(path.join(app, 'desktop/ipc-chat.js'), 'utf8');
  const oldIpc = fs.readFileSync(path.join(prior, 'stage/app/desktop/ipc-chat.js'), 'utf8');
  assert.equal(ipc, oldIpc.replace('mode=${encodeURIComponent(mode)}`);', 'mode=${encodeURIComponent(mode)}`, { timeoutMs: 15000 });'));
  // Diff only owned code strings. Installed bundled Python, no imports of app/data.
  const code = 'import sys,json,difflib\nsys.stdout.reconfigure(encoding="utf-8")\nfor p in json.loads(sys.stdin.buffer.read().decode("utf-8")):\n sys.stdout.writelines(difflib.unified_diff(p["before"].splitlines(True),p["after"].splitlines(True),fromfile="R30/"+p["name"],tofile="R31/"+p["name"]))\n';
  const diff = spawnSync(path.join(bundle, 'resources/runtime/python.exe'), ['-I', '-B', '-c', code], {
    cwd: root, encoding: 'utf8', input: JSON.stringify(pairs), windowsHide: true, timeout: 10000, maxBuffer: 2 * 1024 * 1024,
  });
  assert.equal(diff.status, 0, diff.stderr || diff.error?.message);
  fs.writeFileSync(path.join(evidence, 'candidate-vs-r30.patch'), diff.stdout, { flag: 'wx' });
  await asar.createPackage(app, path.join(bundle, 'resources/app.asar'));
  const proof = {};
  for (const name of stageFiles) {
    const digest = sha(fs.readFileSync(path.join(app, name)));
    assert.equal(sha(asar.extractFile(path.join(bundle, 'resources/app.asar'), name.split('/').join(path.sep))), digest, name);
    proof[name] = digest;
  }
  const manifest = Object.fromEntries(files(bundle).map(name => [name, sha(fs.readFileSync(path.join(bundle, name)))]));
  assert.deepEqual(Object.keys(manifest).sort(), Object.keys(baseline).sort());
  assert.deepEqual(Object.keys(manifest).filter(name => manifest[name] !== baseline[name]), ['resources/app.asar']);
  const result = { taskId: owner.taskId, revision: metadata.whaleExperienceRevision, artifactCount: Object.keys(manifest).length,
    asarFileCount: stageFiles.length, protectedCount: Object.keys(protectedFiles).length, changed: ['resources/app.asar'], asarChanged: changes,
    profile: 'WhaleBuddy-R28-Unified-Daily-20261112', port: 18298, backendCodeUnchanged: true,
    privateDataCopied: false, userApplicationsStarted: false, realApiCalls: 0, qqSends: 0 };
  for (const [name, value] of [['pack-result.json', result], ['asar-stage-proof.json', proof], ['manifest.json', manifest]])
    fs.writeFileSync(path.join(candidate, name), JSON.stringify(value, null, 2), { flag: 'wx' });
  if (!fs.existsSync(launcher)) fs.writeFileSync(launcher, launcherText, { flag: 'wx' });
  console.log(JSON.stringify({ artifacts: result.artifactCount, asar: result.asarFileCount, protected: result.protectedCount,
    changed: result.changed, sourceFilesChanged: Object.keys(changes), userApplicationsStarted: false }));
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
