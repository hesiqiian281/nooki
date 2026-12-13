'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), vm = require('node:vm');
const { FLAG, EDGE_FLAG, BACKGROUND_FLAG, SDK_NOTICES, fixedPersonalBaseline, personalWebRuntimeConfiguration, inspectPersonalWebRuntime } = require('./computer-web-runtime-personal');
const { baselineValid, createWebRuntimeBinding } = require('./computer-web-runtime-binding');
const { PIN } = require('./computer-web-runtime');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const config = patch => personalWebRuntimeConfiguration({ isPackaged: false, args: ['electron', '.', FLAG],
  environment: { WHALE_ISOLATED_TEST_PROFILE: '1', WHALE_ISOLATED_TEST_VARIANT: 'personal-web' }, ...patch });
test('background mode is opt-in source-only, has no environment or packaged shortcut', () => {
  const background = config({ args: [FLAG, EDGE_FLAG, BACKGROUND_FLAG] });
  assert.equal(background.browserVisibility, 'background'); assert.equal(background.baseline.browser, 'edge');
  assert.equal(config().browserVisibility, undefined);
  for (const patch of [{ args: [BACKGROUND_FLAG] }, { args: [FLAG, BACKGROUND_FLAG, BACKGROUND_FLAG] },
    { isPackaged: true, args: [FLAG, BACKGROUND_FLAG] }, { args: [FLAG, BACKGROUND_FLAG], environment: {} }]) {
    assert.equal(config(patch).baseline, null); assert.equal(config(patch).browserVisibility, undefined);
  }
});

test('R3n Edge is a distinct explicit personal selection, never enabled in production or by environment', () => {
  const selected = config({ args: [FLAG, EDGE_FLAG] });
  assert.equal(selected.baseline.browser, 'edge'); assert(baselineValid(selected.baseline, 'personal-test'));
  for (const mode of ['production', 'local-fixture']) assert(!baselineValid(selected.baseline, mode));
  assert(!baselineValid({ ...fixedPersonalBaseline(), browser: 'chrome' }, 'personal-test'));
  for (const args of [[EDGE_FLAG], [FLAG, EDGE_FLAG, EDGE_FLAG]]) assert.equal(config({ args }).baseline, null);
  assert.equal(config({ isPackaged: true, args: [FLAG, EDGE_FLAG] }).baseline, null);
  assert.equal(config({ args: [FLAG, EDGE_FLAG], environment: {} }).baseline, null);
  assert.equal(config().baseline.browser, undefined);
});

test('R3n launcher exposes explicit Edge choice only for isolated personal source mode', async () => {
  const source = await fs.readFile(path.resolve(__dirname, '../scripts/start-isolated-test.ps1'), 'utf8');
  assert.match(source, /ValidateSet\('chromium', 'edge'\)/);
  const guard = source.indexOf("if ($Browser -eq 'edge' -and $Mode -notlike 'personal-web*')");
  assert(guard > 0 && guard < source.indexOf('New-Item'));
  assert.match(source, /if \(\$Browser -eq 'edge'\) \{ \$preflightArgs \+= '--edge' \}/);
  assert.match(source, /if \(\$Mode -like 'personal-web\*' -and \$Browser -eq 'edge'\) \{ \$electronArgs \+= '--personal-web-edge-test' \}/);
  const metadata = source.split('\n').find(line => line.includes('"Arguments:'));
  assert(metadata.includes("$Browser -eq 'edge'"));
  assert(metadata.includes('--personal-web-edge-test'));
  assert.doesNotMatch(source, /install msedge|launchPersistentContext|--user-data-dir|--profile-directory/);
});
test('R3e4 personal source switch provisions only fixed non-distribution baseline, without task grant', () => {
  const result = config(); assert.equal(result.mode, 'personal-test'); assert.equal(result.baseline.distributionApproved, false);
  assert.equal(result.baseline.usage, 'personal-test'); assert(Object.isFrozen(result)); assert(Object.isFrozen(result.baseline));
  assert(result.baseline.root.endsWith(path.join('.runtime-cache', 'browser-runtime-r3e2-d0e2da1e0ef34fd0b644c81367121e2c', 'artifact')));
  const binding = createWebRuntimeBinding(result); assert.equal(binding.status().reason, 'ready');
  assert.equal(binding.status().launchPermission, false); assert.equal(binding.status().inventoryVerified, false);
});
for (const [name, patch] of [
  ['installed app even with explicit test flag', { isPackaged: true }],
  ['missing packaged identity', { isPackaged: undefined }],
  ['normal source launch', { args: ['electron', '.'] }],
  ['duplicated switch', { args: [FLAG, FLAG] }],
  ['flag with a caller path', { args: [FLAG + '=C:\\user-browser'] }],
  ['missing isolation', { environment: {} }],
  ['old baseline profile', { environment: { WHALE_ISOLATED_TEST_PROFILE: '1', WHALE_ISOLATED_TEST_VARIANT: 'baseline' } }],
  ['GPU diagnostic profile', { environment: { WHALE_ISOLATED_TEST_PROFILE: '1', WHALE_ISOLATED_TEST_VARIANT: 'gpu-sandbox-diagnostic' } }]
]) test('R3e4 does not enable personal runtime for ' + name, () => {
  const result = config(patch); assert.equal(result.baseline, null); assert.equal(result.mode, 'production');
  assert.equal(createWebRuntimeBinding(result).status().reason, 'runtime_unavailable');
});
test('R3e4 environment/user cache paths cannot change fixed personal artifacts or approve production', () => {
  const environment = { WHALE_ISOLATED_TEST_PROFILE: '1', WHALE_ISOLATED_TEST_VARIANT: 'personal-web',
    PLAYWRIGHT_BROWSERS_PATH: 'C:\\private-browser', WHALE_BROWSER_RUNTIME: 'C:\\fake', DISTRIBUTION_APPROVED: 'true' };
  const result = config({ environment }); assert.deepEqual(result.baseline, fixedPersonalBaseline());
  assert.equal(baselineValid(result.baseline, 'production'), false);
  assert.equal(baselineValid(result.baseline, 'local-fixture'), false);
  assert.equal(baselineValid({ ...result.baseline, distributionApproved: true }, 'personal-test'), false);
  assert.equal(createWebRuntimeBinding({ baseline: result.baseline }).status().reason, 'runtime_unavailable');
});
test('R3e4 actual early main profile selects PersonalWeb only behind source and flag guards', async () => {
  const source = await fs.readFile(path.join(__dirname, 'main.js'), 'utf8');
  const early = sliceBetween(source, 'const ISOLATED_TEST_PROFILE =', 'protocol.registerSchemesAsPrivileged');
  for (const enabled of [false, true]) {
    let selected;
    vm.runInNewContext(early, { personalWebRuntimeConfiguration, path, __dirname,
      app: { isPackaged: !enabled, setPath: (name, value) => { assert.equal(name, 'userData'); selected = value; } },
      process: { argv: [FLAG], env: { WHALE_ISOLATED_TEST_PROFILE: '1', WHALE_ISOLATED_TEST_VARIANT: 'personal-web' } } });
    assert(selected.endsWith(enabled ? 'WhaleBuddy-Isolated-Test-Profile-PersonalWeb' : 'WhaleBuddy-Isolated-Test-Profile-Baseline'));
  }
});
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'web-runtime-personal-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); assert(path.basename(directory).startsWith('web-runtime-personal-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const root = path.join(directory, 'artifact'), manifestPath = path.join(directory, 'manifest.json');
  const contents = Object.fromEntries(SDK_NOTICES.map(name => [name, 'Synthetic notice; not an actual license review.']));
  Object.assign(contents, { [PIN.sdkPackage]: JSON.stringify({ name: 'playwright-core', version: PIN.sdkVersion }),
    [PIN.sdkBrowsers]: JSON.stringify({ browsers: [{ name: 'chromium', revision: PIN.chromiumRevision, browserVersion: PIN.chromiumVersion }] }),
    [PIN.executable]: 'Synthetic executable bytes; never execute.',
    'chromium/chrome-win64/ABOUT': 'Synthetic browser notice, not redistribution permission.' });
  for (const [name, data] of Object.entries(contents)) {
    const file = path.join(root, ...name.split('/')); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, data);
  }
  const manifest = { schema: 1, sdkVersion: PIN.sdkVersion, chromiumRevision: PIN.chromiumRevision, chromiumVersion: PIN.chromiumVersion,
    platform: PIN.platform, arch: PIN.arch, licenseFiles: [PIN.sdkLicense, 'chromium/chrome-win64/ABOUT'],
    files: Object.entries(contents).map(([name, data]) => ({ path: name, size: Buffer.byteLength(data), sha256: digest(data) })) };
  const state = { root, manifestPath, manifest, usage: 'personal-test', distributionApproved: false };
  state.publish = async () => { const bytes = JSON.stringify(manifest); await fs.writeFile(manifestPath, bytes); state.reviewedManifestSha256 = digest(bytes); };
  await state.publish(); return state;
}
test('R3e4 full synthetic inventory and six SDK notices do not imply credits, redistribution or launch grant', async t => {
  const state = await fixture(t), report = await inspectPersonalWebRuntime(state);
  assert.equal(report.status, 'personal_runtime_inventory_verified'); assert.equal(report.available, false);
  assert.equal(report.distributionApproved, false); assert.equal(report.launchAuthorized, false); assert.equal(report.browserCreditsExported, false);
  assert.equal(report.sdkNoticeFiles.length, 6);
});
test('R3e4 missing bundled license sidecar is rejected even if old inventory shape accepts it', async t => {
  const state = await fixture(t); state.manifest.files = state.manifest.files.filter(row => row.path !== SDK_NOTICES[5]);
  await state.publish(); assert.equal((await inspectPersonalWebRuntime(state)).status, 'rejected');
});

test('R3n personal Edge preflight still verifies reviewed SDK and checks installed executable, without launch', async t => {
  const state = await fixture(t), baseline = { ...state, browser: 'edge' };
  const present = await inspectPersonalWebRuntime(baseline, { inspectEdge: async () => ({ status: 'installed_edge_present' }) });
  assert.equal(present.status, 'personal_runtime_inventory_verified'); assert.equal(present.product, 'Installed Microsoft Edge');
  assert.equal(present.launchAuthorized, false); assert.equal(present.distributionApproved, false);
  const missing = await inspectPersonalWebRuntime(baseline, { inspectEdge: async () => ({ status: 'rejected' }) });
  assert.equal(missing.reason, 'installed_edge_unavailable');
});
test('R3e4 altered notice bytes and unapproved manifest hash fail read-only preflight', async t => {
  const state = await fixture(t); await fs.appendFile(path.join(state.root, ...SDK_NOTICES[2].split('/')), 'changed');
  assert.equal((await inspectPersonalWebRuntime(state)).status, 'rejected');
  assert.equal((await inspectPersonalWebRuntime({ ...state, reviewedManifestSha256: '0'.repeat(64) })).reason, 'personal_runtime_preflight_failed');
});
test('R3e4 launcher preflights before app/profile writes, preserves old env, does not distribute browser', async () => {
  const source = await fs.readFile(path.resolve(__dirname, '../scripts/start-isolated-test.ps1'), 'utf8');
  assert(source.indexOf('check-personal-web-runtime.cjs') < source.indexOf('New-Item'));
  assert.match(source, /if \(\$Mode -like 'personal-web\*'\) \{ \$electronArgs \+= '--personal-web-runtime-test' \}/);
  assert.match(source, /\$hadIsolatedProfile/); assert.match(source, /\$oldIsolatedVariant/);
  const packageConfig = JSON.parse(await fs.readFile(path.resolve(__dirname, '../package.json'), 'utf8'));
  assert(!packageConfig.build.extraResources.some(row => /browser-runtime|ms-playwright|playwright-core/.test(row.from)));
  const cli = await fs.readFile(path.resolve(__dirname, '../scripts/check-personal-web-runtime.cjs'), 'utf8');
  assert.doesNotMatch(cli, /writeFile|execFile|spawn\(|require\(['"]playwright/);
});
