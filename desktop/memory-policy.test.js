'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { bodyFor, validRole } = require('./memory-policy');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const base = { personaId: 'p_12345678', requestId: 'a'.repeat(32), revision: 1, factsRevision: 'f'.repeat(64), action: 'remember', text: '我喜欢咖啡', confirmed: true };
test('memory policy freezes role/receipt and ignores arbitrary paths/scores/tools', () => {
  const body = JSON.parse(bodyFor({ ...base, path: 'C:/secret', score: 100, scope: 'global', tools: ['shell'] }));
  assert.deepEqual(body, { persona_id: base.personaId, request_id: base.requestId, revision: 1, facts_revision: base.factsRevision, action: 'remember', text: base.text, confirmed: true });
});
test('memory policy rejects invalid identity revision text flags and ids', () => {
  for (const change of [{ personaId: 'group:1' }, { requestId: 'bad' }, { revision: -1 }, { revision: 1.2 }, { action: 'shell' }, { confirmed: false }, { shared: 'true' }, { text: 'x' }, { text: 'x'.repeat(401) }]) {
    assert.throws(() => bodyFor({ ...base, ...change }));
  }
  assert.throws(() => bodyFor({ ...base, action: 'delete', id: '../data' }));
  assert.equal(validRole(''), true); assert.equal(validRole([]), false);
});
test('settings and cancellation accept only their own action fields', () => {
  assert.deepEqual(JSON.parse(bodyFor({ ...base, action: 'settings', enabled: true, auto_preferences: false, shared: true })),
    { persona_id: base.personaId, request_id: base.requestId, revision: 1, facts_revision: base.factsRevision, action: 'settings', enabled: true, auto_preferences: false });
  const value = JSON.parse(bodyFor({ ...base, action: 'cancel', id: 'b'.repeat(32), text: 'ignored' }));
  assert.equal(value.text, undefined); assert.equal(value.id.length, 32);
});
test('memory IPC uses trusted main frame and fixed authenticated routes', () => {
  // 记忆/关系四个处理器已搬进 ipc-memory-relation.js：契约照旧，只是改在新文件上断言。
  const moduleSource = fs.readFileSync(require.resolve('./ipc-memory-relation.js'), 'utf8');
  const block = sliceBetween(moduleSource, "ipcMain.handle('memory:view'", "ipcMain.handle('relation:events'");
  assert.match(block, /isTrustedMainFrame\(event\)/);
  assert.match(block, /memoryPolicy\.bodyFor\(payload\)/);
  assert.match(block, /encodeURIComponent\(personaId\)/);
  assert.match(block, /\/app\/api\/memory/);
  assert.deepEqual([...block.matchAll(/ipcMain.handle\('(memory:[^']+)'/g)].map(match => match[1]),
    ['memory:view', 'memory:mutate', 'memory:natural-respond']);
  assert.match(block, /\/app\/api\/memory\/natural\/respond/);
  const preload = fs.readFileSync(require.resolve('./preload.js'), 'utf8');
  assert.match(preload, /memoryMutate: payload => ipcRenderer.invoke\('memory:mutate', payload\)/);
});

test('pinning is confirmed id-only metadata, never scope or tool authorization', () => {
  const pinned = JSON.parse(bodyFor({ ...base, action: 'pin', id: 'm_1234567890', scope: 'global', text: 'ignored' }));
  assert.equal(pinned.action, 'pin'); assert.equal(pinned.text, undefined); assert.equal(pinned.scope, undefined);
  assert.throws(() => bodyFor({ ...base, action: 'pin', id: 'm_1234567890', confirmed: false }));
  assert.equal(JSON.parse(bodyFor({ ...base, action: 'unpin', id: 'm_1234567890' })).action, 'unpin');
});
