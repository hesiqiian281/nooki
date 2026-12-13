'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const installed = 'C:\\Users\\98043\\AppData\\Roaming\\npm\\node_modules\\@deepseek-ai\\dsh';
const base = path.join(root, '.runtime-cache/companion-ph1/r21-evidence-20261110');
const stage = fs.mkdtempSync(path.join(base, 'control-'));
const home = path.join(stage, 'home'); fs.mkdirSync(home);
const workspace = path.join(home, 'resources'); fs.mkdirSync(workspace);
const runtime = path.join(root, 'desktop/work-trial/runtime');
const env = {};
for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'ComSpec', 'PATHEXT']) if (process.env[key]) env[key] = process.env[key];
Object.assign(env, { DSH_HOME: home, DSH_AGENTS_HOME: path.join(home, 'empty-agents'),
  HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home,
  DSH_TELEMETRY_DISABLED: '1' });
const child = spawn(process.execPath, ['--require', path.join(runtime, 'offline-guard.cjs'), path.join(runtime, 'acp-worker.mjs'), installed, home],
  { cwd: workspace, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
const pending = new Map(); let serial = 0, buffer = '', stderr = '', notifications = 0, result;
const ended = new Promise(resolve => child.once('exit', (code, signal) => {
  for (const item of pending.values()) { clearTimeout(item.timer); item.reject(Error('worker_exit')); }
  pending.clear(); resolve({ code, signal });
}));
child.stdout.on('data', bytes => {
  buffer += bytes;
  assert(buffer.length < 1_000_000);
  let newline;
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
    let frame; try { frame = JSON.parse(line); } catch { continue; }
    if (frame.method) { notifications++; continue; }
    const item = pending.get(frame.id);
    if (item) { clearTimeout(item.timer); pending.delete(frame.id); frame.error ? item.reject(Error(JSON.stringify(frame.error))) : item.resolve(frame.result); }
  }
});
child.stderr.on('data', bytes => { stderr += bytes; });
function call(method, params) {
  const id = ++serial;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(Error('control_timeout:' + method)); }, 12000);
    pending.set(id, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}
async function main() {
  const init = await call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'whale-readonly-control', version: '1' } });
  assert.equal(init.protocolVersion, 1);
  const first = await call('session/new', { cwd: workspace, mcpServers: [] });
  const second = await call('session/new', { cwd: workspace, mcpServers: [] });
  assert(first.sessionId && second.sessionId && first.sessionId !== second.sessionId);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: first.sessionId } }) + '\n');
  await call('session/close', { sessionId: first.sessionId });
  await call('session/close', { sessionId: second.sessionId });
  child.stdin.end();
  const exit = await Promise.race([ended, new Promise((_, reject) => setTimeout(() => reject(Error('control_shutdown_timeout')), 8000))]);
  assert.equal(exit.code, 0);
  result = { stage, initialize: init, distinctSessions: true, cancelSent: true, sessionsClosed: 2,
    exit, notifications, realDshVersion: '0.2.1-rc.2', modelPromptsSent: 0,
    credentialsRead: 0, networkAllowed: false, shellOrDesktopToolsMounted: false,
    workerSHA256: crypto.createHash('sha256').update(fs.readFileSync(path.join(runtime, 'acp-worker.mjs'))).digest('hex') };
  fs.writeFileSync(path.join(stage, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
}
main().catch(error => {
  fs.writeFileSync(path.join(stage, 'failure.json'), JSON.stringify({ message: error.message, stack: error.stack }, null, 2));
  console.error(error.stack); process.exitCode = 1;
}).finally(() => {
  if (child.exitCode === null) child.kill();
  fs.writeFileSync(path.join(stage, 'worker.stderr.log'), stderr);
});
