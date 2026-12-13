'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const PROFILE = 'whale-workbench';
const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app'];
const STARTER_FILES = Object.freeze({
  'package.json': JSON.stringify({
    name: 'dsh-profile-' + PROFILE, private: true, dependencies: {}, dsh: { profile: { bundles: BUNDLES } },
  }, null, 2) + '\n',
  'cordis.patch.yml': '# DSH user patches for this isolated profile.\n' +
    '# These entries turn off the two built-in session upload paths.\n' +
    '- id: session-log-deepseek\n  disabled: true\n- id: session-telemetry-otel\n  disabled: true\n',
  'pnpm-workspace.yaml': 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n',
});
const ROUTE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/;
const POSSIBLE_SECRET = /^(?:sk-|sk_|ghp_|gho_|github_pat_|xox[baprs]-|AIza|eyJ[A-Za-z0-9_-]+\.)/i;
const PATH_BLOCKED = Symbol('unsafe_dsh_profile_path');

function fsInfo(location) {
  try { return fs.lstatSync(location); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}
function checkedPath(location, isExpectedKind, info = fsInfo(location)) {
  if (!info) return false;
  if (info.isSymbolicLink() || !isExpectedKind(info) ||
      !samePath(fs.realpathSync.native(location), location)) throw PATH_BLOCKED;
  return true;
}
function directory(location) {
  return checkedPath(location, stat => stat.isDirectory());
}
function makeDirectory(location) {
  if (!directory(location)) fs.mkdirSync(location);
  if (!directory(location)) throw PATH_BLOCKED;
}
function fail(error) {
  return { ok: false, code: error === PATH_BLOCKED ? 'unsafe_dsh_profile_path' : 'dsh_profile_io_error' };
}

function createNativeDshProfile(root, profileName = PROFILE) {
  if (![PROFILE, 'whale-personal'].includes(profileName)) throw new TypeError('Unsupported DSH profile');
  if (typeof root !== 'string' || !path.isAbsolute(root) || path.resolve(root) !== root || !directory(root)) {
    throw new TypeError('DSH integration requires an owned candidate root');
  }

  const boundary = path.join(root, 'dsh-native');
  const home = path.join(boundary, 'home');
  const workspace = path.join(boundary, 'workspace');
  const profiles = path.join(home, 'profiles');
  const profileDir = path.join(profiles, profileName);
  const profilePatch = path.join(profileDir, 'cordis.patch.yml');
  const routes = path.join(boundary, 'model-routes');
  const metadata = Object.freeze({ home, workspace, profile: profileName, profileDir, profilePatch, launchEnabled: false });

  function status() {
    try {
      if (![root, boundary, home, profiles, profileDir].every(directory)) {
        return { ok: true, state: 'unprepared', ...metadata };
      }
      const filesReady = Object.keys(STARTER_FILES).map(name =>
        checkedPath(path.join(profileDir, name), stat => stat.isFile())).every(Boolean);
      const workspaceReady = directory(workspace);
      return { ok: true, state: filesReady && workspaceReady ? 'ready' : 'incomplete', ...metadata };
    } catch (error) { return fail(error); }
  }

  function prepare() {
    try {
      if (!directory(root)) throw PATH_BLOCKED;
      const current = status();
      if (!current.ok || current.state !== 'unprepared') return current;
      for (const location of [boundary, home, profiles, workspace]) makeDirectory(location);
      // Never fill in or rewrite a profile already visible at this location.
      if (directory(profileDir)) return status();
      fs.mkdirSync(profileDir);
      if (!directory(profileDir)) throw PATH_BLOCKED;
      for (const [name, text] of Object.entries(STARTER_FILES)) {
        const contents = name === 'package.json' ? text.replace('dsh-profile-' + PROFILE, 'dsh-profile-' + profileName) : text;
        fs.writeFileSync(path.join(profileDir, name), contents, { encoding: 'utf8', flag: 'wx' });
      }
      return status();
    } catch (error) { return fail(error); }
  }

  function saveModelRoute(provider, model) {
    if (typeof provider !== 'string' || typeof model !== 'string' || !ROUTE.test(provider) || !MODEL.test(model) ||
        provider.trim() !== provider || model.trim() !== model || model.includes('//') ||
        POSSIBLE_SECRET.test(provider) || POSSIBLE_SECRET.test(model)) {
      return { ok: false, code: 'invalid_dsh_model_route' };
    }
    const current = status();
    if (!current.ok) return current;
    if (current.state !== 'ready') return { ok: false, code: 'dsh_profile_not_prepared' };
    try {
      makeDirectory(routes);
      const overlayPath = path.join(routes, 'model-route-' + randomUUID() + '.yml');
      // JSON is a YAML subset; using JSON serialization prevents text from creating new patch entries.
      const patch = [{ id: 'acp', config: { provider, model } }];
      fs.writeFileSync(overlayPath, JSON.stringify(patch, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
      return { ok: true, provider, model, overlayPath, launchEnabled: false };
    } catch (error) { return fail(error); }
  }

  return Object.freeze({ status, prepare, saveModelRoute });
}

module.exports = { createNativeDshProfile, checkedPath, directory, fsInfo };

