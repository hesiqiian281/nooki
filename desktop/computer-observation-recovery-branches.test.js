'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createComputerObservation } = require('./computer-observation-recovery');

// computer-observation-recovery.js 里 -guards.test.js 没碰的相邻分支：
// :37-43 杂散窗口自愈、:44-49 defer 形状、:50-55 租约续期（含 :54 renewed.ok 正路）、
// :58 取源之后易主、:67-73 settle 成 paused、:74-77 rotate 假值、
// :100-111 waitBounded 定时臂与 catch、:113-135 重拍循环的两种收尾形状，
// 以及 getInspectableWindowSources（:60-104，含短 TTL 枚举缓存的命中/失效/绕开/frozen 副本）。
// 判据只认机理证据：模块自己写的账本（attempt=N / ok= / paused= 日志）、取源核验与真取帧的次数、
// defer 次数、deps 桩收到的参数、模块自己挂的定时器时长 —— 「被更早的守卫挡掉」的用例绿不了。

const ROOT_HANDLE = 'window:1000:7';
const FRAME = { dataUrl: 'data:image/jpeg;base64,frame' };
const FAILED = { ok: false, status: 'target_not_foreground' };
const RUNNING_MESSAGE = '新截图已核验，正在等待模型判断下一步。';
const SETTLED_MESSAGE = '当前动作已核对，后续动作保持暂停。';
const ROTATE_ERROR = '本次电脑协助已取消或达到授权上限。';
const DEFER_ERROR = '动作已发出，画面还没核实；已暂停，不会重放已发出的输入。请把原窗口完整放到前台后点「继续」。';

// 每个 await 都套硬预算：判据被改坏时要红在一条明确命名的失败上，而不是被外部超时杀掉。
async function budgeted(promise, label, ms = 2000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' exceeded ' + ms + 'ms')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

// 抓这一轮里模块自己挂的定时器（:101 的 4x 预算臂、:126 的重拍间隔），给「定时臂真的挂上了」留账。
async function timed(operation) {
  const delays = [];
  const real = global.setTimeout;
  global.setTimeout = (fn, ms, ...rest) => { delays.push(ms); return real(fn, ms, ...rest); };
  try { return { result: await operation(), delays }; } finally { global.setTimeout = real; }
}

function harness() {
  const ledger = { inspect: 0, clearStray: 0, captureWindow: 0, captureArgs: [], captured: null, rotate: 0,
    pause: [], resume: [], settlePause: 0, defer: 0, publish: [], log: [], diagnostic: [], order: [] };
  const context = {
    session: { settlePause() { ledger.settlePause += 1; }, get: () => ({ status: 'running' }) },
    windowLease: { root: { handle: ROOT_HANDLE }, live: () => true },
    binding: { handle: ROOT_HANDLE, sourceId: ROOT_HANDLE, processId: 1, title: '无害标靶' },
    // 默认 verifyingInput:false / inputInFlight:false：:45 与 :50 两条自愈分支都不会自己开跑，
    // 想量它们的用例显式打开，量别的分支时也不会被它们偷走。
    verifyingInput: false, inputInFlight: false, manualPause: false, cancelled: false,
    terminalStatus: '', authorization: { grantId: 'grant-1' }, observation: FRAME,
  };
  const deps = {
    activeComputerAssist: context, systemScreenLocked: false, quitting: false,
    // 原生枚举器默认桩成「没有原生结果」：这 34 条老用例量的是 Electron 那一趟往返与隐私门，
    // 在这里真起 powershell 既慢又不该由单测决定。要量原生路径的用例自己换掉这一个 deps。
    nativeWindowList: { listWindowRows: async () => null },
    computerV2Entry: { isGrantCurrent: () => true },
    COMPUTER_POST_INPUT_RECOVERY_ATTEMPTS: 2, COMPUTER_POST_INPUT_RECOVERY_WAIT_MS: 40,
    inspectComputerTargetBinding: async () => { ledger.inspect += 1; return { ok: true, status: 'foreground' }; },
    clearComputerStrayWindow: async () => { ledger.clearStray += 1; return false; },
    captureComputerWindowObservation: async (sourceId, options) => {
      ledger.captureWindow += 1;
      ledger.captureArgs.push({ sourceId, options });
      ledger.captured = { ok: true, observation: { dataUrl: 'data:image/jpeg;base64,next' } };
      return ledger.captured;
    },
    rotateComputerObservation: () => { ledger.rotate += 1; return true; },
    publishComputerAssistStatus: (status, message) => { ledger.publish.push({ status, message }); },
    pauseComputerAssist: async reason => { ledger.pause.push({ reason }); return { ok: true }; },
    resumeLeaseComputerAssist: async (...args) => { ledger.resume.push(args); return { ok: true, reobserveRequired: false }; },
    deferComputerPostInputObservation: () => { ledger.defer += 1; return false; },
    observationFailureDiagnostic: () => 'target_not_foreground',
    logComputerDiagnostic: (_, phase) => { ledger.diagnostic.push(phase); },
    log: (message, detail) => { ledger.log.push({ message, detail }); },
  };
  const api = createComputerObservation(deps);
  return { api, deps, context, ledger, failure: { status: 'target_not_foreground' },
    capture: api.captureComputerAssistNextObservation, recover: api.recoverComputerPostInputObservation };
}

// 模块自己在 :115 写下 attempt=N，这就是它自己的复拍序号账本。
function attemptsOf(ledger) {
  return ledger.log.map(entry => Number((entry.detail.match(/attempt=(\d+)/u) || [])[1]));
}

// ── :60-104 getInspectableWindowSources 的错路：参数形状、交给选择器的数组身份、finally 清空 ──────
test('getInspectableWindowSources hands the capturer list to the selector and empties it afterwards', async () => {
  const h = harness();
  const sources = [{ id: 'window:11:1', name: '甲' }, { id: 'window:22:2', name: '乙' }];
  const first = sources[0];
  const getSourcesCalls = [];
  let seen = null;
  h.deps.desktopCapturer = { getSources: async options => { getSourcesCalls.push(options); return sources; } };
  h.deps.selectInspectableWindowSources = list => { seen = list; return [list[0]]; };

  const result = await budgeted(h.api.getInspectableWindowSources(), 'getInspectableWindowSources');

  assert.deepEqual(getSourcesCalls, [{ types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false }],
    ':17-21 必须只要窗口、缩略图 0x0、不取图标');
  assert.equal(seen, sources, ':23 选择器收到的必须是 getSources 交回的那个数组本身');
  assert.deepEqual(result, [first], ':23 返回值就是选择器的结果');
  assert.equal(sources.length, 0, ':25 的 finally 必须把源列表清空');
  assert.equal(result[0].name, '甲', '清空源列表不许把已经选中的条目一起带走');
});

test('getInspectableWindowSources still empties the capturer list when the selector throws', async () => {
  const h = harness();
  const sources = [{ id: 'window:11:1', name: '甲' }];
  h.deps.desktopCapturer = { getSources: async () => sources };
  h.deps.selectInspectableWindowSources = () => { throw Error('selector boom'); };

  await assert.rejects(budgeted(h.api.getInspectableWindowSources(), 'getInspectableWindowSources throw'),
    /selector boom/u, ':23 的异常必须原样抛给调用方');
  assert.equal(sources.length, 0, '异常路径同样要走 :25 的 finally');
});

// ── :21-104 短 TTL 枚举缓存：上限 750ms、命中仍过隐私门、{ fresh: true } 绕开、0 直通、各条失效路径 ──
// 时钟一律注入（只换 Date.now），一个用例都不真等；往返次数与隐私门次数都是模块外可观测的账。
async function withClock(operation) {
  const real = Date.now;
  const clock = { now: 1000000 };
  Date.now = () => clock.now;
  try { return await operation(clock); } finally { Date.now = real; }
}

// deps 桩：getSources 每被真调一次就换一批标题（缓存若失效没被发现，标题会露馅），
// 隐私门桩照真门的写法只读 id/name/display_id 并返回 displayId —— 命中时喂进去的就是缓存行，
// 所以「缓存行能原样喂回隐私门」这件事本身也被这些用例盯着。
function cacheHarness() {
  const h = harness();
  const ledger = { conv: 0, gate: 0, gateInputs: [] };
  h.deps.screenCaptureEpoch = 1;
  h.deps.desktopCapturer = {
    getSources: async () => { ledger.conv += 1; return [{ id: 'window:' + ledger.conv + ':1', name: '窗口' + ledger.conv, display_id: '7' }]; },
  };
  h.deps.selectInspectableWindowSources = (sources) => {
    ledger.gate += 1;
    ledger.gateInputs.push(sources.map(source => ({ id: source.id, name: source.name })));
    return sources.map(source => ({ id: source.id, name: source.name, displayId: String(source.display_id || '') }));
  };
  return { h, ledger };
}

test('getInspectableWindowSources pays one capturer round trip inside the 750ms TTL and enumerates again after it', async () => {
  await withClock(async (clock) => {
    const { h, ledger } = cacheHarness();
    const first = await budgeted(h.api.getInspectableWindowSources(), 'ttl first');
    clock.now += 700;
    const second = await budgeted(h.api.getInspectableWindowSources(), 'ttl hit');

    assert.equal(ledger.conv, 1, 'TTL 内的第二次调用不许再付一趟 desktopCapturer 往返');
    assert.equal(second.sourcesCached, true, '命中必须自报 sourcesCached=1，抓图日志靠这一个非枚举标记');
    assert.deepEqual(second, first, '命中交回的仍然是同一批可读条目');
    assert.notEqual(second[0], first[0], '两次调用交回的行必须是不同对象，否则调用方能改穿缓存');

    clock.now += 100;
    const third = await budgeted(h.api.getInspectableWindowSources(), 'ttl expired');
    assert.equal(ledger.conv, 2, 'TTL 从枚举起始时刻算，超过 750ms 必须重新枚举');
    assert.equal(third.sourcesCached, false);
    assert.equal(third[0].name, '窗口2', '重新枚举拿到的必须是新列表，不是旧缓存');
  });
});

test('getInspectableWindowSources runs the privacy gate on every call, cache hit included', async () => {
  await withClock(async (clock) => {
    const { h, ledger } = cacheHarness();
    await budgeted(h.api.getInspectableWindowSources(), 'gate first');
    clock.now += 10;
    const second = await budgeted(h.api.getInspectableWindowSources(), 'gate hit');

    assert.equal(ledger.conv, 1, '这一条只量隐私门：往返确实被省掉了');
    assert.equal(ledger.gate, 2, '缓存命中时隐私门必须照样执行一次');
    assert.deepEqual(ledger.gateInputs, [[{ id: 'window:1:1', name: '窗口1' }], [{ id: 'window:1:1', name: '窗口1' }]],
      '命中时喂进隐私门的应当是可读的纯字符串行，而不是 Electron 源对象');
    assert.deepEqual(second, [{ id: 'window:1:1', name: '窗口1', displayId: '7' }], '命中路径的条目形状与未命中一致');
  });
});

test('getInspectableWindowSources bypasses the cache when the caller passes fresh', async () => {
  await withClock(async (clock) => {
    const { h, ledger } = cacheHarness();
    await budgeted(h.api.getInspectableWindowSources(), 'fresh base');
    clock.now += 10;
    const forced = await budgeted(h.api.getInspectableWindowSources({ fresh: true }), 'fresh forced');

    assert.equal(ledger.conv, 2, 'TTL 内也要为输入路径重新枚举一次');
    assert.equal(forced.sourcesCached, false, '绕缓存的那一次在日志里必须记成 0');
    assert.equal(ledger.gate, 2, '绕缓存不等于绕过隐私门');

    clock.now += 10;
    const after = await budgeted(h.api.getInspectableWindowSources(), 'fresh then cached');
    assert.equal(ledger.conv, 2, 'fresh 那次枚举同时刷新了缓存，紧接着的普通调用应当命中');
    assert.equal(after.sourcesCached, true);
  });
});

test('getInspectableWindowSources enumerates every time when WHALE_SOURCES_CACHE_MS=0 and never exceeds 750ms', async () => {
  const real = process.env.WHALE_SOURCES_CACHE_MS;
  try {
    process.env.WHALE_SOURCES_CACHE_MS = '0';
    await withClock(async (clock) => {
      const { h, ledger } = cacheHarness();
      await budgeted(h.api.getInspectableWindowSources(), 'zero first');
      clock.now += 1;
      const second = await budgeted(h.api.getInspectableWindowSources(), 'zero second');
      assert.equal(ledger.conv, 2, '0 = 直通，必须逐次真枚举，与加缓存之前等价');
      assert.equal(second.sourcesCached, false);
      assert.equal(ledger.gate, 2);
    });

    process.env.WHALE_SOURCES_CACHE_MS = '5000';
    await withClock(async (clock) => {
      const { h, ledger } = cacheHarness();
      await budgeted(h.api.getInspectableWindowSources(), 'clamp first');
      clock.now += 740;
      await budgeted(h.api.getInspectableWindowSources(), 'clamp inside');
      assert.equal(ledger.conv, 1, '环境变量给的 5000ms 不许生效，缓存上限就是 750ms');
      clock.now += 20;
      await budgeted(h.api.getInspectableWindowSources(), 'clamp past');
      assert.equal(ledger.conv, 2, '超过硬上限 750ms 一律重新枚举');
    });
  } finally {
    if (real === undefined) delete process.env.WHALE_SOURCES_CACHE_MS;
    else process.env.WHALE_SOURCES_CACHE_MS = real;
  }
});

test('getInspectableWindowSources drops the cached list when the epoch moves or the enumeration throws', async () => {
  await withClock(async (clock) => {
    const { h, ledger } = cacheHarness();
    await budgeted(h.api.getInspectableWindowSources(), 'epoch first');
    clock.now += 10;
    h.deps.screenCaptureEpoch = 2;
    await budgeted(h.api.getInspectableWindowSources(), 'epoch moved');
    assert.equal(ledger.conv, 2, '屏幕状态换代后缓存必须失效（显示器换了，display_id 就不能再信）');

    // 枚举抛错要能让缓存作废：先让一份还有效的缓存在手，再让一次 { fresh: true } 的枚举炸掉。
    // 缓存若没被丢掉，紧接着的普通调用就会命中旧列表 —— 而那正是输入路径失败后最不该发生的事。
    const working = h.deps.desktopCapturer.getSources;
    h.deps.desktopCapturer = { getSources: async () => { ledger.conv += 1; throw Error('capture boom'); } };
    clock.now += 10;
    await assert.rejects(budgeted(h.api.getInspectableWindowSources({ fresh: true }), 'enumeration boom'), /capture boom/u,
      '枚举的异常必须原样抛给调用方');
    assert.equal(ledger.conv, 3, '抛错那次确实去枚举了');
    h.deps.desktopCapturer = { getSources: working };
    clock.now += 10;
    await budgeted(h.api.getInspectableWindowSources(), 'after boom');
    assert.equal(ledger.conv, 4, '抛错那次之前的缓存必须作废，紧接着的调用要重新枚举而不是退回旧列表');
  });
});

test('getInspectableWindowSources hands out a frozen copy that cannot be written back into the cache', async () => {
  await withClock(async (clock) => {
    const { h, ledger } = cacheHarness();
    const first = await budgeted(h.api.getInspectableWindowSources(), 'freeze first');

    assert.ok(Object.isFrozen(first) && Object.isFrozen(first[0]), '返回的数组与每一行都必须是冻结副本');
    assert.throws(() => { first.push({ id: 'window:99:9', name: '偷加' }); }, TypeError, '调用方不许往返回数组里塞条目');
    assert.throws(() => { first[0].name = '改写'; }, TypeError, '调用方不许改写返回行的字段');
    assert.equal(first.length, 1);
    assert.equal(first[0].name, '窗口1');

    clock.now += 10;
    const second = await budgeted(h.api.getInspectableWindowSources(), 'freeze hit');
    assert.equal(ledger.conv, 1);
    assert.deepEqual(second, [{ id: 'window:1:1', name: '窗口1', displayId: '7' }], '缓存行没被上一次调用动过');
  });
});

test('getInspectableWindowSources invalidates the cache on quit, lock, session pause and session end', async () => {
  await withClock(async (clock) => {
    const flips = [
      ['退出中', h => { h.deps.quitting = true; }],
      ['屏幕已锁', h => { h.deps.systemScreenLocked = true; }],
      ['会话暂停', h => { h.context.manualPause = true; }],
      ['会话结束', h => { h.context.terminalStatus = 'cancelled'; }],
      ['换了会话', h => { h.deps.activeComputerAssist = { other: 'round' }; }],
    ];
    for (const [label, flip] of flips) {
      const { h, ledger } = cacheHarness();
      await budgeted(h.api.getInspectableWindowSources(), label + ' first');
      clock.now += 10;
      flip(h);
      await budgeted(h.api.getInspectableWindowSources(), label + ' after');
      assert.equal(ledger.conv, 2, label + '：这一条一成立，手里的窗口列表就不再代表现在，必须重新枚举');
      assert.equal(ledger.gate, 2, label + '：隐私门照样每次都跑');
    }
  });
});
// ── 空结果（原始列表非空、但全被自带窗口过滤光）不许进缓存：命中路径不能把「返回 []」变成「抛错」 ──
test('getInspectableWindowSources keeps returning an empty list when every window is our own', async () => {
  await withClock(async (clock) => {
    const { h, ledger } = cacheHarness();
    ledger.gateSizes = [];
    // 原始列表非空，但里面只有我们自己的工作台窗口；真隐私门的自带窗口排除会把它滤掉，返回 []。
    h.deps.desktopCapturer = {
      getSources: async () => { ledger.conv += 1; return [{ id: 'window:31:1', name: '鲸鱼娘工作台', display_id: '7' }]; },
    };
    h.deps.selectInspectableWindowSources = (sources) => {
      ledger.gate += 1;
      ledger.gateSizes.push(Array.isArray(sources) ? sources.length : -1);
      if (!Array.isArray(sources) || !sources.length) throw Error('没有读取到可选择的应用窗口。');
      return sources.filter(source => !String(source.name).includes('鲸鱼娘'))
        .map(source => ({ id: source.id, name: source.name, displayId: String(source.display_id || '') }));
    };

    const first = await budgeted(h.api.getInspectableWindowSources(), 'own windows first');
    assert.deepEqual(first, [], '全被自带窗口过滤光时第一次返回空数组，不抛');

    clock.now += 10;
    const second = await budgeted(h.api.getInspectableWindowSources(), 'own windows inside TTL');
    assert.deepEqual(second, [], 'TTL 内的第二次必须仍然返回空数组；空缓存喂回隐私门会抛「没有读取到可选择的应用窗口」');
    assert.deepEqual(ledger.gateSizes, [1, 1], '隐私门每次拿到的都是真枚举出来的列表（非空），永远不会拿到缓存里的空列表');
    assert.equal(ledger.gate, 2, '隐私门两次都照跑');
    // 空结果没法复用：喂回门会抛（门对空列表就是抛错），绕过门又违背「命中也要过门」，所以只能重新枚举。
    assert.equal(ledger.conv, 2, '空结果不进缓存，两次调用各真枚举一次 —— 与加缓存之前的行为一致');
  });
});

// ── 输入路径的接线：会紧接着发输入的那几处必须现枚举，纯列举/截图那几处必须继续吃缓存 ─────────
// 只加参数、不改判断：这条用例钉的就是「参数确实加在该加的地方」，漏了一处缓存就会在输入前交回旧列表。
test('the input paths ask for a fresh window list while pure listings keep reusing the cache', () => {
  const fs = require('node:fs'), path = require('node:path');
  const source = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
  const FRESH = 'getInspectableWindowSources({ fresh: true })';
  const sites = [
    ['computer-target-binding.js', ':85 是输入授权的核验门，它的 ok 紧接着用来发输入'],
    ['computer-lease-rebuild.js', ':216 重建后要把新租约挂到下一次输入上'],
    ['computer-resume.js', ':191 续跑后先落租约再截图'],
    ['desktop-tool-uia.js', ':295 紧跟着就是 UIA 写值/点击'],
  ];
  for (const [name, why] of sites) {
    assert.equal(source(name).split(FRESH).length - 1, 1, name + ' ' + why + '，所以这处必须传 { fresh: true }');
  }
  const capture = source('computer-window-capture.js');
  assert.equal(capture.split('deps.getInspectableWindowSources()').length - 1, 2,
    '截图与窗口选择列表这两处应当继续吃缓存：它们后面要么还有一次 fresh 核验，要么根本不发输入');
  assert.ok(!capture.includes(FRESH), '截图/列举那两处不许被顺手标成 fresh，否则这一刀等于没加');
  // 缓存命中要能在抓图日志里看见：非枚举标记 -> sourcesCached=1，普通数组 -> 0。
  assert.ok(capture.includes('windows.sourcesCached === true ? 1 : 0'), '抓图这边必须把命中如实翻成 1');
  assert.ok(capture.includes("'; sourcesCached=' + timing.sourcesCached"), '这一个字段只能追加在行尾，别的键一个字都不许动');
});

// ── ipc-uia 通道的接线：动作前解析目标、动作后复查都必须现枚举；uia:windows 纯列表继续吃缓存 ────
test('the uia ipc bridge asks for a fresh list before and after the action while the listing keeps the cache', () => {
  const fs = require('node:fs'), path = require('node:path');
  const code = fs.readFileSync(path.join(__dirname, 'ipc-uia.js'), 'utf8');
  const FRESH = 'getInspectableWindowSources({ fresh: true })';
  assert.equal(code.split(FRESH).length - 1, 2, 'uia:inspect 的目标解析与动作后复查都必须现枚举');
  assert.equal(code.split('getInspectableWindowSources()').length - 1, 1, 'uia:windows 只是列表，继续保持吃缓存');
});

// ── main.js 的依赖接线：screenCaptureEpoch 必须真的注进观测工厂，否则模块里的换代守卫恒为 undefined ──
test('main.js wires screenCaptureEpoch into the observation factory so the cache epoch guard stays live', () => {
  const fs = require('node:fs'), path = require('node:path');
  const code = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const at = code.indexOf('= createComputerObservation({');
  assert.ok(at > 0, 'main.js 里应当仍然用对象字面量调 createComputerObservation');
  const block = code.slice(at, code.indexOf('});', at));
  assert.ok(block.includes('get desktopCapturer()'), '切出来的必须是那个依赖块本身');
  assert.ok(block.includes('get screenCaptureEpoch() { return screenCaptureEpoch; },'),
    '这个 getter 一删，deps.screenCaptureEpoch 恒为 undefined，缓存换代守卫又变回防御性失效');
});

// ── :33 取源之前的早退：取消 / 这一轮已经换人 ────────────────────────────────────────────
const earlyGuards = [
  ['the round was cancelled', h => { h.context.cancelled = true; }],
  ['activeComputerAssist moved to another round', h => { h.deps.activeComputerAssist = { other: 'round' }; }],
];
for (const [name, breakIt] of earlyGuards) {
  test('captureComputerAssistNextObservation cancels before inspecting when ' + name, async () => {
    const h = harness();
    breakIt(h);
    const result = await budgeted(h.capture(h.context), 'capture early guard');

    assert.deepEqual(result, { ok: false, status: 'cancelled' });
    assert.equal(h.ledger.inspect, 0, ':33 之后一次取源核验都不该发生');
    assert.deepEqual(h.ledger.diagnostic, [], '连 capture_check 诊断都不该记');
    assert.equal(h.ledger.captureWindow, 0);
  });
}

// ── :37-43 杂散窗口自愈：关窗 -> 重新核验 -> 接回 current -> 一路取帧 ──────────────────────
test('captureComputerAssistNextObservation self-heals a stray search window and captures afterwards', async () => {
  const h = harness();
  h.deps.inspectComputerTargetBinding = async () => {
    h.ledger.inspect += 1;
    return h.ledger.inspect === 1 ? FAILED : { ok: true, status: 'foreground' };
  };
  h.deps.clearComputerStrayWindow = async () => { h.ledger.clearStray += 1; return true; };

  const result = await budgeted(h.capture(h.context), 'capture stray window');

  assert.equal(h.ledger.clearStray, 1, ':39 关掉了那张杂散窗口');
  assert.equal(h.ledger.inspect, 2, ':40 关窗之后必须再核验一次（没有这一次就不叫自愈）');
  assert.equal(result.ok, true, ':41 把复检结果接回 current 之后必须真的走到取帧');
  assert.equal(result.observation, FRAME.dataUrl);
  assert.equal(h.ledger.captureWindow, 1, '自愈成功之后确实取了一张帧');
  assert.deepEqual(h.ledger.captureArgs[0].sourceId, ROOT_HANDLE);
  assert.deepEqual(h.ledger.captureArgs[0].options,
    { expectedBinding: h.context.binding, expectedProcessId: 1, expectedTitle: '无害标靶', requireForeground: true },
    ':59-64 取帧请求要带上绑定身份与前台要求');
  assert.deepEqual(h.ledger.publish, [{ status: 'running', message: RUNNING_MESSAGE }], ':78 只在真的换了新帧时发布 running');
});

test('captureComputerAssistNextObservation keeps the failed inspection when closing the stray window did not help', async () => {
  const h = harness();
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.inspect += 1; return FAILED; };
  h.deps.clearComputerStrayWindow = async () => { h.ledger.clearStray += 1; return true; };

  const result = await budgeted(h.capture(h.context), 'capture stray window still failing');

  assert.deepEqual(result, FAILED, ':41 retried 不成时 current 必须还是原来那条失败');
  assert.equal(h.ledger.inspect, 2, '确实复检过，只是复检也没成');
  assert.equal(h.ledger.captureWindow, 0, '没核验通过就一次都不许取帧');
  assert.deepEqual(h.ledger.publish, []);
});

// ── :44-49 manualPause + inputInFlight 时的 defer 形状 ───────────────────────────────────
test('captureComputerAssistNextObservation defers to a paused round while input is in flight', async () => {
  const h = harness();
  h.context.verifyingInput = true;
  h.context.inputInFlight = true;
  h.context.manualPause = true;
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.inspect += 1; return FAILED; };
  h.context.pausePromise = Promise.resolve().then(() => { h.ledger.order.push('pausePromise'); });
  h.deps.deferComputerPostInputObservation = () => { h.ledger.order.push('defer'); h.ledger.defer += 1; return true; };

  const result = await budgeted(h.capture(h.context), 'capture defer');

  assert.deepEqual(result, { ok: true, paused: true }, ':47 defer 接受之后交回 paused 形状，而不是那条失败');
  assert.deepEqual(h.ledger.order, ['pausePromise', 'defer'], ':46 必须先等 pausePromise 落定再问 defer');
  assert.equal(h.ledger.defer, 1);
  assert.equal(h.ledger.clearStray, 0, 'manualPause 时 :37 就排除了，不许去关窗');
  assert.equal(h.ledger.captureWindow, 0);
});

test('captureComputerAssistNextObservation returns the raw failure when the defer is refused', async () => {
  const h = harness();
  h.context.verifyingInput = true;
  h.context.inputInFlight = true;
  h.context.manualPause = true;
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.inspect += 1; return FAILED; };

  const result = await budgeted(h.capture(h.context), 'capture defer refused');

  assert.deepEqual(result, FAILED, ':48 defer 拒绝时交回 current 本身');
  assert.equal(h.ledger.defer, 1);
  assert.equal(h.ledger.captureWindow, 0);
});

// ── :50-55 租约续期：renewed.ok 正路 / reobserveRequired / 两条都不成立的回头路 ───────────────
test('captureComputerAssistNextObservation turns a renewed lease into a pause after window_refresh', async () => {
  const h = harness();
  h.context.verifyingInput = true;
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.inspect += 1; return FAILED; };

  const result = await budgeted(h.capture(h.context), 'capture renewed lease');

  assert.deepEqual(result, { ok: true, paused: true }, ':54 renewed.ok 为真必须落成 paused');
  assert.deepEqual(h.ledger.pause.map(entry => entry.reason), ['window_refresh'], ':51 自愈理由是 window_refresh');
  assert.equal(h.ledger.settlePause, 1, ':52 续租之前先落一次暂停');
  assert.equal(h.ledger.resume.length, 1, ':53 续租只调用一次');
  assert.equal(h.ledger.resume[0][0], h.context, '续租的对象就是这一轮 context');
  assert.equal(h.ledger.resume[0][1], true, ':53 第二个实参是 true');
  assert.deepEqual(h.ledger.resume[0][2], { verifyCompletedInput: true }, ':53 第三个实参要求核对已完成的输入');
  assert.equal(h.ledger.captureWindow, 0, '续租这条路上一次都不许真的取帧');
});

const renewedArms = [
  [{ ok: false, reobserveRequired: false }, FAILED, ':54 两个判据都假时交回 current'],
  [{ ok: false, reobserveRequired: true }, { ok: true, paused: true }, ':54 reobserveRequired 为真也算自愈成功'],
];
for (const [renewed, expected, note] of renewedArms) {
  test('captureComputerAssistNextObservation folds renewed=' + JSON.stringify(renewed) + ' into ' + JSON.stringify(expected), async () => {
    const h = harness();
    h.context.verifyingInput = true;
    h.deps.inspectComputerTargetBinding = async () => { h.ledger.inspect += 1; return FAILED; };
    h.deps.resumeLeaseComputerAssist = async (...args) => { h.ledger.resume.push(args); return renewed; };

    const result = await budgeted(h.capture(h.context), 'capture renewed arm');

    assert.deepEqual(result, expected, note);
    assert.equal(h.ledger.resume.length, 1);
  });
}

test('captureComputerAssistNextObservation abandons the lease heal when the window_refresh pause is refused', async () => {
  const h = harness();
  h.context.verifyingInput = true;
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.inspect += 1; return FAILED; };
  h.deps.pauseComputerAssist = async reason => { h.ledger.pause.push({ reason }); return { ok: false, status: 'not_active' }; };

  const result = await budgeted(h.capture(h.context), 'capture pause refused');

  assert.deepEqual(result, FAILED, ':51 第一个判据为假时不许往下续租');
  assert.equal(h.ledger.settlePause, 0, '没续租就不许顶掉暂停');
  assert.equal(h.ledger.resume.length, 0, 'resumeLeaseComputerAssist 一次都不许调用');
  assert.equal(h.ledger.captureWindow, 0);
});

// ── :58 取源核验通过之后这一轮易主 ───────────────────────────────────────────────────
test('captureComputerAssistNextObservation cancels when the round changes hands between inspection and capture', async () => {
  const h = harness();
  h.deps.inspectComputerTargetBinding = async () => {
    h.ledger.inspect += 1;
    h.deps.activeComputerAssist = { other: 'round' };
    return { ok: true, status: 'foreground' };
  };

  const result = await budgeted(h.capture(h.context), 'capture owner switch');

  assert.deepEqual(result, { ok: false, status: 'cancelled' }, ':58 易主之后必须交回 cancelled');
  assert.equal(h.ledger.inspect, 1);
  assert.equal(h.ledger.captureWindow, 0, ':58 之后一次都不许真的取帧');
  assert.deepEqual(h.ledger.diagnostic, ['capture_check'], '只留下取源核验那一条诊断，说明没走 capture_result');
});

// ── :67-73 已核对的输入落成暂停，而不是换帧 ────────────────────────────────────────────
test('captureComputerAssistNextObservation settles a verified input into paused instead of rotating the frame', async () => {
  const h = harness();
  h.context.verifyingInput = true;
  h.context.session = { settlePause() { h.ledger.settlePause += 1; }, get: () => ({ status: 'pause_requested' }) };

  const result = await budgeted(h.capture(h.context), 'capture settle paused');

  assert.deepEqual(result, { ok: true, paused: true }, ':72 交回 paused 形状');
  assert.equal(h.ledger.settlePause, 1, ':70 必须落一次暂停');
  assert.deepEqual(h.ledger.publish, [{ status: 'paused', message: SETTLED_MESSAGE }], ':71 发布 paused 与那句原文');
  assert.equal(h.ledger.rotate, 0, ':68 落暂停时不许换帧');
  assert.equal(h.ledger.captured.observation.dataUrl, '', ':69 那一帧的 dataUrl 必须清掉');
});

// ── :74-77 rotate 返回假值 ────────────────────────────────────────────────────────
test('captureComputerAssistNextObservation cancels when the fresh frame cannot be rotated in', async () => {
  const h = harness();
  h.deps.rotateComputerObservation = (context, captured) => {
    h.ledger.rotate += 1;
    h.ledger.rotated = captured;
    return false;
  };

  const result = await budgeted(h.capture(h.context), 'capture rotate false');

  assert.deepEqual(result, { ok: false, status: 'cancelled', error: ROTATE_ERROR }, ':76 交回带原文的 cancelled');
  assert.equal(h.ledger.rotate, 1);
  assert.equal(h.ledger.rotated.observation.dataUrl, '', ':75 换帧失败必须清掉那一帧');
  assert.deepEqual(h.ledger.publish, [], ':78 失败路径不许发布 running');
  assert.equal(h.ledger.captureWindow, 1, '帧确实取到了，红的点只在换帧');
});

// ── :100-111 waitBounded 的定时臂：帮手的 promise 永不落定也必须自己往下走 ────────────────
test('recoverComputerPostInputObservation keeps going when the concurrent heal never settles', async () => {
  const h = harness();
  h.deps.COMPUTER_POST_INPUT_RECOVERY_WAIT_MS = 37;
  const stalled = new Promise(() => {});
  h.context.pausePromise = stalled;
  h.context.leaseRecoveryPromise = stalled;
  h.deps.inspectComputerTargetBinding = async () => {
    h.ledger.inspect += 1;
    return h.ledger.inspect === 1 ? FAILED : { ok: true, status: 'foreground' };
  };

  const startedAt = Date.now();
  const { result, delays } = await timed(() => budgeted(h.recover(h.context, 'computer_click', h.failure),
    'recover waitBounded timeout', 1200));
  const elapsed = Date.now() - startedAt;

  assert.equal(delays.filter(ms => ms === 148).length, 2, ':101 两个 await 各挂一条 37*4=148ms 的定时臂（实测 ' + delays.join(',') + '）');
  assert.equal(result.ok, true, '等不到帮手也必须继续重拍，并真的拍回新帧');
  assert.equal(result.status, 'input_sent');
  assert.ok(elapsed >= 280, '必须真的等满两条定时臂（实测 ' + elapsed + 'ms）');
  assert.ok(elapsed < 1200, '不许等那个永不落定的 promise（实测 ' + elapsed + 'ms）');
  assert.deepEqual(attemptsOf(h.ledger), [1, 2], '定时臂放行之后两次复拍都真的发生了');
});

// ── :109-111 帮手的 promise 自己炸了也要吞掉，不能拦着复拍 ───────────────────────────────
test('recoverComputerPostInputObservation swallows a rejected lease recovery promise and still retries', async () => {
  const h = harness();
  h.context.pausePromise = Promise.resolve();
  h.context.leaseRecoveryPromise = Promise.reject(Error('lease helper blew up'));
  h.deps.inspectComputerTargetBinding = async () => {
    h.ledger.inspect += 1;
    return h.ledger.inspect === 1 ? FAILED : { ok: true, status: 'foreground' };
  };

  const result = await budgeted(h.recover(h.context, 'computer_type', h.failure), 'recover helper rejection');

  assert.equal(result.status, 'input_sent', ':111 的 catch 必须把帮手的失败吞掉，复拍照走');
  assert.deepEqual(attemptsOf(h.ledger), [1, 2]);
  assert.equal(h.ledger.captureWindow, 1);
});

// ── :118-122 重拍成功之后的两种返回形状 ───────────────────────────────────────────────
test('recoverComputerPostInputObservation turns a retry that sees the target back into input_sent', async () => {
  const h = harness();
  h.deps.inspectComputerTargetBinding = async () => {
    h.ledger.inspect += 1;
    return h.ledger.inspect === 1 ? FAILED : { ok: true, status: 'foreground' };
  };

  const result = await budgeted(h.recover(h.context, 'computer_click', h.failure), 'recover input_sent');

  assert.deepEqual(result, { ok: true, status: 'input_sent', observation: FRAME.dataUrl }, ':121 成功形状带新帧');
  assert.deepEqual(attemptsOf(h.ledger), [1, 2]);
  assert.match(h.ledger.log[1].detail, /attempt=2; first=target_not_foreground; ok=1; paused=0$/u,
    ':115-117 模块自己的账本写下 attempt=2 / ok=1 / paused=0');
  assert.equal(h.ledger.captureWindow, 1, '只取了一张新帧');
});

test('recoverComputerPostInputObservation reports a paused step when the retry lands in a deferred pause', async () => {
  const h = harness();
  // 复拍本身走 :50-55 的租约续期，落成 {ok:true,paused:true} —— 这就是 :120 的 paused 臂。
  h.context.verifyingInput = true;
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.inspect += 1; return FAILED; };

  const result = await budgeted(h.recover(h.context, 'computer_click', h.failure), 'recover paused retry');

  assert.deepEqual(result, { ok: false, status: 'paused', stepConsumed: true }, ':120 暂停形状要吃一步');
  assert.deepEqual(attemptsOf(h.ledger), [1], ':118 一旦落成暂停就收手，不拍第二张');
  assert.match(h.ledger.log[0].detail, /attempt=1; first=target_not_foreground; ok=1; paused=1$/u,
    ':117 账本要能读出 ok=1 且 paused=1');
  assert.equal(h.ledger.captureWindow, 0, '暂停这条路上一次都不许真的取帧');
});

// ── :125-127 重拍之间的间隔：只在还有下一次时才等 ──────────────────────────────────────
test('recoverComputerPostInputObservation spaces the retries and stops spacing after the last one', async () => {
  const h = harness();
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.inspect += 1; return FAILED; };

  const { result, delays } = await timed(() => budgeted(h.recover(h.context, 'computer_click', h.failure),
    'recover retry spacing', 1200));

  assert.equal(result, null, '两次都不成就交回 null');
  assert.equal(delays.filter(ms => ms === 40).length, 1,
    ':125-126 只该有一次 40ms 的重拍间隔（用尽之后不许再等，实测 ' + delays.join(',') + '）');
  assert.deepEqual(attemptsOf(h.ledger), [1, 2]);
});

// ── :131-134 重拍用尽仍不成，但会还能落成「暂停 + 等用户放回前台」──────────────────────────
test('recoverComputerPostInputObservation leaves an honest paused step when the retries run out', async () => {
  const h = harness();
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.inspect += 1; return FAILED; };
  h.deps.deferComputerPostInputObservation = () => { h.ledger.defer += 1; return true; };

  const result = await budgeted(h.recover(h.context, 'computer_type', h.failure), 'recover defer after exhaustion', 1200);

  assert.deepEqual(result, { ok: false, status: 'paused', stepConsumed: true, error: DEFER_ERROR }, ':132-133 交回带原文的暂停形状');
  assert.deepEqual(attemptsOf(h.ledger), [1, 2], '两次复拍都真的用尽了才落到 :131');
  assert.equal(h.ledger.defer, 1);
  assert.equal(h.ledger.rotate, 0, '没新帧就不许换帧');
});

// ── :135 同样的用尽，但连 defer 都不接受 ─────────────────────────────────────────────
test('recoverComputerPostInputObservation returns null when the defer is refused after the retries run out', async () => {
  const h = harness();
  h.deps.inspectComputerTargetBinding = async () => { h.ledger.inspect += 1; return FAILED; };

  const result = await budgeted(h.recover(h.context, 'computer_click', h.failure), 'recover null after exhaustion', 1200);

  assert.equal(result, null, ':135 交回 null，交给调用方 stop');
  assert.deepEqual(attemptsOf(h.ledger), [1, 2]);
  assert.equal(h.ledger.defer, 1, '确实问过 defer，只是它拒绝了');
});


// ── :77/:85 TTL 从枚举「起始」时刻算，不是结束时刻 ─────────────────────────────────────
// 慢往返会把「从结束算」这条变异体藏住：枚举本身花掉 600ms，第一次结束后 200ms 再调，
// 按起始算已过 800ms（>750 必须重枚举），按结束算才 200ms（<750 会误命中）。
// 时钟注入（只换 Date.now），不真等 600ms；往返次数是模块外可观测的账。
test('getInspectableWindowSources measures the TTL from the enumeration start, not its end', async () => {
  await withClock(async (clock) => {
    const { h, ledger } = cacheHarness();
    const enumerate = h.deps.desktopCapturer.getSources;
    const startedAt = clock.now;
    h.deps.desktopCapturer.getSources = async () => {
      const sources = await enumerate();
      clock.now += 600; // 真机上这一趟要 400-560ms；这里只推进注入的时钟
      return sources;
    };

    const first = await budgeted(h.api.getInspectableWindowSources(), 'slow enumeration');
    assert.equal(ledger.conv, 1, '第一次必须真枚举');
    assert.equal(first.sourcesCached, false, '未命中在日志里记成 0');
    assert.equal(clock.now, startedAt + 600, '夹具自检：这次枚举结束于起始 +600ms');

    clock.now = startedAt + 800; // 第一次刚结束约 200ms
    const second = await budgeted(h.api.getInspectableWindowSources(), 'ttl from enumeration start');

    assert.equal(ledger.conv, 2,
      ':85 的 startedAtMs 必须在 await 之前取 —— 按结束时刻算会把这 800ms 当成 200ms 而误命中');
    assert.equal(second.sourcesCached, false, '重枚举的那一次不许自报命中');
    assert.equal(second[0].name, '窗口2', '交回的必须是新枚举的列表');
  });
});

// ── 原生窗口枚举的接线（perf）：先问常驻 powershell 助手，拿不到才回退 desktopCapturer ────
// 判据只有两边各自的调用次数和交给隐私门的数组：原生命中时 Electron 一趟都不许付；原生返回 null 或抛错时
// 正好回退一趟；TTL 命中时两边都不许再跑。原生行是冻结数组，模块必须拷一份再用 —— 原数组一字不动。
const NATIVE_ROWS = Object.freeze([
  Object.freeze({ id: 'window:68001:0', name: '记事本', display_id: '' }),
  Object.freeze({ id: 'window:68002:0', name: '微信', display_id: '' }),
]);

// 原生桩自己也记账：produce 抛错代表「原生路径炸了」，那种情况同样必须回退。
function nativeCacheHarness(produce) {
  const { h, ledger } = cacheHarness();
  ledger.native = 0;
  h.deps.nativeWindowList = {
    listWindowRows: async () => {
      ledger.native += 1;
      return produce();
    },
  };
  return { h, ledger };
}

test('getInspectableWindowSources takes the native rows and pays no capturer round trip', async () => {
  await withClock(async () => {
    const { h, ledger } = nativeCacheHarness(() => NATIVE_ROWS);

    const rows = await budgeted(h.api.getInspectableWindowSources(), 'native first');

    assert.equal(ledger.native, 1, '应当先问原生枚举器一次');
    assert.equal(ledger.conv, 0, '原生命中时一趟 desktopCapturer 往返都不许付');
    assert.equal(ledger.gate, 1, '原生行同样要过隐私门，一次都不许省');
    assert.deepEqual(ledger.gateInputs, [[
      { id: 'window:68001:0', name: '记事本' },
      { id: 'window:68002:0', name: '微信' },
    ]], '门拿到的必须就是原生那两行（id 已落在 Electron 的 HWND 空间）');
    assert.deepEqual(rows, [
      { id: 'window:68001:0', name: '记事本', displayId: '' },
      { id: 'window:68002:0', name: '微信', displayId: '' },
    ], 'display_id 空串一路穿到下游：产品靠几何自己算显示，原生版不许桥接编号');
    assert.equal(rows.sourcesNative, true, '原生那一次要在诊断里自报 sourcesNative');
    assert.equal(rows.sourcesCached, false, '未命中照旧记成 0');
    assert.equal(Object.isFrozen(rows), true);
    assert.equal(Object.prototype.propertyIsEnumerable.call(rows, 'sourcesNative'), false,
      '非枚举：不进 JSON，也不该被 deepEqual 之外的断言看见');
    assert.equal(NATIVE_ROWS.length, 2,
      'sources.length = 0 只能清掉模块自己那份拷贝 —— 清冻结的原生数组在严格模式下会抛');
  });
});

test('getInspectableWindowSources falls back to the capturer exactly once when native yields nothing', async () => {
  const producers = [
    ['returns null', () => null],
    ['returns an empty list', () => []],
    ['throws', () => { throw Error('native boom'); }],
  ];
  for (const [name, produce] of producers) {
    await withClock(async () => {
      const { h, ledger } = nativeCacheHarness(produce);

      const rows = await budgeted(h.api.getInspectableWindowSources(), 'native ' + name);

      assert.equal(ledger.native, 1, '原生路径必须真的被试过（' + name + '）');
      assert.equal(ledger.conv, 1, '原生 ' + name + ' 时必须回退 Electron，且只调一次');
      assert.deepEqual(rows, [{ id: 'window:1:1', name: '窗口1', displayId: '7' }],
        '回退拿到的仍是 Electron 那一批（原生抛错不许冒泡成拒绝）');
      assert.equal(rows.sourcesNative, false, '回退的那一次 sourcesNative 必须是 false');
    });
  }
});

test('native rows still face the real privacy gate: a protected title aborts the read', async () => {
  // 真门（不是桩）：只提供 selectInspectableWindowSources 实际会取值的那几个 deps，其余按需不碰。
  const { createComputerInputSupport } = require('./computer-input-support');
  const { findBlockedWindowSource } = require('./screen-privacy-guard');
  const { parseWindowSourceHandle } = require('./windows-uia');
  const support = createComputerInputSupport({
    findBlockedWindowSource,
    preferences: {},
    mainWindow: null,
    petWindow: null,
    computerOverlay: { windows: () => [] },
    getWindowHandleString: () => null,
    parseWindowSourceHandle,
  });
  const { h, ledger } = nativeCacheHarness(() => Object.freeze([
    Object.freeze({ id: 'window:68003:0', name: '记事本', display_id: '' }),
    Object.freeze({ id: 'window:68004:0', name: '微信支付密码', display_id: '' }),
  ]));
  h.deps.selectInspectableWindowSources = support.selectInspectableWindowSources;

  await assert.rejects(budgeted(h.api.getInspectableWindowSources(), 'native blocked'),
    /检测到受保护窗口；为保护隐私，暂不读取任何应用控件。/u,
    '原生行也必须过同一道门：受保护关键词照旧整批拒绝');

  assert.equal(ledger.native, 1);
  assert.equal(ledger.conv, 0, '拒绝发生在隐私门，不是回退处 —— 原生结果不许绕过门');
});

test('a TTL hit calls neither the native helper nor the capturer again', async () => {
  await withClock(async (clock) => {
    const { h, ledger } = nativeCacheHarness(() => NATIVE_ROWS);
    const first = await budgeted(h.api.getInspectableWindowSources(), 'native first');
    clock.now += 10;
    const second = await budgeted(h.api.getInspectableWindowSources(), 'native cached');

    assert.equal(ledger.native, 1, 'TTL 内命中不许再问原生助手：问一次就是一次进程往返');
    assert.equal(ledger.conv, 0, '命中也不许回退去付 Electron 那一趟');
    assert.equal(second.sourcesCached, true);
    assert.equal(second.sourcesNative, false, '命中那一次没有真枚举，sourcesNative 必须是 false');
    assert.deepEqual(second, first, '命中交回的仍是同一批可读条目');
  });
});

test('the injected native list may also be a factory, and a factory that throws still falls back', async () => {
  await withClock(async () => {
    const { h, ledger } = cacheHarness();
    let built = 0;
    h.deps.nativeWindowList = () => {
      built += 1;
      return { listWindowRows: async () => NATIVE_ROWS };
    };

    const rows = await budgeted(h.api.getInspectableWindowSources(), 'native factory');

    assert.equal(built, 1, '惰性单例那种工厂形态同样要能注入');
    assert.equal(ledger.conv, 0, '工厂交回原生行时 Electron 一趟都不许付');
    assert.equal(rows.sourcesNative, true);

    const broken = cacheHarness();
    broken.h.deps.nativeWindowList = () => { throw Error('factory boom'); };
    const fellBack = await budgeted(broken.h.api.getInspectableWindowSources(), 'native factory throw');

    assert.equal(broken.ledger.conv, 1, '工厂自己抛错也只等于「回退」，不许冒泡成拒绝');
    assert.equal(fellBack.sourcesNative, false);
  });
});

// ── vm 切片契约：本模块的源码会被十个用例直接塞进 vm.runInContext 执行 ──────────────────────
// 那些沙箱里没有 require、没有 path、没有 __dirname，也没有 process.resourcesPath。
// 这条用例只读源码、不执行：锁死「以后别再把 require 或路径解析塞回模块」。
test('the recovery module stays vm-slice safe: zero require and no script path resolution', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, 'computer-observation-recovery.js'), 'utf8');
  // 只留代码行：注释里提到这些名字是给后来人看的契约说明，不算依赖。
  const code = source.split('\n').filter((line) => !/^\s*\/\//u.test(line)).join('\n');
  assert.equal(/(^|[^.\w])require\s*\(/u.test(code), false,
    '这个模块被 vm 切片执行，沙箱里没有 require：一行 require 就足以让整片 vm 用例 ReferenceError');
  assert.equal(code.includes('__dirname'), false,
    'vm 沙箱里没有 __dirname：脚本路径只由 deps 注入，模块自己不许解析');
  assert.equal(code.includes('resourcesPath'), false,
    '打包版脚本路径由 main.js 解析（powershell.exe 读不了 app.asar），模块里不许再碰');
  assert.equal(code.includes('createNativeWindowList'), false,
    '模块不许自己造枚举器实例：那需要 require，而 vm 沙箱里没有');
  assert.equal(code.includes('native-window-list'), false, '模块不许引用 native-window-list');
  // process 只允许既有 TTL 开关 process.env.WHALE_SOURCES_CACHE_MS（缓存语义一个字都不许动），
  // 其余任何 process.* 在那个沙箱里都等于 ReferenceError。
  const processUses = [...new Set(code.match(/process\.[A-Za-z]+(\.[A-Za-z_]+)?/gu) || [])];
  assert.deepEqual(processUses, ['process.env.WHALE_SOURCES_CACHE_MS'],
    'vm 沙箱里没有 process：只留既有 TTL 环境开关，不要再新增 process 依赖');
});

test('a deps view with no native list at all still falls back quietly', async () => {
  const { h, ledger } = cacheHarness();
  delete h.deps.nativeWindowList;

  const rows = await budgeted(h.api.getInspectableWindowSources(), 'no native dep');

  assert.equal(ledger.conv, 1, '没注入原生枚举器只等于「这台机器没有」：直接走 Electron，且只走一次');
  assert.equal(rows.sourcesNative, false);
  assert.deepEqual(rows, [{ id: 'window:1:1', name: '窗口1', displayId: '7' }],
    '缺省注入时交回的必须还是 Electron 那一批，行为与接线前逐字一致');
});
