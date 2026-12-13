'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const asar = require('@electron/asar'), http = require('node:http'), net = require('node:net');
const { pathToFileURL } = require('node:url'), { spawn } = require('node:child_process');
const { sha } = require('../desktop/work-trial/resources');
const root = path.resolve(__dirname, '..'), base = path.join(root, '.runtime-cache/companion-ph1');
const candidate = path.join(base, 'candidate-ph1-r21-readonly-work'), bundle = path.join(candidate, 'bundle/win-unpacked');
const archive = path.join(bundle, 'resources/app.asar'), evidence = path.join(base, 'r21-evidence-20261110');
fs.mkdirSync(path.join(candidate, 'verification'), { recursive: true });
const stage = fs.mkdtempSync(path.join(candidate, 'verification/run-'));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = await check(); if (value) return value; await pause(70); }
  throw Error('bounded_probe_timeout');
}
function get(port, route) {
  return new Promise((resolve, reject) => {
    const call = http.get({ hostname: '127.0.0.1', port, path: route, agent: false }, response => {
      const body = []; response.on('data', bytes => body.push(bytes)); response.on('error', reject);
      response.on('end', () => { try { resolve(JSON.parse(Buffer.concat(body))); } catch (e) { reject(e); } });
    }); call.setTimeout(5000, () => call.destroy()); call.on('error', reject);
  });
}
async function cdp(url) {
  assert(url.startsWith('ws://127.0.0.1:'));
  const socket = new WebSocket(url), pending = new Map(); let serial = 0;
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => { const frame = JSON.parse(event.data), p = pending.get(frame.id);
    if (p) { clearTimeout(p.timer); pending.delete(frame.id); frame.error ? p.reject(Error(frame.error.message)) : p.resolve(frame.result); } });
  socket.addEventListener('close', () => { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(Error('owned_cdp_closed')); } pending.clear(); });
  return { call: (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(Error('owned_cdp_timeout_' + method)); }, 10000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  }), close: () => socket.close() };
}
async function packagedRead() {
  const extracted = path.join(stage, 'extracted'); fs.mkdirSync(extracted);
  for (const name of ['task-host.js', 'resources.js', 'intent.js', 'acp-executor.js'])
    fs.writeFileSync(path.join(extracted, name), asar.extractFile(archive, path.normalize('desktop/work-trial/' + name)));
  const { ReadonlyTaskHost } = require(path.join(extracted, 'task-host.js'));
  const configuration = read(path.join(bundle, 'resources/work-executor.json'));
  const host = new ReadonlyTaskHost({ directory: path.join(stage, 'packaged-work'),
    resources: path.join(bundle, 'resources/work-fixtures'), confirm: async () => true,
    executorOptions: { ...configuration, runtime: path.join(bundle, 'resources/work-runtime') } });
  const text = '请只读检查样例发布清单，列出待验证的项';
  const id = host.intake(host.prepare(text), text).taskId; await host.approve(id); const state = await host.idle();
  fs.writeFileSync(path.join(stage, 'packaged-work-result.json'), JSON.stringify(state, null, 2));
  assert.equal(state.tasks[0].phase, 'completed', JSON.stringify(state.tasks[0].result));
  assert.equal(state.tasks[0].result.facts.length, 2);
  assert(!JSON.stringify(state).includes('PRIVATE_THOUGHT_CANARY'));
  const manifest = read(path.join(stage, 'packaged-work', id, 'dsh-home/task.json'));
  assert.deepEqual(Object.keys(manifest).sort(), ['deadline', 'file', 'resourceId', 'schema', 'sha256', 'taskId']);
  const settled = await host.shutdown(); assert.deepEqual(settled, { managedExecutors: 0, managedRunners: 0 });
  return { completed: true, facts: 2, thoughtsDropped: state.tasks[0].result.droppedThoughtChunks,
    publicThoughtBodyPresent: false, hostConfirmation: 'offline callback fixture, not a human native-dialog acceptance', settled };
}
async function nativeUi() {
  const profile = path.join(stage, 'native-profile'); fs.mkdirSync(profile);
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'ComSpec', 'PATHEXT', 'OS']) if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, { HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile,
    TEMP: profile, TMP: profile, WHALE_N1_VERIFY_PROFILE: profile, ELECTRON_ENABLE_LOGGING: 'true',
    ELECTRON_ENABLE_STACK_DUMPING: 'true', ELECTRON_LOG_FILE: path.join(stage, 'electron-native.log') });
  const child = spawn(path.join(bundle, 'WhaleBuddyReadonlyWork.exe'), ['--n1-hidden', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'],
    { cwd: bundle, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const ended = new Promise(resolve => {
    child.once('error', error => fs.writeFileSync(path.join(stage, 'native-spawn-error.json'), JSON.stringify({ code: error.code })));
    child.once('close', (code, signal) => {
      fs.writeFileSync(path.join(stage, 'native-exit.json'), JSON.stringify({ code, signal })); resolve({ code, signal });
    });
  });
  let stdout = '', stderr = '', ready, debugging, client;
  child.stdout.on('data', bytes => { stdout += bytes; for (const line of stdout.split('\n')) {
    try { const row = JSON.parse(line); if (row.kind === 'ui_ready') ready = row; } catch {} } });
  child.stderr.on('data', bytes => { stderr += bytes; const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//); if (match) debugging = Number(match[1]); });
  try {
    await until(() => { if (child.exitCode !== null) throw Error('ui_exited_before_ready'); return ready && debugging; });
    assert.equal(ready.hostRevision, 'ph1-r21-readonly-work'); assert.equal(ready.keyLoaded, false);
    const targets = await get(debugging, '/json/list'), page = pathToFileURL(path.join(archive, 'ui/work-trial.html')).href;
    const target = targets.find(row => row.url === page); assert(target); client = await cdp(target.webSocketDebuggerUrl);
    async function evaluate(expression) {
      const value = await client.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      assert(!value.exceptionDetails, JSON.stringify(value.exceptionDetails)); return value.result.value;
    }
    const dom = await evaluate(`({title:document.title,sendEnabled:!document.getElementById('send').disabled,node:typeof require,key:document.getElementById('key').value,persona:document.getElementById('persona').textContent.length})`);
    assert.equal(dom.title, 'NL-PH1-R21 只读工作原型'); assert(dom.sendEnabled); assert.equal(dom.node, 'undefined'); assert.equal(dom.key, ''); assert.equal(dom.persona, 1463);
    await evaluate(`document.getElementById('input').value='请只读检查样例需求文档，列出待明确的项';document.getElementById('composer').requestSubmit();true`);
    await until(() => evaluate(`document.querySelector('#work-tasks strong')?.textContent==='待批准'`), 5000);
    const draft = await evaluate(`(async()=>({folded:!document.querySelector('#work-tasks details').open,stop:[...document.querySelectorAll('#work-tasks button')].some(x=>x.textContent==='停止任务'),state:await window.readonlyWork.state()}))()`);
    assert(draft.folded && draft.stop); assert.equal(draft.state.tasks.length, 1); assert.equal(draft.state.managedExecutors, 0);
    const forged = await evaluate(`window.readonlyWork.approve({approved:true,id:${JSON.stringify(draft.state.tasks[0].id)}})`);
    assert(forged.error);
    await evaluate(`[...document.querySelectorAll('#work-tasks button')].find(x=>x.textContent==='停止任务').click();true`);
    await until(() => evaluate(`document.querySelector('#work-tasks strong')?.textContent==='已取消'`), 5000);
    assert(!await evaluate(`document.body.textContent.includes('PRIVATE_THOUGHT_CANARY')`));
    const state = await evaluate('window.n1Trial.state()'); assert.deepEqual(state.rows, []); assert.equal(state.keyReady, false);
    // One bounded screenshot attempt of only our new hidden, synthetic window.
    let screenshot = 'not captured';
    try {
      const image = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(stage, 'native-ui.png'), Buffer.from(image.data, 'base64')); screenshot = path.join(stage, 'native-ui.png');
    } catch (error) { fs.writeFileSync(path.join(stage, 'screenshot-failure.json'), JSON.stringify({ code: error.message })); }
    client.call('Runtime.evaluate', { expression: 'window.n1Trial.quit()' }).catch(() => {});
    let timeout;
    let exit;
    try { exit = await Promise.race([ended, new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('ui_shutdown_timeout')), 15000); })]); }
    finally { clearTimeout(timeout); }
    assert.equal(exit.code, 0); assert(stdout.includes('"kind":"readonly_shutdown","managedExecutors":0,"managedRunners":0'));
    await until(() => new Promise(resolve => { const socket = net.connect({ host: '127.0.0.1', port: ready.backendPort });
      socket.on('connect', () => { socket.destroy(); resolve(false); }); socket.on('error', () => resolve(true)); }), 10000);
    return { dom, draftFolded: true, stopOutsideFold: true, cancelledThroughRealUi: true, forgedApprovalRejected: true,
      chatHistoryUnaffected: true, screenshot, exit, managedTasksAtExit: 0, backendPortReleased: true,
      actualNativeApprovalClicked: false, realModelCalls: 0, credentialsRead: 0 };
  } finally {
    if (child.exitCode === null && client) {
      client.call('Runtime.evaluate', { expression: 'window.n1Trial.quit()' }).catch(() => {});
      let bound; try { await Promise.race([ended, new Promise(resolve => { bound = setTimeout(resolve, 12000); })]); }
      finally { clearTimeout(bound); }
    }
    client?.close(); if (child.exitCode === null) child.kill();
    fs.writeFileSync(path.join(stage, 'native.stdout.log'), stdout); fs.writeFileSync(path.join(stage, 'native.stderr.log'), stderr);
  }
}
async function main() {
  const manifest = read(path.join(candidate, 'manifest.json'));
  for (const [name, hash] of Object.entries(manifest)) assert.equal(sha(fs.readFileSync(path.join(bundle, name))), hash, name);
  for (const [name, hash] of Object.entries(read(path.join(candidate, 'source-hashes.json')))) assert.equal(sha(fs.readFileSync(path.join(root, name))), hash, name);
  const old = path.join(base, 'candidate-ph1-r20-n1-max/bundle/win-unpacked/resources/app.asar');
  const changed = asar.listPackage(old).map(name => name.replace(/^[/\\]+/, '')).filter(name => !asar.statFile(old, name).files
    && !asar.extractFile(old, name).equals(asar.extractFile(archive, name))).map(name => name.replace(/^[/\\]/, ''));
  assert.deepEqual(changed, ['package.json']);
  const work = await packagedRead(); console.log('Packaged real DSH + synthetic adapter passed.');
  const ui = await nativeUi(); console.log('Actual packaged main/preload/renderer and shutdown passed.');
  const protectedFiles = read(path.join(evidence, 'protected-r21-before.json'));
  for (const [name, hash] of Object.entries(protectedFiles)) assert.equal(sha(fs.readFileSync(path.join(root, name))), hash, name);
  const result = { stage, artifacts: Object.keys(manifest).length, changedOldArchiveFiles: changed,
    sourcePins: Object.keys(read(path.join(candidate, 'source-hashes.json'))).length,
    work, ui, protectedOriginals: Object.keys(protectedFiles).length, realModelCalls: 0, credentialsRead: 0 };
  fs.writeFileSync(path.join(stage, 'result.json'), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(evidence, 'verified-' + path.basename(stage) + '.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
  console.log(JSON.stringify(result));
}
main().catch(error => { fs.writeFileSync(path.join(stage, 'failure.json'), JSON.stringify({ message: error.message, stack: error.stack })); console.error(error.stack); process.exitCode = 1; });
