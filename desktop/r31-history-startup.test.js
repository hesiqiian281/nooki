'use strict';
// Actual candidate renderer functions, with owned synthetic DOM/IPC only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const root = path.resolve(__dirname, '..');
const app = path.resolve(root, process.env.WHALE_HISTORY_TEST_APP ||
  '.runtime-cache/companion-ph1/candidate-ph1-r31-history-startup/stage/app');
assert(app.startsWith(path.join(root, '.runtime-cache/companion-ph1') + path.sep));
const source = fs.readFileSync(path.join(app, 'ui/app.js'), 'utf8');
const A = 'p_12345678', B = 'p_87654321';
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function fixture() {
  const nodes = new Map(), rows = [], events = {}, calls = [];
  const node = () => ({ hidden: false, value: 'hybrid', textContent: '', dataset: {},
    style: {}, classList: { toggle() {} }, addEventListener(type, handler) { this[type] = handler; },
    querySelector: () => ({ textContent: '' }), querySelectorAll: () => [],
    setAttribute() {}, append() {} });
  const $ = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  $('message-list').querySelectorAll = () => rows.map(row => ({ remove() { const i = rows.indexOf(row); if (i >= 0) rows.splice(i, 1); } }));
  const state = { personaId: A, personas: [], attachments: [], page: 'chat', busy: false };
  let ready = false, read = async () => ({ ok: true, messages: Array.from({ length: 44 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', content: '自有合成消息 ' + i, message_id: 'synthetic-' + i,
  })) });
  const context = vm.createContext({ state, $, crypto: { randomUUID: () => 'owned-context' },
    document: { title: '', visibilityState: 'visible', addEventListener(type, handler) { events[type] = handler; } },
    window: { addEventListener() {}, whaleApp: {
      state: async () => ({ backendReady: ready, baseUrl: '', dailyPreview: true, packaged: true }),
      personas: async () => { calls.push('personas'); return { ok: true, personas: [{ id: A, name: '合成 N1+B' }, { id: B, name: '合成 B' }] }; },
      history: async (personaId, mode) => {
        calls.push(['ipc', personaId, mode]);
        if (!ready) return { ok: false, code: 'backend_down', error: '尚未就绪' };
        calls.push(['http', personaId, mode]); return read(personaId, mode);
      },
    } }, localStorage: { setItem() {} }, clearQuote() {}, showToast() {},
    renderPersonas() {}, renderRelationship(value) { state.relationship = value; }, stopActiveSpeech() {},
    signatureText: () => '合成签名状态', refreshModelStatus: async () => {}, refreshPreferences: async () => {},
    refreshNapcatStatus() {}, loadConsole() {}, refreshBackgroundTasks() {}, syncComputerAssistStatus() {},
    computerTaskUI: { refresh() {} },
    appendMessage(...args) { rows.push(args); return { classList: { add() {} } }; },
  });
  vm.runInContext(sliceBetween(source, 'function updateStatus(', 'async function refreshModelStatus('), context);
  vm.runInContext(sliceBetween(source, 'async function refreshState()', 'function renderPersonas()'), context);
  vm.runInContext(sliceBetween(source, 'async function refreshPersonas()', 'function applyPreferences('), context);
  const historyStart = source.includes('function historyScope()') ? 'function historyScope()' : 'async function loadHistory()';
  vm.runInContext('let petExpressionContextId, petExpressionRequestId;' + sliceBetween(source, historyStart, 'async function sendMessage('), context);
  vm.runInContext(sliceBetween(source, "document.addEventListener('DOMContentLoaded'", 'const refreshStateTimer ='), context);
  return { context, state, $, rows, calls, events, setReady(value) { ready = value; }, setRead(value) { read = value; } };
}

test('restored valid role loads its 44 synthetic messages after backend readiness, without repeated history polling', async () => {
  const f = fixture();
  await f.events.DOMContentLoaded();
  assert.equal(f.calls.filter(call => call[0] === 'http').length, 0);
  f.setReady(true);
  await f.context.refreshState();
  assert.equal(f.rows.length, 44, 'ready persona refresh must recover the initial history load');
  assert.equal(f.$('welcome').hidden, true);
  for (let i = 0; i < 4; i++) await f.context.refreshState();
  assert.equal(f.calls.filter(call => call[0] === 'http').length, 1);
});

test('startup with no stored role selects one verified role and reads once', async () => {
  const f = fixture(); f.state.personaId = ''; f.setReady(true);
  await f.events.DOMContentLoaded();
  assert.equal(f.state.personaId, A);
  assert.equal(f.rows.length, 44);
  assert.equal(f.calls.filter(call => call[0] === 'http').length, 1);
});

test('persona-list failure waits visibly and only reads history after a verified role refresh', async () => {
  const f = fixture(); f.setReady(true);
  const readPersonas = f.context.window.whaleApp.personas;
  f.context.window.whaleApp.personas = async () => ({ ok: false, error: '自有列表失败' });
  await f.context.refreshState();
  assert.match(f.$('chat-history-status-text').textContent, /角色列表未能读取/);
  assert.equal(f.$('welcome').hidden, true);
  assert.equal(f.calls.filter(call => call[0] === 'http').length, 0);
  f.context.window.whaleApp.personas = readPersonas; await f.context.refreshState();
  assert.equal(f.rows.length, 44);
});

test('concurrent readiness refreshes share one pending history read', async () => {
  const f = fixture(), wait = deferred(); f.setReady(true); f.setRead(() => wait.promise);
  const first = f.context.refreshState(), second = f.context.refreshState();
  await new Promise(done => setImmediate(done));
  assert.equal(f.calls.filter(call => call[0] === 'http').length, 1);
  wait.resolve({ ok: true, messages: [{ role: 'assistant', content: '唯一的合成回复' }] });
  await Promise.all([first, second]);
  assert.deepEqual(f.rows.map(row => row[1]), ['唯一的合成回复']);
});

test('history failure is visible, never an empty welcome; no poll retry, explicit retry recovers', async () => {
  const f = fixture(); f.setReady(true); f.setRead(async () => { throw Error('owned transport failure'); });
  await f.context.refreshState();
  assert.equal(f.$('welcome').hidden, true);
  assert.equal(f.$('chat-history-status').hidden, false);
  assert.match(f.$('chat-history-status-text').textContent, /未加载/);
  assert.equal(f.$('chat-history-retry').hidden, false);
  for (let i = 0; i < 3; i++) await f.context.refreshState();
  assert.equal(f.calls.filter(call => call[0] === 'http').length, 1);
  f.setRead(async () => ({ ok: true, messages: [{ role: 'user', content: '合成重试成功' }] }));
  f.$('chat-history-retry').click(); await new Promise(done => setImmediate(done));
  assert.equal(f.calls.filter(call => call[0] === 'http').length, 2);
  assert.equal(f.$('chat-history-status').hidden, true);
  assert.deepEqual(f.rows.map(row => row[1]), ['合成重试成功']);
});

test('only a confirmed empty history shows the ordinary welcome', async () => {
  const f = fixture(); f.setReady(true); f.setRead(async () => ({ ok: true, messages: [] }));
  await f.context.refreshState();
  assert.equal(f.$('welcome').hidden, false);
  assert.equal(f.$('chat-history-status').hidden, true);
});

test('A-B-A late responses cannot display or overwrite another role', async () => {
  const f = fixture(), waits = [deferred(), deferred(), deferred()]; let n = 0;
  f.setReady(true); f.setRead(() => waits[n++].promise);
  const old = f.context.loadHistory();
  f.state.personaId = B; const middle = f.context.loadHistory();
  f.state.personaId = A; const newest = f.context.loadHistory();
  waits[2].resolve({ ok: true, messages: [{ role: 'assistant', content: '当前 A' }] }); await newest;
  waits[1].resolve({ ok: true, messages: [{ role: 'assistant', content: '迟到 B' }] }); await middle;
  waits[0].resolve({ ok: true, messages: [{ role: 'assistant', content: '过时 A' }] }); await old;
  assert.deepEqual(f.rows.map(row => row[1]), ['当前 A']);
});

test('a mode change invalidates older history even for the same role', async () => {
  const f = fixture(), wait = deferred(); f.setReady(true); f.setRead(() => wait.promise);
  const old = f.context.loadHistory(); f.$('chat-mode').value = 'companion';
  f.setRead(async () => ({ ok: true, messages: [{ role: 'assistant', content: '陪伴记录' }] }));
  await f.context.loadHistory(); wait.resolve({ ok: true, messages: [{ role: 'assistant', content: '旧工作记录' }] }); await old;
  assert.deepEqual(f.rows.map(row => row[1]), ['陪伴记录']);
});

test('failed reload preserves same-role bubbles, multiline code and pending composer', async () => {
  const f = fixture(); f.setReady(true);
  const text = '说明\n```python\ndef demo():\n    x = 1\n\n    return x\n```';
  f.setRead(async () => ({ ok: true, messages: [{ role: 'assistant', content: text }] }));
  await f.context.refreshState();
  f.$('chat-input').value = '尚未提交的合成草稿'; f.state.quote = { messageId: 'owned-quote' };
  f.state.attachments = [{ id: 'owned-attachment' }];
  f.setRead(async () => ({ ok: false, error: '合成读取失败' })); await f.context.loadHistory();
  assert.deepEqual(f.rows.map(row => row[1]), [text]);
  assert.equal(f.$('chat-input').value, '尚未提交的合成草稿');
  assert.deepEqual(f.state.attachments, [{ id: 'owned-attachment' }]);
  assert.deepEqual(f.state.quote, { messageId: 'owned-quote' });
});

test('pending send/upload/queue defers recovery without clearing drafts and never sends', async () => {
  for (const kind of ['busy', 'burstSending', 'uploading', 'attachmentDeletions', 'queue']) {
    const f = fixture(); f.setReady(true);
    f.$('chat-input').value = '自有待发文字'; f.state.attachments = [{ id: 'owned' }];
    if (kind === 'queue') f.state.chatBurst = { state: () => ({ count: 1 }) }; else f.state[kind] = true;
    await f.context.refreshState();
    assert.equal(f.calls.filter(call => call[0] === 'http').length, 0, kind);
    assert.equal(f.$('chat-input').value, '自有待发文字');
    assert.deepEqual(f.state.attachments, [{ id: 'owned' }]);
    if (kind === 'queue') f.state.chatBurst = { state: () => ({ count: 0 }) }; else f.state[kind] = false;
    await f.context.refreshState(); assert.equal(f.rows.length, 44, kind);
  }
});

test('an accepted send invalidates a pending history instead of erasing live replies', async () => {
  const f = fixture(), wait = deferred(); f.setReady(true); f.setRead(() => wait.promise);
  const pending = f.context.loadHistory();
  f.state.historyGeneration++; f.rows.push(['assistant', '当前在途回复']);
  wait.resolve({ ok: true, messages: [{ role: 'assistant', content: '旧快照' }] }); await pending;
  assert.deepEqual(f.rows.map(row => row[1]), ['当前在途回复']);
});

test('relationship evidence eligibility and memory proposal renderer remain unchanged', async () => {
  const f = fixture(); f.setReady(true);
  const eligible = { role: 'user', content: '可用于关系证据的合成原话', message_id: 'a'.repeat(32) };
  f.setRead(async () => ({ ok: true, messages: [eligible,
    { ...eligible, message_id: 'b'.repeat(32), recalled: true },
    { ...eligible, message_id: 'c'.repeat(32), attachments: [{ id: 'synthetic' }] },
    { role: 'assistant', content: '不是用户证据', message_id: 'd'.repeat(32) },
  ] }));
  await f.context.refreshState();
  assert.equal(f.state.relationSources.length, 1);
  assert.equal(f.state.relationSources[0], eligible);
  assert.equal(typeof f.context.renderMemoryProposal, 'function');
  const oldSource = fs.readFileSync(path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r30-daily-integration/stage/app/ui/app.js'), 'utf8');
  assert.equal(sliceBetween(source, 'function renderMemoryProposal(', 'async function sendMessage('),
    sliceBetween(oldSource, 'function renderMemoryProposal(', 'async function sendMessage('));
});

test('actual IPC preserves role/source guards and bounds history HTTP to 15 seconds', async () => {
  const handlers = new Map(), calls = [], win = new EventEmitter();
  win.isDestroyed = () => false; win.isVisible = () => true; win.webContents = { send() {} };
  const deps = { mainWindow: win, app: new EventEmitter(), dialog: { showErrorBox() {} },
    isTrustedMainFrame: event => event?.trusted === true,
    requestApi: async (route, options) => { calls.push({ route, options }); return { ok: true, messages: [] }; } };
  delete require.cache[require.resolve(path.join(app, 'desktop/r26-dsh-session'))];
  require(path.join(app, 'desktop/ipc-chat')).registerChatIpc({ handle: (name, handler) => handlers.set(name, handler) }, deps);
  const history = handlers.get('chat:history');
  assert.equal((await history({}, A, 'hybrid')).ok, false);
  assert.equal((await history({ trusted: true }, '../invalid', 'hybrid')).ok, false);
  assert.equal((await history({ trusted: true }, A, 'invalid')).ok, false);
  assert.equal(calls.length, 0);
  assert.equal((await history({ trusted: true }, A, 'hybrid')).ok, true);
  const request = calls.find(call => call.route.startsWith('/app/api/history?'));
  assert.equal(request.options.timeoutMs, 15000);
  assert.equal(request.route, '/app/api/history?persona_id=' + A + '&mode=hybrid');
  assert.equal(calls.some(call => call.route === '/app/api/chat'), false);
});
