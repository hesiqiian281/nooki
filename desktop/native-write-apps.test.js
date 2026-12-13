'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { execFileSync } = require('node:child_process');

const {
  DEFAULT_NATIVE_WRITE_APPS,
  MAX_NATIVE_WRITE_APPS,
  MAX_NATIVE_WRITE_APP_LENGTH,
  cleanNativeWriteApps,
  matchesNativeWriteApp,
  normalizeNativeWriteApps,
} = require('./native-write-apps');
const {
  DEFAULT_PREFERENCES,
  normalizePreferences,
  readPreferences,
  writePreferences,
} = require('./preferences');

// main.js:2548 在变成偏好之前写死的就是这条规则，用来钉住「默认值等于现状」。
const LEGACY = /(?:^|[\\/])(?:Weixin|WeChat)\.exe$/i;
const ROOT = path.join(__dirname, '..');
// 测试里的 Windows 路径用 join 拼，省得整篇都是双反斜杠转义。
const win = (...parts) => parts.join(String.fromCharCode(92));
const normalizeEol = (text) => text.replace(/\r\n/g, '\n');

test('默认名单与原来的 Weixin/WeChat 正则逐条一致', () => {
  assert.deepEqual(DEFAULT_NATIVE_WRITE_APPS, ['weixin.exe', 'wechat.exe']);
  const paths = [
    win('C:', 'Program Files', 'Tencent', 'Weixin', 'Weixin.exe'),
    win('C:', 'Program Files', 'Tencent', 'WeChat', 'WeChat.exe'),
    'D:/Apps/WeChat.exe',
    'WeChat.exe',
    'Weixin.EXE',
    win('c:', 'x', 'wechAT.exe'),
    win('C:', 'x', 'WeChatApp.exe'),
    win('C:', 'x', 'WeChat.exe.bak'),
    win('C:', 'x', 'NOTWeChat.exe'),
    win('C:', 'x', 'WeChat2.exe'),
    win('C:', 'x', 'WeChat.exe', 'child.exe'),
    win('C:', 'x') + String.fromCharCode(92),
    '',
  ];
  for (const imagePath of paths) {
    assert.equal(matchesNativeWriteApp(imagePath, DEFAULT_NATIVE_WRITE_APPS), LEGACY.test(imagePath), imagePath);
  }
});

test('全空与垃圾输入回落到默认名单，不会变成空数组', () => {
  const junk = [
    undefined, null, '', '   ', ',,,;;;\n\n',
    ['', '  '], ['!!!'], [{}], [null, 7], ['*.exe'], ['we*.exe'], ['a|b.exe'], ['<x>.exe'],
    42, true, {}, win('C:', 'Program Files', 'WeChat'),
  ];
  for (const value of junk) {
    assert.deepEqual(normalizeNativeWriteApps(value), DEFAULT_NATIVE_WRITE_APPS, String(JSON.stringify(value)));
  }
  assert.deepEqual(cleanNativeWriteApps(''), [], '不带默认值的清理函数不能自己补回名单');
  assert.deepEqual(cleanNativeWriteApps(['!!!']), []);
});

test('自定义条目规范化成小写 exe 名，并按首次出现去重', () => {
  assert.deepEqual(normalizeNativeWriteApps('Notepad.exe, WECHAT'), ['notepad.exe', 'wechat.exe']);
  assert.deepEqual(normalizeNativeWriteApps('wechat.exe WeChat WECHAT.EXE'), ['wechat.exe']);
  assert.deepEqual(normalizeNativeWriteApps('a.exe,b.exe;c.exe\nd.exe'), ['a.exe', 'b.exe', 'c.exe', 'd.exe']);
  assert.deepEqual(normalizeNativeWriteApps(['wechat.exe', 7, null, { a: 1 }, 'notepad']), ['wechat.exe', 'notepad.exe']);
  assert.deepEqual(normalizeNativeWriteApps(['  Notepad.EXE  ', 'notepad']), ['notepad.exe']);
  const many = Array.from({ length: MAX_NATIVE_WRITE_APPS + 8 }, (_, index) => 'app' + index + '.exe');
  assert.equal(normalizeNativeWriteApps(many).length, MAX_NATIVE_WRITE_APPS);
  assert.equal(normalizeNativeWriteApps(many)[0], 'app0.exe');
  assert.deepEqual(normalizeNativeWriteApps('x'.repeat(MAX_NATIVE_WRITE_APP_LENGTH + 1)), DEFAULT_NATIVE_WRITE_APPS);
});

test('条目可以写成完整路径，也可以省略 .exe', () => {
  const mixed = win('C:', 'Program Files', 'Tencent', 'WeChat', 'WeChat.exe') + '; D:/Apps/notepad.EXE';
  assert.deepEqual(normalizeNativeWriteApps(mixed), ['wechat.exe', 'notepad.exe']);
  assert.deepEqual(normalizeNativeWriteApps('"WeChat.exe"'), ['wechat.exe']);
  assert.deepEqual(normalizeNativeWriteApps('WeChat'), ['wechat.exe']);
  assert.equal(matchesNativeWriteApp(win('C:', 'a', 'wechat.exe'), [win('C:', 'Program Files', 'WeChat', 'WeChat.exe')]), true);
  assert.equal(matchesNativeWriteApp(win('C:', 'a', 'notepad.exe'), 'Notepad'), true);
});

test('显式的空名单只表示键盘输入，绝不等于允许全部应用', () => {
  assert.deepEqual(normalizeNativeWriteApps([]), []);
  assert.deepEqual(normalizePreferences({ nativeWriteApps: [] }).nativeWriteApps, []);
  for (const apps of [[], undefined, null, '', ['!!!'], win('C:', 'nope')]) {
    assert.equal(matchesNativeWriteApp(win('C:', 'x', 'WeChat.exe'), apps), false, String(JSON.stringify(apps)));
  }
  assert.equal(matchesNativeWriteApp(null, DEFAULT_NATIVE_WRITE_APPS), false);
  assert.equal(matchesNativeWriteApp(42, DEFAULT_NATIVE_WRITE_APPS), false);
  assert.equal(matchesNativeWriteApp('', DEFAULT_NATIVE_WRITE_APPS), false);
  assert.equal(matchesNativeWriteApp(win('C:', 'x'), DEFAULT_NATIVE_WRITE_APPS), false);
});

test('匹配只看基名且大小写不敏感', () => {
  assert.equal(matchesNativeWriteApp(win('C:', 'x', 'wechat.exe'), DEFAULT_NATIVE_WRITE_APPS), true);
  assert.equal(matchesNativeWriteApp('WECHAT.EXE', DEFAULT_NATIVE_WRITE_APPS), true);
  assert.equal(matchesNativeWriteApp('C:/x/Weixin.EXE', DEFAULT_NATIVE_WRITE_APPS), true);
  assert.equal(matchesNativeWriteApp(win('WeChat.exe'), DEFAULT_NATIVE_WRITE_APPS), true);
  assert.equal(matchesNativeWriteApp(win('C:', 'x', 'wechat.exe.bak'), DEFAULT_NATIVE_WRITE_APPS), false);
  assert.equal(matchesNativeWriteApp(win('C:', 'x', 'mywechat.exe'), DEFAULT_NATIVE_WRITE_APPS), false);
  assert.equal(matchesNativeWriteApp(win('C:', 'x', 'wechatApp.exe'), DEFAULT_NATIVE_WRITE_APPS), false);
});

test('对敌意输入不抛异常，且永远返回干净的字符串数组', () => {
  const hostile = [undefined, null, 0, -0, NaN, Infinity, 1n, Symbol('x'), () => {}, [], {}, new Map(), /x/,
    [Symbol('x')], ['a'.repeat(5000)], 'x'.repeat(5000), Object.create(null)];
  for (const value of hostile) {
    const result = normalizeNativeWriteApps(value);
    assert.equal(Array.isArray(result), true);
    for (const entry of result) {
      assert.equal(typeof entry, 'string');
      assert.equal(entry, entry.toLowerCase());
      assert.match(entry, /\.exe$/);
    }
    assert.equal(matchesNativeWriteApp(value, value), false);
  }
});

test('模块保持纯函数：没有 require、没有文件系统、没有环境变量', () => {
  const source = fs.readFileSync(path.join(__dirname, 'native-write-apps.js'), 'utf8');
  assert.doesNotMatch(source, /require\(/);
  assert.doesNotMatch(source, /process\.|globalThis\./);
  assert.doesNotMatch(source, /\bfs\./);
});

test('偏好里声明了 nativeWriteApps，默认值保持现状，并且能落盘读回', (t) => {
  assert.deepEqual(DEFAULT_PREFERENCES.nativeWriteApps, DEFAULT_NATIVE_WRITE_APPS);
  assert.equal(Object.isFrozen(DEFAULT_PREFERENCES.nativeWriteApps), true);
  assert.deepEqual(normalizePreferences({}).nativeWriteApps, DEFAULT_NATIVE_WRITE_APPS);
  assert.deepEqual(normalizePreferences(null).nativeWriteApps, DEFAULT_NATIVE_WRITE_APPS);
  assert.deepEqual(normalizePreferences({ nativeWriteApps: 'Notepad.exe, Paint' }).nativeWriteApps, ['notepad.exe', 'paint.exe']);
  assert.deepEqual(normalizePreferences({ nativeWriteApps: '   ' }).nativeWriteApps, DEFAULT_NATIVE_WRITE_APPS);
  assert.deepEqual(normalizePreferences({ nativeWriteApps: 7 }).nativeWriteApps, DEFAULT_NATIVE_WRITE_APPS);

  const preferencesSource = fs.readFileSync(path.join(__dirname, 'preferences.js'), 'utf8');
  assert.match(preferencesSource, /require\('\.\/native-write-apps'\)/);
  assert.match(preferencesSource, /nativeWriteApps: DEFAULT_NATIVE_WRITE_APPS,/);
  assert.match(preferencesSource, /nativeWriteApps: normalizeNativeWriteApps\(raw\.nativeWriteApps\),/);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-native-write-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'preferences.json');
  writePreferences(filePath, { nativeWriteApps: 'weixin.exe, Notepad' });
  assert.deepEqual(readPreferences(filePath).nativeWriteApps, ['weixin.exe', 'notepad.exe']);
  assert.match(fs.readFileSync(filePath, 'utf8'), /"nativeWriteApps": \[/);
  writePreferences(filePath, { nativeWriteApps: [] });
  assert.deepEqual(readPreferences(filePath).nativeWriteApps, []);
});

test('设置界面暴露了这份名单，并沿用现有偏好保存路径', () => {
  const html = fs.readFileSync(path.join(ROOT, 'ui', 'index.html'), 'utf8');
  assert.equal(html.split('id="native-write-apps"').length, 2, '设置页应当只有一个名单输入框');
  assert.equal(html.split('for="native-write-apps"').length, 2);
  assert.match(html, /<textarea id="native-write-apps"/);
  assert.match(html, /允许用原生改写写入的应用/);
  const appSource = fs.readFileSync(path.join(ROOT, 'ui', 'app.js'), 'utf8');
  assert.equal(appSource.split("$('native-write-apps').value").length, 3, '一处回填、一处保存');
  assert.ok(appSource.includes("$('native-write-apps').value = (payload.preferences.nativeWriteApps || []).join(', ')"));
  assert.ok(appSource.includes("nativeWriteApps: $('native-write-apps').value,"));
});

test('main.js 没有被改动：写死的名单还在，且与 git HEAD 一致', (t) => {
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const legacyLines = source.split('\n').filter((line) => line.includes('Weixin|WeChat'));
  if (legacyLines.length === 0) {
    // 接线之后（由应用作者完成）：名单必须来自偏好，不能再长出第二份硬编码。
    assert.match(source, /native-write-apps|matchesNativeWriteApp/);
    return;
  }
  assert.equal(legacyLines.length, 1, 'main.js 里应当恰好一处写死的名单');
  assert.match(legacyLines[0], /\.exe\$\/i\.test\(/);
  assert.equal(source.includes('native-write-apps'), false, '接线由应用作者完成，这次改动不该碰 main.js');
  let head = null;
  try {
    head = execFileSync('git', ['-C', ROOT, 'show', 'HEAD:desktop/main.js'], { maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    t.diagnostic('git 不可用，跳过与 HEAD 的逐字节比较：' + (error.message || error));
  }
  if (head) assert.equal(normalizeEol(head.toString('utf8')), normalizeEol(source), 'main.js 与 git HEAD 不一致');
});
