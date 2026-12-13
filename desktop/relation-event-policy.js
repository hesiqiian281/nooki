'use strict';
function bodyFor(payload) {
  if (!payload || typeof payload.personaId !== 'string' || (payload.personaId && !/^p_[a-f0-9]{8}$/.test(payload.personaId))
      || !['hybrid', 'companion', 'work'].includes(payload.mode)
      || !Number.isSafeInteger(payload.revision) || payload.revision < 0
      || !['confirm', 'correct'].includes(payload.action)) throw new Error('关系事件参数无效。');
  if (typeof payload.reason !== 'string' || payload.reason.trim().length < 2 || payload.reason.length > 120) throw new Error('请填写 2–120 字说明。');
  const value = { persona_id: payload.personaId, mode: payload.mode, revision: payload.revision, reason: payload.reason, action: payload.action };
  if (payload.action === 'confirm') {
    if (payload.confirmed !== true || !['support', 'promise_kept', 'repair', 'boundary', 'trust_loss'].includes(payload.kind)
        || !/^[a-f0-9]{32}$/.test(payload.sourceMessageId || '') || typeof payload.quote !== 'string'
        || payload.quote.length < 2 || payload.quote.length > 120) throw new Error('请选择用户原话并明确确认。');
    Object.assign(value, { kind: payload.kind, source_message_id: payload.sourceMessageId, quote: payload.quote, confirmed: true });
  } else {
    if (typeof payload.eventId !== 'string' || !/^[a-f0-9]{32}$/.test(payload.eventId)) throw new Error('事件标识无效。');
    value.event_id = payload.eventId;
  }
  const body = JSON.stringify(value);
  if (Buffer.byteLength(body) > 4096) throw new Error('关系事件请求过大。');
  return body;
}
module.exports = { bodyFor };
