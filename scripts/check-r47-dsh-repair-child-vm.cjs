'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const out=path.resolve('.runtime-cache/r47-dsh-offline-repair-20261116'),owned=path.join(out,'never-created-vm-root');
let source=fs.readFileSync(path.join(out,'candidate-source/runtime/live-child.mjs'),'utf8');
source=source.replace(/^import[^\r\n]+;\r?\n/gm,'');
assert.equal((source.match(/await import\('\.\/http-runtime.mjs'\)/g)||[]).length,1);
source=source.replace("await import('./http-runtime.mjs')",'({assemble:fakeAssemble})');
const results=[];
async function one(mode){
  const stdin=new EventEmitter(),input=new EventEmitter(),frames=[],timers=[],exits=[];let disposals=0,paused=false;
  stdin.pause=()=>{paused=true;};input.close=()=>input.emit('close');
  class Socket{};class Server{};Socket.prototype.connect=()=>{};Server.prototype.listen=()=>{};
  const fakeProcess={argv:['private-node','live-child','--host-approved-single-audit','public-dsh',owned,'a'.repeat(32)],permission:{},
    cwd:()=>path.join(owned,'work'),stdin,stdout:{write:line=>frames.push(JSON.parse(line))},exit:code=>exits.push(code)};
  const counts={modelStreamAttempts:mode==='nonzero'?1:0};
  const runtime={audit:{version:'0.2.1-rc.2',nonce:'a'.repeat(32),origin:'http://127.0.0.1:55471',tools:[],providers:[]},
    authenticationUrl:()=> 'http://127.0.0.1:55471/connect?token=SYNTHETIC',metrics:async()=>counts,
    assertEmpty:async()=>{if(mode==='nonzero')throw Error('synthetic_nonzero');},
    close:async()=>{disposals++;if(mode==='dispose-fails')throw Error('synthetic_dispose_failure');}};
  const context=vm.createContext({process:fakeProcess,path,fs:{},net:{Socket,Server},tls:{},http:{},https:{},dns:{promises:{}},dgram:{},child:{},
    readline:{createInterface:()=>input},syncBuiltinESMExports:()=>{},Buffer,
    fakeAssemble:async args=>{args.beforeListener();return runtime;},setTimeout:(fn,ms)=>{const t={fn,ms,cleared:false};timers.push(t);return t;},clearTimeout:t=>{t.cleared=true;}});
  await new vm.Script('(async()=>{'+source+'})()').runInContext(context,{timeout:1000});
  if(mode==='eof')input.emit('close');else if(mode==='deadline')timers.find(t=>t.ms===300000).fn();
  else input.emit('line',JSON.stringify({type:'shutdown',nonce:'a'.repeat(32)}));
  for(let i=0;i<25&&!frames.some(x=>x.type==='closed');i++)await Promise.resolve();
  const closed=frames.find(x=>x.type==='closed');assert(closed);assert.equal(disposals,1);assert(paused);assert.equal(closed.metrics.modelStreamAttempts,counts.modelStreamAttempts);
  if(mode==='dispose-fails'){assert.equal(closed.disposed,false);const fallback=timers.find(t=>t.ms===5000);assert(!fallback.cleared);fallback.fn();assert.deepEqual(exits,[72]);}
  else{assert.equal(closed.disposed,true);assert.equal(fakeProcess.exitCode,mode==='normal'?0:72);}
  results.push({mode,disposals,paused,exitCode:fakeProcess.exitCode,disposed:closed.disposed,forcedSelfExit:exits});
}
(async()=>{for(const mode of ['normal','nonzero','eof','deadline','dispose-fails'])await one(mode);
fs.writeFileSync(path.join(out,'child-vm-check.json'),JSON.stringify({results,realDsh:0,realNetwork:0,realProcesses:0},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({cases:results.length,counterFailureStillDisposes:true,realDsh:0}));})().catch(e=>{console.error(e);process.exitCode=1;});
