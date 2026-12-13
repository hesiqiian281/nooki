'use strict';
// 安装包签名审计（离线、只读）：把 G5 的签名口径「自签证书 + 明示不导入受信任根」做成一条可自动跑的断言。
//
// 取数只走 scripts/verify-signature.ps1（本脚本不自己取 Authenticode），它打四行：
//   STATUS / SUBJECT / THUMBPRINT / TIMESTAMPED
//
// 判定为什么不能看退出码：verify-signature.ps1 只在 Status -eq 'Valid' 时 exit 0，而自签证书因为没导入
// 受信任根一律报 UnknownError → 退出码恒为 1。签名在不在只能从四行字段里读，所以 UnknownError 是
// **合规状态**，不是失败。
//
// 退出码（只对 CLI 有意义）：
//   0 = 全部合规；或「没有可审计的安装包」（release-*/ 被 .gitignore 覆盖，干净克隆上本来就没有归档）
//   1 = 至少一条 violation
//   2 = 用法错误：参数不认识、--dir 与 --file 同时给、--file 指向的文件不存在、
//       --expect-thumbprint 不是 40 位十六进制、--since 不是 x.y.z
//
// 用法：
//   node scripts/audit-installer-signatures.cjs [--dir <dir>] [--file <exe>]
//     [--expect-subject <s>] [--expect-thumbprint <hex>] [--since <x.y.z>] [--dry-run]
//
// stdout：先给人读行（每个包一行：版本、verdict、指纹前 16 位），最后一行 JSON 汇总。

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const VERIFY_SCRIPT = path.join(__dirname, 'verify-signature.ps1');
const FIELDS = ['STATUS', 'SUBJECT', 'THUMBPRINT', 'TIMESTAMPED'];
const VERSION_DIR = /^\d+\.\d+\.\d+$/;
const SETUP_VERSION = /\bSetup\s+(\d+\.\d+\.\d+)/i;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const THUMBPRINT_HEX = /^[0-9a-f]{40}$/i;

const EXPECTED = Object.freeze({
  // 与 docs/发行说明_0.1.3_2026-10-21.md §3 那张表逐字一致；desktop/installer-signature.test.js 盯着。
  subject: 'CN=WhaleBuddy Self-Signed',
  thumbprint: '908837877C541ED0736C4E9B1CF37FF124377B8F',
  // UnknownError = 证书不在受信任根里（属预期）；Valid = 用户自己导入了根。两者都证明签名在。
  statuses: Object.freeze(['Valid', 'UnknownError']),
  // 0.1.0 早于启用签名，只能记为 pre_signing_build，不能算违规。
  since: '0.1.1',
  timeoutMs: 60000,
});

function parseVerifyOutput(text) {
  const raw = {};
  let extraLines = 0;
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  for (const line of lines) {
    const cleaned = line.replace(/^\uFEFF/, '').trim();
    if (!cleaned) continue;
    const at = cleaned.indexOf('=');
    const key = at > 0 ? cleaned.slice(0, at).trim().toUpperCase() : '';
    if (at <= 0 || !FIELDS.includes(key)) {
      extraLines += 1;
      continue;
    }
    raw[key] = cleaned.slice(at + 1).trim();
  }
  const missing = FIELDS.filter((key) => !(key in raw));
  return {
    status: raw.STATUS || '',
    subject: raw.SUBJECT || '',
    thumbprint: raw.THUMBPRINT || '',
    // 字段缺失与 TIMESTAMPED=False 是两件事：前者 null（没读到），后者 false（读到了但没有）。
    timestamped: 'TIMESTAMPED' in raw ? raw.TIMESTAMPED.toLowerCase() === 'true' : null,
    missing,
    extraLines,
  };
}

function normalizeThumbprint(value) {
  return String(value == null ? '' : value).replace(/[\s:]/g, '').toUpperCase();
}

// 纯函数：签名状态本身没过的（缺失 / NotSigned / 意外值）直接短路，不再逐字段比对 —— 那时
// subject、thumbprint、时间戳都无从谈起，报三条 noise 不如报一条真因。
function judgeSignature(parsed, expected) {
  const want = expected && typeof expected === 'object' ? expected : {};
  const signature = parsed && typeof parsed === 'object' ? parsed : {};
  const wantSubject = String(want.subject === undefined ? EXPECTED.subject : want.subject).trim().toLowerCase();
  const wantThumbprint = normalizeThumbprint(want.thumbprint === undefined ? EXPECTED.thumbprint : want.thumbprint);
  const statuses = Array.isArray(want.statuses) && want.statuses.length ? want.statuses : EXPECTED.statuses;

  const status = String(signature.status == null ? '' : signature.status).trim();
  const subject = String(signature.subject == null ? '' : signature.subject).trim();
  const thumbprint = normalizeThumbprint(signature.thumbprint);

  let statusReason = '';
  if (!status) statusReason = 'status_missing';
  else if (status === 'NotSigned') statusReason = 'not_signed';
  else if (!statuses.includes(status)) statusReason = 'status_unexpected';
  if (statusReason) return { ok: false, verdict: 'violation', reasons: [statusReason] };

  const reasons = [];
  if (!subject.toLowerCase().includes(wantSubject)) reasons.push('subject_mismatch');
  if (thumbprint !== wantThumbprint) reasons.push('thumbprint_mismatch');
  if (signature.timestamped !== true) reasons.push('timestamp_missing');
  return { ok: reasons.length === 0, verdict: reasons.length === 0 ? 'ok' : 'violation', reasons };
}

// 版本取目录名 <x.y.z>，取不到再看文件名里的 "Setup <x.y.z>"（0.1.1 那份带 (a46dbef6) 后缀）。
function versionOf(file) {
  const dirName = path.basename(path.dirname(file));
  if (VERSION_DIR.test(dirName)) return dirName;
  const match = SETUP_VERSION.exec(path.basename(file));
  return match ? match[1] : null;
}

function exeFilesIn(dir, out) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) exeFilesIn(abs, out);
    else if (entry.isFile() && /\.exe$/i.test(entry.name)) out.push(abs);
  }
}

// 目录不存在 / 空目录一律返回 []（干净克隆上没有 release-archive/，那不是错误）。
function listArchivedInstallers(options) {
  const opts = options || {};
  const root = opts.root ? path.resolve(opts.root) : ROOT;
  const files = [];
  if (opts.file) {
    const file = path.resolve(root, opts.file);
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch {
      stat = null;
    }
    if (stat && stat.isFile()) files.push(file);
  } else {
    exeFilesIn(path.resolve(root, opts.dir || 'release-archive'), files);
  }
  return files.map((file) => ({
    file,
    name: path.basename(file),
    dir: path.dirname(file),
    version: versionOf(file),
  }));
}

function compareVersions(left, right) {
  const parse = (value) => {
    const match = SEMVER.exec(String(value == null ? '' : value).trim());
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return null;
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

// 默认 runner：一条 powershell 调 verify-signature.ps1，60s 超时。测试全部注入假 runner。
function signatureRunnerEnvironment(environment = process.env, platform = process.platform) {
  const result = { ...environment };
  if (platform === 'win32') {
    const root = environment.SystemRoot;
    if (typeof root !== 'string' || !/^[A-Za-z]:\\/.test(root) || path.win32.normalize(root) !== root) throw Error('signature_environment_invalid');
    // Windows PowerShell must load its own built-in Security module, not an
    // inherited PowerShell Core/user module with the same name. Child only.
    result.PSModulePath = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules');
  }
  return result;
}
function defaultRunner(request) {
  const outcome = spawnSync('powershell', [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', request.scriptPath,
    '-Path', request.file,
  ], {
    encoding: 'utf8',
    timeout: request.timeoutMs,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
    env: signatureRunnerEnvironment(),
  });
  if (outcome.error && outcome.error.code === 'ETIMEDOUT') return { ok: false, timedOut: true };
  if (outcome.error && !outcome.stdout && outcome.status === null) {
    return { ok: false, error: outcome.error.code || String(outcome.error.message || outcome.error) };
  }
  return {
    ok: true,
    stdout: String(outcome.stdout == null ? '' : outcome.stdout),
    stderr: String(outcome.stderr == null ? '' : outcome.stderr),
    exitCode: outcome.status,
  };
}

async function auditSignatures(options) {
  const opts = options || {};
  const root = opts.root ? path.resolve(opts.root) : ROOT;
  const since = String(opts.since === undefined ? EXPECTED.since : opts.since).trim();
  const expected = {
    subject: opts.expectSubject === undefined ? EXPECTED.subject : String(opts.expectSubject),
    thumbprint: opts.expectThumbprint === undefined ? EXPECTED.thumbprint : String(opts.expectThumbprint),
  };
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : EXPECTED.timeoutMs;
  const scriptPath = opts.verifyScript ? path.resolve(root, opts.verifyScript) : VERIFY_SCRIPT;
  const runner = typeof opts.runner === 'function' ? opts.runner : defaultRunner;
  const installers = listArchivedInstallers({ root, dir: opts.dir, file: opts.file });

  const gate = (item) => {
    if (!item.version) return 'version_unknown';
    const order = compareVersions(item.version, since);
    if (order !== null && order < 0) return 'pre_signing_build';
    return '';
  };

  if (opts.dryRun === true) {
    return {
      ok: true,
      dryRun: true,
      checked: 0,
      skipped: 0,
      violations: [],
      warnings: [],
      rules: { expected, statuses: EXPECTED.statuses, since, scriptPath, timeoutMs },
      plan: installers.map((item) => {
        const skip = gate(item);
        return { name: item.name, file: item.file, version: item.version, action: skip ? 'skipped:' + skip : 'audit' };
      }),
      results: [],
    };
  }

  if (installers.length === 0) {
    return { ok: true, checked: 0, skipped: 'no_installers', violations: [], warnings: [], results: [] };
  }

  const scriptMissing = !fs.existsSync(scriptPath);
  const results = [];
  const warnings = [];
  for (const item of installers) {
    const base = { version: item.version, name: item.name, file: item.file };
    const skip = gate(item);
    if (skip === 'version_unknown') {
      const warning = '版本取不到，已跳过（目录名不是 x.y.z，文件名里也没有 "Setup x.y.z"）：' + item.file;
      warnings.push(warning);
      results.push({ ...base, verdict: 'skipped', skipped: 'version_unknown', reasons: [], warning });
      continue;
    }
    if (skip === 'pre_signing_build') {
      results.push({ ...base, verdict: 'skipped', skipped: 'pre_signing_build', reasons: [] });
      continue;
    }
    if (scriptMissing) {
      results.push({ ...base, verdict: 'violation', reasons: ['verify_script_missing'], detail: scriptPath });
      continue;
    }
    let outcome;
    try {
      outcome = await runner({ file: item.file, scriptPath, timeoutMs });
    } catch (error) {
      outcome = { ok: false, error: String((error && error.message) || error) };
    }
    if (!outcome || outcome.ok !== true) {
      const reasons = [outcome && outcome.timedOut ? 'verify_timeout' : 'verify_failed'];
      const detail = outcome && outcome.timedOut ? timeoutMs + 'ms' : String((outcome && outcome.error) || 'no output');
      results.push({ ...base, verdict: 'violation', reasons, detail });
      continue;
    }
    const parsed = parseVerifyOutput(outcome.stdout);
    const judged = judgeSignature(parsed, expected);
    results.push({
      ...base,
      verdict: judged.verdict,
      reasons: judged.reasons,
      status: parsed.status,
      subject: parsed.subject,
      thumbprint: parsed.thumbprint,
      thumbprint16: parsed.thumbprint.slice(0, 16),
      timestamped: parsed.timestamped,
    });
  }

  const violations = results
    .filter((item) => item.verdict === 'violation')
    .map((item) => ({ version: item.version, name: item.name, reasons: item.reasons, detail: item.detail || '' }));
  const checked = results.filter((item) => item.verdict === 'ok' || item.verdict === 'violation').length;
  return {
    ok: violations.length === 0,
    checked,
    skipped: results.length - checked,
    violations,
    warnings,
    results,
  };
}

// 构建期自查：一棵目录里的每个 *.exe 都过一遍 judgeSignature —— 不认版本、不认归档目录名，
// 也不接受「一个都没有」。存在的理由只有一个：签完当场验，换错证书立刻红，而不是等发布后审计才发现。
function auditSignedTree(options) {
  const opts = options || {};
  const expected = {
    subject: opts.expectSubject === undefined ? EXPECTED.subject : String(opts.expectSubject),
    thumbprint: opts.expectThumbprint === undefined ? EXPECTED.thumbprint : String(opts.expectThumbprint),
    statuses: EXPECTED.statuses,
  };
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : EXPECTED.timeoutMs;
  const scriptPath = opts.verifyScript ? path.resolve(ROOT, opts.verifyScript) : VERIFY_SCRIPT;
  const runner = typeof opts.runner === "function" ? opts.runner : defaultRunner;
  const dir = path.resolve(String(opts.dir == null ? "" : opts.dir));
  const files = [];
  if (opts.recursive === false) {
    // 只看这一层：win-unpacked 根目录里的主程序该签，resources/ 下的第三方运行时不该由我们背。
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isFile() && /\.exe$/i.test(entry.name)) files.push(path.join(dir, entry.name));
    }
  } else {
    exeFilesIn(dir, files);
  }
  const results = files.map((file) => {
    const name = path.basename(file);
    let outcome;
    try {
      outcome = runner({ file, scriptPath, timeoutMs });
    } catch (error) {
      outcome = { ok: false, error: String((error && error.message) || error) };
    }
    if (!outcome || outcome.ok !== true) {
      const reasons = [outcome && outcome.timedOut ? "verify_timeout" : "verify_failed"];
      const detail = outcome && outcome.timedOut ? timeoutMs + "ms" : String((outcome && outcome.error) || "no output");
      return { name, file, verdict: "violation", reasons, detail };
    }
    const judgement = judgeSignature(parseVerifyOutput(outcome.stdout), expected);
    return { name, file, verdict: judgement.ok ? "ok" : "violation", reasons: judgement.reasons || [] };
  });
  const violations = results.filter((item) => item.verdict !== "ok");
  return { ok: violations.length === 0 && results.length > 0, checked: results.length, violations, results };
}
function ruleLines(rules) {
  return [
    '判定规则：',
    '  STATUS     ∈ {' + rules.statuses.join(', ') + '}（UnknownError = 自签证书未导入受信任根，属预期，不算失败）',
    '  SUBJECT    含 ' + EXPECTED.subject,
    '  THUMBPRINT = ' + normalizeThumbprint(rules.expected.thumbprint) + '（大小写无关）',
    '  TIMESTAMPED = True',
    '版本门槛：低于 ' + rules.since + ' 的归档记为 skipped: pre_signing_build（签名启用前的构建，不判违规）',
    '取样方式：每份调 powershell -NoProfile -ExecutionPolicy Bypass -File ' + rules.scriptPath + ' -Path <exe>，'
      + '超时 ' + rules.timeoutMs + 'ms；只看 stdout 四行，退出码不参与判定',
  ];
}

function shortVerdict(item) {
  if (item.verdict === 'skipped') return 'skip';
  return item.verdict === 'ok' ? 'ok  ' : 'FAIL';
}

function printReport(report, options) {
  const opts = options || {};
  // 人读行要跟着 --since 走，不能固定打印默认门槛。
  const sinceLabel = opts.since || EXPECTED.since;
  if (report.dryRun) {
    console.log('（dry-run）只列计划与判定规则，不调用 PowerShell、不读安装包');
    console.log('将审计的文件：');
    if (report.plan.length === 0) console.log('  （没有找到 *.exe，正式跑会按「没有可审计的安装包」跳过）');
    for (const item of report.plan) {
      console.log('  ' + (item.version || '?') + '  ' + item.name + '  → ' + item.action + '  ' + item.file);
    }
    for (const line of ruleLines(report.rules)) console.log(line);
    console.log(JSON.stringify({
      ok: true,
      dryRun: true,
      planned: report.plan.length,
      audit: report.plan.filter((item) => item.action === 'audit').length,
      skipped: report.plan.filter((item) => item.action !== 'audit').length,
      rules: { subject: EXPECTED.subject, thumbprint: normalizeThumbprint(report.rules.expected.thumbprint), since: report.rules.since, statuses: EXPECTED.statuses },
    }));
    return 0;
  }

  if (report.skipped === 'no_installers') {
    const where = opts.file ? path.resolve(opts.root || ROOT, opts.file) : path.resolve(opts.root || ROOT, opts.dir || 'release-archive');
    console.log('没有可审计的安装包：' + where + ' 不存在或里面没有 *.exe');
    console.log('（release-*/ 被 .gitignore 覆盖，干净克隆上本来就没有归档 → 跳过，不算失败）');
    console.log(JSON.stringify({ ok: true, checked: 0, skipped: 'no_installers', violations: [], results: [] }));
    return 0;
  }

  for (const item of report.results) {
    const version = item.version || '?';
    const thumb = item.thumbprint ? String(item.thumbprint).slice(0, 16) : '-';
    let line = shortVerdict(item) + '  ' + version + '  ' + item.name + '  ' + thumb;
    if (item.verdict === 'skipped' && item.skipped === 'pre_signing_build') {
      line += '  ← pre_signing_build：早于签名起点 ' + sinceLabel + ' 的构建，不判违规';
    }
    if (item.verdict === 'skipped' && item.skipped === 'version_unknown') line += '  ← version_unknown：版本取不到，只告警';
    if (item.verdict === 'violation') line += '  ← ' + item.reasons.join(', ') + (item.detail ? '（' + item.detail + '）' : '');
    console.log(line);
  }
  for (const warning of report.warnings) console.log('warn  ' + warning);
  const compliant = report.results.filter((item) => item.verdict === 'ok').length;
  console.log('共 ' + report.results.length + ' 份：' + compliant + ' 份合规，' + report.skipped + ' 份跳过，'
    + report.violations.length + ' 条违规（版本门槛 ' + sinceLabel + '、期望主体 ' + EXPECTED.subject + '）');
  console.log(JSON.stringify({
    ok: report.ok,
    checked: report.checked,
    skipped: report.skipped,
    violations: report.violations,
    results: report.results,
  }));
  return report.ok ? 0 : 1;
}

const USAGE = [
  '用法：node scripts/audit-installer-signatures.cjs [--dir <dir>] [--file <exe>]',
  '         [--expect-subject <s>] [--expect-thumbprint <40 位十六进制>] [--since <x.y.z>] [--dry-run]',
  '  --dir <dir>              扫描目录，默认 release-archive/（递归找 *.exe）',
  '  --file <exe>             只审计这一个安装包（与 --dir 互斥）',
  '  --expect-subject <s>     期望的证书主体片段，默认 ' + EXPECTED.subject,
  '  --expect-thumbprint <h>  期望的证书指纹，默认 ' + EXPECTED.thumbprint,
  '  --since <x.y.z>          低于它的归档记为 skipped: pre_signing_build，默认 ' + EXPECTED.since,
  '  --dry-run                只打印将审计哪些文件与判定规则，不 spawn 任何进程',
  '  -h, --help               打印本说明',
  '退出码：0 全部合规（或无归档可审）；1 至少一条 violation；2 用法错误',
].join('\n');

// 只认上面那组参数；值缺失、值不合法、玩法冲突一律 exit 2，不猜。
function parseArgs(argv) {
  const options = { dryRun: false, help: false };
  const list = Array.isArray(argv) ? argv : [];
  for (let index = 0; index < list.length; index += 1) {
    const arg = list[index];
    if (arg === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    const known = ['--dir', '--file', '--expect-subject', '--expect-thumbprint', '--since'];
    if (!known.includes(arg)) return { error: '不认识的参数：' + arg };
    const value = list[index + 1];
    if (value === undefined || value.startsWith('--')) return { error: '参数 ' + arg + ' 后面缺少取值' };
    index += 1;
    if (arg === '--dir') options.dir = value;
    else if (arg === '--file') options.file = value;
    else if (arg === '--expect-subject') options.expectSubject = value;
    else if (arg === '--expect-thumbprint') options.expectThumbprint = value;
    else options.since = value;
  }
  if (options.dir && options.file) return { error: '--dir 与 --file 只能给一个' };
  if (options.expectThumbprint !== undefined && !THUMBPRINT_HEX.test(options.expectThumbprint)) {
    return { error: '--expect-thumbprint 要 40 位十六进制，收到：' + options.expectThumbprint };
  }
  if (options.since !== undefined && !SEMVER.test(options.since)) {
    return { error: '--since 要 x.y.z 形式，收到：' + options.since };
  }
  if (options.file) {
    const file = path.resolve(options.file);
    if (!fs.existsSync(file)) return { error: '--file 指向的文件不存在：' + file };
    if (!/\.exe$/i.test(file)) return { error: '--file 要指向 .exe 安装包：' + file };
    options.file = file;
  }
  return { options };
}

async function main(argv) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    console.error('用法错误：' + parsed.error);
    console.error('');
    console.error(USAGE);
    return 2;
  }
  if (parsed.options.help) {
    console.log(USAGE);
    return 0;
  }
  const report = await auditSignatures(parsed.options);
  return printReport(report, parsed.options);
}

module.exports = { EXPECTED, parseVerifyOutput, judgeSignature, listArchivedInstallers, auditSignatures, auditSignedTree, signatureRunnerEnvironment };

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error) => { console.error('审计失败：' + String((error && error.stack) || error)); process.exitCode = 1; },
  );
}
