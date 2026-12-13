'use strict';
const actions = ['remember', 'approve', 'dismiss', 'correct', 'delete', 'share', 'unshare', 'settings', 'cancel', 'retry', 'pin', 'unpin', 'qq_link'];
function validRole(id) { return typeof id === 'string' && (id === '' || /^p_[a-f0-9]{8}$/.test(id)); }
function bodyFor(payload) {
  if (!payload || !validRole(payload.personaId) || !actions.includes(payload.action)
    || !Number.isSafeInteger(payload.revision) || payload.revision < 0 || !/^[a-f0-9]{64}$/.test(payload.factsRevision || '') || !/^[a-f0-9]{32}$/.test(payload.requestId || '')) throw new Error('记忆参数无效。');
  const out = { persona_id: payload.personaId, revision: payload.revision, facts_revision: payload.factsRevision, request_id: payload.requestId, action: payload.action };
  const allowed = { remember: ['text', 'category', 'confirmed', 'shared', 'share_confirmed', 'sensitive_confirmed'],
    correct: ['id', 'text', 'confirmed', 'sensitive_confirmed'], settings: ['enabled', 'auto_preferences'],
    approve: ['id', 'confirmed'], dismiss: ['id', 'confirmed'], delete: ['id', 'confirmed'], pin: ['id', 'confirmed'], unpin: ['id', 'confirmed'],
    share: ['id', 'confirmed', 'share_confirmed'], unshare: ['id', 'confirmed'], cancel: ['id'], retry: ['id'], qq_link: ['qq_user', 'confirmed', 'unified'] };
  for (const key of allowed[payload.action]) if (payload[key] !== undefined) out[key] = payload[key];
  for (const key of ['confirmed', 'shared', 'share_confirmed', 'sensitive_confirmed', 'enabled', 'auto_preferences', 'unified']) {
    if (key in out && typeof out[key] !== 'boolean') throw new Error('确认／开关必须是布尔值。');
  }
  if ('text' in out && (typeof out.text !== 'string' || out.text.trim().length < 2 || out.text.length > 400)) throw new Error('记忆内容需为 2–400 字。');
  if ('id' in out && (typeof out.id !== 'string' || !/^(?:m_[a-f0-9]{10}|[a-f0-9]{32})$/.test(out.id))) throw new Error('记忆标识无效。');
  if (payload.action === 'qq_link' && (!payload.personaId || typeof out.qq_user !== 'string' || (out.qq_user !== '' && !/^[1-9][0-9]{4,11}$/.test(out.qq_user)))) throw new Error('请选择独立角色并填写精确 QQ 账号。');
  if (!['settings', 'cancel', 'retry'].includes(payload.action) && out.confirmed !== true) throw new Error('请确认记忆操作。');
  if (Buffer.byteLength(JSON.stringify(out), 'utf8') > 8192) throw new Error('记忆请求超过限制。');
  return JSON.stringify(out);
}
module.exports = { bodyFor, validRole };
