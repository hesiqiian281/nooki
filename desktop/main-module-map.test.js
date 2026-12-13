'use strict';
// 批次 4 的迁移闸门：main.js 的顶层函数清单必须与地图一致，搬出去的函数不能偷偷搬回来。
// 生成/更新地图：node scripts/map-main-functions.cjs
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const MAIN = path.join(__dirname, 'main.js');
const MAP = path.join(__dirname, 'main-function-map.json');

function readMap() {
  return JSON.parse(fs.readFileSync(MAP, 'utf8'));
}

test('地图与 main.js 一致（过期就红，提示重新生成）', () => {
  const output = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'map-main-functions.cjs'), '--check'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.match(output, /main-function-map 是最新的/);
});

test('地图里的行数/函数数/最大函数与 main.js 实测一致', () => {
  const map = readMap();
  const lines = fs.readFileSync(MAIN, 'utf8').split(/\r?\n/);
  const lineCount = lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
  assert.equal(map.mainLineCount, lineCount, '行数对不上：重新生成地图');
  const declared = lines.filter(line => /^(?:async )?function [A-Za-z_$][A-Za-z0-9_$]*[(]/.test(line)).length;
  assert.equal(map.functionCount, declared);
  assert.equal(map.functions.length, declared);
  const biggest = map.functions.slice().sort((a, b) => b.loc - a.loc)[0];
  assert.deepEqual({ name: map.biggestFunction.name, loc: map.biggestFunction.loc }, { name: biggest.name, loc: biggest.loc });
});

test('顶层函数名唯一（重名会让 re-export 悄悄指错）', () => {
  const map = readMap();
  const seen = new Map();
  for (const item of map.functions) {
    if (seen.has(item.name)) assert.fail('函数重名：' + item.name + ' 在 ' + seen.get(item.name) + ' 与 ' + item.line);
    seen.set(item.name, item.line);
  }
});

test('已搬出的函数真的搬走了：模块文件在、导出在、main.js 里没有定义', () => {
  const map = readMap();
  const mainSource = fs.readFileSync(MAIN, 'utf8');
  for (const [name, relative] of Object.entries(map.moved)) {
    const file = path.join(ROOT, relative);
    assert.ok(fs.existsSync(file), relative + ' 不存在（搬出登记指向的文件丢了）');
    const exported = require(file);
    assert.equal(typeof exported[name], 'function', relative + ' 没有导出 ' + name);
    assert.ok(!new RegExp('^(?:async )?function ' + name + '[(]', 'm').test(mainSource), name + ' 仍在 main.js 里定义');
  }
});

test('搬出的登记不超过实际搬迁（防止登记表变成空话）', () => {
  const map = readMap();
  for (const [name, relative] of Object.entries(map.moved)) {
    assert.match(relative, /^desktop\/[A-Za-z0-9_./-]+\.js$/, name + ' 的归属模块路径不合规：' + relative);
  }
});
