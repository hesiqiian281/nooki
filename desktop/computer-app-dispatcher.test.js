'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { EventEmitter } = require('node:events');
const { createComputerAppDispatcher } = require('./computer-app-dispatcher');
const { createComputerTaskEntry } = require('./computer-task-entry');
const { createComputerTaskTelemetry } = require('./computer-task-telemetry');
const policyIO = require('./computer-authorization-policy');
const { launchDescriptor, normalizeLaunch } = require('./computer-app-catalog');
const { nativePayload, normalizeWindows, runWindowsAppHost } = require('./windows-app-host');
const identity = { imagePath: 'C:\\Fixture\\editor.exe', imageSha256: 'a'.repeat(64), processId: 45, processStarted: '133000000000000000' };
const recipient = { configured: true, recipient: 'https://model.example', model: 'test', revision: 'b'.repeat(64) };
function host({ launchAllowed = true, running = false } = {}) {
  let time = 1000, alive = true, permitted = true, clock = time;
  const app = { ...policyIO.appRecord(identity), ...(launchAllowed ? { launch: launchDescriptor(identity) } : {}) };
  let policy = { apps: [app], revision: 'c'.repeat(48), recipientRevision: recipient.revision };
  const calls = [], windows = running ? [{ id: 'window:45:0', name: 'editor', minimized: true }] : [];
  const deps = { now: () => time, enabled: () => permitted, unavailable: () => !alive, busy: () => false,
    readPolicy: () => policy, record: policyIO.appRecord, listWindows: async () => windows,
    identity: async () => identity, modelStatus: async () => recipient,
    chooseFile: async () => { calls.push('picker'); return identity.imagePath; },
    inspectFile: async () => { calls.push('inspect-file'); return { ok: true, identity }; },
    confirm: async (_record, _recipient, launch) => { calls.push(launch ? 'approve-launch' : 'approve-window'); return true; },
    approve: (value, _recipient, launch) => { calls.push({ approved: value, launch }); },
    revoke: () => { permitted = false; }, publish: status => calls.push(status),
    sleep: async ms => { time += ms; },
    launch: async () => { calls.push('launch'); windows.push({ id: 'window:45:0', name: 'editor' }); return { ok: true }; },
    activate: async selected => { calls.push('activate'); assert.equal(selected.identity, identity); return { ok: true, window: selected.window }; },
    execute: async (request, selected, grant) => { calls.push({ execute: request, grant, selected }); return { ok: true }; },
  };
  const entry = createComputerTaskEntry(deps);
  return { entry, deps, calls, windows, app, tick: ms => { time += ms; }, setTime: value => { time = value; },
    revokePolicy: () => { policy = { ...policy, revision: 'd'.repeat(48) }; }, setApps: apps => { policy = { ...policy, apps }; } };
}
const intent = extra => ({ protocolVersion: 2, mode: 'operate', task: '在editor输入你好', ...extra });

test('B6j actual dispatcher launch/activation instrument original steps and do not repeat native calls', async () => {
  const h = host(); h.deps.telemetry = createComputerTaskTelemetry({ kind: 'entry' });
  assert.equal((await h.entry.start(intent())).ok, true); const row = h.deps.telemetry.snapshot().lastRun;
  assert.equal(row.resolveMsCalls, 1); assert.equal(row.launchMsCalls, 1); assert.equal(row.activationMsCalls, 1);
  assert.equal(row.outcomeCode, 1); assert.equal(h.calls.filter(value => value === 'launch').length, 1);
  const actual = h.calls.find(value => value.execute); assert.equal(actual.grant.schedulingSteps, 2);
  assert.equal(actual.grant.maxSteps, 8); assert.equal(actual.grant.telemetry, undefined);
});

test('B6j activation cancelled before verification is uncertain; late native success cannot activate a new receipt', async () => {
  const h = host({ running: true }); h.deps.telemetry = createComputerTaskTelemetry({ kind: 'entry' });
  let resolve, entered; const start = new Promise(done => { entered = done; });
  h.deps.activate = () => { entered(); return new Promise(done => { resolve = done; }); };
  const running = h.entry.start(intent()); await start; h.entry.cancel();
  assert.equal((await running).uncertain, true); const before = h.deps.telemetry.snapshot();
  assert.equal(before.lastRun.outcomeCode, 4); assert.equal(before.lastRun.activationMsCalls, 1);
  assert.equal(h.calls.some(value => value.execute), false);
  resolve({ ok: true }); await new Promise(done => setImmediate(done)); assert.deepEqual(h.deps.telemetry.snapshot(), before);
});
test('B1 policy has no implicit launch; only validated fixed exe descriptors roundtrip', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-b2-policy-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'policy.json');
  policyIO.approveApplication(file, identity, recipient); assert.equal(policyIO.readAuthorizationPolicy(file).apps[0].launch, undefined);
  const descriptor = launchDescriptor(identity);
  policyIO.approveApplication(file, { ...identity, alias: '我的编辑器' }, recipient, descriptor);
  const record = policyIO.readAuthorizationPolicy(file).apps[0]; assert.deepEqual(record.launch, descriptor);
  assert.equal(record.aliases.includes('我的编辑器'), true);
  for (const field of ['args', 'verb', 'command', 'uri', 'cwd']) assert.equal(normalizeLaunch({ ...descriptor, [field]: 'untrusted' }, record), null);
  for (const name of ['cmd', 'python', 'node', 'msiexec', 'setup', 'shutdown']) assert.equal(launchDescriptor({ ...identity, imagePath: `C:\\Fixture\\${name}.exe` }), null);
  assert.equal(policyIO.appRecord({ ...identity, alias: 'bad\nname' }), null);
  const modified = JSON.parse(fs.readFileSync(file)); modified.apps[0].launch.imageSha256 = 'e'.repeat(64);
  fs.writeFileSync(file, JSON.stringify(modified)); assert.equal(policyIO.readAuthorizationPolicy(file).apps.length, 0);
});
test('native payload rejects relative paths, shells, URIs, args and malformed activation identity', () => {
  assert.equal(nativePayload('list', null) !== null, true);
  assert.equal(nativePayload('execute', {}), null);
  for (const imagePath of ['relative.exe', '\\\\host\\app.exe', 'https://example/app.exe', 'C:\\run.ps1', 'C:\\Windows\\cmd.exe']) assert.equal(nativePayload('inspectFile', { imagePath }), null);
  assert.equal(nativePayload('launch', { ...launchDescriptor(identity), args: '--danger' }), null);
  assert.equal(nativePayload('activate', { sourceId: 'window:45:0', identity: { ...identity, processStarted: 'fake' } }), null);
});
test('native window normalization includes minimized windows and rejects truncation/duplicate handles', () => {
  const row = { handle: '45', processId: 45, titleBase64: Buffer.from('editor').toString('base64'), minimized: true };
  const windows = normalizeWindows({ ok: true, windows: [row] }); assert.equal(windows[0].minimized, true);
  assert.equal(normalizeWindows({ ok: true, windows: [row, row] }), null);
  assert.equal(normalizeWindows({ ok: true, truncated: true, windows: [row] }), null);
});
test('helper launch parameters are fixed and metadata sent through stdin; no shell or command arguments', async () => {
  let sent, args, options;
  const result = await runWindowsAppHost('launch', launchDescriptor(identity), { platform: 'win32', spawnImpl: (_binary, argv, settings) => {
    args = argv; options = settings;
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
    child.stdin = new EventEmitter(); child.stdin.end = text => { sent = JSON.parse(text); queueMicrotask(() => { child.stdout.emit('data', '{"ok":true,"launched":true}'); child.emit('close', 0); }); };
    child.kill = () => {}; return child;
  } });
  assert.equal(result.ok, true); assert.equal(args.includes(identity.imagePath), false);
  assert.equal(options.shell, undefined); assert.equal(options.windowsHide, true);
  assert.deepEqual(sent, { imagePath: identity.imagePath, imageSha256: identity.imageSha256 });
});
test('existing minimized target activates, never launches and leaves model one scheduling step less', async () => {
  const h = host({ running: true }); assert.equal((await h.entry.start(intent())).ok, true);
  assert.equal(h.calls.includes('launch'), false); assert.equal(h.calls.filter(value => value === 'activate').length, 1);
  const executed = h.calls.find(row => row.execute); assert.equal(executed.execute.maxSteps, 9); assert.equal(executed.grant.schedulingSteps, 1);
});
test('closed approved app launches once then verifies actual file/window before model with reduced budget', async () => {
  const h = host(); assert.equal((await h.entry.start(intent())).ok, true);
  assert.equal(h.calls.filter(value => value === 'launch').length, 1); assert.equal(h.calls.filter(value => value === 'activate').length, 1);
  const executed = h.calls.find(row => row.execute); assert.equal(executed.execute.maxSteps, 8); assert.equal(executed.grant.schedulingSteps, 2);
  assert.equal(executed.selected.identity.processId, 45);
});
test('window-only permission and insufficient budget never call native launch or activation', async () => {
  const windowOnly = host({ launchAllowed: false }); assert.equal((await windowOnly.entry.start(intent())).code, 'launch_not_allowed');
  const small = host(); assert.equal((await small.entry.start(intent({ maxSteps: 2 }))).code, 'step_limit');
  for (const h of [windowOnly, small]) assert.equal(h.calls.some(row => row === 'launch' || row === 'activate' || row.execute), false);
});
test('cancel during launch reply blocks activation/model and does not kill the opened application', async () => {
  const h = host(); h.deps.launch = async () => { h.calls.push('launch'); h.entry.cancel(); return { ok: true }; };
  const result = await h.entry.start(intent());
  assert.equal(result.code, 'preparation_uncertain'); assert.equal(result.uncertain, true);
  assert.equal(h.calls.includes('activate'), false);
  assert.equal(h.calls.some(row => row.execute), false);
});
test('B6a hung launch and activation stop immediately on cancel, never retry or use a late native success', async () => {
  for (const stage of ['launch', 'activate']) {
    const h = host({ running: stage === 'activate' }); let resolve, signal;
    h.deps[stage] = (...args) => { h.calls.push(stage); signal = args[1]; return new Promise(done => { resolve = done; }); };
    const pending = h.entry.start(intent()); await new Promise(done => setImmediate(done));
    h.entry.cancel(); const result = await pending;
    assert.equal(result.code, 'preparation_uncertain'); assert.equal(result.uncertain, true); assert.equal(signal.aborted, true);
    resolve({ ok: true }); await new Promise(done => setImmediate(done));
    assert.equal(h.calls.some(row => row.execute), false); assert.equal(h.entry.isBusy(), false);
    if (stage === 'launch') {
      assert.equal((await h.entry.start(intent())).code, 'launch_pending');
      assert.equal(h.calls.filter(row => row === 'launch').length, 1);
    }
  }
});
test('B6a launch native reply is included in the existing 20-second limit, not a renewed task timeout', async () => {
  const h = host(), timers = []; let signal;
  h.deps.preparationClock = { setTimer: (callback, ms) => { const timer = { callback, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer() {} };
  h.deps.launch = (_descriptor, value) => { signal = value; return new Promise(() => {}); };
  const pending = h.entry.start(intent()); await new Promise(done => setImmediate(done));
  const startup = timers.find(row => row.ms === 20000); assert.ok(startup);
  h.setTime(21000); startup.callback();
  assert.equal((await pending).code, 'preparation_uncertain'); assert.equal(signal.aborted, true);
  assert.equal(h.calls.includes('activate'), false); assert.equal(h.calls.some(row => row.execute), false);
});
test('20-second launch wait timeout and uncertain return never retry or trust a fake returned PID', async () => {
  for (const uncertain of [false, true]) {
    const h = host(); const diagnostics = [];
    h.deps.onTimeoutDiagnostics = info => diagnostics.push(info);
    h.deps.launch = async () => { h.calls.push('launch'); return { ok: !uncertain, processId: 45 }; };
    const result = await h.entry.start(intent()); assert.equal(result.code, uncertain ? 'launch_uncertain' : 'preparation_uncertain');
    if (!uncertain) assert.equal(result.uncertain, true);
    assert.equal(h.calls.filter(value => value === 'launch').length, 1); assert.equal(h.calls.some(row => row.execute), false);
    if (uncertain) { await h.entry.start(intent()); assert.equal(h.calls.filter(value => value === 'launch').length, 1); }
    if (!uncertain) {
      // G3/G4：超时留诊断（轮询次数/枚举窗口数/目标 exe，纯数字）且提示可"再发一次继续"，
      // 不重复启动、不关闭应用。
      assert.equal(diagnostics.length, 1);
      assert.equal(diagnostics[0].code, 'launch_timeout');
      assert.ok(Number.isInteger(diagnostics[0].polls) && diagnostics[0].polls >= 1);
      assert.ok(Number.isInteger(diagnostics[0].windowsSeen));
      assert.equal(diagnostics[0].imagePath.toLowerCase(), identity.imagePath.toLowerCase());
    } else assert.equal(diagnostics.length, 0);
  }
});
test('changed image after launch cannot become a target, scope revoked during wait stops future work', async () => {
  for (const change of ['image', 'policy']) {
    const h = host(); h.deps.launch = async () => { h.calls.push('launch');
      h.windows.push({ id: 'window:99:0', name: 'editor' });
      if (change === 'image') h.deps.identity = async () => ({ ...identity, imageSha256: 'e'.repeat(64) });
      else h.revokePolicy(); return { ok: true }; };
    assert.equal((await h.entry.start(intent())).ok, false); assert.equal(h.calls.some(row => row.execute || row === 'activate'), false);
  }
});
test('application ambiguity chooses only opaque task-bound app reference before any launch', async () => {
  const h = host(), other = { ...h.app, id: 'app_other', aliases: ['another'], name: 'another', imagePath: 'C:\\Fixture\\another.exe' };
  h.setApps([h.app, other]);
  const task = intent({ task: '写一段无害文字' }); const result = await h.entry.start(task);
  assert.equal(result.code, 'ambiguous_app'); assert.equal(h.calls.includes('launch'), false);
  assert.equal(JSON.stringify(result).includes('imagePath'), false);
  assert.equal((await h.entry.start({ ...task, choiceRef: result.choices[0].ref })).ok, true);
});
test('file-picker approval rechecks file/recipient and cancellation invalidates a pending native dialog', async () => {
  for (const change of ['none', 'image', 'cancel']) {
    const h = host(); let scans = 0;
    h.deps.inspectFile = async () => ({ ok: true, identity: scans++ && change === 'image' ? { ...identity, imageSha256: 'd'.repeat(64) } : identity });
    h.deps.confirm = async () => { if (change === 'cancel') h.entry.cancel(); return true; };
    const result = await h.entry.registerFile({ alias: '编辑器' }); assert.equal(result.ok, change === 'none');
    assert.equal(h.calls.some(row => row.approved), change === 'none'); assert.equal(h.calls.includes('launch'), false);
  }
});
test('dispatcher cancellation wakes its wait instead of polling indefinitely', async () => {
  const h = host(), controller = new AbortController();
  h.deps.launch = async () => { controller.abort(); return { ok: true }; };
  const dispatcher = createComputerAppDispatcher(h.deps);
  assert.equal((await dispatcher.launchAndWait(h.app, { signal: controller.signal, current: () => !controller.signal.aborted, expiresAtMs: 120000, consumeStep: () => true })).code, 'cancelled');
});

test('multi-instance choice after launch preserves scheduling steps and original deadline', async () => {
  const h = host();
  h.deps.launch = async () => { h.calls.push('launch'); h.tick(4000);
    h.windows.push({ id: 'window:45:0', name: 'editor' }, { id: 'window:46:0', name: 'editor 2' }); return { ok: true }; };
  const result = await h.entry.start(intent()); assert.equal(result.code, 'ambiguous_target');
  h.tick(5000);
  assert.equal((await h.entry.start(intent({ choiceRef: result.choices[0].ref }))).ok, true);
  const executed = h.calls.find(row => row.execute);
  assert.equal(executed.grant.expiresAtMs, 121000); assert.equal(executed.grant.createdAtMs, 1000);
  assert.equal(executed.execute.maxSteps, 8); assert.equal(executed.grant.schedulingSteps, 2);
  assert.equal(h.calls.filter(value => value === 'launch').length, 1);
});

test('choice cannot increase original budget or target a vanished instance by relaunching', async () => {
  for (const change of ['budget', 'window']) {
    const h = host({ running: true }); h.windows.push({ id: 'window:46:0', name: 'editor 2' });
    const result = await h.entry.start(intent()); assert.equal(result.code, 'ambiguous_target');
    if (change === 'window') h.windows.splice(0);
    const reply = await h.entry.start(intent({ choiceRef: result.choices[0].ref, ...(change === 'budget' ? { maxSteps: 40 } : {}) }));
    assert.equal(reply.ok, false); assert.equal(h.calls.includes('launch'), false);
    assert.equal(h.calls.some(row => row.execute), false);
  }
});

test('launch deadline checked during identity scan stops remaining scans, activation and model', async () => {
  const h = host(); let scans = 0;
  h.deps.launch = async () => { h.windows.push({ id: 'window:45:0' }, { id: 'window:46:0' }); return { ok: true }; };
  // 启动等待窗口现为 45 秒（工业界"条件等待 + 宽限时限"）；推进 46 秒模拟越界。
  h.deps.identity = async () => { scans++; h.tick(46000); return identity; };
  const result = await h.entry.start(intent());
  assert.equal(result.code, 'preparation_uncertain'); assert.equal(result.uncertain, true);
  assert.equal(scans, 1); assert.equal(h.calls.includes('activate'), false);
});
