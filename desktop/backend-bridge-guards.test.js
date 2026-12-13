'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

// desktop/backend-bridge.js 的四处零断言守卫：requestApi 的错误分类（:217-:220）与超时夹取（:198）、
// requestVideoUpload 的两条体积校验与请求头（:240 :244 :252 :254）、migrateAppDataDirectory 的返回形状（:189）。
// 装配照 desktop/computer-observation-recovery-guards.test.js：读模块源码 → 去掉 module.exports →
// new Function 里原样执行 → createBackendBridge(deps)。工厂体一字不动，量的是实现本身。
// fetch / AbortSignal 必须走 new Function 的形参：模块头 :17-:18 写明这两个按运行时全局直接用，
// 形参是唯一能在不碰实现文件的前提下把它们换成桩的缝（deps 里没有它们的位置）。
const source = fs.readFileSync(require.resolve('./backend-bridge'), 'utf8')
  .replace(/^module\.exports = .*;?$/mu, '');
const compileBridge = new Function('fetch', 'AbortSignal', source + '\nreturn createBackendBridge;\n');

test('actual backend exit handler preserves search/cancel terminal presentation but stops a genuinely live task', () => {
  const { EventEmitter } = require('node:events'), vm = require('node:vm');
  const start = source.indexOf("  launchedBackend.once('exit',");
  const finish = source.indexOf("  deps.log('Backend started'", start);
  assert(start >= 0 && finish > start);
  for (const status of ['search_results', 'cancelled', 'running']) {
    const backend = new EventEmitter(), published = [];
    backend.pid = 7;
    const deps = { backend, backendExitExpected: backend, backendReady: true, backendReadySince: 0,
      ownedDraftModelTransport: { backendExited() {} }, computerSemanticHost: { backendExited() {} },
      computerOwnedDraftHost: { invalidate() {} }, cancelActiveDesktopToolRequest() {}, log() {},
      computerAssistProgress: { get: () => ({ status }) }, publishComputerAssistStatus: value => published.push(value),
      scheduleBackendRecovery: () => assert.fail('test never starts recovery') };
    vm.runInNewContext(source.slice(start, finish), { launchedBackend: backend, deps });
    backend.emit('exit', 0, null);
    assert.deepEqual(published, status === 'running' ? ['uncertain'] : [], status);
    assert.equal(deps.backendReady, false); assert.equal(deps.backendExitExpected, null);
  }
});

const BASE = 'http://127.0.0.1:54321';
const TOKEN = 'tok-9f3c';

// 每个 await 都套硬预算：判据被改坏时要红在一条明确命名的失败上，不允许挂住。
async function budgeted(promise, label, ms = 2000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' exceeded ' + ms + 'ms')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

function namedError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

// ── requestApi 的 deps 视图：:193 / :203 / :221 只读这四个名字，一个不多一个不少 ──────────────
function apiHarness(respond, overrides = {}) {
  const ledger = { log: [], requests: [], timeouts: [] };
  const deps = {
    backendReady: true,
    appToken: TOKEN,
    BASE_URL: BASE,
    log: (message, detail) => { ledger.log.push({ message, detail }); },
    ...overrides,
  };
  // AbortSignal 桩：记下 :200 传进来的毫秒数就是「夹取后的 duration」，不需要真的等一秒以上。
  const abortSignal = { timeout(ms) { ledger.timeouts.push(ms); return { fromTimeoutMs: ms }; } };
  const fetchStub = (url, init) => {
    ledger.requests.push({ url, init });
    return Promise.resolve().then(() => respond(url, init));
  };
  return { bridge: compileBridge(fetchStub, abortSignal)(deps), ledger };
}

async function callApi(respond, options, label) {
  const harness = apiHarness(respond);
  const result = await budgeted(harness.bridge.requestApi('/app/api/state', options), label);
  return { result, ledger: harness.ledger };
}

// ── :218-:219 TimeoutError → timeout，且 :223 的秒数取夹取后的 duration ────────────────────
test('requestApi reports timeout for a TimeoutError and names the duration in the copy', async () => {
  const { result, ledger } = await callApi(
    () => { throw namedError('TimeoutError', 'The operation was aborted due to timeout'); },
    { timeoutMs: 5000 }, 'requestApi timeout');

  assert.deepEqual(result, {
    ok: false,
    code: 'timeout',
    error: '机器人在 5 秒内没有回话，这次请求按失败处理（没有重发）。',
  }, '超时这一支必须交出 {ok:false, code:timeout} 与按 duration 算出的秒数');
  assert.deepEqual(ledger.timeouts, [5000], 'AbortSignal.timeout 拿到的就是夹取后的 duration');
  assert.equal(ledger.requests.length, 1, 'fetch 真的被调用过一次（不是没跑）');
  assert.equal(ledger.requests[0].url, BASE + '/app/api/state', 'URL 由 BASE_URL 拼出');
  assert.deepEqual(ledger.requests[0].init.signal, { fromTimeoutMs: 5000 }, '传给 fetch 的是超时信号');
  assert.deepEqual(ledger.log, [{
    message: 'Local API request failed',
    detail: 'code=timeout route=/app/api/state message=The operation was aborted due to timeout',
  }], '日志里的 code 与 route 必须是 timeout 与本路由');
});

// ── :198 Math.max(1000, Math.min(620_000, timeoutMs)) 的三档夹取 ──────────────────────────
const clampCases = [
  ['1', 1, 1000, '1'],
  ['-5', -5, 1000, '1'],
  ['10000000', 10_000_000, 620_000, '620'],
  ['NaN', Number.NaN, 120_000, '120'],
  ['Infinity', Infinity, 120_000, '120'],
  ['the string abc', 'abc', 120_000, '120'],
  ['an omitted timeoutMs', undefined, 120_000, '120'],
];
for (const [label, timeoutMs, expectedDuration, expectedSeconds] of clampCases) {
  test('requestApi clamps ' + label + ' to ' + expectedDuration + 'ms', async () => {
    const { result, ledger } = await callApi(
      () => { throw namedError('TimeoutError', 'timed out'); },
      { timeoutMs }, 'requestApi clamp ' + label);

    assert.deepEqual(ledger.timeouts, [expectedDuration], label + '：AbortSignal.timeout 必须收到 ' + expectedDuration);
    assert.equal(result.code, 'timeout', label + '：夹取后仍然是超时这一支');
    // 文案里的秒数直接由 duration 算出：不夹取时 1ms 会写成「0 秒」、10000000ms 会写成「10000 秒」、
    // NaN 会写成「NaN 秒」，所以这一条同时钉住夹取和「秒数取自 duration」。
    assert.equal(result.error, '机器人在 ' + expectedSeconds + ' 秒内没有回话，这次请求按失败处理（没有重发）。', label);
  });
}

// ── :217-:219 取消与超时都走 AbortError，靠 requestSignal.aborted 区分 ────────────────────
test('requestApi reports cancelled when the caller signal itself aborted', async () => {
  const callerSignal = { aborted: true };
  const { result, ledger } = await callApi(
    () => { throw namedError('AbortError', 'This operation was aborted'); },
    { timeoutMs: 5000, signal: callerSignal }, 'requestApi cancelled');

  assert.deepEqual(result, { ok: false, code: 'cancelled', error: '这次请求被取消了。' },
    '调用方自己的信号已经 abort 时必须归成 cancelled，不能归成 timeout');
  assert.deepEqual(ledger.log.map(entry => entry.detail),
    ['code=cancelled route=/app/api/state message=This operation was aborted'], '日志里的 code 必须是 cancelled');
});

test('requestApi reports timeout when an AbortError lands but no caller signal aborted', async () => {
  const callerSignal = { aborted: false };
  const { result, ledger } = await callApi(
    () => { throw namedError('AbortError', 'This operation was aborted'); },
    { timeoutMs: 5000, signal: callerSignal }, 'requestApi abort without caller');

  assert.deepEqual(result, { ok: false, code: 'timeout', error: '机器人在 5 秒内没有回话，这次请求按失败处理（没有重发）。' },
    '没有调用方取消时，AbortError 只能算超时');
  assert.deepEqual(ledger.log.map(entry => entry.detail),
    ['code=timeout route=/app/api/state message=This operation was aborted'], '日志 code 必须是 timeout');
});

// ── :220 instanceof SyntaxError → bad_response（两条来源：回包不是 JSON、fetch 自己抛）──────────
test('requestApi reports bad_response when the reply body is not JSON', async () => {
  const { result, ledger } = await callApi(
    () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0'); } }),
    { timeoutMs: 5000 }, 'requestApi bad_response body');

  assert.deepEqual(result, { ok: false, code: 'bad_response', error: '机器人服务返回的内容不是有效数据，请查看状态页和日志。' },
    'response.json() 抛 SyntaxError 时必须归成 bad_response，不许降级成 backend_down');
  assert.deepEqual(ledger.log.map(entry => entry.detail), [
    'code=bad_response route=/app/api/state message=Unexpected token < in JSON at position 0',
  ], '日志里的 code 必须是 bad_response');
});

test('requestApi reports bad_response when fetch itself throws a SyntaxError', async () => {
  const { result } = await callApi(
    () => { throw new SyntaxError('Incorrect header value'); },
    { timeoutMs: 5000 }, 'requestApi bad_response fetch');

  assert.deepEqual(result, { ok: false, code: 'bad_response', error: '机器人服务返回的内容不是有效数据，请查看状态页和日志。' },
    'fetch 抛出的 SyntaxError 同样落在 :220 这一支');
});

// ── :220 其余一律 backend_down（对照组：证明上面那几支不是「所有错误都归成一个码」）──────────────
test('requestApi reports backend_down for a plain network failure', async () => {
  const { result, ledger } = await callApi(
    () => { throw new TypeError('fetch failed'); },
    { timeoutMs: 5000 }, 'requestApi backend_down');

  assert.deepEqual(result, { ok: false, code: 'backend_down', error: '连接机器人服务失败，请查看状态页和日志。' },
    '普通网络错误必须归成 backend_down');
  assert.deepEqual(ledger.log.map(entry => entry.detail),
    ['code=backend_down route=/app/api/state message=fetch failed'], '日志 code 必须是 backend_down');
});

// ── requestVideoUpload 的 deps 视图：:234-:235 :247 :254 只读这四个名字 ─────────────────────
function uploadHarness({ chunks, respond }) {
  const signal = { aborted: false, tag: 'upload-signal' };
  const ledger = { streams: [], progress: [], requests: [], streamed: [], destroys: 0 };
  const deps = {
    backendReady: true,
    appToken: TOKEN,
    BASE_URL: BASE,
    log: () => {},
    fs: {
      createReadStream(filePath, options) {
        ledger.streams.push({ filePath, options });
        return {
          destroy() { ledger.destroys += 1; },
          async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk; },
        };
      },
    },
  };
  // 假 fetch 真的把 body 读到底：volume 校验在生成器里，不读就永远触发不到。
  const fetchStub = async (url, init) => {
    const record = { url, init, chunks: [] };
    ledger.requests.push(record);
    for await (const chunk of init.body) {
      record.chunks.push(Buffer.from(chunk).toString('latin1'));
      ledger.streamed.push(Buffer.from(chunk).toString('latin1'));
    }
    return respond(record);
  };
  const abortSignal = { timeout() { throw new Error('视频上传不该自己造超时信号'); } };
  return { bridge: compileBridge(fetchStub, abortSignal)(deps), ledger, signal };
}

const OK_RESPONSE = () => ({ ok: true, status: 200, json: async () => ({ ok: true, id: 'att-1' }) });

// ── :240 超量即抛 ──────────────────────────────────────────────────────────────────
test('requestVideoUpload rejects as soon as a chunk pushes the byte count past expectedSize', async () => {
  const h = uploadHarness({ chunks: [Buffer.from('abc'), Buffer.from('defg')], respond: OK_RESPONSE });
  const onProgress = (sent, expected) => { h.ledger.progress.push([sent, expected]); };

  await assert.rejects(
    budgeted(h.bridge.requestVideoUpload('C:/clips/a.mp4', 4, { signal: h.signal, onProgress, name: 'clip.mp4' }),
      'upload over-limit'),
    { message: '视频文件在上传期间发生变化。' }, ':240 超量必须抛出这条文案');

  assert.equal(h.ledger.streams.length, 1, ':235 createReadStream 真的被调用过一次');
  assert.equal(h.ledger.streams[0].filePath, 'C:/clips/a.mp4');
  assert.equal(h.ledger.streams[0].options.highWaterMark, 1048576, '高水位必须是 1MiB');
  assert.equal(h.ledger.streams[0].options.signal, h.signal, 'signal 原样透传给读流');
  assert.equal(h.ledger.requests.length, 1, ':247 fetch 已经被进入（抛错来自上传体的读，不是压根没跑）');
  assert.deepEqual(h.ledger.streamed, ['abc'], '超量的那一块一个字节都不许发出去');
  assert.deepEqual(h.ledger.progress, [[3, 4]], ':241 只对没超量的那一块报过进度');
  assert.equal(h.ledger.destroys, 1, ':261 finally 必须 destroy 读流');
});

// ── :244 总量不符即抛 ───────────────────────────────────────────────────────────────
test('requestVideoUpload rejects when the stream ends before expectedSize bytes', async () => {
  const h = uploadHarness({ chunks: [Buffer.from('ab'), Buffer.from('c')], respond: OK_RESPONSE });
  const onProgress = (sent, expected) => { h.ledger.progress.push([sent, expected]); };

  await assert.rejects(
    budgeted(h.bridge.requestVideoUpload('C:/clips/b.mp4', 5, { signal: h.signal, onProgress, name: 'b.mp4' }),
      'upload under-limit'),
    { message: '视频文件在上传期间发生变化。' }, ':244 总量不符必须抛出同一条文案');

  assert.deepEqual(h.ledger.streamed, ['ab', 'c'], '两块都发出去了才发现总量不对');
  assert.deepEqual(h.ledger.progress, [[2, 5], [3, 5]], ':241 对两块都报了进度（证明体积校验真的在跑）');
  assert.equal(h.ledger.destroys, 1, ':261 finally 必须 destroy 读流');
});

// ── 对照组 + :252/:254 请求头逐字 ───────────────────────────────────────────────────
test('requestVideoUpload sends the exact request head when the byte count matches', async () => {
  const h = uploadHarness({ chunks: [Buffer.from('abcde')], respond: OK_RESPONSE });
  const onProgress = (sent, expected) => { h.ledger.progress.push([sent, expected]); };

  const result = await budgeted(
    h.bridge.requestVideoUpload('C:/clips/c.mp4', 5, { signal: h.signal, onProgress, name: 'a b/c d.txt' }),
    'upload exact head');

  assert.deepEqual(result, { ok: true, id: 'att-1' }, ':258-:259 ok 回包原样交出（对照组：总量对时不抛）');
  assert.deepEqual(h.ledger.progress, [[5, 5]], '刚好 5 字节时报一次进度');
  const record = h.ledger.requests[0];
  assert.equal(record.url, BASE + '/app/api/attachments', ':247 上传走 attachments 路由');
  assert.equal(record.init.method, 'POST');
  assert.equal(record.init.duplex, 'half', '流式 body 必须带 duplex:half');
  assert.equal(record.init.signal, h.signal, 'signal 原样透传给 fetch');
  assert.deepEqual(record.init.headers, {
    authorization: 'Bearer tok-9f3c',
    'content-type': 'application/octet-stream',
    'content-length': '5',
    'x-desktop-stream-video': '1',
    'x-file-name': 'a%20b%2Fc%20d.txt',
    'x-file-content-type': 'application/octet-stream',
  }, ':249-:256 六个头逐字相等；content-length 是 String(expectedSize)，文件名整体过 encodeURIComponent');
  assert.equal(record.init.headers['content-length'], String(5), ':252 content-length 由 expectedSize 得来');
  assert.equal(h.ledger.destroys, 1, ':261 成功路径也要 destroy 读流');
});

// ── :254 name.slice(0, 160) 与 encodeURIComponent 两处都钉 ─────────────────────────────
test('requestVideoUpload truncates the file name to 160 code units before encoding', async () => {
  const longName = 'A'.repeat(159) + '/tail.txt';
  const h = uploadHarness({ chunks: [Buffer.from('abcde')], respond: OK_RESPONSE });

  await budgeted(h.bridge.requestVideoUpload('C:/clips/d.mp4', 5, { signal: h.signal, onProgress: () => {}, name: longName }),
    'upload long name');

  const encoded = h.ledger.requests[0].init.headers['x-file-name'];
  assert.equal(encoded, 'A'.repeat(159) + '%2F', ':254 只取前 160 个 UTF-16 单元（第 160 个是 /）并逐字编码');
  assert.equal(encoded.length, 162, '159 个 A 加 %2F 共 162 个字符：多取或不多取都对不上');
});

test('requestVideoUpload percent-encodes a non-ASCII file name', async () => {
  const h = uploadHarness({ chunks: [Buffer.from('abcde')], respond: OK_RESPONSE });

  await budgeted(h.bridge.requestVideoUpload('C:/clips/e.mp4', 5, { signal: h.signal, onProgress: () => {}, name: '视频 .mp4' }),
    'upload non-ascii name');

  assert.equal(h.ledger.requests[0].init.headers['x-file-name'], '%E8%A7%86%E9%A2%91%20.mp4',
    ':254 非 ASCII 与空格都按 UTF-8 百分号编码，不留原字符');
});

// ── migrateAppDataDirectory 的 deps 视图 + getter/setter 写账本 ─────────────────────────
const SOURCE_REAL = 'C:/data/old#real';
const DEST_REAL = 'C:/data/new#real';
const POINTER = 'C:/data/location.json';

function migrateHarness({ dialogResponse = 1, hasWindow = true, copy = async () => {} } = {}) {
  const ledger = {
    writes: { appDataDir: [], appLog: [], preferencesPath: [] },
    sequence: [], copy: [], validate: [], stat: [], readdir: [],
    dialog: 0, stop: 0, begin: 0, flush: 0, log: [], relaunch: 0, quit: 0, startBackend: 0, publish: [],
  };
  const held = {
    appDataDir: 'C:/data/old',
    appLog: 'C:/data/old/desktop.log',
    preferencesPath: 'C:/data/old/preferences.json',
  };
  const deps = {
    // :139-:140 的 realpath 把两个位置区分开，:170 :174-:176 的实参才判得出来。
    fs: {
      realpathSync: path => (path === 'C:/data/new' ? DEST_REAL : SOURCE_REAL),
      statSync: path => { ledger.stat.push(path); return { isDirectory: () => true }; },
      readdirSync: path => { ledger.readdir.push(path); return []; },
    },
    // join 桩：写成 a + ' + ' + b 后，断言里能直接读出「拿新目录拼了哪个文件名」。
    path: { join: (...parts) => parts.join(' + ') },
    validateDataLocation: (sourceReal, destinationReal) => {
      ledger.validate.push([sourceReal, destinationReal]);
      return { unchanged: false };
    },
    dataLocationPointerPath: POINTER,
    mainWindow: hasWindow ? { isDestroyed: () => false } : null,
    dialog: {
      showMessageBox: async (window, options) => {
        ledger.dialog += 1;
        ledger.dialogTitle = options.title;
        return { response: dialogResponse };
      },
    },
    stopManagedBackend: async () => { ledger.stop += 1; ledger.sequence.push('stopManagedBackend'); return true; },
    appLogSink: {
      begin: () => {
        ledger.begin += 1;
        ledger.sequence.push('begin');
        return () => { ledger.flush += 1; ledger.sequence.push('flush'); };
      },
    },
    copyDataDirectory: async (sourceReal, destinationReal, pointer) => {
      ledger.copy.push([sourceReal, destinationReal, pointer]);
      ledger.sequence.push('copyDataDirectory');
      return copy();
    },
    log: (message, detail) => { ledger.log.push({ message, detail }); ledger.sequence.push('log'); },
    startBackend: async () => { ledger.startBackend += 1; ledger.sequence.push('startBackend'); return { ok: true, restarted: true }; },
    publishBackendState: state => { ledger.publish.push(state); ledger.sequence.push('publishBackendState'); },
    app: {
      relaunch: () => { ledger.relaunch += 1; ledger.sequence.push('relaunch'); },
      quit: () => { ledger.quit += 1; ledger.sequence.push('quit'); },
    },
  };
  // :174-:176 三个赋值各自记账：写没写、写了几次、写成了什么。
  for (const key of ['appDataDir', 'appLog', 'preferencesPath']) {
    Object.defineProperty(deps, key, {
      get: () => held[key],
      set: (value) => { ledger.writes[key].push(value); held[key] = value; },
      enumerable: true,
      configurable: true,
    });
  }
  return { bridge: compileBridge(async () => { throw new Error('migrate 不该发 HTTP 请求'); }, {})(deps), ledger, held };
}

// ── :189 成功形状 { ok: true, restarting: true } + 三个写入点的次数与实参 ───────────────────
test('migrateAppDataDirectory returns { ok: true, restarting: true } after a real copy', async () => {
  const h = migrateHarness();
  const result = await budgeted(h.bridge.migrateAppDataDirectory('C:/data/new'), 'migrate success');

  assert.deepEqual(result, { ok: true, restarting: true },
    ':189 成功路径的形状必须逐键相等（把 ok 改成 false 就红在这里）');
  assert.deepEqual(h.ledger.copy, [[SOURCE_REAL, DEST_REAL, POINTER]],
    ':170 copyDataDirectory 只调一次，实参是两个 realpath 与指针路径');
  assert.deepEqual(h.ledger.validate, [[SOURCE_REAL, DEST_REAL]], ':141 先过 validateDataLocation');
  assert.deepEqual(h.ledger.stat, [DEST_REAL], ':143 statSync 量的是新位置');
  assert.deepEqual(h.ledger.readdir, [DEST_REAL], ':145 readdirSync 量的是新位置');
  assert.deepEqual(h.ledger.writes.appDataDir, [DEST_REAL], ':174 appDataDir 恰好写一次，落在新位置');
  assert.deepEqual(h.ledger.writes.appLog, [DEST_REAL + ' + desktop.log'], ':175 appLog 由新目录拼出');
  assert.deepEqual(h.ledger.writes.preferencesPath, [DEST_REAL + ' + preferences.json'], ':176 preferencesPath 由新目录拼出');
  assert.deepEqual(h.ledger.sequence, ['stopManagedBackend', 'begin', 'copyDataDirectory', 'flush', 'log', 'relaunch', 'quit'],
    ':163-:188 的顺序：停服务 → begin → 复制 → flush → 记日志 → relaunch → quit');
  assert.equal(h.ledger.dialog, 1, ':150 有主窗口时必须弹过确认框');
  assert.equal(h.ledger.log.length, 1, ':186 迁移成功要留一行日志');
});

// ── :180-:184 复制失败：不许改三个字段，要把后端重新起来并原样抛出 ────────────────────────────
test('migrateAppDataDirectory restarts the backend and rethrows when the copy fails', async () => {
  const h = migrateHarness({ copy: async () => { throw new Error('磁盘已满'); } });

  await assert.rejects(budgeted(h.bridge.migrateAppDataDirectory('C:/data/new'), 'migrate failure'),
    { message: '磁盘已满' }, ':183 复制失败必须原样抛出');

  assert.deepEqual(h.ledger.writes.appDataDir, [], ':173 copied 为 false 时 appDataDir 一次都不许写');
  assert.deepEqual(h.ledger.writes.appLog, [], 'appLog 一次都不许写');
  assert.deepEqual(h.ledger.writes.preferencesPath, [], 'preferencesPath 一次都不许写');
  assert.equal(h.held.appDataDir, 'C:/data/old', '失败后仍停在旧目录');
  assert.equal(h.ledger.flush, 1, ':178 finally 里仍要 flush 一次');
  assert.equal(h.ledger.startBackend, 1, ':181 必须把后端重新起来');
  assert.deepEqual(h.ledger.publish, [{ ok: true, restarted: true }], ':182 发布的必须是 startBackend 的返回');
  assert.deepEqual(h.ledger.sequence, ['stopManagedBackend', 'begin', 'copyDataDirectory', 'flush', 'startBackend', 'publishBackendState']);
  assert.equal(h.ledger.relaunch, 0, '失败时不许重启应用');
  assert.equal(h.ledger.quit, 0, '失败时不许退出应用');
});

// ── :149-:161 取消：什么都不许动 ─────────────────────────────────────────────────────
test('migrateAppDataDirectory reports canceled and touches nothing when the user declines', async () => {
  const declined = migrateHarness({ dialogResponse: 0 });
  const first = await budgeted(declined.bridge.migrateAppDataDirectory('C:/data/new'), 'migrate declined');

  assert.deepEqual(first, { ok: true, canceled: true }, ':161 用户点取消时的形状');
  assert.equal(declined.ledger.dialog, 1, '确认框弹过');
  assert.equal(declined.ledger.dialogTitle, '迁移本地数据目录', ':152 弹的是迁移确认框');
  assert.deepEqual(declined.ledger.copy, [], '取消时一次都不许复制');
  assert.equal(declined.ledger.stop, 0, '取消时不许停后端');
  assert.equal(declined.ledger.begin, 0, '取消时连日志 flush 都不用开');
  assert.deepEqual(declined.ledger.writes.appDataDir, [], '取消时 appDataDir 一次都不许写');
  assert.equal(declined.ledger.relaunch, 0, '取消时不许重启应用');

  const headless = migrateHarness({ hasWindow: false });
  const second = await budgeted(headless.bridge.migrateAppDataDirectory('C:/data/new'), 'migrate headless');
  assert.deepEqual(second, { ok: true, canceled: true }, '没有主窗口时不得弹框，等同于取消');
  assert.equal(headless.ledger.dialog, 0, '没有主窗口时 showMessageBox 一次都不许调');
  assert.deepEqual(headless.ledger.copy, [], '没有主窗口时一次都不许复制');
});

// ══ :201-:202 AbortSignal.any：调用方信号必须进到在飞 HTTP 请求里 ══════════════════════════
// 判据不落在返回对象的布尔上：只问底层 fetch 收到了什么 signal、它对「调用方 abort」有没有反应。
// 装配沿用文件头 :12-:14 的 new Function('fetch','AbortSignal', …)：AbortSignal 走形参做成桩，
// 但桩里的 any 直接转发运行时的真 AbortSignal.any（组合语义是真的，不自己写一份），只有 timeout
// 换成一个永不超时的真信号 —— 预算由 :198 夹取后记进账本，一秒都不真等。
const apiOkResponse = () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });

function abortHarness(respond) {
  const ledger = { timeouts: [], anyCalls: [], anyResults: [], requests: [], abortSeen: [], log: [] };
  const caller = new AbortController();
  const timeoutController = new AbortController();
  const timeoutSignal = timeoutController.signal;
  const deps = {
    backendReady: true,
    appToken: TOKEN,
    BASE_URL: BASE,
    log: (message, detail) => { ledger.log.push({ message, detail }); },
  };
  const abortSignal = {
    // :200 的毫秒数照记，但交出去的是一个不会自己 abort 的信号：谁取消的必须分得清。
    timeout(ms) { ledger.timeouts.push(ms); return timeoutSignal; },
    any(signals) {
      ledger.anyCalls.push(signals.slice());
      const composite = AbortSignal.any(signals); // 这个文件里的真全局，不是被替换成形参的那个
      ledger.anyResults.push(composite);
      return composite;
    },
  };
  const fetchStub = (url, init) => {
    const record = { url, init };
    ledger.requests.push(record);
    return respond(record, ledger);
  };
  return { bridge: compileBridge(fetchStub, abortSignal)(deps), ledger, caller, timeoutController, timeoutSignal };
}

// 假 fetch 只在「它收到的那个 signal」abort 时失败，别的时候一直挂着（由硬预算兜住）：
// 于是「请求真的被中断」= fetch 的 promise 因为收到的 signal 而 reject，不是返回对象上的一个布尔。
function abortOnReceivedSignal(record, ledger) {
  return new Promise((_, reject) => {
    record.init.signal.addEventListener('abort', () => {
      ledger.abortSeen.push(record.init.signal);
      reject(namedError('AbortError', 'The operation was aborted'));
    }, { once: true });
  });
}

// ── :201-:202 调用方 abort → fetch 收到的信号当场 abort，请求真的被打断 ─────────────────────
test('requestApi hands fetch a signal that the caller abort actually cancels', async () => {
  const h = abortHarness(abortOnReceivedSignal);
  const reason = new Error('调用方取消了这一步');
  const pending = h.bridge.requestApi('/app/api/state', { timeoutMs: 5000, signal: h.caller.signal });
  pending.catch(() => {}); // 判据红在下面的同步断言上时，别让这个挂着的 promise 变成未处理拒绝

  assert.equal(h.ledger.requests.length, 1, ':203 fetch 真的被调用了一次（不是没走到请求）');
  const received = h.ledger.requests[0].init.signal;

  assert.notEqual(received, h.timeoutSignal,
    ':210 交给 fetch 的不能只是超时信号本身 —— 那样调用方取消打不断在飞请求，只能等 timeout');
  assert.equal(received, h.ledger.anyResults[0], ':210 fetch 拿到的是 :201-:202 组合出来的那个信号');
  assert.deepEqual(h.ledger.anyCalls, [[h.caller.signal, h.timeoutSignal]],
    ':201-:202 组合的实参必须是 [调用方信号, 超时信号]，顺序不变');
  assert.deepEqual(h.ledger.timeouts, [5000], ':200 timeout 收到的是夹取后的 duration');
  assert.equal(received.aborted, false, '还没人取消时这个信号是活的');
  assert.equal(h.timeoutSignal.aborted, false, '超时信号全程没动（预算 5 秒，一秒都不真等）');

  h.caller.abort(reason);

  assert.equal(received.aborted, true,
    '调用方 abort 之后，fetch 手里的信号必须真的 abort（7 处调用点靠这一句才断得开 HTTP 等待）');
  assert.equal(received.reason, reason, 'abort 的原因原样透传，不是另造一个 AbortError');
  assert.equal(h.timeoutSignal.aborted, false, '这一次 abort 只能来自调用方，不是超时信号自己烧掉');
  assert.deepEqual(h.ledger.abortSeen, [received], 'fetch 是在「它收到的那个信号」abort 时被打断的');

  const result = await budgeted(pending, 'requestApi caller abort');
  assert.deepEqual(result, { ok: false, code: 'cancelled', error: '这次请求被取消了。' },
    ':217-:225 调用方取消要归成 cancelled（不是 timeout、不是 backend_down）');
  assert.deepEqual(h.ledger.log, [{ message: 'Local API request failed',
    detail: 'code=cancelled route=/app/api/state message=The operation was aborted' }], ':221 日志里的 code 必须是 cancelled');
});

// ── 对照组：没有调用方信号时 :202 走 requestSignal || timeoutSignal，超时信号本身会被交出去 ────
// 有了这一条，上面那个 notEqual 才有信息量：它证明「不等于超时信号」不是恒真的废话。
test('requestApi falls back to the timeout signal when no caller signal is given', async () => {
  const h = abortHarness(() => Promise.resolve(apiOkResponse()));

  const result = await budgeted(h.bridge.requestApi('/app/api/state', { timeoutMs: 5000 }), 'requestApi no caller signal');

  assert.deepEqual(result, { ok: true }, ':213 成功回包原样交出');
  assert.equal(h.ledger.requests[0].init.signal, h.timeoutSignal, ':202 没有调用方信号时交给 fetch 的就是超时信号');
  assert.deepEqual(h.ledger.anyCalls, [], '没有调用方信号时不该走 AbortSignal.any');
  assert.deepEqual(h.ledger.timeouts, [5000], '夹取后的 duration 仍然进入 timeout');
});

for (const [label, overrides] of [
  ['backend is not ready', { backendReady: false }],
  ['app token is empty', { appToken: '' }],
  ['both prerequisites are missing', { backendReady: false, appToken: '' }],
]) {
  test('requestApi refuses before fetch and timeout allocation when ' + label, async () => {
    const h = apiHarness(() => { throw Error('fetch must not run'); }, overrides);
    assert.deepEqual(await h.bridge.requestApi('/app/api/state', { timeoutMs: 5000 }), {
      ok: false, code: 'backend_down', error: '机器人服务还没有启动完成。',
    });
    assert.deepEqual(h.ledger.requests, [], 'an unready backend must receive no authenticated request');
    assert.deepEqual(h.ledger.timeouts, [], 'an early refusal must not allocate a timeout');
    assert.deepEqual(h.ledger.log, [], 'a missing prerequisite is not a failed network request');
  });
}

test('requestApi preserves caller cancellation when AbortSignal.any is unavailable', async () => {
  const caller = new AbortController(), timeout = new AbortController();
  const requests = [], durations = [];
  const bridge = compileBridge((url, init) => {
    requests.push({ url, init });
    return new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(namedError('AbortError', 'caller stopped')), { once: true });
    });
  }, { timeout(ms) { durations.push(ms); return timeout.signal; } })({
    backendReady: true, appToken: TOKEN, BASE_URL: BASE, log() {},
  });
  const pending = bridge.requestApi('/app/api/state', { signal: caller.signal, timeoutMs: 5000 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.signal, caller.signal, 'legacy fallback must not discard the caller signal');
  caller.abort();
  assert.deepEqual(await budgeted(pending, 'legacy caller cancellation'), {
    ok: false, code: 'cancelled', error: '这次请求被取消了。',
  });
  assert.equal(timeout.signal.aborted, false);
  assert.deepEqual(durations, [5000]);
  // This characterizes caller cancellation only. The legacy branch forwards one signal,
  // so it does not also prove timeout propagation; supported runtimes use AbortSignal.any.
});
