// Which applications may take text through the native value pattern - a whole-box replacement,
// so the list belongs to the safe path. It selects a backend only: an application that is not on
// the list still gets its text, by keyboard. Pure on purpose (no require, no fs, no environment)
// so main.js may call it from any layer and a test needs no running application.

const DEFAULT_NATIVE_WRITE_APPS = Object.freeze(['weixin.exe', 'wechat.exe']);
const MAX_NATIVE_WRITE_APPS = 32;
const MAX_NATIVE_WRITE_APP_LENGTH = 120;
const MAX_NATIVE_WRITE_APP_INPUT = MAX_NATIVE_WRITE_APPS * (MAX_NATIVE_WRITE_APP_LENGTH + 1);
const EXE_SUFFIX = /\.exe$/;
// Anything Windows refuses in a file name, plus wildcards. A wildcard would turn one line into
// "every application", so it is dropped rather than treated as a pattern.
const ILLEGAL_IN_APP_NAME = /[<>:"|?*\u0000-\u001f\u007f]/;
const LIST_SEPARATORS = /[,;\r\n]+/;
const PATH_SEPARATOR = /[\\/]/;

function appNameFrom(candidate) {
  if (typeof candidate !== 'string') return '';
  const trimmed = candidate.trim();
  if (!trimmed) return '';
  const fromPath = PATH_SEPARATOR.test(trimmed);
  const leaf = trimmed.split(PATH_SEPARATOR).pop().trim().replace(/^["']+|["']+$/g, '').trim();
  if (!leaf || leaf.length > MAX_NATIVE_WRITE_APP_LENGTH) return '';
  if (ILLEGAL_IN_APP_NAME.test(leaf)) return '';
  const lower = leaf.toLowerCase();
  const base = lower.replace(EXE_SUFFIX, '');
  // A name with no letter and no digit is punctuation, not an application image.
  if (!base || !/[\p{L}\p{N}]/u.test(base)) return '';
  // A full path must name an image, so it has to end in .exe; only a bare name may omit it
  // ("WeChat" means wechat.exe) - that keeps the default readable as "Weixin, WeChat".
  if (fromPath && !EXE_SUFFIX.test(lower)) return '';
  return base + '.exe';
}

function candidateList(value) {
  if (Array.isArray(value)) return value.slice(0, MAX_NATIVE_WRITE_APPS * 4);
  if (typeof value !== 'string') return [];
  const candidates = [];
  for (const chunk of value.slice(0, MAX_NATIVE_WRITE_APP_INPUT).split(LIST_SEPARATORS)) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    // A chunk holding a path stays whole: "C:\Program Files\WeChat\WeChat.exe" must not be torn
    // into "Program" and "Files\WeChat\WeChat.exe" by the whitespace rule.
    if (PATH_SEPARATOR.test(trimmed)) candidates.push(trimmed);
    else candidates.push(...trimmed.split(/\s+/));
  }
  return candidates;
}

function cleanNativeWriteApps(value) {
  const unique = new Set();
  for (const candidate of candidateList(value)) {
    const name = appNameFrom(candidate);
    if (!name || unique.has(name)) continue;
    unique.add(name);
    if (unique.size >= MAX_NATIVE_WRITE_APPS) break;
  }
  return [...unique];
}

// Blank or unusable input falls back to the default list: today's behaviour, never wider.
// An explicitly empty list means the opposite of "allow everything" - keyboard input only.
function normalizeNativeWriteApps(value) {
  if (Array.isArray(value) && value.length === 0) return [];
  const cleaned = cleanNativeWriteApps(value);
  return cleaned.length ? cleaned : [...DEFAULT_NATIVE_WRITE_APPS];
}

// Basename match, case-insensitive: the identity imagePath may arrive as a full path or a bare
// name, and a list entry may be written either way. An absent or empty list matches nothing -
// the fallback is typing, never "any application".
function matchesNativeWriteApp(imagePath, apps) {
  if (typeof imagePath !== 'string') return false;
  const leaf = imagePath.split(PATH_SEPARATOR).pop().trim().toLowerCase();
  if (!leaf) return false;
  return cleanNativeWriteApps(apps).includes(leaf);
}

module.exports = {
  DEFAULT_NATIVE_WRITE_APPS,
  MAX_NATIVE_WRITE_APPS,
  MAX_NATIVE_WRITE_APP_LENGTH,
  MAX_NATIVE_WRITE_APP_INPUT,
  cleanNativeWriteApps,
  matchesNativeWriteApp,
  normalizeNativeWriteApps,
};
