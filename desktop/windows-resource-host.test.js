'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { resourceHostPayload, runWindowsResourceHost, openAuthorizedTextResource } = require('./windows-resource-host');
const { createComputerResourceAuthorizer } = require('./computer-resource-authorization');
const payload = () => ({ imagePath: 'C:\\fixture\\notepad++.exe', imageSha256: 'a'.repeat(64),
  filePath: 'C:\\fixture\\说明 & sample.txt', fileSha256: 'b'.repeat(64), bytes: 12,
  authorizeUntilMs: Date.now() + 50000, holdUntilMs: Date.now() + 120000 });
function fakeHost(onPayload) {
  const child = new EventEmitter(), writes = [], spawns = [];
  child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
  child.stdin = new EventEmitter(); child.killed = false;
  child.stdin.write = text => { const value = JSON.parse(text); writes.push(value); onPayload?.(value, child, writes); return true; };
  child.stdin.end = () => {};
  child.kill = () => { child.killed = true; };
  child.send = row => child.stdout.emit('data', JSON.stringify(row) + '\n');
  const spawnImpl = (...args) => { spawns.push(args); return child; };
  const ready = (event = 'ready') => {
    const p = writes[0]; child.send({ ok: true, event, operationId: p.operationId, pinned: true,
      imageSha256: p.imageSha256, fileSha256: p.fileSha256, bytes: p.bytes });
  };
  const launched = (extra = {}) => child.send({ ok: true, operationId: writes[0].operationId,
    event: 'launched', processId: 17, processStarted: '133000000000000000', pinned: true, readOnlyRequested: true, ...extra });
  return { child, writes, spawns, spawnImpl, ready, launched };
}
const turn = () => new Promise(resolve => setImmediate(resolve));

test('B5b2b native resource adapter payload is fixed Notepad++ plus one bounded text file; no argv/url/shell injection', async () => {
  assert.ok(resourceHostPayload(payload()));
  for (const extra of [{ imagePath: 'C:\\fixture\\cmd.exe' }, { imagePath: 'C:\\fixture\\notepad++.exe:stream' },
    { filePath: 'C:\\note.ps1' }, { filePath: '\\\\server\\note.txt' }, { filePath: 'C:\\note.txt:stream' },
    { filePath: 'C:\\a\\..\\note.txt' }, { filePath: 'C:\\"note.txt' }, { bytes: 1048577 }, { bytes: true },
    { args: ['-pluginMessage=bad'] }, { verb: 'runas' }, { url: 'https://a.com/' }, { operationId: 'c'.repeat(48) },
    { authorizeUntilMs: Date.now() - 1 }, { holdUntilMs: Date.now() + 700000 }]) {
    const fake = fakeHost();
    assert.equal((await runWindowsResourceHost('open', { ...payload(), ...extra }, { spawnImpl: fake.spawnImpl })).ok, false);
    assert.equal(fake.spawns.length, 0);
  }
});

test('B5b2b inspection starts hidden fixed helper and never issues GO, launch or model calls', async () => {
  const fake = fakeHost();
  const pending = runWindowsResourceHost('inspect', payload(), { spawnImpl: fake.spawnImpl, platform: 'win32' });
  fake.ready('inspected'); const result = await pending;
  assert.equal(result.inspected, true); assert.equal(fake.writes.length, 1); assert.equal(fake.child.killed, true);
  const [exe, argv, options] = fake.spawns[0]; assert.equal(exe, 'powershell.exe');
  assert.equal(argv.includes('-Command'), false); assert.equal(options.shell, false); assert.equal(options.windowsHide, true);
  assert.equal(argv.includes(payload().filePath), false);
});

test('B5b2b verified native pins and current main-process gate are required before the one irreversible GO', async () => {
  let gateChecks = 0;
  const fake = fakeHost();
  const pending = runWindowsResourceHost('open', payload(), { spawnImpl: fake.spawnImpl, platform: 'win32',
    current: () => true, beforeIssue: async () => { gateChecks++; return true; } });
  fake.ready(); await turn(); assert.equal(fake.writes.length, 2); assert.equal(fake.writes[1].operation, 'go');
  fake.launched(); const result = await pending;
  assert.equal(result.launched, true); assert.equal(gateChecks, 1); assert.equal(result.live(), true);
  assert.equal(result.titleMarker, 'WhaleResource-' + fake.writes[0].operationId);
  assert.equal(fake.child.killed, false); result.release(); assert.equal(result.live(), false); assert.equal(fake.child.killed, true);
});

test('B5b2b cancellation/changed context/truthy approval/replayed READY before GO never launches', async () => {
  for (const mode of ['abort', 'context', 'deny', 'truthy', 'replay']) {
    const controller = new AbortController(); let current = true, finish;
    const fake = fakeHost();
    const pending = runWindowsResourceHost('open', payload(), { spawnImpl: fake.spawnImpl, platform: 'win32',
      signal: controller.signal, current: () => current, beforeIssue: () => new Promise(resolve => { finish = resolve; }) });
    fake.ready(); await turn();
    if (mode === 'abort') controller.abort();
    if (mode === 'context') current = false;
    if (mode === 'replay') fake.ready();
    finish(mode === 'deny' ? false : mode === 'truthy' ? { approved: true } : true);
    const result = await pending;
    assert.equal(result.ok, false, mode); assert.equal(result.uncertain, false, mode);
    assert.equal(fake.writes.length, 1, mode);
  }
});

test('B5b2b loss/timeout/malformed outcome after GO is uncertain, never retried or converted to old window authority', async () => {
  for (const mode of ['exit', 'abort', 'bad-pid', 'bad-start', 'missing-lock']) {
    const controller = new AbortController(), fake = fakeHost();
    const pending = runWindowsResourceHost('open', payload(), { spawnImpl: fake.spawnImpl, platform: 'win32',
      signal: controller.signal, current: () => true, beforeIssue: async () => true });
    fake.ready(); await turn();
    if (mode === 'exit') fake.child.emit('close', 1);
    if (mode === 'abort') controller.abort();
    if (mode === 'bad-pid') fake.launched({ processId: '17' });
    if (mode === 'bad-start') fake.launched({ processStarted: 'x' });
    if (mode === 'missing-lock') fake.launched({ pinned: false });
    const result = await pending; assert.equal(result.status, 'uncertain', mode);
    assert.equal(result.uncertain, true, mode); assert.equal(fake.writes.length, 2);
    assert.equal(Object.hasOwn(result, 'windowId'), false); assert.equal(fake.spawns.length, 1);
  }
});

test('B5b2b native preparation mismatches/oversize output never reach GO and stop bounded helper', async () => {
  for (const mode of ['fingerprint', 'nonce', 'oversize', 'malformed', 'early-launch']) {
    const fake = fakeHost(); const pending = runWindowsResourceHost('open', payload(), {
      spawnImpl: fake.spawnImpl, platform: 'win32', current: () => true, beforeIssue: async () => true });
    const p = fake.writes[0];
    if (mode === 'oversize') fake.child.stdout.emit('data', 'x'.repeat(17000));
    else if (mode === 'malformed') fake.child.stdout.emit('data', 'not-json\n');
    else if (mode === 'early-launch') fake.launched();
    else fake.child.send({ ok: true, operationId: mode === 'nonce' ? 'f'.repeat(48) : p.operationId,
      event: 'ready', imageSha256: mode === 'fingerprint' ? 'f'.repeat(64) : p.imageSha256,
      fileSha256: p.fileSha256, bytes: p.bytes, pinned: true });
    const result = await pending; assert.equal(result.ok, false); assert.equal(fake.writes.length, 1);
  }
});

test('B5b2b launched helper pins end on deadline/cancel/child death without terminating the user application', async () => {
  for (const mode of ['abort', 'exit']) {
    const controller = new AbortController(), fake = fakeHost();
    const pending = runWindowsResourceHost('open', payload(), { spawnImpl: fake.spawnImpl, platform: 'win32',
      signal: controller.signal, current: () => true, beforeIssue: async () => true });
    fake.ready(); await turn(); fake.launched(); const result = await pending;
    if (mode === 'abort') controller.abort(); else fake.child.emit('close', 0);
    assert.equal(result.live(), false); assert.equal(fake.child.killed, mode === 'abort', 'do not kill an already closed helper');
    assert.equal(fake.writes.filter(row => row.operation === 'go').length, 1);
  }
});

test('B5b2b actual resource authorizer consumes native consent once and rechecks original task before GO', async () => {
  for (const mode of ['success', 'verify-denied', 'budget-denied', 'bad-app', 'file-changed']) {
    const state = { active: true, appRef: 'a'.repeat(48), generation: 0, snapshotToken: 'b'.repeat(48),
      policyRevision: 'c'.repeat(48), recipientRevision: 'd'.repeat(64) };
    const resource = { kind: 'file', path: payload().filePath, sha256: payload().fileSha256, bytes: 12, identity: 'fixed' };
    const expiresAtMs = Date.now() + 120000;
    const authorizer = createComputerResourceAuthorizer({ appRefs: [state.appRef], expiresAtMs,
      policyRevision: state.policyRevision, recipientRevision: state.recipientRevision, getContext: () => state,
      confirm: async () => true, inspectFile: async () => ({ ...resource }) });
    const candidate = await authorizer.prepareFile(resource.path);
    const fields = { resourceRef: candidate.resourceRef, appRef: state.appRef, generation: 0,
      snapshotToken: state.snapshotToken, requestId: 'e'.repeat(48) };
    const grant = await authorizer.authorize(fields);
    if (mode === 'file-changed') resource.sha256 = 'f'.repeat(64);
    const fake = fakeHost();
    let reservations = 0;
    const params = { authorizer, grant, fields, expiresAtMs, current: () => state.active,
      application: { imagePath: mode === 'bad-app' ? 'C:\\cmd.exe' : payload().imagePath, imageSha256: payload().imageSha256 },
      verifyTask: async target => { assert.equal(target.appRef, state.appRef); return mode !== 'verify-denied'; },
      authorizeStep: () => { reservations++; return mode !== 'budget-denied'; } };
    const pending = openAuthorizedTextResource(params, { spawnImpl: fake.spawnImpl, platform: 'win32' });
    await turn();
    if (['success', 'verify-denied', 'budget-denied'].includes(mode)) fake.ready();
    await turn(); if (mode === 'success') fake.launched();
    const result = await pending; assert.equal(result.ok, mode === 'success', mode); result.release?.();
    assert.equal(fake.spawns.length, ['success', 'verify-denied', 'budget-denied'].includes(mode) ? 1 : 0);
    assert.equal(reservations, ['success', 'budget-denied'].includes(mode) ? 1 : 0);
    const again = await openAuthorizedTextResource(params, { spawnImpl: fake.spawnImpl, platform: 'win32' });
    assert.equal(again.ok, false); authorizer.revoke();
  }
});

test('B5b2b pin conflict is an explicit denial, never relaxed; arbitrary native reasons are not surfaced', async () => {
  for (const reasonCode of ['pin_failed', 'constructor', 'C:\\private\\document.txt']) {
    const fake = fakeHost(), pending = runWindowsResourceHost('open', payload(), {
      spawnImpl: fake.spawnImpl, platform: 'win32', current: () => true, beforeIssue: async () => true });
    fake.child.send({ ok: false, event: 'failed', operationId: fake.writes[0].operationId, reasonCode });
    const result = await pending;
    assert.equal(result.status, reasonCode === 'pin_failed' ? 'pins_unavailable' : 'helper_failed');
    assert.equal(fake.writes.length, 1); assert.doesNotMatch(JSON.stringify(result), /private|constructor/);
  }
});

test('B5b2b preparation timeout and expiry while waiting for main validation never send GO', async () => {
  const timed = fakeHost();
  const timeout = runWindowsResourceHost('open', payload(), { spawnImpl: timed.spawnImpl, platform: 'win32',
    current: () => true, beforeIssue: async () => true, timeoutMs: 5 });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal((await timeout).uncertain, false); assert.equal(timed.writes.length, 1);
  let clock = Date.now(), finish;
  const fake = fakeHost(), p = payload();
  const pending = runWindowsResourceHost('open', p, { spawnImpl: fake.spawnImpl, platform: 'win32', now: () => clock,
    current: () => true, beforeIssue: () => new Promise(resolve => { finish = resolve; }) });
  fake.ready(); await turn(); clock = p.authorizeUntilMs; finish(true);
  assert.equal((await pending).uncertain, false); assert.equal(fake.writes.length, 1);
});
