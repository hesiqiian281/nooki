'use strict';
// Reuse frozen R17 payload only; one new candidate, no application or API launch.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), prior = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r17');
const stage = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r18');
const evidence = path.join(root, '.runtime-cache/companion-ph1/r18-evidence-20261107');
const title = 'NL-PH1-R18 脱敏只读状态导出';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const changed = ['desktop/ipc-app.js', 'desktop/preload.js', 'ui/index.html', 'ui/app.js', 'engine/plugins/desktop_app.py'];
const added = ['desktop/runtime-status-export.js', 'ui/runtime-status-export.js', 'engine/core/runtime_status_export.py'];
function files(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    assert(!entry.isSymbolicLink()); const name = prefix + entry.name;
    return entry.isDirectory() ? files(path.join(dir, entry.name), name + '/') : [name];
  });
}
function replaceOnce(text, before, after) {
  assert.equal(text.split(before).length, 2, 'unique staging patch required'); return text.replace(before, after);
}
async function main() {
  assert.equal(process.argv.length, 2, 'no arguments');
  assert(!fs.existsSync(stage) && !fs.existsSync(path.join(root, 'Start-Companion-Clean-PH1-R18.cmd')), 'fresh output required');
  const protectedFiles = read(path.join(evidence, 'protected-before.json'));
  for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, name);
  const sources = read(path.join(prior, 'source-hashes.json'));
  for (const [name, digest] of Object.entries(sources)) if (!changed.includes(name)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, name);
  const oldManifest = read(path.join(prior, 'manifest.json'));
  const bundle = path.join(stage, 'bundle/win-unpacked'), input = path.join(stage, 'input');
  fs.mkdirSync(stage);
  for (const [name, digest] of Object.entries(oldManifest)) {
    assert(!path.isAbsolute(name) && !name.includes('..') && !/^resources\/engine\/(?:data|logs)\/|(?:^|\/)\.env(?:$|\.)/i.test(name));
    const from = path.join(prior, 'bundle/win-unpacked', name);
    assert.equal(hash(fs.readFileSync(from)), digest, name);
    const to = path.join(bundle, name); fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
  asar.extractAll(path.join(bundle, 'resources/app.asar'), input);
  for (const name of [...changed, ...added]) {
    const target = name.startsWith('engine/') ? path.join(bundle, 'resources', name) : path.join(input, name);
    fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(path.join(root, name), target);
    sources[name] = hash(fs.readFileSync(path.join(root, name)));
  }
  const metadataPath = path.join(input, 'package.json'), metadata = read(metadataPath);
  assert(!metadata.whaleRuntimeStatusExport); metadata.whaleRuntimeStatusExport = 'r18-v1';
  fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + '\n');
  const entryPath = path.join(input, 'desktop/daily-release-launch.js');
  let entry = fs.readFileSync(entryPath, 'utf8');
  entry = replaceOnce(entry, "process.env.DESKTOP_MEMORY_INTENT_ENABLED = '1';",
    "process.env.DESKTOP_MEMORY_INTENT_ENABLED = '1';\n  if (!require('./runtime-status-export').installCandidateEnvironment(app, require('../package.json'), process.env)) throw Error('status_export_candidate_identity_invalid');");
  fs.writeFileSync(entryPath, entry);
  const appPath = path.join(input, 'ui/app.js'); let app = fs.readFileSync(appPath, 'utf8');
  app = replaceOnce(app, "current.packaged ? '日常候选（安装版）'", `current.packaged ? '日常交互测试 ${title}'`);
  app = replaceOnce(app, "current.packaged ? '鲸鱼娘日常候选 · 安装版'", `current.packaged ? '鲸鱼娘日常交互测试 · ${title}'`);
  fs.writeFileSync(appPath, app);
  await asar.createPackage(input, path.join(bundle, 'resources/app.asar'));
  // Freeze prompt and all non-export backend artifacts: no lean rules deployed.
  for (const name of ['core/prompt.py', 'core/personas.py', 'core/relation.py', 'core/chat_service.py', 'core/llm.py']) {
    assert(fs.readFileSync(path.join(bundle, 'resources/engine', name)).equals(fs.readFileSync(path.join(prior, 'bundle/win-unpacked/resources/engine', name))), name);
  }
  assert(fs.readFileSync(path.join(input, 'desktop/daily-release.js')).equals(asar.extractFile(path.join(prior, 'bundle/win-unpacked/resources/app.asar'), path.normalize('desktop/daily-release.js'))));
  const manifest = Object.fromEntries(files(bundle).map(name => [name, hash(fs.readFileSync(path.join(bundle, name)))]));
  const changedPayloads = Object.keys(manifest).filter(name => manifest[name] !== oldManifest[name]);
  assert.deepEqual(changedPayloads.sort(), ['resources/app.asar', 'resources/engine/core/runtime_status_export.py', 'resources/engine/plugins/desktop_app.py']);
  let launcher = fs.readFileSync(path.join(prior, 'launch.cjs'), 'utf8').replaceAll('NL-PH1-R17', 'NL-PH1-R18');
  launcher = launcher.replace('Daily interaction NL-PH1-R18.', 'R18 read-only status export.');
  fs.writeFileSync(path.join(stage, 'launch.cjs'), launcher, { flag: 'wx' });
  fs.copyFileSync(path.join(prior, 'watch-child.cjs'), path.join(stage, 'watch-child.cjs'), fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(path.join(root, 'Start-Companion-Clean-PH1-R18.cmd'), fs.readFileSync(path.join(root, 'Start-Companion-Clean-PH1-R17.cmd'), 'utf8').replaceAll('R17', 'R18').replaceAll('r17', 'r18'), { flag: 'wx' });
  const result = { stage, title, featureRevision: 'r18-v1', chatPipelineRevision: 'ph1-r17-context-copy',
    artifactCount: Object.keys(manifest).length, archiveFiles: files(input).length, changedPayloads,
    copiedFromR17: true, sameCleanProfileAndPort: true, applicationLaunched: false, privateDataRead: false };
  for (const [name, value] of Object.entries({ 'manifest.json': manifest, 'source-hashes.json': sources, 'prepare-result.json': result })) {
    fs.writeFileSync(path.join(stage, name), JSON.stringify(value, null, 2), { flag: 'wx' });
  }
  console.log(JSON.stringify(result));
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
