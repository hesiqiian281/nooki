'use strict';
// Explicit owned child/loopback fixture only; no workbench, model or public URL.
const assert = require('node:assert/strict'), { spawn } = require('node:child_process'), path = require('node:path'),
  https = require('node:https'), http = require('node:http'), net = require('node:net');
async function main(args) {
  assert.deepEqual(args, ['--authorized-offline-fixture']);
  const child = spawn(process.execPath, [path.join(__dirname, 'synthetic-business-fixture-server.cjs'), '--authorized-offline-fixture'],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', stderr = '', timer;
  const exited = new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  child.stdout.on('data', chunk => { output += chunk.toString('utf8'); if (output.length > 16384) child.kill(); });
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(-1024); });
  try {
    const manifest = await Promise.race([
      new Promise((resolve, reject) => {
        const read = () => {
          if (!output.includes('\n')) return;
          try { resolve(JSON.parse(output.split('\n')[0])); } catch { reject(Error('fixture_manifest_invalid')); }
        };
        child.stdout.on('data', read); read();
        exited.then(() => reject(Error('fixture_exited_before_manifest')), reject);
      }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('fixture_startup_timeout')), 20000); }),
    ]);
    clearTimeout(timer);
    assert.deepEqual(Object.keys(manifest).sort(), ['fixtureCertificate', 'fixtureHost', 'fixturePath', 'fixturePort', 'fixtureProxyPort']);
    assert.equal(manifest.fixtureHost, 'example.com'); assert.equal(manifest.fixturePath, '/synthetic/order');
    assert(Number.isSafeInteger(manifest.fixturePort) && manifest.fixturePort > 0);
    assert(Number.isSafeInteger(manifest.fixtureProxyPort) && manifest.fixtureProxyPort > 0);
    assert.notEqual(manifest.fixturePort, manifest.fixtureProxyPort);
    const status = await new Promise((resolve, reject) => {
      const request = https.get({ host: '127.0.0.1', servername: 'example.com', port: manifest.fixturePort,
        path: '/', ca: manifest.fixtureCertificate, headers: { Host: 'example.com' }, timeout: 5000 }, res => {
        res.resume(); res.once('end', () => resolve(res.statusCode));
      });
      request.on('timeout', () => request.destroy(Error('fixture_http_timeout'))); request.on('error', reject);
    });
    assert.equal(status, 200);
    // This listener is not a generic web proxy or arbitrary forwarder.
    const ordinary = await new Promise((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port: manifest.fixtureProxyPort, path: '/', timeout: 5000 }, res => {
        res.resume(); res.once('end', () => resolve(res.statusCode));
      }); request.on('timeout', () => request.destroy(Error('owned_proxy_timeout'))); request.on('error', reject);
    });
    assert.equal(ordinary, 405);
    const denied = await new Promise((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port: manifest.fixtureProxyPort, method: 'CONNECT', path: '8.8.8.8:443', timeout: 5000 });
      request.on('connect', (_res, socket) => { socket.destroy(); reject(Error('arbitrary_connect_was_accepted')); });
      request.on('timeout', () => request.destroy(Error('owned_proxy_timeout')));
      request.on('error', error => error.code === 'ECONNRESET' ? resolve(true) : reject(error)); request.end();
    });
    assert.equal(denied, true);
    child.stdin.end();
    const code = await Promise.race([exited, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('fixture_shutdown_timeout')), 5000);
    })]);
    assert.equal(code, 0); assert.equal(stderr, '');
    assert.equal(output.trim().split('\n').length, 1, 'only the manifest is printed; never serialize a server/key');
    assert(!output.includes('PRIVATE KEY'));
    for (const port of [manifest.fixturePort, manifest.fixtureProxyPort]) {
      await new Promise((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1'); socket.setTimeout(2000);
        socket.on('connect', () => { socket.destroy(); reject(Error('owned_listener_leaked_after_stdin_end')); });
        socket.on('timeout', () => { socket.destroy(); reject(Error('owned_listener_check_timeout')); });
        socket.on('error', error => { socket.destroy(); error.code === 'ECONNREFUSED' ? resolve() : reject(error); });
      });
    }
    return { status: 'passed', manifestLines: 1, actualLoopbackTLS: true, stdinEndStopsChild: true,
      bothListenersClosed: true, arbitraryForwardDenied: true, privateKeyExported: false, fixedPortRequired: false, realModels: 0, publicSites: 0 };
  } finally {
    clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }
}
if (require.main === module) main(process.argv.slice(2)).then(value => process.stdout.write(JSON.stringify(value) + '\n'),
  error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
module.exports = { main };
