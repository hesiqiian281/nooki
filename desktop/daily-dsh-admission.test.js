'use strict';
// admission 的候选根目录推导：形状不对必须拒绝，形状正确必须接受任意目录。
// 这条测试是为了钉住"ROOT 不再写死"——写死时复制出来的外壳永远过不了准入，
// 从 repo 重建的载荷也就无法验证能不能启动。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rootFromResourcesPath } = require('./daily-dsh/admission.cjs');

function layout() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-root-'));
  const resources = path.join(root, 'bundle', 'win-unpacked', 'resources');
  fs.mkdirSync(resources, { recursive: true });
  return { root, resources };
}

test('accepts any well-shaped candidate root instead of one hard-coded path', () => {
  const { root, resources } = layout();
  try {
    assert.equal(rootFromResourcesPath(resources), root);
    // 大小写不同也要接受（Windows 上 path.resolve 不做大小写规整）
    assert.equal(rootFromResourcesPath(resources.toUpperCase()), root.toUpperCase());
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('rejects a resourcesPath that does not sit under <root>/bundle/win-unpacked', () => {
  const { root, resources } = layout();
  try {
    assert.throws(() => rootFromResourcesPath(path.join(root, 'bundle', 'resources')), /daily_root_shape_invalid/);
    assert.throws(() => rootFromResourcesPath(path.join(root, 'win-unpacked', 'resources')), /daily_root_shape_invalid/);
    assert.throws(() => rootFromResourcesPath('relative/resources'), /daily_root_shape_invalid/);
    assert.throws(() => rootFromResourcesPath(resources + '-missing'), /daily_root_shape_invalid|ENOENT/);
    assert.throws(() => rootFromResourcesPath(null), /daily_root_shape_invalid/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('rejects a shape whose parent chain is not plain directories', () => {
  const { root, resources } = layout();
  const victim = path.join(root, 'bundle', 'win-unpacked');
  const moved = path.join(root, 'unpacked-real');
  try {
    // 目录本身仍然存在，但链条被拆开 → 形状就不再成立
    fs.renameSync(victim, moved);
    fs.mkdirSync(victim);
    assert.throws(() => rootFromResourcesPath(resources), /daily_root_shape_invalid|ENOENT/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('index.html does not hardcode data-daily-dsh-candidate and app.js branches cleanly between mainline and daily-dsh', () => {
  const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  const htmlOpenTag = html.match(/<html\b[^>]*>/i)?.[0] || '';
  assert.equal(htmlOpenTag.includes('data-daily-dsh-candidate'), false,
    'ui/index.html must not hardcode data-daily-dsh-candidate or mainline UI stays locked in DSH shell');
  const appSource = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
  assert.match(appSource, /if \(window\.whaleDailyDsh \|\| document\.documentElement\.hasAttribute\('data-daily-dsh-candidate'\)\)/);
  assert.match(appSource, /document\.documentElement\.setAttribute\('data-daily-dsh-candidate', ''\)/);
});
