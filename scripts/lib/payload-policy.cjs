'use strict';
// 日用 DSH 载荷策略：唯一口径。check-payload-parity 与 build-daily-asar 都从这里取，
// 避免"两份白名单各写一遍"（第一次实现就因此漏判了两个文件）。
const fs = require('node:fs');
const path = require('node:path');

// 打包排除（与 package.json build.files 的排除项一致）
const BUILD_EXCLUDE_EXACT = new Set(['desktop/windows-input-fixture.js', 'desktop/live2d-entry.ts', 'desktop/vite.config.mjs']);
const BUILD_EXCLUDE_PREFIX = ['desktop/vendor/'];
const BUILD_EXCLUDE_RE = /^desktop\/(?:.+\/)?[^/]+\.test\.js$/;

// 策略：独立试验原型不进产品包（各自入口，main.js 不引用）
const POLICY_EXCLUDE_PREFIX = [
  'desktop/work-trial/', 'ui/work-trial.',
  'desktop/b-work-trial/', 'ui/b-work-trial.',
  'desktop/n1-trial/', 'ui/n1-trial.',
];
// 注意：不能写成 trial-*.js 一刀切——desktop/trial-model-quit.js 是被 desktop/ipc-chat.js
// require 的真实模块，出货包里就有它。这里显式列出"不进包"的那几个原型文件。
const POLICY_EXCLUDE_FILES = new Set([
  'desktop/trial-chat-session.js',
  'desktop/trial-ipc-policy.js',
  'desktop/trial-readonly-chat.js',
  'desktop/trial-theme.js',
]);
const POLICY_EXCLUDE_RE = /^desktop\/(?:full-trial-[^/]+\.js|full-workbench-trial-[^/]+\.(?:cjs|js))$/;

// 有意保留的偏差：为让主线可启动而做的分层修复（docs/接管_2026-11-20_源码收敛与测试定性.md 第 4 节）
const INTENTIONAL = new Set([
  'desktop/main.js',
  'desktop/app-windows.js',
  'desktop/ipc-chat.js',
  'desktop/ipc-pet.js',
  'desktop/preload.js',
  'desktop/main-function-map.json',
  'desktop/project-read-workbench.js',
  // 2026-11-21：ROOT 由写死改为从 resourcesPath 推导，让重建的候选能在任意目录启动
  'desktop/daily-dsh/admission.cjs',
  'ui/index.html',
  'ui/app.js',
  'ui/daily-dsh.css',
  'ui/daily-layout.css',
  'ui/pet.css',
  'ui/pet.js',
  'ui/live2d/runtime/pet-live2d.bundle.js',
  'package.json',
]);

// 策略带来的新增 / 出货包里的历史遗留
const POLICY_ADDITIONS = new Set([
  'desktop/companion-presence.js',
  'desktop/daily-dsh/host-plugins.cjs',
  'desktop/dsh-agent/acp-client.js',
  'desktop/dsh-agent/ipc.js',
  'desktop/dsh-agent/manager.js',
  'desktop/dsh-agent/profile.js',
  'ui/agent-drawer.css',
  'ui/agent-drawer.js',
  'ui/assets/r27-sticker-preview-manifest.json',
]);
// 根目录文件不在 desktop/ui 过滤范围内，只能显式登记
const SHIPPED_LEGACY = new Set(['r24-dsh-offline-probe.cjs']);

function excludedByPolicy(rel) {
  if (BUILD_EXCLUDE_EXACT.has(rel)) return true;
  if (BUILD_EXCLUDE_PREFIX.some(prefix => rel.startsWith(prefix))) return true;
  if (POLICY_EXCLUDE_PREFIX.some(prefix => rel.startsWith(prefix))) return true;
  if (POLICY_EXCLUDE_FILES.has(rel)) return true;
  if (POLICY_EXCLUDE_RE.test(rel)) return true;
  if (BUILD_EXCLUDE_RE.test(rel)) return true;
  return false;
}

function walk(dir, base, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (entry.isDirectory()) walk(full, base, out);
    else out.push(rel);
  }
  return out;
}

function repoPayload(repo) {
  return [
    ...walk(path.join(repo, 'desktop'), repo),
    ...walk(path.join(repo, 'ui'), repo),
    'package.json',
  ].filter(rel => !excludedByPolicy(rel)).sort();
}

// 载荷内部完整性：payload 里的相对 require 若指向 desktop/ 或 ui/ 内却不存在，就是真缺陷
// （2026-11-21 的 trial-model-quit.js 就是这样被"原型不进包"策略误删的，启动即 Error 弹窗）。
// 指向 ../scripts/ 或 ../engine/ 的是开发期路径，打包后本来就不存在，单独计数不判失败。
function unresolvedRequires(dir) {
  const files = new Set(walk(dir, dir));
  const missingInside = [], outsidePayload = [];
  for (const rel of files) {
    if (!/\.(js|cjs|mjs)$/.test(rel)) continue;
    const text = require('node:fs').readFileSync(require('node:path').join(dir, rel.split('/').join(require('node:path').sep)), 'utf8');
    for (const match of text.matchAll(/require\('(\.[^']+)'\)/g)) {
      const target = require('node:path').posix.normalize(require('node:path').posix.join(require('node:path').posix.dirname(rel), match[1]));
      const candidates = [target, target + '.js', target + '.cjs', target + '.json', target + '/index.js'];
      if (candidates.some(c => files.has(c))) continue;
      if (/^(desktop|ui)\//.test(target)) missingInside.push(rel + ' -> ' + match[1]);
      else outsidePayload.push(rel + ' -> ' + match[1]);
    }
  }
  return { missingInside, outsidePayload };
}

module.exports = Object.freeze({
  INTENTIONAL, POLICY_ADDITIONS, SHIPPED_LEGACY,
  excludedByPolicy, repoPayload, walk, unresolvedRequires,
});
