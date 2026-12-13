'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { mainHostFixture } = require('../scripts/browser-main-owned-fixture.cjs');
const backend = { origin: 'http://127.0.0.1:12345', token: 'owned-token', epoch: '1' };
const manifest = { fixturePort: 12345, fixtureProxyPort: 12346, fixtureHost: 'example.com', fixturePath: '/synthetic/order',
  fixtureCertificate: '-----BEGIN CERTIFICATE-----\nowned-public-fixture\n-----END CERTIFICATE-----' };

test('actual main site input model disclosure includes preparation; ordinary observation does not', async () => {
  const dialogs = [];
  const h = mainHostFixture({ driver: {}, backend, manifest, show: async options => { dialogs.push(options); return { response: 0 }; } });
  try {
    const scope = { signal: new AbortController().signal };
    const proposal = { operation: 'web-semantic-model-upload', task: 'Owned task', origin: 'https://example.com', url: 'https://example.com/',
      recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64), expiresAtMs: Date.now() + 60000,
      maxRequests: 10, siteObservation: true, siteFields: true, siteInput: true, sitePreparation: true };
    assert.equal(await h.deps.confirmModel(proposal, scope), true);
    assert.match(dialogs[0].detail, /本任务输入文字|本次普通输入文字/);
    assert.match(dialogs[0].detail, /另外回传有限事务准备状态/);
    assert.match(dialogs[0].detail, /不回传预览正文、提交地址、正文摘要或批准令牌/);
    assert.equal(h.nativeDepth(), 0);
    await h.deps.confirmModel({ ...proposal, siteInput: false, sitePreparation: false }, scope);
    assert(!dialogs[1].detail.includes('另外回传有限事务准备状态'));
    assert(h.deps.syntheticContract);
    assert.equal(h.deps.transportDependencies.openResponse, undefined);
    assert.equal(h.deps.transactionTransportDependencies.openResponse, undefined);
  } finally { await h.host.dispose(); h.renderer.ui.dispose(); }
});
test('actual main combined search consent remains explicit and does not arm business contract', async () => {
  let calls = 0;
  const h = mainHostFixture({ driver: {}, backend, show: async () => { calls++; return { response: 1 }; } });
  try {
    assert.equal(h.deps.combineReadConsent, true); assert.equal(h.deps.syntheticContract, undefined);
    const scope = { signal: new AbortController().signal };
    const proposal = { operation: 'web-semantic-model-upload', searchResults: true, localRead: true,
      searchLimits: { query: 'Owned query', url: 'https://www.bing.com/search?q=Owned+query' }, expiresAtMs: Date.now() + 60000 };
    assert.equal(await h.deps.confirmModel(proposal, scope), false);
    assert.match(h.dialogs[0].detail, /本次确认同时批准/); assert.match(h.dialogs[0].detail, /源站未打开/);
    assert.equal(calls, 1); assert.equal(h.nativeDepth(), 0);
  } finally { await h.host.dispose(); h.renderer.ui.dispose(); }
});
test('owned business helper cannot substitute main real transport with a response mock', () => {
  assert.throws(() => mainHostFixture({ driver: {}, backend, manifest, show() {}, readTransport: {} }), /business transport/);
});
