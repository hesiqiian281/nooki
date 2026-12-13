'use strict';
// 归档读回校验的离线单测：全部在临时目录里造假归档，不读 release-archive/、不 spawn 除了 node 自己以外的进程。
// 每条都走真实 sha256（文件都是几十字节），因为这里要验的正是「哈希算得对不对、对不上报不报」。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { verifyArchive, parseSums, fileSha256 } = require('../scripts/verify-archive.cjs');

const REPO = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO, 'scripts', 'verify-archive.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'archive-verify-'));
}

// 造一份真归档：files 是 { '0.1.1/xxx.exe': '内容' }，清单与 SHA256SUMS 都按真实哈希写。
function makeArchive(files, options) {
  const opts = options || {};
  const dir = tempDir();
  const entries = [];
  const sums = [];
  for (const [relative, content] of Object.entries(files || {})) {
    const file = path.join(dir, relative.split('/').join(path.sep));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    const parts = relative.split('/');
    const entry = {
      version: parts[0],
      name: parts.slice(1).join('/'),
      bytes: Buffer.byteLength(content),
      sha256: fileSha256(file),
    };
    entries.push(entry);
    sums.push(entry.sha256 + '  ' + relative);
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ updatedAt: '2026-01-01T00:00:00.000Z', entries }, null, 2));
  if (opts.sums !== false) fs.writeFileSync(path.join(dir, 'SHA256SUMS'), sums.join('\n') + (sums.length ? '\n' : ''));
  return dir;
}

function withArchive(files, options, run) {
  const dir = makeArchive(files, options);
  try {
    run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function reasonsOf(report) {
  return report.violations.flatMap((item) => item.reasons);
}

test('parseSums 认 sha256sum 的两空格格式，坏行原样留在 invalid 里', () => {
  const text = 'a'.repeat(64) + '  0.1.1/x.exe\r\n' + 'b'.repeat(64) + ' 0.1.2/y.exe\n' + 'garbage line\n';
  const parsed = parseSums(text);
  assert.equal(parsed.entries.get('0.1.1/x.exe'), 'a'.repeat(64));
  // 只有一个空格也认（旧工具会这么写），但哈希与路径的对应关系不许猜。
  assert.equal(parsed.entries.get('0.1.2/y.exe'), 'b'.repeat(64));
  assert.deepEqual(parsed.invalid, ['garbage line']);
});

test('清单与磁盘吻合时 verified，且 checked 等于条目数', () => {
  withArchive({ '0.1.1/鲸鱼娘工作台 Setup 0.1.1.exe': 'MZ 安装包' }, {}, (dir) => {
    const report = verifyArchive({ dir });
    assert.equal(report.ok, true);
    assert.equal(report.status, 'verified');
    assert.equal(report.checked, 1);
    assert.deepEqual(report.violations, []);
    assert.deepEqual(report.warnings, []);
  });
});

test('文件被加长 → 只报 bytes_mismatch，且不再白算一遍哈希', () => {
  withArchive({ '0.1.3/Setup.exe': 'MZ 原始内容' }, {}, (dir) => {
    const file = path.join(dir, '0.1.3', 'Setup.exe');
    const before = fs.readFileSync(file).length;
    const beforeHash = fileSha256(file);
    fs.writeFileSync(file, 'MZ 原始内容' + 'X');
    const report = verifyArchive({ dir });
    assert.equal(report.ok, false);
    assert.equal(report.status, 'mismatch');
    // 先报大小不符，就不再读 130MB 算哈希 —— 报一条真因比叠两条 noise 有用。
    assert.deepEqual(reasonsOf(report), ['bytes_mismatch']);
    assert.ok(report.violations[0].detail.includes('bytes 清单 ' + before + ' / 磁盘 ' + (before + 1)), report.violations[0].detail);
    assert.notEqual(fileSha256(file), beforeHash);
  });
});

test('同样大小的替换 → sha256_mismatch（大小对了不等于内容对了）', () => {
  withArchive({ '0.1.2/Setup.exe': 'MZ AAAA' }, {}, (dir) => {
    fs.writeFileSync(path.join(dir, '0.1.2', 'Setup.exe'), 'MZ BBBB');
    const report = verifyArchive({ dir });
    assert.deepEqual(reasonsOf(report), ['sha256_mismatch']);
    assert.match(report.violations[0].detail, /sha256 清单 [0-9a-f]{64} \/ 磁盘 [0-9a-f]{64}/);
  });
});

test('文件不见了 → file_missing；SHA256SUMS 里少一条 → sums_entry_missing', () => {
  withArchive({ '0.1.1/a.exe': 'MZ', '0.1.1/b.exe': 'MZ' }, {}, (dir) => {
    fs.rmSync(path.join(dir, '0.1.1', 'a.exe'));
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), fileSha256(path.join(dir, '0.1.1', 'b.exe')) + '  0.1.1/b.exe\n');
    const report = verifyArchive({ dir });
    assert.equal(report.ok, false);
    assert.deepEqual(reasonsOf(report).sort(), ['file_missing', 'sums_entry_missing']);
  });
});

test('两份口径对不上（SHA256SUMS 与清单不一致）→ sums_mismatch', () => {
  withArchive({ '0.1.1/a.exe': 'MZ' }, {}, (dir) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), 'c'.repeat(64) + '  0.1.1/a.exe\n');
    manifest.entries[0].sha256 = fileSha256(path.join(dir, '0.1.1', 'a.exe'));
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
    const report = verifyArchive({ dir });
    assert.deepEqual(reasonsOf(report), ['sums_mismatch']);
  });
});

test('SHA256SUMS 里多出一条清单没有的包 → sums_unknown_entry', () => {
  withArchive({ '0.1.1/a.exe': 'MZ' }, {}, (dir) => {
    fs.appendFileSync(path.join(dir, 'SHA256SUMS'), 'd'.repeat(64) + '  0.9.9/ghost.exe\n');
    const report = verifyArchive({ dir });
    assert.deepEqual(reasonsOf(report), ['sums_unknown_entry']);
    assert.equal(report.violations[0].detail, '0.9.9/ghost.exe');
  });
});

test('没有 SHA256SUMS → sums_missing（清单单独一份不足以校验）', () => {
  withArchive({ '0.1.1/a.exe': 'MZ' }, { sums: false }, (dir) => {
    const report = verifyArchive({ dir });
    assert.deepEqual(reasonsOf(report), ['sums_missing']);
  });
});

test('归档目录在但清单没了 → manifest_missing，不当成「没有归档」放过', () => {
  withArchive({ '0.1.1/a.exe': 'MZ' }, {}, (dir) => {
    fs.rmSync(path.join(dir, 'manifest.json'));
    const report = verifyArchive({ dir });
    assert.equal(report.ok, false);
    assert.deepEqual(reasonsOf(report), ['manifest_missing']);
  });
});

test('清单条目带路径穿越或坏形状时直接拒，且绝不去读目录外面', () => {
  const dir = tempDir();
  try {
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ entries: [
      { version: '0.1.1', name: '../../evil.exe', bytes: 1, sha256: 'a'.repeat(64) },
      { version: 'latest', name: 'x.exe', bytes: 1, sha256: 'a'.repeat(64) },
      { version: '0.1.1', name: 'y.exe', bytes: -1, sha256: 'a'.repeat(64) },
      { version: '0.1.1', name: 'z.exe', bytes: 1, sha256: 'nothex' },
    ] }));
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), '');
    const report = verifyArchive({ dir });
    assert.equal(report.ok, false);
    assert.deepEqual(reasonsOf(report).sort(), ['entry_bytes_invalid', 'entry_name_unsafe', 'entry_sha256_invalid', 'entry_version_invalid']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('清单外面多出来的文件只是 warning（可能刚归完还没写清单），不算违规', () => {
  withArchive({ '0.1.1/a.exe': 'MZ' }, {}, (dir) => {
    fs.writeFileSync(path.join(dir, '0.1.1', 'extra.exe'), 'MZ 还没登记');
    const report = verifyArchive({ dir });
    assert.equal(report.ok, true);
    assert.equal(report.warnings.length, 1);
    assert.match(report.warnings[0], /清单外的文件：0\.1\.1\/extra\.exe/);
  });
});

test('没有归档目录 = no_archive 且 ok（干净克隆上没有 release-archive/）', () => {
  const missing = path.join(os.tmpdir(), 'archive-verify-does-not-exist-' + Date.now());
  const report = verifyArchive({ dir: missing });
  assert.equal(report.ok, true);
  assert.equal(report.status, 'no_archive');
  assert.equal(report.checked, 0);
});

test('CLI：没有归档 exit 0，不符 exit 1，参数错 exit 2', () => {
  const missing = path.join(os.tmpdir(), 'archive-verify-cli-' + Date.now());
  const empty = spawnSync(process.execPath, [SCRIPT, '--dir', missing], { encoding: 'utf8' });
  assert.equal(empty.status, 0);
  assert.match(empty.stdout, /没有归档目录，跳过/);

  const dir = makeArchive({ '0.1.1/a.exe': 'MZ' });
  try {
    fs.writeFileSync(path.join(dir, '0.1.1', 'a.exe'), 'MZ 被改过');
    const broken = spawnSync(process.execPath, [SCRIPT, '--dir', dir], { encoding: 'utf8' });
    assert.equal(broken.status, 1);
    const summary = JSON.parse(broken.stdout.trim().split(/\r?\n/).pop());
    assert.equal(summary.ok, false);
    assert.equal(summary.status, 'mismatch');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  for (const args of [['--bogus'], ['--dir']]) {
    const bad = spawnSync(process.execPath, [SCRIPT].concat(args), { encoding: 'utf8' });
    assert.equal(bad.status, 2, args.join(' ') + ' 应当 exit 2');
    assert.match(bad.stderr, /用法：/);
  }
});

test('源码守卫：默认目录就是 release-archive，且 check-all 真的会跑它', () => {
  const source = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(source, /const DEFAULT_DIR = 'release-archive';/);
  // 写了不接进全量校验 = 没人跑 = 等于没写。
  const checkAll = fs.readFileSync(path.join(REPO, 'scripts', 'check-all.ps1'), 'utf8');
  assert.ok(checkAll.includes('verify-archive.cjs'), 'check-all.ps1 必须真的调用 scripts/verify-archive.cjs');
});

// 这条守卫是踩出来的：check-all.ps1 没有 BOM，PowerShell 5.1 按 ANSI(936) 解码——
// 一行中文注释的最后一个字节会把换行吃掉，紧随其后的 Invoke-Check 整条变成注释的一部分，
// 于是「脚本里明明写了，跑起来一声不响地跳过」。解析器不报错，exit code 还是 0。
// 所以这个文件必须保持纯 ASCII；要写中文就另起一个 UTF-8 BOM 的文件。
test('守卫：check-all.ps1 必须是纯 ASCII（否则中文注释会静默吞掉下一行）', () => {
  const bytes = fs.readFileSync(path.join(REPO, 'scripts', 'check-all.ps1'));
  const offenders = bytes.toString('utf8').split(/\r?\n/)
    .map((line, index) => ({ line, number: index + 1 }))
    .filter((item) => /[^\x00-\x7F]/.test(item.line));
  assert.deepEqual(offenders.map((item) => item.number), [], '第一个非 ASCII 行：' + (offenders[0] ? offenders[0].number + ' ' + offenders[0].line.slice(0, 80) : ''));
  assert.equal(bytes[0], 0x70, 'check-all.ps1 仍应无 BOM（首字节是 p）');
});
