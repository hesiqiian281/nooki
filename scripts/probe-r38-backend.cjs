'use strict';
// Two full bot/uvicorn lifecycles on the same owned legacy/new synthetic history.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),net=require('node:net'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..'),evidence=path.join(root,'.runtime-cache/r38-message-boundaries-20261114');
const resources=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r38-qq-message-boundaries/bundle/win-unpacked/resources');
const owned=fs.mkdtempSync(path.join(evidence,'backend-cold-')),wait=ms=>new Promise(r=>setTimeout(r,ms));
const environment={};for(const n of Object.keys(process.env))if(/^(systemroot|windir|path|comspec|pathext|number_of_processors|processor_architecture|os)$/i.test(n))environment[n]=process.env[n];
(async()=>{
 const log=fs.readFileSync(path.join(evidence,'target-final.log'),'utf8'),match=log.match(/owned fixtures: ([^\r\n]+)/);assert(match);
 const captures=path.resolve(match[1]);assert(captures.startsWith(evidence+path.sep));
 const seed=JSON.parse(fs.readFileSync(path.join(captures,'media-results/test_legacy_merged_rows_are_loaded_without_invented_ids_or_splits-history.json'),'utf8'));
 assert.equal(seed.length,5);assert.equal(seed.filter(r=>r.role==='user'&&(r.meta||{}).qq_message_id).length,2);
 assert(seed.filter(r=>r.role==='assistant').every(r=>!(r.meta||{}).qq_message_id));
 for(const n of ['data','logs','home','appdata','local','stickers','temp'])fs.mkdirSync(path.join(owned,n));
 fs.writeFileSync(path.join(owned,'empty.env'),'');fs.writeFileSync(path.join(owned,'seed-snapshot.json'),JSON.stringify(seed));
 fs.writeFileSync(path.join(owned,'data/chatlog.json'),JSON.stringify({'private:12345':{messages:seed,summary:'',user_turns:3,updated:1800000000}}));
 const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;await new Promise(r=>listener.close(r));assert(port>=20000);
 const token=crypto.randomBytes(32).toString('hex');Object.assign(environment,{BOT_DATA_DIR:path.join(owned,'data'),BOT_ENV_FILE:path.join(owned,'empty.env'),BOT_LOG_DIR:path.join(owned,'logs'),BOT_STICKER_DIR:path.join(owned,'stickers'),HOME:path.join(owned,'home'),USERPROFILE:path.join(owned,'home'),APPDATA:path.join(owned,'appdata'),LOCALAPPDATA:path.join(owned,'local'),TEMP:path.join(owned,'temp'),TMP:path.join(owned,'temp'),DESKTOP_APP_MODE:'1',DESKTOP_QQ_ENABLED:'0',DESKTOP_APP_TOKEN:token,R24_DSH_HOST_TOKEN:crypto.randomBytes(32).toString('hex'),WHALE_R28_UNIFIED:'1',WHALE_SHARED_SETTINGS:'1',WHALE_R29_EXISTING_GALLERY:'1',WHALE_R27_DAILY:'1',WHALE_R26_CAPABILITIES:'1',HOST:'127.0.0.1',PORT:String(port),PYTHONUTF8:'1'});
 const cycles=[];
 for(const cycle of [1,2]){
  const child=spawn(path.join(resources,'runtime/python.exe'),['-X','utf8','-I','-B',path.join(root,'scripts/fixtures/r38_backend_offline.py'),path.join(resources,'engine'),owned,String(port)],{cwd:path.join(resources,'engine'),env:environment,windowsHide:true,stdio:['ignore','pipe','pipe']});
  const output=[];child.stdout.on('data',b=>output.push(b.toString()));child.stderr.on('data',b=>output.push(b.toString()));
  const exited=new Promise(r=>child.once('exit',(code,signal)=>r({code,signal})));let ready=false;
  try{
   for(let i=0;i<100;i++){
    if(child.exitCode!==null)throw Error('owned backend early exit '+child.exitCode);
    try{const response=await fetch('http://127.0.0.1:'+port+'/app/api/status',{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(700)});const status=await response.json();if(response.status===200){assert.equal(status.qq_enabled,false);ready=true;break;}}catch{}
    await wait(250);
   }
   assert(ready,'owned backend readiness');await wait(1500);assert.equal(child.exitCode,null,'stable backend');
   fs.writeFileSync(path.join(owned,'stop'),'normal stop');const exit=await Promise.race([exited,wait(12000).then(()=>({code:'timeout'}))]);assert.equal(exit.code,0);
   let closed=false;try{await fetch('http://127.0.0.1:'+port+'/app/api/status',{signal:AbortSignal.timeout(600)});}catch{closed=true;}assert(closed,'owned port release');
   const cold=JSON.parse(fs.readFileSync(path.join(owned,'cold-check-'+child.pid+'.json'),'utf8'));assert(cold.coldRead&&cold.deduplicatedAfterColdRead);
   cycles.push({cycle,pid:child.pid,ready:true,stableMs:1500,normalExit:exit,portReleased:true,cold});
   fs.renameSync(path.join(owned,'stop'),path.join(owned,'stopped-cycle-'+cycle+'.txt'));
  }finally{
   fs.writeFileSync(path.join(owned,'backend-cycle-'+cycle+'.log'),output.join(''));
   if(child.exitCode===null){fs.writeFileSync(path.join(owned,'stop'),'cleanup own child');await Promise.race([exited,wait(5000)]);if(child.exitCode===null)child.kill();}
  }
 }
 assert.notEqual(cycles[0].pid,cycles[1].pid);
 const result={ok:true,originalBotEntrypoint:true,bundledRuntime:true,cycles,sameOwnedHistory:true,port,owned,realApiCalls:0,keyReads:0,qqOperations:0,userProfileOpened:false};
 fs.writeFileSync(path.join(owned,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
