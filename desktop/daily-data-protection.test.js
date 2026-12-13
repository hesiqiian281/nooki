'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { copyDataDirectory, createDirectoryManifest, activeDataLocationPath, readActiveDataLocation } = require('./data-location');

test('whole-profile migration preserves owned settings, histories, binary attachments and empty directories with original hashes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-daily-profile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'), destination = path.join(root, 'destination');
  fs.mkdirSync(destination);
  for (const dir of ['data', 'settings', 'attachments', 'empty']) fs.mkdirSync(path.join(source, dir), { recursive: true });
  fs.writeFileSync(path.join(source, 'preferences.json'), JSON.stringify({ theme: 'deepsea', qqChannelEnabled: false }));
  fs.writeFileSync(path.join(source, 'settings/owned-provider.fixture'), 'OWNED SYNTHETIC CONFIGURATION');
  fs.writeFileSync(path.join(source, 'data/chatlog.json'), JSON.stringify({ owned: { messages: [{ role: 'assistant', content: '第一条\n\n第二条', meta: { desktop_reply_style: 'paragraph-v1' } }] } }));
  fs.writeFileSync(path.join(source, 'data/memory.json'), JSON.stringify({ owned: '独立记忆样例' }));
  fs.writeFileSync(path.join(source, 'attachments/owned.bin'), Buffer.from([0, 255, 34, 128, 10]));
  const before = await createDirectoryManifest(source);
  const pointer = activeDataLocationPath(path.join(root, 'owned-electron-profile'));
  await copyDataDirectory(source, destination, pointer);
  assert.deepEqual(await createDirectoryManifest(source), before);
  assert.deepEqual(await createDirectoryManifest(destination), before);
  assert.equal(readActiveDataLocation(pointer, source).directory, destination);
  const restored = JSON.parse(fs.readFileSync(path.join(destination, 'data/chatlog.json'), 'utf8'));
  assert.equal(restored.owned.messages[0].meta.desktop_reply_style, 'paragraph-v1');
  assert.equal(fs.statSync(path.join(destination, 'empty')).isDirectory(), true);
});
