'use strict';
// Derivative acceptance copy only. No regular entry/profile/port is launched.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),net=require('node:net'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r44-joint-start-audit-20261114');
const c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r44-shared-services'),copy=path.join(e,'derived-copy');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8')),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
async function main(){
 assert.equal(process.argv.length,2);assert(!fs.existsSync(copy));assert(!fs.existsSync(path.join(e,'owned-run')));
 const server=net.createServer();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const port=server.address().port;await new Promise(r=>server.close(r));assert(port>=20000);
 const manifest=read(path.join(c,'manifest.json')),proof=read(path.join(c,'asar-stage-proof.json'));
 assert.equal(hash(fs.readFileSync(path.join(c,'manifest.json'))),'7d269ab6863159fbd39918041f764637f8ba8a6225b16aad0ca8f62aa9342733');
 const bundle=path.join(copy,'bundle/win-unpacked'),app=path.join(copy,'stage/app');
 for(const [name,h]of Object.entries(manifest)){assert(!name.includes('..')&&!name.includes('\\')&&!/(^|\/)\.env|resources\/engine\/(data|logs|backups)\//i.test(name));const from=path.join(c,'bundle/win-unpacked',name);assert.equal(hash(fs.readFileSync(from)),h);const dest=path.join(bundle,name);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(from,dest,fs.constants.COPYFILE_EXCL);}
 asar.extractAll(path.join(bundle,'resources/app.asar'),app);
 const owned=path.join(e,'owned-run');fs.mkdirSync(owned);for(const name of ['appdata','home','local','temp','session','crash','logs','desktop','documents','downloads','music','pictures','videos','recent'])fs.mkdirSync(path.join(owned,name));
 const profile=path.join(owned,'appdata/WhaleBuddy-R44-Joint-Isolated-20261114'),base=path.join(profile,'鲸鱼娘工作台');
 for(const name of ['data','settings','logs','workspace','stickers'])fs.mkdirSync(path.join(base,name),{recursive:true});
 fs.writeFileSync(path.join(base,'data/personas.json'),JSON.stringify({current:'p_44a00001',bindings:{},items:[{id:'p_44a00001',name:'联合启动合成角色',text:'自有空白联合启动资料，不代表任何真实用户。',card:{examples:[]}}]}));
 fs.writeFileSync(path.join(base,'preferences.json'),JSON.stringify({theme:'light',qqChannelEnabled:false,napcatDir:'',showPetOnStartup:false}));
 fs.writeFileSync(path.join(base,'settings/.env'),'LLM_PROVIDER=deepseek\nLLM_MODEL=deepseek-flash\nLLM_BASE_URL=https://api.deepseek.com\nDEEPSEEK_API_KEY=\nLLM_RETRIES=0\n');
 const edits={};function edit(name,fn){const file=path.join(app,name),before=fs.readFileSync(file,'utf8'),after=fn(before);assert.notEqual(after,before,name);fs.writeFileSync(file,after);edits[name]={before:hash(Buffer.from(before)),after:hash(Buffer.from(after))};}
 const identity=s=>s.replaceAll('whalebuddy-r44-shared-services','whalebuddy-r44-joint-isolated').replaceAll('r44-shared-services-v1','r44-joint-isolated-v1');
 edit('package.json',s=>{const p=JSON.parse(identity(s));p.whaleJointIsolation={schema:1,root:e,port};return JSON.stringify(p,null,2);});
 edit('desktop/daily-release.js',s=>identity(s).replaceAll('WhaleBuddy-R28-Unified-Daily-20261112','WhaleBuddy-R44-Joint-Isolated-20261114').replaceAll('cn.whalebuddy.desktop.r28','cn.whalebuddy.desktop.r44.jointisolated').replaceAll('WhaleBuddy R44 Shared Services','WhaleBuddy R44 Joint Isolated').replace('port: 18298','port: '+port));
 edit('desktop/runtime-status-export.js',identity);
 edit('desktop/daily-release-launch.js',s=>s.replace("'use strict';","'use strict';\nrequire('./isolated-joint.cjs').prepare(require('electron').app);").replace('  prepared = true; bootNote',"  require('./isolated-joint.cjs').finish();\n  prepared = true; bootNote"));
 edit('desktop/backend-bridge.js',s=>s.replace("deps.path.join(engine, 'bot.py')","deps.path.join(engine, 'isolated_joint.py')").replace("DESKTOP_QQ_ENABLED: deps.preferences.qqChannelEnabled === true ? '1' : '0'","DESKTOP_QQ_ENABLED: '0'"));
 fs.copyFileSync(path.join(root,'scripts/fixtures/r44-joint-desktop.cjs'),path.join(app,'desktop/isolated-joint.cjs'));
 const header=`from pathlib import Path\nimport os,sys,json\nENGINE=Path(__file__).resolve().parent\nOWN=ENGINE.parents[4]/'owned-run'\nROOT=ENGINE.parents[4]\nmeta=json.loads((ROOT/'isolation-plan.json').read_text(encoding='utf-8'))\nPORT=meta['port']\nBASE=OWN/'appdata'/'WhaleBuddy-R44-Joint-Isolated-20261114'/'鲸鱼娘工作台'\nassert os.environ.get('WHALE_JOINT_ISOLATION')=='r44-owned-only'\nassert ENGINE==ROOT/'derived-copy/bundle/win-unpacked/resources/engine'\nassert 20000<=PORT<=65535 and os.environ.get('DESKTOP_QQ_ENABLED')=='0'\nfor key,name in [('BOT_DATA_DIR','data'),('BOT_ENV_FILE','settings/.env'),('BOT_LOG_DIR','logs'),('BOT_STICKER_DIR','stickers')]:assert Path(os.environ[key]).resolve()==BASE/name\nsys.argv=[__file__,str(ENGINE),str(OWN),str(PORT)]\n`;
 let guard=fs.readFileSync(path.join(root,'scripts/fixtures/r37_backend_offline.py'),'utf8');
 guard=guard.slice(guard.indexOf('import os\n')>=0?guard.indexOf('import os\n'):guard.indexOf('import os\r\n'));
 guard=guard.replace('assert ENGINE==ROOT/\'.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background/bundle/win-unpacked/resources/engine\'','assert ENGINE==ROOT/\'derived-copy/bundle/win-unpacked/resources/engine\'');
 guard=guard.replace("ROOT=Path(__file__).resolve().parents[2]","ROOT=ENGINE.parents[4]").replace("assert OWN.is_relative_to(ROOT/'.runtime-cache/r37-natural-background-stickers-20261113')","assert OWN==ROOT/'owned-run'");
 guard=guard.slice(0,guard.indexOf('import uvicorn'));
 guard=guard.replace("if event in {'subprocess.Popen','os.system','os.startfile'}:","if event in {'subprocess.Popen','os.system','os.startfile','socket.sendto','socket.sendmsg'}:");
 const python=header+guard+"\n(OWN/'python-guard.json').write_text(json.dumps({'active':True,'pid':os.getpid(),'port':PORT,'qq_enabled':False,'data_owned':True,'real_key_loaded':False}),encoding='utf-8')\nrunpy.run_path(str(ENGINE/'bot.py'),run_name='__main__')\n";
 fs.writeFileSync(path.join(bundle,'resources/engine/isolated_joint.py'),python);
 const plan={schema:1,kind:'isolated_derived_joint_start_not_original_entry',port,root:e,owned,profile,bundle,app,sourceCandidate:c,sourceManifest:hash(fs.readFileSync(path.join(c,'manifest.json'))),allowedAppEdits:Object.keys(edits),addedTestFiles:['desktop/isolated-joint.cjs','resources/engine/isolated_joint.py'],originalBusinessUnchanged:true,regularEntryWillNotBeRun:true,realApiCalls:0,privateDataCopied:false};
 fs.writeFileSync(path.join(e,'isolation-plan.json'),JSON.stringify(plan,null,2),{flag:'wx'});
 await asar.createPackage(app,path.join(bundle,'resources/app.asar'));asar.uncache(path.join(bundle,'resources/app.asar'));
 const appProof={...proof};for(const n of Object.keys(edits))appProof[n]=hash(fs.readFileSync(path.join(app,n)));appProof['desktop/isolated-joint.cjs']=hash(fs.readFileSync(path.join(app,'desktop/isolated-joint.cjs')));
 for(const [n,h]of Object.entries(appProof))assert.equal(hash(asar.extractFile(path.join(bundle,'resources/app.asar'),n.split('/').join(path.sep))),h,n);
 for(const [n,h]of Object.entries(manifest))if(n!=='resources/app.asar')assert.equal(hash(fs.readFileSync(path.join(bundle,n))),h,'unchanged business '+n);
 const body={...plan,appEdits:edits,appProof,derivedAsar:hash(fs.readFileSync(path.join(bundle,'resources/app.asar'))),pythonGuardSha256:hash(Buffer.from(python)),originalManifestUnchanged:hash(fs.readFileSync(path.join(c,'manifest.json')))===plan.sourceManifest,preflightOnly:true};
 fs.writeFileSync(path.join(e,'preflight.json'),JSON.stringify(body,null,2),{flag:'wx'});
 console.log(JSON.stringify({prepared:true,kind:plan.kind,port,appEdits:Object.keys(edits),originalManifestUnchanged:body.originalManifestUnchanged,networkGuardAdded:true,started:false}));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
