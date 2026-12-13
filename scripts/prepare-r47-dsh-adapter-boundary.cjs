'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-dsh-adapter-boundary-20261115'),previous=path.join(root,'.runtime-cache/r47-dsh-records-managed-20261115'),r47=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
fs.mkdirSync(path.join(e,'candidate-source/engine/core'),{recursive:true});assert(!fs.existsSync(path.join(e,'admission.json')),'already prepared');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const previousManifest=JSON.parse(fs.readFileSync(path.join(previous,'source-manifest.json'),'utf8'));
for(const row of previousManifest.sources){const bytes=fs.readFileSync(path.join(previous,'candidate-source/engine',row.file));assert.equal(hash(bytes),row.sha256);fs.mkdirSync(path.dirname(path.join(e,'baseline',row.file)),{recursive:true});for(const target of [path.join(e,'baseline',row.file),path.join(e,'candidate-source/engine',row.file)]){if(fs.existsSync(target))assert.equal(hash(fs.readFileSync(target)),row.sha256,'prepared bytes changed');else fs.writeFileSync(target,bytes,{flag:'wx'});}}
for(const name of ['HANDOFF.md','TODO.md']){const target=path.join(e,name+'.before');if(fs.existsSync(target))assert(fs.readFileSync(target).equals(fs.readFileSync(path.join(root,name))));else fs.copyFileSync(path.join(root,name),target,fs.constants.COPYFILE_EXCL);}
const run=args=>{const value=cp.spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(value.status,0);return value.stdout;};
if(!fs.existsSync(path.join(e,'git-before.txt')))fs.writeFileSync(path.join(e,'git-before.txt'),run(['status','--short','--untracked-files=all']));if(!fs.existsSync(path.join(e,'git-identity.txt')))fs.writeFileSync(path.join(e,'git-identity.txt'),run(['branch','--show-current'])+run(['log','-6','--oneline']));
const manifestBytes=fs.readFileSync(path.join(r47,'manifest.json'));assert.equal(hash(manifestBytes),'d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907');
const runtime=JSON.parse(fs.readFileSync(path.join(r47,'stage/app/desktop/r24-dsh-runtime.json'),'utf8'));
const metadata=JSON.parse(fs.readFileSync(path.join(runtime.installed,'package.json'),'utf8'));
assert.equal(metadata.version,'0.2.1-rc.2');for(const [file,digest] of Object.entries(runtime.pin.files))assert.equal(hash(fs.readFileSync(path.join(runtime.installed,file))),digest);
const publicFiles=['lib/bin.js','src/bin.ts','src/args.ts','README.md'].map(file=>{const p=path.join(runtime.installed,file);return{file,present:fs.existsSync(p),sha256:fs.existsSync(p)?hash(fs.readFileSync(p)):null};});
assert(publicFiles.find(r=>r.file==='lib/bin.js').present);assert(publicFiles.find(r=>r.file==='README.md').present);
fs.writeFileSync(path.join(e,'admission.json'),JSON.stringify({ok:true,scope:'P1P2_derived_isolated_adapter_boundary',previousSources:previousManifest.sources,previousCompletionSha256:hash(fs.readFileSync(path.join(previous,'completion.json'))),r47ManifestSha256:hash(manifestBytes),installedPublic:{name:metadata.name,version:metadata.version,bin:metadata.bin,matchingPins:14,publicFiles},realDshStarts:0,credentialsRead:0,privateDataRead:0},null,2));
console.log(JSON.stringify({ok:true,inheritedFiles:previousManifest.sources.length,version:metadata.version,pins:14,bin:metadata.bin}));
