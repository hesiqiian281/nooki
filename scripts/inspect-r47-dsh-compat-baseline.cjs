'use strict';
// Public installed code + frozen artifacts only; no DSH import or service probe.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-dsh-compat-plan-20261115'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
assert(!fs.existsSync(e),'use a new evidence directory');fs.mkdirSync(e);
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
for(const name of ['HANDOFF.md','TODO.md'])fs.copyFileSync(path.join(root,name),path.join(e,name+'.before'),fs.constants.COPYFILE_EXCL);
const git=args=>{const r=cp.spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(r.status,0);return r.stdout;};
const status=git(['status','--short','--untracked-files=all']);fs.writeFileSync(path.join(e,'git-before.txt'),status);
const branch=git(['branch','--show-current']).trim(),commits=git(['log','-6','--oneline']);fs.writeFileSync(path.join(e,'git-identity.txt'),branch+'\n'+commits);
const manifestBytes=fs.readFileSync(path.join(c,'manifest.json'));assert.equal(hash(manifestBytes),'d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907');
const manifest=JSON.parse(manifestBytes),runtime=JSON.parse(fs.readFileSync(path.join(c,'stage/app/desktop/r24-dsh-runtime.json'),'utf8'));
const metadata=JSON.parse(fs.readFileSync(path.join(runtime.installed,'package.json'),'utf8'));
const files=Object.entries(runtime.pin.files).map(([file,expected])=>({file,sha256:hash(fs.readFileSync(path.join(runtime.installed,file))),expected}));
assert(files.every(r=>r.sha256===r.expected));assert.equal(metadata.version,runtime.pin.version);
const node=cp.spawnSync(runtime.node,['--version'],{encoding:'utf8',windowsHide:true});assert.equal(node.status,0);
const checked=['core/dsh.py','core/dshauth.py','core/r24_dsh.py','core/shared_dsh_tasks.py','core/r24_work_history.py','core/desktop_chat_input.py','core/desktop_relation.py','plugins/desktop_app.py'];
for(const file of checked)assert.equal(hash(fs.readFileSync(path.join(c,'bundle/win-unpacked/resources/engine',file))),manifest['resources/engine/'+file],file);
const oldOverlay=path.join(root,'.runtime-cache/r47-dsh-natural-proposal-20261115'),overlayManifest=JSON.parse(fs.readFileSync(path.join(oldOverlay,'overlay-manifest.json'),'utf8'));
for(const r of overlayManifest.files)assert.equal(hash(fs.readFileSync(path.join(oldOverlay,'overlay/engine',r.file))),r.overlaySha256);
const result={method:'read_public_metadata_and_hashes_no_import_or_network',branch,head:commits.split('\n')[0],dirtyEntries:status.trim().split(/\r?\n/).length,
 candidateVersion:'ph1-r47-sticker-protocol',manifestSha256:hash(manifestBytes),installedPublic:{name:metadata.name,version:metadata.version,bin:metadata.bin,repository:metadata.repository,node:node.stdout.trim()},
 expectedVersion:runtime.pin.version,pins:files,allPinsMatch:true,backendFiles:checked,previousOverlayIntact:overlayManifest.files,
 dshCliStarts:0,dshRpcRequests:0,credentialsRead:0,privateDataRead:0,softwareDownloads:0,productionPortUsed:false};
fs.writeFileSync(path.join(e,'local-public-baseline.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify({ok:true,branch,dirtyEntries:result.dirtyEntries,node:result.installedPublic.node,installed:metadata.version,matchingPins:files.length,checkedBackendFiles:checked.length,servicesStarted:0}));
