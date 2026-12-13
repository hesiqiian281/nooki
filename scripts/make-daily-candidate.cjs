'use strict';
// 从 repo 产出一个"可运行的新候选"：外壳沿用参考候选（硬链接，不动原件），
// app.asar 用 repo 的载荷重新打，bundle/manifest.json 与 launch-pins.json 按新内容重算。
//
// 这是"参数化 ROOT + 重封签"的落地：admission.cjs 不再写死候选目录，所以新路径可以启动。
// 注意：这是本地完整性封签，不是签名；它防篡改，不防有人重新封一份。
//
// 用法：node scripts\make-daily-candidate.cjs --from <参考候选> --out <新候选目录>
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const asar = require('@electron/asar');
const policy = require('./lib/payload-policy.cjs');

const repo = path.resolve(__dirname, '..');
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function linkTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name), target = path.join(to, entry.name);
    if (entry.isDirectory()) { linkTree(source, target); continue; }
    try { fs.linkSync(source, target); } catch { fs.copyFileSync(source, target); }
  }
}
function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name), target = path.join(to, entry.name);
    if (entry.isDirectory()) { copyTree(source, target); continue; }
    fs.copyFileSync(source, target);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? path.resolve(argv[i + 1]) : null; };
  const from = arg('--from');
  const out = arg('--out');
  if (!from || !out) throw Error('usage: --from <reference candidate> --out <new candidate>');
  if (!fs.existsSync(path.join(from, 'bundle', 'win-unpacked'))) throw Error('reference_incomplete: ' + from);
  if (fs.existsSync(out)) throw Error('output_exists: ' + out);

  // 1) 外壳与构建机件照抄（外壳用硬链接，不占空间）
  linkTree(path.join(from, 'bundle', 'win-unpacked'), path.join(out, 'bundle', 'win-unpacked'));
  copyTree(path.join(from, 'integration'), path.join(out, 'integration'));
  copyTree(path.join(from, 'support'), path.join(out, 'support'));

  // 2) 用 repo 载荷重打 app.asar（package.json 取参考候选的候选身份）
  const stage = path.join(out, 'bundle', 'stage');
  for (const rel of policy.repoPayload(repo)) {
    const target = path.join(stage, rel.split('/').join(path.sep));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(repo, rel.split('/').join(path.sep)), target);
  }
  fs.copyFileSync(path.join(from, 'bundle', 'stage', 'package.json'), path.join(stage, 'package.json'));
  const packedAsar = path.join(out, 'bundle', 'win-unpacked', 'resources', 'app.asar');
  fs.rmSync(packedAsar);
  await asar.createPackage(stage, packedAsar);

  // 3) 入口脚本：只把写死的候选根目录换成新路径（其余逐字保留）
  const startSource = fs.readFileSync(path.join(from, 'Start-R47-Daily.ps1'), 'utf8');
  const oldRoot = path.resolve(from);
  const newRoot = path.resolve(out);
  if (!startSource.includes(oldRoot)) throw Error('start_script_root_literal_not_found');
  fs.writeFileSync(path.join(out, 'Start-R47-Daily.ps1'), startSource.split(oldRoot).join(newRoot), 'utf8');

  // 4) 重算 bundle/manifest.json（75 项，含 resources/app.asar 与 exe）
  const winUnpacked = path.join(out, 'bundle', 'win-unpacked');
  const payload = {};
  for (const rel of policy.walk(winUnpacked, winUnpacked).sort()) {
    if (rel === 'resources/app.asar' || !rel.startsWith('resources/') || /^resources\/(LICENSE|THIRD-PARTY-NOTICES\.md)$/.test(rel)) {
      payload[rel] = sha(path.join(winUnpacked, rel.split('/').join(path.sep)));
    }
  }
  const manifestPath = path.join(out, 'bundle', 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(payload, null, 2) + '\n');

  // 5) 重算 launch-pins.json：source 的键沿用参考候选，值按新文件重算
  const referencePins = JSON.parse(fs.readFileSync(path.join(from, 'launch-pins.json'), 'utf8'));
  const source = {};
  for (const rel of Object.keys(referencePins.source)) {
    const file = path.join(out, rel.split('/').join(path.sep));
    if (!fs.existsSync(file)) throw Error('pinned_source_missing: ' + rel);
    source[rel] = sha(file);
  }
  const pins = { schema: 1, source, bundleManifestSha256: sha(manifestPath) };
  fs.writeFileSync(path.join(out, 'launch-pins.json'), JSON.stringify(pins, null, 2) + '\n');

  console.log('candidate=' + out);
  console.log('payloadMembers=' + Object.keys(payload).length + '  pinnedSource=' + Object.keys(source).length);
  console.log('asarSha256=' + sha(packedAsar) + '  bundleManifestSha256=' + pins.bundleManifestSha256);
  console.log('MAKE_CANDIDATE_OK');
}

main().catch(error => { console.error(String((error && error.message) || error)); process.exit(2); });
