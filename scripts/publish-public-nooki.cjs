'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PUBLIC_REPO_URL = 'https://github.com/hesiqiian281/nooki.git';
const PUBLIC_REPO_SLUG = 'hesiqiian281/nooki';

const EXCLUDED_PREFIXES = [
  'ui/assets/live2d/',
  'ui/live2d/',
  'ui/licenses/live2d/',
  'desktop/vendor/cubism/',
  'docs/',
  'backups/',
  'scripts/legacy-launchers/',
  'scripts/memory-m0/',
  'release-installer-',
  'build/',
  'task/',
];

const EXCLUDED_EXACT = new Set([
  'desktop/live2d-assets.test.js',
  'desktop/live2d-entry.ts',
  'desktop/vite.config.mjs',
  'HANDOFF.md',
  'TODO.md',
  'AGENTS.md',
  'CHANGELOG.md',
  'SETUP_GUIDE.md',
  'r24-dsh-offline-probe.cjs',
  'rc2-running.txt',
]);

const FORBIDDEN_PUBLIC_PATTERNS = [
  /(^|\/)live2d(\/|$)/i,
  /cubism/i,
  /c_0120/i,
  /(^|\/)\.env$/i,
  /\.db$/i,
  /\.sqlite/i,
  /\.pfx$/i,
  /\.p12$/i,
];

const MIT_LICENSE_TEXT = `MIT License

Copyright (c) 2026 hesiqiian281 (栖隅 · Nooki)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---
Note on Third-Party Components:
Bundled third-party runtimes and libraries (Electron, Chromium, CPython, and
Python packages) remain governed by their respective licenses listed in
THIRD-PARTY-NOTICES.md. Proprietary third-party Live2D SDK and models are
intentionally excluded from this open-source repository.
`;

const PUBLIC_README_TEXT = `# 栖隅 · Nooki

> 一座挂在电脑桌边、与现实天气和昼夜同频呼吸的桌面 AI 陪伴与微缩像素小镇。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## 核心特性

- **双界同频 · 隔屏陪伴**：本地运行的 Electron 桌面应用 + Python FastAPI + SQLite 事件溯源引擎（100% Append-Only 事件流），与你所在的真实城市天气、昼夜光影同频共振。
- **7 场景 2.5D 分层像素小镇**：
  - **栖隅温馨公寓**（48×32，阳光花房飘窗 8 态实时天气换景 + 番茄专注温室 + 跨屏传讯角 + 沙发可入座）
  - **溪畔慢街**（48×36，V6 动态水体瀑布/溪流/南湾海浪、鹈鹕喷泉、水鸟广场、漂流瓶沙滩）
  - **河西灯塔半岛**（36×27，星见灯塔、观星木露台、海角垂钓栈桥与两档涉水）
  - **山谷自由领地**（64×44，19 件高清蓝图 4 向旋转、自动铺路围栏荷花池与 Mod 统一纳管）
  - **Qwen 大小姐奶茶甜品店**（24×16，2 步零肝度手摇奶茶特调与反差吐槽）
  - **Claude 溪畔图书馆**（24×16，三大拟真胡桃木书架直连长期记忆、日记与《邻里羁绊与来往录》）
  - **Grok 黑胶电台屋**（24×16，Windows 原生本机音频中控台、4 张可解锁白噪音黑胶与 4 乐器摇滚舞台）
- **1+3 首发 AI 邻里、自发双人小剧场与 0-Token 跨屏联动**：鲸鱼娘（DeepSeek）与 Claude / Qwen / Grok 拥有 Soft Utility 兴趣区自主漫游、路过打招呼、自发双人偶遇闲聊（支持中途插话续演）、独立 1v1 迷你聊天窗，以及 0-Token 跨屏桌面状态响应（音乐联动、深夜亮灯、Agent 完工庆祝与离线足迹）。
- **三层长期记忆（L1/L2/L3）与双左栏解耦控制台**：核心画像 / 活跃事项 / 共同里程碑三层记忆与跨天自然关心钩子；桌面「角色与模型」与「QQ 与 NapCat」双左栏控制台彻底解耦、同风格水滴动效对齐。
- **可视化 Mod 创意工坊 & 只读 MCP / RSS 地标插座**：支持三页签 Mod 创作与纯内存试跑预览，以及图书馆 / 黑胶亭 / 时空邮局的只读实源绑定。
- **内置开源自动更新系统**：基于 GitHub Releases + \`latest.json\` 的 **SHA-512 校验自动更新**，支持设置国内 HTTPS 镜像加速前缀，覆盖升级 100% 保留本地记忆、存档与自定义头像。

## 快速开始（源码运行）

需要 **Node.js >= 22.12** 与 **Python 3.12+**（或直接使用内置便携 \`runtime/\`）：

\`\`\`bash
git clone https://github.com/${PUBLIC_REPO_SLUG}.git
cd nooki
npm install
npm start
\`\`\`

> 模型 API 密钥可在启动后通过应用内「角色与模型」控制台配置，或参考 \`engine/.env.example\`（切勿提交含真实密钥的 \`.env\`）。

## 打包与自动发版

\`\`\`bash
# 构建 Windows NSIS 安装包
npm run dist:win

# 生成带 SHA-512 / SHA-256 校验码的 latest.json 与 SHA256SUMS.txt
npm run release:manifest
\`\`\`

推送 \`v*\` 标签（如 \`git tag v0.3.0 && git push origin v0.3.0\`）将自动触发 \`.github/workflows/release.yml\` 完成 Windows 安装包构建并发布 GitHub Release，客户端「设置 → 软件更新」即可一键检测升级。

## 关于桌宠与第三方资源声明

- 为确保本仓库严格遵守 **MIT 开源协议** 且无第三方版权风险，本开源仓库**已刻意移除所有第三方闭源 Live2D Cubism SDK 与外购 Live2D 模型素材**。桌宠窗口在开源版中将自动进入轻量待机降级模式，后续计划推出完全原创的开源桌宠形象。
- 内置第三方运行环境与 Python 依赖许可详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 开源协议

本项目自有源码采用 [MIT License](LICENSE) 开源。
`;

function parseArgs(argv) {
  const opts = { push: false, stageOnlyDir: '', repoUrl: PUBLIC_REPO_URL, message: '', tag: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--push') opts.push = true;
    else if (a === '--stage-only' && argv[i + 1]) { opts.stageOnlyDir = argv[i + 1]; i += 1; }
    else if (a === '--repo' && argv[i + 1]) { opts.repoUrl = argv[i + 1]; i += 1; }
    else if (a === '--message' && argv[i + 1]) { opts.message = argv[i + 1]; i += 1; }
    else if (a === '--tag' && argv[i + 1]) { opts.tag = argv[i + 1]; i += 1; }
  }
  return opts;
}

function shouldExclude(relPosix) {
  if (EXCLUDED_EXACT.has(relPosix)) return true;
  if (/^[^/]+\.(?:png|cmd|bat)$/i.test(relPosix)) return true; // skip draft root PNGs & local batch launchers
  for (const prefix of EXCLUDED_PREFIXES) {
    if (relPosix.startsWith(prefix)) return true;
  }
  return false;
}

function git(cwd, args, opts = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: opts.stdio || 'pipe' });
}

function listCandidateFiles(rootDir) {
  const out = git(rootDir, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  return out
    .split('\0')
    .filter(Boolean)
    .map((p) => p.replace(/\\/g, '/'))
    .filter((rel) => !shouldExclude(rel));
}

function auditStagedPaths(files) {
  const violations = [];
  for (const rel of files) {
    for (const pat of FORBIDDEN_PUBLIC_PATTERNS) {
      if (pat.test(rel)) {
        violations.push(`${rel} (matched ${pat})`);
        break;
      }
    }
  }
  if (violations.length) {
    throw new Error(`Public export safety audit failed:\n  - ${violations.join('\n  - ')}`);
  }
}

function transformPublicPackageJson(rawText) {
  const pkg = JSON.parse(rawText);
  pkg.name = 'nooki';
  pkg.private = false;
  pkg.license = 'MIT';
  pkg.homepage = `https://github.com/${PUBLIC_REPO_SLUG}`;
  pkg.repository = {
    type: 'git',
    url: PUBLIC_REPO_URL,
  };
  pkg.nookiUpdater = {
    repo: PUBLIC_REPO_SLUG,
    channel: 'stable',
  };
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

function transformPublicPackageLock(rawText) {
  try {
    const lock = JSON.parse(rawText);
    lock.name = 'nooki';
    if (lock.packages && lock.packages['']) {
      lock.packages[''].name = 'nooki';
      lock.packages[''].license = 'MIT';
    }
    return `${JSON.stringify(lock, null, 2)}\n`;
  } catch {
    return rawText;
  }
}

function transformThirdPartyNotices(rawText) {
  return rawText
    .replace('# 第三方许可通知（鲸鱼娘工作台）', '# 第三方许可通知（栖隅 · Nooki）')
    .replace(
      /- \*\*本产品自身保留所有权利\*\*[^\r\n]+/,
      '- **本产品自有源代码采用 MIT 协议开源**（见仓库根目录 `LICENSE`）。这份文件仅列出随发行包附带的第三方组件及其各自许可证。',
    );
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rootDir = path.resolve(__dirname, '..');
  const files = listCandidateFiles(rootDir);
  auditStagedPaths(files);

  const keepStage = Boolean(opts.stageOnlyDir);
  const stageDir = keepStage
    ? path.resolve(opts.stageOnlyDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'nooki-public-export-'));
  const existingGit = keepStage && fs.existsSync(path.join(stageDir, '.git'));
  if (keepStage) {
    fs.mkdirSync(stageDir, { recursive: true });
    for (const entry of fs.readdirSync(stageDir)) {
      if (entry === '.git') continue;
      fs.rmSync(path.join(stageDir, entry), { recursive: true, force: true });
    }
  }
  try {
    for (const rel of files) {
      const src = path.join(rootDir, rel);
      if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
      const dest = path.join(stageDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (rel === 'package.json') {
        fs.writeFileSync(dest, transformPublicPackageJson(fs.readFileSync(src, 'utf8')), 'utf8');
      } else if (rel === 'package-lock.json') {
        fs.writeFileSync(dest, transformPublicPackageLock(fs.readFileSync(src, 'utf8')), 'utf8');
      } else if (rel === 'THIRD-PARTY-NOTICES.md') {
        fs.writeFileSync(dest, transformThirdPartyNotices(fs.readFileSync(src, 'utf8')), 'utf8');
      } else {
        fs.copyFileSync(src, dest);
      }
    }

    fs.writeFileSync(path.join(stageDir, 'LICENSE'), MIT_LICENSE_TEXT, 'utf8');
    fs.writeFileSync(path.join(stageDir, 'README.md'), PUBLIC_README_TEXT, 'utf8');

    // Final verification: zero Live2D/Cubism files inside staged directory
    const stagedWalk = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else stagedWalk.push(path.relative(stageDir, full).replace(/\\/g, '/'));
      }
    };
    walk(stageDir);
    auditStagedPaths(stagedWalk);

    const pkg = JSON.parse(fs.readFileSync(path.join(stageDir, 'package.json'), 'utf8'));
    const commitMsg = opts.message || `feat: initial open-source release of 栖隅 · Nooki v${pkg.version} (MIT, Live2D excluded)`;

    process.stdout.write(`PUBLIC_STAGE_OK files=${stagedWalk.length} version=${pkg.version} dir=${stageDir}\n`);

    if (!opts.push && !keepStage) {
      process.stdout.write('Dry-run complete (pass --push or --stage-only <dir>).\n');
      return;
    }

    if (!existingGit) {
      git(stageDir, ['init', '-b', 'main']);
      git(stageDir, ['remote', 'add', 'origin', opts.repoUrl]);
    }
    // Inherit git user.name / user.email from main repo if configured
    for (const key of ['user.name', 'user.email']) {
      try {
        const val = git(rootDir, ['config', '--get', key]).trim();
        if (val) git(stageDir, ['config', key, val]);
      } catch { /* ignore */ }
    }

    if (keepStage) {
      git(stageDir, ['add', '-A']);
      const st = git(stageDir, ['status', '--porcelain']).trim();
      if (st) git(stageDir, ['commit', '-q', '-m', commitMsg]);
      if (opts.tag) {
        git(stageDir, ['tag', '-f', opts.tag]);
      }
      process.stdout.write(`PUBLIC_COMMIT_READY dir=${stageDir} repo=${opts.repoUrl} tag=${opts.tag || ''}\n`);
      return;
    }

    // If remote already has main, adopt its history as parent so pushes stay fast-forward!
    let hasRemoteMain = false;
    try {
      git(stageDir, ['fetch', '--depth=1', 'origin', 'main']);
      hasRemoteMain = true;
    } catch {
      hasRemoteMain = false;
    }
    if (hasRemoteMain) {
      git(stageDir, ['reset', '--soft', 'origin/main']);
    }

    git(stageDir, ['add', '-A']);
    const status = git(stageDir, ['status', '--porcelain']).trim();
    if (!status) {
      process.stdout.write('PUBLIC_UP_TO_DATE (no changes to push)\n');
      return;
    }
    git(stageDir, ['commit', '-m', commitMsg]);
    git(stageDir, ['push', '-u', 'origin', 'main'], { stdio: 'inherit' });
    if (opts.tag) {
      git(stageDir, ['tag', opts.tag]);
      git(stageDir, ['push', 'origin', opts.tag], { stdio: 'inherit' });
    }
    process.stdout.write(`PUBLIC_PUSH_OK repo=${opts.repoUrl} files=${stagedWalk.length}\n`);
  } finally {
    if (!keepStage) {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }
}

main();
