'use strict';
const fs = require('node:fs'), path = require('node:path');
const PORT = 18293;
const ROOT = path.resolve(__dirname, '..');
const PROFILE = path.resolve(ROOT, '..', 'WhaleBuddy-Full-Trial-R23');
function prepare(app, environment = process.env, io = fs) {
  if (app.isPackaged !== false || environment.WHALE_FULL_WORKBENCH_TRIAL !== '1'
      || environment.WHALE_ENGINE_PORT !== String(PORT)) throw Error('trial_launch_invalid');
  for (const key of ['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE','PYTHONHOME','PYTHONPATH',
    'WHALE_ISOLATED_TEST_PROFILE','WHALE_DAILY_PREVIEW','WHALE_PERSONAL_WEB_RUNTIME']) {
    if (environment[key]) throw Error('trial_environment_invalid');
  }
  if (!io.existsSync(PROFILE)) io.mkdirSync(PROFILE, { recursive: false });
  if (!io.lstatSync(PROFILE).isDirectory() || io.lstatSync(PROFILE).isSymbolicLink()
      || io.realpathSync(PROFILE) !== PROFILE) throw Error('trial_profile_invalid');
  const data = path.join(PROFILE, '鲸鱼娘工作台', 'data');
  for (const directory of [path.dirname(data), data]) {
    if (!io.existsSync(directory)) io.mkdirSync(directory);
    const st = io.lstatSync(directory);
    if (!st.isDirectory() || st.isSymbolicLink() || io.realpathSync(directory) !== directory) throw Error('trial_data_invalid');
  }
  const personaFile = path.join(data, 'personas.json');
  if (!io.existsSync(personaFile)) {
    const persona = require('./full-workbench-trial-persona').build(
      io.readFileSync(path.join(ROOT, '.runtime-cache/companion-ph1/candidate-ph1-r20-n1-max/bundle/win-unpacked/resources/engine/n1-persona.txt')),
      io.readFileSync(path.join(ROOT, '.runtime-cache/short-style-ab-scale-20261111-dot/short-style.txt')));
    io.writeFileSync(personaFile, JSON.stringify(persona, null, 2), {flag:'wx'});
  }
  app.setPath('userData', PROFILE);
  return Object.freeze({ profile: PROFILE, port: PORT, revision: 'full-workbench-r23', network: 'blocked' });
}
module.exports = { prepare, PORT, PROFILE };