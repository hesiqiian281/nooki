'use strict';

// Source daily candidate only. Ordinary startup never imports this module.
const path = require('node:path');
const fs = require('node:fs');
const ROOT = path.resolve(__dirname, '..');
const PROFILE = path.resolve(ROOT, '..', 'WhaleBuddy-Daily-Preview');
const PORT = 18281, FLAG = '--daily-preview';
function prepareDailyPreview(args, app, environment = process.env, io = fs) {
  if (app.isPackaged !== false || !Array.isArray(args) || args.length !== 2
      || args[0] !== '--dev' || args[1] !== FLAG || environment.WHALE_DAILY_PREVIEW !== '1') throw Error('daily_launch_invalid');
  if (['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_OVERRIDE_DIST_PATH', 'PYTHONPATH', 'PYTHONHOME',
    'WHALE_ISOLATED_TEST_PROFILE', 'WHALE_ISOLATED_TEST_VARIANT', 'WHALE_ISOLATED_TEST_SYNTHETIC', 'WHALE_PERSONAL_WEB_RUNTIME']
    .some(k => Boolean(environment[k]))) throw Error('daily_launch_environment_invalid');
  if (environment.WHALE_ENGINE_PORT !== String(PORT)) throw Error('daily_port_invalid');
  if (!io.existsSync(PROFILE)) {
    // Exact, dedicated sibling. Never clear a previous candidate or copy real data.
    io.mkdirSync(PROFILE, { recursive: false });
  }
  const stat = io.lstatSync(PROFILE);
  if (!stat.isDirectory() || stat.isSymbolicLink() || io.realpathSync(PROFILE) !== PROFILE) throw Error('daily_profile_invalid');
  app.setPath('userData', PROFILE);
  return Object.freeze({ profile: PROFILE, port: PORT, sourceOnly: true });
}
module.exports = Object.freeze({ prepareDailyPreview, PROFILE, PORT, FLAG });
