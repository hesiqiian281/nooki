'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { createWebSiteAuthorizer } = require('./computer-web-site-scope');
const { createWebModelAuthorizer } = require('./computer-web-model-scope');
const { createWebSiteObserver, takeSiteObservation } = require('./computer-web-site-observer');
const { semanticPacket, createWebCoordinator } = require('./computer-web-coordinator');
const url = 'https://example.com/';
const recipient = { configured: true, recipient: 'https://model.provider.org', model: 'synthetic', revision: 'a'.repeat(64) };
async function fixture(options = {}) {
  let clock = 1000, sameDocument = true, sensitive = false, released = 0;
  const page = new EventEmitter(), frame = {};
  const network = await createWebRequestAuthorizer({ now: () => clock, current: () => true, confirm: async () => true })
    .authorize({ requestId: 'a'.repeat(48), task: '观察动态页面', url, search: null, maxSteps: 4, maxDurationSeconds: 60, expiresAtMs: 61000 });
  const scope = await createWebSiteAuthorizer({ now: () => clock, current: () => true, confirm: async () => true })
    .authorize({ networkScope: network, resources: [{ url, type: 'document' }], automaticAssets: 'same-origin-bootstrap-v1' });
  const handle = descriptor => ({ evaluate: async () => { await options.duringRead?.(page, frame); return structuredClone(descriptor); }, dispose: async () => { released++; } });
  const descriptors = options.rows || [{ kind: 'link', label: 'Guide', href: url, visible: true, disabled: false, sensitive: false }];
  page.mainFrame = () => frame; page.url = () => url; page.frames = () => [frame]; page.isClosed = () => false;
  page.evaluate = async fn => { assert.equal(fn.name, options.includeFields ? 'hasSensitiveDraftDocument' : 'hasSensitiveDocument'); return sensitive; };
  page.locator = selector => {
    if (selector === 'html') return { elementHandle: async () => ({ evaluate: async () => sameDocument, dispose: async () => { released++; } }) };
    assert(['a[href]', 'input,textarea'].includes(selector));
    const rows = selector === 'a[href]' ? descriptors : options.fields || [];
    return { count: async () => rows.length, nth: index => ({ elementHandle: async () => handle(rows[index]) }) };
  };
  let actual = recipient;
  const authorizer = createWebModelAuthorizer({ now: () => clock, current: () => true, readRecipient: () => actual, confirm: async () => true });
  const model = await authorizer.authorize({ requestId: 'a'.repeat(48), networkScope: network, siteScope: scope,
    ...(options.includeFields ? { siteFields: options.fieldConsent !== false } : {}), recipient });
  if (options.includeFields && options.freeze !== false) { assert(scope.claimRelay()); assert(scope.freezeBootstrap()); }
  const observer = await createWebSiteObserver({ page, scope, networkScope: network, includeFields: options.includeFields || false, now: () => clock });
  return { scope, network, observer, model, page, frame, now: () => clock, released: () => released,
    setClock: n => { clock = n; }, changeDocument: () => { sameDocument = false; },
    sensitive: () => { sensitive = true; }, changeRecipient: () => { actual = { ...recipient, revision: 'b'.repeat(64) }; },
    close: async () => { await observer.dispose(); scope.revoke(); } };
}
test('site reader mints bounded single-use same-session observations and releases remote handles', async () => {
  const f = await fixture();
  try {
    const first = await f.observer.navigation(), ledger = new Map();
    const binding = { networkScope: f.network, siteScope: f.scope, modelScope: f.model, now: f.now, expiresAtMs: 61000, ledger };
    assert.equal(semanticPacket(first, 'web_navigate', { ...binding, requestId: 'b'.repeat(48) }).hostReceipt.kind, 'document_loaded');
    const observed = await f.observer.observe(); assert.equal(f.released(), 1);
    const packet = semanticPacket(observed, 'web_observe', { ...binding, requestId: 'c'.repeat(48) });
    assert.deepEqual(packet.elements, [{ ref: 1, kind: 'link', name: 'Guide' }]);
    assert(!JSON.stringify(packet).includes('actionAvailable'));
    assert.equal(packet.fieldValues, undefined); assert.equal(packet.publicContent, undefined);
    assert.throws(() => semanticPacket(observed, 'web_observe', { ...binding, requestId: 'd'.repeat(48) }));
    assert.equal(takeSiteObservation({ ...observed, evidence: {} }, { scope: f.scope, networkScope: f.network, now: f.now }), null);
    assert.equal(typeof f.observer.consume, 'undefined');
  } finally { await f.close(); }
});

const field = (patch = {}) => ({ tag: 'input', type: 'text', label: 'Contact / Name', identity: '["owned-name"]',
  sensitive: false, visible: true, enabled: true, editable: true, ...patch });
test('frozen field observation uses grouped ordinary labels only and the explicit field upload grant', async () => {
  const f = await fixture({ includeFields: true, fields: [field(), field({ label: 'Message', tag: 'textarea', type: 'textarea' }),
    field({ label: 'Hidden', visible: false }), field({ label: 'Readonly', editable: false }),
    field({ label: 'Sensitive', sensitive: true }), field({ label: 'Email', type: 'email' }),
    field({ label: 'Duplicate' }), field({ label: 'Duplicate' })] });
  try {
    const observed = await f.observer.observe();
    assert(observed.elements.every(row => row.actionAvailable === false));
    const packet = semanticPacket(observed, 'web_observe', { networkScope: f.network, siteScope: f.scope,
      modelScope: f.model, expiresAtMs: 61000, now: f.now, ledger: new Map(), requestId: 'c'.repeat(48) });
    assert.deepEqual(packet.elements, [{ ref: 1, kind: 'link', name: 'Guide' },
      { ref: 2, kind: 'field', name: 'Contact / Name' }, { ref: 3, kind: 'field', name: 'Message' }]);
    assert.equal(JSON.stringify(packet).includes('owned-name'), false);
    assert.equal(f.released(), 9);
  } finally { await f.close(); }
});
test('changed field identity and document during the two fixed reads discard the whole observation', async () => {
  let reads = 0;
  const changing = field();
  const f = await fixture({ includeFields: true, rows: [], fields: [changing],
    duringRead: () => { if (++reads === 2) changing.identity = '["replacement"]'; } });
  try { await assert.rejects(f.observer.observe(), /site_document_changed/); assert.equal(f.released(), 1); }
  finally { await f.close(); }
});
for (const mode of ['unfrozen', 'no-field-consent', 'over-limit', 'superseded']) test('field observation refuses ' + mode, async () => {
  const f = await fixture({ includeFields: true, freeze: mode !== 'unfrozen', fieldConsent: mode !== 'no-field-consent',
    fields: mode === 'over-limit' ? Array.from({ length: 60 }, () => field()) : [field()] });
  try {
    if (['unfrozen', 'over-limit'].includes(mode)) await assert.rejects(f.observer.observe());
    else {
      const observed = await f.observer.observe();
      if (mode === 'superseded') await f.observer.observe();
      assert.throws(() => semanticPacket(observed, 'web_observe', { networkScope: f.network, siteScope: f.scope,
        modelScope: f.model, expiresAtMs: 61000, now: f.now, ledger: new Map(), requestId: 'c'.repeat(48) }));
    }
  } finally { await f.close(); }
});
for (const mode of ['root-replaced', 'navigation', 'sensitive', 'expired', 'revoked']) test('site observation stops on ' + mode, async () => {
  const f = await fixture();
  try {
    if (mode === 'root-replaced') f.changeDocument();
    if (mode === 'navigation') f.page.emit('framenavigated', f.frame);
    if (mode === 'sensitive') f.sensitive();
    if (mode === 'expired') f.setClock(61001);
    if (mode === 'revoked') f.scope.revoke();
    await assert.rejects(f.observer.observe());
  } finally { await f.close(); }
});
test('navigation during element read rejects all metadata and releases every handle', async () => {
  const f = await fixture({ duringRead: (page, frame) => page.emit('framenavigated', frame) });
  try { await assert.rejects(f.observer.observe()); assert.equal(f.released(), 1); } finally { await f.close(); }
});
test('ambiguous, hidden, sensitive and off-origin links are not uploaded', async () => {
  const base = { kind: 'link', label: 'Guide', href: url, visible: true, disabled: false, sensitive: false };
  const f = await fixture({ rows: [base, { ...base }, { ...base, label: 'Hidden', visible: false },
    { ...base, label: 'Other', href: 'https://other.com/' }, { ...base, label: 'Password', sensitive: true }] });
  try {
    const observed = await f.observer.observe();
    const packet = semanticPacket(observed, 'web_observe', { networkScope: f.network, siteScope: f.scope,
      modelScope: f.model, now: f.now, expiresAtMs: 61000, ledger: new Map(), requestId: 'c'.repeat(48) });
    assert.deepEqual(packet.elements, []); assert.equal(f.released(), 5);
  } finally { await f.close(); }
});
test('site scope cannot be cloned, mixed with public content, paired with another parent or survive recipient change', async () => {
  const f = await fixture();
  try {
    for (const siteScope of [true, { ...f.scope }, f.network]) {
      const a = createWebModelAuthorizer({ now: f.now, current: () => true, readRecipient: () => recipient, confirm: async () => { throw Error('must not confirm forged scope'); } });
      assert.equal(await a.authorize({ requestId: 'a'.repeat(48), networkScope: f.network, siteScope, recipient }), null);
    }
    assert.equal(f.model.allowsSiteObservation(f.scope), true); f.changeRecipient();
    assert.equal(f.model.allowsSiteObservation(f.scope), false);
  } finally { await f.close(); }
});

test('actual coordinator bridge pins dynamic mode, verifies document before permits and validates host facts', async () => {
  const f = await fixture(), packets = []; let start, index = 0, verified = 0;
  const events = [
    { requestId: 'b'.repeat(48), kind: 'permit', sequence: 1, tool: '', args: {}, generation: 1, thinking: '' },
    { requestId: 'c'.repeat(48), kind: 'tool', sequence: 2, tool: 'web_observe', args: {}, generation: 1, thinking: '' },
    { requestId: 'd'.repeat(48), kind: 'permit', sequence: 2, tool: '', args: {}, generation: 1, thinking: '' },
  ];
  const coordinator = createWebCoordinator({ now: f.now,
    getBackend: () => ({ origin: 'http://127.0.0.1:12345', token: 'synthetic-token', epoch: 'synthetic' }),
    fetchImpl: async (url, options) => {
      const operation = url.split('/').at(-1), body = options.body && JSON.parse(options.body); let result;
      if (operation === 'recipient') result = { ok: true, recipient };
      else if (operation === 'start') { start = body; assert.equal(body.siteObservation, true); result = { ok: true }; }
      else if (operation === 'respond') { if (body.result.hostReceipt) packets.push(body.result); result = { ok: true }; }
      else if (operation === 'next' && index < events.length) result = { ok: true, known: true, settling: true, event: events[index++], result: null };
      else if (operation === 'next') {
        const plan = { goal: start.task, route: 'browser-semantic', planRevision: 1, missingInformation: [], nextDecision: 'finish',
          subgoals: [{ id: 'load', title: 'Load', tool: 'web_navigate', successCriteria: 'document_loaded' },
            { id: 'see', title: 'Observe', tool: 'web_observe', successCriteria: 'observation_available' }] };
        const facts = [start.initial.hostReceipt, packets[0].hostReceipt];
        result = { ok: true, known: true, settling: false, event: null, result: { ok: true, coordination: {
          version: 1, outcome: 'partial', goalVerified: false, plan, facts,
          subgoals: plan.subgoals.map((row, i) => ({ id: row.id, evidenceRefs: [facts[i].ref] })) } } };
      } else throw Error('unexpected operation');
      return new Response(JSON.stringify(result));
    } });
  try {
    const result = await coordinator.run({ request: { task: '观察动态页面', maxSteps: 4, maxDurationSeconds: 60 },
      requestId: 'a'.repeat(48), networkScope: f.network, siteScope: f.scope, modelScope: f.model, recipient,
      initial: await f.observer.navigation(), signal: new AbortController().signal, expiresAtMs: 61000,
      invoke: async call => { assert.equal(call.tool, 'web_observe'); return f.observer.observe(); },
      verifyDocument: async () => { verified++; return f.observer.verify(); } });
    assert(result.ok); assert.equal(result.goalVerified, false); assert.equal(verified, 3);
    assert.equal(result.coordination.subgoals[1].status, 'observation_available'); assert.equal(coordinator.isBusy(), false);
    assert.equal(packets[0].elements[0].name, 'Guide');
  } finally { await f.close(); }
});
