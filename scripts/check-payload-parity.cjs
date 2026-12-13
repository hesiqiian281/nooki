'use strict';
// 日用 DSH 载荷白名单比对：repo 按策略过滤后的 payload 与出货 asar 的解包结果逐文件比对。
// 只有"白名单之外"的漂移才算失败——这是"可复现"的可执行定义。
// 用法：node scripts\check-payload-parity.cjs [--shipped <stage 目录>] [--json]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const policy = require('./lib/payload-policy.cjs');

const repo = path.resolve(__dirname, '..');
const DEFAULT_SHIPPED = path.join(repo, '.runtime-cache', 'r47-dsh-daily-turns-plugin-status-20261120', 'bundle', 'stage');
const sha = buffer => crypto.createHash('sha256').update(buffer).digest('hex');

function main() {
  const argv = process.argv.slice(2);
  const shippedIndex = argv.indexOf('--shipped');
  const shipped = shippedIndex >= 0 ? path.resolve(argv[shippedIndex + 1]) : DEFAULT_SHIPPED;
  if (!fs.existsSync(shipped)) throw Error('shipped_stage_missing: ' + shipped);

  const repoFiles = policy.repoPayload(repo);
  const shippedFiles = policy.walk(shipped, shipped).sort();
  const repoSet = new Set(repoFiles), shippedSet = new Set(shippedFiles);
  const identical = [], intentional = [], additions = [], legacy = [], unexpected = [];

  for (const rel of repoFiles) {
    if (!shippedSet.has(rel)) {
      (policy.POLICY_ADDITIONS.has(rel) ? additions : unexpected).push('repo_only ' + rel);
      continue;
    }
    const same = sha(fs.readFileSync(path.join(repo, rel))) === sha(fs.readFileSync(path.join(shipped, rel)));
    if (same) identical.push(rel);
    else (policy.INTENTIONAL.has(rel) ? intentional : unexpected).push('content_differs ' + rel);
  }
  for (const rel of shippedFiles) {
    if (repoSet.has(rel)) continue;
    (policy.SHIPPED_LEGACY.has(rel) || policy.excludedByPolicy(rel) ? legacy : unexpected).push('shipped_only ' + rel);
  }
  // 声明为"有意偏差"却已一致 → 白名单过期，同样要红
  const stale = [...policy.INTENTIONAL].filter(rel => !intentional.includes('content_differs ' + rel));

  const report = {
    repoPayloadFiles: repoFiles.length, shippedPayloadFiles: shippedFiles.length,
    identical: identical.length, intentional: intentional.sort(), policyAdditions: additions.sort(),
    shippedLegacy: legacy.sort(), staleWhitelist: stale, unexpected: unexpected.sort(),
    ok: unexpected.length === 0 && stale.length === 0,
  };
  if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    console.log('repo payload=' + report.repoPayloadFiles + '  shipped payload=' + report.shippedPayloadFiles);
    console.log('identical=' + report.identical + '  intentional=' + report.intentional.length +
      '  additions=' + report.policyAdditions.length + '  shippedLegacy=' + report.shippedLegacy.length);
    if (report.intentional.length) console.log('  intentional: ' + report.intentional.join(', '));
    if (report.policyAdditions.length) console.log('  additions: ' + report.policyAdditions.join(', '));
    if (report.shippedLegacy.length) console.log('  shippedLegacy: ' + report.shippedLegacy.join(', '));
    for (const row of report.unexpected) console.log('  UNEXPECTED ' + row);
    for (const rel of report.staleWhitelist) console.log('  STALE_WHITELIST ' + rel);
  }
  if (!report.ok) { console.error('PAYLOAD_PARITY_FAILED'); process.exit(1); }
  console.log('PAYLOAD_PARITY_OK');
}

main();
