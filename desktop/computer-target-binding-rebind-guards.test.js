'use strict';
// 改绑（rebindComputerApplicationWindow）七道早退闸门的判据测试。
// 以前只被三条链路间接跑到，闸门本身没有一条独立的断言：其中 `input_in_flight` 守的是
// 「已经发出去的输入绝不重放」这条红线 —— 它若被删掉，全量测试照样全绿（第八十八次改坏法量出来的）。
// 这里每条闸门都只看两件事：返回 null，以及日志里那一条 reason= 的拒绝码；正向对照证明七道闸门都过了会真的去读窗口列表。
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { createComputerTargetBinding } = require('./computer-target-binding');
const { sameAppIdentity } = require('./windows-app-identity');

const IMAGE = { processId: 1200, processStarted: '123456789012345', imagePath: 'C:\\Notepad.exe', imageSha256: 'a'.repeat(64) };

function makeContext(overrides = {}) {
  const context = {
    binding: { sourceId: 'window:12345:0', processId: 1200, title: 'Notepad', v2Identity: IMAGE, v2Grant: { id: 'grant' } },
    authorization: { identity: IMAGE, signal: undefined, expiresAtMs: 9e15 },
    session: { get: () => ({ status: 'running', expiresAtMs: 9e15 }) },
    cancelled: false,
    terminalStatus: '',
    applicationScopes: new Map(),
    inputInFlight: false,
    toolInFlight: false,
    verifyingInput: false,
    ...overrides,
  };
  return context;
}

function harness(overrides = {}, options = {}) {
  const context = makeContext(overrides);
  const logs = [];
  const calls = { list: 0, identity: 0, capture: 0 };
  const deps = {
    app: { isPackaged: false },
    process: { resourcesPath: 'C:\\res' },
    __dirname,
    path,
    log: (...args) => logs.push(args),
    sameAppIdentity,
    REBINDABLE_STATUSES: new Set(['running', 'paused', 'pause_requested', 'resume_pending']),
    REBIND_DEFERRED_STATUSES: new Set(['paused', 'pause_requested', 'resume_pending']),
    REBIND_ROUNDS: options.rounds || 1,
    REBIND_ROUND_DELAY_MS: 1,
    REBIND_CANDIDATE_LIMIT: 4,
    waitForComputerState: async () => true,
    computerV2Entry: { verifyGrant: async () => true },
    runWindowsAppHost: async () => { calls.list += 1; return { ok: true, windows: [] }; },
    readWindowAppIdentity: async () => { calls.identity += 1; return IMAGE; },
    captureComputerWindowObservation: async () => { calls.capture += 1; return { ok: false, status: 'not_used' }; },
    readWindowLease: async () => ({ ok: false }),
    createComputerWindowLease: () => null,
    watchComputerApplicationLease: () => ({ ready: Promise.resolve(false), stop() {} }),
    computerTaskPreview: { clear() {} },
    desktopToolSnapshots: { clear() {} },
    publishComputerAssistStatus: () => {},
    crypto: { randomBytes: () => Buffer.alloc(24) },
  };
  deps.activeComputerAssist = options.inactive ? {} : context;
  const module = createComputerTargetBinding(deps);
  return { context, deps, logs, calls, module };
}

function rejectLog(logs) {
  const row = logs.find((item) => item[0] === 'Computer window rebind rejected');
  assert.ok(row, '必须记一条 Computer window rebind rejected：' + JSON.stringify(logs));
  return String(row[1]);
}

async function expectRejected(harnessResult, code, cause = 'lease_recheck') {
  const result = await harnessResult.module.rebindComputerApplicationWindow(harnessResult.context, cause);
  assert.equal(result, null, '被拒的改绑必须返回 null');
  const line = rejectLog(harnessResult.logs);
  assert.match(line, new RegExp('reason=' + code + '(;|$)'));
  assert.match(line, new RegExp('cause=' + cause + '$'));
  assert.equal(harnessResult.calls.list, 0, '闸门没过就不许去读窗口列表');
}

test('第 149 行闸门：绑定里没有 sourceId 时 no_binding', async () => {
  const h = harness({ binding: { processId: 1200, v2Identity: IMAGE } });
  await expectRejected(h, 'no_binding');
});

test('第 150 行闸门：不是当前任务 / 已取消 / 已终态 / 无授权，一律 not_active', async () => {
  const inactive = harness({}, { inactive: true });
  await expectRejected(inactive, 'not_active');
  const cancelled = harness({ cancelled: true });
  await expectRejected(cancelled, 'not_active');
  const terminal = harness({ terminalStatus: 'completed' });
  await expectRejected(terminal, 'not_active');
  const unauthorised = harness({ authorization: null });
  await expectRejected(unauthorised, 'not_active');
});

test('第 151 行闸门：只读文本窗口（documentScope）不改绑', async () => {
  const h = harness({ authorization: { identity: IMAGE, signal: undefined, expiresAtMs: 9e15, documentScope: true } });
  await expectRejected(h, 'document_scope');
});

test('第 152 行闸门：多应用作用域（applicationScopes 非空）不改绑', async () => {
  const h = harness({ applicationScopes: new Map([['ref-1', { ref: 'ref-1' }]]) });
  await expectRejected(h, 'multi_app');
});

test('第 154 行闸门：输入在飞行中（含工具在飞行、正在核验）一律 input_in_flight —— 已发出的输入绝不重放', async () => {
  const input = harness({ inputInFlight: true });
  await expectRejected(input, 'input_in_flight');
  const tool = harness({ toolInFlight: true });
  await expectRejected(tool, 'input_in_flight');
  const verifying = harness({ verifyingInput: true });
  await expectRejected(verifying, 'input_in_flight');
});

test('第 155 行闸门：会话不在可改绑状态时 not_running', async () => {
  const h = harness({ session: { get: () => ({ status: 'stopping', expiresAtMs: 9e15 }) } });
  await expectRejected(h, 'not_running');
});

test('第 156 行闸门：绑定没有身份快照、或与授权身份不同源时 grant_mismatch', async () => {
  const noIdentity = harness({ binding: { sourceId: 'window:12345:0', processId: 1200 } });
  await expectRejected(noIdentity, 'grant_mismatch');
  const otherImage = { ...IMAGE, imageSha256: 'b'.repeat(64) };
  const wrongGrant = harness({ authorization: { identity: otherImage, signal: undefined, expiresAtMs: 9e15 } });
  await expectRejected(wrongGrant, 'grant_mismatch');
});

test('正向对照：七道闸门都过时真的去读窗口列表，没候选才 no_candidate', async () => {
  const h = harness();
  const result = await h.module.rebindComputerApplicationWindow(h.context, 'lease_recheck');
  assert.equal(result, null);
  assert.equal(h.calls.list, 1, '闸门全过必须读一次窗口列表');
  assert.match(rejectLog(h.logs), /reason=no_candidate; cause=lease_recheck$/);
});

test('正向对照：默认要求前台，requireForeground=false 只影响后面的抓帧参数，不绕过任何闸门', async () => {
  const h = harness();
  await h.module.rebindComputerApplicationWindow(h.context, 'resume_pending', { requireForeground: false });
  assert.equal(h.calls.list, 1);
  assert.match(rejectLog(h.logs), /reason=no_candidate; cause=resume_pending$/);
});
