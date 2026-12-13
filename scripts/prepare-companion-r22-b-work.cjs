'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const {sha}=require('../desktop/b-work-trial/resources'),{capture}=require('../desktop/work-trial/runtime-pin');
const root=path.resolve(__dirname,'..'),base=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(base,'candidate-ph1-r21-readonly-work'),candidate=path.join(base,'candidate-ph1-r22-b-dsh');
const evidence=path.join(base,'r22-evidence-20261111'),launcher=path.join(root,'Start-Companion-B-DSH-R22.cmd');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const additions=['desktop/b-work-trial/main.cjs','desktop/b-work-trial/preload.cjs','desktop/b-work-trial/task-host.js','desktop/b-work-trial/acp-executor.js','desktop/b-work-trial/model-broker.js','desktop/b-work-trial/intent.js','desktop/b-work-trial/resources.js','ui/b-work-trial.html','ui/b-work-trial.js','ui/b-work-trial.css'];
const runtimes=['offline-guard.cjs','acp-worker.mjs','read-tool.mjs','hosted-model.mjs'];
function list(dir,prefix=''){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(row=>{assert(!row.isSymbolicLink());const rel=prefix+row.name;return row.isDirectory()?list(path.join(dir,row.name),rel+'/'):[rel];});}
async function main(){
 assert.equal(process.argv.length,2);assert(!fs.existsSync(candidate)&&!fs.existsSync(launcher),'R22 occupied; do not overwrite');
 const protectedFiles={};
 for(const name of ['candidate-ph1-r19','candidate-ph1-r20-n1-max','candidate-ph1-r21-readonly-work']){
  const directory=path.join(base,name);
  for(const [rel,digest] of Object.entries(read(path.join(directory,'manifest.json')))){
   assert(!path.isAbsolute(rel)&&!rel.includes('..'));const file=path.join(directory,'bundle/win-unpacked',rel);assert.equal(sha(fs.readFileSync(file)),digest,file);protectedFiles[path.relative(root,file)]=digest;
  }
 }
 for(const name of fs.readdirSync(root).filter(name=>/^Start-Companion.*\.cmd$/.test(name)))protectedFiles[name]=sha(fs.readFileSync(path.join(root,name)));
 for(const name of ['engine/core/prompt.py','engine/core/personas.py','engine/core/chatlog.py','engine/core/chat_service.py','engine/core/n1_trial_session.py','engine/n1_trial.py',
  ...list(path.join(root,'desktop/work-trial')).map(name=>'desktop/work-trial/'+name),
  'desktop/n1-trial/main.cjs','desktop/n1-trial/preload.cjs','ui/n1-trial.html','ui/n1-trial.js','ui/n1-trial.css','ui/work-trial.html','ui/work-trial.js','ui/work-trial.css'])protectedFiles[name]=sha(fs.readFileSync(path.join(root,name)));
 const frozen='.runtime-cache/short-style-ab-scale-20261111-dot';
 for(const name of ['short-style.txt','plan.json','requests.synthetic.json','cases.synthetic.json','results/responses.jsonl','results/journal.jsonl','results/mapping.json','analysis-summary.json','run-files.sha256.json','source-hashes.json']){
  const rel=path.join(frozen,name);protectedFiles[rel]=sha(fs.readFileSync(path.join(root,rel)));
 }
 const oldExperiment='.runtime-cache/companion-ab-experiment/on1-continuous-500-20261110-081608';
 for(const [rel,digest] of Object.entries(read(path.join(root,oldExperiment,'execution-files.after-run.json')).files)){
  const file=path.join(root,oldExperiment,rel);assert.equal(sha(fs.readFileSync(file)),digest);protectedFiles[path.relative(root,file)]=digest;
 }
 fs.writeFileSync(path.join(evidence,'protected-before.json'),JSON.stringify(protectedFiles,null,2),{flag:'wx'});
 const style=fs.readFileSync(path.join(root,frozen,'short-style.txt'));
 assert.equal(sha(style),'c82d15cf18f01734d2e82a7f9b6eb5873590dc9feed0e11159359ec7e08bb7b3');
 const bundle=path.join(candidate,'bundle/win-unpacked'),input=path.join(candidate,'input');fs.mkdirSync(candidate);
 for(const rel of Object.keys(read(path.join(prior,'manifest.json')))){
  const to=path.join(bundle,rel==='WhaleBuddyReadonlyWork.exe'?'WhaleBuddyBWork.exe':rel);fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(path.join(prior,'bundle/win-unpacked',rel),to,fs.constants.COPYFILE_EXCL);
 }
 const archive=path.join(bundle,'resources/app.asar');asar.extractAll(archive,input);
 for(const rel of additions){const to=path.join(input,rel);assert(!fs.existsSync(to));fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(path.join(root,rel),to,fs.constants.COPYFILE_EXCL);}
 const metadata=read(path.join(input,'package.json'));Object.assign(metadata,{main:'desktop/b-work-trial/main.cjs',name:'whalebuddy-b-dsh-r22',productName:'鲸鱼娘B短回复与DSH只读工作',whaleExperienceRevision:'ph1-r22-b-dsh-controlled'});fs.writeFileSync(path.join(input,'package.json'),JSON.stringify(metadata,null,2)+'\n');
 await asar.createPackage(input,archive);
 for(const name of runtimes){const to=path.join(bundle,'resources/b-work-runtime',name);fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(path.join(root,'desktop/b-work-trial/runtime',name),to,fs.constants.COPYFILE_EXCL);}
 for(const rel of ['b_work_trial.py','core/b_work_trial_session.py'])fs.copyFileSync(path.join(root,'engine',rel),path.join(bundle,'resources/engine',rel),fs.constants.COPYFILE_EXCL);
 fs.writeFileSync(path.join(bundle,'resources/engine/b-short-style.txt'),style,{flag:'wx'});
 const config=read(path.join(prior,'bundle/win-unpacked/resources/work-executor.json'));config.pin=capture(config.installed);
 fs.writeFileSync(path.join(bundle,'resources/b-work-executor.json'),JSON.stringify(config,null,2),{flag:'wx'});
 const manifest=Object.fromEntries(list(bundle).map(rel=>[rel,sha(fs.readFileSync(path.join(bundle,rel)))]));fs.writeFileSync(path.join(candidate,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
 const sources=[...additions,...runtimes.map(n=>'desktop/b-work-trial/runtime/'+n),'engine/b_work_trial.py','engine/core/b_work_trial_session.py',path.join(frozen,'short-style.txt')];fs.writeFileSync(path.join(candidate,'source-hashes.json'),JSON.stringify(Object.fromEntries(sources.map(rel=>[rel,sha(fs.readFileSync(path.join(root,rel)))])),null,2),{flag:'wx'});
 const launch=fs.readFileSync(path.join(prior,'launch.cjs'),'utf8').replaceAll('WhaleBuddyReadonlyWork.exe','WhaleBuddyBWork.exe').replaceAll('userdata-work-r21','userdata-b-work-r22').replace('R21 readonly work prototype. Actual installed DSH ACP with deterministic offline model fixture. No key needed for synthetic read-only tasks. R19/R20/Clean/QQ stay untouched.','R22 B chat + controlled DSH read-only work. Manual official key stays in memory. Real supplier work path is offline-verified only; no synthetic success fallback. R19/R20/R21/Clean/QQ untouched.');
 fs.writeFileSync(path.join(candidate,'launch.cjs'),launch,{flag:'wx'});fs.copyFileSync(path.join(prior,'watch-child.cjs'),path.join(candidate,'watch-child.cjs'),fs.constants.COPYFILE_EXCL);
 fs.writeFileSync(launcher,'@echo off\r\nsetlocal\r\ncd /d "%~dp0"\r\n"D:\\chengku2\\node\\node.exe" "%~dp0.runtime-cache\\companion-ph1\\candidate-ph1-r22-b-dsh\\launch.cjs"\r\nif errorlevel 1 pause\r\n',{flag:'wx'});
 for(const [rel,digest] of Object.entries(protectedFiles))assert.equal(sha(fs.readFileSync(path.join(root,rel))),digest,rel);
 const result={candidate,launcher,artifacts:Object.keys(manifest).length,sourcePins:sources.length,protectedFiles:Object.keys(protectedFiles).length,realCalls:0,keyReads:0,userDataCopied:false};fs.writeFileSync(path.join(evidence,'prepare-result.json'),JSON.stringify(result,null,2),{flag:'wx'});console.log(JSON.stringify(result));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
