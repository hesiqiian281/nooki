'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = '1';
      }
    }
  }
  return args;
}

function findInstallerExe(searchDir) {
  if (!fs.existsSync(searchDir)) return '';
  const entries = fs.readdirSync(searchDir, { withFileTypes: true });
  const exes = entries
    .filter((d) => d.isFile() && /\.exe$/i.test(d.name) && !/unins/i.test(d.name))
    .map((d) => ({ name: d.name, full: path.join(searchDir, d.name), stat: fs.statSync(path.join(searchDir, d.name)) }))
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  return exes[0]?.full || '';
}

function hashFileSync(filePath) {
  const buf = fs.readFileSync(filePath);
  const sha512 = crypto.createHash('sha512').update(buf).digest('base64');
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { sha512, sha256, size: buf.length };
}

function buildUpdateManifest({ version, repo, installerPath, notes = '', publishedAt = new Date().toISOString() }) {
  const fileName = path.basename(installerPath);
  const { sha512, sha256, size } = hashFileSync(installerPath);
  const cleanVersion = String(version || '').trim().replace(/^v/i, '');
  const cleanRepo = String(repo || 'hesiqiian281/nooki').trim();
  const tag = `v${cleanVersion}`;
  const encodedFile = encodeURIComponent(fileName);
  const downloadUrl = `https://github.com/${cleanRepo}/releases/download/${tag}/${encodedFile}`;
  const releaseUrl = `https://github.com/${cleanRepo}/releases/tag/${tag}`;

  return {
    schemaVersion: 1,
    productName: '栖隅 · Nooki',
    version: cleanVersion,
    tag,
    publishedAt,
    notes: String(notes || '').trim(),
    releaseUrl,
    platforms: {
      'win32-x64': {
        fileName,
        url: downloadUrl,
        size,
        sha512,
        sha256,
      },
    },
  };
}

function main() {
  const rootDir = path.resolve(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const args = parseArgs(process.argv.slice(2));

  const dir = path.resolve(rootDir, args.dir || 'release-installer-preview');
  const installerPath = args.installer ? path.resolve(rootDir, args.installer) : findInstallerExe(dir);
  if (!installerPath || !fs.existsSync(installerPath)) {
    process.stderr.write(`[release:manifest] 未找到 NSIS 安装包 (.exe)，请先运行 npm run dist:win 或通过 --installer 指定路径（查找目录：${dir}）\n`);
    process.exit(1);
  }

  const version = args.version || pkg.version;
  const repo = args.repo || pkg.nookiUpdater?.repo || 'hesiqiian281/nooki';
  let notes = args.notes || '';
  if (!notes && args['notes-file'] && fs.existsSync(args['notes-file'])) {
    notes = fs.readFileSync(args['notes-file'], 'utf8');
  }
  if (!notes) {
    notes = `栖隅 · Nooki v${version} 正式发布。安装过程将自动保留本地聊天记忆、小镇存档与自定义头像。`;
  }

  const manifest = buildUpdateManifest({ version, repo, installerPath, notes });
  const outDir = path.dirname(installerPath);
  const manifestOut = path.resolve(outDir, args.out || 'latest.json');
  const sumsOut = path.join(outDir, 'SHA256SUMS.txt');

  fs.writeFileSync(manifestOut, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const winInfo = manifest.platforms['win32-x64'];
  fs.writeFileSync(sumsOut, `${winInfo.sha256}  ${winInfo.fileName}\n`, 'utf8');

  process.stdout.write(`MANIFEST_OK version=${manifest.version} file=${winInfo.fileName} size=${winInfo.size} out=${manifestOut}\n`);
}

if (require.main === module) {
  main();
}

module.exports = {
  buildUpdateManifest,
  findInstallerExe,
  hashFileSync,
};
