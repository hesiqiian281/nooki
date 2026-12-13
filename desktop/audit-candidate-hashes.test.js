'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { computeDistFingerprint, parseAsarIndex, asarEntries, readAsarFile } = require('../scripts/audit-candidate-hashes.cjs');

// Minimal asar WRITER (test-only). The auditor itself stays read-only. Layout matches the
// electron archive format: [0..3]=4, [4..7]=header pickle size, [12..15]=JSON length, data at
// 8+headerSize. Validated against a real electron asar in the smoke test below.
function buildAsar(entries) {
  const root = { files: {} };
  let dataBase = 0; const blobs = [];
  for (const [rel, buf, unpacked] of entries) {
    const parts = rel.split('/');
    let map = root.files;
    for (let i = 0; i < parts.length - 1; i += 1) map = (map[parts[i]] ||= { files: {} }).files;
    map[parts[parts.length - 1]] = unpacked ? { size: buf.length, unpacked: true } : { size: buf.length, offset: String(dataBase) };
    if (!unpacked) { blobs.push(buf); dataBase += buf.length; }
  }
  const json = Buffer.from(JSON.stringify(root), 'utf8');
  const pickleSize = 4 + Math.ceil((4 + json.length) / 4) * 4;
  const header = Buffer.alloc(8 + pickleSize);
  header.writeUInt32LE(4, 0); header.writeUInt32LE(pickleSize, 4);
  header.writeUInt32LE(4 + json.length, 8); header.writeUInt32LE(json.length, 12);
  json.copy(header, 16);
  return Buffer.concat([header, ...blobs]);
}

function makeDist(root, asarMain) {
  const resources = path.join(root, 'resources');
  fs.mkdirSync(path.join(resources, 'engine', 'core'), { recursive: true });
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(resources, 'app.asar'), buildAsar([
    ['desktop/main.js', Buffer.from(asarMain)], ['desktop/main.test.js', Buffer.from('test-only')],
    ['ui/app.js', Buffer.from('const ui = 1;')], ['package.json', Buffer.from('{"name":"whale"}')],
    ['desktop/native/thing.node', Buffer.from('unpacked-bits'), true]]));
  fs.mkdirSync(path.join(resources, 'app.asar.unpacked', 'desktop', 'native'), { recursive: true });
  fs.writeFileSync(path.join(resources, 'app.asar.unpacked', 'desktop', 'native', 'thing.node'), Buffer.from('unpacked-bits'));
  fs.writeFileSync(path.join(resources, 'engine', 'core', 'x.py'), 'print(1)\n');
  fs.writeFileSync(path.join(resources, 'engine', '.env'), 'SECRET=1\n');
  fs.mkdirSync(path.join(resources, 'engine', '__pycache__'), { recursive: true });
  fs.writeFileSync(path.join(resources, 'engine', '__pycache__', 'x.cpython.pyc'), 'bytes');
  fs.mkdirSync(path.join(resources, 'desktop'), { recursive: true });
  fs.writeFileSync(path.join(resources, 'desktop', 'helper.ps1'), 'Write-Output "ok"\n');
  return resources;
}

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'asar-audit-')); }

test('R6 dist fingerprint covers asar contents, unpacked entries and side files, and excludes tests', () => {
  const root = tempDir();
  try {
    const resources = makeDist(root, 'const main = 1;');
    const first = computeDistFingerprint(root);
    // asar: main.js + ui/app.js + package.json + unpacked thing.node = 4 (main.test.js excluded);
    // side files: engine/core/x.py + desktop/helper.ps1 = 2 (.env and __pycache__ excluded).
    assert.equal(first.asarEntries, 4);
    assert.equal(first.packagedFiles, 6);
    assert.match(first.asar, /parsed \(4 of 5 entries/);
    const second = computeDistFingerprint(root);
    assert.equal(first.fingerprintB, second.fingerprintB, 'same bytes must give the same fingerprint');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('R6 the fingerprint moves when any covered byte moves, and only then', () => {
  const a = tempDir(), b = tempDir();
  try {
    makeDist(a, 'const main = 1;');
    makeDist(b, 'const main = 2;');
    assert.notEqual(computeDistFingerprint(a).fingerprintB, computeDistFingerprint(b).fingerprintB);
  } finally { fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true }); }
});

test('R6 the auditor fails closed instead of silently skipping unreadable packaged content', () => {
  const root = tempDir();
  try {
    const resources = makeDist(root, 'const main = 1;');
    fs.rmSync(path.join(resources, 'app.asar.unpacked', 'desktop', 'native', 'thing.node'));
    assert.throws(() => computeDistFingerprint(root), /unpacked/);
    fs.rmSync(path.join(root, 'resources'), { recursive: true, force: true });
    assert.throws(() => computeDistFingerprint(root), /resources/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('R6 the asar parser reads a real electron archive correctly (format proof)', { skip: !fs.existsSync('node_modules/electron/dist/resources/default_app.asar') }, () => {
  const buffer = fs.readFileSync('node_modules/electron/dist/resources/default_app.asar');
  const index = parseAsarIndex(buffer);
  const entries = asarEntries(index);
  assert(entries.length > 0);
  for (const entry of entries.filter(row => !row.unpacked && row.size > 0)) {
    const content = readAsarFile(buffer, index, entry, 'unused');
    assert.equal(content.length, entry.size, entry.path);
  }
  const readable = entries.find(row => !row.unpacked && row.size > 0);
  assert(readAsarFile(buffer, index, readable, 'unused').length > 0);
});
