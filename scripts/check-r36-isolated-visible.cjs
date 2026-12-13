'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),target=path.join(root,'.runtime-cache/companion-ph1/acceptance-r36-isolated-20261113');
const baseline=process.argv.includes('--baseline'),source=fs.readFileSync(path.join(target,baseline?'launch.cjs':'launch-visible.cjs'),'utf8');
function run(args,changed=false){const calls=[],bytes=Buffer.from('owned test bytes');const context={__dirname:target,console:{log(){}},Buffer,process:{argv:['node','launcher',...args],env:{}},require:n=>{
 if(n==='node:fs')return{readFileSync:()=>bytes};if(n==='node:path')return path;if(n==='node:crypto')return crypto;
 if(n==='./manifest.json')return{'resources/owned-test':changed?'0'.repeat(64):crypto.createHash('sha256').update(bytes).digest('hex')};
 if(n==='node:child_process')return{spawn:(exe,args,options)=>{calls.push({exe,args,options});return{on(){}};}};throw Error(n);
 }};let error;try{vm.runInNewContext(source,context);}catch(e){error=e;}return{calls,error};}
const normal=run([]);assert(!normal.error);assert.equal(normal.calls.length,1);assert.equal(normal.calls[0].options.windowsHide,false,'manual GUI must not inherit SW_HIDE');
assert.equal(normal.calls[0].args.length,0);assert(normal.calls[0].exe.endsWith('WhaleBuddyDaily.exe'));
const check=run(['--check-only']);assert(!check.error);assert.equal(check.calls.length,0);
for(const args of [['--acceptance-probe'],['--unknown'],['--check-only','--acceptance-probe']]){const r=run(args);assert(r.error);assert.equal(r.calls.length,0);}
const bad=run([],true);assert(bad.error);assert.equal(bad.calls.length,0);
console.log(JSON.stringify({ok:true,checks:7,manualGuiVisibleSpawn:true,probeFlagRejected:true,integrityGuardPreserved:true,realApiCalls:0}));
