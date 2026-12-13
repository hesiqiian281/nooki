'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { normalizeTextPath, normalizeWebResource, inspectLocalTextResource,
  createComputerResourceAuthorizer, MAX_TEXT_BYTES } = require('./computer-resource-authorization');

function harness(options = {}) {
  let clock = 1000, inspections = 0, confirmations = 0;
  const controller = new AbortController();
  const state = { appRef: 'a'.repeat(48), generation: 1, snapshotToken: 'b'.repeat(48),
    policyRevision: 'c'.repeat(48), recipientRevision: 'd'.repeat(64), active: true };
  let resource = Object.freeze({ kind: 'file', path: 'C:\\fixture\\note.txt', identity: 'fixed',
    sha256: 'e'.repeat(64), bytes: 12 });
  const optionsUsed = { appRefs: [state.appRef, 'f'.repeat(48)], expiresAtMs: 100000,
    policyRevision: state.policyRevision, recipientRevision: state.recipientRevision,
    getContext: () => state, now: () => clock, signal: controller.signal,
    inspectFile: async () => { inspections++; return resource; },
    confirm: async detail => { confirmations++; assert.equal(detail.resource.path, resource.path); return true; }, ...options };
  const auth = createComputerResourceAuthorizer(optionsUsed);
  const fields = row => ({ resourceRef: row.resourceRef, requestId: '1'.repeat(48),
    appRef: state.appRef, generation: state.generation, snapshotToken: state.snapshotToken });
  return { auth, state, controller, fields, optionsUsed, tick: value => { clock = value; },
    changeFile: change => { resource = Object.freeze({ ...resource, ...change }); },
    counts: () => ({ inspections, confirmations }) };
}

test('B5b2a local file syntax denies commands, UNC/device/ADS, traversal, reserved names and non-text resources', () => {
  assert.equal(normalizeTextPath('D:\\资料\\说明.txt'), 'D:\\资料\\说明.txt');
  for (const raw of [null, ['C:\\note.txt'], 'note.txt', 'C:note.txt', 'C:\\', '\\\\server\\note.txt',
    '\\\\?\\C:\\note.txt', 'C:\\note.txt:stream', 'C:\\a\\..\\note.txt', 'C:\\a\\.\\note.txt',
    'C:/note.txt', 'C:\\a\\\\note.txt', 'C:\\NUL.txt', 'C:\\com¹\\note.txt', 'C:\\a.\\note.txt',
    'C:\\a \\note.txt', 'C:\\note.ps1', 'C:\\note.url', 'C:\\note.lnk', 'C:\\a\n.txt', 'C:\\"note.txt']) {
    assert.equal(normalizeTextPath(raw), null, String(raw));
  }
});

test('B5b2a exact HTTPS normalization never widens domain/path or resolves/fetches resources', () => {
  assert.equal(normalizeWebResource('https://www.microsoft.com'), 'https://www.microsoft.com/');
  assert.equal(normalizeWebResource('https://www.microsoft.com/zh-cn/'), 'https://www.microsoft.com/zh-cn/');
  for (const raw of ['http://www.microsoft.com/', 'file:///C:/x', 'javascript:alert(1)', 'https://localhost/',
    'https://127.0.0.1/', 'https://2130706433/', 'https://[::1]/', 'https://a.local/', 'https://a.internal/',
    'https://user:pass@www.microsoft.com/', 'https://www.microsoft.com:443/', 'https://www.microsoft.com:8443/',
    'https://www.microsoft.com/?token=secret', 'https://www.microsoft.com/#secret', 'https://*.microsoft.com/',
    'https://www.microsoft.com./', 'https://xn--abc.com/', 'https://例子.com/', 'https://www.microsoft.com/a/../b',
    'https://www.microsoft.com/%0a', 'https://www.microsoft.com/%5c', 'https://www.microsoft.com/%x',
    'https://www.microsoft.com/ a', ' https://www.microsoft.com/', 'https://WWW.microsoft.com/',
    'https://www.microsoft.com/account', 'https://www.microsoft.com/oauth/callback',
    'https://www.microsoft.com/delete/item', 'https://www.microsoft.com/%70ayment',
    'https://www.microsoft.com/%250a', 'https://www.microsoft.com/%ff']) {
    assert.equal(normalizeWebResource(raw), null, raw);
  }
});

test('B5b2a private native consent binds app, frame, generation, request and single-use resource', async () => {
  const h = harness(), row = await h.auth.prepareFile('native picker selection'), fields = h.fields(row);
  assert.match(row.resourceRef, /^[a-f0-9]{48}$/);
  assert.deepEqual(Object.keys(row).sort(), ['kind', 'resourceRef']);
  const grant = await h.auth.authorize(fields); assert.ok(grant);
  assert.equal(await h.auth.authorize(fields), null);
  const capability = await h.auth.take(grant, fields);
  assert.equal(capability.path, 'C:\\fixture\\note.txt');
  assert.equal(await h.auth.take(grant, fields), null);
  assert.equal(await h.auth.authorize(fields), null);
  assert.deepEqual(h.counts(), { inspections: 4, confirmations: 1 });
});

test('B5b2a altered payload/forged approval cannot consume or replay a native consent', async () => {
  for (const mode of ['appRef', 'snapshotToken', 'generation', 'requestId', 'resourceRef', 'extra', 'array', 'forged']) {
    const h = harness(), row = await h.auth.prepareFile('selected'), fields = h.fields(row);
    const grant = await h.auth.authorize(fields), changed = { ...fields };
    if (mode === 'generation') changed.generation++;
    else if (mode === 'extra') changed.approved = true;
    else if (mode === 'array') changed.resourceRef = [fields.resourceRef];
    else if (mode !== 'forged') changed[mode] = '9'.repeat(48);
    assert.equal(await h.auth.take(mode === 'forged' ? { ...grant } : grant, changed), null, mode);
    assert.equal(await h.auth.take(grant, fields), null, `${mode}: burned`);
  }
});

test('B5b2a pending native dialog observes live cancellation, pause, policy/model and frame changes', async () => {
  for (const mode of ['cancel', 'revoke', 'pause', 'app', 'generation', 'frame', 'policy', 'recipient', 'expiry', 'file', 'deny', 'truthy']) {
    let h;
    h = harness({ confirm: async () => {
      if (mode === 'cancel') h.controller.abort();
      if (mode === 'revoke') h.auth.revoke();
      if (mode === 'pause') h.state.active = false;
      if (mode === 'app') h.state.appRef = 'f'.repeat(48);
      if (mode === 'generation') h.state.generation++;
      if (mode === 'frame') h.state.snapshotToken = '9'.repeat(48);
      if (mode === 'policy') h.state.policyRevision = '9'.repeat(48);
      if (mode === 'recipient') h.state.recipientRevision = '9'.repeat(64);
      if (mode === 'expiry') h.tick(61000);
      if (mode === 'file') h.changeFile({ sha256: '9'.repeat(64) });
      return mode === 'deny' ? false : mode === 'truthy' ? { approved: true } : true;
    } });
    const row = await h.auth.prepareFile('selected'), fields = h.fields(row);
    assert.equal(await h.auth.authorize(fields), null, mode);
    assert.equal(await h.auth.authorize(fields), null, `${mode}: discarded`);
  }
});

test('B5b2a file replacement/content changes after confirmation deny capability handoff', async () => {
  for (const key of ['path', 'identity', 'sha256', 'bytes']) {
    const h = harness(), row = await h.auth.prepareFile('selected'), fields = h.fields(row);
    const grant = await h.auth.authorize(fields);
    h.changeFile({ [key]: key === 'bytes' ? 13 : 'changed' });
    assert.equal(await h.auth.take(grant, fields), null, key);
    assert.equal(await h.auth.take(grant, fields), null);
  }
});

test('B5b2a URL consent is for exact URL only; no network or clipboard dependency', async () => {
  let shown;
  const h = harness({ confirm: async detail => { shown = detail.resource; return true; } });
  const row = await h.auth.prepareUrl('https://www.microsoft.com/zh-cn/');
  const fields = h.fields(row), grant = await h.auth.authorize(fields);
  assert.deepEqual(await h.auth.take(grant, fields), { kind: 'url', url: 'https://www.microsoft.com/zh-cn/' });
  assert.equal(shown.url, 'https://www.microsoft.com/zh-cn/');
  assert.equal(h.counts().inspections, 0);
});

test('B5b2a bounded candidate cache, task deadline and revoked registry never become durable permission', async () => {
  const h = harness();
  for (let i = 0; i < 8; i++) assert.ok(await h.auth.prepareFile('selected'));
  assert.equal(await h.auth.prepareFile('selected'), null);
  h.tick(61000); assert.ok(await h.auth.prepareFile('new selection'));
  h.tick(100000); assert.equal(await h.auth.prepareFile('new selection'), null);
  const other = harness(); other.auth.revoke(); assert.equal(await other.auth.prepareFile('selected'), null);
  for (const options of [{ appRefs: [] }, { appRefs: ['a'.repeat(48), 'a'.repeat(48)] },
    { policyRevision: ['c'.repeat(48)] }, { confirm: null }, { getContext: null }, { expiresAtMs: 0 }, { expiresAtMs: 700001 }]) {
    assert.equal(createComputerResourceAuthorizer({ ...h.optionsUsed, ...options }), null);
  }
});

test('B5b2a concurrent consent and capability consumption are serialized across awaits', async () => {
  let finish;
  const h = harness({ confirm: () => new Promise(resolve => { finish = resolve; }) });
  const row = await h.auth.prepareFile('selected'), fields = h.fields(row);
  const first = h.auth.authorize(fields);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await h.auth.authorize(fields), null);
  assert.equal(await h.auth.prepareFile('selected'), null);
  finish(true); const grant = await first;
  const taking = h.auth.take(grant, fields);
  assert.equal(await h.auth.take(grant, fields), null);
  assert.ok(await taking);
});

test('B5b2a context mutation during file preparation discards candidate instead of adopting new task state', async () => {
  let h;
  h = harness({ inspectFile: async () => { h.state.generation++; return { kind: 'file', path: 'C:\\note.txt' }; } });
  assert.equal(await h.auth.prepareFile('selected'), null);
});

test('B5b2a readonly Windows file probe hashes bounded UTF-8, rejects binary/oversize/replacement and closes handles',
  { skip: process.platform !== 'win32' }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-resource-policy-'));
    assert.equal(path.dirname(directory), os.tmpdir());
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const file = path.join(directory, '说明.txt');
    await fs.writeFile(file, '测试 UTF-8\n');
    const first = await inspectLocalTextResource(file); assert.ok(first); assert.equal(first.bytes, Buffer.byteLength('测试 UTF-8\n'));
    assert.equal(first.sha256, (await inspectLocalTextResource(file)).sha256);
    assert.equal(Object.hasOwn(first, 'text'), false);
    await fs.writeFile(file, Buffer.from([0xff, 0xfe, 0x00])); assert.equal(await inspectLocalTextResource(file), null);
    await fs.writeFile(file, 'zero\0byte'); assert.equal(await inspectLocalTextResource(file), null);
    await fs.writeFile(file, Buffer.alloc(MAX_TEXT_BYTES + 1, 0x61)); assert.equal(await inspectLocalTextResource(file), null);
    await fs.writeFile(file, Buffer.alloc(MAX_TEXT_BYTES, 0x61));
    assert.equal((await inspectLocalTextResource(file)).bytes, MAX_TEXT_BYTES);
    await fs.writeFile(file, 'safe');
    const controller = new AbortController(); controller.abort();
    assert.equal(await inspectLocalTextResource(file, { signal: controller.signal }), null);
    let closed = 0;
    const io = { ...fs, open: async (...args) => {
      const handle = await fs.open(...args);
      return { stat: () => handle.stat({ bigint: true }), read: async (...readArgs) => {
        const result = await handle.read(...readArgs); await fs.writeFile(file, 'replacement'); return result;
      }, close: async () => { closed++; await handle.close(); } };
    } };
    assert.equal(await inspectLocalTextResource(file, { io }), null); assert.equal(closed, 1);
    const nested = path.join(directory, 'real'), junction = path.join(directory, 'alias');
    await fs.mkdir(nested); await fs.writeFile(path.join(nested, 'note.txt'), 'safe');
    await fs.symlink(nested, junction, 'junction');
    assert.equal(await inspectLocalTextResource(path.join(junction, 'note.txt')), null);
    // A successful read-only inspection is not a native open/launch or race-free execution grant.
  });
