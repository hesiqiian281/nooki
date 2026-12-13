'use strict';
// Opt-in, owned offline fixture only. No website, model, user window/profile or
// system input. A failure remains a failure even if close later settles.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
const { createWebRequestAuthorizer } = require('../desktop/computer-web-request-scope');
const { createWebSiteAuthorizer, siteContextOptions } = require('../desktop/computer-web-site-scope');
const { ARGS } = require('../desktop/computer-web-runtime-loader');
const { createReviewedRuntimeDriver } = require('../desktop/computer-web-runtime-loader');
const { attachWebSiteRelay } = require('../desktop/computer-web-site-relay');
async function main(args) {
  assert([3, 5].includes(args.length) && args[0] === '--authorized-offline-fixture' && args[1] === '--case'
    && ['plain', 'http-route', 'websocket-route', 'relay'].includes(args[2])
    && (args.length === 3 || args[3] === '--variant' && ['disable-gpu', 'private-env', 'chromium'].includes(args[4])));
  const variant = args[4] || 'baseline';
  const mode = args[2], started = performance.now(), expiresAtMs = Date.now() + 60000;
  let active = true, stage = 'authorize', browser, context, relay, pending = 0, pageCreated = false;
  const privateRoot = variant === 'private-env' ? fs.mkdtempSync(path.join(os.tmpdir(), 'whale-browser-env-fixture-')) : null;
  if (privateRoot) for (const name of ['Local', 'Roaming', 'ProgramData']) fs.mkdirSync(path.join(privateRoot, name));
  const event = (phase, extra = {}) => process.stdout.write(JSON.stringify({ fixture: mode, variant, phase,
    elapsedMs: Math.round(performance.now() - started), ...extra }) + '\n');
  const driver = createWebRuntimeBinding({ baseline: fixedPersonalBaseline(variant === 'chromium' ? 'chromium' : 'edge'), mode: 'personal-test',
    browserVisibility: 'background', current: () => active,
    driverFactory: config => createReviewedRuntimeDriver({ ...config, load: filename => {
      const sdk = require(filename);
      return { chromium: { launch: async options => {
        const native = await sdk.chromium.launch({ ...options,
          ...(privateRoot ? { env: { ...options.env, USERPROFILE: privateRoot, LOCALAPPDATA: path.join(privateRoot, 'Local'),
            APPDATA: path.join(privateRoot, 'Roaming'), ProgramData: path.join(privateRoot, 'ProgramData'),
            ComSpec: path.join(options.env.SystemRoot, 'System32', 'cmd.exe'), SystemDrive: path.parse(options.env.SystemRoot).root.replace(/\\$/, '') } } : {}),
          ...(variant === 'disable-gpu' ? { args: [...options.args, '--disable-gpu'] } : {}) });
        // Probe-only access to this reviewed in-process SDK's owned child.
        // Never read/attach another browser or expose these handles to a model.
        const server = native._connection.toImpl(native), child = server.options.browserProcess.process;
        event('owned-browser', { version: native.version(), pid: child.pid });
        child.once('exit', (code, signal) => {
          const lines = server.options.browserLogsCollector.recentLogs().filter(line => line.includes('[err]'));
          const errorKinds = ['gpu', 'sandbox', 'crash', 'access denied', 'crashpad', 'd3d', 'angle', 'dxgi']
            .filter(kind => lines.some(line => line.toLowerCase().includes(kind)));
          const stderr = lines.slice(-4).map(line => line.replace(/[A-Z]:\\[^\s\]]+/gi, '<owned-path>').slice(0, 300));
          event('owned-browser-exit', { code, signal, errorKinds, stderr });
        });
        return native;
      } } };
    } }) });
  const network = await createWebRequestAuthorizer({ current: () => active, browserVisibility: 'background', confirm: async () => true })
    .authorize({ requestId: 'f'.repeat(48), task: 'Owned offline page lifecycle fixture', url: 'https://example.com/',
      search: null, maxSteps: 4, maxDurationSeconds: 60, expiresAtMs });
  const scope = await createWebSiteAuthorizer({ current: () => active, confirm: async () => true })
    .authorize({ networkScope: network, resources: [{ url: 'https://example.com/', type: 'document' }], automaticAssets: 'same-origin-bootstrap-v1' });
  const operations = new Set();
  async function step(name, operation, timeoutMs = 10000) {
    stage = name; event('begin', { stage }); let timer;
    pending++;
    const actual = Promise.resolve().then(operation).finally(() => { pending--; operations.delete(actual); event('settled', { stage: name }); });
    operations.add(actual);
    try { return await Promise.race([actual, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('fixture_timeout')), timeoutMs); })]); }
    finally { clearTimeout(timer); }
  }
  let failed = null;
  try {
    // The host launch includes a complete artifact rehash before the bounded
    // SDK launch; measure that separately from newPage rather than cutting off
    // inspection at the SDK's timeout. The original fixture deadline is fixed.
    browser = await step('launch', () => driver.launch({ headless: true, chromiumSandbox: true, timeout: 10000, args: [...ARGS] }, scope), 25000);
    browser.on('disconnected', () => event('browser-disconnected'));
    context = await step('context', () => browser.newContext(siteContextOptions()));
    context.on('close', () => event('context-closed'));
    context.on('page', page => { event('page-event'); page.on('crash', () => event('page-crash')); page.on('close', () => event('page-closed')); });
    if (mode === 'relay') relay = await step('relay', () => attachWebSiteRelay({ context, scope,
      transport: { close() {}, fetch: async () => { throw Error('no_network_allowed'); } } }));
    else if (mode === 'http-route') await step('http-route', () => context.route('**/*', route => route.abort('blockedbyclient')));
    else if (mode === 'websocket-route') await step('websocket-route', () => context.routeWebSocket('**/*', socket => socket.close()));
    const page = await step('new-page', async () => { const value = await context.newPage(); pageCreated = true; return value; });
    if (relay) assert(relay.bindPage(page));
    await step('content', () => page.setContent('<!doctype html><title>Owned lifecycle fixture</title><h1>Offline</h1>', { timeout: 5000 }));
    assert.equal(await page.title(), 'Owned lifecycle fixture');
  } catch (error) {
    failed = { stage, reason: error.message === 'fixture_timeout' ? 'fixture_timeout' : error.name === 'TimeoutError' ? 'sdk_timeout' : 'fixture_failed' };
    event('failed', failed);
  } finally {
    browser?.beginCleanup(); active = false; scope?.revoke(); relay?.dispose();
    try { if (context) await step('context-close', () => context.close(), 10000); }
    catch { failed ||= { stage: 'context-close', reason: 'fixture_cleanup_timeout' }; }
    try { if (browser) await step('browser-close', () => browser.close(), 15000); }
    catch { failed ||= { stage: 'browser-close', reason: 'fixture_cleanup_timeout' }; }
    await driver.dispose();
    // A late inspection/launch must settle before final accounting. A stuck
    // newPage promise after verified browser exit is a *failed SDK call*, not
    // a live browser: retain its pending count instead of hanging this probe.
    if (!browser) await Promise.allSettled([...operations]);
    const disposed = await driver.dispose();
    if (!disposed.ok || pending) failed ||= { stage: 'dispose', reason: 'fixture_cleanup_uncertain' };
    event('final', { status: failed ? 'failed' : 'passed', failure: failed, pageCreated, pending,
      cleanupVerified: disposed.ok, realSiteRequests: 0, realModelCalls: 0, desktopInputs: 0 });
  }
  assert.equal(failed, null, JSON.stringify(failed));
}
if (require.main === module) {
  const keepAlive = setInterval(() => {}, 1000);
  main(process.argv.slice(2)).catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; })
    .finally(() => clearInterval(keepAlive));
}
module.exports = { main };
