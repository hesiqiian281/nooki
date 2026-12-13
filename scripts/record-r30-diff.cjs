'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r30-daily-integration'),old=path.resolve(c,'../candidate-ph1-r29-existing-gallery/bundle/win-unpacked'),e=path.join(root,'.runtime-cache/r30-daily-integration-20261112');
const result=JSON.parse(fs.readFileSync(path.join(c,'pack-result.json'))),pairs=[];
for(const n of Object.keys(result.asarChanged)){let before='';try{before=asar.extractFile(path.join(old,'resources/app.asar'),n.split('/').join(path.sep)).toString('utf8');}catch{ /* added module */ }pairs.push({name:n,before,after:fs.readFileSync(path.join(c,'stage/app',n),'utf8')});}
for(const n of result.changed.filter(n=>n!=='resources/app.asar'))pairs.push({name:n,before:fs.existsSync(path.join(old,n))?fs.readFileSync(path.join(old,n),'utf8'):'',after:fs.readFileSync(path.join(c,'bundle/win-unpacked',n),'utf8')});
const code='import sys,json,difflib\nsys.stdout.reconfigure(encoding="utf-8")\nfor p in json.loads(sys.stdin.buffer.read().decode("utf-8")):\n sys.stdout.writelines(difflib.unified_diff(p["before"].splitlines(True),p["after"].splitlines(True),fromfile="R29/"+p["name"],tofile="R30/"+p["name"]))\n';
const child=spawnSync(path.join(c,'bundle/win-unpacked/resources/runtime/python.exe'),['-I','-B','-c',code],{cwd:root,encoding:'utf8',input:JSON.stringify(pairs),windowsHide:true,maxBuffer:4*1024*1024});
if(child.status!==0)throw Error(child.stderr||'diff_failed');fs.writeFileSync(path.join(e,'candidate-vs-r29.patch'),child.stdout,{flag:'wx'});console.log(JSON.stringify({changedSourceFiles:pairs.length,diffBytes:Buffer.byteLength(child.stdout),privateDataIncluded:false}));
