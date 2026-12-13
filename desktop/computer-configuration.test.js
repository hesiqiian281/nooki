'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createComputerTaskEntry } = require('./computer-task-entry');
const authorization = require('./computer-authorization-policy');
const identity = { imagePath: 'C:\\Fixture\\editor.exe', imageSha256: 'a'.repeat(64), processId: 23, processStarted: '133000000000000000' };
const recipient = { configured: true, recipient: 'https://fixture.invalid', model: 'fixture', revision: 'b'.repeat(64) };
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; }
function fixture() {
  let time = 1000, unavailable = false, busy = false, policy = { version: 1, revision: 'c'.repeat(48), apps: [], recipientRevision: recipient.revision };
  const calls = [], timers = [], cleared = [];
  const deps = { now: () => time, unavailable: () => unavailable, busy: () => busy, enabled: () => false,
    readPolicy: () => policy, record: authorization.appRecord, publish() {},
    preparationClock: { setTimer: (callback, ms) => { const timer = { callback, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer: timer => cleared.push(timer) },
    listWindows: async signal => { calls.push({ stage: 'list', signal }); return [{ id: 'window:23:0', name: 'fixture' }]; },
    identity: async (_id, signal) => { calls.push({ stage: 'identity', signal }); return identity; },
    chooseFile: async signal => { calls.push({ stage: 'picker', signal }); return identity.imagePath; },
    inspectFile: async (_file, signal) => { calls.push({ stage: 'inspect', signal }); return { ok: true, identity }; },
    modelStatus: async signal => { calls.push({ stage: 'status', signal }); return recipient; },
    confirm: async (_record, _recipient, _launch, scope) => { calls.push({ stage: 'confirm', scope }); return true; },
    approve: (...args) => calls.push({ stage: 'approve', args }),
    revoke: () => { calls.push({ stage: 'revoke' }); policy = authorization.emptyPolicy(); },
    onSettled: () => calls.push({ stage: 'settled' }) };
  const entry = createComputerTaskEntry(deps);
  return { deps, entry, calls, timers, cleared, tick: value => { time = value; }, lock: () => { unavailable = true; },
    busy: value => { busy = value; }, changePolicy: () => { policy = { ...policy, revision: 'd'.repeat(48) }; } };
}
const saved = h => h.calls.filter(row => row.stage === 'approve');
const installedRow = extra => ({ name: '测试编辑器', imagePath: 'C:\\Fixture\\second.exe', source: 'start-menu', ...extra });
async function installedCandidate(h) {
  h.deps.listInstalledApps = async () => [installedRow()];
  const result = await h.entry.discover();
  return result.candidates.find(row => row.kind === 'installed');
}

test('C2a discovery includes installed exe without inspection, launch, consent, path exposure or duplicate running app', async () => {
  const h = fixture(); h.deps.listInstalledApps = async () => [installedRow(), installedRow({ imagePath: identity.imagePath })];
  const result = await h.entry.discover(); assert.equal(result.ok, true); assert.equal(result.candidates.length, 2);
  assert.equal(result.candidates[1].kind, 'installed'); assert.doesNotMatch(JSON.stringify(result), /C:\\\\Fixture|imagePath|imageSha256/);
  assert.equal(h.calls.some(row => ['inspect', 'confirm', 'approve'].includes(row.stage)), false);
});
test('C2a unavailable or invalid installed enumeration is explicitly partial, never a silent unique installed result', async () => {
  for (const rows of [null, [installedRow({ source: 'command' })]]) {
    const h = fixture(); h.deps.listInstalledApps = async () => rows;
    const result = await h.entry.discover(); assert.equal(result.installedUnavailable, true);
    assert.equal(result.candidates.length, 1); assert.match(result.message, /未完成/);
  }
});
test('C2a installed approval requires explicit launch opt-in and real PE/file identity on both sides of native consent', async () => {
  const h = fixture(); const candidate = await installedCandidate(h);
  const fileIdentity = { imagePath: installedRow().imagePath, imageSha256: 'e'.repeat(64) };
  h.deps.inspectFile = async file => { assert.equal(file, fileIdentity.imagePath); h.calls.push({ stage: 'inspect' }); return { ok: true, identity: fileIdentity }; };
  assert.equal((await h.entry.configure(candidate.ref, { allowLaunch: true })).ok, true);
  assert.equal(h.calls.filter(row => row.stage === 'inspect').length, 2);
  assert.equal(saved(h).length, 1); assert.equal(saved(h)[0].args[0].alias, '测试编辑器');
  assert.equal(saved(h)[0].args[2].imageSha256, fileIdentity.imageSha256);
  assert.equal((await h.entry.configure(candidate.ref, { allowLaunch: true })).code, 'expired_choice');
  const no = fixture(), ref = await installedCandidate(no);
  assert.equal((await no.entry.configure(ref.ref)).code, 'launch_not_allowed'); assert.equal(saved(no).length, 0);
});
test('C2a native reject, file replacement, different actual path and model replacement prevent installed grants', async () => {
  for (const mode of ['reject', 'replace', 'path', 'model', 'not-gui']) {
    const h = fixture(), candidate = await installedCandidate(h); let inspections = 0, statuses = 0;
    h.deps.inspectFile = async () => ({ ok: mode !== 'not-gui', identity: { imagePath: mode === 'path' ? identity.imagePath : installedRow().imagePath,
      imageSha256: ++inspections === 2 && mode === 'replace' ? 'd'.repeat(64) : 'e'.repeat(64) } });
    h.deps.modelStatus = async () => ({ ...recipient, revision: ++statuses === 2 && mode === 'model' ? 'f'.repeat(64) : recipient.revision });
    h.deps.confirm = async () => mode !== 'reject';
    assert.equal((await h.entry.configure(candidate.ref, { allowLaunch: true })).ok, false, mode); assert.equal(saved(h).length, 0);
  }
});
test('C2a renewing installed launch permission preserves an existing user alias for the same verified file', async () => {
  const h = fixture(), fileIdentity = { imagePath: installedRow().imagePath, imageSha256: 'e'.repeat(64), alias: '我的编辑器' };
  h.deps.readPolicy = () => ({ revision: 'c'.repeat(48), apps: [authorization.appRecord(fileIdentity)] });
  const candidate = await installedCandidate(h);
  h.deps.inspectFile = async () => ({ ok: true, identity: fileIdentity });
  assert.equal((await h.entry.configure(candidate.ref, { allowLaunch: true })).ok, true);
  assert.equal(saved(h)[0].args[0].alias, '我的编辑器');
});
test('C2a cancelled/expired/locked installed confirmation cannot save late permission or refresh the discovery deadline', async () => {
  for (const mode of ['cancel', 'expire', 'lock', 'policy']) {
    const h = fixture(), candidate = await installedCandidate(h), late = deferred();
    h.deps.inspectFile = async () => ({ ok: true, identity: { imagePath: installedRow().imagePath, imageSha256: 'e'.repeat(64) } });
    h.deps.confirm = () => late.promise;
    const pending = h.entry.configure(candidate.ref, { allowLaunch: true }); await turn();
    if (mode === 'cancel') h.entry.cancel();
    if (mode === 'expire') h.tick(46000);
    if (mode === 'lock') h.lock();
    if (mode === 'policy') h.changePolicy();
    h.timers.at(-1).callback(); assert.equal((await pending).ok, false); late.resolve(true); await turn();
    assert.equal(saved(h).length, 0); assert.equal(h.entry.isBusy(), false);
  }
});
test('C2a pending installed enumeration rejects concurrent configuration and discards cancelled late catalog', async () => {
  const h = fixture(), late = deferred(); h.deps.listInstalledApps = () => late.promise;
  const pending = h.entry.discover(); await turn(); assert.equal(h.entry.isBusy(), true);
  assert.equal((await h.entry.registerFile()).code, 'busy'); h.entry.cancel(); assert.equal((await pending).code, 'cancelled');
  late.resolve([installedRow()]); await turn(); assert.equal(saved(h).length, 0);
});
async function configure(h, options = {}) { const ref = (await h.entry.discover()).candidates[0].ref; return h.entry.configure(ref, options); }
test('B6b healthy registration/configuration requires exact consent, unchanged identity and one synchronous save', async () => {
  for (const mode of ['window', 'launch', 'file']) {
    const h = fixture(); const result = mode === 'file' ? await h.entry.registerFile({ alias: '编辑器' }) : await configure(h, { allowLaunch: mode === 'launch' });
    assert.equal(result.ok, true); assert.equal(saved(h).length, 1);
    assert.equal(Boolean(saved(h)[0].args[2]), mode !== 'window');
    const consent = h.calls.find(row => row.stage === 'confirm').scope;
    assert.equal(consent.expiresAtMs, mode === 'file' ? 121000 : 46000);
    assert.equal(consent.signal.aborted, true); // Finished scope is retired too.
    assert.equal(h.entry.isBusy(), false); assert.deepEqual(h.cleared, h.timers);
  }
});
test('B6b hung discovery list/identity returns on cancellation and late candidates cannot replace a newer scan', async () => {
  for (const stage of ['listWindows', 'identity']) {
    const h = fixture(), late = deferred(), original = h.deps[stage]; let signal;
    h.deps[stage] = (...args) => { signal = args.at(-1); return late.promise; };
    const pending = h.entry.discover(); await turn(); assert.equal(h.entry.isBusy(), true);
    h.entry.cancel(); assert.equal((await pending).code, 'cancelled'); assert.equal(signal.aborted, true);
    h.deps[stage] = original; const fresh = (await h.entry.discover()).candidates[0].ref;
    late.resolve(stage === 'identity' ? identity : [{ id: 'window:999:0' }]); await turn();
    assert.equal((await h.entry.configure(fresh)).ok, true); assert.equal(saved(h).length, 1);
  }
});
test('B6b discovery has one 45-second deadline, rejects partial scans and does not refresh expiry per window', async () => {
  const h = fixture(); h.deps.listWindows = async () => [{ id: 'window:23:0' }, { id: 'window:24:0' }]; let calls = 0;
  h.deps.identity = async () => { h.tick(++calls === 1 ? 11000 : 46000); return identity; };
  assert.equal((await h.entry.discover()).code, 'configuration_expired');
  assert.deepEqual(h.timers.map(row => row.ms), [45000, 45000, 35000]);
  assert.equal(h.entry.isBusy(), false); assert.equal(saved(h).length, 0);
  h.deps.identity = async () => identity; assert.equal((await h.entry.discover()).candidates.length, 2);
});
test('B6b discovery rejects malformed or truncated window lists before reading identity', async () => {
  for (const windows of [null, {}, Array.from({ length: 21 }, () => ({ id: 'window:23:0' }))]) {
    const h = fixture(); h.deps.listWindows = async () => windows;
    assert.equal((await h.entry.discover()).code, 'too_many_windows');
    assert.equal(h.calls.some(row => row.stage === 'identity'), false); assert.equal(h.entry.isBusy(), false);
  }
});
test('B6b candidate confirmation inherits the discovery deadline, expires during native approval, and is one-shot', async () => {
  const h = fixture(), late = deferred(); const ref = (await h.entry.discover()).candidates[0].ref;
  h.tick(41000); let scope; h.deps.confirm = (_record, _recipient, _launch, value) => { scope = value; return late.promise; };
  const pending = h.entry.configure(ref); await turn();
  assert.equal(scope.expiresAtMs, 46000); assert.equal(h.timers.at(-1).ms, 5000);
  h.tick(46000); h.timers.at(-1).callback(); assert.equal((await pending).code, 'configuration_expired');
  late.resolve(true); await turn(); assert.equal(saved(h).length, 0); assert.equal(scope.signal.aborted, true);
  assert.equal((await h.entry.configure(ref)).code, 'expired_choice');
});
test('B6b registration hung picker/inspection/status/confirm and post-confirm checks release logical slot on cancel', async () => {
  for (const [stage, number] of [['chooseFile', 1], ['inspectFile', 1], ['modelStatus', 1], ['confirm', 1], ['inspectFile', 2], ['modelStatus', 2]]) {
    const h = fixture(), late = deferred(), original = h.deps[stage]; let count = 0, signal;
    h.deps[stage] = (...args) => {
      if (++count !== number) return original(...args);
      signal = stage === 'confirm' ? args[3].signal : args.at(-1); return late.promise;
    };
    const pending = h.entry.registerFile(); await turn(); assert.ok(signal, stage);
    h.entry.cancel(); assert.equal((await pending).code, 'cancelled'); assert.equal(signal.aborted, true);
    assert.equal(h.entry.isBusy(), false); assert.equal(saved(h).length, 0);
    late.resolve(stage === 'chooseFile' ? identity.imagePath : stage === 'modelStatus' ? recipient : stage === 'confirm' ? true : { ok: true, identity });
    await turn(); assert.equal(saved(h).length, 0); assert.deepEqual(h.cleared, h.timers);
  }
});
test('B6b configuration hung identity/status/file checks/consent and post-confirm checks save no authority after cancel', async () => {
  for (const [stage, number] of [['identity', 1], ['modelStatus', 1], ['inspectFile', 1], ['confirm', 1], ['identity', 2], ['inspectFile', 2], ['modelStatus', 2]]) {
    const h = fixture(); const ref = (await h.entry.discover()).candidates[0].ref;
    const late = deferred(), original = h.deps[stage]; let count = 0, signal;
    h.deps[stage] = (...args) => {
      if (++count !== number) return original(...args);
      signal = stage === 'confirm' ? args[3].signal : args.at(-1); return late.promise;
    };
    const pending = h.entry.configure(ref, { allowLaunch: true }); await turn(); assert.ok(signal, stage);
    h.entry.cancel(); assert.equal((await pending).code, 'cancelled'); assert.equal(signal.aborted, true);
    late.resolve(stage === 'identity' ? identity : stage === 'modelStatus' ? recipient : stage === 'confirm' ? true : { ok: true, identity });
    await turn(); assert.equal(saved(h).length, 0); assert.equal(h.entry.isBusy(), false);
  }
});
test('B6b registration original 120-second deadline includes picker time and aborts post-consent revalidation', async () => {
  const h = fixture(); h.deps.chooseFile = async () => { h.tick(61000); return identity.imagePath; };
  const late = deferred(); let count = 0, signal;
  h.deps.modelStatus = value => { signal = value; return ++count === 1 ? recipient : late.promise; };
  const pending = h.entry.registerFile(); await turn(); assert.equal(h.timers.at(-1).ms, 60000);
  h.tick(121000); h.timers.at(-1).callback(); assert.equal((await pending).code, 'configuration_expired');
  assert.equal(signal.aborted, true); late.resolve(recipient); await turn(); assert.equal(saved(h).length, 0);
});
test('B6b truthy consent is never approval and failed post-confirm inspection cannot grant launch permission', async () => {
  for (const mode of ['file', 'launch']) for (const consent of [1, 'yes', {}, false]) {
    const h = fixture(); h.deps.confirm = async () => consent;
    const result = mode === 'file' ? await h.entry.registerFile() : await configure(h, { allowLaunch: true });
    assert.equal(result.code, 'cancelled'); assert.equal(saved(h).length, 0);
  }
  for (const mode of ['file', 'launch']) {
    const h = fixture(); let count = 0; h.deps.inspectFile = async () => ({ ok: ++count === 1, identity });
    const result = mode === 'file' ? await h.entry.registerFile() : await configure(h, { allowLaunch: true });
    assert.equal(result.code, 'scope_changed'); assert.equal(saved(h).length, 0);
  }
});
test('B6b provider, process instance and application image changes after confirmation save no permission', async () => {
  for (const mode of ['file', 'launch', 'window']) for (const change of ['provider', 'image', ...(mode === 'file' ? [] : ['process'])]) {
    const h = fixture(); h.deps.confirm = async () => {
      if (change === 'provider') h.deps.modelStatus = async () => ({ ...recipient, revision: 'd'.repeat(64) });
      if (change === 'image') h.deps.inspectFile = async () => ({ ok: true, identity: { ...identity, imageSha256: 'e'.repeat(64) } });
      if (change === 'process' || (change === 'image' && mode === 'window')) h.deps.identity = async () => ({ ...identity, processStarted: '134000000000000000' });
      return true;
    };
    const result = mode === 'file' ? await h.entry.registerFile() : await configure(h, { allowLaunch: mode === 'launch' });
    assert.equal(result.ok, false, `${mode}:${change}`); assert.equal(saved(h).length, 0);
  }
});
test('B6b lock/revoke/policy change or deadline at last recipient reply prevents synchronous save', async () => {
  for (const change of ['lock', 'revoke', 'policy', 'expired']) {
    const h = fixture(); let count = 0;
    h.deps.modelStatus = async () => {
      if (++count === 2) {
        if (change === 'lock') h.lock(); if (change === 'revoke') h.entry.revoke();
        if (change === 'policy') h.changePolicy(); if (change === 'expired') h.tick(121000);
      }
      return recipient;
    };
    assert.equal((await h.entry.registerFile()).ok, false); assert.equal(saved(h).length, 0);
    assert.equal(h.entry.isBusy(), false);
  }
});
test('B6b policy changes invalidate discovered candidates before confirmation; no partial permission renewal', async () => {
  const h = fixture(), ref = (await h.entry.discover()).candidates[0].ref;
  h.changePolicy(); assert.equal((await h.entry.configure(ref)).code, 'expired_choice');
  assert.equal(h.calls.some(row => row.stage === 'confirm'), false); assert.equal(saved(h).length, 0);
});
test('B6b late configuration rejection is observed and cannot stop or authorize a newer configuration', async () => {
  const h = fixture(), old = deferred(), fresh = deferred(); h.deps.chooseFile = () => old.promise;
  const prior = h.entry.registerFile(); await turn(); h.entry.cancel(); await prior;
  h.deps.chooseFile = async () => identity.imagePath; h.deps.confirm = () => fresh.promise;
  const next = h.entry.registerFile(); await turn(); old.reject(Error('late native failure')); await turn();
  assert.equal(h.entry.isBusy(), true); assert.equal(saved(h).length, 0);
  fresh.resolve(true); assert.equal((await next).ok, true); assert.equal(saved(h).length, 1);
});
test('B6b native busy gate blocks new discovery/configuration/task even after logical cancellation', async () => {
  const h = fixture(), late = deferred(); h.deps.chooseFile = () => { h.busy(true); return late.promise; };
  const pending = h.entry.registerFile(); await turn(); h.entry.cancel(); await pending;
  assert.equal((await h.entry.registerFile()).code, 'busy'); assert.equal((await h.entry.discover()).code, 'busy');
  assert.equal((await h.entry.start({ protocolVersion: 2, mode: 'operate', task: 'fixture' })).code, 'busy');
  late.resolve(identity.imagePath); h.busy(false); await turn(); assert.equal(saved(h).length, 0);
});
test('B6b ordinary dependency failure preserves its cause, retires config and permits a fresh explicit registration', async () => {
  const h = fixture(), failure = Error('fixture inspection failed'); h.deps.inspectFile = async () => { throw failure; };
  await assert.rejects(h.entry.registerFile(), error => error === failure); assert.equal(h.entry.isBusy(), false);
  h.deps.inspectFile = async () => ({ ok: true, identity }); assert.equal((await h.entry.registerFile()).ok, true);
});
test('B6b cancelled or expired late approval cannot change a real isolated authorization file', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-config-b6b-'));
  t.after(() => { assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('whale-config-b6b-')); fs.rmSync(root, { recursive: true, force: true }); });
  const file = path.join(root, 'policy.json'); authorization.approveApplication(file, identity, recipient);
  const original = fs.readFileSync(file);
  for (const mode of ['cancel', 'expired']) {
    const h = fixture(), late = deferred(); h.deps.confirm = () => late.promise;
    h.deps.approve = (...args) => authorization.approveApplication(file, ...args);
    const pending = h.entry.registerFile(); await turn();
    if (mode === 'cancel') h.entry.cancel(); else { h.tick(121000); h.timers.at(-1).callback(); }
    assert.equal((await pending).ok, false); late.resolve(true); await turn();
    assert.deepEqual(fs.readFileSync(file), original); assert.deepEqual(fs.readdirSync(root), ['policy.json']);
  }
});
