'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { normalizeSlotKey, decodePngDataUrl, createTownSkinsStore } = require('./town-skins');
const rendererApi = require('../ui/life-town-renderer');

// Minimal valid 1x1 transparent PNG
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const TINY_PNG_URL = `data:image/png;base64,${TINY_PNG_B64}`;

test('normalizeSlotKey and decodePngDataUrl enforce strict allowlist and PNG signature', () => {
  assert.equal(normalizeSlotKey('actor:whale'), 'actor:whale');
  assert.equal(normalizeSlotKey('prop:town/whale_loft'), 'prop:town/whale_loft');
  assert.equal(normalizeSlotKey('blueprint:cottage'), 'blueprint:cottage');
  assert.equal(normalizeSlotKey('../etc/passwd'), '');
  assert.equal(normalizeSlotKey('prop:town/../secret'), '');
  assert.equal(normalizeSlotKey('unknown:foo'), '');

  const ok = decodePngDataUrl(TINY_PNG_URL);
  assert.equal(ok.ok, true);
  assert.ok(Buffer.isBuffer(ok.buffer));

  const badType = decodePngDataUrl('data:image/jpeg;base64,/9j/4AAQSkZJRg==');
  assert.equal(badType.ok, false);

  const fakePng = decodePngDataUrl(`data:image/png;base64,${Buffer.from('not-a-png-at-all').toString('base64')}`);
  assert.equal(fakePng.ok, false);
});

test('createTownSkinsStore persists PNG overrides, supports metadata-only updates, and cleanly removes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nooki-skins-test-'));
  try {
    const store = createTownSkinsStore(tmp);
    assert.equal(store.listSkins().count, 0);

    const saved = store.saveSkin({
      slotKey: 'actor:whale',
      dataUrl: TINY_PNG_URL,
      scale: 1.25,
      offsetY: -4,
      mode: 'single',
      label: '鲸鱼娘（主角）',
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.count, 1);
    assert.equal(saved.entry.scale, 1.25);
    assert.equal(saved.entry.offsetY, -4);
    assert.equal(saved.entry.mode, 'single');
    assert.equal(saved.entry.dataUrl, TINY_PNG_URL);

    // Metadata-only update without re-uploading image
    const tweaked = store.saveSkin({
      slotKey: 'actor:whale',
      scale: 9.9, // clamped to 2.0
      offsetY: -100, // clamped to -32
      mode: 'sheet',
    });
    assert.equal(tweaked.ok, true);
    assert.equal(tweaked.entry.scale, 2.0);
    assert.equal(tweaked.entry.offsetY, -32);
    assert.equal(tweaked.entry.mode, 'sheet');
    assert.equal(tweaked.entry.dataUrl, TINY_PNG_URL);

    // Remove deletes PNG and manifest entry
    const removed = store.removeSkin('actor:whale');
    assert.equal(removed.ok, true);
    assert.equal(removed.count, 0);
    assert.deepEqual(store.listSkins().overrides, {});
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('renderer exports SKIN_SLOT_CATALOG across all 4 categories and setSkinOverrides hook', () => {
  assert.ok(Array.isArray(rendererApi.SKIN_SLOT_CATALOG));
  const groups = new Set(rendererApi.SKIN_SLOT_CATALOG.map((item) => item.group));
  assert.deepEqual(groups, new Set(['actor', 'town', 'home', 'blueprint']));
  const r = rendererApi.createRenderer();
  assert.equal(typeof r.setSkinOverrides, 'function');
  r.setSkinOverrides({ 'actor:whale': { dataUrl: TINY_PNG_URL, scale: 1.1, offsetY: 0, mode: 'single' } });
  r.setSkinOverrides({});
});

test('ipc-chat skin handlers enforce isTrustedMainFrame and index.html exposes Skin Workshop tab', () => {
  const ipcSrc = fs.readFileSync(path.join(__dirname, 'ipc-chat.js'), 'utf8');
  for (const ch of ['life-world:skins-list', 'life-world:skins-save', 'life-world:skins-remove', 'life-world:skins-open-dir']) {
    const idx = ipcSrc.indexOf(`'${ch}'`);
    assert.ok(idx !== -1, `missing IPC handler ${ch}`);
    const slice = ipcSrc.slice(idx, idx + 220);
    assert.ok(slice.includes('isTrustedMainFrame(event)'), `handler ${ch} must check isTrustedMainFrame`);
  }
  const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  assert.ok(html.includes('data-mod-tab="skins"'));
  assert.ok(html.includes('id="life-skin-preview-canvas"'));
  assert.ok(html.includes('id="life-skin-cutout"'));
  assert.ok(html.includes('id="life-skin-quad-panel"'));
  assert.ok(html.includes('id="life-skin-quad-swap-lr"'));
  assert.ok(html.includes('id="life-skin-prompt-subject"'));
  assert.ok(html.includes('id="life-skin-prompt-copy"'));
  assert.ok(html.includes('src="town/skin-workshop.js"'));
  const skinWorkshopSrc = fs.readFileSync(path.join(__dirname, '../ui/town/skin-workshop.js'), 'utf8');
  assert.ok(skinWorkshopSrc.includes('function buildSkinPromptText('));
  assert.ok(skinWorkshopSrc.includes('function rebuildQuadSheet('));
  assert.doesNotMatch(skinWorkshopSrc, /\.innerHTML\s*=/);
});
