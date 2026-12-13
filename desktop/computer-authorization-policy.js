'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { COMPUTER_AUTHORIZATION_POLICY_VERSION } = require('./computer-task-protocol');
const { canApproveApplication } = require('./windows-app-identity');

const emptyPolicy = () => ({ version: COMPUTER_AUTHORIZATION_POLICY_VERSION, revision: '', recipientRevision: '', apps: [] });
function normalizeAlias(raw) {
  if (raw === undefined || raw === '') return '';
  return typeof raw === 'string' && raw.length <= 40 && /^[\p{L}\p{N} _.-]+$/u.test(raw) && raw.trim() ? raw.trim() : null;
}
function normalizeRecipient(raw) {
  if (raw?.configured !== true || typeof raw.recipient !== 'string' || raw.recipient.length > 300
      || typeof raw.model !== 'string' || !raw.model || raw.model.length > 160
      || typeof raw.revision !== 'string' || !/^[a-f0-9]{64}$/.test(raw.revision)) return null;
  try { const url = new URL(raw.recipient); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || url.search || url.hash || url.pathname !== '/') return null; } catch { return null; }
  return Object.freeze({ recipient: raw.recipient, model: raw.model, revision: raw.revision, visionTools: 'unverified' });
}
function appRecord(identity) {
  const alias = normalizeAlias(identity?.alias);
  if (alias === null) return null;
  if (typeof identity?.imagePath !== 'string' || !path.win32.isAbsolute(identity.imagePath)
      || identity.imagePath.startsWith('\\\\') || !/\.exe$/i.test(identity.imagePath)
      || /[\u0000-\u001f]/.test(identity.imagePath) || identity.imagePath.length > 2048
      || typeof identity.imageSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(identity.imageSha256)) return null;
  if (!canApproveApplication(identity)) return null;
  const id = 'app_' + crypto.createHash('sha256').update(identity.imagePath.toLowerCase() + '\n' + identity.imageSha256).digest('hex').slice(0, 24);
  const stem = path.win32.basename(identity.imagePath).replace(/\.exe$/i, '');
  const aliases = stem.toLowerCase() === 'notepad' ? ['记事本', 'notepad'] : [stem];
  if (alias && !aliases.includes(alias)) aliases.push(alias);
  return { id, name: alias || (stem.toLowerCase() === 'notepad' ? '记事本' : stem), imagePath: identity.imagePath,
    imageSha256: identity.imageSha256, aliases, ...(alias ? { alias } : {}) };
}
function readAuthorizationPolicy(filePath) {
  try {
    const bytes = fs.readFileSync(filePath); if (bytes.length > 65536) return emptyPolicy();
    const raw = JSON.parse(bytes.toString('utf8'));
    if (raw.version !== COMPUTER_AUTHORIZATION_POLICY_VERSION || !/^[a-f0-9]{48}$/.test(raw.revision)
        || !/^[a-f0-9]{64}$/.test(raw.recipientRevision) || !Array.isArray(raw.apps) || raw.apps.length > 16) return emptyPolicy();
    const apps = raw.apps.map(row => {
      if (typeof row?.imagePath !== 'string' || typeof row?.imageSha256 !== 'string'
          || !path.win32.isAbsolute(row.imagePath) || row.imagePath.startsWith('\\\\')
          || /[\u0000-\u001f]/.test(row.imagePath) || !/\.exe$/i.test(row.imagePath)
          || row.imagePath.length > 2048 || !/^[a-f0-9]{64}$/.test(row.imageSha256)) throw new Error('invalid');
      const result = appRecord(row); if (!result) throw new Error('blocked');
      if (Object.hasOwn(row, 'launch')) {
        const launch = require('./computer-app-catalog').normalizeLaunch(row.launch, result);
        if (!launch) throw new Error('invalid launch'); result.launch = launch;
      }
      return result;
    });
    return { version: raw.version, revision: raw.revision, recipientRevision: raw.recipientRevision, apps };
  } catch { return emptyPolicy(); }
}
function saveAuthorizationPolicy(filePath, policy) {
  const temporary = `${filePath}.${crypto.randomUUID()}.tmp`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  try { fs.writeFileSync(temporary, JSON.stringify(policy, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporary, filePath); } finally { try { fs.unlinkSync(temporary); } catch { /* already published */ } }
}
function approveApplication(filePath, identity, recipient, launch = null) {
  const record = appRecord(identity); if (!record || !recipient) throw new Error('invalid approval');
  if (launch) {
    const validated = require('./computer-app-catalog').normalizeLaunch(launch, record);
    if (!validated) throw new Error('invalid launch approval'); record.launch = validated;
  }
  const previous = readAuthorizationPolicy(filePath);
  const apps = previous.recipientRevision === recipient.revision ? previous.apps.filter(row => row.id !== record.id) : [];
  if (apps.length >= 16) throw new Error('application limit');
  const policy = { version: COMPUTER_AUTHORIZATION_POLICY_VERSION, revision: crypto.randomBytes(24).toString('hex'),
    recipientRevision: recipient.revision, apps: [...apps, record] };
  saveAuthorizationPolicy(filePath, policy); return policy;
}
module.exports = { emptyPolicy, normalizeRecipient, normalizeAlias, appRecord, readAuthorizationPolicy, saveAuthorizationPolicy, approveApplication };
