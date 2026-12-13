'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery'),stage=path.join(candidate,'stage/app');
const metadata=JSON.parse(fs.readFileSync(path.join(stage,'package.json'),'utf8'));
test('actual R29 metadata passes the unchanged narrow runtime-status whitelist shape gate',()=>{
 const status=require(path.join(stage,'desktop/runtime-status-export'));
 assert.equal(status.enabledFor({isPackaged:true},metadata),true);
 for(const changes of [{name:'whalebuddy-r24-full'},{whaleReleaseChannel:'r24-r19-full-v1'},{whaleRuntimeStatusExport:'other'},{main:'desktop/main.js'}])assert.equal(status.enabledFor({isPackaged:true},{...metadata,...changes}),false);
});
test('R29 staged launcher reuses R28 profile and reaches main only after own profile, seed and narrow export gates',()=>{
 const files=new Map(),calls=[],directory=path.resolve(root,'.runtime-cache/synthetic-roaming-not-created');
 const seed=fs.readFileSync(path.join(candidate,'bundle/win-unpacked/resources/engine/r24-persona-seed.json'));
 const io={realpathSync:f=>f,lstatSync:()=>({isDirectory:()=>true,isSymbolicLink:()=>false}),
  existsSync:f=>f===directory||files.has(f),mkdirSync:f=>files.set(f,null),readFileSync:f=>{assert(f.endsWith('r24-persona-seed.json'));return seed;},
  writeFileSync:(f,v)=>{assert(f.startsWith(directory+path.sep));assert(!files.has(f));files.set(f,v);}};
 const app={isPackaged:true,getPath:k=>{assert.equal(k,'appData');return directory;},setName:n=>calls.push(['name',n]),setPath:(k,p)=>calls.push(['profile',k,p]),exit:c=>calls.push(['exit',c])};
 const environment={Path:'synthetic',WHALE_ENGINE_PORT:'18000',DESKTOP_QQ_ENABLED:'1'};
 Object.defineProperty(environment,'DEEPSEEK_API_KEY',{enumerable:true,configurable:true,get(){throw Error('credential_read');}});
 const process={env:environment,resourcesPath:path.join(candidate,'bundle/win-unpacked/resources'),argv:['synthetic.exe']};
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(stage,'desktop/daily-release.js'),'utf8'),{module,process,require:n=>n==='node:fs'?io:n==='node:path'?path:n==='node:crypto'?require(n):assert.fail(n)});
 const daily=module.exports,note=()=>{};note.install=()=>{};
 vm.runInNewContext(fs.readFileSync(path.join(stage,'desktop/daily-release-launch.js'),'utf8'),{module:{exports:{}},process,require:n=>{
  if(n==='electron')return{app,dialog:{showErrorBox:()=>calls.push(['error'])}};
  if(n==='./owned-boot-note.cjs')return note;
  if(n==='../package.json')return metadata;
  if(n==='./daily-release')return daily;
  if(n==='./runtime-status-export')return require(path.join(stage,'desktop/runtime-status-export'));
  if(n==='./main'){calls.push(['main']);return{};}assert.fail(n);
 }});
 assert(calls.some(c=>c[0]==='main'));assert(!calls.some(c=>c[0]==='error'||c[0]==='exit'));
 assert.equal(environment.WHALE_ENGINE_PORT,'18298');assert.equal(environment.WHALE_R28_UNIFIED,'1');assert.equal(environment.WHALE_R29_EXISTING_GALLERY,'1');assert.equal(environment.DESKTOP_RUNTIME_STATUS_EXPORT,'r18-v1');
 assert.equal(Object.hasOwn(environment,'DEEPSEEK_API_KEY'),false);assert.equal(Object.hasOwn(environment,'DESKTOP_QQ_ENABLED'),false);
 assert(calls.find(c=>c[0]==='profile')[2].endsWith('WhaleBuddy-R28-Unified-Daily-20261112'));
 const preferences=[...files].find(([f])=>f.endsWith('preferences.json'));assert.equal(JSON.parse(preferences[1]).qqChannelEnabled,false);
 assert([...files].find(([f])=>f.endsWith('.env'))[1].includes('LLM_RETRIES=0'));assert(![...files].some(([f])=>/R19|R27/.test(f)));
});
