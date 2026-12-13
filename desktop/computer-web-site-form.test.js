'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { createWebSiteAuthorizer } = require('./computer-web-site-scope');
const { createSiteInputScope, createSiteInputSession, claimSiteInputEdits, takeSiteInputEvidence } = require('./computer-web-site-input');
const { createSiteFormReader } = require('./computer-web-site-form');
const { createSiteTransactionSession } = require('./computer-web-site-transaction');
const url = 'https://example.com/';
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function fixture(options = {}) {
  let clock = 1000, sensitive = false, closed = false, writes = 0, disposals = 0;
  const network = await createWebRequestAuthorizer({ confirm: async () => true, current: () => true, now: () => clock })
    .authorize({ requestId: 'a'.repeat(48), task: 'Owned ordinary record', url, search: null, maxSteps: 10, maxDurationSeconds: 60, expiresAtMs: 61000 });
  const scope = await createWebSiteAuthorizer({ confirm: async () => true, current: () => true, now: () => clock })
    .authorize({ networkScope: network, resources: [{ url, type: 'document' }], automaticAssets: 'same-origin-bootstrap-v1', ordinaryInput: true });
  scope.claimRelay(); scope.freezeBootstrap(); const inputScope = createSiteInputScope(scope, network);
  const binding = { pageId: 'b'.repeat(48), documentId: 'c'.repeat(48), generation: 1, url };
  const form = { action: url + 'records', method: 'POST', enctype: 'application/x-www-form-urlencoded',
    fields: ['title', 'notes'], submitLabel: 'Save' };
  const rows = ['title', 'notes'].map((name, index) => ({ name, form, connected: true, text: 'OLD_FIELD_VALUE_NOT_READ',
    descriptor: { tag: index ? 'textarea' : 'input', type: index ? 'textarea' : 'text', label: 'Contact / ' + name,
      identity: JSON.stringify([name, name, null, -1]), sensitive: false, visible: true, enabled: true, editable: true } }));
  function fieldHandle(row) {
    let disposed = false;
    return { _row: row,
      async evaluate(fn, arg) {
        assert.equal(disposed, false, 'a disposed actual handle cannot be reused');
        await options.onEvaluate?.({ fn: fn.name, row, arg });
        if (fn.name === 'describeDraftField') return { ...row.descriptor, visible: row.connected && row.descriptor.visible };
        if (fn.name === 'draftValueMatches') return row.connected && row.text === arg;
        if (fn.name === 'sameSiteInputNode') return row.connected && arg._row === row;
        if (fn.name === 'sameSiteInputForm') return row.connected && arg._form === row.form;
        if (fn.name === 'belongsToInputForm') return row.connected && arg._form === row.form;
        if (fn.name === 'inputFormName') return row.name;
        assert.fail('unexpected field evaluation: ' + fn.name);
      },
      async evaluateHandle(fn) { assert(['inputForm', 'siteInputForm'].includes(fn.name));
        await options.onFormCapture?.(row); return formHandle(row.form); },
      async fill(text) { assert.equal(disposed, false); row.text = text; writes++; await options.onFill?.(row); },
      async dispose() { if (!disposed) { disposed = true; disposals++; } },
    };
  }
  function formHandle(target) {
    let disposed = false;
    const handle = { _form: target, asElement: () => target ? handle : null,
      evaluate: async fn => { assert.equal(disposed, false); assert.equal(fn.name, 'describeSiteForm'); return target && structuredClone(target); },
      dispose: async () => { if (!disposed) { disposed = true; disposals++; } } };
    return handle;
  }
  const page = { evaluate: async fn => { assert.equal(fn.name, 'hasSensitiveDraftDocument'); return sensitive; },
    locator: selector => { assert.equal(selector, 'input,textarea'); return { count: async () => rows.length,
      nth: index => ({ elementHandle: async () => fieldHandle(rows[index]) }) }; } };
  const readBinding = async () => closed ? null : { ...binding };
  const session = createSiteInputSession({ page, scope, networkScope: network, inputScope, readBinding,
    now: () => clock, relay: { diagnostics: () => ({ failure: null }), beginInput: () => ({}), endInput() {} } });
  const readerArgs = { inputSession: session, scope, networkScope: network, inputScope, page, readBinding,
    contract: { action: url + 'records', effect: 'create-record' } };
  const reader = options.reader === false ? null : createSiteFormReader(readerArgs);
  const fill = async (index, text) => {
    await session.capture({ snapshotRef: 'd'.repeat(48), expiresAtMs: Math.min(clock + 15000, 61000), binding: { ...binding },
      rows: rows.map((row, n) => ({ ref: n + 1, handle: fieldHandle(row), descriptor: { ...row.descriptor } })) });
    return session.fill({ snapshotRef: 'd'.repeat(48), ref: index + 1, text });
  };
  return { network, scope, inputScope, session, reader, readerArgs, form, rows, binding, fill, now: () => clock,
    writes: () => writes, disposals: () => disposals, setClock: value => { clock = value; }, sensitive: () => { sensitive = true; },
    changeDocument: () => { binding.documentId = 'e'.repeat(48); },
    close: async () => { closed = true; await reader?.dispose(); await session.dispose(); scope.revoke(); network.revoke(); } };
}
async function populate(h) { const a = await h.fill(1, 'Line one\nLine two'), b = await h.fill(0, 'Own title'); return [a, b]; }

test('real input-session provenance supplies only own verified edits in actual form order, not old values or receipt JSON', async () => {
  const h = await fixture();
  try {
    const results = await populate(h);
    const proof = takeSiteInputEvidence(results[1], { scope: h.scope, networkScope: h.network, inputScope: h.inputScope, now: h.now });
    assert(proof); assert(!JSON.stringify(proof).includes('Own title'));
    const transaction = await h.reader.readTransaction();
    assert.equal(transaction.formVersion, 2); assert.equal(transaction.action, url + 'records');
    assert.deepEqual(transaction.fields.map(row => row.name), ['title', 'notes']);
    assert.deepEqual(transaction.fields.map(row => row.text), ['Own title', 'Line one\nLine two']);
    assert(!JSON.stringify(transaction).includes('OLD_FIELD')); assert.equal(h.reader.diagnostics().retained, 2);
    assert.equal((await h.reader.readTransaction()).formIdentity, transaction.formIdentity);
    await h.fill(0, 'Revised title'); const revised = await h.reader.readTransaction();
    assert.equal(revised.formVersion, 3); assert.equal(revised.fields[0].text, 'Revised title');
    assert.equal(revised.formIdentity, transaction.formIdentity);
  } finally { await h.close(); }
});

test('the actual reader feeds the transaction kernel, with exactly one synthetic confirmation and no business proof', async () => {
  const h = await fixture(); let sends = 0, confirms = 0;
  try {
    await populate(h);
    const transaction = createSiteTransactionSession({ scope: h.scope, networkScope: h.network, inputScope: h.inputScope,
      current: () => true, now: h.now, readTransaction: h.reader.readTransaction,
      confirm: async preview => { confirms++; assert.equal(preview.fields[0].text, 'Own title'); return true; },
      send: async request => { sends++; assert.equal(request.body, 'title=Own+title&notes=Line+one%0ALine+two'); return { statusCode: 200, complete: true }; } });
    const preview = await transaction.prepare(), approval = await transaction.approve({ transactionId: preview.transactionId, revision: preview.revision });
    assert(approval); const receipt = await transaction.execute(approval);
    assert.equal(receipt.status, 'response-received'); assert.equal(receipt.goalVerified, false);
    assert.equal(confirms, 1); assert.equal(sends, 1); assert.equal(h.scope.canRequest(), false); transaction.cancel();
  } finally { await h.close(); }
});

test('no ledger retroactively captures old G1 writes, and no copied input session can claim provenance', async () => {
  const h = await fixture({ reader: false });
  try {
    assert.throws(() => createSiteFormReader({ ...h.readerArgs, inputSession: {} }), /site_form_denied/);
    await h.fill(0, 'Ordinary G1 text');
    assert.throws(() => createSiteFormReader(h.readerArgs), /site_form_denied/);
    assert.equal(claimSiteInputEdits(h.session, { scope: {}, networkScope: h.network, inputScope: h.inputScope }), null);
  } finally { await h.close(); }
});

test('claim is single-use and a form with an unedited ordinary field cannot import its existing value', async () => {
  const h = await fixture();
  try { assert.throws(() => createSiteFormReader(h.readerArgs), /site_form_denied/); await h.fill(0, 'Only one field');
    await assert.rejects(h.reader.readTransaction(), /site_form_denied/); assert.equal(h.reader.diagnostics().retained, 0);
  } finally { await h.close(); }
});

const changes = {
  'changed value': h => { h.rows[0].text = 'site changed it'; },
  'detached node': h => { h.rows[0].connected = false; },
  'replacement node': h => { h.rows[0].connected = false; h.rows[0] = { ...h.rows[0], connected: true }; },
  'new document': h => { h.changeDocument(); },
  'readonly': h => { h.rows[0].descriptor.editable = false; },
  'new label': h => { h.rows[0].descriptor.label = 'Other'; },
  'changed field name': h => { h.rows[0].name = 'other'; },
  'wrong form': h => { h.rows[0].form = { ...h.form }; },
  'all fields reparented before first read': h => { const other = { ...h.form }; for (const row of h.rows) row.form = other; },
  'changed endpoint': h => { h.form.action = url + 'other'; },
  'changed method': h => { h.form.method = 'GET'; },
  'changed encoding': h => { h.form.enctype = 'multipart/form-data'; },
  'unknown or hidden control': h => { h.form.fields.push('hidden'); },
  'duplicate control': h => { h.form.fields[1] = 'title'; },
  'payment submitter': h => { h.form.submitLabel = 'Pay'; },
  'account submitter': h => { h.form.submitLabel = 'Account'; },
  'sensitive document': h => { h.sensitive(); },
  'input revoked': h => { h.inputScope.revoke(); },
  'scope revoked': h => { h.scope.revoke(); },
};
for (const [name, change] of Object.entries(changes)) test('form source refuses ' + name + ' without disclosing or sending values', async () => {
  const h = await fixture();
  try { await populate(h); change(h); await assert.rejects(h.reader.readTransaction(), /site_form_denied/);
    assert.equal(h.reader.diagnostics().retained, 0); assert(!JSON.stringify(h.reader.diagnostics()).includes('title'));
  } finally { await h.close(); }
});

test('form/node/button changes after the first read invalidate the pinned form identity', async () => {
  for (const mode of ['button', 'form']) {
    const h = await fixture();
    try { await populate(h); await h.reader.readTransaction();
      if (mode === 'button') h.form.submitLabel = 'Submit'; else for (const row of h.rows) row.form = { ...h.form };
      await assert.rejects(h.reader.readTransaction(), /site_form_denied/); assert.equal(h.reader.diagnostics().retained, 0);
    } finally { await h.close(); }
  }
});

test('change during a reader pass is rejected by the second actual-handle checks', async () => {
  let change = false, matches = 0;
  const h = await fixture({ onEvaluate: ({ fn, row }) => {
    if (change && fn === 'draftValueMatches' && ++matches === 3) row.text = 'changed during read';
  } });
  try { await populate(h); change = true; await assert.rejects(h.reader.readTransaction(), /site_form_denied/); }
  finally { await h.close(); }
});

test('a cancelled reader keeps its unresolved read busy and never returns late own text', async () => {
  const entered = deferred(), finish = deferred(); let block = false;
  const h = await fixture({ onEvaluate: async ({ fn }) => { if (block && fn === 'describeDraftField') { entered.resolve(); await finish.promise; } } });
  try { await populate(h); block = true; const controller = new AbortController();
    const pending = h.reader.readTransaction({ signal: controller.signal }); await entered.promise;
    controller.abort(); h.inputScope.revoke(); assert.equal(h.reader.diagnostics().busy, true);
    assert.equal(h.reader.diagnostics().retained, 0);
    finish.resolve(); await assert.rejects(pending, /site_form_denied/); assert.equal(h.reader.diagnostics().busy, false);
  } finally { finish.resolve(); await h.close(); }
});

test('ordinary input is excluded while a provenance read holds actual handles', async () => {
  const entered = deferred(), finish = deferred(); let block = false;
  const h = await fixture({ onEvaluate: async ({ fn }) => { if (block && fn === 'describeDraftField') { entered.resolve(); await finish.promise; } } });
  try { await populate(h); block = true; const pending = h.reader.readTransaction(); await entered.promise;
    await assert.rejects(h.session.fill({ snapshotRef: 'd'.repeat(48), ref: 1, text: 'unexpected' }), /site_input_denied/);
    finish.resolve(); await pending; assert.equal(h.writes(), 2);
  } finally { finish.resolve(); await h.close(); }
});

test('failed actual input cannot enter the provenance ledger', async () => {
  const h = await fixture({ onFill: row => { row.text = 'different'; } });
  try { await assert.rejects(h.fill(0, 'not actually retained'), /site_input_uncertain/);
    assert.equal(h.reader.diagnostics().retained, 0); await assert.rejects(h.reader.readTransaction(), /site_form_denied/);
  } finally { await h.close(); }
});

test('a field reparented by its input event cannot enter the verified source ledger', async () => {
  const h = await fixture({ onFill: row => { row.form = { ...row.form }; } });
  try { await assert.rejects(h.fill(0, 'Own text'), /site_input_uncertain/);
    assert.equal(h.reader.diagnostics().retained, 0); await assert.rejects(h.reader.readTransaction(), /site_form_denied/);
  } finally { await h.close(); }
});

test('a signal cancelled before reading immediately drops retained own text', async () => {
  const h = await fixture();
  try { await populate(h); const controller = new AbortController(); controller.abort();
    await assert.rejects(h.reader.readTransaction({ signal: controller.signal }), /site_form_denied/);
    assert.equal(h.reader.diagnostics().retained, 0); assert.equal(h.reader.diagnostics().closed, true);
  } finally { await h.close(); }
});

test('a rejected provenance session cannot attempt further native input', async () => {
  const h = await fixture();
  try { await populate(h); h.rows[0].text = 'changed'; await assert.rejects(h.reader.readTransaction(), /site_form_denied/);
    const count = h.writes(); await assert.rejects(h.fill(0, 'must never reach native input'), /site_input_denied/);
    assert.equal(h.writes(), count);
  } finally { await h.close(); }
});

test('an unresolved form-handle capture cannot carry an expired field reference into actual input', async () => {
  let h;
  h = await fixture({ onFormCapture: () => { h.setClock(16000); } });
  try { await assert.rejects(h.fill(0, 'stale reference'), /site_input_denied/);
    assert.equal(h.writes(), 0); assert.equal(h.reader.diagnostics().retained, 0);
  } finally { await h.close(); }
});
