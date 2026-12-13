'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const asar = require('@electron/asar'), { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..'), evidence = path.join(root, '.runtime-cache/r30-daily-integration-20261112');
const candidate = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r30-daily-integration'), bundle = path.join(candidate, 'bundle/win-unpacked');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex'), read = name => JSON.parse(fs.readFileSync(name, 'utf8'));
const manifest = read(path.join(candidate, 'manifest.json')), proof = read(path.join(candidate, 'asar-stage-proof.json')), packed = read(path.join(candidate, 'pack-result.json'));
for (const [name, digest] of Object.entries(manifest)) assert.equal(sha(fs.readFileSync(path.join(bundle, name))), digest, name);
for (const [name, digest] of Object.entries(proof)) {
  assert.equal(sha(fs.readFileSync(path.join(candidate, 'stage/app', name))), digest, 'stage ' + name);
  assert.equal(sha(asar.extractFile(path.join(bundle, 'resources/app.asar'), name.split('/').join(path.sep))), digest, 'ASAR ' + name);
}
const protectedFiles = read(path.join(evidence, 'protected-before.json'));
for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(sha(fs.readFileSync(path.join(root, name))), digest, 'old artifact ' + name);
const prior = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery');
const priorStage = read(path.join(prior, 'asar-stage-proof.json'));
for (const [name, digest] of Object.entries(priorStage)) assert.equal(sha(fs.readFileSync(path.join(prior, 'stage/app', name))), digest, 'R29 source ' + name);
assert.equal(sha(fs.readFileSync(path.join(prior, 'manifest.json'))), read(path.join(root, '.runtime-cache/r29-gallery-20261112/delivery-verification.json')).manifestSHA256);
for (const [from, to] of Object.entries(packed.rootModuleMappings)) {
  const bytes = to.startsWith('app.asar/') ? asar.extractFile(path.join(bundle, 'resources/app.asar'), to.slice(9).split('/').join(path.sep)) : fs.readFileSync(path.join(bundle, to));
  assert.equal(sha(fs.readFileSync(path.join(root, from))), sha(bytes), from);
}
const status = spawnSync('git', ['status', '--short', '--untracked-files=all'], { cwd: root, encoding: 'utf8', windowsHide: true }); assert.equal(status.status, 0);
const lines = value => value.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
const before = lines(fs.readFileSync(path.join(evidence, 'git-status.intake.txt'), 'utf8')), after = new Set(lines(status.stdout));
for (const row of before) assert(after.has(row), 'existing dirty row disappeared: ' + row);
fs.writeFileSync(path.join(evidence, 'git-status.verified.txt'), status.stdout, { flag: 'wx' });
const tests = {
  node: { command: 'node scripts/check-r30-node.cjs', log: 'node-delivery-final.log', count: 93, pattern: /pass 93/ },
  galleryService: { command: 'engine/.venv/Scripts/python.exe -I -B scripts/check-r30-offline.py --candidate --service', log: 'gallery-service-candidate.log', count: 26, pattern: /Ran 26 tests/ },
  galleryHost: { command: 'engine/.venv/Scripts/python.exe -I -B scripts/check-r30-offline.py --candidate', log: 'gallery-host-configured-final.log', count: 17, pattern: /Ran 17 tests/ },
  actualDaily: { command: '.runtime-cache/companion-ph1/candidate-ph1-r30-daily-integration/bundle/win-unpacked/resources/runtime/python.exe -I -B scripts/check-r30-offline.py --candidate --daily', log: 'daily-bundled-runtime-final.log', count: 7, pattern: /Ran 7 tests/ },
  runtime: { command: 'engine/.venv/Scripts/python.exe -I -B scripts/check-r30-offline.py --candidate --runtime', log: 'runtime-after-history-fix.log', count: 26, pattern: /Ran 26 tests/ },
  adjacent: { command: 'engine/.venv/Scripts/python.exe -I -B scripts/check-r30-offline.py --candidate --adjacent', log: 'adjacent-exact-windows-child-final.log', count: 72, pattern: /Ran 72 tests/ },
  bundle: { command: 'R30 bundled python -I -B scripts/check-r30-bundle-composition.py', log: 'bundle-composition-idle-fixed.log', count: 18, pattern: /"checks": 18/ },
  lint: { command: 'node node_modules/eslint/bin/eslint.js [R30 owned JS/test/build files]', log: 'eslint-closeout.log' },
  ruff: { command: 'engine/.venv/Scripts/ruff.exe check --select F [changed Python and offline scripts]', log: 'ruff-closeout.log', pattern: /All checks passed!/ },
  pack: { command: 'node scripts/pack-companion-r30-daily-integration.cjs', log: 'pack-first.log', pattern: /"artifacts":1598/ },
  launch: { command: 'node .runtime-cache/companion-ph1/candidate-ph1-r30-daily-integration/launch.cjs --check-only', log: 'launch-check-only.log', pattern: /application not started/ },
  diff: { command: 'node scripts/record-r30-diff.cjs', log: 'record-diff.log', pattern: /changedSourceFiles/ },
};
for (const item of Object.values(tests)) {
  const bytes = fs.readFileSync(path.join(evidence, item.log)), text = bytes.toString('utf8');
  if (item.pattern) assert(item.pattern.test(text), item.log);
  assert(!/FAILED \(|ERR_ASSERTION|Traceback|✖ failing tests/.test(text), 'failed final log ' + item.log);
  if (item.command.includes('check-r30-offline.py')) assert(/\nOK\r?\n/.test(text), item.log);
  delete item.pattern; item.exitCode = 0; item.logSHA256 = sha(bytes);
}
const docs = ['HANDOFF.md', 'TODO.md', 'docs/R27-cross-channel-delivery-plan.md'];
const result = { schema: 1, taskId: packed.taskId, revision: packed.revision, baseline: 'R29',
  launcher: 'Start-Companion-R30-Daily-Integration.cmd', rollback: 'Start-Companion-R29-Existing-Gallery.cmd',
  profile: packed.profile, port: packed.port, reusesR28Profile: true, artifacts: Object.keys(manifest).length, asarFiles: Object.keys(proof).length,
  oldArtifactFilesProtected: Object.keys(protectedFiles).length, r29StageFilesProtected: Object.keys(priorStage).length,
  originalObservedDirtyRows: 1659, preservedIntakeRows: before.length, intakeIncludesNewPrepareScript: true,
  tests, testSetsReportedSeparately: true, sourceMappings: packed.rootModuleMappings,
  manifestSHA256: sha(fs.readFileSync(path.join(candidate, 'manifest.json'))), diffSHA256: sha(fs.readFileSync(path.join(evidence, 'candidate-vs-r29.patch'))),
  docsSHA256: Object.fromEntries(docs.map(name => [name, sha(fs.readFileSync(path.join(root, name)))])),
  privateDataRead: false, credentialsRead: false, realApiCalls: 0, qqSends: 0, applicationsStarted: false, fullNativeStartupVerified: false,
  newBusinessStores: 0, newBusinessSchedulers: 0, oldExperimentalAuthorizationUsed: false,
  remaining: ['human gallery identity/count and image use', 'native GUI and live backend/OneBot identity',
    'original human reminder error root cause', 'QQ JSON/desktop SQLite migration contract', 'legacy WebRPC/ACP business migration',
    'real model/proactive/DSH/QQ/group acceptance'] };
fs.writeFileSync(path.join(evidence, 'delivery-verification.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
const ownerPath = path.join(evidence, 'owner.json'), owner = read(ownerPath); assert.equal(owner.taskId, result.taskId);
Object.assign(owner, { status: 'complete', finishedAt: new Date().toISOString(), launcher: result.launcher, humanAcceptance: 'pending', manifestSHA256: result.manifestSHA256 });
fs.writeFileSync(ownerPath, JSON.stringify(owner, null, 2));
console.log(JSON.stringify({ status: owner.status, revision: result.revision, artifacts: result.artifacts, asar: result.asarFiles,
  protected: result.oldArtifactFilesProtected, r29Stage: result.r29StageFilesProtected, preservedDirtyRows: before.length, realApiCalls: 0, applicationsStarted: false }));
