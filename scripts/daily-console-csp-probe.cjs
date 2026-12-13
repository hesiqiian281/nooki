'use strict';
// Own hidden renderers + in-session synthetic HTTP interception only. Never
// connect to either user's backend, read a profile, load console JS or call APIs.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..');
const stage = fs.mkdtempSync(path.join(ROOT, '.runtime-cache/daily-console-csp-'));
app.setPath('userData', path.join(stage, 'native-owned-profile'));
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
const watchdog = setTimeout(() => { process.stderr.write('owned_csp_probe_timeout\n'); app.exit(2); }, 20000);
const windows = [], reports = [];
let failure = null;
app.on('window-all-closed', () => {});
async function run(name, source, origin, expected) {
  const ses = session.fromPartition('owned-daily-csp-' + name + '-' + process.pid);
  const requests = [], messages = [];
  const installed = ses.protocol.interceptBufferProtocol('http', (request, respond) => {
    requests.push(request.url);
    const url = new URL(request.url);
    if (url.origin !== origin || url.pathname !== '/console') { respond({ error: -10 }); return; }
    respond({ mimeType: 'text/html', data: Buffer.from('<!doctype html><meta charset="utf-8"><title>Owned console</title><h1 id="owned-console">Model configuration fixture</h1>') });
  });
  assert.equal(installed, true, 'interception must exist before loading any HTTP URL');
  const window = new BrowserWindow({ show: false, webPreferences: { session: ses, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true } });
  windows.push(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('console-message', details => { if (String(details.message).includes('frame-src')) messages.push(details.message); });
  const meta = source.match(/<meta http-equiv="Content-Security-Policy"[^>]+>/)[0];
  const file = path.join(stage, name + '.html');
  fs.writeFileSync(file, '<!doctype html><meta charset="utf-8">' + meta + '<iframe sandbox="allow-scripts allow-same-origin allow-forms allow-downloads" src="' + origin + '/console"></iframe>');
  await window.loadFile(file);
  // loadFile waits for the frame load; then inspect only our synthetic document.
  let ready = false;
  for (const frame of requests.length ? window.webContents.mainFrame.frames : []) {
    if (frame.url === origin + '/console') {
      ready = await frame.executeJavaScript('document.getElementById("owned-console")?.textContent === "Model configuration fixture"');
    }
  }
  assert.equal(Boolean(ready), expected, name);
  assert.equal(requests.length, expected ? 1 : 0, 'blocked frame must not reach HTTP interception');
  if (!expected) assert(messages.length > 0, 'native CSP refusal must be observed');
  assert.equal(window.isVisible(), false);
  reports.push({ name, origin, expected, ready: Boolean(ready), interceptedOwnedRequests: requests.length, cspRefusals: messages.length, hidden: true });
  window.destroy();
  ses.protocol.uninterceptProtocol('http');
  await ses.closeAllConnections();
}
app.whenReady().then(async () => {
  let code = 0;
  try {
    const after = fs.readFileSync(path.join(ROOT, 'ui/index.html'), 'utf8');
    // Reconstruct the exact former fixed-port policy, not a cached application.
    const before = after.replaceAll(' http://127.0.0.1:18281', '');
    await run('before-daily-blocked', before, 'http://127.0.0.1:18281', false);
    await run('after-daily-ready', after, 'http://127.0.0.1:18281', true);
    await run('after-ordinary-ready', after, 'http://127.0.0.1:18181', true);
    await run('after-other-port-blocked', after, 'http://127.0.0.1:18282', false);
    assert(windows.every(window => window.isDestroyed()));
  } catch (error) { code = 1; failure = { name: error.name, message: error.message }; process.stderr.write(String(error.stack) + '\n'); }
  finally {
    for (const window of windows) if (!window.isDestroyed()) window.destroy();
    clearTimeout(watchdog);
    fs.writeFileSync(path.join(stage, 'native-report.json'), JSON.stringify({ exitCode: code, failure, reports, destroyedWindows: windows.filter(w => w.isDestroyed()).length, realBackendRequests: 0 }, null, 2));
    process.stdout.write(JSON.stringify({ stage, exitCode: code, checks: reports.length, destroyedWindows: windows.filter(w => w.isDestroyed()).length }) + '\n');
    app.exit(code);
  }
}).catch(error => { process.stderr.write(String(error.stack) + '\n'); clearTimeout(watchdog); app.exit(1); });
