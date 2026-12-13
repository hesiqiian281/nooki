'use strict';
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
if (process.argv.length > 3 || process.argv[2] && process.argv[2] !== '--probe') throw Error('仅支持无参数启动或 --probe 隐藏验证');
const probe = process.argv[2] === '--probe';
const base = path.join(ROOT, '.runtime-cache'); fs.mkdirSync(base, { recursive: true });
if (fs.lstatSync(base).isSymbolicLink() || fs.realpathSync(base) !== path.join(fs.realpathSync(ROOT), '.runtime-cache')) throw Error('cache_not_owned');
const stage = fs.mkdtempSync(path.join(base, 'project-read-pr3-ui-')); const temp = path.join(stage, 'temp'); fs.mkdirSync(temp);
const env = { ...Object.fromEntries(['SystemRoot', 'PATH', 'WINDIR', 'COMSPEC'].filter(k => process.env[k]).map(k => [k, process.env[k]])), TEMP: temp, TMP: temp };
const child = spawn(path.join(ROOT, 'node_modules/electron/dist/electron.exe'), [path.join(__dirname, 'project-read-owned-electron.cjs'),
  '--owned-project-read', ...(probe ? ['--probe'] : []), '--stage', stage], { cwd: ROOT, env, windowsHide: true, stdio: 'inherit' });
child.on('error', () => { process.stderr.write('无法启动已安装的独立 Electron；不安装或回落正式工作台。\n'); process.exitCode = 2; });
child.on('exit', code => { process.exitCode = code ?? 2; });
