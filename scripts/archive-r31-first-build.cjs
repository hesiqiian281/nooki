'use strict';
// Preserve this task's unpublished first ASAR and proofs after a failing visual
// check. Never touches R30/R29 or any user candidate/data. No recursive moves.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const candidate = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r31-history-startup');
const evidence = path.join(root, '.runtime-cache/r31-history-startup-20261112');
const archive = path.join(evidence, 'first-build-before-visibility-fix');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
assert(!fs.existsSync(archive));
const owner = read(path.join(evidence, 'owner.json'));
assert.equal(owner.taskId, 'whale-r31-history-startup-20261112'); assert.equal(owner.status, 'in_progress');
assert(fs.readFileSync(path.join(evidence, 'ui-visibility-first.log'), 'utf8').includes('history retry must be visible'));
const manifest = read(path.join(candidate, 'manifest.json')), pack = read(path.join(candidate, 'pack-result.json'));
for (const [name, digest] of Object.entries(manifest)) assert.equal(hash(fs.readFileSync(path.join(candidate, 'bundle/win-unpacked', name))), digest);
fs.mkdirSync(archive);
for (const name of Object.keys(pack.asarChanged)) {
  const target = path.join(archive, 'stage/app', name); fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(candidate, 'stage/app', name), target, fs.constants.COPYFILE_EXCL);
  assert.equal(hash(fs.readFileSync(target)), pack.asarChanged[name].after);
}
for (const name of ['manifest.json', 'asar-stage-proof.json', 'pack-result.json']) fs.renameSync(path.join(candidate, name), path.join(archive, name));
fs.renameSync(path.join(candidate, 'bundle/win-unpacked/resources/app.asar'), path.join(archive, 'app.asar'));
assert.equal(hash(fs.readFileSync(path.join(archive, 'app.asar'))), manifest['resources/app.asar']);
fs.renameSync(path.join(evidence, 'candidate-vs-r30.patch'), path.join(archive, 'candidate-vs-r30.patch'));
fs.copyFileSync(path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r30-daily-integration/bundle/win-unpacked/resources/app.asar'),
  path.join(candidate, 'bundle/win-unpacked/resources/app.asar'), fs.constants.COPYFILE_EXCL);
Object.assign(owner, { firstBuildPreservedAt: path.relative(root, archive), reviewFinding: 'retry_button_clipped_in_history_scroll', delivered: false });
fs.writeFileSync(path.join(evidence, 'owner.json'), JSON.stringify(owner, null, 2));
console.log(JSON.stringify({ archived: path.relative(root, archive), oldR30R29Touched: false, runtimeCopied: false }));
