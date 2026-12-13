'use strict';
// Supply-chain inventory only. This module never imports an SDK, launches a
// binary, downloads a file, or confers task/network/model authorization.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

// Reviewed versioned upstream source, NOT a locally verified browser artifact.
const PIN = Object.freeze({ sdkVersion: '1.63.0', chromiumRevision: '1243',
  chromiumVersion: '153.0.8010.12', platform: 'win32', arch: 'x64',
  sdkPackage: 'sdk/package/package.json', sdkBrowsers: 'sdk/package/browsers.json',
  sdkLicense: 'sdk/package/LICENSE', executable: 'chromium/chrome-win64/chrome.exe',
  browserURL: 'https://cdn.playwright.dev/builds/cft/153.0.8010.12/win64/chrome-win64.zip' });
const LIMITS = Object.freeze({ manifestBytes: 4 * 1024 * 1024, files: 20000,
  directories: 10000, depth: 16, fileBytes: 512 * 1024 * 1024, totalBytes: 2 * 1024 ** 3 });
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const plain = value => value && Object.getPrototypeOf(value) === Object.prototype;
function keys(value, names) {
  return plain(value) && Object.keys(value).sort().join('|') === [...names].sort().join('|');
}
function safeRelative(value) {
  // R3e2: the verified official win64 archive contains this eight-byte marker.
  // Allow this ONE exact path, not arbitrary spaces or renamed executable paths.
  if (value === 'chromium/chrome-win64/First Run') return true;
  return typeof value === 'string' && value.length <= 240 && value.split('/').every(part =>
    /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part) && !/[. ]$/.test(part)
    && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}
function validateManifest(value) {
  if (!keys(value, ['schema', 'sdkVersion', 'chromiumRevision', 'chromiumVersion',
    'platform', 'arch', 'files', 'licenseFiles']) || value.schema !== 1) return false;
  for (const name of ['sdkVersion', 'chromiumRevision', 'chromiumVersion', 'platform', 'arch']) {
    if (value[name] !== PIN[name]) return false;
  }
  if (!Array.isArray(value.files) || !value.files.length || value.files.length > LIMITS.files) return false;
  const names = new Set(); let total = 0;
  for (const row of value.files) {
    if (!keys(row, ['path', 'size', 'sha256']) || !safeRelative(row.path) || !hex(row.sha256)
      || !Number.isSafeInteger(row.size) || row.size < 1 || row.size > LIMITS.fileBytes
      || names.has(row.path.toLowerCase())) return false;
    if (!row.path.startsWith('sdk/package/') && !row.path.startsWith('chromium/chrome-win64/')) return false;
    names.add(row.path.toLowerCase()); total += row.size;
    if (total > LIMITS.totalBytes) return false;
  }
  const exactNames = new Set(value.files.map(row => row.path));
  for (const required of [PIN.sdkPackage, PIN.sdkBrowsers, PIN.sdkLicense, PIN.executable]) {
    if (!exactNames.has(required)) return false;
  }
  // Browser notices must be chosen after inspecting the real archive. Never
  // pretend the SDK's Apache license licenses every Chromium component.
  const licenses = value.licenseFiles;
  return Array.isArray(licenses) && licenses.length >= 2 && licenses.length <= 32
    && new Set(licenses).size === licenses.length && licenses.includes(PIN.sdkLicense)
    && licenses.some(name => typeof name === 'string' && name.startsWith('chromium/chrome-win64/'))
    && licenses.every(name => safeRelative(name) && exactNames.has(name));
}
function failure(reason) { throw Object.assign(Error(reason), { code: reason }); }
function identity(stat) { return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('|'); }
async function regular(file, directory = false) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile())) failure('runtime_non_regular');
  // Also reject junctions/reparse aliases and symlinked ancestors. Do not follow
  // a user's browser-cache/profile location as an implicit runtime fallback.
  if (path.resolve(await fs.realpath(file)).toLowerCase() !== path.resolve(file).toLowerCase()) {
    failure('runtime_path_alias');
  }
  return stat;
}
async function inventory(root) {
  const files = new Map(); const names = new Set(); let directories = 0, total = 0;
  async function visit(relative, depth) {
    if (depth > LIMITS.depth || ++directories > LIMITS.directories) failure('runtime_inventory_limit');
    const directory = path.join(root, relative);
    const before = identity(await regular(directory, true));
    // Stream directory entries: readdir() would allocate an unbounded list
    // before our file/directory limits could reject a hostile artifact tree.
    for await (const row of await fs.opendir(directory)) {
      const name = relative ? `${relative}/${row.name}` : row.name;
      if (!safeRelative(name) || names.has(name.toLowerCase())) failure('runtime_unsafe_path');
      names.add(name.toLowerCase());
      const file = path.join(root, ...name.split('/'));
      if (row.isDirectory()) await visit(name, depth + 1);
      else {
        const stat = await regular(file);
        if (stat.size < 1 || stat.size > LIMITS.fileBytes || files.size >= LIMITS.files
          || (total += stat.size) > LIMITS.totalBytes) failure('runtime_inventory_limit');
        files.set(name, identity(stat));
      }
    }
    if (identity(await regular(directory, true)) !== before) failure('runtime_changed');
  }
  await visit('', 0);
  return files;
}
async function readChecked(file, expected, retain = false) {
  const before = identity(await regular(file));
  const handle = await fs.open(file, 'r');
  try {
    if (identity(await handle.stat()) !== before) failure('runtime_changed');
    const hash = crypto.createHash('sha256'); const chunks = []; let size = 0;
    const buffer = Buffer.alloc(64 * 1024);
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > expected.size) failure('runtime_hash_mismatch');
      hash.update(buffer.subarray(0, bytesRead));
      if (retain) chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
    }
    if (identity(await handle.stat()) !== before || identity(await regular(file)) !== before) failure('runtime_changed');
    if (size !== expected.size || hash.digest('hex') !== expected.sha256) failure('runtime_hash_mismatch');
    return retain ? Buffer.concat(chunks) : null;
  } finally { await handle.close(); }
}
async function readManifest(file) {
  const before = identity(await regular(file));
  const handle = await fs.open(file, 'r');
  try {
    if (identity(await handle.stat()) !== before || (await handle.stat()).size > LIMITS.manifestBytes) {
      failure('runtime_manifest_limit');
    }
    const buffer = Buffer.alloc(LIMITS.manifestBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > LIMITS.manifestBytes) failure('runtime_manifest_limit');
    if (identity(await handle.stat()) !== before || identity(await regular(file)) !== before) failure('runtime_changed');
    return buffer.subarray(0, size);
  } finally { await handle.close(); }
}
async function inspectBrowserRuntime({ root, manifestPath, reviewedManifestSha256,
  platform = process.platform, arch = process.arch } = {}) {
  const result = reason => Object.freeze({ status: 'rejected', reason, available: false });
  // Approval digest must come from an independently reviewed baseline. Computing
  // it from the same untrusted folder is merely inventory, not supplier trust.
  if (!hex(reviewedManifestSha256)) return result('runtime_unapproved');
  if (platform !== PIN.platform || arch !== PIN.arch) return result('runtime_platform_mismatch');
  if (typeof root !== 'string' || !root || typeof manifestPath !== 'string' || !manifestPath) return result('runtime_missing');
  try {
    root = path.resolve(root); manifestPath = path.resolve(manifestPath);
    const relative = path.relative(root, manifestPath);
    if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
      return result('runtime_manifest_in_artifact');
    }
    const bytes = await readManifest(manifestPath);
    if (sha256(bytes) !== reviewedManifestSha256) return result('runtime_manifest_unreviewed');
    let manifest;
    try { manifest = JSON.parse(bytes.toString('utf8')); } catch { return result('runtime_manifest_invalid'); }
    if (!validateManifest(manifest)) return result('runtime_manifest_invalid');
    const actual = await inventory(root);
    if (actual.size !== manifest.files.length || manifest.files.some(row => !actual.has(row.path))) {
      return result('runtime_inventory_mismatch');
    }
    let metadata, browsers;
    for (const row of manifest.files) {
      const retain = row.path === PIN.sdkPackage || row.path === PIN.sdkBrowsers;
      if (retain && row.size > 1024 * 1024) return result('runtime_metadata_limit');
      const content = await readChecked(path.join(root, ...row.path.split('/')), row, retain);
      if (row.path === PIN.sdkPackage) metadata = JSON.parse(content.toString('utf8'));
      if (row.path === PIN.sdkBrowsers) browsers = JSON.parse(content.toString('utf8'));
    }
    const chromium = browsers?.browsers?.filter(row => row?.name === 'chromium');
    if (metadata?.name !== 'playwright-core' || metadata?.version !== PIN.sdkVersion
      || !Array.isArray(chromium) || chromium.length !== 1
      || chromium[0].revision !== PIN.chromiumRevision || chromium[0].browserVersion !== PIN.chromiumVersion) {
      return result('runtime_metadata_mismatch');
    }
    const after = await inventory(root);
    if (after.size !== actual.size || [...actual].some(([name, id]) => after.get(name) !== id)) failure('runtime_changed');
    return Object.freeze({ status: 'inventory_verified', reason: 'runtime_unconfigured', available: false,
      manifestSha256: reviewedManifestSha256, files: actual.size,
      bytes: manifest.files.reduce((sum, row) => sum + row.size, 0),
      boundary: 'Read-only reviewed inventory; not executable authenticity, license approval, launch authorization or real-browser acceptance.' });
  } catch (error) {
    const known = new Set(['runtime_non_regular', 'runtime_path_alias', 'runtime_inventory_limit',
      'runtime_unsafe_path', 'runtime_changed', 'runtime_hash_mismatch', 'runtime_manifest_limit']);
    return result(known.has(error.code) ? error.code : error.code === 'ENOENT' ? 'runtime_missing' : 'runtime_inspection_failed');
  }
}
module.exports = { PIN, LIMITS, safeRelative, validateManifest, inspectBrowserRuntime };
