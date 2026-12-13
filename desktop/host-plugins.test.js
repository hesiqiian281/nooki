'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { projectHostPlugins, MAX_ROWS } = require('./daily-dsh/host-plugins.cjs');

const row = (id, name) => ({ id, name });
const entry = (id, name, enabled, fiberPhase) => ({ entryId: 'include:' + id, moduleName: name, enabled, fiberPhase });

test('projects enabled bit and fiber phase for every root mount, in row order', () => {
  const rows = [row('timer', 'cordis-plugin-timer'), row('chat', 'dsh-client-ui-chat')];
  const out = projectHostPlugins({ rows, snapshot: { entries: [entry('chat', 'dsh-client-ui-chat', true, 'active'), entry('timer', 'cordis-plugin-timer', false, null)] } });
  assert.deepEqual(out, [
    { entryId: 'timer', moduleName: 'cordis-plugin-timer', enabled: false, fiberPhase: null },
    { entryId: 'chat', moduleName: 'dsh-client-ui-chat', enabled: true, fiberPhase: 'active' },
  ]);
  assert(Object.isFrozen(out) && Object.isFrozen(out[0]));
});

test('keeps a failed phase visible instead of hiding the plugin', () => {
  const out = projectHostPlugins({ rows: [row('a', 'dsh-a')], snapshot: { entries: [entry('a', 'dsh-a', true, 'failed')] } });
  assert.deepEqual(out, [{ entryId: 'a', moduleName: 'dsh-a', enabled: true, fiberPhase: 'failed' }]);
});

test('ignores entries that are not the root include mounts', () => {
  const rows = [row('a', 'dsh-a')];
  const snapshot = { entries: [
    { entryId: 'a:0', moduleName: 'dsh-a', enabled: true, fiberPhase: 'active' },
    { entryId: 'include:b', moduleName: 'dsh-b', enabled: true, fiberPhase: 'active' },
    entry('a', 'dsh-a', true, 'pending'),
  ] };
  assert.deepEqual(projectHostPlugins({ rows, snapshot }), [{ entryId: 'a', moduleName: 'dsh-a', enabled: true, fiberPhase: 'pending' }]);
});

test('rejects the whole snapshot on any identity, enable-bit or phase violation', () => {
  const rows = [row('a', 'dsh-a'), row('b', 'dsh-b')];
  const ok = [entry('a', 'dsh-a', true, 'active'), entry('b', 'dsh-b', false, null)];
  assert.equal(projectHostPlugins({ rows, snapshot: { entries: ok } }).length, 2);
  const cases = {
    duplicate: [entry('a', 'dsh-a', true, 'active'), entry('a', 'dsh-a', true, 'active'), entry('b', 'dsh-b', true, null)],
    moduleName: [entry('a', 'dsh-other', true, 'active'), entry('b', 'dsh-b', true, null)],
    enabledNotBoolean: [entry('a', 'dsh-a', 'true', 'active'), entry('b', 'dsh-b', true, null)],
    enabledMissing: [{ entryId: 'include:a', moduleName: 'dsh-a', fiberPhase: 'active' }, entry('b', 'dsh-b', true, null)],
    unknownPhase: [entry('a', 'dsh-a', true, 'ready'), entry('b', 'dsh-b', true, null)],
    missingRow: [entry('a', 'dsh-a', true, 'active')],
  };
  for (const [name, entries] of Object.entries(cases)) {
    assert.equal(projectHostPlugins({ rows, snapshot: { entries } }), null, name);
  }
});

test('rejects empty, oversized, duplicate-id and malformed inputs instead of guessing', () => {
  const snapshot = { entries: [] };
  assert.equal(projectHostPlugins({ rows: [], snapshot }), null);
  assert.equal(projectHostPlugins({ rows: [row('a', 'dsh-a')], snapshot }), null);
  assert.equal(projectHostPlugins({ rows: [row('a', 'dsh-a'), row('a', 'dsh-a')], snapshot }), null);
  assert.equal(projectHostPlugins({ rows: [{ id: '', name: 'x' }], snapshot }), null);
  assert.equal(projectHostPlugins({ rows: [{ id: 'a' }], snapshot }), null);
  assert.equal(projectHostPlugins({ rows: null, snapshot }), null);
  assert.equal(projectHostPlugins({ rows: [row('a', 'dsh-a')], snapshot: null }), null);
  assert.equal(projectHostPlugins({}), null);
  assert.equal(projectHostPlugins(), null);
  const tooMany = Array.from({ length: MAX_ROWS + 1 }, (_, i) => row('r' + i, 'dsh-r' + i));
  assert.equal(projectHostPlugins({ rows: tooMany, snapshot }), null);
  const many = Array.from({ length: MAX_ROWS }, (_, i) => row('r' + i, 'dsh-r' + i));
  const manySnapshot = { entries: many.map(r => entry(r.id, r.name, true, 'active')) };
  assert.equal(projectHostPlugins({ rows: many, snapshot: manySnapshot }).length, MAX_ROWS);
});

test('a throwing snapshot yields null, never a partial list', () => {
  const rows = [row('a', 'dsh-a')];
  const hostile = { get entries() { throw Error('synthetic_throw'); } };
  assert.equal(projectHostPlugins({ rows, snapshot: hostile }), null);
});
