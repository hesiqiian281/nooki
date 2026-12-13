'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const PROFILE = Object.freeze({ id: 'whale-workbench', relativePath: 'dsh-native/home/profiles/whale-workbench' });
const MODELS = Object.freeze(['fixture-fast', 'fixture-careful']);
const DEEPSEEK_MODELS = Object.freeze(['deepseek-flash', 'deepseek-v4-pro']);
const DEEPSEEK = 'deepseek-official';
const ENDPOINT = 'https://api.deepseek.com/anthropic';
const STOCK = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app'];
const CREDENTIAL = '.credentials.yaml';
const YAML_ENTRY = 'C:\\Users\\98043\\AppData\\Roaming\\npm\\node_modules\\@deepseek-ai\\dsh\\node_modules\\yaml\\dist\\index.js';
const YAML_PIN = '2d58984e0ae80de4acbd8f009fab332f5ce77d9e1a5f138a3058a0ada6567fb9';
const SCOPE = Object.freeze({
  schema: 1, purpose: 'desktop-chat', profile: PROFILE, provider: 'whale-offline', models: MODELS,
  network: 'disabled', credentialAccess: false, plugins: Object.freeze([]), tools: Object.freeze([]),
});
const SELECTION = 'dsh-daily-selection.json', GRANT = 'dsh-daily-grant.json', LIMIT = 4096;
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const invalid = () => { throw Error('daily_dsh_policy_invalid'); };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const isRecord = x => x && typeof x === 'object' && !Array.isArray(x);
const keysIn = (x, keys) => isRecord(x) && Object.keys(x).every(key => keys.includes(key));
const owns = (x, key) => Object.hasOwn(x, key);

function exact(location, directory = false, missing = false, limit = LIMIT) {
  let value;
  try { value = fs.lstatSync(location); }
  catch (error) { if (missing && error?.code === 'ENOENT') return null; throw error; }
  if ((directory ? !value.isDirectory() : !value.isFile() || value.nlink !== 1 || value.size > limit) ||
      value.isSymbolicLink() || !samePath(fs.realpathSync.native(location), location)) invalid();
  return value;
}

function readBounded(file, limit = LIMIT, missing = false) {
  const before = exact(file, false, missing, limit);
  if (!before) return null;
  const descriptor = fs.openSync(file, 'r');
  try {
    const same = other => before.ino === other.ino && before.dev === other.dev && before.size === other.size &&
      before.mtimeMs === other.mtimeMs && other.nlink === 1 && other.isFile();
    if (!same(fs.fstatSync(descriptor))) invalid();
    const bytes = Buffer.alloc(before.size + 1);
    if (fs.readSync(descriptor, bytes, 0, bytes.length, 0) !== before.size ||
        !same(fs.fstatSync(descriptor)) || !same(exact(file, false, false, limit))) invalid();
    return bytes.subarray(0, before.size);
  } finally { fs.closeSync(descriptor); }
}

const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
function read(file) {
  const bytes = readBounded(file, LIMIT, true);
  return bytes ? JSON.parse(decode(bytes)) : null;
}

function profileLocation(location) {
  if (typeof location !== 'string' || !path.isAbsolute(location) || location.length > 420 ||
      /[\x00-\x1f\x7f]/.test(location) || /^[/\\]{2}/.test(location)) invalid();
  const canonical = path.resolve(location), root = path.parse(canonical).root;
  if ((!samePath(canonical, location) || !canonical.startsWith(root) || canonical === root) ||
      (process.platform === 'win32' && !/^[a-z]:\\$/i.test(root))) invalid();
  const segments = canonical.slice(root.length).split(path.sep);
  if (segments.some(name => !name || /[:. ]$/.test(name) || /[:*?"<>|]/.test(name) ||
      /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name))) invalid();
  const profiles = path.dirname(canonical), name = path.basename(canonical);
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name) || !samePath(path.basename(profiles), 'profiles')) invalid();
  return { profileDir: canonical, name, profiles, home: path.dirname(profiles) };
}

function officialSelection(location, model) {
  if (!DEEPSEEK_MODELS.includes(model)) throw Error('dsh_official_model_unavailable');
  const { profileDir, name } = profileLocation(location);
  return { mode: 'official', provider: DEEPSEEK, model, profileId: name, profilePath: profileDir };
}

let yamlParser;
function parsePatch(text) {
  if (!yamlParser) {
    if (hash(readBounded(YAML_ENTRY, 65536)) !== YAML_PIN) invalid();
    yamlParser = require(YAML_ENTRY).parseDocument;
    if (typeof yamlParser !== 'function') invalid();
  }
  const document = yamlParser(text, { schema: 'core', uniqueKeys: true, prettyErrors: false });
  if (document.errors.length || document.warnings.length) invalid();
  const rows = document.toJS({ maxAliasCount: 0 }) ?? [];
  if (!Array.isArray(rows) || rows.length > 3 || new Set(rows.map(row => row?.id)).size !== rows.length) invalid();
  for (const row of rows) {
    if (['session-log-deepseek', 'session-telemetry-otel'].includes(row?.id)) {
      if (!keysIn(row, ['id', 'disabled']) || row.disabled !== true) invalid();
      continue;
    }
    if (row?.id !== 'llm-deepseek' || !keysIn(row, ['id', 'config']) ||
        !keysIn(row.config, ['baseURL', 'apiKeyEnv', 'thinking', 'reasoningEffort', 'maxTokens'])) invalid();
    const config = row.config;
    if (owns(config, 'baseURL') && ![ENDPOINT, ENDPOINT + '/'].includes(config.baseURL) ||
        owns(config, 'apiKeyEnv') && (typeof config.apiKeyEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(config.apiKeyEnv)) ||
        owns(config, 'thinking') && !['enabled', 'disabled'].includes(config.thinking) ||
        owns(config, 'reasoningEffort') && !['off', 'low', 'high', 'max'].includes(config.reasoningEffort) ||
        config.thinking === 'disabled' && owns(config, 'reasoningEffort') && config.reasoningEffort !== 'off' ||
        owns(config, 'maxTokens') && (!Number.isSafeInteger(config.maxTokens) || config.maxTokens < 1 || config.maxTokens > 256000)) invalid();
  }
}

function referenceScope(selection, metadata, credentialFile) {
  return {
    schema: 2, purpose: 'desktop-chat', profile: { id: selection.profileId, directory: selection.profilePath },
    provider: DEEPSEEK, models: [...DEEPSEEK_MODELS], network: 'provider', endpoint: ENDPOINT,
    credentialAccess: { file: credentialFile, action: 'read-only-entire-document-on-send' },
    sends: ['submitted-text', 'current-dsh-session-context', 'model-options', 'dsh-client-and-session-identifiers'],
    plugins: [], tools: [], metadata,
  };
}

function createPolicy(data) {
  if (typeof data !== 'string' || !path.isAbsolute(data) || data !== path.resolve(data)) invalid();
  exact(data, true);
  const selectionPath = path.join(data, SELECTION), grantPath = path.join(data, GRANT);

  function write(file, value) {
    exact(data, true);
    exact(file, false, true);
    // Keep failures visible. Never truncate the last readable selection and
    // never replace a discovered link; incomplete files are not consulted.
    const pending = path.join(data, 'daily-policy-' + randomUUID() + '.pending');
    fs.writeFileSync(pending, JSON.stringify(value) + '\n', { flag: 'wx', flush: true });
    exact(file, false, true);
    fs.renameSync(pending, file);
  }
  function makeSelection(model) {
    if (!MODELS.includes(model)) invalid();
    return { mode: 'local', provider: SCOPE.provider, model, profileId: PROFILE.id, profilePath: PROFILE.relativePath };
  }
  function verifiedSelection(selection) {
    assert.deepEqual(selection, selection?.mode === 'official' ?
      officialSelection(selection.profilePath, selection.model) : makeSelection(selection?.model));
    return selection;
  }
  function atOfficial(selection) {
    let info, identity;
    try {
      info = profileLocation(selection.profilePath);
      const relative = path.relative(data, info.home);
      const insideOwnedData = !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
      const exactSyntheticHome = path.basename(data) === 'synthetic-data' && samePath(info.home, path.join(data, 'reference-home'));
      if (insideOwnedData && !exactSyntheticHome) invalid();
      identity = [info.home, info.profiles, info.profileDir].map(directory => {
        const stat = exact(directory, true);
        return [String(stat.dev), String(stat.ino)];
      });
    } catch { throw Error('dsh_official_profile_path'); }
    const manifestFile = path.join(info.profileDir, 'package.json'), patchFile = path.join(info.profileDir, 'cordis.patch.yml');
    let manifestBytes, patchBytes;
    try {
      manifestBytes = readBounded(manifestFile, 32768);
      const value = JSON.parse(decode(manifestBytes));
      if (!keysIn(value, ['name', 'private', 'version', 'description', 'dependencies', 'dsh']) ||
          value.name !== 'dsh-profile-' + info.name || value.private !== true ||
          !keysIn(value.dependencies, []) || !keysIn(value.dsh, ['profile']) || !keysIn(value.dsh.profile, ['bundles'])) invalid();
      assert.deepEqual(value.dsh.profile.bundles, STOCK);
    } catch { throw Error('dsh_official_profile_manifest'); }
    try {
      patchBytes = readBounded(patchFile, 32768, true);
      if (patchBytes) parsePatch(decode(patchBytes));
    } catch { throw Error('dsh_official_profile_patch'); }
    // Deliberately derive this path without any access, including even stat.
    // Only an admitted worker may examine the credential file during Send.
    const credentialFile = path.join(info.home, CREDENTIAL), metadata = {
      manifestSha256: hash(manifestBytes), patchSha256: patchBytes ? hash(patchBytes) : null,
      directoryIdentity: hash(JSON.stringify(identity)),
    };
    return { scope: referenceScope(selection, metadata, credentialFile), endpoint: ENDPOINT, credentialFile, manifestFile,
      patchFile: patchBytes ? patchFile : null, profileDir: info.profileDir };
  }
  function readSelection() {
    try {
      const actual = read(selectionPath);
      const { schema, ...selection } = actual ?? {};
      if (schema !== 1) return null;
      return verifiedSelection(selection);
    } catch { return null; }
  }
  function saveSelection(model) {
    const current = readSelection();
    const selection = current?.mode === 'official' ? officialSelection(current.profilePath, model) : makeSelection(model);
    write(selectionPath, { schema: 1, ...selection });
    return selection;
  }
  function selectLocal(model) {
    const selection = makeSelection(model);
    write(selectionPath, { schema: 1, ...selection });
    return selection;
  }
  function selectOfficial(location, model = DEEPSEEK_MODELS[0]) {
    let selection;
    try { selection = officialSelection(location, model); }
    catch (error) { if (error.message === 'dsh_official_model_unavailable') throw error; throw Error('dsh_official_profile_path'); }
    atOfficial(selection);
    write(selectionPath, { schema: 1, ...selection });
    return selection;
  }
  function resolveScope(selection = readSelection()) {
    if (!selection) throw Error('dsh_profile_not_selected');
    verifiedSelection(selection);
    return selection.mode === 'official' ? atOfficial(selection) : { scope: SCOPE };
  }
  function rememberedScope(selection, record) {
    if (selection.mode !== 'official') return SCOPE;
    // Status must not resolve the source profile. Only show the saved grant
    // belonging to this choice; Send resolves and compares the current scope.
    const { home } = profileLocation(selection.profilePath);
    const m = record?.metadata;
    const valid = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    if (!keysIn(m, ['manifestSha256', 'patchSha256', 'directoryIdentity']) || !valid(m.manifestSha256) ||
        (m.patchSha256 !== null && !valid(m.patchSha256)) || !valid(m.directoryIdentity)) invalid();
    return referenceScope(selection, m, path.join(home, CREDENTIAL));
  }
  function hasGrant(resolved) {
    const selection = readSelection();
    if (!selection) return false;
    try {
      const record = read(grantPath);
      assert.deepEqual(record, rememberedScope(selection, record));
      if (resolved) assert.deepEqual(record, resolved.scope);
      return true;
    }
    catch { return false; }
  }
  function grant(resolved) {
    const selection = readSelection();
    if (!selection) invalid();
    // This function is only reachable from the trusted main-process consent
    // path; the renderer does not supply or persist any authority.
    if (selection.mode === 'official') {
      if (!resolved) invalid();
      assert.deepEqual(resolveScope(selection), resolved);
      write(grantPath, resolved.scope);
    } else {
      if (resolved) assert.deepEqual(resolved.scope, SCOPE);
      write(grantPath, SCOPE);
    }
    return true;
  }
  return Object.freeze({ readSelection, saveSelection, selectLocal, selectOfficial, resolveScope, hasGrant, grant });
}

function keyFor(selection) {
  if (!selection || typeof selection.profilePath !== 'string') return null;
  return selection.mode === 'official' ?
    hash(JSON.stringify(['daily-dsh-official-v1', process.platform === 'win32' ? selection.profilePath.toLowerCase() : selection.profilePath])) :
    hash(JSON.stringify(SCOPE));
}

module.exports = { createPolicy, PROFILE, MODELS, DEEPSEEK_MODELS, SCOPE, ENDPOINT, keyFor };
