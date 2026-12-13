'use strict';
// R6 "packaged-content fingerprint" (fingerprint B) auditor. Read-only, offline, never builds.
//
// Why two fingerprints: the source-tree fingerprint covers tests and scripts/ which are NOT
// shipped, so it can never equal the packaged fingerprint. §14 requires "new source matches the
// candidate hash", and the honest formulation is: "source changed -> rebuild -> B changes and
// corresponds 1:1 to the claimed source revision".
//
// Modes:
//   node scripts/audit-candidate-hashes.cjs                 # preview the packaged file SET from the
//                                                          # source tree using the mapping rules;
//                                                          # clearly marked as PREVIEW, not a build
//   node scripts/audit-candidate-hashes.cjs --dist <dir>    # fingerprint a real unpacked install
//                                                          # (expects <dir>/resources/... layout)
//
// The asar reader below is deliberately self-contained (no dependency): this auditor runs on a
// candidate directory that may not even have a node_modules tree, and an auditor that cannot
// parse its input would silently fall back to "contents not covered" - which is exactly the
// dishonesty this tool exists to prevent.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');

// ---- mapping rules: source path -> path inside the shipped package (see R6 前置 doc) ----
const ASAR_INCLUDE = [['desktop', fp => !/\.test\.js$/.test(fp) && !/windows-input-fixture\.js$/.test(fp)
  && !fp.startsWith('desktop/vendor/') && !/live2d-entry\.ts$/.test(fp) && !/vite\.config\.mjs$/.test(fp)],
  ['ui', () => true], ['package.json', () => true]];
// The dist reader must apply the SAME inclusion rules to asar contents; kept as one predicate.
const ASAR_FILE_FILTER = rel => !/\.test\.js$/.test(rel) && rel !== 'windows-input-fixture.js'
  && !rel.startsWith('desktop/vendor/') && !/live2d-entry\.ts$/.test(rel) && !/vite\.config\.mjs$/.test(rel);
const RESOURCE_DIRS = ['engine', 'runtime'];
const RESOURCE_SCRIPTS = /^desktop\/.*\.(ps1|cs)$/;
const ENGINE_EXCLUDE = /(^|\/)(\.env[^/]*|data|logs|\.venv|__pycache__|backups|napcat|models|stickers\/user)(\/|$)|\.(pyc|pyo|log)$|(?:^|\/)test_.*\.py$/;
const RUNTIME_EXCLUDE = /(^|\/)(__pycache__)(\/|$)|\.(pyc|pyo)$/;

function walk(base, rel, filter, out) {
  const abs = path.join(base, rel);
  let entries; try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const next = rel ? rel + '/' + entry.name : entry.name;
    if (entry.isDirectory()) walk(base, next, filter, out);
    else if (filter(next)) out.push(next);
  }
}

function digest(files, read) {
  const hash = crypto.createHash('sha256');
  for (const file of [...files].sort()) { hash.update(file); hash.update(read(file)); }
  return { files: files.length, sha256: hash.digest('hex') };
}

// ---- minimal read-only asar parser (electron archive format) ----
// Layout: [0..3]=4, [4..7]=header pickle size, [8..11]=payload size, [12..15]=JSON length,
// [16..16+jsonLength)=JSON index; file data begins at 8 + header pickle size. Each file node
// carries { size, offset } with offset relative to that data base; nodes flagged `unpacked`
// live beside the archive under app.asar.unpacked/ instead.
function parseAsarIndex(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) throw Error('not an asar buffer');
  const jsonLength = buffer.readUInt32LE(12);
  if (!Number.isSafeInteger(jsonLength) || jsonLength <= 0 || 16 + jsonLength > buffer.length) throw Error('asar header out of bounds');
  const header = JSON.parse(buffer.slice(16, 16 + jsonLength).toString('utf8'));
  return { header, dataOffset: 8 + buffer.readUInt32LE(4) };
}

function asarEntries(index) {
  const out = [];
  const visit = (node, prefix) => {
    if (!node || typeof node !== 'object' || !node.files) return;
    for (const [name, child] of Object.entries(node.files)) {
      const rel = prefix ? prefix + '/' + name : name;
      if (child.files) visit(child, rel);
      else out.push({ path: rel, size: child.size, offset: child.offset, unpacked: child.unpacked === true });
    }
  };
  visit(index.header, '');
  return out;
}

function readAsarFile(buffer, index, entry, unpackedBase) {
  if (entry.unpacked) return fs.readFileSync(path.join(unpackedBase, entry.path));
  const start = index.dataOffset + Number(entry.offset);
  if (!Number.isSafeInteger(start) || start < 0 || start + entry.size > buffer.length) throw Error(`asar entry out of bounds: ${entry.path}`);
  return buffer.slice(start, start + entry.size);
}

// ---- fingerprint of a real unpacked install ----
function computeDistFingerprint(distDir) {
  const resources = path.join(distDir, 'resources');
  if (!fs.existsSync(resources)) throw Error('no resources/ under ' + distDir + ' - pass an unpacked install dir');
  const appAsar = path.join(resources, 'app.asar');
  const unpackedBase = path.join(resources, 'app.asar.unpacked');
  if (!fs.existsSync(appAsar)) throw Error('resources/app.asar not found - fingerprinting an install without its archive is not possible');

  const buffer = fs.readFileSync(appAsar);
  const index = parseAsarIndex(buffer);
  const packed = asarEntries(index).filter(entry => ASAR_FILE_FILTER(entry.path));

  const files = [];
  for (const entry of packed) {
    if (entry.unpacked && !fs.existsSync(path.join(unpackedBase, entry.path)))
      throw Error(`asar marks ${entry.path} as unpacked but app.asar.unpacked is missing it`);
    files.push('app.asar!/' + entry.path);
  }
  for (const dir of RESOURCE_DIRS)
    walk(resources, dir, rel => rel.startsWith(dir + '/') && !(dir === 'engine' ? ENGINE_EXCLUDE : RUNTIME_EXCLUDE).test(rel.slice(dir.length + 1)), files);
  walk(resources, 'desktop', rel => RESOURCE_SCRIPTS.test(rel), files);

  const read = file => file.startsWith('app.asar!/')
    ? readAsarFile(buffer, index, packed.find(entry => entry.path === file.slice('app.asar!/'.length)), unpackedBase)
    : fs.readFileSync(path.join(resources, file));
  const result = digest(files, read);
  return { mode: 'dist', dir: distDir, asar: `app.asar parsed (${packed.length} of ${asarEntries(index).length} entries fingerprinted)`,
    asarEntries: packed.length, packagedFiles: result.files, fingerprintB: result.sha256,
    covered: ['app.asar contents (mapped rules)', ...RESOURCE_DIRS, 'desktop/*.ps1|cs'],
    note: 'B is only comparable against another B of the SAME build recipe. It is not supposed to equal the source-tree fingerprint.' };
}

// ---- CLI ----
if (require.main === module) {
  const distIndex = process.argv.indexOf('--dist');
  const distDir = distIndex >= 0 ? path.resolve(process.argv[distIndex + 1] || '') : null;

  if (distDir) {
    try { console.log(JSON.stringify(computeDistFingerprint(distDir), null, 2)); }
    catch (error) { console.error(error.message); process.exit(1); }
    process.exit(0);
  }

  // Preview: compute the SET of files the mapping rules WOULD ship, without building anything.
  // asar contents carry the same `app.asar!/` prefix the dist mode reports, so the two modes'
  // output sets are directly comparable (this prefix was missing once and made the diff lie).
  const files = [];
  for (const [name, filter] of ASAR_INCLUDE) {
    if (name === 'package.json') { files.push('app.asar!/package.json'); continue; }
    const picked = [];
    walk(ROOT, name, rel => filter(rel), picked);
    for (const rel of picked) files.push('app.asar!/' + rel);
  }
  for (const dir of RESOURCE_DIRS)
    walk(ROOT, dir, rel => rel.startsWith(dir + '/') && !(dir === 'engine' ? ENGINE_EXCLUDE : RUNTIME_EXCLUDE).test(rel.slice(dir.length + 1)), files);
  walk(ROOT, 'desktop', rel => RESOURCE_SCRIPTS.test(rel), files);

  console.log('=== PREVIEW ONLY (no package was built) ===');
  console.log('These are the files the packaging rules WOULD ship. No hash is produced, because a');
  console.log('preview cannot substitute for the real package contents.\n');
  for (const file of files.sort()) console.log('  ' + file);
  console.log(`\nwould ship ${files.length} entries from the current source tree.`);
  console.log('To fingerprint a real candidate: node scripts/audit-candidate-hashes.cjs --dist <unpacked-install-dir>');
}

module.exports = { computeDistFingerprint, parseAsarIndex, asarEntries, readAsarFile, ASAR_FILE_FILTER };
