'use strict';
// R32 remains sealed. This only reads reviewed code/artifacts, never userData.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict'), cp = require('node:child_process'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), home = path.join(root, '.runtime-cache/companion-ph1');
const prior = path.join(home, 'candidate-ph1-r32-chat-repairs');
const candidate = path.join(home, 'candidate-ph1-r33-daily-experience');
const evidence = path.join(root, '.runtime-cache/r33-daily-experience-20261112');
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
assert(!fs.existsSync(candidate) && !fs.existsSync(evidence), 'R33 occupied; preserve existing work');
const baseline = read(path.join(prior, 'manifest.json'));
const protectedFiles = read(path.join(root, '.runtime-cache/r32-chat-repairs-20261112/protected-before.json'));
for (const [name, digest] of Object.entries(baseline)) protectedFiles[path.relative(root, path.join(prior, 'bundle/win-unpacked', name))] = digest;
for (const [name, digest] of Object.entries(read(path.join(prior, 'asar-stage-proof.json')))) protectedFiles[path.relative(root, path.join(prior, 'stage/app', name))] = digest;
for (const name of fs.readdirSync(root).filter(n => /^Start-Companion.*\.cmd$/.test(n))) protectedFiles[name] = hash(fs.readFileSync(path.join(root, name)));
for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, name);
fs.mkdirSync(evidence);
fs.writeFileSync(path.join(evidence, 'protected-before.json'), JSON.stringify(protectedFiles, null, 2), { flag: 'wx' });
const status = cp.spawnSync('git', ['status', '--short', '--untracked-files=all'], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
assert.equal(status.status, 0); fs.writeFileSync(path.join(evidence, 'git-before.txt'), status.stdout, { flag: 'wx' });
const sourceFiles = ['HANDOFF.md', 'TODO.md', 'docs/R27-cross-channel-delivery-plan.md',
  'engine/core/r26_capability_host.py', 'engine/core/r28_runtime.py', 'engine/core/r28_delivery_contract.py',
  'engine/core/r27_reminder_overview.py', 'engine/core/r27_reminder_cancel.py', 'engine/core/r28_sticker_protocol.py',
  'engine/core/natural_capability_router.py', 'ui/r29-gallery-ui.js', 'ui/r29-gallery.css', 'ui/r28-daily-ui.js',
  'ui/r26-capabilities.js', 'ui/r27-daily-ui.js', 'desktop/r26-capability-ipc.js', 'desktop/r27-daily-ipc.js'];
const sourceBefore = {};
for (const name of sourceFiles) {
  const bytes = fs.readFileSync(path.join(root, name)); sourceBefore[name] = hash(bytes);
  const dest = path.join(evidence, 'source-before', name); fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, bytes, { flag: 'wx' });
}
fs.writeFileSync(path.join(evidence, 'source-before.json'), JSON.stringify(sourceBefore, null, 2), { flag: 'wx' });
fs.writeFileSync(path.join(evidence, 'owner.json'), JSON.stringify({ taskId: 'whale-r33-daily-experience-20261112',
  sourceThreadId: '6af5ce04-d870-8191-81d8-88fb164ec02a', baseline: 'R32', status: 'in_progress', startedAt: new Date().toISOString(),
  scope: 'explicit_local_reminders_durable_chat_overview_gallery_ordered_sticker', singleExecutor: true,
  realApiCalls: 0, privateDataRead: false, userApplicationsStarted: false, oldExperimentsResumed: false,
}, null, 2), { flag: 'wx' });
const app = path.join(candidate, 'stage/app'), bundle = path.join(candidate, 'bundle/win-unpacked');
fs.mkdirSync(candidate);
for (const name of Object.keys(baseline)) {
  assert(!/resources\/engine\/(data|logs|backups)\/|(^|\/)\.env($|\.)/i.test(name));
  const dest = path.join(bundle, name); fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(prior, 'bundle/win-unpacked', name), dest, fs.constants.COPYFILE_EXCL);
}
asar.extractAll(path.join(bundle, 'resources/app.asar'), app);
function edit(name, pairs) {
  const p = path.join(app, name); let text = fs.readFileSync(p, 'utf8');
  for (const [a,b] of pairs) { assert(text.includes(a), a); text = text.replaceAll(a,b); }
  fs.writeFileSync(p, text);
}
const identity = [['whalebuddy-r32-chat-repairs','whalebuddy-r33-daily-experience'],['r32-chat-repairs-v1','r33-daily-experience-v1']];
edit('package.json', [...identity, ['ph1-r32-chat-repairs','ph1-r33-daily-experience']]);
edit('desktop/daily-release.js', [...identity, ['WhaleBuddy R32 Chat Repairs','WhaleBuddy R33 Daily Experience']]);
edit('desktop/runtime-status-export.js', identity);
for (const name of ['desktop/app-windows.js','ui/index.html','ui/app.js']) edit(name, [['R32 · 图库提醒与分条修复','R33 · 提醒与日常体验']]);
for (const name of ['launch.cjs','watch-child.cjs']) fs.copyFileSync(path.join(prior,name),path.join(candidate,name),fs.constants.COPYFILE_EXCL);
const launch = path.join(candidate,'launch.cjs'); fs.writeFileSync(launch, fs.readFileSync(launch,'utf8').replaceAll('R32 chat-repairs trial.','R33 daily-experience trial.').replaceAll('exit R28/R29/R30/R31 workbench','exit R28/R29/R30/R31/R32 workbench'));
fs.writeFileSync(path.join(candidate,'baseline-manifest.json'),JSON.stringify(baseline,null,2),{flag:'wx'});
console.log(JSON.stringify({candidate,baselineFiles:Object.keys(baseline).length,protectedFiles:Object.keys(protectedFiles).length,dirtyRows:status.stdout.trim().split('\n').length,privateDataCopied:false}));
