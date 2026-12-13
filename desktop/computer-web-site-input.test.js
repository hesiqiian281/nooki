'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { createWebSiteAuthorizer } = require('./computer-web-site-scope');
const { createSiteInputScope, isSiteInputScope, createSiteInputSession, takeSiteInputEvidence } = require('./computer-web-site-input');
const { createWebModelAuthorizer } = require('./computer-web-model-scope');
const { semanticPacket } = require('./computer-web-coordinator');
const url = 'https://example.com/';
const descriptor = patch => ({ tag: 'input', type: 'text', label: 'Contact / Name', identity: '["owned-field"]',
  sensitive: false, visible: true, enabled: true, editable: true, ...patch });
async function fixture(options = {}) {
  let clock = 1000, sensitive = false, replaced = false, failure = null, fills = 0, leases = 0, disposed = 0;
  const row = { descriptor: descriptor(options.descriptor), text: 'OLD_VALUE_NEVER_READ' }, rows = [row];
  const proposals = [];
  const network = await createWebRequestAuthorizer({ confirm: async () => true, current: () => true, now: () => clock })
    .authorize({ requestId: 'a'.repeat(48), task: '填写动态页面普通字段', url, search: null, maxSteps: 10, maxDurationSeconds: 60, expiresAtMs: 61000 });
  const scope = await createWebSiteAuthorizer({ confirm: async value => { proposals.push(value); return options.approved !== false; }, current: () => true, now: () => clock })
    .authorize({ networkScope: network, resources: [{ url, type: 'document' }], automaticAssets: 'same-origin-bootstrap-v1', ...(options.input === false ? {} : { ordinaryInput: true }) });
  const grant = scope && createSiteInputScope(scope, network);
  if (scope) { scope.claimRelay(); if (options.freeze !== false) scope.freezeBootstrap(); }
  const binding = { pageId: 'b'.repeat(48), documentId: 'c'.repeat(48), generation: 1, url };
  const handle = current => ({ evaluate: async (fn, value) => {
    if (fn.name === 'describeDraftField') return structuredClone(current.descriptor);
    assert.equal(fn.name, 'draftValueMatches'); return current.text === value;
  }, fill: async text => { fills++; current.text = text; await options.duringFill?.({ row, scope, fail: () => { failure = 'site_input_outbound_denied'; scope.revoke(); } }); },
  dispose: async () => { disposed++; } });
  const original = handle(row);
  const page = { evaluate: async fn => { assert.equal(fn.name, 'hasSensitiveDraftDocument'); return sensitive; },
    locator: selector => { assert.equal(selector, 'input,textarea'); return { count: async () => rows.length,
      nth: index => ({ elementHandle: async () => handle(rows[index]) }) }; } };
  const relay = { diagnostics: () => ({ failure }), beginInput: candidate => {
    if (failure || !isSiteInputScope(candidate, scope, network)) return null; leases++; return {};
  }, endInput: () => { leases--; } };
  const session = grant && createSiteInputSession({ page, scope, networkScope: network, inputScope: grant,
    relay, readBinding: async () => replaced ? null : binding, now: () => clock });
  const capture = () => session.capture({ snapshotRef: 'd'.repeat(48), expiresAtMs: 16000, binding,
    rows: [{ ref: 1, handle: original, descriptor: structuredClone(row.descriptor) }] });
  return { scope, network, grant, session, binding, proposals, row, rows, fills: () => fills, leases: () => leases, disposed: () => disposed,
    capture, now: () => clock, setClock: value => { clock = value; }, sensitive: () => { sensitive = true; },
    replaceDocument: () => { replaced = true; }, close: async () => { await session?.dispose(); scope?.revoke(); network.revoke(); } };
}
const args = patch => ({ snapshotRef: 'd'.repeat(48), ref: 1, text: 'Owned text 🐳', ...patch });
test('input authority is independently branded and never manufactured from an observation/draft/network scope', async () => {
  for (const options of [{ input: false }, { approved: false }, {}]) {
    const h = await fixture(options);
    try {
      if (options.input === false || options.approved === false) assert.equal(h.grant, null);
      else { assert(isSiteInputScope(h.grant, h.scope, h.network)); assert.equal(createSiteInputScope(h.scope, h.network), null);
        assert.equal(h.proposals[0].input, true); assert.equal(h.proposals[0].networkWrites, false); }
      assert.equal(createSiteInputScope({}, h.network), null);
      assert.equal(isSiteInputScope(JSON.parse(JSON.stringify(h.grant)), h.scope, h.network), false);
    } finally { await h.close(); }
  }
});
test('ordinary DOM fill produces one-use main proof, does not expose old values, and burns its references', async () => {
  const h = await fixture();
  try {
    await h.capture(); const result = await h.session.fill(args()); assert.equal(h.fills(), 1); assert.equal(h.leases(), 0);
    assert.equal(h.row.text, args().text); assert.equal(JSON.stringify(result).includes('OLD_VALUE'), false);
    assert.equal(takeSiteInputEvidence({ evidence: {} }, { inputScope: h.grant, scope: h.scope, networkScope: h.network, now: h.now }), null);
    const proof = takeSiteInputEvidence(result, { inputScope: h.grant, scope: h.scope, networkScope: h.network, now: h.now });
    assert.equal(proof.textUnits, args().text.length); assert.equal(proof.generation, 1);
    assert.equal(takeSiteInputEvidence(result, { inputScope: h.grant, scope: h.scope, networkScope: h.network, now: h.now }), null);
    await assert.rejects(h.session.fill(args()), /site_input_denied/); assert.equal(h.fills(), 1);
  } finally { await h.close(); }
});
for (const mode of ['expired', 'revoked', 'new-document', 'readonly', 'relabeled', 'sensitive-document', 'duplicate', 'detached', 'bad-ref', 'extra-arg', 'too-long', 'newline']) {
  test('write preflight rejects ' + mode + ' without sending any input', async () => {
    const h = await fixture();
    try {
      await h.capture(); let call = args();
      if (mode === 'expired') h.setClock(16000);
      if (mode === 'revoked') h.grant.revoke();
      if (mode === 'new-document') h.replaceDocument();
      if (mode === 'readonly') h.row.descriptor.editable = false;
      if (mode === 'relabeled') h.row.descriptor.label = 'Other';
      if (mode === 'sensitive-document') h.sensitive();
      if (mode === 'duplicate') h.rows.push({ descriptor: descriptor(), text: 'another old value' });
      if (mode === 'detached') h.row.descriptor.visible = false;
      if (mode === 'bad-ref') call.ref = 2;
      if (mode === 'extra-arg') call.submit = true;
      if (mode === 'too-long') call.text = '🐳'.repeat(141);
      if (mode === 'newline') call.text = 'one\ntwo';
      await assert.rejects(h.session.fill(call), /site_input_denied/); assert.equal(h.fills(), 0);
      await assert.rejects(h.session.fill(args()), /site_input_denied/);
    } finally { await h.close(); }
  });
}
test('unfrozen page cannot capture an editing lease; textarea multiline succeeds under a frozen grant', async () => {
  const h = await fixture({ freeze: false });
  try { await assert.rejects(h.capture(), /site_input_denied/); assert.equal(h.fills(), 0); } finally { await h.close(); }
  const multiline = await fixture({ descriptor: { tag: 'textarea', type: 'textarea' } });
  try { await multiline.capture(); await multiline.session.fill(args({ text: 'one\ntwo' })); assert.equal(multiline.fills(), 1); }
  finally { await multiline.close(); }
});
test('cancel while native fill is unresolved never yields a late proof or permits a second write', async () => {
  let finish, started; const native = new Promise(resolve => { finish = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const h = await fixture({ duringFill: async () => { started(); await native; } });
  try {
    await h.capture(); const pending = h.session.fill(args()); await entered;
    h.grant.revoke(); await h.session.dispose();
    await assert.rejects(h.session.fill(args()), /site_input_denied/);
    finish(); await assert.rejects(pending, /site_input_uncertain/);
    assert.equal(h.fills(), 1); assert.equal(h.leases(), 0);
  } finally { finish(); await h.close(); }
});
for (const mode of ['automatic-request', 'changed-value', 'native-error']) test('input that becomes uncertain is never retried: ' + mode, async () => {
  const h = await fixture({ duringFill: async ({ row, fail }) => {
    if (mode === 'automatic-request') fail();
    if (mode === 'changed-value') row.text = 'not proposed';
    if (mode === 'native-error') throw Error('DO_NOT_LEAK_NATIVE_DETAILS');
  } });
  try { await h.capture(); await assert.rejects(h.session.fill(args()), /^Error: site_input_uncertain$/);
    await assert.rejects(h.session.fill(args())); assert.equal(h.fills(), 1); assert.equal(h.leases(), 0); }
  finally { await h.close(); }
});
test('actual model scope and coordinator serialize only independently approved input proof', async () => {
  const h = await fixture(), recipient = { configured: true, recipient: 'https://model.provider.org', model: 'synthetic', revision: 'e'.repeat(64) };
  try {
    const model = await createWebModelAuthorizer({ current: () => true, readRecipient: () => recipient, now: h.now,
      confirm: async proposal => { assert(proposal.content.includes('own-site-input-text')); assert.equal(proposal.siteInput, true); return true; } })
      .authorize({ requestId: 'a'.repeat(48), networkScope: h.network, siteScope: h.scope, siteFields: true, siteInputScope: h.grant, recipient });
    assert(model.allowsSiteInput(h.grant)); await h.capture(); const result = await h.session.fill(args());
    const options = { networkScope: h.network, siteScope: h.scope, siteInputScope: h.grant, modelScope: model,
      expiresAtMs: 61000, now: h.now, ledger: new Map(), requestId: 'f'.repeat(48) };
    const packet = semanticPacket(result, 'web_fill_site', options);
    assert.equal(packet.hostReceipt.kind, 'site_field_filled'); assert.equal(packet.siteInput.submitted, false);
    assert.equal(packet.siteInput.networkFrozen, true); assert.equal(packet.siteInput.textUnits, args().text.length);
    assert(!JSON.stringify(packet).includes('Owned text')); assert(!JSON.stringify(packet).includes('OLD_VALUE'));
    assert.throws(() => semanticPacket(result, 'web_fill_site', options));
    model.revoke();
  } finally { await h.close(); }
});
