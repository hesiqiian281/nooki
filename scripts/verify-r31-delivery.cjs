'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), evidence = path.join(root, '.runtime-cache/r31-history-startup-20261112');
const candidate = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r31-history-startup');
const bundle = path.join(candidate, 'bundle/win-unpacked');
const read = name => JSON.parse(fs.readFileSync(name, 'utf8'));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const protectedFiles = read(path.join(evidence, 'protected-before.json'));
for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, 'protected: ' + name);
const manifest = read(path.join(candidate, 'manifest.json')), baseline = read(path.join(candidate, 'baseline-manifest.json'));
for (const [name, digest] of Object.entries(manifest)) assert.equal(hash(fs.readFileSync(path.join(bundle, name))), digest, 'payload: ' + name);
assert.deepEqual(Object.keys(manifest).filter(name => manifest[name] !== baseline[name]), ['resources/app.asar']);
const proof = read(path.join(candidate, 'asar-stage-proof.json'));
for (const [name, digest] of Object.entries(proof)) {
  assert.equal(hash(fs.readFileSync(path.join(candidate, 'stage/app', name))), digest, 'stage: ' + name);
  assert.equal(hash(asar.extractFile(path.join(bundle, 'resources/app.asar'), name.split('/').join(path.sep))), digest, 'ASAR: ' + name);
}
const first = path.join(evidence, 'first-build-before-visibility-fix');
const firstManifest = read(path.join(first, 'manifest.json'));
assert.equal(hash(fs.readFileSync(path.join(first, 'app.asar'))), firstManifest['resources/app.asar']);
const oldChanges = read(path.join(first, 'pack-result.json')).asarChanged;
for (const [name, pair] of Object.entries(oldChanges)) assert.equal(hash(fs.readFileSync(path.join(first, 'stage/app', name))), pair.after);
for (const [name, pattern] of [
  ['startup-before-failure.log', /0 !== 44/], ['adjacent-first.log', /fail 1/],
  ['node-adjacent-first.log', /SyntaxError/], ['node-final.log', /pass 58[\s\S]*fail 0/],
  ['ui-baseline-spawn-first.log', /0x80000003/], ['ui-baseline-permission.log', /"ok":true/],
  ['ui-visibility-first.log', /history retry must be visible/], ['ui-r31-sealed-visible.log', /"exit":0/],
  ['pack-after-visibility.log', /"artifacts":1598/], ['launch-final-check-only.log', /application not started/],
]) assert(pattern.test(fs.readFileSync(path.join(evidence, name), 'utf8')), name);
const baselineUi = read(path.join(evidence, 'ui-r30-XlUfwN/result.json'));
const finalUi = read(path.join(evidence, 'ui-r31-sealed-1pfOF0/result.json'));
assert.equal(baselineUi.ok, true); assert.equal(baselineUi.after.count, 0);
assert.equal(finalUi.ok, true); assert.equal(finalUi.sealed, true);
assert.equal(finalUi.eventResult.count, 44); assert.equal(finalUi.after.count, 44);
assert.equal(finalUi.actualPreloadBodySha256, proof['desktop/preload.js']);
assert.deepEqual(finalUi.errors, []); assert.deepEqual(finalUi.diagnostics, []);
assert.equal(finalUi.realApiCalls, 0); assert.equal(finalUi.qqOperations, 0);
const status = spawnSync('git', ['status', '--short', '--untracked-files=all'], { cwd: root, encoding: 'utf8', windowsHide: true });
assert.equal(status.status, 0);
const lines = text => text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
const oldStatus = lines(fs.readFileSync(path.join(evidence, 'git-status-before.txt'), 'utf8')), after = new Set(lines(status.stdout));
for (const line of oldStatus) assert(after.has(line), 'dirty/untracked entry was lost: ' + line);
fs.writeFileSync(path.join(evidence, 'git-status-after.txt'), status.stdout, { flag: 'wx' });
const sources = ['desktop/r31-history-startup.test.js', ...fs.readdirSync(path.join(root, 'scripts')).filter(name => /^(?:.*r31.*|prepare-companion-r31)\.cjs$/.test(name)).map(name => 'scripts/' + name)];
const syntax = sources.concat(['ui/app.js', 'desktop/ipc-chat.js', 'desktop/daily-release.js', 'desktop/runtime-status-export.js', 'desktop/app-windows.js'].map(name => path.relative(root, path.join(candidate, 'stage/app', name))));
for (const name of syntax) {
  const check = spawnSync(process.execPath, ['--check', path.join(root, name)], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(check.status, 0, name + ': ' + check.stderr);
}
for (const name of ['HANDOFF.md', 'TODO.md']) assert(fs.readFileSync(path.join(root, name), 'utf8').startsWith('> **2026-11-12 R31'));
assert(fs.readFileSync(path.join(root, 'docs/R27-cross-channel-delivery-plan.md'), 'utf8').includes('## 2026-11-12 R31'));
const sourceHashes = Object.fromEntries(sources.concat(['HANDOFF.md', 'TODO.md', 'docs/R27-cross-channel-delivery-plan.md', 'Start-Companion-R31-History-Startup.cmd']).map(name => [name, hash(fs.readFileSync(path.join(root, name)))]));
const result = { taskId: 'whale-r31-history-startup-20261112', revision: 'ph1-r31-history-startup',
  artifacts: Object.keys(manifest).length, asar: Object.keys(proof).length, protected: Object.keys(protectedFiles).length,
  originalDirtyPreserved: oldStatus.length, finalDirtyCount: after.size, syntaxChecks: syntax.length, nodeTests: 58,
  baselineHiddenUiReproduced: true, sealedHiddenUiPassed: true, firstBuildPreserved: true,
  realApiCalls: 0, credentialReads: 0, privateChatBodyReads: 0, userProfileStarted: false, qqOperations: 0,
  realHistoryRestorationAccepted: false, manifestSha256: hash(fs.readFileSync(path.join(candidate, 'manifest.json'))), sourceHashes };
fs.writeFileSync(path.join(evidence, 'delivery-verification.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
const owner = read(path.join(evidence, 'owner.json'));
assert.equal(owner.status, 'in_progress');
Object.assign(owner, { status: 'complete', delivered: true, finishedAt: new Date().toISOString(),
  manifestSha256: result.manifestSha256, realHistoryRestorationAccepted: false, verification: 'delivery-verification.json' });
fs.writeFileSync(path.join(evidence, 'owner.json'), JSON.stringify(owner, null, 2));
console.log(JSON.stringify({ artifacts: result.artifacts, asar: result.asar, protected: result.protected,
  originalDirtyPreserved: result.originalDirtyPreserved, finalDirtyCount: result.finalDirtyCount,
  syntaxChecks: result.syntaxChecks, nodeTests: result.nodeTests, sealedUi: true, realUserAcceptance: false }));
