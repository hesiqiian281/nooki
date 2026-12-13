'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-dsh-natural-proposal-20261115'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
fs.mkdirSync(e);for(const n of ['HANDOFF.md','TODO.md'])fs.copyFileSync(path.join(root,n),path.join(e,n+'.before'),fs.constants.COPYFILE_EXCL);
const status=cp.spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(status.status,0);fs.writeFileSync(path.join(e,'git-before.txt'),status.stdout,{flag:'wx'});
assert.equal(hash(fs.readFileSync(path.join(c,'manifest.json'))),'d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907');
const proof=JSON.parse(fs.readFileSync(path.join(c,'asar-stage-proof.json'),'utf8'));
const modules=['r26-dsh-chat-bridge.js','r26-dsh-router.js','r26-dsh-result.js','r26-dsh-session.js','r26-capability-ipc.js','r24-readonly-task.js','r24-work-host.js','r24-dsh-runtime.json','ipc-chat.js','ipc-napcat-background.js','r28-work-progress.js','dsh-directory-facts.js','dsh-directory-list.js','dsh-readonly-errors.js','dsh-readonly-bridge/index.js','dsh-readonly-bridge/acp-executor.js','dsh-readonly-bridge/reasoning-broker.js','dsh-readonly-bridge/runtime/acp-worker.mjs','dsh-readonly-bridge/runtime/offline-guard.cjs','dsh-readonly-bridge/runtime/read-tool.mjs','dsh-readonly-bridge/runtime/hosted-model.mjs'];
const compared={};for(const name of modules){const rel='desktop/'+name,b=asar.extractFile(path.join(c,'bundle/win-unpacked/resources/app.asar'),rel.replaceAll('/',path.sep));assert.equal(hash(b),proof[rel]);assert.equal(hash(fs.readFileSync(path.join(c,'stage/app',rel))),proof[rel]);const local=path.join(root,rel);compared[rel]={sha256:proof[rel],rootSource:!fs.existsSync(local)?'missing':hash(fs.readFileSync(local))===proof[rel]?'same':'different'};}
const runtime=JSON.parse(fs.readFileSync(path.join(c,'stage/app/desktop/r24-dsh-runtime.json'),'utf8'));
const publicFiles=Object.entries(runtime.pin.files).map(([name,digest])=>({file:name,matches:hash(fs.readFileSync(path.join(runtime.installed,name)))===digest}));
const actualVersion=JSON.parse(fs.readFileSync(path.join(runtime.installed,'package.json'),'utf8')).version;
const publicRuntime={scope:'public_installed_code_only_no_private_config_no_runtime_probe',actualVersion,expectedVersion:runtime.pin.version,nodeExists:fs.existsSync(runtime.node),files:publicFiles,allMatch:publicFiles.every(x=>x.matches)};
fs.writeFileSync(path.join(e,'installed-public-runtime.json'),JSON.stringify(publicRuntime,null,2),{flag:'wx'});
const engine=['core/r26_capability_host.py','core/natural_capability_router.py','core/desktop_reply_protocol.py','core/r24_dsh.py','core/r24_work_history.py','core/r24_budget.py','core/shared_dsh_tasks.py','core/desktop_background_tasks.py','core/dsh.py','plugins/desktop_app.py'];
const manifest=JSON.parse(fs.readFileSync(path.join(c,'manifest.json'),'utf8'));
for(const rel of engine){const key='resources/engine/'+rel;assert.equal(hash(fs.readFileSync(path.join(c,'bundle/win-unpacked',key))),manifest[key]);}
fs.writeFileSync(path.join(e,'admission.json'),JSON.stringify({ok:true,candidate:c,version:'ph1-r47-sticker-protocol',originalStarts:0,productionPortUsed:false,sourceComparison:compared,engineFiles:engine,publicRuntimeChecked:true},null,2),{flag:'wx'});
console.log(JSON.stringify({ok:true,compared:modules.length,engineFiles:engine.length,publicRuntimeVersion:actualVersion,pinsMatch:publicRuntime.allMatch,started:false}));
