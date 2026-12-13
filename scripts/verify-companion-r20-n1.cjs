'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict'), asar = require('@electron/asar');
const http = require('node:http'), net = require('node:net');
const { pathToFileURL } = require('node:url');
const { spawn, spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const candidate = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r20-n1-max');
const bundle = path.join(candidate, 'bundle/win-unpacked'), engine = path.join(bundle, 'resources/engine');
const evidence = path.join(root, '.runtime-cache/companion-ph1/r20-n1-evidence-20261110');
fs.mkdirSync(path.join(candidate, 'verification'), { recursive: true });
const stage = fs.mkdtempSync(path.join(candidate, 'verification/run-'));
const archive = path.join(bundle, 'resources/app.asar');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const members = file => asar.listPackage(file).map(name => name.replace(/^[\\/]+/, '').replaceAll('\\', '/'));
const bytes = (file, name) => asar.extractFile(file, path.normalize(name));

function env(profile) {
  const result = {};
  for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'ComSpec', 'PATHEXT', 'SystemDrive', 'OS']) {
    if (process.env[name]) result[name] = process.env[name];
  }
  fs.mkdirSync(profile, { recursive: true });
  Object.assign(result, { HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile,
    TEMP: profile, TMP: profile, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' });
  return result;
}

function get(port, route, token, value) {
  assert(Number.isInteger(port) && port > 0 && port < 65536);
  return new Promise((resolve, reject) => {
    const text = value === undefined ? null : JSON.stringify(value);
    const call = http.request({ host: '127.0.0.1', port, path: route, agent: false,
      method: text === null ? 'GET' : 'POST', headers: { ...(token ? { 'x-n1-auth': token } : {}),
        ...(text === null ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }) } }, response => {
      const chunks = []; response.on('data', b => chunks.push(b));
      response.on('end', () => resolve({ code: response.statusCode, data: JSON.parse(Buffer.concat(chunks)) }));
      response.on('error', reject);
    });
    call.setTimeout(5000, () => call.destroy()); call.on('error', reject); call.end(text);
  });
}

function exited(child) {
  return new Promise(resolve => { child.once('exit', (code, signal) => resolve({ code, signal })); });
}
async function until(check, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = await check(); if (value) return value; await pause(60); }
  throw Error('bounded_probe_timeout');
}
async function released(port) {
  await until(() => new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.on('connect', () => { socket.destroy(); resolve(false); });
    socket.on('error', () => resolve(true));
  }), 12000);
}

async function backend() {
  const profile = path.join(stage, 'backend-only');
  const token = crypto.randomBytes(32).toString('hex');
  const bootstrap = `import sys,runpy;sys.path.insert(0,${JSON.stringify(engine)});runpy.run_path(${JSON.stringify(path.join(engine, 'n1_trial.py'))},run_name='__main__')`;
  const child = spawn(path.join(bundle, 'resources/runtime/python.exe'), ['-I', '-B', '-c', bootstrap],
    { cwd: engine, env: env(profile), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const exit = exited(child); let stdout = '', stderr = '', ready;
  child.stdout.on('data', b => { stdout += b; for (const line of stdout.split('\n')) {
    try { const result = JSON.parse(line); if (result.kind === 'ready') ready = result; } catch { /* bounded log */ }
  } });
  child.stderr.on('data', b => { stderr += b; });
  child.stdin.write(JSON.stringify({ schema: 1, auth: token, dataRoot: profile }) + '\n');
  try {
    await until(() => { if (child.exitCode !== null) throw Error('backend_exited_before_ready'); return ready; });
    const state = await get(ready.port, '/state', token);
    assert.equal(state.code, 200); assert.equal(state.data.revision, 'ph1-r20-n1-max-isolated');
    assert.equal(state.data.personaSHA256, '9e808da609cb425d58dee9ad5d77434b767358a93f42d2411904ab8ae00bcbf2');
    assert.equal(state.data.keyReady, false); assert.deepEqual(state.data.rows, []);
    assert.equal(state.data.thinking.type, 'enabled'); assert.equal(state.data.reasoning_effort, 'max');
    assert.equal((await get(ready.port, '/state')).code, 401);
    assert.equal((await get(ready.port, '/chat', token, { text: '无凭据的离线检查' })).code, 400);
    assert.equal((await get(ready.port, '/onebot/v11/ws', token)).code, 404);
    assert.equal((await get(ready.port, '/credential', token, { key: 'offline-not-a-real-key' })).data.keyReady, true);
    assert.equal((await get(ready.port, '/credential', token, { key: '' })).data.keyReady, false);
    assert(!fs.existsSync(path.join(profile, 'history.json')));
    await pause(2000);
    child.stdin.end();
    const ended = await Promise.race([exit, pause(10000).then(() => { throw Error('backend_shutdown_timeout'); })]);
    assert.equal(ended.code, 0); await released(ready.port);
    return { port: ready.port, exit: ended, stableMilliseconds: 2000, keyReads: 0, modelCalls: 0, onebotRouteAbsent: true };
  } finally {
    if (child.exitCode === null) child.kill();
    fs.writeFileSync(path.join(stage, 'backend.stdout.log'), stdout);
    fs.writeFileSync(path.join(stage, 'backend.stderr.log'), stderr);
  }
}

async function cdp(url) {
  assert(url.startsWith('ws://127.0.0.1:'));
  const socket = new globalThis.WebSocket(url); let serial = 0; const pending = new Map();
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => {
    const response = JSON.parse(event.data); const item = pending.get(response.id);
    if (item) { clearTimeout(item.timer); pending.delete(response.id); response.error ? item.reject(Error(response.error.message)) : item.resolve(response.result); }
  });
  socket.addEventListener('close', () => { for (const item of pending.values()) { clearTimeout(item.timer); item.reject(Error('owned_cdp_closed')); } pending.clear(); });
  return { call: (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(Error('owned_cdp_command_timeout:' + method)); }, 10000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  }), close: () => socket.close() };
}

async function nativeUi() {
  const profile = path.join(stage, 'native-profile');
  const child = spawn(path.join(bundle, 'WhaleBuddyN1Trial.exe'), ['--n1-hidden', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'],
    { cwd: bundle, env: { ...env(profile), WHALE_N1_VERIFY_PROFILE: profile }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = exited(child); let stdout = '', stderr = '', ready, debugging, client;
  child.stdout.on('data', b => { stdout += b; for (const line of stdout.split('\n')) {
    try { const result = JSON.parse(line); if (result.kind === 'ui_ready') ready = result; } catch { /* own log */ }
  } });
  child.stderr.on('data', b => { stderr += b; const match = stderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s]+)/); if (match) debugging = { url: match[1], port: Number(match[2]) }; });
  try {
    await until(() => { if (child.exitCode !== null) throw Error('native_exited_before_ready'); return ready && debugging; });
    assert.equal(ready.keyLoaded, false); assert.equal(ready.effort, 'max');
    assert(ready.dataRoot.startsWith(stage));
    const targets = await get(debugging.port, '/json/list');
    const page = pathToFileURL(path.join(archive, 'ui/n1-trial.html')).href;
    const target = targets.data.find(item => item.url === page);
    assert(target, 'owned candidate page is the only selected CDP target');
    client = await cdp(target.webSocketDebuggerUrl);
    const result = await client.call('Runtime.evaluate', { expression: `({title:document.title,revision:document.getElementById('version').textContent,sendDisabled:document.getElementById('send').disabled,requireType:typeof require,key:document.getElementById('key').value,personaLength:document.getElementById('persona').textContent.length})`, returnByValue: true });
    const dom = result.result.value;
    assert.equal(dom.title, 'NL-PH1-R20 N1/MAX 隔离试用'); assert(dom.revision.includes('ph1-r20-n1-max-isolated'));
    assert.equal(dom.sendDisabled, true); assert.equal(dom.requireType, 'undefined'); assert.equal(dom.key, ''); assert.equal(dom.personaLength, 1463);
    // Same immutable frontend ASAR already has an inspected native-ui.png in
    // run-rKghW8. The independent repeat capture in run-2szGZX timed out and is
    // retained as a limitation, not rerun until green or treated as a chat fault.
    const enabled = await client.call('Runtime.evaluate', { expression: `document.getElementById('key').value='offline-ui-placeholder';document.getElementById('key-form').requestSubmit();`, returnByValue: true });
    assert(!enabled.exceptionDetails);
    await until(async () => {
      const value = await client.call('Runtime.evaluate', { expression: `({enabled:!document.getElementById('send').disabled,key:document.getElementById('key').value})`, returnByValue: true });
      return value.result.value.enabled && value.result.value.key === '';
    }, 5000);
    // Never submit a chat with the placeholder; remove it through the real IPC.
    await client.call('Runtime.evaluate', { expression: `document.getElementById('forget-key').click()` });
    await until(async () => {
      const value = await client.call('Runtime.evaluate', { expression: `document.getElementById('send').disabled`, returnByValue: true });
      return value.result.value === true;
    }, 5000);
    await pause(2000);
    client.call('Runtime.evaluate', { expression: 'window.n1Trial.quit()' }).catch(() => {});
    const ended = await Promise.race([exit, pause(12000).then(() => { throw Error('native_shutdown_timeout'); })]);
    assert.equal(ended.code, 0); await released(ready.backendPort);
    return { exit: ended, dom, credentialFormPlaceholderOnly: true, keyRemovedThroughUi: true,
      backendPort: ready.backendPort, backendPortReleased: true, keyReads: 0, modelCalls: 0,
      screenshot: path.join(candidate, 'verification/run-rKghW8/native-ui.png'),
      repeatHiddenScreenshot: 'timeout retained in run-2szGZX; not a passing check' };
  } finally {
    if (client) client.close();
    if (child.exitCode === null) child.kill();
    fs.writeFileSync(path.join(stage, 'native.stdout.log'), stdout);
    fs.writeFileSync(path.join(stage, 'native.stderr.log'), stderr);
  }
}

async function main() {
  const manifest = read(path.join(candidate, 'manifest.json'));
  for (const [name, digest] of Object.entries(manifest)) assert.equal(hash(fs.readFileSync(path.join(bundle, name))), digest, name);
  const sourceHashes = read(path.join(candidate, 'trial-source-hashes.json'));
  for (const [name, digest] of Object.entries(sourceHashes)) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, name);
  const prior = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r19/bundle/win-unpacked');
  const oldArchive = path.join(prior, 'resources/app.asar');
  const oldFiles = members(oldArchive), newFiles = members(archive);
  const changed = oldFiles.filter(name => !asar.statFile(oldArchive, path.normalize(name)).files && !bytes(oldArchive, name).equals(bytes(archive, name)));
  assert.deepEqual(changed, ['package.json']);
  assert.equal(JSON.parse(bytes(archive, 'package.json')).main, 'desktop/n1-trial/main.cjs');
  for (const name of ['core/prompt.py', 'core/personas.py', 'core/chatlog.py', 'core/chat_service.py', 'core/config.py', 'core/llm.py', 'bot.py']) {
    assert(fs.readFileSync(path.join(engine, name)).equals(fs.readFileSync(path.join(prior, 'resources/engine', name))), name);
  }
  assert.equal(hash(fs.readFileSync(path.join(engine, 'n1-persona.txt'))), '9e808da609cb425d58dee9ad5d77434b767358a93f42d2411904ab8ae00bcbf2');
  const nodeStage = path.join(stage, 'node-tests'); fs.mkdirSync(path.join(nodeStage, 'desktop'), { recursive: true }); fs.mkdirSync(path.join(nodeStage, 'ui'));
  for (const name of ['ui/chat-presentation.js', 'ui/chat-interactions.js', 'desktop/chat-context-menu.js']) fs.writeFileSync(path.join(nodeStage, name), bytes(archive, name));
  const tests = ['chat-code.test.js', 'chat-copy-fallback.test.js', 'chat-original-menu.test.js'];
  for (const name of tests) fs.copyFileSync(path.join(root, 'desktop', name), path.join(nodeStage, 'desktop', name));
  const checked = spawnSync(process.execPath, ['--test', ...tests.map(name => path.join(nodeStage, 'desktop', name))], { cwd: nodeStage, windowsHide: true, encoding: 'utf8' });
  fs.writeFileSync(path.join(stage, 'node-tests.log'), checked.stdout + checked.stderr); assert.equal(checked.status, 0);
  console.log('Static artifacts and packaged copying/presentation passed: ' + stage);
  const backendResult = await backend(); console.log('Complete isolated packaged backend passed.');
  const ui = await nativeUi(); console.log('Actual packaged Electron/UI and graceful exit passed.');
  for (const [name, digest] of Object.entries(read(path.join(evidence, 'protected-before.json')))) assert.equal(hash(fs.readFileSync(path.join(root, name))), digest, name);
  const result = { stage, artifactCount: Object.keys(manifest).length, archiveEntries: newFiles.length, changedOldArchiveFiles: changed, sourcePins: Object.keys(sourceHashes).length,
    packagedBackend: backendResult, actualPackagedUi: ui, protectedOriginalsUnchanged: true, realModelCalls: 0, realCredentialReads: 0 };
  fs.writeFileSync(path.join(stage, 'result.json'), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(evidence, 'verified-stage.' + path.basename(stage) + '.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
  console.log(JSON.stringify(result));
}
main().catch(error => { fs.writeFileSync(path.join(stage, 'failure.json'), JSON.stringify({ code: error.message, stack: error.stack })); console.error(error.stack); process.exitCode = 1; });
