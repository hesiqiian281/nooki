'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const asar = require('@electron/asar');
const { sha } = require('../desktop/work-trial/resources');
const { capture } = require('../desktop/work-trial/runtime-pin');
const root = path.resolve(__dirname, '..'), base = path.join(root, '.runtime-cache/companion-ph1');
const prior = path.join(base, 'candidate-ph1-r20-n1-max'), candidate = path.join(base, 'candidate-ph1-r21-readonly-work');
const evidence = path.join(base, 'r21-evidence-20261110'), launcher = path.join(root, 'Start-Companion-Readonly-Work-R21.cmd');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const installed = 'C:/Users/98043/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh';
const node = 'D:/chengku2/node/node.exe';
const added = ['desktop/work-trial/main.cjs', 'desktop/work-trial/preload.cjs', 'desktop/work-trial/task-host.js',
  'desktop/work-trial/acp-executor.js', 'desktop/work-trial/intent.js', 'desktop/work-trial/resources.js',
  'ui/work-trial.html', 'ui/work-trial.js', 'ui/work-trial.css'];
const runtime = ['offline-guard.cjs', 'acp-worker.mjs', 'synthetic-model.mjs'];
function list(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(row => {
    assert(!row.isSymbolicLink()); const name = prefix + row.name;
    return row.isDirectory() ? list(path.join(directory, row.name), name + '/') : [name];
  });
}
async function main() {
  assert.equal(process.argv.length, 2);
  assert(!fs.existsSync(candidate) && !fs.existsSync(launcher), 'R21 already occupied; never overwrite');
  fs.mkdirSync(evidence, { recursive: true });
  const protectedFiles = {};
  for (const version of ['candidate-ph1-r19', 'candidate-ph1-r20-n1-max']) {
    const directory = path.join(base, version);
    for (const [name, hash] of Object.entries(read(path.join(directory, 'manifest.json')))) {
      assert(!name.includes('..') && !path.isAbsolute(name));
      const file = path.join(directory, 'bundle/win-unpacked', name);
      assert.equal(sha(fs.readFileSync(file)), hash, file);
      protectedFiles[path.relative(root, file)] = hash;
    }
  }
  for (const name of fs.readdirSync(root).filter(name => /^Start-Companion.*\.cmd$/.test(name))) protectedFiles[name] = sha(fs.readFileSync(path.join(root, name)));
  for (const name of ['engine/core/prompt.py', 'engine/core/personas.py', 'engine/core/chatlog.py', 'engine/core/chat_service.py',
    'engine/core/config.py', 'engine/core/llm.py', 'engine/core/n1_trial_session.py', 'engine/n1_trial.py',
    'desktop/n1-trial/main.cjs', 'desktop/n1-trial/preload.cjs', 'ui/n1-trial.html', 'ui/n1-trial.js', 'ui/n1-trial.css'])
    protectedFiles[name] = sha(fs.readFileSync(path.join(root, name)));
  const experiment = '.runtime-cache/companion-ab-experiment/on1-continuous-500-20261110-081608';
  const experimentIndex = read(path.join(root, experiment, 'execution-files.after-run.json'));
  for (const [name, hash] of Object.entries(experimentIndex.files)) {
    const file = path.join(root, experiment, name); assert.equal(sha(fs.readFileSync(file)), hash, name);
    protectedFiles[path.join(experiment, name)] = hash;
  }
  fs.writeFileSync(path.join(evidence, 'protected-r21-before.json'), JSON.stringify(protectedFiles, null, 2), { flag: 'wx' });
  const old = read(path.join(prior, 'manifest.json')), bundle = path.join(candidate, 'bundle/win-unpacked');
  const input = path.join(candidate, 'input'); fs.mkdirSync(candidate);
  for (const name of Object.keys(old)) {
    const target = name === 'WhaleBuddyN1Trial.exe' ? 'WhaleBuddyReadonlyWork.exe' : name;
    const to = path.join(bundle, target); fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(prior, 'bundle/win-unpacked', name), to, fs.constants.COPYFILE_EXCL);
  }
  const archive = path.join(bundle, 'resources/app.asar'); asar.extractAll(archive, input);
  for (const name of added) {
    const to = path.join(input, name); assert(!fs.existsSync(to)); fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(root, name), to, fs.constants.COPYFILE_EXCL);
  }
  const pkg = read(path.join(input, 'package.json'));
  Object.assign(pkg, { main: 'desktop/work-trial/main.cjs', name: 'whalebuddy-readonly-work-r21',
    productName: '鲸鱼娘只读工作原型', whaleExperienceRevision: 'ph1-r21-readonly-work' });
  fs.writeFileSync(path.join(input, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  await asar.createPackage(input, archive);
  for (const name of runtime) {
    const to = path.join(bundle, 'resources/work-runtime', name); fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(root, 'desktop/work-trial/runtime', name), to, fs.constants.COPYFILE_EXCL);
  }
  for (const name of ['requirements.txt', 'checklist.txt']) {
    const to = path.join(bundle, 'resources/work-fixtures', name); fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(root, 'scripts/fixtures/work-readonly', name), to, fs.constants.COPYFILE_EXCL);
  }
  fs.writeFileSync(path.join(bundle, 'resources/work-executor.json'), JSON.stringify({ node, installed, pin: capture(installed) }, null, 2), { flag: 'wx' });
  fs.writeFileSync(path.join(candidate, 'manifest.json'), JSON.stringify(Object.fromEntries(list(bundle).map(name => [name, sha(fs.readFileSync(path.join(bundle, name)))])), null, 2), { flag: 'wx' });
  const sources = [...added, ...runtime.map(name => 'desktop/work-trial/runtime/' + name),
    'scripts/fixtures/work-readonly/requirements.txt', 'scripts/fixtures/work-readonly/checklist.txt'];
  fs.writeFileSync(path.join(candidate, 'source-hashes.json'), JSON.stringify(Object.fromEntries(sources.map(name => [name, sha(fs.readFileSync(path.join(root, name)))])), null, 2), { flag: 'wx' });
  const launch = fs.readFileSync(path.join(prior, 'launch.cjs'), 'utf8')
    .replaceAll('WhaleBuddyN1Trial.exe', 'WhaleBuddyReadonlyWork.exe').replaceAll('userdata-n1-max', 'userdata-work-r21')
    .replace('R20 N1/MAX desktop-only isolated trial. Keeps R19/Clean/QQ untouched. No key is loaded; enter your official DeepSeek key manually in the trial window.',
      'R21 readonly work prototype. Actual installed DSH ACP with deterministic offline model fixture. No key needed for synthetic read-only tasks. R19/R20/Clean/QQ stay untouched.');
  fs.writeFileSync(path.join(candidate, 'launch.cjs'), launch, { flag: 'wx' });
  fs.copyFileSync(path.join(prior, 'watch-child.cjs'), path.join(candidate, 'watch-child.cjs'), fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(launcher, '@echo off\r\nsetlocal\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r21-readonly-work\\launch.cjs"\r\nif errorlevel 1 pause\r\n', { flag: 'wx' });
  for (const [name, hash] of Object.entries(protectedFiles)) assert.equal(sha(fs.readFileSync(path.join(root, name))), hash, name);
  fs.writeFileSync(path.join(evidence, 'prepare-r21.json'), JSON.stringify({ candidate, launcher, protectedCount: Object.keys(protectedFiles).length,
    artifacts: list(bundle).length, modelCalls: 0, keyReads: 0, applicationStarted: false, copiedUserData: false }, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ candidate, launcher, artifacts: list(bundle).length, protectedCount: Object.keys(protectedFiles).length }));
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
