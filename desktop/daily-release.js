'use strict';
const fs = require('node:fs'), path = require('node:path');
const IDENTITY = Object.freeze({
  channel: 'r47-sticker-protocol-v1', name: 'whalebuddy-r47-sticker-protocol',
  main: 'desktop/daily-release-launch.js', appId: 'cn.whalebuddy.desktop.r28',
  productName: 'WhaleBuddy R47 Sticker Protocol', profileName: 'WhaleBuddy-R28-Unified-Daily-20261112',
  executableName: 'WhaleBuddyDaily', port: 18298,
});
const ESSENTIAL = new Set(['systemroot', 'windir', 'path', 'comspec', 'pathext', 'temp', 'tmp', 'userprofile', 'homedrive', 'homepath',
  'appdata', 'localappdata', 'programfiles', 'programfiles(x86)', 'programw6432', 'number_of_processors', 'processor_architecture', 'os']);
const INJECTION = new Set(['node_options', 'node_path', 'electron_run_as_node', 'electron_override_dist_path', 'pythonpath', 'pythonhome']);
let active = null;
function prepareDailyRelease(args, app, metadata, environment = process.env, io = fs) {
  if (active) throw Error('daily_release_already_prepared');
  // Metadata comes from this artifact, not a user flag or inherited environment.
  if (app.isPackaged !== true || metadata?.whaleReleaseChannel !== IDENTITY.channel
      || metadata.name !== IDENTITY.name || metadata.main !== IDENTITY.main) throw Error('daily_release_metadata_invalid');
  if (!Array.isArray(args) || !(args.length === 0 || args.length === 1 && args[0] === '--updated')) throw Error('daily_release_arguments_invalid');
  for (const key of Object.keys(environment)) if (INJECTION.has(key.toLowerCase()) && environment[key]) throw Error('daily_release_environment_invalid');
  const appData = app.getPath('appData');
  if (typeof appData !== 'string' || !path.isAbsolute(appData)) throw Error('daily_release_profile_invalid');
  const parent = io.realpathSync(appData), profile = path.join(parent, IDENTITY.profileName);
  if (!io.existsSync(profile)) io.mkdirSync(profile, { recursive: false });
  const stat = io.lstatSync(profile);
  if (!stat.isDirectory() || stat.isSymbolicLink() || io.realpathSync(profile) !== profile) throw Error('daily_release_profile_invalid');
  // Read only Windows essentials. Unknown keys (including provider credentials)
  // are removed without reading their values; old QQ/test switches cannot leak in.
  for (const key of Object.keys(environment)) if (!ESSENTIAL.has(key.toLowerCase())) delete environment[key];
  environment.WHALE_ENGINE_PORT = String(IDENTITY.port);
  environment.WHALE_R26_CAPABILITIES = '1';
  environment.WHALE_R27_DAILY = '1';
  environment.WHALE_R28_UNIFIED = '1';
  environment.WHALE_SHARED_SETTINGS = '1';
  environment.WHALE_R29_EXISTING_GALLERY = '1';
  environment.WHALE_DAILY_PREVIEW = '1';
  // R24 seeds only this new independent profile; never replace an existing card.
  const seedFile = path.join(process.resourcesPath, 'engine', 'r24-persona-seed.json');
  const seedBytes = io.readFileSync(seedFile);
  if (require('node:crypto').createHash('sha256').update(seedBytes).digest('hex') !== 'fb63e236fff7038320cd71d95343df300ebce5694bb4266c22a66c70cafc3349') throw Error('r24_persona_seed_changed');
  let seedDirectory = profile;
  for (const component of ['鲸鱼娘工作台', 'data']) {
    seedDirectory = path.join(seedDirectory, component);
    if (!io.existsSync(seedDirectory)) io.mkdirSync(seedDirectory);
    if (io.lstatSync(seedDirectory).isSymbolicLink() || !io.lstatSync(seedDirectory).isDirectory()
        || io.realpathSync(seedDirectory) !== seedDirectory) throw Error('r24_seed_directory_invalid');
  }
  const seedTarget = path.join(seedDirectory, 'personas.json');
  if (!io.existsSync(seedTarget)) io.writeFileSync(seedTarget, seedBytes, {flag:'wx'});
  const preferenceTarget = path.join(path.dirname(seedDirectory), 'preferences.json');
  if (!io.existsSync(preferenceTarget)) io.writeFileSync(preferenceTarget, JSON.stringify({theme:'light',qqChannelEnabled:false}), {flag:'wx'});
  const settingsDirectory = path.join(path.dirname(seedDirectory), 'settings');
  if (!io.existsSync(settingsDirectory)) io.mkdirSync(settingsDirectory);
  if (io.lstatSync(settingsDirectory).isSymbolicLink() || !io.lstatSync(settingsDirectory).isDirectory()
      || io.realpathSync(settingsDirectory) !== settingsDirectory) throw Error('r24_settings_directory_invalid');
  const settingsFile = path.join(settingsDirectory, '.env');
  if (!io.existsSync(settingsFile)) io.writeFileSync(settingsFile,
    'LLM_PROVIDER=deepseek\nLLM_MODEL=deepseek-flash\nLLM_BASE_URL=https://api.deepseek.com\nLLM_RETRIES=0\n', {flag:'wx'});
  app.setName(IDENTITY.productName);
  app.setPath('userData', profile);
  active = Object.freeze({ ...IDENTITY, profile });
  return active;
}
function dailyReleaseState() { return active; }
module.exports = Object.freeze({ IDENTITY, prepareDailyRelease, dailyReleaseState });
