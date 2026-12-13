'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const http = require('node:http'), tls = require('node:tls');
const { createBrowserHttpClient } = require('./computer-browser-http');
const { nativeTlsReason, tlsFailure, readTlsFailure } = require('./computer-web-tls-diagnostic');
const url='https://www.microsoft.com/';
const input=()=>({url,pin:{address:'1.1.1.1',family:4},route:{kind:'direct'},
  headers:{Accept:'text/html','Cache-Control':'no-store'},deadlineMs:Date.now()+3000});
function mock(options={}) {
  const calls={https:[],tls:[],proxy:[],destroyed:0}; let socket;
  const client=createBrowserHttpClient({
    httpsRequest(config,onResponse) {
      calls.https.push(config); const request=new EventEmitter(); request.destroy=()=>{calls.destroyed++;};
      request.end=()=>config.agent.createConnection({},(error)=> {
        if (error) { request.emit('error',error); return; }
        const res=new EventEmitter(); res.destroy=()=>{}; res.complete=true;
        res.statusCode=200; res.rawHeaders=['Content-Type','text/html','Content-Length','0',...options.extraRaw||[]];
        queueMicrotask(()=>onResponse(res));
      }); return request;
    },
    tlsConnect(config) {
      if (options.tlsThrow) throw options.tlsThrow;
      calls.tls.push(config); socket=new EventEmitter(); socket.destroy=()=>{calls.destroyed++;};
      socket.authorized=options.authorized??true;
      socket.remoteAddress=options.peer||config.socket?.remoteAddress||config.host;
      socket.remotePort=options.port||config.socket?.remotePort||config.port;
      socket.getPeerCertificate=()=>({subjectaltname:'DNS:'+(options.certName||'www.microsoft.com')});
      queueMicrotask(()=>options.tlsError ? socket.emit('error', options.tlsError) : socket.emit('secureConnect')); return socket;
    },
    httpRequest(config) {
      calls.proxy.push(config); const request=new EventEmitter(); request.destroy=()=>{};
      request.end=()=> {
        const raw=new EventEmitter(); raw.destroy=()=>{calls.destroyed++;}; raw.remoteAddress=config.hostname; raw.remotePort=config.port;
        queueMicrotask(()=>request.emit('connect',{statusCode:options.proxyStatus||200},raw,Buffer.from(options.head||'')));
      }; return request;
    },
  });
  return {client,calls,socket:()=>socket};
}

test('B5b3b HTTP client connects pinned IP but retains hostname SNI/certificate and Host routing',async()=>{
  const h=mock(), res=await h.client.open(input()); assert.ok(res); res.close();
  const config=h.calls.tls[0]; assert.equal(config.host,'1.1.1.1'); assert.equal(config.servername,'www.microsoft.com');
  assert.equal(config.rejectUnauthorized,true); assert.equal(config.checkServerIdentity,tls.checkServerIdentity);
  assert.equal(config.minVersion,'TLSv1.2'); assert.deepEqual(config.ALPNProtocols,['http/1.1']);
  const request=h.calls.https[0]; assert.equal(request.hostname,'www.microsoft.com'); assert.equal(request.method,'GET');
  assert.equal(request.path,'/'); assert.equal(request.headers['Accept-Encoding'],'identity');
  assert.equal(request.headers.Cookie,undefined); assert.equal(request.agent.maxCachedSessions,0);
});

test('R3q native TLS diagnostics are finite and never inspect messages, stack, cert or code getters', () => {
  for (const [code, expected] of [['CERT_HAS_EXPIRED', 'expired_certificate'], ['CERT_NOT_YET_VALID', 'not_yet_valid_certificate'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'untrusted_certificate'], ['ERR_TLS_CERT_ALTNAME_INVALID', 'hostname_mismatch'],
    ['ECONNRESET', 'connection_reset'], ['ETIMEDOUT', 'timeout'], ['EPROTO', 'protocol_error'], ['SECRET_RAW_CODE', 'unknown']]) {
    const error = Object.assign(new Error('SECRET_CERT_AND_MESSAGE'), { code });
    assert.equal(nativeTlsReason(error), expected);
  }
  const hostile = {}; Object.defineProperty(hostile, 'code', { get() { throw Error('getter called'); } });
  assert.equal(nativeTlsReason(hostile), 'unknown'); assert.equal(nativeTlsReason(null), 'unknown');
  assert.equal(readTlsFailure(Object.assign(new Error('tls_error'), { tlsReason: 'hostname_mismatch' })), null);
  const branded = tlsFailure('tls_error', 'untrusted_certificate'); assert.equal(readTlsFailure(branded), 'untrusted_certificate');
  assert.equal(readTlsFailure(JSON.parse(JSON.stringify(branded))), null);
  assert.deepEqual(Object.keys(branded), []); assert.equal(branded.message, 'tls_error');
});
test('R3q pinned HTTP exposes only branded TLS error category; no retry and handles close', async () => {
  for (const mode of ['tlsError', 'tlsThrow']) {
    const h = mock({ [mode]: Object.assign(new Error('SECRET_ISSUER_OR_PROXY'), { code: 'ECONNRESET' }) });
    await assert.rejects(h.client.open(input()), error => {
      assert.equal(error.message, 'tls_error'); assert.equal(readTlsFailure(error), 'connection_reset');
      assert.equal(JSON.stringify(error).includes('SECRET'), false); return true;
    });
    assert.equal(h.calls.https.length, 1); assert.ok(h.calls.destroyed > 0);
  }
});
test('R3q pin, trust and hostname failure diagnostics stay distinct without changing rejection policy', async () => {
  for (const [options, reason] of [[{ authorized: false }, 'identity_unverified'],
    [{ certName: 'elsewhere.com' }, 'hostname_mismatch'], [{ peer: '10.0.0.1' }, 'peer_mismatch'], [{ port: 444 }, 'peer_mismatch']]) {
    const h = mock(options); await assert.rejects(h.client.open(input()), error => {
      assert.equal(error.message, 'tls_identity'); assert.equal(readTlsFailure(error), reason); return true;
    });
    assert.equal(h.calls.https.length, 1);
  }
});

test('B5b3b HTTP CONNECT uses literal pinned authority with no proxy/origin credentials',async()=>{
  const h=mock(),res=await h.client.open({...input(),route:{kind:'http-connect',host:'127.0.0.1',port:7890}}); res.close();
  assert.equal(h.calls.proxy[0].path,'1.1.1.1:443'); assert.equal(h.calls.proxy[0].method,'CONNECT');
  assert.equal(h.calls.proxy[0].headers['Proxy-Authorization'],undefined);
  assert.equal(h.calls.tls[0].host,undefined); assert.ok(h.calls.tls[0].socket); assert.equal(h.calls.tls[0].servername,'www.microsoft.com');
});

test('B5b3b IPv6 pin is bracketed in CONNECT authority and hostname is retained for TLS',async()=>{
  const h=mock(),res=await h.client.open({...input(),pin:{address:'2606:4700:4700::1111',family:6},route:{kind:'http-connect',host:'::1',port:7890}});res.close();
  assert.equal(h.calls.proxy[0].path,'[2606:4700:4700::1111]:443');
});

test('B5b3b TLS unauthorized/mismatched cert or connected peer rejects before HTTP bytes',async()=>{
  for (const options of [{authorized:false},{certName:'elsewhere.com'},{peer:'10.0.0.1'},{port:444}]) {
    const h=mock(options); await assert.rejects(h.client.open(input())); assert.ok(h.calls.destroyed>0);
  }
});

test('B5b3b proxy challenge or extra tunnel bytes are refused without direct fallback',async()=>{
  for (const options of [{proxyStatus:407},{proxyStatus:302},{head:'unexpected'}]) {
    const h=mock(options);await assert.rejects(h.client.open({...input(),route:{kind:'http-connect',host:'127.0.0.1',port:7890}}));
    assert.equal(h.calls.tls.length,0);assert.equal(h.calls.proxy.length,1);
  }
});

test('B5b3b malformed raw headers or injected caller credentials stop the low-level client',async()=>{
  const h=mock({extraRaw:['Content-Type','text/html\r\nX: bad']});await assert.rejects(h.client.open(input()));
  const f=mock(); await assert.rejects(f.client.open({...input(),headers:{...input().headers,Cookie:'secret'}})); assert.equal(f.calls.https.length,0);
  await assert.rejects(f.client.open({...input(),pin:{address:'127.0.0.1',family:4}})); assert.equal(f.calls.https.length,0);
});

test('B5b3b abort or fixed timeout closes low-level handles with no retry',async()=>{
  const h=mock(), controller=new AbortController();controller.abort();
  await assert.rejects(h.client.open({...input(),signal:controller.signal}));assert.equal(h.calls.https.length,0);
  let destroys=0;
  const stuck=createBrowserHttpClient({httpsRequest(){const req=new EventEmitter();req.end=()=>{};req.destroy=()=>{destroys++;};return req;}});
  await assert.rejects(stuck.open({...input(),deadlineMs:Date.now()+30}),/network_timeout/);assert.equal(destroys,1);
});

test('B5b3b real loopback HTTP parser receives pinned CONNECT and refuses 407 without public traffic',async()=>{
  let authority, auth, connects=0;
  const server=http.createServer(); server.on('connect',(req,socket)=>{connects++;authority=req.url;auth=req.headers['proxy-authorization'];
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    await assert.rejects(createBrowserHttpClient().open({...input(),route:{kind:'http-connect',host:'127.0.0.1',port:server.address().port}}));
    assert.equal(connects,1);assert.equal(authority,'1.1.1.1:443');assert.equal(auth,undefined);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});
