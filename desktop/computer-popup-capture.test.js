'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { resolveOwnedPopupCaptureMapping: resolve } = require('./computer-popup-capture');
const { mapNormalizedPoint } = require('./computer-geometry');
const windowRect = { x: -400, y: 150, width: 300, height: 180 }, clientRect = { x: -397, y: 180, width: 294, height: 140 };
test('popup mapping binds one physical window/client image, including negative coordinates; all input stays in its client', () => {
  const windowFrame = resolve({ imageWidth: 600, imageHeight: 360, windowRect, clientRect });
  assert.equal(windowFrame.kind, 'window'); assert.deepEqual(windowFrame.allowedRegions, [clientRect]);
  assert.equal(mapNormalizedPoint(windowFrame,0,0,clientRect),null);
  const clientFrame = resolve({ imageWidth: 588, imageHeight: 280, windowRect, clientRect });
  assert.equal(clientFrame.kind,'client'); assert.equal(clientFrame.screenRect.x,-397);
  assert.deepEqual(mapNormalizedPoint(clientFrame,0,0,clientRect),{ imageX: 0, imageY: 0, screenX: -397, screenY: 180 });
});
test('ambiguous crop origin, outside client, union-desktop ratio and oversized popup frames fail closed', () => {
  const base = { imageWidth: 600, imageHeight: 360, windowRect, clientRect };
  assert.equal(resolve({ ...base, clientRect: { x: -390, y: 156, width: 280, height: 168 } }),null);
  assert.equal(resolve({ ...base, clientRect: { ...clientRect, x: -450 } }),null);
  assert.equal(resolve({ ...base, imageWidth: 1200, imageHeight: 200 }),null);
  assert.equal(resolve({ ...base, imageWidth: 9000 }),null);
});
// 窗口自绘 API 的字面量在这里拼出来：这条守卫要扫 desktop/ 下每一个 JS（含它自己），
// 所以守卫文件本身也不能带这个字面量。
const WINDOW_PAINT_API = 'Print' + 'Window';
const SCREEN_READ_APIS = /BitBlt|CopyFromScreen|GetDC\(IntPtr\.Zero\)/;

test('screen pixels are never read; a window paints itself in exactly one production site', () => {
  // 1. 抓图主体在 computer-window-capture.js，读屏幕帧缓冲的禁令要连 main.js 一起守。
  const capture = fs.readFileSync(require.resolve('./computer-window-capture'), 'utf8');
  const main = fs.readFileSync(require.resolve('./main'), 'utf8');
  assert.match(capture, /const mapping = popupCapture \? (?:deps\.)?resolveOwnedPopupCaptureMapping\(mappingInput\)/);
  assert.doesNotMatch(capture + main, SCREEN_READ_APIS);
  assert.doesNotMatch(capture + main, /CapturePopupPrototype/);

  // 2. 窗口自绘只许发生在常驻 worker 的 windows-input.ps1 里：desktop/ 下任何 JS，
  //    包括测试文件，出现这个字面量都算把原生抓帧塞回了渲染侧。
  const desktop = __dirname;
  const holders = fs.readdirSync(desktop)
    .filter((name) => name.endsWith('.js'))
    .filter((name) => fs.readFileSync(path.join(desktop, name), 'utf8').includes(WINDOW_PAINT_API));
  assert.deepEqual(holders, [], 'only desktop/windows-input.ps1 may ask a window to paint itself');
  const native = fs.readFileSync(path.join(desktop, 'windows-input.ps1'), 'utf8');
  const paintCalls = native.match(new RegExp(WINDOW_PAINT_API + '\\(', 'g')) || [];
  assert.equal(paintCalls.length, 2, 'one declaration and one call, nothing else');
  assert.match(native, new RegExp(WINDOW_PAINT_API + '\\(\\s*hWnd, hdc, 2\\)'), 'PW_RENDERFULLCONTENT is the only accepted flag');
  assert.doesNotMatch(native, SCREEN_READ_APIS);

  // 3. 夹具用自己的窗口和 flag 1，同样不读屏幕。
  const fixture = fs.readFileSync(require.resolve('../scripts/computer-lease-fixture.cs'), 'utf8');
  assert.match(fixture, new RegExp(WINDOW_PAINT_API + '\\(popup,dc,1\\)'));
  assert.doesNotMatch(fixture, SCREEN_READ_APIS);
});
