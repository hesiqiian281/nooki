'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocalAgentAppConfirmation: create } = require('./local-agent-app-confirmation');
const { createLocalAgentCandidate } = require('./local-agent-candidate');
const path = require('node:path');

const proposal = () => ({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture', lifetimeMs: 30000,
  localSteps: 1, modelSlots: 2, recipient: { kind: 'text-metadata', origin: 'https://model.invalid',
    model: 'synthetic', revision: 'a'.repeat(64) } });
function harness() {
  let alive = true, authorized = true, resolve, payload, calls = 0;
  const pending = new Promise(done => { resolve = done; });
  const window = { isDestroyed: () => !alive };
  const dialog = { showMessageBox: (owner, options) => { assert.equal(owner, window); calls++; payload = options; return pending; } };
  const controller = new AbortController();
  const adapter = create({ enabled: true, window, dialog, current: () => authorized });
  return { adapter, controller, resolve, get payload() { return payload; }, get calls() { return calls; },
    destroy: () => { alive = false; }, revoke: () => { authorized = false; } };
}
test('disabled confirmation does not access native dialog or host ports', () => {
  assert.deepEqual(create({ get dialog() { throw Error('unexpected'); } }), { enabled: false, code: 'disabled' });
});
for (const [nativeResponse, parentResponse] of [[0, 1], [1, 0]]) test('fixed button order maps safely: ' + nativeResponse, async () => {
  const h = harness(), result = h.adapter.confirm(proposal(), { signal: h.controller.signal });
  assert.deepEqual(h.payload.buttons, ['取消', '允许本次']); assert.equal(h.payload.defaultId, 0); assert.equal(h.payload.cancelId, 0);
  assert.match(h.payload.detail, /https:\/\/model\.invalid/); assert.match(h.payload.detail, /最多读取1次、模型调用2次/);
  h.resolve({ response: nativeResponse, checkboxChecked: false }); assert.deepEqual(await result, { response: parentResponse });
});
for (const stop of ['abort', 'destroy', 'context_changed']) test('late approval cannot survive ' + stop, async () => {
  const h = harness(), result = h.adapter.confirm(proposal(), { signal: h.controller.signal });
  let settled = false; result.then(() => { settled = true; });
  if (stop === 'abort') h.controller.abort(); else if (stop === 'destroy') h.destroy(); else h.revoke();
  await Promise.resolve(); assert.equal(settled, false); // A native dialog still open is not settled.
  h.resolve({ response: 1 }); assert.deepEqual(await result, { response: 1 });
});
test('already aborted or invalid proposal never opens a dialog', async () => {
  const h = harness(); h.controller.abort();
  assert.deepEqual(await h.adapter.confirm(proposal(), { signal: h.controller.signal }), { response: 1 });
  const invalid = proposal(); invalid.recipient.origin = 'https://model.invalid\nInjected';
  await assert.rejects(h.adapter.confirm(invalid, { signal: h.controller.signal }), /proposal_invalid/);
  assert.equal(h.calls, 0);
});
for (const response of [-1, 2, '1', null]) test('unknown native response fails closed: ' + response, async () => {
  const h = harness(), result = h.adapter.confirm(proposal(), { signal: h.controller.signal });
  h.resolve({ response }); await assert.rejects(result, /result_invalid/);
});
test('candidate parent keeps the real pending confirmation busy after cancellation', async () => {
  const h = harness(), root = path.resolve(__dirname, '..');
  const state = { frame: {}, backend: {}, recipient: proposal().recipient, policyRevision: 'p1', networkRevision: 'n1',
    locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const host = { getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }),
    getContext: () => state, confirm: h.adapter.confirm, subscribeSafety: () => () => {} };
  const candidate = createLocalAgentCandidate({ enabled: true, host });
  const start = candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' });
  assert.equal(h.calls, 1); candidate.parents.cancel();
  assert.equal((await start).code, 'cancelled'); assert.equal(candidate.parents.status().phase, 'cleanup_pending');
  h.resolve({ response: 1 }); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(candidate.parents.status().phase, 'closed'); assert.equal(candidate.parents.status().code, 'cancelled');
  candidate.parents.close();
});
