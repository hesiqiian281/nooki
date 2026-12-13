'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  activeDataLocationPath,
  migrationIntentPath,
  copyDataDirectory,
  recoverInterruptedDataMigration,
  readActiveDataLocation,
  validateDataLocation,
  writeActiveDataLocation,
  writeMigrationIntent,
} = require('./data-location');

function stagingPathFor(destination) {
  return path.join(path.dirname(destination), `.${path.basename(destination)}.whale-migration-${require('node:crypto').randomUUID()}`);
}

test('copies a nested app profile into an empty chosen folder and keeps the source', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '鲸鱼娘 migration check '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'old-profile');
  const destination = path.join(root, 'new-profile');
  const pointer = activeDataLocationPath(path.join(root, 'electron-profile'));
  fs.mkdirSync(path.join(source, 'data'), { recursive: true });
  fs.mkdirSync(path.join(source, 'empty folder'));
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(source, 'data', 'chat.json'), '{"sample":true}');
  fs.writeFileSync(path.join(source, '资料 附件.txt'), '保留中文和空格');

  assert.deepEqual(await copyDataDirectory(source, destination, pointer), { copied: true });
  assert.equal(fs.readFileSync(path.join(source, 'data', 'chat.json'), 'utf8'), '{"sample":true}');
  assert.equal(fs.readFileSync(path.join(destination, 'data', 'chat.json'), 'utf8'), '{"sample":true}');
  assert.equal(fs.readFileSync(path.join(destination, '资料 附件.txt'), 'utf8'), '保留中文和空格');
  assert.equal(fs.statSync(path.join(destination, 'empty folder')).isDirectory(), true);
  assert.equal(readActiveDataLocation(pointer, source).directory, destination);
  assert.deepEqual(fs.readdirSync(root).filter((name) => name.includes('.whale-migration-')), []);
  assert.equal(fs.existsSync(migrationIntentPath(pointer)), false);
});

test('startup recovers a verified staging copy left before destination publish', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-migration-recover-stage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const destination = path.join(root, 'destination');
  const stagingPath = stagingPathFor(destination);
  const pointer = activeDataLocationPath(path.join(root, 'profile'));
  fs.mkdirSync(source);
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(source, 'chat.json'), 'keep');
  await fs.promises.cp(source, stagingPath, { recursive: true });
  writeMigrationIntent(pointer, { version: 1, source, destination, stagingPath });

  const result = await recoverInterruptedDataMigration(pointer, source);

  assert.deepEqual(result, { recovered: true, directory: destination });
  assert.equal(readActiveDataLocation(pointer, source).directory, destination);
  assert.equal(fs.readFileSync(path.join(destination, 'chat.json'), 'utf8'), 'keep');
  assert.equal(fs.existsSync(migrationIntentPath(pointer)), false);
  assert.equal(fs.existsSync(stagingPath), false);
});

test('startup clears an intent published before any copy directory was created', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-migration-recover-intent-only-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const destination = path.join(root, 'destination');
  const stagingPath = stagingPathFor(destination);
  const pointer = activeDataLocationPath(path.join(root, 'profile'));
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'chat.json'), 'keep');
  writeMigrationIntent(pointer, { version: 1, source, destination, stagingPath });

  const result = await recoverInterruptedDataMigration(pointer, source);

  assert.deepEqual(result, { recovered: false, cleaned: true });
  assert.equal(readActiveDataLocation(pointer, source).directory, source);
  assert.equal(fs.readFileSync(path.join(source, 'chat.json'), 'utf8'), 'keep');
  assert.equal(fs.existsSync(migrationIntentPath(pointer)), false);
  assert.equal(fs.existsSync(destination), false);
});

test('startup commits the pointer when a verified destination was published before a crash', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-migration-recover-published-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const destination = path.join(root, 'destination');
  const stagingPath = stagingPathFor(destination);
  const pointer = activeDataLocationPath(path.join(root, 'profile'));
  fs.mkdirSync(source);
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(source, 'chat.json'), 'keep');
  fs.writeFileSync(path.join(destination, 'chat.json'), 'keep');
  writeMigrationIntent(pointer, { version: 1, source, destination, stagingPath });

  const result = await recoverInterruptedDataMigration(pointer, source);

  assert.deepEqual(result, { recovered: true, directory: destination });
  assert.equal(readActiveDataLocation(pointer, source).directory, destination);
  assert.equal(fs.existsSync(migrationIntentPath(pointer)), false);
});

test('startup discards only an incomplete recorded stage and keeps the source active', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-migration-recover-incomplete-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const destination = path.join(root, 'destination');
  const stagingPath = stagingPathFor(destination);
  const pointer = activeDataLocationPath(path.join(root, 'profile'));
  fs.mkdirSync(source);
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(source, 'chat.json'), 'original');
  fs.mkdirSync(stagingPath);
  fs.writeFileSync(path.join(stagingPath, 'chat.json'), 'partial');
  writeMigrationIntent(pointer, { version: 1, source, destination, stagingPath });

  const result = await recoverInterruptedDataMigration(pointer, source);

  assert.deepEqual(result, { recovered: false, cleaned: true });
  assert.equal(readActiveDataLocation(pointer, source).directory, source);
  assert.equal(fs.readFileSync(path.join(source, 'chat.json'), 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(destination), []);
  assert.equal(fs.existsSync(stagingPath), false);
  assert.equal(fs.existsSync(migrationIntentPath(pointer)), false);
});

test('mismatched nonempty destination is preserved and never activated', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-migration-recover-mismatch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const destination = path.join(root, 'destination');
  const stagingPath = stagingPathFor(destination);
  const pointer = activeDataLocationPath(path.join(root, 'profile'));
  fs.mkdirSync(source);
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(source, 'chat.json'), 'original');
  fs.writeFileSync(path.join(destination, 'chat.json'), 'different');
  writeMigrationIntent(pointer, { version: 1, source, destination, stagingPath });

  const result = await recoverInterruptedDataMigration(pointer, source);

  assert.equal(result.recovered, false);
  assert.match(result.error, /校验不一致/);
  assert.equal(readActiveDataLocation(pointer, source).directory, source);
  assert.equal(fs.readFileSync(path.join(destination, 'chat.json'), 'utf8'), 'different');
  assert.equal(fs.existsSync(migrationIntentPath(pointer)), false);
  const archivedIntents = fs.readdirSync(path.dirname(pointer))
    .filter((name) => name.startsWith(path.basename(migrationIntentPath(pointer)) + '.failed-'));
  assert.equal(archivedIntents.length, 1);
  assert.match(result.error, new RegExp(archivedIntents[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  const retryDestination = path.join(root, 'retry-destination');
  fs.mkdirSync(retryDestination);
  assert.deepEqual(await copyDataDirectory(source, retryDestination, pointer), { copied: true });
  assert.equal(readActiveDataLocation(pointer, source).directory, retryDestination);
  assert.equal(fs.readFileSync(path.join(destination, 'chat.json'), 'utf8'), 'different');
});

test('does not activate a partial or altered copy', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-migration-verify-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const destination = path.join(root, 'destination');
  const pointer = activeDataLocationPath(path.join(root, 'profile'));
  fs.mkdirSync(source);
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(source, 'chat.json'), 'original');
  const io = {
    ...fs,
    promises: {
      ...fs.promises,
      cp: async (from, to, options) => {
        await fs.promises.cp(from, to, options);
        fs.writeFileSync(path.join(to, 'chat.json'), 'altered');
      },
    },
  };

  await assert.rejects(copyDataDirectory(source, destination, pointer, io), /校验未通过/);
  assert.equal(fs.readFileSync(path.join(source, 'chat.json'), 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(destination), []);
  assert.equal(fs.existsSync(pointer), false);
  assert.deepEqual(fs.readdirSync(root).filter((name) => name.includes('.whale-migration-')), []);
});

test('pointer commit failure rolls back the destination so migration can be retried', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-migration-rollback-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const destination = path.join(root, 'destination');
  const pointer = activeDataLocationPath(path.join(root, 'profile'));
  fs.mkdirSync(source);
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(source, 'chat.json'), 'keep');
  writeActiveDataLocation(pointer, source);
  const io = {
    ...fs,
    renameSync(from, to) {
      if (to === pointer) throw new Error('simulated pointer permission error');
      return fs.renameSync(from, to);
    },
  };

  await assert.rejects(
    copyDataDirectory(source, destination, pointer, io),
    /simulated pointer permission error/,
  );
  assert.equal(readActiveDataLocation(pointer, root).directory, source);
  assert.equal(fs.readFileSync(path.join(source, 'chat.json'), 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(destination), []);
  assert.deepEqual(fs.readdirSync(root).filter((name) => name.includes('.whale-migration-')), []);
});

test('restores the selected empty folder if publishing the verified copy fails', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-migration-publish-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const destination = path.join(root, 'destination');
  const pointer = activeDataLocationPath(path.join(root, 'profile'));
  fs.mkdirSync(source);
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(source, 'chat.json'), 'keep');
  const io = {
    ...fs,
    renameSync(from, to) {
      if (to === destination && path.basename(from).includes('.whale-migration-')) {
        throw new Error('simulated publish error');
      }
      return fs.renameSync(from, to);
    },
  };

  await assert.rejects(copyDataDirectory(source, destination, pointer, io), /simulated publish error/);
  assert.equal(fs.statSync(destination).isDirectory(), true);
  assert.deepEqual(fs.readdirSync(destination), []);
  assert.equal(fs.readFileSync(path.join(source, 'chat.json'), 'utf8'), 'keep');
  assert.equal(fs.existsSync(pointer), false);
});

test('nonempty destination is refused without modifying either profile', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-migration-refuse-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'old-profile');
  const destination = path.join(root, 'new-profile');
  const pointer = activeDataLocationPath(path.join(root, 'electron-profile'));
  fs.mkdirSync(source);
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(source, 'chat.json'), 'old');
  fs.writeFileSync(path.join(destination, 'important.txt'), 'keep');

  await assert.rejects(copyDataDirectory(source, destination, pointer), /空文件夹/);
  assert.equal(fs.readFileSync(path.join(source, 'chat.json'), 'utf8'), 'old');
  assert.equal(fs.readFileSync(path.join(destination, 'important.txt'), 'utf8'), 'keep');
  assert.equal(fs.existsSync(pointer), false);
});

test('staging cleanup failure does not replace the original migration error', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-migration-cleanup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'old-profile');
  const destination = path.join(root, 'new-profile');
  fs.mkdirSync(source);
  fs.mkdirSync(destination);
  const io = {
    ...fs,
    promises: {
      ...fs.promises,
      cp: async () => { throw new Error('primary copy failure'); },
      rm: async () => { throw new Error('secondary cleanup failure'); },
    },
  };

  await assert.rejects(
    copyDataDirectory(source, destination, path.join(root, 'active.json'), io),
    /primary copy failure/,
  );
});

test('accepts a separate absolute data directory and reports the current directory unchanged', () => {
  assert.deepEqual(validateDataLocation('C:\\Users\\me\\data', 'D:\\WhaleData', path.win32), {
    sourcePath: 'C:\\Users\\me\\data',
    destinationPath: 'D:\\WhaleData',
    unchanged: false,
  });
  assert.equal(validateDataLocation('C:\\Users\\me\\data', 'c:\\users\\ME\\DATA', path.win32).unchanged, true);
});

test('rejects roots and ancestor/descendant destinations', () => {
  assert.throws(() => validateDataLocation('C:\\Users\\me\\data', 'D:\\', path.win32), /磁盘根目录/);
  assert.throws(() => validateDataLocation('C:\\Users\\me\\data', 'C:\\Users\\me\\data\\child', path.win32), /不能位于/);
  assert.throws(() => validateDataLocation('C:\\Users\\me\\data', 'C:\\Users\\me', path.win32), /不能位于/);
});

test('persists and reloads the selected directory through a stable pointer file', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-data-location-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destination = path.join(root, 'moved-data');
  const secondDestination = path.join(root, 'second-data');
  fs.mkdirSync(destination);
  fs.mkdirSync(secondDestination);
  const pointer = activeDataLocationPath(path.join(root, 'profile'));

  writeActiveDataLocation(pointer, destination);
  assert.deepEqual(readActiveDataLocation(pointer, path.join(root, 'default')), {
    directory: destination,
    configured: true,
  });
  writeActiveDataLocation(pointer, secondDestination);
  assert.equal(readActiveDataLocation(pointer, path.join(root, 'default')).directory, secondDestination);
  assert.deepEqual(readActiveDataLocation(path.join(root, 'missing.json'), path.join(root, 'default')), {
    directory: path.join(root, 'default'),
    configured: false,
  });
});
