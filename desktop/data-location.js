'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

function isSameOrNested(parent, candidate, pathApi = path) {
  const parentPath = pathApi.resolve(parent);
  const candidatePath = pathApi.resolve(candidate);
  const relative = pathApi.relative(parentPath, candidatePath);
  if (!relative) return true;
  return relative !== '..' && !relative.startsWith(`..${pathApi.sep}`)
    && !pathApi.isAbsolute(relative);
}

function validateDataLocation(source, destination, pathApi = path) {
  if (typeof source !== 'string' || typeof destination !== 'string'
      || !pathApi.isAbsolute(source) || !pathApi.isAbsolute(destination)) {
    throw new Error('数据目录必须是有效的绝对路径。');
  }
  const sourcePath = pathApi.resolve(source);
  const destinationPath = pathApi.resolve(destination);
  const comparisonPath = pathApi.sep === '\\'
    ? (value) => value.toLocaleLowerCase('en-US')
    : (value) => value;
  if (comparisonPath(sourcePath) === comparisonPath(destinationPath)) {
    return { sourcePath, destinationPath, unchanged: true };
  }
  if (destinationPath === pathApi.parse(destinationPath).root) {
    throw new Error('不能把磁盘根目录设为应用数据目录，请选择一个专用文件夹。');
  }
  if (isSameOrNested(sourcePath, destinationPath, pathApi)
      || isSameOrNested(destinationPath, sourcePath, pathApi)) {
    throw new Error('新目录不能位于当前数据目录内部，也不能是当前目录的上级目录。');
  }
  return { sourcePath, destinationPath, unchanged: false };
}

function activeDataLocationPath(userDataPath, pathApi = path) {
  return pathApi.join(userDataPath, 'active-data-dir.json');
}

function migrationIntentPath(pointerPath) {
  return `${path.resolve(pointerPath)}.migration.json`;
}

function writeMigrationIntent(pointerPath, intent, io = fs) {
  const target = migrationIntentPath(pointerPath);
  if (io.existsSync(target)) throw new Error('上次数据迁移尚未恢复；请先重启应用完成恢复。');
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  io.mkdirSync(path.dirname(target), { recursive: true });
  io.writeFileSync(temporary, `${JSON.stringify(intent, null, 2)}\n`, {
    encoding: 'utf8', flag: 'wx',
  });
  try {
    io.renameSync(temporary, target);
  } catch (error) {
    try { io.unlinkSync(temporary); } catch { /* preserve the publish error */ }
    throw error;
  }
}

function clearMigrationIntent(pointerPath, io = fs) {
  try { io.unlinkSync(migrationIntentPath(pointerPath)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function archiveFailedMigrationIntent(pointerPath, io = fs) {
  const intentPath = migrationIntentPath(pointerPath);
  if (!io.existsSync(intentPath)) return '';
  const archivedPath = `${intentPath}.failed-${Date.now()}-${randomUUID()}`;
  io.renameSync(intentPath, archivedPath);
  return archivedPath;
}

function unresolvedMigrationResult(pointerPath, active, source, message, io = fs) {
  // The intent is safe to move out of the active slot only while its recorded
  // source is still the active data directory. Preserve the evidence, but don't
  // permanently prevent the user from choosing a fresh destination.
  if (path.resolve(active.directory) !== path.resolve(source)) {
    return { recovered: false, error: message };
  }
  try {
    const archivedPath = archiveFailedMigrationIntent(pointerPath, io);
    return {
      recovered: false,
      error: archivedPath
        ? `${message}恢复标记已保留在“${archivedPath}”，可以检查后重试迁移。`
        : message,
    };
  } catch (error) {
    return { recovered: false, error: `${message}恢复标记无法归档：${error.message}` };
  }
}

function isSafeStagingPath(stagingPath, destinationPath) {
  if (typeof stagingPath !== 'string' || !path.isAbsolute(stagingPath)) return false;
  const resolvedStage = path.resolve(stagingPath);
  const resolvedDestination = path.resolve(destinationPath);
  const expectedPrefix = `.${path.basename(resolvedDestination)}.whale-migration-`;
  return path.dirname(resolvedStage) === path.dirname(resolvedDestination)
    && path.basename(resolvedStage).startsWith(expectedPrefix)
    && /^[0-9a-f-]{36}$/i.test(path.basename(resolvedStage).slice(expectedPrefix.length));
}

async function recoverInterruptedDataMigration(pointerPath, fallbackPath, io = fs) {
  const intentPath = migrationIntentPath(pointerPath);
  let intent;
  try { intent = JSON.parse(io.readFileSync(intentPath, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return { recovered: false };
    return { recovered: false, error: `迁移恢复标记无法读取，已保留：${error.message}` };
  }
  if (intent?.version !== 1
      || !path.isAbsolute(intent.source || '')
      || !path.isAbsolute(intent.destination || '')
      || !isSafeStagingPath(intent.stagingPath, intent.destination)) {
    return { recovered: false, error: '迁移恢复标记内容无效，已保留供检查。' };
  }

  const source = path.resolve(intent.source);
  const destination = path.resolve(intent.destination);
  const stagingPath = path.resolve(intent.stagingPath);
  try { validateDataLocation(source, destination); }
  catch (error) { return { recovered: false, error: `迁移恢复路径不安全：${error.message}` }; }

  const active = readActiveDataLocation(pointerPath, fallbackPath, io);
  if (active.directory === destination) {
    try { clearMigrationIntent(pointerPath, io); }
    catch (error) { return { recovered: true, directory: destination, error: error.message }; }
    return { recovered: true, directory: destination };
  }
  if (active.configured && active.directory !== source) {
    return { recovered: false, error: '迁移源目录与当前活动目录不一致；未更改任何数据。' };
  }

  try {
    if (io.realpathSync(source) !== source || !io.statSync(source).isDirectory()) {
      return { recovered: false, error: '迁移源目录不存在或已改变；恢复标记已保留。' };
    }
    const sourceManifest = await createDirectoryManifest(source, io);
    const destinationExists = io.existsSync(destination);
    const stagingExists = io.existsSync(stagingPath);
    let verifiedPath = '';

    if (destinationExists) {
      const destinationStat = io.lstatSync(destination);
      if (!destinationStat.isDirectory() || destinationStat.isSymbolicLink()) {
        return unresolvedMigrationResult(
          pointerPath, active, source, '迁移目标不再是普通目录；未自动切换。', io,
        );
      }
      if (io.readdirSync(destination).length) {
        const destinationManifest = await createDirectoryManifest(destination, io);
        if (JSON.stringify(destinationManifest) !== JSON.stringify(sourceManifest)) {
          return unresolvedMigrationResult(
            pointerPath, active, source,
            '迁移目标与源目录校验不一致；副本已保留，未切换。', io,
          );
        }
        verifiedPath = destination;
      }
    }

    if (!verifiedPath && stagingExists) {
      const stagingStat = io.lstatSync(stagingPath);
      if (!stagingStat.isDirectory() || stagingStat.isSymbolicLink()) {
        return unresolvedMigrationResult(
          pointerPath, active, source, '迁移临时副本不是普通目录；已保留供检查。', io,
        );
      }
      const stagingManifest = await createDirectoryManifest(stagingPath, io);
      if (JSON.stringify(stagingManifest) !== JSON.stringify(sourceManifest)) {
        await io.promises.rm(stagingPath, { recursive: true, force: true });
        if (destinationExists && io.readdirSync(destination).length === 0) {
          clearMigrationIntent(pointerPath, io);
          return { recovered: false, cleaned: true };
        }
        return unresolvedMigrationResult(
          pointerPath, active, source, '不完整迁移副本已清理；原目录保持不变。', io,
        );
      }
      if (destinationExists) io.rmdirSync(destination);
      io.renameSync(stagingPath, destination);
      verifiedPath = destination;
    }

    if (!verifiedPath) {
      if (destinationExists && io.readdirSync(destination).length === 0) {
        clearMigrationIntent(pointerPath, io);
        return { recovered: false, cleaned: true };
      }
      if (!destinationExists && !stagingExists) {
        // The process may have exited immediately after publishing the intent,
        // before it had a chance to create the staging directory. The source
        // remains authoritative, so this is a safe abandoned transaction.
        clearMigrationIntent(pointerPath, io);
        return { recovered: false, cleaned: true };
      }
      return unresolvedMigrationResult(
        pointerPath, active, source, '没有找到可校验的迁移副本；源数据未更改。', io,
      );
    }

    writeActiveDataLocation(pointerPath, destination, io);
    try { clearMigrationIntent(pointerPath, io); }
    catch (error) {
      return { recovered: true, directory: destination, error: `目录已恢复，但清理标记失败：${error.message}` };
    }
    return { recovered: true, directory: destination };
  } catch (error) {
    return { recovered: false, error: `迁移副本自动恢复失败；源数据保持不变：${error.message}` };
  }
}

function readActiveDataLocation(pointerPath, fallbackPath, io = fs) {
  try {
    const value = JSON.parse(io.readFileSync(pointerPath, 'utf8'));
    const directory = typeof value?.directory === 'string' ? value.directory : '';
    if (value?.version !== 1 || !path.isAbsolute(directory) || !io.statSync(directory).isDirectory()) {
      throw new Error('数据目录记录无效或目录不存在。');
    }
    return { directory: path.resolve(directory), configured: true };
  } catch (error) {
    if (error.code === 'ENOENT') return { directory: path.resolve(fallbackPath), configured: false };
    return { directory: path.resolve(fallbackPath), configured: false, error: error.message };
  }
}

function writeActiveDataLocation(pointerPath, directory, io = fs) {
  const target = path.resolve(pointerPath);
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  io.mkdirSync(path.dirname(target), { recursive: true });
  try {
    io.writeFileSync(temporary, `${JSON.stringify({ version: 1, directory: path.resolve(directory) }, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
    io.renameSync(temporary, target);
  } catch (error) {
    try { io.unlinkSync(temporary); } catch { /* nothing to clean up */ }
    throw error;
  }
}

async function hashFile(filePath, io) {
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = io.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', resolve);
  });
  return hash.digest('hex');
}

async function createDirectoryManifest(root, io = fs) {
  const manifest = [];
  const visit = async (directory, relativeDirectory = '') => {
    const entries = await io.promises.readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      const relativePath = relativeDirectory
        ? path.join(relativeDirectory, entry.name)
        : entry.name;
      const entryPath = path.join(directory, entry.name);
      const stat = await io.promises.lstat(entryPath);
      if (stat.isDirectory()) {
        manifest.push({ path: relativePath, type: 'directory' });
        await visit(entryPath, relativePath);
      } else if (stat.isFile()) {
        manifest.push({
          path: relativePath,
          type: 'file',
          size: stat.size,
          sha256: await hashFile(entryPath, io),
        });
      } else if (stat.isSymbolicLink()) {
        manifest.push({ path: relativePath, type: 'symlink', target: await io.promises.readlink(entryPath) });
      } else {
        throw new Error('数据目录含有无法安全迁移的特殊文件；原目录未更改。');
      }
    }
  };
  await visit(root);
  return manifest;
}

async function copyDataDirectory(source, destination, pointerPath, io = fs) {
  const sourceReal = io.realpathSync(source);
  const destinationReal = io.realpathSync(destination);
  const checked = validateDataLocation(sourceReal, destinationReal);
  if (checked.unchanged) return { unchanged: true };
  if (!io.statSync(destinationReal).isDirectory() || io.readdirSync(destinationReal).length) {
    throw new Error('请选择一个空文件夹；为避免覆盖，新位置不能已有文件。');
  }
  const stagingPath = path.join(
    path.dirname(destinationReal),
    `.${path.basename(destinationReal)}.whale-migration-${randomUUID()}`,
  );
  let staged = false;
  let preserveStaging = false;
  let activated = false;
  writeMigrationIntent(pointerPath, {
    version: 1,
    source: sourceReal,
    destination: destinationReal,
    stagingPath,
  }, io);
  try {
    const sourceManifest = await createDirectoryManifest(sourceReal, io);
    staged = true;
    await io.promises.cp(sourceReal, stagingPath, {
      recursive: true, errorOnExist: true, force: false, dereference: false,
    });
    const stagedManifest = await createDirectoryManifest(stagingPath, io);
    if (JSON.stringify(stagedManifest) !== JSON.stringify(sourceManifest)) {
      throw new Error('复制后的数据校验未通过；旧目录仍在使用，新目录没有启用。');
    }
    if (io.readdirSync(destinationReal).length) {
      throw new Error('新位置在迁移期间出现了文件；为避免覆盖，本次迁移已取消。');
    }
    io.rmdirSync(destinationReal); // Only the verified empty folder selected by the user.
    try {
      io.renameSync(stagingPath, destinationReal);
    } catch (error) {
      try { io.mkdirSync(destinationReal); } catch { /* keep the original rename error */ }
      throw error;
    }
    staged = false;
    try {
      writeActiveDataLocation(pointerPath, destinationReal, io);
    } catch (error) {
      try {
        io.renameSync(destinationReal, stagingPath);
        staged = true;
        io.mkdirSync(destinationReal);
      } catch (rollbackError) {
        preserveStaging = staged;
        const retainedCopyPath = staged ? stagingPath : destinationReal;
        throw new Error(
          `新目录内容已校验，但切换失败；原目录仍在使用。新目录副本保留在“${retainedCopyPath}”。`
          + `切换错误：${error.message}；回滚提示：${rollbackError.message}`,
          { cause: error },
        );
      }
      throw error;
    }
    activated = true;
    try { clearMigrationIntent(pointerPath, io); }
    catch { /* startup recovery recognizes the already-committed pointer */ }
    return { copied: true };
  } finally {
    if (staged && !preserveStaging) {
      // The random staging directory is a sibling of the explicit destination.
      const stagingPathIsSafe = path.dirname(stagingPath) === path.dirname(destinationReal)
        && path.basename(stagingPath).startsWith(`.${path.basename(destinationReal)}.whale-migration-`);
      if (stagingPathIsSafe) {
        try {
          await io.promises.rm(stagingPath, { recursive: true, force: true });
        } catch {
          // Preserve the migration's primary error; an orphaned random staging
          // directory is safer than replacing the real reason the copy failed.
        }
      }
    }
    if (!activated && !preserveStaging && !io.existsSync(stagingPath)) {
      try {
        const destinationIsEmpty = io.existsSync(destinationReal)
          && io.statSync(destinationReal).isDirectory()
          && io.readdirSync(destinationReal).length === 0;
        if (destinationIsEmpty) clearMigrationIntent(pointerPath, io);
      } catch { /* leave the intent for safe startup recovery */ }
    }
  }
}

module.exports = {
  activeDataLocationPath,
  clearMigrationIntent,
  createDirectoryManifest,
  copyDataDirectory,
  migrationIntentPath,
  recoverInterruptedDataMigration,
  isSameOrNested,
  readActiveDataLocation,
  validateDataLocation,
  writeActiveDataLocation,
  writeMigrationIntent,
};
