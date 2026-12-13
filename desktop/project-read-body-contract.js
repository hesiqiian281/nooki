'use strict';
const wire=require('./local-code-channel');
const PROFILES=new WeakSet(),VERSION='selected-copy-body-v1',INTENT='selected-copy-body-intent-v1';
const PERMIT='selected-copy-body-grant-v1',RECORD='local-copy-parent-body-audit-v1';
function createBodyReadProfile(options={}){
  const enabled=options.enabled??false;if(typeof enabled!=='boolean')throw Error('body_profile_invalid');if(!enabled)return null;
  if(!wire.exact(options,['enabled']))throw Error('body_profile_invalid');const p=Object.freeze({});PROFILES.add(p);return p;
}
function decodeBodyReply(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length>400000)throw Error('body_reply_invalid');
  let nodes=0;const order=(v,depth=0)=>{
    if(++nodes>4096||depth>12)throw Error('body_reply_invalid');
    if(v===null||typeof v==='boolean')return v;
    if(typeof v==='number'&&Number.isSafeInteger(v)&&!Object.is(v,-0))return v;
    if(typeof v==='string'&&v.isWellFormed())return v;
    if(Array.isArray(v))return v.map(x=>order(x,depth+1));
    if(!wire.exact(v,Object.keys(v||{})))throw Error('body_reply_invalid');
    return Object.fromEntries(Object.keys(v).sort().map(k=>{if(!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k))throw Error('body_reply_invalid');return[k,order(v[k],depth+1)];}));
  };
  const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes));
  if(!Buffer.from(JSON.stringify(order(parsed))).equals(bytes))throw Error('body_reply_invalid');return parsed;
}
module.exports=Object.freeze({createBodyReadProfile,isBodyReadProfile:p=>PROFILES.has(p),VERSION,INTENT,PERMIT,RECORD,decodeBodyReply});
