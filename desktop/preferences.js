const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { normalizeBlockedWindowKeywords } = require('./screen-privacy-guard');
const { DEFAULT_NATIVE_WRITE_APPS, normalizeNativeWriteApps } = require('./native-write-apps');
const { PET_BASE_WIDTH } = require('./pet-menu-layout');
const { COMPUTER_AUTHORIZATION_POLICY_VERSION } = require('./computer-task-protocol');

const DEFAULT_PREFERENCES = Object.freeze({
  r37Notify_reply: true, r37Notify_reminder: true, r37Notify_proactive: true, r37NotifyPreview: false, r37NotificationSeen: Object.freeze([]),
  theme: 'deepsea',
  closeBehavior: 'tray',
  showPetOnStartup: false,
  petDisplayId: 'auto',
  napcatDir: '',
  qqChannelEnabled: false,
  ttsAutoRead: false,
  ttsMuted: false,
  ttsDoNotDisturb: false,
  ttsVolume: 70,
  ttsEmotion: 'auto',
  screenBlockedWindowKeywords: Object.freeze([]),
  nativeWriteApps: DEFAULT_NATIVE_WRITE_APPS,
  computerAssistV2Enabled: false,
  computerTaskRoutingEnabled: true,
  computerAssistPolicyVersion: COMPUTER_AUTHORIZATION_POLICY_VERSION,
  lowMemoryMode: false,
});

const SPEECH_EMOTIONS = new Set(['auto', 'neutral', 'joy', 'sad', 'angry', 'calm']);

function normalizePreferences(value, displays = []) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const availableIds = new Set(displays.map((display) => String(display.id)));
  const requestedDisplayId = String(raw.petDisplayId ?? DEFAULT_PREFERENCES.petDisplayId);
  const petDisplayId = requestedDisplayId === 'auto' || availableIds.has(requestedDisplayId)
    ? requestedDisplayId
    : 'auto';

  return {
    r37Notify_reply: raw.r37Notify_reply !== false, r37Notify_reminder: raw.r37Notify_reminder !== false,
    r37Notify_proactive: raw.r37Notify_proactive !== false, r37NotifyPreview: raw.r37NotifyPreview === true,
    r37NotificationSeen: Array.isArray(raw.r37NotificationSeen) ? [...new Set(raw.r37NotificationSeen.filter(x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x)))].slice(-256) : [],
    theme: raw.theme === 'light' || raw.theme === 'pearl'
      ? 'light'
      : raw.theme === 'deepsea' ? 'deepsea' : DEFAULT_PREFERENCES.theme,
    closeBehavior: raw.closeBehavior === 'exit' ? 'exit' : DEFAULT_PREFERENCES.closeBehavior,
    showPetOnStartup: raw.showPetOnStartup === true,
    petDisplayId,
    qqChannelEnabled: raw.qqChannelEnabled === true,
    napcatDir: typeof raw.napcatDir === 'string' && path.isAbsolute(raw.napcatDir.trim())
      ? path.normalize(raw.napcatDir.trim()).slice(0, 2048)
      : '',
    ttsAutoRead: raw.ttsAutoRead === true,
    ttsMuted: raw.ttsMuted === true,
    ttsDoNotDisturb: raw.ttsDoNotDisturb === true,
    ttsVolume: Number.isFinite(Number(raw.ttsVolume))
      ? Math.max(0, Math.min(100, Math.round(Number(raw.ttsVolume))))
      : DEFAULT_PREFERENCES.ttsVolume,
    ttsEmotion: SPEECH_EMOTIONS.has(raw.ttsEmotion) ? raw.ttsEmotion : DEFAULT_PREFERENCES.ttsEmotion,
    screenBlockedWindowKeywords: normalizeBlockedWindowKeywords(raw.screenBlockedWindowKeywords),
    nativeWriteApps: normalizeNativeWriteApps(raw.nativeWriteApps),
    computerAssistV2Enabled: raw.computerAssistV2Enabled === true
      && raw.computerAssistPolicyVersion === COMPUTER_AUTHORIZATION_POLICY_VERSION,
    computerTaskRoutingEnabled: raw.computerTaskRoutingEnabled === undefined ? true : raw.computerTaskRoutingEnabled === true,
    computerAssistPolicyVersion: COMPUTER_AUTHORIZATION_POLICY_VERSION,
    lowMemoryMode: raw.lowMemoryMode === true,
  };
}

function parsePreferencesContents(contents) {
  let parsed;
  try { parsed = JSON.parse(contents); }
  catch { return { valid: false, value: null }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, value: null };
  }
  return { valid: true, value: parsed };
}

function readPreferences(filePath, displays = [], onWarning = () => {}) {
  let raw;
  try {
    raw = fs.readFileSync(filePath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    return { ...DEFAULT_PREFERENCES };
  }

  const parsed = parsePreferencesContents(raw.toString('utf8'));
  if (!parsed.valid) {
    const preserved = preserveInvalidPreferences(filePath, raw);
    if (preserved.error) {
      onWarning(`设置文件无效，原文件未覆盖，但无法建立恢复副本：${preserved.error}`);
    } else {
      onWarning(`设置文件无效，已回退安全默认值；原内容保存在：${preserved.path}`);
    }
    return { ...DEFAULT_PREFERENCES };
  }
  return normalizePreferences(parsed.value, displays);
}

function preserveInvalidPreferences(filePath, raw) {
  const target = path.resolve(filePath);
  const digest = createHash('sha256').update(raw).digest('hex');
  const backup = `${target}.corrupt-${digest}`;
  try {
    if (fs.existsSync(backup)) {
      if (fs.readFileSync(backup).equals(raw)) return { path: backup };
      // A conflicting file at a content-addressed name is unexpected; preserve
      // the current bytes under a unique name instead of trusting or replacing it.
      const uniqueBackup = `${backup}-${randomUUID()}`;
      fs.writeFileSync(uniqueBackup, raw, { flag: 'wx' });
      return { path: uniqueBackup };
    }
    fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
    if (!fs.readFileSync(backup).equals(raw)) {
      return { error: '恢复副本与读取到的原始内容不一致。' };
    }
    return { path: backup };
  } catch (error) {
    return { error: error.message || '无法写入恢复副本。' };
  }
}

function writePreferences(filePath, value, displays = []) {
  const preferences = normalizePreferences(value, displays);
  const target = path.resolve(filePath);
  try {
    const existing = fs.readFileSync(target);
    if (!parsePreferencesContents(existing.toString('utf8')).valid) {
      const preserved = preserveInvalidPreferences(target, existing);
      if (preserved.error) {
        throw new Error('当前设置文件已损坏，无法先备份原内容，因此未覆盖它。请检查数据目录权限后重试。');
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(preferences, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
    fs.renameSync(temporary, target);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch { /* nothing to clean up */ }
    throw error;
  }
  return preferences;
}

function selectPetDisplay(preferences, displays, primaryDisplay) {
  const selected = displays.find((display) => String(display.id) === preferences.petDisplayId);
  return selected || displays[1] || primaryDisplay || displays[0] || null;
}

function petWindowBounds(area, width = PET_BASE_WIDTH, height = 340, padding = 20) {
  const safeWidth = Math.max(1, Math.min(Math.round(width), Math.round(area.width)));
  const safeHeight = Math.max(1, Math.min(Math.round(height), Math.round(area.height)));
  const maxX = area.x + area.width - safeWidth;
  const maxY = area.y + area.height - safeHeight;
  return {
    x: Math.min(Math.max(area.x + area.width - safeWidth - padding, area.x), maxX),
    y: Math.min(Math.max(area.y + area.height - safeHeight - padding, area.y), maxY),
    width: safeWidth,
    height: safeHeight,
  };
}

module.exports = {
  DEFAULT_PREFERENCES,
  normalizePreferences,
  readPreferences,
  selectPetDisplay,
  petWindowBounds,
  writePreferences,
};
