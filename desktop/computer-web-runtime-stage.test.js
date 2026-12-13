'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { Readable, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { validateEntries, zipFooter, byteGuard, preflightZip, preflightTar, preflight, SOURCES } = require('../scripts/browser-runtime-stage.cjs');
const { safeRelative, LIMITS, PIN } = require('./computer-web-runtime');
function row(name = 'chrome-win64/chrome.exe', extras = {}) {
  return { path: name, type: 'File', size: 10, ...extras };
}
function zip(rows) {
  const bodies = [], central = []; let offset = 0;
  for (const value of rows) {
    const name = Buffer.from(value.name), bytes = Buffer.from(value.bytes || 'fixture');
    const compressed = zlib.deflateRawSync(bytes), crc = zlib.crc32(bytes);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(name.length, 26);
    const header = Buffer.alloc(46); header.writeUInt32LE(0x02014b50, 0); header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6); header.writeUInt16LE(8, 10); header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(compressed.length, 20); header.writeUInt32LE(bytes.length, 24); header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    bodies.push(local, name, compressed); central.push(header, name); offset += local.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(rows.length, 8); end.writeUInt16LE(rows.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...bodies, directory, end]);
}
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'runtime-archive-test-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir())); assert(path.basename(root).startsWith('runtime-archive-test-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}
test('R3e2 safe archive rows include only exact official First Run space exception', () => {
  assert(safeRelative('chromium/chrome-win64/First Run'));
  for (const name of ['sdk/package/First Run', 'chromium/chrome-win64/First Run.exe', 'chromium/chrome-win64/First Run ', 'chromium/other/First Run']) assert.equal(safeRelative(name), false);
  assert.equal(validateEntries([row(), row('chrome-win64/First Run', { size: 8 })], 'chrome-win64').files, 2);
  assert.throws(() => validateEntries([row('chrome-win64/Other File')], 'chrome-win64'), /archive_unsafe_path/);
  assert.throws(() => validateEntries([row('chrome-win64/First Run', { size: 9 })], 'chrome-win64'), /archive_unsafe_path/);
});
for (const [label, rows, reason] of [
  ['traversal', [row('chrome-win64/../bad')], 'archive_unsafe_path'],
  ['absolute', [row('/chrome-win64/a')], 'archive_unsafe_path'],
  ['ADS', [row('chrome-win64/a:stream')], 'archive_unsafe_path'],
  ['symlink', [row('chrome-win64/link', { type: 'SymbolicLink' })], 'archive_entry_type'],
  ['hardlink', [row('chrome-win64/link', { type: 'Link' })], 'archive_entry_type'],
  ['duplicate', [row(), row('chrome-win64/CHROME.exe')], 'archive_duplicate_path'],
  ['file-parent collision', [row('chrome-win64/a/b'), row('chrome-win64/a')], 'archive_file_directory_collision'],
  ['oversize', [row(undefined, { size: LIMITS.fileBytes + 1 })], 'archive_size_limit'],
  ['encrypted', [row(undefined, { zip: { flags: 1, compressionMethod: 8, externalFileAttributes: 0 } })], 'archive_zip_flags'],
  ['Unix ZIP symlink', [row(undefined, { zip: { flags: 0, compressionMethod: 8, externalFileAttributes: 0xa0000000 } })], 'archive_entry_type']
]) test(`R3e2 archive rejects ${label}`, () => { assert.throws(() => validateEntries(rows, 'chrome-win64'), new RegExp(reason)); });
test('R3e2 ZIP directory preflight bounds records/size and rejects ZIP64 or trailing bytes', () => {
  const bytes = zip([{ name: 'chrome-win64/chrome.exe' }]); assert.equal(zipFooter(bytes, bytes.length).count, 1);
  const huge = Buffer.from(bytes); huge.writeUInt16LE(0xffff, huge.length - 12);
  assert.throws(() => zipFooter(huge, huge.length), /archive_zip_directory_limit/);
  const trailing = Buffer.concat([bytes, Buffer.from('extra')]); assert.throws(() => zipFooter(trailing, trailing.length), /archive_zip_footer/);
});
test('R3e2 ZIP local filename cannot disagree with the approved central directory', async t => {
  const root = await fixture(t), filename = path.join(root, 'fixture.zip');
  const bytes = zip([{ name: 'chrome-win64/chrome.exe' }]); await fs.writeFile(filename, bytes);
  const result = await preflightZip(filename); assert.equal(result.summary.files, 1);
  bytes[30] = 120; await fs.writeFile(filename, bytes);
  await assert.rejects(preflightZip(filename), /archive_zip_header/);
  assert.deepEqual(await fs.readdir(root), ['fixture.zip']);
});
test('R3e2 ZIP duplicate names are rejected before any extraction', async t => {
  const root = await fixture(t), filename = path.join(root, 'fixture.zip');
  await fs.writeFile(filename, zip([{ name: 'chrome-win64/chrome.exe' }, { name: 'chrome-win64/chrome.exe' }]));
  await assert.rejects(preflightZip(filename), /archive_duplicate_path/);
});
test('R3e2 streaming extraction checks real expanded bytes and CRC, not just ZIP declarations', async () => {
  const bytes = Buffer.from('small fixture');
  const sink = () => new Writable({ write(chunk, encoding, callback) { callback(); } });
  await pipeline(Readable.from([bytes]), byteGuard(bytes.length, zlib.crc32(bytes)), sink());
  await assert.rejects(pipeline(Readable.from([bytes]), byteGuard(bytes.length - 1, zlib.crc32(bytes)), sink()), /archive_inflated_size/);
  await assert.rejects(pipeline(Readable.from([bytes]), byteGuard(bytes.length, 0), sink()), /archive_crc_or_size/);
});
test('R3e2 tar preflight handles safe package and refuses foreign prefix without extracting', async t => {
  const root = await fixture(t), archive = path.join(root, 'fixture.tgz');
  await fs.mkdir(path.join(root, 'package')); await fs.writeFile(path.join(root, 'package/index.js'), 'throw Error("not executed")');
  const tar = require('tar'); await tar.c({ file: archive, cwd: root, gzip: true }, ['package']);
  assert.equal((await preflightTar(archive)).summary.files, 1);
  await fs.writeFile(path.join(root, 'foreign.txt'), 'no'); await tar.c({ file: archive, cwd: root, gzip: true }, ['foreign.txt']);
  await assert.rejects(preflightTar(archive), /archive_unsafe_path/);
});
test('R3e2 utility only accepts named project staging dirs, not user browser caches', async () => {
  await assert.rejects(preflight(os.tmpdir()), /archive_stage_scope/);
  assert.equal(SOURCES.browser, PIN.browserURL);
  assert.equal(SOURCES.browserFinal, 'https://storage.googleapis.com/chrome-for-testing-public/153.0.8010.12/win64/chrome-win64.zip');
});
test('R3e2 acquisition helper requires fixed SRI and exact redirect, never installs or starts', async () => {
  const source = await fs.readFile(path.resolve(__dirname, '../scripts/acquire-browser-runtime.ps1'), 'utf8');
  assert.match(source, /AllowAutoRedirect = \$false/); assert.match(source, /Headers\.Location -ceq \$ApprovedRedirect/);
  assert.match(source, /FileMode\]::CreateNew/); assert.match(source, /integrity -cne \$expectedIntegrity/);
  assert.doesNotMatch(source, /Start-Process|npm\.cmd|npx\.cmd|install-deps|--no-sandbox/);
});
