'use strict';
// Standalone Electron fixture, never the application main. Own hidden blank views,
// synthetic cookies, no user profile/window capture/input/network/model calls.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { app, BrowserWindow, session } = require('electron');
const { createComputerResourceAuthorizer } = require('../desktop/computer-resource-authorization');
const { createComputerBrowserScope } = require('../desktop/computer-browser-scope');
const { createComputerBrowserIsolation } = require('../desktop/computer-browser-isolation');
const base = path.join(__dirname, '..', '.runtime-cache'); fs.mkdirSync(base, { recursive: true });
const out = fs.mkdtempSync(path.join(base, 'browser-isolation-native-'));
const profile = path.join(out, 'fixture-profile'); fs.mkdirSync(profile);
app.setPath('userData', profile); app.setPath('sessionData', profile);
app.disableHardwareAcceleration(); // Only this blank-view probe, not production flags.
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed', () => {});
const timeout = setTimeout(() => { process.stderr.write('Browser isolation probe timed out\n'); app.exit(1); }, 20000);
let manager, active;
async function fixtureScope() {
  const state = { appRef: 'a'.repeat(48), generation: 1, snapshotToken: 'b'.repeat(48),
    policyRevision: 'c'.repeat(48), recipientRevision: 'd'.repeat(64), active: true };
  const expiresAtMs = Date.now() + 15000;
  const auth = createComputerResourceAuthorizer({ appRefs: [state.appRef], expiresAtMs,
    policyRevision: state.policyRevision, recipientRevision: state.recipientRevision,
    getContext: () => state, confirm: async () => true }); // Synthetic fixture approval only.
  const row = await auth.prepareUrl('https://www.microsoft.com/');
  const fields = { resourceRef: row.resourceRef, requestId: '1'.repeat(48), appRef: state.appRef,
    generation: 1, snapshotToken: state.snapshotToken };
  const grant = await auth.authorize(fields);
  return createComputerBrowserScope({ authorizer: auth, grant, fields, expiresAtMs,
    current: () => true, verifyTask: async () => true, consumeStep: () => true, readEvidence: async () => null });
}
async function main() {
  await app.whenReady();
  const sessions = [], windows = [], partitions = [];
  manager = createComputerBrowserIsolation({
    fromPartition(partition, options) { partitions.push(partition); const ses = session.fromPartition(partition, options); sessions.push(ses); return ses; },
    createWindow(options) { const win = new BrowserWindow(options); windows.push(win); return win; },
  });
  active = await manager.prepare(await fixtureScope()); assert.ok(active); assert.equal(active.live(), true);
  const first = windows[0], prefs = first.webContents.getLastWebPreferences();
  for (const key of ['sandbox', 'contextIsolation', 'webSecurity']) assert.equal(prefs[key], true, key);
  for (const key of ['javascript', 'nodeIntegration', 'nodeIntegrationInSubFrames', 'nodeIntegrationInWorker', 'webviewTag']) assert.equal(prefs[key], false, key);
  // devTools is not reported by getLastWebPreferences in this version. Do not
  // turn an omitted field into false evidence; only verify it was not opened.
  assert.equal(first.webContents.isDevToolsOpened(), false);
  assert.equal(first.isVisible(), false); assert.equal(sessions[0].isPersistent(), false);
  assert.ok(['', 'about:blank'].includes(first.webContents.getURL()));
  await sessions[0].cookies.set({ url: 'https://www.microsoft.com/', name: 'fixture-only', value: 'synthetic', secure: true });
  assert.equal((await sessions[0].cookies.get({ name: 'fixture-only' })).length, 1);
  assert.deepEqual(await active.close(), { ok: true }); assert.equal(first.isDestroyed(), true);
  assert.equal((await sessions[0].cookies.get({ name: 'fixture-only' })).length, 0);
  active = await manager.prepare(await fixtureScope()); assert.ok(active); assert.equal(active.live(), true);
  assert.notEqual(partitions[0], partitions[1]); assert.notEqual(sessions[0], sessions[1]);
  assert.equal((await sessions[1].cookies.get({ name: 'fixture-only' })).length, 0);
  const second = windows[1];
  // Local generated data navigation only. All navigation must close the offline view.
  try { await second.webContents.loadURL('data:text/html,<p>fixture-only</p>'); } catch { /* cancelled by guard */ }
  assert.deepEqual(await active.close(), { ok: true }); assert.equal(second.isDestroyed(), true);
  const result = { passed: true, fixtureOnly: true, productionEndToEnd: false, electronVersion: process.versions.electron,
    hiddenWindows: 2, distinctMemoryPartitions: true, syntheticCookieIsolationAndCleanup: true,
    nativeWebPreferencesVerified: true, nativePreferenceKeys: ['sandbox', 'contextIsolation', 'webSecurity', 'javascript',
      'nodeIntegration', 'nodeIntegrationInSubFrames', 'nodeIntegrationInWorker', 'webviewTag'],
    devToolsClosed: true, nativePageRenderingVerified: false, localNavigationClosed: true, userProfileReads: 0,
    publicPageLoads: 0, userWindowCaptures: 0, userInputs: 0, modelCalls: 0,
    hardwareAccelerationDisabledForProbeOnly: true };
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
  process.stdout.write(JSON.stringify({ ...result, evidencePath: path.join(out, 'result.json') }) + '\n');
  clearTimeout(timeout); app.exit(0);
}
main().catch(async error => {
  try { await active?.close(); } catch { /* original failure retained */ }
  const result = { passed: false, fixtureOnly: true, productionEndToEnd: false, error: error.message };
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
  process.stderr.write(JSON.stringify({ ...result, evidencePath: path.join(out, 'result.json') }) + '\n');
  clearTimeout(timeout); app.exit(1);
});
