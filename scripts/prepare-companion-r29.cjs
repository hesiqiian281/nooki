'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1'),prior=path.join(home,'candidate-ph1-r28-unified-daily'),candidate=path.join(home,'candidate-ph1-r29-existing-gallery'),e=path.join(root,'.runtime-cache/r29-gallery-20261112');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
assert(!fs.existsSync(candidate),'R29 already exists: resume, never overwrite');fs.mkdirSync(e,{recursive:true});
const owner={taskId:'whale-r29-existing-gallery-20261112',ownerThreadId:'01a1b0f7-85f8-74d2-8531-eebe1b911fc4',sourceThreadId:'6af51756-268c-8191-acb1-7162ceae702a',status:'in_progress',baseline:'R28',candidate:'R29',startedAt:new Date().toISOString()};
fs.writeFileSync(path.join(e,'owner.json'),JSON.stringify(owner,null,2),{flag:'wx'});
const protectedFiles=JSON.parse(fs.readFileSync(path.join(root,'.runtime-cache/r27-continuation-20261112/protected-before.json'))),baseline=JSON.parse(fs.readFileSync(path.join(prior,'manifest.json')));
for(const [n,h]of Object.entries(baseline))protectedFiles[path.relative(root,path.join(prior,'bundle/win-unpacked',n))]=h;
for(const n of fs.readdirSync(root).filter(n=>/^Start-Companion.*\.cmd$/.test(n)))protectedFiles[n]=hash(fs.readFileSync(path.join(root,n)));
for(const [n,h]of Object.entries(protectedFiles))assert.equal(hash(fs.readFileSync(path.join(root,n))),h,'old artifact changed '+n);
fs.writeFileSync(path.join(e,'protected-before.json'),JSON.stringify(protectedFiles,null,2),{flag:'wx'});
const bundle=path.join(candidate,'bundle/win-unpacked'),app=path.join(candidate,'stage/app');fs.mkdirSync(candidate);
for(const n of Object.keys(baseline)){assert(!/resources\/engine\/(data|logs|backups)\/|(^|\/)\.env($|\.)/i.test(n));const dest=path.join(bundle,n);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(prior,'bundle/win-unpacked',n),dest,fs.constants.COPYFILE_EXCL);}
asar.extractAll(path.join(bundle,'resources/app.asar'),app);
function edit(file,pairs){let s=fs.readFileSync(file,'utf8');for(const [a,b]of pairs){assert(s.includes(a),a);s=s.replaceAll(a,b);}fs.writeFileSync(file,s);}
edit(path.join(app,'package.json'),[['whalebuddy-r28-unified-daily','whalebuddy-r29-existing-gallery'],['r28-unified-daily-v1','r29-existing-gallery-v1'],['ph1-r28-unified-daily','ph1-r29-existing-gallery']]);
edit(path.join(app,'desktop/daily-release.js'),[['whalebuddy-r28-unified-daily','whalebuddy-r29-existing-gallery'],['r28-unified-daily-v1','r29-existing-gallery-v1'],['WhaleBuddy R28 Unified Daily','WhaleBuddy R29 Existing Gallery'],["environment.WHALE_R28_UNIFIED = '1';","environment.WHALE_R28_UNIFIED = '1';\n  environment.WHALE_R29_EXISTING_GALLERY = '1';"]]);
// The profile, app identity and port deliberately stay R28. User exits that
// workbench before switching; no new blank data, profile copying or migration.
edit(path.join(app,'desktop/runtime-status-export.js'),[['whalebuddy-r28-unified-daily','whalebuddy-r29-existing-gallery'],['r28-unified-daily-v1','r29-existing-gallery-v1']]);
edit(path.join(app,'desktop/app-windows.js'),[['鲸鱼娘 R28 · 统一日常能力','鲸鱼娘 R29 · 原图库接入']]);
for(const f of ['launch.cjs','watch-child.cjs'])fs.copyFileSync(path.join(prior,f),path.join(candidate,f),fs.constants.COPYFILE_EXCL);
edit(path.join(candidate,'launch.cjs'),[['R28 unified-daily trial. Independent empty profile and port 18298; no old keys/history imported. QQ remains off by default.','R29 existing-gallery trial. Uses the existing R28 profile and port 18298; exit R28 workbench before starting. No profiles or images copied.']]);
fs.writeFileSync(path.join(candidate,'baseline-manifest.json'),JSON.stringify(baseline,null,2),{flag:'wx'});
fs.writeFileSync(path.join(candidate,'stage-status.json'),JSON.stringify({taskId:owner.taskId,packaged:false,applicationStarted:false,profile:'WhaleBuddy-R28-Unified-Daily-20261112',port:18298,reusesR28Profile:true,privateDataCopied:false},null,2),{flag:'wx'});
console.log(JSON.stringify({candidate,baselineFiles:Object.keys(baseline).length,protectedFiles:Object.keys(protectedFiles).length,privateDataRead:0,imagesCopied:0,applicationStarted:false}));
