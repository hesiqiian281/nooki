'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DEFAULT_REPO = 'hesiqiian281/nooki';
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 18000;
const DOWNLOAD_TIMEOUT_MS = 30000;
const MAX_MANIFEST_BYTES = 512 * 1024;
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024; // 1 GiB safety cap
const REPO_PATTERN = /^[A-Za-z0-9_.-]{1,64}\/[A-Za-z0-9_.-]{1,100}$/;

function normalizeRepo(value, fallback = DEFAULT_REPO) {
  const cleaned = String(value || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  return REPO_PATTERN.test(cleaned) ? cleaned : fallback;
}

function normalizeMirrorPrefix(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return '';
    return raw.endsWith('/') ? raw : `${raw}/`;
  } catch {
    return '';
  }
}

function applyMirrorUrl(targetUrl, mirrorPrefix) {
  const prefix = normalizeMirrorPrefix(mirrorPrefix);
  const url = String(targetUrl || '').trim();
  if (!prefix || !url) return url;
  if (!/^https:\/\/(?:github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com|raw\.githubusercontent\.com)\//i.test(url)) {
    return url;
  }
  return `${prefix}${url}`;
}

function parseSemver(raw) {
  const cleaned = String(raw || '').trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
    raw: cleaned,
  };
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (!aPre.length && !bPre.length) return 0;
  if (!aPre.length) return 1;
  if (!bPre.length) return -1;
  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const x = aPre[i];
    const y = bPre[i];
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

function sanitizeInstallerFilename(rawName, version = '') {
  const base = path.basename(String(rawName || '').trim()).replace(/[^A-Za-z0-9._\-\u4e00-\u9fff ]/g, '_');
  if (base && /\.exe$/i.test(base) && !base.startsWith('.')) {
    return base.slice(0, 120);
  }
  const safeVer = String(version || 'latest').replace(/[^A-Za-z0-9._-]/g, '');
  return `Nooki-Setup-${safeVer || 'latest'}.exe`;
}

function isAllowedRemoteUrl(rawUrl, allowLocalHttp = false) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    if (parsed.protocol === 'https:') return true;
    if (allowLocalHttp && parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function normalizeManifest(payload, repo) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const version = String(payload.version || payload.tag_name || '').trim().replace(/^v/i, '');
  if (!parseSemver(version)) return null;

  // Format A: our latest.json manifest
  const winFile = (payload.platforms && typeof payload.platforms === 'object' && payload.platforms['win32-x64'])
    || (payload.files && typeof payload.files === 'object' && payload.files['win32-x64'])
    || null;
  let downloadUrl = String(winFile?.url || payload.downloadUrl || payload.url || '').trim();
  let sha512 = String(winFile?.sha512 || payload.sha512 || '').trim();
  let sha256 = String(winFile?.sha256 || payload.sha256 || '').trim();
  let size = Number(winFile?.size || payload.size || 0) || 0;
  let fileName = String(winFile?.fileName || payload.fileName || '').trim();

  // Format B: GitHub Releases REST API fallback
  if (!downloadUrl && Array.isArray(payload.assets)) {
    const exeAsset = payload.assets.find((a) => /\.exe$/i.test(String(a?.name || '')) && /setup|nooki|installer|x64/i.test(String(a?.name || '')))
      || payload.assets.find((a) => /\.exe$/i.test(String(a?.name || '')));
    if (exeAsset) {
      downloadUrl = String(exeAsset.browser_download_url || '').trim();
      size = Number(exeAsset.size || 0) || 0;
      fileName = String(exeAsset.name || '').trim();
      const digest = String(exeAsset.digest || '').trim();
      if (digest.startsWith('sha256:')) sha256 = digest.slice('sha256:'.length);
    }
  }

  const releaseUrl = String(payload.releaseUrl || payload.html_url || `https://github.com/${repo}/releases/tag/v${version}`).trim();
  const notes = String(payload.notes || payload.body || '').trim().slice(0, 4000);
  const publishedAt = String(payload.publishedAt || payload.published_at || '').trim().slice(0, 40);

  return {
    version,
    downloadUrl,
    releaseUrl,
    notes,
    publishedAt,
    sha512,
    sha256,
    size,
    fileName: sanitizeInstallerFilename(fileName || (downloadUrl ? downloadUrl.split('/').pop()?.split('?')[0] : ''), version),
    source: payload.tag_name ? 'github-api' : 'manifest',
  };
}

function readUpdaterConfig(filePath, defaultRepo = DEFAULT_REPO) {
  const defaults = {
    autoCheck: true,
    repo: normalizeRepo(defaultRepo, DEFAULT_REPO),
    mirrorPrefix: '',
    skippedVersion: '',
  };
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
    return {
      autoCheck: raw.autoCheck !== false,
      repo: normalizeRepo(raw.repo, defaults.repo),
      mirrorPrefix: normalizeMirrorPrefix(raw.mirrorPrefix),
      skippedVersion: parseSemver(raw.skippedVersion) ? String(raw.skippedVersion).replace(/^v/i, '') : '',
    };
  } catch {
    return defaults;
  }
}

function writeUpdaterConfig(filePath, nextConfig, defaultRepo = DEFAULT_REPO) {
  const normalized = {
    autoCheck: nextConfig?.autoCheck !== false,
    repo: normalizeRepo(nextConfig?.repo, defaultRepo),
    mirrorPrefix: normalizeMirrorPrefix(nextConfig?.mirrorPrefix),
    skippedVersion: parseSemver(nextConfig?.skippedVersion) ? String(nextConfig.skippedVersion).replace(/^v/i, '') : '',
  };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
  return normalized;
}

function hashFile(filePath, algorithm) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve({
      hex: hash.digest('hex'),
    }));
  });
}

async function verifyFileDigest(filePath, expected) {
  const sha512 = String(expected?.sha512 || '').trim();
  const sha256 = String(expected?.sha256 || '').trim();
  if (sha512) {
    const buf = await new Promise((resolve, reject) => {
      const h = crypto.createHash('sha512');
      const s = fs.createReadStream(filePath);
      s.on('data', (c) => h.update(c));
      s.on('error', reject);
      s.on('end', () => resolve(h.digest()));
    });
    const actualHex = buf.toString('hex').toLowerCase();
    const actualB64 = buf.toString('base64');
    const clean = sha512.replace(/^sha512-/i, '');
    if (clean.toLowerCase() === actualHex || clean === actualB64) {
      return { ok: true, verified: true, algorithm: 'sha512', actualHex };
    }
    return { ok: false, verified: false, algorithm: 'sha512', error: '安装包 SHA-512 校验不匹配，已自动删除以防损坏或篡改。' };
  }
  if (sha256) {
    const { hex } = await hashFile(filePath, 'sha256');
    const clean = sha256.replace(/^sha256:/i, '').toLowerCase();
    if (clean === hex.toLowerCase()) {
      return { ok: true, verified: true, algorithm: 'sha256', actualHex: hex };
    }
    return { ok: false, verified: false, algorithm: 'sha256', error: '安装包 SHA-256 校验不匹配，已自动删除以防损坏或篡改。' };
  }
  return { ok: true, verified: false, algorithm: 'none', actualHex: '' };
}

function defaultHttpGet(url, opts = {}) {
  const allowLocalHttp = opts.allowLocalHttp === true;
  const maxRedirects = Number.isInteger(opts.maxRedirects) ? opts.maxRedirects : MAX_REDIRECTS;
  const timeoutMs = Number(opts.timeoutMs) || REQUEST_TIMEOUT_MS;
  const signal = opts.signal || null;

  return new Promise((resolve, reject) => {
    const doRequest = (currentUrl, redirectsLeft) => {
      if (!isAllowedRemoteUrl(currentUrl, allowLocalHttp)) {
        reject(new Error('仅允许通过安全的 HTTPS 链接检查或下载更新。'));
        return;
      }
      const parsed = new URL(currentUrl);
      const client = parsed.protocol === 'http:' ? http : https;
      const req = client.get(currentUrl, {
        headers: {
          'User-Agent': opts.userAgent || 'Nooki-Desktop-Updater/1.0',
          Accept: opts.accept || 'application/json',
        },
        timeout: timeoutMs,
      }, (res) => {
        const code = Number(res.statusCode || 0);
        if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('更新地址重定向次数过多。'));
            return;
          }
          const nextUrl = new URL(res.headers.location, currentUrl).toString();
          doRequest(nextUrl, redirectsLeft - 1);
          return;
        }
        resolve({ statusCode: code, headers: res.headers, stream: res, finalUrl: currentUrl });
      });

      const onAbort = () => {
        req.destroy(new Error('ABORTED'));
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      req.on('timeout', () => req.destroy(new Error('连接更新服务器超时。')));
      req.on('error', (err) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(err);
      });
      req.on('close', () => {
        if (signal) signal.removeEventListener('abort', onAbort);
      });
    };

    doRequest(url, maxRedirects);
  });
}

async function fetchJsonWithClient(httpGet, url, opts = {}) {
  const res = await httpGet(url, { ...opts, accept: 'application/vnd.github+json, application/json' });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    res.stream?.resume?.();
    const err = new Error(`HTTP ${res.statusCode}`);
    err.statusCode = res.statusCode;
    throw err;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of res.stream) {
    total += chunk.length;
    if (total > MAX_MANIFEST_BYTES) {
      res.stream.destroy();
      throw new Error('更新清单体积超出安全上限。');
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function createAppUpdater(options = {}) {
  const getAppDataDir = typeof options.getAppDataDir === 'function' ? options.getAppDataDir : () => String(options.appDataDir || '');
  const getCurrentVersion = typeof options.getCurrentVersion === 'function' ? options.getCurrentVersion : () => String(options.currentVersion || '0.0.0');
  const getIsPackaged = typeof options.getIsPackaged === 'function' ? options.getIsPackaged : () => Boolean(options.isPackaged);
  const defaultRepo = normalizeRepo(options.defaultRepo, DEFAULT_REPO);
  const httpGet = typeof options.httpGet === 'function' ? options.httpGet : defaultHttpGet;
  const allowLocalHttp = options.allowLocalHttp === true;
  const onStatusChange = typeof options.onStatusChange === 'function' ? options.onStatusChange : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};
  const spawnInstaller = typeof options.spawnInstaller === 'function'
    ? options.spawnInstaller
    : (filePath, args) => {
      const child = spawn(filePath, args, { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      return child;
    };

  let downloadAbort = null;
  let state = {
    phase: 'idle', // idle | checking | up-to-date | available | downloading | downloaded | error
    currentVersion: getCurrentVersion(),
    packaged: getIsPackaged(),
    latestVersion: '',
    releaseUrl: '',
    downloadUrl: '',
    notes: '',
    publishedAt: '',
    fileName: '',
    sha512: '',
    sha256: '',
    verified: false,
    verifyAlgorithm: 'none',
    downloadedPath: '',
    bytesReceived: 0,
    bytesTotal: 0,
    percent: 0,
    checkedAt: '',
    error: '',
  };

  function configPath() {
    return path.join(getAppDataDir(), 'updater.json');
  }

  function updatesDir() {
    return path.join(getAppDataDir(), 'updates');
  }

  function getConfig() {
    return readUpdaterConfig(configPath(), defaultRepo);
  }

  function snapshot() {
    const cfg = getConfig();
    return {
      ...state,
      currentVersion: getCurrentVersion(),
      packaged: getIsPackaged(),
      config: cfg,
    };
  }

  function emit(patch = {}) {
    state = { ...state, ...patch };
    const snap = snapshot();
    try { onStatusChange(snap); } catch { /* ignore listener errors */ }
    return snap;
  }

  function saveConfig(patch) {
    const prev = getConfig();
    const merged = {
      ...prev,
      ...(patch && typeof patch === 'object' ? patch : {}),
    };
    writeUpdaterConfig(configPath(), merged, defaultRepo);
    return { ok: true, state: snapshot() };
  }

  async function checkForUpdates(opts = {}) {
    if (state.phase === 'checking' || state.phase === 'downloading') {
      return { ok: true, busy: true, state: snapshot() };
    }
    const cfg = getConfig();
    const currentVersion = getCurrentVersion();
    const repo = normalizeRepo(opts.repo || cfg.repo, defaultRepo);
    const mirror = opts.mirrorPrefix !== undefined ? normalizeMirrorPrefix(opts.mirrorPrefix) : cfg.mirrorPrefix;
    const manifestUrl = opts.manifestUrl || applyMirrorUrl(`https://github.com/${repo}/releases/latest/download/latest.json`, mirror);
    const apiUrl = opts.apiUrl || `https://api.github.com/repos/${repo}/releases/latest`;

    emit({ phase: 'checking', error: '' });
    let manifest = null;
    let lastError = null;

    try {
      const raw = await fetchJsonWithClient(httpGet, manifestUrl, { allowLocalHttp, timeoutMs: REQUEST_TIMEOUT_MS });
      manifest = normalizeManifest(raw, repo);
    } catch (err) {
      lastError = err;
    }

    if (!manifest) {
      try {
        const rawApi = await fetchJsonWithClient(httpGet, apiUrl, { allowLocalHttp, timeoutMs: REQUEST_TIMEOUT_MS });
        manifest = normalizeManifest(rawApi, repo);
      } catch (err) {
        lastError = err;
      }
    }

    if (!manifest) {
      const code = Number(lastError?.statusCode || 0);
      const msg = code === 404
        ? `仓库 ${repo} 尚未发布正式发行版（Releases）。`
        : (lastError?.message || '检查更新失败，请检查网络或配置镜像加速地址。');
      log('Updater check failed', msg);
      return {
        ok: false,
        error: msg,
        state: emit({ phase: 'error', error: msg, checkedAt: new Date().toISOString() }),
      };
    }

    const cmp = compareSemver(manifest.version, currentVersion);
    const hasUpdate = cmp > 0;
    const targetFile = path.join(updatesDir(), manifest.fileName);
    let alreadyDownloaded = false;
    let verifiedInfo = { verified: false, algorithm: 'none' };
    if (hasUpdate && fs.existsSync(targetFile)) {
      const check = await verifyFileDigest(targetFile, manifest);
      if (check.ok) {
        alreadyDownloaded = true;
        verifiedInfo = check;
      } else {
        fs.unlinkSync(targetFile);
      }
    }

    const nextSnap = emit({
      phase: hasUpdate ? (alreadyDownloaded ? 'downloaded' : 'available') : 'up-to-date',
      latestVersion: manifest.version,
      releaseUrl: manifest.releaseUrl,
      downloadUrl: manifest.downloadUrl,
      notes: manifest.notes,
      publishedAt: manifest.publishedAt,
      fileName: manifest.fileName,
      sha512: manifest.sha512,
      sha256: manifest.sha256,
      bytesTotal: manifest.size,
      bytesReceived: alreadyDownloaded ? manifest.size : 0,
      percent: alreadyDownloaded ? 100 : 0,
      downloadedPath: alreadyDownloaded ? targetFile : '',
      verified: verifiedInfo.verified,
      verifyAlgorithm: verifiedInfo.algorithm,
      checkedAt: new Date().toISOString(),
      error: '',
    });

    return { ok: true, hasUpdate, state: nextSnap };
  }

  async function downloadUpdate() {
    if (state.phase === 'downloading') {
      return { ok: true, busy: true, state: snapshot() };
    }
    if (!state.downloadUrl || !state.latestVersion) {
      const checkRes = await checkForUpdates();
      if (!checkRes.ok || !checkRes.hasUpdate) {
        return { ok: false, error: checkRes.error || '当前已是最新版本，或该版本未提供 Windows 安装包。', state: snapshot() };
      }
    }
    if (!state.downloadUrl) {
      const err = '该发行版未附带可直接下载的 Windows 安装包，请打开发行页手动查看。';
      return { ok: false, error: err, state: emit({ phase: 'error', error: err }) };
    }

    const cfg = getConfig();
    const effectiveUrl = applyMirrorUrl(state.downloadUrl, cfg.mirrorPrefix);
    const dir = updatesDir();
    fs.mkdirSync(dir, { recursive: true });
    const finalPath = path.join(dir, sanitizeInstallerFilename(state.fileName, state.latestVersion));
    const partPath = `${finalPath}.${crypto.randomUUID()}.part`;

    downloadAbort = new AbortController();
    emit({ phase: 'downloading', bytesReceived: 0, percent: 0, error: '', downloadedPath: '', verified: false });

    let writer = null;
    try {
      const res = await httpGet(effectiveUrl, {
        allowLocalHttp,
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        accept: 'application/octet-stream, */*',
        signal: downloadAbort.signal,
      });
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.stream?.resume?.();
        throw new Error(`下载更新失败（HTTP ${res.statusCode}）`);
      }

      const headerTotal = Number(res.headers['content-length'] || 0) || state.bytesTotal || 0;
      if (headerTotal > MAX_INSTALLER_BYTES) {
        res.stream.destroy();
        throw new Error('安装包体积超出安全上限，已中止下载。');
      }

      writer = fs.createWriteStream(partPath, { flags: 'wx' });
      let received = 0;
      let lastEmitAt = 0;

      for await (const chunk of res.stream) {
        received += chunk.length;
        if (received > MAX_INSTALLER_BYTES) {
          throw new Error('安装包体积超出安全上限，已中止下载。');
        }
        if (!writer.write(chunk)) {
          await new Promise((r) => writer.once('drain', r));
        }
        const now = Date.now();
        if (now - lastEmitAt >= 180) {
          lastEmitAt = now;
          const pct = headerTotal > 0 ? Math.min(99, Math.round((received / headerTotal) * 100)) : 0;
          emit({ bytesReceived: received, bytesTotal: headerTotal, percent: pct });
        }
      }

      await new Promise((resolve, reject) => {
        writer.end((err) => (err ? reject(err) : resolve()));
      });
      writer = null;

      const verify = await verifyFileDigest(partPath, { sha512: state.sha512, sha256: state.sha256 });
      if (!verify.ok) {
        await fs.promises.unlink(partPath).catch(() => {});
        return {
          ok: false,
          error: verify.error,
          state: emit({ phase: 'error', error: verify.error, bytesReceived: 0, percent: 0 }),
        };
      }

      await fs.promises.rm(finalPath, { force: true }).catch(() => {});
      await fs.promises.rename(partPath, finalPath);
      const stat = await fs.promises.stat(finalPath);
      const doneSnap = emit({
        phase: 'downloaded',
        downloadedPath: finalPath,
        bytesReceived: stat.size,
        bytesTotal: stat.size,
        percent: 100,
        verified: verify.verified,
        verifyAlgorithm: verify.algorithm,
        error: '',
      });
      return { ok: true, state: doneSnap };
    } catch (err) {
      if (writer) {
        try { writer.destroy(); } catch { /* ignore */ }
      }
      await fs.promises.unlink(partPath).catch(() => {});
      const aborted = err?.message === 'ABORTED' || downloadAbort?.signal?.aborted;
      const msg = aborted ? '已取消下载更新。' : (err?.message || '下载更新失败，请稍后重试或配置镜像加速。');
      const nextPhase = aborted ? 'available' : 'error';
      return {
        ok: false,
        canceled: aborted,
        error: msg,
        state: emit({ phase: nextPhase, error: aborted ? '' : msg, bytesReceived: 0, percent: 0 }),
      };
    } finally {
      downloadAbort = null;
    }
  }

  function cancelDownload() {
    if (downloadAbort) {
      downloadAbort.abort();
      return { ok: true, canceled: true, state: snapshot() };
    }
    return { ok: true, canceled: false, state: snapshot() };
  }

  async function installDownloadedUpdate(opts = {}) {
    const filePath = state.downloadedPath;
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: '尚未下载安装包，请先下载更新。', state: snapshot() };
    }
    const resolvedDir = path.resolve(updatesDir());
    const resolvedFile = path.resolve(filePath);
    if (!resolvedFile.startsWith(resolvedDir + path.sep) || !/\.exe$/i.test(resolvedFile)) {
      return { ok: false, error: '更新包路径校验失败。', state: snapshot() };
    }
    const verify = await verifyFileDigest(resolvedFile, { sha512: state.sha512, sha256: state.sha256 });
    if (!verify.ok) {
      await fs.promises.unlink(resolvedFile).catch(() => {});
      return { ok: false, error: verify.error, state: emit({ phase: 'error', error: verify.error, downloadedPath: '' }) };
    }
    const args = opts.silent === true ? ['/S'] : [];
    spawnInstaller(resolvedFile, args);
    return { ok: true, launched: true, installerPath: resolvedFile, state: snapshot() };
  }

  return {
    getState: snapshot,
    getConfig,
    saveConfig,
    checkForUpdates,
    downloadUpdate,
    cancelDownload,
    installDownloadedUpdate,
  };
}

function registerUpdaterIpc(ipcMain, deps) {
  let pkgRepo = DEFAULT_REPO;
  try {
    const pkg = require('../package.json');
    pkgRepo = normalizeRepo(pkg?.nookiUpdater?.repo, DEFAULT_REPO);
  } catch { /* fallback default */ }

  const updater = createAppUpdater({
    getAppDataDir: () => deps.appDataDir,
    getCurrentVersion: () => deps.app.getVersion(),
    getIsPackaged: () => deps.app.isPackaged === true,
    defaultRepo: pkgRepo,
    log: (...args) => deps.log?.(...args),
    onStatusChange: (snap) => {
      if (deps.mainWindow && !deps.mainWindow.isDestroyed()) {
        deps.mainWindow.webContents.send('app:updater-status', snap);
      }
    },
  });

  ipcMain.handle('app:updater-state', (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '更新状态请求来源无效。' };
    return { ok: true, state: updater.getState() };
  });

  ipcMain.handle('app:updater-config', (event, patch) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '更新设置请求来源无效。' };
    return updater.saveConfig(patch && typeof patch === 'object' ? patch : {});
  });

  ipcMain.handle('app:updater-check', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '检查更新请求来源无效。' };
    return updater.checkForUpdates();
  });

  ipcMain.handle('app:updater-download', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '下载更新请求来源无效。' };
    return updater.downloadUpdate();
  });

  ipcMain.handle('app:updater-cancel', (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '取消下载请求来源无效。' };
    return updater.cancelDownload();
  });

  ipcMain.handle('app:updater-install', async (event, opts) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '安装更新请求来源无效。' };
    const snap = updater.getState();
    const win = deps.mainWindow && !deps.mainWindow.isDestroyed() ? deps.mainWindow : undefined;
    const answer = await deps.dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['稍后安装', '立即退出并安装更新'],
      defaultId: 1,
      cancelId: 0,
      title: '安装「栖隅 · Nooki」更新',
      message: `准备安装新版本 v${snap.latestVersion || ''}`,
      detail: `${snap.verified ? `已完成 ${snap.verifyAlgorithm.toUpperCase()} 完整性校验。` : '提示：当前发行版未附带哈希清单，请确认来源可信。'}\n安装期间应用将自动退出并关闭本机服务，你的聊天记录、记忆、小镇存档与自定义头像将完整保留。`,
    });
    if (answer.response !== 1) {
      return { ok: true, canceled: true, state: updater.getState() };
    }
    const res = await updater.installDownloadedUpdate({ silent: opts?.silent === true });
    if (res.ok && res.launched) {
      deps.quitting = true;
      setTimeout(() => deps.app.quit(), 250);
    }
    return res;
  });

  ipcMain.handle('app:updater-open-release', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return false;
    const snap = updater.getState();
    const target = snap.releaseUrl || `https://github.com/${snap.config?.repo || pkgRepo}/releases`;
    if (!isAllowedRemoteUrl(target, false)) return false;
    await deps.shell.openExternal(target);
    return true;
  });

  // Non-blocking startup silent check (packaged builds by default, or whenever autoCheck is enabled)
  const startupTimer = setTimeout(() => {
    try {
      const cfg = updater.getConfig();
      if (cfg.autoCheck && deps.app.isPackaged === true) {
        void updater.checkForUpdates();
      }
    } catch { /* never break startup */ }
  }, 12000);
  startupTimer.unref?.();

  return updater;
}

module.exports = {
  DEFAULT_REPO,
  normalizeRepo,
  normalizeMirrorPrefix,
  applyMirrorUrl,
  parseSemver,
  compareSemver,
  sanitizeInstallerFilename,
  isAllowedRemoteUrl,
  normalizeManifest,
  readUpdaterConfig,
  writeUpdaterConfig,
  verifyFileDigest,
  createAppUpdater,
  registerUpdaterIpc,
};
