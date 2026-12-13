'use strict';
// 载荷冒烟：把"从 repo 打出来的 asar"塞进一份硬链接复制的外壳里启动，看应用能不能真的起来。
//
// 为什么用 source-launch.js 当入口：日用 DSH 通道的准入（admission.cjs:32-33）把
// process.resourcesPath 与 process.cwd() 死钉在候选自己的绝对路径上，复制出来的外壳永远过不了。
// 所以这里验证的是"载荷本身能不能加载"（ui/desktop/preload/main 全在里面），不是日用通道。
//
// 用法：node scripts\smoke-daily-payload.cjs [--shipped <candidate>] [--keep]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const asar = require('@electron/asar');
const policy = require('./lib/payload-policy.cjs');

const repo = path.resolve(__dirname, '..');
const DEFAULT_SHIPPED = path.join(repo, '.runtime-cache', 'r47-dsh-daily-turns-plugin-status-20261120');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function linkTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name), target = path.join(to, entry.name);
    if (entry.isDirectory()) { linkTree(source, target); continue; }
    try { fs.linkSync(source, target); } catch { fs.copyFileSync(source, target); }
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? path.resolve(argv[i + 1]) : null; };
  const shipped = arg('--shipped') || DEFAULT_SHIPPED;
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const out = path.join(repo, 'build', 'daily-smoke-' + stamp);
  const shellSource = path.join(shipped, 'bundle', 'win-unpacked');
  const shippedStage = path.join(shipped, 'bundle', 'stage');
  if (!fs.existsSync(shellSource)) throw Error('shell_missing: ' + shellSource);
  if (fs.existsSync(out)) throw Error('output_exists: ' + out);

  // 1) 打一份冒烟 asar：payload 与产品一致，但入口换成 source-launch.js（不走日用准入）
  const stage = path.join(out, 'stage');
  for (const rel of policy.repoPayload(repo)) {
    const target = path.join(stage, rel.split('/').join(path.sep));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(repo, rel.split('/').join(path.sep)), target);
  }
  const identity = JSON.parse(fs.readFileSync(path.join(shippedStage, 'package.json'), 'utf8'));
  identity.main = 'desktop/source-launch.js';
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(identity, null, 2) + '\n');
  const smokeAsar = path.join(out, 'app.asar');
  await asar.createPackage(stage, smokeAsar);

  // 2) 硬链接复制外壳（不占空间、不动原候选），再把 app.asar 换成我们的
  const shell = path.join(out, 'bundle', 'win-unpacked');
  linkTree(shellSource, shell);
  fs.rmSync(path.join(shell, 'resources', 'app.asar'));
  fs.copyFileSync(smokeAsar, path.join(shell, 'resources', 'app.asar'));

  // 3) 启动并观察
  const exe = path.join(shell, 'WhaleBuddyDaily.exe');
  const log = path.join(out, 'smoke.log');
  const fd = fs.openSync(log, 'w');
  const env = { ...process.env, ELECTRON_ENABLE_LOGGING: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-smoke-'));
  const child = spawn(exe, ['--user-data-dir=' + userData, '--enable-logging=stderr', '--v=1'], { cwd: shell, stdio: ['ignore', fd, fd], env });
  let exited = null;
  child.on('exit', (code, signal) => { exited = { code, signal }; });
  await wait(18000);
  let title = '';
  try {
    title = execFileSync('powershell', ['-NoProfile', '-Command',
      'Get-Process -Id ' + child.pid + ' -ErrorAction SilentlyContinue | ForEach-Object { $_.MainWindowTitle }'],
      { encoding: 'utf8' }).trim();
  } catch {}
  const alive = exited === null;
  if (alive) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }
  await wait(2500);
  try { fs.closeSync(fd); } catch {}
  const logText = fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean);
  // 应用自己的 desktop.log 比 stderr 有用：main.js 把启动阶段写在那里
  let appLog = [];
  try {
    const candidateLog = path.join(userData, 'desktop.log');
    if (fs.existsSync(candidateLog)) appLog = fs.readFileSync(candidateLog, 'utf8').split(/\r?\n/).filter(Boolean).slice(-8);
  } catch {}
  const summary = {
    out, aliveAfter18s: alive, exit: exited, windowTitle: title,
    asarBytes: fs.statSync(smokeAsar).size, shellFiles: policy.walk(shell, shell).length,
    logLines: logText.length, logTail: logText.slice(-10), appLog,
  };
  fs.writeFileSync(path.join(out, 'smoke-result.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log('out=' + out);
  console.log('aliveAfter18s=' + alive + '  exit=' + JSON.stringify(exited) + '  windowTitle=[' + title + ']');
  console.log('logTail:\n' + summary.logTail.join('\n'));
  if (summary.appLog.length) console.log('appDesktopLog:\n' + summary.appLog.join('\n'));
  if (!alive) { console.error('SMOKE_EXITED_EARLY'); process.exit(1); }
  console.log('SMOKE_OK');
}

main().catch(error => { console.error(String((error && error.message) || error)); process.exit(2); });
