'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');

const updater = require('./app-updater');
const { buildUpdateManifest } = require('../scripts/generate-update-manifest.cjs');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nooki-updater-test-'));
}

function makeMockHttp(routes) {
  return async (url) => {
    const entry = routes[url];
    if (!entry) {
      return { statusCode: 404, headers: {}, stream: Readable.from([]), finalUrl: url };
    }
    if (entry.error) throw entry.error;
    const body = Buffer.isBuffer(entry.body)
      ? entry.body
      : Buffer.from(typeof entry.body === 'string' ? entry.body : JSON.stringify(entry.body), 'utf8');
    return {
      statusCode: entry.statusCode || 200,
      headers: { 'content-length': String(body.length), ...(entry.headers || {}) },
      stream: Readable.from([body.subarray(0, Math.ceil(body.length / 2)), body.subarray(Math.ceil(body.length / 2))]),
      finalUrl: url,
    };
  };
}

test('semver comparison, repo/mirror normalization, and manifest parsing work cleanly', () => {
  assert.equal(updater.compareSemver('0.3.0', '0.2.1'), 1);
  assert.equal(updater.compareSemver('v0.2.1', '0.2.1'), 0);
  assert.equal(updater.compareSemver('0.2.1-beta.1', '0.2.1'), -1);
  assert.equal(updater.compareSemver('1.0.0', '0.99.99'), 1);

  assert.equal(updater.normalizeRepo('https://github.com/hesiqiian281/nooki.git'), 'hesiqiian281/nooki');
  assert.equal(updater.normalizeRepo('invalid repo with spaces'), updater.DEFAULT_REPO);

  assert.equal(updater.normalizeMirrorPrefix('https://gh-proxy.com'), 'https://gh-proxy.com/');
  assert.equal(updater.normalizeMirrorPrefix('http://insecure.example/'), '');
  assert.equal(
    updater.applyMirrorUrl('https://github.com/hesiqiian281/nooki/releases/latest/download/latest.json', 'https://gh-proxy.com'),
    'https://gh-proxy.com/https://github.com/hesiqiian281/nooki/releases/latest/download/latest.json',
  );
  assert.equal(
    updater.applyMirrorUrl('https://example.com/other.exe', 'https://gh-proxy.com'),
    'https://example.com/other.exe',
  );

  // GitHub Releases API fallback parsing
  const apiManifest = updater.normalizeManifest({
    tag_name: 'v0.4.0',
    html_url: 'https://github.com/hesiqiian281/nooki/releases/tag/v0.4.0',
    body: '新增积雪与水洼天气特效',
    assets: [
      {
        name: 'Nooki-Setup-0.4.0.exe',
        size: 123456,
        browser_download_url: 'https://github.com/hesiqiian281/nooki/releases/download/v0.4.0/Nooki-Setup-0.4.0.exe',
        digest: 'sha256:abcdef0123456789',
      },
    ],
  }, 'hesiqiian281/nooki');
  assert.equal(apiManifest.version, '0.4.0');
  assert.equal(apiManifest.fileName, 'Nooki-Setup-0.4.0.exe');
  assert.equal(apiManifest.sha256, 'abcdef0123456789');
  assert.equal(apiManifest.source, 'github-api');
});

test('updater end-to-end check, streaming download, SHA-512 verify, tamper rejection, and install launch', async () => {
  const dir = makeTempDir();
  try {
    const fakeInstallerBytes = Buffer.from('MZ-NOOKI-FAKE-NSIS-INSTALLER-PAYLOAD-V030', 'utf8');
    const sourceExe = path.join(dir, 'Nooki-Setup-0.3.0.exe');
    fs.writeFileSync(sourceExe, fakeInstallerBytes);

    // Round-trip via scripts/generate-update-manifest.cjs
    const manifest = buildUpdateManifest({
      version: '0.3.0',
      repo: 'hesiqiian281/nooki',
      installerPath: sourceExe,
      notes: '1. 支持自动更新\n2. 优化小镇体验',
    });
    const dlUrl = manifest.platforms['win32-x64'].url;
    const manifestUrl = 'https://github.com/hesiqiian281/nooki/releases/latest/download/latest.json';

    let launched = null;
    const phases = [];
    const inst = updater.createAppUpdater({
      appDataDir: path.join(dir, 'appdata'),
      currentVersion: '0.2.1',
      isPackaged: true,
      defaultRepo: 'hesiqiian281/nooki',
      httpGet: makeMockHttp({
        [manifestUrl]: { body: manifest },
        [dlUrl]: { body: fakeInstallerBytes },
      }),
      onStatusChange: (s) => phases.push(s.phase),
      spawnInstaller: (filePath, args) => {
        launched = { filePath, args };
        return { unref() {} };
      },
    });

    const checkRes = await inst.checkForUpdates();
    assert.equal(checkRes.ok, true);
    assert.equal(checkRes.hasUpdate, true);
    assert.equal(checkRes.state.phase, 'available');
    assert.equal(checkRes.state.latestVersion, '0.3.0');

    const dlRes = await inst.downloadUpdate();
    assert.equal(dlRes.ok, true, dlRes.error);
    assert.equal(dlRes.state.phase, 'downloaded');
    assert.equal(dlRes.state.verified, true);
    assert.equal(dlRes.state.verifyAlgorithm, 'sha512');
    assert.ok(fs.existsSync(dlRes.state.downloadedPath));

    const installRes = await inst.installDownloadedUpdate({ silent: true });
    assert.equal(installRes.ok, true);
    assert.equal(installRes.launched, true);
    assert.equal(launched.filePath, dlRes.state.downloadedPath);
    assert.deepEqual(launched.args, ['/S']);
    assert.ok(phases.includes('checking') && phases.includes('downloading') && phases.includes('downloaded'));

    // Tampered payload MUST fail SHA-512 check and clean up temp file!
    const badDir = path.join(dir, 'appdata-bad');
    const badManifest = {
      ...manifest,
      platforms: {
        'win32-x64': {
          ...manifest.platforms['win32-x64'],
          sha512: crypto.createHash('sha512').update('different-bytes').digest('base64'),
        },
      },
    };
    const badInst = updater.createAppUpdater({
      appDataDir: badDir,
      currentVersion: '0.2.1',
      isPackaged: true,
      defaultRepo: 'hesiqiian281/nooki',
      httpGet: makeMockHttp({
        [manifestUrl]: { body: badManifest },
        [dlUrl]: { body: fakeInstallerBytes },
      }),
    });
    await badInst.checkForUpdates();
    const badDl = await badInst.downloadUpdate();
    assert.equal(badDl.ok, false);
    assert.match(badDl.error, /SHA-512/);
    const leftFiles = fs.existsSync(path.join(badDir, 'updates')) ? fs.readdirSync(path.join(badDir, 'updates')) : [];
    assert.deepEqual(leftFiles, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('all updater IPC handlers enforce isTrustedMainFrame and settings UI + preload hooks exist', () => {
  const src = fs.readFileSync(path.join(__dirname, 'app-updater.js'), 'utf8');
  for (const ch of [
    'app:updater-state',
    'app:updater-config',
    'app:updater-check',
    'app:updater-download',
    'app:updater-cancel',
    'app:updater-install',
    'app:updater-open-release',
  ]) {
    const start = src.indexOf(`ipcMain.handle('${ch}'`);
    assert.notEqual(start, -1, `missing IPC handler ${ch}`);
    const next = src.indexOf('\n  ipcMain.handle(', start + 10);
    const slice = src.slice(start, next === -1 ? src.length : next);
    assert.match(slice, /deps\.isTrustedMainFrame\(event\)/, `${ch} must enforce trusted main frame`);
  }

  const rootDir = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  const preload = fs.readFileSync(path.join(rootDir, 'desktop', 'preload.js'), 'utf8');
  const ipcApp = fs.readFileSync(path.join(rootDir, 'desktop', 'ipc-app.js'), 'utf8');
  assert.match(html, /id="app-updater-panel"/);
  assert.match(html, /id="updater-check-btn"/);
  assert.match(html, /id="updater-mirror-input"/);
  assert.match(preload, /updaterCheck:/);
  assert.match(preload, /onUpdaterStatus:/);
  assert.match(ipcApp, /registerUpdaterIpc/);
});
