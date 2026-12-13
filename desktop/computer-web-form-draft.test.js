'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { createWebFormDraftAuthorizer, isFormDraftScope, claimFormDraftPage, createFormDraftStore,
  validDraftDescriptor, textValid, describeDraftField, createDraftEvidence, takeDraftEvidence } = require('./computer-web-form-draft');
const token = n => String(n).padStart(48, '0');
function descriptor(label = '标题') {
  return { tag: 'input', type: 'text', label, identity: '["title","title","off",280]',
    sensitive: false, visible: true, enabled: true, editable: true };
}
async function fixture({ approved = true, maxSteps = 4 } = {}) {
  let clock = 1000, current = true, binding = { pageId: token(3), documentId: token(4), generation: 1, url: 'https://example.com/' };
  const proposals = [];
  const network = await createWebRequestAuthorizer({ now: () => clock, current: () => current, confirm: async () => true }).authorize({
    requestId: token(1), task: '填写本地草稿，不提交', url: binding.url, search: null, maxSteps,
    maxDurationSeconds: 60, expiresAtMs: 61000 });
  const authorizer = createWebFormDraftAuthorizer({ now: () => clock, current: () => current,
    confirm: async p => { proposals.push(p); return approved; } });
  const scope = await authorizer.authorize(network);
  if (scope) assert.equal(claimFormDraftPage(scope, network, binding.pageId), true);
  const rows = [{ handle: { descriptor: descriptor() } }];
  const store = createFormDraftStore({ scope, networkScope: network, now: () => clock,
    readBinding: async () => ({ ...binding }), readElement: async handle => ({ ...handle.descriptor }) });
  return { network, scope, store, rows, proposals, authorizer, setTime: v => { clock = v; }, stop: () => { current = false; },
    changeBinding: v => { binding = { ...binding, ...v }; } };
}
const action = (snapshot, patch = {}) => ({ snapshotRef: snapshot.snapshotRef, ref: 1, text: '自己的草稿', ...patch });
test('draft execution evidence is private, current-page bound and one-use; copies and revocation fail', async () => {
  const h = await fixture(); await h.store.observe(h.rows);
  const binding = { pageId: token(3), documentId: token(4), generation: 1, url: 'https://example.com/' };
  const options = { scope: h.scope, networkScope: h.network, binding, now: () => 1000 };
  const evidence = createDraftEvidence(h.scope, h.network, binding, 10, () => 1000);
  assert.ok(evidence); assert.equal(takeDraftEvidence({ ...evidence }, options), null);
  assert.equal(takeDraftEvidence(evidence, options).textUnits, 10);
  assert.equal(takeDraftEvidence(evidence, options), null);
  const revoked = createDraftEvidence(h.scope, h.network, binding, 10, () => 1000);
  h.scope.revoke(); assert.equal(takeDraftEvidence(revoked, options), null);
});

test('coordinator requires both real draft/model grants and private execution evidence before serializing a fill receipt', async () => {
  const { createWebModelAuthorizer } = require('./computer-web-model-scope');
  const { semanticPacket } = require('./computer-web-coordinator');
  const h = await fixture(); await h.store.observe(h.rows);
  const recipient = { configured: true, recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64) };
  const modelScope = await createWebModelAuthorizer({ now: () => 1000, current: () => true, readRecipient: () => recipient, confirm: async () => true })
    .authorize({ requestId: token(1), networkScope: h.network, recipient, draftScope: h.scope });
  const binding = { pageId: token(3), documentId: token(4), generation: 1, url: 'https://example.com/' };
  const evidence = createDraftEvidence(h.scope, h.network, binding, 10, () => 1000);
  const options = { networkScope: h.network, modelScope, draftScope: h.scope, expiresAtMs: 61000,
    now: () => 1000, ledger: new Map(), requestId: token(8) };
  assert.throws(() => semanticPacket({ ok: true, binding, evidence: { ...evidence } }, 'web_fill_draft', options));
  assert.throws(() => semanticPacket({ ok: true, binding, evidence }, 'web_fill_draft', { ...options, draftScope: { ...h.scope } }));
  const packet = semanticPacket({ ok: true, binding, evidence }, 'web_fill_draft', options);
  assert.equal(packet.hostReceipt.kind, 'local_draft_filled'); assert.equal(packet.draft.textUnits, 10);
  assert.doesNotMatch(JSON.stringify(packet), /pageId|documentId|evidence|binding|value/);
  assert.throws(() => semanticPacket({ ok: true, binding, evidence }, 'web_fill_draft', { ...options, requestId: token(9) }));
  h.scope.revoke(); h.network.revoke();
});

test('cancelled native approval stays busy until an abort-ignoring provider settles; late approval grants nothing', async () => {
  const network = async n => createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize({
    requestId: token(n), task: 'Synthetic local draft', url: 'https://example.com/', search: null,
    maxSteps: 2, maxDurationSeconds: 60, expiresAtMs: Date.now() + 60000 });
  const first = await network(80), second = await network(81);
  let settle, calls = 0;
  const authorizer = createWebFormDraftAuthorizer({ current: () => true,
    confirm: () => { calls++; return new Promise(resolve => { settle = resolve; }); } });
  const pending = authorizer.authorize(first);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1); first.revoke();
  assert.equal(await pending, null); assert.equal(authorizer.isBusy(), true);
  assert.equal(await authorizer.authorize(second), null); assert.equal(calls, 1);
  settle(true); await new Promise(resolve => setImmediate(resolve));
  assert.equal(authorizer.isBusy(), false);
  second.revoke();
});

test('draft needs a separate native grant; JSON copies, read scope, denial and reuse cannot authorize editing', async () => {
  const h = await fixture(), p = h.proposals[0];
  assert.equal(p.operation, 'web-local-form-draft'); assert.equal(p.input, true); assert.equal(p.maxTextUnits, 280);
  for (const key of ['networkWrites', 'submit', 'pageScripts', 'existingFieldValues']) assert.equal(p[key], false);
  assert.equal(isFormDraftScope(h.network, h.network), false); assert.equal(isFormDraftScope({ ...h.scope }, h.network), false);
  assert.equal(isFormDraftScope(h.scope, { ...h.network }), false);
  assert.equal(claimFormDraftPage(h.scope, h.network, token(8)), false);
  assert.equal(await h.authorizer.authorize(h.network), null);
  const denied = await fixture({ approved: false }); assert.equal(denied.scope, null);
  h.scope.revoke(); assert.equal(isFormDraftScope(h.scope, h.network), false);
});

test('draft snapshot contains bounded labels and opaque refs, never values, identity, handles or selectors', async () => {
  const h = await fixture(), snapshot = await h.store.observe(h.rows);
  assert.equal(snapshot.ok, true); assert.equal(snapshot.elements[0].kind, 'draft-field'); assert.equal(snapshot.localDraftOnly, true);
  assert.equal(snapshot.submitted, false); assert.equal(snapshot.goalVerified, false);
  assert.doesNotMatch(JSON.stringify(snapshot), /identity|handle|value|selector|title","title/);
  const proposal = await h.store.consume(action(snapshot)); assert.equal(proposal.handle, h.rows[0].handle);
  assert.equal(proposal.text, '自己的草稿'); assert.equal(await h.store.consume(action(snapshot)), null);
  h.scope.revoke();
});

test('only ordinary visible writable text/textarea fields qualify, secrets and destructive labels do not', () => {
  assert(validDraftDescriptor(descriptor()));
  assert(validDraftDescriptor({ ...descriptor(), tag: 'textarea', type: 'textarea' }));
  for (const patch of [{ type: 'password' }, { type: 'file' }, { type: 'email' }, { tag: 'div' }, { sensitive: true },
    { enabled: false }, { editable: false }, { visible: false }, { label: '' }, { label: '验证码' }, { label: '支付' },
    { label: '删除账户' }, { identity: 'x'.repeat(1025) }, { approved: true }]) assert.equal(Boolean(validDraftDescriptor({ ...descriptor(), ...patch })), false);
  for (const text of ['x'.repeat(281), '🐳'.repeat(141), '\ud800', 'x\u0000y', 'x\u202ey']) assert.equal(textValid(text), false);
  assert(textValid('🐳'.repeat(140))); assert(textValid(''));
});

test('replacement, changed descriptor, document/page/generation changes, ambiguity, expiry and cancellation reject stale refs', async () => {
  for (const mode of ['descriptor', 'document', 'page', 'generation', 'url', 'ambiguous', 'snapshot-expiry', 'scope-expiry', 'cancel']) {
    const h = await fixture();
    if (mode === 'ambiguous') h.rows.push({ handle: { descriptor: descriptor() } });
    const snapshot = await h.store.observe(h.rows); assert.equal(snapshot.ok, true);
    if (mode === 'descriptor') h.rows[0].handle.descriptor.editable = false;
    if (mode === 'document') h.changeBinding({ documentId: token(99) });
    if (mode === 'page') h.changeBinding({ pageId: token(99) });
    if (mode === 'generation') h.changeBinding({ generation: 2 });
    if (mode === 'url') h.changeBinding({ url: 'https://example.com/other' });
    if (mode === 'snapshot-expiry') h.setTime(16000);
    if (mode === 'scope-expiry') h.setTime(61000);
    if (mode === 'cancel') h.stop();
    assert.equal(await h.store.consume(action(snapshot)), null, mode); h.scope.revoke();
  }
});

test('extra fields, replay, newline in a single-line field and original write budget cannot be bypassed', async () => {
  for (const patch of [{ selector: '#anything' }, { submit: true }, { text: 'x'.repeat(281) }, { ref: true }, { text: 'a\nb' }]) {
    const h = await fixture(), snapshot = await h.store.observe(h.rows);
    assert.equal(await h.store.consume(action(snapshot, patch)), null);
    assert.equal(await h.store.consume(action(snapshot)), null); h.scope.revoke();
  }
  const h = await fixture({ maxSteps: 1 });
  assert(await h.store.consume(action(await h.store.observe(h.rows))));
  assert.equal(await h.store.consume(action(await h.store.observe(h.rows))), null); h.scope.revoke();
});

test('page inspector never reads existing values, and uses metadata to reject secret autocomplete fields', () => {
  const vm = require('node:vm'); let valueReads = 0;
  const element = { tagName: 'INPUT', type: 'text', id: 'title', maxLength: 280, isConnected: true, disabled: false, readOnly: false,
    labels: [{ nodeType: 1, tagName: 'LABEL', getAttribute: () => null, childNodes: [
      { nodeType: 3, nodeValue: '标题' },
      { nodeType: 1, tagName: 'TEXTAREA', childNodes: [{ nodeType: 3, nodeValue: 'private-existing-value' }] },
    ] }], getBoundingClientRect: () => ({ width: 100, height: 40, left: 0, top: 0, right: 100, bottom: 40 }),
    getAttribute: name => name === 'autocomplete' ? 'one-time-code' : null,
    get value() { valueReads++; throw Error('existing value must not be read'); } };
  const result = vm.runInNewContext('(' + describeDraftField.toString() + ')(element)', { element,
    innerWidth: 1024, innerHeight: 720, getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }) });
  assert.equal(result.sensitive, true); assert.equal(result.label, '标题');
  assert.equal(valueReads, 0); assert.equal(validDraftDescriptor(result), false);
});

test('fixed inspector disambiguates same-name fields using visible fieldset legends without reading control values', () => {
  const vm = require('node:vm');
  const node = (tagName, childNodes) => ({ nodeType: 1, tagName, childNodes, getAttribute: () => null });
  const inspect = group => {
    const legend = node('LEGEND', [{ nodeType: 3, nodeValue: group }, node('TEXTAREA', [{ nodeType: 3, nodeValue: 'private-existing' }])]);
    const element = { tagName: 'INPUT', type: 'text', id: 'name', maxLength: 280, isConnected: true, disabled: false, readOnly: false,
      labels: [node('LABEL', [{ nodeType: 3, nodeValue: '姓名' }])], getAttribute: () => null,
      closest: () => ({ querySelector: selector => { assert.equal(selector, ':scope > legend'); return legend; } }),
      getBoundingClientRect: () => ({ width: 100, height: 30, left: 0, top: 0, right: 100, bottom: 30 }),
      get value() { throw Error('must not read existing control value'); } };
    return vm.runInNewContext('(' + describeDraftField.toString() + ')(element)', { element, innerWidth: 1024, innerHeight: 720,
      getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }) });
  };
  assert.equal(inspect('联系人').label, '联系人 / 姓名');
  assert.equal(inspect('备用联系人').label, '备用联系人 / 姓名');
  assert.equal(validDraftDescriptor(inspect('联系人')), true);
  assert.equal(validDraftDescriptor(inspect('支付')), false);
  assert.equal(validDraftDescriptor(inspect('x'.repeat(220))), false);
});
