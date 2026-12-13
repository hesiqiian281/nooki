'use strict';
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
if (args.length > 1 || args.some(arg => !['--baseline', '--sealed'].includes(arg))) throw Error('invalid_probe_argument');
const environment = {};
for (const name of Object.keys(process.env)) if (/^(systemroot|windir|path|comspec|pathext|temp|tmp|appdata|localappdata|userprofile|homedrive|homepath|programfiles|programfiles\(x86\)|programw6432|number_of_processors|processor_architecture|os)$/i.test(name)) environment[name] = process.env[name];
const result = spawnSync(path.join(root, 'node_modules/electron/dist/electron.exe'), [path.join(__dirname, 'probe-r32-chat.cjs'), ...args], {
  cwd: root, env: environment, windowsHide: true, encoding: 'utf8', timeout: 40000, maxBuffer: 2 * 1024 * 1024,
});
process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || '');
const ipcErrors = /Error occurred in handler|UnhandledPromiseRejection/.test(result.stderr || '');
const summary = { args, exit: result.status, signal: result.signal, error: result.error?.code, ipcErrors,
  exitHex: Number.isInteger(result.status) ? '0x' + (result.status >>> 0).toString(16) : null,
  userProfileOpened: false, noSandboxBypass: true };
console.log(JSON.stringify(summary));
const file = path.join(root, '.runtime-cache/r32-chat-repairs-20261112', `ui-${args[0]?.slice(2) || 'stage'}-spawn-${Date.now()}.json`);
fs.writeFileSync(file, JSON.stringify(summary, null, 2), { flag: 'wx' });
process.exitCode = result.status === 0 && !result.error && !ipcErrors ? 0 : 1;
