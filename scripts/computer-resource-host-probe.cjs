'use strict';
// Compile an owned GUI PE solely for identity checks. Never launch it or any user application.
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { inspectLocalTextResource } = require('../desktop/computer-resource-authorization');
const { runWindowsResourceHost } = require('../desktop/windows-resource-host');
const { createComputerResourceLifecycle } = require('../desktop/computer-resource-lifecycle');
(async () => {
  const probeArguments = process.argv.slice(2);
  if (probeArguments.length && (probeArguments.length !== 1 || probeArguments[0] !== '--resource-curve-hold')) throw Error('invalid_owned_probe_arguments');
  const sampleHoldMs = probeArguments.length ? 2200 : 0;
  if (process.platform !== 'win32') throw new Error('Windows native probe only');
  // Some profile ancestors deny the required pin handle (Win32 access denied on this host).
  // Never elevate or relax pins to make a probe pass. Use our workspace-owned cache.
  const cache = path.resolve(__dirname, '..', '.runtime-cache'); await fs.mkdir(cache, { recursive: true });
  const directory = await fs.mkdtemp(path.join(cache, 'resource-native-'));
  const image = path.join(directory, 'notepad++.exe'), file = path.join(directory, 'sample.txt');
  const source = path.resolve(__dirname, 'computer-app-fixture.cs');
  const quote = value => `'${value.replace(/'/g, "''")}'`;
  const compiled = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference='Stop'; Add-Type -Path ${quote(source)} -ReferencedAssemblies System.Windows.Forms,System.Drawing -OutputAssembly ${quote(image)} -OutputType WindowsApplication`],
    { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (compiled.status !== 0) throw new Error(`Owned fixture compilation failed: ${compiled.stderr}`);
  await fs.writeFile(file, 'Whale resource fixture\n');
  const resource = await inspectLocalTextResource(file);
  if (!resource) throw new Error('Owned text preflight failed');
  const payload = () => ({ imagePath: image, imageSha256: crypto.createHash('sha256').update(fsBytes).digest('hex'),
    filePath: file, fileSha256: resource.sha256, bytes: resource.bytes,
    authorizeUntilMs: Date.now() + 50000, holdUntilMs: Date.now() + 120000 });
  const fsBytes = await fs.readFile(image);
  const inspected = await runWindowsResourceHost('inspect', payload());
  const changed = await runWindowsResourceHost('inspect', { ...payload(), fileSha256: '0'.repeat(64) });
  const junction = path.join(directory, 'alias'); await fs.symlink(directory, junction, 'junction');
  const aliased = await runWindowsResourceHost('inspect', { ...payload(), filePath: path.join(junction, 'sample.txt') });
  let gateReached = false, fileWriteDenied = false, renameDenied = false, pinsReleased = false;
  const withheld = await runWindowsResourceHost('open', payload(), {
    current: () => true, beforeIssue: async () => {
      gateReached = true;
      try { const handle = await fs.open(file, 'r+'); await handle.close(); } catch { fileWriteDenied = true; }
      try { await fs.rename(file, path.join(directory, 'renamed.txt')); } catch { renameDenied = true; }
      if (sampleHoldMs) await new Promise(resolve => setTimeout(resolve, sampleHoldMs));
      return false; // Never authorize GO, regardless of test outcome.
    },
  });
  for (let attempt = 0; attempt < 10; attempt++) {
    try { const handle = await fs.open(file, 'r+'); await handle.close(); pinsReleased = true; break; }
    catch { await new Promise(resolve => setTimeout(resolve, 50)); }
  }
  // Real native pins, hung trusted callback, task cancellation. GO is never
  // authorized; a late true must still see the helper's released/aborted gate.
  const parent = new AbortController();
  const lifecycle = createComputerResourceLifecycle({ signal: parent.signal, expiresAtMs: Date.now() + 120000, current: () => true });
  let finishGate, nativePending, cancelWriteDenied = false, cancelPinsReleased = false, cancelGateReached = false;
  let reached; const gateSeen = new Promise(resolve => { reached = resolve; });
  const pending = lifecycle.wait(signal => {
    nativePending = runWindowsResourceHost('open', payload(), { signal, current: lifecycle.live,
      beforeIssue: async () => {
        cancelGateReached = true;
        try { const handle = await fs.open(file, 'r+'); await handle.close(); } catch { cancelWriteDenied = true; }
        reached(); return new Promise(resolve => { finishGate = resolve; });
      } });
    void nativePending.then(() => reached(), () => reached()); return nativePending;
  }, late => late?.release?.());
  let cancelledWait = false;
  const stopped = pending.then(() => false, error => { cancelledWait = error.message === 'cancelled'; return true; });
  await gateSeen;
  if (sampleHoldMs) await new Promise(resolve => setTimeout(resolve, sampleHoldMs));
  parent.abort(); await stopped;
  const nativeResult = await nativePending; finishGate?.(true);
  lifecycle.dispose();
  for (let attempt = 0; attempt < 10; attempt++) {
    try { const handle = await fs.open(file, 'r+'); await handle.close(); cancelPinsReleased = true; break; }
    catch { await new Promise(resolve => setTimeout(resolve, 50)); }
  }
  const result = { passed: inspected.ok === true && changed.ok === false && aliased.ok === false && gateReached
      && withheld.ok === false && withheld.uncertain === false && fileWriteDenied && renameDenied && pinsReleased
      && cancelGateReached && cancelWriteDenied && cancelPinsReleased && cancelledWait && nativeResult.ok === false && nativeResult.uncertain === false,
    ownTextAndGuiInspected: inspected.ok === true, changedFingerprintDenied: changed.ok === false,
    junctionDenied: aliased.ok === false, gateReached, fileWriteDenied, renameDenied, pinsReleased,
    cancelGateReached, cancelWriteDenied, cancelPinsReleased, cancelledWait, lateApprovalDidNotAuthorizeGo: nativeResult.uncertain === false,
    nativeOpenGoAuthorized: false, sampleHoldMs, applicationsLaunched: 0, screenshots: 0, inputs: 0, modelCalls: 0 };
  await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, evidencePath: path.join(directory, 'result.json') }));
  process.exitCode = result.passed ? 0 : 1;
})().catch(error => { console.error(error.message); process.exitCode = 1; });
