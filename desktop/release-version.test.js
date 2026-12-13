'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  CHANGELOG_TITLE, formatDate, insertChangelogEntry, main, nextVersion,
  parseVersion, renderChangelogSection, replaceVersionField,
} = require('../scripts/bump-version.cjs');

const PACKAGE_FILE = path.join(__dirname, '..', 'package.json');
const MAIN_FILE = path.join(__dirname, '..', 'desktop', 'main.js');
const APP_IPC_FILE = path.join(__dirname, '..', 'desktop', 'ipc-app.js');
const UI_APP_FILE = path.join(__dirname, '..', 'ui', 'app.js');
const UI_HTML_FILE = path.join(__dirname, '..', 'ui', 'index.html');

function tempProject(packageText, changelogText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-bump-'));
  const packagePath = path.join(dir, 'package.json');
  const changelogPath = path.join(dir, 'CHANGELOG.md');
  fs.writeFileSync(packagePath, packageText);
  if (typeof changelogText === 'string') fs.writeFileSync(changelogPath, changelogText);
  return { dir, packagePath, changelogPath };
}

test('major/minor/patch 三种自增都按 semver 清零低位', () => {
  assert.equal(nextVersion('1.2.3', 'major'), '2.0.0');
  assert.equal(nextVersion('1.2.3', 'minor'), '1.3.0');
  assert.equal(nextVersion('1.2.3', 'patch'), '1.2.4');
  assert.equal(nextVersion('0.1.0', 'patch'), '0.1.1');
});

test('patch 自增只进位 patch 段，不碰 minor 和 major', () => {
  assert.equal(nextVersion('0.1.9', 'patch'), '0.1.10');
  assert.equal(nextVersion('1.9.9', 'patch'), '1.9.10');
  assert.equal(nextVersion('0.9.99', 'patch'), '0.9.100');
  assert.equal(nextVersion('9.9.9', 'patch'), '9.9.10');
});

test('显式 X.Y.Z 直接采用，不参与进位', () => {
  assert.equal(nextVersion('0.1.0', '0.1.1'), '0.1.1');
  assert.equal(nextVersion('0.1.0', '2.5.0'), '2.5.0');
  assert.equal(nextVersion('1.9.9', '0.9.9'), '0.9.9');
});

test('非法版本参数被拒绝，并给出中文说明', () => {
  for (const input of ['', ' ', 'patch2', 'v1.2.3', '1.2', '1.2.3.4', '01.2.3', '1.2.3-rc.1', '1.2.x', '../1.2.3']) {
    assert.throws(() => nextVersion('0.1.0', input), /不合法|缺少版本参数/, input);
  }
  assert.throws(() => nextVersion('0.1.0', undefined), /缺少版本参数/);
  assert.throws(() => nextVersion('0.1', 'patch'), /不是严格的 X\.Y\.Z/);
});

test('parseVersion 只接受严格 semver 三段数字', () => {
  assert.deepEqual(parseVersion('0.1.10'), { major: 0, minor: 1, patch: 10 });
  assert.deepEqual(parseVersion(' 0.1.1 '), { major: 0, minor: 1, patch: 1 });
  for (const input of ['0.1', '0.1.1.1', 'v0.1.1', '00.1.1', '0.1.1-rc.1', 101, null, undefined]) {
    assert.equal(parseVersion(input), null, String(input));
  }
});

test('replaceVersionField 只改顶层 version 一行，其余字节原样保留', () => {
  const raw = fs.readFileSync(PACKAGE_FILE, 'utf8');
  const current = JSON.parse(raw).version;
  const updated = replaceVersionField(raw, current, '9.9.9');
  const before = raw.split('\n');
  const after = updated.split('\n');
  assert.equal(after.length, before.length);
  const changed = before.map((line, index) => (line === after[index] ? -1 : index)).filter(index => index >= 0);
  assert.equal(changed.length, 1, '只应有一行变化');
  assert.equal(after[changed[0]], '  "version": "9.9.9",');
  assert.equal(updated.length, raw.length - current.length + 5);
  assert.throws(() => replaceVersionField(raw, '8.8.8', '9.9.9'), /没有找到/);
});

test('CHANGELOG 新建时带标题，已有内容时新版本插在标题下方', () => {
  const date = new Date(2026, 4, 4);
  const section = renderChangelogSection('0.1.1', date);
  assert.equal(section, '## [0.1.1] - 2026-05-04\n- 版本号更新为 0.1.1。');
  assert.equal(formatDate(date), '2026-05-04');
  assert.equal(insertChangelogEntry('', section), CHANGELOG_TITLE + '\n\n' + section + '\n');
  const existing = CHANGELOG_TITLE + '\n\n## [0.1.0] - 2026-04-01\n- 首个版本。\n';
  const merged = insertChangelogEntry(existing, section);
  assert.ok(merged.startsWith(CHANGELOG_TITLE + '\n\n## [0.1.1] - 2026-05-04'), merged);
  assert.ok(merged.indexOf('## [0.1.1]') < merged.indexOf('## [0.1.0]'));
  assert.ok(merged.includes('- 首个版本。'));
  assert.equal(merged.match(/^# /gm).length, 1);
});

test('--dry-run 只报告新旧版本，不写任何文件', () => {
  const source = '{\n  "name": "x",\n  "version": "0.1.0",\n  "private": true\n}\n';
  const project = tempProject(source);
  const result = main(['patch', '--dry-run'], {
    packagePath: project.packagePath, changelogPath: project.changelogPath, now: new Date(2026, 4, 4),
  });
  assert.equal(result.currentVersion, '0.1.0');
  assert.equal(result.incomingVersion, '0.1.1');
  assert.equal(result.dryRun, true);
  assert.equal(fs.readFileSync(project.packagePath, 'utf8'), source);
  assert.equal(fs.existsSync(project.changelogPath), false);
  fs.rmSync(project.dir, { recursive: true, force: true });
});

test('真实执行同时写 package.json 与 CHANGELOG.md，再次执行会叠到顶部', () => {
  const source = '{\n  "name": "x",\n  "version": "0.1.9",\n  "private": true\n}\n';
  const project = tempProject(source);
  const now = new Date(2026, 4, 4);
  main(['patch'], { packagePath: project.packagePath, changelogPath: project.changelogPath, now });
  assert.equal(JSON.parse(fs.readFileSync(project.packagePath, 'utf8')).version, '0.1.10');
  assert.ok(fs.readFileSync(project.changelogPath, 'utf8').includes('## [0.1.10] - 2026-05-04'));
  main(['minor'], { packagePath: project.packagePath, changelogPath: project.changelogPath, now });
  const secondLog = fs.readFileSync(project.changelogPath, 'utf8');
  assert.equal(JSON.parse(fs.readFileSync(project.packagePath, 'utf8')).version, '0.2.0');
  assert.ok(secondLog.indexOf('## [0.2.0]') < secondLog.indexOf('## [0.1.10]'));
  assert.equal(secondLog.match(/^# /gm).length, 1);
  assert.throws(() => main(['--force'], { packagePath: project.packagePath, changelogPath: project.changelogPath }), /未知参数/);
  assert.throws(() => main([], { packagePath: project.packagePath, changelogPath: project.changelogPath }), /一个版本参数/);
  fs.rmSync(project.dir, { recursive: true, force: true });
});

test('app:state 处理器暴露 version 等版本字段', () => {
  const source = fs.readFileSync(APP_IPC_FILE, 'utf8');
  const start = source.indexOf("ipcMain.handle('app:state'");
  assert.ok(start > 0, '找不到 app:state 处理器');
  const end = source.indexOf("ipcMain.handle('app:model-status'", start);
  assert.ok(end > start, '找不到 app:state 处理器的结束位置');
  const handler = source.slice(start, end);
  assert.match(handler, /version: deps\.app\.getVersion\(\)/);
  assert.match(handler, /appName: deps\.app\.getName\(\)/);
  assert.match(handler, /productName:/);
  assert.match(handler, /electron: process\.versions\.electron/);
  assert.match(handler, /packaged: deps\.app\.isPackaged === true/);
});

test('界面在状态消费点显示中文版本文案', () => {
  const appSource = fs.readFileSync(UI_APP_FILE, 'utf8');
  const htmlSource = fs.readFileSync(UI_HTML_FILE, 'utf8');
  assert.ok(appSource.includes("$('app-version').textContent"), '缺少 app-version 写入');
  assert.ok(appSource.includes("版本 " + "${current.version}"), '版本前文案应为中文「版本」');
  assert.ok(appSource.includes("'打包版' : '开发版'"), '需要区分打包版与开发版');
  assert.ok(htmlSource.includes('<span id="app-version" class="value">'), '缺少 app-version 节点');
});

test('bump 同步 package-lock.json 里的两处版本号，且不动依赖段', () => {
  const project = tempProject('{\n  "name": "lockapp",\n  "version": "0.1.9",\n  "private": true\n}\n');
  const lockPath = path.join(project.dir, 'package-lock.json');
  const lock = JSON.stringify({
    name: 'lockapp', version: '0.1.9', lockfileVersion: 3, requires: true,
    packages: { '': { name: 'lockapp', version: '0.1.9', devDependencies: { electron: '^44.4.3' } } },
  }, null, 2) + '\n';
  fs.writeFileSync(lockPath, lock);
  const result = main(['patch'], {
    packagePath: project.packagePath, changelogPath: project.changelogPath, lockPath, now: new Date(2026, 4, 4),
  });
  assert.equal(result.lockStatus, 'updated');
  const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  assert.equal(parsed.version, '0.1.10');
  assert.equal(parsed.packages[''].version, '0.1.10');
  assert.equal(parsed.packages[''].devDependencies.electron, '^44.4.3');
  assert.ok(fs.readFileSync(lockPath, 'utf8').startsWith('{\n  "name": "lockapp",'), 'lock 的排版必须保持 2 空格 JSON');
  fs.rmSync(project.dir, { recursive: true, force: true });
});

test('--dry-run 不写 lock；排版复现不了或不是本包的 lock 一律不碰', () => {
  const project = tempProject('{\n  "name": "lockapp",\n  "version": "0.1.9",\n  "private": true\n}\n');
  const lockPath = path.join(project.dir, 'package-lock.json');
  const makeLock = (version, indent, name = 'lockapp') => JSON.stringify({
    name, version, lockfileVersion: 3, requires: true,
    packages: { '': { name, version } },
  }, null, indent) + '\n';
  fs.writeFileSync(lockPath, makeLock('0.1.9', 2));
  main(['patch', '--dry-run'], {
    packagePath: project.packagePath, changelogPath: project.changelogPath, lockPath, now: new Date(2026, 4, 4),
  });
  assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).version, '0.1.9', '--dry-run 不许写 lock');
  fs.writeFileSync(lockPath, makeLock('0.1.9', 4));
  const wide = main(['patch'], {
    packagePath: project.packagePath, changelogPath: project.changelogPath, lockPath, now: new Date(2026, 4, 4),
  }).lockStatus;
  assert.equal(wide, 'skipped', '排版复现不了就不改，别把真改动淹进全文件 diff');
  assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).version, '0.1.9');
  fs.writeFileSync(lockPath, makeLock('0.1.11', 2, 'other-app'));
  const foreign = main(['patch'], {
    packagePath: project.packagePath, changelogPath: project.changelogPath, lockPath, now: new Date(2026, 4, 4),
  }).lockStatus;
  assert.equal(foreign, 'skipped', '别的包的 lock 不许改');
  assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).version, '0.1.11');
  const absent = main(['patch'], {
    packagePath: project.packagePath, changelogPath: project.changelogPath,
    lockPath: path.join(project.dir, 'missing.json'),
  }).lockStatus;
  assert.equal(absent, 'absent');
  fs.rmSync(project.dir, { recursive: true, force: true });
});
