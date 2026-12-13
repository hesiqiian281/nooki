'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const crypto = require('node:crypto'), fs = require('node:fs');
const { EventEmitter, getEventListeners } = require('node:events');
const { writeWindowsOwnedText } = require('./windows-owned-text-write');
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const ref = c => c.repeat(48);
function fixture() {
  let clock = 1000, active = true;
  const controller = new AbortController(), child = new EventEmitter(), writes = [], calls = [], timers = new Map();
  child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
  child.stdin = new EventEmitter(); child.stdin.write = data => writes.push(JSON.parse(data)); child.stdin.end = child.stdin.write;
  child.kill = () => { child.killed = true; };
  const text = '纯文本 <b> & 😀\r\n';
  const draft = { kind: 'app-owned-text', taskRef: ref('a'), appRef: ref('b'), draftRef: ref('c'), version: 1, modified: true,
    text, textSha256: hash(text), utf8Bytes: Buffer.byteLength(text), utf16Length: text.length };
  const h = { controller, child, writes, calls, timers, draft, commits: 0,
    request: { filePath: 'D:\\fixture\\new.txt', parentIdentity: hash('parents'), draft, expiresAtMs: 9000,
      signal: controller.signal, current: () => active, authorizeCommit: () => { h.commits++; return true; } },
    options: { platform: 'win32', now: () => clock, spawnImpl: (...args) => { calls.push(args); return child; },
      setTimer: (fn, ms) => { timers.set(1, { fn, at: clock + ms }); return 1; }, clearTimer: id => timers.delete(id) },
    tick: v => { clock = v; for (const t of timers.values()) if (t.at <= v) t.fn(); },
    deactivate: () => { active = false; } };
  h.row = patch => ({ operationId: writes[0].operationId, status: 'ready', ...patch });
  h.emit = patch => child.stdout.emit('data', JSON.stringify(h.row(patch)) + '\n');
  h.done = () => { h.emit({ status: 'saved', textSha256: draft.textSha256 }); child.emit('close', 0); };
  h.flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  return h;
}
test('A4a adapter uses fixed hidden helper/stdin and one main commit; returns metadata only', async () => {
  const h = fixture(), p = writeWindowsOwnedText(h.request, h.options);
  assert.equal(h.calls.length, 1); const [exe, argv, opts] = h.calls[0];
  assert.equal(exe, 'powershell.exe'); assert.equal(opts.shell, false); assert.equal(opts.windowsHide, true);
  assert.ok(argv.at(-1).endsWith('windows-owned-text-write.ps1')); assert.ok(!argv.includes(h.request.filePath));
  assert.deepEqual(Object.keys(h.writes[0]).sort(), ['operationId', 'filePath', 'parentIdentity', 'textSha256', 'textBase64', 'expiresAtMs'].sort());
  assert.equal(Buffer.from(h.writes[0].textBase64, 'base64').toString('utf8'), h.draft.text);
  h.emit(); await h.flush(); assert.equal(h.commits, 1); assert.equal(h.writes.length, 2);
  assert.deepEqual(h.writes[1], { operationId: h.writes[0].operationId, commit: true }); h.done();
  assert.deepEqual(await p, { status: 'saved', saved: true, textSha256: h.draft.textSha256, utf8Bytes: h.draft.utf8Bytes });
  assert.equal(h.timers.size, 0); assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
  assert.equal(h.child.stdout.listenerCount('data'), 0);
});
test('A4a invalid draft/path/deadline/missing current or consent has zero native invocation', async () => {
  for (const patch of [{ filePath: 'D:\\x.txt:secret' }, { filePath: '\\\\host\\x.txt' }, { filePath: 'D:\\x.exe' },
    { parentIdentity: 'bad' }, { expiresAtMs: 9001 }, { expiresAtMs: 1000 }, { signal: null }, { current: () => false },
    { current: null }, { authorizeCommit: null }, { draft: {} }, { approved: true }]) {
    const h = fixture(); assert.equal((await writeWindowsOwnedText({ ...h.request, ...patch }, h.options)).status, 'rejected');
    assert.equal(h.calls.length, 0);
  }
  const h = fixture(); assert.equal((await writeWindowsOwnedText(h.request, { ...h.options, platform: 'linux' })).status, 'rejected');
});
test('A4a ready is not authority: false/truthy/throwing commit fails closed and never sends commit', async () => {
  for (const value of [false, 1, 'true', {}, 'throw']) {
    const h = fixture(); h.request.authorizeCommit = () => { if (value === 'throw') throw Error('private'); return value; };
    const p = writeWindowsOwnedText(h.request, h.options); h.emit(); await h.flush();
    assert.equal((await p).status, 'uncertain'); assert.equal(h.writes.length, 1); assert.equal(h.child.killed, true);
  }
});
test('A4a cancelling while commit dependency ignores abort discards late authority, cleans listeners', async () => {
  const h = fixture(); let resolve; h.request.authorizeCommit = () => new Promise(r => { resolve = r; });
  const p = writeWindowsOwnedText(h.request, h.options); h.emit(); await h.flush(); h.controller.abort();
  assert.equal((await p).status, 'uncertain'); resolve(true); await h.flush(); assert.equal(h.writes.length, 1);
  h.child.emit('error', Error('late')); h.child.stdin.emit('error', Error('late')); h.child.stdout.emit('error', Error('late'));
  assert.equal(h.timers.size, 0); assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
});
test('A4a duplicate/forged/oversized/unterminated/early-saved/unknown native output cannot claim saved', async () => {
  for (const mode of ['twice', 'forged', 'extra', 'large', 'partial', 'early', 'unknown', 'exit', 'suffix']) {
    const h = fixture(), p = writeWindowsOwnedText(h.request, h.options);
    if (mode === 'twice') { h.emit(); h.emit(); }
    if (mode === 'forged') h.emit({ operationId: ref('f') });
    if (mode === 'extra') h.emit({ privatePath: 'secret' });
    if (mode === 'large') h.child.stdout.emit('data', 'x'.repeat(2049));
    if (mode === 'partial') h.child.stdout.emit('data', JSON.stringify(h.row()));
    if (mode === 'early') h.emit({ status: 'saved', textSha256: h.draft.textSha256 });
    if (mode === 'unknown') h.emit({ status: 'uncertain' });
    if (['exit', 'suffix'].includes(mode)) { h.emit(); await h.flush(); h.emit({ status: 'saved', textSha256: h.draft.textSha256 }); }
    if (mode === 'suffix') h.child.stdout.emit('data', 'incomplete');
    h.child.emit('close', mode === 'exit' ? 1 : 0);
    assert.equal((await p).status, 'uncertain', mode);
  }
});
test('A4a segmented ready and saved frames work; final scope/deadline changes always stop', async () => {
  for (const mode of ['normal', 'deadline', 'scope', 'badHash']) {
    const h = fixture(), p = writeWindowsOwnedText(h.request, h.options), line = JSON.stringify(h.row()) + '\n';
    h.child.stdout.emit('data', line.slice(0, 40)); h.child.stdout.emit('data', line.slice(40)); await h.flush();
    if (mode === 'deadline') h.tick(9000); if (mode === 'scope') h.deactivate();
    h.emit({ status: 'saved', textSha256: mode === 'badHash' ? hash('other') : h.draft.textSha256 }); h.child.emit('close', 0);
    assert.equal((await p).saved, mode === 'normal', mode);
  }
});
test('A4a pipe/spawn errors terminate only owned child and never retry', async () => {
  for (const mode of ['spawn', 'write', 'stdin', 'stdout', 'child', 'timer']) {
    const h = fixture();
    if (mode === 'spawn') h.options.spawnImpl = (...args) => { h.calls.push(args); throw Error('private'); };
    if (mode === 'write') h.child.stdin.write = () => { throw Error('private'); };
    const p = writeWindowsOwnedText(h.request, h.options);
    if (['stdin', 'stdout'].includes(mode)) h.child[mode].emit('error', Error('private'));
    if (mode === 'child') h.child.emit('error', Error('private')); if (mode === 'timer') h.tick(9000);
    assert.equal((await p).status, 'uncertain'); assert.equal(h.calls.length, 1); assert.equal(h.timers.size, 0);
  }
});
test('A4a native source pins ancestors and uses exclusive stage + no-replace rename + same-handle readback', () => {
  const c = fs.readFileSync(require.resolve('./windows-owned-text-write.cs'), 'utf8');
  assert.match(c, /0xC0010000u,1u,System.IntPtr.Zero,1u,0x00200000u/);
  assert.match(c, /WriteInt32\(buffer,0,0\)/); assert.match(c, /SetFileInformationByHandle\(file,3/);
  assert.match(c, /if\(!published\) RemoveOwnedStage\(handle\)/);
  assert.doesNotMatch(c, /File\.Delete|Directory\.Delete|MoveFile|ShellExecute|SendInput|CREATE_ALWAYS/);
  assert.ok(c.indexOf('PublishName(handle,file)') < c.lastIndexOf('ReadBack(stream,body)'));
  for (const file of ['preload.js', '../ui/computer-owned-draft-ui.js'])
    assert.doesNotMatch(fs.readFileSync(require.resolve('./' + file), 'utf8'), /writeWindowsOwnedText|createComputerOwnedDraftPublisher/);
  assert.match(fs.readFileSync(require.resolve('./main'), 'utf8'), /scriptPath: helperPath\('windows-owned-text-write.ps1'\)/);
});

test('A4b child close lifetime hook is not released by uncertain cancellation and releases exactly once on actual close', async () => {
  const h = fixture(); let started = 0, closed = 0; h.options.onStarted = () => started++; h.options.onSettled = () => closed++;
  const p = writeWindowsOwnedText(h.request, h.options); assert.equal(started, 1); h.controller.abort();
  assert.equal((await p).status, 'uncertain'); assert.equal(closed, 0); h.child.emit('close', 1); h.child.emit('close', 1);
  assert.equal(closed, 1);
});
test('A4b native lifetime hook releases once on failed spawn; valid success waits for actual child close', async () => {
  const h = fixture(); let release = 0; h.options.onSettled = () => release++;
  h.options.spawnImpl = () => { throw Error('private'); };
  assert.equal((await writeWindowsOwnedText(h.request, h.options)).status, 'uncertain'); assert.equal(release, 1);
  const next = fixture(); let close = 0; next.options.onSettled = () => close++;
  const p = writeWindowsOwnedText(next.request, next.options); next.emit(); await next.flush();
  next.emit({ status: 'saved', textSha256: next.draft.textSha256 }); assert.equal(close, 0); next.child.emit('close', 0);
  assert.equal((await p).saved, true); assert.equal(close, 1);
});
