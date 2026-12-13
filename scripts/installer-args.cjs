'use strict';
// Pure argument/environment assembly for build-clean-installer.cjs. Split out so the
// signed/unsigned split is testable without spawning electron-builder (which downloads
// the winCodeSign toolchain and takes about a minute). No I/O here.
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const PFX_RELATIVE = path.join('.runtime-cache', 'signing', 'whalebuddy-selfsigned.pfx');
const BOUNDARY_UNSIGNED = 'Unsigned NSIS installer built only; no install, no launch, no signing.';
const BOUNDARY_SIGNED = 'Signed NSIS installer built only; no install, no launch.';

function signingPfxPath(root = ROOT) { return path.join(root, PFX_RELATIVE); }

// --sign wins; WHALE_SIGN=1 is the environment equivalent.
function signRequested({ argv = [], env = process.env } = {}) {
  if (argv.includes('--sign')) return true;
  const flag = String((env && env.WHALE_SIGN) || '').trim().toLowerCase();
  return flag === '1' || flag === 'true';
}

function buildArgs({ output, stage, electronVersion, root = ROOT, sign = false } = {}) {
  for (const [name, value] of Object.entries({ output, stage, electronVersion, root })) {
    if (typeof value !== 'string' || value === '') throw new TypeError('buildArgs requires a non-empty ' + name);
  }
  const args = [path.join(root, 'node_modules/electron-builder/out/cli/cli.js'),
    '--projectDir', stage, '--win', 'nsis', '--x64', '--publish', 'never',
    '--config.electronVersion=' + electronVersion,
    '--config.npmRebuild=false', '--config.electronDist=' + path.join(root, 'node_modules/electron/dist'),
    '--config.directories.output=' + output];
  // Signed mode leaves signAndEditExecutable at its default (true) so electron-builder
  // actually writes the signature; unsigned mode keeps the historical opt-out.
  if (!sign) args.push('--config.win.signAndEditExecutable=false');
  return args;
}

// Electron-builder reads the certificate from CSC_LINK/CSC_KEY_PASSWORD. Unsigned mode
// strips them so an inherited value cannot silently sign a build labelled Unsigned.
function buildEnv({ sign = false, env = process.env, root = ROOT } = {}) {
  const next = { ...(env || {}) };
  if (!sign) {
    delete next.CSC_LINK;
    delete next.CSC_KEY_PASSWORD;
    return next;
  }
  const password = next.WHALE_SIGN_PASSWORD;
  if (!password) throw new Error('WHALE_SIGN_PASSWORD is required with --sign; run scripts/make-signing-cert.ps1 first');
  next.CSC_LINK = signingPfxPath(root);
  next.CSC_KEY_PASSWORD = password;
  return next;
}

// Key order matches the historical unsigned record, so that output is unchanged.
function buildSummary({ output, stage, stagedFiles, installers, sign = false } = {}) {
  const summary = { output, stage, stagedFiles, installers, boundary: sign ? BOUNDARY_SIGNED : BOUNDARY_UNSIGNED };
  if (sign) summary.signed = true;
  return summary;
}

module.exports = {
  ROOT, PFX_RELATIVE, BOUNDARY_UNSIGNED, BOUNDARY_SIGNED,
  signingPfxPath, signRequested, buildArgs, buildEnv, buildSummary,
};
