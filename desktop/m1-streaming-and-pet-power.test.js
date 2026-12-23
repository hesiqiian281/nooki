'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createAppWindows } = require('./app-windows');

function loadIpcChat(deps) {
  for (const name of ['./r26-dsh-session', './ipc-chat']) {
    delete require.cache[require.resolve(name)];
  }
  const { registerChatIpc } = require('./ipc-chat');
  const handlers = new Map();
  registerChatIpc(
    { handle: (k, fn) => handlers.set(k, fn), on: (k, fn) => handlers.set(k, fn) },
    deps,
  );
  return handlers;
}

test('chat:send streams SSE deltas to renderer and resolves canonical done payload', async () => {
  const originalFetch = global.fetch;
  const sentDeltas = [];
  const plainCalls = [];
  const sseBody = [
    'event: status\ndata: {"text":"正在联网查证…"}\n\n',
    'event: delta\ndata: {"text":"你好，"}\n\n',
    'event: delta\ndata: {"text":"我是鲸鱼娘！"}\n\n',
    'event: done\ndata: {"ok":true,"text":"你好，我是鲸鱼娘！","message_id":"m1","user_message_id":"u1"}\n\n',
  ];
  global.fetch = async (url) => {
    assert.equal(url, 'http://127.0.0.1:18080/app/api/chat/stream');
    let idx = 0;
    const enc = new TextEncoder();
    return {
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : '') },
      body: {
        getReader() {
          return {
            async read() {
              if (idx >= sseBody.length) return { done: true, value: undefined };
              return { done: false, value: enc.encode(sseBody[idx++]) };
            },
          };
        },
      },
    };
  };
  try {
    const handlers = loadIpcChat({
      app: { on() {} },
      BASE_URL: 'http://127.0.0.1:18080',
      appToken: 'tok',
      backendReady: true,
      isTrustedMainFrame: () => true,
      ATTACHMENT_LIMITS: { maxAttachments: 4 },
      CHAT_SEND_TIMEOUT_MS: 30000,
      requestApi: async (route) => {
        plainCalls.push(route);
        return { ok: true, text: 'fallback' };
      },
    });
    const event = {
      sender: {
        isDestroyed: () => false,
        send: (ch, payload) => sentDeltas.push({ ch, payload }),
      },
    };
    const res = await handlers.get('chat:send')(event, {
      text: '你好',
      mode: 'hybrid',
      personaId: '',
      requestId: 'req-stream-1',
    });
    assert.equal(res.ok, true);
    assert.equal(res.text, '你好，我是鲸鱼娘！');
    assert.equal(sentDeltas.length, 3);
    assert.equal(sentDeltas[0].ch, 'chat:stream-status');
    assert.equal(sentDeltas[0].payload.text, '正在联网查证…');
    assert.equal(sentDeltas[1].ch, 'chat:stream-delta');
    assert.equal(sentDeltas[1].payload.delta, '你好，');
    assert.equal(sentDeltas[2].ch, 'chat:stream-delta');
    assert.equal(sentDeltas[2].payload.delta, '我是鲸鱼娘！');
    assert.equal(plainCalls.includes('/app/api/chat'), false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('chat:send falls back transparently to /app/api/chat when stream endpoint returns 404', async () => {
  const originalFetch = global.fetch;
  const plainCalls = [];
  global.fetch = async () => ({
    ok: false,
    status: 404,
    headers: { get: () => 'application/json' },
  });
  try {
    const handlers = loadIpcChat({
      app: { on() {} },
      BASE_URL: 'http://127.0.0.1:18080',
      appToken: 'tok',
      backendReady: true,
      isTrustedMainFrame: () => true,
      ATTACHMENT_LIMITS: { maxAttachments: 4 },
      CHAT_SEND_TIMEOUT_MS: 30000,
      requestApi: async (route) => {
        plainCalls.push(route);
        return { ok: true, text: 'plain-reply' };
      },
    });
    const event = {
      sender: { isDestroyed: () => false, send() {} },
    };
    const res = await handlers.get('chat:send')(event, {
      text: '回退测试',
      mode: 'hybrid',
      personaId: '',
      requestId: 'req-fallback-1',
    });
    assert.equal(res.ok, true);
    assert.equal(res.text, 'plain-reply');
    assert.equal(plainCalls.includes('/app/api/chat'), true);
  } finally {
    global.fetch = originalFetch;
  }
});

test('pet window emits pet:power-mode paused on hide/minimize and idle on show', () => {
  const sent = [];
  const handlers = new Map();
  class FakeBrowserWindow {
    constructor() {
      this.webContents = {
        on() {},
        once() {},
        setWindowOpenHandler() {},
        send(ch, val) { sent.push([ch, val]); },
      };
    }
    loadURL() {}
    isDestroyed() { return false; }
    on(evt, fn) { handlers.set(evt, fn); }
    show() {}
    focus() {}
  }
  const slot = { petWindow: null, mainWindow: null };
  const deps = {
    BrowserWindow: FakeBrowserWindow,
    path,
    PET_URL: 'http://127.0.0.1:18080/pet',
    petClickThrough: false,
    ignorePetMoveReactionUntil: 0,
    restoreDeferredWindows() {},
    preferredPetDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    petWindowBounds: () => ({ x: 10, y: 10, width: 320, height: 360 }),
    revokePetPresentation() {},
    getPetPresentation: () => ({ activity: 'idle', emotion: 'neutral' }),
    cancelActiveDesktopToolRequest() {},
    get petWindow() { return slot.petWindow; },
    set petWindow(v) { slot.petWindow = v; },
    get mainWindow() { return slot.mainWindow; },
    set mainWindow(v) { slot.mainWindow = v; },
  };
  const { createPetWindow } = createAppWindows(deps);
  createPetWindow();
  handlers.get('hide')();
  handlers.get('minimize')();
  handlers.get('show')();
  assert.deepEqual(
    sent.filter(([ch]) => ch === 'pet:power-mode'),
    [
      ['pet:power-mode', 'paused'],
      ['pet:power-mode', 'paused'],
      ['pet:power-mode', 'idle'],
    ],
  );
});

test('built Live2D runtime bundle exports setPowerMode and getPowerState', () => {
  const bundle = fs.readFileSync(
    path.join(__dirname, '../ui/live2d/runtime/pet-live2d.bundle.js'),
    'utf8',
  );
  assert.match(bundle, /setPowerMode/);
  assert.match(bundle, /getPowerState/);
});

test('pet.css defines high-contrast light-theme surfaces for bubble and action buttons', () => {
  const css = fs.readFileSync(path.join(__dirname, '../ui/pet.css'), 'utf8');
  assert.match(css, /:root\[data-theme="light"\]\s+\.bubble\s*\{[^}]*rgba\(255,\s*255,\s*255/);
  assert.match(css, /:root\[data-theme="light"\]\s+\.pet-actions button\s*\{[^}]*rgba\(255,\s*255,\s*255/);
});
