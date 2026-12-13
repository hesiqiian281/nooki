'use strict';
// Actual loopback HTTP -> extracted actual Python routes -> service -> adapter;
// synthetic upstream only. Does not launch production main or a real provider.
const assert = require('node:assert/strict'), path = require('node:path');
const { spawn } = require('node:child_process');
const { createComputerOwnedDraftHost } = require('../desktop/computer-owned-draft-host');
const { createComputerOwnedDraftTransport } = require('../desktop/computer-owned-draft-transport');
const root = path.resolve(__dirname, '..');
async function run() {
  const child = spawn(path.join(root, 'engine/.venv/Scripts/python.exe'),
    [path.join(__dirname, 'owned-draft-http-fixture.py')], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let host, stderr = '';
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-2000); });
  const timeout = setTimeout(() => child.kill(), 25000);
  try {
    const ready = await new Promise((resolve, reject) => {
      let text = '';
      child.once('error', reject);
      child.once('exit', () => reject(Error('fixture exited before ready: ' + stderr)));
      child.stdout.on('data', bytes => {
        text += bytes;
        if (text.includes('\n')) { try { resolve(JSON.parse(text.split('\n')[0])); } catch (error) { reject(error); } }
      });
    });
    assert.equal(ready.kind, 'synthetic-owned-draft-http');
    const pinned = { origin: `http://127.0.0.1:${ready.port}`, token: 'fixture-token', epoch: String(child.pid) };
    // Readiness is emitted just before Uvicorn starts. Only synthetic health GET
    // is retried; authorized model turns are never retried.
    for (let i = 0; ; i++) {
      try { if ((await fetch(pinned.origin + '/fixture-status')).ok) break; } catch {}
      assert.ok(i < 100, 'fixture readiness timeout');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    for (const [suffix, method] of [['recipient', 'GET'], ['turn', 'POST'], ['control', 'POST']]) {
      const response = await fetch(pinned.origin + '/app/api/owned-draft/' + suffix,
        { method, headers: { authorization: 'Bearer wrong' }, ...(method === 'POST' ? { body: 'not-json' } : {}) });
      assert.equal(response.status, 401);
    }
    const transport = createComputerOwnedDraftTransport({ getBackend: () => pinned });
    const event = {}, notices = []; let confirmations = 0;
    host = createComputerOwnedDraftHost({ trusted: value => value === event, available: () => true, busy: () => false,
      confirm: () => { confirmations++; return true; }, getModelRecipient: args => transport.recipient(args),
      confirmModel: () => { confirmations++; return true; }, callModel: (request, args) => transport.call(request, args),
      modelBusy: () => transport.isBusy(), publish: state => notices.push(state) });
    const started = await host.startModel(event, { task: '仅合成HTTP任务', maxSteps: 5, maxDurationSeconds: 120 });
    assert.equal(started.ok, true);
    assert.equal(confirmations, 1);
    const result = await host.generate(event, { draftRef: started.draft.draftRef });
    assert.equal(result.status, 'completed'); assert.equal(result.appends, 1);
    assert.equal(confirmations, 2);
    const preview = host.preview(event, { draftRef: started.draft.draftRef });
    assert.equal(preview.draft.text, '合成HTTP文稿'); assert.equal(preview.steps, 2);
    assert.equal(host.state(event).modelSettling, false);
    assert.doesNotMatch(JSON.stringify(notices), /合成HTTP文稿|fixture-token/);
    const status = await (await fetch(pinned.origin + '/fixture-status')).json();
    assert.deepEqual(status, { providerCalls: 2, locked: false, retired: 2 });
    assert.equal((await host.generate(event, { draftRef: started.draft.draftRef })).ok, false);
    assert.equal(transport.isBusy(), false);
    process.stdout.write(JSON.stringify({ ok: true, kind: ready.kind, ...status,
      boundary: 'Actual loopback HTTP, actual route functions/service/adapter, synthetic consent/provider; no real model or installation acceptance.' }) + '\n');
  } finally {
    clearTimeout(timeout); host?.cancel(); child.kill(); await exited;
  }
}
run().catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
