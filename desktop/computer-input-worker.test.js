'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const { EventEmitter } = require('node:events');
const { normalizeNativeTextDiagnostic, normalizeNativeTargetDiagnostic, nativeHitDiagnostic, formatComputerDiagnostic } = require('./computer-diagnostics');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const { createComputerInputRunner } = require('./computer-input-runner');
const { createComputerInputSupport } = require('./computer-input-support');
function fixture() {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8'), children = [], timers = [];
  const start = source.indexOf('const COMPUTER_INPUT_WORKER_ENABLED');
  const end = source.indexOf('function getComputerDisplaySnapshot(', start);
  assert.ok(start >= 0 && end > start);
  const sandbox = vm.createContext({ normalizeNativeTextDiagnostic, normalizeNativeTargetDiagnostic, process: { env: {}, resourcesPath: 'fixture' }, app: { isPackaged: false }, path, __dirname,
    setTimeout(fn, ms) { const timer = { fn, ms, cleared: false, unref() {} }; timers.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.cleared = true; },
    spawn() {
      const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
      child.stdin = new EventEmitter(); child.stderr = new EventEmitter(); child.sent = []; child.kills = 0;
      child.stdin.write = data => child.sent.push(JSON.parse(data)); child.kill = () => child.kills++;
      children.push(child); return child;
    } });
  vm.runInContext(source.slice(start, end), sandbox);
  // computerInputWorkerRequest 已搬进 desktop/computer-script-bridge.js（批次 4 第十四刀），
  // 释放与助手结果归一已搬进 desktop/computer-input-support.js（第二十三刀）：
  // 这段切片里只剩 COMPUTER_INPUT_WORKER_ENABLED 与 worker 句柄的声明。
  // 把两个模块都装进同一个沙箱：spawn / timers / children 这些打桩点、以及「句柄只有一份」都不变
  // （句柄是切片里的词法 let，不挂在 global 上，所以用一对访问器进出同一个绑定）。
  const workerState = vm.runInContext('({ get value() { return computerInputWorker; }, set value(next) { computerInputWorker = next; } })', sandbox);
  const inputSupport = createComputerInputSupport({
    get computerInputWorker() { return workerState.value; },
    set computerInputWorker(next) { workerState.value = next; },
    get clearTimeout() { return sandbox.clearTimeout; },
    get normalizeNativeTextDiagnostic() { return normalizeNativeTextDiagnostic; },
    get normalizeNativeTargetDiagnostic() { return normalizeNativeTargetDiagnostic; },
  });
  sandbox.destroyComputerInputWorker = inputSupport.destroyComputerInputWorker;
  sandbox.normalizeComputerInputWorkerResult = inputSupport.normalizeComputerInputWorkerResult;
  sandbox.module = { exports: {} };
  vm.runInContext(fs.readFileSync(require.resolve('./computer-script-bridge'), 'utf8'), sandbox, { filename: 'computer-script-bridge.js' });
  sandbox.computerInputWorkerRequest = sandbox.module.exports.createComputerScriptBridge({
    get computerInputWorker() { return workerState.value; },
    set computerInputWorker(next) { workerState.value = next; },
    get app() { return sandbox.app; },
    get path() { return sandbox.path; },
    get spawn() { return sandbox.spawn; },
    get destroyComputerInputWorker() { return sandbox.destroyComputerInputWorker; },
    get normalizeComputerInputWorkerResult() { return sandbox.normalizeComputerInputWorkerResult; },
  }).computerInputWorkerRequest;
  const reply = (child, result) => child.stdout.emit('data', JSON.stringify({ id: child.sent.at(-1).id, result }) + '\n');
  return { sandbox, children, timers, reply };
}

test('actual resident failure normalization forwards only safe field facts to the wrapper and never to the model', async () => {
  const h = fixture(), source = fs.readFileSync(require.resolve('./main'), 'utf8'), logs = [];
  Object.assign(h.sandbox, { activeComputerAssist: { sessionId: 'a'.repeat(48) }, activeDesktopToolRequest: { toolName: 'computer_type_text' },
    computerOverlay: { withoutDecoration: operation => operation() }, nativeHitDiagnostic,
    logComputerDiagnostic: (owner, event, fields) => logs.push(formatComputerDiagnostic(owner, event, fields)),
    runWindowsInputScriptRaw: () => h.sandbox.computerInputWorkerRequest({ mode: 'execute' }, { isInputAction: true }) });
  vm.runInContext(sliceBetween(source, 'async function runWindowsInputScript(', '// Resident input helper'), h.sandbox);
  for (const ok of [false, true]) {
    const pending = h.sandbox.runWindowsInputScript('execute', { processId: 42 });
    h.reply(h.children[0], { ok, status: ok ? 'input_sent' : 'rejected', error: 'text_target_not_safe', textDiagnostic: {
      phase: 'point', reason: 'label_empty', controlType: 'ControlType.Edit', available: true, password: false, readOnly: null,
      label: 'PRIVATE', runtimeId: [42, 7], processId: 42, nested: { secret: 'PRIVATE' } },
      targetDiagnostic: { phase: 'focus', reason: 'runtime_changed', runtimeChanged: true, labelChanged: false,
        scope: { reason: ok ? 'display_refreshed' : 'business_changed', contextPresent: true, contextChanged: true, anchorChanged: false,
          businessChanged: !ok, transientPeersPresent: true, businessHash: 'd'.repeat(64), businessProfile: 'PRIVATE',
          secret: 'PRIVATE', contextHash: 'e'.repeat(64) }, runtimeId: [42, 7], label: 'PRIVATE', processId: 42 } });
    const receipt = await pending; assert.equal(Object.hasOwn(receipt, 'textDiagnostic'), false);
    assert.equal(Object.hasOwn(receipt, 'targetDiagnostic'), false);
    const field = JSON.parse(logs.at(-1)).field;
    assert.equal(field.reason, 'label_empty'); assert.equal(field.available, 1); assert.equal(field.password, 0); assert.equal(field.readOnly, null);
    const comparison = JSON.parse(logs.at(-1)).comparison;
    assert.equal(comparison.reason, 'runtime_changed'); assert.equal(comparison.runtimeChanged, 1); assert.equal(comparison.labelChanged, 0);
    assert.equal(comparison.scope.reason, ok ? 'display_refreshed' : 'business_changed'); assert.equal(comparison.scope.contextChanged, 1);
    assert.equal(comparison.scope.businessChanged, ok ? 0 : 1); assert.equal(comparison.scope.transientPeersPresent, 1);
    assert.doesNotMatch(logs.at(-1), /contextHash|businessHash|businessProfile|[de]{64}/);
    assert.doesNotMatch(logs.at(-1), /PRIVATE|runtimeId|processId|nested/);
  }
  const pending = h.sandbox.runWindowsInputScript('execute', {}); h.reply(h.children[0], { ok: false, status: 'rejected' });
  await pending; assert.equal(Object.hasOwn(JSON.parse(logs.at(-1)), 'field'), false);
  assert.equal(Object.hasOwn(JSON.parse(logs.at(-1)), 'comparison'), false);
  h.sandbox.destroyComputerInputWorker('cleanup');
});
test('focus prefers the resident helper and falls back to exactly one fresh child when it refuses', async () => {
  const spawned = [], resident = [], logs = [], childState = { value: null };
  const residentResults = [{ ok: false, status: 'target_focus_denied' }];
  // 实现已在 desktop/computer-input-runner.js：用同样的依赖装实例，不切 main.js 源码。
  const sandbox = createComputerInputRunner({ app: { isPackaged: false }, path,
    COMPUTER_INPUT_WORKER_ENABLED: true,
    activeComputerAssist: { inputMarker: 123 }, validInputMarker: () => true,
    get activeWindowsInputChild() { return childState.value; },
    set activeWindowsInputChild(value) { childState.value = value; },
    log: (message, detail) => logs.push(message + ' ' + detail),
    computerInputWorkerRequest: async payload => { resident.push(payload); return residentResults.shift() || { ok: true }; },
    spawn(exe, args, options) {
      const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
      child.kill = () => {}; spawned.push({ exe, args, options, child }); return child;
    } });
  const target = { handle: '12', processId: 34, title: 'Synthetic window' }, action = {
    expectedWindowRect: { x: 0, y: 0, width: 800, height: 600 }, expectedClientRect: { x: 0, y: 20, width: 800, height: 580 }, expectedDpi: 96 };
  const pending = sandbox.runWindowsInputScriptRaw('focus', target, { action });
  assert.equal(resident.length, 1); assert.equal(resident[0].mode, 'focus'); assert.equal(spawned.length, 0);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(spawned.length, 1); assert.equal(logs.length, 1); assert.match(logs[0], /^Computer focus fallback resident=target_focus_denied/);
  const child = spawned[0]; assert.equal(child.exe, 'powershell.exe'); assert.equal(child.options.windowsHide, true);
  assert.equal(child.args[child.args.indexOf('-Mode') + 1], 'focus');
  assert.deepEqual(JSON.parse(Buffer.from(child.args[child.args.indexOf('-ActionBase64')+1], 'base64').toString('utf8')), action);
  child.child.stdout.emit('data', JSON.stringify({ ok: false, status: 'rejected', error: 'target_focus_denied' }));
  child.child.emit('close', 0); assert.equal((await pending).ok, false); assert.equal(spawned.length, 1);
  assert.equal((await sandbox.runWindowsInputScriptRaw('focus', target, { action })).ok, true);
  assert.equal((await sandbox.runWindowsInputScriptRaw('inspect', target)).ok, true);
  assert.equal((await sandbox.runWindowsInputScriptRaw('execute', target, { action: { type: 'click' } })).ok, true);
  assert.deepEqual(resident.map(row => row.mode), ['focus', 'focus', 'inspect', 'execute']); assert.equal(spawned.length, 1);
  residentResults.push({ ok: false, status: 'rejected' });
  assert.equal((await sandbox.runWindowsInputScriptRaw('execute', target, { action: { type: 'click' } })).ok, false);
  assert.equal(spawned.length, 1, 'a refused execute is never replayed through a fresh child');
});
test('retired worker close/error events cannot kill or settle a replacement worker', async () => {
  const h = fixture(), first = h.sandbox.computerInputWorkerRequest({ mode: 'inspect' });
  h.sandbox.destroyComputerInputWorker('fixture'); await first;
  const second = h.sandbox.computerInputWorkerRequest({ mode: 'inspect' });
  h.children[0].emit('close'); h.children[0].emit('error', Error('late'));
  assert.equal(h.children[1].kills, 0); h.reply(h.children[1], { ok: true }); assert.equal((await second).ok, true);
  h.sandbox.destroyComputerInputWorker('cleanup');
});
test('pipe failures settle input as uncertain exactly once, never resend or create another worker', async () => {
  for (const pipe of ['stdin', 'stdout', 'stderr']) {
    const h = fixture(), pending = h.sandbox.computerInputWorkerRequest({ mode: 'execute' }, { isInputAction: true });
    assert.doesNotThrow(() => h.children[0][pipe].emit('error', Error('EPIPE')));
    const result = await pending; assert.equal(result.status, 'uncertain'); assert.equal(result.uncertain, true);
    h.children[0].emit('close'); assert.equal(h.children.length, 1); assert.equal(h.children[0].sent.length, 1);
  }
});
test('timed-out input stops its worker without replay; idle worker releases after 30 seconds', async () => {
  const h = fixture(), pending = h.sandbox.computerInputWorkerRequest({ mode: 'execute' }, { isInputAction: true });
  h.timers.find(t => t.ms === 10000).fn(); assert.equal((await pending).status, 'uncertain');
  const inspect = h.sandbox.computerInputWorkerRequest({ mode: 'inspect' });
  h.reply(h.children[1], { ok: true }); await inspect;
  const idle = h.timers.find(t => t.ms === 30000); assert.ok(idle); idle.fn(); assert.equal(h.children[1].kills, 1);
});
test('invalid/oversized responses and synchronous pipe errors cannot leave helpers running', async () => {
  for (const data of ['bad-json\n', 'null\n', 'x'.repeat(128 * 1024 + 1)]) {
    const h = fixture(), pending = h.sandbox.computerInputWorkerRequest({ mode: 'execute' }, { isInputAction: true });
    assert.doesNotThrow(() => h.children[0].stdout.emit('data', data));
    assert.equal((await pending).uncertain, true); assert.equal(h.children[0].kills, 1);
  }
  const h = fixture(), first = h.sandbox.computerInputWorkerRequest({ mode: 'inspect' }); h.reply(h.children[0], { ok: true }); await first;
  h.children[0].stdin.write = () => { throw Error('closed'); };
  const result = await h.sandbox.computerInputWorkerRequest({ mode: 'execute' }, { isInputAction: true });
  assert.equal(result.status, 'uncertain'); assert.equal(h.children[0].kills, 1);
});
test('worker admission is bounded; new activity cancels idle retirement', async () => {
  const h = fixture(), pending = [];
  for (let i = 0; i < 16; i++) pending.push(h.sandbox.computerInputWorkerRequest({ mode: 'inspect' }));
  assert.equal((await h.sandbox.computerInputWorkerRequest({ mode: 'execute' })).status, 'busy');
  assert.equal(h.children[0].sent.length, 16); h.sandbox.destroyComputerInputWorker('cleanup'); await Promise.all(pending);
});
test('a helper that dies before its ready handshake settles the batch as zero input', async () => {
  const h = fixture(), pending = h.sandbox.computerInputWorkerRequest({ mode: 'execute' }, { isInputAction: true });
  h.children[0].emit('close');
  const receipt = await pending;
  assert.equal(receipt.status, 'helper_unavailable');
  assert.equal(receipt.uncertain, false);
  assert.equal(receipt.ok, false);
  assert.doesNotMatch(String(receipt.error), /无法确认/);
  assert.match(String(receipt.error), /没有发出去/);
});
test('a helper that spoke but never sent the handshake keeps the uncertain verdict', async () => {
  const h = fixture(), pending = h.sandbox.computerInputWorkerRequest({ mode: 'execute' }, { isInputAction: true });
  h.children[0].stdout.emit('data', 'half a line');
  h.children[0].emit('close');
  const receipt = await pending;
  assert.equal(receipt.status, 'uncertain');
  assert.equal(receipt.uncertain, true);
});
test('once the helper reports ready, a later death stays uncertain for an input action only', async () => {
  const h = fixture(), pending = h.sandbox.computerInputWorkerRequest({ mode: 'execute' }, { isInputAction: true });
  h.children[0].stdout.emit('data', JSON.stringify({ id: 0, ready: true, status: 'ready' }) + '\n');
  h.children[0].emit('close');
  const receipt = await pending;
  assert.equal(receipt.status, 'uncertain');
  assert.equal(receipt.uncertain, true);
  const h2 = fixture(), read = h2.sandbox.computerInputWorkerRequest({ mode: 'inspect' });
  h2.children[0].stdout.emit('data', JSON.stringify({ id: 0, ready: true, status: 'ready' }) + '\n');
  h2.children[0].emit('close');
  const readReceipt = await read;
  assert.equal(readReceipt.status, 'helper_failed');
  assert.equal(readReceipt.uncertain, false);
});
