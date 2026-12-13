'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), e = path.join(root, '.runtime-cache/r44-shared-services-20261114');
const c = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r44-shared-services');
const old = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r43-reminder-replies');
const source = path.join(root, '.runtime-cache/cross-channel-unify-20261114');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const read = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const text = n => fs.readFileSync(path.join(e, n), 'utf8').replace(/^\uFEFF/, '');
function fileHash(p) { const h = crypto.createHash('sha256'), fd = fs.openSync(p, 'r'), b = Buffer.alloc(1024 * 1024); try { for (let n; (n = fs.readSync(fd, b, 0, b.length, null));) h.update(b.subarray(0, n)); } finally { fs.closeSync(fd); } return h.digest('hex'); }
const stamp = s => s.replaceAll('r43-reminder-replies', 'r44-shared-services').replaceAll('R43 Reminder Replies', 'R44 Shared Services').replaceAll('R43 · 提醒回复修复', 'R44 · 双端共用服务')
  .replaceAll('旧版 DSH 后台任务（独立记录）', 'DSH 共用记录与结果（执行和审批沿用原权限）');
const list = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap(r => { assert(!r.isSymbolicLink()); return r.isDirectory() ? list(path.join(dir, r.name), prefix + r.name + '/') : [prefix + r.name]; });
for (const n of ['pack-seal', 'backend-final', 'ui-final-verified', 'launch-check-only']) assert.equal(Number(text(n + '.log.exit').trim()), 0, n);
const manifest = read(path.join(c, 'manifest.json')), proof = read(path.join(c, 'asar-stage-proof.json')), baseline = read(path.join(old, 'manifest.json'));
assert.equal(fileHash(path.join(old, 'manifest.json')), '11460e22ac933c0959245ea889dcd6fb938177f9717205211e3ab72713f82aef');
assert.deepEqual(list(path.join(c, 'bundle/win-unpacked')).sort(), Object.keys(manifest).sort());
for (const [base, records] of [[c, manifest], [old, baseline]]) for (const [n, h] of Object.entries(records)) assert.equal(fileHash(path.join(base, 'bundle/win-unpacked', n)), h, n);
for (const [n, h] of Object.entries(proof)) assert.equal(hash(asar.extractFile(path.join(c, 'bundle/win-unpacked/resources/app.asar'), n.split('/').join(path.sep))), h, n);
const overlay = read(path.join(source, 'stage-source-manifest.json'));
assert.equal(fileHash(path.join(source, 'stage-source-manifest.json')), '1ec1fafbe06c3cc14eb028effc2cffec12d70f0c76f49061eb167f538e0c026d');
for (const [n, info] of Object.entries(overlay.files)) {
  const b = fs.readFileSync(path.join(source, 'stage-source', n)); assert.equal(hash(b), info.after);
  assert.equal(hash(Buffer.from(stamp(b.toString('utf8')))), n.startsWith('engine/') ? manifest['resources/' + n] : proof[n], 'final overlay mapping ' + n);
}
assert.equal(Object.keys(overlay.files).length, 25); assert.equal(Object.keys(manifest).length, 1606); assert.equal(Object.keys(proof).length, 475);
const parseLog = n => text(n).split(/\r?\n/).filter(s => s.startsWith('{')).map(s => JSON.parse(s));
const backend = parseLog('backend-final.log').find(x => x.owned), ui = parseLog('ui-final-verified.log').find(x => x.profile);
const labelCorrection = read(path.join(e, 'label-correction.json'));
for (const n of ['label-seal', 'ui-label-final', 'launch-label-check-only']) assert.equal(Number(text(n + '.log.exit').trim()), 0, n);
const labelUi = parseLog('ui-label-final.log').find(x => x.profile);
assert(labelUi.ok && labelUi.labelOnly && labelUi.sealed && labelUi.actualRenderer && labelUi.actualPreload);
assert.equal(labelUi.labelText, 'DSH 共用记录与结果（执行和审批沿用原权限）');
assert.equal(labelCorrection.manifestSha256, fileHash(path.join(c, 'manifest.json')));
assert.equal(labelCorrection.unchangedAsarEntries, 474); assert.equal(labelCorrection.unchangedOtherPayloads, 1605);
assert(backend.ok && backend.originalBotEntrypoint && backend.normalExit.code === 0 && backend.portReleased && backend.qqEnabled === false);
assert.equal(backend.revision, 'ph1-r44-shared-services'); assert(backend.managementPageActual && backend.managementUnauthorizedDenied);
assert(ui.ok && ui.sealed && ui.actualRenderer && ui.actualPreload && ui.sharedSettingsActualIpc && ui.taskResultActualIpc && ui.relationManagementActualScript && ui.taskResultVisibleInComputerPage);
assert.deepEqual(ui.errors, []); assert.deepEqual(ui.diagnostics, []);
assert(ui.apiCalls.every(x => x.method === 'GET' || x.route === '/app/api/r28/view'));
assert.equal(ui.userProfileOpened, false); assert.equal(backend.userProfileOpened, false);
// Exercise the exact packaged release identity in a fake app + OWNED directories.
// No Electron application is started and no user AppData is resolved.
const identityOwned = fs.mkdtempSync(path.join(e, 'identity-owned-'));
const appData = path.join(identityOwned, 'appdata'); fs.mkdirSync(appData);
const profile = path.join(appData, 'WhaleBuddy-R28-Unified-Daily-20261112'), data = path.join(profile, '鲸鱼娘工作台/data'); fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'personas.json'), '{"synthetic-preserved":true}');
const preferences = path.join(profile, '鲸鱼娘工作台/preferences.json'); fs.writeFileSync(preferences, '{"synthetic-original-preferences":true}');
const appRoot = path.join(c, 'bundle/win-unpacked/resources/app.asar'), metadata = JSON.parse(asar.extractFile(appRoot, 'package.json').toString());
for (const name of ['desktop/daily-release.js', 'desktop/runtime-status-export.js'])
  assert.equal(fileHash(path.join(c, 'stage/app', name)), proof[name], 'Node fixture uses exact sealed source ' + name);
const release = require(path.join(c, 'stage/app/desktop/daily-release.js')), exportStatus = require(path.join(c, 'stage/app/desktop/runtime-status-export.js'));
const applied = {}, fakeApp = { isPackaged: true, getPath: name => { assert.equal(name, 'appData'); return appData; }, setName: value => { applied.name = value; }, setPath: (name, value) => { applied[name] = value; } };
assert.equal(exportStatus.enabledFor(fakeApp, metadata), true);
assert.equal(exportStatus.enabledFor(fakeApp, { ...metadata, name: 'whalebuddy-r43-reminder-replies' }), false);
assert.throws(() => release.prepareDailyRelease([], fakeApp, { ...metadata, name: 'wrong' }, {}), /metadata_invalid/);
process.resourcesPath = path.join(c, 'bundle/win-unpacked/resources');
const environment = { UNRELATED_SYNTHETIC_VARIABLE: 'remove' };
const active = release.prepareDailyRelease([], fakeApp, metadata, environment);
assert.equal(active.port, 18298); assert.equal(active.profile, profile); assert.equal(active.name, 'whalebuddy-r44-shared-services');
assert.equal(applied.userData, profile); assert.equal(environment.WHALE_ENGINE_PORT, '18298'); assert(!Object.hasOwn(environment, 'UNRELATED_SYNTHETIC_VARIABLE'));
assert.equal(fs.readFileSync(path.join(data, 'personas.json'), 'utf8'), '{"synthetic-preserved":true}');
assert.equal(fs.readFileSync(preferences, 'utf8'), '{"synthetic-original-preferences":true}');
const pack = read(path.join(c, 'pack-result.json'));
assert.equal(pack.revision, backend.revision); assert.equal(pack.entry, 'Start-Companion-R44-Shared-Services.cmd');
const result = { revision: pack.revision, title: pack.title, entry: pack.entry, profile: pack.profile, port: pack.port,
  manifestSha256: fileHash(path.join(c, 'manifest.json')), artifactCount: 1606, asarFilesVerified: 475, frozenOverlayFilesVerified: 25,
  originalR43ArtifactsUnchanged: 1603, productionAChanged: false, normalPersonaRulesChanged: false, releaseIdentityOwnedTestPassed: true,
  syntheticExistingPersonaAndPreferencesPreserved: true, backend, ui, labelUi, labelCorrection,
  fullHiddenUiBeforeOneSummaryCorrection: true, finalOneSummaryCorrectionVerifiedInActualAsar: true,
  fullElectronMainAndPythonTogetherRun: false, actualOneBotBackendVerified: false, realMigration: false,
  realApiCalls: 0, credentialReads: 0, qqOperations: 0, userAppOperations: 0, checkAllRun: false, humanAcceptance: false,
  knownLimits: ['Shared policy DOM and IPC verified; captures of settings landing page do not prove policy control layout.',
    'Read-only metadata does not prove which backend the current user OneBot is connected to.'],
  firstFailuresPreserved: ['pack-first.log', 'backend-first.log', 'ui-first.log', 'ui-visual-final.log', 'ui-visible-final.log', 'ui-navigation-final.log', 'verify-final.log'] };
const output = path.join(e, 'delivery-verification.json');
if (fs.existsSync(output)) assert.equal(fileHash(output), fileHash(path.join(e, 'before-label-correction/evidence-delivery-verification.json')), 'preserved prior seal proof before final text correction');
fs.writeFileSync(output, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ revision: result.revision, entry: result.entry, manifestSha256: result.manifestSha256, artifacts: 1606, asar: 475, overlay: 25,
  oldArtifactsUnchanged: 1603, backendNormalExit: true, actualHiddenUi: true, ownedReleaseIdentity: true, currentProfileNotOpened: true }));
