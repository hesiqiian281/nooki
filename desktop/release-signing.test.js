'use strict';
// Pure-function coverage for the clean-installer signing switch. electron-builder itself is
// never spawned here: the signed build downloads the winCodeSign toolchain and takes minutes.
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const {
  ROOT, signingPfxPath, signRequested, buildArgs, buildEnv, buildSummary,
  BOUNDARY_UNSIGNED, BOUNDARY_SIGNED,
} = require('../scripts/installer-args.cjs');

const CLI = path.join(ROOT, 'node_modules/electron-builder/out/cli/cli.js');
const SIGN_ROOT = path.resolve('C:/signing-root');
const SIGN_FLAG = '--config.win.signAndEditExecutable=false';

function argsFor(sign) {
  return buildArgs({ output: path.join('C:/out', 'release-x'), stage: 'C:/stage', electronVersion: '1.2.3', root: SIGN_ROOT, sign });
}

test('unsigned build keeps the historical electron-builder arguments byte for byte', () => {
  assert.deepEqual(argsFor(false), [
    path.join(SIGN_ROOT, 'node_modules/electron-builder/out/cli/cli.js'),
    '--projectDir', 'C:/stage', '--win', 'nsis', '--x64', '--publish', 'never',
    '--config.electronVersion=1.2.3',
    '--config.npmRebuild=false',
    '--config.electronDist=' + path.join(SIGN_ROOT, 'node_modules/electron/dist'),
    '--config.directories.output=' + path.join('C:/out', 'release-x'),
    '--config.win.signAndEditExecutable=false',
  ]);
  assert.ok(argsFor(false).includes(SIGN_FLAG));
});

test('signed build drops signAndEditExecutable so electron-builder writes the signature', () => {
  const args = argsFor(true);
  assert.ok(!args.includes(SIGN_FLAG));
  assert.ok(!args.some(arg => arg.startsWith('--config.win.signAndEditExecutable')));
  // Everything else stays identical, so the only difference is the signing switch.
  assert.deepEqual(args, argsFor(false).slice(0, -1));
  assert.equal(args.includes('--publish'), true);
  assert.equal(args[args.indexOf('--publish') + 1], 'never');
});

test('unsigned build exposes no certificate to the electron-builder child process', () => {
  const env = buildEnv({ sign: false, env: { PATH: 'C:/bin', WHALE_SIGN_PASSWORD: 'secret' }, root: SIGN_ROOT });
  assert.equal(env.CSC_LINK, undefined);
  assert.equal(env.CSC_KEY_PASSWORD, undefined);
  assert.equal(Object.hasOwn(env, 'CSC_LINK'), false);
  assert.equal(env.PATH, 'C:/bin');
});

test('unsigned build strips an inherited CSC_LINK instead of signing a build it calls Unsigned', () => {
  const env = buildEnv({ sign: false, env: { CSC_LINK: 'C:/somewhere/other.pfx', CSC_KEY_PASSWORD: 'leak' }, root: SIGN_ROOT });
  assert.equal(env.CSC_LINK, undefined);
  assert.equal(env.CSC_KEY_PASSWORD, undefined);
});

test('signed build injects CSC_LINK and CSC_KEY_PASSWORD from WHALE_SIGN_PASSWORD', () => {
  const parent = { PATH: 'C:/bin', WHALE_SIGN_PASSWORD: 'pw-from-env' };
  const env = buildEnv({ sign: true, env: parent, root: SIGN_ROOT });
  assert.equal(env.CSC_LINK, path.join(SIGN_ROOT, '.runtime-cache', 'signing', 'whalebuddy-selfsigned.pfx'));
  assert.equal(env.CSC_LINK, signingPfxPath(SIGN_ROOT));
  assert.equal(env.CSC_KEY_PASSWORD, 'pw-from-env');
  assert.equal(env.PATH, 'C:/bin');
  // buildEnv is pure: the caller's environment object is not mutated.
  assert.equal(parent.CSC_LINK, undefined);
  assert.equal(parent.CSC_KEY_PASSWORD, undefined);
});

test('signed build refuses to run without a certificate password', () => {
  assert.throws(() => buildEnv({ sign: true, env: { PATH: 'C:/bin' }, root: SIGN_ROOT }), /WHALE_SIGN_PASSWORD is required with --sign/);
  assert.throws(() => buildEnv({ sign: true, env: { WHALE_SIGN_PASSWORD: '' }, root: SIGN_ROOT }), /WHALE_SIGN_PASSWORD is required with --sign/);
});

test('the default certificate path stays inside the gitignored runtime cache', () => {
  assert.equal(signingPfxPath(ROOT), path.join(ROOT, '.runtime-cache', 'signing', 'whalebuddy-selfsigned.pfx'));
  assert.equal(signingPfxPath(ROOT).includes(path.join('node_modules')), false);
});

test('--sign and WHALE_SIGN=1 both request signing, and nothing else does', () => {
  assert.equal(signRequested({ argv: ['release-x', '--sign'], env: {} }), true);
  assert.equal(signRequested({ argv: ['release-x'], env: { WHALE_SIGN: '1' } }), true);
  assert.equal(signRequested({ argv: ['release-x'], env: { WHALE_SIGN: 'true' } }), true);
  assert.equal(signRequested({ argv: ['release-x'], env: { WHALE_SIGN: '0' } }), false);
  assert.equal(signRequested({ argv: ['release-x'], env: {} }), false);
  assert.equal(signRequested({}), false);
});

test('output JSON boundary text differs between the two modes', () => {
  const unsigned = buildSummary({ output: 'C:/out', stage: 'C:/stage', stagedFiles: 7, installers: ['a.exe'], sign: false });
  const signed = buildSummary({ output: 'C:/out', stage: 'C:/stage', stagedFiles: 7, installers: ['a.exe'], sign: true });
  assert.equal(unsigned.boundary, 'Unsigned NSIS installer built only; no install, no launch, no signing.');
  assert.equal(unsigned.boundary, BOUNDARY_UNSIGNED);
  assert.equal(signed.boundary, 'Signed NSIS installer built only; no install, no launch.');
  assert.equal(signed.boundary, BOUNDARY_SIGNED);
  assert.equal(unsigned.signed, undefined);
  assert.equal(signed.signed, true);
  // The unsigned record must serialise exactly as it did before signing existed.
  assert.equal(JSON.stringify(unsigned), JSON.stringify({ output: 'C:/out', stage: 'C:/stage', stagedFiles: 7, installers: ['a.exe'], boundary: BOUNDARY_UNSIGNED }));
  assert.equal(JSON.stringify(signed).endsWith(',"signed":true}'), true);
});

test('the CLI entry still resolves the electron-builder cli path from the repo root', () => {
  assert.equal(argsFor(true)[0], path.join(SIGN_ROOT, 'node_modules/electron-builder/out/cli/cli.js'));
  assert.equal(buildArgs({ output: 'C:/o', stage: 'C:/s', electronVersion: '1.2.3', sign: false })[0], CLI);
  assert.throws(() => buildArgs({ output: 'C:/o', electronVersion: '1.2.3' }), /buildArgs requires a non-empty stage/);
});
