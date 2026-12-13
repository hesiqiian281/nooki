'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// T13：L0 第一个真实能力 read 的 host 适配层本体。语义只照
// docs/L0_read能力host适配层最小设计_2026-10-23.md §1（读什么）、§2（八步同一性）、
// §3（越界映射表），不做改良。
// 本文件不接线（main.js / preload.js / tool-dispatcher.js 零引用）、不注册
// （desktop/local-task-handlers.contract.js 保持空表）、不填 manifest。
//
// 回执形状是 §2 第 8 步的字面结果 { bytes, sha256, dev, ino, mtimeMs }：bytes 是第 7 步
// 严格解码后的正文（string），sha256 与 dev/ino/mtimeMs 是它的身份证据。正文必须回传 ——
// 不回传的话第 7 步的解码回环就没有意义；而 MAX_BYTES = 8192 正是为了让 439 字节的正文
// 加上其它字段仍远低于协议侧 maxPayloadBytes 65536，使 host_result_invalid 兜底不可达。
// 越界一律抛错、不新增错误码（协议层把 handler 抛出的一切归成 host_failed，且不带异常
// 正文），所以 message 前缀是这些分支唯一可区分处，单测靠它定位分支。

const REPO_ROOT = path.resolve(__dirname, '..');
const FIXTURE_RELATIVE_PATH = 'scripts/fixtures/local-task-capability.fixture.json';
const FIXTURE_PATH = path.join(REPO_ROOT, FIXTURE_RELATIVE_PATH);
const MAX_BYTES = 8192;
const IDENTITY_FIELDS = ['dev', 'ino', 'size', 'mtimeMs'];

// io 端口默认就是 node:fs 实作，只有单测注入故障时才被替换（lstat / realpath / open 一族）。
const DEFAULT_IO = Object.freeze({
  lstatSync: fs.lstatSync,
  realpathSync: fs.realpathSync,
  openSync: fs.openSync,
  fstatSync: fs.fstatSync,
  readSync: fs.readSync,
  closeSync: fs.closeSync,
});

function hostError(prefix, detail) {
  return new Error(prefix + ': ' + detail);
}

// 仓库根前缀判定：先补分隔符再比，避免 "root-evil" 被当成 root 的子路径。
function insideRoot(real, root) {
  const normalizedRoot = path.resolve(root);
  const prefix = normalizedRoot.endsWith(path.sep) ? normalizedRoot : normalizedRoot + path.sep;
  const normalizedReal = path.resolve(real);
  return normalizedReal === normalizedRoot || normalizedReal.startsWith(prefix);
}

// 从句柄读恰好 size 字节；position 显式给 0，读到的长度由调用方断言（§2 第 4 步）。
function readExactly(io, handle, size) {
  const buffer = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const read = io.readSync(handle, buffer, offset, size - offset, offset);
    if (!(read > 0)) break;
    offset += read;
  }
  return buffer.subarray(0, offset);
}

function readHostFile(targetPath, options = {}) {
  const io = options.io ? { ...DEFAULT_IO, ...options.io } : DEFAULT_IO;
  const root = options.rootDir || REPO_ROOT;

  // ① lstat：先记身份，再断言非符号链接（不 open）。
  const before = io.lstatSync(targetPath);
  if (before.isSymbolicLink() !== false) throw hostError('host_read_symlink', 'lstat reports a symbolic link');

  // ② realpath 必须落在仓库根前缀内，越界连 open 都不做。
  const real = io.realpathSync(targetPath);
  if (typeof real !== 'string' || !insideRoot(real, root)) throw hostError('host_read_escape', 'realpath escapes the repo root');

  // ③ open 拿句柄 + fstat：句柄身份必须与第 1 步一致，否则第 1→3 步之间路径被换过。
  const handle = io.openSync(targetPath, 'r');
  let opened, bytes;
  try {
    opened = io.fstatSync(handle);
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) {
      throw hostError('host_read_identity_changed', 'fstat dev/ino/size differs from lstat');
    }
    // §3 ④：超限在第 3 步之后、读数之前拒，使 host_result_invalid 兜底不可达。
    if (opened.size > MAX_BYTES) throw hostError('host_read_oversize', 'size ' + opened.size + ' exceeds MAX_BYTES ' + MAX_BYTES);

    // ④ 从句柄读恰好 size 字节。
    bytes = readExactly(io, handle, opened.size);
    if (bytes.length !== opened.size) throw hostError('host_read_identity_changed', 'short read ' + bytes.length + ' != fstat size ' + opened.size);

    // ⑤ 再 fstat：就地改写检测，(dev, ino, size, mtimeMs) 四项全等。
    const after = io.fstatSync(handle);
    const drifted = IDENTITY_FIELDS.filter(field => after[field] !== opened[field]);
    if (drifted.length > 0) throw hostError('host_read_identity_changed', 'fstat ' + drifted.join('/') + ' changed while reading');
  } finally {
    io.closeSync(handle);
  }

  // ⑥ sha256。
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');

  // ⑦ 严格 UTF-8 解码，并用重编码回环钉住「解码没有偷偷改字节」。
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw hostError('host_read_not_utf8', 'bytes are not valid UTF-8'); }
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw hostError('host_read_not_utf8', 'utf8 round-trip differs from the bytes read');

  // ⑧ 回执：bytes 是解码后的正文，其余四个字段是它的身份证据。
  return Object.freeze({ bytes: text, sha256, dev: opened.dev, ino: opened.ino, mtimeMs: opened.mtimeMs });
}

// 能力的唯一入口：目标路径是常量，参数集必须为空（§3 ①，协议层的第二道）。
function readFixture(args) {
  if (args !== undefined && args !== null) {
    if (typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== 0) {
      throw hostError('host_read_arguments', 'read takes no arguments');
    }
  }
  return readHostFile(FIXTURE_PATH);
}

module.exports = Object.freeze({ readFixture, readHostFile, MAX_BYTES });
