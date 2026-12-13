'use strict';
const {safeFacts,MAX_NAMES,MAX_CHARS}=require('./dsh-directory-facts');
function capture(target,canonical,io){
 const actual=canonical(target,io),s=io.lstatSync(actual);
 if(!s.isDirectory()||s.isSymbolicLink()||!Number.isFinite(s.ino)||!Number.isFinite(s.dev))throw Error('directory_identity');
 return Object.freeze({target:actual,ino:s.ino,dev:s.dev,birth:s.birthtimeMs});
}
function verify(identity,canonical,io){
 const current=capture(identity.target,canonical,io);
 if(current.target!==identity.target||current.ino!==identity.ino||current.dev!==identity.dev||current.birth!==identity.birth)throw Error('directory_changed');
}
async function list(identity,{canonical,io,permit,signal}){
 const check=()=>{if(signal?.aborted||!permit.check())throw Error('task_cancelled');};
 check();verify(identity,canonical,io);
 const dir=await io.promises.opendir(identity.target);let total=0,count=0,chars=0;const entries=[];
 try{for await(const e of dir){
  check();if(++total>10000)throw Error('directory_limit');
  const kind=e.isSymbolicLink()?'link':e.isFile()?'file':e.isDirectory()?'directory':'other';
  if(kind==='file')count++;
  if(entries.length<MAX_NAMES&&chars+e.name.length<=MAX_CHARS){entries.push({name:e.name,kind});chars+=e.name.length;}
 }}finally{try{await dir.close();}catch{/* iterator closes */}}
 check();verify(identity,canonical,io);
 entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
 const facts=safeFacts({count,total,entries,truncated:entries.length<total});
 if(!facts)throw Error('directory_names_invalid');
 return facts;
}
module.exports={capture,verify,list};
