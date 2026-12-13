'use strict';
// Bounded local facts. Names are data, never paths, commands or model inputs.
const MAX_NAMES=100, MAX_CHARS=12000;
function safeFacts(v){
 if(!v||Object.keys(v).sort().join(',')!=='count,entries,total,truncated'
  ||!Number.isSafeInteger(v.count)||!Number.isSafeInteger(v.total)||v.count<0||v.total<v.count||v.total>10000
  ||!Array.isArray(v.entries)||v.entries.length>MAX_NAMES||v.entries.length>v.total
  ||typeof v.truncated!=='boolean'||v.truncated!==(v.entries.length<v.total))return null;
 const seen=new Set(),entries=[];let chars=0;
 for(const e of v.entries){
  if(!e||Object.keys(e).sort().join(',')!=='kind,name'||typeof e.name!=='string'||!e.name.length||e.name.length>255
   ||/[\u0000-\u001f\u007f/\\:]/.test(e.name)||['.','..'].includes(e.name)
   ||!['file','directory','link','other'].includes(e.kind)||seen.has(e.name.toLowerCase())||(chars+=e.name.length)>MAX_CHARS)return null;
  seen.add(e.name.toLowerCase());entries.push(Object.freeze({name:e.name,kind:e.kind}));
 }
 return Object.freeze({count:v.count,total:v.total,entries:Object.freeze(entries),truncated:v.truncated});
}
module.exports={safeFacts,MAX_NAMES,MAX_CHARS};
