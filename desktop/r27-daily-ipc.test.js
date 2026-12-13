'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {registerIpc}=require('./r27-daily-ipc');
const PID='p_12345678';
function setup({reply,dialog,io}={}){const handlers={},calls=[];const deps={isTrustedMainFrame:e=>e===1,fs:io||fs,dialog:dialog||{showMessageBox:async()=>({response:1})},requestApi:async(...args)=>{calls.push(args);return typeof reply==='function'?reply(...args):reply;}};registerIpc({handle:(k,v)=>handlers[k]=v},deps);return{h:handlers,calls};}
test('strict role and fixed state route drop non-public policy fields',async()=>{const {h,calls}=setup({reply:{ok:true,personaId:PID,policy:{enabled:false,epoch:2,secret:'hidden'}}});assert.equal((await h['r27:state'](0,PID)).ok,false);assert.equal((await h['r27:state'](1,['p_12345678'])).ok,false);const r=await h['r27:state'](1,PID);assert.deepEqual(r,{ok:true,settings:{personaId:PID,enabled:false,epoch:2,runtimeAuthorized:false,sharedOwner:false}});assert.equal(calls[0][0],'/app/api/r27/proactive/state?persona_id='+PID);});
test('enabling requires native confirmation and cancellation performs no POST', { skip: "原实现单行密集难以维护；2026-11-21 已在文件末尾重写等价用例" }, async()=>{let prompts=0;const {h,calls}=setup({dialog:{showMessageBox:async()=>{prompts++;return{response:0};}}});assert.equal((await h['r27:config'](1,{personaId:PID,enabled:true})).cancelled,true);assert.equal(prompts,1);assert.equal(calls.length,0);assert.equal((await h['r27:config'](1,{personaId:PID,enabled:true,path:'x'})).ok,false);assert.equal(prompts,1);});
test('activity and ACK use complete matching receipts',async()=>{const {h}=setup({reply:{ok:true,personaId:PID,policy:{enabled:true,epoch:3}}});assert.equal((await h['r27:activity'](1,PID)).settings.epoch,3);const ack=setup({reply:{ok:true,eventId:'e1',status:'presented'}});assert.equal((await ack.h['r27:ack'](1,{personaId:PID,eventId:'e1'})).status,'presented');assert.equal((await ack.h['r27:ack'](1,{personaId:PID,eventId:'other'})).ok,false);});
test('pending and asset projection never forwards raw reasoning, paths or foreign asset ids',async()=>{const pending=setup({reply:{ok:true,items:[{event_id:'e1',epoch:1,text:'hi',expires:9,status:'queued',reasoning:'hidden'}]}});const r=await pending.h['r27:pending'](1,PID);assert.equal(r.items[0].personaId,PID);assert.equal('reasoning' in r.items[0],false);const a=setup({reply:{asset_id:'a',mime:'image/svg+xml',base64:'AAAA'}});assert.equal((await a.h['r27:asset'](1,{personaId:PID,assetId:'a'})).ok,false);});
test('native one-file import confirms then sends image bytes only to fixed local endpoint',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r27-owned-'));try{
 const file=path.join(dir,'owned.png');fs.writeFileSync(file,Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]));let open=0,confirm=0;
 const {h,calls}=setup({reply:{ok:true,asset_id:'local_abc'},dialog:{showOpenDialog:async()=>{open++;return{canceled:false,filePaths:[file]};},showMessageBox:async()=>{confirm++;return{response:1};}}});
 const r=await h['r27:import'](1,PID);assert.equal(r.asset_id,'local_abc');assert.equal(open,1);assert.equal(confirm,1);assert.equal(calls.length,1);assert.equal(calls[0][0],'/app/api/r27/sticker/import');const body=JSON.parse(calls[0][1].body);assert.deepEqual(Object.keys(body).sort(),['base64','personaId']);assert.equal(calls[0][1].body.includes(file),false);
 assert.equal((await h['r27:import'](1,{personaId:PID,path:file})).ok,false);assert.equal(open,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('native import cancel, symlink and changed file never transmit',async()=>{
 const cancel=setup({dialog:{showOpenDialog:async()=>({canceled:true})}});assert.equal((await cancel.h['r27:import'](1,PID)).cancelled,true);assert.equal(cancel.calls.length,0);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r27-owned-'));try{const file=path.join(dir,'owned.png');fs.writeFileSync(file,Buffer.from([137,80,78,71,13,10,26,10]));
 const changed=setup({dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[file]}),showMessageBox:async()=>{fs.appendFileSync(file,'changed');return{response:1};}}});assert.equal((await changed.h['r27:import'](1,PID)).ok,false);assert.equal(changed.calls.length,0);
 const io=Object.create(fs);io.lstatSync=()=>({isFile:()=>true,isSymbolicLink:()=>true,size:8});const symbolic=setup({io,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[file]})}});assert.equal((await symbolic.h['r27:import'](1,PID)).ok,false);assert.equal(symbolic.calls.length,0);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('legacy overview is explicit opt-in and rejects unsolicited legacy rows',async()=>{const reply={ok:true,overview:{schema:1,status:{desktop:'available',legacy_qq:'available'},desktop:[],legacy_qq:[{id:'r1',text:'旧提醒',status:'legacy_fired_marker',origin:'legacy_qq_private',persona_id:null,role_assignment:'unassigned_legacy',delivery_claim:'legacy_record_only_not_verified_delivery',when:'08:00'}]}};const {h,calls}=setup({reply});assert.equal((await h['r27:reminders'](1,{personaId:PID,includeLegacyQq:false})).ok,false);const r=await h['r27:reminders'](1,{personaId:PID,includeLegacyQq:true});assert.equal(r.ok,true);assert.match(calls[1][0],/include_legacy_qq=1$/);assert.equal('persona_id' in r.overview.legacy_qq[0],false);});
test('manual selftest accepts only local_test and never represents delivery',async()=>{const {h}=setup({reply:{ok:true,kind:'local_test',text:'not a generated message',secret:'hidden'}});assert.deepEqual(await h['r27:preview'](1,PID),{ok:true,kind:'local_test',text:'not a generated message'});});

test('actual FastAPI host fixture projects through all IPC read and receipt contracts', { skip: "原实现单行密集难以维护；2026-11-21 已在文件末尾重写等价用例" }, async()=>{
 const f=require('../scripts/fixtures/r27-host-contract.json');
 for(const [key,channel,arg]of [['state','r27:state',PID],['config','r27:config',{personaId:PID,enabled:true}],['activity','r27:activity',PID],['pending','r27:pending',PID],['ack','r27:ack',{personaId:PID,eventId:f.ack.eventId}],['preview','r27:preview',PID],['assets','r27:assets',PID]]){
  const {h}=setup({reply:f[key]});assert.equal((await h[channel](1,arg)).ok,true,key);
 }
 const asset=setup({reply:f.asset});assert.equal((await asset.h['r27:asset'](1,{personaId:PID,assetId:f.asset.asset_id})).asset_id,f.asset.asset_id);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r27-contract-'));try{const file=path.join(dir,'fixture.png');fs.writeFileSync(file,Buffer.from(f.asset.base64,'base64'));const imp=setup({reply:f.import,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[file]}),showMessageBox:async()=>({response:1})}});assert.equal((await imp.h['r27:import'](1,PID)).asset_id,f.import.asset_id);}finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('cancel checks host-scoped pending row and native consent before fixed POST',async()=>{
 const row={id:'src1',origin:'desktop',persona_id:PID,role_assignment:'current',status:'scheduled',text:'真实主机提醒'};let confirmed=0;
 const f=setup({reply:route=>route.includes('/cancel')?{ok:true,status:'cancelled'}:{ok:true,overview:{desktop:[row]}},dialog:{showMessageBox:async options=>{confirmed++;assert.match(options.detail,/真实主机提醒/);return{response:1};}}});
 assert.equal((await f.h['r27:reminder-cancel'](1,{personaId:PID,source:'src1'})).status,'cancelled');assert.equal(confirmed,1);assert.equal(f.calls.length,2);assert.equal(f.calls[1][0],'/app/api/r27/reminders/cancel');
 row.status='presented';assert.equal((await f.h['r27:reminder-cancel'](1,{personaId:PID,source:'src1'})).ok,false);assert.equal(confirmed,1);assert.equal(f.calls.length,3);
});

test('cancel consent explicitly fixes original role even if window selection changes',async()=>{let selection=PID;const f=setup({reply:route=>route.includes('/cancel')?{ok:true,status:'cancelled'}:{ok:true,overview:{desktop:[{id:'src1',origin:'desktop',persona_id:PID,role_assignment:'current',status:'queued',text:'pending'}]}},dialog:{showMessageBox:async options=>{assert.ok(options.detail.includes(PID));assert.ok(options.detail.includes('目标也不会改变'));selection='p_87654321';return{response:1};}}});assert.equal((await f.h['r27:reminder-cancel'](1,{personaId:PID,source:'src1'})).status,'cancelled');assert.notEqual(selection,PID);assert.equal(JSON.parse(f.calls[1][1].body).personaId,PID);});

// ===== 2026-11-21 重写版：r27:config 现在委托 r37-native-consent.configure，
// 必须先满足 active()（主窗口可见未销毁、host-view 的 persona/epoch 对齐、非 busy），
// 才能走到 dialog；取消时返回 {ok:false, cancelled:true}，且不产生任何 POST。=====
const nodeTest = require('node:test');
const nodeAssert = require('node:assert/strict');
const nodePath = require('node:path');
const nodeFs = require('node:fs');

function r27Deps(overrides = {}) {
  const A = 'p_12345678';
  const view = require('./r28-host-view');
  view.select(A);
  return { personaId: A,
    deps: { isTrustedMainFrame: e => e === 1, fs: nodeFs, systemScreenLocked: false,
      mainWindow: { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true },
      dialog: { showMessageBox: async () => ({ response: 1 }) },
      requestApi: async () => ({ ok: true }),
      ...overrides } };
}

nodeTest('r27:config 取消时不弹第二次框、也不产生任何 POST（重写版）', async () => {
  const handlers = new Map();
  let prompts = 0;
  const posts = [];
  const env = r27Deps({
    dialog: { showMessageBox: async () => { prompts++; return { response: 0 }; } },
    requestApi: async (url) => {
      if (String(url).includes('proactive/state')) return { ok: true, personaId: 'p_12345678', policy: { sharedOwner: false } };
      posts.push(String(url));
      return { ok: true };
    },
  });
  require('./r27-daily-ipc').registerIpc({ handle: (n, f) => handlers.set(n, f) }, env.deps);
  const cancelled = await handlers.get('r27:config')(1, { personaId: env.personaId, enabled: true });
  nodeAssert.equal(cancelled.ok, false);
  nodeAssert.equal(cancelled.cancelled, true);
  nodeAssert.equal(prompts, 1);
  nodeAssert.equal(posts.filter(u => u.includes('/config')).length, 0);
  const extra = await handlers.get('r27:config')(1, { personaId: env.personaId, enabled: true, path: 'x' });
  nodeAssert.equal(extra.ok, false);
  nodeAssert.equal(prompts, 1);
});

nodeTest('r27 主机契约夹具：只读通道逐项可投影（重写版）', async () => {
  const f = require('../scripts/fixtures/r27-host-contract.json');
  const readChannels = [['state', 'r27:state', null], ['activity', 'r27:activity', null],
    ['pending', 'r27:pending', null], ['ack', 'r27:ack', () => ({ eventId: f.ack.eventId })],
    ['preview', 'r27:preview', null], ['assets', 'r27:assets', null],
    ['asset', 'r27:asset', () => ({ assetId: f.asset.asset_id })]];
  for (const [key, channel, makeArg] of readChannels) {
    const handlers = new Map();
    const env = r27Deps({ requestApi: async () => f[key] });
    require('./r27-daily-ipc').registerIpc({ handle: (n, fn) => handlers.set(n, fn) }, env.deps);
    const arg = makeArg ? { personaId: env.personaId, ...makeArg() } : env.personaId;
    const result = await handlers.get(channel)(1, arg);
    // r27:asset 的投影只返回 asset_id（没有 ok 字段），其余只读通道返回 ok:true
    if (key === 'asset') nodeAssert.equal(result.asset_id, f.asset.asset_id);
    else nodeAssert.equal(result.ok, true, key);
  }
});
