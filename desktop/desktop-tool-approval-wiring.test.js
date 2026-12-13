'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const { createDesktopToolApproval } = require('./desktop-tool-approval');

// Execute the actual main.js assembly against the real approval module. No Electron,
// window, input helper, backend or model is started. Strict anchors fail on a moved block.
const mainSource = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const wiring = sliceBetween(mainSource, 'const {\n  runDesktopApprovalPump,',
  '\n// 窗口与托盘创建族（createMainWindow / createPetWindow / createTray）');

function fixture() {
  const ledger = { dialogs: [], actions: [], requests: [], clearTargets: 0, clearSnapshots: 0, killed: 0 };
  let context;
  let captured;
  const state = {
    activeDesktopActionRequestId: null,
    activeDesktopToolRequest: { requestId: 'fixture-request', runId: 'fixture-run', stepId: 'step-1',
      expiresAtMs: Date.now() + 60000 },
    activeUiaChild: { kill() { ledger.killed += 1; } },
    appToken: 'fixture-only', backendReady: true, approvalPumpRunning: false,
    quitting: false, systemScreenLocked: false,
    approvalPumpRecovery: { reset() {}, schedule() { throw Error('unexpected recovery'); } },
    computerOverlay: { withoutDecoration: async callback => callback() },
    desktopToolSnapshots: { clear() { ledger.clearSnapshots += 1; } },
    desktopToolTargets: { clear() { ledger.clearTargets += 1; } },
    mainWindow: { isDestroyed: () => false, show() {}, focus() {} },
    dialog: { async showMessageBox(...args) { ledger.dialogs.push(args); return { response: 1 }; } },
    dshApprovalDialogOptions: () => ({ message: 'fixture approval' }),
    normalizeDshApprovalRequest: request => request,
    shouldApproveDshRequest: (_request, response, locked) => response === 1 && !locked,
    log() {},
    async requestApi(route, options) {
      ledger.requests.push({ route, options });
      if (route === '/app/api/approvals/next') {
        context.quitting = true; // One bounded polling iteration; no real sleep or network.
        return { ok: true, request: { requestId: 'approval-1' } };
      }
      return { ok: true };
    },
    async performUiaActionRequest(snapshots, payload, actionType, options) {
      ledger.actions.push({ snapshots, payload, actionType, options });
      return { ok: true, status: 'fixture_executed' };
    },
  };
  context = vm.createContext({ ...state,
    createDesktopToolApproval(deps) { captured = deps; return createDesktopToolApproval(deps); } });
  vm.runInContext(wiring + '\nglobalThis.fixtureApi = { runDesktopApprovalPump, cancelActiveDesktopToolRequest, handleDesktopToolAction };',
    context, { timeout: 1000 });
  return { context, deps: captured, api: context.fixtureApi, ledger, sourceKeys: Object.keys(state) };
}

const act = h => h.api.handleDesktopToolAction({ snapshot_token: 'fixture-snapshot', ref: 1, text: 'fixture' },
  'set_text', 'fixture-request');

test('every main approval dependency is a live accessor rather than a captured startup value', () => {
  const h = fixture();
  assert.deepEqual(Object.keys(h.deps).sort(), h.sourceKeys.slice().sort());
  for (const key of h.sourceKeys) {
    assert.equal(typeof Object.getOwnPropertyDescriptor(h.deps, key).get, 'function', key);
    const updated = Symbol(key);
    h.context[key] = updated;
    assert.equal(h.deps[key], updated, key + ' must read its matching main variable after replacement');
  }
});

test('all three approval setters write the matching main slot without overwriting a neighbour', () => {
  const h = fixture();
  for (const key of ['activeDesktopActionRequestId', 'activeDesktopToolRequest', 'approvalPumpRunning']) {
    const before = Object.fromEntries(h.sourceKeys.map(name => [name, h.context[name]]));
    const updated = Symbol(key);
    h.deps[key] = updated;
    for (const name of h.sourceKeys) {
      assert.equal(h.context[name], name === key ? updated : before[name], key + ' must change only ' + key);
    }
  }
});

test('main approval wiring sees a lock that arrives after construction and issues zero actions', async () => {
  const h = fixture();
  h.context.systemScreenLocked = true;
  const result = await act(h);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'denied');
  assert.equal(h.ledger.actions.length, 0);
  assert.equal(h.context.activeDesktopActionRequestId, null);
});

test('main approval wiring lets the live request run through the actual module', async () => {
  const h = fixture();
  assert.equal((await act(h)).status, 'fixture_executed');
  assert.equal(h.ledger.actions.length, 1);
  assert.equal(h.ledger.actions[0].snapshots, h.context.desktopToolSnapshots);
  assert.equal(h.ledger.actions[0].options.requestIsCurrent(), true);
  assert.equal(h.context.activeDesktopActionRequestId, null, 'finally writes the main slot back');
});

test('main approval requestIsCurrent observes lock, shutdown and request replacement after dispatch', async () => {
  const h = fixture();
  await act(h);
  const current = h.ledger.actions[0].options.requestIsCurrent;
  assert.equal(current(), true);
  h.context.systemScreenLocked = true;
  assert.equal(current(), false);
  h.context.systemScreenLocked = false;
  h.context.quitting = true;
  assert.equal(current(), false);
  h.context.quitting = false;
  h.context.activeDesktopToolRequest = { requestId: 'another-request', expiresAtMs: Date.now() + 60000 };
  assert.equal(current(), false);
  h.context.activeDesktopToolRequest = null;
  assert.equal(current(), false);
});

test('main approval cancellation clears the main pending/action slots and uses the current helper', async () => {
  const h = fixture();
  h.context.activeDesktopActionRequestId = 'fixture-request';
  h.api.cancelActiveDesktopToolRequest('fixture-stop');
  assert.equal(h.context.activeDesktopToolRequest, null);
  assert.equal(h.context.activeDesktopActionRequestId, null);
  assert.equal(h.ledger.clearTargets, 1);
  assert.equal(h.ledger.clearSnapshots, 1);
  assert.equal(h.ledger.killed, 1);
  assert.equal(h.ledger.requests.length, 1);
  assert.equal(h.ledger.requests[0].route, '/app/api/tools/cancel');
  assert.deepEqual(JSON.parse(h.ledger.requests[0].options.body), {
    request_id: 'fixture-request', run_id: 'fixture-run', step_id: 'step-1',
  });
  assert.equal((await act(h)).status, 'cancelled');
  assert.equal(h.ledger.actions.length, 0);
});

for (const key of ['backendReady', 'appToken']) {
  test('main approval cancellation does not contact a backend after ' + key + ' changes', () => {
    const h = fixture();
    h.context[key] = key === 'backendReady' ? false : '';
    h.api.cancelActiveDesktopToolRequest();
    assert.equal(h.context.activeDesktopToolRequest, null);
    assert.equal(h.ledger.requests.length, 0);
  });
}

test('main approval pump writes the main running flag and defers to the current window and dialog', async () => {
  const h = fixture();
  const replacementWindow = { isDestroyed: () => false, show() {}, focus() {} };
  h.context.mainWindow = replacementWindow;
  const pending = h.api.runDesktopApprovalPump();
  assert.equal(h.context.approvalPumpRunning, true);
  await pending;
  assert.equal(h.context.approvalPumpRunning, false);
  assert.equal(h.ledger.dialogs.length, 1);
  assert.equal(h.ledger.dialogs[0][0], replacementWindow);
  assert.deepEqual(JSON.parse(h.ledger.requests[1].options.body), { request_id: 'approval-1', approved: true });
});

test('main approval pump uses live lock state and never opens a dialog after lock', async () => {
  const h = fixture();
  h.context.systemScreenLocked = true;
  await h.api.runDesktopApprovalPump();
  assert.equal(h.ledger.dialogs.length, 0);
  assert.deepEqual(JSON.parse(h.ledger.requests[1].options.body), { request_id: 'approval-1', approved: false });
});
