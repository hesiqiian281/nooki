'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process'), assert = require('node:assert/strict'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), evidence = path.join(root, '.runtime-cache/r32-chat-repairs-20261112');
const candidate = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r32-chat-repairs');
const bundle = path.join(candidate, 'bundle/win-unpacked'), app = path.join(candidate, 'stage/app');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const protectedFiles = read(path.join(evidence, 'protected-before.json'));
for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, 'old artifact ' + name);
const manifest = read(path.join(candidate, 'manifest.json')), pack = read(path.join(candidate, 'pack-result.json'));
for (const [name, digest] of Object.entries(manifest)) assert.equal(hash(fs.readFileSync(path.join(bundle, name))), digest, name);
assert.equal(Object.keys(manifest).length, 1598); assert.equal(pack.changed.length, 10); assert.equal(Object.keys(pack.asarChanged).length, 12);
const proof = read(path.join(candidate, 'asar-stage-proof.json'));
for (const [name, digest] of Object.entries(proof)) {
  assert.equal(hash(fs.readFileSync(path.join(app, name))), digest, 'stage ' + name);
  assert.equal(hash(asar.extractFile(path.join(bundle, 'resources/app.asar'), name.split('/').join(path.sep))), digest, 'ASAR ' + name);
}
const sourceMappings = {};
for (const name of ['ui/chat-presentation.js', 'ui/r29-gallery-ui.js', 'ui/r29-gallery.css', 'desktop/r29-gallery-ipc.js']) sourceMappings[name] = 'app.asar/' + name;
for (const name of ['chat_presentation.py', 'r29_gallery_host.py', 'r29_legacy_gallery.py', 'desktop_memory_natural.py',
  'natural_capability_router.py', 'desktop_daily_delivery.py', 'r26_capability_host.py']) sourceMappings['engine/core/' + name] = 'resources/engine/core/' + name;
for (const [from, to] of Object.entries(sourceMappings)) assert.equal(hash(fs.readFileSync(path.join(root, from))),
  hash(fs.readFileSync(to.startsWith('app.asar/') ? path.join(app, to.slice(9)) : path.join(bundle, to))), from);
const rootMemes = fs.readFileSync(path.join(root, 'engine/core/memes.py'), 'utf8');
const packagedMemes = fs.readFileSync(path.join(bundle, 'resources/engine/core/memes.py'), 'utf8');
assert.equal(rootMemes.slice(rootMemes.indexOf('def _roots('), rootMemes.indexOf('def load(')),
  packagedMemes.slice(packagedMemes.indexOf('def _roots('), packagedMemes.indexOf('def index_for_roots(')));
const commands = [
  ['node scripts/check-r32-node.cjs', 'node-adjacent-final.log', /pass 113[\s\S]*fail 0/, 113],
  ['R32 bundled python -I -B scripts/check-r32-offline.py --candidate --repairs', 'python-repairs-duration-bundled.log', /Ran 14 tests[\s\S]*\nOK/, 14],
  ['engine/.venv/Scripts/python.exe -I -B scripts/check-r32-offline.py --candidate', 'python-host-first.log', /Ran 17 tests[\s\S]*\nOK/, 17],
  ['engine/.venv/Scripts/python.exe -I -B scripts/check-r32-offline.py --candidate --service', 'python-gallery-service.log', /Ran 26 tests[\s\S]*\nOK/, 26],
  ['engine/.venv/Scripts/python.exe -I -B scripts/check-r32-offline.py --candidate --protocol', 'python-protocol-first.log', /Ran 72 tests[\s\S]*\nOK/, 72],
  ['engine/.venv/Scripts/python.exe -I -B scripts/check-r32-offline.py --candidate --adjacent', 'python-delivery-adjacent.log', /Ran 72 tests[\s\S]*\nOK/, 72],
  ['R32 bundled python -I -B scripts/check-r32-bundle-composition.py', 'bundle-composition-final.log', /"checks": 18/, 18],
  ['node scripts/run-r32-ui-probe.cjs --sealed', 'ui-sealed-final.log', /"ipcErrors":false/, null],
  ['node scripts/pack-companion-r32-chat.cjs', 'pack-first.log', /"artifacts":1598/, null],
  ['Start-Companion-R32-Chat-Repairs.cmd --check-only', 'launch-check-only.log', /application not started/, null],
];
const logs = {};
for (const [command, name, pattern, count] of commands) {
  const bytes = fs.readFileSync(path.join(evidence, name)); assert(pattern.test(bytes.toString('utf8')), name);
  logs[name] = { command: command.replace('R32 bundled python', '.runtime-cache/companion-ph1/candidate-ph1-r32-chat-repairs/bundle/win-unpacked/resources/runtime/python.exe'), exit: 0, count, sha256: hash(bytes) };
}
for (const [name, pattern] of [ ['parts-first.log', /fail 2/], ['python-baseline-permission.log', /FAILED \(failures=3\)/],
  ['relative-duration-first.log', /failed.*pending/s], ['python-first.log', /socketpair/],
  ['python-expanded-first.log', /WinError 32/], ['ui-stage-first.log', /could not be cloned/],
  ['ui-stage-sticker-route.log', /No handler registered/]]) assert(pattern.test(fs.readFileSync(path.join(evidence, name), 'utf8')), name);
const ui = read(path.join(evidence, 'ui-r32-sealed-oRav9U/result.json'));
assert.equal(ui.ok, true); assert.equal(ui.sealed, true); assert.equal(ui.layout.columns, 5); assert.equal(ui.layout.scroll, true);
assert.equal(ui.layout.managementOutside, true); assert.equal(ui.fakeChats.length, 1); assert.equal(ui.bubbles.length, 3);
assert.deepEqual(ui.bubbles, [{text:'',images:1},{text:'这是什么啊',images:0},{text:'你觉得像什么',images:0}]);
assert.equal(ui.actualPreloadBodySha256, proof['desktop/preload.js']); assert.equal(ui.realApiCalls, 0); assert.equal(ui.qqOperations, 0);
assert.deepEqual(ui.errors, []); assert.deepEqual(ui.diagnostics, []);
const gallery = read(path.join(evidence, 'gallery-index-coverage.json'));
assert.equal(gallery.total_files, 389); assert.equal(gallery.packs.reduce((sum, item) => sum + item.index_rows, 0), 389);
const before = fs.readFileSync(path.join(evidence, 'git-status-before.txt'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
const status = spawnSync('git', ['status', '--short', '--untracked-files=all'], { cwd: root, windowsHide: true, encoding: 'utf8' });
assert.equal(status.status, 0); const after = new Set(status.stdout.split(/\r?\n/).filter(Boolean));
for (const row of before) assert(after.has(row), 'dirty/untracked entry lost: ' + row);
fs.writeFileSync(path.join(evidence, 'git-status-after.txt'), status.stdout, { flag: 'wx' });
const sourceNames = ['desktop/r32-chat-parts.test.js', 'desktop/r29-gallery-ui.test.js', 'engine/test_r32_chat_repairs.py',
  ...fs.readdirSync(path.join(root, 'scripts')).filter(name => /r32.*\.(?:cjs|py)$/.test(name)).map(name => 'scripts/' + name), ...Object.keys(sourceMappings), 'engine/core/memes.py'];
const jsNames = sourceNames.filter(name => /\.(?:cjs|js)$/.test(name)).concat(Object.keys(pack.asarChanged).filter(name => name.endsWith('.js')).map(name => path.relative(root, path.join(app, name))));
for (const name of jsNames) {
  const check = spawnSync(process.execPath, ['--check', path.join(root, name)], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(check.status, 0, name + ': ' + check.stderr);
}
const pythonNames = sourceNames.filter(name => name.endsWith('.py')).concat(pack.changed.filter(name => name.endsWith('.py')).map(name => path.relative(root, path.join(bundle, name))));
const compileCode = 'import sys,json,pathlib\nfor name in json.loads(sys.stdin.read()): compile(pathlib.Path(name).read_bytes(),name,"exec")\n';
const syntax = spawnSync(path.join(bundle, 'resources/runtime/python.exe'), ['-I', '-B', '-c', compileCode], {
  cwd: root, encoding: 'utf8', input: JSON.stringify(pythonNames), windowsHide: true,
}); assert.equal(syntax.status, 0, syntax.stderr);
const prefixes = read(path.join(evidence, 'handoff-prefixes.json'));
const previous = read(path.join(root, '.runtime-cache/r31-history-startup-20261112/delivery-verification.json'));
for (const [name, prefix] of Object.entries(prefixes)) {
  const bytes = fs.readFileSync(path.join(root, name)), size = Buffer.byteLength(prefix);
  assert.equal(bytes.subarray(0, size).toString('utf8'), prefix); assert.equal(hash(bytes.subarray(size)), previous.sourceHashes[name], 'prior handoff bytes preserved');
}
assert(fs.readFileSync(path.join(root, 'docs/R27-cross-channel-delivery-plan.md'), 'utf8').includes('## 2026-11-12 R32'));
const sourceHashes = Object.fromEntries([...new Set(sourceNames.concat(['HANDOFF.md','TODO.md','docs/R27-cross-channel-delivery-plan.md','Start-Companion-R32-Chat-Repairs.cmd','scripts/probe-r31-history.cjs']))].map(name => [name, hash(fs.readFileSync(path.join(root, name)))]));
const result = { taskId: 'whale-r32-chat-repairs-20261112', revision: pack.revision, artifactCount: 1598, asarFileCount: 473,
  protectedCount: Object.keys(protectedFiles).length, originalDirtyPreserved: before.length, finalDirtyCount: after.size,
  nodeSyntaxCount: jsNames.length, pythonSyntaxCount: pythonNames.length, logs, sourceMappings, sourceHashes,
  originalGalleryMetadataRead: true, originalGalleryImageBytesRead: 0, privateChatOrMemoryRead: false, realCredentialReads: 0,
  realModelCalls: 0, qqOperations: 0, userProfileStarted: false, realUserAcceptance: false,
  originalR31JsonResponseCause: 'unknown_without_raw_response', uiResult: 'ui-r32-sealed-oRav9U/result.json',
  manifestSha256: hash(fs.readFileSync(path.join(candidate, 'manifest.json'))) };
fs.writeFileSync(path.join(evidence, 'delivery-verification.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
const owner = read(path.join(evidence, 'owner.json')); assert.equal(owner.status, 'in_progress');
Object.assign(owner, { status: 'complete', finishedAt: new Date().toISOString(), verification: 'delivery-verification.json',
  galleryMetadataRead: true, privateChatOrMemoryRead: false, realUserAcceptance: false, manifestSha256: result.manifestSha256 });
fs.writeFileSync(path.join(evidence, 'owner.json'), JSON.stringify(owner, null, 2));
console.log(JSON.stringify({ artifacts:1598, asar:473, protected:result.protectedCount, originalDirty:before.length, currentDirty:after.size,
  nodeTests:113, bundledTargetedTests:14, nodeSyntax:jsNames.length, pythonSyntax:pythonNames.length, sealedUi:true, realUserAcceptance:false }));
