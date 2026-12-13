'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1');
const prior=path.join(home,'candidate-ph1-r24-r19-full'),target=path.join(home,'candidate-ph1-r25-cross-channel');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
assert(!fs.existsSync(target),'R25 exists; refuse overwrite');
const manifest=JSON.parse(fs.readFileSync(path.join(prior,'manifest.json'),'utf8'));
for(const [rel,hash] of Object.entries(manifest)){
 assert(!path.isAbsolute(rel)&&!rel.split(/[\\/]/).includes('..'));
 assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(rel),'private artifact excluded');
 assert.equal(sha(fs.readFileSync(path.join(prior,'bundle/win-unpacked',rel))),hash,rel);
}
fs.mkdirSync(target);const bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');
for(const rel of Object.keys(manifest)){const dest=path.join(bundle,rel);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(prior,'bundle/win-unpacked',rel),dest,fs.constants.COPYFILE_EXCL);}
asar.extractAll(path.join(bundle,'resources/app.asar'),app);
const ident=path.join(app,'desktop/daily-release.js');let source=fs.readFileSync(ident,'utf8');
for(const [a,b] of [['鲸鱼娘 R24 完整试用','鲸鱼娘 R25 跨端接续试用'],['WhaleBuddy-R24-R19-Full-20261111','WhaleBuddy-R25-Cross-Channel-20261112'],['port: 18294','port: 18295']]){assert(source.includes(a));source=source.replaceAll(a,b);}fs.writeFileSync(ident,source);
const html=path.join(app,'ui/index.html');fs.writeFileSync(html,fs.readFileSync(html,'utf8').replaceAll('127.0.0.1:18294','127.0.0.1:18295'));
const mods=['core/persona_chat_context.py','core/chatlog.py','core/persona_memory_link.py','core/desktop_recall.py','core/cross_channel_archive.py'];
for(const rel of mods)fs.copyFileSync(path.join(root,'engine',rel),path.join(bundle,'resources/engine',rel));
const plugin=path.join(bundle,'resources/engine/plugins/desktop_app.py');let ps=fs.readFileSync(plugin,'utf8');assert(ps.includes('cross_channel=persona_chat_context.for_desktop(identity),'));ps=ps.replace('cross_channel=persona_chat_context.for_desktop(identity),','cross_channel=persona_chat_context.for_desktop(identity, text),');fs.writeFileSync(plugin,ps);
let launch=fs.readFileSync(path.join(prior,'launch.cjs'),'utf8').replace('R24 independent full workbench. New empty profile and port 18294; no old keys/history imported. QQ defaults off and requires explicit enable approval.','R25 cross-channel trial. Independent empty profile and port 18295; no old keys/history imported. QQ remains off by default.');
fs.writeFileSync(path.join(target,'launch.cjs'),launch,{flag:'wx'});fs.copyFileSync(path.join(prior,'watch-child.cjs'),path.join(target,'watch-child.cjs'),fs.constants.COPYFILE_EXCL);
fs.writeFileSync(path.join(target,'baseline-manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
fs.writeFileSync(path.join(target,'stage-status.json'),JSON.stringify({packaged:false,prior:'R24',oldFiles: Object.keys(manifest).length,profile:'WhaleBuddy-R25-Cross-Channel-20261112',port:18295,privateDataCopied:false,applicationStarted:false},null,2),{flag:'wx'});
console.log(JSON.stringify({target,stage:app,engine:path.join(bundle,'resources/engine'),verifiedFiles:Object.keys(manifest).length}));
