'use strict';
const { sliceBetweenAfter } = require('../scripts/test-slice.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const { resolveComputerIntent } = require('./computer-intent-router');
const { normalizeComputerIntentRequest, computerTaskCapabilities } = require('./computer-capabilities');
const { normalizeComputerTaskRequest } = require('./computer-task-protocol');
const { createComputerTaskEntry } = require('./computer-task-entry');
const envelope = (task = '帮我用浏览器打开 B 站', id = 'a', extra = {}) => ({ requestId: id.repeat(48),
  request: { protocolVersion: 3, mode: 'operate', task, ...extra } });
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const calls = [], state = { time: 1000, flag: true, unavailable: false, busy: false };
  const timers = new Set();
  const forbidden = () => { throw Error('R1 must not discover, invoke a model, capture or inject input'); };
  const deps = { now: () => state.time, routingEnabled: () => state.flag, browserUnavailable: () => state.unavailable,
    unavailable: () => true, enabled: () => false, busy: () => state.busy,
    readPolicy: () => ({ revision: '0'.repeat(64), apps: [] }), record: forbidden, revoke: forbidden,
    modelStatus: forbidden, listWindows: forbidden, listInstalledApps: forbidden, identity: forbidden,
    capture: forbidden, execute: forbidden, launch: forbidden, activate: forbidden,
    publish: (...value) => calls.push(['status', ...value]),
    confirmBrowserOpen: async (proposal, { signal }) => { calls.push(['confirm', proposal, signal]); return true; },
    openBrowserURL: async url => { calls.push(['open', url]); },
    preparationClock: { setTimer: (fn, ms) => { const timer = { fn, ms }; timers.add(timer); return timer; }, clearTimer: timer => timers.delete(timer) },
  };
  const entry = createComputerTaskEntry(deps);
  return { entry, deps, calls, state, timers };
}
test('R1 capability table distinguishes permission, disabled and unsupported; V3 cannot forge resource grants', () => {
  assert.equal(computerTaskCapabilities(true).routes[0].status, 'requires_permission');
  assert.equal(computerTaskCapabilities(false).routes[0].status, 'disabled');
  assert.equal(computerTaskCapabilities('true').routingEnabled, false);
  assert.equal(computerTaskCapabilities(true).routes.at(-1).status, 'unsupported');
  assert.equal(normalizeComputerTaskRequest(envelope().request).ok, false);
  const result = normalizeComputerIntentRequest(envelope().request);
  assert.equal(result.ok, true); assert.equal(result.request.protocolVersion, 2);
  assert.equal(result.request.maxSteps, 10); assert.equal(result.request.maxDurationSeconds, 120);
  for (const extra of [{ mode: 'chat' }, { resource: 'web-page-observe' }, { url: 'https://www.bilibili.com/' },
    { choiceRef: 'b'.repeat(48) }, { maxSteps: 41 }, { maxDurationSeconds: 601 }, { maxSteps: 0 },
    { maxDurationSeconds: 0 }, { approve: true }, { task: '\u0000' }, { task: 'x'.repeat(1001) }])
    assert.equal(normalizeComputerIntentRequest(envelope(undefined, 'a', extra).request).ok, false, JSON.stringify(extra));
});
test('QQ input and sending fail early without any model, capture, discovery or application permission request', async () => {
  for (const task of ['帮我用qq给某人发一个111', '在QQ输入你好', '打开QQ给朋友发送消息', '请帮我用QQNT打字']) {
    assert.equal(resolveComputerIntent(task).code, 'qq_input_unsupported');
    for (const protocolVersion of [2, 3]) {
      const h = fixture();
      const result = await h.entry.prepareTask(envelope(task, 'a', { protocolVersion }));
      assert.equal(result.code, 'qq_input_unsupported'); assert.deepEqual(h.calls, []);
    }
  }
  for (const task of ['打开QQ', '在QQ查看联系人', '用记事本输入QQ发送消息', '用Bing搜索QQ发送消息教程']) {
    assert.notEqual(resolveComputerIntent(task).code, 'qq_input_unsupported');
  }
});

test('R1 host-maintained exact site aliases and precise HTTPS routes', () => {
  for (const task of ['打开B站', '请帮我打开哔哩哔哩首页', '帮我用浏览器打开 B 站', '打开浏览器访问bilibili',
    'open https://www.bilibili.com/ in the default browser', '访问 https://www.bilibili.com/']) {
    assert.deepEqual(resolveComputerIntent(task), { kind: 'browser-open', url: 'https://www.bilibili.com/' }, task);
  }
  assert.deepEqual(resolveComputerIntent('打开 https://www.microsoft.com/windows/'), { kind: 'browser-open', url: 'https://www.microsoft.com/windows/' });
});
test('R1 refuses partial compound tasks, unsafe URLs and ambiguous browser intent without guessing', () => {
  for (const task of ['打开浏览器', '打开网站', '打开网页', '打开B站并登录', '打开B站搜索鲸鱼',
    '打开 https://user:pass@www.bilibili.com/', '打开 http://www.bilibili.com/', '打开 https://127.0.0.1/',
    '打开 https://host.local/', '打开 https://www.bilibili.com/?token=secret', '打开 https://www.bilibili.com/#x',
    '打开 https://www.bilibili.com/login', '打开 https://www.bilibili.com/../', '打开 https://www.bilibili.com:443/',
    '打开 https://www.bilibili.com/ 然后点击登录', '打开 file:///D:/private.txt', '打开 javascript:alert(1)',
    '打开 data:text/html,test', '打开 custom:run'])
    assert.equal(resolveComputerIntent(task).kind, 'needs-information', task);
  for (const task of ['打开QQ', '在记事本输入“打开B站”', '帮我用记事本输入你好', '不要打开B站'])
    assert.equal(resolveComputerIntent(task).kind, 'native-app', task);
});
test('R1 exact URL confirmation then one open receipt works with backend, V2 and model unavailable', async () => {
  const h = fixture(); const result = await h.entry.prepareTask(envelope());
  assert.equal(result.ok, true); assert.equal(result.goalVerified, false); assert.equal(result.outcome, 'open_requested');
  assert.equal(result.localOnly, true); assert.match(result.text, /尚未核实/);
  const confirm = h.calls.find(row => row[0] === 'confirm')[1];
  assert.equal(confirm.url, 'https://www.bilibili.com/'); assert.equal(confirm.expiresAtMs, 121000);
  assert.equal(confirm.task, envelope().request.task); assert.equal(confirm.operation, 'browser-url-open');
  assert.deepEqual(h.calls.filter(row => row[0] === 'open'), [['open', 'https://www.bilibili.com/']]);
  assert.equal(h.calls.at(-1)[1], 'open_requested');
  assert.equal(h.entry.isBusy(), false); assert.equal(h.timers.size, 0); assert.equal(h.entry.intentProgress(), null);
  assert.equal((await h.entry.prepareTask(envelope())).code, 'expired_preparation');
  assert.equal((await h.entry.prepareTask({ ...envelope(), request: { ...envelope().request, protocolVersion: 2 } })).code, 'expired_preparation');
});
test('R1 missing information has no discovery, confirmation or execution, and cannot replay', async () => {
  const h = fixture(); const result = await h.entry.prepareTask(envelope('打开浏览器'));
  assert.equal(result.needsInformation, true); assert.equal(result.code, 'browser_url_required'); assert.deepEqual(h.calls, []);
  assert.equal((await h.entry.prepareTask(envelope())).code, 'expired_preparation');
});
test('R1 feature-off, unavailable workspace, busy and forged envelopes never open', async () => {
  for (const [field, value, code] of [['flag', false, 'feature_disabled'], ['unavailable', true, 'not_ready'], ['busy', true, 'busy']]) {
    const h = fixture(); h.state[field] = value;
    assert.equal((await h.entry.prepareTask(envelope())).code, code); assert.deepEqual(h.calls, []);
  }
  const h = fixture();
  for (const raw of [{ ...envelope(), url: 'https://www.bilibili.com/' }, { ...envelope(), requestId: 'fake' },
    envelope(undefined, 'a', { resource: 'web-page-observe' })]) assert.equal((await h.entry.prepareTask(raw)).ok, false);
  assert.deepEqual(h.calls, []);
});
test('R1 legacy V2 requests stay legacy, and cancellation tombstones cover both protocols', async () => {
  const h = fixture();
  assert.equal((await h.entry.prepareTask({ ...envelope(), request: { ...envelope().request, protocolVersion: 2 } })).ok, false);
  assert.equal(h.calls.some(row => row[0] === 'open'), false);
  assert.equal((await h.entry.prepareTask(envelope())).code, 'expired_preparation');
  h.entry.cancelPreparation('b'.repeat(48));
  assert.equal((await h.entry.prepareTask(envelope(undefined, 'b'))).code, 'expired_preparation');
  assert.equal((await h.entry.prepareTask({ ...envelope(undefined, 'b'), request: { ...envelope().request, protocolVersion: 2 } })).code, 'expired_preparation');
});
test('R1 declining native consent never opens', async () => {
  const h = fixture(); h.deps.confirmBrowserOpen = async () => false;
  const result = await h.entry.prepareTask(envelope());
  assert.equal(result.cancelled, true); assert.equal(h.calls.some(row => row[0] === 'open'), false);
  assert.equal(h.calls.at(-1)[1], 'stopped');
});
test('R1 cancellation, lock/hide, feature revocation and original expiry block late consent', async () => {
  for (const change of ['cancel', 'unavailable', 'flag', 'expiry']) {
    const h = fixture(), late = deferred(); h.deps.confirmBrowserOpen = () => late.promise;
    const run = h.entry.prepareTask(envelope(undefined, 'a', { maxSteps: 1, maxDurationSeconds: 1 })); await tick();
    assert.equal(h.entry.intentProgress().steps, 0); assert.equal(h.entry.intentProgress().expiresAtMs, 2000);
    if (change === 'cancel') h.entry.cancel();
    else if (change === 'unavailable') h.state.unavailable = true;
    else if (change === 'flag') h.state.flag = false;
    else { h.state.time = 2000; [...h.timers][0].fn(); }
    late.resolve(true); const result = await run;
    assert.equal(result.ok, false, change); assert.equal(h.calls.some(row => row[0] === 'open'), false, change);
    assert.equal(h.entry.isBusy(), false); assert.equal(h.timers.size, 0);
  }
});
test('R1 serializes concurrent task preparation and does not duplicate one URL request', async () => {
  const h = fixture(), consent = deferred(); h.deps.confirmBrowserOpen = () => consent.promise;
  const first = h.entry.prepareTask(envelope()); await tick();
  assert.equal((await h.entry.prepareTask(envelope(undefined, 'b'))).code, 'busy');
  consent.resolve(true); assert.equal((await first).ok, true);
  assert.equal(h.calls.filter(row => row[0] === 'open').length, 1);
});
test('R1 cancelled/expired issued open is uncertain, retains shared slot until settlement, never retries', async () => {
  for (const change of ['cancel', 'expiry']) {
    const h = fixture(), external = deferred(); h.deps.openBrowserURL = url => { h.calls.push(['open', url]); return external.promise; };
    const first = h.entry.prepareTask(envelope(undefined, 'a', { maxDurationSeconds: 1 })); await tick();
    assert.equal(h.entry.intentProgress().steps, 1);
    if (change === 'cancel') h.entry.cancel(); else { h.state.time = 2000; [...h.timers][0].fn(); }
    const result = await first; assert.equal(result.uncertain, true); assert.equal(result.code, 'browser_open_uncertain');
    assert.equal(h.entry.isBusy(), true); assert.equal((await h.entry.prepareTask(envelope(undefined, 'b'))).code, 'busy');
    external.resolve(); await tick(); assert.equal(h.entry.isBusy(), false);
    assert.equal(h.calls.filter(row => row[0] === 'open').length, 1); assert.equal(h.timers.size, 0);
  }
});
test('R1 executor failure after attempted open is uncertain, not retried or marked page verified', async () => {
  const h = fixture(); h.deps.openBrowserURL = () => { throw Error('native request failed'); };
  const result = await h.entry.prepareTask(envelope()); assert.equal(result.uncertain, true); assert.equal(result.ok, false);
  assert.equal(h.entry.isBusy(), false); assert.equal(h.timers.size, 0);
});
test('R1 notification failures cannot strand task ownership or cause an external request retry', async () => {
  const h = fixture(); h.deps.publish = status => { if (status === 'open_requested') throw Error('closed renderer'); };
  await assert.rejects(h.entry.prepareTask(envelope()), /closed renderer/);
  assert.equal(h.entry.isBusy(), false); assert.equal(h.timers.size, 0);
  assert.equal(h.calls.filter(row => row[0] === 'open').length, 1);
  assert.equal((await h.entry.prepareTask(envelope())).code, 'expired_preparation');
});
test('R1 production native dialog defaults to cancel, includes exact scope, and uses URL-only shell API', async () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8'), nativeCalls = [], context = {
    preferences: { computerTaskRoutingEnabled: true }, process: { platform: 'win32' }, systemScreenLocked: false,
    quitting: false, dataMigrationInProgress: false, mainWindow: { isDestroyed: () => false, isVisible: () => true },
    computerNativeDialogDepth: 0, dialog: { showMessageBox: async (window, options) => { nativeCalls.push(options); return { response: 0 }; } },
    shell: { openExternal: async (...args) => nativeCalls.push(args) },
  };
  const fragment = sliceBetweenAfter(source, '  routingEnabled: () =>', '  enabled: () =>');
  const deps = vm.runInNewContext(`({${fragment}})`, context), controller = new AbortController();
  assert.equal(deps.browserUnavailable(), false); context.systemScreenLocked = true; assert.equal(deps.browserUnavailable(), true); context.systemScreenLocked = false;
  assert.equal(await deps.confirmBrowserOpen({ operation: 'browser-url-open', url: 'https://www.bilibili.com/',
    task: '打开B站', expiresAtMs: Date.now() + 60000 }, { signal: controller.signal }), true);
  assert.equal(nativeCalls[0].defaultId, 1); assert.equal(nativeCalls[0].cancelId, 1);
  assert.equal(nativeCalls[0].signal, controller.signal); assert.match(nativeCalls[0].detail, /https:\/\/www.bilibili.com\//);
  assert.match(nativeCalls[0].detail, /无法约束后续页面或证明已加载/); assert.equal(context.computerNativeDialogDepth, 0);
  controller.abort(); assert.equal(await deps.confirmBrowserOpen({ operation: 'browser-url-open' }, { signal: controller.signal }), false);
  await deps.openBrowserURL('https://www.bilibili.com/'); assert.deepEqual(nativeCalls.at(-1), ['https://www.bilibili.com/']);
});

test('G2-H1-2 an explicit submit intent is derived from the user text only', () => {
  // 明确提交措辞 → 产生 siteSubmit（并保留输入能力：提交流程内必须先有真实填写来源）
  const submit = resolveComputerIntent('在独立受控浏览器提交动态页面 https://example.com/order 把商品信息填好并提交');
  assert.equal(submit.kind, 'browser-semantic');
  assert.equal(submit.siteSubmit, true);
  assert.equal(submit.siteInput, true);
  assert.equal(submit.siteObserve, true);
  assert.equal(submit.url, 'https://example.com/order');
  assert.equal(resolveComputerIntent('在独立受控浏览器填写并提交动态页面 https://example.com/order 下单').siteSubmit, true);
  // 无明确提交措辞：填写 / 观察 / 加载 / 普通任务 一律保持原类别（零行为升级）
  const input = resolveComputerIntent('在独立受控浏览器填写动态页面 https://example.com/order 输入普通内容');
  assert.equal(input.siteInput, true); assert.equal(input.siteSubmit, undefined);
  assert.equal(resolveComputerIntent('在独立受控浏览器观察动态页面 https://example.com/').siteSubmit, undefined);
  assert.equal(resolveComputerIntent('在独立受控浏览器加载动态页面 https://example.com/').siteSubmit, undefined);
  assert.equal(resolveComputerIntent('帮我打开 B 站').siteSubmit, undefined);
  // 缺地址 / 非 HTTPS：需补充信息，不执行
  const missing = resolveComputerIntent('在独立受控浏览器提交动态页面');
  assert.equal(missing.kind, 'needs-information'); assert.match(missing.error, /HTTPS/);
  assert.equal(resolveComputerIntent('在独立受控浏览器提交动态页面 http://example.com/order 提交').kind, 'needs-information');
});
