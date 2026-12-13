'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { watchOverlayTarget, getOverlayWatchDiagnostics, WATCH_CHUNK_BYTES, WATCH_BUFFER_BYTES } = require('./windows-overlay-watch');
const binding = { sourceId: 'window:25:0', processId: 25, title: 'Fixture' };
const state = { ok: true, alive: true, visible: true, foreground: true, locked: false, dpi: 96,
  windowRect: { x: 100, y: 100, width: 400, height: 300 }, clientRect: { x: 100, y: 130, width: 400, height: 270 } };
function harness({ closeOnKill = true } = {}) {
  let time = 1000, failed = 0, kills = 0; const timers = new Set(), packets = [], child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stdin = new EventEmitter(); child.stdout.setEncoding = () => {}; child.stdin.end = () => {};
  child.kill = () => { kills++; if (closeOnKill) child.emit('close'); };
  const baseline = getOverlayWatchDiagnostics();
  const watcher = watchOverlayTarget(binding, 601000, { now: () => time, spawnImpl: () => child,
    onState: value => packets.push(value), onFailure: () => failed++,
    setTimer(fn, ms) { const handle = { fn, ms, unref() {} }; timers.add(handle); return handle; }, clearTimer: handle => timers.delete(handle) });
  return { watcher, child, timers, packets, baseline, failed: () => failed, kills: () => kills,
    tick: ms => { time += ms; }, send: value => child.stdout.emit('data', JSON.stringify(value) + '\n') };
}
function released(h) {
  const metrics = getOverlayWatchDiagnostics();
  assert.equal(metrics.activeWatchers, h.baseline.activeWatchers); assert.equal(metrics.pendingChildren, h.baseline.pendingChildren);
  assert.equal(metrics.bufferedBytes, h.baseline.bufferedBytes); assert.equal(h.timers.size, 0);
  assert.equal(h.child.stdout.listenerCount('data'), 0);
  for (const emitter of [h.child, h.child.stdout, h.child.stdin]) assert.equal(emitter.listenerCount('error'), 0);
}
test('ten minute synthetic title stream exceeding lifetime 1MB stays within rolling budget', async () => {
  const h = harness(), packet = { ...state, titleBase64: Buffer.from('x'.repeat(900)).toString('base64') };
  assert.ok(Buffer.byteLength(JSON.stringify(packet)) * 1200 > 1024 * 1024);
  for (let i = 0; i < 1200; i++) { h.send(packet); h.tick(500); }
  assert.equal(await h.watcher.ready, true); assert.equal(h.failed(), 0); assert.equal(h.packets.length, 1200);
  h.watcher.stop(); released(h); assert.equal(h.kills(), 1);
});
test('coalesced valid packets are parsed individually without discarding lifetime events', async () => {
  const h = harness(); const packet = { ...state, titleBase64: Buffer.from('x'.repeat(900)).toString('base64'),
    events: [{ kind: 'create', handle: '25', sequence: 1, atMs: 1000 }], eventOverflow: false };
  const chunk = Array.from({ length: 20 }, (_, i) => JSON.stringify({ ...packet, events: [{ ...packet.events[0], sequence: i + 1 }] }) + '\n').join('');
  assert.ok(Buffer.byteLength(chunk) > WATCH_BUFFER_BYTES); assert.ok(Buffer.byteLength(chunk) < WATCH_CHUNK_BYTES);
  h.child.stdout.emit('data', chunk); assert.equal(await h.watcher.ready, true); assert.equal(h.packets.length, 20);
  assert.equal(h.packets.at(-1).events[0].sequence, 20); h.watcher.stop(); released(h);
});
test('oversize chunk, UTF8 line and rolling flood fail once and release their resources', async () => {
  for (const mode of ['chunk', 'utf8', 'flood', 'json']) {
    const h = harness(); h.send(state); assert.equal(await h.watcher.ready, true);
    if (mode === 'chunk') h.child.stdout.emit('data', 'x'.repeat(WATCH_CHUNK_BYTES + 1));
    if (mode === 'utf8') h.child.stdout.emit('data', '海'.repeat(6000));
    if (mode === 'json') h.child.stdout.emit('data', '{broken}\n');
    if (mode === 'flood') {
      const chunk = (JSON.stringify(state) + '\n').repeat(200);
      assert.ok(Buffer.byteLength(chunk) < WATCH_CHUNK_BYTES);
      for (let i = 0; i < 30; i++) h.child.stdout.emit('data', chunk);
    }
    assert.equal(h.failed(), 1, mode); h.watcher.stop(); assert.equal(h.kills(), 1); released(h);
  }
});
test('stop releases partial data and task callbacks before a child actually closes', async () => {
  const h = harness({ closeOnKill: false }); h.child.stdout.emit('data', '{"unfinished":');
  assert.ok(getOverlayWatchDiagnostics().bufferedBytes > h.baseline.bufferedBytes);
  h.watcher.stop(); assert.equal(await h.watcher.ready, false);
  const metrics = getOverlayWatchDiagnostics(); assert.equal(metrics.activeWatchers, h.baseline.activeWatchers);
  assert.equal(metrics.bufferedBytes, h.baseline.bufferedBytes); assert.equal(metrics.pendingChildren, h.baseline.pendingChildren + 1);
  for (const emitter of [h.child, h.child.stdin, h.child.stdout]) emitter.emit('error', new Error('late error'));
  h.send(state); assert.equal(h.packets.length, 0); assert.equal(h.failed(), 0); h.child.emit('close'); released(h);
});
test('ready timeout, health timeout and task deadline retain no active timers after failure', async () => {
  for (const mode of ['ready', 'health', 'deadline']) {
    const h = harness(); if (mode !== 'ready') { h.send(state); assert.equal(await h.watcher.ready, true); }
    const ms = { ready: 8000, health: 2500, deadline: 600000 }[mode];
    const timer = [...h.timers].find(value => value.ms === ms); assert.ok(timer); timer.fn();
    assert.equal(h.failed(), 1); timer.fn(); assert.equal(h.failed(), 1); released(h);
  }
});
test('repeated watcher disposal removes data/error/close listeners and all retained buffers', async () => {
  for (let i = 0; i < 200; i++) {
    const h = harness(); h.send(state); assert.equal(await h.watcher.ready, true);
    h.child.stdout.emit('data', '{"partial":'); h.watcher.stop(); h.watcher.stop(); released(h);
    assert.equal(h.child.listenerCount('close'), 0); assert.equal(h.failed(), 0);
  }
});
test('unexpected process and stdout failures notify once and settle startup', async () => {
  for (const mode of ['close', 'stdout', 'stdin', 'child']) {
    const h = harness(); if (mode === 'close') h.child.emit('close');
    else (mode === 'child' ? h.child : h.child[mode]).emit('error', new Error('fixture'));
    assert.equal(await h.watcher.ready, false); assert.equal(h.failed(), 1); released(h);
  }
});
