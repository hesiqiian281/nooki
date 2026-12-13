'use strict';
// Maintenance-only probe: an explicit CLI flag is required. It cannot open a
// website/browser, select a hostname/provider, use a profile, or invoke a model.
const https = require('node:https'), tls = require('node:tls');
const { performance } = require('node:perf_hooks');
const { ALIDNS_URL, ALIDNS_PIN, inspectBingDohWire, dohWireHeaders } = require('../desktop/computer-web-bing-doh-wire');
const { MAX_DNS_BYTES, MAX_DNS_CHUNKS, MAX_DNS_MS } = require('../desktop/computer-web-bing-dns');
const { peerMatches } = require('../desktop/computer-browser-network');
const { nativeTlsReason } = require('../desktop/computer-web-tls-diagnostic');
const FLAG = '--authorized-alidns-bing-a';
function authorizedArgs(args) { return Array.isArray(args) && args.length === 1 && args[0] === FLAG; }
function runAliDnsProbe({ request = https.request, monotonicNow = () => performance.now(), signal } = {}) {
  return new Promise(resolve => {
    const target = new URL(ALIDNS_URL), started = monotonicNow();
    const agent = new https.Agent({ keepAlive: false, maxCachedSessions: 0, proxyEnv: {} });
    let req, res, timer, settled = false, count = 0, total = 0, approved;
    const chunks = [];
    function finish(status, extra = {}) {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      for (const chunk of chunks) chunk.fill(0);
      for (const item of [res, req, agent]) { try { item?.destroy(); } catch { /* close all */ } }
      resolve(Object.freeze({ provider: 'alidns', query: 'www.bing.com A', route: 'native-direct', status, ...extra }));
    }
    const abort = () => finish('cancelled');
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => finish('timeout'), MAX_DNS_MS);
    try {
      req = request({ protocol: 'https:', hostname: ALIDNS_PIN.address, family: 4, port: 443,
        servername: target.hostname, rejectUnauthorized: true,
        checkServerIdentity: (_hostname, cert) => tls.checkServerIdentity(target.hostname, cert),
        minVersion: 'TLSv1.2', ALPNProtocols: ['http/1.1'], method: 'GET', path: target.pathname + target.search,
        headers: { Host: target.hostname, Accept: 'application/dns-message', 'Cache-Control': 'no-store',
          'Accept-Encoding': 'identity', Connection: 'close' },
        agent, maxHeaderSize: 16384, insecureHTTPParser: false, joinDuplicateHeaders: false }, response => {
        res = response;
        // Guard delayed responses after cancellation/deadline too.
        if (settled) { res.destroy(); return; }
        try {
        res.once('error', () => finish('response_error'));
        res.once('aborted', () => finish('response_aborted'));
        res.once('close', () => { if (!settled && res.complete !== true) finish('response_aborted'); });
        if (res.socket?.authorized !== true) { finish('tls_identity', { tlsReason: 'identity_unverified' }); return; }
        if (!peerMatches(res.socket.remoteAddress, ALIDNS_PIN.address) || res.socket.remotePort !== 443) {
          finish('tls_identity', { tlsReason: 'peer_mismatch' }); return;
        }
        if (tls.checkServerIdentity(target.hostname, res.socket.getPeerCertificate())) {
          finish('tls_identity', { tlsReason: 'hostname_mismatch' }); return;
        }
        const raw = res.rawHeaders, headers = Object.create(null);
        if (!Array.isArray(raw) || raw.length % 2 || raw.length > 160) { finish('headers_denied'); return; }
        for (let i = 0; i < raw.length; i += 2) {
          if (typeof raw[i] !== 'string' || typeof raw[i + 1] !== 'string') { finish('headers_denied'); return; }
          (headers[raw[i].toLowerCase()] ||= []).push(raw[i + 1]);
        }
        approved = dohWireHeaders({ statusCode: res.statusCode, responseHeaders: headers });
        if (!approved) { finish('headers_denied'); return; }
        res.on('data', chunk => {
          if (settled) { if (Buffer.isBuffer(chunk)) chunk.fill(0); return; }
          if (!Buffer.isBuffer(chunk)) { finish('body_denied'); return; }
          if (++count > MAX_DNS_CHUNKS || total + chunk.length > MAX_DNS_BYTES
              || approved.declared !== null && total + chunk.length > approved.declared) {
            chunk.fill(0); finish('body_denied'); return;
          }
          total += chunk.length; chunks.push(chunk);
        });
        res.once('end', () => {
          if (settled) return;
          if (res.complete !== true || approved.declared !== null && approved.declared !== total) { finish('body_denied'); return; }
          const bytes = Buffer.concat(chunks, total); let decoded, dnsHeader;
          try {
            decoded = inspectBingDohWire(bytes);
            if (!decoded.answer && bytes.length >= 12) dnsHeader = Object.freeze({ id: bytes.readUInt16BE(0),
              flags: bytes.readUInt16BE(2), questions: bytes.readUInt16BE(4), answers: bytes.readUInt16BE(6),
              authority: bytes.readUInt16BE(8), additional: bytes.readUInt16BE(10) });
          } finally { bytes.fill(0); }
          const answer = decoded.answer;
          if (!answer) { finish('answer_denied', { reason: decoded.reason, minimumTtl: decoded.minimumTtl,
            ...(dnsHeader ? { dnsHeader } : {}) }); return; }
          const elapsedMs = monotonicNow() - started;
          if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs >= MAX_DNS_MS
              || elapsedMs >= (answer.ttl - approved.ageSeconds) * 1000) { finish('answer_expired'); return; }
          finish('verified', { httpStatus: 200, bytes: total, publicAddressCount: answer.rows.length,
            ttlSeconds: answer.ttl, ageSeconds: approved.ageSeconds, tlsAuthorized: true, peerMatches: true });
        });
        } catch { finish('response_error'); }
      });
      req.once('error', error => finish('network_error', { tlsReason: nativeTlsReason(error) }));
      if (settled) req.destroy(); else req.end();
    } catch (error) { finish('network_error', { tlsReason: nativeTlsReason(error) }); }
  });
}
if (require.main === module) {
  if (!authorizedArgs(process.argv.slice(2))) {
    process.stderr.write('Explicit fixed-query authorization required: ' + FLAG + '\n'); process.exitCode = 2;
  } else {
    runAliDnsProbe().then(result => {
      process.stdout.write(JSON.stringify(result) + '\n'); process.exitCode = result.status === 'verified' ? 0 : 1;
    });
  }
}
module.exports = { authorizedArgs, runAliDnsProbe };
