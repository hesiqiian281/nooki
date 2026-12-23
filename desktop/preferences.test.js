const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  DEFAULT_PREFERENCES,
  normalizePreferences,
  petWindowBounds,
  readPreferences,
  selectPetDisplay,
  writePreferences,
} = require('./preferences');

const displays = [{ id: 10 }, { id: 20 }];

test('R1 task routing defaults on as a product route, is reversible and accepts exact booleans only', () => {
  assert.equal(DEFAULT_PREFERENCES.computerTaskRoutingEnabled, true);
  assert.equal(normalizePreferences({}, displays).computerTaskRoutingEnabled, true);
  for (const value of [false, 'true', 1, null]) assert.equal(normalizePreferences({ computerTaskRoutingEnabled: value }, displays).computerTaskRoutingEnabled, false);
  assert.equal(normalizePreferences({ computerTaskRoutingEnabled: true }, displays).computerTaskRoutingEnabled, true);
});

test('defaults preserve tray closing and automatic secondary-display selection', () => {
  assert.deepEqual(normalizePreferences(null, displays), DEFAULT_PREFERENCES);
  assert.deepEqual(normalizePreferences({ closeBehavior: 'invalid', showPetOnStartup: 1 }, displays),
    DEFAULT_PREFERENCES);
});

test('normalization rejects unavailable display ids and accepts available ids', () => {
  assert.equal(normalizePreferences({ petDisplayId: 'missing' }, displays).petDisplayId, 'auto');
  assert.equal(normalizePreferences({ petDisplayId: '20' }, displays).petDisplayId, '20');
});

test('NapCat folder preference accepts only absolute paths and remains optional', () => {
  assert.equal(normalizePreferences({ napcatDir: 'relative\\napcat' }, displays).napcatDir, '');
  assert.equal(normalizePreferences({ napcatDir: 'D:\\NapCat' }, displays).napcatDir, path.normalize('D:\\NapCat'));
});

test('QQ transport defaults off and only an exact boolean enables it', () => {
  assert.equal(DEFAULT_PREFERENCES.qqChannelEnabled, false);
  for (const value of [undefined, false, 1, 'true', '1', {}, null]) {
    assert.equal(normalizePreferences({ qqChannelEnabled: value }, displays).qqChannelEnabled, false);
  }
  assert.equal(normalizePreferences({ qqChannelEnabled: true }, displays).qqChannelEnabled, true);
  assert.equal(normalizePreferences({ napcatDir: 'D:\\NapCat' }, displays).qqChannelEnabled, false);
});

test('speech preferences default to opt-in playback and normalize bounded controls', () => {
  assert.deepEqual(normalizePreferences({
    ttsAutoRead: true,
    ttsMuted: true,
    ttsDoNotDisturb: true,
    ttsVolume: 120.4,
    ttsEmotion: 'joy',
  }, displays), {
    ...DEFAULT_PREFERENCES,
    ttsAutoRead: true,
    ttsMuted: true,
    ttsDoNotDisturb: true,
    ttsVolume: 100,
    ttsEmotion: 'joy',
  });
  assert.equal(normalizePreferences({ ttsVolume: -8 }, displays).ttsVolume, 0);
  assert.equal(normalizePreferences({ ttsVolume: 'bad', ttsEmotion: 'run-shell' }, displays).ttsVolume, 70);
  assert.equal(normalizePreferences({ ttsVolume: 'bad', ttsEmotion: 'run-shell' }, displays).ttsEmotion, 'auto');
  assert.equal(normalizePreferences({ ttsAutoRead: 1 }, displays).ttsAutoRead, false);
});

test('screen privacy block keywords persist as normalized local preferences', () => {
  assert.deepEqual(normalizePreferences({ screenBlockedWindowKeywords: [' QQ ', 'qq', '微信'] }, displays)
    .screenBlockedWindowKeywords, ['qq', '微信']);
  assert.deepEqual(normalizePreferences({ screenBlockedWindowKeywords: 'QQ\n微信' }, displays)
    .screenBlockedWindowKeywords, ['qq', '微信']);
  assert.deepEqual(normalizePreferences({}).screenBlockedWindowKeywords, []);
});

test('pet display selection falls back safely when the chosen monitor disappears', () => {
  const primary = { id: 10 };
  const secondary = { id: 20 };
  assert.equal(selectPetDisplay({ petDisplayId: '20' }, [primary, secondary], primary), secondary);
  assert.equal(selectPetDisplay({ petDisplayId: 'missing' }, [primary], primary), primary);
  assert.equal(selectPetDisplay({ petDisplayId: 'auto' }, [], null), null);
});

test('pet placement stays within the selected display work area', () => {
  assert.deepEqual(petWindowBounds({ x: -1920, y: 0, width: 1920, height: 1080 }), {
    x: -340,
    y: 720,
    width: 320,
    height: 340,
  });
  assert.deepEqual(petWindowBounds({ x: 0, y: 0, width: 100, height: 80 }), {
    x: 0,
    y: 0,
    width: 100,
    height: 80,
  });
});

test('preferences survive atomic save, replacement, and reload', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-preferences-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'nested', 'preferences.json');
  const saved = writePreferences(filePath, {
    closeBehavior: 'exit',
    showPetOnStartup: true,
    petDisplayId: '20',
    untrustedExtraField: 'ignored',
  }, displays);

  assert.deepEqual(saved, {
    theme: 'deepsea',
    closeBehavior: 'exit',
    showPetOnStartup: true,
    petDisplayId: '20',
    napcatDir: '',
    qqChannelEnabled: false,
    ttsAutoRead: false,
    ttsMuted: false,
    ttsDoNotDisturb: false,
    ttsVolume: 70,
    ttsEmotion: 'auto',
    screenBlockedWindowKeywords: [],
    nativeWriteApps: ['weixin.exe', 'wechat.exe'],
    computerAssistV2Enabled: false,
    computerTaskRoutingEnabled: true,
    computerAssistPolicyVersion: 1,
    lowMemoryMode: false,
    // R37 通知偏好（默认全开、预览关、已读集合为空）
    r37Notify_reply: true,
    r37Notify_reminder: true,
    r37Notify_proactive: true,
    r37NotifyPreview: false,
    r37NotificationSeen: [],
  });
  assert.deepEqual(readPreferences(filePath, displays), saved);
  writePreferences(filePath, { closeBehavior: 'tray' }, displays);
  assert.deepEqual(readPreferences(filePath, displays), DEFAULT_PREFERENCES);
  assert.deepEqual(fs.readdirSync(path.dirname(filePath)), ['preferences.json']);
});

test('missing or malformed preferences fail closed to safe defaults', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-preferences-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'preferences.json');
  assert.deepEqual(readPreferences(filePath, displays), DEFAULT_PREFERENCES);
  fs.writeFileSync(filePath, '{broken', 'utf8');
  assert.deepEqual(readPreferences(filePath, displays), DEFAULT_PREFERENCES);
  assert.deepEqual(readPreferences(filePath, displays), DEFAULT_PREFERENCES);
  const preserved = fs.readdirSync(directory).filter((name) => name.startsWith('preferences.json.corrupt-'));
  assert.equal(preserved.length, 1);
  assert.equal(fs.readFileSync(path.join(directory, preserved[0]), 'utf8'), '{broken');
});

test('unavailable corruption backup never blocks startup or overwrites the damaged source', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-preferences-backup-error-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'preferences.json');
  fs.writeFileSync(filePath, '{broken', 'utf8');
  const originalCopy = fs.copyFileSync;
  fs.copyFileSync = () => { throw Object.assign(new Error('access denied'), { code: 'EPERM' }); };
  try {
    const warnings = [];
    assert.deepEqual(readPreferences(filePath, displays, (message) => warnings.push(message)), DEFAULT_PREFERENCES);
    assert.match(warnings[0], /无法建立恢复副本/);
    assert.equal(fs.readFileSync(filePath, 'utf8'), '{broken');
    assert.throws(
      () => writePreferences(filePath, { closeBehavior: 'exit' }, displays),
      /无法先备份原内容/,
    );
    assert.equal(fs.readFileSync(filePath, 'utf8'), '{broken');
  } finally {
    fs.copyFileSync = originalCopy;
  }
});

test('invalid preference root is preserved before safe defaults are returned', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-preferences-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'preferences.json');
  fs.writeFileSync(filePath, '[]', 'utf8');

  assert.deepEqual(readPreferences(filePath, displays), DEFAULT_PREFERENCES);
  const preserved = fs.readdirSync(directory).find((name) => name.startsWith('preferences.json.corrupt-'));
  assert.ok(preserved);
  assert.equal(fs.readFileSync(path.join(directory, preserved), 'utf8'), '[]');
});
