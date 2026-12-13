'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { PREPARE, MANIFEST, manifestPath } = require('./computer-web-capabilities');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { createWebSiteAuthorizer } = require('./computer-web-site-scope');
const { createSiteInputScope } = require('./computer-web-site-input');
const { createSyntheticContract } = require('./computer-web-site-contract');
const { createSiteTransactionSession, CONTENT_TYPE } = require('./computer-web-site-transaction');
const { createSitePreparationScope, createSitePreparationRunner, isSitePreparationScope } = require('./computer-web-site-preparation');
const { createWebModelAuthorizer } = require('./computer-web-model-scope');
const { semanticPacket } = require('./computer-web-coordinator');
const url = 'https://example.com/';
const recipient = { configured: true, recipient: 'https://synthetic.provider.org', model: 'fixture', revision: 'c'.repeat(64) };
async function fixture({ confirm = async () => true, readGate = null } = {}) {
  let clock = 1000, reads = 0, prompts = 0;
  const network = await createWebRequestAuthorizer({ confirm: async () => true, current: () => true, now: () => clock })
    .authorize({ requestId: 'a'.repeat(48), task: 'Owned synthetic prepare', url, search: null, maxSteps: 10, maxDurationSeconds: 60, expiresAtMs: 61000 });
  const scope = await createWebSiteAuthorizer({ confirm: async () => true, current: () => true, now: () => clock })
    .authorize({ networkScope: network, resources: [{ url, type: 'document' }], automaticAssets: 'same-origin-bootstrap-v1', ordinaryInput: true });
  const inputScope = createSiteInputScope(scope, network);
  const contract = createSyntheticContract({ pageUrl: url, actionUrl: url + 'synthetic/order' });
  const preparationScope = createSitePreparationScope({ scope, networkScope: network, inputScope, contract });
  const model = await createWebModelAuthorizer({ now: () => clock, current: () => true, readRecipient: () => recipient,
    confirm: async proposal => { prompts++; assert(proposal.content.includes(PREPARE.contentCategory)); assert.equal(proposal.sitePreparation, true); return confirm(proposal); } })
    .authorize({ requestId: 'a'.repeat(48), networkScope: network, siteScope: scope, siteFields: true,
      siteInputScope: inputScope, sitePreparationScope: preparationScope, recipient });
  scope.claimRelay(); scope.freezeBootstrap();
  const binding = { pageId: 'b'.repeat(48), documentId: 'd'.repeat(48), generation: 1, url };
  const source = { binding, formIdentity: 'e'.repeat(48), formVersion: 1, action: contract.action, method: 'POST', enctype: CONTENT_TYPE,
    effect: contract.effect, fields: [{ name: 'item', label: 'Item', text: 'PRIVATE_OWN_TEXT' }] };
  const transaction = createSiteTransactionSession({ scope, networkScope: network, inputScope, now: () => clock, current: () => true,
    readTransaction: async () => { reads++; if (readGate) await readGate; return source; },
    confirm: async () => { throw Error('no transaction confirmation in H2'); }, send: async () => { throw Error('no POST in H2'); } });
  const runner = createSitePreparationRunner({ preparationScope, transaction, readBinding: async () => binding, now: () => clock });
  const packet = (proof, overrides = {}) => semanticPacket(proof, PREPARE.name, { networkScope: network, siteScope: scope,
    siteInputScope: inputScope, sitePreparationScope: preparationScope, modelScope: model, expiresAtMs: 61000,
    now: () => clock, ledger: new Map(), requestId: 'f'.repeat(48), ...overrides });
  return { network, scope, inputScope, preparationScope, model, transaction, runner, binding, packet,
    reads: () => reads, prompts: () => prompts, clock: value => { clock = value; },
    close: () => { transaction.cancel(); model?.revoke(); preparationScope.revoke(); inputScope.revoke(); scope.revoke(); network.revoke(); } };
}
test('H2 static declaration and SHA match Python; installed lookup uses the existing engine resource', () => {
  const repo = path.resolve(__dirname, '..');
  const data = JSON.parse(execFileSync(path.join(repo, 'engine', '.venv', 'Scripts', 'python.exe'), ['-B', '-c',
    'import json; from core.computer_web_capabilities import MANIFEST, PREPARE; print(json.dumps({"manifest":MANIFEST,"prepare":PREPARE}))'],
  { cwd: path.join(repo, 'engine'), windowsHide: true, encoding: 'utf8' }));
  assert.deepEqual(data.manifest, MANIFEST); assert.deepEqual(data.prepare, PREPARE);
  assert.equal(manifestPath('C:\\fixture\\resources\\app.asar\\desktop', 'C:\\fixture\\resources'),
    path.join('C:\\fixture\\resources', 'engine', 'core', 'computer_web_capabilities.json'));
});
test('H2 private preparation proof exposes only finite status, is single-use, never an approval or body', async () => {
  const h = await fixture();
  try {
    assert(h.model.allowsSitePreparation(h.preparationScope));
    const proof = await h.runner.prepare(); const packet = h.packet(proof);
    assert.equal(h.reads(), 1); assert.equal(h.prompts(), 1);
    assert.equal(packet.hostReceipt.kind, PREPARE.receiptKind);
    assert.deepEqual(packet.sitePreparation, { fieldCount: 1, formVersion: 1, networkFrozen: true, prepared: true, submitted: false, goalVerified: false });
    assert(!JSON.stringify(packet).includes('PRIVATE_OWN_TEXT')); assert(!JSON.stringify(packet).includes('bodyDigest'));
    assert.throws(() => h.packet(proof), /site_evidence_denied/);
    await assert.rejects(h.runner.prepare(), /site_transaction_not_prepared/); assert.equal(h.reads(), 1);
    assert.equal(h.transaction.diagnostics().attempted, false);
  } finally { h.close(); }
});
test('H2 cloned scope/result and unbranded evidence cannot serialize preparation', async () => {
  const h = await fixture();
  try {
    assert.equal(isSitePreparationScope({}, h.scope, h.network, h.inputScope), false);
    assert.equal(createSitePreparationScope({ scope: h.scope, networkScope: h.network, inputScope: h.inputScope, contract: {} }), null);
    const proof = await h.runner.prepare();
    assert.throws(() => h.packet(JSON.parse(JSON.stringify(proof))), /site_evidence_denied/);
    assert.throws(() => h.packet(proof, { sitePreparationScope: {} }), /site_scope_denied/);
  } finally { h.close(); }
});
for (const change of ['expired', 'revoked', 'input', 'model']) test('H2 stale or changed preparation receipt refuses upload: ' + change, async () => {
  const h = await fixture();
  try {
    const proof = await h.runner.prepare();
    if (change === 'expired') h.clock(16000);
    if (change === 'revoked') h.preparationScope.revoke();
    if (change === 'input') h.inputScope.revoke();
    if (change === 'model') h.model.revoke();
    assert.throws(() => h.packet(proof), /site_(scope|evidence)_denied/);
  } finally { h.close(); }
});
test('H2 concurrent prepare and cancellation never create a late or repeated proof', async () => {
  let release; const hold = new Promise(resolve => { release = resolve; }); const h = await fixture({ readGate: hold });
  try {
    const pending = h.runner.prepare(); await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(h.runner.prepare()); h.inputScope.revoke(); release();
    await assert.rejects(pending); assert.equal(h.reads(), 1); assert.equal(h.runner.isPrepared(), false);
  } finally { release(); h.close(); }
});
