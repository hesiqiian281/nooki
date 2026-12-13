'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createModel } = require('../ui/stage-profile-editor');
const A = 'p_12345678';
const B = 'p_87654321';
const clone = value => JSON.parse(JSON.stringify(value));
const profile = () => ({ version: 1, enabled: false, style_id: 'original', relationship_kind: 'friendship',
  active_stage: 'low', stages: { low: { tone: '' }, medium: { tone: '' }, high: { tone: '' } } });
function fixture(confirm = () => true) {
  const stored = { [A]: profile(), [B]: profile() };
  const calls = [];
  const view = id => ({ ok: true, persona_id: id, persona_name: id, revision: '1'.repeat(64), profile: clone(stored[id]), warnings: [] });
  const api = {
    stageProfile: async id => { calls.push(['load', id]); return view(id); },
    saveStageProfile: async value => { calls.push(['save', clone(value)]); stored[value.personaId] = clone(value.profile); return view(value.personaId); },
    previewStageProfile: async value => { calls.push(['preview', clone(value)]); return { ok: true, combined: '规则预览', model_called: false }; },
    stageExample: async () => { calls.push(['example']); return { ok: true, profile: { ...profile(), style_id: 'tsundere' } }; },
    importStageProfile: async () => { calls.push(['import']); return { ok: true, profile: { ...profile(), active_stage: 'high' } }; },
    exportStageProfile: async id => { calls.push(['export', id]); return { ok: true }; },
  };
  return { model: createModel(api, confirm), api, calls, stored };
}
function edit(model) {
  const draft = clone(model.state.draft);
  draft.enabled = true;
  draft.stages.low.tone = '修改过的口吻';
  model.edit(draft);
  return draft;
}

test('role edit is a separate deep copy and saves only selected id/profile/revision', async () => {
  const { model, calls, stored } = fixture();
  await model.load(A);
  const draft = edit(model);
  draft.stages.low.tone = '不能从外面修改';
  assert.equal(model.state.draft.stages.low.tone, '修改过的口吻');
  assert.equal(stored[A].enabled, false);
  assert.equal(model.state.saved.enabled, false);
  await model.save();
  const payload = calls.find(row => row[0] === 'save')[1];
  assert.deepEqual(Object.keys(payload).sort(), ['personaId', 'profile', 'revision']);
  assert.equal(payload.personaId, A);
  assert.equal(payload.revision, '1'.repeat(64));
  assert.equal(stored[B].enabled, false);
  assert.equal(model.state.dirty, false);
});

test('canceled role switch retains unsaved draft and does not fetch another role', async () => {
  const { model, calls } = fixture(() => false);
  await model.load(A);
  edit(model);
  assert.equal(await model.load(B), false);
  assert.equal(model.state.roleId, A);
  assert.equal(model.state.dirty, true);
  assert.equal(calls.filter(row => row[0] === 'load').length, 1);
});

test('failed role switch retains original draft and identity after confirmation', async () => {
  const { model, api } = fixture();
  await model.load(A);
  edit(model);
  api.stageProfile = async () => ({ ok: false, error: '无法读取' });
  await assert.rejects(model.load(B), /无法读取/);
  assert.equal(model.state.roleId, A);
  assert.equal(model.state.dirty, true);
  assert.equal(model.state.busy, false);
});

test('conflict or disk failure preserves edits/revision and allows explicit reload', async () => {
  const { model, api, stored } = fixture();
  await model.load(A);
  edit(model);
  const before = clone(model.state.draft);
  api.saveStageProfile = async () => ({ ok: false, error: '已被其他编辑修改' });
  await assert.rejects(model.save(), /其他编辑/);
  assert.deepEqual(model.state.draft, before);
  assert.equal(model.state.dirty, true);
  assert.equal(model.state.revision, '1'.repeat(64));
  assert.equal(model.state.busy, false);
  stored[A].style_id = 'calm';
  await model.load(A, true);
  assert.equal(model.state.draft.style_id, 'calm');
  assert.equal(model.state.dirty, false);
});

test('pending save blocks edit/switch/preview/second save until completion', async () => {
  const { model, api, calls } = fixture();
  await model.load(A);
  edit(model);
  let resolve;
  api.saveStageProfile = () => new Promise(done => { resolve = done; });
  const pending = model.save();
  assert.equal(model.state.busy, true);
  assert.equal(model.edit(profile()), false);
  assert.equal(await model.load(B), false);
  assert.equal(await model.preview('hybrid'), false);
  assert.equal(await model.save(), false);
  assert.equal(await model.export(), false);
  resolve({ ok: true, persona_id: A, persona_name: 'A', revision: '2'.repeat(64), profile: model.state.draft });
  await pending;
  assert.equal(model.state.busy, false);
  assert.equal(model.state.revision, '2'.repeat(64));
  assert.equal(calls.length, 1);
});

test('preview edits a selected tab without changing active stage or writing storage', async () => {
  const { model, calls, stored } = fixture();
  await model.load(A);
  model.state.tab = 'high';
  edit(model);
  await model.preview('companion');
  const request = calls.find(row => row[0] === 'preview')[1];
  assert.equal(request.stage, 'high');
  assert.equal(request.profile.active_stage, 'low');
  assert.equal(model.state.preview.model_called, false);
  assert.equal(model.state.dirty, true);
  assert.equal(stored[A].enabled, false);
  assert.equal(calls.some(row => row[0] === 'save'), false);
});

test('import and example affect only draft and default example remains disabled', async () => {
  const { model, stored, calls } = fixture();
  await model.load(A);
  await model.fill('import');
  assert.equal(model.state.draft.active_stage, 'high');
  assert.equal(stored[A].active_stage, 'low');
  await model.fill('example');
  assert.equal(model.state.draft.style_id, 'tsundere');
  assert.equal(model.state.draft.enabled, false);
  assert.equal(model.state.dirty, true);
  assert.equal(calls.some(row => row[0] === 'save'), false);
});

test('canceled native import leaves draft unchanged and dirty', async () => {
  const { model, api } = fixture();
  await model.load(A);
  edit(model);
  const before = clone(model.state.draft);
  api.importStageProfile = async () => ({ canceled: true });
  assert.equal(await model.fill('import'), false);
  assert.deepEqual(model.state.draft, before);
  assert.equal(model.state.dirty, true);
});

test('export warns that it exports stored configuration, never uploads draft', async () => {
  let message;
  const { model, calls } = fixture(value => { message = value; return true; });
  await model.load(A);
  edit(model);
  await model.export();
  assert.match(message, /不包含当前草稿/);
  assert.deepEqual(calls.at(-1), ['export', A]);
  assert.equal(model.state.dirty, true);
});

test('unsupported configuration needs explicit confirmation before replacement', async () => {
  const { model, api, calls } = fixture(() => false);
  const base = api.stageProfile;
  api.stageProfile = async id => ({ ...await base(id), unsupported: true, warnings: ['未来版本'] });
  await model.load(A);
  edit(model);
  assert.equal(await model.save(), false);
  assert.equal(calls.some(row => row[0] === 'save'), false);
  assert.deepEqual(model.state.warnings, ['未来版本']);
});
