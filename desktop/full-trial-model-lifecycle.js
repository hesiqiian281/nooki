'use strict';
const http=require('node:http');
function postLoopback(port,route,token,body){
 if(!Number.isInteger(port)||port<1||port>65535||!['/credential','/chat','/work/model'].includes(route))return Promise.reject(Error('broker_target'));
 return new Promise((resolve,reject)=>{const data=Buffer.from(JSON.stringify(body));if(data.length>1000000)return reject(Error('broker_body_limit'));
 const req=http.request({hostname:'127.0.0.1',port,path:route,method:'POST',headers:{'x-trial-auth':token,'content-type':'application/json','content-length':data.length}},res=>{let bytes=0;const chunks=[];res.on('data',c=>{bytes+=c.length;if(bytes>4000000){res.destroy();reject(Error('broker_response_limit'));}else chunks.push(c);});res.on('error',()=>reject(Error('broker_transport')));res.on('end',()=>{try{if(res.statusCode!==200)throw Error();resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{reject(Error('broker_response'));}});});
 req.setTimeout(130000,()=>req.destroy(Error('broker_timeout')));req.on('error',()=>reject(Error('broker_transport')));req.end(data);
 });
}
function createLifecycle({timeoutMs=140000}={}){
 let child,closing=false,closed=false,uncertain=false,exitPromise,closePromise;const pending=new Set();
 function attach(value){if(child||closing)throw Error('lifecycle_attach');child=value;exitPromise=new Promise(resolve=>{child.once('close',()=>resolve());child.once('error',()=>{if(!child.pid)resolve();});});}
 function track(operation){if(closing)return Promise.reject(Error('lifecycle_closing'));const p=Promise.resolve().then(operation);pending.add(p);p.finally(()=>pending.delete(p)).catch(()=>{});return p;}
 function close(){if(closePromise)return closePromise;closing=true;closePromise=(async()=>{let timer;try{await Promise.race([(async()=>{await Promise.allSettled([...pending]);if(child){child.stdin.end();await exitPromise;}closed=true;})(),new Promise((_,reject)=>{timer=setTimeout(()=>{uncertain=true;reject(Error('broker_cleanup_uncertain'));},timeoutMs);})]);}finally{clearTimeout(timer);}})();return closePromise;}
 return {attach,track,close,state:()=>({closing,closed:closed&&!uncertain,uncertain,pending:pending.size})};
}
module.exports={createLifecycle,postLoopback};
