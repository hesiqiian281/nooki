'use strict';
// Immutable R19 runtime + a dedicated desktop-only entry. No real profile/key reads.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict'), asar = require('@electron/asar');
const root = path.resolve(__dirname, '..');
const prior = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r19');
const stage = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r20-n1-max');
const evidence = path.join(root, '.runtime-cache/companion-ph1/r20-n1-evidence-20261110');
const entry = path.join(root, 'Start-Companion-N1-Max-R20.cmd');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const persona = '.runtime-cache/companion-dsh-prompt-review/n1-draft-20261110-430c1c5815/鲸鱼娘-N1-自然相处-审阅稿.txt';
const additions = ['desktop/n1-trial/main.cjs', 'desktop/n1-trial/preload.cjs',
  'ui/n1-trial.html', 'ui/n1-trial.css', 'ui/n1-trial.js'];
function files(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(item => {
    assert(!item.isSymbolicLink()); const name = prefix + item.name;
    return item.isDirectory() ? files(path.join(directory, item.name), name + '/') : [name];
  });
}
async function main() {
  assert.equal(process.argv.length, 2);
  assert(!fs.existsSync(stage) && !fs.existsSync(entry), 'R20 candidate/launcher already exists');
  fs.mkdirSync(evidence, { recursive: true });
  const old = read(path.join(prior, 'manifest.json'));
  const protectedFiles = {};
  for (const [name, hash] of Object.entries(old)) {
    assert(!path.isAbsolute(name) && !name.includes('..') && !/(^|\/)\.env|resources\/engine\/(data|logs)\//i.test(name));
    const file = path.join(prior, 'bundle/win-unpacked', name);
    assert.equal(digest(fs.readFileSync(file)), hash, name);
    protectedFiles[path.relative(root, file).replaceAll('\\', '/')] = hash;
  }
  for (const name of fs.readdirSync(root).filter(name => /^Start-Companion.*\.cmd$/.test(name))) {
    protectedFiles[name] = digest(fs.readFileSync(path.join(root, name)));
  }
  for (const name of ['engine/core/prompt.py', 'engine/core/personas.py', 'engine/core/chat_service.py',
    'engine/core/chatlog.py', 'engine/core/config.py', 'engine/core/llm.py', 'engine/bot.py']) {
    protectedFiles[name] = digest(fs.readFileSync(path.join(root, name)));
  }
  const n1 = fs.readFileSync(path.join(root, persona));
  assert.equal(n1.length, 4319);
  assert.equal(digest(n1), '9e808da609cb425d58dee9ad5d77434b767358a93f42d2411904ab8ae00bcbf2');
  protectedFiles[persona] = digest(n1);
  fs.writeFileSync(path.join(evidence, 'protected-before.json'), JSON.stringify(protectedFiles, null, 2), { flag: 'wx' });
  fs.mkdirSync(stage);
  const bundle = path.join(stage, 'bundle/win-unpacked'), input = path.join(stage, 'input');
  for (const name of Object.keys(old)) {
    const target = name === 'WhaleBuddyDaily.exe' ? 'WhaleBuddyN1Trial.exe' : name;
    const to = path.join(bundle, target); fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(prior, 'bundle/win-unpacked', name), to, fs.constants.COPYFILE_EXCL);
  }
  asar.extractAll(path.join(bundle, 'resources/app.asar'), input);
  for (const name of additions) {
    const target = path.join(input, name); fs.mkdirSync(path.dirname(target), { recursive: true });
    assert(!fs.existsSync(target)); fs.copyFileSync(path.join(root, name), target, fs.constants.COPYFILE_EXCL);
  }
  const metadata = read(path.join(input, 'package.json'));
  metadata.main = 'desktop/n1-trial/main.cjs'; metadata.name = 'whalebuddy-n1-max-r20';
  metadata.productName = '鲸鱼娘 N1 MAX 隔离试用'; metadata.whaleExperienceRevision = 'ph1-r20-n1-max-isolated';
  fs.writeFileSync(path.join(input, 'package.json'), JSON.stringify(metadata, null, 2) + '\n');
  await asar.createPackage(input, path.join(bundle, 'resources/app.asar'));
  const backendAdditions = { 'n1_trial.py': 'engine/n1_trial.py', 'core/n1_trial_session.py': 'engine/core/n1_trial_session.py' };
  for (const [to, from] of Object.entries(backendAdditions)) {
    fs.copyFileSync(path.join(root, from), path.join(bundle, 'resources/engine', to), fs.constants.COPYFILE_EXCL);
  }
  fs.writeFileSync(path.join(bundle, 'resources/engine/n1-persona.txt'), n1, { flag: 'wx' });
  const manifest = Object.fromEntries(files(bundle).map(name => [name, digest(fs.readFileSync(path.join(bundle, name)))]));
  const sources = [...additions, ...Object.values(backendAdditions), persona];
  fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' });
  fs.writeFileSync(path.join(stage, 'trial-source-hashes.json'), JSON.stringify(Object.fromEntries(sources.map(name => [name, digest(fs.readFileSync(path.join(root, name)))])), null, 2), { flag: 'wx' });
  const launch = fs.readFileSync(path.join(prior, 'launch.cjs'), 'utf8')
    .replaceAll('WhaleBuddyDaily.exe', 'WhaleBuddyN1Trial.exe')
    .replaceAll('R19 history-preserving experience candidate. Keeps the SAME clean-test profile, imported personas and configuration. Exit the old daily test tray instance first. QQ is unchanged.',
      'R20 N1/MAX desktop-only isolated trial. Keeps R19/Clean/QQ untouched. No key is loaded; enter your official DeepSeek key manually in the trial window.')
    .replace("env.ELECTRON_ENABLE_LOGGING='true';", "const home=path.join(__dirname,'userdata-n1-max','home');fs.mkdirSync(home,{recursive:true});Object.assign(env,{USERPROFILE:home,HOME:home,APPDATA:home,LOCALAPPDATA:home});env.ELECTRON_ENABLE_LOGGING='true';");
  assert(launch.includes('userdata-n1-max'));
  fs.writeFileSync(path.join(stage, 'launch.cjs'), launch, { flag: 'wx' });
  fs.copyFileSync(path.join(prior, 'watch-child.cjs'), path.join(stage, 'watch-child.cjs'), fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(entry, '@echo off\r\nsetlocal\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r20-n1-max\\launch.cjs"\r\nif errorlevel 1 pause\r\n', { flag: 'wx' });
  for (const [name, hash] of Object.entries(protectedFiles)) assert.equal(digest(fs.readFileSync(path.join(root, name))), hash, name);
  fs.writeFileSync(path.join(stage, 'prepare-result.json'), JSON.stringify({ title: 'NL-PH1-R20 N1/MAX 隔离试用',
    revision: 'ph1-r20-n1-max-isolated', candidate: stage, launcher: entry,
    artifactCount: Object.keys(manifest).length, archiveFiles: files(input).length,
    isolatedData: path.join(stage, 'userdata-n1-max'), qqAdapterLoaded: false,
    credentialsCopied: false, productionRulesChanged: false, modelCalls: 0 }, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ candidate: stage, launcher: entry, artifacts: Object.keys(manifest).length, applicationStarted: false }));
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
