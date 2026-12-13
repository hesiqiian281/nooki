'use strict';
// 从 repo 打一个日用 DSH 的 app.asar，并与出货候选的 asar 逐成员比对。
// 只读候选（不写回），输出到 build\daily-asar-<时间戳>；目录已存在就拒绝。
// 用法：node scripts\build-daily-asar.cjs [--shipped <candidate 目录>] [--out <目录>]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const asar = require('@electron/asar');
const policy = require('./lib/payload-policy.cjs');

const repo = path.resolve(__dirname, '..');
const DEFAULT_SHIPPED = path.join(repo, '.runtime-cache', 'r47-dsh-daily-turns-plugin-status-20261120');
const sha = buffer => crypto.createHash('sha256').update(buffer).digest('hex');

function archiveMembers(file) {
  asar.uncache(file);
  const found = {};
  const visit = (files, prefix) => {
    for (const [name, entry] of Object.entries(files)) {
      const member = prefix + name;
      if (entry.files) { visit(entry.files, member + '/'); continue; }
      found[member] = sha(asar.extractFile(file, member.split('/').join(path.sep)));
    }
  };
  visit(asar.getRawHeader(file).header.files, '');
  return found;
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? path.resolve(argv[i + 1]) : null; };
  const shipped = arg('--shipped') || DEFAULT_SHIPPED;
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const out = arg('--out') || path.join(repo, 'build', 'daily-asar-' + stamp);
  const shippedStage = path.join(shipped, 'bundle', 'stage');
  const shippedAsar = path.join(shipped, 'bundle', 'win-unpacked', 'resources', 'app.asar');
  if (!fs.existsSync(shippedStage) || !fs.existsSync(shippedAsar)) throw Error('shipped_candidate_incomplete: ' + shipped);
  if (fs.existsSync(out)) throw Error('output_exists: ' + out);

  const stage = path.join(out, 'stage');
  const files = policy.repoPayload(repo);
  for (const rel of files) {
    const target = path.join(stage, rel.split('/').join(path.sep));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(repo, rel.split('/').join(path.sep)), target);
  }
  // package.json 是构建参数：用出货候选的候选身份，不用 repo 的开发身份
  fs.copyFileSync(path.join(shippedStage, 'package.json'), path.join(stage, 'package.json'));

  // 载荷内部完整性：指向 desktop/ 或 ui/ 却缺失的 require 必须判失败
  // （trial-model-quit.js 就是这么被"原型不进包"误删的，启动直接 Error 弹窗）
  const requires = policy.unresolvedRequires(stage);
  if (requires.missingInside.length) {
    for (const row of requires.missingInside) console.error('UNRESOLVED ' + row);
    throw Error('payload_require_unresolved: ' + requires.missingInside.length);
  }
  console.log('require graph: inside-payload unresolved=0  outside-payload(dev paths)=' + requires.outsidePayload.length);
  const packed = path.join(out, 'app.asar');
  await asar.createPackage(stage, packed);

  const ours = archiveMembers(packed);
  const ref = archiveMembers(shippedAsar);
  const identical = [], intentional = [], additions = [], legacy = [], unexpected = [];
  for (const [rel, hash] of Object.entries(ours)) {
    if (!(rel in ref)) { (policy.POLICY_ADDITIONS.has(rel) ? additions : unexpected).push('repo_only ' + rel); continue; }
    if (ref[rel] === hash) identical.push(rel);
    else (policy.INTENTIONAL.has(rel) ? intentional : unexpected).push('content_differs ' + rel);
  }
  for (const rel of Object.keys(ref)) {
    if (rel in ours) continue;
    (policy.SHIPPED_LEGACY.has(rel) || policy.excludedByPolicy(rel) ? legacy : unexpected).push('shipped_only ' + rel);
  }
  const summary = {
    out, repoPayloadFiles: files.length,
    asarMembers: Object.keys(ours).length, shippedAsarMembers: Object.keys(ref).length,
    identical: identical.length, intentional: intentional.sort(), policyAdditions: additions.sort(),
    shippedLegacy: legacy.sort(), unexpected: unexpected.sort(),
    asarSha256: sha(fs.readFileSync(packed)),
  };
  fs.writeFileSync(path.join(out, 'parity.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log('out=' + out);
  console.log('members=' + summary.asarMembers + '  shipped=' + summary.shippedAsarMembers +
    '  identical=' + summary.identical + '  intentional=' + summary.intentional.length +
    '  additions=' + summary.policyAdditions.length + '  legacy=' + summary.shippedLegacy.length);
  for (const row of summary.unexpected) console.log('  UNEXPECTED ' + row);
  if (summary.unexpected.length) { console.error('ASAR_BUILD_FAILED'); process.exit(1); }
  console.log('ASAR_BUILD_OK sha256=' + summary.asarSha256);
}

main().catch(error => { console.error(String((error && error.message) || error)); process.exit(2); });
