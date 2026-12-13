'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1'),e=path.join(root,'.runtime-cache/r47-sticker-trial-20261115');
const candidate=path.join(home,'candidate-ph1-r47-sticker-protocol'),prior=path.join(home,'candidate-ph1-r46-shared-settings-dsh');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'')),hashBytes=b=>crypto.createHash('sha256').update(b).digest('hex');
function hash(p){const h=crypto.createHash('sha256'),fd=fs.openSync(p,'r'),b=Buffer.alloc(1048576);try{for(let n;(n=fs.readSync(fd,b,0,b.length,null));)h.update(b.subarray(0,n));}finally{fs.closeSync(fd);}return h.digest('hex');}
const stamp=s=>s.replaceAll('r46-shared-settings-dsh','r47-sticker-protocol').replaceAll('R46 Shared Settings DSH','R47 Sticker Protocol').replaceAll('R46 · 共用主动与目录检查','R47 · 表情协议修复');
const manifest=read(path.join(candidate,'manifest.json')),proof=read(path.join(candidate,'asar-stage-proof.json')),old=read(path.join(prior,'manifest.json')),oldApp=read(path.join(prior,'asar-stage-proof.json'));
const source=read(path.join(root,'.runtime-cache/r46-sticker-protocol-20261115/source-manifest.json')),packed=read(path.join(e,'pack-result.json')),archive=path.join(candidate,'bundle/win-unpacked/resources/app.asar');
assert.equal(hash(path.join(root,'scripts/fixtures/r46-sticker-protocol.patch')),packed.patchSha256);assert.equal(packed.patchSha256,'f0b6678fe26b2c83b849ff632ec6c5152d7c45be887dfbc905e43273ca3136c8');
assert.equal(Object.keys(manifest).length,1606);assert.equal(Object.keys(proof).length,478);assert.equal(Object.keys(source).length,5);
for(const [name,value]of Object.entries(manifest))assert.equal(hash(path.join(candidate,'bundle/win-unpacked',name)),value,name);
for(const [name,value]of Object.entries(proof)){
 assert.equal(hashBytes(asar.extractFile(archive,name.split('/').join(path.sep))),value,name+' sealed');
 assert.equal(hash(path.join(candidate,'stage/app',name)),value,name+' stage');
}
const members=asar.listPackage(archive).map(n=>n.replace(/^[/\\]+/,'').replaceAll('\\','/')).filter(n=>!asar.statFile(archive,n.split('/').join(path.sep)).files);
assert.deepEqual(members.sort(),Object.keys(proof).sort());
const stamps=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/app-windows.js','ui/index.html','ui/app.js'];
for(const name of Object.keys(proof)){
 const bytes=asar.extractFile(archive,name.split('/').join(path.sep));
 if(stamps.includes(name))assert.equal(bytes.toString(),stamp(fs.readFileSync(path.join(prior,'stage/app',name),'utf8')),name+' exact metadata');
 else assert.equal(proof[name],oldApp[name],name+' unchanged');
}
for(const [name,row]of Object.entries(source)){
 assert.equal(hash(path.join(prior,'bundle/win-unpacked/resources',name)),row.before,name+' frozen before');
 assert.equal(hash(path.join(packed.sourceReplay,name)),row.after,name+' applied patch');
 const target=path.join(candidate,'bundle/win-unpacked/resources',name);
 if(name==='engine/plugins/desktop_app.py')assert.equal(fs.readFileSync(target,'utf8'),fs.readFileSync(path.join(packed.sourceReplay,name),'utf8').replace('ph1-r46-shared-settings-dsh','ph1-r47-sticker-protocol'));
 else assert.equal(hash(target),row.after,name+' shipped after');
}
assert.deepEqual(Object.keys(manifest).sort(),Object.keys(old).sort());
const changes=Object.keys(manifest).filter(n=>manifest[n]!==old[n]);assert.deepEqual(changes.sort(),['resources/app.asar',...Object.keys(source).map(n=>'resources/'+n)].sort());
const preserved={};for(const name of ['candidate-ph1-r45-startup-log','candidate-ph1-r46-shared-settings-dsh','candidate-ph1-r46-before-preload-fix']){
 const dir=path.join(home,name),priorManifest=read(path.join(dir,'manifest.json'));
 for(const [member,value]of Object.entries(priorManifest))assert.equal(hash(path.join(dir,'bundle/win-unpacked',member)),value,name+'/'+member);
 preserved[name]={artifactsUnchanged:Object.keys(priorManifest).length,manifestSha256:hash(path.join(dir,'manifest.json'))};
}
assert.equal(read(path.join(candidate,'stage/app/package.json')).whaleExperienceRevision,'ph1-r47-sticker-protocol');
const result={ok:true,revision:'ph1-r47-sticker-protocol',manifestSha256:hash(path.join(candidate,'manifest.json')),patchSha256:packed.patchSha256,artifacts:1606,asarFiles:478,exactRepairedSourceFiles:5,exactMetadataFiles:6,unchangedOtherPayloads:1600,mainAndPreloadUnchanged:true,noTestShimShipped:true,preserved,regularEntryLaunched:false,realApiCalls:0,credentialReads:0,qqOperations:0,realDataMigration:0};
fs.writeFileSync(path.join(e,'package-verification.json'),JSON.stringify(result,null,2),{flag:'wx'});console.log(JSON.stringify(result));
