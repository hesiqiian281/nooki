'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),base=path.join(root,'.runtime-cache/companion-ph1'),prior=path.join(base,'candidate-ph1-r27-daily-integration'),target=path.join(base,'candidate-ph1-r28-unified-daily');
const evidence=path.join(root,'.runtime-cache/r27-continuation-20261112'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
async function main(){
 assert(!fs.existsSync(target),'R28 already exists; resume current stage, never rebuild/overwrite');
 const owner=JSON.parse(fs.readFileSync(path.join(evidence,'owner.json')));assert.equal(owner.taskId,'whale-r27-visible-continuation-20261112');assert.equal(owner.ownerThreadId,'01a1b0f7-85f8-74d2-8531-eebe1b911fc4');
 const protectedFiles={};
 for(const name of ['candidate-ph1-r19','candidate-ph1-r24-r19-full','candidate-ph1-r25-cross-channel','candidate-ph1-r26-natural-capabilities','candidate-ph1-r27-daily-integration']){
  const directory=path.join(base,name),manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));
  for(const [rel,h]of Object.entries(manifest)){assert(!path.isAbsolute(rel)&&!rel.split(/[\\/]/).includes('..'));assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(rel));const file=path.join(directory,'bundle/win-unpacked',rel);assert.equal(sha(fs.readFileSync(file)),h,rel);protectedFiles[path.relative(root,file)]=h;}
 }
 for(const rel of fs.readdirSync(root).filter(name=>/^Start-Companion.*\.cmd$/.test(name)))protectedFiles[rel]=sha(fs.readFileSync(path.join(root,rel)));
 const manifest=JSON.parse(fs.readFileSync(path.join(prior,'manifest.json'),'utf8'));
 fs.writeFileSync(path.join(evidence,'protected-before.json'),JSON.stringify(protectedFiles,null,2),{flag:'wx'});
 const bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');fs.mkdirSync(target);
 for(const rel of Object.keys(manifest)){const to=path.join(bundle,rel);fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(path.join(prior,'bundle/win-unpacked',rel),to,fs.constants.COPYFILE_EXCL);}
 asar.extractAll(path.join(bundle,'resources/app.asar'),app);
 const pkgFile=path.join(app,'package.json'),pkg=JSON.parse(fs.readFileSync(pkgFile));Object.assign(pkg,{name:'whalebuddy-r28-unified-daily',whaleReleaseChannel:'r28-unified-daily-v1',whaleExperienceRevision:'ph1-r28-unified-daily'});fs.writeFileSync(pkgFile,JSON.stringify(pkg,null,2)+'\n');
 const ident=path.join(app,'desktop/daily-release.js');let s=fs.readFileSync(ident,'utf8');
 for(const [from,to]of [['r24-r19-full-v1','r28-unified-daily-v1'],['whalebuddy-r24-full','whalebuddy-r28-unified-daily'],['cn.whalebuddy.desktop.r24full','cn.whalebuddy.desktop.r28'],['WhaleBuddy R27 Daily Integration','WhaleBuddy R28 Unified Daily'],['WhaleBuddy-R27-Daily-Integration-20261112','WhaleBuddy-R28-Unified-Daily-20261112'],['port: 18297','port: 18298']]){assert(s.includes(from),from);s=s.replaceAll(from,to);}
 s=s.replace("environment.WHALE_R27_DAILY = '1';","environment.WHALE_R27_DAILY = '1';\n  environment.WHALE_R28_UNIFIED = '1';");fs.writeFileSync(ident,s);
 const html=path.join(app,'ui/index.html');fs.writeFileSync(html,fs.readFileSync(html,'utf8').replaceAll('127.0.0.1:18297','127.0.0.1:18298'));
 for(const f of ['launch.cjs','watch-child.cjs'])fs.copyFileSync(path.join(prior,f),path.join(target,f),fs.constants.COPYFILE_EXCL);
 const launch=path.join(target,'launch.cjs');fs.writeFileSync(launch,fs.readFileSync(launch,'utf8').replace('R27 daily-integration trial. Independent empty profile and port 18297','R28 unified-daily trial. Independent empty profile and port 18298'));
 fs.writeFileSync(path.join(target,'baseline-manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
 fs.writeFileSync(path.join(target,'stage-status.json'),JSON.stringify({taskId:owner.taskId,readyForEdits:true,packaged:false,applicationStarted:false,app,engine:path.join(bundle,'resources/engine'),profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298},null,2),{flag:'wx'});
 console.log(JSON.stringify({target,baselineFiles:Object.keys(manifest).length,protectedFiles:Object.keys(protectedFiles).length,privateDataCopied:false,applicationsStarted:0}));
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
