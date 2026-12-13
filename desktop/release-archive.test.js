'use strict';

// 只测 scripts/archive-installers.cjs 的纯函数与复制语义；归档目标用临时目录，不碰真实 release-*。
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  archiveInstallers,
  collectFrom,
  listSetups,
  parseSetupName,
  planArchive,
} = require('../scripts/archive-installers.cjs');

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'whale-archive-'));
}

function placeSetup(root, dirName, version, content) {
  const dir = path.join(root, dirName);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, '鲸鱼娘工作台 Setup ' + version + '.exe');
  fs.writeFileSync(file, content);
  return file;
}

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

test('parseSetupName reads product and version, and rejects anything that is not a Setup x.y.z.exe', () => {
  assert.deepEqual(parseSetupName('鲸鱼娘工作台 Setup 0.1.2.exe'), { product: '鲸鱼娘工作台', version: '0.1.2' });
  assert.deepEqual(parseSetupName('Whale  Setup 1.10.3.EXE'), { product: 'Whale', version: '1.10.3' });
  assert.equal(parseSetupName('鲸鱼娘工作台 Setup 0.1.exe'), null);
  assert.equal(parseSetupName('鲸鱼娘工作台 Setup 0.1.2.zip'), null);
  assert.equal(parseSetupName('鲸鱼娘工作台.exe'), null);
  assert.equal(parseSetupName(''), null);
  assert.equal(parseSetupName(undefined), null);
});

test('listSetups only looks inside release-installer-* and skips empty files', () => {
  const root = tempRoot();
  placeSetup(root, 'release-installer-a', '0.1.0', 'aaa');
  placeSetup(root, 'release-installer-b', '0.1.1', 'bbb');
  placeSetup(root, 'release-installer-c', '0.1.2', '');
  placeSetup(root, path.join('release-b7-candidate-x', 'win-unpacked'), '0.1.5', 'ccc');
  fs.writeFileSync(path.join(root, 'release-installer-not-a-dir'), 'x');
  const found = listSetups(root).map((item) => item.version + ' ' + item.sourceDir);
  assert.deepEqual(found.sort(), ['0.1.0 release-installer-a', '0.1.1 release-installer-b']);
});

test('collectFrom resolves a relative source against the root and reports the ones that hold nothing', () => {
  const root = tempRoot();
  placeSetup(root, 'release-installer-a', '0.1.0', 'aaa');
  const result = collectFrom(['release-installer-a', 'release-installer-nope'], root);
  assert.equal(result.found.length, 1);
  assert.deepEqual(result.missing, ['release-installer-nope']);
});

test('archiveInstallers plans only the directories it was given, and a dry run writes nothing', () => {
  const root = tempRoot();
  placeSetup(root, 'release-installer-a', '0.1.0', 'aaa');
  placeSetup(root, 'release-installer-b', '0.1.1', 'bbb');
  const dest = path.join(root, 'archive');
  const result = archiveInstallers({ root, dest, sources: ['release-installer-b'], dryRun: true });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.deepEqual(result.archive.map((item) => item.version), ['0.1.1']);
  assert.equal(fs.existsSync(dest), false);
});

test('a real run copies the file, verifies it, and writes manifest plus SHA256SUMS', () => {
  const root = tempRoot();
  const source = placeSetup(root, 'release-installer-a', '0.1.2', 'payload-0.1.2');
  const dest = path.join(root, 'archive');
  const result = archiveInstallers({ root, dest, sources: ['release-installer-a'] });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, false);
  assert.equal(result.archive.length, 1);
  const target = path.join(dest, '0.1.2', '鲸鱼娘工作台 Setup 0.1.2.exe');
  assert.equal(fs.readFileSync(target, 'utf8'), 'payload-0.1.2');
  assert.equal(sha(target), sha(source));
  const manifest = JSON.parse(fs.readFileSync(path.join(dest, 'manifest.json'), 'utf8'));
  assert.equal(manifest.entries.length, 1);
  assert.equal(manifest.entries[0].version, '0.1.2');
  assert.equal(manifest.entries[0].name, '鲸鱼娘工作台 Setup 0.1.2.exe');
  assert.equal(manifest.entries[0].sha256, sha(source));
  assert.equal(manifest.entries[0].bytes, 13);
  assert.equal(manifest.entries[0].sourceDir, 'release-installer-a');
  assert.equal(manifest.entries[0].archivedAt.length > 0, true);
  const sums = fs.readFileSync(path.join(dest, 'SHA256SUMS'), 'utf8').trim();
  assert.equal(sums, sha(source) + '  0.1.2/鲸鱼娘工作台 Setup 0.1.2.exe');
});

test('running it twice skips what is already archived and keeps one manifest entry', () => {
  const root = tempRoot();
  placeSetup(root, 'release-installer-a', '0.1.2', 'payload');
  const dest = path.join(root, 'archive');
  archiveInstallers({ root, dest, sources: ['release-installer-a'] });
  const again = archiveInstallers({ root, dest, sources: ['release-installer-a'] });
  assert.equal(again.ok, true);
  assert.equal(again.archive.length, 0);
  assert.equal(again.skipped.length, 1);
  assert.equal(again.skipped[0].reason, 'already_archived');
  const manifest = JSON.parse(fs.readFileSync(path.join(dest, 'manifest.json'), 'utf8'));
  assert.equal(manifest.entries.length, 1);
});

test('two builds of the same version are both kept, the later one suffixed by its hash', () => {
  const root = tempRoot();
  placeSetup(root, 'release-installer-a', '0.1.1', 'unsigned-build');
  const second = placeSetup(root, 'release-installer-b', '0.1.1', 'signed-build!!');
  const dest = path.join(root, 'archive');
  const result = archiveInstallers({ root, dest, sources: ['release-installer-a', 'release-installer-b'] });
  assert.equal(result.ok, true);
  assert.equal(result.archive.length, 2);
  const dir = path.join(dest, '0.1.1');
  const names = fs.readdirSync(dir).sort();
  assert.equal(names.length, 2);
  assert.equal(names[0], '鲸鱼娘工作台 Setup 0.1.1 (' + sha(second).slice(0, 8) + ').exe');
  assert.equal(names[1], '鲸鱼娘工作台 Setup 0.1.1.exe');
  assert.equal(fs.readFileSync(path.join(dir, '鲸鱼娘工作台 Setup 0.1.1.exe'), 'utf8'), 'unsigned-build');
  assert.equal(fs.readFileSync(path.join(dir, names[0]), 'utf8'), 'signed-build!!');
  const manifest = JSON.parse(fs.readFileSync(path.join(dest, 'manifest.json'), 'utf8'));
  assert.equal(manifest.entries.length, 2);
  assert.equal(new Set(manifest.entries.map((entry) => entry.sha256)).size, 2);
});

test('the same bytes found in two directories is archived once', () => {
  const root = tempRoot();
  placeSetup(root, 'release-installer-a', '0.1.0', 'same-bytes');
  placeSetup(root, 'release-installer-b', '0.1.0', 'same-bytes');
  const dest = path.join(root, 'archive');
  const result = archiveInstallers({ root, dest, sources: ['release-installer-a', 'release-installer-b'] });
  assert.equal(result.ok, true);
  assert.equal(result.archive.length, 1);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].reason, 'duplicate_source');
  assert.equal(fs.readdirSync(path.join(dest, '0.1.0')).length, 1);
});

test('a named source that holds no installer fails the run and copies nothing', () => {
  const root = tempRoot();
  const dest = path.join(root, 'archive');
  const result = archiveInstallers({ root, dest, sources: ['release-installer-nope'] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ['release-installer-nope']);
  assert.equal(result.archive.length, 0);
  assert.equal(fs.existsSync(dest), false);
});

test('planArchive never plans the same target twice', () => {
  const root = tempRoot();
  const first = placeSetup(root, 'release-installer-a', '0.1.3', 'one');
  const second = placeSetup(root, 'release-installer-b', '0.1.3', 'two');
  const setups = [first, second].map((source) => ({
    version: '0.1.3',
    name: path.basename(source),
    source,
    sourceDir: path.basename(path.dirname(source)),
  }));
  const plan = planArchive(setups, path.join(root, 'archive'));
  assert.equal(plan.archive.length, 2);
  assert.equal(new Set(plan.archive.map((item) => item.target)).size, 2);
  assert.equal(plan.conflicts.length, 0);
});
