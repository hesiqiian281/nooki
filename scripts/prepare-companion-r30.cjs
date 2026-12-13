'use strict';
// Same release assembly as R29; a new code directory preserves its rollback.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), home = path.join(root, '.runtime-cache/companion-ph1');
const prior = path.join(home, 'candidate-ph1-r29-existing-gallery');
const candidate = path.join(home, 'candidate-ph1-r30-daily-integration');
const evidence = path.join(root, '.runtime-cache/r30-daily-integration-20261112');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
assert(!fs.existsSync(candidate), 'R30 exists: resume without overwriting');
fs.mkdirSync(evidence, { recursive: true });
const protectedFiles = JSON.parse(fs.readFileSync(path.join(root, '.runtime-cache/r29-gallery-20261112/protected-before.json')));
const baseline = JSON.parse(fs.readFileSync(path.join(prior, 'manifest.json')));
for (const [name, digest] of Object.entries(baseline)) protectedFiles[path.relative(root, path.join(prior, 'bundle/win-unpacked', name))] = digest;
for (const name of fs.readdirSync(root).filter(name => /^Start-Companion.*\.cmd$/.test(name))) protectedFiles[name] = hash(fs.readFileSync(path.join(root, name)));
for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, name);
fs.writeFileSync(path.join(evidence, 'protected-before.json'), JSON.stringify(protectedFiles, null, 2), { flag: 'wx' });
fs.writeFileSync(path.join(evidence, 'owner.json'), JSON.stringify({
  taskId: 'whale-r30-daily-integration-20261112', sourceThreadId: '6af564ef-9ac4-8191-ad4c-c02c70ef0036',
  baseline: 'R29', status: 'in_progress', startedAt: new Date().toISOString(),
  realApiCalls: 0, applicationsStarted: false, privateDataRead: false,
}, null, 2), { flag: 'wx' });
const app = path.join(candidate, 'stage/app'), bundle = path.join(candidate, 'bundle/win-unpacked');
fs.mkdirSync(candidate);
for (const name of Object.keys(baseline)) {
  assert(!/resources\/engine\/(data|logs|backups)\/|(^|\/)\.env($|\.)/i.test(name));
  const destination = path.join(bundle, name); fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(path.join(prior, 'bundle/win-unpacked', name), destination, fs.constants.COPYFILE_EXCL);
}
asar.extractAll(path.join(bundle, 'resources/app.asar'), app);
function edit(file, pairs) {
  let source = fs.readFileSync(file, 'utf8');
  for (const [before, after] of pairs) { assert(source.includes(before), before); source = source.replaceAll(before, after); }
  fs.writeFileSync(file, source);
}
const identity = [['whalebuddy-r29-existing-gallery', 'whalebuddy-r30-daily-integration'], ['r29-existing-gallery-v1', 'r30-daily-integration-v1']];
edit(path.join(app, 'package.json'), [...identity, ['ph1-r29-existing-gallery', 'ph1-r30-daily-integration']]);
edit(path.join(app, 'desktop/daily-release.js'), [...identity, ['WhaleBuddy R29 Existing Gallery', 'WhaleBuddy R30 Daily Integration']]);
edit(path.join(app, 'desktop/runtime-status-export.js'), identity);
for (const name of ['desktop/app-windows.js', 'ui/index.html', 'ui/app.js']) {
  edit(path.join(app, name), [['R29 · 原图库接入', 'R30 · 日常整合修复']]);
}
for (const name of ['launch.cjs', 'watch-child.cjs']) fs.copyFileSync(path.join(prior, name), path.join(candidate, name), fs.constants.COPYFILE_EXCL);
edit(path.join(candidate, 'launch.cjs'), [['R29 existing-gallery trial.', 'R30 daily-integration trial.'], ['exit R28 workbench', 'exit R28/R29 workbench']]);
fs.writeFileSync(path.join(candidate, 'baseline-manifest.json'), JSON.stringify(baseline, null, 2), { flag: 'wx' });
fs.writeFileSync(path.join(candidate, 'stage-status.json'), JSON.stringify({
  packaged: false, profile: 'WhaleBuddy-R28-Unified-Daily-20261112', port: 18298,
  reusesR28Profile: true, privateDataCopied: false, applicationStarted: false,
}, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ candidate, baselineFiles: Object.keys(baseline).length, protectedFiles: Object.keys(protectedFiles).length, privateDataRead: 0, applicationStarted: false }));
