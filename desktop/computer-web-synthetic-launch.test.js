'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const source = fs.readFileSync(require.resolve('./main'), 'utf8');
function capture(patch = {}) {
  let deps; const tlsCalls = [];
  const manifest = { fixtureHost: 'example.com', fixturePath: '/synthetic/order', fixturePort: 12345, fixtureProxyPort: 12346,
    fixtureCertificate: '-----BEGIN CERTIFICATE-----\nowned-public-fixture\n-----END CERTIFICATE-----' };
  const c = {
    process: { argv: ['electron', '.', '--synthetic-business-fixture', 'owned-manifest'] }, app: { isPackaged: false },
    ISOLATED_TEST_PROFILE: true, ISOLATED_TEST_VARIANT: 'personal-web-synthetic',
    PERSONAL_WEB_RUNTIME_CONFIG: { mode: 'personal-test' }, computerSemanticRuntime: {}, computerSemanticCurrent: () => true,
    createWebTaskHost: value => { deps = value; return {}; }, createWebCoordinator: () => ({}),
    createSiteTransactionConfirmer: require('./computer-web-site-confirmation').createSiteTransactionConfirmer,
    session: { defaultSession: { resolveProxy: async () => 'SYSTEM_PROXY' } }, log() {}, publishComputerAssistStatus() {},
    require: name => name === 'node:fs' ? { readFileSync: () => '\uFEFF' + JSON.stringify(manifest) }
      : name === 'node:tls' ? { connect: options => { tlsCalls.push(options); return options; } } : require(name),
    ...patch,
  };
  vm.runInNewContext(sliceBetween(source, 'const syntheticFixtureIndex =', 'const computerV2Entry ='), c);
  return { deps, tlsCalls, manifest };
}
test('actual main keeps BOTH fixture transports on the same owned CONNECT peer and ephemeral CA', async () => {
  const { deps, tlsCalls, manifest } = capture();
  assert(deps.syntheticContract);
  for (const config of [deps.transportDependencies, deps.transactionTransportDependencies]) {
    assert.equal(await config.resolveProxy('https://example.com/'), 'PROXY 127.0.0.1:' + manifest.fixtureProxyPort);
    assert.equal((await config.resolveHost())[0].address, '1.1.1.1');
    assert.equal(Object.keys(config.proxyEnvironment()).length, 0);
    config.httpDependencies.tlsConnect({ socket: 'owned-CONNECT-socket', servername: 'example.com', rejectUnauthorized: true });
  }
  assert.equal(tlsCalls.length, 2);
  for (const options of tlsCalls) {
    assert.equal(options.host, undefined); assert.equal(options.port, undefined); assert.equal(options.socket, 'owned-CONNECT-socket');
    assert.equal(options.servername, 'example.com'); assert.equal(options.ca, manifest.fixtureCertificate);
    assert.equal(options.rejectUnauthorized, true);
  }
});
for (const [name, patch] of [
  ['packaged', { app: { isPackaged: true } }], ['not isolated', { ISOLATED_TEST_PROFILE: false }],
  ['normal source', { ISOLATED_TEST_VARIANT: 'personal-web' }], ['production', { PERSONAL_WEB_RUNTIME_CONFIG: { mode: 'production' } }],
  ['no flag', { process: { argv: ['electron', '.'] } }],
  ['invalid manifest', { require: name => name === 'node:fs' ? { readFileSync: () => '{"fixturePort":443}' } : require(name) }],
]) test('actual main does not arm synthetic business: ' + name, async () => {
  const { deps } = capture(patch);
  assert.equal(deps.syntheticContract, undefined); assert.equal(deps.transactionTransportDependencies, undefined);
  assert.equal(deps.transportDependencies.httpDependencies, undefined);
  assert.equal(await deps.transportDependencies.resolveProxy('https://example.com/'), 'SYSTEM_PROXY');
});
for (const value of [undefined, 0, 65536, '12346']) test('missing/invalid owned proxy port cannot arm a legacy direct fixture: ' + value, () => {
  const { deps } = capture({ require: name => name === 'node:fs' ? { readFileSync: () => JSON.stringify({ fixtureHost: 'example.com',
    fixturePath: '/synthetic/order', fixturePort: 12345, fixtureProxyPort: value, fixtureCertificate: 'BEGIN CERTIFICATE' }) } : require(name) });
  assert.equal(deps.syntheticContract, undefined); assert.equal(deps.transactionTransportDependencies, undefined);
});
