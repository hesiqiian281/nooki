'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),base=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(base,'candidate-ph1-r19'),target=path.join(base,'candidate-ph1-r24-r19-full');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');
async function main(){
 assert(!fs.existsSync(target),'R24 exists; do not overwrite');
 const manifest=JSON.parse(fs.readFileSync(path.join(prior,'manifest.json'),'utf8'));
 // Validate every baseline artifact before creating any output.
 for(const [rel,hash] of Object.entries(manifest)){
  assert(!path.isAbsolute(rel)&&!rel.split(/[\\/]/).includes('..'));
  assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(rel));
  assert.equal(sha(fs.readFileSync(path.join(prior,'bundle/win-unpacked',rel))),hash,rel);
 }
 fs.mkdirSync(target);
 for(const rel of Object.keys(manifest)){
  const out=path.join(bundle,rel);fs.mkdirSync(path.dirname(out),{recursive:true});
  fs.copyFileSync(path.join(prior,'bundle/win-unpacked',rel),out,fs.constants.COPYFILE_EXCL);
 }
 asar.extractAll(path.join(bundle,'resources/app.asar'),app);
 const metaPath=path.join(app,'package.json'),meta=JSON.parse(fs.readFileSync(metaPath,'utf8'));
 meta.name='whalebuddy-r24-full';meta.whaleReleaseChannel='r24-r19-full-v1';meta.whaleExperienceRevision='ph1-r24-r19-full';
 fs.writeFileSync(metaPath,JSON.stringify(meta,null,2));
 const identityPath=path.join(app,'desktop/daily-release.js');
 let identity=fs.readFileSync(identityPath,'utf8');
 for(const [from,to] of [['daily-candidate-v1','r24-r19-full-v1'],['qq-deepseek-desktop-daily','whalebuddy-r24-full'],['cn.whalebuddy.desktop.daily','cn.whalebuddy.desktop.r24full'],['鲸鱼娘日常候选','鲸鱼娘 R24 完整试用'],['WhaleBuddy-Natural-Memory-Clean-20261102-4b0e6c12','WhaleBuddy-R24-R19-Full-20261111'],['port: 18281','port: 18294']]){
  assert(identity.includes(from),from);identity=identity.replaceAll(from,to);
 }
 fs.writeFileSync(identityPath,identity);
 fs.writeFileSync(path.join(target,'baseline-manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
 fs.writeFileSync(path.join(target,'stage-status.json'),JSON.stringify({readyForEdits:true,packaged:false,applicationStarted:false,privateDataCopied:false,app,engine:path.join(bundle,'resources/engine'),profile:'WhaleBuddy-R24-R19-Full-20261111',port:18294},null,2),{flag:'wx'});
 console.log(JSON.stringify({app,engine:path.join(bundle,'resources/engine'),baselineFiles:Object.keys(manifest).length}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});