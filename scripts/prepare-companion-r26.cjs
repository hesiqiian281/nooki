'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1'),prior=path.join(home,'candidate-ph1-r25-cross-channel'),target=path.join(home,'candidate-ph1-r26-natural-capabilities');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
assert(!fs.existsSync(target),'R26 already exists');const manifest=JSON.parse(fs.readFileSync(path.join(prior,'manifest.json'),'utf8'));
for(const [rel,h]of Object.entries(manifest)){assert(!path.isAbsolute(rel)&&!rel.split(/[\\/]/).includes('..'));assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(rel));assert.equal(sha(fs.readFileSync(path.join(prior,'bundle/win-unpacked',rel))),h,rel);}
const bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');fs.mkdirSync(target);
for(const rel of Object.keys(manifest)){const dest=path.join(bundle,rel);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(prior,'bundle/win-unpacked',rel),dest,fs.constants.COPYFILE_EXCL);}
asar.extractAll(path.join(bundle,'resources/app.asar'),app);
const ident=path.join(app,'desktop/daily-release.js');let s=fs.readFileSync(ident,'utf8');for(const [a,b]of [['鲸鱼娘 R25 跨端接续试用','鲸鱼娘 R26 自然能力试用'],['WhaleBuddy-R25-Cross-Channel-20261112','WhaleBuddy-R26-Natural-Capabilities-20261112'],['port: 18295','port: 18296']]){assert(s.includes(a));s=s.replaceAll(a,b);}assert(s.includes("environment.WHALE_ENGINE_PORT = String(IDENTITY.port);"));s=s.replace("environment.WHALE_ENGINE_PORT = String(IDENTITY.port);","environment.WHALE_ENGINE_PORT = String(IDENTITY.port);\n  environment.WHALE_R26_CAPABILITIES = '1';");fs.writeFileSync(ident,s);
const html=path.join(app,'ui/index.html');fs.writeFileSync(html,fs.readFileSync(html,'utf8').replaceAll('127.0.0.1:18295','127.0.0.1:18296'));
for(const f of ['launch.cjs','watch-child.cjs'])fs.copyFileSync(path.join(prior,f),path.join(target,f),fs.constants.COPYFILE_EXCL);
const l=path.join(target,'launch.cjs');fs.writeFileSync(l,fs.readFileSync(l,'utf8').replace('R25 cross-channel trial. Independent empty profile and port 18295','R26 natural-capabilities trial. Independent empty profile and port 18296'));
fs.writeFileSync(path.join(target,'baseline-manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
console.log(JSON.stringify({target,baseFiles:Object.keys(manifest).length}));
