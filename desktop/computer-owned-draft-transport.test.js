'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createComputerOwnedDraftTransport } = require('./computer-owned-draft-transport');
const { OWNED_DRAFT_MODEL_TOOLS } = require('./computer-owned-draft-model-protocol');
const fs = require('node:fs');
const response = value => new Response(JSON.stringify(value), { status: 200 });
const recipient = { configured: true, recipient: 'https://fixture.example', model: 'text', revision: 'b'.repeat(64) };
const backend = () => ({ origin: 'http://127.0.0.1:18181', token: 'fixture-token', epoch: 'backend-1' });
function request() {
  const { configured, ...pinned } = recipient;
  return { protocol: 'owned-draft-model/v1', requestId: 'a'.repeat(48), recipient: pinned, task: 'synthetic task',
    draft: { version: 0, text: '' }, tools: OWNED_DRAFT_MODEL_TOOLS, maxOutputTokens: 512 };
}
const finish = { ok: true, action: { tool: 'owned_draft_finish', arguments: { expectedVersion: 0 } } };
function fixture(hook) {
  const calls = [], config = backend(); let clock = Date.now();
  const transport = createComputerOwnedDraftTransport({ getBackend: () => config, now: () => clock,
    delay: async ms => { clock += ms; }, fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return hook ? hook(url, options, calls, config) : response(url.endsWith('/recipient') ? { ok: true, recipient } : finish);
    } });
  return { transport, calls, config, clock: () => clock };
}

test('A5b transport pinned loopback identity and exact model recipient, one turn no fallback', async () => {
  const h = fixture();
  assert.deepEqual(await h.transport.recipient(), recipient);
  assert.deepEqual(await h.transport.call(request(), { expiresAtMs: h.clock() + 20000 }), finish.action);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].url, 'http://127.0.0.1:18181/app/api/owned-draft/turn');
  assert.equal(h.calls[1].options.headers.authorization, 'Bearer fixture-token');
  assert.equal(h.calls[1].options.redirect, 'error');
  assert.equal(h.transport.isBusy(), false);
  assert.doesNotMatch(JSON.stringify(h.transport.getStatus()), /synthetic task|fixture-token|recipient|text/);
});

test('A5b malformed limits/fields/tools/text/Unicode fail before transport', async () => {
  const h = fixture();
  for (const mutate of [r => { r.approved = true; }, r => { r.draft.version = true; }, r => { r.task = ''; },
    r => { r.draft.text = '\ud800'; }, r => { r.tools = []; }, r => { r.draft.text = '字'.repeat(22000); }]) {
    const raw = request(); mutate(raw);
    await assert.rejects(h.transport.call(raw, { expiresAtMs: h.clock() + 20000 }), /invalid_request/);
  }
  await assert.rejects(h.transport.call(request(), { expiresAtMs: h.clock() + 31000 }), /invalid_request/);
  assert.equal(h.calls.length, 0);
});

test('A5b remote origins/credential URLs are refused without sending local app token', async () => {
  for (const origin of ['https://remote.example:18181', 'http://user:pass@127.0.0.1:18181', 'http://127.0.0.1:18181/path']) {
    const h = fixture(); h.config.origin = origin;
    await assert.rejects(h.transport.recipient(), /recipient_unavailable/);
    assert.equal(h.calls.length, 0);
  }
});

test('A5b replay is refused and concurrent requests never queue', async () => {
  let release; const wait = new Promise(resolve => { release = resolve; });
  const h = fixture(async () => { await wait; return response(finish); });
  const pending = h.transport.call(request(), { expiresAtMs: h.clock() + 20000 });
  assert.equal(h.transport.isBusy(), true);
  await assert.rejects(h.transport.call(request(), { expiresAtMs: h.clock() + 20000 }), /busy/);
  release(); await pending;
  await assert.rejects(h.transport.call(request(), { expiresAtMs: h.clock() + 20000 }), /invalid_request/);
  assert.equal(h.calls.length, 1);
});

test('A5b aborted turn cancels remote then waits actual settling, not just local fetch completion', async () => {
  let controls = 0;
  const h = fixture(async url => {
    if (url.endsWith('/turn')) throw Error('private error request');
    controls++; return response({ ok: true, known: true, settling: controls < 3 });
  });
  await assert.rejects(h.transport.call(request(), { expiresAtMs: h.clock() + 20000 }), /^Error: model_unavailable$/);
  const bodies = h.calls.slice(1).map(v => JSON.parse(v.options.body));
  assert.deepEqual(bodies.map(v => v.operation), ['cancel', 'state', 'state']);
  assert.ok(bodies.every(v => Object.keys(v).sort().join() === 'operation,requestId'));
  assert.equal(h.transport.isBusy(), false);
});

test('A5b cancellation failure or backend epoch change leaves uncertain gate latched', async () => {
  for (const mode of ['failed', 'changed', 'unknown']) {
    const h = fixture(async (url, _, calls, config) => {
      if (url.endsWith('/turn')) {
        if (mode === 'changed') config.epoch = 'backend-2';
        throw Error('private failure');
      }
      if (mode === 'failed') throw Error('private failure');
      return response({ ok: true, known: false, settling: false });
    });
    await assert.rejects(h.transport.call(request(), { expiresAtMs: h.clock() + 20000 }), /model_unavailable/);
    assert.equal(h.transport.getStatus().uncertain, true);
    await assert.rejects(h.transport.recipient(), /recipient_unavailable|busy/);
    assert.equal(h.transport.isBusy(), true);
  }
});

test('A5b oversized/local malformed model reply is never consumed and is settled', async () => {
  for (const value of [finish.action, { ok: true, action: { tool: 'save_file', arguments: {} } },
    { ok: true, action: { tool: 'owned_draft_finish', arguments: { expectedVersion: 1 } } },
    { ok: true, text: 'x'.repeat(9000) }]) {
    const h = fixture(async url => response(url.endsWith('/turn') ? value : { ok: true, known: true, settling: false }));
    await assert.rejects(h.transport.call(request(), { expiresAtMs: h.clock() + 20000 }), /model_unavailable/);
    assert.equal(h.calls.length, 2); assert.equal(h.transport.isBusy(), false);
  }
});

test('A5b no HTTP status retry, no successful response after cancellation, no dirty object transfer', async () => {
  const raw = request(), controller = new AbortController();
  const h = fixture(async url => {
    if (url.endsWith('/turn')) { raw.task = 'changed after send'; controller.abort(); return response(finish); }
    return response({ ok: true, known: true, settling: false });
  });
  await assert.rejects(h.transport.call(raw, { expiresAtMs: h.clock() + 20000, signal: controller.signal }), /model_unavailable/);
  assert.equal(JSON.parse(h.calls[0].options.body).request.task, 'synthetic task');
  assert.equal(h.calls.length, 2);
  const h2 = fixture(async url => url.endsWith('/turn') ? new Response('private upstream body', { status: 503 })
    : response({ ok: true, known: true, settling: false }));
  await assert.rejects(h2.transport.call(request(), { expiresAtMs: h2.clock() + 20000 }), /model_unavailable/);
  assert.equal(h2.calls.filter(v => v.url.endsWith('/turn')).length, 1);
});

test('A5b pending reader keeps private dependency busy until actual completion', async () => {
  let release;
  const h = fixture(async () => ({ status: 200, body: { getReader: () => ({
    read: () => new Promise(resolve => { release = resolve; }), cancel() {},
  }) } }));
  const controller = new AbortController();
  const pending = h.transport.call(request(), { expiresAtMs: h.clock() + 100, signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve)); controller.abort();
  assert.equal(h.transport.isBusy(), true);
  // Switch fixture transport after the original reader settles to answer control.
  // Rather than wait on another uncooperative stream, backend changed latches unknown.
  h.config.epoch = 'backend-2'; release({ done: true });
  await assert.rejects(pending, /model_unavailable/);
  assert.equal(h.transport.getStatus().uncertain, true);
});

test('A5b private transport is not renderer/IPC/broker capability or ordinary requestApi logger', () => {
  const source = fs.readFileSync(require.resolve('./computer-owned-draft-transport'), 'utf8');
  assert.doesNotMatch(source, /requestApi\(|console\.|log\(|writeFile|child_process|SendInput/);
  for (const file of ['./preload', '../ui/computer-owned-draft-ui', '../engine/core/desktop_tool_broker.py'])
    assert.doesNotMatch(fs.readFileSync(require.resolve(file), 'utf8'), /owned-draft\/turn|createComputerOwnedDraftTransport/);
});

test('A5d only matching managed exit releases unknown gate without reviving retired IDs', async () => {
  const h = fixture(async url => {
    if (url.endsWith('/recipient')) return response({ ok: true, recipient });
    throw Error('fixture disconnected');
  });
  await assert.rejects(h.transport.call(request(), { expiresAtMs: h.clock() + 100 }), /model_unavailable/);
  h.config.epoch = 'backend-2';
  assert.equal(h.transport.backendExited('backend-2'), false);
  assert.equal(h.transport.backendExited({ epoch: 'backend-1' }), false);
  assert.equal(h.transport.isBusy(), true);
  assert.equal(h.transport.backendExited('backend-1'), true);
  assert.equal(h.transport.isBusy(), false);
  assert.deepEqual(await h.transport.recipient(), recipient);
  await assert.rejects(h.transport.call(request(), { expiresAtMs: h.clock() + 100 }), /invalid_request/);
  assert.equal(h.transport.getStatus().requests, 1);
});

test('A5d actual exit does not release an unresolved local reader', async () => {
  let release;
  const h = fixture(async () => ({ status: 200, body: { getReader: () => ({
    read: () => new Promise(resolve => { release = resolve; }), cancel() {},
  }) } }));
  const controller = new AbortController();
  const pending = h.transport.call(request(), { expiresAtMs: h.clock() + 100, signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve)); controller.abort();
  assert.equal(h.transport.backendExited('backend-1'), true);
  h.config.epoch = 'backend-2';
  assert.equal(h.transport.isBusy(), true);
  await assert.rejects(h.transport.recipient(), /busy/);
  release({ done: true });
  await assert.rejects(pending, /model_unavailable/);
  assert.equal(h.transport.isBusy(), false);
  assert.equal(h.transport.getStatus().requests, 1);
});

test('A5d exit proof is private and attached to managed process exit, not renderer commands', () => {
  // 启动后端本体在 desktop/backend-bridge.js（批次 4 第十七刀），退出证明跟着它走。
  const bridge = fs.readFileSync(require.resolve('./backend-bridge'), 'utf8');
  assert.match(bridge, /launchedBackend\.once\('exit',[\s\S]{0,100}deps\.ownedDraftModelTransport\.backendExited\(String\(launchedBackend\.pid\)\)/);
  for (const file of ['./preload', './computer-owned-draft-ipc', '../ui/computer-owned-draft-ui'])
    assert.doesNotMatch(fs.readFileSync(require.resolve(file), 'utf8'), /backendExited/);
});
