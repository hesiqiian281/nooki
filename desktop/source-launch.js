'use strict';

// Default-off path must not even resolve the source-only diagnostic modules (not shipped in scripts/).
const userArgs = process.argv.slice(2);
if (process.argv.slice(1).some(value => value.startsWith('--daily-preview'))) {
  const { app } = require('electron');
  let prepared = false;
  try {
    require('./daily-preview').prepareDailyPreview(userArgs, app);
    prepared = true;
  } catch {
    process.stderr.write('日常候选启动被拒绝：参数、独立目录或启动环境不符合要求；未启动普通版。\n');
    app.exit(2);
  }
  if (prepared) module.exports = require('./main');
} else if (process.argv.slice(1).some(value => value.startsWith('--dev-project-read-workbench') || value.startsWith('--dev-project-read-owned'))) {
  const { app } = require('electron');
  const refuse = reason => { process.stderr.write('Readonly workbench startup refused: ' + reason + '\n'); app.exit(2); };
  if (app.isPackaged !== false) refuse('packaged_denied');
  else if (['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_OVERRIDE_DIST_PATH'].some(key => Boolean(process.env[key]))) refuse('launch_environment_invalid');
  else {
    try {
      const admission = require('./project-read-workbench-admission');
      const receipt = admission.prepareWorkbench(userArgs, app);
      module.exports = require('./project-read-workbench').startWorkbench(receipt);
      module.exports.catch(() => refuse('initialization_failed'));
    } catch { refuse('admission_invalid'); }
  }
} else if (!process.argv.slice(1).some(value => value.startsWith('--local-task-fixture-diagnostics'))) {
  module.exports = require('./main');
} else {
  const { app } = require('electron');
  const refuse = reason => { process.stderr.write('Fixture diagnostic startup refused: ' + reason + '\n'); app.exit(2); };
  if (app.isPackaged !== false) {
    refuse('packaged_denied');
  } else if (['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_OVERRIDE_DIST_PATH']
    .some(key => Boolean(process.env[key]))) {
    refuse('launch_environment_invalid');
  } else {
    try {
      const admission = require('../scripts/lib/local-task-fixture-launch.contract');
      const receipt = admission.prepareFixtureLaunch({ args: userArgs,
        legacyIsolation: ['WHALE_ISOLATED_TEST_PROFILE', 'WHALE_ISOLATED_TEST_VARIANT', 'WHALE_ISOLATED_TEST_SYNTHETIC']
          .some(key => Boolean(process.env[key])) }, app);
      if (receipt.mode !== 'diagnostic') {
        refuse(receipt.reason);
      } else if (!admission.verifyFixtureLaunch(receipt, app)) {
        refuse('admission_invalid');
      } else {
        module.exports = require('./local-task-fixture-entry').startFixtureDiagnostic(receipt);
        module.exports.catch(() => { admission.revokeFixtureLaunch(receipt); refuse('initialization_failed'); });
      }
    } catch { refuse('initialization_failed'); }
  }
}
