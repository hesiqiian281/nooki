'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { normalizeInstalledApps, readInstalledApps } = require('./windows-installed-apps');
const row = overrides => ({ name: '编辑器', imagePath: 'C:\\Fixture\\editor.exe', source: 'start-menu', ...overrides });
const payload = apps => ({ ok: true, truncated: false, apps });
test('C2a installed metadata is bounded, deduplicated by actual path, not a launch grant', () => {
  const rows = normalizeInstalledApps(payload([row(), row({ name: 'other', imagePath: 'c:\\fixture\\EDITOR.EXE' }),
    row({ imagePath: 'C:\\Fixture\\cmd.exe' }), row({ imagePath: 'C:\\Fixture\\setup.exe' })]));
  assert.equal(rows.length, 1); assert.equal(rows[0].name, '编辑器'); assert.equal(rows[0].imageSha256, undefined);
  assert.equal(rows[0].launch, undefined); assert.ok(Object.isFrozen(rows));
  assert.equal(normalizeInstalledApps({ ...payload([row()]), truncated: true }), null);
  assert.equal(normalizeInstalledApps(payload(Array(257).fill(row()))), null);
});
test('C2a catalog refuses command arguments, URI/UNC/ADS/traversal/relative paths and unknown schema', () => {
  for (const imagePath of ['editor.exe', '\\\\host\\app.exe', 'C:\\Fixture\\x.exe:stream.exe',
    'C:\\Fixture\\..\\x.exe', 'C:\\Fixture\\x.exe --flag', 'shell:AppsFolder', 'C:\\Fixture\\"x.exe'])
    assert.equal(normalizeInstalledApps(payload([row({ imagePath })])), null, imagePath);
  for (const extra of [{ args: [] }, { source: 'registry-command' }, { name: 'bad\nname' }])
    assert.equal(normalizeInstalledApps(payload([row(extra)])), null);
});
test('B7 uninstall-icon source admits a vendor-recorded exe path (WeChat-class apps) without trusting a directory', () => {
  const rows = normalizeInstalledApps(payload([row({ name: '微信', imagePath: 'D:\\WeChat\\WeChat.exe', source: 'uninstall-icon' })]));
  assert.equal(rows.length, 1); assert.equal(rows[0].name, '微信'); assert.equal(rows[0].source, 'uninstall-icon');
  assert.equal(rows[0].launch, undefined);
  // 未知来源仍然拒绝：只有明确登记过的发现来源可用。
  assert.equal(normalizeInstalledApps(payload([row({ source: 'install-location' })])), null);
});
test('B7 desktop-shortcut source admits the only recorded path of a desktop-only app', () => {
  const rows = normalizeInstalledApps(payload([row({ name: '微信', imagePath: 'D:\\Weixin\\Weixin.exe', source: 'desktop-shortcut' })]));
  assert.equal(rows.length, 1); assert.equal(rows[0].source, 'desktop-shortcut'); assert.equal(rows[0].launch, undefined);
});
function helper(response, code = 0) {
  let command, options, killed = 0;
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
  child.kill = () => { killed++; };
  return { child, killed: () => killed, get command() { return command; }, get options() { return options; },
    spawnImpl: (exe, args, opts) => { command = [exe, ...args]; options = opts;
      if (response !== undefined) queueMicrotask(() => { child.stdout.emit('data', response); child.emit('close', code); }); return child; } };
}
test('C2a installed helper uses one fixed read-only script, hidden and without model paths/arguments', async () => {
  const h = helper(JSON.stringify(payload([row()])));
  assert.equal((await readInstalledApps({ spawnImpl: h.spawnImpl, platform: 'win32' })).length, 1);
  assert.equal(h.options.windowsHide, true); assert.deepEqual(h.options.stdio, ['ignore', 'pipe', 'ignore']);
  assert.equal(h.command.includes('-Command'), false); assert.match(h.command.at(-1), /windows-installed-apps\.ps1$/);
  assert.equal(await readInstalledApps({ spawnImpl: h.spawnImpl, platform: 'linux' }), null);
  for (const output of ['invalid', JSON.stringify({ ok: false }), JSON.stringify(payload([row({ args: ['bad'] })]))])
    assert.equal(await readInstalledApps({ spawnImpl: helper(output).spawnImpl, platform: 'win32' }), null);
});
test('C2a cancellation and oversized helper output kill only the owned helper and discard late metadata', async () => {
  const h = helper(), controller = new AbortController();
  const pending = readInstalledApps({ spawnImpl: h.spawnImpl, platform: 'win32', signal: controller.signal });
  controller.abort(); assert.equal(await pending, null); assert.equal(h.killed(), 1);
  h.child.stdout.emit('data', JSON.stringify(payload([row()]))); h.child.emit('close', 0);
  const huge = helper('x'.repeat(1048577));
  assert.equal(await readInstalledApps({ spawnImpl: huge.spawnImpl, platform: 'win32' }), null); assert.equal(huge.killed(), 1);
});
test('C2a native enumeration never saves/executes shortcuts, rejects arguments, bounded/reparse-aware', () => {
  const source = fs.readFileSync(require.resolve('./windows-installed-apps.ps1'), 'utf8');
  assert.doesNotMatch(source.replace(/^\s*#.*$/gm, ''), /\.Save\(|\.Run\(|Start-Process|Invoke-Expression|ShellExecute|CreateProcess/);
  // 参数策略：只接受无害 --flag[=value] 开关（如微信的 --scene=desktop），其余含路径/URL/元字符的一律拒绝。
  assert.ok(source.includes('--[A-Za-z0-9_\\-]+(?:=[A-Za-z0-9_\\-]{1,32})?'));
  assert.match(source, /IsNullOrWhiteSpace\(\$linkArgs\)/);
  assert.match(source, /IsNullOrWhiteSpace\(\$desktopArgs\)/);
  assert.match(source, /ReparsePoint/); assert.match(source, /count -gt 2048/); assert.match(source, /rows.Count -gt 256/);
  // B7: 卸载表来源只接受已登记 .exe 的 DisplayIcon，绝不枚举安装目录；桌面来源同理；
  // 所有来源都必须通过存在性检查（死路径/卸载残留不得作为候选）。
  assert.match(source, /uninstall-icon/); assert.match(source, /DisplayIcon/);
  assert.match(source, /desktop-shortcut/); assert.match(source, /CommonDesktopDirectory/);
  assert.match(source, /Test-Path -LiteralPath \$full -PathType Leaf/);
  assert.match(source, /\\\.exe\$/);
  const config = require('../package.json');
  assert.ok(config.build.extraResources.some(row => row.from === 'desktop/windows-installed-apps.ps1'));
});
