'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const io = require('./stage-profile-io');
const { sliceBetween } = require('../scripts/test-slice.cjs');
function fixture() {
  const handlers = new Map();
  const calls = [];
  const bundle = { format: 'whale-stage-profile', version: 1, profile: { version: 1 } };
  const dialog = {
    showOpenDialog: async () => { calls.push(['open']); return { canceled: false, filePaths: ['native-choice.json'] }; },
    showSaveDialog: async () => { calls.push(['save-dialog']); return { canceled: false, filePath: 'native-save.json' }; },
  };
  const context = vm.createContext({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, mainWindow: {}, dialog,
    isTrustedMainFrame: event => event.trusted === true,
    requestApi: async (url, options) => { calls.push(['api', url, options]); return { ok: true, bundle }; },
    stageProfileIO: { ...io, readBundle: async file => { calls.push(['read', file]); return bundle; } },
    fs: { promises: { writeFile: async (file, bytes) => { calls.push(['write', file, Buffer.from(bytes).toString('utf8')]); } } },
  });
  // 这五个通道已搬进 ipc-persona-stage.js：直接调用注册函数，比切 main.js 源码更贴近真实接线。
  const { registerPersonaStageIpc } = require('./ipc-persona-stage');
  registerPersonaStageIpc(context.ipcMain, {
    isTrustedMainFrame: context.isTrustedMainFrame, requestApi: context.requestApi,
    stageProfileIO: context.stageProfileIO, dialog: context.dialog, fs: context.fs,
    mainWindow: {},
  });;
  const call = (name, ...args) => handlers.get('persona:stage-' + name)({ trusted: true }, ...args);
  return { handlers, calls, call, dialog, context, bundle };
}

test('all stage IPCs reject other frames before APIs, dialogs or filesystem', async () => {
  const { handlers, calls } = fixture();
  assert.equal(handlers.size, 6);
  for (const handler of handlers.values()) assert.equal((await handler({ trusted: false }, 'p_12345678')).ok, false);
  assert.equal(calls.length, 0);
});

test('save/preview use exact role plus bounded whitelist and no arbitrary renderer paths', async () => {
  const { calls, call } = fixture();
  const payload = { personaId: 'p_12345678', profile: { version: 1 }, revision: '1'.repeat(64), stage: 'high', mode: 'hybrid', path: 'private', tools: [] };
  assert.equal((await call('save', payload)).ok, true);
  assert.equal(calls[0][1], '/app/api/persona/stage');
  assert.deepEqual(Object.keys(JSON.parse(calls[0][2].body)).sort(), ['persona_id', 'profile', 'revision']);
  assert.equal((await call('preview', payload)).ok, true);
  assert.equal(calls[1][1], '/app/api/persona/stage/preview');
  assert.equal((await call('get', 'name')).ok, false);
  assert.equal((await call('export', 'p_12345678&x=1')).ok, false);
  assert.equal((await call('save', { ...payload, revision: 'bad' })).ok, false);
  assert.equal(calls.length, 2);
});

test('import uses only native chosen file and validation endpoint; never saves profile', async () => {
  const { calls, call } = fixture();
  assert.equal((await call('import', { filePath: 'renderer-private.json' })).ok, true);
  assert.deepEqual(calls.slice(0, 2), [['open'], ['read', 'native-choice.json']]);
  assert.equal(calls[2][1], '/app/api/persona/stage/import');
  assert.equal(calls.some(row => row[0] === 'write'), false);
  assert.equal(calls.filter(row => row[0] === 'api').length, 1);
});

test('native cancel/failure returns bounded error without reading or saving', async () => {
  const { dialog, calls, call } = fixture();
  dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  assert.equal((await call('import')).canceled, true);
  assert.equal(calls.length, 0);
  dialog.showOpenDialog = async () => { throw new Error('private-path'); };
  const error = await call('import');
  assert.equal(error.ok, false);
  assert.equal(error.error.includes('private-path'), false);
});

test('export only writes server saved bundle to native chosen path, not renderer draft', async () => {
  const { call, calls, bundle } = fixture();
  assert.equal((await call('export', 'p_12345678', { path: 'private', profile: { enabled: true } })).ok, true);
  assert.equal(calls[0][1], '/app/api/persona/stage/export?persona_id=p_12345678');
  assert.equal(calls[2][1], 'native-save.json');
  assert.deepEqual(JSON.parse(calls[2][2]), bundle);
});

test('oversize server export does not open save dialog or write partial output', async () => {
  const { call, calls, bundle } = fixture();
  bundle.profile.text = 'a'.repeat(io.MAX_BYTES);
  assert.equal((await call('export', 'p_12345678')).ok, false);
  assert.equal(calls.length, 1);
});
