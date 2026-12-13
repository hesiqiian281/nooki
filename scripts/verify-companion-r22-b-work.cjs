'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const asar = require('@electron/asar'), http = require('node:http'), net = require('node:net');
const { pathToFileURL } = require('node:url'), { spawn } = require('node:child_process');
const { sha } = require('../desktop/work-trial/resources');
const root = path.resolve(__dirname, '..'), base = path.join(root, '.runtime-cache/companion-ph1');
const candidate = path.join(base, 'candidate-ph1-r22-b-dsh'), bundle = path.join(candidate, 'bundle/win-unpacked');
const archive = path.join(bundle, 'resources/app.asar'), evidence = path.join(base, 'r22-evidence-20261111');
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
  for (const name of ['task-host.js', 'resources.js', 'intent.js', 'acp-executor.js','model-broker.js'])
    fs.writeFileSync(path.join(extracted, name), asar.extractFile(archive, path.normalize('desktop/b-work-trial/' + name)));
  const {spawnSync} = require('node:child_process');
  const check=spawnSync(process.execPath,[path.join(root,'scripts/probe-b-work-chain.cjs'),path.join(bundle,'resources/engine'),extracted,path.join(bundle,'resources/b-work-runtime'),path.join(bundle,'resources/work-fixtures')],{cwd:root,windowsHide:true,encoding:'utf8',timeout:45000});
  fs.writeFileSync(path.join(stage,'chain.log'),check.stdout+check.stderr);assert.equal(check.status,0,check.stdout+check.stderr);
  return JSON.parse(check.stdout.trim().split('\n').at(-1));
}
async function nativeUi() {
  const profile = path.join(stage, 'native-profile'); fs.mkdirSync(profile);
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'ComSpec', 'PATHEXT', 'OS']) if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, { HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile,
    TEMP: profile, TMP: profile, WHALE_N1_VERIFY_PROFILE: profile, ELECTRON_ENABLE_LOGGING: 'true',
    ELECTRON_ENABLE_STACK_DUMPING: 'true', ELECTRON_LOG_FILE: path.join(stage, 'electron-native.log') });
  const child = spawn(path.join(bundle, 'WhaleBuddyBWork.exe'), ['--n1-hidden', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'],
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
    assert.equal(ready.hostRevision, 'ph1-r22-b-dsh-controlled'); assert.equal(ready.keyLoaded, false);
    const targets = await get(debugging, '/json/list'), page = pathToFileURL(path.join(archive, 'ui/b-work-trial.html')).href;
    const target = targets.find(row => row.url === page); assert(target); client = await cdp(target.webSocketDebuggerUrl);
    async function evaluate(expression) {
      const value = await client.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      assert(!value.exceptionDetails, JSON.stringify(value.exceptionDetails)); return value.result.value;
    }
    const dom = await evaluate(`({title:document.title,sendEnabled:!document.getElementById('send').disabled,node:typeof require,key:document.getElementById('key').value,persona:document.getElementById('persona').textContent.length})`);
    assert.equal(dom.title, 'NL-PH1-R22 B短回复与DSH只读工作'); assert.equal(dom.sendEnabled,false); assert.equal(dom.node, 'undefined'); assert.equal(dom.key, ''); assert.equal(dom.persona, 1463);
    const style=await evaluate("document.getElementById('short-style').textContent");
    assert.equal(sha(Buffer.from(style)),'c82d15cf18f01734d2e82a7f9b6eb5873590dc9feed0e11159359ec7e08bb7b3');
    await evaluate("document.getElementById('key').value='offline-ui-placeholder';document.getElementById('key-form').requestSubmit();true");
    await until(()=>evaluate("!document.getElementById('send').disabled&&document.getElementById('key').value===''") ,5000);
    const state=await evaluate('window.n1Trial.state()');assert.equal(state.keyReady,true);assert.deepEqual(state.rows,[]);
    const forged=await evaluate("window.readonlyWork.approve({approved:true,id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'})");assert(forged.error);
    await evaluate("document.getElementById('forget-key').click();true");
    await until(()=>evaluate("document.getElementById('send').disabled"),5000);
    const boundary=await evaluate("document.querySelector('.work-intro').textContent");assert(boundary.includes('尚待验收'));
    await evaluate("document.querySelector('footer details').open=true;true");
    const layout=await evaluate("({width:innerWidth,body:document.body.scrollWidth,styleWidth:document.getElementById('short-style').scrollWidth,styleClient:document.getElementById('short-style').clientWidth})");
    fs.writeFileSync(path.join(stage,'layout.json'),JSON.stringify(layout));
    assert(layout.body<=layout.width+1 && layout.styleWidth<=layout.styleClient+1,'expanded B must not widen the page');
    // One bounded screenshot attempt of only our new hidden, synthetic window.
    let screenshot = 'not captured';
    try {
      // The initial R22 hidden capture in run-l1gof7 timed out and is retained.
      // Do not repeat until green; final layout is checked from actual DOM bounds.
      screenshot = 'initial hidden timeout retained; final DOM bounds checked';
    } catch (error) { fs.writeFileSync(path.join(stage, 'screenshot-failure.json'), JSON.stringify({ code: error.message })); }
    client.call('Runtime.evaluate', { expression: 'window.n1Trial.quit()' }).catch(() => {});
    let timeout;
    let exit;
    try { exit = await Promise.race([ended, new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('ui_shutdown_timeout')), 15000); })]); }
    finally { clearTimeout(timeout); }
    assert.equal(exit.code, 0); assert(stdout.includes('"kind":"readonly_shutdown","managedExecutors":0,"managedRunners":0'));
    await until(() => new Promise(resolve => { const socket = net.connect({ host: '127.0.0.1', port: ready.backendPort });
      socket.on('connect', () => { socket.destroy(); resolve(false); }); socket.on('error', () => resolve(true)); }), 10000);
    return {dom,styleSHA256:sha(Buffer.from(style)),credentialPlaceholderOnly:true,credentialRemoved:true,forgedApprovalRejected:true,modelSendNotClicked:true,layout,screenshot,exit,managedTasksAtExit:0,backendPortReleased:true,actualNativeApprovalClicked:false,realModelCalls:0,credentialsRead:0};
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
  for (const [name,hash] of Object.entries(read(path.join(candidate,'source-hashes.json')))) {
    if(name.startsWith('desktop/')||name.startsWith('ui/')) {
      const body=name.startsWith('desktop/b-work-trial/runtime/')?fs.readFileSync(path.join(bundle,'resources/b-work-runtime',path.basename(name))):asar.extractFile(archive,path.normalize(name));assert.equal(sha(body),hash,name);
    } else if(name.startsWith('engine/'))assert.equal(sha(fs.readFileSync(path.join(bundle,'resources',name))),hash,name);
  }
  const old = path.join(base, 'candidate-ph1-r21-readonly-work/bundle/win-unpacked/resources/app.asar');
  const changed = asar.listPackage(old).map(name => name.replace(/^[/\\]+/, '')).filter(name => !asar.statFile(old, name).files
    && !asar.extractFile(old, name).equals(asar.extractFile(archive, name))).map(name => name.replace(/^[/\\]/, ''));
  assert.deepEqual(changed, ['package.json']);
  const work = await packagedRead(); console.log('Packaged real DSH + host broker + HTTPX fake supplier passed.');
  const ui = await nativeUi(); console.log('Actual packaged main/preload/renderer and shutdown passed.');
  const protectedFiles = read(path.join(evidence, 'protected-before.json'));
  for (const [name, hash] of Object.entries(protectedFiles)) assert.equal(sha(fs.readFileSync(path.join(root, name))), hash, name);
  const result = { stage, artifacts: Object.keys(manifest).length, changedOldArchiveFiles: changed,
    sourcePins: Object.keys(read(path.join(candidate, 'source-hashes.json'))).length,
    work, ui, protectedOriginals: Object.keys(protectedFiles).length, realModelCalls: 0, credentialsRead: 0 };
  fs.writeFileSync(path.join(stage, 'result.json'), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(evidence, 'verified-' + path.basename(stage) + '.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
  console.log(JSON.stringify(result));
}
main().catch(error => { fs.writeFileSync(path.join(stage, 'failure.json'), JSON.stringify({ message: error.message, stack: error.stack })); console.error(error.stack); process.exitCode = 1; });
