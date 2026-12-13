'use strict';
// Reuse R31's owned-profile, real-preload and actual-IPC probe scaffold.
// Substitute only this release, a finite fake HTTP service and the UI exercise.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const original = path.join(__dirname, 'probe-r31-history.cjs');
const prior = fs.readFileSync(original, 'utf8');
let scaffold = prior.slice(0, prior.indexOf('app.whenReady().then'))
  .replaceAll('candidate-ph1-r31-history-startup', 'candidate-ph1-r32-chat-repairs')
  .replaceAll('r31-history-startup-20261112', 'r32-chat-repairs-20261112')
  .replaceAll('ui-r31', 'ui-r32');
const forbidden = "ipcMain.removeHandler('chat:send');\nipcMain.handle('chat:send', () => { throw Error('chat:send forbidden'); });";
if (!scaffold.includes(forbidden)) throw Error('probe scaffold changed');
scaffold = scaffold.replace(forbidden, '// Actual chat:send handler retained; fake HTTP only.');
async function exercise() {
  const PNG = fs.readFileSync(path.join(evidence, 'synthetic-thumbnail.png')).toString('base64');
  const GEN = '1'.repeat(32), ID = number => 'u_0a29cafe' + number.toString(16).padStart(24, '0');
  const historyRows = [{ role: 'assistant', content: '仅用于界面验证的合成旧消息', ts: 1700000000, message_id: 'a'.repeat(32) }];
  const fakeChats = [], galleryQueries = [];
  Object.defineProperty(deps, 'mainWindow', { get: () => window && !window.isDestroyed() ? {
    isDestroyed: () => window.isDestroyed(), isVisible: () => true,
    webContents: window.webContents, on: (...args) => window.on(...args),
  } : null }); // Explicit synthetic foreground; no real OS foreground claim.
  deps.ATTACHMENT_LIMITS = { maxAttachments: 4, maxImageBytes: 20971520, maxImageTotalBytes: 41943040 };
  deps.CHAT_SEND_TIMEOUT_MS = 5000;
  deps.preferences = { computerTaskRoutingEnabled: false };
  handle('pet:set-activity', () => ({ ok: true })); // Existing dynamic preload channel; no pet/window execution.
  for (const name of [...registered].filter(name => name.startsWith('r27:'))) {
    ipcMain.removeHandler(name); registered.delete(name);
  }
  require(path.join(appRoot, 'desktop/r27-daily-ipc')).registerIpc({ handle }, deps);
  deps.requestApi = async (route, options) => {
    if (!ready) return { ok: false, code: 'backend_down', error: '合成服务未就绪' };
    calls.push({ route, timeoutMs: options?.timeoutMs });
    if (route === '/app/api/personas') return { ok: true, personas: [{ id: A, name: '合成 N1+B' }] };
    if (route.startsWith('/app/api/history?')) return { ok: true, messages: historyRows };
    if (route === '/app/api/r28/view') return { ok: true };
    if (route.includes('/gallery/state?')) return { ok: true, personaId: A, authorized: true, source: 'managed', generation: GEN };
    if (route.includes('/gallery/catalog?')) {
      const parameters = new URL('http://synthetic' + route).searchParams;
      galleryQueries.push({ query: parameters.get('query') || '', tag: parameters.get('tag') || '' });
      const offset = Number(parameters.get('offset') || 0), filtered = parameters.get('query') || parameters.get('tag');
      const total = filtered ? 4 : 80, count = Math.max(0, Math.min(64, total - offset));
      return { ok: true, personaId: A, authorized: true, source: 'managed', generation: GEN, status: 'ready',
        items: Array.from({ length: count }, (_, n) => ({ asset_id: ID(offset + n), label: n % 2 ? '合成日常' : '合成开心' })),
        offset, limit: 64, total, more: offset + count < total, nextOffset: offset + count < total ? offset + count : null,
        tags: ['合成开心', '合成日常'] };
    }
    if (route.startsWith('/app/api/r27/sticker?')) {
      const asset = new URL('http://synthetic' + route).searchParams.get('asset_id');
      return { asset_id: asset, mime: 'image/png', base64: PNG };
    }
    if (route === '/app/api/chat') {
      const body = JSON.parse(options.body); fakeChats.push(body);
      const user = { role: 'user', content: body.text, attachments: body.attachments || [], user_parts: body.user_parts,
        message_id: 'b'.repeat(32), ts: 1700000001 };
      historyRows.push(user, { role: 'assistant', content: '合成运输已返回；这不是真实模型回复。', message_id: 'c'.repeat(32), ts: 1700000002 });
      return { ok: true, text: '合成运输已返回；这不是真实模型回复。', user_message_id: user.message_id,
        message_id: 'c'.repeat(32), created_at: 1700000002 };
    }
    return { ok: false, error: '未实现的合成只读路由' };
  };
  const until = async (code, message) => {
    for (let attempt = 0; attempt < 50; attempt++) { if (await evaluate(code)) return; await delay(50); }
    throw Error(message);
  };
  app.whenReady().then(async () => {
    let exit = 1;
    const timeout = setTimeout(() => { console.error('R32 owned UI timeout'); app.exit(1); }, 35000);
    try {
      window = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: {
        preload: fixturePreload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
      } });
      window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
        const deny = !/^(?:file|data|blob|about|devtools):/.test(details.url);
        if (deny) blocked.push(new URL(details.url).protocol); callback({ cancel: deny });
      });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', event => event.preventDefault());
      window.webContents.on('console-message', event => { if (event.level === 'error' || event.level === 3) errors.push(event.message); });
      window.webContents.on('preload-error', (_event, _file, error) => diagnostics.push({ kind: 'preload', message: error.message }));
      window.webContents.on('render-process-gone', (_event, details) => diagnostics.push({ kind: 'renderer', ...details }));
      await window.loadFile(path.join(appRoot, 'ui/index.html'));
      await evaluate("void Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })");
      ready = true; window.webContents.send('app:backend-state', { ready: true }); await evaluate('refreshState()');
      await until("document.querySelectorAll('#message-list > .message').length === 1", 'synthetic history did not load');
      const height = await evaluate("document.getElementById('message-list').getBoundingClientRect().height");
      await evaluate("document.getElementById('open-chat-gallery').click()");
      await until("document.querySelectorAll('.r29-gallery-choice').length === 64", 'gallery catalog did not render');
      await until("document.querySelector('.r29-gallery-choice img')?.naturalWidth > 0", 'synthetic thumbnail did not decode');
      const layout = await evaluate(`(() => {
        const panel=document.getElementById('chat-gallery'), grid=panel.querySelector('.r29-gallery-grid'), rect=panel.getBoundingClientRect();
        return { width:rect.width,height:rect.height,top:rect.top,left:rect.left,bottom:rect.bottom,
          columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length, scroll:grid.scrollHeight>grid.clientHeight,
          messageHeight:document.getElementById('message-list').getBoundingClientRect().height,
          managementOutside:!panel.contains(document.getElementById('gallery-management')),
          decoded:panel.querySelector('img').naturalWidth>0 }; })()`);
      assert.equal(layout.columns, 5); assert.equal(layout.scroll, true); assert.equal(layout.messageHeight, height);
      assert.equal(layout.managementOutside, true); assert.equal(layout.decoded, true);
      assert(layout.width <= 450 && layout.height <= 500 && layout.top >= 60, JSON.stringify(layout));
      await capture('synthetic-gallery.png');
      await evaluate(`(() => { const input=document.querySelector('#chat-gallery input'); input.value='海边'; input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
      await until("document.querySelectorAll('.r29-gallery-choice').length === 4", 'search did not reach existing catalog');
      assert.equal(galleryQueries.at(-1).query, '海边');
      await evaluate("document.querySelector('.r29-gallery-choice').click()");
      await until("state.attachments.length === 1 && !state.uploading", 'existing queueImage/addImages path did not accept synthetic selection');
      assert.equal(fakeChats.length, 0);
      await evaluate("document.querySelector('.r29-gallery-header button').click()");
      await evaluate(`(async () => { submitChatInput();
        document.getElementById('chat-input').value='这是什么啊'; submitChatInput();
        document.getElementById('chat-input').value='你觉得像什么'; submitChatInput();
        await state.chatBurst.flush(); })()`);
      await until("!state.busy", 'synthetic chat did not settle');
      assert.equal(fakeChats.length, 1);
      assert.equal(fakeChats[0].user_parts.length, 3); assert.equal(fakeChats[0].user_parts[0].text, '');
      const bubbles = () => evaluate(`Array.from(document.querySelector('.message.user').querySelectorAll('.bubble')).map(bubble => ({
        text:bubble.chatText,images:bubble.querySelectorAll('.message-image').length }))`);
      const before = await bubbles();
      assert.deepEqual(before, [{ text: '', images: 1 }, { text: '这是什么啊', images: 0 }, { text: '你觉得像什么', images: 0 }]);
      await capture('synthetic-three-submissions.png');
      await evaluate('loadHistory()'); assert.deepEqual(await bubbles(), before); assert.equal(fakeChats.length, 1);
      await capture('synthetic-history-reload.png');
      assert.deepEqual(errors, []); assert.deepEqual(diagnostics, []);
      const result = { ok: true, sealed, layout, fakeChats, galleryQueries, bubbles: before, calls, ipcCalls, blocked, errors, diagnostics,
        hiddenOwnedWindow: true, syntheticVisibility: true, realApiCalls: 0, privateChatReads: 0, qqOperations: 0,
        actualPreloadBodySha256: crypto.createHash('sha256').update(preload).digest('hex') };
      fs.writeFileSync(path.join(profile, 'result.json'), JSON.stringify(result, null, 2));
      console.log(JSON.stringify({ ok: true, sealed, profile, columns: layout.columns, bubbles: before.length, fakeChatRequests: fakeChats.length }));
      exit = 0;
    } catch (error) {
      fs.writeFileSync(path.join(profile, 'result.json'), JSON.stringify({ ok: false, error: error.stack, calls, ipcCalls, galleryQueries, fakeChats, errors, diagnostics, blocked }, null, 2));
      console.error(error.stack);
    } finally { clearTimeout(timeout); window?.destroy(); app.exit(exit); }
  });
}
const compiled = new Module(original, module); compiled.filename = original; compiled.paths = module.paths;
compiled._compile(scaffold + '\n(' + exercise.toString() + ')();', original);
