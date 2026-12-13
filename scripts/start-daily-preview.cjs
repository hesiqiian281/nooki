'use strict';
const fs = require('node:fs'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process');
const { PROFILE, PORT } = require('../desktop/daily-preview');
const ROOT = path.resolve(__dirname, '..'), ELECTRON = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
function launchEnvironment(source) {
  // Keep Windows runtime essentials; do not propagate API, QQ, Python, proxy or injection settings.
  const allowed = new Set(['systemroot', 'windir', 'path', 'comspec', 'pathext', 'temp', 'tmp', 'userprofile', 'homedrive', 'homepath',
    'appdata', 'localappdata', 'programfiles', 'programfiles(x86)', 'programw6432', 'number_of_processors', 'processor_architecture', 'os']);
  const env = {};
  for (const key of Object.keys(source)) if (allowed.has(key.toLowerCase()) && typeof source[key] === 'string') env[key] = source[key];
  return { ...env, WHALE_DAILY_PREVIEW: '1', WHALE_ENGINE_PORT: String(PORT) };
}
function portAvailable() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => { reject(Error('daily_port_unavailable')); });
    server.listen({ host: '127.0.0.1', port: PORT, exclusive: true }, () => server.close(error => error ? reject(Error('daily_port_check_failed')) : resolve()));
  });
}
async function main(args = process.argv.slice(2)) {
  if (args.length > 1 || args.length === 1 && args[0] !== '--check') throw Error('daily_arguments_invalid');
  for (const file of [ELECTRON, path.join(ROOT, 'engine/.venv/Scripts/python.exe'), path.join(ROOT, 'desktop/source-launch.js'), path.join(ROOT, 'ui/pet.js')]) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw Error('daily_runtime_missing');
  }
  await portAvailable();
  console.log('日常候选前检通过。');
  console.log(`独立数据：${PROFILE}\n本机服务：http://127.0.0.1:${PORT}`);
  console.log('不会导入旧版资料或密钥。首次使用请在候选自己的控制台配置模型；QQ默认不启用。');
  if (args[0] === '--check') { console.log('仅检查，未启动工作台、后端或QQ，也未创建数据目录。'); return 0; }
  console.log('正在启动日常候选；从候选的托盘退出后，此命令才会结束。');
  const child = spawn(ELECTRON, [ROOT, '--dev', '--daily-preview'], { cwd: ROOT, env: launchEnvironment(process.env), shell: false, stdio: 'inherit' });
  return await new Promise(resolve => {
    child.once('error', () => resolve(2));
    child.once('close', code => resolve(Number.isSafeInteger(code) ? code : 2));
  });
}
function userError(code) {
  return ({ daily_port_unavailable: `候选端口 ${PORT} 不可用；没有连接、关闭或改动占用它的程序。请先检查是否已打开日常候选。`,
    daily_port_check_failed: '无法完成端口前检，没有启动工作台。',
    daily_runtime_missing: '本项目缺少已安装的Electron、Python或桌宠资源；未启动，也不会自动下载。',
    daily_arguments_invalid: '启动参数无效；可不带参数启动，或使用 --check 只做前检。' })[code] || '日常候选启动失败；未切换到旧版。请保留此窗口中的退出信息。';
}
if (require.main === module) main().then(code => { process.exitCode = code; }, error => { console.error(userError(error.message)); process.exitCode = 2; });
module.exports = { main, launchEnvironment, portAvailable, userError };
