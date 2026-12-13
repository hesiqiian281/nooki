'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { createNativeWindowList } = require('./native-window-list');

// 原生枚举的外面一层只在这里量：注入 spawnFn 交回假 child，一个真进程都不起。
// 真 powershell 的协议面（-Server 循环、24k 预算、EOF 退出）由 .runtime-cache/native-enum 的一次性探针跑，
// 不进单测 —— 单测要能在没有 powershell 的机器上给出同样的判决。
// 判据只有三类：拼出来的 id 是不是 window:<hwnd>:0、坏数据是不是整批作废（半批比没有更危险）、
// 该关的时候是不是一个进程都没起。

const SCRIPT = path.join(__dirname, 'windows-window-list.ps1');

function fakeChild(args, options) {
  const child = {
    args, options, writes: [], killed: false, stdinEnded: false,
    stdout: new PassThrough(), stderr: new PassThrough(),
    stdin: {
      write(chunk) { child.writes.push(JSON.parse(String(chunk))); return true; },
      end() { child.stdinEnded = true; return true; },
      on() {},
    },
    on() { return child; },
    kill() { child.killed = true; return true; },
    respond(value) { child.stdout.write(JSON.stringify(value) + '\n'); },
    writeLine(text) { child.stdout.write(text); },
  };
  return child;
}

// 进程形态本身就是协议的一部分：认错 executable 或少了 -Server 就当场红。
function harness(options = {}) {
  const children = [];
  const spawnFn = (file, args, spawnOptions) => {
    assert.equal(file, 'powershell.exe', '原生枚举只许起 powershell.exe');
    assert.deepEqual(args.slice(-1), ['-Server'], '必须常驻形态起来（-Once 每次都要重付冷启动）');
    const child = fakeChild(args, spawnOptions);
    children.push(child);
    return child;
  };
  const list = createNativeWindowList({ spawnFn, ...options });
  return { children, list };
}

const row = (hwnd, name) => ({ hwnd, name, pid: 100 });
const ok = windows => ({ ok: true, windows });

// 一次请求一起来：请求在 Promise 构造器里同步写进 stdin，所以调用一返回就能拿到那个 child。
async function rowsFor(windows, options) {
  const { children, list } = harness(options);
  const pending = list.listWindowRows();
  children[0].respond({ id: 1, result: ok(windows) });
  return pending;
}

test('native rows come back as frozen window:<hwnd>:0 rows with an empty display_id', async () => {
  const { children, list } = harness();
  const pending = list.listWindowRows();
  // 请求体只能是 {"id":<int>}：脚本按这个形状解行，多一个字段都可能让它走错分支。
  assert.deepEqual(children[0].writes, [{ id: 1 }], ':52 的每请求一个 id，除此之外不许夹带');
  children[0].respond({ id: 1, result: ok([row(68001, '微信'), row(68002, '记事本')]) });

  const rows = await pending;
  assert.deepEqual(rows, [
    { id: 'window:68001:0', name: '微信', display_id: '' },
    { id: 'window:68002:0', name: '记事本', display_id: '' },
  ], 'id 必须落在 Electron 的同一个 HWND 空间，display_id 恒为空串（产品靠几何自己算显示）');
  assert.equal(Object.isFrozen(rows), true, '整批冻结：调用方改不动，也就不会污染下一次');
  assert.equal(rows.every(Object.isFrozen), true, '每行也冻结');
  assert.equal(rows[0].display_id, '', ':30 不许去桥接 display_id 编号');
});

test('one resident process serves many enumerations: ids increase, one spawn, every answer is read fresh', async () => {
  const { children, list } = harness();
  const titleRounds = [['甲'], ['乙'], ['丙']];
  const seen = [];
  for (let index = 0; index < titleRounds.length; index += 1) {
    const pending = list.listWindowRows();
    children[children.length - 1].respond({ id: index + 1, result: ok([row(68001 + index, titleRounds[index][0])]) });
    seen.push(await pending);
  }

  // 这就是「冷启动 576-731ms 只付一次」的账：三次枚举只起了一个进程。
  assert.equal(children.length, 1, '常驻进程必须被复用，否则每次枚举都要重付冷启动，收益归零');
  assert.deepEqual(children[0].writes.map(entry => entry.id), [1, 2, 3], '三次都是独立的请求，id 递增');
  assert.deepEqual(seen.map(rows => rows[0].name), ['甲', '乙', '丙'], '助手内部不许缓存，每次请求都重新枚举');
});

test('the resident helper is kept for five minutes and retires only after 1000 requests', () => {
  const source = fs.readFileSync(path.join(__dirname, 'native-window-list.js'), 'utf8');
  assert.ok(source.includes('const DEFAULT_IDLE_MS = 300_000;'),
    ':28 的 idleMs 必须放到 300000 —— probe 默认 30 秒会把每个任务里的枚举都打回冷启动');
  assert.ok(source.includes('const DEFAULT_MAX_REQUESTS = 1000;'), 'maxRequests 1000：一个任务里到不了，但退休边界必须写死');
  assert.ok(source.includes('idleMs = DEFAULT_IDLE_MS,') && source.includes('maxRequests = DEFAULT_MAX_REQUESTS,'),
    '这两个默认值必须真的接进 createResidentProbe，写在常量上不算');
});

test('a non-positive, fractional, non-numeric or missing hwnd fails the whole batch', async () => {
  for (const hwnd of [0, -1, 1.5, '5', 'abc', null]) {
    assert.equal(await rowsFor([row(68001, '甲'), row(hwnd, '乙')]), null,
      'hwnd=' + String(hwnd) + ' 必须整批作废：半批会让调用方拿着残缺列表去核验');
  }
  assert.equal(await rowsFor([{ name: '缺 hwnd' }]), null, 'hwnd 缺失同样作废（0 与 window:0:0 是合法正则，所以必须先挡）');
});

test('a blank, non-string or over-long title fails the whole batch while 120 chars still pass', async () => {
  for (const name of ['', '   ', 42, null]) {
    assert.equal(await rowsFor([row(68001, '甲'), row(68002, name)]), null, 'name=' + JSON.stringify(name) + ' 必须整批作废');
  }
  assert.equal(await rowsFor([row(68001, 'x'.repeat(121))]), null, ':19 的截断长度是 120，超了就是协议被改坏');
  const trimmed = await rowsFor([row(68001, '  记事本  ')]);
  assert.deepEqual(trimmed.map(entry => entry.name), ['记事本'], '标题两侧空白要 trim');
  const exact = await rowsFor([row(68001, 'y'.repeat(120))]);
  assert.equal(exact[0].name.length, 120, '正好 120 字符是合法上界');
});

test('duplicate hwnd rows collapse to one entry instead of duplicating the id', async () => {
  const rows = await rowsFor([row(68001, '甲'), row(68001, '甲的另一个标题'), row(68002, '乙')]);
  assert.deepEqual(rows.map(entry => entry.id), ['window:68001:0', 'window:68002:0'], '同一个 hwnd 只留第一次出现的那行');
  assert.equal(rows.length, 2);
});

test('more than 100 windows fails closed while exactly 100 still passes', async () => {
  const many = Array.from({ length: 101 }, (_, index) => row(68001 + index, '窗口' + index));
  assert.equal(await rowsFor(many), null, ':17 的 100 行上限与隐私门的 slice(0, 100) 对齐，超了整批作废');
  const exact = await rowsFor(many.slice(0, 100));
  assert.equal(exact.length, 100, '正好 100 行是合法上界');
});

test('the script own failure envelopes and an empty list all come back as null', async () => {
  const cases = [
    [{ ok: false, error: 'too_many_windows' }],
    [{ ok: false, error: 'result_too_large' }],
    [{ ok: false, error: 'enumeration_failed' }],
    [{ ok: true, windows: [] }],
    [{}],
    [null],
  ];
  for (const [result] of cases) {
    const { children, list } = harness();
    const pending = list.listWindowRows();
    children[0].respond({ id: 1, result });
    assert.equal(await pending, null, JSON.stringify(result) + ' 只该意味着「回退 Electron」');
  }
});

test('a protocol garbage line drops the worker and the next request gets a fresh process', async () => {
  const { children, list } = harness();
  const pending = list.listWindowRows();
  children[0].writeLine('not json at all\n');
  assert.equal(await pending, null, '读不懂的行只等于失败，不许抛给调用方');
  assert.equal(children[0].killed, true, 'protocol 错行的 worker 必须销毁，不能带着错位的缓冲继续服务');
  assert.equal(children[0].stdinEnded, true);

  const retry = list.listWindowRows();
  assert.equal(children.length, 2, '下一次请求重开一个进程');
  children[1].respond({ id: 2, result: ok([row(68009, '新')]) });
  assert.deepEqual((await retry).map(entry => entry.id), ['window:68009:0']);
});

test('enabled: false and WHALE_NATIVE_WINDOW_LIST=0 both spawn nothing at all', async () => {
  const off = harness({ enabled: false });
  assert.equal(await off.list.listWindowRows(), null);
  assert.equal(off.children.length, 0, ':41 enabled=false 必须一个进程都不 spawn');
  assert.equal(off.list.status(), null);

  const real = process.env.WHALE_NATIVE_WINDOW_LIST;
  try {
    process.env.WHALE_NATIVE_WINDOW_LIST = '0';
    const gated = harness();
    assert.equal(await gated.list.listWindowRows(), null);
    assert.equal(gated.children.length, 0, 'WHALE_NATIVE_WINDOW_LIST=0 必须一个进程都不 spawn');
  } finally {
    if (real === undefined) delete process.env.WHALE_NATIVE_WINDOW_LIST;
    else process.env.WHALE_NATIVE_WINDOW_LIST = real;
  }
});

test('an aborted signal never spawns, and a helper that misses its deadline only yields null', async () => {
  const aborted = harness();
  const controller = new AbortController();
  controller.abort();
  assert.equal(await aborted.list.listWindowRows({ signal: controller.signal }), null);
  assert.equal(aborted.children.length, 0, 'signal 已经 abort 就不许起进程');

  // 卡死的助手不许把整条电脑协助吊在那里：probe 的下限 1 秒到了就给 null，调用方回退 Electron。
  const { children, list } = harness({ timeoutMs: 1000 });
  const startedAt = Date.now();
  assert.equal(await list.listWindowRows(), null, '超时只等于「回退」');
  assert.ok(Date.now() - startedAt >= 900, '这一条靠真等 probe 的下限超时跑完');
  assert.equal(children[0].killed, true, '超时的 worker 必须销毁，绝不复用');
  assert.equal(children.length, 1, '超时后不自动重起：重试由调用方的回退完成');
});

test('status() reports the resident worker and dispose() really stops it', async () => {
  const { children, list } = harness();
  assert.equal(list.status(), null, '还没有进程时 status() 是 null');
  const pending = list.listWindowRows();
  assert.deepEqual(list.status(), { pending: 1, served: 0, script: SCRIPT }, ':118 供排查用');
  children[0].respond({ id: 1, result: ok([row(68001, '甲')]) });
  await pending;
  assert.deepEqual(list.status(), { pending: 0, served: 1, script: SCRIPT });

  list.dispose();
  assert.equal(children[0].killed, true, 'dispose 必须真的杀掉常驻进程，否则退出时会漏下一个 powershell');
  assert.equal(children[0].stdinEnded, true, '先关 stdin 再 kill：EOF 那条退出路径也要走到');
  assert.equal(list.status(), null);
  const again = list.listWindowRows();
  assert.equal(children.length, 2, 'dispose 之后还能重开一个（下次真用是新的进程）');
  children[1].respond({ id: 2, result: ok([row(68002, '乙')]) });
  assert.deepEqual((await again).map(entry => entry.name), ['乙']);
});
