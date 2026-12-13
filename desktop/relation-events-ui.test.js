'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../ui/relation-events');
function fixture(response) {
  const nodes = new Map();
  function node() {
    return { value: '', checked: false, disabled: false, textContent: '', children: [], listeners: {},
      addEventListener(name, callback) { this.listeners[name] = callback; },
      replaceChildren(...values) { this.children = values; }, append(...values) { this.children.push(...values); },
      querySelectorAll() { return [...nodes.values()]; } };
  }
  const $ = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  const document = { getElementById: $, createElement: node };
  const state = { personaId: 'p_12345678', mode: 'hybrid', busy: false, sources: [{ message_id: 'a'.repeat(32), content: '请不要叫我昵称' }],
    relationship: { enabled: true, growth_revision: 1, relation_events: [] } };
  const sent = [];
  const api = { relationEvent: async value => { sent.push(value); return response || { ok: false, error: '未确认保存' }; },
    relationEvents: async () => ({ ok: false, error: '日志网络错误' }) };
  const editor = create(document, api);
  editor.bind({ context: () => state, busy: value => { state.busy = value; }, accept: value => { state.relationship = value; } });
  editor.render(state.relationship);
  return { $, state, sent, api, editor };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
function fill($) {
  $('relation-event-source').value = 'a'.repeat(32);
  $('relation-event-source').listeners.change();
  $('relation-event-kind').value = 'boundary';
  $('relation-event-reason').value = '本人确认边界';
  $('relation-event-confirmed').checked = true;
}
test('event UI freezes current role/revision; failure preserves form and unlocks controls', async () => {
  const { $, sent, state } = fixture();
  fill($);
  $('relation-event-submit').listeners.click();
  await settle();
  assert.equal(sent[0].personaId, 'p_12345678');
  assert.equal(sent[0].revision, 1);
  assert.equal(sent[0].confirmed, true);
  assert.equal(state.relationship.growth_revision, 1);
  assert.equal(state.busy, false);
  assert.equal($('relation-event-submit').disabled, false);
  assert.equal($('relation-event-quote').value, '请不要叫我昵称');
  assert.equal($('relation-event-status').textContent, '未确认保存');
});
test('pending event blocks second submission and role-source form resets on role change', async () => {
  const { $, sent, state, api, editor } = fixture();
  let resolve;
  api.relationEvent = value => { sent.push(value); return new Promise(done => { resolve = done; }); };
  fill($);
  $('relation-event-submit').listeners.click();
  $('relation-event-submit').listeners.click();
  assert.equal(sent.length, 1);
  assert.equal(state.busy, true);
  resolve({ ok: true, relationship: { ...state.relationship, growth_revision: 2 } });
  await settle();
  assert.equal(state.relationship.growth_revision, 2);
  assert.equal($('relation-event-confirmed').checked, false);
  state.personaId = 'p_87654321'; state.sources = [];
  editor.render(state.relationship);
  assert.equal($('relation-event-quote').value, '');
  assert.equal($('relation-event-reason').value, '');
});
test('failed event-log read does not leave disabled controls or silently retry', async () => {
  const { $, state, api } = fixture();
  let reads = 0;
  api.relationEvents = async () => { reads++; throw new Error('暂时断线'); };
  await $('relation-events-refresh').listeners.click();
  assert.equal(reads, 1);
  assert.equal(state.busy, false);
  assert.equal($('relation-events-refresh').disabled, false);
  assert.equal($('relation-event-status').textContent, '暂时断线');
});
