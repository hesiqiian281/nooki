'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');
const cubismFrameworkDir = path.join(rootDir, 'desktop', 'vendor', 'cubism', 'Framework', 'src');
const viteConfig = path.join(rootDir, 'desktop', 'vite.config.mjs');

if (!fs.existsSync(cubismFrameworkDir) || !fs.existsSync(viteConfig)) {
  process.stdout.write('[build:pet] 未检测到第三方 Live2D Cubism SDK（开源版默认已屏蔽），跳过桌宠 Live2D 编译。\n');
  process.exit(0);
}

const viteBin = path.join(rootDir, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');
const result = fs.existsSync(viteBin)
  ? spawnSync(viteBin, ['build', '--config', 'desktop/vite.config.mjs'], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
  : spawnSync('npx', ['vite', 'build', '--config', 'desktop/vite.config.mjs'], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });

process.exit(typeof result.status === 'number' ? result.status : 1);
