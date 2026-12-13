'use strict';
// Static installed-code audit + one exact pure path method. Never imports DSH.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.runtime-cache/r47-dsh-http-boundary-20261116');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>fs.readFileSync(p),write=(name,value)=>fs.writeFileSync(path.join(out,name),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const runtime=JSON.parse(read(path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol/stage/app/desktop/r24-dsh-runtime.json')));
assert.equal(JSON.parse(read(path.join(runtime.installed,'package.json'))).version,'0.2.1-rc.2');
const files={base:'node_modules/@deepseek-ai/dsh-base/cordis.patch.yml',minimal:'node_modules/@deepseek-ai/dsh-web-app/presets/minimal.patch.yml',
  fs:'node_modules/@deepseek-ai/dsh-fs-local/lib/index.js',agent:'node_modules/@deepseek-ai/dsh-agent/lib/index.js',
  controller:'node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js',connection:'node_modules/@deepseek-ai/dsh-client-connection/lib/index.js',
  connectionReadme:'node_modules/@deepseek-ai/dsh-client-connection/README.md',preset:'node_modules/@deepseek-ai/dsh-agent-preset/lib/index.js',
  boot:'lib/profile-boot-C14i-8IN.js',cliReadme:'README.md'};
const texts={},sources=[];
for(const [key,file] of Object.entries(files)){const bytes=read(path.join(runtime.installed,file));texts[key]=bytes.toString('utf8');sources.push({file,sha256:hash(bytes)});}
const observations=[];
function note(id,condition,evidence,implication){assert(condition,id+' contract drift');observations.push({id,result:'confirmed_static_observation',evidence,implication});}
note('profile_is_not_bootable',JSON.parse(read(path.join(root,'.runtime-cache/r47-dsh-http-protocol-20261116/minimal-profile-contract.json'))).kind==='non_bootable_validation_declaration',
  'prior minimal-profile-contract.json + unchanged ValidationProfile', 'No composed Node profile/tool registry/real boot proof exists.');
const baseRows=[...texts.base.matchAll(/^    - id: (\S+)\r?$/gm)].map(m=>m[1]);
for(const id of ['llm','session-title-llm','credentials','tool-working-directory','session-telemetry-otel'])assert(baseRows.includes(id),id);
note('base_not_a_minimum_bundle',true,'dsh-base/cordis.patch.yml: llm, session-title-llm, credentials, tool-working-directory, telemetry rows',
  'These are declarations, not an observation of activated plugins; cloning base does not prove zero tools/model/network.');
note('minimal_contains_tool_plugins',texts.minimal.includes("@deepseek-ai/dsh-tool-fs")&&texts.minimal.includes('readImage: true')&&texts.minimal.includes('persistent-pwsh'),
  'dsh-web-app/presets/minimal.patch.yml: file-image and Windows persistent terminal declarations',
  'The shipped name minimal does not meet this batch policy. No preset booted.');
const method=texts.fs.match(/\tprocessPathFromHostPath\(hostPath\) \{([\s\S]*?)\n\t\}/);assert(method);
assert.equal(method[1].trim(),'return isAbsolute(hostPath) ? resolve(hostPath) : void 0;');
const resolveHostPath=new vm.Script('(hostPath)=>{'+method[1]+'}').runInNewContext({isAbsolute:path.win32.isAbsolute,resolve:path.win32.resolve},{timeout:100});
const outside='Z:\\synthetic-outside-not-a-real-file\\untouched.txt';
const returned=resolveHostPath(outside);assert.equal(returned,outside);
note('cwd_not_a_filesystem_jail',texts.fs.includes('a resolution default, NOT a containment boundary'),
  'dsh-fs-local/lib/index.js: exact pure processPathFromHostPath + actual stat uses target.targetKey',
  'An absolute synthetic path outside cwd remains accepted as a target. No stat/open/read of that path was attempted.');
write('pure-path-counterexample.json',{input:outside,output:returned,fsOperationsOnTarget:0,methodSha256:hash(Buffer.from(method[1])),isContainmentProof:false});
note('empty_services_do_not_implement_session_create',texts.agent.includes('no agent factory registered (load an agent-loop plugin)')&&texts.agent.includes('const { target } = this.requireFactory();'),
  'dsh-agent/lib/index.js: create() requires a registered factory; api controller createAgent delegates agents.create()',
  'Dropping all agent/model-loop components without a reviewed replacement does not prove session/create will work.');
const _controllerInject=texts.controller.slice(texts.controller.indexOf('\t\tstatic inject = [',texts.controller.indexOf('var SessionController')));
note('http_session_has_additional_dependencies',texts.controller.includes('"fileUploads"')&&texts.controller.includes('"attachments"')&&texts.controller.includes('"agentDefaultModel"')&&texts.controller.includes('ctx.plugin(SessionFileReferences);'),
  'dsh-api-session-controller/lib/index.js: required services and automatic SessionFileReferences/SessionMediaReferences plugins',
  'Zero model tools alone does not eliminate filesystem/API capabilities. Actual service composition needs review.');
note('connect_is_owner_peer_with_no_pre_socket_cleanup',texts.connection.includes('const interactions = declarations[0] ?? "none";')&&texts.connection.includes('"location": "./api/remote.mux"')&&texts.connectionReadme.includes('no logout operation')&&texts.connectionReadme.includes('Unused API Peers may remain'),
  'client-connection README + authorizeConnect(): GET /connect token exchange, optional interactions, socket ownership',
  'Failed socket after successful exchange can leave an API Peer until Host shutdown; closing the HTTP client is not proof of server cleanup.');
const env={};for(const key of ['SystemRoot','WINDIR'])if(process.env[key])env[key]=process.env[key];
const help=cp.spawnSync(process.execPath,['--help'],{cwd:out,env,windowsHide:true,encoding:'utf8',maxBuffer:1024*1024});assert.equal(help.status,0);
const version=cp.spawnSync(process.execPath,['--version'],{cwd:out,env,windowsHide:true,encoding:'utf8'});assert.equal(version.status,0);assert.equal(version.stdout.trim(),'v24.19.0');
write('node-help.txt',help.stdout);
note('installed_node_has_no_network_permission_flag',help.stdout.includes('--permission')&&!help.stdout.includes('--allow-net'),
  'D:/chengku2/node/node.exe --help + official documentation for the exact installed v24.19.0',
  'No application-controlled no-egress boundary has been established. Do not inherit an assumed test-runner restriction or change system firewall/proxy.');
write('public-boundary-audit.json',{scope:'static_public_code_only; pure synthetic lexical path probe',installedDsh:'0.2.1-rc.2',nodeVersion:version.stdout.trim(),sources,observations,
  officialNodeSource:'https://nodejs.org/download/release/v24.19.0/docs/api/permissions.html',
  concreteProfileAssembled:false,actualToolRegistryObserved:false,zeroModelBootVerified:false,noEgressBoundaryProven:false,
  realHttpTransportImplemented:false,realConnectionAllowed:false,realStartupPlanReady:false,
  stoppedAt:'minimum permission and egress admission; no real DSH startup/connect code added',
  noRealTargetFileRead:true,realDshStarts:0,realDshConnections:0,credentialsRead:0,paidApiCalls:0,
  auditNotes:['Initial guessed public filename cordis.yml absent; discovered actual cordis.patch.yml with rg; no product failure.',
    'An initial guessed profile-runner filename search returned ENOENT; actual launcher is profile-boot-C14i-8IN.js.',
    'Generic latest-v24 public docs URL unavailable; exact v24.19.0 official documentation verified instead.']});
console.log(JSON.stringify({ok:true,staticObservations:observations.length,realConnectionAllowed:false,stop:'permission_boundary_not_proven'}));
