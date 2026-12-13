'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { createWebSiteAuthorizer } = require('./computer-web-site-scope');
const { createSiteInputScope } = require('./computer-web-site-input');
const { createSiteTransactionSession, CONTENT_TYPE, TTL_MS } = require('./computer-web-site-transaction');
const url = 'https://example.com/';
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const candidate = () => ({ binding: { pageId: 'b'.repeat(48), documentId: 'c'.repeat(48), generation: 1, url },
  formIdentity: 'd'.repeat(48), formVersion: 1, action: url + 'records', method: 'POST', enctype: CONTENT_TYPE,
  effect: 'create-record', fields: [{ name: 'display_name', label: 'Contact / Name', text: '鲸鱼 + A&B' },
    { name: 'notes', label: 'Contact / Notes', text: 'One\nTwo' }] });
async function fixture(options = {}) {
  let clock = 1000, current = true, raw = candidate(), confirms = 0, sends = 0, reads = 0;
  const proposals = [], outbound = [];
  const network = await createWebRequestAuthorizer({ confirm: async () => true, current: () => true, now: () => clock })
    .authorize({ requestId: 'a'.repeat(48), task: '自有合成普通记录事务', url, search: null,
      maxSteps: 10, maxDurationSeconds: 120, expiresAtMs: 121000 });
  const scope = await createWebSiteAuthorizer({ confirm: async () => true, current: () => true, now: () => clock })
    .authorize({ networkScope: network, resources: [{ url, type: 'document' }],
      automaticAssets: 'same-origin-bootstrap-v1', ...(options.input === false ? {} : { ordinaryInput: true }) });
  const inputScope = createSiteInputScope(scope, network);
  scope.claimRelay(); if (options.frozen !== false) scope.freezeBootstrap();
  const factory = patch => createSiteTransactionSession({ scope, networkScope: network, inputScope,
    now: () => clock, current: () => current,
    readTransaction: async context => { reads++; await options.onRead?.({ reads, raw, context }); return raw; },
    confirm: async (proposal, context) => { confirms++; proposals.push(proposal);
      return options.onConfirm ? options.onConfirm({ proposal, context, raw }) : options.approved !== false; },
    send: async (request, context) => { sends++; outbound.push(request);
      return options.onSend ? options.onSend({ request, context }) : { statusCode: 200, complete: true }; }, ...patch });
  let session;
  if (inputScope && options.frozen !== false) session = factory();
  return { scope, network, inputScope, session, factory, proposals, outbound,
    get raw() { return raw; }, set raw(value) { raw = value; }, setClock: value => { clock = value; },
    setCurrent: value => { current = value; }, confirms: () => confirms, sends: () => sends, reads: () => reads,
    close: () => { session?.cancel(); scope.revoke(); network.revoke(); } };
}
const key = preview => ({ transactionId: preview.transactionId, revision: preview.revision });
const approve = async h => { const preview = await h.session.prepare(); return h.session.approve(key(preview)); };

test('a finite native cancellation note cannot grant, survive revocation or label an invalid response as consent', async () => {
  for (const mode of ['cancel', 'generic', 'unknown', 'late', 'approve']) {
    let h;
    h = await fixture({ onConfirm: ({ context }) => {
      if (mode !== 'generic') context.onDeclined(mode === 'unknown' ? 'PRIVATE_REASON' : 'user_cancelled');
      if (mode === 'late') h.setCurrent(false);
      return mode === 'approve';
    } });
    try {
      const grant = await approve(h);
      assert.equal(Boolean(grant), mode === 'approve');
      assert.equal(h.session.diagnostics().declineReason, mode === 'cancel' ? 'user_cancelled' : null, mode);
      if (grant) assert.equal((await h.session.execute(grant)).status, 'response-received');
      assert.equal(h.sends(), mode === 'approve' ? 1 : 0);
      assert.doesNotMatch(JSON.stringify(h.session.diagnostics()), /PRIVATE_REASON/);
    } finally { h.close(); }
  }
});

test('exact preview is immutable and one confirmation permits only one synthetic request, never a business success', async () => {
  const h = await fixture();
  try {
    const preview = await h.session.prepare();
    assert.equal(h.sends(), 0); assert.equal(h.confirms(), 0);
    assert.equal(preview.url, h.raw.action); assert.equal(preview.method, 'POST');
    assert.equal(preview.body, 'display_name=%E9%B2%B8%E9%B1%BC+%2B+A%26B&notes=One%0ATwo');
    assert.equal(preview.bodyDigest, crypto.createHash('sha256').update(preview.body).digest('hex'));
    assert.equal(preview.expiresAtMs, 1000 + TTL_MS); assert.equal(preview.formVersion, 1);
    assert(preview.bootstrapRemainsFrozen); assert(preview.siteStateMayChange);
    for (const name of ['cookies', 'redirects', 'retries', 'modelUpload']) assert.equal(preview[name], false);
    assert.throws(() => { preview.fields[0].text = 'tampered'; }, TypeError);
    assert.throws(() => { preview.binding.documentId = 'e'.repeat(48); }, TypeError);
    const authorization = await h.session.approve(key(preview)); assert(authorization);
    assert.equal(JSON.stringify(authorization), '{}');
    assert.equal((await h.session.execute({})).status, 'denied');
    assert.equal((await h.session.execute(structuredClone(authorization))).status, 'denied');
    const receipt = await h.session.execute(authorization);
    assert.deepEqual(receipt, { status: 'response-received', attempted: true, responseStatus: 200, goalVerified: false });
    assert.equal(h.confirms(), 1); assert.equal(h.sends(), 1); assert.equal(h.reads(), 4);
    assert.equal(h.outbound[0].body, preview.body); assert.equal(h.outbound[0].revision, preview.revision);
    assert.equal((await h.session.execute(authorization)).status, 'denied');
    assert.equal(await h.session.approve(key(preview)), null);
    await assert.rejects(h.session.prepare(), /site_transaction_denied/);
    assert.equal(h.scope.canRequest(), false); assert.equal(h.scope.issue(url, 'document'), null);
    h.session.cancel(); assert.equal(h.session.diagnostics().state, 'response-received');
    assert(!JSON.stringify(h.session.diagnostics()).includes('鲸鱼')); assert(!JSON.stringify(receipt).includes('One'));
  } finally { h.close(); }
});

test('the kernel cannot be derived twice, from copied input authority, observation only, or an unfrozen page', async () => {
  const h = await fixture();
  try { assert.throws(() => h.factory(), /site_transaction_denied/);
    assert.throws(() => h.factory({ inputScope: {} }), /site_transaction_denied/); }
  finally { h.close(); }
  for (const options of [{ input: false }, { frozen: false }]) {
    const other = await fixture(options);
    try { assert.throws(() => other.factory(), /site_transaction_denied/); assert.equal(other.sends(), 0); }
    finally { other.close(); }
  }
});

const invalid = {
  'cross origin': raw => { raw.action = 'https://other.org/records'; },
  'HTTP': raw => { raw.action = 'http://example.com/records'; },
  'query': raw => { raw.action += '?x=1'; },
  'credentials': raw => { raw.action = 'https://user:password@example.com/records'; },
  'private endpoint': raw => { raw.action = 'https://127.0.0.1/records'; },
  'account endpoint': raw => { raw.action = url + 'account'; },
  'delete endpoint': raw => { raw.action = url + 'delete'; },
  'GET': raw => { raw.method = 'GET'; },
  'DELETE': raw => { raw.method = 'DELETE'; },
  'arbitrary MIME': raw => { raw.enctype = 'application/json'; },
  'extra headers': raw => { raw.headers = { Cookie: 'secret' }; },
  'risk label': raw => { raw.risk = 'safe'; },
  'empty fields': raw => { raw.fields = []; },
  'duplicate name': raw => { raw.fields[1].name = raw.fields[0].name; },
  'duplicate label': raw => { raw.fields[1].label = raw.fields[0].label; },
  'unknown field data': raw => { raw.fields[0].originalValue = 'not allowed'; },
  'hidden field flag': raw => { raw.fields[0].hidden = true; },
  'credential name': raw => { raw.fields[0].name = 'password'; },
  'payment label': raw => { raw.fields[0].label = '付款'; },
  'control characters': raw => { raw.fields[0].text = 'x\u0000y'; },
  'bidi': raw => { raw.fields[0].label = 'Name\u202e'; },
  'malformed Unicode': raw => { raw.fields[0].text = '\ud800'; },
  'too much text': raw => { raw.fields[0].text = '🐳'.repeat(141); },
  'too many fields': raw => { raw.fields = Array.from({ length: 17 }, (_, n) => ({ name: 'f' + n, label: 'Field ' + n, text: '' })); },
  'encoded bytes limit': raw => { raw.fields = Array.from({ length: 16 }, (_, n) => ({ name: 'f' + n, label: 'Field ' + n, text: '鲸'.repeat(280) })); },
  'foreign document URL': raw => { raw.binding.url = url + 'other'; },
  'missing binding': raw => { raw.binding = null; },
  'zero document generation': raw => { raw.binding.generation = 0; },
  'out of task generation': raw => { raw.binding.generation = 11; },
  'invalid identity': raw => { raw.formIdentity = 'model selector'; },
  'invalid version': raw => { raw.formVersion = 0; },
  'unknown effect': raw => { raw.effect = 'payment'; },
};
for (const [name, change] of Object.entries(invalid)) test('invalid candidate never opens confirmation or sends: ' + name, async () => {
  const h = await fixture();
  try { change(h.raw); await assert.rejects(h.session.prepare(), /^Error: site_transaction_denied$/);
    assert.equal(h.confirms(), 0); assert.equal(h.sends(), 0); await assert.rejects(h.session.prepare()); }
  finally { h.close(); }
});

for (const name of ['text', 'name', 'label', 'action', 'document', 'form', 'version', 'effect']) {
  test('changes during native confirmation invalidate the whole transaction: ' + name, async () => {
    const h = await fixture({ onConfirm: ({ raw }) => {
      if (['text', 'name', 'label'].includes(name)) raw.fields[0][name] = 'changed';
      if (name === 'action') raw.action = url + 'another';
      if (name === 'document') raw.binding.documentId = 'f'.repeat(48);
      if (name === 'form') raw.formIdentity = 'f'.repeat(48);
      if (name === 'version') raw.formVersion++;
      if (name === 'effect') raw.effect = 'update-record';
      return true;
    } });
    try { assert.equal(await approve(h), null); assert.equal(h.sends(), 0); assert.equal(h.confirms(), 1); }
    finally { h.close(); }
  });
}

test('native rejection is terminal and cannot be silently re-prompted or sent', async () => {
  const h = await fixture({ approved: false });
  try { assert.equal(await approve(h), null); await assert.rejects(h.session.prepare());
    assert.equal(h.confirms(), 1); assert.equal(h.sends(), 0); }
  finally { h.close(); }
});

test('confirmation reference cannot be replaced with only a model risk tag or altered revision', async () => {
  const h = await fixture();
  try { const preview = await h.session.prepare();
    assert.equal(await h.session.approve({ ...key(preview), risk: 'safe' }), null);
    assert.equal(await h.session.approve({ ...key(preview), revision: '0'.repeat(64) }), null);
    assert.equal(h.confirms(), 0); assert.equal(h.sends(), 0);
  } finally { h.close(); }
});

for (const name of ['clock expiry', 'original deadline', 'clock rollback', 'current changed', 'parent revoked', 'input revoked', 'late content change']) {
  test('last preflight rejects ' + name + ' without a send or retry', async () => {
    const h = await fixture();
    try { if (name === 'original deadline') h.setClock(120000);
      const preview = await h.session.prepare(), authorization = await h.session.approve(key(preview)); assert(authorization);
      if (name === 'clock expiry' || name === 'original deadline') h.setClock(preview.expiresAtMs);
      if (name === 'clock rollback') h.setClock(999);
      if (name === 'current changed') h.setCurrent(false);
      if (name === 'parent revoked') h.scope.revoke();
      if (name === 'input revoked') h.inputScope.revoke();
      if (name === 'late content change') h.raw.fields[0].text = 'different';
      assert.equal((await h.session.execute(authorization)).status, 'denied');
      assert.equal((await h.session.execute(authorization)).status, 'denied'); assert.equal(h.sends(), 0);
      if (name === 'original deadline') assert.equal(preview.expiresAtMs, 121000);
    } finally { h.close(); }
  });
}

for (const stage of ['read', 'confirm', 'send']) test('cancelling unresolved ' + stage + ' retains actual pending ownership and discards late resolution', async () => {
  const entered = deferred(), pending = deferred();
  const h = await fixture({
    onRead: stage === 'read' ? async () => { entered.resolve(); await pending.promise; } : undefined,
    onConfirm: stage === 'confirm' ? async () => { entered.resolve(); await pending.promise; return true; } : undefined,
    onSend: stage === 'send' ? async () => { entered.resolve(); await pending.promise; return { statusCode: 200, complete: true }; } : undefined,
  });
  try {
    let call;
    if (stage === 'read') call = h.session.prepare().then(() => 'unexpected', error => error.message);
    else if (stage === 'confirm') { const preview = await h.session.prepare(); call = h.session.approve(key(preview)); }
    else call = h.session.execute(await approve(h));
    await entered.promise; h.session.cancel();
    const response = await call;
    if (stage === 'read') assert.equal(response, 'site_transaction_denied');
    if (stage === 'confirm') assert.equal(response, null);
    if (stage === 'send') assert.equal(response.status, 'uncertain');
    assert.equal(h.session.diagnostics().nativePending, 1); assert.equal(h.session.diagnostics().busy, true);
    await assert.rejects(h.session.prepare()); assert.throws(() => h.factory(), /site_transaction_denied/);
    pending.resolve(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.session.diagnostics().nativePending, 0); assert.equal(h.session.diagnostics().busy, false);
    assert.equal(h.sends(), stage === 'send' ? 1 : 0);
    assert.equal(h.session.diagnostics().state, stage === 'send' ? 'uncertain' : 'stopped');
  } finally { pending.resolve(); h.close(); }
});

test('parallel confirmations and sends cannot duplicate a native dialog or a request', async () => {
  const enteringConfirm = deferred(), confirm = deferred(), enteringSend = deferred(), send = deferred();
  const h = await fixture({ onConfirm: async () => { enteringConfirm.resolve(); await confirm.promise; return true; },
    onSend: async () => { enteringSend.resolve(); await send.promise; return { statusCode: 204, complete: true }; } });
  try {
    const preview = await h.session.prepare(), call = h.session.approve(key(preview)); await enteringConfirm.promise;
    assert.equal(await h.session.approve(key(preview)), null); await assert.rejects(h.session.prepare());
    confirm.resolve(); const authorization = await call, sending = h.session.execute(authorization); await enteringSend.promise;
    assert.equal((await h.session.execute(authorization)).status, 'denied'); assert.equal(h.confirms(), 1); assert.equal(h.sends(), 1);
    send.resolve(); assert.equal((await sending).status, 'response-received'); assert.equal(h.session.diagnostics().busy, false);
  } finally { confirm.resolve(); send.resolve(); h.close(); }
});

for (const kind of ['throws', 'redirect', 'rejected', 'incomplete', 'extra receipt', 'expiry']) {
  test('post-dispatch ' + kind + ' remains uncertain, never follows, retries or claims business success', async () => {
    let h;
    h = await fixture({ onSend: () => {
      if (kind === 'throws') throw Error('PRIVATE_UPSTREAM_DETAILS');
      if (kind === 'expiry') h.setClock(61000);
      if (kind === 'redirect') return { statusCode: 302, complete: true };
      if (kind === 'rejected') return { statusCode: 500, complete: true };
      if (kind === 'incomplete') return { statusCode: 200, complete: false };
      if (kind === 'extra receipt') return { statusCode: 200, complete: true, goalVerified: true };
      return { statusCode: 200, complete: true };
    } });
    try { const authorization = await approve(h), receipt = await h.session.execute(authorization);
      assert.deepEqual(receipt, { status: 'uncertain', attempted: true, responseStatus: null, goalVerified: false });
      assert(!JSON.stringify(receipt).includes('PRIVATE')); assert.equal(h.sends(), 1);
      assert.equal((await h.session.execute(authorization)).status, 'denied'); assert.equal(h.sends(), 1);
    } finally { h.close(); }
  });
}

test('foreign transaction session cannot consume another session approval', async () => {
  const first = await fixture(), second = await fixture();
  try { const grant = await approve(first); await approve(second);
    assert.equal((await second.session.execute(grant)).status, 'denied'); assert.equal(second.sends(), 0);
    assert.equal((await first.session.execute(grant)).status, 'response-received'); assert.equal(first.sends(), 1);
  } finally { first.close(); second.close(); }
});

test('edits before confirmation invalidate the preview without asking a redundant question', async () => {
  const h = await fixture();
  try { const preview = await h.session.prepare(); h.raw.fields[1].text = 'new';
    assert.equal(await h.session.approve(key(preview)), null); assert.equal(h.confirms(), 0); assert.equal(h.sends(), 0);
  } finally { h.close(); }
});

test('failed trusted reader or confirmation exposes only a finite refusal and no send', async () => {
  for (const options of [{ onRead: () => { throw Error('PRIVATE_FIELD_DATA'); } },
    { onConfirm: () => { throw Error('PRIVATE_WINDOW_TITLE'); } }]) {
    const h = await fixture(options);
    try { if (options.onRead) await assert.rejects(h.session.prepare(), /^Error: site_transaction_denied$/);
      else assert.equal(await approve(h), null);
      assert.equal(h.sends(), 0); assert(!JSON.stringify(h.session.diagnostics()).includes('PRIVATE'));
    } finally { h.close(); }
  }
});
