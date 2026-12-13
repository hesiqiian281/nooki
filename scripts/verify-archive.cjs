'use strict';
// 归档读回校验（离线、只读）：release-archive/ 的清单还说不说得准。
//
// 为什么需要它：归档脚本写完 manifest.json + SHA256SUMS 就走了，此后文件可能被手动覆盖、
// 半途中断、或者从别处拷了一份同名的进来 —— 清单照样在，字面一看全都对。这条断言把
// 「清单说的大小与哈希」和「磁盘上那份文件真实的大小与哈希」重新对一遍，顺带交叉核对
// SHA256SUMS，两处口径不许不一致。
//
// release-archive/ 被 .gitignore 的 release-*/ 覆盖，所以干净克隆上它根本不存在 ——
// 那不是错误，记为 no_archive 并以 0 退出。
//
// 退出码（只对 CLI 有意义）：
//   0 = 全部吻合；或没有归档目录（干净克隆 / 从没归档过）
//   1 = 至少一条 violation
//   2 = 用法错误：参数不认识、--dir 缺值
//
// 用法：
//   node scripts/verify-archive.cjs [--dir <dir>]
//
// stdout：先给人读行（每个包一行：verdict、大小、指纹前 16 位），最后一行 JSON 汇总。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_DIR = 'release-archive';
const MANIFEST = 'manifest.json';
const SUMS = 'SHA256SUMS';
const SHA256 = /^[0-9a-f]{64}$/i;
const VERSION = /^\d+\.\d+\.\d+$/;

function fileSha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return null;
  }
}

// SHA256SUMS 的格式是 "<64 位十六进制><两个空格><版本>/<文件名>"（与 sha256sum 一致）。
// 对不上的行不猜，直接记一条 invalid_lines —— 猜出来的哈希等于没有哈希。
function parseSums(text) {
  const entries = new Map();
  const invalid = [];
  for (const raw of String(text == null ? '' : text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^([0-9a-fA-F]{64})\s\s?(.+)$/.exec(line);
    if (!match) {
      invalid.push(raw);
      continue;
    }
    entries.set(match[2].trim(), match[1].toLowerCase());
  }
  return { entries, invalid };
}

function safeEntry(entry) {
  if (!entry || typeof entry !== 'object') return 'entry_invalid';
  if (typeof entry.version !== 'string' || !VERSION.test(entry.version)) return 'entry_version_invalid';
  if (typeof entry.name !== 'string' || !entry.name) return 'entry_name_invalid';
  // 名字里带路径分隔符或 .. 的一律不认：清单不该指到归档目录外面去，也绝不能让我们去读那里。
  if (entry.name !== path.basename(entry.name) || entry.name === '.' || entry.name === '..') return 'entry_name_unsafe';
  if (!Number.isFinite(entry.bytes) || entry.bytes < 0) return 'entry_bytes_invalid';
  if (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) return 'entry_sha256_invalid';
  return '';
}

function listFiles(dir, out) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(abs, out);
    else if (entry.isFile()) out.push(abs);
  }
}

function verifyArchive(options) {
  const opts = options || {};
  const dir = path.resolve(opts.root ? path.resolve(opts.root) : ROOT, opts.dir || DEFAULT_DIR);
  let stat = null;
  try {
    stat = fs.statSync(dir);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isDirectory()) {
    return { ok: true, status: 'no_archive', dir, checked: 0, entries: [], violations: [], warnings: [] };
  }

  const violations = [];
  const warnings = [];
  const manifestPath = path.join(dir, MANIFEST);
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    const reason = error && error.code === 'ENOENT' ? 'manifest_missing' : 'manifest_unreadable';
    return {
      ok: false,
      status: 'mismatch',
      dir,
      checked: 0,
      entries: [],
      violations: [{ verdict: 'violation', reasons: [reason], detail: String((error && error.message) || error) }],
      warnings,
    };
  }
  if (!manifest || !Array.isArray(manifest.entries)) {
    violations.push({ verdict: 'violation', reasons: ['manifest_shape_invalid'], detail: 'entries 不是数组' });
    return { ok: false, status: 'mismatch', dir, checked: 0, entries: [], violations, warnings };
  }
  if (manifest.entries.length === 0) warnings.push('清单里一个条目都没有：' + manifestPath);

  // SHA256SUMS 是第二份口径。缺了不算致命（清单本身仍可读回），但两份对不上必须报。
  const sumsPath = path.join(dir, SUMS);
  let sums = null;
  try {
    sums = parseSums(fs.readFileSync(sumsPath, 'utf8'));
  } catch {
    sums = null;
  }
  if (!sums) violations.push({ verdict: 'violation', reasons: ['sums_missing'], detail: sumsPath });
  else if (sums.invalid.length) {
    violations.push({ verdict: 'violation', reasons: ['sums_invalid_line'], detail: sums.invalid.join(' | ') });
  }

  const claimed = new Set();
  const entries = manifest.entries.map((entry) => {
    const shape = safeEntry(entry);
    if (shape) {
      return { version: String(entry && entry.version), name: String(entry && entry.name), verdict: 'violation', reasons: [shape] };
    }
    const relative = entry.version + '/' + entry.name;
    claimed.add(relative);
    const file = path.join(dir, entry.version, entry.name);
    const reasons = [];
    const detail = [];
    const size = readSize(file);
    if (size === null) reasons.push('file_missing');
    else {
      if (size !== entry.bytes) {
        reasons.push('bytes_mismatch');
        detail.push('bytes 清单 ' + entry.bytes + ' / 磁盘 ' + size);
      }
      // 大小对不上就不必再读 130MB 算哈希：报一条真因比报两条 noise 有用。
      if (size === entry.bytes) {
        const actual = fileSha256(file);
        if (actual !== entry.sha256.toLowerCase()) {
          reasons.push('sha256_mismatch');
          detail.push('sha256 清单 ' + entry.sha256.toLowerCase() + ' / 磁盘 ' + actual);
        }
      }
    }
    if (sums) {
      const sum = sums.entries.get(relative);
      if (!sum) reasons.push('sums_entry_missing');
      else if (sum !== entry.sha256.toLowerCase()) {
        reasons.push('sums_mismatch');
        detail.push('SHA256SUMS ' + sum + ' / 清单 ' + entry.sha256.toLowerCase());
      }
    }
    return {
      version: entry.version,
      name: entry.name,
      bytes: entry.bytes,
      sha256: entry.sha256.toLowerCase(),
      verdict: reasons.length ? 'violation' : 'ok',
      reasons,
      detail: detail.join('; '),
    };
  });

  if (sums) {
    for (const relative of sums.entries.keys()) {
      if (!claimed.has(relative)) {
        violations.push({ verdict: 'violation', reasons: ['sums_unknown_entry'], detail: relative });
      }
    }
  }

  // 磁盘上多出来的安装包：不是错误（可能刚归完还没写清单），但必须是可见的。
  const present = [];
  listFiles(dir, present);
  const extras = present
    .map((file) => path.relative(dir, file).replaceAll('\\', '/'))
    .filter((relative) => !claimed.has(relative) && relative !== MANIFEST && relative !== SUMS);
  for (const relative of extras) warnings.push('清单外的文件：' + relative);

  for (const item of entries) {
    if (item.verdict === 'violation') violations.push(item);
  }
  return {
    ok: violations.length === 0,
    status: violations.length === 0 ? 'verified' : 'mismatch',
    dir,
    checked: entries.filter((item) => item.verdict === 'ok' || item.verdict === 'violation').length,
    entries,
    violations,
    warnings,
  };
}

const USAGE = [
  '用法：node scripts/verify-archive.cjs [--dir <dir>]',
  '  --dir  归档目录，默认 release-archive（相对仓库根）',
  '退出码：0 吻合或无归档；1 至少一条 violation；2 用法错误',
].join('\n');

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dir') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) return { error: '--dir 缺少目录' };
      options.dir = value;
      index += 1;
      continue;
    }
    if (arg === '--help' || arg === '-h') return { help: true };
    return { error: '不认识的参数：' + arg };
  }
  return { options };
}

function printReport(report, out) {
  const write = out || process.stdout;
  if (report.status === 'no_archive') {
    write.write('没有归档目录，跳过：' + report.dir + '\n');
  } else {
    for (const item of report.entries) {
      const mark = item.verdict === 'ok' ? 'ok  ' : 'FAIL';
      write.write(mark + '  ' + (item.version || '?') + '  ' + (item.name || '?')
        + (item.sha256 ? '  ' + item.sha256.slice(0, 16) : '') + (item.reasons && item.reasons.length ? '  ' + item.reasons.join(',') : '') + '\n');
    }
    for (const item of report.violations) {
      if (report.entries.includes(item)) continue;
      write.write('FAIL  清单/清单外  ' + item.reasons.join(',') + (item.detail ? '  ' + item.detail : '') + '\n');
    }
    for (const warning of report.warnings) write.write('WARN  ' + warning + '\n');
  }
  write.write(JSON.stringify({
    ok: report.ok,
    status: report.status,
    dir: report.dir,
    checked: report.checked,
    violations: report.violations.map((item) => ({ version: item.version, name: item.name, reasons: item.reasons, detail: item.detail || '' })),
    warnings: report.warnings,
  }) + '\n');
  return report.ok ? 0 : 1;
}

function main(argv) {
  const parsed = parseArgs(argv || []);
  if (parsed.help) {
    process.stdout.write(USAGE + '\n');
    return 0;
  }
  if (parsed.error) {
    process.stderr.write(parsed.error + '\n' + USAGE + '\n');
    return 2;
  }
  return printReport(verifyArchive(parsed.options));
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { verifyArchive, parseSums, fileSha256, DEFAULT_DIR, MANIFEST, SUMS };
