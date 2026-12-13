'use strict';
// Maintenance archive preflight/extraction, not a runtime loader. Uses only
// existing archive utilities; never requires any code from downloaded packages.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { PIN, LIMITS, safeRelative } = require('../desktop/computer-web-runtime');
const { PUBLISHED_INTEGRITY } = require('../desktop/computer-web-playwright');
const tar = require('tar');
const unzipper = require('unzipper');
const SOURCES = Object.freeze({ registry: 'https://registry.npmjs.org/playwright-core/1.63.0',
  sdk: 'https://registry.npmjs.org/playwright-core/-/playwright-core-1.63.0.tgz',
  cft: 'https://googlechromelabs.github.io/chrome-for-testing/153.0.8010.12.json',
  browser: PIN.browserURL,
  browserFinal: 'https://storage.googleapis.com/chrome-for-testing-public/153.0.8010.12/win64/chrome-win64.zip' });
function check(value, reason) { if (!value) throw Error(reason); }
async function ordinary(file, directory = false) {
  const stat = await fsp.lstat(file);
  check(!stat.isSymbolicLink() && (directory ? stat.isDirectory() : stat.isFile()), 'archive_path_alias');
  check(path.resolve(await fsp.realpath(file)).toLowerCase() === path.resolve(file).toLowerCase(), 'archive_path_alias');
  return stat;
}
function validateEntries(rows, prefix) {
  check(Array.isArray(rows) && rows.length > 0 && rows.length <= LIMITS.files + LIMITS.directories, 'archive_entry_limit');
  const names = new Set(), files = new Set(); let total = 0, count = 0, directories = 0;
  for (const row of rows) {
    const name = row.type === 'Directory' && row.path.endsWith('/') ? row.path.slice(0, -1) : row.path;
    const fixedFirstRun = prefix === 'chrome-win64' && name === 'chrome-win64/First Run'
      && row.type === 'File' && row.size === 8;
    check((safeRelative(name) || fixedFirstRun) && name.split('/').length <= LIMITS.depth
      && (name === prefix || name.startsWith(prefix + '/')), 'archive_unsafe_path');
    check(row.type === 'File' || row.type === 'Directory', 'archive_entry_type');
    check(!names.has(name.toLowerCase()), 'archive_duplicate_path'); names.add(name.toLowerCase());
    check(Number.isSafeInteger(row.size) && row.size >= 0 && row.size <= LIMITS.fileBytes, 'archive_size_limit');
    if (row.zip) {
      check(Number.isInteger(row.zip.flags) && (row.zip.flags & ~0x808) === 0
        && [0, 8].includes(row.zip.compressionMethod), 'archive_zip_flags');
      const attributes = row.zip.externalFileAttributes >>> 0, mode = (attributes >>> 16) & 0xf000;
      check(!(attributes & 0x400) && (mode === 0 || mode === (row.type === 'File' ? 0x8000 : 0x4000)), 'archive_entry_type');
    }
    if (row.type === 'Directory') {
      check(row.size === 0 && ++directories <= LIMITS.directories, 'archive_directory_limit');
    } else {
      check(row.size > 0 && ++count <= LIMITS.files && (total += row.size) <= LIMITS.totalBytes, 'archive_size_limit');
      files.add(name.toLowerCase());
    }
  }
  for (const name of names) {
    const parts = name.split('/');
    for (let index = 1; index < parts.length; index++) check(!files.has(parts.slice(0, index).join('/')), 'archive_file_directory_collision');
  }
  return { files: count, directories, bytes: total };
}
async function hashes(file, maxBytes) {
  const before = await ordinary(file);
  check(before.size > 0 && before.size <= maxBytes, 'archive_size_limit');
  const values = ['sha256', 'sha512', 'md5'].map(name => [name, crypto.createHash(name)]);
  let bytes = 0;
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 64 * 1024 })) {
    check((bytes += chunk.length) <= maxBytes, 'archive_size_limit');
    values.forEach(([, hash]) => hash.update(chunk));
  }
  const after = await ordinary(file);
  check(bytes === before.size && [before.ino, before.size, before.mtimeMs, before.ctimeMs].join('|')
    === [after.ino, after.size, after.mtimeMs, after.ctimeMs].join('|'), 'archive_changed');
  return { bytes, sha256: values[0][1].digest('hex'), sha512: values[1][1].digest('base64'), md5: values[2][1].digest('base64') };
}
function zipFooter(buffer, archiveBytes) {
  let offset = -1;
  for (let i = buffer.length - 22; i >= 0; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50 && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) { offset = i; break; }
  }
  check(offset >= 0, 'archive_zip_footer');
  const disk = buffer.readUInt16LE(offset + 4), startDisk = buffer.readUInt16LE(offset + 6);
  const count = buffer.readUInt16LE(offset + 10), onDisk = buffer.readUInt16LE(offset + 8);
  const size = buffer.readUInt32LE(offset + 12), start = buffer.readUInt32LE(offset + 16);
  check(disk === 0 && startDisk === 0 && count === onDisk && count > 0
    && count !== 0xffff && count <= LIMITS.files + LIMITS.directories
    && start !== 0xffffffff && size <= 4 * 1024 * 1024
    && start + size === archiveBytes - buffer.length + offset, 'archive_zip_directory_limit');
  return { count, start, size };
}
async function preflightZip(file) {
  const stat = await ordinary(file); const handle = await fsp.open(file, 'r');
  let footer;
  try {
    const tail = Buffer.alloc(Math.min(stat.size, 65557));
    const { bytesRead } = await handle.read(tail, 0, tail.length, stat.size - tail.length);
    check(bytesRead === tail.length, 'archive_changed'); footer = zipFooter(tail, stat.size);
  } finally { await handle.close(); }
  const archive = await unzipper.Open.file(file, { tailSize: 65557 });
  check(archive.files.length === footer.count && archive.offsetToStartOfCentralDirectory === footer.start, 'archive_zip_footer');
  const rows = archive.files.map(row => ({ path: row.path, type: row.type, size: row.uncompressedSize, zip: row }));
  const summary = validateEntries(rows, 'chrome-win64');
  const headerHandle = await fsp.open(file, 'r');
  try {
    for (const row of archive.files) {
      check(row.signature === 0x02014b50 && row.diskNumber === 0
        && row.pathBuffer.equals(Buffer.from(row.path, 'utf8')), 'archive_zip_header');
      const fixed = Buffer.alloc(30);
      check((await headerHandle.read(fixed, 0, fixed.length, row.offsetToLocalFileHeader)).bytesRead === 30, 'archive_zip_header');
      const length = fixed.readUInt16LE(26), extra = fixed.readUInt16LE(28);
      check(fixed.readUInt32LE(0) === 0x04034b50 && fixed.readUInt16LE(6) === row.flags
        && fixed.readUInt16LE(8) === row.compressionMethod && length === row.pathBuffer.length
        && row.offsetToLocalFileHeader + 30 + length + extra + row.compressedSize <= footer.start, 'archive_zip_header');
      const localName = Buffer.alloc(length);
      check((await headerHandle.read(localName, 0, length, row.offsetToLocalFileHeader + 30)).bytesRead === length
        && localName.equals(row.pathBuffer), 'archive_zip_header');
    }
  } finally { await headerHandle.close(); }
  return { archive, rows, summary };
}
async function preflightTar(file) {
  const rows = []; let invalid = false;
  await tar.t({ file, strict: true, maxReadSize: 64 * 1024, maxDecompressionRatio: 100,
    onReadEntry(entry) {
      if (rows.length >= LIMITS.files + LIMITS.directories) { invalid = true; return; }
      rows.push({ path: entry.path, type: entry.type, size: entry.size });
    } });
  check(!invalid, 'archive_entry_limit');
  return { rows, summary: validateEntries(rows, 'package') };
}
async function readJson(file) {
  check((await ordinary(file)).size <= 1024 * 1024, 'archive_metadata_limit');
  return JSON.parse(await fsp.readFile(file, 'utf8'));
}
async function preflight(stage) {
  stage = path.resolve(stage);
  const cache = path.resolve(__dirname, '../.runtime-cache');
  check(path.dirname(stage).toLowerCase() === cache.toLowerCase()
    && /^browser-runtime-r3e2-[a-f0-9]{32}$/.test(path.basename(stage)), 'archive_stage_scope');
  await ordinary(stage, true);
  const metadata = await readJson(path.join(stage, 'registry.json'));
  const provenance = await readJson(path.join(stage, 'acquisition.json'));
  const cft = await readJson(path.join(stage, 'cft-version.json'));
  check(metadata.name === 'playwright-core' && metadata.version === PIN.sdkVersion
    && metadata.license === 'Apache-2.0' && metadata.dist?.tarball === SOURCES.sdk
    && metadata.dist?.integrity === PUBLISHED_INTEGRITY && !metadata.dependencies, 'archive_sdk_metadata');
  check(cft.version === PIN.chromiumVersion && cft.downloads?.chrome?.filter(row =>
    row.platform === 'win64' && row.url === SOURCES.browserFinal).length === 1, 'archive_browser_metadata');
  check(provenance.schema === 1 && provenance.status === 'downloaded_not_executed'
    && provenance.available === false && provenance.receipts?.length === 4, 'archive_provenance');
  const sources = [['registry.json', SOURCES.registry, SOURCES.registry, 1048576],
    ['cft-version.json', SOURCES.cft, SOURCES.cft, 1048576],
    ['playwright-core-1.63.0.tgz', SOURCES.sdk, SOURCES.sdk, 33554432],
    ['chrome-win64.zip', SOURCES.browser, SOURCES.browserFinal, 536870912]];
  const digests = {};
  for (const [name, url, finalUrl, maxBytes] of sources) {
    const receipt = provenance.receipts.filter(row => row.name === name);
    check(receipt.length === 1 && receipt[0].url === url && receipt[0].finalUrl === finalUrl, 'archive_provenance');
    const hash = await hashes(path.join(stage, name), maxBytes);
    check(hash.sha256 === receipt[0].sha256 && hash.bytes === receipt[0].bytes, 'archive_hash_mismatch');
    if (name.endsWith('.tgz')) check('sha512-' + hash.sha512 === PUBLISHED_INTEGRITY, 'archive_sdk_integrity');
    if (name.endsWith('.zip')) {
      const md5 = /(?:^|,)\s*md5=([A-Za-z0-9+/]+={0,2})(?:,|$)/.exec(receipt[0].storageHash || '');
      check(md5 && md5[1] === hash.md5, 'archive_browser_transport_hash');
    }
    digests[name] = hash;
  }
  const sdk = await preflightTar(path.join(stage, 'playwright-core-1.63.0.tgz'));
  const browser = await preflightZip(path.join(stage, 'chrome-win64.zip'));
  return { stage, sdk, browser, digests };
}
function byteGuard(expectedSize, expectedCrc32) {
  let bytes = 0, crc = 0;
  return new Transform({ transform(chunk, encoding, callback) {
    bytes += chunk.length;
    if (bytes > expectedSize) { callback(Error('archive_inflated_size')); return; }
    crc = zlib.crc32(chunk, crc); callback(null, chunk);
  }, flush(callback) {
    callback(bytes !== expectedSize || crc !== expectedCrc32 ? Error('archive_crc_or_size') : null);
  } });
}
async function extract(report) {
  const { stage, sdk, browser, digests } = report;
  const root = path.join(stage, 'artifact');
  await fsp.mkdir(root); // Never overwrite or reuse an existing tree.
  const sdkRoot = path.join(root, 'sdk'); await fsp.mkdir(sdkRoot);
  const sdkRows = new Map(sdk.rows.map(row => [row.path, row])); let refused = false;
  await tar.x({ file: path.join(stage, 'playwright-core-1.63.0.tgz'), cwd: sdkRoot,
    strict: true, preservePaths: false, preserveOwner: false, noMtime: true,
    maxReadSize: 64 * 1024, maxDepth: LIMITS.depth, maxDecompressionRatio: 100,
    filter(name, entry) {
      const expected = sdkRows.get(name);
      if (!expected || expected.type !== entry.type || expected.size !== entry.size) { refused = true; return false; }
      return true;
    } });
  check(!refused, 'archive_changed');
  const chromiumRoot = path.join(root, 'chromium'); await fsp.mkdir(chromiumRoot);
  for (const row of browser.archive.files) {
    const target = path.join(chromiumRoot, ...row.path.replace(/\/$/, '').split('/'));
    if (row.type === 'Directory') { await fsp.mkdir(target, { recursive: true }); continue; }
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await pipeline(row.stream(), byteGuard(row.uncompressedSize, row.crc32), fs.createWriteStream(target, { flags: 'wx' }));
  }
  for (const name of ['playwright-core-1.63.0.tgz', 'chrome-win64.zip']) {
    check((await hashes(path.join(stage, name), 536870912)).sha256 === digests[name].sha256, 'archive_changed');
  }
  const files = [];
  for (const [prefix, rows] of [['sdk/', sdk.rows], ['chromium/', browser.rows]]) {
    for (const row of rows.filter(value => value.type === 'File')) {
      const name = prefix + row.path, value = await hashes(path.join(root, ...name.split('/')), LIMITS.fileBytes);
      check(value.bytes === row.size, 'archive_extracted_size'); files.push({ path: name, size: value.bytes, sha256: value.sha256 });
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  // Candidate only. Selecting notice paths or hashing the same archive does not
  // approve provenance, licenses, executable authenticity, or future launch.
  const noticeCandidates = files.filter(row => /(?:^|\/)(?:LICENSE[^/]*|NOTICE[^/]*|COPYING[^/]*|ABOUT|credits[^/]*)$/i.test(row.path)).map(row => row.path);
  const candidate = { schema: 1, sdkVersion: PIN.sdkVersion, chromiumRevision: PIN.chromiumRevision,
    chromiumVersion: PIN.chromiumVersion, platform: PIN.platform, arch: PIN.arch, files,
    licenseFiles: noticeCandidates };
  await fsp.writeFile(path.join(stage, 'manifest.candidate.json'), JSON.stringify(candidate, null, 2) + '\n', { flag: 'wx' });
  const result = { status: 'extracted_pending_review', available: false,
    sdk: sdk.summary, browser: browser.summary, files: files.length, noticeCandidates,
    boundary: 'Safe extraction and candidate inventory only; SDK SRI and browser transport MD5 checked. No package code/binary executed, no approved manifest or driver.' };
  await fsp.writeFile(path.join(stage, 'extraction.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  return result;
}
async function main(args) {
  check(args.length === 2 && ['inspect', 'extract'].includes(args[0]), 'Usage: node scripts/browser-runtime-stage.cjs inspect|extract STAGE');
  const report = await preflight(args[1]);
  const result = args[0] === 'extract' ? await extract(report) : { status: 'archives_checked_not_extracted', available: false,
    sdk: report.sdk.summary, browser: report.browser.summary,
    noticeCandidates: report.browser.rows.filter(row => /license|notice|copying|about|credits/i.test(row.path)).map(row => row.path) };
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
if (require.main === module) main(process.argv.slice(2)).catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
module.exports = { SOURCES, validateEntries, zipFooter, byteGuard, preflightZip, preflightTar, preflight, extract, main };
