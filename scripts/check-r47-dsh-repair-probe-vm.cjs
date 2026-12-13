'use strict';
// Evaluate only the existing tiny probe bodies in a VM with fake I/O/clock.
// Never imports DSH, node:net/http/dns/dgram or child_process.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const root=path.resolve(__dirname,'..'),base=path.join(root,'.runtime-cache/r47-dsh-offline-repair-20261116'),out=path.join(root,'.runtime-cache/r47-dsh-offline-repair-20261116');
const observations=[];
function source(name){const text=fs.readFileSync(path.join(base,'candidate-source/runtime',name),'utf8');assert.equal((text.match(/^import[^\r\n]+;/gm)||[]).length,1);return text.replace(/^import[^\r\n]+;\r?\n/m,'');}
function record(check,passed,evidence){observations.push({check,passed,...evidence});}
const timers=[],log=[],stdin=new EventEmitter();let stdinActive=false;
stdin.resume=()=>{stdinActive=true;};stdin.pause=()=>{stdinActive=false;};
class FakeServer extends EventEmitter{
  constructor(){super();this.listening=false;this.connectionsClosed=false;}
  listen(port,host,done){assert.equal(host,'127.0.0.1');this.port=port;this.listening=true;done();}
  close(done){this.listening=false;done?.();}
  closeAllConnections(){this.connectionsClosed=true;}
}
const server=new FakeServer();
const listenerVm=vm.createContext({process:{argv:['private-node','probe','--approved-private-listener'],pid:101,stdin},
  http:{createServer:()=>server},console:{log:s=>log.push(JSON.parse(s))},setTimeout:(fn,ms)=>{timers.push({fn,ms});return 1;},clearTimeout:()=>{}});
new vm.Script(source('boundary-listener.mjs'),{filename:'review-only-boundary-listener'}).runInContext(listenerVm,{timeout:1000});
assert.equal(timers.length,1);assert.equal(timers[0].ms,10000);timers[0].fn();
record('listener_ten_second_timer_closes_server',!server.listening&&server.connectionsClosed,{fakePort:server.port,realListeners:0});
record('listener_ten_second_timer_releases_stdin',!stdinActive,{stdinStillResumed:stdinActive,
  conclusion:'timer callback does not release stdin; actual Windows process lifetime is not verified by this VM',actualProcessStarted:false});
stdin.emit('end');
record('listener_eof_path_calls_server_cleanup',!server.listening&&server.connectionsClosed,{realListeners:0});

(async()=>{
  let exitCode=null;let pendingDns=false;const dnsTimers=[],dnsLog=[];
  const deny=()=>{throw Error('unexpected fake operation');};
  const networkVm=vm.createContext({process:{argv:['private-node','probe','--approved-fixed-network-probe','dns'],pid:102,exit:code=>{exitCode=code;pendingDns=false;}},
    net:{createConnection:deny},dgram:{createSocket:deny},dns:{lookup:(host,_options,_done)=>{assert.equal(host,'r47-owned-boundary.invalid');pendingDns=true;}},
    console:{log:s=>dnsLog.push(JSON.parse(s))},Buffer,Date:{now:()=>1000},setTimeout:(fn,ms)=>{dnsTimers.push({fn,ms});return 1;},clearTimeout:()=>{}});
  const program=new vm.Script('(async()=>{'+source('network-canary.mjs')+'})()',{filename:'review-only-network-canary'}).runInContext(networkVm,{timeout:1000});
  assert.equal(dnsTimers[0].ms,3000);dnsTimers[0].fn();await program;
  record('dns_timeout_is_conservatively_reported',dnsLog[0].status==='timeout_not_proof'&&dnsLog[0].wfpProof===false,{actualDnsQueries:0});
  record('dns_timeout_requests_terminal_child_exit',exitCode===73&&!pendingDns,{fakeLookupStillPending:pendingDns,
    conclusion:'exit requested; parent supervisor must still wait the exact process',actualDnsQueries:0});
  const result={scope:'new_fake_clock_probe_lifetime_review',observations,realProbeRuns:0,realNetworkCalls:0,securityChanges:0,
    candidateReadyForRealRun:false,vmIsNotAnOsIsolationProof:true};
  fs.writeFileSync(path.join(out,'probe-observations.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({newObservations:observations.length,unmetInvariants:observations.filter(r=>!r.passed).length,realProbeRuns:0}));
  process.exitCode=observations.some(r=>!r.passed)?1:0;
})().catch(error=>{console.error(error);process.exitCode=2;});
