'use strict';
// Test-copy bootstrap only. Never installed in the frozen R44.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const net=require('node:net'),dgram=require('node:dgram'),cp=require('node:child_process');
let app,meta,root,owned,profile,port,backendPid=null,backendSpawns=0,finished=false;
const observed={nodeNetworkDenied:0,privateIoDenied:0,unexpectedChildrenDenied:0};
const inside=(base,p)=>{const rel=path.relative(base,path.resolve(p));return rel===''||rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);};
function prepare(application){
 const electron=require('electron');app=application;meta=require('../package.json');
 assert(meta.whaleJointIsolation?.schema===1&&meta.name==='whalebuddy-r44-joint-isolated');
 root=path.resolve(process.resourcesPath,'../../../..');assert.equal(root,meta.whaleJointIsolation.root);
 owned=path.join(root,'owned-run');port=meta.whaleJointIsolation.port;assert(Number.isInteger(port)&&port>=20000&&port<=65535);
 assert.deepEqual(process.argv.slice(1),[]);assert.equal(fs.realpathSync(owned),owned);
 profile=path.join(owned,'appdata','WhaleBuddy-R44-Joint-Isolated-20261114');
 for(const name of ['appdata','home','local','temp','session','crash','logs','desktop','documents','downloads','music','pictures','videos','recent']){
  const p=path.join(owned,name);assert(fs.lstatSync(p).isDirectory()&&!fs.lstatSync(p).isSymbolicLink());assert.equal(fs.realpathSync(p),p);
 }
 for(const [name,dir]of Object.entries({appData:'appdata',userData:'appdata/WhaleBuddy-R44-Joint-Isolated-20261114',sessionData:'session',crashDumps:'crash',logs:'logs',temp:'temp',home:'home',desktop:'desktop',documents:'documents',downloads:'downloads',music:'music',pictures:'pictures',videos:'videos',recent:'recent'}))app.setPath(name,path.join(owned,dir));
 assert.equal(app.getPath('appData'),path.join(owned,'appdata'));assert.equal(app.getPath('userData'),profile);
 app.disableHardwareAcceleration();
 for(const flag of ['disable-background-networking','disable-component-update','disable-sync'])app.commandLine.appendSwitch(flag);
 Object.assign(process.env,{APPDATA:path.join(owned,'appdata'),LOCALAPPDATA:path.join(owned,'local'),HOME:path.join(owned,'home'),USERPROFILE:path.join(owned,'home'),TEMP:path.join(owned,'temp'),TMP:path.join(owned,'temp')});
 const allowedUrl=url=>{try{const v=new URL(String(url));return v.protocol==='http:'&&v.hostname==='127.0.0.1'&&v.port===String(port)&&!v.username&&!v.password;}catch{return false;}};
 const realFetch=globalThis.fetch;globalThis.fetch=(url,options)=>{if(!allowedUrl(url)){observed.nodeNetworkDenied++;return Promise.reject(Error('joint_external_fetch_denied'));}return realFetch(url,options);};
 const originalConnect=net.Socket.prototype.connect;
 net.Socket.prototype.connect=function(...args){const first=Array.isArray(args[0])?args[0][0]:args[0];const v=typeof first==='object'&&first?first:{port:first,host:typeof args[1]==='string'?args[1]:'localhost'};
  if(!v||!['127.0.0.1','localhost'].includes(v.host)||Number(v.port)!==port){observed.nodeNetworkDenied++;throw Error('joint_external_socket_denied');}return originalConnect.apply(this,args);};
 dgram.Socket.prototype.send=function(){observed.nodeNetworkDenied++;throw Error('joint_udp_denied');};
 const request=electron.net.request.bind(electron.net);electron.net.request=(value,...rest)=>{const url=typeof value==='string'?value:value?.url;
  if(!allowedUrl(url)){observed.nodeNetworkDenied++;throw Error('joint_native_net_denied');}return request(value,...rest);};
 const sessions=new WeakSet();const protect=s=>{if(sessions.has(s))return;sessions.add(s);s.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!allowedUrl(d.url)&&!/^(file|data|blob|about|devtools|whalebuddy-pet):/.test(d.url)}));};
 app.on('session-created',protect);app.whenReady().then(()=>protect(electron.session.defaultSession));
 electron.shell.openExternal=async()=>false;electron.shell.openPath=async()=>'joint_external_application_denied';
 electron.globalShortcut.register=()=>false;
 for(const name of ['show','showInactive','focus','flashFrame'])electron.BrowserWindow.prototype[name]=function(){};
 electron.dialog.showErrorBox=()=>{save('failure.json',{ok:false,reason:'unexpected_native_error_dialog'});app.exit(2);};
 electron.dialog.showMessageBox=async()=>{throw Error('joint_unexpected_approval_dialog');};
 // No per-app permission is granted or original business handler replaced.
 // Restrict filesystem use to this owned profile and readonly test-copy resources.
 const readRoots=[owned,path.join(root,'derived-copy')];
 function check(p,write=false){
  if(typeof p==='number')return;
  if(p instanceof URL)p=require('node:url').fileURLToPath(p);
  if(Buffer.isBuffer(p))p=p.toString();
  if(typeof p!=='string'||!(write?inside(owned,p):readRoots.some(base=>inside(base,p)))){observed.privateIoDenied++;throw Error('joint_private_io_denied');}
 }
 for(const name of ['readFileSync','readFile','openSync','open','statSync','stat','lstatSync','lstat','realpathSync','realpath','existsSync','accessSync','access','readdirSync','readdir','createReadStream']){
  const original=fs[name];if(typeof original!=='function')continue;
  const wrapped=function(p,...args){const flags=(name==='open'||name==='openSync')?args[0]:null;check(p,typeof flags==='string'&&/[wax+]/.test(flags)||typeof flags==='number'&&(flags&(fs.constants.O_WRONLY|fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_APPEND))!==0);return original.call(this,p,...args);};
  if(original.native)wrapped.native=function(p,...args){check(p);return original.native.call(this,p,...args);};fs[name]=wrapped;
 }
 for(const name of ['writeFileSync','writeFile','appendFileSync','appendFile','mkdirSync','mkdir','unlinkSync','unlink','rmSync','rm','rmdirSync','rmdir','createWriteStream']){
  const original=fs[name];if(typeof original==='function')fs[name]=function(p,...args){check(p,true);return original.call(this,p,...args);};
 }
 for(const name of ['renameSync','rename','copyFileSync','copyFile','linkSync','link','symlinkSync','symlink']){
  const original=fs[name];if(typeof original==='function')fs[name]=function(a,b,...args){check(a,name.startsWith('rename'));check(b,true);return original.call(this,a,b,...args);};
 }
 for(const name of ['readFile','open','stat','lstat','realpath','access','readdir','writeFile','appendFile','mkdir','unlink','rm','rmdir','rename','copyFile']){
  const original=fs.promises[name];if(typeof original!=='function')continue;
  fs.promises[name]=async function(p,...args){check(p,['writeFile','appendFile','mkdir','unlink','rm','rmdir','rename'].includes(name)||name==='open'&&/[wax+]/.test(String(args[0])));if(['rename','copyFile'].includes(name))check(args[0],true);return original.call(this,p,...args);};
 }
 const python=path.join(process.resourcesPath,'runtime/python.exe'),realSpawn=cp.spawn,realSync=cp.spawnSync;
 const version='import sys; print(".".join(map(str, sys.version_info[:3])))';
 const portCheck=`if (Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue) { exit 1 } else { exit 0 }`;
 cp.spawnSync=function(file,args,options){
  if(!(file===python&&JSON.stringify(args)===JSON.stringify(['-c',version])||String(file).toLowerCase()==='powershell.exe'&&JSON.stringify(args)===JSON.stringify(['-NoProfile','-Command',portCheck]))){observed.unexpectedChildrenDenied++;throw Error('joint_sync_child_denied');}
  return realSync.call(this,file,args,options);
 };
 cp.spawn=function(file,args,options){
  if(file===python&&backendSpawns===0&&Array.isArray(args)&&args[0]==='-c'&&args[1]?.includes('isolated_joint.py')){
   const base=path.join(profile,'鲸鱼娘工作台');for(const [key,expected]of Object.entries({BOT_DATA_DIR:path.join(base,'data'),BOT_ENV_FILE:path.join(base,'settings/.env'),BOT_LOG_DIR:path.join(base,'logs'),BOT_STICKER_DIR:path.join(base,'stickers'),HOST:'127.0.0.1',PORT:String(port),DESKTOP_QQ_ENABLED:'0',NAPCAT_DIR:''}))assert.equal(options.env[key],expected,'spawn field '+key);
   backendSpawns++;const child=realSpawn.call(this,file,args,options);backendPid=child.pid;save('children.json',{pid:backendPid,python,port,backendSpawns});
   child.once('exit',(code,signal)=>save('backend-exit.json',{pid:backendPid,code,signal}));return child;
  }
  const allowedKill=String(file).toLowerCase()==='taskkill.exe'&&backendPid&&Array.isArray(args)&&['/pid',String(backendPid),'/t'].every((v,i)=>args[i]===v)&&(args.length===3||args.length===4&&args[3]==='/f');
  if(!allowedKill){observed.unexpectedChildrenDenied++;throw Error('joint_child_denied');}
  return realSpawn.call(this,file,args,options);
 };
 for(const name of ['exec','execSync','execFile','execFileSync','fork'])cp[name]=()=>{observed.unexpectedChildrenDenied++;throw Error('joint_external_process_denied');};
 assert.throws(()=>fs.readFileSync(path.join(root,'never-read-canary')),/joint_private_io_denied/);
 const socket=new net.Socket();assert.throws(()=>socket.connect({host:'example.invalid',port:443}),/joint_external_socket_denied/);socket.destroy();
 assert.throws(()=>cp.spawn('joint-denied-canary',[]),/joint_child_denied/);
 save('admission.json',{ok:true,appData:app.getPath('appData'),profile,port,ownRoot:owned,negativeProbesBlocked:3,guards:{nodeNetwork:true,chromiumNetwork:true,nativeNet:true,privateJsIo:true,processesPinned:true},observed:{...observed}});
 app.on('web-contents-created',(_e,contents)=>{contents.setWindowOpenHandler(()=>({action:'deny'}));contents.once('did-finish-load',()=>{
  if(!contents.getURL().startsWith('file:')||finished)return;finished=true;
  void(async()=>{try{
   let state;for(let i=0;i<50;i++){state=await contents.executeJavaScript('window.whaleApp.state()');if(state.backendReady)break;await new Promise(r=>setTimeout(r,400));}
   assert(state?.backendReady&&state.baseUrl==='http://127.0.0.1:'+port,'real main/backend ready');assert.equal(backendSpawns,1);assert(backendPid);
   await new Promise(r=>setTimeout(r,1500));const stable=await contents.executeJavaScript('window.whaleApp.state()');assert(stable.backendReady);
   assert.equal(observed.privateIoDenied,1);assert.equal(observed.nodeNetworkDenied,1);assert.equal(observed.unexpectedChildrenDenied,1);
   save('joint-ready.json',{ok:true,kind:'isolated_derived_joint_start',actualMainPreloadBackend:true,backendSpawns,backendPid,port,stableMs:1500,profile,observed,realApiCalls:0,qqEnabled:false});app.quit();
  }catch(error){save('failure.json',{ok:false,reason:error.message,backendPid,backendSpawns,observed});app.quit();}})();
 });});
 app.on('will-quit',()=>save('will-quit.json',{normalAppQuitObserved:true,backendSpawns,backendPid,observed}));
}
function save(name,value){fs.writeFileSync(path.join(owned,name),JSON.stringify(value,null,2));}
function finish(){
 const identity=require('./daily-release').dailyReleaseState();assert.equal(identity.profile,profile);assert.equal(identity.port,port);
 assert.equal(app.getPath('appData'),path.join(owned,'appdata'));assert.equal(app.getPath('userData'),profile);
 process.env.WHALE_JOINT_ISOLATION='r44-owned-only';process.env.PYTHONDONTWRITEBYTECODE='1';
}
module.exports={prepare,finish};
