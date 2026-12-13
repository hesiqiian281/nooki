'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { normalizeLeaseSnapshot, createWindowLeaseReader } = require('./windows-window-lease');
const { createComputerWindowLease, frameKey } = require('./computer-window-lease');
const { sameRect } = require('./computer-window-target');
const { normalizeOverlayState } = require('./windows-overlay-watch');
const identity = { processId: 13, processStarted: '123456789012345', imagePath: 'C:\\Fixture.exe', imageSha256: 'a'.repeat(64) };
function row(handle = '11') { return { handle, processId: 13, title: 'Fixture', className: 'FixtureClass', runtimeId: [42, Number(handle)],
  foreground: true, visible: true, enabled: true, dpi: 144, windowRect: { x: -500, y: 100, width: 400, height: 400 },
  clientRect: { x: -490, y: 130, width: 380, height: 360 } }; }
function snap(root = row(), target = root) { return { ok: true, root, target, ownerChain: target.handle === root.handle ? [] : [root.handle], labels: [], password: false, truncated: false }; }
function fixture(options = {}) { let time = 100; const root = row();
  return { root, lease: createComputerWindowLease({ root, identity, now: () => time, expiresAtMs: 1000, ...options }), advance: value => { time = value; } }; }

test('lease commits a new frame without allowing old frame, and canonical geometry order is not a change', () => {
  const { lease, root } = fixture(); assert.equal(lease.matches(snap(root), identity), true);
  const next = { ...root, title: 'New ordinary title', windowRect: { ...root.windowRect, x: -400 } };
  assert.equal(lease.matches(snap(next), identity), false); assert.equal(lease.commit(snap(next), identity).ok, true);
  assert.equal(lease.matches(snap(root), identity), false); assert.equal(lease.matches(snap(next), identity), true);
  const reordered = { ...next, windowRect: { height: 400, width: 400, y: 100, x: -400 } };
  assert.equal(frameKey(snap(reordered)), frameKey(snap(next))); assert.equal(sameRect(reordered.windowRect, next.windowRect), true);
});
test('lease rejects changed PID/process instance/path/hash/root runtime and foreign foreground', () => {
  const { lease, root } = fixture();
  for (const actual of [{ ...identity, processId: 14 }, { ...identity, processStarted: '987654321012345' },
    { ...identity, imagePath: 'C:\\Other.exe' }, { ...identity, imageSha256: 'b'.repeat(64) }]) assert.equal(lease.evaluate(snap(root), actual).ok, false);
  assert.equal(lease.evaluate(snap({ ...root, runtimeId: [42, 99] }), identity).ok, false);
  assert.equal(lease.evaluate(snap({ ...root, foreground: false }), identity).ok, false);
});
test('B4a same-PID owned dialogs never inherit screenshot/input permission', () => {
  const { lease, root } = fixture(); const popup = { ...row('22'), className: '#32770' };
  assert.equal(lease.evaluate(snap(root, popup), identity, { causal: true }).status, 'popup_not_enabled');
  assert.equal(lease.commit(snap(root, popup), identity, { causal: true, confirmed: true }).ok, false);
});
test('popup policy requires native create event, completed-input timing and specific confirmation', () => {
  const { lease, root } = fixture({ allowPopups: true }), popup = { ...row('22'), className: '#32770' }, snapshot = snap(root, popup);
  assert.equal(lease.evaluate(snapshot, identity).status, 'popup_not_causal');
  lease.observeEvents([{ sequence: 1, handle: '22', kind: 'create', atMs: 100 }]);
  const cause = { inputStartedAtMs: 99 };
  assert.equal(lease.commit(snapshot, identity, cause).status, 'lease_confirmation_required');
  for (const bad of [{ ...snapshot, ownerChain: ['999'] }, { ...snapshot, password: true },
    { ...snapshot, truncated: true }, { ...snapshot, labels: ['Account security'] }]) assert.equal(lease.evaluate(bad, identity, cause).ok, false);
  assert.equal(lease.commit(snapshot, identity, { ...cause, confirmed: true, expectedCreationSequence: 1 }).ok, true);
  assert.equal(lease.matches(snapshot, identity), true);
  assert.equal(lease.matches({ ...snapshot, ownerChain: ['33', '11'] }, identity), false);
});
test('lease deadline, explicit revoke and bounded renewals close proof issuance', () => {
  const { lease, root, advance } = fixture();
  for (let i = 0; i < 8; i++) assert.equal(lease.commit(snap(root), identity).ok, true);
  assert.equal(lease.commit(snap(root), identity).status, 'lease_renewal_limit');
  advance(1000); assert.equal(lease.live(), false); assert.equal(lease.inputProof(), null);
  const fresh = fixture(); fresh.lease.invalidate(); assert.equal(fresh.lease.matches(snap(fresh.root), identity), false);
});
test('lease native normalization is bounded and retains immutable physical coordinates/runtime', () => {
  const root = row(); const rawRow = { ...root, titleBase64: Buffer.from(root.title).toString('base64') };
  const raw = { ok: true, root: rawRow, target: rawRow, ownerChain: [], labelsBase64: [], password: false, truncated: false };
  const normalized = normalizeLeaseSnapshot(raw); assert.equal(normalized.ok, true); assert.equal(normalized.target.windowRect.x, -500);
  assert.equal(Object.isFrozen(normalized.target.runtimeId), true);
  for (const bad of [{ ...raw, ownerChain: ['1','2','3'] }, { ...raw, labelsBase64: Array(81).fill('YQ==') },
    { ...raw, target: { ...rawRow, runtimeId: Array(17).fill(1) } }, { ...raw, password: 'false' }]) assert.equal(normalizeLeaseSnapshot(bad).ok, false);
  assert.equal(normalizeLeaseSnapshot({ ok: false, status: 'secret user details' }).status, 'lease_unavailable');
});
test('lifetime native packets allow ordinary title updates but remain bounded and readonly', () => {
  const r = row(); const packet = { ok: true, alive: true, visible: true, foreground: true, locked: false,
    windowRect: r.windowRect, clientRect: r.clientRect, dpi: r.dpi, titleBase64: Buffer.from('New title').toString('base64') };
  assert.equal(normalizeOverlayState(packet).title, 'New title');
  assert.equal(normalizeOverlayState({ ...packet, titleBase64: 'x'.repeat(1281) }), null);
  const script = fs.readFileSync(require.resolve('./windows-overlay-watch.ps1'), 'utf8');
  assert.match(script, /SetWinEventHook\(0x8000,0x8001/); assert.match(script, /Destroyed/); assert.match(script, /StopTrack/);
  const leaseScript = fs.readFileSync(require.resolve('./windows-window-lease.ps1'), 'utf8');
  assert.doesNotMatch(leaseScript, /SendInput|SendKeys|SetForegroundWindow|SetCursorPos|ValuePattern|Clipboard/);
});
test('coordinate and existing UIA executors independently enforce native lease proof', () => {
  for (const name of ['windows-input.ps1','windows-uia.ps1']) {
    const script = fs.readFileSync(require.resolve('./' + name), 'utf8');
    assert.match(script, /lease_process_changed/); assert.match(script, /lease_runtime_changed/);
    assert.match(script, /StartTime.ToUniversalTime\(\).ToFileTimeUtc\(\)/); assert.match(script, /GetRuntimeId\(\)/);
  }

test('read-only focus candidate accepts moved background root but never grants capture/input or commits background geometry', () => {
  const { lease, root } = fixture();
  const moved = { ...root, foreground: false, dpi: 96, windowRect: { ...root.windowRect, x: 220 }, clientRect: { ...root.clientRect, x: 230 } };
  assert.equal(lease.focusCandidate(snap(moved), identity).ok, true);
  assert.equal(lease.evaluate(snap(moved), identity).ok, false);
  assert.equal(lease.commit(snap(moved), identity).ok, false);
  assert.equal(lease.matches(snap(moved), identity), false); assert.equal(lease.get().renewals, 0);
  for (const patch of [{ runtimeId: [42, 99] }, { processId: 14 }, { visible: false }, { enabled: false }, { title: 'Password login' }])
    assert.equal(lease.focusCandidate(snap({ ...moved, ...patch }), identity).ok, false);
  assert.equal(lease.focusCandidate(snap(moved), { ...identity, processStarted: '987654321012345' }).ok, false);
});

test('focus candidate cannot bring an unapproved owned popup into scope', () => {
  const { lease, root } = fixture({ allowPopups: true }), popup = { ...row('22'), className: '#32770', foreground: false };
  assert.equal(lease.focusCandidate(snap(root, popup), identity).ok, false);
});
  const build = require('../package.json').build;
  assert.equal(build.extraResources.some(r => r.from === 'desktop/windows-window-lease.ps1' && r.to === r.from), true);
});

test('popup closed or recreated with identical HWND/runtime loses its old approval and proof', () => {
  const { lease, root } = fixture({ allowPopups: true }), popup = { ...row('22'), className: '#32770' }, snapshot = snap(root, popup);
  lease.observeEvents([{ sequence: 1, handle: '22', kind: 'create', atMs: 100 }]);
  const permit = { inputStartedAtMs: 99, confirmed: true, expectedCreationSequence: 1 };
  assert.equal(lease.commit(snapshot, identity, permit).ok, true);
  assert.equal(lease.inputProof().targetHandle, '22'); assert.deepEqual(lease.inputProof().ownerChain, ['11']);
  lease.observeEvents([{ sequence: 2, handle: '22', kind: 'destroy', atMs: 100 }, { sequence: 3, handle: '22', kind: 'create', atMs: 100 }]);
  assert.equal(lease.matches(snapshot, identity), false); assert.equal(lease.inputProof(), null);
  assert.equal(lease.commit(snapshot, identity, permit).status, 'lease_identity_changed');
  assert.equal(lease.commit(snap(root), identity).ok, true); assert.equal(lease.inputProof().targetHandle, '11');
});

test('old/pre-input popup, late create, file chooser, unknown class, nested owner and missing lifecycle events fail closed', () => {
  for (const mutation of [s => ({ ...s, target: { ...s.target, className: 'OtherClass' } }),
    s => ({ ...s, labels: ['File name'] }), s => ({ ...s, ownerChain: ['33','11'] })]) {
    const { lease, root } = fixture({ allowPopups: true }); lease.observeEvents([{ sequence: 1, handle: '22', kind: 'create', atMs: 100 }]);
    assert.equal(lease.evaluate(mutation(snap(root, { ...row('22'), className: '#32770' })), identity, { inputStartedAtMs: 99 }).ok, false);
  }
  const { lease, root } = fixture({ allowPopups: true }); const snapshot = snap(root, { ...row('22'), className: '#32770' });
  lease.observeEvents([{ sequence: 1, handle: '22', kind: 'create', atMs: 100 }]);
  assert.equal(lease.evaluate(snapshot, identity, { inputStartedAtMs: 101 }).ok, false);
  assert.equal(lease.evaluate(snapshot, identity, { inputStartedAtMs: -5001 }).ok, false);
  assert.equal(lease.observeEvents([{ sequence: 3, handle: '22', kind: 'destroy', atMs: 100 }]), false);
  assert.equal(lease.live(), false);
});

test('lifecycle packets are bounded and do not expose labels/paths; overflow cannot authorize input', () => {
  const r = row(), packet = { ok: true, alive: true, visible: true, foreground: false, locked: false,
    windowRect: r.windowRect, clientRect: r.clientRect, dpi: r.dpi, events: [{ sequence: 1, handle: '22', kind: 'create', atMs: 100 }], eventOverflow: false };
  assert.equal(normalizeOverlayState(packet).events[0].sequence, 1);
  for (const bad of [{ ...packet, eventOverflow: true }, { ...packet, events: Array(65).fill(packet.events[0]) },
    { ...packet, events: [{ ...packet.events[0], kind: 'input' }] }]) assert.equal(normalizeOverlayState(bad), null);
  const script = fs.readFileSync(require.resolve('./windows-window-lease.ps1'), 'utf8');
  assert.match(script, /ControlType\]::Edit/); assert.match(script, /Current.LabeledBy.Current.Name/);
});

// --- Native failure reasons and retry discipline (windows-window-lease.js) -----------------
const path = require('node:path');
const { PassThrough } = require('node:stream');
const tick = () => new Promise(resolve => setImmediate(resolve));
const MISSING_SCRIPT = path.join(__dirname, 'no-such-window-lease-fixture.ps1');
function rawLeaseRow(handle) {
  return { handle, processId: 13, titleBase64: Buffer.from('Fixture').toString('base64'), className: 'FixtureClass',
    runtimeId: [42, Number(handle)], foreground: true, visible: true, enabled: true, dpi: 144,
    windowRect: { x: -500, y: 100, width: 400, height: 400 }, clientRect: { x: -490, y: 130, width: 380, height: 360 } };
}
function rawLeaseValue(handle = '11') {
  const r = rawLeaseRow(handle);
  return { ok: true, root: r, target: r, ownerChain: [], labelsBase64: [], password: false, truncated: false };
}
function fakeLeaseChild(args) {
  const stdout = new PassThrough(), stderr = new PassThrough(), handlers = new Map(), writes = [];
  const child = { args, stdout, stderr, writes, killed: false,
    stdin: { write: chunk => { writes.push(JSON.parse(String(chunk).trim())); return true; },
      end: chunk => { if (chunk !== undefined) writes.push(JSON.parse(String(chunk).trim())); }, on: () => {} },
    on: (event, callback) => { if (!handlers.has(event)) handlers.set(event, []); handlers.get(event).push(callback); },
    kill: () => { child.killed = true; },
    respond: value => stdout.write(JSON.stringify(value) + '\n'),
    fail: (code, text = '') => { if (text) stderr.write(text); for (const callback of handlers.get('close') || []) callback(code); } };
  return child;
}
function leaseHarness(options = {}) {
  const children = [];
  const spawnFn = (file, args) => { assert.equal(file, 'powershell.exe'); const child = fakeLeaseChild(args); children.push(child); return child; };
  return { children, reader: createWindowLeaseReader({ spawnFn, ...options }) };
}

test('a failure a second spawn cannot fix stops after one spawn and keeps the reason', async () => {
  const { children, reader } = leaseHarness();
  const pending = reader.read('11', 13);
  assert.equal(children.length, 1);
  children[0].fail(1, 'Access is denied. 拒绝访问 C:/Users/张三/Desktop/报表.xlsx "quoted"');
  const receipt = await pending;
  assert.equal(children.length, 1, 'a reason that cannot change is never paid for twice');
  assert.equal(receipt.ok, false);
  assert.equal(receipt.status, 'lease_unavailable', 'the outward classification is untouched');
  assert.equal(receipt.attempts, 1);
  assert.equal(receipt.retried, false);
  assert.equal(receipt.retryable, false);
  assert.equal(receipt.retryReason, 'access_denied');
  const serialized = JSON.stringify(receipt);
  for (const leak of ['张三', 'Users', '报表', 'Access is denied', 'quoted']) {
    assert.equal(serialized.includes(leak), false, 'raw native text never reaches a receipt: ' + leak);
  }
});

test('an absent native script fails closed without spawning the fallback', async () => {
  const { children, reader } = leaseHarness();
  const pending = reader.read('11', 13, { scriptPath: MISSING_SCRIPT });
  children[0].fail(1);
  const receipt = await pending;
  assert.equal(children.length, 1, 'a script that is not on disk is not spawned a second time');
  assert.equal(receipt.retryReason, 'script_missing');
  assert.equal(receipt.retryable, false);
  assert.equal(receipt.attempts, 1);
});

test('a transient helper crash still falls back exactly once, success shape unchanged', async () => {
  const { children, reader } = leaseHarness();
  const pending = reader.read('11', 13);
  children[0].fail(1);
  await tick();
  assert.equal(children.length, 2, 'an unexplained crash keeps its single fallback');
  assert.ok(children[1].args.includes('-File'));
  children[1].respond(rawLeaseValue());
  children[1].fail(0);
  const snapshot = await pending;
  assert.equal(snapshot.ok, true);
  assert.deepEqual(Object.keys(snapshot), ['ok', 'root', 'target', 'ownerChain', 'labels', 'password', 'truncated'],
    'a successful read adds no diagnostic fields');
});

test('a failed fallback reports its retry count and reason and never loops', async () => {
  const { children, reader } = leaseHarness();
  const pending = reader.read('11', 13);
  children[0].fail(1);
  await tick();
  assert.equal(children.length, 2);
  children[1].fail(1);
  const receipt = await pending;
  assert.equal(children.length, 2, 'the retry budget is one fallback, not a loop');
  assert.equal(receipt.status, 'lease_unavailable');
  assert.equal(receipt.attempts, 2);
  assert.equal(receipt.retried, true);
  assert.equal(receipt.retryable, true);
  assert.equal(receipt.retryReason, 'helper_failed');
});

test('the native status survives as a bounded token and never as raw text', () => {
  const folded = normalizeLeaseSnapshot({ ok: false, status: '拒绝访问 C:/Users/张三/Desktop/报表.xlsx "quoted" /etc/passwd' });
  assert.equal(folded.ok, false);
  assert.equal(folded.status, 'lease_unavailable');
  assert.equal(folded.nativeStatus, 'access_denied');
  assert.match(folded.nativeStatus, /^[A-Za-z0-9_-]{1,64}$/);
  for (const leak of ['张三', 'Users', '报表', 'quoted', 'passwd']) {
    assert.equal(JSON.stringify(folded).includes(leak), false, 'the receipt carries no native text: ' + leak);
  }
  assert.equal(normalizeLeaseSnapshot({ ok: false, status: 'C:/Users/张三/secret.txt' }).nativeStatus, 'unclassified');
  assert.equal(normalizeLeaseSnapshot({ ok: false, status: 'popup_foreign_control' }).nativeStatus, 'popup_foreign_control');
  assert.equal(normalizeLeaseSnapshot({ ok: false }).nativeStatus, undefined, 'no native status means no field');
  assert.equal(normalizeLeaseSnapshot({ ok: false, status: 'a'.repeat(200) }).nativeStatus, 'unclassified', 'an over-long token is not a token');
});

test('the outward status keeps its existing values: three preserved reasons, rest unavailable', () => {
  for (const status of ['foreign_foreground', 'locked', 'target_closed']) {
    const value = normalizeLeaseSnapshot({ ok: false, status });
    assert.equal(value.status, status);
    assert.equal(value.nativeStatus, status);
  }
  for (const status of ['access_denied', 'window_gone', 'popup_foreign_control', 'server_error', 'boom']) {
    assert.equal(normalizeLeaseSnapshot({ ok: false, status }).status, 'lease_unavailable');
  }
});

test('a native rejection is an answer: it reaches the caller and is never retried', async () => {
  const { children, reader } = leaseHarness();
  const pending = reader.read('11', 13);
  children[0].respond({ id: 1, result: { ok: false, status: 'access_denied' } });
  const value = await pending;
  assert.equal(children.length, 1, 'a native answer never triggers a second process');
  assert.equal(value.ok, false);
  assert.equal(value.status, 'lease_unavailable');
  assert.equal(value.nativeStatus, 'access_denied');
});

// --- 重锚：用户拖动同一个窗口（computer-window-lease.js reanchor）---------------------------
function drag(root, dx) {
  return { ...root, windowRect: { ...root.windowRect, x: root.windowRect.x + dx },
    clientRect: { ...root.clientRect, x: root.clientRect.x + dx } };
}

test('reanchor re-keys a window the user dragged and restores matches without a commit', () => {
  const { lease, root } = fixture();
  assert.equal(lease.reanchor(snap(root), identity).moved, false, 'an unchanged frame is not a move');
  const dragged = drag(root, 180);
  assert.notEqual(frameKey(snap(dragged)), frameKey(snap(root)));
  assert.equal(lease.matches(snap(dragged), identity), false);
  assert.deepEqual(lease.reanchor(snap(dragged), identity), { ok: true, version: 2, key: frameKey(snap(dragged)), moved: true });
  assert.equal(lease.matches(snap(dragged), identity), true);
  assert.equal(lease.matches(snap(root), identity), false, 'the old frame key no longer matches');
  assert.equal(lease.get().renewals, 0); assert.equal(lease.inputProof().targetHandle, root.handle);
});
test('reanchor refuses a client resize unless the caller explicitly allows it', () => {
  const { lease, root } = fixture();
  const taller = { ...root, clientRect: { ...root.clientRect, height: 400 } };
  assert.equal(lease.reanchor(snap(taller), identity).status, 'target_resized');
  const wider = { ...root, windowRect: { ...root.windowRect, width: 440 }, clientRect: { ...root.clientRect, width: 400 } };
  assert.equal(lease.reanchor(snap(wider), identity).status, 'target_resized');
  assert.equal(lease.matches(snap(wider), identity), false); assert.equal(lease.get().version, 0);
  assert.deepEqual(lease.reanchor(snap(wider), identity, { allowResize: true }), { ok: true, version: 1, key: frameKey(snap(wider)), moved: true });
  assert.equal(lease.matches(snap(wider), identity), true);
  assert.equal(lease.reanchor(snap({ ...wider, clientRect: { ...wider.clientRect, width: 380 } }), identity).status,
    'target_resized', 'the comparison is against the reanchored surface, not the original root');
});
test('reanchor never accepts a background or hidden window', () => {
  const { lease, root } = fixture(), behind = drag(root, 60);
  assert.equal(lease.reanchor(snap({ ...behind, foreground: false }), identity).status, 'target_not_foreground');
  assert.equal(lease.reanchor(snap({ ...behind, visible: false }), identity).status, 'target_not_visible');
  assert.equal(lease.reanchor(snap({ ...behind, visible: false, foreground: false }), identity).status, 'target_not_visible');
  assert.equal(lease.matches(snap(behind), identity), false); assert.equal(lease.get().version, 0);
  assert.equal(lease.reanchor(snap(behind), identity).ok, true, 'a refused reanchor leaves the lease untouched');
  assert.equal(lease.matches(snap(behind), identity), true);
});
test('reanchor cannot substitute another handle, popup or not', () => {
  const popup = { ...row('22'), className: '#32770' };
  const plain = fixture();
  assert.equal(plain.lease.reanchor(snap(plain.root, popup), identity).status, 'popup_not_enabled');
  const permissive = fixture({ allowPopups: true });
  assert.equal(permissive.lease.reanchor(snap(permissive.root, popup), identity).status, 'lease_identity_changed');
  assert.equal(permissive.lease.inputProof().targetHandle, permissive.root.handle);
  permissive.lease.observeEvents([{ sequence: 1, handle: '22', kind: 'create', atMs: 100 }]);
  const permit = { inputStartedAtMs: 99, confirmed: true, expectedCreationSequence: 1 };
  assert.equal(permissive.lease.commit(snap(permissive.root, popup), identity, permit).ok, true);
  assert.equal(permissive.lease.reanchor(snap(permissive.root), identity).status, 'lease_identity_changed',
    'an approved popup is not exchanged for the root window by a reanchor');
  assert.equal(permissive.lease.reanchor(snap(permissive.root, drag(popup, 40)), identity).ok, true,
    'the approved popup itself can still be re-keyed after a drag');
  assert.equal(permissive.lease.matches(snap(permissive.root, drag(popup, 40)), identity), true);
});
test('reanchor has its own sixteen-step budget', () => {
  const { lease, root } = fixture();
  let moved = root;
  for (let i = 1; i <= 16; i++) {
    moved = drag(moved, 10);
    assert.equal(lease.reanchor(snap(moved), identity).ok, true, 'reanchor ' + i + ' of 16 is allowed');
    assert.equal(lease.matches(snap(moved), identity), true);
  }
  assert.equal(lease.get().version, 16); assert.equal(lease.get().renewals, 0);
  assert.deepEqual(lease.reanchor(snap(drag(moved, 10)), identity), { ok: false, status: 'lease_reanchor_limit' });
  assert.equal(lease.matches(snap(drag(moved, 10)), identity), false);
});
test('reanchoring spends neither renewals nor the commit budget', () => {
  const { lease, root } = fixture();
  for (let i = 0; i < 3; i++) assert.equal(lease.commit(snap(root), identity).ok, true);
  assert.equal(lease.get().renewals, 3);
  let moved = root;
  for (let i = 0; i < 4; i++) { moved = drag(moved, 25); assert.equal(lease.reanchor(snap(moved), identity).ok, true); }
  assert.equal(lease.get().renewals, 3, 'a drag is not a renewal');
  assert.equal(lease.get().version, 7);
  assert.equal(lease.commit(snap(moved), identity).ok, true); assert.equal(lease.get().renewals, 4);
});
test('reanchor fails closed on missing input, drifted identity, dpi change and an ended lease', () => {
  const { lease, root, advance } = fixture();
  for (const bad of [null, undefined, { ok: false, status: 'lease_unavailable' }, { ok: true }, { ...snap(root), ownerChain: undefined }])
    assert.equal(lease.reanchor(bad, identity).status, 'lease_identity_changed');
  assert.equal(lease.reanchor(snap(root), null).status, 'lease_identity_changed');
  for (const drift of [{ ...identity, processStarted: '987654321012345' }, { ...identity, imageSha256: 'b'.repeat(64) }])
    assert.equal(lease.reanchor(snap(root), drift).status, 'lease_identity_changed');
  for (const patch of [{ runtimeId: [42, 99] }, { processId: 14 }, { dpi: 96 }])
    assert.equal(lease.reanchor(snap({ ...root, ...patch }), identity).status, 'lease_identity_changed');
  assert.equal(lease.get().renewals, 0); assert.equal(lease.get().version, 0);
  advance(1000); assert.equal(lease.reanchor(snap(root), identity).status, 'lease_expired');
  const revoked = fixture(); revoked.lease.invalidate();
  assert.equal(revoked.lease.reanchor(snap(revoked.root), identity).status, 'lease_expired');
});

test('a handle the OS rebuilt leaves the old lease dead and only a fresh lease approves it', () => {
  // 真机 run bfca28581704：把窗口拖到另一块缩放不同的屏时 Windows 重新创建了窗口句柄，
  // 同一个窗口换了 handle/runtimeId。旧租约从此每一步都只能报身份变化，
  // reanchor 也用 root 句柄算帧键（desktop/computer-window-lease.js:73-74），所以它同样救不回来。
  const { lease, root } = fixture();
  const rebuilt = { ...row('12'), runtimeId: [42, 12] };
  assert.notEqual(frameKey(snap(rebuilt)), frameKey(snap(root)));
  assert.equal(lease.evaluate(snap(rebuilt), identity).status, 'lease_identity_changed');
  assert.equal(lease.reanchor(snap(rebuilt), identity).status, 'lease_identity_changed', 'reanchor re-keys against the approved root handle');
  assert.equal(lease.matches(snap(rebuilt), identity), false);
  assert.equal(lease.inputProof().rootHandle, root.handle);
  // 同一个进程实例批准一个新句柄才是唯一出路：新租约从这一帧起步，evaluate/commit/matches 都通过。
  const renew = createComputerWindowLease({ root: rebuilt, identity, now: () => 100, expiresAtMs: 1000 });
  const check = renew.evaluate(snap(rebuilt), identity);
  assert.equal(check.ok, true); assert.equal(check.status, undefined); assert.equal(check.popup, false);
  assert.equal(renew.matches(snap(rebuilt), identity), true);
  assert.equal(renew.commit(snap(rebuilt), identity).ok, true);
  assert.equal(renew.get().renewals, 1);
  assert.equal(renew.inputProof().rootHandle, '12'); assert.equal(renew.inputProof().targetHandle, '12');
  // 新租约只认重建后的那一帧：换运行时、换 PID、换进程实例仍然 fail closed。
  for (const patch of [{ runtimeId: [42, 13] }, { processId: 14 }])
    assert.equal(renew.evaluate(snap({ ...rebuilt, ...patch }), identity).status, 'lease_identity_changed');
  for (const drift of [{ ...identity, processStarted: '987654321012345' }, { ...identity, processId: 14 }])
    assert.equal(renew.evaluate(snap(rebuilt), drift).status, 'lease_identity_changed');
  // 租约层不看标题（windowKey 里没有标题），所以「同一标题」只能由主进程的重建流程把关，
  // 见 desktop/computer-assist-flow.test.js 里标题不同的反例。
  assert.equal(renew.evaluate(snap({ ...rebuilt, title: 'Another title' }), identity).ok, true);
  assert.equal(lease.evaluate(snap(root), identity).ok, true, 'the old lease still only opens its own frame');
});

test('title is display text, not surface identity: a title-only change keeps the frame, the lease still matches, and a sensitive title is still refused', () => {
  // 真机 runId 69ded75e65c5：记事本一收到输入，标题就从 "notepad-second-control.txt - Notepad"
  // 变成 "*notepad-second-control.txt - Notepad"。旧实现把 title 拼进 frameKey（原 :6-7），
  // 于是"窗口没变、只有显示文本变了"被判成目标窗口面变化 —— 暂停 + 重锁，每写一次字都要人工点继续。
  const { lease, root } = fixture();
  const clean = { ...root, title: 'notepad-second-control.txt - Notepad' };
  const dirty = { ...clean, title: '*notepad-second-control.txt - Notepad' };
  assert.equal(frameKey(snap(dirty)), frameKey(snap(clean)), '标题不进帧键：同一个窗口的脏标记不许改键');
  assert.equal(lease.commit(snap(clean), identity).ok, true);
  assert.equal(lease.matches(snap(dirty), identity), true, '只改标题后租约仍然对得上，不许当作目标变了');
  const reanchored = lease.reanchor(snap(dirty), identity);
  assert.equal(reanchored.ok, true); assert.equal(reanchored.moved, false, '换锚也不许把标题当成窗口移动');
  assert.equal(reanchored.key, frameKey(snap(dirty)));
  // 其余字段一个都没被放过：几何、DPI、句柄/运行时、ownerChain 仍然逐项改键。
  const key = frameKey(snap(dirty));
  for (const patch of [{ dpi: 96 }, { windowRect: { ...root.windowRect, x: -499 } },
    { clientRect: { ...root.clientRect, width: 379 } }, { runtimeId: [42, 99] }, { handle: '12' }])
    assert.notEqual(frameKey(snap({ ...dirty, ...patch })), key, JSON.stringify(patch) + ' 必须仍然改键');
  assert.notEqual(frameKey({ ...snap(dirty), ownerChain: [root.handle] }), key, 'ownerChain 变了必须仍然改键');
  // 标题不许靠"不进键"溜过敏感检查：evaluate 用当前快照的标题判，用的不是键。
  assert.equal(lease.evaluate(snap({ ...clean, title: 'Password login' }), identity).status, 'sensitive_popup');
  assert.equal(lease.evaluate(snap(dirty), identity).ok, true, '普通标题（含编辑器的 * 脏标记）照旧放行');
});
