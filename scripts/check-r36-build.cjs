'use strict';
// Real packaged ASAR IPC consumes a receipt from the actual mounted Python
// route (ASGI, synthetic authentication). No hand-written happy-path backend.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),Module=require('node:module'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),evidence=path.join(root,'.runtime-cache/r36-build-identity-20261113');
const args=process.argv.slice(2);assert(args.length<=1&&args.every(a=>['--baseline','--stage'].includes(a)));
const staged=args.includes('--stage');
const baseline=args.includes('--baseline'),name=baseline?'candidate-ph1-r35-shared-settings':'candidate-ph1-r36-build-identity';
const candidate=path.join(root,'.runtime-cache/companion-ph1',name),stage=path.join(candidate,'stage/app'),archive=path.join(candidate,'bundle/win-unpacked/resources/app.asar');
const phase=baseline?'baseline':staged?'stage':'candidate';
const captures=fs.readFileSync(path.join(evidence,(baseline?'baseline':'candidate')+'-routes.log'),'utf8').split(/\r?\n/).filter(l=>l.startsWith('{"kind": "r36-build-capture"')).map(l=>JSON.parse(l));
assert.equal(captures.length,1);const capture=captures[0];assert.equal(capture.actualPackagedMount,true);assert.equal(capture.routeCount,1);assert.equal(capture.anonymousStatus,401);assert.equal(capture.nonLoopbackStatus,401);
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const extract=n=>staged?fs.readFileSync(path.join(stage,n)):asar.extractFile(archive,n.split('/').join(path.sep));
for(const n of ['desktop/r28-daily-ipc.js','package.json'])assert.equal(hash(extract(n)),hash(fs.readFileSync(path.join(stage,n))));
const metadata=JSON.parse(extract('package.json').toString('utf8'));
const ipcSource=extract('desktop/r28-daily-ipc.js').toString('utf8');
const compiled=new Module(path.join(stage,'desktop/r28-daily-ipc.js'),module);compiled.filename=path.join(stage,'desktop/r28-daily-ipc.js');compiled.paths=module.paths;compiled._compile(ipcSource,compiled.filename);
function setup(reply=capture.response){
 const handlers=new Map(),calls=[];let visible=true,destroyed=false;
 compiled.exports.registerIpc({handle:(n,f)=>handlers.set(n,f)},{hostToken:'synthetic-host-token',view:{current:()=>({personaId:'p_12345678',epoch:1,busy:false})},
   mainWindow:{isVisible:()=>visible,isDestroyed:()=>destroyed},isTrustedMainFrame:e=>e===1,
   requestApi:async(route,options)=>{calls.push({route,method:options.method});assert.equal(route,'/app/api/r28/build');assert.equal(options.method,undefined);assert.equal(options.headers['x-dsh-host-token'],'synthetic-host-token');return reply;}});
 return {build:handlers.get('r28:build'),calls,hide:()=>{visible=false;},destroy:()=>{destroyed=true;}};
}
(async()=>{
 let checks=0;
 const ok=setup(),receipt=await ok.build(1);
 fs.writeFileSync(path.join(evidence,phase+'-ipc-observed.json'),JSON.stringify({metadataRevision:metadata.whaleExperienceRevision,route:capture,ipcResult:receipt,sourceMode:staged?'stage':'asar',artifactSha256:hash(fs.readFileSync(staged?compiled.filename:archive))},null,2),{flag:'wx'});
 assert.equal(receipt.ok,true,'final ASAR IPC must accept its own actual mounted backend revision');checks++;
 assert.equal(receipt.revision,metadata.whaleExperienceRevision);assert.equal(capture.revision,metadata.whaleExperienceRevision);checks++;
 for(const value of [{revision:'ph1-r30-daily-integration'},{revision:'ph1-r35-shared-settings'},{revision:'ph1-r999-unknown'},
   {schedulerOwner:'other'},{qqSenderEnabled:true}]){
   const f=setup({...capture.response,...value});assert.equal((await f.build(1)).ok,false,JSON.stringify(value));assert.equal(f.calls.length,1);checks++;
 }
 const extra=setup({...capture.response,token:'synthetic-do-not-project',path:'synthetic-private',reasoning:'synthetic-hidden'});
 assert.deepEqual(Object.keys(await extra.build(1)).sort(),['ok','revision','schedulerOwner','newReminderQqSenderEnabled'].sort());checks++;
 for(const [event,payload] of [[0,undefined],[1,{}]]){const f=setup();assert.equal((await f.build(event,payload)).ok,false);assert.equal(f.calls.length,0);checks++;}
 for(const action of ['hide','destroy']){const f=setup();f[action]();assert.equal((await f.build(1)).ok,false);assert.equal(f.calls.length,0);checks++;}
 console.log(JSON.stringify({ok:true,checks,phase,revision:receipt.revision,actualAsarIpc:!staged,actualMountedRoute:true,realApiCalls:0,keyReads:0,qqSends:0}));
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
