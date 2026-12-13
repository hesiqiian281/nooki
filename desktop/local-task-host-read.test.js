'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mod = require('./local-task-host-read.contract');
const { readFixture, readHostFile, MAX_BYTES } = mod;

const ROOT = path.resolve(__dirname, '..');
const FIXTURE = path.join(ROOT, 'scripts', 'fixtures', 'local-task-capability.fixture.json');
const CACHE = path.join(ROOT, '.runtime-cache');

// 临时文件落在 .runtime-cache 下（.gitignore:6 已覆盖），跑完删掉，仓库里不留垃圾。
function scratch(t) {
  fs.mkdirSync(CACHE, { recursive: true });
  const dir = fs.mkdtempSync(path.join(CACHE, 'host-read-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function outsideFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-read-escape-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, 'outside.txt');
  fs.writeFileSync(target, 'outside\n');
  return target;
}

test('L0 read 回执恰好是 §2 第 8 步的五键，bytes/sha256 由现场字节算出', () => {
  const raw = fs.readFileSync(FIXTURE);
  // 采集锚点先与盘上字节对齐，再与模块返回值对齐：三方一致才算证明，不是常量回读。
  assert.equal(raw.length, 439, 'fixture is no longer the collected 439 bytes');
  const liveSha256 = crypto.createHash('sha256').update(raw).digest('hex');
  assert.equal(liveSha256.slice(0, 8), 'eda1e05e', 'fixture sha256 no longer starts with eda1e05e');

  const result = readFixture({});
  assert.deepEqual(Object.keys(result).sort(), ['bytes', 'dev', 'ino', 'mtimeMs', 'sha256']);
  assert.equal(typeof result.bytes, 'string');
  assert.equal(result.bytes, raw.toString('utf8'));
  assert.equal(result.bytes.includes('"local_fixture_echo"'), true);
  assert.equal(result.sha256, liveSha256);
  assert.equal(Number.isInteger(result.dev), true);
  assert.equal(Number.isInteger(result.ino), true);
  assert.equal(typeof result.mtimeMs, 'number');
  assert.equal(Object.isFrozen(result), true);
  assert.deepEqual(readFixture(), result);
  // 导出面保持最小：只有入口、可注入的任意路径读取与上限常量。
  assert.deepEqual(Object.keys(mod).sort(), ['MAX_BYTES', 'readFixture', 'readHostFile']);
  assert.equal(MAX_BYTES, 8192);
});

test('L0 read 参数必须为空：空对象之外的任何键都是 host_read_arguments', () => {
  assert.throws(() => readFixture({ path: FIXTURE }), { message: /^host_read_arguments/ });
  assert.throws(() => readFixture({ capability: 'read' }), { message: /^host_read_arguments/ });
  assert.throws(() => readFixture({ text: '' }), { message: /^host_read_arguments/ });
  assert.throws(() => readFixture('scripts/fixtures/local-task-capability.fixture.json'), { message: /^host_read_arguments/ });
  assert.throws(() => readFixture([]), { message: /^host_read_arguments/ });
});

test('L0 read 第 1 步拒符号链接，并且停在第 1 步不进 open', (t) => {
  const dir = scratch(t);
  const target = path.join(dir, 'plain.txt');
  fs.writeFileSync(target, 'plain\n');
  let opened = 0;
  const io = {
    lstatSync: (target) => ({ ...fs.lstatSync(target), isSymbolicLink: () => true }),
    openSync: (...args) => { opened++; return fs.openSync(...args); },
  };
  assert.throws(() => readHostFile(target, { io }), { message: /^host_read_symlink/ });
  assert.equal(opened, 0);
});

test('L0 read 第 2 步拒仓库根之外的 realpath，前缀相同的兄弟目录也不算根内', (t) => {
  const target = outsideFile(t);
  assert.throws(() => readHostFile(target), { message: /^host_read_escape/ });
  assert.throws(() => readHostFile(FIXTURE, { rootDir: ROOT + '-evil' }), { message: /^host_read_escape/ });
});

test('L0 read 第 3 步之后按 MAX_BYTES 拒超限，且不读正文', (t) => {
  const dir = scratch(t);
  const big = path.join(dir, 'big.json');
  fs.writeFileSync(big, Buffer.alloc(MAX_BYTES + 1, 0x61));
  let reads = 0;
  const io = { readSync: (...args) => { reads++; return fs.readSync(...args); } };
  assert.throws(() => readHostFile(big, { io }), { message: /^host_read_oversize/ });
  assert.equal(reads, 0);

  const edge = path.join(dir, 'edge.json');
  fs.writeFileSync(edge, Buffer.alloc(MAX_BYTES, 0x61));
  // 恰好等于上限要放行：bytes 已是正文，长度才是边界证据。
  assert.equal(readHostFile(edge).bytes.length, MAX_BYTES);
});

test('L0 read 第 3 步：句柄身份与 lstat 不等（dev/ino/size）即拒', (t) => {
  const dir = scratch(t);
  const target = path.join(dir, 'plain.txt');
  fs.writeFileSync(target, 'plain\n');
  let calls = 0;
  // 用 dev / size 构造不等：两者都是小整数，加减精确。不用 ino —— 它在 NTFS 上可能已超过
  // 2^53（.runtime-cache 下实测 4.08e16，该量级 ULP=8），ino + 1 会舍入回原值，把这条分支测成假绿。
  const io = { fstatSync: (handle) => { calls++; const stat = fs.fstatSync(handle); return calls === 1 ? { ...stat, dev: stat.dev + 1 } : stat; } };
  assert.throws(() => readHostFile(target, { io }), { message: /^host_read_identity_changed: fstat dev\/ino\/size differs from lstat/ });
  assert.equal(calls, 1);

  let sizeCalls = 0;
  const sizeIo = { fstatSync: (handle) => { sizeCalls++; const stat = fs.fstatSync(handle); return sizeCalls === 1 ? { ...stat, size: stat.size + 1 } : stat; } };
  assert.throws(() => readHostFile(target, { io: sizeIo }), { message: /^host_read_identity_changed: fstat dev\/ino\/size differs from lstat/ });
  assert.equal(sizeCalls, 1);
});

test('L0 read 第 5 步：读到一半 mtimeMs 变了或读到长度不足即拒', (t) => {
  const dir = scratch(t);
  const target = path.join(dir, 'plain.txt');
  fs.writeFileSync(target, 'plain\n');

  let calls = 0;
  const io = { fstatSync: (handle) => { calls++; const stat = fs.fstatSync(handle); return calls === 2 ? { ...stat, mtimeMs: stat.mtimeMs + 1 } : stat; } };
  assert.throws(() => readHostFile(target, { io }), { message: /^host_read_identity_changed: fstat mtimeMs changed while reading/ });
  assert.equal(calls, 2);

  const shortRead = { readSync: () => 0 };
  assert.throws(() => readHostFile(target, { io: shortRead }), { message: /^host_read_identity_changed: short read/ });
});

test('L0 read 第 7 步：非 UTF-8 字节是 host_read_not_utf8', (t) => {
  const dir = scratch(t);
  const bad = path.join(dir, 'bad.bin');
  fs.writeFileSync(bad, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
  assert.throws(() => readHostFile(bad), { message: /^host_read_not_utf8: bytes are not valid UTF-8/ });
});
