'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.runtime-cache/r47-dsh-offline-repair-20261116');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>fs.readFileSync(p),admission=JSON.parse(read(path.join(out,'admission.json')));
assert(!fs.existsSync(path.join(out,'reviewed-runtime-inputs.json')),'freeze exists; preserve before updating');
const source=[];
function walk(directory){for(const e of fs.readdirSync(directory,{withFileTypes:true})){const file=path.join(directory,e.name);if(e.isDirectory())walk(file);else if(!e.name.endsWith('.pyc'))source.push({file:path.relative(out,file).replaceAll('\\','/'),sha256:sha(read(file))});}}
walk(path.join(out,'candidate-source'));
const log=read(path.join(out,'components-first.log')).toString('utf8'),run=JSON.parse(log.split(/\r?\n/).find(l=>l.startsWith('{"which":')));assert.equal(run.exit,0);
const component=JSON.parse(read(path.join(run.owned,'result.json'))),publicFiles=[];
for(const row of component.loadedFiles){assert.equal(sha(read(row.file)),row.sha256);if(row.file.toLowerCase().startsWith(path.resolve(admission.installed).toLowerCase()+path.sep))publicFiles.push({file:path.relative(admission.installed,row.file).replaceAll('\\','/'),sha256:row.sha256});}
const helperNames=['scripts/run-r47-dsh-repaired-audit.py',path.relative(root,path.join(out,'synthetic-outside-marker.txt')).replaceAll('\\','/')];
const helpers=helperNames.map(file=>({file,sha256:sha(read(path.join(root,file)))}));
const previousManifest=path.join(out,'source-manifest.json');
fs.renameSync(previousManifest,path.join(out,'baseline-evidence/source-manifest-before-repair.json'));
fs.writeFileSync(previousManifest,JSON.stringify({sources:source,base:'candidate_batch_root',realStartupAuthorized:false},null,2)+'\n',{flag:'wx'});
fs.writeFileSync(path.join(out,'reviewed-runtime-inputs.json'),JSON.stringify({public:publicFiles,candidate:source,helpers,
  nodeSha256:sha(read(admission.node)),realStartupAuthorized:false},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({sources:source.length,public:publicFiles.length,helpers:helpers.length,realStartupAuthorized:false}));
