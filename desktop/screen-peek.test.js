'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const screenPeek = require('./screen-peek');

test('pickTargetWindowSource matches exact HWND, blocks Nooki & private/WeChat windows', () => {
  const sources = [
    { id: 'window:1001:0', name: '栖隅 · Nooki' },
    { id: 'window:2002:0', name: '微信' },
    { id: 'window:3003:0', name: '支付宝收银台 - Chrome' },
    { id: 'window:4004:0', name: 'Underground Garage' },
  ];

  // Exact HWND match returns ONLY the target game window
  const hit = screenPeek.pickTargetWindowSource(sources, { hwnd: 4004, title: 'Underground Garage' });
  assert.equal(hit?.id, 'window:4004:0');

  // Even if HWND points to Nooki, WeChat, or Alipay, hard privacy guard blocks it
  assert.equal(screenPeek.pickTargetWindowSource(sources, { hwnd: 1001, title: '栖隅 · Nooki' }), null);
  assert.equal(screenPeek.pickTargetWindowSource(sources, { hwnd: 2002, title: '微信' }), null);
  assert.equal(screenPeek.pickTargetWindowSource(sources, { hwnd: 3003, title: '支付宝收银台' }), null);

  // Title fallback works when HWND is 0
  const byTitle = screenPeek.pickTargetWindowSource(sources, { hwnd: 0, title: 'Underground' });
  assert.equal(byTitle?.id, 'window:4004:0');
});

test('computeDHashFromBgra and hammingDistanceHex distinguish identical vs changed frames', () => {
  const makeGradient = (reverse = false) => {
    const buf = Buffer.alloc(9 * 8 * 4);
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const val = reverse ? (255 - x * 28) : (x * 28);
        const i = (y * 9 + x) * 4;
        buf[i] = val;
        buf[i + 1] = val;
        buf[i + 2] = val;
        buf[i + 3] = 255;
      }
    }
    return buf;
  };
  const h1 = screenPeek.computeDHashFromBgra(makeGradient(false));
  const h1Same = screenPeek.computeDHashFromBgra(makeGradient(false));
  const h2 = screenPeek.computeDHashFromBgra(makeGradient(true));

  assert.equal(h1.length, 16);
  assert.equal(screenPeek.hammingDistanceHex(h1, h1Same), 0);
  assert.ok(screenPeek.hammingDistanceHex(h1, h2) >= 32, 'inverted scene must have large dHash distance');
});

test('captureTargetWindow probes with 1x1 first and encodes 960x540 JPEG cleanly', async () => {
  const fakeJpeg = Buffer.alloc(2400, 0xab);
  const fakeBitmap = Buffer.alloc(9 * 8 * 4, 0x40);
  const calls = [];
  const fakeCapturer = {
    async getSources(opts) {
      calls.push(opts?.thumbnailSize);
      return [
        {
          id: 'window:7777:0',
          name: 'Drive Beyond Horizons',
          thumbnail: {
            isEmpty: () => false,
            resize: () => ({ toBitmap: () => fakeBitmap }),
            toJPEG: () => fakeJpeg,
          },
        },
      ];
    },
  };
  const res = await screenPeek.captureTargetWindow({
    desktopCapturer: fakeCapturer,
    target: { hwnd: 7777, title: 'Drive Beyond Horizons' },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(calls, [{ width: 1, height: 1 }, { width: 960, height: 540 }]);
  assert.ok(res.dataUrl.startsWith('data:image/jpeg;base64,'));
  assert.equal(res.dhash.length, 16);
  assert.equal(res.bytes, 2400);

  // When target window is missing or minimized, Pass 1 aborts before full-size capture!
  const missCalls = [];
  const missRes = await screenPeek.captureTargetWindow({
    desktopCapturer: {
      async getSources(opts) {
        missCalls.push(opts?.thumbnailSize);
        return [{ id: 'window:9999:0', name: 'Other Window', thumbnail: { isEmpty: () => false } }];
      },
    },
    target: { hwnd: 7777, title: 'Drive Beyond Horizons' },
  });
  assert.equal(missRes.ok, false);
  assert.deepEqual(missCalls, [{ width: 1, height: 1 }]);
});

test('IPC chat:peek-screen enforces isTrustedMainFrame and UI exposes zero-flash peek controls', () => {
  const ipcSrc = fs.readFileSync(path.join(__dirname, 'ipc-chat.js'), 'utf8');
  const idx = ipcSrc.indexOf("'chat:peek-screen'");
  assert.ok(idx !== -1, 'missing chat:peek-screen handler');
  assert.ok(ipcSrc.slice(idx, idx + 200).includes('isTrustedMainFrame(event)'));

  const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  assert.ok(html.includes('id="sysmon-peek-on-mention"'));
  assert.ok(html.includes('id="sysmon-peek-hotkey"'));
  assert.ok(html.includes('id="sysmon-game-watch"'));
  assert.ok(html.includes('id="life-terrarium-watch-badge"'));

  const appJs = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
  assert.ok(appJs.includes('function shouldAutoPeekScreen('));
});
