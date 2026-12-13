'use strict';
// Immutable R31 payload -> independent R32 code. Reuses the same profile/port;
// never opens userData, settings, credentials or chat records.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), home = path.join(root, '.runtime-cache/companion-ph1');
const prior = path.join(home, 'candidate-ph1-r31-history-startup');
const candidate = path.join(home, 'candidate-ph1-r32-chat-repairs');
const evidence = path.join(root, '.runtime-cache/r32-chat-repairs-20261112');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
assert(!fs.existsSync(candidate), 'R32 exists; do not overwrite');
const baseline = JSON.parse(fs.readFileSync(path.join(prior, 'manifest.json'), 'utf8'));
const protectedFiles = JSON.parse(fs.readFileSync(path.join(root, '.runtime-cache/r31-history-startup-20261112/protected-before.json'), 'utf8'));
for (const [name, digest] of Object.entries(baseline)) protectedFiles[path.relative(root, path.join(prior, 'bundle/win-unpacked', name))] = digest;
const oldStage = JSON.parse(fs.readFileSync(path.join(prior, 'asar-stage-proof.json'), 'utf8'));
for (const [name, digest] of Object.entries(oldStage)) protectedFiles[path.relative(root, path.join(prior, 'stage/app', name))] = digest;
for (const name of fs.readdirSync(root).filter(name => /^Start-Companion.*\.cmd$/.test(name))) protectedFiles[name] = hash(fs.readFileSync(path.join(root, name)));
for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, name);
fs.writeFileSync(path.join(evidence, 'protected-before.json'), JSON.stringify(protectedFiles, null, 2), { flag: 'wx' });
fs.writeFileSync(path.join(evidence, 'owner.json'), JSON.stringify({
  taskId: 'whale-r32-chat-repairs-20261112', sourceThreadId: '6af564ef-9ac4-8191-ad4c-c02c70ef0036',
  baseline: 'R31', status: 'in_progress', startedAt: new Date().toISOString(),
  scope: 'gallery_reminder_batch_repairs', realApiCalls: 0, privateDataRead: false, userApplicationsStarted: false,
}, null, 2), { flag: 'wx' });
const app = path.join(candidate, 'stage/app'), bundle = path.join(candidate, 'bundle/win-unpacked');
fs.mkdirSync(candidate);
for (const name of Object.keys(baseline)) {
  assert(!/resources\/engine\/(data|logs|backups)\/|(^|\/)\.env($|\.)/i.test(name));
  const destination = path.join(bundle, name);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(path.join(prior, 'bundle/win-unpacked', name), destination, fs.constants.COPYFILE_EXCL);
}
asar.extractAll(path.join(bundle, 'resources/app.asar'), app);
function edit(file, pairs) {
  let source = fs.readFileSync(file, 'utf8');
  for (const [before, after] of pairs) { assert(source.includes(before), before); source = source.replaceAll(before, after); }
  fs.writeFileSync(file, source);
}
const identity = [['whalebuddy-r31-history-startup', 'whalebuddy-r32-chat-repairs'], ['r31-history-startup-v1', 'r32-chat-repairs-v1']];
edit(path.join(app, 'package.json'), [...identity, ['ph1-r31-history-startup', 'ph1-r32-chat-repairs']]);
edit(path.join(app, 'desktop/daily-release.js'), [...identity, ['WhaleBuddy R31 History Startup', 'WhaleBuddy R32 Chat Repairs']]);
edit(path.join(app, 'desktop/runtime-status-export.js'), identity);
for (const name of ['desktop/app-windows.js', 'ui/index.html', 'ui/app.js']) edit(path.join(app, name), [['R31 · 历史加载修复', 'R32 · 图库提醒与分条修复']]);
for (const name of ['launch.cjs', 'watch-child.cjs']) fs.copyFileSync(path.join(prior, name), path.join(candidate, name), fs.constants.COPYFILE_EXCL);
edit(path.join(candidate, 'launch.cjs'), [['R31 history-startup trial.', 'R32 chat-repairs trial.'], ['exit R28/R29/R30 workbench', 'exit R28/R29/R30/R31 workbench']]);
fs.writeFileSync(path.join(candidate, 'baseline-manifest.json'), JSON.stringify(baseline, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ candidate, baselineFiles: Object.keys(baseline).length, protectedFiles: Object.keys(protectedFiles).length, privateDataCopied: false }));
