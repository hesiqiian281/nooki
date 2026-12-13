'use strict';
// Whole H3 source chain: actual V3/Edge/DOM + original Python Agent (fixed fake
// provider) + actual native-review adapter (substitute dialog) + own TLS server.
// No public traffic, certificate-store changes, personal profile or OS input.
const assert = require('node:assert/strict');
const path = require('node:path'), { spawnSync } = require('node:child_process');
const http = require('node:http'), https = require('node:https'), tls = require('node:tls'), net = require('node:net');
const { main: agent } = require('./browser-site-agent-offline-smoke.cjs');
const { receiptEcho } = require('../desktop/computer-web-site-contract');
const { createRecordStore, receiptForRecord } = require('./synthetic-business-record-store.cjs');
async function main(args) {
  const scenarios = ['submit-approved', 'submit-review-declined', 'submit-response-lost',
    'submit-content-changed', 'submit-receipt-bad-digest', 'submit-receipt-empty',
    'submit-receipt-duplicate', 'submit-receipt-escaped-duplicate', 'submit-receipt-notjson',
    'submit-early-prose', 'submit-information-prose'];
  assert(args.length === 1 && args[0] === '--authorized-offline-fixture'
    || args.length === 3 && args[0] === '--authorized-offline-fixture' && args[1] === '--scenario' && scenarios.includes(args[2]));
  const generated = spawnSync(process.env.BROWSER_PROBE_PWSH || 'pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File',
    path.join(__dirname, 'computer-browser-tls-fixture.ps1'), '-CommonName', 'example.com'],
  { windowsHide: true, shell: false, encoding: 'utf8', timeout: 10000, maxBuffer: 32768 });
  assert.equal(generated.status, 0, 'owned ephemeral certificate generation failed');
  const certificate = JSON.parse(generated.stdout.trim()), sockets = new Set();
  const store = createRecordStore();
  let posts = 0, connects = 0, serverError = null, loseResponse = false, receiptMode = 'valid', lastRecordId = null;
  const track = socket => { sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => sockets.delete(socket)); };
  const receiver = https.createServer({ cert: certificate.cert, key: certificate.key }, (req, res) => {
    const chunks = []; let size = 0;
    req.on('data', chunk => { size += chunk.length; if (size > 16384) { serverError = 'body_budget'; req.destroy(); } else chunks.push(chunk); });
    req.on('end', () => {
      try {
        assert.equal(req.method, 'POST'); assert.equal(req.url, '/synthetic/order'); assert.equal(req.headers.host, 'example.com');
        assert.equal(req.headers.cookie, undefined); assert.equal(req.headers.authorization, undefined);
        assert.equal(req.headers['proxy-authorization'], undefined); assert.equal(req.headers['accept-encoding'], 'identity');
        assert.equal(req.headers['content-type'], 'application/x-www-form-urlencoded;charset=UTF-8');
        const body = Buffer.concat(chunks); try { assert.equal(body.toString('utf8'), 'item=Whale&note=Hello'); } finally { body.fill(0); }
        posts++;
        const record = store.create(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
        lastRecordId = record.recordId;
        if (loseResponse) { req.socket.destroy(); return; }
        // G2-H4-D：按本题形态返回响应。valid = 合法 v2 业务回执（服务只报自己确知的：自己的记录号、
        // 自己的接受时间、实际收到正文的摘要）；其余为**非法回执反例**，都必须让主机"收到响应但没有业务证据"。
        const received = Buffer.concat(chunks).toString('utf8');
        const valid = JSON.stringify(receiptForRecord(record));
        const bodies = { valid,
          'bad-digest': JSON.stringify({ version: 2, status: 'created', recordId: 'probe-record-1',
            acceptedAt: Date.now(), echoDigest: 'a'.repeat(64) }),
          empty: '{}',
          duplicate: '{"version":2,"status":"created","recordId":"probe-record-1","acceptedAt":' + Date.now()
            + ',"recordId":"probe-record-1","echoDigest":"' + receiptEcho(received) + '"}',
          'escaped-duplicate': valid.replace('"recordId":', '"\\u0072ecordId":"other","recordId":'),
          notjson: 'not json' };
        const payload = bodies[receiptMode] ?? valid;
        res.writeHead(201, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload, 'utf8') });
        res.end(payload);
      } catch { serverError = 'owned_request_mismatch'; req.socket.destroy(); }
      finally { for (const chunk of chunks) chunk.fill(0); }
    });
  });
  receiver.on('connection', track);
  const proxy = http.createServer((_req, res) => { res.writeHead(405); res.end(); }); proxy.on('connection', track);
  proxy.on('connect', (req, socket, head) => {
    connects++;
    if (req.url !== '1.1.1.1:443' || head.length || req.headers['proxy-authorization']) { serverError = 'connect_mismatch'; socket.destroy(); return; }
    // This synthetic pin is mapped exclusively to our own loopback TLS peer.
    const upstream = net.connect(receiver.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); socket.pipe(upstream); upstream.pipe(socket);
    });
    track(upstream); socket.once('close', () => upstream.destroy()); upstream.once('close', () => socket.destroy());
  });
  try {
    await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve));
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    const results = [];
    // Mutate after preparation, during the review adapter (not during filling).
    for (const selected of args.length === 3 ? [args[2]] : scenarios) {
      const before = posts, recordsBefore = store.count(); loseResponse = selected === 'submit-response-lost';
      receiptMode = selected.startsWith('submit-receipt-') ? selected.slice('submit-receipt-'.length) : 'valid';
      const result = await agent(['--authorized-offline-fixture', '--scenario', selected], { reviewTransportDependencies: {
        resolveProxy: async () => `PROXY 127.0.0.1:${proxy.address().port}`, proxyEnvironment: () => ({}),
        resolveHost: async () => [{ address: '1.1.1.1', family: 4 }],
        httpDependencies: { tlsConnect: options => tls.connect({ ...options, ca: certificate.cert }) },
        // Never inherit the bootstrap fixture's GET openResponse adapter.
        openResponse: undefined,
      } });
      // 拒绝核对该场景必须 0 出站；丢响应与四条非法回执各发出 1 次（非法回执"可能 1"）。
      const expectedPosts = ['submit-review-declined', 'submit-content-changed'].includes(selected) ? 0 : 1;
      assert.notEqual(result.code, 'browser_cleanup_pending', JSON.stringify({ selected, code: result.code }));
      assert.equal(posts - before, expectedPosts, JSON.stringify({ selected, code: result.code })); assert.equal(serverError, null);
      assert.equal(store.count() - recordsBefore, expectedPosts);
      if (expectedPosts) {
        const saved = store.get(lastRecordId);
        assert.deepEqual(saved.fields, { item: 'Whale', note: 'Hello' });
        assert.equal(saved.serverRevision, 'v1'); assert.equal(saved.bodyDigest, receiptEcho('item=Whale&note=Hello'));
      }
      results.push({ ...result, actualLoopbackPOST: posts - before, independentRecordReadback: true }); process.stdout.write(JSON.stringify(results.at(-1)) + '\n');
    }
    assert.equal(posts, args.length === 1 ? 9 : ['submit-review-declined', 'submit-content-changed'].includes(args[2]) ? 0 : 1);
    assert(connects >= (args.length === 1 ? 2 : posts ? 1 : 0));
    return { status: 'passed', scenarios: results.length, actualEdge: true, actualPythonBridge: true,
      actualPinnedLoopbackTLS: true, transactionDialogs: results.length, actualPOSTRequests: posts, businessGoalVerified: false,
      illegalReceiptsStayUnverified: true,
      independentRecordReadback: true, volatileRecords: store.count(),
      nativeDialog: 'actual adapter, substitute window/dialog', realModels: 0, publicSites: 0, desktopInputs: 0,
      certificateStoreWrites: 0, productionSubmitEnabled: false };
  } finally {
    for (const socket of sockets) socket.destroy();
    await Promise.all([receiver, proxy].map(server => new Promise(resolve => server.close(resolve))));
  }
}
if (require.main === module) {
  const keepAlive = setInterval(() => {}, 1000);
  main(process.argv.slice(2)).then(result => process.stdout.write(JSON.stringify(result) + '\n'),
    error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; }).finally(() => clearInterval(keepAlive));
}
module.exports = { main };
