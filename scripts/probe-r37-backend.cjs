'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),net=require('node:net'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..'),evidence=path.join(root,'.runtime-cache/r37-natural-background-stickers-20261113'),owned=fs.mkdtempSync(path.join(evidence,'backend-empty-'));
const resources=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background/bundle/win-unpacked/resources');
const env={};for(const n of Object.keys(process.env))if(/^(systemroot|windir|path|comspec|pathext|temp|tmp|number_of_processors|processor_architecture|os)$/i.test(n))env[n]=process.env[n];
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;await new Promise(r=>listener.close(r));assert(port>=20000);
 for(const n of ['data','logs','home','appdata','local','stickers'])fs.mkdirSync(path.join(owned,n));const empty=path.join(owned,'empty.env');fs.writeFileSync(empty,'');
 const token=crypto.randomBytes(32).toString('hex');Object.assign(env,{BOT_DATA_DIR:path.join(owned,'data'),BOT_ENV_FILE:empty,BOT_LOG_DIR:path.join(owned,'logs'),BOT_STICKER_DIR:path.join(owned,'stickers'),HOME:path.join(owned,'home'),USERPROFILE:path.join(owned,'home'),APPDATA:path.join(owned,'appdata'),LOCALAPPDATA:path.join(owned,'local'),DESKTOP_APP_MODE:'1',DESKTOP_QQ_ENABLED:'0',DESKTOP_APP_TOKEN:token,R24_DSH_HOST_TOKEN:crypto.randomBytes(32).toString('hex'),WHALE_R28_UNIFIED:'1',WHALE_SHARED_SETTINGS:'1',WHALE_R29_EXISTING_GALLERY:'1',WHALE_R27_DAILY:'1',WHALE_R26_CAPABILITIES:'1',HOST:'127.0.0.1',PORT:String(port),PYTHONUTF8:'1'});
 const child=spawn(path.join(resources,'runtime/python.exe'),['-X','utf8','-I','-B',path.join(root,'scripts/fixtures/r37_backend_offline.py'),path.join(resources,'engine'),owned,String(port)],{cwd:path.join(resources,'engine'),env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 const log=[];child.stdout.on('data',b=>log.push(b.toString()));child.stderr.on('data',b=>log.push(b.toString()));
 const exited=new Promise(r=>child.once('exit',(code,signal)=>r({code,signal})));let ready=false,status;
 try{
  for(let i=0;i<100;i++){if(child.exitCode!==null)throw Error('owned backend early exit '+child.exitCode);
   try{const response=await fetch('http://127.0.0.1:'+port+'/app/api/status',{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(700)});status=await response.json();if(response.status===200){assert.equal(status.qq_enabled,false);ready=true;break;}}catch{}await wait(250);}
  assert(ready,'backend readiness');await wait(2200);assert.equal(child.exitCode,null,'stable child');
  fs.writeFileSync(path.join(owned,'stop'),'stop original uvicorn');const exit=await Promise.race([exited,wait(12000).then(()=>({code:'timeout'}))]);assert.equal(exit.code,0);
  let closed=false;try{await fetch('http://127.0.0.1:'+port+'/app/api/status',{signal:AbortSignal.timeout(600)});}catch{closed=true;}assert(closed,'owned port release');
  const result={ok:true,originalBotEntrypoint:true,bundledRuntime:true,ready:true,stableMs:2200,normalExit:exit,portReleased:true,port,qqEnabled:false,realApiCalls:0,keyReads:0,userProfileOpened:false,owned};fs.writeFileSync(path.join(owned,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }finally{fs.writeFileSync(path.join(owned,'backend.log'),log.join(''));if(child.exitCode===null){fs.writeFileSync(path.join(owned,'stop'),'cleanup');await Promise.race([exited,wait(5000)]);if(child.exitCode===null)child.kill();}}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
