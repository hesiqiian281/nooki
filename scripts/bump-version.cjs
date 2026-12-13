'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CHANGELOG_TITLE = '# 变更记录';
const USAGE = '用法：node scripts/bump-version.cjs <major|minor|patch|X.Y.Z> [--dry-run]';
const STRICT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BUMP_KINDS = ['major', 'minor', 'patch'];

function parseVersion(value) {
  const matched = typeof value === 'string' ? STRICT_SEMVER.exec(value.trim()) : null;
  if (!matched) return null;
  return { major: Number(matched[1]), minor: Number(matched[2]), patch: Number(matched[3]) };
}

// patch 只进 patch 段：0.1.9 -> 0.1.10，1.9.9 -> 1.9.10。
function nextVersion(current, target) {
  const parsed = parseVersion(current);
  if (!parsed) throw new Error(`package.json 里的版本 "${current}" 不是严格的 X.Y.Z，请先手工改成 1.2.3 这种形式。`);
  const input = typeof target === 'string' ? target.trim() : '';
  if (!input) throw new Error(`缺少版本参数。${USAGE}`);
  if (BUMP_KINDS.includes(input)) {
    if (input === 'major') return `${parsed.major + 1}.0.0`;
    if (input === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`;
    return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  }
  const explicit = parseVersion(input);
  if (!explicit) throw new Error(`版本参数 "${input}" 不合法：只接受 major、minor、patch 或严格的 X.Y.Z。`);
  return `${explicit.major}.${explicit.minor}.${explicit.patch}`;
}

function formatDate(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function renderChangelogSection(version, date = new Date()) {
  return `## [${version}] - ${formatDate(date)}\n- 版本号更新为 ${version}。`;
}

function insertChangelogEntry(existing, section) {
  if (typeof existing !== 'string' || !existing.trim()) return `${CHANGELOG_TITLE}\n\n${section}\n`;
  const heading = /^# [^\n]*\n?/.exec(existing);
  if (!heading) return `${CHANGELOG_TITLE}\n\n${section}\n\n${existing.replace(/^\n+/, '')}`;
  const head = heading[0].endsWith('\n') ? heading[0] : `${heading[0]}\n`;
  const rest = existing.slice(heading[0].length).replace(/^\n+/, '');
  return rest ? `${head}\n${section}\n\n${rest}` : `${head}\n${section}\n`;
}

// 只替换顶层 version 的引号内容，其余字节（缩进、换行、字段顺序）原样保留。
function replaceVersionField(text, currentVersion, incomingVersion) {
  const lines = text.split('\n');
  const index = lines.findIndex(line => line.startsWith('  "version"'));
  const needle = '"' + currentVersion + '"';
  if (index < 0 || !lines[index].includes(needle)) {
    throw new Error(`package.json 里没有找到 "${currentVersion}" 版本的顶层 "version" 字段，未做任何修改。`);
  }
  lines[index] = lines[index].replace(needle, '"' + incomingVersion + '"');
  return lines.join('\n');
}

// npm 的 lockfile 也带着应用自身的版本号（顶层 version 与 packages[""] 两处）。bump 脚本
// 过去只改 package.json，于是 lock 一路落后；这里把这两处一起改，且只在能按原样复现格式
// 时才写回 —— 把整份 lock 重新排版会让真正的改动淹进全文件 diff。
function syncLockfile(lockPath, currentVersion, incomingVersion, dryRun, io = fs, expectedName = '') {
  if (!lockPath || !io.existsSync(lockPath)) return 'absent';
  const source = io.readFileSync(lockPath, 'utf8');
  let parsed = null;
  try { parsed = JSON.parse(source); } catch { return 'unreadable'; }
  const root = parsed && typeof parsed === 'object' ? parsed : null;
  if (!root) return 'unreadable';
  if (expectedName && root.name && root.name !== expectedName) return 'skipped';
  const entry = root.packages && typeof root.packages === 'object' ? root.packages[''] : null;
  const topStale = root.version === currentVersion;
  const entryStale = Boolean(entry) && entry.version === currentVersion;
  if (!topStale && !entryStale) return 'unchanged';
  if (JSON.stringify(JSON.parse(source), null, 2) + '\n' !== source) return 'skipped';
  if (topStale) root.version = incomingVersion;
  if (entryStale) entry.version = incomingVersion;
  if (!dryRun) io.writeFileSync(lockPath, JSON.stringify(root, null, 2) + '\n');
  return 'updated';
}
function main(argv = process.argv.slice(2), options = {}) {
  const packagePath = options.packagePath || path.join(ROOT, 'package.json');
  const changelogPath = options.changelogPath || path.join(ROOT, 'CHANGELOG.md');
  const lockPath = options.lockPath || path.join(ROOT, 'package-lock.json');
  const now = options.now || new Date();
  const unknownFlags = argv.filter(item => item.startsWith('--') && item !== '--dry-run');
  if (unknownFlags.length) throw new Error(`未知参数 ${unknownFlags.join(' ')}。${USAGE}`);
  const targets = argv.filter(item => !item.startsWith('--'));
  if (targets.length !== 1) throw new Error(`需要且只接受一个版本参数。${USAGE}`);
  const dryRun = argv.includes('--dry-run');
  const source = fs.readFileSync(packagePath, 'utf8');
  const currentVersion = JSON.parse(source).version;
  const incomingVersion = nextVersion(currentVersion, targets[0]);
  const nextSource = replaceVersionField(source, currentVersion, incomingVersion);
  const section = renderChangelogSection(incomingVersion, now);
  const previousChangelog = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : '';
  const changelogText = insertChangelogEntry(previousChangelog, section);
  const lockStatus = syncLockfile(lockPath, currentVersion, incomingVersion, dryRun, fs, JSON.parse(source).name || '');
  if (!dryRun) {
    fs.writeFileSync(packagePath, nextSource);
    fs.writeFileSync(changelogPath, changelogText);
  }
  return { currentVersion, incomingVersion, dryRun, section, changelogText, lockStatus };
}

if (require.main === module) {
  try {
    const result = main(process.argv.slice(2));
    console.log(`旧版本：${result.currentVersion}`);
    console.log(`新版本：${result.incomingVersion}`);
    console.log(result.dryRun ? '--dry-run：未写入 package.json 和 CHANGELOG.md' : '已更新 package.json 并写入 CHANGELOG.md');
    if (result.lockStatus === 'updated') console.log(result.dryRun ? '--dry-run：package-lock.json 也没写入' : '已同步 package-lock.json 里的版本号');
    else if (result.lockStatus === 'skipped') console.log('package-lock.json 的排版无法逐字复现，本次没有改它（请手工核对版本号）');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  BUMP_KINDS,
  CHANGELOG_TITLE,
  USAGE,
  formatDate,
  insertChangelogEntry,
  main,
  nextVersion,
  parseVersion,
  renderChangelogSection,
  replaceVersionField,
  syncLockfile,
};
