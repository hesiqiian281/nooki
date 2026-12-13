'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),prior=path.join(root,'.runtime-cache/r47-dsh-http-boundary-20261116'),out=path.join(root,'.runtime-cache/r47-dsh-minimal-runtime-20261116');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>fs.readFileSync(p);
assert(!fs.existsSync(out),'fresh evidence directory required');
const previous=JSON.parse(read(path.join(prior,'completion.json')));
for(const row of previous.sources)assert.equal(hash(read(path.join(prior,'candidate-source/engine',row.file))),row.sha256);
fs.mkdirSync(path.join(out,'candidate-source/engine/core'),{recursive:true});
for(const row of previous.sources)fs.copyFileSync(path.join(prior,'candidate-source/engine',row.file),path.join(out,'candidate-source/engine',row.file));
for(const file of ['HANDOFF.md','TODO.md'])fs.copyFileSync(path.join(root,file),path.join(out,file+'.before'));
const git=args=>{const r=cp.spawnSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:4*1024*1024});assert.equal(r.status,0);return r.stdout;};
fs.writeFileSync(path.join(out,'git-before.txt'),git(['status','--short','--untracked-files=all']));
fs.writeFileSync(path.join(out,'git-identity.txt'),git(['branch','--show-current'])+git(['log','-6','--oneline']));
fs.writeFileSync(path.join(out,'admission.json'),JSON.stringify({previousSources:previous.sources,previousCompletionSha256:hash(read(path.join(prior,'completion.json'))),
  parentScope:previous.scope,realDshStartupAuthorized:false,realConnectionAllowed:false,privateDataAllowed:false},null,2));
console.log(JSON.stringify({ok:true,inheritedSources:previous.sources.length,realDshStartupAuthorized:false}));
