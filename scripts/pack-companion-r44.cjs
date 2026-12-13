'use strict';
// One R43 payload plus the frozen, already tested 25-file source overlay.
// This command never starts the candidate or opens any user profile.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..');
const home = path.join(root, '.runtime-cache/companion-ph1');
const prior = path.join(home, 'candidate-ph1-r43-reminder-replies');
const target = path.join(home, 'candidate-ph1-r44-shared-services');
const sourceRoot = path.join(root, '.runtime-cache/cross-channel-unify-20261114');
const evidence = path.join(root, '.runtime-cache/r44-shared-services-20261114');
const revision = 'ph1-r44-shared-services', entry = 'Start-Companion-R44-Shared-Services.cmd';
const title = '鲸鱼娘 R44 · 双端共用服务';
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function fileHash(file) {
  const digest = crypto.createHash('sha256'), buffer = Buffer.alloc(1024 * 1024), fd = fs.openSync(file, 'r');
  try { for (let count; (count = fs.readSync(fd, buffer, 0, buffer.length, null));) digest.update(buffer.subarray(0, count)); }
  finally { fs.closeSync(fd); }
  return digest.digest('hex');
}
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const list = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap(row => {
  assert(!row.isSymbolicLink()); return row.isDirectory() ? list(path.join(dir, row.name), prefix + row.name + '/') : [prefix + row.name];
});
function safeName(name) { assert(typeof name === 'string' && !name.includes('\\') && !name.split('/').some(p => !p || p === '.' || p === '..')); }
function writeNew(file, bytes) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes, { flag: 'wx' }); }
function stamp(file) {
  const before = fs.readFileSync(file, 'utf8');
  const after = stamped(before);
  assert.notEqual(after, before, 'version anchor ' + file); fs.writeFileSync(file, after);
}
const stamped = text => text.replaceAll('r43-reminder-replies', 'r44-shared-services')
  .replaceAll('R43 Reminder Replies', 'R44 Shared Services').replaceAll('R43 · 提醒回复修复', 'R44 · 双端共用服务')
  .replaceAll('旧版 DSH 后台任务（独立记录）', 'DSH 共用记录与结果（执行和审批沿用原权限）');
async function main() {
  const prepared = process.argv.length === 3 && process.argv[2] === '--seal-prepared';
  assert(process.argv.length === 2 || prepared);
  assert(prepared ? fs.existsSync(target) && !fs.existsSync(path.join(target, 'manifest.json')) : !fs.existsSync(target), 'candidate state');
  if (prepared) assert(fs.readFileSync(path.join(evidence, 'pack-first.log'), 'utf8').includes("desktop/daily-release.js"), 'preserved first failure');
  assert(!fs.existsSync(path.join(root, entry)), 'entry already exists');
  const oldManifestFile = path.join(prior, 'manifest.json'), sourceManifestFile = path.join(sourceRoot, 'stage-source-manifest.json');
  assert.equal(fileHash(oldManifestFile), '11460e22ac933c0959245ea889dcd6fb938177f9717205211e3ab72713f82aef');
  assert.equal(fileHash(sourceManifestFile), '1ec1fafbe06c3cc14eb028effc2cffec12d70f0c76f49061eb167f538e0c026d');
  const baseline = read(oldManifestFile), oldApp = read(path.join(prior, 'asar-stage-proof.json')), overlay = read(sourceManifestFile);
  assert.equal(Object.keys(baseline).length, 1603); assert.equal(Object.keys(overlay.files).length, 25);
  const bundle = path.join(target, 'bundle/win-unpacked'), app = path.join(target, 'stage/app');
  for (const [name, digest] of Object.entries(baseline)) {
    safeName(name); assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(name));
    const source = path.join(prior, 'bundle/win-unpacked', name); assert.equal(fileHash(source), digest, 'old R43 ' + name);
    if (!prepared) { const dest = path.join(bundle, name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL); }
  }
  if (!prepared) asar.extractAll(path.join(bundle, 'resources/app.asar'), app);
  assert.deepEqual(list(app).sort(), Object.keys(oldApp).sort());
  if (!prepared) for (const [name, digest] of Object.entries(oldApp)) assert.equal(fileHash(path.join(app, name)), digest, 'frozen ASAR ' + name);
  const sourceMapping = {};
  for (const [name, info] of Object.entries(overlay.files)) {
    safeName(name); const from = path.join(sourceRoot, 'stage-source', name);
    assert.equal(fileHash(from), info.after, 'frozen overlay ' + name);
    const dest = name.startsWith('engine/') ? path.join(bundle, 'resources', name) : path.join(app, name);
    if (!prepared) {
      if (info.before) assert.equal(fileHash(dest), info.before, 'overlay base ' + name); else assert(!fs.existsSync(dest));
      fs.copyFileSync(from, dest);
    } else assert.equal(fileHash(dest), hash(Buffer.from(stamped(fs.readFileSync(from, 'utf8')))), 'prepared overlay ' + name);
    sourceMapping[name] = { sourceSha256: info.after, payload: name.startsWith('engine/') ? 'resources/' + name : 'ASAR:' + name };
  }
  const appStamps = ['package.json', 'desktop/daily-release.js', 'desktop/runtime-status-export.js', 'desktop/app-windows.js', 'ui/index.html', 'ui/app.js'];
  for (const name of appStamps) {
    if (!prepared) stamp(path.join(app, name));
    else { const original = path.join(Object.hasOwn(overlay.files, name) ? sourceRoot + '/stage-source' : prior + '/stage/app', name);
      assert.equal(fileHash(path.join(app, name)), hash(Buffer.from(stamped(fs.readFileSync(original, 'utf8')))), 'prepared version ' + name); }
  }
  if (!prepared) stamp(path.join(bundle, 'resources/engine/plugins/desktop_app.py'));
  for (const name of ['launch.cjs', 'watch-child.cjs']) {
    let bytes = fs.readFileSync(path.join(prior, name), 'utf8');
    if (name === 'launch.cjs') { assert(bytes.includes('R43 reminder-replies trial.')); bytes = bytes.replaceAll('R43 reminder-replies trial.', 'R44 shared-services trial.'); }
    if (prepared) assert.equal(fs.readFileSync(path.join(target, name), 'utf8'), bytes, 'prepared launcher');
    else writeNew(path.join(target, name), bytes);
  }
  const release = fs.readFileSync(path.join(app, 'desktop/daily-release.js'), 'utf8');
  for (const text of ['WhaleBuddy-R28-Unified-Daily-20261112', 'port: 18298', "appId: 'cn.whalebuddy.desktop.r28'"]) assert(release.includes(text));
  assert.equal(read(path.join(app, 'package.json')).whaleExperienceRevision, revision);
  for (const name of ['core/prompt.py', 'core/personas.py', 'core/chat_service.py', 'core/chatlog.py', 'core/reminders.py', 'core/persona_memory_link.py', 'core/receipt_narration.py', 'core/r28_proactive_generation.py', 'plugins/deepseek_chat.py'])
    assert.equal(fileHash(path.join(bundle, 'resources/engine', name)), baseline['resources/engine/' + name], 'retained policy ' + name);
  const appFiles = list(app), proof = Object.fromEntries(appFiles.map(name => [name, fileHash(path.join(app, name))]));
  if (!prepared) await asar.createPackage(app, path.join(bundle, 'resources/app.asar'));
  asar.uncache(path.join(bundle, 'resources/app.asar'));
  for (const [name, digest] of Object.entries(proof)) assert.equal(hash(asar.extractFile(path.join(bundle, 'resources/app.asar'), name.split('/').join(path.sep))), digest, name);
  for (const [name, info] of Object.entries(sourceMapping)) info.finalSha256 = name.startsWith('engine/') ? fileHash(path.join(bundle, 'resources', name)) : proof[name];
  const files = list(bundle), manifest = Object.fromEntries(files.map(name => [name, fileHash(path.join(bundle, name))]));
  const appChanges = Object.fromEntries(appFiles.filter(name => proof[name] !== oldApp[name]).map(name => [name, { before: oldApp[name] ?? null, after: proof[name] }]));
  const engineChanges = Object.fromEntries(files.filter(name => name !== 'resources/app.asar' && manifest[name] !== baseline[name]).map(name => [name, { before: baseline[name] ?? null, after: manifest[name] }]));
  assert.deepEqual(Object.keys(appChanges).sort(), [...new Set([...Object.keys(overlay.files).filter(n => !n.startsWith('engine/')), ...appStamps])].sort());
  assert.deepEqual(Object.keys(engineChanges).sort(), Object.keys(overlay.files).filter(n => n.startsWith('engine/')).map(n => 'resources/' + n).sort());
  for (const [name, digest] of Object.entries(baseline)) assert.equal(fileHash(path.join(prior, 'bundle/win-unpacked', name)), digest, 'R43 retained ' + name);
  for (const name of files) assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(name));
  const result = { revision, title, entry, artifactCount: files.length, asarFileCount: appFiles.length, profile: 'WhaleBuddy-R28-Unified-Daily-20261112', port: 18298,
    frozenSourceManifestSha256: fileHash(sourceManifestFile), sourceMapping, appChanges, engineChanges, oldArtifactsUnchanged: 1603,
    productionAChanged: false, originalDshApprovalsChanged: false, realMigration: false, userProfileOpened: false, realApiCalls: 0, credentialReads: 0, qqOperations: 0,
    packageOnlyNotRuntimeAcceptance: true, manualAcceptance: false };
  for (const [name, object] of [['manifest.json', manifest], ['asar-stage-proof.json', proof], ['pack-result.json', result]]) writeNew(path.join(target, name), JSON.stringify(object, null, 2));
  writeNew(path.join(root, entry), '@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r44-shared-services\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n');
  writeNew(path.join(evidence, 'pack-result.json'), JSON.stringify({ ...result, manifestSha256: fileHash(path.join(target, 'manifest.json')) }, null, 2));
  console.log(JSON.stringify({ revision, title, entry, artifactCount: files.length, asarFileCount: appFiles.length, overlayFiles: Object.keys(sourceMapping).length, oldArtifactsUnchanged: 1603, realApiCalls: 0 }));
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
