'use strict';

// CA5 assessment only: characterize OLD readers against freshly owned fixtures.
// A successful assessment is NOT acceptance of a Windows project reader.
// No app entrypoint imports this script. Retain evidence; never traverse/delete a user root.
if (process.argv.length !== 3 || process.argv[2] !== '--owned-fixtures-only') {
  process.stderr.write('disk_review_disabled: use --owned-fixtures-only\n');
  process.exitCode = 2;
} else {
  const fs = require('node:fs');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const assert = require('node:assert/strict');
  const legacy = require('../desktop/local-task-host-read.contract');
  const memory = require('../desktop/local-code-snapshot');
  const base = path.resolve(__dirname, '..', '.runtime-cache');
  const result = { schema: 'ca5-owned-disk-assessment-v1', reviewOnly: true,
    productionReady: false, userRootAuthorized: false, diskAdapterImplemented: false,
    windowsIsolationProven: false, source: 'fresh-owned-fixtures-only', cases: [], files: [] };
  let root = null;
  const owned = name => {
    assert.match(name, /^[a-z][a-z0-9.-]*$/);
    assert.ok(root);
    return path.join(root, name);
  };
  const file = (name, bytes) => {
    const target = owned(name);
    fs.writeFileSync(target, bytes, { flag: 'wx' });
    result.files.push({ name, byteCount: Buffer.byteLength(bytes),
      sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
    return target;
  };
  const entry = bytes => ({ path: 'src/a.txt', kind: 'file', bytes });
  const snapshot = bytes => memory.createSyntheticSnapshotForTest({ enabled: true, entries: [entry(bytes)] });
  const readMemory = handle => {
    const info = memory.snapshotInfo(handle);
    const row = memory.entriesFor(handle, info.rootDirRef, { recursiveFiles: true })[0];
    return memory.readSlice(handle, row.ref, 0, 16384);
  };
  function check(id, input, expected, proofType, run) {
    try {
      const actual = run();
      result.cases.push({ id, input, expected, actual, proofType, matched: true });
      process.stdout.write(id + ' matched\n');
    } catch (error) {
      result.cases.push({ id, input, expected, actual: 'assessment_unproven', proofType,
        matched: false, errorCode: typeof error?.code === 'string' ? error.code : 'assessment_failed' });
      process.stdout.write(id + ' unproven\n');
      process.exitCode = 1;
    }
  }
  try {
    const stat = fs.lstatSync(base);
    assert.equal(stat.isDirectory(), true);
    assert.equal(stat.isSymbolicLink(), false);
    assert.equal(fs.realpathSync(base), path.join(fs.realpathSync(path.resolve(__dirname, '..')), '.runtime-cache'));
    root = fs.mkdtempSync(path.join(base, 'ca5-disk-review-'));
    result.ownedDirectory = path.relative(path.resolve(__dirname, '..'), root).replaceAll('\\', '/');
    check('DR-01', 'fresh UTF8 file', 'same bytes and digest', 'actual-owned-file', () => {
      const raw = Buffer.from('alpha\r\n鲸鱼娘🙂\n');
      const row = legacy.readHostFile(file('plain.txt', raw), { rootDir: root });
      assert.equal(row.bytes, raw.toString('utf8'));
      assert.equal(row.sha256, crypto.createHash('sha256').update(raw).digest('hex'));
      return { bytesMatched: true, sha256: row.sha256 };
    });
    check('DR-02', 'model path passed to fixed entry', 'argument refusal', 'existing-fixed-entry', () => {
      assert.throws(() => legacy.readFixture({ path: 'src/a.txt' }), { message: /^host_read_arguments:/ });
      return 'host_read_arguments';
    });
    check('DR-03', 'two names for one freshly owned file', 'legacy ACCEPTS; not reusable for single-link policy', 'actual-owned-hardlink', () => {
      const target = file('hard-target.txt', 'owned hardlink\n');
      const alias = owned('hard-alias.txt');
      fs.linkSync(target, alias);
      const a = fs.statSync(target), b = fs.statSync(alias);
      assert.equal(a.ino, b.ino); assert.equal(a.dev, b.dev); assert.equal(a.nlink, 2);
      assert.equal(legacy.readHostFile(alias, { rootDir: root }).bytes, 'owned hardlink\n');
      return { legacyAccepted: true, sameFile: true, linkCount: a.nlink, newPolicyWouldRefuse: true };
    });
    check('DR-04', 'owned parent junction to owned target inside same root', 'legacy ACCEPTS parent link', 'actual-owned-junction', () => {
      const target = owned('junction-target'); fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, 'a.txt'), 'owned junction\n', { flag: 'wx' });
      const alias = owned('junction-alias'); fs.symlinkSync(target, alias, 'junction');
      assert.equal(fs.lstatSync(alias).isSymbolicLink(), true);
      assert.equal(fs.lstatSync(path.join(alias, 'a.txt')).isSymbolicLink(), false);
      assert.equal(legacy.readHostFile(path.join(alias, 'a.txt'), { rootDir: root }).bytes, 'owned junction\n');
      return { legacyAccepted: true, parentIsLink: true, leafIsLink: false, targetOwned: true, newPolicyWouldRefuse: true };
    });
    check('DR-05', 'same-size replacement between lstat and open', 'identity refusal and one close', 'controlled-hook-real-files', () => {
      const target = file('replacement.txt', 'old\n');
      let closes = 0;
      assert.throws(() => legacy.readHostFile(target, { rootDir: root, io: {
        openSync(name, mode) {
          fs.renameSync(target, owned('replacement-held.txt'));
          fs.writeFileSync(target, 'new\n', { flag: 'wx' });
          return fs.openSync(name, mode);
        },
        closeSync(fd) { closes++; fs.closeSync(fd); },
      } }), { message: /^host_read_identity_changed:/ });
      assert.equal(closes, 1);
      return { code: 'host_read_identity_changed', closes };
    });
    check('DR-06', 'short read after one real byte', 'short-read refusal and one close', 'injected-short-read', () => {
      const target = file('short.txt', 'short\n');
      let calls = 0, closes = 0;
      assert.throws(() => legacy.readHostFile(target, { rootDir: root, io: {
        readSync(fd, buffer, offset, length, position) {
          return calls++ === 0 ? fs.readSync(fd, buffer, offset, Math.min(1, length), position) : 0;
        },
        closeSync(fd) { closes++; fs.closeSync(fd); },
      } }), { message: /^host_read_identity_changed:/ });
      assert.equal(closes, 1);
      return { code: 'host_read_identity_changed', closes };
    });
    check('DR-07', 'owned file grows immediately after read', 'post-read identity refusal', 'controlled-hook-real-write', () => {
      const target = file('grow.txt', 'before\n');
      assert.throws(() => legacy.readHostFile(target, { rootDir: root, io: {
        readSync(...args) {
          const count = fs.readSync(...args);
          fs.appendFileSync(target, 'changed\n');
          return count;
        },
      } }), { message: /^host_read_identity_changed:/ });
      return 'host_read_identity_changed';
    });
    check('DR-08', 'UTF8 containing NUL', 'legacy ACCEPTS; memory rejects', 'actual-owned-file-and-memory', () => {
      const bytes = Buffer.from([65, 0, 66]);
      assert.equal(legacy.readHostFile(file('nul.txt', bytes), { rootDir: root }).bytes.length, 3);
      assert.throws(() => snapshot(bytes), { code: 'encoding_denied' });
      return { legacyAccepted: true, memoryCode: 'encoding_denied' };
    });
    check('DR-09', 'UTF8 BOM and CRLF', 'legacy rejects roundtrip; memory preserves bytes', 'actual-owned-file-and-memory', () => {
      const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello\r\n')]);
      assert.throws(() => legacy.readHostFile(file('bom.txt', bytes), { rootDir: root }), { message: /^host_read_not_utf8:/ });
      assert.deepEqual(Buffer.from(readMemory(snapshot(bytes)).text), bytes);
      return { legacyCode: 'host_read_not_utf8', memoryPreservesBomAndCrlf: true };
    });
    check('DR-10', '8192 and 8193 bytes', 'legacy boundary8192; memory allows8193', 'actual-owned-file-and-memory', () => {
      const a = Buffer.alloc(8192, 65), b = Buffer.alloc(8193, 66);
      assert.equal(legacy.readHostFile(file('edge.txt', a), { rootDir: root }).bytes.length, 8192);
      assert.throws(() => legacy.readHostFile(file('over.txt', b), { rootDir: root }), { message: /^host_read_oversize:/ });
      assert.equal(readMemory(snapshot(b)).fileByteCount, 8193);
      return { legacyLimit: legacy.MAX_BYTES, memoryImportedBytes: b.length };
    });
    check('DR-11', 'change owned disk after copying to memory', 'old memory remains historical; NOT live disk verification', 'actual-owned-file-and-memory', () => {
      const target = file('historical.txt', 'old\n');
      const handle = snapshot(fs.readFileSync(target));
      fs.writeFileSync(target, 'new\n');
      assert.equal(readMemory(handle).text, 'old\n');
      assert.equal(fs.readFileSync(target, 'utf8'), 'new\n');
      return { memoryText: 'old\n', currentDiskText: 'new\n', liveDiskVerified: false };
    });
    check('DR-12', 'traversal name rejected by memory policy', 'path_denied before supplied bytes access', 'memory-policy-only', () => {
      let accessed = false;
      const item = { path: '../outside.txt', kind: 'file' };
      Object.defineProperty(item, 'bytes', { enumerable: true, get() { accessed = true; return Buffer.alloc(0); } });
      assert.throws(() => memory.createSyntheticSnapshotForTest({ enabled: true, entries: [item] }), { code: 'snapshot_invalid' });
      assert.equal(accessed, false);
      assert.throws(() => memory.createSyntheticSnapshotForTest({ enabled: true,
        entries: [{ path: '../outside.txt', kind: 'file', bytes: Buffer.alloc(0) }] }), { code: 'path_denied' });
      return { accessorRejected: true, bytesAccessorCalled: false, plainCode: 'path_denied', osContainmentProven: false };
    });
    check('DR-13', 'native close succeeds but injected acknowledgement throws', 'legacy throws; no ownership-state receipt', 'injected-close-ack-loss', () => {
      const target = file('close.txt', 'close\n');
      let closes = 0, held = null;
      assert.throws(() => legacy.readHostFile(target, { rootDir: root, io: {
        closeSync(fd) { held = fd; closes++; fs.closeSync(fd); throw new Error('review_close_ack_lost'); },
      } }), { message: 'review_close_ack_lost' });
      assert.equal(closes, 1);
      assert.throws(() => fs.fstatSync(held), { code: 'EBADF' });
      return { closeCalls: closes, actualFdClosed: true, lifecycleReceiptAvailable: false };
    });
    check('DR-14', 'default off and copied snapshot JSON', 'null default; copied JSON is not authority', 'memory-brand-only', () => {
      assert.equal(memory.createSyntheticSnapshotForTest(), null);
      const handle = snapshot(Buffer.from('owned\n'));
      assert.throws(() => memory.snapshotInfo(JSON.parse(JSON.stringify(handle))), { code: 'snapshot_invalid' });
      return { defaultDisabled: true, copiedBrandRejected: true, realMainPermitProven: false };
    });
  } catch (error) {
    result.setupFailure = typeof error?.code === 'string' ? error.code : 'assessment_setup_failed';
    process.exitCode = 1;
  }
  result.matched = result.cases.filter(row => row.matched).length;
  result.total = result.cases.length;
  result.allCharacterizationsMatched = !result.setupFailure && result.total === 14 && result.matched === 14;
  if (!result.allCharacterizationsMatched) process.exitCode = 1;
  if (root) fs.writeFileSync(path.join(root, 'assessment.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  process.stdout.write(JSON.stringify(result) + '\n');
}
