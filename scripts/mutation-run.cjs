#!/usr/bin/env node
'use strict';

// 变异测试台：在 git worktree 副本里按 AST 自动改坏一个源文件、跑定向测试、看谁没红。
// 目的不是覆盖率，而是把「改坏了测试也不红」这类盲区量出来：恒真断言、只比结构的等价性 diff、
// 只改了日志文案的伪改动，都会在存活变异体里现形。
//
// 为什么必须用 AST：正则改源码会把注释、字符串、正则字面量一起改掉，产出的"变异体"有一部分
// 根本不是代码，存活率就没有意义。这里只用 espree 定位替换区间，替换时按字节拼接原始 Buffer
// （源码里有中文注释，字符偏移和字节偏移不等，见 byteOffset）。
//
// 三条硬约束（都是踩过的坑）：
// 1. 绝不在主工作树上写文件。变异只发生在 git worktree 副本里，node_modules 用 junction 链进去；
//    链不上就报错退出，不许靠"副本里没有依赖"静默降级成一堆假红。
// 2. 每个变异体跑完必须逐字节还原，并比 sha256。还原不成功就立刻中止并打印现场，
//    因为下一次变异是在被改坏的源码上做的，后面的结论全部作废。
// 3. 结束前断言副本 git status --porcelain 为空，否则报「副本被污染」并非零退出。
//
// 中断：SIGINT/SIGTERM 会杀子进程并还原。但 Windows 上 kill('SIGINT') 对原生 node 子进程是
// 硬终止，处理器不一定跑得到，所以每个变异体写盘前先落一份 journal + 原文备份，
// 下次启动先按 journal 把副本修回来，不会在脏副本上继续跑。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const DEFAULT_MAP = path.join(__dirname, 'mutation-map.json');
const DEFAULT_WORKTREE = path.join('.runtime-cache', 'mut-worktree');
const REPORT_JSON = 'mutation-report.json';
const REPORT_MD = 'mutation-report.md';
const JOURNAL = 'mut-journal.json';
const SYNC_MANIFEST = 'mut-sync.json';
const TICK = String.fromCharCode(96);

const COMPARISON_SWAP = Object.freeze({
  '===': '!==', '!==': '===', '==': '!=', '!=': '==', '<': '<=', '<=': '<', '>': '>=', '>=': '>',
});
const LOGICAL_SWAP = Object.freeze({ '&&': '||', '||': '&&' });
const ALL_OPERATORS = Object.freeze(['comparison', 'logical', 'boolean', 'number', 'unary-not', 'return-bool', 'string']);
const DEFAULT_OPERATORS = Object.freeze(ALL_OPERATORS.filter((name) => name !== 'string'));

// 纯日志判定的白名单：只有这些调用名算"改了也看不出来"。
const LOG_CALLEES = new Set([
  'console.log', 'console.info', 'console.warn', 'console.error', 'console.debug', 'console.trace', 'console.table',
  'log', 'logInfo', 'logWarn', 'logError', 'logDebug', 'trace', 'debug', 'warn', 'info', 'error',
]);
const WALK_SKIP_KEYS = new Set(['parent', 'range', 'loc', 'start', 'end', 'raw', 'comments', 'tokens', 'regex']);
const STATEMENT_KINDS = /(?:Statement|Declaration)$/;
const CJK = /[\u4e00-\u9fff]/;
const SAFE_UNARY_ARGUMENTS = new Set(['Identifier', 'MemberExpression', 'CallExpression', 'ChainExpression',
  'Literal', 'UnaryExpression', 'NewExpression', 'ThisExpression']);

let activeChild = null;
let currentMutation = null;
let interruptedBy = null;

function log(message) { process.stdout.write(message + '\n'); }
function warn(message) { process.stderr.write(message + '\n'); }
function nowIso() { return new Date().toISOString(); }
function sha256(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex'); }
function slash(value) { return String(value).split(path.sep).join('/'); }
function samePath(a, b) { return path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase(); }
function winPath(value) { return String(value).replace(/\//g, '\\'); }
function codeSpan(text) { return TICK + String(text) + TICK; }

class CommandError extends Error {
  constructor(message, exitCode) { super(message); this.exitCode = exitCode || 1; }
}

function fail(message, code = 1) { throw new CommandError(message, code); }

// ---------------------------------------------------------------- 文件

function atomicWriteFile(target, content) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = target + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, content);
  fs.renameSync(temp, target);
}

function isLink(target) {
  try { return fs.lstatSync(target).isSymbolicLink(); } catch { return false; }
}

// 删目录时绝不能顺着 node_modules junction 把主工作树的依赖删掉。
function removeLink(linkPath) {
  try { fs.rmdirSync(linkPath); return; } catch { /* junction 有时只能 unlink */ }
  try { fs.unlinkSync(linkPath); } catch { /* 已经不在了 */ }
}

function safeRemoveTree(target) {
  if (!fs.existsSync(target) && !isLink(target)) return;
  if (isLink(target)) { removeLink(target); return; }
  const link = path.join(target, 'node_modules');
  if (isLink(link)) removeLink(link);
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}

function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) if (text[index] === '\n') starts.push(index + 1);
  return starts;
}

function locate(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid] <= offset) low = mid; else high = mid - 1;
  }
  return { line: low + 1, column: offset - starts[low] + 1 };
}

// ---------------------------------------------------------------- git

function git(args, settings = {}) {
  const { cwd, allowFailure = false } = settings;
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw new CommandError('git ' + args.join(' ') + ' 启动失败：' + result.error.message);
  const stdout = (result.stdout || '').trim();
  const stderr = (result.stderr || '').trim();
  if (result.status !== 0 && !allowFailure) {
    throw new CommandError('git ' + args.join(' ') + ' 退出码 ' + result.status + '\n' + stderr);
  }
  return { status: result.status, stdout, stderr };
}

// 不能 trim：git status --porcelain 的第一行以状态里的空格开头，trim 会把路径整体左移一位。
function gitRaw(args, settings = {}) {
  const { cwd } = settings;
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw new CommandError('git ' + args.join(' ') + ' 启动失败：' + result.error.message);
  if (result.status !== 0) {
    throw new CommandError('git ' + args.join(' ') + ' 退出码 ' + result.status + '\n' + (result.stderr || '').trim());
  }
  return result.stdout || '';
}

function isRegisteredWorktree(worktreePath) {
  if (!fs.existsSync(worktreePath)) return false;
  const inside = git(['rev-parse', '--is-inside-work-tree'], { cwd: worktreePath, allowFailure: true });
  if (inside.status !== 0 || inside.stdout !== 'true') return false;
  const top = git(['rev-parse', '--show-toplevel'], { cwd: worktreePath, allowFailure: true });
  return top.status === 0 && samePath(top.stdout, worktreePath);
}

function ensureWorktree(repoRoot, worktreePath) {
  if (samePath(repoRoot, worktreePath)) fail('--workdir 不能是主工作树本身');
  if (isRegisteredWorktree(worktreePath)) return { created: false };
  if (fs.existsSync(worktreePath)) {
    log('副本路径存在但不是有效 worktree，先清掉：' + worktreePath);
    safeRemoveTree(worktreePath);
    git(['worktree', 'prune'], { cwd: repoRoot, allowFailure: true });
  }
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  git(['worktree', 'add', '--detach', worktreePath, 'HEAD'], { cwd: repoRoot });
  if (!isRegisteredWorktree(worktreePath)) fail('git worktree add 之后副本仍不可用：' + worktreePath);
  return { created: true };
}

function ensureNodeModulesLink(repoRoot, worktreePath) {
  const target = path.join(repoRoot, 'node_modules');
  const probe = path.join(target, 'espree', 'package.json');
  if (!fs.existsSync(probe)) fail('主工作树里没有 node_modules/espree：先 npm ci，否则副本跑不了测试');

  const linkPath = path.join(worktreePath, 'node_modules');
  const linked = path.join(linkPath, 'espree', 'package.json');
  if (fs.existsSync(linked)) return { created: false };
  if (fs.existsSync(linkPath) || isLink(linkPath)) safeRemoveTree(linkPath);

  const attempts = [];
  try {
    fs.symlinkSync(target, linkPath, 'junction');
  } catch (error) {
    attempts.push('fs.symlinkSync(junction): ' + error.message);
  }
  if (!fs.existsSync(linked)) {
    const result = spawnSync('cmd.exe', ['/d', '/s', '/c', 'mklink', '/J', winPath(linkPath), winPath(target)], { encoding: 'utf8', windowsHide: true });
    attempts.push('mklink /J: exit ' + result.status + ' ' + String(result.stdout || '').trim() + String(result.stderr || '').trim());
  }
  if (!fs.existsSync(linked)) {
    fail('副本里的 node_modules junction 建不起来（不做降级，否则测试会整体假红）：\n  ' + attempts.join('\n  '));
  }
  return { created: true };
}

function worktreeStatus(worktreePath) {
  return git(['status', '--porcelain'], { cwd: worktreePath, allowFailure: true }).stdout;
}

// ---------------------------------------------------------------- 同步未提交改动

// 副本 checkout 自 HEAD，主工作树里没提交的改动对副本完全不可见。日常里这是致命的：刚把测试断言
// 改强、还没提交就去跑变异测试，工具会按 HEAD 的旧测试给出「这条仍然存活」的假结论。所以默认把这
// 些改动搬进副本（--sync-dirty），跑完再把副本推回 HEAD，并对主树每个被同步文件比 sha256 证明没写主树。
function listDirtyEntries(repoRoot) {
  const output = gitRaw(['status', '--porcelain', '-z', '--untracked-files=all'], { cwd: repoRoot });
  const tokens = output.split('\0');
  const entries = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    // 形如 "XY <path>"，X/Y 各自可能是空格，所以不能用 trim 过的输出切第 3 位。
    const parsed = /^([ MADRCU?!]{2}) (.+)$/s.exec(token);
    if (!parsed) {
      fail('看不懂 git status --porcelain -z 的这一行，不敢猜：' + JSON.stringify(token), 4);
    }
    const code = parsed[1];
    const entry = { code, path: slash(parsed[2]) };
    if (code[0] === 'R' || code[0] === 'C') {
      // -z 下 rename/copy 是两条路径紧挨着：先新路径，后原路径。
      entry.origPath = slash(tokens[index + 1] || '');
      index += 1;
    }
    entries.push(entry);
  }
  return entries;
}

function skipInSync(file) {
  if (!file) return true;
  const parts = slash(file).split('/');
  return parts.includes('.runtime-cache') || parts.includes('node_modules') || parts.includes('.git');
}

function syncManifestPath(reportDir) { return path.join(reportDir, SYNC_MANIFEST); }

function writeSyncManifest(reportDir, payload) {
  atomicWriteFile(syncManifestPath(reportDir), JSON.stringify(payload, null, 2) + '\n');
}

function readSyncManifest(reportDir) {
  try { return JSON.parse(fs.readFileSync(syncManifestPath(reportDir), 'utf8')); } catch { return null; }
}

function clearSyncManifest(reportDir) {
  try { fs.rmSync(syncManifestPath(reportDir), { force: true }); } catch { /* 已经不在了 */ }
}

function shortSha(value) { return value ? value.slice(0, 12) + '…' : '不存在'; }

function assertInsideWorktree(worktreePath, filePath) {
  const root = path.resolve(worktreePath).toLowerCase();
  const target = path.resolve(filePath).toLowerCase();
  if (target !== root && !target.startsWith(root + path.sep)) {
    fail('拒绝写副本之外的路径（绝不允许写主工作树）：' + filePath, 4);
  }
}

function pruneEmptyDirs(root, start) {
  let current = start;
  while (current && !samePath(current, root) && fs.existsSync(current) && fs.readdirSync(current).length === 0) {
    fs.rmdirSync(current);
    current = path.dirname(current);
  }
}

function fileShaIfPresent(filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;
  return sha256(fs.readFileSync(filePath));
}

function describeChange(code) {
  if (code === '??') return '未跟踪，复制进副本';
  if (code.includes('D')) return '主树已删除，副本里也删掉';
  if (code[0] === 'A') return '已暂存新增，复制进副本';
  return '已跟踪改动，按主树内容覆盖副本';
}

function applySyncDirty({ repoRoot, worktreePath, reportDir }) {
  const dirty = listDirtyEntries(repoRoot)
    .filter((entry) => !skipInSync(entry.path) && (!entry.origPath || !skipInSync(entry.origPath)));
  const records = dirty.map((entry) => {
    const mainPath = path.join(repoRoot, entry.path);
    const buffer = fs.existsSync(mainPath) && fs.statSync(mainPath).isFile() ? fs.readFileSync(mainPath) : null;
    return {
      path: entry.path,
      code: entry.code,
      change: entry.code === '??' ? 'untracked' : (entry.code.includes('D') ? 'deleted' : (entry.code[0] === 'A' ? 'added' : 'tracked')),
      origPath: entry.origPath || null,
      mainSha256: buffer ? sha256(buffer) : null,
      bytes: buffer ? buffer.length : 0,
      buffer,
    };
  });
  const entries = records.map((record) => ({
    path: record.path, code: record.code, change: record.change,
    origPath: record.origPath, mainSha256: record.mainSha256, bytes: record.bytes,
  }));
  // 先落清单再动副本：万一被硬终止，下一次启动能按清单把副本推回 HEAD。
  writeSyncManifest(reportDir, { worktree: worktreePath, entries });
  for (const record of records) {
    const target = path.join(worktreePath, record.path);
    assertInsideWorktree(worktreePath, target);
    if (record.change === 'deleted') {
      fs.rmSync(target, { force: true });
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, record.buffer);
      if (fileShaIfPresent(target) !== record.mainSha256) {
        fail('同步进副本之后内容与主工作树对不上：' + record.path, 4);
      }
    }
    if (record.origPath) fs.rmSync(path.join(worktreePath, record.origPath), { force: true });
  }
  return { enabled: true, mode: 'worktree', entries };
}

function undoSyncedTree({ repoRoot, worktreePath, reportDir, sync }) {
  const entries = (sync && sync.entries) || [];
  if (entries.length) {
    git(['checkout', '--', '.'], { cwd: worktreePath });
    for (const entry of entries) {
      if (entry.change === 'tracked' || entry.change === 'deleted') continue;
      const target = path.join(worktreePath, entry.path);
      assertInsideWorktree(worktreePath, target);
      fs.rmSync(target, { force: true });
      pruneEmptyDirs(worktreePath, path.dirname(target));
    }
  }
  const dirty = worktreeStatus(worktreePath);
  if (dirty) {
    fail('同步进来的改动撤不干净，副本仍是脏的：\n  ' + dirty.split('\n').join('\n  ') +
      '\n清掉办法：git worktree remove --force "' + worktreePath + '" 之后重跑', 4);
  }
  const touched = entries.filter((entry) => fileShaIfPresent(path.join(repoRoot, entry.path)) !== entry.mainSha256);
  if (touched.length) {
    fail('主工作树里的文件在本次运行期间变了（这个工具不该写主树；若同时有别的进程/代理在编辑这些文件也会命中）：\n  ' +
      touched.map((entry) => entry.path + '：同步时 ' + shortSha(entry.mainSha256) + ' → 收尾 ' +
        shortSha(fileShaIfPresent(path.join(repoRoot, entry.path)))).join('\n  '), 4);
  }
  clearSyncManifest(reportDir);
  return { undone: entries.length };
}

function repairLeftoverSync(worktreePath, reportDir) {
  const manifest = readSyncManifest(reportDir);
  if (!manifest || !Array.isArray(manifest.entries)) { clearSyncManifest(reportDir); return { repaired: false }; }
  log('上次运行把 ' + manifest.entries.length + ' 个未提交改动同步进了副本，先把副本推回 HEAD…');
  git(['checkout', '--', '.'], { cwd: worktreePath });
  for (const entry of manifest.entries) {
    if (entry.change === 'tracked' || entry.change === 'deleted') continue;
    const target = path.join(worktreePath, entry.path);
    assertInsideWorktree(worktreePath, target);
    fs.rmSync(target, { force: true });
    pruneEmptyDirs(worktreePath, path.dirname(target));
  }
  const dirty = worktreeStatus(worktreePath);
  if (dirty) {
    fail('按上次的同步清单撤不干净：\n  ' + dirty.split('\n').join('\n  ') +
      '\n清掉办法：git worktree remove --force "' + worktreePath + '" 之后重跑', 4);
  }
  clearSyncManifest(reportDir);
  clearJournal(reportDir);
  log('副本已推回 HEAD');
  return { repaired: true };
}

// ---------------------------------------------------------------- 运行锁

// 两个 run 同时用同一份副本会互相把对方的变异/还原当成"污染"，结论全废；同步改动之后更是如此。
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return Boolean(error) && error.code === 'EPERM'; }
}

// 锁挂在副本旁边而不是报告目录：--report-dir 不同也挡不住两个 run 抢同一份副本。
function acquireLock(worktreePath) {
  const file = worktreePath.replace(/[\\/]+$/, '') + '.lock';
  if (fs.existsSync(file)) {
    let info = null;
    try { info = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 内容坏了按残留处理 */ }
    if (info && pidAlive(info.pid)) {
      fail('另一次变异测试还没结束（锁文件 ' + file + '，pid ' + info.pid + '，' + info.startedAt + '）：\n  ' +
        (info.command || '') + '\n确认没人在跑之后删掉它再重试：rm "' + file + '"');
    }
    warn('清掉上次残留的锁（pid ' + (info ? info.pid : '未知') + ' 已经不在了）：' + file);
  }
  atomicWriteFile(file, JSON.stringify({ pid: process.pid, startedAt: nowIso(), command: process.argv.slice(2).join(' ') }, null, 2) + '\n');
  return file;
}

function releaseLock(file) {
  if (!file) return;
  try { fs.rmSync(file, { force: true }); } catch { /* 已经不在了 */ }
}

// ---------------------------------------------------------------- journal

function journalPath(reportDir) { return path.join(reportDir, JOURNAL); }

function writeJournal(reportDir, entry) { atomicWriteFile(journalPath(reportDir), JSON.stringify(entry, null, 2) + '\n'); }

function readJournal(reportDir) {
  try { return JSON.parse(fs.readFileSync(journalPath(reportDir), 'utf8')); } catch { return null; }
}

function clearJournal(reportDir) {
  try { fs.rmSync(journalPath(reportDir), { force: true }); } catch { /* 已经不在了 */ }
}

function repairDirtyWorktree(worktreePath, reportDir) {
  const dirty = worktreeStatus(worktreePath);
  if (!dirty) return { repaired: false };
  const lines = dirty.split('\n').map((line) => line.trim()).filter(Boolean);
  const journal = readJournal(reportDir);
  const single = lines.length === 1 && journal && lines[0].endsWith(journal.relativeFile);
  if (!single) {
    fail('副本里有未预期的改动，拒绝在脏副本上变异：\n  ' + lines.join('\n  ') +
      '\n清掉办法：git worktree remove --force "' + worktreePath + '" 之后重跑');
  }
  const backup = fs.readFileSync(journal.backupPath);
  if (sha256(backup) !== journal.sha256Before) fail('journal 备份本身校验不过，无法安全修复：' + journal.backupPath);
  fs.writeFileSync(path.join(worktreePath, journal.relativeFile), backup);
  const after = worktreeStatus(worktreePath);
  if (after) fail('按 journal 修复后副本仍然脏：\n  ' + after.split('\n').join('\n  '));
  clearJournal(reportDir);
  log('上次被硬中断留下的改动已按 journal 逐字节还原：' + journal.relativeFile + '（sha256 ' + journal.sha256Before.slice(0, 12) + '…）');
  return { repaired: true };
}

// ---------------------------------------------------------------- AST 与变异体

function loadEspree() {
  try {
    return require('espree');
  } catch (error) {
    return fail('require("espree") 失败（变异体只能来自 AST，不允许退回正则）：' + error.message);
  }
}

function parseSource(espree, source, file) {
  const bom = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const body = bom ? source.slice(1) : source;
  try {
    const ast = espree.parse(body, { ecmaVersion: 'latest', sourceType: 'script', range: true, loc: true, comment: true });
    return { ast, offsetShift: bom };
  } catch (error) {
    return fail('无法用 espree 解析 ' + file + '：' + error.message);
  }
}

function walk(node, ancestors, visit) {
  visit(node, ancestors);
  ancestors.push(node);
  for (const key of Object.keys(node)) {
    if (WALK_SKIP_KEYS.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) if (child && typeof child.type === 'string') walk(child, ancestors, visit);
    } else if (value && typeof value.type === 'string') {
      walk(value, ancestors, visit);
    }
  }
  ancestors.pop();
}

function enclosingStatement(ancestors) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    if (STATEMENT_KINDS.test(ancestors[index].type)) return ancestors[index];
  }
  return null;
}

function calleeText(node) {
  if (!node) return '';
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
    return calleeText(node.object) + '.' + node.property.name;
  }
  return '';
}

// 等价变异体嫌疑：改了但测试不可能看出差别。只认两种最硬的形态，宁缺勿滥。
function judgeEquivalent(node, ancestors, source) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index];
    if (ancestor.type !== 'CallExpression') continue;
    if (LOG_CALLEES.has(calleeText(ancestor.callee))) {
      return { suspected: true, reason: '所在调用是纯日志（' + calleeText(ancestor.callee) + '）' };
    }
    break;
  }
  const literal = node.type === 'Literal' && (typeof node.value === 'number' || typeof node.value === 'string');
  if (literal) {
    const statement = enclosingStatement(ancestors);
    if (statement && statement.type === 'ExpressionStatement') {
      const text = source.slice(statement.range[0], statement.range[1]);
      if (CJK.test(text) && !/[=<>!]=|&&|\|\||^\s*if\s*\(/.test(text)) {
        return { suspected: true, reason: '中文文案字面量（纯提示文字）' };
      }
    }
  }
  return { suspected: false, reason: '' };
}

function isBooleanReturn(argument) {
  if (!argument) return false;
  if (argument.type === 'LogicalExpression') return true;
  if (argument.type === 'BinaryExpression') return Boolean(COMPARISON_SWAP[argument.operator]);
  if (argument.type === 'CallExpression') return calleeText(argument.callee) === 'Boolean';
  return false;
}

function collectMutants(input) {
  const { source, file, operators } = input;
  const espree = loadEspree();
  const parsed = parseSource(espree, source, file);
  const starts = lineStarts(source);
  const enabled = new Set(operators);
  const mutants = [];
  const seen = new Set();

  const push = (operator, range, from, to, node, ancestors) => {
    if (from === to) return;
    const start = range[0] + parsed.offsetShift;
    const end = range[1] + parsed.offsetShift;
    const spot = locate(starts, start);
    const key = file + '|' + spot.line + '|' + spot.column + '|' + operator;
    if (seen.has(key)) return;
    seen.add(key);
    const lineStart = starts[spot.line - 1];
    const lineEnd = spot.line < starts.length ? starts[spot.line] - 2 : source.length;
    const withinLine = start >= lineStart && end <= lineEnd + 1;
    const originalLine = source.slice(lineStart, lineEnd + 1).replace(/\r$/, '');
    const mutatedLine = withinLine
      ? (source.slice(lineStart, start) + to + source.slice(end, lineEnd + 1)).replace(/\r$/, '')
      : null;
    const equivalent = judgeEquivalent(node, ancestors, source);
    mutants.push({
      file, line: spot.line, column: spot.column, operator, from, to,
      range: [start, end],
      originalLine: originalLine.trim(),
      mutatedLine: mutatedLine === null ? null : mutatedLine.trim(),
      equivalentSuspect: equivalent.suspected,
      equivalentReason: equivalent.reason,
    });
  };

  // 运算符本身不是独立节点：用 left.end..right.start 之间的原文定位，
  // 这样 " === " 这种带空格的写法能原样保留空白。
  const swapOperator = (node, table, operatorName, ancestors) => {
    const between = source.slice(node.left.range[1], node.right.range[0]);
    const index = between.indexOf(node.operator);
    if (index === -1) return;
    const absolute = node.left.range[1] + index;
    push(operatorName, [absolute, absolute + node.operator.length], node.operator, table[node.operator], node, ancestors);
  };

  walk(parsed.ast, [], (node, ancestors) => {
    if (enabled.has('comparison') && node.type === 'BinaryExpression' && COMPARISON_SWAP[node.operator]) {
      swapOperator(node, COMPARISON_SWAP, 'comparison', ancestors);
    }
    if (enabled.has('logical') && node.type === 'LogicalExpression' && LOGICAL_SWAP[node.operator]) {
      swapOperator(node, LOGICAL_SWAP, 'logical', ancestors);
    }
    if (enabled.has('boolean') && node.type === 'Literal' && typeof node.value === 'boolean') {
      const text = source.slice(node.range[0], node.range[1]);
      push('boolean', node.range, text, text === 'true' ? 'false' : 'true', node, ancestors);
    }
    if (enabled.has('number') && node.type === 'Literal' && typeof node.value === 'number' && Number.isFinite(node.value)) {
      const text = source.slice(node.range[0], node.range[1]);
      push('number', node.range, text, String(node.value + 1), node, ancestors);
    }
    if (enabled.has('unary-not') && node.type === 'UnaryExpression' && node.operator === '!') {
      // 只拆裸的 !x：!(a || b) 拆掉会改优先级，产出的就不是"保守"变异体了。
      if (SAFE_UNARY_ARGUMENTS.has(node.argument.type)) {
        const argument = source.slice(node.argument.range[0], node.argument.range[1]);
        push('unary-not', node.range, source.slice(node.range[0], node.range[1]), argument, node, ancestors);
      }
    }
    if (enabled.has('return-bool') && node.type === 'ReturnStatement' && isBooleanReturn(node.argument)) {
      const text = source.slice(node.argument.range[0], node.argument.range[1]);
      push('return-bool', node.argument.range, text, '!(' + text + ')', node, ancestors);
    }
    if (enabled.has('string') && node.type === 'Literal' && typeof node.value === 'string') {
      const parent = ancestors[ancestors.length - 1];
      const directive = parent && parent.type === 'ExpressionStatement' && parent.directive;
      const required = parent && parent.type === 'CallExpression' && calleeText(parent.callee) === 'require';
      if (!directive && !required) {
        const text = source.slice(node.range[0], node.range[1]);
        push('string', node.range, text, node.value === '' ? '"mutant"' : '""', node, ancestors);
      }
    }
  });

  return mutants;
}

// ---------------------------------------------------------------- 跑测试

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  try { process.kill(-pid, 'SIGKILL'); } catch { /* 进程组已经不在了 */ }
}

function parseFailCount(text) {
  let max = null;
  for (const match of text.matchAll(/^ℹ fail (\d+)$/gm)) max = Math.max(max === null ? -1 : max, Number(match[1]));
  if (max !== null) return max;
  for (const match of text.matchAll(/^# fail (\d+)$/gm)) max = Math.max(max === null ? -1 : max, Number(match[1]));
  if (max !== null) return max;
  return (text.match(/^✖ /gm) || []).length;
}

function extractFirstFailure(text) {
  const tap = text.match(/^not ok \d+ - (.+)$/m);
  if (tap) return tap[1].trim();
  const spec = text.match(/^\s*✖ (.+?)(?:\s+\(\d+(?:\.\d+)?ms\))?\s*$/m);
  if (spec) return spec[1].trim();
  return '';
}

function headLines(text, limit) {
  return String(text || '').split('\n').slice(0, limit).join('\n').trimEnd();
}

function testEnvironment() {
  const env = { ...process.env };
  const nodeDir = path.dirname(process.execPath);
  const parts = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const lower = parts.map((item) => item.toLowerCase());
  if (!lower.includes(nodeDir.toLowerCase())) parts.unshift(nodeDir);
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0';
  if (!lower.includes(powershell.toLowerCase()) && fs.existsSync(powershell)) parts.push(powershell);
  env.PATH = parts.join(path.delimiter);
  return env;
}

function runTests(spec) {
  const { cwd, tests, timeoutMs, env } = spec;
  return new Promise((resolve) => {
    const started = Date.now();
    const args = ['--test', ...tests];
    const child = spawn(process.execPath, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    activeChild = child;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const cap = 4 * 1024 * 1024;
    child.stdout.on('data', (chunk) => { if (stdout.length < cap) stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { if (stderr.length < cap) stderr += chunk.toString('utf8'); });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
      setTimeout(() => { if (!settled) { try { child.kill('SIGKILL'); } catch { /* 已经退出 */ } } }, 3000).unref();
    }, timeoutMs);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeChild = null;
      resolve({ code: result.code, signal: result.signal, error: result.error,
        args, durationMs: Date.now() - started, stdout, stderr, timedOut, timeoutMs });
    };
    child.on('error', (error) => finish({ code: null, signal: null, error: error.message }));
    child.on('close', (code, signal) => finish({ code, signal, error: null }));
  });
}

function classifyTestRun(run) {
  const combined = run.stdout + '\n' + run.stderr;
  const failCount = parseFailCount(combined);
  const killedBy = extractFirstFailure(run.stdout) || extractFirstFailure(run.stderr);
  const base = {
    durationMs: run.durationMs,
    exitCode: run.code,
    signal: run.signal,
    failCount,
    killedBy,
    stderrHead: headLines(run.stderr || (run.error ? run.error : ''), 20),
    stdoutTail: headLines(run.stdout.split('\n').slice(-8).join('\n'), 8),
  };
  if (run.error) return { ...base, status: 'error', note: run.error };
  if (run.timedOut) return { ...base, status: 'timeout', note: '超过 ' + run.timeoutMs + 'ms 未结束，按 killed 计' };
  if (run.code === 0 && failCount === 0) return { ...base, status: 'survived', note: '' };
  if (run.code !== 0 || failCount > 0) {
    return { ...base, status: 'killed', note: run.code === 0 ? '退出码 0 但报告 fail ' + failCount : '退出码 ' + run.code };
  }
  return { ...base, status: 'error', note: '既不是绿也不是红：退出码 ' + run.code + '，fail ' + failCount };
}

// ---------------------------------------------------------------- 写盘 / 还原

// 源码里有中文注释，字符偏移不等于字节偏移：切 Buffer 必须先换算。
function byteOffset(text, charOffset) { return Buffer.byteLength(text.slice(0, charOffset), 'utf8'); }

function applyEdit(buffer, source, start, end, replacement) {
  const head = byteOffset(source, start);
  const tail = byteOffset(source, end);
  return Buffer.concat([buffer.subarray(0, head), Buffer.from(replacement, 'utf8'), buffer.subarray(tail)]);
}

function restoreOriginal(reportDir) {
  if (!currentMutation) return null;
  const { filePath, buffer, sha256Before } = currentMutation;
  currentMutation = null;
  fs.writeFileSync(filePath, buffer);
  const after = fs.readFileSync(filePath);
  const actual = sha256(after);
  if (actual !== sha256Before || after.length !== buffer.length) {
    const limit = Math.min(after.length, buffer.length);
    let divergence = -1;
    for (let index = 0; index < limit; index += 1) if (after[index] !== buffer[index]) { divergence = index; break; }
    if (divergence === -1 && after.length !== buffer.length) divergence = limit;
    warn('现场：文件 ' + filePath);
    warn('  期望 sha256 ' + sha256Before + '，长度 ' + buffer.length);
    warn('  实际 sha256 ' + actual + '，长度 ' + after.length);
    warn('  第一个不同字节的偏移 ' + divergence);
    fail('逐字节还原失败，立刻中止（副本可能已经不干净）：' + filePath, 3);
  }
  clearJournal(reportDir);
  return actual;
}

async function runOneMutant(context) {
  const { mutant, reportDir, timeoutMs, env, tests, worktreePath } = context;
  const filePath = path.join(worktreePath, mutant.file);
  const buffer = mutant.buffer;
  const source = mutant.source;
  const sha256Before = sha256(buffer);
  const backupPath = path.join(reportDir, 'mut-backups', mutant.file.replace(/[\\/]/g, '_') + '.' + sha256Before.slice(0, 12) + '.orig');
  if (!fs.existsSync(backupPath)) atomicWriteFile(backupPath, buffer);

  const mutated = applyEdit(buffer, source, mutant.range[0], mutant.range[1], mutant.to);
  currentMutation = { filePath, buffer, sha256Before };
  writeJournal(reportDir, {
    file: mutant.file, relativeFile: mutant.file, worktree: worktreePath,
    backupPath, sha256Before, operator: mutant.operator, line: mutant.line, startedAt: nowIso(),
  });
  assertInsideWorktree(worktreePath, filePath);
  fs.writeFileSync(filePath, mutated);
  const sha256Mutated = sha256(fs.readFileSync(filePath));
  if (sha256Mutated === sha256Before) {
    restoreOriginal(reportDir);
    fail('变异体写盘后 sha256 与原始一致，说明替换区间没命中：' + mutant.file + ':' + mutant.line, 7);
  }
  try {
    const run = await runTests({ cwd: worktreePath, tests, timeoutMs, env });
    const verdict = classifyTestRun(run);
    const sha256After = restoreOriginal(reportDir);
    return {
      ...mutant,
      tests,
      buffer: undefined,
      source: undefined,
      status: verdict.status,
      note: verdict.note,
      killedBy: verdict.killedBy,
      durationMs: verdict.durationMs,
      exitCode: verdict.exitCode,
      signal: verdict.signal,
      failCount: verdict.failCount,
      stderrHead: verdict.stderrHead,
      sha256_before: sha256Before,
      sha256_after: sha256After === null ? sha256Before : sha256After,
      sha256_mutated: sha256Mutated,
    };
  } finally {
    restoreOriginal(reportDir);
  }
}

// ---------------------------------------------------------------- 报告

// resume 键必须带列号：同一行同一算子可能有多个位置（desktop/computer-window-target.js 第 33 行就有 3 个 ||），
// 只按「行号+算子」记会把还没跑的那几个一起当成已完成跳过。列号缺失的旧报告退回到行号+算子。
function resumeKey(entry) {
  return entry.file + '|' + entry.line + '|' + (entry.column == null ? '*' : entry.column) + '|' + entry.operator;
}

function computeTotals(rows) {
  const totals = { total: rows.length, killed: 0, survived: 0, timeout: 0, error: 0, equivalentSuspects: 0 };
  for (const row of rows) {
    totals[row.status] = (totals[row.status] || 0) + 1;
    if (row.status === 'survived' && row.equivalentSuspect) totals.equivalentSuspects += 1;
  }
  totals.realSurvivors = totals.survived - totals.equivalentSuspects;
  const rate = (value) => (totals.total === 0 ? '0.0' : ((value / totals.total) * 100).toFixed(1));
  totals.survivalRate = rate(totals.survived);
  totals.realSurvivalRate = rate(totals.realSurvivors);
  return totals;
}

function sortRows(rows) {
  return rows.slice().sort((a, b) => (a.file === b.file
    ? (a.line - b.line || a.column - b.column || String(a.operator).localeCompare(String(b.operator)))
    : String(a.file).localeCompare(String(b.file))));
}

function groupByFile(rows) {
  const groups = new Map();
  for (const row of sortRows(rows)) {
    if (!groups.has(row.file)) groups.set(row.file, []);
    groups.get(row.file).push(row);
  }
  return groups;
}

function describeTestedTree(report) {
  if (report.testedTree === 'worktree') {
    const count = report.sync && report.sync.entries ? report.sync.entries.length : 0;
    return '工作树（含 ' + count + ' 个未提交改动，跑之前已同步进副本）';
  }
  return 'HEAD（--no-sync-dirty：主工作树里未提交的改动没进副本）';
}

function describeRowTree(row) {
  if (row.testedTree === 'worktree') return '工作树（含未提交改动）';
  if (row.testedTree === 'head') return 'HEAD';
  return '未记录（旧报告）';
}

function renderMarkdown(report) {
  const lines = [];
  const totals = report.totals;
  lines.push('# 变异测试报告');
  lines.push('');
  lines.push('- 生成时间：' + report.generatedAt);
  lines.push('- 仓库：' + report.repoRoot);
  lines.push('- 副本：' + report.worktree);
  lines.push('- 命令：' + report.command);
  lines.push('- 算子：' + report.options.operators.join(', '));
  lines.push('- 每个变异体超时 ' + report.options.timeoutMs + 'ms；--max-mutants ' + report.options.maxMutants +
    '；seed ' + (report.options.seed === null ? '未打乱（按源码顺序）' : report.options.seed + '（稳定打乱）'));
  lines.push('- 本次测的是：' + describeTestedTree(report));
  if (report.baseline) {
    lines.push('- 基线（未变异的副本）：' + (report.baseline.ok ? '绿' : '红') + '，' + report.baseline.durationMs + 'ms');
  }
  lines.push('- 副本 git status --porcelain：' + (report.worktreeClean === null || report.worktreeClean === undefined
    ? '未检查（这条报告是运行途中写的）'
    : (report.worktreeClean ? '空（已逐字节复原并推回 HEAD）' : '非空')));
  lines.push('');

  if (report.sync && report.sync.enabled) {
    lines.push('## 同步进副本的未提交改动（' + report.sync.entries.length + '）');
    lines.push('');
    lines.push('副本 checkout 自 HEAD；下面这些主工作树里未提交的改动在跑基线与变异之前被搬进了副本，跑完已推回 HEAD。' +
      '报告里的结论对它们生效，而不是对 HEAD 生效。');
    lines.push('');
    if (!report.sync.entries.length) {
      lines.push('主工作树本来就没有未提交改动。');
    }
    for (const entry of report.sync.entries) {
      lines.push('- ' + codeSpan(entry.code + ' ' + entry.path) + '（' + describeChange(entry.code) +
        '，主树 sha256 ' + shortSha(entry.mainSha256) + '）');
    }
    lines.push('');
  }

  const survivors = report.mutants.filter((row) => row.status === 'survived' && !row.equivalentSuspect);
  const suspects = report.mutants.filter((row) => row.status === 'survived' && row.equivalentSuspect);
  const timeouts = report.mutants.filter((row) => row.status === 'timeout');
  const errors = report.mutants.filter((row) => row.status === 'error');

  const section = (title, subtitle, rows, extra) => {
    lines.push('## ' + title + '（' + rows.length + '）');
    lines.push('');
    if (subtitle) { lines.push(subtitle); lines.push(''); }
    if (rows.length === 0) { lines.push('无。'); lines.push(''); return; }
    for (const [file, group] of groupByFile(rows)) {
      lines.push('### ' + file + ' — ' + group.length + ' 个');
      lines.push('');
      group.forEach((row, index) => {
        lines.push((index + 1) + '. ' + codeSpan(row.file + ':' + row.line + ':' + row.column) +
          ' 算子 ' + codeSpan(row.operator) + '：' + codeSpan(row.from) + ' → ' + codeSpan(row.to));
        lines.push('   - 原行：' + codeSpan(row.originalLine));
        lines.push('   - 变异后：' + (row.mutatedLine === null
          ? '跨行替换，' + codeSpan(row.from) + ' → ' + codeSpan(row.to)
          : codeSpan(row.mutatedLine)));
        lines.push('   - 本次跑的测试：' + (row.tests || []).join(', '));
        lines.push('   - 测的是：' + describeRowTree(row));
        lines.push('   - ' + extra(row));
        lines.push('');
      });
    }
  };

  section('存活的变异体（疑似真覆盖洞）',
    '这些变异体改坏了代码但测试仍然全绿：要么没有测试覆盖到，要么断言形同虚设。',
    survivors,
    (row) => '证据：退出码 ' + row.exitCode + '，fail ' + row.failCount + '，' + row.durationMs + 'ms；sha256 前后一致 ' + String(row.sha256_before).slice(0, 12) + '…');
  section('等价变异体嫌疑（纯日志/纯文案，不算覆盖洞）',
    '这些变异体只改了日志或提示文案，测试不红是合理的；单独归组，不混进上面的覆盖洞。',
    suspects,
    (row) => '判定理由：' + (row.equivalentReason || '纯日志/纯文案') + '；' + row.durationMs + 'ms');
  section('超时（按 killed 计）',
    '超时说明这次改动确实改变了行为，只是慢到撞上上限。',
    timeouts,
    (row) => row.note + '；' + row.durationMs + 'ms');
  section('错误（判不出绿/红的状态）', '', errors, (row) => row.note);

  lines.push('## 总计');
  lines.push('');
  lines.push('总变异体数 ' + totals.total + '；存活 ' + totals.survived + '（存活率 ' + totals.survivalRate +
    '%），其中疑似真覆盖洞 ' + totals.realSurvivors + '（真存活率 ' + totals.realSurvivalRate +
    '%）、等价变异体嫌疑 ' + totals.equivalentSuspects + '；被杀 ' + totals.killed + '（含超时 ' +
    totals.timeout + '）；错误 ' + totals.error + '。');
  lines.push('');
  lines.push('## 判定口径与已知盲区');
  lines.push('');
  lines.push('- 本次测的是' + (report.testedTree === 'worktree'
    ? '工作树（含未提交改动）'
    : 'HEAD（主工作树里未提交的改动没进副本，报告可能落后于本地测试）') + '。');
  lines.push('- 判红：子进程退出码非零，或输出里 fail 计数 > 0；判绿：退出 0 且 fail 0。超时单独记成 timeout，按 killed 算（慢到撞上限说明行为确实被改到了）。');
  lines.push('- 等价嫌疑只认两种看得准的情形：变异落在只有日志/提示文案的调用实参里，或变异的字符串字面量本身就是中文文案。其余一律按真覆盖洞报，宁可虚高也不误判。');
  lines.push('- 已知抓不到、会让存活数虚高的等价类（读报告时要自己打折）：');
  lines.push('  1. 守卫链里的 `||` → `&&`：`!a || !b` 在合法 fixture 下左侧恒 false，短路后两侧都是 false，行为不变；只有 fixture 出现「左侧 false、右侧 true」才分得开。');
  lines.push('  2. 落在永不执行分支里的比较运算符互换。');
  lines.push('  3. 数值加减 1 落在没有边界用例的容差/截断常量上——这是真覆盖洞，但危害可能很小。');
  lines.push('- 没做的算子：整条语句删除、方法调用删除、整个条件取反、默认参数替换、模板字符串插值改动、对象/数组元素删除。');
  lines.push('');
  return lines.join('\n');
}

function buildReport(context) {
  return {
    version: 1,
    generatedAt: nowIso(),
    startedAt: context.startedAt,
    repoRoot: context.repoRoot,
    worktree: context.worktree,
    command: context.command,
    options: context.options,
    testedTree: context.sync && context.sync.enabled ? 'worktree' : 'head',
    sync: context.sync || null,
    baseline: context.baseline,
    mutants: sortRows(context.rows),
    totals: computeTotals(context.rows),
    worktreeClean: context.worktreeClean === undefined ? null : context.worktreeClean,
  };
}

function writeReports(reportDir, context) {
  const report = buildReport(context);
  atomicWriteFile(path.join(reportDir, REPORT_JSON), JSON.stringify(report, null, 2) + '\n');
  atomicWriteFile(path.join(reportDir, REPORT_MD), renderMarkdown(report));
  return report;
}

// ---------------------------------------------------------------- 参数

function parseArgs(argv) {
  const options = {
    sources: [], tests: [], map: DEFAULT_MAP, workdir: null, timeoutMs: 60000, maxMutants: 60,
    seed: null, resume: false, operators: DEFAULT_OPERATORS.slice(), reportDir: null,
    baseline: true, selfCheck: false, list: false, help: false, syncDirty: true,
  };
  const positive = (value, flag) => {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) fail(flag + ' 需要一个正数，收到 ' + value);
    return number;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (!raw.startsWith('--')) { options.sources.push(raw); continue; }
    const equals = raw.indexOf('=');
    const flag = equals === -1 ? raw : raw.slice(0, equals);
    const inline = equals === -1 ? null : raw.slice(equals + 1);
    const read = () => {
      if (inline !== null && inline !== '') return { value: inline, next: index };
      const value = argv[index + 1];
      if (value === undefined) fail(flag + ' 需要一个值');
      return { value, next: index + 1 };
    };
    if (flag === '--tests') {
      const item = read();
      options.tests.push(...item.value.split(',').map((each) => each.trim()).filter(Boolean));
      index = item.next;
    } else if (flag === '--map' || flag === '--workdir' || flag === '--report-dir') {
      const item = read();
      if (flag === '--map') options.map = path.resolve(item.value);
      else if (flag === '--workdir') options.workdir = item.value;
      else options.reportDir = item.value;
      index = item.next;
    } else if (flag === '--timeout' || flag === '--max-mutants') {
      const item = read();
      if (flag === '--timeout') options.timeoutMs = positive(item.value, flag);
      else options.maxMutants = positive(item.value, flag);
      index = item.next;
    } else if (flag === '--seed') {
      const item = read();
      if (!/^\d+$/.test(item.value)) fail('--seed 需要非负整数，收到 ' + item.value);
      options.seed = Number(item.value);
      index = item.next;
    } else if (flag === '--operators') {
      const item = read();
      const list = item.value.split(',').map((each) => each.trim()).filter(Boolean);
      const unknown = list.filter((each) => !ALL_OPERATORS.includes(each));
      if (unknown.length) fail('未知算子：' + unknown.join(', ') + '（可用：' + ALL_OPERATORS.join(', ') + '）');
      if (!list.length) fail('--operators 不能为空');
      options.operators = list;
      index = item.next;
    } else if (flag === '--resume') options.resume = true;
    else if (flag === '--list' || flag === '--dry-run') options.list = true;
    else if (flag === '--self-check') options.selfCheck = true;
    else if (flag === '--no-baseline') options.baseline = false;
    else if (flag === '--sync-dirty') options.syncDirty = true;
    else if (flag === '--no-sync-dirty') options.syncDirty = false;
    else if (flag === '--help' || flag === '-h') options.help = true;
    else fail('未知参数：' + flag + '（--help 看用法）');
  }
  return options;
}

function printUsage() {
  log([
    '用法：node scripts/mutation-run.cjs [源文件…] [选项]',
    '',
    '  --tests a,b,c      显式指定要跑的测试文件（对本次所有源文件生效）',
    '  --map <path>       源文件 → 测试文件的固定映射，默认 scripts/mutation-map.json',
    '  --workdir <path>   副本位置，默认 .runtime-cache/mut-worktree',
    '  --report-dir <p>   报告目录，默认 .runtime-cache',
    '  --timeout <ms>     每个变异体的测试超时，默认 60000',
    '  --max-mutants <n>  本次最多跑多少个变异体，默认 60',
    '  --seed <n>         按种子稳定打乱顺序（可复现）',
    '  --resume           读上一份报告，跳过已完成的行号+算子组合',
    '  --operators <list> 收窄算子：' + ALL_OPERATORS.join(', ') + '（默认不含 string）',
    '  --sync-dirty       把主工作树里未提交的改动同步进副本再跑（默认开，跳过 .runtime-cache/ 与 node_modules/）',
    '  --no-sync-dirty    只测 HEAD：主树未提交的改动不进副本（旧行为，会给出「仍然存活」的假结论）',
    '  --no-baseline      跳过副本上的绿基线检查（不建议）',
    '  --list             只列出变异体，不跑测试',
    '  --self-check       自检：算子覆盖、写盘/还原、等价判定',
  ].join('\n'));
}

function loadMap(mapPath) {
  if (!fs.existsSync(mapPath)) return { map: {}, excluded: {} };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  } catch (error) {
    return fail('映射文件不是合法 JSON：' + mapPath + '：' + error.message);
  }
  const table = parsed.map && typeof parsed.map === 'object' ? parsed.map : parsed;
  const excluded = parsed.excluded && typeof parsed.excluded === 'object' ? parsed.excluded : {};
  const map = {};
  for (const [key, value] of Object.entries(table)) {
    if (key.startsWith('_') || key === 'excluded') continue;
    if (!Array.isArray(value)) fail('映射条目必须是数组：' + key);
    map[slash(key)] = value.map(slash);
  }
  return { map, excluded };
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleStable(rows, seed) {
  const random = mulberry32(seed);
  const copy = rows.slice();
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const pick = Math.floor(random() * (index + 1));
    const swap = copy[index];
    copy[index] = copy[pick];
    copy[pick] = swap;
  }
  return copy;
}

// ---------------------------------------------------------------- 自检

function runSelfCheck() {
  const problems = [];
  const sample = [
    'const a = 1;',
    "if (a === 2 && a < 5) console.log(a, 'x');",
    'function showN(v) { console.log(v, 42); }',
    'function f(x) { if (!x) return false; return x > 3 ? true : false; }',
    'function g(a, b) { return a === b; }',
    'function h(a, b) { return a && b; }',
  ].join('\n');
  const withAll = collectMutants({ source: sample, file: 'self.js', operators: ALL_OPERATORS.slice() });
  const seen = new Set(withAll.map((row) => row.operator));
  for (const operator of ALL_OPERATORS) if (!seen.has(operator)) problems.push('算子没有产出变异体：' + operator);
  if (withAll.some((row) => row.from === row.to)) problems.push('存在 from === to 的变异体');
  if (withAll.some((row) => row.range[0] >= row.range[1])) problems.push('存在空替换区间');
  if (!withAll.every((row) => row.line >= 1 && row.column >= 1)) problems.push('行列号非法');
  const logged = withAll.find((row) => row.operator === 'number' && row.from === '42');
  if (!logged || !logged.equivalentSuspect) problems.push('console.log 实参里的数字没被判定成等价嫌疑');
  const inTest = withAll.find((row) => row.operator === 'number' && row.from === '5');
  if (!inTest || inTest.equivalentSuspect) problems.push('if 条件里的数字被误判成等价嫌疑');
  const real = withAll.find((row) => row.operator === 'comparison' && row.originalLine.includes('return a === b'));
  if (!real || real.equivalentSuspect) problems.push('真实比较被误判成等价嫌疑');

  // 写盘 → 还原的字节级往返：样本故意带中文，改的是中文之后的位置，能抓到字符/字节偏移算错。
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mutation-selfcheck-'));
  const file = path.join(directory, 'sample.js');
  const original = Buffer.from('const 中文标签 = 1;\nif (value === 2) { logIt(); }\n', 'utf8');
  fs.writeFileSync(file, original);
  const before = sha256(fs.readFileSync(file));
  const text = fs.readFileSync(file, 'utf8');
  const probes = collectMutants({ source: text, file: 'probe.js', operators: ['comparison'] });
  if (probes.length !== 1) problems.push('自检样本应产出 1 个比较变异体，实际 ' + probes.length);
  if (probes.length === 1) {
    fs.writeFileSync(file, applyEdit(original, text, probes[0].range[0], probes[0].range[1], probes[0].to));
    if (sha256(fs.readFileSync(file)) === before) problems.push('故意写坏之后 sha256 竟然没变');
    fs.writeFileSync(file, original);
    if (sha256(fs.readFileSync(file)) !== before) problems.push('还原后 sha256 与原始不一致（多字节偏移算错）');
  }
  fs.rmSync(directory, { recursive: true, force: true });

  if (problems.length) {
    warn('自检失败（' + problems.length + '）：');
    for (const problem of problems) warn('  ' + problem);
    return 1;
  }
  log('自检通过：算子 ' + ALL_OPERATORS.join('/') + ' 都有产出，' + withAll.length +
    ' 个样本变异体，写盘/还原 sha256 一致，等价判定与行列号可用。');
  return 0;
}

// ---------------------------------------------------------------- 主流程

function readPreviousReport(reportDir) {
  const file = path.join(reportDir, REPORT_JSON);
  if (!fs.existsSync(file)) return { rows: [], exists: false };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return fail('上一份报告不是合法 JSON，无法 resume：' + file + '：' + error.message);
  }
  const rows = Array.isArray(parsed.mutants) ? parsed.mutants : [];
  return {
    exists: true,
    rows: rows.filter((row) => row && row.file && row.line && row.operator && ['killed', 'survived', 'timeout', 'error'].includes(row.status)),
  };
}

function installSignalHandlers(getReportDir) {
  const handler = (signal) => {
    if (interruptedBy) return;
    interruptedBy = signal;
    warn('\n收到 ' + signal + '：先杀子进程再还原文件…');
    if (activeChild) killTree(activeChild.pid);
    try { restoreOriginal(getReportDir()); } catch (error) { warn(String(error && error.message ? error.message : error)); }
    process.exit(130);
  };
  process.on('SIGINT', () => handler('SIGINT'));
  process.on('SIGTERM', () => handler('SIGTERM'));
  process.on('SIGHUP', () => handler('SIGHUP'));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) { printUsage(); return 0; }
  if (options.selfCheck) return runSelfCheck();

  const repoRoot = git(['rev-parse', '--show-toplevel'], { cwd: process.cwd() }).stdout;
  if (!repoRoot) fail('当前目录不在 git 仓库里');
  const reportDir = options.reportDir ? path.resolve(repoRoot, options.reportDir) : path.join(repoRoot, '.runtime-cache');
  const worktreePath = options.workdir ? path.resolve(repoRoot, options.workdir) : path.join(repoRoot, DEFAULT_WORKTREE);
  fs.mkdirSync(reportDir, { recursive: true });
  installedReportDir = reportDir;
  const lockFile = acquireLock(worktreePath);

  let sync = { enabled: false, mode: 'head', entries: [] };
  let tornDown = false;
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    if (sync.enabled) {
      undoSyncedTree({ repoRoot, worktreePath, reportDir, sync });
      log('收尾：副本推回 HEAD（撤掉同步进来的 ' + sync.entries.length + ' 个改动）；主工作树每个被同步文件的 sha256 与同步时一致');
    } else {
      const dirty = worktreeStatus(worktreePath);
      if (dirty) {
        warn('副本被污染（不是我们写入/还原的那份路径改出来的）：');
        warn('  ' + dirty.split('\n').join('\n  '));
        fail('副本 git status --porcelain 非空', 4);
      }
    }
  };
  // fail() 抛出的路径走不到正常收尾，用 exit 钩子兜底：同步进副本的改动必须在这里撤掉。
  process.on('exit', () => {
    if (!tornDown) {
      try { teardown(); } catch (error) { warn('收尾还原失败：' + (error && error.message ? error.message : error)); }
    }
    releaseLock(lockFile);
  });

  const loaded = loadMap(options.map);
  const sources = (options.sources.length ? options.sources : Object.keys(loaded.map)).map(slash);
  if (!sources.length) fail('没有源文件：给位置参数或在 --map 里配好映射');

  const plan = sources.map((file) => {
    if (!fs.existsSync(path.join(repoRoot, file))) fail('源文件不存在：' + file);
    const tests = (options.tests.length ? options.tests : loaded.map[file] || []).map(slash);
    if (!tests.length) {
      fail('没有测试映射：' + file + '\n请用 --tests 显式指定，或把它写进 ' +
        slash(path.relative(repoRoot, options.map)) + '（测试选择靠显式映射，不靠猜）');
    }
    for (const test of tests) if (!fs.existsSync(path.join(repoRoot, test))) fail('测试文件不存在：' + test);
    return { file, tests };
  });
  for (const [name, note] of Object.entries(loaded.excluded)) log('映射说明：' + name + ' —— ' + note);

  const worktree = ensureWorktree(repoRoot, worktreePath);
  log('副本：' + worktreePath + (worktree.created ? '（新建）' : '（复用）'));
  const link = ensureNodeModulesLink(repoRoot, worktreePath);
  log('node_modules junction：' + (link.created ? '新建' : '已存在') + ' → ' + slash(path.join(repoRoot, 'node_modules')));
  repairLeftoverSync(worktreePath, reportDir);
  repairDirtyWorktree(worktreePath, reportDir);
  if (options.syncDirty) {
    sync = applySyncDirty({ repoRoot, worktreePath, reportDir });
    log('同步未提交改动：' + sync.entries.length + ' 个（主工作树 → 副本；跳过 .runtime-cache/ 与 node_modules/）');
    for (const entry of sync.entries) log('  ' + entry.code + ' ' + entry.path + ' —— ' + describeChange(entry.code));
    if (!sync.entries.length) log('  （主工作树没有未提交改动，本次等同于测 HEAD）');
  } else {
    log('未同步未提交改动（--no-sync-dirty）：本次测的是 HEAD，主树里改过还没提交的测试不会生效');
  }

  const env = testEnvironment();
  const allTests = [...new Set(plan.flatMap((item) => item.tests))];

  let baseline = null;
  if (options.baseline) {
    log('基线：先在副本里跑一遍没变异的测试（' + allTests.length + ' 个文件）…');
    const run = await runTests({ cwd: worktreePath, tests: allTests, timeoutMs: options.timeoutMs * 2, env });
    const verdict = classifyTestRun(run);
    baseline = {
      ok: verdict.status === 'survived', status: verdict.status, durationMs: verdict.durationMs,
      failCount: verdict.failCount, tests: allTests, stderrHead: verdict.stderrHead,
    };
    if (!baseline.ok) {
      warn('基线不是绿的（' + verdict.status + '，fail ' + verdict.failCount + '），先修测试再谈变异：');
      warn(headLines(run.stdout, 30));
      fail('副本上的原始代码跑测试就不绿，任何变异体的结论都不可信', 5);
    }
    log('基线绿：' + verdict.durationMs + 'ms');
  }

  const collected = [];
  for (const item of plan) {
    const buffer = fs.readFileSync(path.join(worktreePath, item.file));
    const source = buffer.toString('utf8');
    const mutants = collectMutants({ source, file: item.file, operators: options.operators });
    for (const mutant of mutants) collected.push({ ...mutant, tests: item.tests, buffer, source });
    log('收集：' + item.file + ' → ' + mutants.length + ' 个变异体（算子 ' +
      options.operators.join('/') + '，测试 ' + item.tests.length + ' 个）');
  }
  if (!collected.length) fail('没有产出任何变异体：检查 --operators 与源文件');

  const previous = options.resume ? readPreviousReport(reportDir) : { rows: [], exists: false };
  const done = new Set(previous.rows.map(resumeKey));
  const pending = collected.filter((mutant) => !done.has(resumeKey(mutant)));
  const skipped = collected.length - pending.length;
  const ordered = options.seed === null ? pending : shuffleStable(pending, options.seed);
  const selected = ordered.slice(0, options.maxMutants);

  log('变异体：共 ' + collected.length + ' 个；上一份报告里已完成 ' + (options.resume ? previous.rows.length : 0) +
    ' 条 → 跳过已完成 ' + skipped + ' 个；本次计划执行 ' + selected.length + ' 个' +
    (options.seed === null ? '' : '（seed ' + options.seed + ' 稳定打乱）'));
  if (options.list) {
    for (const mutant of selected) {
      log('  ' + mutant.file + ':' + mutant.line + ':' + mutant.column + '  ' + mutant.operator + '  ' +
        mutant.from + ' → ' + mutant.to + (mutant.equivalentSuspect ? '  [等价嫌疑]' : ''));
    }
    teardown();
    return 0;
  }

  const context = {
    startedAt: nowIso(), repoRoot, worktree: worktreePath,
    command: 'node ' + slash(path.relative(repoRoot, __filename)) + ' ' + process.argv.slice(2).join(' '),
    options: {
      operators: options.operators, timeoutMs: options.timeoutMs, maxMutants: options.maxMutants,
      seed: options.seed, resume: options.resume, syncDirty: options.syncDirty,
    },
    sync, baseline, rows: previous.rows.slice(),
  };

  let index = 0;
  for (const mutant of selected) {
    index += 1;
    const row = await runOneMutant({
      mutant, reportDir, timeoutMs: options.timeoutMs, env, tests: mutant.tests, worktreePath,
    });
    row.testedTree = sync.enabled ? 'worktree' : 'head';
    context.rows.push(row);
    writeReports(reportDir, context);
    const mark = row.status === 'survived' ? (row.equivalentSuspect ? '存活(等价嫌疑)' : '存活') : row.status;
    log('[' + index + '/' + selected.length + '] ' + mutant.file + ':' + mutant.line + ':' + mutant.column + ' ' +
      mutant.operator + ' ' + mutant.from + ' → ' + mutant.to + '  ⇒ ' + mark + '  ' + row.durationMs + 'ms' +
      (row.killedBy ? '  ✖ ' + row.killedBy.slice(0, 70) : ''));
    if (interruptedBy) break;
  }

  teardown();
  context.worktreeClean = true;
  const report = writeReports(reportDir, context);
  log('');
  log('副本 git status --porcelain：空（每个变异体都逐字节还原并比过 sha256）');
  log('本次执行 ' + selected.length + ' 个；resume 跳过已完成 ' + skipped + ' 个；报告累计 ' + report.totals.total + ' 个');
  log('存活 ' + report.totals.survived + '（存活率 ' + report.totals.survivalRate + '%），其中疑似真覆盖洞 ' +
    report.totals.realSurvivors + '、等价嫌疑 ' + report.totals.equivalentSuspects + '；被杀 ' +
    report.totals.killed + '（含超时 ' + report.totals.timeout + '）；错误 ' + report.totals.error);
  log('报告：' + slash(path.relative(repoRoot, path.join(reportDir, REPORT_JSON))) + ' / ' +
    slash(path.relative(repoRoot, path.join(reportDir, REPORT_MD))));
  return 0;
}

let installedReportDir = path.join(process.cwd(), '.runtime-cache');

if (require.main === module) {
  installSignalHandlers(() => installedReportDir);
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    if (error && error.exitCode) {
      warn('失败：' + error.message);
      process.exitCode = error.exitCode;
    } else {
      warn('未预期的错误：' + (error && error.stack ? error.stack : String(error)));
      process.exitCode = 6;
    }
  });
}

module.exports = {
  parseArgs, collectMutants, applyEdit, classifyTestRun, parseFailCount, extractFirstFailure,
  computeTotals, renderMarkdown, shuffleStable, judgeEquivalent, resumeKey, loadMap,
};
