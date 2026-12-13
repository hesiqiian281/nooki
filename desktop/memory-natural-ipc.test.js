'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerMemoryRelationIpc } = require('./ipc-memory-relation');
const memoryPolicy = require('./memory-policy');

test('natural confirmation accepts only trusted, exact, scoped input', async () => {
  const handlers = new Map(), calls = [];
  registerMemoryRelationIpc({ handle: (name, fn) => handlers.set(name, fn) }, {
    isTrustedMainFrame: event => event.trusted, memoryPolicy,
    relationEventPolicy: {}, stageProfileIO: {},
    requestApi: (...args) => { calls.push(args); return { ok: true }; },
  });
  const handler = handlers.get('memory:natural-respond');
  const payload = { personaId: 'p_12345678', proposalId: 'a'.repeat(32), confirmed: true };
  assert.equal((await handler({ trusted: false }, payload)).ok, false);
  for (const invalid of [{ ...payload, confirmed: 'true' }, { ...payload, proposalId: '../x' },
    { ...payload, personaId: 'other' }, { ...payload, text: 'replacement' }]) {
    assert.equal((await handler({ trusted: true }, invalid)).ok, false);
  }
  assert.equal(calls.length, 0);
  await handler({ trusted: true }, payload);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    persona_id: payload.personaId, proposal_id: payload.proposalId, confirmed: true,
  });
});
