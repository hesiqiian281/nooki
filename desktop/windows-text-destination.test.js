'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), crypto = require('node:crypto'), { spawnSync } = require('node:child_process');
const { EventEmitter, getEventListeners } = require('node:events');
const { inspectWindowsTextDestination } = require('./windows-text-destination');
const { createComputerDraftAuthorizer } = require('./computer-draft-authorization');
const filePath = 'D:\\fixture\\待办 & report.txt';
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
function host() {
  let clock = 1000, serial = 0, active = true;
  const child = new EventEmitter(), writes = [], spawns = [], timers = new Map(), controller = new AbortController();
  child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
  child.stdin = new EventEmitter(); child.stdin.end = data => writes.push(JSON.parse(data));
  child.kill = () => { child.killed = true; };
  const h = { child, writes, spawns, timers, controller,
    request: { filePath, expiresAtMs: 101000, signal: controller.signal, current: () => active },
    options: { now: () => clock, platform: 'win32', spawnImpl: (...args) => { spawns.push(args); return child; },
      setTimer: (fn, ms) => { const id = ++serial; timers.set(id, { fn, at: clock + ms }); return id; }, clearTimer: id => timers.delete(id) },
    tick: value => { clock = value; for (const [id, row] of [...timers]) if (row.at <= clock && timers.has(id)) { timers.delete(id); row.fn(); } },
    clock: value => { clock = value; }, deactivate: () => { active = false; } };
  h.evidence = patch => ({ ok: true, operationId: writes[0].operationId, kind: 'new-local-text',
    path: filePath, parentIdentity: hash('pinned-parents'), exists: false, reparse: false, ...patch });
  h.respond = (patch, code = 0) => { child.stdout.emit('data', JSON.stringify(h.evidence(patch))); child.emit('close', code); };
  return h;
}
test('B5b5b destination adapter sends one hidden fixed helper request on stdin, never path/commands in argv', async () => {
  const h = host(), promise = inspectWindowsTextDestination(h.request, h.options);
  assert.equal(h.spawns.length, 1); const [command, args, options] = h.spawns[0];
  assert.equal(command, 'powershell.exe'); assert.equal(options.shell, false); assert.equal(options.windowsHide, true);
  assert.equal(args.includes(filePath), false); assert.equal(args.includes('-Mode'), false);
  assert.ok(args.at(-1).endsWith('windows-text-destination.ps1'));
  assert.deepEqual(Object.keys(h.writes[0]).sort(), ['expiresAtMs', 'filePath', 'operationId']);
  assert.equal(h.writes[0].expiresAtMs, 9000); assert.match(h.writes[0].operationId, /^[a-f0-9]{48}$/);
  h.respond(); const result = await promise;
  assert.ok(Object.isFrozen(result)); assert.equal(result.path, filePath); assert.equal(result.exists, false);
  assert.equal(result.ok, undefined); assert.equal(result.operationId, undefined);
  assert.equal(h.timers.size, 0); assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
  assert.equal(h.child.stdout.listenerCount('data'), 0); assert.equal(h.child.listenerCount('close'), 0);
});
test('B5b5b invalid path, inactive task, missing signal and unsupported platform cause zero helper launches', async () => {
  for (const patch of [{ filePath: 'D:\\x.ps1' }, { filePath: '\\\\server\\x.txt' }, { filePath: 'D:\\x.txt:secret' },
    { expiresAtMs: 1000 }, { expiresAtMs: 601001 }, { expiresAtMs: Infinity }, { current: () => false },
    { current: () => { throw Error('private'); } }, { signal: null }]) {
    const h = host(); assert.equal(await inspectWindowsTextDestination({ ...h.request, ...patch }, h.options), null);
    assert.equal(h.spawns.length, 0);
  }
  const h = host(); h.controller.abort();
  assert.equal(await inspectWindowsTextDestination(h.request, h.options), null);
  assert.equal(await inspectWindowsTextDestination(host().request, { ...h.options, platform: 'linux' }), null);
});
test('B5b5b malformed/private/duplicate/wrong-operation output, existing target and unknown absence never become evidence', async () => {
  for (const mode of ['json', 'duplicate', 'private', 'operation', 'path', 'hash', 'exists', 'unknown', 'reparse', 'exit']) {
    const h = host(), promise = inspectWindowsTextDestination(h.request, h.options);
    const patch = mode === 'private' ? { directoryList: ['private'] } : mode === 'operation' ? { operationId: '0'.repeat(48) }
      : mode === 'path' ? { path: 'D:\\fixture\\other.txt' } : mode === 'hash' ? { parentIdentity: '' }
        : mode === 'exists' ? { exists: true } : mode === 'unknown' ? { exists: null } : mode === 'reparse' ? { reparse: true } : {};
    let output = JSON.stringify(h.evidence(patch)); if (mode === 'json') output = 'private failure'; if (mode === 'duplicate') output += '\n' + output;
    h.child.stdout.emit('data', output); h.child.emit('close', mode === 'exit' ? 1 : 0);
    assert.equal(await promise, null, mode); assert.equal(h.timers.size, 0);
  }
});
test('B5b5b cancel, 8-second deadline, output cap and child errors clean up and kill only the private helper without retry', async () => {
  for (const mode of ['abort', 'timer', 'output', 'stdin', 'stdout', 'process']) {
    const h = host(), promise = inspectWindowsTextDestination(h.request, h.options);
    if (mode === 'abort') h.controller.abort(); if (mode === 'timer') h.tick(9000);
    if (mode === 'output') h.child.stdout.emit('data', 'x'.repeat(16385));
    if (['stdin', 'stdout'].includes(mode)) h.child[mode].emit('error', Error('private'));
    if (mode === 'process') h.child.emit('error', Error('private'));
    assert.equal(await promise, null); assert.equal(h.child.killed, true); assert.equal(h.spawns.length, 1);
    assert.equal(h.timers.size, 0); assert.equal(getEventListeners(h.controller.signal, 'abort').length, 0);
    h.respond(); h.child.emit('error', Error('late')); h.child.stdout.emit('error', Error('late')); h.child.stdin.emit('error', Error('late'));
  }
});
test('B5b5b original wall clock/scope changes reject even if timer has not dispatched, and dependencies throwing do not retry', async () => {
  for (const mode of ['clock', 'scope', 'kill', 'write', 'spawn']) {
    const h = host();
    if (mode === 'write') h.child.stdin.end = () => { throw Error('private'); };
    if (mode === 'spawn') h.options.spawnImpl = () => { h.spawns.push('failed'); throw Error('private'); };
    if (mode === 'kill') h.child.kill = () => { throw Error('private'); };
    const promise = inspectWindowsTextDestination(h.request, h.options);
    if (mode === 'clock') h.clock(9000); if (mode === 'scope') h.deactivate();
    if (mode === 'kill') h.controller.abort(); else if (!['write', 'spawn'].includes(mode)) h.respond();
    assert.equal(await promise, null, mode); assert.equal(h.spawns.length, 1); assert.equal(h.timers.size, 0);
  }
});
test('B5b5b segmented UTF-8 output is buffered until close; chunks never renew the original shorter deadline', async () => {
  for (const expire of [false, true]) {
    const h = host(); h.request.expiresAtMs = 1050;
    const pending = inspectWindowsTextDestination(h.request, h.options), output = JSON.stringify(h.evidence());
    assert.equal(h.writes[0].expiresAtMs, 1050);
    h.child.stdout.emit('data', output.slice(0, 80)); h.clock(1049);
    h.child.stdout.emit('data', output.slice(80));
    if (expire) h.tick(1050); h.child.emit('close', 0);
    assert.equal(Boolean(await pending), !expire); assert.equal(h.timers.size, 0);
  }
});

// Compile the ACTUAL C# probe with all five P/Invokes replaced by managed fake
// metadata APIs. Fake handles have ownsHandle:false and cannot close a real OS
// handle. No real directory/file is opened or modified by this fixture.
let nativeResult;
function nativeFixture() {
  if (nativeResult) return nativeResult;
  let source = fs.readFileSync(require.resolve('./windows-text-destination.ps1'), 'utf8').match(/Add-Type -TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@/)[1];
  const fake = String.raw`
  public static int Mode,FakeError,AbsentCalls,OpenCalls; static long Next;
  public static List<SafeFileHandle> Handles=new List<SafeFileHandle>();
  static Dictionary<long,string> Names=new Dictionary<long,string>();
  public static void Reset(int mode) { Mode=mode;FakeError=0;AbsentCalls=0;OpenCalls=0;Next=10;Handles.Clear();Names.Clear(); }
  static SafeFileHandle FakeOpen(string name,uint access,uint share,uint creation,uint flags) {
    if(access!=0x80u || creation!=3u || flags!=0x02200000u) throw new Exception("fixture_write_forbidden");
    string p=name.Substring(4); bool target=p.EndsWith(".txt");
    if(share!=(target?7u:3u)) throw new Exception("fixture_share_invalid");
    OpenCalls++;
    if(target) { AbsentCalls++; if(Mode!=1 && !(Mode==14 && AbsentCalls>1)) {
      FakeError=Mode==2?5:Mode==3?3:2; var missing=new SafeFileHandle(new IntPtr(-1),false);Handles.Add(missing);return missing; } }
    if(Mode==15 && p.TrimEnd('\\')!=@"D:") { FakeError=5;var missing=new SafeFileHandle(new IntPtr(-1),false);Handles.Add(missing);return missing; }
    var h=new SafeFileHandle(new IntPtr(++Next),false);Handles.Add(h);Names[h.DangerousGetHandle().ToInt64()]=p; return h;
  }
  static bool FakeInfo(SafeFileHandle h,out FILE_INFO info) {
    info=new FILE_INFO(); if(Mode==7) return false; string p=Names[h.DangerousGetHandle().ToInt64()]; bool child=p.TrimEnd('\\')!=@"D:";
    info.attributes=Mode==16?0u:0x10u; if(Mode==4 && child) info.attributes|=0x400;
    info.volume=23;info.indexLow=Mode==8?0u:child?2u:1u;
    if(Mode==5 && child && AbsentCalls>0) info.indexLow=99;
    if(Mode==18 && child && h.DangerousGetHandle().ToInt64()>12) info.indexLow=99;
    info.creation.dwLowDateTime=1; if(Mode==19 && child) info.creation.dwLowDateTime=2;
    return true;
  }
  static uint FakeFinal(SafeFileHandle h,StringBuilder name) {
    if(Mode==9) return 4096; if(Mode==17) return 0; string p=Names[h.DangerousGetHandle().ToInt64()];
    name.Append(Mode==6?@"\\?\D:\else":@"\\?\"+p);return (uint)name.Length;
  }
  static bool FakeVolume(out uint serial,out uint limit,out uint flags,StringBuilder system) {
    serial=Mode==13 && AbsentCalls>0?99u:23u;limit=255;flags=0;system.Append(Mode==12?"ReFS":"NTFS");return true;
  }
`;
  let imports = 0;
  source = source.replace(/\[DllImport\([^\r\n]*?\)\]\s+static extern ([\s\S]*?);/g, (_row, signature) => {
    imports++; const sig = signature.replace(/\s+/g, ' ').trim(); let body;
    if (sig.startsWith('SafeFileHandle CreateFileW')) body = 'return FakeOpen(name,access,share,creation,flags);';
    else if (sig.startsWith('bool GetFileInformationByHandle')) body = 'return FakeInfo(file,out info);';
    else if (sig.startsWith('uint GetFinalPathNameByHandleW')) body = 'return FakeFinal(file,name);';
    else if (sig.startsWith('uint GetDriveTypeW')) body = 'return Mode==10?4u:Mode==11 && AbsentCalls>0?2u:3u;';
    else if (sig.startsWith('bool GetVolumeInformationByHandleW')) body = 'return FakeVolume(out serial,out componentLimit,out flags,system);';
    else throw Error('unexpected native import');
    return `static ${sig} { ${body} }`;
  });
  assert.equal(imports, 5); assert.doesNotMatch(source, /DllImport|\bextern\b/);
  assert.equal((source.match(/Marshal.GetLastWin32Error\(\)/g) || []).length, 1);
  source = source.replace('Marshal.GetLastWin32Error()', 'FakeError').replace('public static class WhaleTextDestination {', `public static class WhaleTextDestination {\n${fake}`);
  const driver = String.raw`
$rows=@(0..19 | ForEach-Object {
  [WhaleTextDestination]::Reset($_); $digest=''; $probeFailure=''
  try { $digest=[WhaleTextDestination]::Inspect('D:\fixture\note.txt',[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+8000) }
  catch { $probeFailure=$_.Exception.GetBaseException().Message }
  @{mode=$_;digest=$digest;error=$probeFailure;closed=@([WhaleTextDestination]::Handles | Where-Object { -not $_.IsClosed }).Count -eq 0;opens=[WhaleTextDestination]::OpenCalls;absent=[WhaleTextDestination]::AbsentCalls}
})
[WhaleTextDestination]::Reset(0);$expired=''
try { $null=[WhaleTextDestination]::Inspect('D:\fixture\note.txt',[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-1) } catch { $expired=$_.Exception.GetBaseException().Message }
$paths=@('D:\fixture\note.txt','D:\fixture\待办 & report.txt','D:\x.ps1','D:\NUL.txt','D:\x.txt:stream','D:\a\..\x.txt','\\server\x.txt','D:\conin$.txt',('D:\'+(('a\'*65))+'note.txt'))
$valid=@($paths | ForEach-Object { try { $null=[WhaleTextDestination]::NormalizePath($_);$true } catch { $false } })
@{rows=$rows;expired=$expired;expiredOpens=[WhaleTextDestination]::OpenCalls;valid=$valid} | ConvertTo-Json -Depth 5 -Compress
`;
  // JS String.raw preserves C#/PowerShell Windows backslashes in the driver.
  const ps = `$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\nAdd-Type -TypeDefinition @'\n${source}\n'@\n${driver}`;
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const result = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(reader,'utf16le').toString('base64')],
    { input: ps, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 });
  assert.equal(result.status, 0, result.error?.message || result.stderr); nativeResult = JSON.parse(result.stdout.trim()); return nativeResult;
}
test('B5b5b actual C# fake-kernel inspection binds parent identities, repeats absence and disposes all handles', () => {
  const result = nativeFixture();
  const good = result.rows[0]; assert.match(good.digest, /^[a-f0-9]{64}$/); assert.equal(good.error, '');
  assert.equal(good.absent, 2); assert.equal(good.opens, 6);
  for (const row of result.rows) assert.equal(row.closed, true, `mode ${row.mode}`);
  assert.match(result.rows[19].digest, /^[a-f0-9]{64}$/); assert.notEqual(result.rows[19].digest, good.digest);
});
test('B5b5b actual C# refuses access/parent errors, reparse, replacement, aliases, unknown volumes and late file creation', () => {
  const result = nativeFixture();
  for (const row of result.rows.slice(1, 19)) { assert.equal(row.digest, '', `mode ${row.mode}`); assert.ok(row.error, `mode ${row.mode}`); }
  assert.equal(result.expired, 'deadline'); assert.equal(result.expiredOpens, 0);
  assert.deepEqual(result.valid, [true, true, false, false, false, false, false, false, false]);
});
test('A3b native helper is metadata-only and externally packaged, with sole main read-only caller and no preload grant/input entry', () => {
  const source = fs.readFileSync(require.resolve('./windows-text-destination.ps1'), 'utf8');
  assert.doesNotMatch(source, /[^\x00-\x7f]/, 'ASCII script avoids Windows PowerShell no-BOM encoding drift');
  assert.doesNotMatch(source, /SendInput|user32|CreateProcess|ShellExecute|Start-Process|Invoke-Expression|WriteFile|DeleteFile|MoveFile|SetFileInformation|FileStream|WriteAll|ReadAll|Get-ChildItem|GENERIC_WRITE/);
  assert.equal((source.match(/CreateFileW\(@"\\\\\?\\"\+path,0x80u,[37]u,IntPtr.Zero,3u,0x02200000u,IntPtr.Zero\)/g) || []).length, 2);
  assert.match(source, /if\(!invalid \|\| error!=2\)/); assert.match(source, /system.ToString\(\)!="NTFS"/);
  assert.match(source, /parts.Length>64/); assert.match(source, /text.Length>=8192/);
  const main = fs.readFileSync(require.resolve('./main'), 'utf8');
  assert.match(main, /inspectDestination: args => inspectWindowsTextDestination\(args, \{ scriptPath: helperPath\('windows-text-destination.ps1'\) \}\)/);
  assert.doesNotMatch(fs.readFileSync(require.resolve('./preload'), 'utf8'), /inspectWindowsTextDestination|windows-text-destination/);
  const host = fs.readFileSync(require.resolve('./computer-owned-draft-host'), 'utf8');
  assert.doesNotMatch(host, /writeFile|appendFile|SendInput/);
  assert.match(host, /appendModel: \(request, options\) => row.store.appendModel\(request, options\)/);
  assert.match(host, /createComputerOwnedDraftPublisher/);
  assert.ok(require('../package.json').build.extraResources.some(row => row.from === 'desktop/windows-text-destination.ps1' && row.to === row.from));
});
test('B5b5b fake native destination evidence connects to B5b5a precise consent, changed parents still refuse handoff', async () => {
  const controller = new AbortController(), state = { active: true, taskRef: 'a'.repeat(48), appRef: 'b'.repeat(48),
    policyRevision: 'c'.repeat(48), recipientRevision: 'd'.repeat(64), generation: 1, snapshotToken: 'e'.repeat(48) };
  let parentIdentity = hash('first');
  const evidence = { rootHandle: '11', processId: 123, editorHandle: '12', documentId: '14', path: null, readOnly: false,
    codePage: 65001, modified: false, textSha256: hash(''), utf8Bytes: 0, utf16Length: 0 };
  const auth = await createComputerDraftAuthorizer({ creation: { taskRef: state.taskRef, appRef: state.appRef, creationRef: 'f'.repeat(48),
    rootHandle: '11', processId: 123, editorHandle: '12', documentId: '14', previousDocumentId: '13' },
    signal: controller.signal, expiresAtMs: 101000, now: () => 1000, getContext: () => state,
    verifyDraftScope: async () => true, readDraft: async () => evidence, confirm: async () => true,
    inspectDestination: async (filePath, { signal }) => {
      const h = host(); const pending = inspectWindowsTextDestination({ filePath, signal, expiresAtMs: 101000, current: () => state.active }, h.options);
      h.respond({ parentIdentity }); return pending;
    } });
  const row = await auth.prepareDestination(filePath), request = { saveRef: row.saveRef, requestId: '1'.repeat(48),
    appRef: state.appRef, generation: state.generation, snapshotToken: state.snapshotToken };
  const grant = await auth.authorize(request); assert.ok(grant); parentIdentity = hash('replaced');
  assert.equal(await auth.take(grant, request), null); assert.equal(await auth.take(grant, request), null); auth.revoke();
});
