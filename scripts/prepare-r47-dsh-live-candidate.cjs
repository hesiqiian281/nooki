'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),prior=path.join(root,'.runtime-cache/r47-dsh-minimal-runtime-20261116'),out=path.join(root,'.runtime-cache/r47-dsh-live-candidate-20261116');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');assert(!fs.existsSync(out),'fresh independent candidate required');
const manifest=JSON.parse(fs.readFileSync(path.join(prior,'source-manifest.json'),'utf8'));
const rows=[...manifest.inheritedEngineSources.map(r=>({...r,file:'candidate-source/engine/'+r.file})),...manifest.newMaterials];
for(const row of rows)assert.equal(sha(fs.readFileSync(path.join(prior,row.file))),row.sha256);
fs.mkdirSync(out);for(const row of rows){const target=path.join(out,row.file);assert(target.startsWith(out+path.sep));fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join(prior,row.file),target);}
for(const file of ['HANDOFF.md','TODO.md'])fs.copyFileSync(path.join(root,file),path.join(out,file+'.before'));
const git=args=>{const r=cp.spawnSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:4*1024*1024});assert.equal(r.status,0);return r.stdout;};
fs.writeFileSync(path.join(out,'git-before.txt'),git(['status','--short','--untracked-files=all']));
fs.writeFileSync(path.join(out,'git-identity.txt'),git(['branch','--show-current'])+git(['log','-6','--oneline']));
const descriptor=JSON.parse(fs.readFileSync(path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol/stage/app/desktop/r24-dsh-runtime.json'),'utf8'));
assert.equal(JSON.parse(fs.readFileSync(path.join(descriptor.installed,'package.json'),'utf8')).version,'0.2.1-rc.2');
for(const [file,hash] of Object.entries(descriptor.pin.files))assert.equal(sha(fs.readFileSync(path.join(descriptor.installed,file))),hash);
fs.writeFileSync(path.join(out,'admission.json'),JSON.stringify({previousFiles:rows,previousCompletionSha256:sha(fs.readFileSync(path.join(prior,'completion.json'))),installed:descriptor.installed,pins:descriptor.pin.files,node:'D:/chengku2/node/node.exe',realStartupAuthorized:false,securityChangesAuthorized:false},null,2));
console.log(JSON.stringify({ok:true,inherited:rows.length,realStartupAuthorized:false}));
