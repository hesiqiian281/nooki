'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createComputerResourceAuthorizer } = require('./computer-resource-authorization');
const { createComputerBrowserScope, MAX_RESPONSE_BYTES } = require('./computer-browser-scope');
const { publicAddress, publicAnswers, proxyRoute, peerMatches, proxyEnvironmentMatches } = require('./computer-browser-network');
const { createComputerBrowserTransport } = require('./computer-browser-transport');
const { ownedElectronResponse } = require('../scripts/resource-electron-response.cjs');
const URL = 'https://www.microsoft.com/';
async function harness(options = {}) {
  const controller = new AbortController(); let clock = 1000, lookups = 0, routes = 0, opens = 0, closes = 0;
  const state = { appRef: 'a'.repeat(48), generation: 1, snapshotToken: 'b'.repeat(48),
    policyRevision: 'c'.repeat(48), recipientRevision: 'd'.repeat(64), active: true };
  const auth = createComputerResourceAuthorizer({ appRefs:[state.appRef], expiresAtMs:100000,
    policyRevision:state.policyRevision, recipientRevision:state.recipientRevision, getContext:()=>state,
    now:()=>clock, signal:controller.signal, confirm:async()=>true });
  const row = await auth.prepareUrl(URL), fields = { resourceRef:row.resourceRef, requestId:'1'.repeat(48),
    appRef:state.appRef, generation:1, snapshotToken:state.snapshotToken };
  const scope = await createComputerBrowserScope({ authorizer:auth, grant:await auth.authorize(fields), fields,
    expiresAtMs:options.expiresAtMs||90000, now:()=>clock, signal:controller.signal, current:()=>state.active,
    verifyTask:async()=>true, consumeStep:()=>true, readEvidence:async()=>null });
  scope.bind({ webContentsId:11, partition:'whale-browser-'+'e'.repeat(48), persistent:false });
  await scope.begin(); scope.navigationStarted({ url:URL, isMainFrame:true, isSameDocument:false });
  const chunks = options.chunks || [Buffer.from('hello'),Buffer.from(' world')];
  const response = { statusCode:200, responseHeaders:{'Content-Type':['text/html'], 'Content-Length':['11']},
    body:{ async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk; } },
    complete:()=>true, close:()=>{closes++;}, ...options.response };
  const config = { scope, webContentsId:11, now:()=>clock,
    proxyEnvironment:()=>({}),
    resolveProxy:async()=>{routes++;return 'DIRECT';},
    resolveHost:async()=>{lookups++;return [{address:'1.1.1.1',family:4}];},
    openResponse:async input=>{opens++; assert.equal(input.pin.address,'1.1.1.1'); assert.equal(input.headers.Cookie,undefined);
      return response;}, ...options.transport };
  const transport = createComputerBrowserTransport(config);
  return { scope,transport,config,controller,state,response,chunks,tick:n=>{clock=n;},
    fetch:()=>transport.fetch({id:1,url:URL,resourceType:'mainFrame'}),counts:()=>({lookups,routes,opens,closes}) };
}

test('successive Electron fixture scopes retain their HTML while the real transport zeroes prior owned bodies', async () => {
  for (let index = 0; index < 2; index++) {
    const h = await harness({ response: ownedElectronResponse() });
    try {
      const result = await h.fetch();
      assert(result);
      assert.match(result.body.toString(), /<title>Owned resource fixture<\/title>/);
      result.release();
      assert(result.body.every(byte => byte === 0), 'preserve production body zeroisation');
    } finally { h.transport.close(); h.scope.invalidate(); }
  }
});

test('B5b3b public address policy rejects special-use, mapped, translated, zone and reserved destinations', () => {
  for (const address of ['0.1.2.3','10.1.2.3','100.64.0.1','127.0.0.1','169.254.169.254','172.16.0.1',
    '192.0.0.9','192.0.2.1','192.31.196.1','192.52.193.1','192.88.99.1','192.168.1.1','192.175.48.1',
    '198.18.0.1','198.19.255.255','198.51.100.1','203.0.113.1','224.0.0.1','255.255.255.255',
    '::','::1','fe80::1','fc00::1','ff02::1','::ffff:1.1.1.1','::ffff:127.0.0.1','64:ff9b::101:101',
    '2001::1','2001:db8::1','2002::1','3fff::1','2620:4f:8000::1','2606:4700::1111%eth0','garbage']) {
    assert.equal(publicAddress(address),null,address);
  }
  assert.deepEqual(publicAddress('1.1.1.1'),{address:'1.1.1.1',family:4});
  assert.equal(publicAddress('2606:4700:4700:0000:0000:0000:0000:1111').address,'2606:4700:4700::1111');
  assert.ok(publicAddress('2001:4860:4860::8888'));
  assert.equal(peerMatches('::ffff:1.1.1.1','1.1.1.1'),true);
  assert.equal(peerMatches('2606:4700:4700:0:0:0:0:1111','2606:4700:4700::1111'),true);
  assert.equal(peerMatches('127.0.0.1','1.1.1.1'),false);
});

test('B5b3b DNS does not cherry-pick public answers from private/mixed/unknown/oversized results', () => {
  for (const rows of [[],null,[{address:'1.1.1.1',family:6}],[{address:'1.1.1.1',family:4},{address:'10.0.0.1',family:4}],
    Array(17).fill({address:'1.1.1.1',family:4})]) assert.equal(publicAnswers(rows),null);
  assert.equal(publicAnswers([{address:'1.1.1.1',family:4},{address:'1.1.1.1',family:4}]).length,1);
});

test('B5b3b only explicit DIRECT or one literal-loopback HTTP proxy route, never silent fallback', () => {
  assert.deepEqual(proxyRoute('DIRECT'),{kind:'direct'});
  assert.deepEqual(proxyRoute('PROXY 127.0.0.1:7890'),{kind:'http-connect',host:'127.0.0.1',port:7890});
  assert.deepEqual(proxyRoute('PROXY [::1]:7890'),{kind:'http-connect',host:'::1',port:7890});
  for (const route of [null,'','direct','DIRECT ','PROXY localhost:7890','PROXY 10.0.0.1:7890',
    'SOCKS5 127.0.0.1:7890','HTTPS 127.0.0.1:7890','PROXY 127.0.0.1:7890; DIRECT',
    'PROXY user:pass@127.0.0.1:7890','PROXY 127.0.0.1:65536','PROXY 127.0.0.1:0']) assert.equal(proxyRoute(route),null);
});

test('B5b3b conflicting ambient proxy is not silently ignored for a resolved DIRECT route', async () => {
  assert.equal(proxyEnvironmentMatches(proxyRoute('DIRECT'),{HTTPS_PROXY:'http://127.0.0.1:7890'}),false);
  assert.equal(proxyEnvironmentMatches(proxyRoute('PROXY 127.0.0.1:7890'),{HTTPS_PROXY:'http://127.0.0.1:7890'}),true);
  assert.equal(proxyEnvironmentMatches(proxyRoute('PROXY 127.0.0.1:7890'),{ALL_PROXY:'socks5://127.0.0.1:7890'}),false);
  const h=await harness({transport:{proxyEnvironment:()=>({HTTPS_PROXY:'http://127.0.0.1:7890'})}});
  assert.equal(await h.fetch(),null); assert.equal(h.counts().opens,0);
});

test('B5b3b actual buffered bytes and original scope survive only fresh DNS/route; release and revoke zero own buffers', async () => {
  const h=await harness(), result=await h.fetch(); assert.ok(result);
  assert.equal(result.body.toString(),'hello world'); assert.equal(result.bytes,11);
  assert.equal(h.chunks.every(chunk=>chunk.every(byte=>byte===0)),true);
  assert.deepEqual(h.counts(),{lookups:2,routes:2,opens:1,closes:1});
  assert.equal(result.url,undefined); assert.equal(result.socket,undefined);
  result.release(); result.release(); assert.equal(result.body.every(byte=>byte===0),true);
  h.transport.close(); assert.equal(h.scope.live(),false);
});

test('B5b3b unsupported proxy, DNS errors/private answers or denied scope make zero HTTP opens', async () => {
  for (const transport of [{resolveProxy:async()=>''},{resolveProxy:async()=> 'SOCKS5 127.0.0.1:7890'},
    {resolveProxy:async()=>{throw Error('PAC');}},{resolveHost:async()=>[{address:'198.18.0.1',family:4}]},
    {resolveHost:async()=>{throw Error('DNS');}}]) {
    const h=await harness({transport}); assert.equal(await h.fetch(),null); assert.equal(h.counts().opens,0);
    assert.equal(h.scope.live(),false);
  }
  const h=await harness(); assert.equal(await h.transport.fetch({id:1,url:URL+'?secret=x',resourceType:'mainFrame'}),null);
  assert.equal(h.counts().opens,0);
});

test('B5b3b public-to-private/public DNS change or route change discards already received body', async () => {
  for (const mode of ['private','public','proxy']) {
    let dns=0, routes=0;
    const h=await harness({transport:{ resolveHost:async()=>[{address:++dns===1?'1.1.1.1':mode==='private'?'10.0.0.1':mode==='public'?'8.8.8.8':'1.1.1.1',family:4}],
      resolveProxy:async()=> ++routes===1 || mode!=='proxy'?'DIRECT':'PROXY 127.0.0.1:7890' }});
    assert.equal(await h.fetch(),null,mode); assert.equal(h.scope.live(),false);
    assert.equal(h.chunks.every(chunk=>chunk.every(byte=>byte===0)),true);
  }
});

test('B5b3b stream bytes reject overrun/underrun/unknown chunks/incomplete message independent of Content-Length', async () => {
  for (const options of [{chunks:[Buffer.alloc(12)]},{chunks:[Buffer.alloc(10)]},{chunks:['hello world']},
    {response:{complete:()=>false}},{response:{responseHeaders:{'Content-Type':['text/html']}}},
    {response:{responseHeaders:{'Content-Type':['text/html'],'Content-Length':[String(MAX_RESPONSE_BYTES+1)]}}}]) {
    const h=await harness(options); assert.equal(await h.fetch(),null); assert.equal(h.scope.live(),false);
  }
});

test('B5b3b redirect/compression/download/nonmatching content are never delivered', async () => {
  for (const change of [{statusCode:302},{responseHeaders:{'Content-Type':['text/html'],'Content-Length':['11'],'Content-Encoding':['gzip']}},
    {responseHeaders:{'Content-Type':['text/html'],'Content-Length':['11'],'Content-Disposition':['attachment']}},
    {responseHeaders:{'Content-Type':['application/json'],'Content-Length':['11']}}]) {
    const h=await harness({response:change}); assert.equal(await h.fetch(),null); assert.equal(h.counts().lookups,1);
  }
});

test('B5b3b cancellation races hanging DNS and late responses without issuing a new call', async () => {
  let resolveDns, dns=0;
  const h=await harness({transport:{resolveHost:()=>{dns++;return new Promise(resolve=>{resolveDns=resolve;});}}});
  const pending=h.fetch(); await new Promise(resolve=>setImmediate(resolve)); h.controller.abort();
  assert.equal(await pending,null); resolveDns([{address:'1.1.1.1',family:4}]);
  await new Promise(resolve=>setImmediate(resolve)); assert.equal(h.counts().opens,0); assert.equal(dns,1);
  let release, lateClosed=0;
  const f=await harness({transport:{openResponse:()=>new Promise(resolve=>{release=resolve;})}});
  const p=f.fetch(); await new Promise(resolve=>setImmediate(resolve)); f.controller.abort(); assert.equal(await p,null);
  release({close:()=>{lateClosed++;}}); await new Promise(resolve=>setImmediate(resolve)); assert.equal(lateClosed,1);
});

test('B5b3b cancellation during body read destroys response and publishes no bytes', async () => {
  let next;
  const h=await harness({response:{body:{[Symbol.asyncIterator](){return {next:()=>new Promise(resolve=>{next=resolve;})};}}}});
  const pending=h.fetch(); await new Promise(resolve=>setImmediate(resolve)); h.controller.abort();
  assert.equal(await pending,null); assert.equal(h.counts().closes,1); next({done:true});
});

test('B5b3b concurrent requests, extra payload and copied scope cannot widen transport authority', async () => {
  const h=await harness({transport:{resolveProxy:()=>new Promise(()=>{})}});
  const pending=h.fetch(); assert.equal(await h.fetch(),null); assert.equal(await pending,null);
  assert.equal(createComputerBrowserTransport({...h.config,scope:{...h.scope}}),null);
  const f=await harness(); assert.equal(await f.transport.fetch({id:1,url:URL,resourceType:'mainFrame',headers:{Cookie:'secret'}}),null);
  assert.equal(f.counts().opens,0);
});

test('B5b3b every passive request revalidates network; task revocation clears previously returned bytes', async () => {
  const h=await harness(), main=await h.fetch(); assert.ok(main);
  h.response.responseHeaders={'Content-Type':['image/png'],'Content-Length':['1']};
  h.response.body={async *[Symbol.asyncIterator](){yield Buffer.from([1]);}};
  const image=await h.transport.fetch({id:2,url:URL+'p.png',resourceType:'image'}); assert.ok(image);
  assert.deepEqual(h.counts(),{lookups:4,routes:4,opens:2,closes:2});
  h.controller.abort(); assert.equal(image.body[0],0); assert.equal(main.body.every(byte=>byte===0),true);
  assert.equal(await h.transport.fetch({id:3,url:URL+'p.png',resourceType:'image'}),null);
});

test('B5b3b original deadline expiring after DNS and IO cleanup exceptions discard success', async () => {
  let h;
  h=await harness({transport:{resolveHost:async()=>{h.tick(90000);return [{address:'1.1.1.1',family:4}];}}});
  assert.equal(await h.fetch(),null); assert.equal(h.counts().opens,0);
  const f=await harness({response:{close:()=>{throw Error('cleanup');}}}); assert.equal(await f.fetch(),null);
  assert.equal(f.scope.live(),false);
});

test('B5b3b async callers cannot replace URL during DNS/PAC or alter published security headers', async () => {
  let release, seen=[];
  const h=await harness({transport:{resolveProxy:async url=>{seen.push(url);if(seen.length===1)await new Promise(resolve=>{release=resolve;});return 'DIRECT';}}});
  const fields={id:1,url:URL,resourceType:'mainFrame'},pending=h.transport.fetch(fields);
  await new Promise(resolve=>setImmediate(resolve));fields.url='https://www.github.com/';fields.resourceType='script';fields.id=55;
  release();const result=await pending;assert.ok(result);assert.deepEqual(seen,[URL,URL]);
  assert.throws(()=>{result.headers['Content-Security-Policy'][0]='allow everything';},TypeError);result.release();h.transport.close();
});

test('B5b3b late buffered stream chunk after cancellation is zeroed rather than retained or published', async () => {
  let release;
  const h=await harness({response:{body:{[Symbol.asyncIterator](){return {next:()=>new Promise(resolve=>{release=resolve;})};}}}});
  const pending=h.fetch();await new Promise(resolve=>setImmediate(resolve));h.controller.abort();assert.equal(await pending,null);
  const late=Buffer.from('private data');release({done:false,value:late});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(late.every(byte=>byte===0),true);
});

test('B5b3b original deadline clears retained response even if consumer forgets release or stop', async () => {
  const h=await harness({expiresAtMs:1250}),result=await h.fetch();assert.ok(result);
  await new Promise(resolve=>setTimeout(resolve,300));
  assert.equal(result.body.every(byte=>byte===0),true);assert.equal(h.scope.live(),false);
});
