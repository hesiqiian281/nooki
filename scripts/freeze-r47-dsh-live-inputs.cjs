'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.runtime-cache/r47-dsh-live-candidate-20261116'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const admission=JSON.parse(fs.readFileSync(path.join(out,'admission.json'),'utf8')),files=new Map();
for(const log of ['http-happy-fence.log','http-listen-failure-final.log','http-auth-failure-final.log']){
  const run=JSON.parse(fs.readFileSync(path.join(out,log),'utf8').split(/\r?\n/).find(l=>l.startsWith('{"which":')));assert.equal(run.exit,0);
  const result=JSON.parse(fs.readFileSync(path.join(run.owned,'result.json'),'utf8'));
  for(const row of result.loadedFiles){assert.equal(sha(fs.readFileSync(row.file)),row.sha256);if(row.file.toLowerCase().startsWith(path.resolve(admission.installed).toLowerCase()+path.sep))files.set(path.relative(admission.installed,row.file).replaceAll('\\','/'),row.sha256);}
}
const candidate=[];
function walk(directory){for(const e of fs.readdirSync(directory,{withFileTypes:true})){const file=path.join(directory,e.name);if(e.isDirectory())walk(file);else if(!e.name.endsWith('.pyc'))candidate.push({file:path.relative(out,file).replaceAll('\\','/'),sha256:sha(fs.readFileSync(file))});}}
walk(path.join(out,'candidate-source'));
const helpers=['scripts/run-r47-dsh-one-audit.py'].map(file=>({file,sha256:sha(fs.readFileSync(path.join(root,file)))}));
fs.writeFileSync(path.join(out,'reviewed-runtime-inputs.json'),JSON.stringify({public:[...files].map(([file,sha256])=>({file,sha256})),candidate,helpers,nodeSha256:crypto.createHash('sha256').update(fs.readFileSync(admission.node)).digest('hex'),realStartupAuthorized:false},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({public:files.size,candidate:candidate.length,helpers:helpers.length,realStartupAuthorized:false}));
