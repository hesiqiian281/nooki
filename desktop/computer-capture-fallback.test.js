'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createComputerWindowCapture } = require('./computer-window-capture');

function harness({ windowRect, clientRect, displayBounds = { x: 0, y: 0, width: 1920, height: 1080 }, screenThumb, cache = new Map(), now = 0 }) {
  const state = { requests: [], logs: [], encoded: [], bitmaps: [] };
  const binding = { sourceId: 'window:1:0', handle: '1', title: 'fixture', processId: 7, displayId: '1' };
  const sandbox = vm.createContext({
    systemScreenLocked: false, quitting: false, screenAnalysisRequestInProgress: false, screenCaptureInProgress: false,
    screenCaptureEpoch: 0, getComputerDisplaySnapshot: () => [], normalizeDisplayFingerprint: () => ({}),
    sameDisplayFingerprint: () => true,
    computerEmptyThumbSources: cache,
    window: { name: 'fixture' },
    getInspectableWindowSources: () => [{ id: 'window:1:0', name: 'fixture', displayId: '1' }],
    parseWindowSourceHandle: () => '1', resolveNativeDisplayId: () => '1',
    screen: { dipToScreenRect: (_w, rect) => rect, getAllDisplays: () => [{ id: '1', bounds: displayBounds }] },
    runWindowsInputScript: async () => ({ ok: true, foreground: true, display: { rect: {} }, windowRect, clientRect }),
    desktopCapturer: { getSources: (options) => {
      state.requests.push({ kinds: options.types.join(','), width: options.thumbnailSize.width });
      if (options.types.includes('screen')) return [{ id: 'screen:1:0', thumbnail: screenThumb }];
      return [{ id: 'window:1:0', name: 'fixture', display_id: '1',
        thumbnail: { getSize: () => ({ width: 0, height: 0 }), isEmpty: () => true } }];
    } },
    computerV2Entry: { isGrantCurrent: () => true }, Buffer,
    encodeComputerObservation: (image) => {
      state.encoded.push(image);
      const size = image?.getSize?.();
      if (!size?.width || !size?.height) return null;
      return { dataUrl: 'data:image/png;base64,AA', imageWidth: size.width, imageHeight: size.height };
    },
    cropComputerObservationToClient: (observation) => observation,
    createComputerTargetBinding: () => binding,
    resolveCaptureMapping: () => ({ handles: 1 }), resolveOwnedPopupCaptureMapping: () => ({ handles: 1 }),
    publishComputerGeometryDiagnostics: () => {},
    inspectComputerTargetBinding: async () => ({ ok: true }),
    nativeImage: { createFromBitmap: (buffer, options) => { state.bitmaps.push({ buffer: Buffer.from(buffer), options });
      return { getSize: () => ({ width: options.width, height: options.height }), isEmpty: () => false, padded: true }; } },
    now, Date: { now: () => now },
    log: (...args) => state.logs.push(args.join(' ')),
  });
  const capture = createComputerWindowCapture(Object.assign(sandbox, { now: () => now }));
  sandbox.captureComputerWindowObservationRaw = capture.captureComputerWindowObservationRaw;
  sandbox.captureComputerWindowObservation = capture.captureComputerWindowObservation;
  return { state, sandbox };
}

function regionThumb({ width, height, pixel = 0x7f }) {
  const size = { width, height };
  return { getSize: () => size, isEmpty: () => false,
    crop: (rect) => ({
      getSize: () => ({ width: rect.width, height: rect.height }),
      isEmpty: () => false,
      getBitmap: () => Buffer.alloc(rect.width * rect.height * 4, pixel),
    }) };
}

test('a window hanging off the screen edge is still captured, padded back to the whole window', async () => {
  const thumb = regionThumb({ width: 1920, height: 1080 });
  const { state, sandbox } = harness({
    windowRect: { x: -20, y: 100, width: 800, height: 600 },
    clientRect: { x: -20, y: 140, width: 800, height: 560 },
    screenThumb: thumb, now: 1000,
  });
  const result = await sandbox.captureComputerWindowObservationRaw('window:1:0', { resourceGrant: {} });
  assert.equal(result.ok, true, JSON.stringify({ status: result.status, error: result.error, logs: state.logs }));
  assert.equal(state.bitmaps.length, 1, 'a clipped capture must be padded back to the window rect');
  const { buffer, options } = state.bitmaps[0];
  assert.deepEqual(options, { width: 800, height: 600 });
  assert.equal(buffer.length, 800 * 600 * 4);
  assert.equal(buffer[0], 0, 'the off-screen strip stays empty');
  assert.equal(buffer[(0 * 800 + 20) * 4], 0x7f, 'the visible strip lands at its true offset');
  assert.ok(state.logs.some(row => row.includes('Computer capture fallback screenRegion=800x600; ok=true')));
});

test('a window entirely outside the display keeps a zero-input failure that says what to do', async () => {
  const { state, sandbox } = harness({
    windowRect: { x: -900, y: 100, width: 800, height: 600 },
    clientRect: { x: -900, y: 140, width: 800, height: 560 },
    screenThumb: regionThumb({ width: 1920, height: 1080 }), now: 1000,
  });
  const result = await sandbox.captureComputerWindowObservationRaw('window:1:0', { resourceGrant: {} });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'capture_failed');
  assert.match(result.error, /拖回屏幕|屏幕外/u);
  assert.doesNotMatch(result.error, /512 KB/u);
  assert.ok(state.logs.some(row => row.includes('Computer capture fallback skipped') && row.includes('reason=outside_display')));
});

test('an empty screen source is reported instead of being folded into the 512 KB sentence', async () => {
  const { state, sandbox } = harness({
    windowRect: { x: 100, y: 100, width: 800, height: 600 },
    clientRect: { x: 100, y: 140, width: 800, height: 560 },
    screenThumb: { getSize: () => ({ width: 0, height: 0 }), isEmpty: () => true },
    now: 1000,
  });
  const result = await sandbox.captureComputerWindowObservationRaw('window:1:0', { resourceGrant: {} });
  assert.equal(result.ok, false);
  assert.match(result.error, /屏幕取景/u);
  assert.ok(state.logs.some(row => row.includes('reason=source_empty')));
});

test('a stale empty-thumbnail note does not stop the real thumbnail from being asked again', async () => {
  const cache = new Map([['window:1:0', { name: 'fixture', at: 1000 - 70000 }]]);
  const thumb = regionThumb({ width: 1920, height: 1080 });
  const { state, sandbox } = harness({ windowRect: { x: 100, y: 100, width: 800, height: 600 },
    clientRect: { x: 100, y: 140, width: 800, height: 560 }, screenThumb: thumb, cache, now: 1000 });
  const result = await sandbox.captureComputerWindowObservationRaw('window:1:0', { resourceGrant: {} });
  assert.equal(result.ok, true);
  const windowRequest = state.requests.find(row => row.kinds === 'window');
  assert.equal(windowRequest.width, 1600, 'an expired note must not keep asking for 0x0 forever');

  const fresh = new Map([['window:1:0', { name: 'fixture', at: 900 }]]);
  const second = harness({ windowRect: { x: 100, y: 100, width: 800, height: 600 },
    clientRect: { x: 100, y: 140, width: 800, height: 560 }, screenThumb: thumb, cache: fresh, now: 1000 });
  const kept = await second.sandbox.captureComputerWindowObservationRaw('window:1:0', { resourceGrant: {} });
  assert.equal(kept.ok, true);
  assert.equal(second.state.requests.find(row => row.kinds === 'window').width, 0,
    'a fresh note still saves the WGC timeout');
});