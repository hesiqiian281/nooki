'use strict';

// 把已经发出去的安装包收进 release-archive/<版本>/，并写清单（大小 + sha256）。
// 归档目录被 .gitignore 的 release-*/ 覆盖：二进制不进仓库，清单与说明留在 docs/。

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SETUP_PATTERN = /^(.+?)\s+Setup\s+(\d+\.\d+\.\d+)\.exe$/i;
const INSTALLER_DIR = /^release-installer-/;

function parseSetupName(fileName) {
  const match = SETUP_PATTERN.exec(String(fileName || ''));
  if (!match) return null;
  return { product: match[1], version: match[2] };
}

function fileSha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

// 只认 release-installer-*/ 下直接摆放的 Setup x.y.z.exe；release-b7-candidate-* 里是解包产物，不是安装包。
function setupsInDir(dirPath, dirName) {
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath);
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries.sort()) {
    const parsed = parseSetupName(entry);
    if (!parsed) continue;
    const source = path.join(dirPath, entry);
    if (!readSize(source)) continue;
    found.push({ version: parsed.version, name: entry, source, sourceDir: dirName });
  }
  return found;
}

function listSetups(root) {
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const found = [];
  for (const dirName of names.sort()) {
    if (!INSTALLER_DIR.test(dirName)) continue;
    found.push(...setupsInDir(path.join(root, dirName), dirName));
  }
  return found;
}

function collectFrom(sources, root) {
  const found = [];
  const missing = [];
  for (const source of sources) {
    const dirPath = path.isAbsolute(source) ? source : path.join(root, source);
    const items = setupsInDir(dirPath, path.basename(dirPath));
    if (items.length === 0) missing.push(source);
    found.push(...items);
  }
  return { found, missing };
}

// 同一版本可能有多个构建（0.1.1 就有未签名与签名两份）；哈希不同就加 sha8 后缀并排放，绝不覆盖。
function uniqueTarget(dest, setup, hash, claimed) {
  const dir = path.join(dest, setup.version);
  const candidates = [path.join(dir, setup.name)];
  const stem = setup.name.replace(/\.exe$/i, '');
  candidates.push(path.join(dir, stem + ' (' + hash.slice(0, 8) + ').exe'));
  for (let index = 2; index < 10; index += 1) candidates.push(path.join(dir, stem + ' (' + hash.slice(0, 8) + '-' + index + ').exe'));
  for (const candidate of candidates) {
    if (claimed && claimed.has(candidate)) continue;
    const bytes = readSize(candidate);
    if (!bytes) return { path: candidate, existing: '' };
    const existing = fileSha256(candidate);
    if (existing === hash) return { path: candidate, existing };
  }
  return { path: candidates[candidates.length - 1], existing: 'unknown' };
}

function planArchive(setups, dest) {
  const archive = [];
  const skipped = [];
  const conflicts = [];
  const seen = new Set();
  const claimed = new Set();
  for (const setup of setups) {
    const bytes = readSize(setup.source);
    const hash = fileSha256(setup.source);
    const key = setup.version + '|' + hash;
    if (seen.has(key)) {
      skipped.push({ version: setup.version, name: setup.name, source: setup.sourceDir, sha256: hash, reason: 'duplicate_source' });
      continue;
    }
    seen.add(key);
    const target = uniqueTarget(dest, setup, hash, claimed);
    if (target.existing === hash) {
      skipped.push({ version: setup.version, name: setup.name, source: setup.sourceDir, sha256: hash, reason: 'already_archived', target: target.path });
      continue;
    }
    if (target.existing) {
      conflicts.push({ version: setup.version, name: setup.name, source: setup.sourceDir, sha256: hash, target: target.path, existingSha256: target.existing, reason: 'target_differs' });
      continue;
    }
    claimed.add(target.path);
    archive.push({
      version: setup.version,
      name: path.basename(target.path),
      bytes,
      sha256: hash,
      source: setup.source,
      target: target.path,
    });
  }
  return { archive, skipped, conflicts };
}

function writeManifest(dest, records) {
  const file = path.join(dest, 'manifest.json');
  let current = { updatedAt: '', entries: [] };
  try {
    current = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    current = { updatedAt: '', entries: [] };
  }
  const byKey = new Map();
  for (const entry of Array.isArray(current.entries) ? current.entries : []) {
    if (entry && entry.version && entry.name) byKey.set(entry.version + '/' + entry.name, entry);
  }
  const stampedAt = new Date().toISOString();
  for (const record of records) {
    byKey.set(record.version + '/' + record.name, {
      version: record.version,
      name: record.name,
      bytes: record.bytes,
      sha256: record.sha256,
      sourceDir: record.source.split(/[\\/]/).slice(-2)[0] || '',
      archivedAt: stampedAt,
    });
  }
  const entries = [...byKey.values()].sort((a, b) => a.version.localeCompare(b.version) || a.name.localeCompare(b.name));
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ updatedAt: stampedAt, entries }, null, 2) + '\n');
  fs.writeFileSync(path.join(dest, 'SHA256SUMS'), entries.map((entry) => entry.sha256 + '  ' + entry.version + '/' + entry.name).join('\n') + '\n');
  return entries;
}

function archiveInstallers(options) {
  const opts = options || {};
  const root = opts.root || process.cwd();
  const dest = opts.dest || path.join(root, 'release-archive');
  const sources = Array.isArray(opts.sources) ? opts.sources : [];
  const collected = sources.length ? collectFrom(sources, root) : { found: listSetups(root), missing: [] };
  const plan = planArchive(collected.found, dest);
  const ok = collected.missing.length === 0 && plan.conflicts.length === 0;
  if (opts.dryRun === true) return { ok, dryRun: true, missing: collected.missing, ...plan, entries: [] };
  for (const record of plan.archive) {
    fs.mkdirSync(path.dirname(record.target), { recursive: true });
    fs.copyFileSync(record.source, record.target);
    if (fileSha256(record.target) !== record.sha256) throw new Error('copy verification failed: ' + record.target);
  }
  const manifestPath = path.join(dest, 'manifest.json');
  const entries = plan.archive.length || fs.existsSync(manifestPath) ? writeManifest(dest, plan.archive) : [];
  return { ok, dryRun: false, missing: collected.missing, ...plan, entries };
}

function main(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const dryRun = args.includes('--dry-run');
  const rootIndex = args.indexOf('--root');
  const root = rootIndex >= 0 && args[rootIndex + 1] ? path.resolve(args[rootIndex + 1]) : path.resolve(__dirname, '..');
  const sources = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--from' && args[index + 1]) {
      sources.push(args[index + 1]);
      index += 1;
    }
  }
  if (sources.length === 0 && !args.includes('--scan')) {
    console.error('用法：node scripts/archive-installers.cjs --from <release-installer-xxx> [...] [--dry-run]');
    console.error('     （--scan 会把根目录下所有 release-installer-* 的安装包都收进来）');
    return 2;
  }
  const result = archiveInstallers({ root, dryRun, sources });
  for (const item of result.archive) console.log('归档 ' + item.version + '  ' + item.name + '  ' + item.bytes + ' 字节  ' + item.sha256 + '  ← ' + item.source);
  for (const item of result.skipped) console.log('跳过 ' + item.version + '  ' + item.name + '（' + item.reason + '，来自 ' + item.source + '）');
  for (const item of result.missing) console.error('找不到安装包：' + item);
  for (const item of result.conflicts) console.error('冲突 ' + item.version + '  ' + item.name + '（' + item.reason + '）');
  console.log(JSON.stringify({ ok: result.ok, dryRun: result.dryRun, archived: result.archive.length, skipped: result.skipped.length, conflicts: result.conflicts.length, missing: result.missing.length, entries: result.entries.length }));
  return result.ok ? 0 : 1;
}

module.exports = { archiveInstallers, collectFrom, listSetups, parseSetupName, planArchive, writeManifest };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
