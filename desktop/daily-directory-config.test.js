'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { directoryConfig, buildCompleted } = require('../scripts/daily-directory-config.cjs');

test('directory build loads the real overlay once, retaining filters and identity', async () => {
  const root = path.resolve(__dirname, '..');
  const options = directoryConfig(root, path.join(root, 'release-daily-d6-Test01'));
  const configPath = options.extends;
  delete options.extends; // Same normalization as actual Packager.validateConfig.
  const { getConfig } = require('app-builder-lib/out/util/config/config');
  // The builder logger writes multiple raw stdout chunks. Keep its transport
  // separate from node:test's serialized reporter; retain and check its output.
  const { log } = require('builder-util'), previousStream = log.stream, chunks = [];
  let config;
  try {
    log.stream = { write: chunk => chunks.push(String(chunk)) };
    config = await getConfig(root, configPath, options);
  } finally { log.stream = previousStream; }
  assert(chunks.join('').includes(configPath));
  const ordinary = require('../package.json').build;
  const keys = config.extraResources.map(item => `${item.from} => ${item.to}`);
  assert.equal(keys.length, ordinary.extraResources.length);
  assert.equal(new Set(keys).size, keys.length);
  for (const [index, entry] of config.extraResources.entries()) {
    const source = ordinary.extraResources[index];
    if (entry.from !== 'engine') assert.deepEqual(entry, source);
    else {
      assert.deepEqual(entry.filter.slice(0, source.filter.length), source.filter);
      assert.deepEqual(entry.filter.slice(source.filter.length), ['!**/.ruff_cache/**', '!**/.pytest_cache/**']);
    }
  }
  // 身份以 daily-release 的 IDENTITY 为唯一来源，避免再写死一个会漂的字面量
  assert.equal(config.appId, require('./daily-release').IDENTITY.appId);
  assert.equal(config.extraMetadata.main, 'desktop/daily-release-launch.js');
  assert.equal(config.win.signExecutable, false);
  assert.notEqual(config.win.signAndEditExecutable, false);
  assert.equal(config.npmRebuild, false);
  assert.equal(config.nodeGypRebuild, false);
  assert.equal(config.downloadAlternateFFmpeg, false);
  assert.equal(config.publish, null);
  assert.equal(config.directories.output, path.join(root, 'release-daily-d6-Test01'));
  const { validateConfiguration } = require('app-builder-lib/out/util/config/config');
  await validateConfiguration(config, { isEnabled: false });
});

test('ordinary release paths and external outputs cannot become review build targets', () => {
  const root = path.resolve(__dirname, '..');
  for (const output of ['release', 'release-daily-candidate', '../release-daily-d6-Test01',
    'release-daily-d6-Test01/nested', 'release-daily-d6-']) {
    assert.throws(() => directoryConfig(root, path.resolve(root, output)), /independent_directory_output_required/);
  }
  assert.throws(() => directoryConfig('.', 'release-daily-d6-Test01'));
});

test('zero exit without a completion receipt is still a failed build', () => {
  const done = { completed: true, unsigned: true };
  assert.equal(buildCompleted({ status: 0 }, done), true);
  for (const receipt of [undefined, {}, { unsigned: true }, { completed: true }]) {
    assert.equal(buildCompleted({ status: 0 }, receipt), false);
  }
  for (const result of [{ status: 1 }, { status: null }, { status: 0, signal: 'SIGTERM' },
    { status: 0, error: new Error('copy_failed') }]) {
    assert.equal(buildCompleted(result, done), false);
  }
});
