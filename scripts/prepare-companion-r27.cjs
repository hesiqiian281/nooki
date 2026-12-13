'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert/strict'),asar=require('@electron/asar');
const root=path.resolve(__dirname,'..'),home=path.join(root,'.runtime-cache/companion-ph1'),prior=path.join(home,'candidate-ph1-r26-natural-capabilities'),target=path.join(home,'candidate-ph1-r27-daily-integration');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
assert(!fs.existsSync(target),'R27 already exists');const manifest=JSON.parse(fs.readFileSync(path.join(prior,'manifest.json'),'utf8'));
for(const [rel,h]of Object.entries(manifest)){assert(!path.isAbsolute(rel)&&!rel.split(/[\\/]/).includes('..'));assert(!/(^|\/)\.env($|\.)|resources\/engine\/(data|logs|backups)\//i.test(rel));assert.equal(sha(fs.readFileSync(path.join(prior,'bundle/win-unpacked',rel))),h,rel);}
const bundle=path.join(target,'bundle/win-unpacked'),app=path.join(target,'stage/app');fs.mkdirSync(target);
for(const rel of Object.keys(manifest)){const dest=path.join(bundle,rel);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(prior,'bundle/win-unpacked',rel),dest,fs.constants.COPYFILE_EXCL);}
asar.extractAll(path.join(bundle,'resources/app.asar'),app);
const ident=path.join(app,'desktop/daily-release.js');let s=fs.readFileSync(ident,'utf8');s=s.replace(/productName: '[^']+'/,"productName: 'WhaleBuddy R27 Daily Integration'").replaceAll('WhaleBuddy-R26-Natural-Capabilities-20261112','WhaleBuddy-R27-Daily-Integration-20261112').replaceAll('port: 18296','port: 18297');assert(s.includes("environment.WHALE_R26_CAPABILITIES = '1';"));s=s.replace("environment.WHALE_R26_CAPABILITIES = '1';","environment.WHALE_R26_CAPABILITIES = '1';\n  environment.WHALE_R27_DAILY = '1';");fs.writeFileSync(ident,s);
const html=path.join(app,'ui/index.html');fs.writeFileSync(html,fs.readFileSync(html,'utf8').replaceAll('127.0.0.1:18296','127.0.0.1:18297'));
for(const f of ['launch.cjs','watch-child.cjs'])fs.copyFileSync(path.join(prior,f),path.join(target,f),fs.constants.COPYFILE_EXCL);
const l=path.join(target,'launch.cjs');fs.writeFileSync(l,fs.readFileSync(l,'utf8').replace('R26 natural-capabilities trial. Independent empty profile and port 18296','R27 daily-integration trial. Independent empty profile and port 18297'));
fs.writeFileSync(path.join(target,'baseline-manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
console.log(JSON.stringify({target,baseFiles:Object.keys(manifest).length}));
