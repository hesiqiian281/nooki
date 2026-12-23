'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SLOT_KEY_RE = /^(actor|prop|blueprint):[a-z0-9_/-]{1,80}$/;
const ALLOWED_MODES = new Set(['auto', 'single', 'sheet']);
const MAX_PNG_BYTES = 2 * 1024 * 1024;
const MAX_SLOTS = 64;

function normalizeSlotKey(raw) {
  const key = String(raw || '').trim().toLowerCase();
  if (!SLOT_KEY_RE.test(key) || key.includes('..') || key.includes('//')) return '';
  return key;
}

function safeFileForSlot(slotKey) {
  return slotKey.replace(/[^a-z0-9_-]/g, '__') + '.png';
}

function clampNumber(val, lo, hi, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function decodePngDataUrl(rawUrl) {
  const text = String(rawUrl || '').trim();
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/i.exec(text);
  if (!m) {
    return { ok: false, error: '仅支持透明背景 PNG 图片（data:image/png;base64）。' };
  }
  const cleanB64 = m[1].replace(/\s+/g, '');
  let buf;
  try {
    buf = Buffer.from(cleanB64, 'base64');
  } catch {
    return { ok: false, error: 'PNG 图片编码无效。' };
  }
  if (!buf || buf.length < PNG_MAGIC.length) {
    return { ok: false, error: 'PNG 文件内容过小或已损坏。' };
  }
  if (buf.length > MAX_PNG_BYTES) {
    return { ok: false, error: '单张皮肤贴图不能超过 2 MB，请适当缩小尺寸后重试。' };
  }
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) {
    return { ok: false, error: '文件内容不是有效的 PNG 图片。' };
  }
  return { ok: true, buffer: buf, dataUrl: `data:image/png;base64,${buf.toString('base64')}` };
}

function createTownSkinsStore(appDataDir) {
  const skinsDir = path.join(String(appDataDir || process.cwd()), 'town-skins');
  const manifestPath = path.join(skinsDir, 'manifest.json');

  function ensureDir() {
    fs.mkdirSync(skinsDir, { recursive: true });
    return skinsDir;
  }

  function readManifest() {
    try {
      if (!fs.existsSync(manifestPath)) return { version: 1, overrides: {} };
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const overrides = parsed && typeof parsed.overrides === 'object' && parsed.overrides && !Array.isArray(parsed.overrides)
        ? parsed.overrides
        : {};
      return { version: 1, overrides };
    } catch {
      return { version: 1, overrides: {} };
    }
  }

  function writeManifest(manifest) {
    ensureDir();
    const tmp = `${manifestPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, overrides: manifest.overrides || {} }, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, manifestPath);
  }

  function listSkins() {
    const manifest = readManifest();
    const out = {};
    for (const [rawKey, rawMeta] of Object.entries(manifest.overrides || {})) {
      const slotKey = normalizeSlotKey(rawKey);
      if (!slotKey || !rawMeta || typeof rawMeta !== 'object') continue;
      const expectedFile = safeFileForSlot(slotKey);
      const filePath = path.join(skinsDir, expectedFile);
      if (!fs.existsSync(filePath)) continue;
      try {
        const buf = fs.readFileSync(filePath);
        if (buf.length < 8 || buf.length > MAX_PNG_BYTES || !buf.subarray(0, 8).equals(PNG_MAGIC)) continue;
        out[slotKey] = {
          slotKey,
          scale: clampNumber(rawMeta.scale, 0.5, 2.0, 1.0),
          offsetY: Math.round(clampNumber(rawMeta.offsetY, -32, 32, 0)),
          mode: ALLOWED_MODES.has(rawMeta.mode) ? rawMeta.mode : 'auto',
          label: String(rawMeta.label || '').trim().slice(0, 48),
          updatedAt: Number(rawMeta.updatedAt) || 0,
          bytes: buf.length,
          dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
        };
      } catch {
        /* skip unreadable file */
      }
    }
    return { ok: true, dir: skinsDir, count: Object.keys(out).length, overrides: out };
  }

  function saveSkin(payload = {}) {
    const slotKey = normalizeSlotKey(payload.slotKey || payload.slot_key);
    if (!slotKey) {
      return { ok: false, error: '皮肤槽位标识无效。' };
    }
    const manifest = readManifest();
    const existing = manifest.overrides[slotKey];
    if (!existing && Object.keys(manifest.overrides).length >= MAX_SLOTS) {
      return { ok: false, error: `自定义皮肤槽位已达上限（${MAX_SLOTS} 个），请先还原不用的槽位。` };
    }
    const fileName = safeFileForSlot(slotKey);
    const filePath = path.join(skinsDir, fileName);

    const hasNewImage = typeof payload.dataUrl === 'string' && payload.dataUrl.trim().length > 0;
    if (hasNewImage) {
      const decoded = decodePngDataUrl(payload.dataUrl);
      if (!decoded.ok) return decoded;
      ensureDir();
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, decoded.buffer);
      fs.renameSync(tmp, filePath);
    } else if (!existing || !fs.existsSync(filePath)) {
      return { ok: false, error: '请先选择或拖入一张 PNG 贴图。' };
    }

    const mode = ALLOWED_MODES.has(payload.mode) ? payload.mode : (existing?.mode || 'auto');
    const entry = {
      file: fileName,
      scale: Number(clampNumber(payload.scale ?? existing?.scale, 0.5, 2.0, 1.0).toFixed(2)),
      offsetY: Math.round(clampNumber(payload.offsetY ?? existing?.offsetY, -32, 32, 0)),
      mode,
      label: String(payload.label ?? existing?.label ?? '').trim().slice(0, 48),
      updatedAt: Date.now(),
    };
    manifest.overrides[slotKey] = entry;
    writeManifest(manifest);
    const listed = listSkins();
    return {
      ok: true,
      slotKey,
      entry: listed.overrides[slotKey] || null,
      count: listed.count,
      overrides: listed.overrides,
      dir: skinsDir,
    };
  }

  function removeSkin(rawSlotKey) {
    const slotKey = normalizeSlotKey(rawSlotKey);
    if (!slotKey) return { ok: false, error: '皮肤槽位标识无效。' };
    const manifest = readManifest();
    delete manifest.overrides[slotKey];
    const filePath = path.join(skinsDir, safeFileForSlot(slotKey));
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch { /* ignore */ }
    writeManifest(manifest);
    const listed = listSkins();
    return { ok: true, slotKey, count: listed.count, overrides: listed.overrides, dir: skinsDir };
  }

  return Object.freeze({
    skinsDir,
    ensureDir,
    listSkins,
    saveSkin,
    removeSkin,
  });
}

module.exports = Object.freeze({
  normalizeSlotKey,
  decodePngDataUrl,
  createTownSkinsStore,
});
