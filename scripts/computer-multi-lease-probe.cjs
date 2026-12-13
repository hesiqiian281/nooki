'use strict';
// Own two non-activating synthetic processes only. No capture, input, model or network.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { readWindowLease } = require('../desktop/windows-window-lease');
const { readWindowAppIdentity } = require('../desktop/windows-app-identity');
const { watchOverlayTarget } = require('../desktop/windows-overlay-watch');
const { createComputerWindowLease } = require('../desktop/computer-window-lease');
async function waitFor(predicate, duration = 12000) {
  const deadline = Date.now() + duration;
  while (Date.now() < deadline) { const result = predicate(); if (result) return result; await new Promise(r => setTimeout(r, 50)); }
  throw new Error('probe_timeout');
}
(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-b5a-multi-lease-'));
  const exe = path.join(temp, 'FixtureA.exe'), other = path.join(temp, 'FixtureB.exe');
  const compiler = path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const built = spawnSync(compiler, ['/nologo', '/target:exe', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
    '/out:' + exe, path.join(__dirname, 'computer-lease-fixture.cs')], { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  assert.equal(built.status, 0, built.stdout + built.stderr); fs.copyFileSync(exe, other);
  const fixtures = [], watches = [], leases = [], states = [[], []];
  try {
    for (const [index, file] of [exe, other].entries()) {
      const fixture = spawn(file, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); fixtures.push(fixture);
      const rows = []; let buffer = ''; fixture.stdout.setEncoding('utf8');
      fixture.stdout.on('data', chunk => { buffer += chunk; while (buffer.includes('\n')) {
        const end = buffer.indexOf('\n'), line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1);
        if (line) rows.push(JSON.parse(line));
      } });
      const ready = await waitFor(() => rows.find(row => row.phase === 'ready'));
      const snapshot = await readWindowLease(ready.handle, ready.processId, { targetHandle: ready.handle });
      assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
      const identity = await readWindowAppIdentity(`window:${ready.handle}:0`); assert.ok(identity);
      assert.equal(identity.imagePath.toLowerCase(), file.toLowerCase());
      const lease = createComputerWindowLease({ root: snapshot.root, identity, expiresAtMs: Date.now() + 45000 }); leases.push(lease);
      let watch;
      watch = watchOverlayTarget({ sourceId: `window:${ready.handle}:0`, processId: ready.processId, title: snapshot.root.title }, lease.expiresAtMs,
        { trackLifetime: true, processStarted: identity.processStarted,
          onState: state => { states[index].push(state); if (!lease.observeEvents(state.events || []) || !state.alive) { lease.invalidate(); watch?.stop(); } },
          onFailure: () => { states[index].push({ failure: true }); lease.invalidate(); } });
      watches.push(watch); assert.equal(await watch.ready, true);
      assert.equal(states[index][0].foreground, false, 'fixture must not take foreground');
    }
    assert.notEqual(leases[0].identity.imagePath, leases[1].identity.imagePath);
    assert.notEqual(leases[0].identity.processId, leases[1].identity.processId);
    assert.equal(leases.every(row => row.live()), true);
    assert.equal(states.flat().some(state => state.failure), false);
    fixtures[1].stdin.write('destroy\n');
    await waitFor(() => !leases[1].live());
    assert.equal(leases[0].live(), true);
    assert.equal(states[0].some(state => state.failure), false);
    const closed = await readWindowLease(leases[1].root.handle, leases[1].identity.processId, { targetHandle: leases[1].root.handle });
    assert.equal(closed.ok, false);
    const result = { passed: true, simultaneousNativeLeases: 2, inactiveRootDeathDetected: true,
      survivingRootLive: true, foregroundUnchanged: true, closedLeaseUnavailable: true,
      closurePath: states[1].some(state => state.failure) ? 'helper_exit_fail_closed' : 'lifecycle_event',
      inputCount: 0, screenshots: 0, modelCalls: 0 };
    fs.writeFileSync(path.join(temp, 'result.json'), JSON.stringify(result, null, 2));
    process.stdout.write(JSON.stringify({ ...result, evidenceDirectory: temp }) + '\n');
  } finally {
    for (const watch of watches) watch.stop();
    for (const lease of leases) lease.invalidate();
    for (const fixture of fixtures) { if (fixture.exitCode === null) { fixture.stdin.write('destroy\n'); await new Promise(r => setTimeout(r, 150)); if (fixture.exitCode === null) fixture.kill(); } }
  }
})().catch(error => { process.stderr.write(String(error.stack || error) + '\n'); process.exitCode = 1; });
