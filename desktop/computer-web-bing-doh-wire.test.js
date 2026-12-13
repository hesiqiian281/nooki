'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { ALIDNS_URL, ALIDNS_PIN, bingDnsQuery, parseBingDohWire, dohWireHeaders } = require('./computer-web-bing-doh-wire');
const { EventEmitter } = require('node:events');
const { authorizedArgs, runAliDnsProbe } = require('../scripts/browser-alidns-only-probe.cjs');
function label(name) { return Buffer.concat([...name.split('.').map(text => Buffer.concat([Buffer.from([text.length]), Buffer.from(text)])), Buffer.from([0])]); }
function rr(owner, type, data, ttl = 300, klass = 1) {
  const meta = Buffer.alloc(10); meta.writeUInt16BE(type); meta.writeUInt16BE(klass, 2);
  meta.writeUInt32BE(ttl, 4); meta.writeUInt16BE(data.length, 8);
  return Buffer.concat([typeof owner === 'string' ? label(owner) : owner, meta, data]);
}
function wire(rows = [rr(Buffer.from([0xc0, 12]), 1, Buffer.from([8, 8, 8, 8]))]) {
  const query = bingDnsQuery().subarray(0, 30); query.writeUInt16BE(0x8180, 2); query.writeUInt16BE(rows.length, 6); query.writeUInt16BE(0, 10);
  return Buffer.concat([query, ...rows]);
}
const headers = () => ({ statusCode: 200, responseHeaders: { 'content-type': ['application/dns-message'], 'content-length': ['45'] } });
test('R3q fixed Ali DoH uses one A question and base64url, no ECS/auth/search/provider choice', () => {
  const url = new URL(ALIDNS_URL); assert.equal(url.hostname, 'dns.alidns.com'); assert.equal(url.pathname, '/dns-query');
  assert.deepEqual([...url.searchParams.keys()], ['dns']); assert.match(url.searchParams.get('dns'), /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(Buffer.from(url.searchParams.get('dns'), 'base64url'), bingDnsQuery());
  assert.equal(bingDnsQuery().length, 41); assert.deepEqual(ALIDNS_PIN, { address: '223.5.5.5', family: 4 });
  assert.equal(bingDnsQuery().readUInt16BE(10), 1); assert.equal(bingDnsQuery().readUInt16BE(39), 0);
  const q = bingDnsQuery(); q.fill(0); assert.notEqual(bingDnsQuery()[2], 0);
});
test('R3q compressed A and connected CNAME response reuse public-address and minimum-TTL policy', () => {
  assert.deepEqual(parseBingDohWire(wire()), { rows: [{ address: '8.8.8.8', family: 4 }], ttl: 300 });
  const result = wire([rr(Buffer.from([0xc0, 12]), 5, label('edge.bing.com'), 90), rr('edge.bing.com', 1, Buffer.from([8, 8, 4, 4]), 120)]);
  assert.equal(parseBingDohWire(result).ttl, 90);
  const ad = wire(); ad.writeUInt16BE(0x81a0, 2); assert.ok(parseBingDohWire(ad));
});
for (const [title, mutate] of [
  ['wrong id', b => b.writeUInt16BE(1)], ['wrong question count', b => b.writeUInt16BE(2, 4)],
  ['no answers', b => b.writeUInt16BE(0, 6)], ['too many answers', b => b.writeUInt16BE(25, 6)],
  ['authority', b => b.writeUInt16BE(1, 8)], ['multiple additional', b => b.writeUInt16BE(2, 10)],
  ['question type', b => b.writeUInt16BE(28, 26)], ['question class', b => b.writeUInt16BE(3, 28)],
  ['wrong hostname', b => { b[13] = 120; }], ['non-ASCII', b => { b[13] = 255; }]
]) test('R3q wire denies ' + title, () => { const b = wire(); mutate(b); assert.equal(parseBingDohWire(b), null); });
test('R3q wire rejects truncation, error, CD, opcode, reserved flags or missing RD/RA/QR', () => {
  for (const flags of [0x8380, 0x8183, 0x8190, 0x8980, 0x81c0, 0x8080, 0x8100, 0x0180]) {
    const b = wire(); b.writeUInt16BE(flags, 2); assert.equal(parseBingDohWire(b), null);
  }
});
test('R3q wire rejects all truncated prefixes, trailing bytes, over-limit, invalid record size/class/type', () => {
  const b = wire(); for (let i = 0; i < b.length; i++) assert.equal(parseBingDohWire(b.subarray(0, i)), null);
  for (const bytes of [Buffer.concat([b, Buffer.from([0])]), Buffer.alloc(16385), 'not bytes', null,
    wire([rr('www.bing.com', 1, Buffer.from([8, 8, 8]))]), wire([rr('www.bing.com', 28, Buffer.alloc(16))]),
    wire([rr('www.bing.com', 1, Buffer.from([8, 8, 8, 8]), 300, 3)])]) assert.equal(parseBingDohWire(bytes), null);
});
test('R3q wire rejects unsafe addresses, unrelated owners, zero/oversized TTL and CNAME ambiguity', () => {
  for (const rows of [[rr('www.bing.com', 1, Buffer.from([127, 0, 0, 1]))],
    [rr('www.bing.com', 1, Buffer.from([198, 18, 0, 1]))], [rr('other.example', 1, Buffer.from([8, 8, 8, 8]))],
    [rr('www.bing.com', 1, Buffer.from([8, 8, 8, 8]), 0)], [rr('www.bing.com', 1, Buffer.from([8, 8, 8, 8]), 604801)],
    [rr('www.bing.com', 5, label('www.bing.com')), rr('www.bing.com', 1, Buffer.from([8, 8, 8, 8]))],
    [rr('www.bing.com', 5, label('edge.bing.com')), rr('other.bing.com', 1, Buffer.from([8, 8, 8, 8]))]])
    assert.equal(parseBingDohWire(wire(rows)), null);
});
test('R3q compression cannot point to header, mid-label, forward, itself, or outside RDATA', () => {
  for (const ptr of [0, 13, 30, 31, 200]) assert.equal(parseBingDohWire(wire([rr(Buffer.from([0xc0, ptr]), 1, Buffer.from([8, 8, 8, 8]))])), null);
  assert.equal(parseBingDohWire(wire([rr('www.bing.com', 5, Buffer.from([0xc0]))])), null);
  assert.equal(parseBingDohWire(wire([rr('www.bing.com', 5, Buffer.from([0xc0, 12, 0]))])), null);
});
test('R3q compressed CNAME suffixes and previously decoded alias boundaries are accepted', () => {
  // edge + pointer to bing.com at question offset 16; its encoded RDATA starts at 42.
  const alias = Buffer.from([4, 101, 100, 103, 101, 0xc0, 16]);
  const b = wire([rr(Buffer.from([0xc0, 12]), 5, alias), rr(Buffer.from([0xc0, 42]), 1, Buffer.from([8, 8, 8, 8]))]);
  assert.ok(parseBingDohWire(b));
});
test('R3q HTTP wire header contract rejects JSON/auth/redirect/encoding/duplicate and ambiguous cache age', () => {
  assert.deepEqual(dohWireHeaders(headers()), { declared: 45, ageSeconds: 0 });
  assert.deepEqual(dohWireHeaders({ statusCode: 200, responseHeaders: { 'content-type': ['application/dns-message'], age: ['2'] } }), { declared: null, ageSeconds: 2 });
  for (const h of [{ 'content-type': ['application/dns-json'] }, { Location: ['https://other.example'] },
    { 'content-encoding': ['gzip'] }, { 'content-disposition': ['attachment'] }, { 'content-length': ['16385'] },
    { 'Content-Type': ['application/dns-message'] }, { age: ['01'] }, { age: ['2147483648'] }, { age: ['0', '0'] }, { age: ['1\r\nsecret'] }])
    assert.equal(dohWireHeaders({ ...headers(), responseHeaders: { ...headers().responseHeaders, ...h } }), null);
  assert.equal(dohWireHeaders({ ...headers(), statusCode: 302 }), null);
});
test('R3q negotiated empty OPT is metadata only; options, ECS, flags, versions and additional addresses reject', () => {
  const b = wire(); b.writeUInt16BE(1, 10); const opt = bingDnsQuery().subarray(30);
  assert.ok(parseBingDohWire(Buffer.concat([b, opt])));
  for (const change of [o => { o[0] = 1; }, o => o.writeUInt16BE(1, 1), o => o.writeUInt16BE(511, 3),
    o => o.writeUInt16BE(4097, 3), o => o.writeUInt32BE(0x8000, 5), o => o.writeUInt32BE(0x10000, 5),
    o => o.writeUInt32BE(0x1000000, 5), o => o.writeUInt16BE(4, 9)]) {
    const o = Buffer.from(opt); change(o); assert.equal(parseBingDohWire(Buffer.concat([b, o])), null);
  }
  assert.equal(parseBingDohWire(Buffer.concat([b, rr('other.example', 1, Buffer.from([8, 8, 8, 8]))])), null);
  assert.equal(parseBingDohWire(Buffer.concat([b, opt, Buffer.from([0, 8, 0, 0])])), null);
});
function probeFixture(options = {}) {
  const calls = [], bodies = [], state = { destroyed: 0, response: null }; let started = 0;
  const request = (config, callback) => {
    calls.push(config); const req = new EventEmitter(); req.destroy = () => { state.destroyed++; };
    req.end = () => queueMicrotask(() => {
      if (options.error) { req.emit('error', options.error); return; }
      const res = new EventEmitter(); res.destroy = () => { state.destroyed++; }; state.response = res;
      res.complete = options.complete ?? true; res.statusCode = options.statusCode ?? 200;
      res.socket = { authorized: options.authorized ?? true, remoteAddress: options.peer ?? '223.5.5.5', remotePort: options.port ?? 443,
        getPeerCertificate: () => ({ subjectaltname: 'DNS:' + (options.certName ?? 'dns.alidns.com') }) };
      const body = options.bytes ?? wire();
      res.rawHeaders = options.rawHeaders ?? ['Content-Type', 'application/dns-message', 'Content-Length', String(body.length)];
      callback(res);
      if (options.afterResponse) options.afterResponse(res);
      else if (res.listenerCount('data')) {
        for (const part of options.parts ?? [body]) { const chunk = Buffer.isBuffer(part) ? Buffer.from(part) : part; bodies.push(chunk); res.emit('data', chunk); }
        res.emit('end');
      }
    });
    return req;
  };
  return { calls, bodies, state, run: () => runAliDnsProbe({ request, signal: options.signal,
    monotonicNow: () => started++ ? options.elapsedMs ?? 1 : 0 }) };
}
test('R3q maintenance CLI requires exact fixed DNS-only approval, no arbitrary extra flags', () => {
  assert.equal(authorizedArgs(['--authorized-alidns-bing-a']), true);
  for (const args of [[], ['--authorized-cloudflare-bing'], ['--authorized-alidns-bing-a', '--host=secret.example'],
    ['--authorized-alidns-bing-a', '--proxy=127.0.0.1:7890']]) assert.equal(authorizedArgs(args), false);
});
test('R3q probe checks binary answer then returns only counts/TTL, zeroes bytes and closes handles', async () => {
  const h = probeFixture(), result = await h.run(); assert.equal(result.status, 'verified');
  assert.equal(result.publicAddressCount, 1); assert.equal(result.ttlSeconds, 300); assert.ok(h.state.destroyed >= 2);
  assert.ok(h.bodies.every(b => b.every(v => v === 0))); assert.equal(h.calls.length, 1);
  assert.equal(JSON.stringify(result).includes('8.8.8.8'), false);
  const cfg = h.calls[0]; assert.equal(cfg.hostname, ALIDNS_PIN.address); assert.equal(cfg.servername, 'dns.alidns.com');
  assert.equal(cfg.rejectUnauthorized, true); assert.equal(cfg.headers.Host, 'dns.alidns.com');
  assert.equal(cfg.path, new URL(ALIDNS_URL).pathname + new URL(ALIDNS_URL).search);
  assert.equal(cfg.headers.Accept, 'application/dns-message'); assert.equal(cfg.method, 'GET');
  assert.equal(cfg.checkServerIdentity('223.5.5.5', { subjectaltname: 'DNS:dns.alidns.com' }), undefined);
  assert.ok(cfg.checkServerIdentity('223.5.5.5', { subjectaltname: 'DNS:other.example' }));
  assert.equal(cfg.headers.Cookie, undefined); assert.equal(cfg.agent.maxCachedSessions, 0);
});
test('R3q probe refuses certificate/pin errors without retry/provider fallback or raw diagnostic text', async () => {
  for (const [options, reason] of [[{ authorized: false }, 'identity_unverified'], [{ peer: '1.1.1.1' }, 'peer_mismatch'],
    [{ port: 444 }, 'peer_mismatch'], [{ certName: 'other.example' }, 'hostname_mismatch'],
    [{ error: Object.assign(new Error('SECRET_CERT'), { code: 'CERT_HAS_EXPIRED' }) }, 'expired_certificate']]) {
    const h = probeFixture(options), result = await h.run(); assert.equal(result.tlsReason, reason);
    assert.notEqual(result.status, 'verified'); assert.equal(h.calls.length, 1); assert.equal(JSON.stringify(result).includes('SECRET'), false);
  }
});
test('R3q probe refuses HTTP error/redirect/JSON/overflow/truncation/private or malformed DNS', async () => {
  for (const options of [{ statusCode: 302 }, { statusCode: 403 }, { rawHeaders: ['Content-Type', 'application/dns-json'] },
    { rawHeaders: ['Content-Type', 'application/dns-message', 'Location', 'https://other.example'] },
    { rawHeaders: ['Content-Type', 'application/dns-message', 'Content-Length', '1'] }, { bytes: Buffer.alloc(16385) },
    { parts: Array.from({ length: 65 }, () => Buffer.from([1])), rawHeaders: ['Content-Type', 'application/dns-message'] },
    { complete: false }, { bytes: Buffer.from('not DNS') }, { bytes: wire([rr('www.bing.com', 1, Buffer.from([127, 0, 0, 1]))]) },
    { parts: ['not bytes'] }]) {
    const h = probeFixture(options), result = await h.run(); assert.notEqual(result.status, 'verified');
    assert.equal(h.calls.length, 1); assert.ok(h.state.destroyed >= 2);
    assert.ok(h.bodies.filter(Buffer.isBuffer).every(b => b.every(v => v === 0)));
  }
});
test('R3q probe deducts HTTP Age, includes elapsed time and refuses stale DNS without fallback', async () => {
  for (const options of [{ elapsedMs: 8000 }, { rawHeaders: ['Content-Type', 'application/dns-message', 'Age', '300'] },
    { bytes: wire([rr('www.bing.com', 1, Buffer.from([8, 8, 8, 8]), 1)]), elapsedMs: 1000 }])
    assert.equal((await probeFixture(options).run()).status, 'answer_expired');
});
test('R3q probe cancellation before request or while receiving stops, clears buffers, never restarts', async () => {
  const before = new AbortController(); before.abort(); const a = probeFixture({ signal: before.signal });
  assert.equal((await a.run()).status, 'cancelled'); assert.equal(a.calls.length, 0);
  const controller = new AbortController(), chunk = Buffer.from([1, 2, 3]);
  const b = probeFixture({ signal: controller.signal, afterResponse(res) { res.emit('data', chunk); controller.abort(); res.emit('end'); } });
  assert.equal((await b.run()).status, 'cancelled'); assert.ok(chunk.every(v => v === 0)); assert.equal(b.calls.length, 1);
});
