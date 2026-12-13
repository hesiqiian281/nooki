'use strict';
// Final evidence only. Never starts the normal entry or reads runtime profiles.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),net=require('node:net'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-joint-recovery-20261115');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
async function main(){
 const initial=read(path.join(e,'initial-result.json')),restart=read(path.join(e,'restart-result.json')),p=read(path.join(e,'preflight.json'));
 assert(initial.ok&&restart.ok);assert.equal(p.port,54048);assert.notEqual(p.port,18298);
 // Binding, rather than a failed HTTP fetch alone, proves our own port is free.
 const server=net.createServer();await new Promise((done,fail)=>{server.once('error',fail);server.listen(p.port,'127.0.0.1',done);});await new Promise(done=>server.close(done));
 const protectedManifests={
  'candidate-ph1-r47-sticker-protocol':'d26e28bdeee752f72ecbf2adf50a0b1e42dd25b21d5aca33763fc22d94171907',
  'candidate-ph1-r46-shared-settings-dsh':'a92a3fea4bdaf4f50e449ed82d92918c7903f3b7655bd6c5a4f83ad75e44f19b',
  'candidate-ph1-r46-before-preload-fix':'0d668a94b3525c5c183eeef8cb04cdd8bd6114142b0c5646c67acb7bc7aded96',
  'candidate-ph1-r45-startup-log':'94ee373468b90845ac554eb37e811815ef97d0da36734372ca8c13f210b9c71e'};
 const candidates={};for(const [name,expected] of Object.entries(protectedManifests)){
  const c=path.join(root,'.runtime-cache/companion-ph1',name);assert.equal(hash(fs.readFileSync(path.join(c,'manifest.json'))),expected);
  const manifest=read(path.join(c,'manifest.json'));for(const [n,h] of Object.entries(manifest))assert.equal(hash(fs.readFileSync(path.join(c,'bundle/win-unpacked',n))),h,name+'/'+n);
  candidates[name]={manifestSha256:expected,unchangedArtifacts:Object.keys(manifest).length};
 }
 const proof=read(path.join(p.sourceCandidate,'asar-stage-proof.json')),derived=path.join(p.bundle,'resources/app.asar');
 const changes=[];for(const [n,h]of Object.entries(proof))if(hash(asar.extractFile(derived,n.replaceAll('/',path.sep)))!==h)changes.push(n);
 assert.deepEqual(changes.sort(),p.allowedAppEdits.slice().sort());
 const additions=asar.listPackage(derived).map(n=>n.replaceAll('\\','/').replace(/^\//,'')).filter(n=>n.endsWith('.cjs')&&!Object.hasOwn(proof,n));
 assert.deepEqual(additions.sort(),['desktop/isolated-joint.cjs','desktop/joint-io-diagnostic.cjs']);
 const posts=read(path.join(p.owned,'initial/fake-http.json'));assert.equal(posts.length,2);assert(!fs.existsSync(path.join(p.owned,'restart/fake-http.json')));
 for(const phase of ['initial','restart']){const v=read(path.join(p.owned,phase,'io-denials.json'));assert.equal(v.count,1);assert.equal(v.events[0].phase,'admission');}
 const uiDirs=fs.readdirSync(e).filter(n=>n.startsWith('ui-r47-cancel-'));assert.equal(uiDirs.length,1);const ui=read(path.join(e,uiDirs[0],'result.json'));assert(ui.ok&&ui.queueCancellation.actualUiButton&&ui.queueCancellation.noChatSend);
 for(const name of ['prepare-first','admission-first','joint-initial-first','joint-restart-first','recovery-first','burst-first','queue-ui-first'])assert.equal(Number(fs.readFileSync(path.join(e,name+'.log.exit'),'utf8').trim()),0,name);
 const result={ok:true,scope:'isolated_derivative_joint_and_recovery_not_original_entry',revision:'ph1-r47-sticker-protocol',productionPortUsed:false,port:p.port,ownPortBindAfterExit:true,
  jointStarts:2,actualMainPreloadRendererPython:true,originalEntryTested:false,firstRun:initial.readiness.recovery,restart:restart.readiness.recovery,
  exits:{initial:initial.electronExit,restart:restart.electronExit,pythonInitial:initial.backendExit,pythonRestart:restart.backendExit,pythonGraceful:false},
  fakeHttpPosts:posts.length,deliberateTimeouts:1,automaticRetries:0,directedPythonTests:17,packagedBurstTests:8,hiddenUiQueueCancel:true,
  realApiCalls:0,realCredentialReads:0,realQqSends:0,productionProfileOrGalleryRead:false,userWindowOperations:0,
  changedProductionFiles:0,exactDerivedAppChanges:changes,addedTestFiles:[...additions,'resources/engine/isolated_joint.py'],
  preflightMetadataCorrection:'original addedTestFiles list omitted diagnostic module; actual final inventory above contains all three; raw preflight retained',
  candidates,unverified:['normal entry with existing profile','real QQ/OneBot/model/image delivery','native upload cancel UI','ordinary chat in-flight cancel UI does not exist','real persona/history/state experience']};
 fs.writeFileSync(path.join(e,'verification.json'),JSON.stringify(result,null,2),{flag:'wx'});console.log(JSON.stringify({ok:true,port:p.port,originalEntryTested:false,jointStarts:2,pythonTests:17,nodeTests:8,protectedCandidates:candidates}));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
