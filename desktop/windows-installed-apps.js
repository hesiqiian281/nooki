'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const { launchDescriptor } = require('./computer-app-catalog');

// Discovery metadata is not an identity or permission. Hash/PE/reparse checks
// are performed by the existing input-free native host when a user approves.
function normalizeInstalledApps(raw) {
  if (raw?.ok !== true || raw.truncated === true || !Array.isArray(raw.apps) || raw.apps.length > 256) return null;
  const result = [], seen = new Set();
  for (const row of raw.apps) {
    if (!row || Object.keys(row).some(key => !['name', 'imagePath', 'source'].includes(key))
        || !['app-paths', 'start-menu', 'uninstall-icon', 'desktop-shortcut'].includes(row.source) || typeof row.name !== 'string'
        || !row.name.trim() || row.name.length > 120 || /[\u0000-\u001f\u007f]/.test(row.name)
        || typeof row.imagePath !== 'string' || !/^[a-z]:\\/i.test(row.imagePath)
        || row.imagePath.length > 2048 || /[\u0000-\u001f\u007f"<>|?*]/.test(row.imagePath)
        || !/\.exe$/i.test(row.imagePath)
        || row.imagePath.slice(2).includes(':')
        || path.win32.normalize(row.imagePath).toLowerCase() !== row.imagePath.toLowerCase()) return null;
    if (!launchDescriptor({ imagePath: row.imagePath, imageSha256: '0'.repeat(64) })) continue;
    const key = row.imagePath.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key); result.push(Object.freeze({ ...row, name: row.name.trim() }));
  }
  return Object.freeze(result);
}
function readInstalledApps({ scriptPath = path.join(__dirname, 'windows-installed-apps.ps1'), signal,
  platform = process.platform, spawnImpl = spawn } = {}) {
  if (platform !== 'win32' || signal?.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    let child, timer, output = '', settled = false;
    const finish = value => { if (settled) return; settled = true; clearTimeout(timer);
      signal?.removeEventListener('abort', abort); resolve(value); };
    const abort = () => { child?.kill(); finish(null); };
    try { child = spawnImpl('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch { finish(null); return; }
    timer = setTimeout(abort, 8000); timer.unref?.();
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; if (Buffer.byteLength(output) > 1048576) abort(); });
    child.on('error', () => { child?.kill(); finish(null); });
    child.on('close', code => { if (settled) return;
      try { finish(code === 0 ? normalizeInstalledApps(JSON.parse(output.replace(/^\uFEFF/, '').trim())) : null); }
      catch { finish(null); }
    });
    if (signal?.aborted) abort();
  });
}
module.exports = { normalizeInstalledApps, readInstalledApps };
