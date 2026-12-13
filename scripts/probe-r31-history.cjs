'use strict';
// Own hidden Electron window + actual renderer/preload/IPC. No backend process,
// user profile, model, external HTTP, clipboard or user window operations.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const baseline = process.argv.includes('--baseline');
const sealed = process.argv.includes('--sealed');
assert(!(baseline && sealed));
const candidate = path.join(root, '.runtime-cache/companion-ph1', baseline ? 'candidate-ph1-r30-daily-integration' : 'candidate-ph1-r31-history-startup');
const appRoot = path.join(candidate, sealed ? 'bundle/win-unpacked/resources/app.asar' : 'stage/app');
const evidence = path.join(root, '.runtime-cache/r31-history-startup-20261112');
const profile = fs.mkdtempSync(path.join(evidence, baseline ? 'ui-r30-' : sealed ? 'ui-r31-sealed-' : 'ui-r31-'));
app.setPath('userData', profile); app.setPath('sessionData', path.join(profile, 'session'));
app.setPath('crashDumps', path.join(profile, 'crashdumps'));
app.disableHardwareAcceleration();
const A = 'p_12345678', B = 'p_87654321';
let window, ready = false, failRead = false;
const calls = [], ipcCalls = [], errors = [], diagnostics = [], blocked = [];
const read = name => fs.readFileSync(path.join(appRoot, name), 'utf8');
const preload = read('desktop/preload.js');
const fixturePreload = path.join(profile, 'owned-preload.js');
fs.writeFileSync(fixturePreload, `localStorage.setItem('desktop-persona-id', '${A}');\n` + preload, { flag: 'wx' });
const { DEFAULT_PREFERENCES } = require(path.join(appRoot, 'desktop/preferences'));
const registered = new Set();
function handle(name, handler) {
  assert(!registered.has(name)); registered.add(name);
  ipcMain.handle(name, (event, ...args) => { ipcCalls.push(name); return handler(event, ...args); });
}
const deps = { app, dialog: { showErrorBox() { throw Error('no native dialogs in fixture'); } },
  get mainWindow() { return window; }, get backendReady() { return ready; }, appToken: 'synthetic-host-token',
  isTrustedMainFrame: event => event.sender === window?.webContents && event.senderFrame === window?.webContents.mainFrame,
  requestApi: async (route, options) => {
    if (!ready) return { ok: false, code: 'backend_down', error: '自有合成后端未就绪' };
    calls.push({ route, timeoutMs: options?.timeoutMs });
    if (route === '/app/api/personas') return { ok: true, personas: [{ id: A, name: '合成 N1+B' }, { id: B, name: '合成角色 B' }] };
    if (route.startsWith('/app/api/history?')) {
      if (failRead) return { ok: false, error: '自有合成读取失败' };
      const isB = route.includes(B);
      return { ok: true, messages: Array.from({ length: isB ? 2 : 44 }, (_, i) => ({
        role: i % 2 ? 'assistant' : 'user', message_id: i.toString(16).padStart(32, '0'), ts: 1700000000 + i,
        content: isB ? '合成 B 内容 ' + i : i === 1 ? '合成代码\n```python\ndef demo():\n    value = 1\n\n    return value\n```' : '自有合成内容 ' + i,
      })) };
    }
    if (route === '/app/api/r28/view') return { ok: true };
    if (route === '/app/api/chat') throw Error('model path forbidden');
    return { ok: false, error: '合成夹具未实现只读路由' };
  },
};
require(path.join(appRoot, 'desktop/ipc-chat')).registerChatIpc({ handle }, deps);
const fixtures = {
  'app:state': () => ({ backendReady: ready, baseUrl: '', dailyPreview: true, packaged: true, version: 'synthetic', runtimeStatusExportEnabled: false }),
  'app:preferences': () => ({ ok: true, preferences: DEFAULT_PREFERENCES }),
  'app:model-status': () => ({ ok: true, model_configured: true, model: 'synthetic-no-model', chat_pipeline_revision: 'ph1-r19-history-preserve' }),
  'napcat:status': () => ({ ok: true, configured: false, logged_in: false }),
  'computer:status': () => ({ ok: true, status: 'idle', seq: 0, events: [] }),
  'background:status': () => ({ ok: true, tasks: [], available: false }),
  'pet:set-expression-context': () => true,
};
for (const channel of new Set([...preload.matchAll(/ipcRenderer\.invoke\(['"]([^'"]+)/g)].map(match => match[1]))) {
  if (!registered.has(channel)) handle(channel, fixtures[channel] || (() => ({ ok: false, error: '自有离线夹具，无执行权限' })));
}
// These actual handlers must stay fail-closed in this UI-only fixture.
ipcMain.removeHandler('chat:send');
ipcMain.handle('chat:send', () => { throw Error('chat:send forbidden'); });
const delay = ms => new Promise(done => setTimeout(done, ms));
async function evaluate(code) { return window.webContents.executeJavaScript(code); }
async function capture(name) {
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  fs.writeFileSync(path.join(profile, name), (await window.webContents.capturePage(undefined, { stayHidden: true })).toPNG());
}
async function snapshot() { return evaluate(`({ role: state.personaId, count: document.querySelectorAll('#message-list > .message').length,
  welcomeHidden: document.getElementById('welcome').hidden,
  status: document.getElementById('chat-history-status-text')?.textContent || '',
  errorHidden: document.getElementById('chat-history-status')?.hidden ?? true,
  retryHidden: document.getElementById('chat-history-retry')?.hidden ?? true,
  draft: document.getElementById('chat-input').value })`); }
app.whenReady().then(async () => {
  let exitCode = 1;
  const timer = setTimeout(() => { fs.writeFileSync(path.join(profile, 'timeout.json'), JSON.stringify({ calls, ipcCalls, errors, diagnostics })); app.exit(1); }, 30000);
  try {
    window = new BrowserWindow({ show: false, width: 1100, height: 780, webPreferences: {
      preload: fixturePreload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
    } });
    window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const deny = !/^(?:file|data|about|devtools):/.test(details.url);
      if (deny) blocked.push(new URL(details.url).protocol);
      callback({ cancel: deny });
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('console-message', event => { if (event.level === 'error' || event.level === 3) errors.push(event.message); });
    window.webContents.on('preload-error', (_event, _file, error) => diagnostics.push({ kind: 'preload', message: error.message }));
    window.webContents.on('render-process-gone', (_event, details) => diagnostics.push({ kind: 'renderer', ...details }));
    await window.loadFile(path.join(appRoot, 'ui/index.html')); await delay(300);
    const before = await snapshot(); assert.equal(before.role, A); assert.equal(before.count, 0);
    ready = true; window.webContents.send('app:backend-state', { ready: true });
    await delay(120);
    const eventResult = await snapshot();
    assert.equal(eventResult.count, baseline ? 0 : 44, 'backend-ready event alone must trigger history recovery');
    // Simulate the same periodic state refresh that the user had 159 times.
    for (let i = 0; i < 4; i++) await evaluate('refreshState()');
    const after = await snapshot();
    const historyCalls = () => calls.filter(call => call.route.startsWith('/app/api/history?')).length;
    if (baseline) {
      assert.equal(after.count, 0); assert.equal(after.welcomeHidden, false); assert.equal(historyCalls(), 0);
    } else {
      assert.equal(after.count, 44); assert.equal(after.welcomeHidden, true); assert.equal(historyCalls(), 1);
      assert.equal(await evaluate(`document.querySelector('.chat-code-block code')?.textContent`), 'def demo():\n    value = 1\n\n    return value\n');
      await capture('synthetic-loaded.png');
      await evaluate(`document.getElementById('chat-input').value = '未发送的合成草稿';`);
      failRead = true; await evaluate('loadHistory()');
      const failed = await snapshot();
      assert.equal(failed.count, 44); assert.equal(failed.retryHidden, false); assert.equal(failed.welcomeHidden, true);
      assert.match(failed.status, /未加载/); assert.equal(failed.draft, '未发送的合成草稿');
      assert.equal(await evaluate(`(() => { const button = document.getElementById('chat-history-retry');
        const rect = button.getBoundingClientRect(); const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        return rect.width > 0 && rect.height > 0 && y >= 0 && y < innerHeight && x >= 0 && x < innerWidth
          && document.elementFromPoint(x, y) === button; })()`), true, 'history retry must be visible above the composer without scrolling');
      await capture('synthetic-read-failure.png');
      const count = historyCalls(); await evaluate('refreshState()'); assert.equal(historyCalls(), count);
      failRead = false; await evaluate(`document.getElementById('chat-history-retry').click()`); await delay(150);
      assert.equal((await snapshot()).count, 44); assert.equal(historyCalls(), count + 1);
      await evaluate(`selectPersona('${B}')`); assert.equal((await snapshot()).count, 2);
      await evaluate(`selectPersona('${A}')`); assert.equal((await snapshot()).count, 44);
      assert.equal(await evaluate(`document.getElementById('chat-input').value`), '未发送的合成草稿');
      await capture('synthetic-history.png');
    }
    assert.equal(calls.some(call => call.route === '/app/api/chat'), false);
    assert.deepEqual(errors, []); assert.deepEqual(diagnostics, []);
    const result = { ok: true, baseline, sealed, before, eventResult, after, actualPreloadBodySha256: crypto.createHash('sha256').update(preload).digest('hex'),
      calls, ipcCalls, blocked, errors, diagnostics, hiddenOwnedWindow: true, realApiCalls: 0, userDataRead: false, qqOperations: 0 };
    fs.writeFileSync(path.join(profile, 'result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ ok: true, baseline, sealed, profile, before: before.count, after: after.count, historyReads: historyCalls(), realApiCalls: 0 }));
    exitCode = 0;
  } catch (error) {
    fs.writeFileSync(path.join(profile, 'result.json'), JSON.stringify({ ok: false, baseline, sealed, error: error.stack, calls, ipcCalls, errors, diagnostics, blocked }, null, 2));
    console.error(error.stack);
  } finally { clearTimeout(timer); window?.destroy(); app.exit(exitCode); }
});
