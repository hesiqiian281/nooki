'use strict';
// 签名审计的离线单测。
// 全部用注入的假 runner：不 spawn PowerShell、不依赖 release-archive/（干净克隆上它根本不存在）。
// 唯一的子进程出现在「CLI 用法错误 exit 2」那一条，起的是 node 自己。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  EXPECTED,
  parseVerifyOutput,
  judgeSignature,
  listArchivedInstallers,
  auditSignatures,
  auditSignedTree,
  signatureRunnerEnvironment,
} = require('../scripts/audit-installer-signatures.cjs');

const REPO = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO, 'scripts', 'audit-installer-signatures.cjs');
const FIELDS = ['STATUS', 'SUBJECT', 'THUMBPRINT', 'TIMESTAMPED'];
const DEFAULT_FIELDS = {
  STATUS: 'UnknownError',
  SUBJECT: 'CN=WhaleBuddy Self-Signed',
  THUMBPRINT: '908837877C541ED0736C4E9B1CF37FF124377B8F',
  TIMESTAMPED: 'True',
};

test('signature runner isolates only child module search; inherited host settings remain unchanged',()=>{
  const env={SystemRoot:'C:\\Windows',PSModulePath:'R:\\SyntheticCoreModules',SYNTHETIC_MARKER:'kept'};
  const child=signatureRunnerEnvironment(env,'win32');assert.equal(child.PSModulePath,'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules');
  assert.equal(env.PSModulePath,'R:\\SyntheticCoreModules');assert.equal(child.SYNTHETIC_MARKER,'kept');assert.notEqual(child,env);
  assert.deepEqual(signatureRunnerEnvironment(env,'linux'),env);
});
test('signature runner rejects missing or noncanonical Windows root without loosening signature policy',()=>{
  for(const SystemRoot of [undefined,'relative','\\\\server\\windows','C:\\Windows\\..\\Other'])assert.throws(()=>signatureRunnerEnvironment({SystemRoot},'win32'),/signature_environment_invalid/);
  assert.equal(EXPECTED.subject,'CN=WhaleBuddy Self-Signed');assert.equal(EXPECTED.thumbprint,'908837877C541ED0736C4E9B1CF37FF124377B8F');
});

// 拼一份 verify-signature.ps1 的四行输出；overrides 里给 null 表示「这一行缺失」。
function verifyOutput(overrides) {
  const want = overrides || {};
  const lines = [];
  for (const name of FIELDS) {
    const value = Object.prototype.hasOwnProperty.call(want, name) ? want[name] : DEFAULT_FIELDS[name];
    if (value === null) continue;
    lines.push(name + '=' + value);
  }
  return lines.join('\r\n') + '\r\n';
}

// 假 runner：payload 可以是字符串（= stdout）、对象（整个返回）、或函数（按 request 现算）。
// 默认 exitCode 故意给 1 —— verify-signature.ps1 对自签证书就是 exit 1，判定不许看退出码。
function fakeRunner(payload) {
  const seen = [];
  const runner = async (request) => {
    seen.push(request);
    const value = typeof payload === 'function' ? payload(request) : payload;
    const outcome = typeof value === 'string' ? { stdout: value } : value;
    return { ok: true, exitCode: 1, stdout: '', ...outcome };
  };
  runner.seen = seen;
  runner.calls = () => seen.length;
  return runner;
}

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'installer-signature-'));
}

function makeInstaller(rootDir, versionDir, name) {
  const dir = path.join(rootDir, 'release-archive', versionDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, 'MZ 假安装包，不会被读取也不会被执行\n');
  return file;
}

test('parseVerifyOutput 读出四行，前置空行、BOM、CRLF 都不影响', () => {
  const parsed = parseVerifyOutput('\r\n\uFEFFSTATUS=Valid\r\nSUBJECT=CN=WhaleBuddy Self-Signed\r\nTHUMBPRINT=ABCDEF\r\nTIMESTAMPED=False\r\n\r\n');
  assert.equal(parsed.status, 'Valid');
  assert.equal(parsed.subject, 'CN=WhaleBuddy Self-Signed');
  assert.equal(parsed.thumbprint, 'ABCDEF');
  assert.equal(parsed.timestamped, false);
  assert.deepEqual(parsed.missing, []);
  assert.equal(parsed.extraLines, 0);
});

test('parseVerifyOutput 缺字段时进 missing，TIMESTAMPED 缺失读成 null 而不是 false', () => {
  const parsed = parseVerifyOutput('STATUS=UnknownError\nSUBJECT=CN=WhaleBuddy Self-Signed\n');
  assert.deepEqual(parsed.missing, ['THUMBPRINT', 'TIMESTAMPED']);
  assert.equal(parsed.thumbprint, '');
  assert.equal(parsed.timestamped, null);
});

test('parseVerifyOutput 多余空行与无关行只计数，不污染字段', () => {
  const parsed = parseVerifyOutput('WARNING: 打点东西在 stdout\n\n' + verifyOutput() + '\n随便一行没有等号\n');
  assert.equal(parsed.status, 'UnknownError');
  assert.deepEqual(parsed.missing, []);
  assert.ok(parsed.extraLines >= 2, '无关行必须被数出来：' + parsed.extraLines);
});

test('judgeSignature 全合规：UnknownError（自签未导入受信任根）判 ok，不当失败', () => {
  const judged = judgeSignature(parseVerifyOutput(verifyOutput()));
  assert.deepEqual(judged, { ok: true, verdict: 'ok', reasons: [] });
  assert.ok(EXPECTED.statuses.includes('UnknownError'), 'UnknownError 必须在合规状态里');
});

test('judgeSignature 指纹大小写无关：小写也判 ok', () => {
  const judged = judgeSignature(parseVerifyOutput(verifyOutput({ THUMBPRINT: '908837877c541ed0736c4e9b1cf37ff124377b8f' })));
  assert.equal(judged.verdict, 'ok');
  assert.deepEqual(judged.reasons, []);
});

test('judgeSignature 指纹不符给出 thumbprint_mismatch', () => {
  const judged = judgeSignature(parseVerifyOutput(verifyOutput({ THUMBPRINT: '0000000000000000000000000000000000000000' })));
  assert.equal(judged.ok, false);
  assert.equal(judged.verdict, 'violation');
  assert.deepEqual(judged.reasons, ['thumbprint_mismatch']);
});

test('judgeSignature 无时间戳（False 或整行缺失）给出 timestamp_missing', () => {
  assert.deepEqual(judgeSignature(parseVerifyOutput(verifyOutput({ TIMESTAMPED: 'False' }))).reasons, ['timestamp_missing']);
  assert.deepEqual(judgeSignature(parseVerifyOutput(verifyOutput({ TIMESTAMPED: null }))).reasons, ['timestamp_missing']);
});

test('judgeSignature 未签名给出 not_signed，且不再叠三条无意义的字段 reason', () => {
  const judged = judgeSignature(parseVerifyOutput(verifyOutput({ STATUS: 'NotSigned', SUBJECT: '', THUMBPRINT: '', TIMESTAMPED: 'False' })));
  assert.equal(judged.verdict, 'violation');
  assert.deepEqual(judged.reasons, ['not_signed']);
});

test('judgeSignature 意外状态值给出 status_unexpected', () => {
  const judged = judgeSignature(parseVerifyOutput(verifyOutput({ STATUS: 'HashMismatch' })));
  assert.deepEqual(judged.reasons, ['status_unexpected']);
});

test('judgeSignature 主体不符给出 subject_mismatch', () => {
  const judged = judgeSignature(parseVerifyOutput(verifyOutput({ SUBJECT: 'CN=Someone Else' })));
  assert.deepEqual(judged.reasons, ['subject_mismatch']);
});

test('--since 门槛把 0.1.0 归为 pre_signing_build，且根本不去调 verify', async () => {
  const rootDir = tempRoot();
  try {
    makeInstaller(rootDir, '0.1.0', '鲸鱼娘工作台 Setup 0.1.0.exe');
    makeInstaller(rootDir, '0.1.2', '鲸鱼娘工作台 Setup 0.1.2.exe');
    const runner = fakeRunner(verifyOutput());
    const report = await auditSignatures({ root: rootDir, runner });
    assert.equal(report.ok, true);
    assert.equal(report.checked, 1);
    assert.equal(report.skipped, 1);
    assert.equal(runner.calls(), 1, '签名启用前的构建不该被拿去验');
    const preSigning = report.results.find((item) => item.version === '0.1.0');
    assert.equal(preSigning.verdict, 'skipped');
    assert.equal(preSigning.skipped, 'pre_signing_build');
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('版本取不到记为 skipped: version_unknown 并记一条点名 warn（不算违规）', async () => {
  const rootDir = tempRoot();
  try {
    makeInstaller(rootDir, 'misc', 'manual-build.exe');
    const runner = fakeRunner(verifyOutput());
    const report = await auditSignatures({ root: rootDir, runner });
    assert.equal(report.ok, true);
    assert.equal(report.checked, 0);
    assert.equal(report.skipped, 1);
    assert.equal(runner.calls(), 0);
    assert.equal(report.results[0].skipped, 'version_unknown');
    assert.equal(report.warnings.length, 1);
    assert.match(report.warnings[0], /manual-build\.exe/);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('listArchivedInstallers 递归列出归档里的 *.exe 并带上目录版本', () => {
  const rootDir = tempRoot();
  try {
    makeInstaller(rootDir, '0.1.2', '鲸鱼娘工作台 Setup 0.1.2.exe');
    makeInstaller(rootDir, '0.1.3', '鲸鱼娘工作台 Setup 0.1.3.exe');
    fs.writeFileSync(path.join(rootDir, 'release-archive', 'notes.txt'), '不是安装包\n');
    const items = listArchivedInstallers({ root: rootDir });
    assert.equal(items.length, 2);
    assert.deepEqual(items.map((item) => item.version).sort(), ['0.1.2', '0.1.3']);
    assert.equal(items[0].name.endsWith('.exe'), true);
    assert.equal(path.isAbsolute(items[0].file), true);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('空目录与不存在的目录都返回 []（干净克隆上没有 release-archive/）', () => {
  const rootDir = tempRoot();
  try {
    assert.deepEqual(listArchivedInstallers({ root: rootDir }), []);
    fs.mkdirSync(path.join(rootDir, 'release-archive'), { recursive: true });
    assert.deepEqual(listArchivedInstallers({ root: rootDir }), []);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('没有可审计的安装包时汇总 skipped: no_installers 且 ok（不是错误）', async () => {
  const rootDir = tempRoot();
  try {
    const runner = fakeRunner(verifyOutput());
    const report = await auditSignatures({ root: rootDir, runner });
    assert.equal(report.ok, true);
    assert.equal(report.checked, 0);
    assert.equal(report.skipped, 'no_installers');
    assert.deepEqual(report.violations, []);
    assert.equal(runner.calls(), 0);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('目录名不是版本号时，版本从文件名里的 "Setup x.y.z" 取', () => {
  const rootDir = tempRoot();
  try {
    const dir = path.join(rootDir, 'staging');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, '鲸鱼娘工作台 Setup 0.1.3 (a46dbef6).exe');
    fs.writeFileSync(file, 'MZ\n');
    const items = listArchivedInstallers({ root: rootDir, file });
    assert.equal(items.length, 1);
    assert.equal(items[0].version, '0.1.3');
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('判定与退出码无关：exit 1 + UnknownError 算合规，exit 0 也不放过错指纹', async () => {
  const rootDir = tempRoot();
  try {
    makeInstaller(rootDir, '0.1.2', '鲸鱼娘工作台 Setup 0.1.2.exe');
    const compliant = await auditSignatures({ root: rootDir, runner: fakeRunner({ stdout: verifyOutput(), exitCode: 1 }) });
    assert.equal(compliant.ok, true);
    const wrongCert = await auditSignatures({
      root: rootDir,
      runner: fakeRunner({ stdout: verifyOutput({ THUMBPRINT: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF' }), exitCode: 0 }),
    });
    assert.equal(wrongCert.ok, false);
    assert.deepEqual(wrongCert.violations[0].reasons, ['thumbprint_mismatch']);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('verify 调不动 / 超时一律算违规，不静默放过', async () => {
  const rootDir = tempRoot();
  try {
    makeInstaller(rootDir, '0.1.2', '鲸鱼娘工作台 Setup 0.1.2.exe');
    const missing = await auditSignatures({ root: rootDir, runner: fakeRunner({ ok: false, error: 'ENOENT' }) });
    assert.equal(missing.ok, false);
    assert.deepEqual(missing.violations[0].reasons, ['verify_failed']);
    const slow = await auditSignatures({ root: rootDir, runner: fakeRunner({ ok: false, timedOut: true }) });
    assert.equal(slow.ok, false);
    assert.deepEqual(slow.violations[0].reasons, ['verify_timeout']);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('--dry-run 一个进程都不 spawn，但仍列出计划与版本门槛', async () => {
  const rootDir = tempRoot();
  try {
    makeInstaller(rootDir, '0.1.0', '鲸鱼娘工作台 Setup 0.1.0.exe');
    makeInstaller(rootDir, '0.1.3', '鲸鱼娘工作台 Setup 0.1.3.exe');
    const runner = fakeRunner(verifyOutput());
    const report = await auditSignatures({ root: rootDir, runner, dryRun: true });
    assert.equal(report.dryRun, true);
    assert.equal(runner.calls(), 0, 'dry-run 不许 spawn');
    assert.equal(report.plan.length, 2);
    const preSigning = report.plan.find((item) => item.version === '0.1.0');
    assert.equal(preSigning.action, 'skipped:pre_signing_build');
    assert.equal(report.rules.since, EXPECTED.since);
    assert.deepEqual(report.plan.find((item) => item.version === '0.1.3').action, 'audit');
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('CLI 用法错误 exit 2（不认识参数、--since 不是 x.y.z、指纹不是 40 位十六进制）', () => {
  for (const args of [['--bogus'], ['--since', '1.2'], ['--expect-thumbprint', 'zz']]) {
    const result = spawnSync(process.execPath, [SCRIPT].concat(args), { encoding: 'utf8' });
    assert.equal(result.status, 2, '参数 ' + args.join(' ') + ' 应当 exit 2，实际 ' + result.status);
    assert.match(result.stderr, /用法错误/);
  }
});

test('源码守卫：默认常量与 0.1.3 发行说明一致，且复用 verify-signature.ps1', () => {
  const source = fs.readFileSync(SCRIPT, 'utf8');
  const doc = fs.readFileSync(path.join(REPO, 'docs', '发行说明_0.1.3_2026-10-21.md'), 'utf8');
  // 主体与指纹是文档 §3 那张表的逐字拷贝；两边漂了就是有人在悄悄换证书。
  assert.ok(doc.includes(EXPECTED.subject), '发行说明里必须有 ' + EXPECTED.subject);
  assert.ok(source.includes("'" + EXPECTED.subject + "'"), '脚本里必须有主体常量');
  assert.ok(doc.includes(EXPECTED.thumbprint), '发行说明里必须有指纹 ' + EXPECTED.thumbprint);
  assert.ok(source.includes(EXPECTED.thumbprint), '脚本里必须有指纹常量');
  assert.equal(EXPECTED.since, '0.1.1');
  // UnknownError 是合规状态（未导入受信任根），不是失败。
  assert.deepEqual(EXPECTED.statuses.slice(), ['Valid', 'UnknownError']);
  // 取数必须走 verify-signature.ps1，不许在审计脚本里再写一份 Authenticode 读取。
  assert.equal(source.includes('Get-' + 'AuthenticodeSignature'), false, '审计脚本不许自己读 Authenticode');
  assert.match(source, /verify-signature\.ps1/);
});

// 构建期自查是同步的（build-clean-installer.cjs 是纯顶层脚本），所以这里另起一个同步 runner ——
// 上面的 fakeRunner 是 async，喂给 auditSignedTree 只会拿到 Promise，验证不了真路径。
function syncRunner(payload) {
  const seen = [];
  const runner = (request) => {
    seen.push(request);
    const value = typeof payload === 'function' ? payload(request) : payload;
    if (value && value instanceof Error) throw value;
    const outcome = typeof value === 'string' ? { stdout: value } : value;
    return { ok: true, exitCode: 1, stdout: '', ...outcome };
  };
  runner.seen = seen;
  return runner;
}

test('auditSignedTree 只看这一层的 .exe，子目录不进去（recursive:false）', () => {
  const dir = tempRoot();
  try {
    fs.writeFileSync(path.join(dir, '鲸鱼娘工作台.exe'), 'MZ 主程序');
    fs.mkdirSync(path.join(dir, 'resources', 'runtime'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'resources', 'runtime', 'python.exe'), 'MZ 第三方运行时');
    fs.writeFileSync(path.join(dir, 'notes.txt'), '不是 exe');
    const flat = auditSignedTree({ dir, recursive: false, runner: syncRunner(verifyOutput()) });
    assert.equal(flat.ok, true);
    assert.equal(flat.checked, 1);
    assert.equal(flat.results[0].name, '鲸鱼娘工作台.exe');
    // 递归时会连 third-party 运行时一起验 —— 默认行为没变，只是构建门显式只要根目录。
    const deep = auditSignedTree({ dir, runner: syncRunner(verifyOutput()) });
    assert.equal(deep.checked, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditSignedTree 空目录不算通过：ok:false 且 checked 0', () => {
  const dir = tempRoot();
  try {
    const report = auditSignedTree({ dir, recursive: false, runner: syncRunner(verifyOutput()) });
    assert.equal(report.ok, false);
    assert.equal(report.checked, 0);
    assert.deepEqual(report.violations, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditSignedTree 换错证书就红，且点名是哪个 exe', () => {
  const dir = tempRoot();
  try {
    fs.writeFileSync(path.join(dir, 'a.exe'), 'MZ');
    fs.writeFileSync(path.join(dir, 'b.exe'), 'MZ');
    // a.exe 用别的证书签的（自签指纹换了），b.exe 正常。
    const report = auditSignedTree({
      dir,
      recursive: false,
      runner: syncRunner((request) => (path.basename(request.file) === 'a.exe'
        ? verifyOutput({ THUMBPRINT: '0123456789ABCDEF0123456789ABCDEF01234567' })
        : verifyOutput())),
    });
    assert.equal(report.ok, false);
    assert.equal(report.checked, 2);
    assert.equal(report.violations.length, 1);
    assert.equal(report.violations[0].name, 'a.exe');
    assert.deepEqual(report.violations[0].reasons, ['thumbprint_mismatch']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditSignedTree 未签名 / 超时 / 抛错一律算违规，绝不静默放过', () => {
  const dir = tempRoot();
  try {
    fs.writeFileSync(path.join(dir, 'a.exe'), 'MZ');
    const unsigned = auditSignedTree({ dir, recursive: false, runner: syncRunner(verifyOutput({ STATUS: 'NotSigned', SUBJECT: null, THUMBPRINT: null, TIMESTAMPED: null })) });
    assert.deepEqual(unsigned.violations[0].reasons, ['not_signed']);
    const timedOut = auditSignedTree({ dir, recursive: false, runner: syncRunner({ ok: false, timedOut: true }) });
    assert.deepEqual(timedOut.violations[0].reasons, ['verify_timeout']);
    const thrown = auditSignedTree({ dir, recursive: false, runner: syncRunner(new Error('powershell 起不来')) });
    assert.deepEqual(thrown.violations[0].reasons, ['verify_failed']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('源码守卫：打包成功后、打印汇总前跑签名自查，且构建门只要每层根目录', () => {
  const source = fs.readFileSync(path.join(REPO, 'scripts', 'build-clean-installer.cjs'), 'utf8');
  const buildAt = source.indexOf('assert.equal(result.status, 0');
  const gateAt = source.indexOf('auditSignedTree({ dir: output, recursive: false })');
  const printAt = source.indexOf('process.stdout.write(JSON.stringify(buildSummary');
  assert.ok(buildAt > 0 && gateAt > 0 && printAt > 0, '三个锚点都必须在源码里');
  assert.ok(gateAt > buildAt, '自查必须在打包成功之后');
  assert.ok(gateAt < printAt, '自查必须在打印汇总之前（否则坏了也算构建成功）');
  assert.match(source, /auditSignedTree\(\{ dir: path\.join\(output, 'win-unpacked'\), recursive: false \}\)/);
  assert.ok(source.includes('Signature self-check failed'), '失败文案要点明是签名自查');
});
