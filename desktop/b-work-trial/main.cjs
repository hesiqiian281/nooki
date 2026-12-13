'use strict';
// Dedicated entry, never imports desktop/main.js, bot.py or old profile settings.
const { app, BrowserWindow, ipcMain, Menu, clipboard, dialog } = require('electron');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { buildPythonLaunchArgs } = require('../python-runtime');
const { installEditingMenu, registerChatMenu } = require('../chat-context-menu');
const { ReadonlyTaskHost } = require('./task-host');
const revision = 'ph1-r22-b-dsh-controlled', title = 'NL-PH1-R22 B短回复与DSH只读工作';
const candidate = path.resolve(process.resourcesPath, '../../..');
const data = process.env.WHALE_N1_VERIFY_PROFILE
  ? path.resolve(process.env.WHALE_N1_VERIFY_PROFILE) : path.join(candidate, 'userdata-b-work-r22');
if (process.env.WHALE_N1_VERIFY_PROFILE && !data.startsWith(path.join(candidate, 'verification') + path.sep)) {
  throw Error('trial_verification_profile_outside_candidate');
}
fs.mkdirSync(data, { recursive: true });
if (fs.realpathSync(data).toLowerCase() !== data.toLowerCase()) throw Error('trial_profile_link_denied');
for (const name of ['electron', 'backend', 'home', 'tmp']) {
  const file = path.join(data, name);
  if (fs.existsSync(file) && !fs.realpathSync(file).toLowerCase().startsWith(data.toLowerCase() + path.sep)) {
    throw Error('trial_profile_child_link_denied');
  }
}
app.setName('WhaleBuddyBWorkR22');
app.setPath('userData', path.join(data, 'electron'));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
const page = pathToFileURL(path.join(__dirname, '../../ui/b-work-trial.html')).href;
let window, child, port, work, booted = false, busy = false, quitting = false, shutdownComplete = false;
const auth = crypto.randomBytes(32).toString('hex');
const trusted = event => Boolean(window && !window.isDestroyed()
  && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame
  && event.senderFrame.url === page);
const log = value => process.stdout.write(JSON.stringify(value) + '\n');

function request(route, value) {
  return new Promise((resolve, reject) => {
    if (!booted || !port || quitting) return reject(Error('试用后端尚未就绪。'));
    const body = value === undefined ? null : JSON.stringify(value);
    const call = http.request({ host: '127.0.0.1', port, path: route,
      method: body === null ? 'GET' : 'POST', headers: { 'x-n1-auth': auth,
        ...(body === null ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }) },
      agent: false }, response => {
      let length = 0, chunks = [];
      response.on('data', chunk => {
        length += chunk.length;
        if (length > 16_000_000) return response.destroy();
        chunks.push(chunk);
      });
      response.on('error', () => reject(Error('试用后端连接中断，没有自动重发。')));
      response.on('end', () => {
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (response.statusCode !== 200) return reject(Error(result.error || '试用请求未完成。'));
          resolve(result);
        } catch { reject(Error('试用后端返回异常，没有自动重发。')); }
        chunks = [];
      });
    });
    call.setTimeout(910000, () => call.destroy());
    call.on('error', () => reject(Error('试用后端连接失败，没有自动重发。')));
    call.end(body);
  });
}

function startBackend() {
  const engine = path.join(process.resourcesPath, 'engine');
  const python = path.join(process.resourcesPath, 'runtime/python.exe');
  if (!fs.existsSync(python)) throw Error('trial_bundled_python_missing');
  const env = {};
  for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'ComSpec', 'PATHEXT', 'SystemDrive', 'OS']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const home = path.join(data, 'home'), temporary = path.join(data, 'tmp');
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(temporary, { recursive: true });
  Object.assign(env, { TEMP: temporary, TMP: temporary, USERPROFILE: home, HOME: home,
    APPDATA: home, LOCALAPPDATA: home, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' });
  child = spawn(python, buildPythonLaunchArgs({ launchMode: 'embedded', args: ['-I', '-B'] }, engine,
    path.join(engine, 'b_work_trial.py')), { cwd: engine, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.write(JSON.stringify({ schema: 1, auth, dataRoot: path.join(data, 'backend') }) + '\n');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('trial_backend_start_timeout')), 40000);
    let buffer = '';
    child.stdout.on('data', bytes => {
      buffer += bytes.toString('utf8');
      if (buffer.length > 100000) { reject(Error('trial_boot_output_limit')); return; }
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
        let result; try { result = JSON.parse(line); } catch { continue; }
        if (result.kind === 'ready' && result.revision === revision && Number.isInteger(result.port)
            && result.port > 0 && result.port < 65536) {
          port = result.port; booted = true; clearTimeout(timer); resolve();
        } else if (result.kind === 'failed') {
          clearTimeout(timer); reject(Error('trial_backend_failed_' + result.code));
        }
      }
    });
    // Suppress upstream/library exception bodies: never echo a credential or prompt.
    child.stderr.on('data', () => {});
    child.on('error', () => { clearTimeout(timer); reject(Error('trial_python_spawn_failed')); });
    child.on('exit', code => {
      clearTimeout(timer); booted = false;
      log({ kind: 'backend_exit', code });
      if (!quitting) {
        if (!window) reject(Error('trial_backend_exited'));
        else { dialog.showErrorBox('N1试用后端已退出', '本窗口已停止，不会接到旧工作台。请退出并保留试用资料。'); app.quit(); }
      }
    });
  });
}

function register() {
  for (const [channel, route] of [['n1:state', '/state'], ['n1:credential', '/credential']]) {
    ipcMain.handle(channel, async (event, value) => {
      if (!trusted(event)) return { error: '来源不受信任。' };
      if (channel === 'n1:credential' && work.state().tasks.some(task => ['running', 'verifying', 'cancelling', 'approval_dialog'].includes(task.phase)))
        return { error: '只读任务尚未结算，不能更换凭据。' };
      const sending = channel === 'n1:send';
      if (channel !== 'n1:state' && (typeof value !== 'string'
          || value.length > (sending ? 8000 : 512))) return { error: '输入超出范围。' };
      if (sending && busy) return { error: '上一条仍在回复，没有再次发送。' };
      if (sending) busy = true;
      try { return await request(route, channel === 'n1:state' ? undefined
        : sending ? { text: value } : { key: value }); }
      catch (error) { return { error: error.message }; }
      finally { if (sending) busy = false; }
    });
  }
  ipcMain.handle('work:prepare-source', (event, text) => {
    if (!trusted(event)) throw Error('untrusted_source');
    return work.prepare(text);
  });
  ipcMain.handle('n1:send', async (event, value) => {
    if (!trusted(event) || !value || typeof value.text !== 'string' || value.text.length > 8000
        || typeof value.sourceId !== 'string') return { error: '输入或消息身份不符合范围。' };
    try {
      if (busy) return { error: '上一条聊天仍在回复，没有重复发送。' };
      if (work.state().tasks.some(task => ['running', 'verifying', 'cancelling'].includes(task.phase)))
        return { error: '只读任务正在结算，请先完成或停止。' };
      const source = work.claim(value.sourceId, value.text);
      if (!source) return { error: '这条来源消息已经受理，没有重复调用模型。' };
      busy = true;
      try {
        const response = await request('/chat', { text: value.text });
        if (!response.workProposal) return response;
        const routed = work.intake(value.sourceId, value.text, response.workProposal);
        return { work: true, routed, state: work.state(), chatState: response };
      }
      finally { busy = false; }
    } catch { return { error: '本地任务没有受理；保留现有记录，没有自动重发。' }; }
  });
  for (const [channel, action] of [['work:state', () => work.state()],
    ['work:approve', id => work.approve(id)], ['work:cancel', id => work.cancel(id)]]) {
    ipcMain.handle(channel, async (event, id) => {
      if (!trusted(event) || channel !== 'work:state' && (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)))
        return { error: '任务来源或身份不符合范围。' };
      return action(id);
    });
  }
  ipcMain.handle('n1:copy', (event, value) => {
    if (!trusted(event) || typeof value !== 'string' || value.length > 128000) return false;
    clipboard.writeText(value); return true;
  });
  registerChatMenu(ipcMain, { isTrustedMainFrame: trusted, Menu, clipboard, window: () => window });
  ipcMain.on('n1:render-ready', (event, value) => {
    if (trusted(event) && value === revision) log({ kind: 'ui_ready', revision, backendPort: port,
      hostRevision: revision, backendPid: child.pid, dataRoot: data,
      model: 'deepseek-flash', thinking: 'enabled', effort: 'max', keyLoaded: false });
  });
  ipcMain.on('n1:quit', event => { if (trusted(event)) app.quit(); });
}

async function start() {
  const configuration = JSON.parse(fs.readFileSync(path.join(process.resourcesPath, 'b-work-executor.json'), 'utf8'));
  work = new ReadonlyTaskHost({ directory: path.join(data, 'work-tasks'),
    resources: path.join(process.resourcesPath, 'work-fixtures'),
    executorOptions: { ...configuration, runtime: path.join(process.resourcesPath, 'b-work-runtime') },
    executorFactory: options => require('./model-broker').createExecutor(options, request),
    confirm: async scope => {
      if (quitting || !window || window.isDestroyed()) return false;
      const answer = await dialog.showMessageBox(window, { type: 'question', title: '批准这一次只读核对',
        message: `只读取：${scope.resource}`,
        detail: `任务：${scope.id}\n来源消息：${scope.sourceMessageId}\nSHA256：${scope.sha256}\n截止：${new Date(scope.deadline).toLocaleTimeString()}\n${scope.purpose}\n会把该合成样例原文发给官方模型；不是供应商硬限额。真实供应商接线尚待另行验收。`,
        buttons: ['拒绝', '确认此key人民币计费并批准一次'], defaultId: 0, cancelId: 0 });
      return answer.response === 1;
    },
    changed: state => { if (window && !window.isDestroyed()) window.webContents.send('work:changed', state); },
  });
  await startBackend();
  window = new BrowserWindow({ title, width: 1040, height: 800, minWidth: 720, minHeight: 580,
    show: !process.argv.includes('--n1-hidden'), backgroundColor: '#f5f7f8',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true,
      nodeIntegration: false, sandbox: true, webSecurity: true } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== page) event.preventDefault(); });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => callback({ cancel: true }));
  installEditingMenu(window, Menu);
  register();
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'File', submenu: [
    { label: '退出只读工作原型', click: () => app.quit() },
  ] }, { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' },
    { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] }]));
  await window.loadURL(page);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window) { window.show(); window.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (shutdownComplete) return;
    event.preventDefault();
    if (quitting) return;
    if (busy && !quitting && dialog.showMessageBoxSync(window, { type: 'warning',
      message: '回复仍在进行。关闭不能撤销已发出的请求，仍可能计费。退出？',
      buttons: ['继续等待', '退出'], defaultId: 0, cancelId: 0 }) !== 1) { event.preventDefault(); return; }
    quitting = true;
    (async () => {
      const settled = work ? await work.shutdown() : { managedExecutors: 0, managedRunners: 0 };
      if (settled.managedExecutors || settled.managedRunners) {
        dialog.showErrorBox('退出尚未完成', '受管任务未确认退出；本窗口保留失败状态，不会继续派发。');
        quitting = false; return;
      }
      if (child?.pid && child.exitCode === null) {
        const ended = new Promise(resolve => child.once('exit', resolve)); child.stdin.end();
        const killer = setTimeout(() => child.kill(), 5000);
        let bound;
        try { await Promise.race([ended, new Promise((_, reject) => { bound = setTimeout(() => reject(Error('backend_cleanup_uncertain')), 10000); })]); }
        finally { clearTimeout(killer); clearTimeout(bound); }
      }
      log({ kind: 'readonly_shutdown', ...settled }); shutdownComplete = true; app.quit();
    })().catch(() => { quitting = false; dialog.showErrorBox('退出尚未确认', '已停止派发，但后台退出未确认。请保留记录。'); });
  });
  app.whenReady().then(start).catch(error => {
    log({ kind: 'startup_failed', code: /^[a-z0-9_]+$/i.test(error.message) ? error.message : 'trial_startup_error' });
    dialog.showErrorBox('N1试用未启动', '独立试用启动失败。没有连接旧工作台，请保留启动记录。'); app.quit();
  });
}
