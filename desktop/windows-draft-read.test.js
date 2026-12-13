'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), crypto = require('node:crypto');
const { EventEmitter, getEventListeners } = require('node:events');
const { spawnSync } = require('node:child_process');
const { readWindowsDraft } = require('./windows-draft-read');
const { createComputerDraftAuthorizer } = require('./computer-draft-authorization');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function host() {
  let clock = 1000, active = true, serial = 0;
  const controller = new AbortController(), timers = new Map(), writes = [], spawns = [], written = defer();
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
  child.stdin = new EventEmitter(); child.stdin.end = data => { writes.push(JSON.parse(data)); written.resolve(); };
  child.kill = () => { child.killed = true; };
  const creation = { taskRef: 'a'.repeat(48), appRef: 'b'.repeat(48), creationRef: 'c'.repeat(48),
    rootHandle: '11', processId: 123, editorHandle: '12', documentId: '14', previousDocumentId: '13' };
  const h = { child, timers, writes, spawns, written, controller, verifies: 0, onVerify: null,
    request: { creation, root: { handle: '11', processId: 123, runtimeId: [42,11], title: 'new 1 - Notepad++' },
      identity: { processId: 123, processStarted: '133000000000000000' }, editorRuntimeId: [42,12], expiresAtMs: 101000,
      signal: controller.signal, current: () => active,
      verifyCreation: (receipt, args) => { h.verifies++; assert.ok(Object.isFrozen(receipt));
        assert.ok(args.signal instanceof AbortSignal); return h.onVerify ? h.onVerify(receipt, args.signal) : true; } },
    options: { platform: 'win32', now: () => clock, spawnImpl: (...args) => { spawns.push(args); return child; },
      setTimer: (fn, ms) => { const id = ++serial; timers.set(id, { fn, at: clock+ms }); return id; }, clearTimer: id => timers.delete(id) },
    tick: time => { clock = time; for (const [id,row] of [...timers]) if (row.at <= clock && timers.has(id)) { timers.delete(id); row.fn(); } },
    clock: time => { clock = time; }, deactivate: () => { active = false; } };
  h.row = (patch = {}, text = '') => ({ ok: true, operationId: writes[0].operationId,
    rootHandle: '11', processId: 123, editorHandle: '12', documentId: '14', readOnly: false,
    codePage: 65001, modified: text !== '', textSha256: hash(text), utf8Bytes: Buffer.byteLength(text), utf16Length: text.length, ...patch });
  h.respond = (patch, text, code = 0) => { child.stdout.emit('data', JSON.stringify(h.row(patch, text))); child.emit('close', code); };
  h.clean = () => { assert.equal(timers.size, 0); assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.equal(child.stdout.listenerCount('data'), 0); assert.equal(child.listenerCount('close'), 0); };
  return h;
}

test('B5b5c private draft reader verifies creation before/after fixed hidden getter helper, returns no body/title/runtime or grant', async () => {
  for (const text of ['', '今天整理资料😀']) {
    const h = host(), pending = readWindowsDraft(h.request, h.options); await h.written.promise;
    assert.equal(h.verifies, 1); assert.equal(h.spawns.length, 1);
    const [exe, argv, opts] = h.spawns[0]; assert.equal(exe,'powershell.exe'); assert.equal(opts.shell,false); assert.equal(opts.windowsHide,true);
    assert.ok(argv.at(-1).endsWith('windows-draft-read.ps1')); assert.equal(argv.includes(h.request.root.title),false);
    assert.equal(Object.keys(h.writes[0]).length,10); assert.equal(h.writes[0].expiresAtMs,9000);
    assert.equal(h.writes[0].creationRef,undefined); assert.equal(h.writes[0].taskRef,undefined);
    h.respond({},text); const row = await pending; assert.equal(h.verifies,2); assert.ok(Object.isFrozen(row));
    assert.equal(row.path,null); assert.equal(row.readOnly,false); assert.equal(row.textSha256,hash(text));
    assert.equal(row.utf16Length,text.length); assert.equal(row.ok,undefined); assert.equal(row.operationId,undefined);
    assert.equal(row.body,undefined); h.clean();
  }
});

test('B5b5c missing trusted creation/scope/identity and invalid receipts reject before ANY helper starts', async () => {
  for (const mutate of [r => delete r.verifyCreation, r => r.current = () => false, r => r.signal = null,
    r => r.creation.creationRef = '', r => r.creation.new = true, r => r.creation.documentId = '13',
    r => r.creation.rootHandle = 11, r => r.creation.editorHandle = '11', r => r.root.processId = 124,
    r => r.identity.processStarted = 'x', r => r.editorRuntimeId = [], r => r.root.runtimeId = [2147483648],
    r => r.root.title = 'private\n', r => r.expiresAtMs = 1000, r => r.expiresAtMs = 601001,
    r => r.signal = AbortSignal.abort()]) {
    const h = host(); mutate(h.request); assert.equal(await readWindowsDraft(h.request,h.options),null); assert.equal(h.spawns.length,0); h.clean();
  }
  const h = host(); assert.equal(await readWindowsDraft(h.request,{...h.options,platform:'linux'}),null);
});

test('B5b5c title/blank buffer alone never substitutes for strict true creation verification', async () => {
  for (const accepted of [false, null, { approved:true }, 'true']) {
    const h = host(); h.onVerify = () => accepted;
    assert.equal(await readWindowsDraft(h.request,h.options),null); assert.equal(h.spawns.length,0); h.clean();
  }
  const h = host(); h.onVerify = () => { throw Error('private'); };
  assert.equal(await readWindowsDraft(h.request,h.options),null); assert.equal(h.spawns.length,0); h.clean();
});

test('B5b5c identity/body/path/readonly/codepage/malformed/output errors reject without leaking native output', async () => {
  for (const mode of ['root','pid','editor','doc','op','path','body','readonly','code','hash','length','json','duplicate','exit']) {
    const h = host(), pending = readWindowsDraft(h.request,h.options); await h.written.promise;
    const patch = mode==='root'?{rootHandle:'99'}:mode==='pid'?{processId:124}:mode==='editor'?{editorHandle:'99'}
      :mode==='doc'?{documentId:'99'}:mode==='op'?{operationId:'f'.repeat(48)}:mode==='path'?{path:null}
        :mode==='body'?{text:'private'}:mode==='readonly'?{readOnly:true}:mode==='code'?{codePage:936}
          :mode==='hash'?{textSha256:'private'}:mode==='length'?{utf16Length:1}:{};
    let output=JSON.stringify(h.row(patch)); if(mode==='json') output='private'; if(mode==='duplicate') output+='\n'+output;
    h.child.stdout.emit('data',output); h.child.emit('close',mode==='exit'?1:0);
    assert.equal(await pending,null,mode); assert.equal(h.verifies,1); h.clean();
  }
});

test('B5b5c caller mutation after first await cannot rebind pinned receipt, runtime or helper payload', async () => {
  const h=host(), entered=defer(), accepted=defer(); h.onVerify=()=> { entered.resolve(); return accepted.promise; };
  const pending=readWindowsDraft(h.request,h.options); await entered.promise;
  h.request.creation.documentId='99'; h.request.root.runtimeId[0]=999; h.request.editorRuntimeId[0]=999;
  h.request.identity.processStarted='199000000000000000'; h.request.root.title='other';
  accepted.resolve(true); await h.written.promise;
  assert.equal(h.writes[0].documentId,'14'); assert.deepEqual(h.writes[0].rootRuntimeId,[42,11]);
  assert.deepEqual(h.writes[0].editorRuntimeId,[42,12]); assert.equal(h.writes[0].processStarted,'133000000000000000');
  h.respond(); assert.equal((await pending).documentId,'14'); h.clean();
});

test('B5b5c creation invalidation at final verification and inactive task cannot adopt an otherwise valid frame', async () => {
  for (const mode of ['verify','scope','clock']) {
    const h=host(); if(mode==='verify') h.onVerify=()=>h.verifies===1;
    const pending=readWindowsDraft(h.request,h.options); await h.written.promise;
    if(mode==='scope') h.deactivate(); if(mode==='clock') h.clock(9000);
    h.respond(); assert.equal(await pending,null); h.clean();
  }
});

test('B5b5c cancelled/stalled verification obeys original deadline, with no launch and no late resurrection', async () => {
  for (const mode of ['cancel','timeout']) {
    const h=host(), entered=defer(), late=defer(); h.onVerify=()=>{entered.resolve();return late.promise;};
    const pending=readWindowsDraft(h.request,h.options); await entered.promise;
    if(mode==='cancel') h.controller.abort(); else h.tick(9000);
    assert.equal(await pending,null); late.resolve(true); await Promise.resolve(); assert.equal(h.spawns.length,0); h.clean();
  }
});

test('B5b5c native cancellation/errors/cap cleanup and kill ONLY helper; no retry or late adoption', async () => {
  for(const mode of ['cancel','timeout','cap','stdin','stdout','process']) {
    const h=host(), pending=readWindowsDraft(h.request,h.options); await h.written.promise;
    if(mode==='cancel') h.controller.abort(); if(mode==='timeout') h.tick(9000);
    if(mode==='cap') h.child.stdout.emit('data','x'.repeat(16385));
    if(['stdin','stdout'].includes(mode)) h.child[mode].emit('error',Error('private'));
    if(mode==='process') h.child.emit('error',Error('private'));
    assert.equal(await pending,null,mode); assert.equal(h.child.killed,true); assert.equal(h.spawns.length,1); h.clean();
    h.respond(); h.child.emit('error',Error('late')); h.child.stdout.emit('error',Error('late')); h.child.stdin.emit('error',Error('late'));
  }
});

test('B5b5c cancellation while final creation verification ignores abort cannot release late evidence', async () => {
  const h=host(), entered=defer(), late=defer();
  h.onVerify=()=> { if(h.verifies===1) return true; entered.resolve();return late.promise; };
  const pending=readWindowsDraft(h.request,h.options);await h.written.promise;h.respond();await entered.promise;
  assert.equal(h.child.killed,undefined);h.controller.abort();assert.equal(await pending,null);h.clean();
  late.resolve(true);await Promise.resolve();assert.equal(h.spawns.length,1);h.clean();
});

test('B5b5c segmented output never extends a shorter original deadline; spawn/write/kill failures remain bounded', async () => {
  const h=host(); h.request.expiresAtMs=1050;
  const pending=readWindowsDraft(h.request,h.options); await h.written.promise; const text=JSON.stringify(h.row());
  assert.equal(h.writes[0].expiresAtMs,1050); h.child.stdout.emit('data',text.slice(0,50)); h.clock(1049);
  h.child.stdout.emit('data',text.slice(50)); h.tick(1050); h.child.emit('close',0);
  assert.equal(await pending,null); h.clean();
  for(const mode of ['spawn','write','kill']) {
    const j=host(); if(mode==='spawn') j.options.spawnImpl=()=>{throw Error('private');};
    if(mode==='write') j.child.stdin.end=()=>{j.written.resolve();throw Error('private');};
    if(mode==='kill') j.child.kill=()=>{j.child.killed=true;throw Error('private');};
    const result=readWindowsDraft(j.request,j.options);
    if(mode==='kill') { await j.written.promise; j.controller.abort(); }
    assert.equal(await result,null); j.clean();
  }
});

let fixture;
function fakeNative() {
  if(fixture) return fixture;
  let source=fs.readFileSync(require.resolve('./windows-draft-read.ps1'),'utf8').match(/Add-Type -TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@/)[1];
  const fake=String.raw`
  public static int Mode,Docs,Mods,Bytes,Texts,Calls;
  public static void Reset(int mode) { Mode=mode;Docs=Mods=Bytes=Texts=Calls=0; }
  static string Body() { return Mode==0?"":Mode==12?"\uD800":Mode==1?"\u4ECA\u5929\uD83D\uDE00":Mode==14 && Texts>1?"xyz":"abc"; }
  static IntPtr FakeScalar(uint message,out UIntPtr result) {
    Calls++; ulong value=0; if(message==2357) { Docs++;value=Mode==4?99u:Mode==9 && Docs>1?99u:14u; }
    if(message==2006) { Bytes++;value=Mode==5?1048577u:Mode==11 && Bytes>1?4u:Mode==12?3u:(ulong)Encoding.UTF8.GetByteCount(Body()); }
    if(message==14) value=(ulong)Body().Length;
    if(message==2137) value=Mode==3?936u:65001u;
    if(message==2140) value=Mode==2?1u:0u;
    if(message==2159) { Mods++; value=Mode==0?0u:Mode==10 && Mods>1?0u:1u; }
    result=new UIntPtr(value);return Mode==7?IntPtr.Zero:new IntPtr(1);
  }
  static IntPtr FakeText(StringBuilder text,UIntPtr size,out UIntPtr copied) {
    Calls++; Texts++;string body=Body();if(size.ToUInt64()!=(ulong)body.Length+1) throw new Exception("fixture_capacity");
    text.Append(body);copied=new UIntPtr(Mode==6?99u:Mode==13?2u:(ulong)body.Length);return Mode==8?IntPtr.Zero:new IntPtr(1);
  }
`;
  let imports=0;
  source=source.replace(/\[DllImport\([^\r\n]*?\)\]\s+(?:public )?static extern ([\s\S]*?);/g,(_row,signature)=> {
    imports++;const sig=signature.replace(/\s+/g,' ').trim();let body='throw new Exception("native_forbidden");';
    if(sig.startsWith('IntPtr ScalarMessage')) body='if(flags!=0x23 || ms!=250 || wp!=UIntPtr.Zero || lp!=IntPtr.Zero) throw new Exception("fixture_bad_getter");return FakeScalar(message,out result);';
    if(sig.startsWith('IntPtr TextMessage')) body='if(message!=13 || flags!=0x23 || ms!=250) throw new Exception("fixture_bad_text");return FakeText(lp,wp,out result);';
    return `public static ${sig} { ${body} }`;
  });
  assert.equal(imports,15); assert.doesNotMatch(source,/DllImport|\bextern\b/);
  source=source.replace('public static class WhaleDraftRead {',`public static class WhaleDraftRead {\n${fake}`);
  const driver=String.raw`
$rows=@(0..14 | ForEach-Object {
  [WhaleDraftRead]::Reset($_); $first=$null;$second=$null;$failure=''
  try { $deadline=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+8000
    $first=[WhaleDraftRead]::Evidence([IntPtr]12,14,$deadline)
    $second=[WhaleDraftRead]::Evidence([IntPtr]12,14,$deadline)
    if(($first -join '|') -cne ($second -join '|')) { throw 'document_changed' }
  } catch { $failure=$_.Exception.GetBaseException().Message }
  @{mode=$_;first=$first;second=$second;error=$failure}
})
[WhaleDraftRead]::Reset(0);$expired='';$denied='';$native=''
try {$null=[WhaleDraftRead]::Evidence([IntPtr]12,14,1)} catch {$expired=$_.Exception.GetBaseException().Message}
$calls=[WhaleDraftRead]::Calls
try {$null=[WhaleDraftRead]::ReadScalar([IntPtr]12,2181)} catch {$denied=$_.Exception.GetBaseException().Message}
try {$null=[WhaleDraftRead]::DefaultDesktop()} catch {$native=$_.Exception.GetBaseException().Message}
@{rows=$rows;expired=$expired;expiredCalls=$calls;denied=$denied;native=$native} | ConvertTo-Json -Depth 6 -Compress
`;
  const ps=`$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\nAdd-Type -TypeDefinition @'\n${source}\n'@\n${driver}`;
  const reader="$ErrorActionPreference='Stop'; $r=[IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.UTF8Encoding]::new($false,$true)); Invoke-Expression ($r.ReadToEnd())";
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(reader,'utf16le').toString('base64')],
    {input:ps,encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:256*1024});
  assert.equal(result.status,0,result.stderr||result.stdout); fixture=JSON.parse(result.stdout.trim());return fixture;
}

test('B5b5c actual C# draft digest runs with ALL native imports removed: empty and Unicode modified buffers',()=> {
  const value=fakeNative(); for(const [mode,text] of [[0,''],[1,'今天😀']]) {
    const row=value.rows[mode];assert.equal(row.error,'');assert.equal(row.first[0],'14');assert.equal(row.first[1],hash(text));
    assert.equal(Number(row.first[2]),Buffer.byteLength(text));assert.equal(Number(row.first[3]),text.length);
    assert.equal(row.first[4],mode===0?'0':'1');assert.deepEqual(row.first,row.second);
  }
});

test('B5b5c fake native denies identity/size/UTF-8/readonly/getter failures, changes and same-length text edits',()=> {
  const value=fakeNative();for(let mode=2;mode<=14;mode++) assert.notEqual(value.rows[mode].error,'',String(mode));
  assert.equal(value.expired,'deadline');assert.equal(value.expiredCalls,0);assert.equal(value.denied,'message_denied');assert.equal(value.native,'native_forbidden');
});

test('B5b5c helper has no write/input/path APIs; original read-only document helper and production capabilities unchanged',()=> {
  const src=fs.readFileSync(require.resolve('./windows-draft-read.ps1'),'utf8');assert.ok([...src].every(c=>c.charCodeAt(0)<128));
  for(const re of [/SendInput/,/SetForegroundWindow/,/WriteProcessMemory/,/ReadProcessMemory/,/VirtualAllocEx/,/WM_SETTEXT/,/ShellExecute/,/Start-Process/,/CreateFile/,/Invoke-Expression/]) assert.doesNotMatch(src,re);
  assert.match(src,/message!=14 && message!=2006 && message!=2137 && message!=2140 && message!=2159 && message!=2357/);
  assert.match(src,/ReadScalar\(editor,2140\)!=0/);assert.match(src,/Assert-DraftRoot[\s\S]*\$first=[\s\S]*\$second=[\s\S]*Assert-DraftRoot/);
  assert.match(src,/process\.StartTime/);assert.match(src,/editorElement.GetRuntimeId/);
  assert.match(fs.readFileSync(require.resolve('./windows-document-read.ps1'),'utf8'),/ReadScalar\(editor,2140\)!=1/);
  for(const name of ['./main.js','./preload.js']) assert.doesNotMatch(fs.readFileSync(require.resolve(name),'utf8'),/require\(['"]\.\/windows-draft-read['"]\)/);
  assert.ok(require('../package.json').build.extraResources.some(r=>r.from==='desktop/windows-draft-read.ps1'&&r.to===r.from));
});

test('B5b5c fake reader evidence feeds B5b5a only through verified creation; no native input/save follows',async()=> {
  const base=host(), state={active:true,taskRef:base.request.creation.taskRef,appRef:base.request.creation.appRef,
    policyRevision:'d'.repeat(48),recipientRevision:'e'.repeat(64),generation:1,snapshotToken:'f'.repeat(48)};
  let body='', reads=0;
  const auth=await createComputerDraftAuthorizer({creation:base.request.creation,expiresAtMs:101000,signal:base.controller.signal,
    getContext:()=>state,now:base.options.now,setTimer:base.options.setTimer,clearTimer:base.options.clearTimer,
    verifyDraftScope:()=>true,readDraft:async()=> {
      reads++; const h=host(); const result=readWindowsDraft(h.request,h.options); await h.written.promise;h.respond({},body);const row=await result;h.clean();return row;
    },inspectDestination:()=>({kind:'new-local-text',path:'D:\\fixture\\note.txt',parentIdentity:hash('parent'),exists:false,reparse:false}),confirm:()=>true});
  assert.ok(auth);body='任务草稿';const draft=await auth.checkDraft();assert.equal(draft.textSha256,hash(body));
  const ref=await auth.prepareDestination('D:\\fixture\\note.txt');assert.deepEqual(Object.keys(ref).sort(),['kind','saveRef']);assert.ok(reads>=3);
  auth.revoke();base.clean();
});
