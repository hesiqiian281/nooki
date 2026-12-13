'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const {
  CAPTURE_STATUS,
  MAX_PNG_BYTES,
  createComputerWindowCaptureNative,
} = require('./computer-window-capture-native');

// 这条 API 名在 desktop/ 下的任何 JavaScript 里都不许出现字面量：唯一的实现位置是
// windows-input.ps1。测试自己也遵守这条，字面量在这里拼出来。
const WINDOW_PAINT_API = 'Print' + 'Window';
const SCREEN_READ_APIS = ['BitBlt', 'CopyFromScreen', 'GetDC(IntPtr.Zero)'];

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) { value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; }
    table[index] = value;
  }
  return table;
})();

function crc32(buffer) {
  let value = -1;
  for (let index = 0; index < buffer.length; index += 1) { value = CRC_TABLE[(value ^ buffer[index]) & 0xff] ^ (value >>> 8); }
  return (value ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

// 真 PNG：IHDR + deflate 后的扫描行 + IEND，尺寸写在头里，客户端只能按头校验。
function makePng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const offset = row * stride + 1 + column * 3;
      raw[offset] = (row * 7 + column * 3) & 0xff;
      raw[offset + 1] = (row * 11) & 0xff;
      raw[offset + 2] = (column * 13) & 0xff;
    }
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeSinkDir(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-window-capture-'));
  t.after(() => { fs.rmSync(directory, { recursive: true, force: true }); });
  return directory;
}

const OK_RECEIPT = Object.freeze({
  ok: true,
  status: 'ok',
  width: 40,
  height: 30,
  bytes: 0,
  windowRect: { x: 10, y: 20, width: 120, height: 100 },
  clientRect: { x: 30, y: 50, width: 40, height: 30 },
});

function buildHarness(options = {}) {
  const frame = options.frame === undefined ? makePng(OK_RECEIPT.width, OK_RECEIPT.height) : options.frame;
  const calls = [];
  const workerRequest = async (payload, transport) => {
    calls.push({ payload, transport });
    if (options.onCall) { return options.onCall(payload, transport); }
    if (frame) { fs.writeFileSync(payload.capturePath, frame); }
    return options.receipt === undefined
      ? { ...OK_RECEIPT, bytes: frame ? frame.length : 0 }
      : options.receipt;
  };
  const capture = createComputerWindowCaptureNative({ workerRequest });
  return { capture, calls, frame, workerRequest };
}

const ALLOWED_RESULT_KEYS = ['base64', 'bytes', 'clientRect', 'height', 'ok', 'status', 'width', 'windowRect'];

test('capture returns a verified client-area frame and removes its sink', async (t) => {
  const sinkDir = makeSinkDir(t);
  const harness = buildHarness();
  const result = await harness.capture.captureWindowFrame({ windowHandle: 6293952, expectedProcessId: 5732, sinkDir });

  assert.equal(result.ok, true);
  assert.equal(result.status, CAPTURE_STATUS.ok);
  assert.deepEqual(Object.keys(result).sort(), ALLOWED_RESULT_KEYS);
  assert.equal(result.width, 40);
  assert.equal(result.height, 30);
  assert.equal(result.bytes, harness.frame.length);
  assert.deepEqual(result.clientRect, { x: 30, y: 50, width: 40, height: 30 });
  assert.deepEqual(result.windowRect, { x: 10, y: 20, width: 120, height: 100 });
  assert.ok(Buffer.from(result.base64, 'base64').equals(harness.frame));

  assert.equal(harness.calls.length, 1);
  const { payload, transport } = harness.calls[0];
  assert.equal(payload.mode, 'capture');
  assert.equal(payload.windowHandle, '6293952');
  assert.equal(payload.expectedProcessId, 5732);
  assert.match(path.basename(payload.capturePath), /^[0-9a-f]{32}\.png$/);
  assert.equal(path.dirname(payload.capturePath), sinkDir);
  assert.equal(transport.isInputAction, false);
  assert.equal(fs.existsSync(payload.capturePath), false);
});

test('worker failures map onto the closed status set and never carry a frame', () => {
  const cases = [
    ['target_invalid', CAPTURE_STATUS.no_window],
    ['target_closed', CAPTURE_STATUS.window_gone],
    ['target_not_visible', CAPTURE_STATUS.window_gone],
    ['target_changed', CAPTURE_STATUS.window_gone],
    ['print_failed', CAPTURE_STATUS.print_failed],
    ['empty_bitmap', CAPTURE_STATUS.empty_bitmap],
    ['too_large', CAPTURE_STATUS.too_large],
    ['helper_unavailable', CAPTURE_STATUS.not_ready],
    ['timeout', CAPTURE_STATUS.worker_failed],
    ['helper_failed', CAPTURE_STATUS.worker_failed],
    ['invalid_result', CAPTURE_STATUS.worker_failed],
    ['ready', CAPTURE_STATUS.worker_failed],
    ['', CAPTURE_STATUS.worker_failed],
  ];
  assert.equal(cases.length, 13);
  return Promise.all(cases.map(async ([status, want]) => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-window-capture-map-'));
      try {
        const harness = buildHarness({ receipt: { ok: false, status, error: status } });
        const result = await harness.capture.captureWindowFrame({ windowHandle: '6293952', sinkDir: directory });
        assert.equal(result.ok, false, `status ${status} must fail closed`);
        assert.equal(result.status, want, `status ${status} mapped to ${result.status}`);
        assert.equal(result.status === CAPTURE_STATUS.ok, false);
        assert.deepEqual(Object.keys(result).sort(), ['error', 'ok', 'status']);
        assert.equal(typeof result.error, 'string');
        assert.equal(result.error.length > 0, true);
        assert.equal(Object.prototype.hasOwnProperty.call(result, 'base64'), false);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
  }));
});

test('a rejected worker answer is read through its error code', async (t) => {
  const sinkDir = makeSinkDir(t);
  const harness = buildHarness({ receipt: { ok: false, status: 'rejected', error: 'target_closed' } });
  const result = await harness.capture.captureWindowFrame({ windowHandle: '9481', sinkDir });
  assert.equal(result.ok, false);
  assert.equal(result.status, CAPTURE_STATUS.window_gone);
});

test('an unrecognized rejected error code falls back to worker_failed', async (t) => {
  const sinkDir = makeSinkDir(t);
  const harness = buildHarness({ receipt: { ok: false, status: 'rejected', error: 'target_dpi_unavailable' } });
  const result = await harness.capture.captureWindowFrame({ windowHandle: '9481', sinkDir });
  assert.equal(result.status, CAPTURE_STATUS.worker_failed);
});

test('ok true with any status other than ok is refused', async (t) => {
  const sinkDir = makeSinkDir(t);
  for (const status of ['verified', 'ready', 'ok ', 'OK']) {
    const harness = buildHarness({ receipt: { ...OK_RECEIPT, status, bytes: 1000 } });
    const result = await harness.capture.captureWindowFrame({ windowHandle: '6293952', sinkDir });
    assert.equal(result.ok, false, `ok:true with status ${JSON.stringify(status)} must fail closed`);
    assert.equal(result.status, CAPTURE_STATUS.worker_failed);
  }
});

test('a receipt without a frame on disk is not a capture', async (t) => {
  const sinkDir = makeSinkDir(t);
  const harness = buildHarness({ frame: null, receipt: { ...OK_RECEIPT, bytes: 256 } });
  const result = await harness.capture.captureWindowFrame({ windowHandle: '6293952', sinkDir });
  assert.equal(result.ok, false);
  assert.equal(result.status, CAPTURE_STATUS.worker_failed);
});

test('byte count, png signature and header geometry are all verified', async (t) => {
  const sinkDir = makeSinkDir(t);
  const frame = makePng(40, 30);

  const truncated = buildHarness({ frame, receipt: { ...OK_RECEIPT, bytes: frame.length - 3 } });
  assert.equal((await truncated.capture.captureWindowFrame({ windowHandle: '1', sinkDir })).status, CAPTURE_STATUS.worker_failed);

  const corrupted = Buffer.from(frame);
  corrupted[1] = 0x00;
  const brokenSignature = buildHarness({ frame: corrupted, receipt: { ...OK_RECEIPT, bytes: corrupted.length } });
  assert.equal((await brokenSignature.capture.captureWindowFrame({ windowHandle: '1', sinkDir })).status, CAPTURE_STATUS.worker_failed);

  const wrongHeader = buildHarness({ frame: makePng(41, 30), receipt: { ...OK_RECEIPT, bytes: makePng(41, 30).length } });
  assert.equal((await wrongHeader.capture.captureWindowFrame({ windowHandle: '1', sinkDir })).status, CAPTURE_STATUS.worker_failed);
});

test('geometry that contradicts the receipt is refused', async (t) => {
  const sinkDir = makeSinkDir(t);
  const frame = makePng(40, 30);
  const outside = buildHarness({
    frame,
    receipt: { ...OK_RECEIPT, bytes: frame.length, clientRect: { x: 5, y: 20, width: 40, height: 30 } },
  });
  assert.equal((await outside.capture.captureWindowFrame({ windowHandle: '1', sinkDir })).status, CAPTURE_STATUS.worker_failed);

  const mismatch = buildHarness({ frame, receipt: { ...OK_RECEIPT, bytes: frame.length, clientRect: { x: 30, y: 50, width: 41, height: 30 } } });
  assert.equal((await mismatch.capture.captureWindowFrame({ windowHandle: '1', sinkDir })).status, CAPTURE_STATUS.worker_failed);

  const noWindowRect = buildHarness({ frame, receipt: { ...OK_RECEIPT, bytes: frame.length, windowRect: null } });
  assert.equal((await noWindowRect.capture.captureWindowFrame({ windowHandle: '1', sinkDir })).status, CAPTURE_STATUS.worker_failed);
});

test('an oversized frame is refused as too_large without reading the sink', async (t) => {
  const sinkDir = makeSinkDir(t);
  let reads = 0;
  const harness = buildHarness({
    receipt: { ...OK_RECEIPT, bytes: MAX_PNG_BYTES + 1 },
    frame: null,
    onCall: () => { reads += 1; return { ...OK_RECEIPT, bytes: MAX_PNG_BYTES + 1 }; },
  });
  const result = await harness.capture.captureWindowFrame({ windowHandle: '1', sinkDir });
  assert.equal(result.ok, false);
  assert.equal(result.status, CAPTURE_STATUS.too_large);
  assert.equal(reads, 1);
  assert.deepEqual(fs.readdirSync(sinkDir), []);
});

test('invalid arguments never reach the worker', async (t) => {
  const sinkDir = makeSinkDir(t);
  let calls = 0;
  const capture = createComputerWindowCaptureNative({
    workerRequest: async () => { calls += 1; return { ...OK_RECEIPT }; },
  });
  const cases = [
    [{ windowHandle: '0', sinkDir }, CAPTURE_STATUS.no_window],
    [{ windowHandle: 'abc', sinkDir }, CAPTURE_STATUS.no_window],
    [{ windowHandle: '', sinkDir }, CAPTURE_STATUS.no_window],
    [{ windowHandle: '12', sinkDir, expectedProcessId: -1 }, CAPTURE_STATUS.no_window],
    [{ windowHandle: '12', sinkDir, expectedProcessId: 1.5 }, CAPTURE_STATUS.no_window],
    [{ windowHandle: '12', sinkDir: 'relative/dir' }, CAPTURE_STATUS.worker_failed],
    [{ windowHandle: '12' }, CAPTURE_STATUS.worker_failed],
  ];
  for (const [options, expected] of cases) {
    const result = await capture.captureWindowFrame(options);
    assert.equal(result.ok, false);
    assert.equal(result.status, expected);
  }
  assert.equal(calls, 0);
});

test('a throwing transport is worker_failed', async (t) => {
  const sinkDir = makeSinkDir(t);
  const capture = createComputerWindowCaptureNative({
    workerRequest: async () => { throw new Error('spawn failed'); },
  });
  const result = await capture.captureWindowFrame({ windowHandle: '12', sinkDir });
  assert.equal(result.ok, false);
  assert.equal(result.status, CAPTURE_STATUS.worker_failed);
});

test('the status set is closed and frozen', () => {
  assert.equal(Object.isFrozen(CAPTURE_STATUS), true);
  assert.deepEqual(Object.keys(CAPTURE_STATUS).sort(), [
    'empty_bitmap', 'no_window', 'not_ready', 'ok', 'print_failed', 'too_large', 'window_gone', 'worker_failed',
  ]);
  for (const [key, value] of Object.entries(CAPTURE_STATUS)) { assert.equal(key, value); }
  assert.throws(() => { CAPTURE_STATUS.silent_ok = 'silent_ok'; }, TypeError);
  assert.equal(CAPTURE_STATUS.silent_ok, undefined);
  assert.throws(() => createComputerWindowCaptureNative({}), TypeError);
});

test('the helper source names no screen-reading api', () => {
  const source = fs.readFileSync(path.join(__dirname, 'computer-window-capture-native.js'), 'utf8');
  for (const api of SCREEN_READ_APIS) { assert.equal(source.includes(api), false, api); }
  assert.equal(source.includes(WINDOW_PAINT_API), false);
});

test('windows-input.ps1 keeps one capture site with one full-content paint and a black-frame gate', () => {
  const source = fs.readFileSync(path.join(__dirname, 'windows-input.ps1'), 'utf8');

  assert.match(source, /\[ValidateSet\('inspect', 'capture', /);
  assert.match(source, /if \(\$Mode -notin @\('inspect', 'capture', /);
  assert.match(source, /\$CapturePath = \[string\]\$req\.capturePath/);

  const paintSites = source.match(new RegExp(WINDOW_PAINT_API + '\\(', 'g')) || [];
  assert.equal(paintSites.length, 2, 'exactly one declaration and exactly one call');
  assert.match(source, new RegExp(WINDOW_PAINT_API + '\\(\\s*IntPtr hWnd, IntPtr hdc, uint flags\\)'));
  assert.match(source, new RegExp(WINDOW_PAINT_API + '\\(\\s*hWnd, hdc, 2\\)'));

  for (const api of SCREEN_READ_APIS) {
    assert.equal(source.includes(api), false, `windows-input.ps1 must not contain ${api}`);
  }

  assert.match(source, /LockBits/);
  assert.match(source, /ScanPixels/);
  assert.match(source, /if \(\$nonBlackPermille -lt 10 -or \$unique -lt 50\) \{/);
  assert.match(source, /status='empty_bitmap'/);
  // 数字字面量后面不许再跟数字：改成 838860800 这种放大十倍的写法，曾让这两条断言照样通过。
  assert.match(source, /\$script:CaptureMaxPixels = 4194304(?!\d)/);
  assert.match(source, /\$script:CaptureMaxPngBytes = 8388608(?!\d)/);

  // 抓帧这一段自己的边界：从段标题到 Invoke-CaptureWindowFrame 之后的下一个顶层 function。
  // 别用「到 Invoke-SingleRequest 为止」—— 那会把段后的焦点恢复逻辑卷进来，断言的题目就变了。
  const start = source.indexOf('# ---- Read-only window frame capture');
  const functionStart = source.indexOf('function Invoke-CaptureWindowFrame');
  const end = source.indexOf('\nfunction ', functionStart + 1);
  assert.ok(start > 0 && functionStart > start && end > functionStart, 'the capture section must end at the next top-level function');
  const body = source.slice(start, end);
  assert.match(body, /windowRect=\(Rect-Object \$windowRect\)/);
  assert.match(body, /clientRect=\(Rect-Object \$clientRect\)/);
  assert.equal(/title/i.test(body), false, 'no window text may leave through a capture');
  assert.equal(body.includes('processId'), false);
});
