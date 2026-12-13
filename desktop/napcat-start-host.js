'use strict';
const { createNapCatManagedLaunch } = require('./napcat-managed-launch');
const REVIEWED_DIR = 'D:\\chengku2\\codexxm\\qq-deepseek-bot\\napcat';
// Only process names and listening ports; never windows, command lines or account data.
const PROBE = "$ErrorActionPreference='Stop'; $p=@(Get-Process -Name QQ,QQNT,NapCatWinBootMain -ErrorAction SilentlyContinue); $t=@(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -in @(6099,3001) }); if($p.Count -or $t.Count){'busy'}else{'clear'}";
function preflight(spawn, path, systemRoot) {
  return new Promise(resolve => {
    let done = false, output = '', child;
    const finish = clear => { if (done) return; done = true; clearTimeout(timer); resolve({ clear }); };
    const stop = () => { try { child?.kill?.(); } catch { /* only our bounded probe */ } };
    const timer = setTimeout(() => { stop(); finish(false); }, 8000);
    try {
      child = spawn(path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', PROBE],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      child.stdout.on('data', bytes => { output += bytes.toString(); if (output.length > 128) { stop(); finish(false); } });
      child.once('error', () => finish(false));
      child.once('close', code => finish(code === 0 && output.trim() === 'clear'));
    } catch { finish(false); }
  });
}
function createNapcatStartHost({ fs, path, spawn, dialog, parent, currentDir, enabled, systemRoot }) {
  let launcher = null, disposed = false;
  const eligible = () => enabled() === true && path.normalize(currentDir() || '').toLowerCase() === path.normalize(REVIEWED_DIR).toLowerCase();
  const status = () => ({ ok: true, eligible: eligible(), ...(launcher?.status() || { state: 'idle', attempt: 0 }) });
  async function start() {
    if (disposed || !eligible()) return { ok: false, code: 'not_eligible' };
    if (!launcher) launcher = createNapCatManagedLaunch({ fs, path, spawn,
      launcherPath: path.join(REVIEWED_DIR, 'launcher-user.bat'), configDir: path.join(REVIEWED_DIR, 'config'),
      preflight: async () => !disposed && eligible() ? preflight(spawn, path, systemRoot) : { clear: false },
      confirm: async () => {
        const win = parent(); if (!win || win.isDestroyed() || win.isVisible?.() === false) return false;
        const reply = await dialog.showMessageBox(win, { type: 'question', title: '后台启动现有 NapCat',
          message: '启动你已关联的 NapCat？',
          detail: '仅启动已核对的 launcher-user.bat，隐藏命令行窗口；QQ 登录窗口可能出现。不会更改配置或接管已运行的 QQ。退出工作台不会主动关闭 QQ。本次仅尝试一次。',
          buttons: ['取消', '启动'], defaultId: 0, cancelId: 0, noLink: true });
        return !disposed && eligible() && !win.isDestroyed() && win.isVisible?.() !== false && parent() === win && reply.response === 1;
      },
    });
    return launcher.start();
  }
  return { status, start, dispose() { disposed = true; return launcher?.dispose(); } };
}
module.exports = { createNapcatStartHost, preflight, REVIEWED_DIR };
