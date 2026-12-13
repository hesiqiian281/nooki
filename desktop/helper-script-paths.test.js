'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const DESKTOP = __dirname;
// 只认普通文件名：动态拼出来的名字（'windows-' + kind + '.ps1'）本来就扫不到，
// 这里守的是「写死的助手脚本名字必须真的在 desktop/ 里」，跨模块改名时立刻红。
const LITERAL = /(['"`])([A-Za-z0-9._-]+\.ps1)\1/g;

function helperLiterals(source) {
  const found = new Set();
  for (const match of source.matchAll(LITERAL)) found.add(match[2]);
  return found;
}

test('every helper script a desktop module names exists beside it', () => {
  const modules = fs.readdirSync(DESKTOP)
    .filter(name => name.endsWith('.js') && !name.endsWith('.test.js'))
    .sort();
  const missing = [];
  for (const name of modules) {
    const source = fs.readFileSync(path.join(DESKTOP, name), 'utf8');
    for (const script of helperLiterals(source)) {
      if (!fs.existsSync(path.join(DESKTOP, script))) missing.push(name + ' -> ' + script);
    }
  }
  assert.deepEqual(missing, []);
});

test('the lease re-capture reads the app identity through the helper that exists', () => {
  const source = fs.readFileSync(path.join(DESKTOP, 'computer-window-capture.js'), 'utf8');
  const scripts = [...helperLiterals(source)].sort();
  assert.deepEqual(scripts, ['windows-app-identity.ps1']);
  for (const script of scripts) assert.equal(fs.existsSync(path.join(DESKTOP, script)), true, script + ' must exist');
});
