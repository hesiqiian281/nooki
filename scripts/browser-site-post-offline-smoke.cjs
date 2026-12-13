'use strict';
// Actual Edge DOM source -> exact transaction -> pinned CONNECT/TLS POST to
// OWN loopback receiver only. Synthetic DNS/public pin, native consent callback
// substitute and ephemeral fixture trust; no real website/model/cert store.
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const http = require('node:http'), https = require('node:https'), tls = require('node:tls'), net = require('node:net');
const { scenario } = require('./browser-site-form-offline-smoke.cjs');
const { createSiteTransactionTransport } = require('../desktop/computer-web-site-transaction-transport');

async function main(args) {
  assert.deepEqual(args, ['--authorized-offline-fixture']);
  const generated = spawnSync(process.env.BROWSER_PROBE_PWSH || 'pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File',
    path.join(__dirname, 'computer-browser-tls-fixture.ps1'), '-CommonName', 'example.com'],
  { windowsHide: true, shell: false, encoding: 'utf8', timeout: 10000, maxBuffer: 32768 });
  assert.equal(generated.status, 0, 'ephemeral test certificate generation must succeed');
  const certificate = JSON.parse(generated.stdout.trim()), sockets = new Set(), received = [];
  let connects = 0, credentials = 0, serverError = null;
  const track = socket => { sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => sockets.delete(socket)); };
  const receiver = https.createServer({ cert: certificate.cert, key: certificate.key }, (req, res) => {
    const chunks = []; let bytes = 0;
    req.on('data', chunk => { bytes += chunk.length; if (bytes > 16384) { serverError = 'fixture_body_budget'; req.destroy(); } else chunks.push(chunk); });
    req.on('end', () => {
      try {
        assert.equal(req.method, 'POST'); assert.equal(req.url, '/records'); assert.equal(req.headers.host, 'example.com');
        assert.equal(req.headers['content-type'], 'application/x-www-form-urlencoded;charset=UTF-8');
        assert.equal(req.headers['accept-encoding'], 'identity'); assert.equal(Number(req.headers['content-length']), bytes);
        if (req.headers.cookie || req.headers.authorization || req.headers['proxy-authorization']) credentials++;
        const body = Buffer.concat(chunks).toString('utf8');
        assert.equal(body, 'title=Own+title+%F0%9F%90%B3&notes=Own+notes%0A%E7%AC%AC%E4%BA%8C%E8%A1%8C');
        assert(!body.includes('OLD_FIELD')); received.push(body);
        const reply = Buffer.from(JSON.stringify({ fixtureVersion: received.length, accepted: true }));
        res.writeHead(201, { 'Content-Type': 'application/json', 'Content-Length': reply.length }); res.end(reply);
      } catch { serverError = 'fixture_request_mismatch'; res.writeHead(400, { 'Content-Length': 0 }); res.end(); }
      finally { for (const chunk of chunks) chunk.fill(0); }
    });
  });
  receiver.on('connection', track);
  const proxy = http.createServer((_req, res) => { res.writeHead(405); res.end(); }); proxy.on('connection', track);
  proxy.on('connect', (req, socket, head) => {
    connects++;
    if (req.url !== '1.1.1.1:443' || head.length || req.headers['proxy-authorization']) { serverError = 'fixture_connect_mismatch'; socket.destroy(); return; }
    // Deliberate fixture mapping. Production proxy is not changed and no packet
    // is sent to 1.1.1.1. The actual peer is the approved loopback CONNECT proxy.
    const upstream = net.connect(receiver.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); socket.pipe(upstream); upstream.pipe(socket);
    });
    track(upstream); socket.once('close', () => upstream.destroy()); upstream.once('close', () => socket.destroy());
  });
  try {
    await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve));
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    const results = [];
    for (const mode of ['normal', 'declined', 'changed-confirm']) {
      const result = await scenario(mode, { createTransport: scopes => createSiteTransactionTransport({ ...scopes,
        resolveProxy: async () => `PROXY 127.0.0.1:${proxy.address().port}`, proxyEnvironment: () => ({}),
        resolveHost: async () => [{ address: '1.1.1.1', family: 4 }],
        httpDependencies: { tlsConnect: options => tls.connect({ ...options, ca: certificate.cert }) },
      }) });
      assert.equal(result.syntheticSends, 0); assert.equal(result.actualPOSTRequests, mode === 'normal' ? 1 : 0);
      assert.equal(received.length, 1); assert.equal(connects, 1); assert.equal(credentials, 0); assert.equal(serverError, null);
      results.push(result); process.stdout.write(JSON.stringify(result) + '\n');
    }
    return { status: 'passed', scenarios: results.length, actualEdgeDOMSource: true, actualLoopbackPinnedTLSPost: true,
      fixtureServerWrites: received.length, connectRequests: connects, credentialHeaders: credentials, certificateStoreWrites: 0,
      publicWebsiteRequests: 0, realModelCalls: 0, desktopInputs: 0, productionEntryEnabled: false,
      businessReceiptImplemented: false, businessGoalVerified: false, cleanupSettled: true };
  } finally {
    for (const socket of sockets) socket.destroy();
    await Promise.all([receiver, proxy].map(server => new Promise(resolve => server.close(resolve))));
  }
}
if (require.main === module) {
  const keepAlive = setInterval(() => {}, 1000);
  main(process.argv.slice(2)).then(result => { process.stdout.write(JSON.stringify(result) + '\n'); clearInterval(keepAlive); },
    error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; clearInterval(keepAlive); });
}
module.exports = { main };
