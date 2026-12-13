'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const stage = path.resolve(__dirname, '../.runtime-cache/companion-ph1/candidate-ph1-r30-daily-integration/stage/app');
const A = 'p_12345678', B = 'p_87654321', ID = '11111111-1111-4111-8111-111111111111';
class El { constructor() { this.children = []; this.events = {}; } append(...items) { this.children.push(...items); } replaceChildren() { this.children = []; } addEventListener(event, fn) { this.events[event] = fn; } }

test('actual work card targets its own host task and persona when stopping', async () => {
  const { create } = require(path.join(stage, 'ui/r28-work-progress-ui'));
  const root = new El(), calls = [];
  const ui = create({ createElement: () => new El() }, { cancelReadonlyWork: async value => { calls.push(value); return { ok: true }; } },
    { persona: () => A, container: () => root });
  ui.render({ id: ID, personaId: A, operation: 'qq_process', status: 'starting', calls: 0 });
  await root.children[0].children[1].events.click();
  assert.deepEqual(calls, [{ taskId: ID, personaId: A }]);
});

test('actual IPC rejects stale/cross-role task IDs without cancelling another task', async () => {
  const source = fs.readFileSync(path.join(stage, 'desktop/ipc-chat.js'), 'utf8');
  const start = source.indexOf("ipcMain.handle('r24:cancel-work'"), end = source.indexOf("require('./trial-model-quit')", start);
  assert(start >= 0 && end > start);
  let handler, current = { taskId: ID, personaId: A }, cancels = 0;
  const readonlyWork = { current: () => current, cancel: async id => { assert.equal(id, current.taskId); cancels++; return { ok: true }; } };
  const context = vm.createContext({ ipcMain: { handle: (_name, fn) => { handler = fn; } }, deps: { isTrustedMainFrame: () => true },
    readonlyWork, hostView: { current: () => ({ personaId: A }) },
    dshBridge: { invalidate: async () => { throw Error('scoped stop must not invalidate a different source'); } } });
  vm.runInContext(source.slice(start, end), context);
  assert.equal((await handler({}, { taskId: '22222222-2222-4222-8222-222222222222', personaId: A })).ok, false);
  assert.equal((await handler({}, { taskId: ID, personaId: B })).ok, false);
  assert.equal(cancels, 0);
  assert.equal((await handler({}, { taskId: ID, personaId: A })).ok, true); assert.equal(cancels, 1);
  current = null; assert.equal((await handler({}, { taskId: ID, personaId: A })).ok, false); assert.equal(cancels, 1);
});

test('actual readonly owner rechecks the ID and waits for pending cleanup before returning', async () => {
  const { create } = require(path.join(stage, 'desktop/r24-readonly-task'));
  const progress = require(path.join(stage, 'desktop/r28-work-progress')).create({ currentPersona: () => A });
  let finishDialog;
  const work = create({ mainWindow: { isDestroyed: () => false, isVisible: () => true }, r28WorkProgress: progress,
    dialog: { showMessageBox: () => new Promise(resolve => { finishDialog = resolve; }) },
    get readonlyDshOptions() { throw Error('cancelled before model/tool permission'); } });
  const running = work({ text: '检查QQ是否正在运行', personaId: A, requestId: 'owned-request' });
  const current = work.current(); assert.equal(current.personaId, A);
  assert.equal((await work.cancel('wrong-task')).ok, false);
  let settled = false; const cancellation = work.cancel(current.taskId).then(result => { settled = true; return result; });
  await Promise.resolve(); assert.equal(settled, false);
  finishDialog({ response: 0 }); await running; assert.equal((await cancellation).ok, true);
  assert.equal(work.current(), null); await work.close();
});
