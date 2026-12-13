'use strict';
// Test-artifact bootstrap only. Never installed in the real R36 candidate.
const fs=require('node:fs'),path=require('node:path');
const net=require('node:net');
const {ipcMain,session,BrowserWindow,shell,dialog,globalShortcut}=require('electron');
let root,profile,probe=false;
let probing=false;
const denied=()=>({ok:false,error:'隔离回放仅开放设置与本机提醒验收；未执行外部动作。'});
function safeDir(p){if(!fs.existsSync(p))fs.mkdirSync(p);const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(p)!==p)throw Error('acceptance_directory_invalid');}
function prepare(app){
 const meta=require('../package.json');
 if(meta.whaleAcceptanceMode!=='offline-replay-only'||meta.whaleExperienceRevision!=='ph1-r36-build-identity')throw Error('acceptance_identity_invalid');
 const args=process.argv.slice(1);if(args.length>1||args.some(a=>a!=='--acceptance-probe'))throw Error('acceptance_arguments_invalid');
 probe=args[0]==='--acceptance-probe';if(probe)process.argv.splice(1);
 shell.openExternal=async()=>false;shell.openPath=async()=>'隔离回放不打开外部应用';
 globalShortcut.register=()=>false;
 if(probe)dialog.showErrorBox=()=>app.exit(2);
 const connect=net.Socket.prototype.connect;
 net.Socket.prototype.connect=function(...args){const first=Array.isArray(args[0])?args[0][0]:args[0];const value=typeof first==='object'?first:{port:first,host:typeof args[1]==='string'?args[1]:'localhost'};
   if(!value||!['127.0.0.1','localhost'].includes(value.host)||Number(value.port)!==18336)throw Error('acceptance_node_network_denied');
   return connect.apply(this,args);};
 const realFetch=globalThis.fetch;
 globalThis.fetch=(url,options)=>{if(!/^http:\/\/127\.0\.0\.1:18336(?:\/|$)/.test(String(url)))return Promise.reject(Error('acceptance_node_fetch_denied'));return realFetch(url,options);};
 root=path.resolve(process.resourcesPath,'../../..',probe?'acceptance-probe-root':'acceptance-root');safeDir(root);
 for(const n of ['appdata','home','local'])safeDir(path.join(root,n));
 app.setPath('appData',path.join(root,'appdata'));
 process.env.APPDATA=path.join(root,'appdata');process.env.LOCALAPPDATA=path.join(root,'local');process.env.USERPROFILE=path.join(root,'home');process.env.HOME=path.join(root,'home');
 profile=path.join(root,'appdata','WhaleBuddy-R36-Isolated-Acceptance-20261113');safeDir(profile);
 for(const n of ['鲸鱼娘工作台','鲸鱼娘工作台/data','鲸鱼娘工作台/settings'])safeDir(path.join(profile,n));
 const base=path.join(profile,'鲸鱼娘工作台');
 const seed=(n,v)=>{const p=path.join(base,n);if(!fs.existsSync(p))fs.writeFileSync(p,v,{flag:'wx'});};
 seed('data/personas.json',JSON.stringify({current:'p_36aa0001',bindings:{'desktop:local-user:persona:p_36aa0001':'p_36aa0001','private:10000001':'p_36aa0001'},items:[{id:'p_36aa0001',name:'合成设置验收角色',text:'仅用于隔离本机设置与提醒验收，不代表真实用户。',card:{examples:[]}}]}));
 seed('preferences.json',JSON.stringify({theme:'light',qqChannelEnabled:false,napcatDir:'',petEnabled:false}));
 seed('settings/.env','LLM_PROVIDER=deepseek\nLLM_MODEL=deepseek-flash\nLLM_BASE_URL=https://api.deepseek.com\nDEEPSEEK_API_KEY=SYNTHETIC-OFFLINE-NOT-A-CREDENTIAL\nLLM_RETRIES=0\n');
 const allowed=new Set(['app:state','app:preferences','app:model-status','app:runtime-status-export','app:quit',
 'chat:personas','chat:history','chat:send','chat:context-menu','chat:recall','app:capability-decision','app:daily-inbox','app:daily-ack',
 'r28:build','r28:view','r28:target','r27:settings','pet:set-expression-context','pet:set-activity']);
 const handle=ipcMain.handle.bind(ipcMain);
 ipcMain.handle=(name,fn)=>handle(name,allowed.has(name)?fn:async()=>denied());
 if(probe){BrowserWindow.prototype.show=function(){};BrowserWindow.prototype.showInactive=function(){};BrowserWindow.prototype.isVisible=function(){return true;};}
 app.on('web-contents-created',(_event,contents)=>{contents.setWindowOpenHandler(()=>({action:'deny'}));
   contents.on('did-finish-load',()=>{if(!contents.getURL().startsWith('file:'))return;
     void contents.executeJavaScript("(() => {if(document.getElementById('acceptance-banner'))return;const b=document.createElement('div');b.id='acceptance-banner';b.textContent='R36 隔离回放 · 合成资料 · 真实API关闭 · 不连接QQ · 10次/1元额度未使用';b.style.cssText='position:fixed;bottom:0;left:0;right:0;z-index:99999;background:#503f13;color:#fff;padding:6px;text-align:center;font-size:12px';document.body.append(b);})()");
     if(probe&&!probing){probing=true;void (async()=>{let result;try{
       let state;for(let i=0;i<90;i++){state=await contents.executeJavaScript('window.whaleApp.state()');if(state.backendReady)break;await new Promise(r=>setTimeout(r,500));}
       if(!state?.backendReady||state.baseUrl!=='http://127.0.0.1:18336')throw Error('isolated_backend_not_ready');
       await contents.executeJavaScript("selectPersona('p_36aa0001')");
       const build=await contents.executeJavaScript('window.whaleApp.r28Build()');if(!build.ok||build.revision!=='ph1-r36-build-identity')throw Error('isolated_build_not_confirmed');
       result={ok:true,profile,port:18336,actualMainPreloadBackend:true,build:build.revision,realApiCalls:0,qq:false};
     }catch{result={ok:false,code:'isolated_full_app_probe_failed',profile,realApiCalls:0};}
     fs.writeFileSync(path.join(root,'electron-probe.json'),JSON.stringify(result,null,2));app.quit();})();}
   });});
 app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((details,callback)=>{
   const local=/^http:\/\/127\.0\.0\.1:18336(?:\/|$)/.test(details.url);
   callback({cancel:!local&&!/^(file|data|blob|about|devtools):/.test(details.url)});
 });});
}
function finish(){process.env.WHALE_ACCEPTANCE_ISOLATED='offline-replay-only';process.env.WHALE_ACCEPTANCE_RUN=probe?'probe':'manual';process.env.HOME=path.join(root,'home');process.env.DESKTOP_QQ_ENABLED='0';}
module.exports={prepare,finish};
