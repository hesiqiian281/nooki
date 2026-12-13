'use strict';
// 生成 desktop/main-function-map.json：main.js 的顶层函数清单、搬家登记与收敛度量。
// 用法：node scripts/map-main-functions.cjs         （重写地图）
//       node scripts/map-main-functions.cjs --check （只检查地图是否过期）
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const MAIN = path.join(ROOT, 'desktop', 'main.js');
const OUT = path.join(ROOT, 'desktop', 'main-function-map.json');
const DECL = /^(?:async )?function ([A-Za-z_$][A-Za-z0-9_$]*)[(]/;

function scan() {
  const source = fs.readFileSync(MAIN, 'utf8');
  const lines = source.split(/\r?\n/);
  const found = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = DECL.exec(lines[i]);
    if (match) found.push({ name: match[1], line: i + 1 });
  }
  const functions = found.map((item, index) => {
    const end = (index + 1 < found.length ? found[index + 1].line : lines.length + 1) - 1;
    return { name: item.name, line: item.line, end, loc: end - item.line + 1 };
  });
  const biggest = functions.slice().sort((a, b) => b.loc - a.loc)[0] || null;
  return { lineCount: lines.length - (lines[lines.length - 1] === '' ? 1 : 0), functions, biggest };
}

function build() {
  const current = scan();
  let previous = { moved: {} };
  try { previous = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { previous = { moved: {} }; }
  const moved = previous && typeof previous.moved === 'object' && previous.moved ? previous.moved : {};
  // 已经搬出去的函数不该再出现在 main.js 里：地图一旦发现它回来了，就报错而不是静默吞掉。
  const back = Object.keys(moved).filter(name => current.functions.some(item => item.name === name));
  if (back.length) {
    throw new Error('这些函数已登记搬出，却仍在 main.js 里定义：' + back.join(', '));
  }
  return {
    schema: 1,
    mainFile: 'desktop/main.js',
    mainLineCount: current.lineCount,
    biggestFunction: current.biggest,
    functionCount: current.functions.length,
    moved,
    functions: current.functions,
  };
}

function main() {
  const next = build();
  const text = JSON.stringify(next, null, 2) + '\n';
  const check = process.argv.includes('--check');
  if (check) {
    let existing = '';
    try { existing = fs.readFileSync(OUT, 'utf8'); } catch { existing = ''; }
    if (existing !== text) {
      console.error('desktop/main-function-map.json 已过期：请运行 node scripts/map-main-functions.cjs');
      process.exit(1);
    }
    console.log('main-function-map 是最新的：' + next.functionCount + ' 个顶层函数，main.js ' + next.mainLineCount + ' 行');
    return;
  }
  fs.writeFileSync(OUT, text, 'utf8');
  console.log('已写入 desktop/main-function-map.json：' + next.functionCount + ' 个函数，main.js ' + next.mainLineCount + ' 行，最大函数 ' + (next.biggestFunction ? next.biggestFunction.name + '(' + next.biggestFunction.loc + ' 行)' : '无'));
}

main();
