'use strict';
// Explicit manual source launcher. No model, arbitrary command/URL/root or existing profile.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
function launchEnvironment(original, temporary) {
  const env = { ...original, TEMP: temporary, TMP: temporary };
  for (const key of Object.keys(env)) if (/^(NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|ELECTRON_OVERRIDE_DIST_PATH|WHALE_ISOLATED_TEST_PROFILE|WHALE_ISOLATED_TEST_VARIANT|WHALE_ISOLATED_TEST_SYNTHETIC)$/i.test(key)) delete env[key];
  return env;
}
async function main(args) {
  if (args.length) throw new Error('usage: node scripts/start-local-fixture-diagnostic.cjs');
  const electron = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  if (process.platform !== 'win32' || !fs.statSync(electron).isFile()) throw new Error('installed_project_electron_required');
  const cache = path.join(ROOT, '.runtime-cache'); fs.mkdirSync(cache, { recursive: true });
  if (fs.realpathSync(cache) !== cache || fs.lstatSync(cache).isSymbolicLink()) throw new Error('owned_cache_required');
  const root = fs.mkdtempSync(path.join(cache, 'fixture-source-'));
  const temporary = path.join(root, 'temp'); fs.mkdirSync(temporary);
  process.stdout.write('正在启动本地夹具诊断；关闭诊断窗口后此命令才会结束。\n');
  // This is the user-visible GUI launcher; hidden probes have a separate entry.
  const child = spawn(electron, [ROOT, '--local-task-fixture-diagnostics'], { cwd: ROOT, windowsHide: false,
    env: launchEnvironment(process.env, temporary), stdio: ['ignore', 'ignore', 'pipe'] });
  const errors = fs.createWriteStream(path.join(root, 'stderr.log')); child.stderr.pipe(errors);
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  await new Promise(resolve => errors.end(resolve));
  fs.writeFileSync(path.join(root, 'exit.json'), JSON.stringify({ exitCode: code, finishedUtc: new Date().toISOString(),
    sourceEntry: 'desktop/source-launch.js', profileRetention: 'Owned run files retained; no process-exit or unknown-directory deletion is inferred.' }, null, 2));
  process.stdout.write('本次诊断已退出，记录保留于：' + root + '\n');
  return code === 0 ? 0 : 1;
}
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
  process.stderr.write(error.message + '\n'); process.exitCode = 1;
});
module.exports = { launchEnvironment, main };
