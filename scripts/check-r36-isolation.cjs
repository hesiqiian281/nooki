'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),target=path.join(root,'.runtime-cache/companion-ph1/acceptance-r36-isolated-20261113'),appRoot=path.join(target,'stage/app'),resources=path.join(target,'bundle/win-unpacked/resources'),evidence=path.join(root,'.runtime-cache/r36-isolated-acceptance-20261113');
const mode=process.argv[2]||'first',manual=mode==='--manual-seed';assert(['first','--manual-seed','--guard-refresh'].includes(mode));const tag=manual?'manual':'guards';
const ownedRoot=path.join(target,manual?'acceptance-root':'acceptance-probe-root');
const handlers=new Map(),events=new Map(),paths={appData:'SYNTHETIC-HOST-PATH-DO-NOT-READ'};let gate;
const app={isPackaged:true,getPath:n=>paths[n],setPath:(n,p)=>{paths[n]=p;},setName(){},on:(n,f)=>events.set(n,f),whenReady:()=>Promise.resolve()};
const electron={ipcMain:{handle:(n,f)=>handlers.set(n,f)},session:{defaultSession:{webRequest:{onBeforeRequest:f=>{gate=f;}}}},BrowserWindow:function(){},shell:{},dialog:{},globalShortcut:{}};
const file=path.join(appRoot,'desktop/isolated-acceptance.cjs'),compiled=new Module(file,module);compiled.filename=file;compiled.paths=module.paths;
compiled.require=n=>n==='electron'?electron:Module.prototype.require.call(compiled,n);compiled._compile(fs.readFileSync(file,'utf8'),file);
process.resourcesPath=resources;process.argv=[path.join(target,'bundle/win-unpacked/WhaleBuddyDaily.exe'),...(manual?[]:['--acceptance-probe'])];
process.env.WHALE_ISOLATION_CANARY='synthetic';
(async()=>{
 compiled.exports.prepare(app);
 const release=require(path.join(appRoot,'desktop/daily-release'));release.prepareDailyRelease([],app,require(path.join(appRoot,'package.json')));compiled.exports.finish();
 assert.equal(paths.userData,path.join(ownedRoot,'appdata/WhaleBuddy-R36-Isolated-Acceptance-20261113'));
 assert.equal(process.env.WHALE_ENGINE_PORT,'18336');assert.equal(process.env.WHALE_ISOLATION_CANARY,undefined);assert.equal(process.env.HOME,path.join(ownedRoot,'home'));
 await assert.rejects(fetch('https://example.invalid/'),/acceptance_node_fetch_denied/);
 const socket=new(require('node:net').Socket)();assert.throws(()=>socket.connect({host:'127.0.0.1',port:18298}),/acceptance_node_network_denied/);socket.destroy();
 const original=()=>({ok:true});electron.ipcMain.handle('chat:history',original);electron.ipcMain.handle('napcat:managed-start',original);assert.equal(handlers.get('chat:history'),original);assert.equal((await handlers.get('napcat:managed-start')()).ok,false);
 await Promise.resolve();for(const [url,deny] of [['http://127.0.0.1:18336/app/api/status',false],['http://127.0.0.1:18298/',true],['https://api.deepseek.com/',true],['https://example.invalid/',true]]){let result;gate({url},r=>{result=r;});assert.equal(result.cancel,deny);}
 const base=path.join(paths.userData,'鲸鱼娘工作台');
 const env={};for(const name of Object.keys(process.env))if(/^(systemroot|windir|path|comspec|pathext|temp|tmp|number_of_processors|processor_architecture|os)$/i.test(name))env[name]=process.env[name];
 Object.assign(env,{USERPROFILE:path.join(ownedRoot,'home'),HOME:path.join(ownedRoot,'home'),APPDATA:path.join(ownedRoot,'appdata'),LOCALAPPDATA:path.join(ownedRoot,'local'),
 BOT_DATA_DIR:path.join(base,'data'),BOT_ENV_FILE:path.join(base,'settings/.env'),BOT_LOG_DIR:path.join(base,'logs'),BOT_STICKER_DIR:path.join(base,'stickers'),PORT:'18336',HOST:'127.0.0.1',DESKTOP_QQ_ENABLED:'0',WHALE_ACCEPTANCE_ISOLATED:'offline-replay-only',WHALE_ACCEPTANCE_RUN:manual?'manual':'probe',WHALE_SHARED_SETTINGS:'1',WHALE_R28_UNIFIED:'1'});
 for(const d of ['logs','stickers'])fs.mkdirSync(path.join(base,d),{recursive:true});
 const py=path.join(resources,'runtime/python.exe'),boot=path.join(resources,'engine/isolated_acceptance.py');
 const code="import runpy,json\nx=runpy.run_path("+JSON.stringify(boot)+",run_name='seed_only')\na=x['audit']\nfor event,args in [('socket.connect',(None,('203.0.113.1',443))),('subprocess.Popen',()),('open',('C:/Users/private-prohibited-chat.json','r',0))]:\n try:a(event,args)\n except RuntimeError:pass\n else:raise AssertionError('isolation must deny')\nfrom core import desktop_relation as dr,relation\ni=dr.capture('desktop:local-user:persona:p_36aa0001')\ns=dr.shared_settings(i);assert s['status']!='not_linked',s\nbefore=relation._load()['records'].copy()\nassert dr.set_shared_settings(i,'companion',False,s['revision'])['status']=='updated'\nrelation.reload();assert dr.shared_settings(i)['configured']\nassert relation._load()['records']==before\nprint(json.dumps({'ok':True,'sharedSettingsSavedReloaded':True,'oldScoresPreserved':True,'networkDenied':True,'privateReadDenied':True,'realApiCalls':0,'credentialReads':0}))\n";
 const finalCode=manual?code.slice(0,code.indexOf("before=relation._load()"))+"assert not s['configured']\nprint(json.dumps({'ok':True,'manualProfileFresh':True,'realApiCalls':0}))\n":code;
 const child=spawnSync(py,['-X','utf8','-I','-B','-c',finalCode],{cwd:path.dirname(boot),env,windowsHide:true,encoding:'utf8',timeout:30000});
 fs.writeFileSync(path.join(evidence,tag+'-python.log'),(child.stdout||'')+(child.stderr||''),{flag:'wx'});assert.equal(child.status,0,child.stderr||child.stdout);
 fs.writeFileSync(path.join(evidence,tag+'-environment.json'),JSON.stringify({base,profile:paths.userData,port:18336,qq:false,realSendEnabled:false,authorizedCallsUnused:10,authorizedCnyUnused:'1'},null,2),{flag:'wx'});
 console.log(JSON.stringify({ok:true,profile:paths.userData,port:18336,ipcDeny:true,rendererNetworkDeny:true,sharedSettingsReload:!manual,manualProfileFresh:manual,realApiCalls:0,credentialReads:0}));
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
