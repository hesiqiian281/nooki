'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

// 候选根目录不再写死。原来这里是一个绝对路径常量，导致：
//   - 复制出来的外壳永远过不了准入（process.resourcesPath/cwd 与常量比对）；
//   - "从 repo 重建的载荷能不能跑"根本无法验证。
// 现在从运行时推导：resourcesPath 必须是 <root>/bundle/win-unpacked/resources，
// 且这四级都是普通目录（非符号链接）。身份、标记、环境白名单、runId 形态仍然强制。
const MARKER = '--r47-dsh-daily';
const LEAVES = { APPDATA: 'appdata', HOME: 'home', LOCALAPPDATA: 'local',
  TEMP: 'temp', TMP: 'temp', USERPROFILE: 'home' };
const EXTRA_ENV = new Set(['COMSPEC', 'NUMBER_OF_PROCESSORS', 'OS', 'PATH', 'PATHEXT',
  'PROCESSOR_ARCHITECTURE', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'SYSTEMDRIVE', 'SYSTEMROOT', 'WINDIR', 'WHALE_DAILY_RUN']);
let admitted = null;

function plainDirectory(directory, create = false) {
  if (create) {
    try { fs.mkdirSync(directory); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const info = fs.lstatSync(directory);
  assert(info.isDirectory() && !info.isSymbolicLink() &&
    fs.realpathSync.native(directory).toLowerCase() === directory.toLowerCase(), 'daily_directory_invalid');
}

// 纯形状判定：给一个 resourcesPath，返回候选根目录；形状不对就抛。
function rootFromResourcesPath(resourcesPath) {
  assert(typeof resourcesPath === 'string' && path.isAbsolute(resourcesPath), 'daily_root_shape_invalid');
  const resources = path.resolve(resourcesPath);
  const unpacked = path.dirname(resources);
  const bundle = path.dirname(unpacked);
  const root = path.dirname(bundle);
  assert(path.basename(resources).toLowerCase() === 'resources'
    && path.basename(unpacked).toLowerCase() === 'win-unpacked'
    && path.basename(bundle).toLowerCase() === 'bundle', 'daily_root_shape_invalid');
  for (const dir of [root, bundle, unpacked, resources]) plainDirectory(dir);
  return root;
}

function prepareDailyDsh(app, metadata) {
  const verify = /^verify-(create|reopen|failure|tool|tool-reopen)$/.exec(process.env.WHALE_DAILY_RUN || '')?.[1] ?? null;
  const runId = process.env.WHALE_DAILY_RUN;
  const ROOT = rootFromResourcesPath(process.resourcesPath);
  const cwd = path.resolve(process.cwd());
  assert(!admitted && app.isPackaged && !app.isReady() && process.versions.electron === '44.4.5' &&
    metadata?.name === 'whalebuddy-r47-sticker-protocol' && metadata?.main === 'desktop/daily-release-launch.js' &&
    metadata?.whaleReleaseChannel === 'r47-sticker-protocol-v1' && metadata?.version === '0.1.3' &&
    (cwd.toLowerCase() === ROOT.toLowerCase()
      || cwd.toLowerCase().startsWith(ROOT.toLowerCase() + path.sep)) &&
    process.argv.at(-1) === MARKER &&
    (verify !== null || /^manual-[0-9]{3}$/.test(runId || '')), 'daily_entry_invalid');
  const allowedEnv = new Set([...EXTRA_ENV, ...Object.keys(LEAVES)]);
  assert(Object.keys(process.env).every(key => allowedEnv.has(key.toUpperCase())), 'daily_environment_invalid');
  const evidence = path.join(ROOT, 'runs', runId);
  const launcher = path.join(evidence, 'launcher');
  for (const dir of [ROOT, path.join(ROOT, 'runs'), evidence, launcher]) plainDirectory(dir);
  for (const [name, leaf] of Object.entries(LEAVES)) {
    const directory = path.join(launcher, leaf);
    assert(process.env[name] === directory, 'daily_environment_not_isolated');
    plainDirectory(directory);
  }
  const bootstrap = path.join(launcher, 'bootstrap-profile');
  plainDirectory(bootstrap);
  assert(process.argv.includes('--user-data-dir=' + bootstrap), 'daily_bootstrap_directory_invalid');
  const launchFile = path.join(evidence, 'launch.json');
  const launchInfo = fs.lstatSync(launchFile);
  assert(launchInfo.isFile() && launchInfo.nlink === 1 && launchInfo.size <= 8192 &&
    fs.realpathSync.native(launchFile).toLowerCase() === launchFile.toLowerCase(), 'daily_launcher_receipt_invalid');
  const launch = JSON.parse(fs.readFileSync(launchFile, 'utf8'));
  assert(launch.runId === runId && launch.verify === verify && launch.parentAdministrator === false &&
    launch.systemAccount === false && launch.parentIntegritySid === 'S-1-16-8192', 'daily_launcher_identity_invalid');

  const data = path.join(ROOT, verify ? 'synthetic-data' : 'data');
  const electron = path.join(data, 'electron');
  for (const dir of [data, electron, ...['profile', 'session', 'crash', 'logs'].map(leaf => path.join(electron, leaf))]) plainDirectory(dir, true);
  app.setName('鲸鱼娘 R47 · DSH 日用对话');
  app.setPath('userData', path.join(electron, 'profile'));
  app.setPath('sessionData', path.join(electron, 'session'));
  app.setPath('crashDumps', path.join(electron, 'crash'));
  app.setAppLogsPath(path.join(electron, 'logs'));
  app.disableHardwareAcceleration();
  for (const flag of ['disable-background-networking', 'disable-component-update', 'disable-sync',
    'disable-domain-reliability', 'dns-prefetch-disable', 'no-proxy-server']) app.commandLine.appendSwitch(flag);
  app.commandLine.appendSwitch('disable-features', 'MediaRouter');
  admitted = Object.freeze({ root: ROOT, data, evidence, verify });
}

function consumeDailyDsh() {
  const value = admitted;
  admitted = null;
  return value;
}

module.exports = Object.freeze({ prepareDailyDsh, consumeDailyDsh, rootFromResourcesPath });
