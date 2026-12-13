'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const io = require('./stage-profile-io');
const payload = () => ({ personaId: 'p_12345678', profile: { version: 1 }, revision: 'a'.repeat(64), stage: 'low', mode: 'hybrid' });
const bundle = () => ({ format: 'whale-stage-profile', version: 1, profile: { version: 1, enabled: false } });

test('IPC body whitelist removes arbitrary paths, tools and base-persona text', () => {
  const value = { ...payload(), path: 'private.json', tools: ['click'], text: 'overwrite role' };
  assert.deepEqual(JSON.parse(io.bodyFor(value, 'save')), { persona_id: value.personaId, profile: value.profile, revision: value.revision });
  const preview = JSON.parse(io.bodyFor(value, 'preview'));
  assert.deepEqual(Object.keys(preview).sort(), ['mode', 'persona_id', 'profile', 'stage']);
});

test('IPC rejects malformed identity, revision, operation and UTF8 byte oversize', () => {
  for (const id of ['', '鲸', 'p_12345678&x=1', ['p_12345678'], null]) {
    assert.equal(io.validId(id), false);
    assert.throws(() => io.bodyFor({ ...payload(), personaId: id }, 'save'));
  }
  for (const profile of [null, undefined, [], 'string']) assert.throws(() => io.bodyFor({ ...payload(), profile }, 'save'));
  assert.throws(() => io.bodyFor({ ...payload(), revision: 'bad' }, 'save'));
  assert.throws(() => io.bodyFor({ ...payload(), stage: {} }, 'preview'));
  assert.throws(() => io.bodyFor({ ...payload(), mode: 'commands' }, 'preview'));
  assert.throws(() => io.bodyFor(payload(), 'execute'));
  assert.throws(() => io.bodyFor({ ...payload(), profile: { tone: '鲸'.repeat(30000) } }, 'save'), /64 KB/);
});

test('bundle is versioned and bounded; future inner schema may be backed up', () => {
  assert.deepEqual(JSON.parse(io.encodeBundle(bundle())), bundle());
  const future = { ...bundle(), profile: { version: 99, data: 'future fields' } };
  assert.deepEqual(JSON.parse(io.encodeBundle(future)), future);
  for (const bad of [null, {}, { ...bundle(), version: true }, { ...bundle(), profile: [] }, { ...bundle(), format: 'tools' }]) {
    assert.throws(() => io.encodeBundle(bad));
  }
  assert.throws(() => io.encodeBundle({ ...bundle(), profile: { text: 'a'.repeat(io.MAX_BYTES) } }), /64 KB/);
});

test('native import supports UTF8/BOM and rejects invalid JSON/encoding/large files', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-stage-io-'));
  t.after(() => fs.rm(directory, { force: true, recursive: true }));
  const file = path.join(directory, 'stage.json');
  await fs.writeFile(file, '\ufeff' + JSON.stringify(bundle()));
  assert.deepEqual(await io.readBundle(file), bundle());
  await fs.writeFile(file, '{"bad"');
  await assert.rejects(io.readBundle(file));
  await fs.writeFile(file, Buffer.from([0xff, 0xfe, 0x00]));
  await assert.rejects(io.readBundle(file));
  await fs.writeFile(file, Buffer.alloc(io.MAX_BYTES + 1, 32));
  await assert.rejects(io.readBundle(file), /64 KB/);
  await assert.rejects(io.readBundle(path.join(directory, 'script.ps1')), /JSON/);
  const folder = path.join(directory, 'folder.json');
  await fs.mkdir(folder);
  await assert.rejects(io.readBundle(folder));
});
