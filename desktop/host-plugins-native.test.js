'use strict';
// Native contract for the daily-DSH host-plugin panel: the installed Cordis Loader
// is the only source, isolation is per profile, and a failed activation stays a
// visible phase instead of becoming an enable-bit guess.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const installed = process.env.WHALE_DSH_INSTALLED
  || 'C:\\Users\\98043\\AppData\\Roaming\\npm\\node_modules\\@deepseek-ai\\dsh';
const driver = path.join(__dirname, '..', 'scripts', 'fixtures', 'host-plugin-inventory-loader.mjs');
const available = fs.existsSync(path.join(installed, 'node_modules', '@deepseek-ai', 'dsh-host-plugin-inventory'));
const pins = new Map([
  ['cordis', '6a9394c0877ff45218818c6e815edd038f8057e1a1deb390a8d43ec81c57691e'],
  ['cordis-plugin-loader', '638b9ad360e01236120772323f80a65570c4f3f42f4cfc6243330241025b6d72'],
  ['dsh-host-plugin-inventory', 'f8e50fb2e24c92302570a41baa007e409cf4651bed0a65605b0871ba14325d30'],
  ['dsh-typert-protocol', '8d48ddbb4bbc62585ce5a4d3a7f53b39f55581b5320c1cae681766edd15ff8af'],
]);

function inspectProfile(root, profileId) {
  const cwd = path.join(root, profileId);
  fs.mkdirSync(cwd);
  const env = Object.fromEntries(['DSH_HOME', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP']
    .map(name => [name, cwd]));
  env.SystemRoot = process.env.SystemRoot;
  env.WINDIR = process.env.WINDIR;
  const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=' + installed,
    '--allow-fs-read=' + driver, '--allow-fs-read=' + cwd, driver, installed, profileId], {
    cwd, env, shell: false, windowsHide: true, timeout: 20000, encoding: 'utf8', maxBuffer: 65536,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.doesNotMatch(result.stdout + result.stderr, /SYNTHETIC_PLUGIN_THROW_DETAILS/);
  assert.equal(result.status, 0, result.stderr);
  const snapshot = JSON.parse(result.stdout);
  assert.equal(snapshot.profileId, profileId);
  assert.equal(snapshot.blockedAttempts, 0);
  assert.deepEqual(fs.readdirSync(cwd), []);
  return snapshot;
}

test('native Cordis inventory separates configuration and activation across isolated profiles', { skip: !available && 'installed DSH 0.2.1-rc.2 not found' }, () => {
  for (const [name, expected] of pins) {
    const file = path.join(installed, 'node_modules', '@deepseek-ai', name, 'lib/index.js');
    assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'), expected, name);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-host-plugin-inventory-'));
  try {
    const first = inspectProfile(root, 'profile-a');
    const second = inspectProfile(root, 'profile-b');
    assert.deepEqual(first.rows, [
      { id: 'a-active', enabled: true, phase: 'active' },
      { id: 'a-disabled', enabled: false, phase: null },
      { id: 'a-failed', enabled: true, phase: 'failed' },
      { id: 'a-pending', enabled: true, phase: 'pending' },
      { id: 'a-missing', enabled: true, phase: null },
    ]);
    assert.deepEqual(second.rows, [{ id: 'b-active', enabled: true, phase: 'active' }]);
    assert.deepEqual(first.activations, { active: 1, failed: 1, disabled: 0, pending: 0 });
    assert.deepEqual(second.activations, { active: 1, failed: 0, disabled: 0, pending: 0 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
