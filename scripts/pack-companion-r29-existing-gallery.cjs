'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery'),e=path.join(root,'.runtime-cache/r29-gallery-20261112');
const bundle=path.join(c,'bundle/win-unpacked'),app=path.join(c,'stage/app'),prior=path.resolve(c,'../candidate-ph1-r28-unified-daily/bundle/win-unpacked');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex'),read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const archive=(file,name)=>asar.extractFile(file,name.split('/').join(path.sep));
function files(dir,prefix=''){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(item=>{assert(!item.isSymbolicLink());const n=prefix+item.name;return item.isDirectory()?files(path.join(dir,item.name),n+'/'):[n];});}
async function main(){
 assert(!fs.existsSync(path.join(c,'manifest.json')),'already sealed');assert(!fs.existsSync(path.join(root,'Start-Companion-R29-Existing-Gallery.cmd')),'launcher exists');
 const owner=read(path.join(e,'owner.json'));assert.equal(owner.taskId,'whale-r29-existing-gallery-20261112');assert.equal(owner.ownerThreadId,'01a1b0f7-85f8-74d2-8531-eebe1b911fc4');
 const protectedFiles=read(path.join(e,'protected-before.json'));for(const [n,h]of Object.entries(protectedFiles))assert.equal(sha(fs.readFileSync(path.join(root,n))),h,'old artifact '+n);
 const baseline=read(path.join(c,'baseline-manifest.json'));
 for(const rel of ['core/prompt.py','core/personas.py','core/chat_service.py','core/llm.py','core/desktop_memory.py','core/r28_runtime.py','core/r28_delivery_contract.py','core/r28_proactive_generation.py','plugins/console.py','webadmin/index.html','plugins/deepseek_chat.py','plugins/proactive.py']){
  const n='resources/engine/'+rel;assert.equal(sha(fs.readFileSync(path.join(bundle,n))),baseline[n],'out-of-scope source '+n);
 }
 const metadata=read(path.join(app,'package.json'));assert.equal(metadata.whaleExperienceRevision,'ph1-r29-existing-gallery');assert.equal(metadata.whaleReleaseChannel,'r29-existing-gallery-v1');
 const identity=fs.readFileSync(path.join(app,'desktop/daily-release.js'),'utf8');for(const text of ['WhaleBuddy-R28-Unified-Daily-20261112','port: 18298',"environment.WHALE_R29_EXISTING_GALLERY = '1'"])assert(identity.includes(text));
 const maps={'engine/core/r29_legacy_gallery.py':'resources/engine/core/r29_legacy_gallery.py','engine/core/r29_gallery_host.py':'resources/engine/core/r29_gallery_host.py',
  'desktop/r29-gallery-ipc.js':'app.asar/desktop/r29-gallery-ipc.js','ui/r29-gallery-ui.js':'app.asar/ui/r29-gallery-ui.js','ui/r29-gallery.css':'app.asar/ui/r29-gallery.css'};
 for(const [from,to]of Object.entries(maps))assert.equal(sha(fs.readFileSync(path.join(root,from))),sha(fs.readFileSync(to.startsWith('app.asar/')?path.join(app,to.slice(9)):path.join(bundle,to))),from);
 const stageFiles=files(app),knownTests=new Set(['desktop/r24-qq-enable.test.js','desktop/dsh-readonly-bridge/index.test.js','desktop/dsh-readonly-bridge/reasoning-broker.test.js']);
 const changes={};for(const n of stageFiles){assert(!/(^|\/)\.env($|\.)|__pycache__/.test(n));const bytes=fs.readFileSync(path.join(app,n));
  let old=null;try{old=archive(path.join(prior,'resources/app.asar'),n);}catch{ /* new owned module */ }
  if(/\.test\.[cm]?js$/.test(n)){assert(knownTests.has(n));assert(old&&sha(old)===sha(bytes));}
  if(!old||sha(old)!==sha(bytes))changes[n]={before:old?sha(old):null,after:sha(bytes)};
 }
 await asar.createPackage(app,path.join(bundle,'resources/app.asar'));
 const proof={};for(const n of stageFiles){const hash=sha(fs.readFileSync(path.join(app,n)));assert.equal(sha(archive(path.join(bundle,'resources/app.asar'),n)),hash,n);proof[n]=hash;}
 const manifest=Object.fromEntries(files(bundle).map(n=>[n,sha(fs.readFileSync(path.join(bundle,n)))]));
 for(const n of Object.keys(manifest))assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\/|__pycache__/i.test(n),'private artifact '+n);
 const result={taskId:owner.taskId,revision:metadata.whaleExperienceRevision,artifactCount:Object.keys(manifest).length,asarFileCount:stageFiles.length,protectedCount:Object.keys(protectedFiles).length,
  changed:Object.keys(manifest).filter(n=>manifest[n]!==baseline[n]),asarChanged:changes,rootModuleMappings:maps,
  profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,reusesR28Profile:true,profileCopied:false,galleryImagesCopied:false,applicationStarted:false,realApiCalls:0,qqSends:0};
 for(const [name,value]of [['pack-result.json',result],['asar-stage-proof.json',proof],['manifest.json',manifest]])fs.writeFileSync(path.join(c,name),JSON.stringify(value,null,2),{flag:'wx'});
 const command='@echo off\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r29-existing-gallery\\launch.cjs" %*\r\nif errorlevel 1 pause\r\n';fs.writeFileSync(path.join(root,'Start-Companion-R29-Existing-Gallery.cmd'),command,{flag:'wx'});
 const status=read(path.join(c,'stage-status.json'));Object.assign(status,{packaged:true,revision:result.revision});fs.writeFileSync(path.join(c,'stage-status.json'),JSON.stringify(status,null,2));
 console.log(JSON.stringify({artifacts:result.artifactCount,asar:result.asarFileCount,protected:result.protectedCount,changed:result.changed,reusesR28Profile:true,applicationStarted:false}));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
