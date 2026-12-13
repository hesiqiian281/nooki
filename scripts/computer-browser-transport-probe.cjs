'use strict';
// Actual TCP + HTTP CONNECT + TLS + bounded stream probe. Entirely self-owned
// loopback servers, synthetic public DNS/approval and ephemeral fixture trust.
// No real website, account/profile, certificate store, application window or model.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const http=require('node:http'),https=require('node:https'),net=require('node:net'),tls=require('node:tls');
const {spawnSync}=require('node:child_process');
const {createComputerResourceAuthorizer}=require('../desktop/computer-resource-authorization');
const {createComputerBrowserScope}=require('../desktop/computer-browser-scope');
const {createComputerBrowserTransport}=require('../desktop/computer-browser-transport');
const {createBrowserHttpClient}=require('../desktop/computer-browser-http');
const base=path.join(__dirname,'..','.runtime-cache');fs.mkdirSync(base,{recursive:true});
const out=fs.mkdtempSync(path.join(base,'browser-transport-native-'));
const sockets=new Set(),timers=new Set(); let web,proxy,connects=0,posts=0,credentials=0;
function track(socket){sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));}
async function fixture(url,openResponse){
  const state={appRef:'a'.repeat(48),generation:1,snapshotToken:'b'.repeat(48),policyRevision:'c'.repeat(48),recipientRevision:'d'.repeat(64),active:true};
  const expiresAtMs=Date.now()+10000;
  const auth=createComputerResourceAuthorizer({appRefs:[state.appRef],expiresAtMs,policyRevision:state.policyRevision,
    recipientRevision:state.recipientRevision,getContext:()=>state,confirm:async()=>true});
  const row=await auth.prepareUrl(url),fields={resourceRef:row.resourceRef,requestId:'1'.repeat(48),appRef:state.appRef,generation:1,snapshotToken:state.snapshotToken};
  const scope=await createComputerBrowserScope({authorizer:auth,grant:await auth.authorize(fields),fields,expiresAtMs,
    current:()=>true,verifyTask:async()=>true,consumeStep:()=>true,readEvidence:async()=>null});
  assert.ok(scope);scope.bind({webContentsId:11,partition:'whale-browser-'+'e'.repeat(48),persistent:false});
  await scope.begin();scope.navigationStarted({url,isMainFrame:true,isSameDocument:false});
  const transport=createComputerBrowserTransport({scope,webContentsId:11,openResponse,proxyEnvironment:()=>({}),
    resolveProxy:async()=>`PROXY 127.0.0.1:${proxy.address().port}`,
    resolveHost:async()=>[{address:'1.1.1.1',family:4}]});
  return {scope,transport,fetch:()=>transport.fetch({id:1,url,resourceType:'mainFrame'})};
}
async function main(){
  const generated=spawnSync(process.env.BROWSER_PROBE_PWSH||'pwsh.exe',['-NoLogo','-NoProfile','-NonInteractive','-File',
    path.join(__dirname,'computer-browser-tls-fixture.ps1')],{windowsHide:true,shell:false,encoding:'utf8',timeout:10000,maxBuffer:32768});
  if(generated.status!==0||generated.error)throw Error('Ephemeral fixture certificate generation failed');
  const certificate=JSON.parse(generated.stdout.trim());
  const body=Buffer.from('<p>fixture-only 中文</p>');
  web=https.createServer({key:certificate.key,cert:certificate.cert},(req,res)=>{
    if(req.method!=='GET')posts++;
    if(req.headers.cookie||req.headers.authorization||req.headers['proxy-authorization'])credentials++;
    res.setHeader('Content-Type','text/html; charset=utf-8');
    if(req.url==='/redirect'){res.writeHead(302,{'Content-Length':0,Location:'https://www.microsoft.com/elsewhere'});res.end();return;}
    if(req.url==='/chunked'){res.writeHead(200);res.write(body);res.end();return;}
    if(req.url==='/truncated'){res.writeHead(200,{'Content-Length':body.length+10});res.end(body);return;}
    if(req.url==='/oversized'){res.writeHead(200,{'Content-Length':8*1024*1024+1});res.flushHeaders();res.end();return;}
    if(req.url==='/slow'){res.writeHead(200,{'Content-Length':1});res.flushHeaders();
      const timer=setTimeout(()=>res.end('x'),500);timers.add(timer);return;}
    assert.equal(req.headers.host,'www.microsoft.com');assert.equal(req.headers['accept-encoding'],'identity');
    res.setHeader('Set-Cookie','fixture-server-cookie=never-forward');res.setHeader('Content-Length',body.length);res.end(body);
  });
  web.on('connection',track);web.on('tlsClientError',()=>{});
  await new Promise(resolve=>web.listen(0,'127.0.0.1',resolve));
  proxy=http.createServer((_req,res)=>{res.writeHead(405);res.end();});proxy.on('connection',track);
  proxy.on('connect',(req,socket,head)=>{
    connects++;assert.equal(req.url,'1.1.1.1:443');assert.equal(head.length,0);
    if(req.headers['proxy-authorization'])credentials++;
    // Fixture mapping is inside this self-owned server, not the production client.
    const upstream=net.connect(web.address().port,'127.0.0.1',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');socket.pipe(upstream);upstream.pipe(socket);});
    track(upstream);socket.once('close',()=>upstream.destroy());upstream.once('close',()=>socket.destroy());
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  const client=createBrowserHttpClient({tlsConnect:options=>tls.connect({...options,ca:certificate.cert})});
  const normal=await fixture('https://www.microsoft.com/',client.open);
  const result=await normal.fetch();assert.ok(result);assert.equal(result.body.toString(),body.toString());
  assert.equal(result.headers['Set-Cookie'],undefined);result.release();assert.equal(result.body.every(byte=>byte===0),true);normal.transport.close();
  const cases=[];
  for(const mode of ['redirect','chunked','truncated','oversized']){
    const candidate=await fixture('https://www.microsoft.com/'+mode,client.open);
    assert.equal(await candidate.fetch(),null,mode);assert.equal(candidate.scope.live(),false);cases.push(mode);
  }
  const slow=await fixture('https://www.microsoft.com/slow',client.open),pending=slow.fetch();
  await new Promise(resolve=>setTimeout(resolve,50));slow.scope.invalidate();assert.equal(await pending,null);cases.push('cancel');
  const untrusted=await fixture('https://www.microsoft.com/',createBrowserHttpClient().open);
  assert.equal(await untrusted.fetch(),null);cases.push('untrusted-certificate');
  assert.equal(posts,0);assert.equal(credentials,0);
  return {passed:true,fixtureOnly:true,productionEndToEnd:false,nodeVersion:process.versions.node,
    actualLoopbackConnectTlsStream:true,syntheticPublicPin:'1.1.1.1',pinnedConnectRequests:connects,
    fixtureCertificateVerified:true,certificateStoreWrites:0,refusedCases:cases,bodyReleaseZeroed:true,
    publicWebsiteRequests:0,userProfileReads:0,userInputs:0,userWindowCaptures:0,modelCalls:0};
}
async function cleanup(){
  for(const timer of timers)clearTimeout(timer);
  for(const socket of sockets)socket.destroy();
  await Promise.all([web,proxy].filter(Boolean).map(server=>new Promise(resolve=>server.close(resolve))));
}
const timeout=setTimeout(()=>{process.stderr.write('Loopback transport probe timed out\n');process.exit(1);},20000);
main().then(async result=>{
  await cleanup();clearTimeout(timeout);fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(result,null,2));
  process.stdout.write(JSON.stringify({...result,evidencePath:path.join(out,'result.json')})+'\n');
}).catch(async error=>{
  await cleanup();clearTimeout(timeout);const result={passed:false,fixtureOnly:true,productionEndToEnd:false,error:error.message};
  fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(result,null,2));
  process.stderr.write(JSON.stringify({...result,evidencePath:path.join(out,'result.json')})+'\n');process.exitCode=1;
});
