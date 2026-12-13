'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createComputerFieldScopes, nativeField, ordinaryFieldAction, nativeFieldScope, logicalFocusProof, searchFieldEnterRefusal, SEARCH_ENTER_REFUSAL } = require('./computer-field-scopes');
const binding = { sourceId: 'window:1', handle: '1', processId: 42, runtimeId: [42, 1] };
function hit(role = 'search_query') { return { available: true, processId: 42, runtimeId: [42, 7], isPassword: false,
  enabled: true, keyboardFocusable: true, readOnly: false, controlTypeBase64: Buffer.from('ControlType.Edit').toString('base64'), labelBase64: '',
  fieldContext: { version: 1, source: 'uia-context-v1', role, sensitive: false, uniqueEdit: true,
    parentRuntimeId: [42, 2], contextHash: 'a'.repeat(64), anchorHash: 'b'.repeat(64) } }; }
function fixture() { let clock = 1, live = true; const scopes = createComputerFieldScopes({ expiresAtMs: 100, now: () => clock, current: () => live });
  return { scopes, expire: () => { clock = 101; }, cancel: () => { live = false; } }; }
test('only a fresh native writable non-password unique Edit can supply ordinary field evidence', () => {
  const valid = hit(); assert(nativeField(valid, 42));
  for (const patch of [{ available: false }, { processId: 99 }, { isPassword: null }, { isPassword: true }, { readOnly: null },
    { enabled: false }, { keyboardFocusable: false }, { runtimeId: [] }, { controlTypeBase64: Buffer.from('ControlType.Pane').toString('base64') }]) {
    assert.equal(nativeField({ ...valid, ...patch }, 42), null);
  }
  for (const patch of [{ role: 'model-safe' }, { sensitive: true }, { uniqueEdit: false }, { source: 'model' }, { contextHash: 'fake' }]) {
    assert.equal(nativeField({ ...valid, fieldContext: { ...valid.fieldContext, ...patch } }, 42), null);
  }
  assert(nativeField({ ...valid, fieldContext: { ...valid.fieldContext, role: 'unknown', uniqueEdit: false } }, 42));
});
function businessHit(role = 'unknown') {
  const value = hit(role); Object.assign(value.fieldContext, {
    businessVersion: 1, businessProfile: 'uia-stable-peers-v1', businessHash: 'd'.repeat(64) }); return value;
}

test('host purpose permission survives only profile-verified display drift without replacing the original business grant', () => {
  const h = fixture(), original = businessHit(); assert(h.scopes.approvePurpose(binding, original, 0));
  const next = businessHit(); next.fieldContext.contextHash = 'c'.repeat(64);
  const field = h.scopes.inspect(binding, next, 0); assert(field.ordinary);
  assert.equal(nativeFieldScope(field).businessHash, original.fieldContext.businessHash);
  assert.equal(nativeFieldScope(field).contextHash, next.fieldContext.contextHash);
  assert.equal(ordinaryFieldAction(field, 'computer_hotkey', 'ENTER'), false);
  assert.equal(h.scopes.diagnostics().purposeConfirmed, 1);
});

test('business changes, missing or malformed profiles cannot reuse unknown-purpose permission', () => {
  for (const mode of ['changed', 'missing', 'bad-version', 'bad-profile', 'bad-hash', 'partial', 'runtime', 'generation']) {
    const h = fixture(); h.scopes.approvePurpose(binding, businessHit(), 0); const next = businessHit();
    if (mode === 'changed') next.fieldContext.businessHash = 'e'.repeat(64);
    if (mode === 'missing') for (const key of ['businessVersion', 'businessProfile', 'businessHash']) delete next.fieldContext[key];
    if (mode === 'bad-version') next.fieldContext.businessVersion = 0;
    if (mode === 'bad-profile') next.fieldContext.businessProfile = 'model-approved';
    if (mode === 'bad-hash') next.fieldContext.businessHash = 'PRIVATE';
    if (mode === 'partial') delete next.fieldContext.businessHash;
    if (mode === 'runtime') next.runtimeId = [42, 99];
    const field = h.scopes.inspect(binding, next, mode === 'generation' ? 1 : 0);
    assert.equal(Boolean(field?.ordinary), false, mode);
  }
});

test('logical focus restoration uses the same business contract and still rejects recipient or role changes', () => {
  const original = businessHit('message_draft'), expected = { ...nativeField(original, 42).proof, logicalFieldContext: nativeField(original, 42).context };
  const refreshed = businessHit('message_draft'); refreshed.runtimeId = [42, 99]; refreshed.fieldContext.contextHash = 'e'.repeat(64);
  assert(logicalFocusProof(expected, refreshed));
  refreshed.fieldContext.businessHash = 'f'.repeat(64); assert.equal(logicalFocusProof(expected, refreshed), null);
  const downgrade = hit('message_draft'); assert.equal(logicalFocusProof(expected, downgrade), null);
});

test('the same runtime id keeps focus permission while a host click changes the surroundings', () => {
  const original = businessHit('search_query'), expected = { ...nativeField(original, 42).proof, logicalFieldContext: nativeField(original, 42).context };
  const reopened = businessHit('search_query');
  Object.assign(reopened.fieldContext, { contextHash: 'e'.repeat(64), anchorHash: 'a'.repeat(64), businessHash: 'f'.repeat(64), parentRuntimeId: [42, 9] });
  assert(logicalFocusProof(expected, reopened));
  for (const patch of [{ role: 'unknown' }, { role: 'message_draft' }, { sensitive: true }, { uniqueEdit: false }]) {
    const changed = businessHit('search_query');
    Object.assign(changed.fieldContext, { contextHash: 'e'.repeat(64) }, patch);
    assert.equal(logicalFocusProof(expected, changed), null, JSON.stringify(patch));
  }
  const rebuilt = businessHit('search_query'); rebuilt.runtimeId = [42, 99]; rebuilt.fieldContext.businessHash = 'f'.repeat(64);
  assert.equal(logicalFocusProof(expected, rebuilt), null);
  const draft = hit('message_draft'), draftProof = { ...nativeField(draft, 42).proof, logicalFieldContext: nativeField(draft, 42).context };
  const otherPeer = hit('message_draft'); otherPeer.fieldContext.contextHash = 'f'.repeat(64);
  assert.equal(logicalFocusProof(draftProof, otherPeer), null);
});

test('business profile preserves editing when a native search marker disappears but never infers Enter or a draft role', () => {
  const h = fixture(); h.scopes.inspect(binding, businessHit('search_query'), 0);
  const refreshed = businessHit(); refreshed.fieldContext.contextHash = 'c'.repeat(64);
  const field = h.scopes.inspect(binding, refreshed, 0);
  assert(ordinaryFieldAction(field, 'computer_type_text'));
  assert.equal(ordinaryFieldAction(field, 'computer_hotkey', 'ENTER'), false);
  const draft = h.scopes.inspect(binding, businessHit('message_draft'), 0);
  assert.equal(draft.role, 'message_draft');
  assert.equal(ordinaryFieldAction(draft, 'computer_hotkey', 'ENTER'), false);
});
test('ordinary search actions and navigation are task-scoped but commit keys remain distinct', () => {
  const h = fixture(), field = h.scopes.inspect(binding, hit(), 0);
  for (const tool of ['computer_click', 'computer_type_text']) assert(ordinaryFieldAction(field, tool));
  // Search Enter now asks once: in WeChat it opens the separate web-search window.
  assert.equal(ordinaryFieldAction(field, 'computer_hotkey', 'ENTER'), false);
  assert(ordinaryFieldAction(field, 'computer_hotkey', 'CTRL+F'));
  assert(ordinaryFieldAction(field, 'computer_hotkey', 'DELETE'));
  for (const combo of ['CTRL+ENTER', 'CTRL+S', 'CTRL+V', 'CTRL+C']) assert.equal(ordinaryFieldAction(field, 'computer_hotkey', combo), false);
  assert.equal(nativeFieldScope(field).expiresAtMs, 100);
});
test('unknown field focus is not a text grant; explicit purpose confirmation covers only ordinary editing', () => {
  const h = fixture(), unknown = hit('unknown'); let field = h.scopes.inspect(binding, unknown, 0);
  assert(ordinaryFieldAction(field, 'computer_click')); assert.equal(ordinaryFieldAction(field, 'computer_type_text'), false);
  assert(h.scopes.approvePurpose(binding, unknown, 0)); field = h.scopes.inspect(binding, unknown, 0);
  assert(ordinaryFieldAction(field, 'computer_type_text')); assert.equal(ordinaryFieldAction(field, 'computer_hotkey', 'ENTER'), false);
  assert.equal(h.scopes.diagnostics().purposeConfirmed, 1);
});

test('Delete is ordinary editing only for current approved fields, never an unknown field or a commit grant', () => {
  const h = fixture(), unknown = hit('unknown');
  assert.equal(ordinaryFieldAction(h.scopes.inspect(binding, unknown, 0), 'computer_hotkey', 'DELETE'), false);
  assert(h.scopes.approvePurpose(binding, unknown, 0));
  const approved = h.scopes.inspect(binding, unknown, 0);
  assert.equal(ordinaryFieldAction(approved, 'computer_hotkey', 'DELETE'), true);
  for (const key of ['ENTER', 'CTRL+ENTER', 'CTRL+S']) assert.equal(ordinaryFieldAction(approved, 'computer_hotkey', key), false);
  const changed = hit('unknown'); changed.fieldContext.contextHash = 'c'.repeat(64);
  assert.equal(ordinaryFieldAction(h.scopes.inspect(binding, changed, 0), 'computer_hotkey', 'DELETE'), false);
  h.expire(); assert.equal(ordinaryFieldAction(h.scopes.inspect(binding, unknown, 0), 'computer_hotkey', 'DELETE'), false);
});
test('a cached search field with lost purpose marker can edit but does not authorize search Enter by inference', () => {
  const h = fixture(); h.scopes.inspect(binding, hit(), 0);
  const field = h.scopes.inspect(binding, hit('unknown'), 0);
  assert(ordinaryFieldAction(field, 'computer_type_text')); assert.equal(ordinaryFieldAction(field, 'computer_hotkey', 'ENTER'), false);
});
test('context, native instance, generation and window changes invalidate unknown-field purpose permission', () => {
  for (const change of ['context', 'runtime', 'generation', 'window']) {
    const h = fixture(), next = hit('unknown'); h.scopes.approvePurpose(binding, next, 0);
    let window = binding, generation = 0;
    if (change === 'context') next.fieldContext.contextHash = 'c'.repeat(64);
    if (change === 'runtime') next.runtimeId = [42, 9];
    if (change === 'generation') generation = 1;
    if (change === 'window') window = { ...binding, sourceId: 'window:2', handle: '2' };
    assert.equal(h.scopes.inspect(window, next, generation).ordinary, false, change);
  }
});
test('expired, cancelled and new task objects never inherit purpose permission or extend a deadline', () => {
  for (const operation of ['expire', 'cancel']) {
    const h = fixture(); h.scopes.approvePurpose(binding, hit('unknown'), 0); h[operation]();
    assert.equal(h.scopes.inspect(binding, hit('unknown'), 0), null); assert.equal(h.scopes.diagnostics().active, 0);
  }
  const h = fixture(); assert.equal(h.scopes.inspect(binding, hit('unknown'), 0).ordinary, false);
});
test('native draft is ordinary composition, never a send or save grant', () => {
  const field = fixture().scopes.inspect(binding, hit('message_draft'), 0);
  assert(ordinaryFieldAction(field, 'computer_type_text')); assert.equal(ordinaryFieldAction(field, 'computer_hotkey', 'ENTER'), false);
});
test('logical focus can rebind only a known role with the same native context, anchor and purpose', () => {
  const original = nativeField(hit(), 42), expected = { ...original.proof, logicalFieldContext: original.context }, next = hit(); next.runtimeId = [42, 99];
  assert.deepEqual(logicalFocusProof(expected, next).runtimeId, [42, 99]);
  for (const change of ['role', 'context', 'label', 'password', 'parent']) {
    const changed = hit(); changed.runtimeId = [42, 99];
    if (change === 'role') changed.fieldContext.role = 'unknown';
    if (change === 'context' || change === 'parent') changed.fieldContext.contextHash = 'c'.repeat(64);
    if (change === 'label') changed.labelBase64 = Buffer.from('new purpose').toString('base64');
    if (change === 'password') changed.isPassword = true;
    assert.equal(logicalFocusProof(expected, changed), null, change);
  }
});
test('purpose cache has a hard bound and private identifiers do not appear in diagnostics', () => {
  const h = fixture(); for (let i = 0; i < 30; i++) {
    const value = hit(); value.fieldContext.anchorHash = i.toString(16).padStart(64, '0'); h.scopes.inspect(binding, value, 0);
  }
  assert.equal(h.scopes.diagnostics().active, 16); assert.doesNotMatch(JSON.stringify(h.scopes.diagnostics()), /runtime|contextHash|processId|label/);
});

test('R2 a missing or non-function guard refuses instead of throwing inside the native path', () => {
  // inspect() runs while a native request is in flight; a TypeError here surfaces to the user as
  // an unexplained hard stop, so every unusable guard has to read as 'not live'.
  for (const current of [undefined, null, 'yes', 1, {}]) {
    const scopes = createComputerFieldScopes({ expiresAtMs: 100, now: () => 1, current });
    assert.equal(scopes.inspect(undefined, undefined, 0), null);
    assert.equal(scopes.approvePurpose(undefined, undefined, 0), false);
  }
});
test('R2 the hotkey key itself is normalised, so lowercase delete is the same key', () => {
  const field = { ordinary: true }, draft = { ordinary: false };
  for (const combo of ['delete', 'Delete', ' DELETE ', 'DELETE']) assert.equal(ordinaryFieldAction(field, 'computer_hotkey', combo), true);
  assert.equal(ordinaryFieldAction(draft, 'computer_hotkey', 'delete'), false);
  assert.equal(ordinaryFieldAction(field, 'computer_hotkey', 'ctrl+f'), true);
  assert.equal(ordinaryFieldAction(field, 'computer_hotkey', 'shift+delete'), false);
  assert.equal(ordinaryFieldAction(field, 'computer_hotkey', 42), false);
});
test('a search field Enter is refused by name, and every other key, tool or role is left alone', () => {
  const roleField = role => fixture().scopes.inspect(binding, hit(role), 0);
  const search = roleField('search_query');
  assert.equal(search.role, 'search_query');
  assert.equal(searchFieldEnterRefusal(search, 'computer_hotkey', 'ENTER'), SEARCH_ENTER_REFUSAL);
  for (const combo of ['enter', ' ENTER ', 'Enter']) assert.equal(searchFieldEnterRefusal(search, 'computer_hotkey', combo), 'search_enter_forbidden');
  for (const [field, tool, combo] of [
    [search, 'computer_hotkey', 'CTRL+ENTER'], [search, 'computer_hotkey', 'DELETE'], [search, 'computer_hotkey', ''],
    [search, 'computer_hotkey', 13], [search, 'computer_hotkey', undefined], [search, 'computer_hotkey', null],
    [search, 'computer_click', 'ENTER'], [search, 'computer_type_text', 'ENTER'],
    [null, 'computer_hotkey', 'ENTER'], [undefined, 'computer_hotkey', 'ENTER'],
    [roleField('message_draft'), 'computer_hotkey', 'ENTER'], [roleField('unknown'), 'computer_hotkey', 'ENTER'],
  ]) assert.equal(searchFieldEnterRefusal(field, tool, combo), '', tool + ' ' + combo + ' ' + field?.role);
  // An approved unknown-purpose field is cached as ordinary_text, so it never reads as a search box.
  const approved = fixture();
  assert(approved.scopes.approvePurpose(binding, hit('unknown'), 0));
  const normal = approved.scopes.inspect(binding, hit('unknown'), 0);
  assert.equal(normal.role, 'ordinary_text');
  assert.equal(searchFieldEnterRefusal(normal, 'computer_hotkey', 'ENTER'), '');
  // The new refusal adds a verdict; it does not change the existing ordinary-field ones.
  assert.equal(ordinaryFieldAction(search, 'computer_hotkey', 'ENTER'), false);
});
