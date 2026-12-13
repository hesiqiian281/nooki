'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily'),app=path.join(candidate,'stage/app');
assert(!fs.existsSync(path.join(candidate,'manifest.json')),'sealed candidate');
function replace(file,pairs){const full=path.join(app,file);let s=fs.readFileSync(full,'utf8');for(const [a,b]of pairs){assert.equal(s.split(a).length,2,a);s=s.replace(a,b);}fs.writeFileSync(full,s);}
replace('desktop/runtime-status-export.js',[["metadata?.name === 'whalebuddy-r24-full'","metadata?.name === 'whalebuddy-r28-unified-daily'"],["metadata.whaleReleaseChannel === 'r24-r19-full-v1'","metadata.whaleReleaseChannel === 'r28-unified-daily-v1'"]]);
replace('desktop/app-windows.js',[["title: '鲸鱼娘 R24 · R19 完整试用'","title: '鲸鱼娘 R28 · 统一日常能力'"]]);
console.log('R28 exact packaged identity adapted; export field whitelist and old candidate remain unchanged.');
