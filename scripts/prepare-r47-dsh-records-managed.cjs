'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-dsh-records-managed-20261115'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
const source=path.join(e,'candidate-source/engine/core'),old=path.join(root,'.runtime-cache/r47-dsh-natural-proposal-20261115');
fs.mkdirSync(source,{recursive:true});assert(!fs.existsSync(path.join(e,'admission.json')),'already admitted');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const manifestBytes=fs.readFileSync(path.join(candidate,'manifest.json'));assert.equal(hash(manifestBytes),'d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907');
const manifest=JSON.parse(manifestBytes);
for(const name of ['HANDOFF.md','TODO.md'])fs.copyFileSync(path.join(root,name),path.join(e,name+'.before'),fs.constants.COPYFILE_EXCL);
const git=cp.spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(git.status,0);fs.writeFileSync(path.join(e,'git-before.txt'),git.stdout);
const baselines={};
for(const name of ['dsh.py','desktop_background_tasks.py','r24_work_history.py','r24_dsh.py','shared_dsh_tasks.py']){
 const rel='resources/engine/core/'+name,bytes=fs.readFileSync(path.join(candidate,'bundle/win-unpacked',rel));assert.equal(hash(bytes),manifest[rel]);
 fs.mkdirSync(path.join(e,'baseline/core'),{recursive:true});fs.writeFileSync(path.join(e,'baseline/core',name),bytes,{flag:'wx'});baselines[name]=hash(bytes);
 if(['dsh.py','desktop_background_tasks.py'].includes(name))fs.writeFileSync(path.join(source,name),bytes,{flag:'wx'});
}
const previous=JSON.parse(fs.readFileSync(path.join(old,'overlay-manifest.json'),'utf8'));
for(const row of previous.files){const bytes=fs.readFileSync(path.join(old,'overlay/engine',row.file));assert.equal(hash(bytes),row.overlaySha256);}
fs.copyFileSync(path.join(old,'overlay/engine/core/shared_dsh_tasks.py'),path.join(source,'shared_dsh_tasks.py'),fs.constants.COPYFILE_EXCL);
const pin=JSON.parse(fs.readFileSync(path.join(candidate,'stage/app/desktop/r24-dsh-runtime.json'),'utf8'));
assert.equal(JSON.parse(fs.readFileSync(path.join(pin.installed,'package.json'),'utf8')).version,pin.pin.version);
for(const [name,digest] of Object.entries(pin.pin.files))assert.equal(hash(fs.readFileSync(path.join(pin.installed,name))),digest);
fs.writeFileSync(path.join(e,'admission.json'),JSON.stringify({ok:true,base:'ph1-r47-sticker-protocol',manifestSha256:hash(manifestBytes),baselines,previousOverlay:previous.files,installedVersion:pin.pin.version,pinsMatch:14,scope:'isolated_source_candidate_fake_service_only',productionWrites:0,realDshStarts:0},null,2));
console.log(JSON.stringify({ok:true,candidateSource:source,baselineFiles:5,previousRepairFiles:2,pins:14}));
