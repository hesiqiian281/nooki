'use strict';
const fs = require('node:fs'), path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const build = require('../build/daily-candidate.cjs');
const { IDENTITY } = require('../desktop/daily-release');
function inspect(root = ROOT, io = fs) {
  const files = [IDENTITY.main, 'desktop/daily-release.js', 'engine/bot.py', 'runtime/python.exe', 'ui/pet.js',
    'node_modules/electron-builder/out/cli/cli.js', 'node_modules/electron/dist/electron.exe'];
  const missing = files.filter(file => !io.existsSync(path.join(root, file)) || !io.statSync(path.join(root, file)).isFile());
  const output = path.resolve(root, build.directories.output);
  const outputExists = io.existsSync(output);
  return { channel: IDENTITY.channel, appId: build.appId, productName: build.productName,
    entry: build.extraMetadata.main, profileName: IDENTITY.profileName, port: IDENTITY.port,
    output, outputExists, missing, fixedFilesReady: missing.length === 0,
    packagingApproved: false, buildPerformed: false, realPackagedAcceptance: false,
    blockers: [...missing.map(file => 'missing:' + file), ...(outputExists ? ['output_already_exists'] : [])],
    note: '只核对接线和固定文件；不构建、不下载、不检查真实用户资料。完整依赖、签名和安装隔离仍待验收。' };
}
function main(args = process.argv.slice(2)) {
  if (args.length > 1 || args.length === 1 && args[0] !== '--check') throw Error('daily_release_check_arguments_invalid');
  const result = inspect();
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return result.blockers.length ? 2 : 0;
}
if (require.main === module) {
  try { process.exitCode = main(); }
  catch { process.stderr.write('日常发行前检失败；没有构建或启动应用。\n'); process.exitCode = 2; }
}
module.exports = { inspect, main };
