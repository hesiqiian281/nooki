'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { PIN, LIMITS, safeRelative, validateManifest, inspectBrowserRuntime } = require('./computer-web-runtime');
const { auditBrowserRuntimeBoundary } = require('../scripts/audit-b7-package.cjs');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'web-runtime-inventory-'));
  t.after(async () => {
    assert(path.dirname(directory) === path.resolve(os.tmpdir()) && path.basename(directory).startsWith('web-runtime-inventory-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const root = path.join(directory, 'artifact'); const manifestPath = path.join(directory, 'reviewed.json');
  const contents = {
    [PIN.sdkPackage]: JSON.stringify({ name: 'playwright-core', version: PIN.sdkVersion }),
    [PIN.sdkBrowsers]: JSON.stringify({ browsers: [{ name: 'chromium', revision: PIN.chromiumRevision, browserVersion: PIN.chromiumVersion }] }),
    [PIN.sdkLicense]: 'Synthetic SDK license fixture, not a real license acceptance.',
    [PIN.executable]: 'Synthetic bytes, not a Windows executable.',
    'sdk/package/index.js': 'throw Error("DO NOT EXECUTE THIS FIXTURE");',
    'chromium/chrome-win64/NOTICE.fixture': 'Synthetic browser license fixture.'
  };
  for (const [name, bytes] of Object.entries(contents)) {
    const file = path.join(root, ...name.split('/')); await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes);
  }
  const manifest = { schema: 1, sdkVersion: PIN.sdkVersion, chromiumRevision: PIN.chromiumRevision,
    chromiumVersion: PIN.chromiumVersion, platform: PIN.platform, arch: PIN.arch,
    files: Object.entries(contents).map(([name, value]) => ({ path: name, size: Buffer.byteLength(value), sha256: digest(value) })),
    licenseFiles: [PIN.sdkLicense, 'chromium/chrome-win64/NOTICE.fixture'] };
  const state = { directory, root, manifestPath, manifest, platform: 'win32', arch: 'x64' };
  state.publish = async () => { const bytes = JSON.stringify(manifest); await fs.writeFile(manifestPath, bytes); state.reviewedManifestSha256 = digest(bytes); };
  await state.publish(); return state;
}

test('R3e1 fixed metadata is a win-x64 headed browser proposal, not local runtime readiness', () => {
  assert.equal(PIN.sdkVersion, '1.63.0'); assert.equal(PIN.chromiumRevision, '1243');
  assert.match(PIN.browserURL, /^https:\/\/cdn\.playwright\.dev\/builds\/cft\/153\.0\.8010\.12\/win64\/chrome-win64.zip$/);
  assert(Object.isFrozen(PIN)); assert(Object.isFrozen(LIMITS));
});
test('R3e1 safe paths reject traversal, ADS, devices, Unicode, aliases and directory escapes', () => {
  for (const value of ['', '../x', '/x', 'a//b', 'C:/a', 'a\\b', 'a/x:stream', 'a/nul.txt', 'a/COM1',
    'a/x.', 'a/x ', 'a/中文', 'a/.hidden', 'a/../../x', null]) assert.equal(safeRelative(value), false, String(value));
  assert(safeRelative('sdk/package/lib/server/registry/index.js'));
});
test('R3e1 absent approval or platform never inspects, imports or launches a runtime', async () => {
  assert.equal((await inspectBrowserRuntime()).reason, 'runtime_unapproved');
  assert.equal((await inspectBrowserRuntime({ reviewedManifestSha256: 'a'.repeat(64), platform: 'linux' })).reason, 'runtime_platform_mismatch');
  assert.equal((await inspectBrowserRuntime({ reviewedManifestSha256: 'a'.repeat(64), platform: 'win32', arch: 'arm64' })).reason, 'runtime_platform_mismatch');
});
test('R3e1 valid synthetic inventory stays unavailable and never executes SDK or EXE', async t => {
  const state = await fixture(t); const report = await inspectBrowserRuntime(state);
  assert.equal(report.status, 'inventory_verified'); assert.equal(report.available, false);
  assert.equal(report.reason, 'runtime_unconfigured'); assert.equal(report.files, 6);
  assert.equal(report.manifestSha256, state.reviewedManifestSha256);
  assert.equal(Object.hasOwn(report, 'root'), false); assert.equal(Object.hasOwn(report, 'executable'), false);
  assert(Object.isFrozen(report));
});
for (const [name, mutate] of [
  ['wrong SDK', value => { value.sdkVersion = '1.62.0'; }],
  ['wrong browser revision', value => { value.chromiumRevision = '1242'; }],
  ['wrong browser version', value => { value.chromiumVersion = '1'; }],
  ['extra manifest property', value => { value.launchArgs = []; }],
  ['SDK-only license', value => { value.licenseFiles = [PIN.sdkLicense]; }],
  ['missing notice', value => { value.licenseFiles[1] = 'chromium/chrome-win64/MISSING'; }],
  ['case-colliding paths', value => { value.files.push({ ...value.files[0], path: value.files[0].path.toUpperCase() }); }],
  ['unlisted executable', value => { value.files = value.files.filter(row => row.path !== PIN.executable); }],
  ['extra file property', value => { value.files[0].approved = true; }],
  ['oversized file', value => { value.files[0].size = LIMITS.fileBytes + 1; }],
  ['unsafe path', value => { value.files[0].path = 'sdk/package/../a.js'; }],
  ['arbitrary distribution root', value => { value.files.push({ path: 'profile/cookies', size: 1, sha256: 'a'.repeat(64) }); }]
]) test(`R3e1 manifest rejects ${name}`, async t => {
  const state = await fixture(t); mutate(state.manifest); assert.equal(validateManifest(state.manifest), false);
  await state.publish(); assert.equal((await inspectBrowserRuntime(state)).reason, 'runtime_manifest_invalid');
});
test('R3e1 reviewed manifest bytes cannot be substituted or placed inside artifact tree', async t => {
  const state = await fixture(t); await fs.appendFile(state.manifestPath, ' ');
  assert.equal((await inspectBrowserRuntime(state)).reason, 'runtime_manifest_unreviewed');
  assert.equal((await inspectBrowserRuntime({ ...state, manifestPath: path.join(state.root, 'manifest.json') })).reason, 'runtime_manifest_in_artifact');
});
test('R3e1 missing file and unexpected DLL/SDK files fail exact inventory', async t => {
  const state = await fixture(t); const extra = path.join(state.root, 'chromium/chrome-win64/unexpected.dll');
  await fs.writeFile(extra, 'extra'); assert.equal((await inspectBrowserRuntime(state)).reason, 'runtime_inventory_mismatch');
  await fs.unlink(extra); await fs.unlink(path.join(state.root, PIN.executable));
  assert.equal((await inspectBrowserRuntime(state)).reason, 'runtime_inventory_mismatch');
});
test('R3e1 same-size executable tampering is rejected by SHA256', async t => {
  const state = await fixture(t); const row = state.manifest.files.find(value => value.path === PIN.executable);
  await fs.writeFile(path.join(state.root, PIN.executable), Buffer.alloc(row.size, 120));
  assert.equal((await inspectBrowserRuntime(state)).reason, 'runtime_hash_mismatch');
});
test('R3e1 even reviewed hashes must match SDK and browsers.json semantic pins', async t => {
  const state = await fixture(t); const value = JSON.stringify({ name: 'playwright-core', version: '1.62.0' });
  await fs.writeFile(path.join(state.root, PIN.sdkPackage), value);
  Object.assign(state.manifest.files.find(row => row.path === PIN.sdkPackage), { size: Buffer.byteLength(value), sha256: digest(value) });
  await state.publish(); assert.equal((await inspectBrowserRuntime(state)).reason, 'runtime_metadata_mismatch');
});
test('R3e1 duplicate or changed Chromium descriptors cannot become a verified runtime', async t => {
  const state = await fixture(t);
  const value = JSON.stringify({ browsers: [{ name: 'chromium', revision: '1242', browserVersion: PIN.chromiumVersion }] });
  await fs.writeFile(path.join(state.root, PIN.sdkBrowsers), value);
  Object.assign(state.manifest.files.find(row => row.path === PIN.sdkBrowsers), { size: Buffer.byteLength(value), sha256: digest(value) });
  await state.publish(); assert.equal((await inspectBrowserRuntime(state)).reason, 'runtime_metadata_mismatch');
});
test('R3e1 actual file changed during hashing stops instead of yielding an executable grant', async t => {
  const state = await fixture(t); const originalOpen = fs.open;
  const target = path.join(state.root, PIN.executable); let changed = false;
  fs.open = async function(file, ...args) {
    const handle = await originalOpen.call(this, file, ...args);
    if (file === target) {
      const originalRead = handle.read.bind(handle);
      handle.read = async (...readArgs) => {
        const result = await originalRead(...readArgs);
        if (!changed) { changed = true; await fs.appendFile(target, 'changed'); }
        return result;
      };
    }
    return handle;
  };
  try {
    const report = await inspectBrowserRuntime(state);
    assert(changed); assert.equal(report.status, 'rejected'); assert.equal(report.available, false);
    assert(['runtime_hash_mismatch', 'runtime_changed'].includes(report.reason));
  } finally { fs.open = originalOpen; }
});
test('R3e1 excessive tree depth and missing artifacts fail without fallback cache lookup', async t => {
  const state = await fixture(t);
  await fs.mkdir(path.join(state.root, ...Array.from({ length: LIMITS.depth + 1 }, () => 'x')), { recursive: true });
  assert.equal((await inspectBrowserRuntime(state)).reason, 'runtime_inventory_limit');
  assert.equal((await inspectBrowserRuntime({ ...state, root: path.join(state.directory, 'missing') })).reason, 'runtime_missing');
});
test('R3e1 junction aliases and root aliases cannot borrow another runtime tree', async t => {
  const state = await fixture(t); const alias = path.join(state.directory, 'alias');
  await fs.symlink(state.root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await inspectBrowserRuntime({ ...state, root: alias })).reason, 'runtime_non_regular');
  const internal = path.join(state.root, 'sdk/package/borrowed');
  await fs.symlink(path.join(state.root, 'chromium'), internal, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await inspectBrowserRuntime(state)).reason, 'runtime_non_regular');
});
test('R3e1 manifest bounded reads and malformed JSON fail without leaked file contents', async t => {
  const state = await fixture(t);
  await fs.writeFile(state.manifestPath, Buffer.alloc(LIMITS.manifestBytes + 1, 32));
  assert.equal((await inspectBrowserRuntime(state)).reason, 'runtime_manifest_limit');
  await fs.writeFile(state.manifestPath, '{'); state.reviewedManifestSha256 = digest('{');
  assert.equal((await inspectBrowserRuntime(state)).reason, 'runtime_manifest_invalid');
});
test('R3e1 candidate audit explicitly rejects optional unapproved browser resources', async t => {
  const state = await fixture(t); const resources = path.join(state.directory, 'resources'); await fs.mkdir(resources);
  assert.deepEqual(auditBrowserRuntimeBoundary(resources), { available: false, reason: 'runtime_unconfigured' });
  for (const name of ['browser-runtime', 'ms-playwright', 'playwright-core']) {
    const file = path.join(resources, name); await fs.mkdir(file);
    assert.throws(() => auditBrowserRuntimeBoundary(resources), /Unapproved browser runtime/);
    await fs.rmdir(file);
  }
});
test('R3e1 CLI audit is read-only, exact-argument, and not browser readiness', async t => {
  const state = await fixture(t); const cli = path.resolve(__dirname, '../scripts/audit-browser-runtime.cjs');
  const { stdout } = await promisify(execFile)(process.execPath, [cli, state.root, state.manifestPath, state.reviewedManifestSha256]);
  const result = JSON.parse(stdout); assert.equal(result.status, 'inventory_verified'); assert.equal(result.available, false);
  await assert.rejects(promisify(execFile)(process.execPath, [cli]), error => error.code === 2 && /Usage:/.test(error.stderr));
  assert.deepEqual((await fs.readdir(state.directory)).sort(), ['artifact', 'reviewed.json']);
});
test('R3e1 production and packaging stay disconnected from SDK startup and downloading', async () => {
  const main = await fs.readFile(path.join(__dirname, 'main.js'), 'utf8');
  assert.doesNotMatch(main, /loadFixedPlaywright\(|inspectBrowserRuntime\(|require\(['"]playwright-core/);
  const packageConfig = JSON.parse(await fs.readFile(path.resolve(__dirname, '../package.json'), 'utf8'));
  assert.equal(packageConfig.dependencies?.['playwright-core'], undefined);
  assert.equal(packageConfig.devDependencies?.['playwright-core'], undefined);
  assert(!packageConfig.build.extraResources.some(row => /browser-runtime|ms-playwright/.test(row.from)));
});
