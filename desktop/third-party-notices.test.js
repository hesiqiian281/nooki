'use strict';
// 第三方许可通知的守卫测试：钉住「文件存在、内容真实、可再生成、无绝对路径、不猜许可证」。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'generate-third-party-notices.cjs');
const NOTICE = path.join(REPO_ROOT, 'THIRD-PARTY-NOTICES.md');
const SITE_PACKAGES = path.join(REPO_ROOT, 'runtime', 'Lib', 'site-packages');
const TIMEOUT_MS = 60000;

function readNotice() {
  return fs.readFileSync(NOTICE, 'utf8');
}

function run(args) {
  return execFileSync(process.execPath, [SCRIPT].concat(args), {
    cwd: REPO_ROOT, encoding: 'utf8', timeout: TIMEOUT_MS,
  });
}

// execFileSync 遇到非零退出会抛错，这里把退出码与输出都收下来。
function runStatus(args) {
  try {
    return { status: 0, output: String(run(args)) };
  } catch (error) {
    return {
      status: typeof error.status === 'number' ? error.status : -1,
      output: String(error.stdout || '') + String(error.stderr || ''),
    };
  }
}

function sectionBody(text, marker) {
  const start = text.indexOf(marker);
  if (start === -1) return '';
  const end = text.indexOf('\n#', start + marker.length);
  return text.slice(start, end === -1 ? text.length : end);
}

// 第 5.2 节的三列表格体：去掉表头与分隔行后剩下的就是包清单。
function packageRows(text) {
  return sectionBody(text, '### 5.2').split('\n')
    .filter((line) => line.startsWith('| '))
    .slice(2);
}

function withTempDir(callback) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-notices-'));
  try {
    return callback(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('通知文件存在，并且以 markdown 一级标题开头', () => {
  assert.ok(fs.existsSync(NOTICE), 'THIRD-PARTY-NOTICES.md 缺失，先跑 node scripts/generate-third-party-notices.cjs');
  assert.match(readNotice(), /^# /);
});

test('通知覆盖 Electron 与 Chromium', () => {
  const text = readNotice();
  assert.match(text, /Electron/);
  assert.match(text, /Chromium/);
  assert.match(text, /node_modules\/electron\/dist\/LICENSE/);
  assert.match(text, /node_modules\/electron\/dist\/LICENSES\.chromium\.html/);
});

test('通知覆盖内置 Python 运行时与它的 Python 包', () => {
  const text = readNotice();
  assert.match(text, /## 4\. 内置 Python 运行时（CPython）/);
  assert.match(text, /runtime\/LICENSE\.txt/);
});

test('第 5.2 节的包数与 runtime/Lib/site-packages 的真实 dist-info 数一致', (t) => {
  if (!fs.existsSync(SITE_PACKAGES)) {
    t.skip('no runtime directory');
    return;
  }
  const actual = fs.readdirSync(SITE_PACKAGES).filter((name) => name.endsWith('.dist-info')).length;
  assert.ok(actual > 0, 'runtime/Lib/site-packages 下没有 dist-info，元数据本身不完整');
  const rows = packageRows(readNotice());
  assert.equal(rows.length, actual);
  for (const row of rows) {
    const cells = row.split('|').map((cell) => cell.trim()).filter((cell) => cell.length > 0);
    assert.equal(cells.length, 3, '包清单每行应有 包名/版本/许可证 三列: ' + row);
    assert.ok(cells[0] && cells[1] && cells[2], '包清单不允许空列: ' + row);
  }
});

test('--check 在文件是最新时 exit 0', () => {
  const result = runStatus(['--check']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /一致/);
});

test('--out 写到临时目录后，改一个字再 --check --out 必须 exit 1 并给出差异', () => {
  withTempDir((dir) => {
    const target = path.join(dir, 'THIRD-PARTY-NOTICES.md');
    run(['--out', target]);
    assert.ok(fs.existsSync(target), '--out 没有写出文件');
    assert.equal(runStatus(['--check', '--out', target]).status, 0);

    const text = fs.readFileSync(target, 'utf8');
    const tampered = text.replace('第三方许可通知', '第三方 许可通知');
    assert.notEqual(tampered, text, '篡改样本没有生效，测试本身失效');
    fs.writeFileSync(target, tampered, 'utf8');

    const result = runStatus(['--check', '--out', target]);
    assert.equal(result.status, 1);
    assert.match(result.output, /不一致/);
    assert.match(result.output, /第 \d+ 行/, '不一致时应打印行级差异');
  });
});

test('通知里没有绝对路径（盘符路径 / 用户目录 / home / file 协议）', () => {
  const text = readNotice();
  assert.doesNotMatch(text, /[A-Za-z]:\\/);
  assert.doesNotMatch(text, /C:\\Users/);
  assert.doesNotMatch(text, /\/home\//);
  assert.doesNotMatch(text, /file:\/\//);
});

test('读不到许可证的包没有被猜成 MIT', () => {
  const text = readNotice();
  assert.match(text, /METADATA 未声明/, '未声明机制必须写在文案里，否则读者无法判断缺失');
  for (const line of text.split('\n')) {
    if (line.includes('未声明')) assert.doesNotMatch(line, /\bMIT\b/, '「未声明」不能与 MIT 同行: ' + line);
  }
});

test('通知包含第 7 节「未确认清单」', () => {
  assert.match(readNotice(), /^## 7\. 未确认清单$/m);
});

test('通知用 LF 结尾，且只有一个结尾换行', () => {
  const buffer = fs.readFileSync(NOTICE);
  assert.equal(buffer.includes(Buffer.from('\r\n')), false, '不允许 CRLF');
  assert.equal(buffer[buffer.length - 1], 0x0a, '必须以换行结尾');
  assert.notEqual(buffer[buffer.length - 2], 0x0a, '结尾不允许出现空行');
});

test('两次生成逐字节一致（不含时间戳、不依赖运行时刻）', () => {
  withTempDir((dir) => {
    const first = path.join(dir, 'first.md');
    const second = path.join(dir, 'second.md');
    run(['--out', first]);
    run(['--out', second]);
    assert.equal(fs.readFileSync(first, 'utf8'), fs.readFileSync(second, 'utf8'));
  });
});
