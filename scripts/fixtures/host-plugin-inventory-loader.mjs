import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Hermetic driver: runs inside `node --permission`, loads the *installed* Cordis,
// its Loader and the native host-plugin inventory reader, mounts synthetic plugins
// and prints the inventory the reader reports. No network, no writes, no repos.
const [installed, profileId, ...extra] = process.argv.slice(2);
const cwd = process.cwd();
assert(path.isAbsolute(installed) && /@deepseek-ai[\\/]dsh$/.test(installed), 'installed_dsh_path_invalid');
assert(!extra.length && ['profile-a', 'profile-b'].includes(profileId));
assert.equal(path.basename(cwd), profileId);
assert.equal(process.env.DSH_HOME, cwd);
assert(process.permission?.has('fs.read', cwd) && !process.permission.has('fs.write', cwd) &&
  !process.permission.has('child') && !process.permission.has('worker') && !process.permission.has('addon'));

let blockedAttempts = 0;
function blocked() {
  blockedAttempts++;
  throw Error('synthetic_inventory_transport_denied');
}
for (const api of [net, tls, http, https, http2, dgram]) {
  for (const key of ['connect', 'createConnection', 'request', 'get', 'createSocket', 'createServer', 'createSecureServer']) {
    if (typeof api[key] === 'function') api[key] = blocked;
  }
}
net.Server.prototype.listen = blocked;
net.Socket.prototype.connect = blocked;
for (const key of ['send', 'connect', 'bind']) dgram.Socket.prototype[key] = blocked;
for (const api of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
  for (const key of Object.getOwnPropertyNames(api)) {
    if (/^(lookup|resolve|reverse)/.test(key) && typeof api[key] === 'function') api[key] = blocked;
  }
}
globalThis.fetch = blocked;
globalThis.WebSocket = blocked;
syncBuiltinESMExports();

const modules = path.join(installed, 'node_modules', '@deepseek-ai');
const native = name => import(pathToFileURL(path.join(modules, name, 'lib/index.js')).href);
const [{ Context }, { Loader }, { readPluginInventory }] = await Promise.all([
  native('cordis'), native('cordis-plugin-loader'), native('dsh-host-plugin-inventory'),
]);
const ctx = new Context();
ctx.baseUrl = pathToFileURL(cwd + path.sep).href;
const diagnostics = { warning: 0, error: 0 };
ctx.logger.exporter({
  levels: { default: 2 },
  export({ type }) {
    if (type === 'warn') diagnostics.warning++;
    if (type === 'error') diagnostics.error++;
  },
});
const activations = { active: 0, failed: 0, disabled: 0, pending: 0 };
try {
  await ctx.plugin(Loader);
  const loader = ctx.loader;
  loader.builtins['inventory-active'] = function activeFixture() { activations.active++; };
  loader.builtins['inventory-disabled'] = function disabledFixture() { activations.disabled++; };
  loader.builtins['inventory-pending'] = function pendingFixture() { activations.pending++; };
  loader.builtins['inventory-failed'] = function failedFixture() {
    activations.failed++;
    throw Error('SYNTHETIC_PLUGIN_THROW_DETAILS');
  };
  const entries = profileId === 'profile-a' ? [
    { id: 'a-active', name: 'cordis:inventory-active' },
    { id: 'a-disabled', name: 'cordis:inventory-disabled', disabled: true },
    { id: 'a-failed', name: 'cordis:inventory-failed' },
    { id: 'a-pending', name: 'cordis:inventory-pending', inject: ['inventoryFixtureAbsent'] },
    { id: 'a-missing', name: './missing-inventory-fixture.mjs' },
  ] : [{ id: 'b-active', name: 'cordis:inventory-active' }];
  for (const entry of entries) await loader.create(entry);
  await loader.await();

  const snapshot = await readPluginInventory(ctx);
  const phases = new Set(['pending', 'loading', 'active', 'failed', 'unloading', null]);
  assert.equal(snapshot.agentPresets, undefined);
  assert.equal(snapshot.managementAvailable, undefined);
  assert.equal(snapshot.entries.length, entries.length);
  const rows = snapshot.entries.map(entry => {
    assert(entries.some(input => input.id === entry.entryId && input.name === entry.moduleName));
    assert(typeof entry.enabled === 'boolean' && phases.has(entry.fiberPhase));
    return { id: entry.entryId, enabled: entry.enabled, phase: entry.fiberPhase };
  });
  process.stdout.write(JSON.stringify({ profileId, rows, activations, diagnostics, blockedAttempts }) + '\n');
} finally {
  await ctx.fiber.dispose();
}
