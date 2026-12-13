'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MATERIALS, verifyMaterial, installerConfig } = require('../scripts/daily-installer-plan.cjs');
const root = path.resolve(__dirname, '..');

test('daily installer resolves the actual independent overlay once and stays per-user/manual-start/unsigned', async () => {
  const options = installerConfig(root, path.join(root, 'release-daily-d7-Test01'));
  const configPath = options.extends; delete options.extends;
  const { getConfig, validateConfiguration } = require('app-builder-lib/out/util/config/config');
  const { log } = require('builder-util'), previousStream = log.stream, chunks = [];
  let config;
  try {
    log.stream = { write: chunk => chunks.push(String(chunk)) };
    config = await getConfig(root, configPath, options);
  } finally { log.stream = previousStream; }
  assert(chunks.join('').includes(configPath));
  await validateConfiguration(config, { isEnabled: false });
  // 身份以 daily-release 的 IDENTITY 为唯一来源，避免再写死一个会漂的字面量
  assert.equal(config.appId, require('./daily-release').IDENTITY.appId);
  assert.equal(config.extraMetadata.main, 'desktop/daily-release-launch.js');
  assert.equal(config.nsis.guid, 'c617c32e-a9dc-4ce0-85b0-1ff413d4deab');
  assert.equal(config.nsis.perMachine, false);
  assert.equal(config.nsis.allowElevation, false);
  assert.equal(config.nsis.packElevateHelper, false);
  assert.equal(config.nsis.runAfterFinish, false);
  assert.equal(config.nsis.allowToChangeInstallationDirectory, false);
  assert.equal(config.nsis.deleteAppDataOnUninstall, false);
  assert.equal(config.nsis.include, path.join(root, 'build/daily-installer.nsh'));
  assert.equal(config.win.signExecutable, false);
  assert.notEqual(config.win.signAndEditExecutable, false);
  assert.equal(config.publish, null);
  assert.equal(config.toolsets.nsis, '0.0.0');
  const resourceKeys = config.extraResources.map(item => `${item.from} => ${item.to}`);
  assert.equal(new Set(resourceKeys).size, 19);
  assert.equal(resourceKeys.length, 19);
  assert.equal(require('../package.json').build.nsis.runAfterFinish, undefined);
});

test('daily installer include constrains both wizard and uninstall mode without adding install actions', () => {
  const include = fs.readFileSync(path.join(root, 'build/daily-installer.nsh'), 'utf8');
  assert.match(include, /!macro preInit[\s\S]*?\$\{isForAllUsers\}[\s\S]*?SetErrorLevel 2[\s\S]*?Quit/);
  assert.match(include, /!macro customInstallMode[\s\S]*?\$\{isForAllUsers\}[\s\S]*?Quit/);
  assert.match(include, /StrCpy \$isForceMachineInstall "0"/);
  assert.match(include, /StrCpy \$isForceCurrentInstall "1"/);
  for (const command of ['Exec', 'WriteReg', 'Delete', 'RMDir', '!system', 'UAC_RunElevated']) {
    assert.equal(include.includes(command), false, command);
  }
  assert.equal(require('../package.json').build.nsis.include, undefined);
});

test('material pins match installed builder declarations; corrupt or unknown material fails closed', () => {
  const windows = fs.readFileSync(require.resolve('app-builder-lib/out/toolsets/windows'), 'utf8');
  const sevenZip = fs.readFileSync(require.resolve('app-builder-lib/out/toolsets/7zip'), 'utf8');
  for (const material of MATERIALS) {
    assert((material.name === '7zip' ? sevenZip : windows).includes(material.sha256));
    assert.throws(() => verifyMaterial(Buffer.from('corrupt'), material.name), /material_invalid/);
  }
  assert.throws(() => verifyMaterial(Buffer.alloc(0), 'other'), /material_invalid/);
  assert.throws(() => verifyMaterial('not-bytes', 'nsis'), /material_invalid/);
});

test('installer review never targets ordinary, prior directory or external outputs', () => {
  for (const name of ['release', 'release-daily-candidate', 'release-daily-d6-Test01',
    '../release-daily-d7-Test01', 'release-daily-d7-Test01/nested', 'release-daily-d7-']) {
    assert.throws(() => installerConfig(root, path.resolve(root, name)), /independent_installer_output_required/);
  }
});
