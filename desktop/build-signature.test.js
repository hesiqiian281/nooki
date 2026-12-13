'use strict';

// 这里只钉「有没有嵌入签名」这一件事；证书是否受信任由发行记录说明，不在本模块判断。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { developmentSignature, hasEmbeddedSignature, inspectSignature } = require('./build-signature');

function peBuffer(options) {
  const opts = options || {};
  const magic = opts.magic === undefined ? 0x20b : opts.magic;
  const buffer = Buffer.alloc(1024);
  buffer.writeUInt16LE(0x5a4d, 0);
  const peOffset = 0x80;
  buffer.writeUInt32LE(peOffset, 0x3c);
  buffer.writeUInt32LE(0x00004550, peOffset);
  buffer.writeUInt16LE(magic, peOffset + 24);
  const countOffset = magic === 0x20b ? 108 : 92;
  const directoryStart = magic === 0x20b ? 112 : 96;
  buffer.writeUInt32LE(opts.directories === undefined ? 16 : opts.directories, peOffset + 24 + countOffset);
  const directoryAt = peOffset + 24 + directoryStart + 4 * 8;
  buffer.writeUInt32LE(opts.securityOffset === undefined ? 0 : opts.securityOffset, directoryAt);
  buffer.writeUInt32LE(opts.securitySize === undefined ? 0 : opts.securitySize, directoryAt + 4);
  return buffer;
}

test('a PE32+ image with a security directory counts as signed', () => {
  assert.deepEqual(hasEmbeddedSignature(peBuffer({ securityOffset: 0x2000, securitySize: 0x1234 })), { embedded: true, reason: 'signed' });
});

test('a PE32 image is read through its shorter optional header', () => {
  assert.deepEqual(hasEmbeddedSignature(peBuffer({ magic: 0x10b, securityOffset: 0x2000, securitySize: 0x40 })), { embedded: true, reason: 'signed' });
});

test('a zeroed security directory means no signature', () => {
  assert.deepEqual(hasEmbeddedSignature(peBuffer({})), { embedded: false, reason: 'no_signature' });
});

test('an offset without a size is not a signature', () => {
  assert.deepEqual(hasEmbeddedSignature(peBuffer({ securityOffset: 0x2000, securitySize: 0 })), { embedded: false, reason: 'no_signature' });
});

test('a file that declares fewer than five data directories has no room for one', () => {
  assert.deepEqual(hasEmbeddedSignature(peBuffer({ directories: 4, securityOffset: 0x2000, securitySize: 0x40 })), { embedded: false, reason: 'no_signature' });
});

test('anything that is not a PE image is refused instead of guessed', () => {
  assert.deepEqual(hasEmbeddedSignature(Buffer.from('not an executable at all, just a long line of plain text padding content', 'utf8')), { embedded: null, reason: 'not_pe' });
  assert.deepEqual(hasEmbeddedSignature(Buffer.alloc(0)), { embedded: null, reason: 'truncated' });
  assert.deepEqual(hasEmbeddedSignature(null), { embedded: null, reason: 'truncated' });
  const badEntry = peBuffer({});
  badEntry.writeUInt32LE(0, 0x3c);
  assert.deepEqual(hasEmbeddedSignature(badEntry), { embedded: null, reason: 'not_pe' });
  const truncated = peBuffer({}).subarray(0, 0x70);
  assert.deepEqual(hasEmbeddedSignature(truncated), { embedded: null, reason: 'truncated' });
});

test('the development answer is a fixed null that no diagnostic guard will mistake for a code', () => {
  assert.deepEqual(developmentSignature(), { embedded: null, reason: 'development_build' });
  assert.notEqual(developmentSignature(), developmentSignature());
});

test('inspectSignature reads only the header of a real file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-signature-'));
  const file = path.join(dir, 'fake.exe');
  fs.writeFileSync(file, peBuffer({ securityOffset: 0x2000, securitySize: 0x80 }));
  assert.deepEqual(inspectSignature(file), { embedded: true, reason: 'signed' });
  assert.deepEqual(inspectSignature(path.join(dir, 'missing.exe')), { embedded: null, reason: 'unreadable' });
  assert.deepEqual(inspectSignature(''), { embedded: null, reason: 'no_path' });
});

test('the app state reports the signature and the settings page shows it', () => {
  const read = (relative) => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');
  const main = read('desktop/main.js');
  assert.equal(main.includes("require('./build-signature')"), true);
  assert.equal(main.includes('inspectSignature(process.execPath)'), true);
  assert.equal(main.includes('developmentSignature()'), true);
  assert.equal(main.includes('function appBuildSignature()'), true);
  const appIpc = read('desktop/ipc-app.js');
  const stateAt = appIpc.indexOf("ipcMain.handle('app:state'");
  assert.equal(stateAt > 0, true);
  assert.equal(appIpc.indexOf('signature: deps.appBuildSignature(),') > stateAt, true);
  const html = read('ui/index.html');
  assert.equal(html.includes('id="app-signature"'), true);
  const app = read('ui/app.js');
  assert.equal(app.includes("$('app-signature').textContent = signatureText(current);"), true);
  assert.equal(app.includes('function signatureText(current)'), true);
});
