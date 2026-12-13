'use strict';
// One independent R18-derived artifact. Never starts an application or reads user data.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const asar = require('@electron/asar');
const root = path.resolve(__dirname, '..'), prior = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r18');
const stage = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r19');
const evidence = path.join(root, '.runtime-cache/companion-ph1/r19-evidence-20261108');
const revision = 'ph1-r19-history-preserve', title = 'NL-PH1-R19 历史保形体验';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function files(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    assert(!entry.isSymbolicLink()); const name = prefix + entry.name;
    return entry.isDirectory() ? files(path.join(dir, entry.name), name + '/') : [name];
  });
}
function once(text, before, after) {
  assert.equal(text.split(before).length, 2, 'unique staging edit required'); return text.replace(before, after);
}
async function main() {
  assert.equal(process.argv.length, 2);
  const entry = path.join(root, 'Start-Companion-Clean-PH1-R19.cmd');
  assert(!fs.existsSync(stage) && !fs.existsSync(entry), 'R19 output must be unoccupied');
  const protectedFiles = read(path.join(evidence, 'protected-before.json'));
  for (const [name, digest] of Object.entries(protectedFiles)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, name);
  const sources = read(path.join(prior, 'source-hashes.json'));
  for (const [name, digest] of Object.entries(sources)) if (name !== 'engine/core/chatlog.py') assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, name);
  assert.equal(hash(fs.readFileSync(path.join(root, 'engine/core/chatlog.py'))), 'a082e559e943990c0da2a65bb1bd3d5207e3589aa5f4ba73d865eab1b64acf5e');
  const oldManifest = read(path.join(prior, 'manifest.json'));
  const bundle = path.join(stage, 'bundle/win-unpacked'), input = path.join(stage, 'input');
  fs.mkdirSync(stage);
  for (const [name, digest] of Object.entries(oldManifest)) {
    assert(!path.isAbsolute(name) && !name.includes('..') && !/^resources\/engine\/(?:data|logs)\/|(?:^|\/)\.env(?:$|\.)/i.test(name));
    const from = path.join(prior, 'bundle/win-unpacked', name), to = path.join(bundle, name);
    assert.equal(hash(fs.readFileSync(from)), digest, name);
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
  asar.extractAll(path.join(bundle, 'resources/app.asar'), input);
  const historyPath = path.join(bundle, 'resources/engine/core/chatlog.py');
  fs.copyFileSync(path.join(root, 'engine/core/chatlog.py'), historyPath);
  sources['engine/core/chatlog.py'] = hash(fs.readFileSync(historyPath));
  const promptPath = path.join(bundle, 'resources/engine/core/prompt.py');
  const beforePrompt = fs.readFileSync(promptPath, 'utf8');
  const afterPrompt = once(beforePrompt, 'CHAT_PIPELINE_REVISION = "ph1-r17-context-copy"', `CHAT_PIPELINE_REVISION = "${revision}"`);
  fs.writeFileSync(promptPath, afterPrompt);
  const appPath = path.join(input, 'ui/app.js'), beforeApp = fs.readFileSync(appPath, 'utf8');
  const afterApp = beforeApp.replaceAll('NL-PH1-R18 脱敏只读状态导出', title);
  assert.notEqual(afterApp, beforeApp); assert.equal(afterApp.replaceAll(title, 'NL-PH1-R18 脱敏只读状态导出'), beforeApp);
  fs.writeFileSync(appPath, afterApp);
  const metadataPath = path.join(input, 'package.json'), metadata = read(metadataPath);
  assert.equal(metadata.whaleRuntimeStatusExport, 'r18-v1');
  metadata.whaleExperienceRevision = revision; fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + '\n');
  await asar.createPackage(input, path.join(bundle, 'resources/app.asar'));
  const manifest = Object.fromEntries(files(bundle).map(name => [name, hash(fs.readFileSync(path.join(bundle, name)))]));
  const changedPayloads = Object.keys(manifest).filter(name => manifest[name] !== oldManifest[name]).sort();
  assert.deepEqual(changedPayloads, ['resources/app.asar', 'resources/engine/core/chatlog.py', 'resources/engine/core/prompt.py']);
  fs.writeFileSync(path.join(stage, 'launch.cjs'), fs.readFileSync(path.join(prior, 'launch.cjs'), 'utf8').replaceAll('R18 read-only status export.', 'R19 history-preserving experience candidate.'), { flag: 'wx' });
  fs.copyFileSync(path.join(prior, 'watch-child.cjs'), path.join(stage, 'watch-child.cjs'), fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(entry, fs.readFileSync(path.join(root, 'Start-Companion-Clean-PH1-R18.cmd'), 'utf8').replaceAll('R18', 'R19').replaceAll('r18', 'r19'), { flag: 'wx' });
  const transformations = { prompt: { change: 'revision constant only; no prompt content change', beforeSHA256: hash(beforePrompt), afterSHA256: hash(afterPrompt) },
    renderer: { change: 'two visible title strings only', beforeSHA256: hash(beforeApp), afterSHA256: hash(afterApp) },
    metadata: { change: 'whaleExperienceRevision only; all R18 metadata retained' } };
  const result = { stage, title, chatPipelineRevision: revision, productionRules: 'A unchanged from R18', artifactCount: Object.keys(manifest).length,
    archiveFiles: files(input).length, changedPayloads, sameCleanProfileAndPort: true, applicationLaunched: false, privateDataRead: false };
  for (const [name, value] of Object.entries({ 'manifest.json': manifest, 'source-hashes.json': sources, 'staging-transforms.json': transformations, 'prepare-result.json': result }))
    fs.writeFileSync(path.join(stage, name), JSON.stringify(value, null, 2), { flag: 'wx' });
  console.log(JSON.stringify(result));
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
