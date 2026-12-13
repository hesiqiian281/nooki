'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const SOURCE = fs.readFileSync(path.join(__dirname, 'source-launch.js'), 'utf8');
const FLAG = '--local-task-fixture-diagnostics';
const { launchEnvironment, main: launchManual } = require('../scripts/start-local-fixture-diagnostic.cjs');
function run(settings = {}) {
  const required = [], calls = [], errors = [], exits = [];
  const receipt = { mode: 'diagnostic', reason: 'none' };
  const app = { isPackaged: settings.packaged ?? false, exit: code => exits.push(code) };
  const admission = { prepareFixtureLaunch(options, owner) { assert.equal(owner, app); calls.push({ name: 'prepare', options }); return settings.refused || receipt; },
    verifyFixtureLaunch: value => { calls.push({ name: 'verify' }); return value === receipt && !settings.invalidReceipt; },
    revokeFixtureLaunch: () => calls.push({ name: 'revoke' }) };
  const ordinary = { ordinary: true }, ready = Promise.resolve({ diagnostic: true });
  const module = { exports: {} };
  const execute = code => vm.runInNewContext(code, { module,
    process: { argv: settings.argv || ['electron.exe', '.', ...settings.args || []], env: settings.env || {}, stderr: { write: line => errors.push(line) } },
    require(name) {
      required.push(name);
      if (name === './main') { if (settings.forbidOrdinary) throw new Error('ordinary_main_forbidden'); return ordinary; }
      if (name === 'electron') return { app };
      if (name === '../scripts/lib/local-task-fixture-launch.contract') return admission;
      if (name === './local-task-fixture-entry') return { startFixtureDiagnostic(value) { assert.equal(value, receipt); calls.push({ name: 'start' }); return ready; } };
      throw new Error('unexpected_import');
    },
  });
  execute(settings.source || SOURCE);
  return { required, calls, errors, exits, result: module.exports, ordinary, execute };
}
test('C2-3B ordinary/default packaged startup requires only original main, with no diagnostic load', () => {
  for (const args of [[], ['--dev'], ['--personal-web-runtime']]) for (const packaged of [true, false]) {
    const h = run({ args, packaged }); assert.deepEqual(h.required, ['./main']); assert.equal(h.result, h.ordinary); assert.equal(h.exits.length, 0);
  }
});
test('C2-3B packaged request is recognized at packaged argv index one and refuses before scripts', () => {
  const h = run({ argv: ['app.exe', FLAG], packaged: true, forbidOrdinary: true });
  assert.deepEqual(h.required, ['electron']); assert.deepEqual(h.exits, [2]); assert.match(h.errors[0], /packaged_denied/);
});
test('C2-3B source admission precedes entry import and never enters ordinary main', () => {
  const h = run({ args: [FLAG], forbidOrdinary: true });
  assert.deepEqual(h.required, ['electron', '../scripts/lib/local-task-fixture-launch.contract', './local-task-fixture-entry']);
  assert.deepEqual(h.calls.map(c => c.name), ['prepare', 'verify', 'start']); assert.equal(h.exits.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0].options)), { args: [FLAG], legacyIsolation: false });
});
test('C2-3B malformed diagnostic intent cannot fall through into ordinary business', () => {
  for (const args of [[FLAG + '=true'], [FLAG, FLAG], [FLAG, '--dev']]) {
    const h = run({ args, forbidOrdinary: true, refused: { mode: 'blocked', reason: 'arguments_invalid' } });
    assert(!h.required.includes('./main')); assert(!h.required.includes('./local-task-fixture-entry')); assert.deepEqual(h.exits, [2]);
  }
});
test('C2-3B legacy mode conflict is computed from only explicit old flags', () => {
  for (const key of ['WHALE_ISOLATED_TEST_PROFILE', 'WHALE_ISOLATED_TEST_VARIANT', 'WHALE_ISOLATED_TEST_SYNTHETIC']) {
    const h = run({ args: [FLAG], env: { [key]: '1' }, refused: { mode: 'blocked', reason: 'mode_conflict' } });
    assert.equal(h.calls[0].options.legacyIsolation, true); assert.deepEqual(h.exits, [2]);
  }
});
test('C2-3B inherited Node/Electron injection flags refuse before loading diagnostic contracts', () => {
  for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_OVERRIDE_DIST_PATH']) {
    const h = run({ args: [FLAG], env: { [key]: 'PRIVATE' } }); assert.deepEqual(h.required, ['electron']); assert.deepEqual(h.exits, [2]);
    assert(!h.errors.join('').includes('PRIVATE'));
  }
});
test('C2-3B forged/invalid receipt prevents entry load and does not restore ordinary main', () => {
  const h = run({ args: [FLAG], invalidReceipt: true, forbidOrdinary: true });
  assert(!h.required.includes('./local-task-fixture-entry')); assert.deepEqual(h.exits, [2]);
  assert.match(h.errors[0], /admission_invalid/); assert(!h.errors[0].includes('none'));
});
test('C2-3B launcher strips inherited injection/legacy flags in the child without mutating caller environment', async () => {
  const original = { PATH: 'fixture', NODE_OPTIONS: 'PRIVATE', node_path: 'PRIVATE', ELECTRON_RUN_AS_NODE: '1', ELECTRON_OVERRIDE_DIST_PATH: 'PRIVATE',
    WHALE_ISOLATED_TEST_PROFILE: '1', WHALE_ISOLATED_TEST_VARIANT: 'PRIVATE', WHALE_ISOLATED_TEST_SYNTHETIC: '1', TEMP: 'old' };
  const copy = { ...original }, env = launchEnvironment(original, 'owned-fixture-temp');
  assert.deepEqual(original, copy); assert.equal(env.PATH, 'fixture'); assert.equal(env.TEMP, 'owned-fixture-temp'); assert.equal(env.TMP, 'owned-fixture-temp');
  assert(!JSON.stringify(env).includes('PRIVATE')); assert(!Object.keys(env).some(k => /^(NODE_|ELECTRON_|WHALE_)/i.test(k)));
  await assert.rejects(launchManual(['--profile', 'PRIVATE']), /usage:/);
});
test('C2-3B source-only package shape keeps ordinary packaged entry free of scripts loading', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')); assert.equal(pkg.main, 'desktop/source-launch.js');
  assert(pkg.build.files.includes('desktop/**/*')); assert(!pkg.build.files.some(file => file.startsWith('scripts/')));
  const h = run({ packaged: true }); assert.deepEqual(h.required, ['./main']);
});
