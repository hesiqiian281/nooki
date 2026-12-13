'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createWebRequestAuthorizer, readWebRequestScopeBinding } = require('./computer-web-request-scope');
const { createWebModelAuthorizer, isWebModelScope, takeWebModelTicket, settleWebModelTicket } = require('./computer-web-model-scope');
const { createWebFormDraftAuthorizer } = require('./computer-web-form-draft');
const id = char => char.repeat(48), URL = 'https://docs.github.com/';
const RECIPIENT = Object.freeze({ configured: true, recipient: 'https://model.provider.org', model: 'synthetic-model', revision: 'a'.repeat(64) });
async function fixture(extra = {}) {
  let clock = 1000, current = true, recipient = RECIPIENT, proposals = [];
  const network = await createWebRequestAuthorizer({ now: () => clock, current: () => current, confirm: async () => true })
    .authorize({ requestId: id('a'), task: '查看公开链接', url: URL, search: null,
      maxSteps: extra.maxSteps || 2, maxDurationSeconds: 60, expiresAtMs: 61000 });
  const authorizer = createWebModelAuthorizer({ now: () => clock, current: () => current, readRecipient: () => recipient,
    confirm: async proposal => { proposals.push(proposal); return true; }, ...extra });
  const raw = { requestId: id('a'), networkScope: network, recipient: RECIPIENT };
  return { network, raw, authorizer, proposals,
    setClock: value => { clock = value; }, setCurrent: value => { current = value; },
    setRecipient: value => { recipient = value; },
    fields: (sequence = 1, char = 'b') => ({ requestId: id(char), sequence, url: URL, recipient: RECIPIENT }) };
}
test('network metadata is detached authority and stays modelUpload:false', async () => {
  const f = await fixture(); const binding = readWebRequestScopeBinding(f.network);
  assert.equal(binding.task, '查看公开链接'); assert(Object.isFrozen(binding));
  assert.equal(readWebRequestScopeBinding({ ...f.network }), null);
  assert.equal(isWebModelScope(f.network), false); assert.equal(takeWebModelTicket(f.network), null);
});

test('draft field metadata needs an actual independent editing grant, not JSON booleans or a read scope', async () => {
  for (const mode of ['read', 'copy', 'boolean', 'real']) {
    const f = await fixture();
    const draft = await createWebFormDraftAuthorizer({ current: () => true, now: () => 1000, confirm: async () => true }).authorize(f.network);
    const candidate = mode === 'read' ? f.network : mode === 'copy' ? { ...draft } : mode === 'boolean' ? true : draft;
    const scope = await f.authorizer.authorize({ ...f.raw, draftScope: candidate });
    if (mode === 'real') {
      assert(scope); assert.equal(scope.allowsFormDraft(f.network), true); assert.equal(f.proposals[0].formDraft, true);
      assert.deepEqual(f.proposals[0].content, ['task', 'public-plan', 'finite-task-answer', 'bounded-draft-field-labels', 'own-draft-text']);
      assert.equal(scope.allowsPublicContent(), false); draft.revoke(); assert.equal(scope.live(), false);
    } else { assert.equal(scope, null); assert.equal(f.proposals.length, 0); }
    draft.revoke(); f.network.revoke();
  }
});
test('separate exact-recipient consent declares only bounded semantic metadata', async () => {
  const f = await fixture(); const scope = await f.authorizer.authorize(f.raw);
  assert(isWebModelScope(scope)); assert.equal(isWebModelScope({ ...scope }), false);
  const p = f.proposals[0]; assert.equal(p.operation, 'web-semantic-model-upload');
  assert.equal(p.recipient, RECIPIENT.recipient); assert.equal(p.revision, RECIPIENT.revision);
  assert.equal(p.expiresAtMs, 61000); assert.equal(p.maxRequests, 4);
  assert.deepEqual(p.content, ['task', 'public-plan', 'semantic-link-metadata', 'finite-task-answer']);
  assert.equal(scope.allowsPublicContent(), false); assert.equal(p.publicContent, false); assert.equal(p.contentLimits, null);
  for (const flag of ['screenshots', 'rawDOM', 'fieldValues', 'cookies', 'input', 'chatHistory', 'longTermMemory']) assert.equal(p[flag], false);
  assert.equal(scope.claimTransport(), true); assert.equal(scope.claimTransport(), false);
  scope.revoke();
});

test('explicit public content grant pins limits, network owner, recipient and ticket categories', async () => {
  const f = await fixture(), raw = { ...f.raw, publicContent: true };
  const scope = await f.authorizer.authorize(raw); raw.publicContent = false;
  assert.equal(scope.allowsPublicContent(f.network), true);
  assert.equal(scope.allowsPublicContent({ ...f.network }), false);
  const proposal = f.proposals[0]; assert.equal(proposal.publicContent, true);
  assert.deepEqual(proposal.contentLimits, { maxReads: 2, maxChars: 4000, maxBytes: 12000, maxTotalChars: 8000, maxTotalBytes: 24000 });
  assert.equal(proposal.content.at(-1), 'bounded-public-content');
  scope.claimTransport(); const ticket = scope.issue(f.fields()), binding = takeWebModelTicket(ticket);
  assert.equal(binding.publicContent, true); assert.deepEqual(binding.contentLimits, proposal.contentLimits);
  f.setRecipient({ ...RECIPIENT, revision: 'b'.repeat(64) }); assert.equal(scope.allowsPublicContent(), false);
  settleWebModelTicket(ticket);
});

test('combined local read is an explicit trusted-host consent and cannot be added through raw JSON', async () => {
  for (const setting of [true, false, 'true']) {
    const f = await fixture({ combineReadConsent: setting });
    const scope = await f.authorizer.authorize({ ...f.raw, publicContent: true });
    assert.equal(f.proposals[0].localRead, setting === true);
    assert.equal(scope.allowsLocalRead(f.network), setting === true);
    assert.equal(scope.allowsLocalRead({ ...f.network }), false);
    assert.equal(scope.allowsSearchResults(), false);
    f.setClock(61000); assert.equal(scope.allowsLocalRead(), false);
  }
  const f = await fixture({ combineReadConsent: true });
  assert.equal(await f.authorizer.authorize({ ...f.raw, publicContent: true, localRead: true }), null);
  assert.equal(f.proposals.length, 0);
});

test('combined permission cannot outlive recipient revision, cancellation or enable content in a metadata-only task', async () => {
  for (const mode of ['recipient', 'cancel', 'network']) {
    const f = await fixture({ combineReadConsent: true });
    const scope = await f.authorizer.authorize({ ...f.raw, publicContent: true }); assert(scope.allowsLocalRead());
    if (mode === 'recipient') f.setRecipient({ ...RECIPIENT, revision: 'b'.repeat(64) });
    if (mode === 'cancel') f.authorizer.cancel();
    if (mode === 'network') f.network.revoke();
    assert.equal(scope.allowsLocalRead(), false);
  }
  const metadata = await fixture({ combineReadConsent: true });
  const scope = await metadata.authorizer.authorize(metadata.raw);
  assert.equal(scope.allowsLocalRead(), false); assert.equal(metadata.proposals[0].localRead, false);
});
for (const flag of [1, 'true', null, {}, []]) test('nonboolean public content grant is rejected: ' + JSON.stringify(flag), async () => {
  const f = await fixture(); assert.equal(await f.authorizer.authorize({ ...f.raw, publicContent: flag }), null);
  assert.equal(f.proposals.length, 0);
});
test('ticket is single-use, not cloneable, and busy until actual transport settlement', async () => {
  const f = await fixture(); const scope = await f.authorizer.authorize(f.raw); scope.claimTransport();
  const ticket = scope.issue(f.fields()); assert.equal(takeWebModelTicket({ ...ticket }), null);
  const binding = takeWebModelTicket(ticket); assert.equal(binding.taskRequestId, id('a'));
  assert.equal(binding.url, URL); assert.equal(binding.task, '查看公开链接'); assert(Object.isFrozen(binding));
  assert.equal(takeWebModelTicket(ticket), null); assert.equal(f.authorizer.diagnostics().pending, true);
  scope.revoke(); f.authorizer.release(); assert.equal(f.authorizer.diagnostics().pending, true);
  assert.equal(settleWebModelTicket(ticket), true); assert.equal(settleWebModelTicket(ticket), false);
  f.authorizer.release(); assert.equal(f.authorizer.diagnostics().pending, false);
});
test('requests share steps+2 budget, no new budget after finish or rejection', async () => {
  const f = await fixture({ maxSteps: 1 }); const scope = await f.authorizer.authorize(f.raw); scope.claimTransport();
  for (let seq = 1; seq <= 3; seq++) {
    const ticket = scope.issue(f.fields(seq, ['b', 'c', 'd'][seq - 1])); assert(ticket);
    assert(takeWebModelTicket(ticket)); settleWebModelTicket(ticket);
  }
  assert.equal(scope.issue(f.fields(4, 'e')), null); assert.equal(scope.live(), false);
  f.authorizer.release(); assert.equal(await f.authorizer.authorize(f.raw), null);
});
for (const [label, change] of [
  ['renderer clone', raw => ({ ...raw, networkScope: { ...raw.networkScope } })],
  ['foreign task', raw => ({ ...raw, requestId: id('f') })],
  ['recipient substitution', raw => ({ ...raw, recipient: { ...RECIPIENT, model: 'other' } })],
  ['extra deadline', raw => ({ ...raw, expiresAtMs: 999999 })],
]) test('denies consent: ' + label, async () => {
  const f = await fixture(); assert.equal(await f.authorizer.authorize(change(f.raw)), null); assert.equal(f.proposals.length, 0);
});
test('denial cannot be retried with same network grant through a new authorizer', async () => {
  const f = await fixture({ confirm: async () => false }); assert.equal(await f.authorizer.authorize(f.raw), null);
  const other = createWebModelAuthorizer({ now: () => 1000, current: () => true, readRecipient: () => RECIPIENT, confirm: async () => true });
  assert.equal(await other.authorize(f.raw), null);
});
for (const [label, change] of [
  ['wrong sequence', fields => ({ ...fields, sequence: 2 })],
  ['different site', fields => ({ ...fields, url: 'https://github.com/' })],
  ['fields included', fields => ({ ...fields, fieldValues: 'secret' })],
  ['recipient changed', fields => ({ ...fields, recipient: { ...RECIPIENT, revision: 'b'.repeat(64) } })],
]) test('invalid request revokes grant: ' + label, async () => {
  const f = await fixture(); const scope = await f.authorizer.authorize(f.raw); scope.claimTransport();
  assert.equal(scope.issue(change(f.fields())), null); assert.equal(scope.live(), false);
});
test('concurrent model request revokes without freeing unresolved provider', async () => {
  const f = await fixture(); const scope = await f.authorizer.authorize(f.raw); scope.claimTransport();
  const ticket = scope.issue(f.fields()); takeWebModelTicket(ticket);
  assert.equal(scope.issue(f.fields(2, 'c')), null); assert.equal(scope.live(), false);
  assert.equal(scope.diagnostics().pending, true); settleWebModelTicket(ticket);
});
test('settled request id cannot be replayed', async () => {
  const f = await fixture(); const scope = await f.authorizer.authorize(f.raw); scope.claimTransport();
  settleWebModelTicket(scope.issue(f.fields())); assert.equal(scope.issue(f.fields(2)), null);
});
for (const event of ['recipient', 'host', 'deadline', 'network', 'cancel']) test('late ticket denied after ' + event, async () => {
  const f = await fixture(); const scope = await f.authorizer.authorize(f.raw); scope.claimTransport();
  const ticket = scope.issue(f.fields());
  if (event === 'recipient') f.setRecipient({ ...RECIPIENT, revision: 'c'.repeat(64) });
  if (event === 'host') f.setCurrent(false);
  if (event === 'deadline') f.setClock(61000);
  if (event === 'network') f.network.revoke();
  if (event === 'cancel') f.authorizer.cancel();
  assert.equal(scope.live(), false); assert.equal(takeWebModelTicket(ticket), null);
  f.setCurrent(true); f.setClock(1000); f.setRecipient(RECIPIENT);
  assert.equal(scope.live(), false); assert.equal(takeWebModelTicket(ticket), null);
  assert.equal(scope.diagnostics().pending, true); settleWebModelTicket(ticket);
});
test('cancellation-resistant confirmation keeps busy until its actual promise resolves', async () => {
  let finish, started;
  const began = new Promise(resolve => { started = resolve; });
  const f = await fixture({ confirm: () => { started(); return new Promise(resolve => { finish = resolve; }); } });
  const task = f.authorizer.authorize(f.raw); await began;
  f.authorizer.cancel(); assert.equal(await task, null); assert.equal(f.authorizer.diagnostics().pendingConfirm, 1);
  assert.equal(await f.authorizer.authorize(f.raw), null);
  finish(true); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.authorizer.diagnostics().pendingConfirm, 0);
});
test('release before confirmation starts cannot free the confirming owner', async () => {
  let finish, started;
  const began = new Promise(resolve => { started = resolve; });
  const f = await fixture({ confirm: () => { started(); return new Promise(resolve => { finish = resolve; }); } });
  const pending = f.authorizer.authorize(f.raw); f.authorizer.release();
  await began;
  const other = await fixture(); assert.equal(await f.authorizer.authorize(other.raw), null);
  finish(true); const scope = await pending; assert(scope); scope.revoke(); f.authorizer.release();
});
