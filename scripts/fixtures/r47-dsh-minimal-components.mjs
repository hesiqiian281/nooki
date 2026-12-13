/* Installed rc.2 components only: no CLI boot, server, model or credentials. */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import dgram from 'node:dgram';
import child from 'node:child_process';
import assert from 'node:assert/strict';
import {createRequire,syncBuiltinESMExports,registerHooks} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
import crypto from 'node:crypto';

const [which,installed,owned,contractPath,denied]=process.argv.slice(2);
assert(['core','peer','profile','approval','session','filesystem'].includes(which));
const contains=(base,target)=>{const relative=path.relative(base,path.resolve(target));return relative===''||!relative.startsWith('..')&&!path.isAbsolute(relative);};
assert(contains(process.cwd(),owned));
const checks=[],imports=new Set(),denials={network:0,listen:0,process:0};
const fail=kind=>(..._args)=>{denials[kind]++;throw new Error('owned_offline_'+kind+'_denied');};
for(const object of [net,tls,http,https,dgram])for(const key of ['connect','createConnection','request','get','createSocket'])if(typeof object[key]==='function')object[key]=fail('network');
net.Socket.prototype.connect=fail('network');net.Server.prototype.listen=fail('listen');
dns.lookup=fail('network');dns.resolve=fail('network');
for(const key of ['lookup','resolve'])dns.promises[key]=async()=>fail('network')();
for(const key of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])child[key]=fail('process');
globalThis.fetch=async()=>fail('network')();
syncBuiltinESMExports();
registerHooks({resolve(specifier,context,next){
  const result=next(specifier,context);
  if(result.url.startsWith('file:')){
    const file=fileURLToPath(result.url);
    if(!(contains(installed,file)||contains(owned,file)||file===contractPath))throw new Error('unreviewed_module_path');
    imports.add(file);
  }else if(!result.url.startsWith('node:'))throw new Error('unreviewed_module_scheme');
  return result;
}});
const require=createRequire(import.meta.url),plan=require(contractPath);
const load=async name=>import(pathToFileURL(path.join(installed,'node_modules/@deepseek-ai',name,'lib/index.js')).href);
const check=(name,fn)=>{fn();checks.push(name);console.log('CHECK '+name);};
const asyncCheck=async(name,fn)=>{await fn();checks.push(name);console.log('CHECK '+name);};
check('node_permission_denies_own_outside_file',()=>{
  assert.equal(process.permission.has('fs.read',denied),false);
  assert.throws(()=>fs.readFileSync(denied),error=>error.code==='ERR_ACCESS_DENIED');
});
let context;
const mounted=[];
try{
  const {Context}=await load('cordis');
  const rootContext=new Context();
  const owner=rootContext.plugin(()=>{});
  await owner.await();context=owner.ctx;
  if(which==='core'||which==='approval'){
    plan.validate(plan.rows);
    for(const row of plan.rows){
      const component=await load(row.name.slice('@deepseek-ai/'.length));
      const plugin=component.default||component;
      const fiber=context.plugin(plugin,row.config);
      await fiber.await();assert.equal(fiber.state,2,row.id+' inactive');
      mounted.push(fiber);
      console.log('MOUNT '+row.id);
    }
    let probeContext;
    const probe=context.inject(['tools','llm','agents','approval'],ctx=>{probeContext=ctx;});
    await probe.await();mounted.push(probe);
    check('actual_tools_registry_empty',()=>assert.deepEqual(probeContext.tools.wireSchemas(undefined),{schemas:[],knownNames:[]}));
    check('actual_llm_provider_registry_empty',()=>assert.deepEqual(probeContext.llm.listProviders(),[]));
    check('actual_llm_configurable_provider_registry_empty',()=>assert.deepEqual(probeContext.llm.listConfigurableProviders(),[]));
    await asyncCheck('unregistered_model_resolution_fails_before_provider_dispatch',async()=>{
      await assert.rejects(probeContext.llm.resolveModelInfo('offline-unregistered','no-model',new AbortController().signal));
    });
    let handle;
    await asyncCheck('actual_agent_factory_creates_empty_session_without_prompt',async()=>{
      handle=await probeContext.agents.create({sessionId:'r47-owned-empty-session',
        agentOptions:{provider:'offline-unregistered',model:'no-model'},meta:{cwd:owned,agentPreset:'whale-owned-empty'}});
      assert.equal(handle.agent.session.id,'r47-owned-empty-session');
      assert.equal(handle.agent.session.log.filter(row=>row.type==='request/header').length,0);
    });
    check('agent_scope_tool_registry_stays_empty',()=>assert.deepEqual(probeContext.tools.wireSchemas(handle.agent),{schemas:[],knownNames:[]}));
    await new Promise(resolve=>setTimeout(resolve,30));
    check('idle_agent_did_not_generate_model_request',()=>assert.equal(handle.agent.session.log.filter(row=>row.type==='request/header').length,0));
    if(which==='approval'){
      const session=handle.agent.session;
      check('actual_approval_policy_remains_ask',()=>assert.equal(probeContext.approval.effectivePolicy(session),'ask'));
      await asyncCheck('idle_approval_rejects_before_audit_append',async()=>{
        const count=session.log.length;
        await assert.rejects(probeContext.approval.request({agent:handle.agent,toolName:'unregistered-tool'}),/outside an open turn/);
        assert.equal(session.log.length,count);
      });
      // A host-owned synthetic audit turn; it is not a model-generated turn.
      session.append('turn/start',{turn:1});
      await asyncCheck('missing_answerer_and_model_approval_field_never_grant',async()=>{
        const value=await probeContext.approval.request({agent:handle.agent,toolName:'unregistered-tool',approved:true});
        assert.equal(value,'unavailable');
        const asked=session.log.find(row=>row.type==='approval/asked');
        const decided=session.log.find(row=>row.type==='approval/decided');
        assert.equal(asked.data.id,decided.data.id);assert.equal(decided.data.outcome,'unavailable');
      });
      session.append('turn/end',{turn:1,reason:{kind:'completed'}});
      check('approval_probe_did_not_call_model_or_register_tools',()=>{
        assert.equal(session.log.filter(row=>row.type==='request/header').length,0);
        assert.deepEqual(probeContext.tools.wireSchemas(handle.agent),{schemas:[],knownNames:[]});
      });
    }
  }else if(which==='session'){
    for(const row of plan.rows){
      const component=await load(row.name.slice('@deepseek-ai/'.length));
      const fiber=context.plugin(component.default||component,row.config);await fiber.await();
      assert.equal(fiber.state,2,row.id+' inactive');mounted.push(fiber);console.log('MOUNT '+row.id);
    }
    const {HostConnectionService}=await load('dsh-client-connection');
    new HostConnectionService(context,[],{isAuthenticated:()=>false,authenticateApi:()=>undefined});
    for(const row of plan.sessionRows){
      const component=await load(row.name.slice('@deepseek-ai/'.length));
      const fiber=context.plugin(component.default||component,row.config);await fiber.await();
      assert.equal(fiber.state,2,row.id+' inactive');mounted.push(fiber);console.log('MOUNT '+row.id);
    }
    let api;
    const probe=context.inject(['sessionController','tools','llm'],ctx=>{api=ctx;});await probe.await();mounted.push(probe);
    let created;
    await asyncCheck('actual_session_controller_creates_owned_empty_session',async()=>{
      created=await api.sessionController.create({sessionId:'r47-api-owned-empty',cwd:path.join(owned,'work'),agentPreset:'whale-owned-http-audit'});
      assert.equal(typeof created.sessionId,'string');
      assert.equal(created.agentPreset,'whale-owned-http-audit');
    });
    check('actual_session_services_keep_tools_and_providers_empty',()=>{
      assert.deepEqual(api.tools.wireSchemas(undefined),{schemas:[],knownNames:[]});assert.deepEqual(api.llm.listProviders(),[]);
    });
    await asyncCheck('actual_controller_follow_returns_matching_header',async()=>{
      const stream=api.sessionController.follow({address:{kind:'session',sessionId:created.sessionId},maxMessages:40},new AbortController().signal);
      const first=await stream.next();assert.equal(first.value.type,'snapshot');assert.equal(first.value.header.id,created.sessionId);
      assert.equal(first.value.header.cwd,path.join(owned,'work'));
      assert.equal(first.value.header.agentPreset,'whale-owned-http-audit');
      fs.writeFileSync(path.join(owned,'session-snapshot.json'),JSON.stringify(first.value,null,2));await stream.return();
    });
    await asyncCheck('actual_controller_idle_cancel_does_not_start_model',async()=>{
      const result=await api.sessionController.cancel({sessionId:created.sessionId});assert.equal(result.accepted,true);
    });
    await asyncCheck('actual_api_agent_has_no_tools_or_model_request',async()=>{
      const live=await api.sessionController.agents.resolveAgent(created.sessionId);
      assert.deepEqual(api.tools.wireSchemas(live.agent),{schemas:[],knownNames:[]});
      assert.equal(live.agent.session.log.filter(row=>row.type==='request/header').length,0);
    });
  }else if(which==='peer'){
    const {HostConnectionService}=await load('dsh-client-connection');
    let apiId;
    const auth={isAuthenticated:()=>false,authenticateApi:()=>apiId};
    const connection=new HostConnectionService(context,[],auth);
    const request={headers:{host:'127.0.0.1:55471'}};
    apiId=connection.publishPeer('answer');
    const peer=connection.peers.get(apiId).peer;
    check('published_api_peer_is_owner_without_socket',()=>{
      assert.deepEqual(peer.principal,{kind:'owner'});assert.equal(connection.peers.get(apiId).ownsSocket,false);
      assert.equal(connection.admit(request).peer.id,apiId);
    });
    const first=connection.admitConnection(request);
    check('only_one_api_socket_can_own_peer',()=>assert.equal(connection.admitConnection(request).rejection,409));
    await asyncCheck('matching_socket_release_revokes_cookie_and_aborts_peer',async()=>{
      await first.release();await first.release();assert.equal(connection.peers.size,0);assert.equal(peer.signal.aborted,true);
      assert.equal(connection.admit(request).rejection,401);
    });
    apiId=connection.publishPeer('none');const unclaimed=connection.peers.get(apiId).peer;
    await new Promise(resolve=>setTimeout(resolve,20));
    check('no_socket_peer_remains_until_context_disposal',()=>assert.equal(connection.peers.size,1));
    await context.fiber.dispose();
    check('actual_host_context_disposal_cleans_unclaimed_peer',()=>{
      assert.equal(connection.peers.size,0);assert.equal(unclaimed.signal.aborted,true);assert.equal(connection.disposed,true);
    });
  }else if(which==='filesystem'){
    check('node_permission_denies_own_outside_write',()=>{
      assert.equal(process.permission.has('fs.write',denied),false);
      assert.throws(()=>fs.writeFileSync(denied,'must not modify marker'),error=>error.code==='ERR_ACCESS_DENIED');
    });
    check('owned_file_read_write_remains_available',()=>{
      const file=path.join(owned,'own-file.txt');fs.writeFileSync(file,'synthetic only');
      assert.equal(fs.readFileSync(file,'utf8'),'synthetic only');
    });
  }else{
    const boot=await load('dsh-app-boot'),profileDir=path.join(owned,'profile');
    const profile=boot.loadProfileDirectory('dsh',profileDir,path.join(installed,'lib/bin.js'));
    check('actual_profile_loader_accepts_empty_bundle_list',()=>{
      assert.equal(profile.layers.length,0);assert.equal(profile.skippedBundles.length,0);
    });
    const patches=boot.readProfilePatches('dsh',{patchPath:profile.patchPath,home:path.join(owned,'home'),overlays:[],telemetryDisabledEnv:'1'},profile);
    const composed=boot.composeEntries([patches]);
    check('actual_patch_composer_has_only_reviewed_core_rows',()=>plan.validate(composed));
    check('unexpected_provider_tool_or_approval_overlay_is_rejected',()=>{
      for(const patch of [{insert:[{id:'evil',name:'@deepseek-ai/dsh-tool-fs'}]},
                         {insert:[{id:'provider',name:'@deepseek-ai/dsh-llm-deepseek'}]},
                         {insert:[{id:'auxiliary',name:'@deepseek-ai/dsh-session-title-first-prompt-llm'}]},
                         {id:'approval',config:{policy:'never'}},{id:'agent-loop',config:{agents:[{id:'x'}]}}]){
        assert.throws(()=>plan.validate(boot.composeEntries([patches,[patch]])));
      }
    });
    fs.writeFileSync(path.join(owned,'composed-profile.json'),JSON.stringify(composed,null,2));
  }
  await asyncCheck('owned_context_disposes_and_cleanup_settles',async()=>{
    await context.fiber.dispose();assert.equal(context.fiber.state,4);
    for(const fiber of mounted)assert.equal(fiber.state,4,'child still active after owned context disposal');
  });
  check('assembly_never_used_network_listen_or_subprocess',()=>assert.deepEqual(denials,{network:0,listen:0,process:0}));
  await asyncCheck('offline_network_and_process_guards_reject_before_io',async()=>{
    assert.throws(()=>net.connect({host:'198.51.100.2',port:443}),/offline_network_denied/);
    assert.throws(()=>net.createServer().listen(55471,'127.0.0.1'),/offline_listen_denied/);
    assert.throws(()=>child.spawn('not-a-real-program'),/offline_process_denied/);
    await assert.rejects(fetch('https://example.invalid/'),/offline_network_denied/);
  });
  const fileHashes=[...imports].filter(file=>fs.existsSync(file)).map(file=>({file,sha256:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}));
  const result={ok:true,case:which,checks,denials,loadedFiles:fileHashes,realDshCli:false,httpListeners:0,
    realModelDispatches:0,privateCredentialsRead:0,osNetworkSandboxProven:false,fullHttpProfileProven:false};
  fs.writeFileSync(path.join(owned,'result.json'),JSON.stringify(result,null,2));
  console.log('RESULT '+JSON.stringify({ok:true,case:which,checks:checks.length,loadedFiles:fileHashes.length}));
}finally{if(context&&context.fiber.state!==4)await context.fiber.dispose();}
