'use strict';

// 原生抓帧快路（B4）的接线测试：只跑纯函数与注入的假依赖。
// 不 require('electron')、不 spawn powershell —— workerRequest 是假的，它只做一件事：
// 把真 PNG 字节（签名 + IHDR）写进 payload.capturePath，回一条与 windows-input.ps1 capture 同形的回执。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const zlib = require('node:zlib');

const { resolveClientCropRect } = require('./computer-geometry');
const { createComputerScriptBridge } = require('./computer-script-bridge');
const { createComputerWindowCapture } = require('./computer-window-capture');
const { createComputerWindowCaptureNative } = require('./computer-window-capture-native');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WINDOW_ID = 'window:1:0';
const WINDOW_RECT = { x: 10, y: 20, width: 800, height: 600 };
const CLIENT_RECT = { x: 10, y: 60, width: 800, height: 560 };

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function makePng(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height, 0x40);
  for (let y = 0; y < height; y += 1) raw[y * stride] = 0;
  return Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))]);
}

function pngSize(bytes) {
  if (!bytes || bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

// 伪图像：只需要 getSize/isEmpty/crop 三个方法，dataUrl 里带上来源与尺寸，便于断言是哪一份像素。
function pseudoImage(width, height, source) {
  return {
    source,
    getSize: () => ({ width, height }),
    isEmpty: () => false,
    crop: (rect) => pseudoImage(rect.width, rect.height, source + ':crop'),
    getBitmap: () => Buffer.alloc(Math.max(1, width * height * 4), 0x7f),
  };
}

function harness(t, options = {}) {
  const sinkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-native-wiring-'));
  t.after(() => fs.rmSync(sinkDir, { recursive: true, force: true }));
  const windowRect = options.windowRect || WINDOW_RECT;
  const clientRect = options.clientRect || CLIENT_RECT;
  const state = {
    images: new Map(),
    now: options.now ?? 1000,
    reply: options.reply || null,
    warm: options.warm ?? true,
    workerCalls: [],
    sinks: [],
    sourceRequests: [],
    cropCalls: [],
    afterSources: null,
    logs: [],
  };
  // 假 workerRequest：真写 PNG 到 capturePath，回执与 ps1 的 capture 模式同形（clientRect 必须等于帧尺寸）。
  const workerRequest = async (payload) => {
    state.workerCalls.push({ mode: payload.mode, windowHandle: payload.windowHandle,
      expectedProcessId: payload.expectedProcessId, capturePath: payload.capturePath });
    state.sinks.push(payload.capturePath);
    if (state.reply) return state.reply(payload);
    const frame = makePng(clientRect.width, clientRect.height);
    fs.writeFileSync(payload.capturePath, frame);
    return { ok: true, status: 'ok', width: clientRect.width, height: clientRect.height, bytes: frame.length,
      windowRect: { ...windowRect }, clientRect: { ...clientRect } };
  };
  const emptyThumb = { getSize: () => ({ width: 0, height: 0 }), isEmpty: () => true };
  // 屏幕兜底要一块能裁的整屏缩略图：整窗落在屏内 → 不补边，直接 return { ok:true, image: region }。
  const screenThumb = options.emptyScreen ? emptyThumb : Object.assign(pseudoImage(1920, 1080, 'screen'),
    { crop: (rect) => pseudoImage(rect.width, rect.height, 'screen') });
  const deps = {
    now: () => state.now,
    computerOverlay: { withoutDecoration: (operation) => operation() },
    computerV2Entry: { isGrantCurrent: () => true },
    systemScreenLocked: false,
    quitting: false,
    screenAnalysisRequestInProgress: false,
    screenCaptureInProgress: false,
    screenCaptureEpoch: 0,
    log: (...args) => state.logs.push(args.join(' ')),
    screen: { dipToScreenRect: (_window, rect) => rect,
      getAllDisplays: () => [{ id: '1', bounds: { x: 0, y: 0, width: 1920, height: 1080 } }] },
    desktopCapturer: {
      getSources: async (request) => {
        state.sourceRequests.push({ types: request.types.join(','), width: request.thumbnailSize.width });
        if (request.types.includes('screen')) return [{ id: 'screen:1:0', thumbnail: screenThumb }];
        if (options.emptyWindowThumb) return [{ id: WINDOW_ID, name: 'fixture', display_id: '1', thumbnail: emptyThumb }];
        return [{ id: WINDOW_ID, name: 'fixture', display_id: '1',
          thumbnail: pseudoImage(windowRect.width, windowRect.height, 'window') }];
      },
    },
    getComputerDisplaySnapshot: () => [{ id: '1', bounds: { x: 0, y: 0, width: 1920, height: 1080 } }],
    normalizeDisplayFingerprint: () => ({ displays: '1' }),
    getInspectableWindowSources: async () => [{ id: WINDOW_ID, name: options.sourceName || 'fixture', displayId: '1' }],
    parseWindowSourceHandle: () => '1',
    sameDisplayFingerprint: () => true,
    sameClientDipSize: () => true,
    runWindowsInputScript: async (mode) => (mode === 'inspect'
      ? { ok: true, foreground: true, processId: 7, dpi: 96,
        display: { rect: { x: 0, y: 0, width: 1920, height: 1080 } },
        windowRect: { ...windowRect }, clientRect: { ...clientRect } }
      : { ok: true }),
    resolveNativeDisplayId: () => '1',
    readComputerWindowLease: async () => null,
    readWindowAppIdentity: async () => null,
    computerEmptyThumbSources: new Map(),
    nativeImage: {
      createFromBuffer: (bytes) => {
        const size = pngSize(Buffer.from(bytes));
        if (!size) return { getSize: () => ({ width: 0, height: 0 }), isEmpty: () => true, source: 'unreadable' };
        return pseudoImage(size.width, size.height, 'sink');
      },
      createFromDataURL: (dataUrl) => state.images.get(dataUrl) || null,
      createFromBitmap: (_buffer, options) => pseudoImage(options?.width || 1, options?.height || 1, 'bitmap'),
    },
    encodeComputerObservation: (image) => {
      const size = image?.getSize?.();
      if (!size?.width || !size?.height) return null;
      const observation = { dataUrl: 'data:image/jpeg;base64,' + Buffer.from(`frame:${image.source}:${size.width}x${size.height}`).toString('base64'),
        imageWidth: size.width, imageHeight: size.height, bytes: size.width * size.height };
      state.images.set(observation.dataUrl, image);
      return observation;
    },
    // 与 desktop/main.js:2047 的 cropComputerObservationToClient 同构，用的是真 resolveClientCropRect：
    // 恒等桩会把「客户区帧被二次裁剪」这条缺陷整个遮住。
    cropComputerObservationToClient: (observation, windowRect, clientRect) => {
      state.cropCalls.push({ imageWidth: observation.imageWidth, imageHeight: observation.imageHeight,
        clientWidth: clientRect?.width, clientHeight: clientRect?.height, windowWidth: windowRect?.width });
      const crop = resolveClientCropRect({ windowRect, clientRect,
        imageWidth: observation.imageWidth, imageHeight: observation.imageHeight });
      if (!crop) return observation;
      const image = deps.nativeImage.createFromDataURL(observation.dataUrl);
      if (!image || image.isEmpty()) return observation;
      const size = image.getSize();
      if (size.width !== observation.imageWidth || size.height !== observation.imageHeight) return observation;
      return deps.encodeComputerObservation(image.crop(crop)) || observation;
    },
    createComputerTargetBinding: ({ source, inspection, imageWidth, imageHeight }) => ({
      sourceId: source.id, handle: '1', title: source.name, processId: inspection.processId,
      displayId: source.displayId, dpi: inspection.dpi, windowRect: inspection.windowRect,
      clientRect: inspection.clientRect, imageWidth, imageHeight,
    }),
    resolveCaptureMapping: () => ({ kind: 'client', scaleX: 1, scaleY: 1 }),
    resolveOwnedPopupCaptureMapping: () => ({ kind: 'popup', scaleX: 1, scaleY: 1 }),
    publishComputerGeometryDiagnostics: () => {},
    describeComputerTargetDrift: () => ({ ok: true }),
    logComputerTargetReanchor: () => {},
    logComputerTargetDisplayReanchor: () => {},
    inspectComputerTargetBinding: async (_binding, inspection = {}) => {
      // 深拷贝：模块的 finally 会 sources.length = 0，存引用会当场变成空数组。
      state.afterSources = inspection.windowSources ? inspection.windowSources.map((row) => ({ ...row })) : null;
      return { ok: true };
    },
    getDisplayOptions: async () => [],
    computerInputWorkerWarm: () => state.warm,
    computerWindowCaptureSinkDir: sinkDir,
    computerWindowCaptureNative: options.withNative === false ? undefined : createComputerWindowCaptureNative({ workerRequest }),
  };
  const capture = createComputerWindowCapture(deps);
  return { deps, state, capture, sinkDir };
}

function describeFailure(run, state) {
  return JSON.stringify({ status: run.status, error: run.error, logs: state.logs });
}

function timingLine(state) {
  return state.logs.find((text) => text.startsWith('Computer capture timing')) || '';
}

function runObservation(h, extra = {}) {
  return h.capture.captureComputerWindowObservationRaw(WINDOW_ID, { resourceGrant: {}, ...extra });
}

test('in a warm worker the fast path replaces the thumbnail getSources and keeps the observation shape', async (t) => {
  const electron = harness(t, { withNative: false });
  const electronRun = await runObservation(electron);
  assert.equal(electronRun.ok, true);
  assert.equal(electron.state.sourceRequests.length, 1);
  assert.equal(electron.state.workerCalls.length, 0);
  assert.equal(electron.state.cropCalls[0].imageWidth, WINDOW_RECT.width);

  const native = harness(t);
  const nativeRun = await runObservation(native);
  assert.equal(nativeRun.ok, true);
  // 快路命中 ⇒ 缩略图那一次 getSources 根本不发生。
  assert.equal(native.state.sourceRequests.length, 0);
  assert.equal(native.state.workerCalls.length, 1);
  assert.equal(native.state.workerCalls[0].mode, 'capture');
  // 同形：字段集合、client 裁剪语义、dpi/尺寸来源都与 Electron 路径一致。
  assert.deepEqual(Object.keys(nativeRun.observation).sort(), Object.keys(electronRun.observation).sort());
  assert.match(nativeRun.observation.dataUrl, /^data:image\/jpeg;base64,/);
  assert.equal(nativeRun.observation.imageWidth, electronRun.observation.imageWidth);
  assert.equal(nativeRun.observation.imageHeight, electronRun.observation.imageHeight);
  // 快路帧已经是客户区帧：它一次裁剪都不走（走了就是二次裁剪），尺寸直接等于 clientRect。
  assert.equal(native.state.cropCalls.length, 0);
  assert.equal(nativeRun.observation.imageWidth, CLIENT_RECT.width);
  assert.equal(nativeRun.observation.imageHeight, CLIENT_RECT.height);
  assert.equal(electron.state.cropCalls[0].clientWidth, electronRun.observation.imageWidth);
  assert.deepEqual(nativeRun.binding.windowRect, electronRun.binding.windowRect);
  assert.deepEqual(nativeRun.binding.clientRect, electronRun.binding.clientRect);
  assert.equal(nativeRun.binding.dpi, electronRun.binding.dpi);
  assert.deepEqual(nativeRun.mapping, electronRun.mapping);
  // 计时键分工：Electron 三段在快路命中时保持 0，快路自己记 nativeCapture/nativeStatus。
  const line = timingLine(native.state);
  assert.match(line, /windowThumb=0ms/);
  assert.match(line, /thumbFetch=0ms/);
  assert.match(line, /thumbEncode=0ms/);
  assert.match(line, /client=-?\d+,-?\d+ \d+x\d+; nativeCapture=\d+ms; nativeStatus=ok; sourcesCached=0/,
    '抓图日志末尾要自报这趟枚举有没有吃缓存（这里喂的是普通数组，所以只能是 0）');
  // afterCapture 复用一份等价的最小源清单，不再枚举缩略图。
  assert.equal(native.state.sourceRequests.length, 0);
  assert.deepEqual(native.state.afterSources, [{ id: WINDOW_ID, name: 'fixture', display_id: '1' }]);
  // 落点是快路自生成的 32hex 名字，读完即删。
  assert.equal(native.state.sinks.length, 1);
  assert.equal(path.dirname(native.state.sinks[0]), native.sinkDir);
  assert.match(path.basename(native.state.sinks[0]), /^[0-9a-f]{32}\.png$/);
  assert.equal(fs.existsSync(native.state.sinks[0]), false);
});

test('every non-ok fast path falls back to the Electron path byte for byte, once', async (t) => {
  const baseline = await runObservation(harness(t, { withNative: false }));
  const failures = [
    ['window_gone', { ok: false, status: 'rejected', error: 'target_closed' }],
    ['empty_bitmap', { ok: false, status: 'empty_bitmap' }],
    ['worker_failed', { ok: false, status: 'worker_failed' }],
    ['timeout', { ok: false, status: 'timeout', uncertain: false }],
  ];
  for (const [label, reply] of failures) {
    const h = harness(t, { reply: () => reply });
    const run = await runObservation(h);
    assert.equal(run.ok, true, label);
    assert.equal(JSON.stringify(run.observation), JSON.stringify(baseline.observation), label);
    assert.equal(JSON.stringify(run.binding), JSON.stringify(baseline.binding), label);
    assert.equal(JSON.stringify(run.mapping), JSON.stringify(baseline.mapping), label);
    assert.equal(h.state.workerCalls.length, 1, label);
    assert.equal(h.state.sourceRequests.length, 1, label);
    // bridge 的 timeout 回执在 native 的闭集里落到 worker_failed，别的三个码原样保留。
    assert.match(timingLine(h.state), new RegExp('nativeStatus=' + (label === 'timeout' ? 'worker_failed' : label)), label);
  }
});

test('a cold worker gate never reaches the native worker', async (t) => {
  const h = harness(t, { warm: false });
  const run = await runObservation(h);
  assert.equal(run.ok, true);
  assert.equal(h.state.workerCalls.length, 0);
  assert.equal(h.state.sourceRequests.length, 1);
  assert.match(timingLine(h.state), /nativeCapture=0ms; nativeStatus=skipped_cold/);
});

test('probe frames and cached empty-thumbnail frames never try the fast path', async (t) => {
  const probe = harness(t);
  const probeRun = await runObservation(probe, { probe: true });
  assert.equal(probeRun.ok, true, describeFailure(probeRun, probe.state));
  assert.equal(probe.state.workerCalls.length, 0);
  assert.match(timingLine(probe.state), /nativeStatus=skipped_probe/);
  assert.equal(probe.state.sourceRequests[0].width, 0);

  const cached = harness(t, { now: 2000 });
  cached.deps.computerEmptyThumbSources.set(WINDOW_ID, { name: 'fixture', at: 1900 });
  const cachedRun = await runObservation(cached);
  assert.equal(cachedRun.ok, true);
  assert.equal(cached.state.workerCalls.length, 0);
  assert.match(timingLine(cached.state), /nativeStatus=skipped_probe/);
  assert.equal(cached.state.sourceRequests[0].width, 0);
});

test('the fast path takes expectedProcessId from the inspected binding, never from the caller', async (t) => {
  const h = harness(t);
  const run = await runObservation(h, { expectedProcessId: 999999, expectedTitle: 'fixture' });
  assert.equal(run.ok, true);
  assert.equal(h.state.workerCalls.length, 1);
  assert.equal(h.state.workerCalls[0].expectedProcessId, 7);
  assert.equal(h.state.workerCalls[0].windowHandle, '1');
  assert.equal(h.state.workerCalls.some((call) => call.expectedProcessId === 999999), false);
});

test('a popup frame never tries the fast path', async (t) => {
  const h = harness(t);
  const expectedBinding = { sourceId: WINDOW_ID, handle: '1', title: 'fixture', processId: 7, displayId: '1',
    v2Lease: { root: { handle: '2' } } };
  await runObservation(h, { expectedBinding });
  assert.equal(h.state.workerCalls.length, 0);
  assert.match(timingLine(h.state), /nativeStatus=skipped_popup/);
});

test('fast path statuses and logs never carry a path, a window title or a command line', async (t) => {
  const h = harness(t, { reply: () => ({ ok: false, status: 'rejected', error: 'target_closed' }),
    emptyWindowThumb: true, emptyScreen: true });
  const run = await runObservation(h);
  assert.equal(run.ok, false);
  assert.equal(run.status, 'capture_failed');
  assert.equal(typeof run.error, 'string');
  assert.equal(run.error.length > 0, true);
  // 失败文案与日志只能带状态与尺寸，不许带落点路径、窗口标题、命令行或 C# 助手名字。
  const surfaced = [run.status, run.error, ...h.state.logs].join('\n');
  assert.equal(surfaced.includes(h.sinkDir), false);
  assert.equal(surfaced.includes('fixture'), false);
  assert.equal(surfaced.includes('CaptureScanner'), false);
  assert.equal(/powershell/i.test(surfaced), false);
  assert.equal(/\.png/i.test(surfaced), false);
  assert.match(surfaced, /reason=source_empty/);
  assert.equal(h.state.sinks.every((sink) => sink.startsWith(h.sinkDir + path.sep)), true);
  assert.equal(h.state.sinks.every((sink) => !fs.existsSync(sink)), true);
});

test('the resident-worker warmth accessor is read-only and follows the handshake', () => {
  const slots = { worker: null };
  const api = createComputerScriptBridge({
    get computerInputWorker() { return slots.worker; },
    set computerInputWorker(next) { slots.worker = next; },
  });
  assert.deepEqual(Object.keys(api).sort(),
    ['captureScreenForDisplay', 'computerInputWorkerRequest', 'computerInputWorkerWarm', 'runUiaScript']);
  assert.equal(api.computerInputWorkerWarm(), false);
  slots.worker = { ready: false, pending: new Map() };
  assert.equal(api.computerInputWorkerWarm(), false);
  slots.worker = { ready: true, pending: new Map() };
  assert.equal(api.computerInputWorkerWarm(), true);
  assert.equal(slots.worker.ready, true);
});
test('a client-area fast-path frame is never cropped a second time', async (t) => {
  // 真机那组矩形：客户区 631x444 与整窗 647x452 只差 1.2%，落在几何容差 0.015 内 ——
  // 所以「客户区帧」要是被当成整窗帧算一次，裁剪会静默放行，把图缩成 615x436。
  const windowRect = { x: 0, y: 0, width: 647, height: 452 };
  const clientRect = { x: 8, y: 8, width: 631, height: 444 };
  const doubleCrop = resolveClientCropRect({ windowRect, clientRect,
    imageWidth: clientRect.width, imageHeight: clientRect.height });
  assert.deepEqual(doubleCrop, { x: 8, y: 8, width: 615, height: 436 });
  assert.deepEqual(resolveClientCropRect({ windowRect, clientRect,
    imageWidth: windowRect.width, imageHeight: windowRect.height }), { x: 8, y: 8, width: 631, height: 444 });

  const native = harness(t, { windowRect, clientRect });
  const nativeRun = await runObservation(native);
  assert.equal(nativeRun.ok, true);
  // 快路命中：observation 就是客户区帧本身，一次裁剪都没走。
  assert.equal(native.state.cropCalls.length, 0);
  assert.equal(native.state.workerCalls.length, 1);
  assert.equal(nativeRun.observation.imageWidth, clientRect.width);
  assert.equal(nativeRun.observation.imageHeight, clientRect.height);
  assert.deepEqual(nativeRun.binding.windowRect, windowRect);
  assert.deepEqual(nativeRun.binding.clientRect, clientRect);

  // Electron 路径的帧仍是整窗语义：必须被裁到客户区。
  const electron = harness(t, { windowRect, clientRect, withNative: false });
  const electronRun = await runObservation(electron);
  assert.equal(electronRun.ok, true);
  assert.equal(electron.state.cropCalls.length, 1);
  assert.equal(electron.state.cropCalls[0].imageWidth, windowRect.width);
  assert.equal(electronRun.observation.imageWidth, clientRect.width);
  assert.equal(electronRun.observation.imageHeight, clientRect.height);

  // 缩略图空、落到屏幕裁剪兜底的那一帧同样是整窗语义：照样裁剪，尺寸仍是 631x444。
  const region = harness(t, { windowRect, clientRect, withNative: false, emptyWindowThumb: true });
  const regionRun = await runObservation(region);
  assert.equal(regionRun.ok, true, describeFailure(regionRun, region.state));
  assert.equal(region.state.sourceRequests.some((row) => row.types.includes('screen')), true);
  assert.equal(region.state.cropCalls.length, 1);
  assert.equal(region.state.cropCalls[0].imageWidth, windowRect.width);
  assert.equal(regionRun.observation.imageWidth, clientRect.width);
  assert.equal(regionRun.observation.imageHeight, clientRect.height);
});
test('a fast path that settles on a failure still gets the Electron frame cropped', async (t) => {
  const windowRect = { x: 0, y: 0, width: 647, height: 452 };
  const clientRect = { x: 8, y: 8, width: 631, height: 444 };
  // 这一条走的是 settle 的失败分支（不是那六个早退）：回落的 Electron 帧是整窗语义，必须被裁。
  assert.deepEqual(resolveClientCropRect({ windowRect, clientRect,
    imageWidth: windowRect.width, imageHeight: windowRect.height }), { x: 8, y: 8, width: 631, height: 444 });

  const h = harness(t, { windowRect, clientRect,
    reply: () => ({ ok: false, status: 'rejected', error: 'target_closed' }) });
  const run = await runObservation(h);
  assert.equal(run.ok, true, describeFailure(run, h.state));
  assert.equal(h.state.workerCalls.length, 1);
  assert.equal(h.state.sourceRequests.length, 1);
  assert.equal(h.state.cropCalls.length, 1);
  assert.equal(h.state.cropCalls[0].imageWidth, windowRect.width);
  assert.equal(run.observation.imageWidth, clientRect.width);
  assert.equal(run.observation.imageHeight, clientRect.height);
  assert.match(timingLine(h.state), /nativeStatus=window_gone/);
});

test('a receipt whose rects disagree with the inspection is refused, not adopted', async (t) => {
  const windowRect = { x: 0, y: 0, width: 647, height: 452 };
  const clientRect = { x: 8, y: 8, width: 631, height: 444 };
  const variants = [
    { label: 'client x shifted by one pixel', width: clientRect.width,
      clientRect: { ...clientRect, x: clientRect.x + 1 } },
    { label: 'client width off by one pixel', width: clientRect.width + 1,
      clientRect: { ...clientRect, width: clientRect.width + 1 } },
  ];
  for (const variant of variants) {
    // 回执本身合法（PNG 尺寸、bytes、包含关系都对得上），但几何和 inspect 逐整数不等 —— 一个像素都不许采用。
    const h = harness(t, { windowRect, clientRect, reply: (payload) => {
      const frame = makePng(variant.width, clientRect.height);
      fs.writeFileSync(payload.capturePath, frame);
      return { ok: true, status: 'ok', width: variant.width, height: clientRect.height, bytes: frame.length,
        windowRect: { ...windowRect }, clientRect: { ...variant.clientRect } };
    } });
    const run = await runObservation(h);
    assert.equal(run.ok, true, variant.label);
    assert.equal(h.state.sourceRequests.length, 1, variant.label);
    assert.equal(h.state.cropCalls.length, 1, variant.label);
    assert.equal(h.state.cropCalls[0].imageWidth, windowRect.width, variant.label);
    assert.equal(run.observation.imageWidth, clientRect.width, variant.label);
    assert.equal(run.observation.imageHeight, clientRect.height, variant.label);
    assert.match(timingLine(h.state), /nativeStatus=rect_mismatch/, variant.label);
  }
});

test('a title change on the same handle refreshes the binding instead of throwing the frame away', async (t) => {
  // 真机 run 38020bc15f85：记事本一写入标题就变成 "*新建 文本文档.txt - Notepad"，标题刷新与在飞的抓帧
  // 撞车，旧逻辑判 target_changed、下一次重试才成功 —— 每次输入白付一帧约 120ms，日志里只有 reason=unknown。
  const drifted = harness(t, { sourceName: '*fixture' });
  const run = await runObservation(drifted, { expectedTitle: 'fixture' });
  assert.equal(run.ok, true, describeFailure(run, drifted.state));
  assert.equal(run.binding.title, '*fixture');
  const refreshed = drifted.state.logs.filter((line) => line.startsWith('Computer capture title refreshed'));
  assert.equal(refreshed.length, 1, '标题漂移必须留一条可 grep 的记录');
  assert.match(refreshed[0], /from=fixture; to=\*fixture; handle=1/);

  // 标题没漂移时不许冒这条日志，否则真机上分不清是漂移还是每次都记一笔。
  const steady = harness(t);
  assert.equal((await runObservation(steady, { expectedTitle: 'fixture' })).ok, true);
  assert.equal(steady.state.logs.filter((line) => line.startsWith('Computer capture title refreshed')).length, 0);

  // 句柄对不上仍然是硬拒绝：那不是标题漂移，是换了窗口。
  const gone = harness(t);
  const missing = await gone.capture.captureComputerWindowObservationRaw('window:99:0', { resourceGrant: {} });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 'target_changed');
  assert.match(missing.error, /窗口已关闭/);
});
