'use strict';

// 只回答一件事：这个可执行文件里有没有嵌入 Authenticode 签名。
// 不判断证书是谁签的、可不可信——那要连证书链，界面上的「自签名」来自发行记录，不是这里判的。

const fs = require('node:fs');

const IMAGE_DIRECTORY_ENTRY_SECURITY = 4;

function readHeader(filePath, bytes) {
  const size = Number.isFinite(bytes) && bytes > 0 ? bytes : 4096;
  const handle = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(size);
    const read = fs.readSync(handle, buffer, 0, size, 0);
    return buffer.subarray(0, read);
  } finally {
    fs.closeSync(handle);
  }
}

// buffer 至少覆盖 DOS 头 + PE 头 + 可选头里那一项；读不满就按 truncated 处理，绝不猜。
function hasEmbeddedSignature(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 64) return { embedded: null, reason: 'truncated' };
  if (buffer.readUInt16LE(0) !== 0x5a4d) return { embedded: null, reason: 'not_pe' };
  const peOffset = buffer.readUInt32LE(0x3c);
  if (peOffset + 24 > buffer.length) return { embedded: null, reason: 'truncated' };
  if (buffer.readUInt32LE(peOffset) !== 0x00004550) return { embedded: null, reason: 'not_pe' };
  const magic = buffer.readUInt16LE(peOffset + 24);
  const dataDirectoryStart = magic === 0x20b ? 112 : magic === 0x10b ? 96 : -1;
  const countOffset = magic === 0x20b ? 108 : magic === 0x10b ? 92 : -1;
  if (dataDirectoryStart < 0) return { embedded: null, reason: 'not_pe' };
  const countAt = peOffset + 24 + countOffset;
  const directoryAt = peOffset + 24 + dataDirectoryStart + IMAGE_DIRECTORY_ENTRY_SECURITY * 8;
  if (directoryAt + 8 > buffer.length) return { embedded: null, reason: 'truncated' };
  const directoryCount = countAt + 4 > buffer.length ? 0 : buffer.readUInt32LE(countAt);
  if (directoryCount <= IMAGE_DIRECTORY_ENTRY_SECURITY) return { embedded: false, reason: 'no_signature' };
  const offset = buffer.readUInt32LE(directoryAt);
  const size = buffer.readUInt32LE(directoryAt + 4);
  if (!offset || !size) return { embedded: false, reason: 'no_signature' };
  return { embedded: true, reason: 'signed' };
}

function inspectSignature(filePath) {
  if (typeof filePath !== 'string' || filePath === '') return { embedded: null, reason: 'no_path' };
  let buffer = null;
  try {
    buffer = readHeader(filePath);
  } catch {
    return { embedded: null, reason: 'unreadable' };
  }
  return hasEmbeddedSignature(buffer);
}

// 源码运行时的固定答案。放在这里而不是 main.js，是因为 main.js 里任何 reason 字面量都必须登记进
// desktop/computer-diagnostics.js 的 REASONS（那条守卫只认诊断码，签名状态不是诊断码）。
function developmentSignature() {
  return { embedded: null, reason: 'development_build' };
}

module.exports = { developmentSignature, hasEmbeddedSignature, inspectSignature };
