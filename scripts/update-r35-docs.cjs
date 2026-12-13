'use strict';
// Reuse the R34 prepend-and-prove convention; never rewrite prior document bodies.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),evidence=path.join(root,'.runtime-cache/r35-shared-settings-20261113');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const before=JSON.parse(fs.readFileSync(path.join(evidence,'source-before.json'),'utf8'));
assert(!fs.existsSync(path.join(evidence,'doc-updates.json')),'documentation already recorded');
assert.equal(fs.readFileSync(path.join(evidence,'ui-sealed-offscreen-layout.exit.txt'),'utf8').trim(),'0');
const pack=JSON.parse(fs.readFileSync(path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r35-shared-settings/pack-result.json'),'utf8'));
assert.equal(pack.artifactCount,1599);assert.equal(pack.revision,'ph1-r35-shared-settings');
const changes=[['HANDOFF.md','handoff-prefix.md'],['TODO.md','todo-prefix.md'],['AGENTS.md','agents-prefix.md'],['docs/R27-cross-channel-delivery-plan.md','plan-prefix.md']];
// Preflight every offset too. AGENTS uses LF; the older handoffs use CRLF.
// An interrupted prefix is accepted only if removing our exact bytes recovers
// the original snapshot hash. Unrelated concurrent changes still refuse.
const prepared=changes.map(([name,addition])=>{
 const current=fs.readFileSync(path.join(root,name)),eol=current.includes(Buffer.from('\r\n'))?'\r\n':'\n';
 const prefix=Buffer.from(fs.readFileSync(path.join(evidence,addition),'utf8').replace(/\r?\n/g,eol),'utf8');
 let offset=0;
 if(name==='AGENTS.md'||name.startsWith('docs/')){const separator=Buffer.from(eol+eol),index=current.indexOf(separator);assert(index>=0,name+' missing title boundary');offset=index+separator.length;}
 const already=current.subarray(offset,offset+prefix.length).equals(prefix);
 const original=already?Buffer.concat([current.subarray(0,offset),current.subarray(offset+prefix.length)]):current;
 assert.equal(hash(original),before[name],name+' changed concurrently');
 return {name,addition,original,prefix,offset,already};
});
const updates=[];
for(const {name,addition,original,prefix,offset,already} of prepared){
 fs.writeFileSync(path.join(evidence,addition),prefix);
 if(!already)fs.writeFileSync(path.join(root,name),Buffer.concat([original.subarray(0,offset),prefix,original.subarray(offset)]));
 updates.push({name,offset,addition,bytes:prefix.length,before:before[name]});
}
fs.writeFileSync(path.join(evidence,'doc-updates.json'),JSON.stringify(updates,null,2),{flag:'wx'});
console.log(JSON.stringify({updated:updates.map(x=>x.name),priorBodiesPreserved:true}));
