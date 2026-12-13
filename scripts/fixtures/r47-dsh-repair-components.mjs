// Real installed HTTP/auth plugins with a fake server. No listener or client I/O.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {syncBuiltinESMExports,registerHooks} from 'node:module';
import net from 'node:net';import tls from 'node:tls';import http from 'node:http';import https from 'node:https';
import dns from 'node:dns';import dgram from 'node:dgram';import child from 'node:child_process';import crypto from 'node:crypto';
const [which,installed,owned,runtimeDir,denied]=process.argv.slice(2);
assert(['happy','listen-failure','auth-failure'].includes(which));
const checks=[],imports=new Set(),servers=[];let deniedIo=0;
const fail=()=>{deniedIo++;throw Error('offline_real_io_forbidden');};
for(const object of [net,tls,http,https,dgram])for(const key of ['connect','createConnection','request','get','createSocket'])if(typeof object[key]==='function')object[key]=fail;
net.Socket.prototype.connect=fail;net.Server.prototype.listen=fail;
dns.lookup=fail;dns.resolve=fail;globalThis.fetch=async()=>fail();
for(const key of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])child[key]=fail;
class FakeServer extends EventEmitter{
  constructor(listener){super();this.listener=listener;this.closed=false;this.closeAll=false;servers.push(this);}
  listen(port,host,cb){assert.equal(port,55471);assert.equal(host,'127.0.0.1');queueMicrotask(()=>which==='listen-failure'?this.emit('error',Error('synthetic_bind_failure')):cb());return this;}
  address(){return {address:'127.0.0.1',port:55471,family:'IPv4'};}
  close(cb){this.closed=true;queueMicrotask(cb);return this;}
  closeAllConnections(){this.closeAll=true;}
}
http.createServer=listener=>new FakeServer(listener);syncBuiltinESMExports();
const contains=(a,b)=>{const p=path.relative(a,b);return p===''||!p.startsWith('..')&&!path.isAbsolute(p);};
registerHooks({resolve(specifier,context,next){const r=next(specifier,context);if(r.url.startsWith('file:')){
  const p=fileURLToPath(r.url);if(![installed,owned,runtimeDir].some(a=>contains(a,p)))throw Error('unreviewed_module');imports.add(p);
}else if(!r.url.startsWith('node:'))throw Error('unreviewed_module_scheme');return r;}});
const check=(name,fn)=>{fn();checks.push(name);console.log('CHECK '+name);};
check('node_permissions_deny_external_synthetic_read_and_write',()=>{
  assert.throws(()=>fs.readFileSync(denied),e=>e.code==='ERR_ACCESS_DENIED');
  assert.throws(()=>fs.writeFileSync(denied,'forbidden'),e=>e.code==='ERR_ACCESS_DENIED');
});
const {assemble}=await import(pathToFileURL(path.join(runtimeDir,'http-runtime.mjs')));
if(which==='auth-failure')fs.writeFileSync(path.join(owned,'home','.credentials.yaml'),'version: 99\n');
let instance;let failure;
try{instance=await assemble({installed,owned,origin:'http://127.0.0.1:55471',nonce:'b'.repeat(32)});}catch(e){failure=e;}
if(which==='listen-failure'){
  check('failed_listener_is_not_ready_and_assembly_rejects',()=>{assert(failure);assert(!instance);assert.equal(servers.length,1);});
}else if(which==='auth-failure'){
  check('invalid_owned_auth_store_rejects_before_listener',()=>{assert(failure);assert(!instance);assert.equal(servers.length,0);});
}else{
  if(failure)throw failure;
  const api=instance.api;
  class Response extends EventEmitter{
    constructor(){super();this.headers={};this.statusCode=200;this.body='';this.writableEnded=false;}
    writeHead(status,headers={}){this.statusCode=status;Object.assign(this.headers,headers);return this;}
    setHeader(k,v){this.headers[k.toLowerCase()]=v;return this;}
    end(data=''){this.body+=typeof data==='string'?data:Buffer.from(data).toString('utf8');this.writableEnded=true;this.emit('finish');}
    write(data){this.body+=typeof data==='string'?data:Buffer.from(data).toString('utf8');return true;}
    destroy(){this.destroyed=true;this.emit('close');}
  }
  const request=(url,cookie)=>({url,method:'GET',headers:{host:'127.0.0.1:55471',...(cookie?{cookie}:{})}});
  const route=instance.webCarrier.match('/connect');
  const good=instance.authenticationUrl();
  let res=new Response();await route.handler(request('/connect?token=invalid&interactions=answer'),res);
  check('actual_auth_bad_launch_token_is_401_without_peer',()=>{assert.equal(res.statusCode,401);assert.equal(api.connection.peers.size,0);});
  res=new Response();await route.handler(request(new URL(good).pathname+new URL(good).search),res);
  const setCookie=res.headers['set-cookie'],cookie=(Array.isArray(setCookie)?setCookie[0]:setCookie).split(';')[0];
  check('actual_owned_auth_exchange_mints_signed_http_only_cookie',()=>{assert.equal(res.statusCode,302);assert(setCookie.includes('HttpOnly'));assert.equal(api.connection.peers.size,1);});
  check('actual_cookie_signature_and_authority_enforced',()=>{
    assert.equal(api.connection.admit(request('/api/session/create',cookie)).peer.principal.kind,'owner');
    assert.equal(api.connection.admit(request('/api/session/create',cookie+'x')).rejection,401);
    const cross=request('/api/session/create',cookie);cross.headers.origin='http://outside.invalid';assert.equal(api.connection.admit(cross).rejection,403);
  });
  const admission=api.connection.admitConnection(request('/api/remote.mux',cookie));assert(!admission.rejection);
  check('actual_cookie_claim_rejects_second_socket',()=>assert.equal(api.connection.admitConnection(request('/api/remote.mux',cookie)).rejection,409));
  const deniedRes=new Response();await instance.webCarrier.match('/api/file/read').handler({url:'/api/file/read',method:'POST',headers:{}},deniedRes);
  check('audit_http_fence_denies_unneeded_file_and_upload_routes',()=>assert.equal(deniedRes.statusCode,403));
  await assert.rejects(api.typertGateway.dispatchRpc('session/prompt',{args:{request:{text:'not authorized'}}},new AbortController().signal,admission.peer),/audit_rpc_not_allowed/);
  await assert.rejects(api.typertGateway.dispatchRpc('session/create',{args:{request:{sessionId:'whale-requested-audit',cwd:path.dirname(owned),agentPreset:instance.profile.preset}}},new AbortController().signal,admission.peer),/audit_create_scope_denied/);
  checks.push('audit_gateway_denies_prompt_and_outside_cwd_before_dispatch');
  const rpcBody={type:'client-request',rpcId:'owned-create',method:'session/create',payload:{args:{request:{sessionId:'whale-requested-audit',cwd:path.join(owned,'work'),agentPreset:instance.profile.preset}}}};
  const rpcReq=new PassThrough();Object.assign(rpcReq,{url:'/api/session/create',method:'POST',headers:{host:'127.0.0.1:55471',cookie,'content-type':'application/json'}});rpcReq.end(JSON.stringify(rpcBody));
  const rpcRes=new Response();await instance.webCarrier.match('/api/session/create').handler(rpcReq,rpcRes);
  let returned=JSON.parse(rpcRes.body);
  fs.writeFileSync(path.join(owned,'sanitized-rpc.json'),JSON.stringify(returned,null,2));
  check('actual_authenticated_http_rpc_returns_matching_session_receipt',()=>{
    assert.equal(rpcRes.statusCode,200);assert.equal(returned.rpcId,'owned-create');assert.equal(returned.result.ok,true);
  });
  const created=returned.result.value;
  const {agent}=await api.sessionController.agents.resolveAgent(created.sessionId);
  check('actual_created_session_retains_empty_tools_and_no_model_request',()=>{
    assert.deepEqual(api.tools.wireSchemas(agent).schemas,[]);assert.equal(agent.session.log.filter(r=>r.type==='request/header').length,0);
  });
  const signal=new AbortController();const stream=await api.typertGateway.wireStream.open('$events',{args:{}},undefined,admission.peer,signal.signal);
  // The real gateway returns an AsyncIterable; no WebSocket implementation substituted here.
  const iterator=stream[Symbol.asyncIterator](),ready=await iterator.next();
  check('actual_gateway_events_logical_ready_after_real_auth',()=>{assert.equal(ready.value.type,'ready');assert.equal(typeof ready.value.clientId,'string');});
  signal.abort();await iterator.return?.();
  await admission.release();
  check('actual_release_revokes_cookie_and_does_not_republish',()=>{assert.equal(api.connection.admit(request('/api/session/create',cookie)).rejection,401);assert.equal(api.connection.peers.size,0);});
  // Leave an authenticated Peer with no WebSocket; owned disposal must clean it.
  res=new Response();await route.handler(request(new URL(good).pathname+new URL(good).search),res);
  const connection=api.connection,orphan=[...connection.peers.values()][0]?.peer;assert(orphan);
  const measured=await instance.metrics();
  check('actual_owned_session_zero_counts_are_observed',()=>{
    assert.equal(measured.measurement,'runtime-observed-v1');assert.equal(measured.sessionId,created.sessionId);
    assert.equal(measured.sessionRequestHeaders,0);assert.equal(measured.sessionToolCalls,0);
    assert.equal(measured.modelStreamAttempts,0);assert.equal(measured.toolExecuteAttempts,0);
  });
  fs.writeFileSync(path.join(owned,'observed-metrics.json'),JSON.stringify(measured,null,2));
  assert.throws(()=>api.llm.stream({}),/audit_dispatch_forbidden/);
  assert.throws(()=>api.tools.execute({}),/audit_dispatch_forbidden/);
  const rejected=await instance.metrics();
  check('actual_counter_hooks_detect_attempts_without_dispatch',()=>{assert.equal(rejected.modelStreamAttempts,1);assert.equal(rejected.toolExecuteAttempts,1);});
  await assert.rejects(instance.assertEmpty(),/audit_nonzero_observation/);
  await instance.close();
  check('owned_shutdown_disposes_unclaimed_peer_and_http_resources',()=>{assert.equal(connection.peers.size,0);assert(orphan.signal.aborted);assert(servers.every(s=>s.closed&&s.closeAll));assert.equal(instance.owner.state,4);});
}
const result={ok:true,which,checks,realDshStarts:0,realHttpListeners:0,realCredentialsRead:0,
  syntheticLocalSigningStore:which!=='auth-failure',osNetworkSandboxProven:false,
  loadedFiles:[...imports].map(file=>({file,sha256:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')})),deniedIo};
fs.writeFileSync(path.join(owned,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({ok:true,which,checks:checks.length}));
