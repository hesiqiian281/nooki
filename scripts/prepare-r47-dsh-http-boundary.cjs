'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),prior=path.join(root,'.runtime-cache/r47-dsh-http-protocol-20261116'),out=path.join(root,'.runtime-cache/r47-dsh-http-boundary-20261116');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
assert(!fs.existsSync(out),'new isolated directory required');
const manifest=JSON.parse(fs.readFileSync(path.join(prior,'source-manifest.json'),'utf8'));
for(const row of manifest.sources)assert.equal(sha(fs.readFileSync(path.join(prior,'candidate-source/engine',row.file))),row.sha256);
fs.mkdirSync(path.join(out,'candidate-source/engine/core'),{recursive:true});
for(const row of manifest.sources)fs.copyFileSync(path.join(prior,'candidate-source/engine',row.file),path.join(out,'candidate-source/engine',row.file));
for(const file of ['HANDOFF.md','TODO.md'])fs.copyFileSync(path.join(root,file),path.join(out,file+'.before'));
const git=args=>{const r=cp.spawnSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8'});assert.equal(r.status,0);return r.stdout;};
// Move only our just-created status note, not a member of the prior seal.
const scratch=path.join(prior,'git-next-turn-start.txt'),target=path.join(out,'git-before.txt');
if(fs.existsSync(scratch)){assert(path.resolve(scratch).startsWith(root+path.sep));assert(target.startsWith(root+path.sep));fs.renameSync(scratch,target);}else fs.writeFileSync(target,git(['status','--short','--untracked-files=all']));
fs.writeFileSync(path.join(out,'git-identity.txt'),git(['branch','--show-current'])+git(['log','-6','--oneline']));
const child='scripts/fixtures/r47-dsh-boundary-lease-child.py';assert(!fs.existsSync(path.join(root,child)));
const oldChild=fs.readFileSync(path.join(root,'scripts/fixtures/r47-dsh-http-lease-child.py'),'utf8');
assert(oldChild.includes('r47-dsh-http-protocol-20261116'));
fs.writeFileSync(path.join(root,child),oldChild.replaceAll('r47-dsh-http-protocol-20261116','r47-dsh-http-boundary-20261116'));
fs.writeFileSync(path.join(out,'admission.json'),JSON.stringify({scope:'custom_profile_boundary_audit_stop_before_live',previousSources:manifest.sources,
  previousCompletionSha256:sha(fs.readFileSync(path.join(prior,'completion.json'))),previousSourceManifestSha256:sha(fs.readFileSync(path.join(prior,'source-manifest.json'))),
  realConnectionAllowed:false,realDshStarts:0,notes:['No functional source changes: stop if actual containment cannot be established','Only own temporary status note was moved out of prior directory']},null,2));
console.log(JSON.stringify({ok:true,inheritedSources:manifest.sources.length,realConnectionAllowed:false}));
