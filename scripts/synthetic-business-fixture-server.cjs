'use strict';
// G3：自有合成业务夹具服务（**仅隔离测试模式使用**，见 docs/G3第一步实施设计_自有业务测试入口_2026-10-16.md）。
//
// 边界（不可放松）：
// - 只监听 127.0.0.1（随机端口，打印到 stdout 供主进程读取）；
// - 只接受固定路径与固定字段（item/note），超长即断；
// - 只返回**有限 v2 业务回执**（自己的记录号 / 自己的接受时间 / 实际收到正文的摘要）；
// - **不落盘**、不读用户资料、不访问公网；证书只交给本进程 TLS 工厂，0 系统证书库写入；
// - 父进程关闭 stdin 或收到信号即退出（无残留进程）。
const assert = require('node:assert/strict');
const path = require('node:path'), { spawnSync } = require('node:child_process');
const https = require('node:https'), http = require('node:http'), net = require('node:net');
const { receiptEcho } = require('../desktop/computer-web-site-contract');
const { createRecordStore, receiptForRecord } = require('./synthetic-business-record-store.cjs');

const PATH_NAME = '/synthetic/order';
const HOST_NAME = 'example.com';
const BODY_MAX = 16384;
// 合成页面：唯一目的页面，含一个指向固定端点的普通表单（字段名与 ALLOWED_FIELDS 一致）。
// 无脚本、无外链、无真实数据；只用于"观察 → 填写 → 一次核对 → 一次提交"的验收。
const PAGE_HTML = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
  + '<title>Owned synthetic order fixture</title></head><body>'
  + '<h1>Synthetic order</h1>'
  + '<form method="post" action="/synthetic/order">'
  + '<fieldset><legend>Contact</legend>'
  + '<label>Item<input type="text" name="item" value=""></label>'
  + '<label>Notes<textarea name="note"></textarea></label>'
  + '</fieldset><button type="submit">Create record</button></form>'
  + '</body></html>';

function generateCertificate() {
  const generated = spawnSync(process.env.BROWSER_PROBE_PWSH || 'pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File',
    path.join(__dirname, 'computer-browser-tls-fixture.ps1'), '-CommonName', HOST_NAME],
  { windowsHide: true, shell: false, encoding: 'utf8', timeout: 10000, maxBuffer: 32768 });
  assert.equal(generated.status, 0, 'owned ephemeral certificate generation failed');
  return JSON.parse(generated.stdout.trim());
}

function handle(store) {
  return (req, res) => {
    const chunks = []; let size = 0;
    req.on('data', chunk => { size += chunk.length; if (size > BODY_MAX) req.destroy(); else chunks.push(chunk); });
    req.on('end', () => {
      try {
        if (req.headers.host !== HOST_NAME) { res.writeHead(403); res.end(); return; }
        // 先给页面：动态页面任务的 bootstrap 需要 GET / 返回受限 HTML。
        if (req.method === 'GET' && req.url === '/') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(PAGE_HTML, 'utf8') });
          res.end(PAGE_HTML); return;
        }
        // 浏览器会自动请求 favicon；给一个空 204，避免触发中继的"未知同源请求"失败路径。
        if (req.method === 'GET' && req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
        if (req.method !== 'POST' || req.url !== PATH_NAME || req.headers.host !== HOST_NAME) { res.writeHead(403); res.end(); return; }
        const bytes = Buffer.concat(chunks);
        let record;
        try { record = store.create(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
        catch { res.writeHead(400); res.end(); return; }
        finally { bytes.fill(0); }
        // 服务只报自己确知的：**自己的**记录号与接受时间、以及**实际收到正文**的摘要。
        const payload = JSON.stringify(receiptForRecord(record));
        res.writeHead(201, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload, 'utf8') });
        res.end(payload);
      } catch { try { res.writeHead(500); res.end(); } catch { /* already closed */ } }
      finally { for (const chunk of chunks) chunk.fill(0); }
    });
  };
}

function start(certificate) {
  const sockets = new Set(), store = createRecordStore();
  const server = https.createServer({ cert: certificate.cert, key: certificate.key }, handle(store));
  const track = socket => { sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => sockets.delete(socket)); };
  const proxy = http.createServer((_req, res) => { res.writeHead(405); res.end(); });
  server.on('connection', track); proxy.on('connection', track);
  proxy.on('connect', (req, socket, head) => {
    // No arbitrary forwarding, DNS, credentials or target selected by a model.
    if (req.url !== '1.1.1.1:443' || head.length || req.headers['proxy-authorization'] || !server.listening) {
      socket.destroy(); return;
    }
    const upstream = net.connect(server.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); socket.pipe(upstream); upstream.pipe(socket);
    });
    track(upstream); socket.once('close', () => upstream.destroy()); upstream.once('close', () => socket.destroy());
  });
  const stop = () => { for (const socket of sockets) socket.destroy();
    for (const listener of [proxy, server]) { try { listener.close(); } catch { /* already stopped */ } } };
  return { server, proxy, stop, store };
}

// In-process integration uses the SAME page/handler/store as the launcher, not a
// second mock business implementation. The key never leaves the TLS factory.
async function startOwnedFixture({ authorizedOffline = false } = {}) {
  assert.equal(authorizedOffline, true, 'explicit owned fixture opt-in required');
  const certificate = generateCertificate(), fixture = start(certificate);
  try {
    await new Promise((resolve, reject) => { fixture.server.once('error', reject); fixture.server.listen(0, '127.0.0.1', resolve); });
    await new Promise((resolve, reject) => { fixture.proxy.once('error', reject); fixture.proxy.listen(0, '127.0.0.1', resolve); });
    return { ...fixture, manifest: Object.freeze({ fixturePort: fixture.server.address().port,
      fixtureProxyPort: fixture.proxy.address().port,
      fixturePath: PATH_NAME, fixtureHost: HOST_NAME, fixtureCertificate: certificate.cert }) };
  } catch (error) { fixture.stop(); throw error; }
}

// 独立自检：同进程起服务并通过带 ca 的真实 TLS 客户端发一次精确 POST，验证 v2 回执形状。
async function selfCheck() {
  const certificate = generateCertificate();
  const { server, stop, store } = start(certificate);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port, body = 'item=Whale&note=Hello';
  try {
    const payload = await new Promise((resolve, reject) => {
      const request = https.request({ host: '127.0.0.1', servername: HOST_NAME, port, path: PATH_NAME, method: 'POST', ca: certificate.cert,
        headers: { Host: HOST_NAME, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, response => {
        const parts = []; response.on('data', part => parts.push(part));
        response.on('end', () => resolve({ statusCode: response.statusCode, text: Buffer.concat(parts).toString('utf8') }));
      });
      request.on('error', reject); request.end(body);
    });
    assert.equal(payload.statusCode, 201);
    const receipt = JSON.parse(payload.text);
    assert.equal(receipt.version, 2); assert.equal(receipt.status, 'created');
    assert.equal(receipt.echoDigest, receiptEcho(body));
    assert(/^record-\d+$/.test(receipt.recordId));
    assert.deepEqual(store.get(receipt.recordId).fields, { item: 'Whale', note: 'Hello' });
    assert.equal(store.get(receipt.recordId).serverRevision, receipt.serverRevision);
    assert(!('transactionId' in receipt) && !('revision' in receipt), '回执不得包含主机私有事务 ID');
    // 错误路径：路径不符 / 字段缺失都必须被拒；页面路由必须可用（动态页面任务的第一步）。
    const page = await new Promise((resolve, reject) => {
      const request = https.request({ host: '127.0.0.1', servername: HOST_NAME, port, path: '/', method: 'GET', ca: certificate.cert,
        headers: { Host: HOST_NAME } }, response => {
        const parts = []; response.on('data', part => parts.push(part));
        response.on('end', () => resolve({ statusCode: response.statusCode, text: Buffer.concat(parts).toString('utf8') }));
      });
      request.on('error', reject); request.end();
    });
    assert.equal(page.statusCode, 200);
    assert(page.text.includes('name="item"') && page.text.includes('name="note"') && page.text.includes('action="/synthetic/order"'));
    const denied = await new Promise((resolve, reject) => {
      const request = https.request({ host: '127.0.0.1', servername: HOST_NAME, port, path: '/other', method: 'POST', ca: certificate.cert,
        headers: { Host: HOST_NAME, 'Content-Length': 0 } }, response => { response.resume(); resolve(response.statusCode); });
      request.on('error', reject); request.end();
    });
    assert.equal(denied, 403);
    for (const body of ['note=MissingItem', 'item=A&item=B', 'item=A&token=x', 'item=%FF']) {
      const status = await new Promise((resolve, reject) => {
        const request = https.request({ host: '127.0.0.1', servername: HOST_NAME, port, path: PATH_NAME, method: 'POST', ca: certificate.cert,
          headers: { Host: HOST_NAME, 'Content-Length': Buffer.byteLength(body) } }, response => { response.resume(); resolve(response.statusCode); });
        request.on('error', reject); request.end(body);
      });
      assert.equal(status, 400); assert.equal(store.count(), 1);
    }
    assert.equal(store.count(), 1);
    return { ok: true, selfCheck: 'passed', fixturePort: port, recordReadbackVerified: true,
      receipt: { version: 2, status: 'created', hasEcho: true } };
  } finally { stop(); }
}

async function main(args) {
  assert.deepEqual(args, ['--authorized-offline-fixture']);
  const { server, proxy, stop, manifest } = await startOwnedFixture({ authorizedOffline: true });
  const failed = () => { stop(); process.stderr.write('fixture listen failed\n'); process.exit(1); };
  server.on('error', failed); proxy.on('error', failed);
  // Public certificate only; both random loopback listeners share stdin lifetime.
  process.stdout.write(JSON.stringify(manifest) + '\n');
  // 父进程关闭 stdin（或发信号）即退出，避免残留监听进程。
  const exit = () => { stop(); process.exit(0); };
  process.stdin.on('end', exit); process.stdin.resume();
  process.on('SIGTERM', exit);
  process.on('SIGINT', exit);
}

if (require.main === module) {
  if (process.argv[2] === '--self-check') selfCheck().then(result => process.stdout.write(JSON.stringify(result) + '\n'),
    () => { process.stderr.write('fixture self-check failed\n'); process.exitCode = 1; });
  else {
    main(process.argv.slice(2)).catch(() => { process.stderr.write('fixture startup failed\n'); process.exitCode = 1; });
  }
}
module.exports = { main, selfCheck, startOwnedFixture, PATH_NAME, HOST_NAME };
