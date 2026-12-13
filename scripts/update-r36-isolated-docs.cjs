'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),evidence=path.join(root,'.runtime-cache/r36-isolated-acceptance-20261113'),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const before=JSON.parse(fs.readFileSync(path.join(evidence,'source-before.json'),'utf8'));
const probe=JSON.parse(fs.readFileSync(path.join(root,'.runtime-cache/companion-ph1/acceptance-r36-isolated-20261113/acceptance-probe-root/electron-probe.json'),'utf8'));assert.equal(probe.ok,true);
assert(!fs.existsSync(path.join(evidence,'doc-updates.json')));
const prepared=[['HANDOFF.md','handoff-prefix.md'],['TODO.md','todo-prefix.md'],['docs/R27-cross-channel-delivery-plan.md','plan-prefix.md']].map(([name,addition])=>{const original=fs.readFileSync(path.join(root,name));assert.equal(hash(original),before[name],name);const eol=original.includes(Buffer.from('\r\n'))?'\r\n':'\n';const prefix=Buffer.from(fs.readFileSync(path.join(evidence,addition),'utf8').replace(/\r?\n/g,eol));const offset=name.startsWith('docs/')?original.indexOf(Buffer.from(eol+eol))+eol.length*2:0;assert(!name.startsWith('docs/')||offset>0);return{name,addition,original,prefix,offset};});
const updates=[];for(const {name,addition,original,prefix,offset} of prepared){fs.writeFileSync(path.join(evidence,addition),prefix);fs.writeFileSync(path.join(root,name),Buffer.concat([original.subarray(0,offset),prefix,original.subarray(offset)]));updates.push({name,addition,offset,bytes:prefix.length,before:before[name]});}
fs.writeFileSync(path.join(evidence,'doc-updates.json'),JSON.stringify(updates,null,2),{flag:'wx'});console.log(JSON.stringify({updated:updates.map(x=>x.name),priorBodiesPreserved:true}));
