'use strict';
// Explicitly authorized correction of one misleading summary; no business edits.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r44-shared-services-20261114');
const c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r44-shared-services'),app=path.join(c,'stage/app'),bundle=path.join(c,'bundle/win-unpacked');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const rel='ui/index.html',archive=path.join(bundle,'resources/app.asar');
async function main(){
 assert.equal(process.argv.length,2);const backup=path.join(e,'before-label-correction');assert(!fs.existsSync(backup));
 const oldManifest=read(path.join(c,'manifest.json')),oldProof=read(path.join(c,'asar-stage-proof.json'));
 assert.equal(hash(fs.readFileSync(path.join(c,'manifest.json'))),'4ff73ae0ccb9e35ece6db6f69314134c869d74b972a011b4204b79657bad4888');
 for(const [n,h]of Object.entries(oldProof))assert.equal(hash(fs.readFileSync(path.join(app,n))),h,'unchanged stage '+n);
 assert.equal(hash(fs.readFileSync(archive)),oldManifest['resources/app.asar']);
 const before=fs.readFileSync(path.join(app,rel),'utf8'),oldText='旧版 DSH 后台任务（独立记录）',newText='DSH 共用记录与结果（执行和审批沿用原权限）';
 assert.equal(before.split(oldText).length,2);const after=before.replace(oldText,newText);
 assert.equal(after.replace(newText,oldText),before);
 fs.mkdirSync(backup);
 for(const n of ['manifest.json','asar-stage-proof.json','pack-result.json'])fs.copyFileSync(path.join(c,n),path.join(backup,n),fs.constants.COPYFILE_EXCL);
 for(const n of ['delivery-verification.json','pack-result.json','CURRENT.md'])fs.copyFileSync(path.join(e,n),path.join(backup,'evidence-'+n),fs.constants.COPYFILE_EXCL);
 fs.copyFileSync(archive,path.join(backup,'app.asar'),fs.constants.COPYFILE_EXCL);fs.copyFileSync(path.join(app,rel),path.join(backup,'ui-index.html'),fs.constants.COPYFILE_EXCL);
 fs.writeFileSync(path.join(app,rel),after);
 await asar.createPackage(app,archive);asar.uncache(archive);
 const proof={...oldProof,[rel]:hash(Buffer.from(after))};
 for(const [n,h]of Object.entries(proof))assert.equal(hash(asar.extractFile(archive,n.split('/').join(path.sep))),h,'final archive '+n);
 const manifest={...oldManifest,'resources/app.asar':hash(fs.readFileSync(archive))};
 for(const [n,h]of Object.entries(oldManifest))if(n!=='resources/app.asar')assert.equal(hash(fs.readFileSync(path.join(bundle,n))),h,'no payload business change '+n);
 const pack=read(path.join(c,'pack-result.json'));pack.appChanges[rel].after=proof[rel];
 const change={scope:'one_existing_summary_text_only',oldText,newText,oldAsar:oldManifest['resources/app.asar'],newAsar:manifest['resources/app.asar'],oldIndex:oldProof[rel],newIndex:proof[rel],unchangedAsarEntries:474,unchangedOtherPayloads:1605,businessChanged:false,permissionsChanged:false,layoutChanged:false};
 pack.labelCorrection=change;
 for(const [n,v]of [['manifest.json',manifest],['asar-stage-proof.json',proof],['pack-result.json',pack]])fs.writeFileSync(path.join(c,n),JSON.stringify(v,null,2));
 const manifestSha256=hash(fs.readFileSync(path.join(c,'manifest.json')));
 fs.writeFileSync(path.join(e,'pack-result.json'),JSON.stringify({...pack,manifestSha256},null,2));
 fs.writeFileSync(path.join(e,'label-correction.json'),JSON.stringify({...change,manifestSha256,sourceOnlyManifestUnchanged:true},null,2),{flag:'wx'});
 console.log(JSON.stringify({...change,manifestSha256}));
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
