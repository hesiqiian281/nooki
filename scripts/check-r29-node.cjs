'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),app=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery/stage/app');
const folder=fs.mkdtempSync(path.join(root,'.runtime-cache/r29-gallery-20261112/node-stage-'));
const files=['desktop/r29-gallery-ipc.test.js','desktop/r29-gallery-ui.test.js','desktop/r29-release-identity.test.js'].map(n=>path.join(root,n));
for(const name of ['desktop/r28-stage-view.test.js','desktop/r28-stage-work.test.js']){
 const from=path.join(root,name);let source=fs.readFileSync(from,'utf8').replaceAll('candidate-ph1-r28-unified-daily','candidate-ph1-r29-existing-gallery');
 source=source.replace("path.resolve(__dirname,'../.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery/stage/app')",JSON.stringify(app));
 source=source.replace(/require\((['"])(\.{1,2}\/[^'"]+)\1\)/g,(_m,_q,relative)=>{
  const original=path.resolve(path.dirname(from),relative),candidate=path.join(app,path.relative(root,original));
  return 'require('+JSON.stringify(fs.existsSync(candidate)||fs.existsSync(candidate+'.js')||fs.existsSync(path.join(candidate,'index.js'))?candidate:original)+')';
 });
 const destination=path.join(folder,path.basename(name));fs.writeFileSync(destination,source);files.push(destination);
}
const result=spawnSync(process.execPath,['--test',...files],{cwd:root,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:4*1024*1024});
process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');if(result.error)console.error(result.error.code);process.exitCode=result.status===0?0:1;
