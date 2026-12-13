'use strict';
// Main-owned polling of the original inbox/outbox; no scheduler or QQ sender.
const { createHash } = require('node:crypto');
const PID = /^p_[a-f0-9]{8}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const digest = value => createHash('sha256').update(value).digest('hex');
function create(deps) {
  let stopped = false, polling = false, generating = false, timer;
  const win = () => deps.window();
  const current = (pid, epoch) => !stopped && deps.ready() === true
    && deps.view.current().personaId === pid && deps.view.current().epoch === epoch;
  const focused = () => { try { return win()?.isFocused() === true && win()?.isVisible() === true; } catch { return false; } };
  const emit = (kind, personaId) => { try { win()?.webContents?.send('r37:delivery', { kind, personaId }); } catch {} };
  function notify({ category, personaId, id, text, recorded }) {
    if (stopped || !PID.test(personaId || '') || !ID.test(id || '') || recorded !== true
        || !['reply', 'reminder', 'proactive'].includes(category)) return false;
    const key = digest(category + ':' + personaId + ':' + id), prefs = deps.preferences();
    if ((prefs.r37NotificationSeen || []).includes(key)) return false;
    // Persist before showing: a crash never repeats a notification. This is not a read receipt.
    try { deps.remember(key); } catch { return false; }
    const busyReminder=category==='reminder' && deps.view?.current?.()?.busy===true;
    if ((focused() && !busyReminder) || prefs['r37Notify_' + category] === false) return false;
    const title = { reply: '鲸鱼娘回复了你', reminder: '鲸鱼娘的到期提醒', proactive: '鲸鱼娘来接话了' }[category];
    const body = prefs.r37NotifyPreview === true && typeof text === 'string'
      ? text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, 180) : '打开工作台查看；通知不代表已读。';
    const result = deps.notifier.notify({ key, title, body, onActivate() {
      if (stopped) return;
      try { const w = win(); if (!w || w.isDestroyed()) return;
        if (w.isMinimized?.()) w.restore(); w.show(); w.focus();
        emit('activate', personaId);
      } catch {}
    } });
    if (!result) { try { win()?.flashFrame?.(true); } catch {} }
    return result;
  }
  async function pulse() {
    if (stopped || polling || deps.ready() !== true) return;
    const view = deps.view.current(), pid = view.personaId, epoch = view.epoch;
    const w = win();
    if (!PID.test(pid) || !w || w.isDestroyed()) return;
    polling = true;
    try {
      const receipt = await deps.postView({ personaId: pid, viewEpoch: epoch,
        visible: w.isVisible() === true && w.isMinimized?.() !== true, chatting: view.busy,
        focused: w.isFocused?.() === true && w.isVisible() === true && w.isMinimized?.() !== true && deps.locked() === false });
      if (receipt?.ok !== true || !current(pid, epoch)) return;
      const inbox = await deps.request('/app/api/daily-inbox?persona_id=' + pid);
      if (!current(pid, epoch)) return;
      if (inbox?.ok === true && Array.isArray(inbox.items) && inbox.items.length <= 100) {
        for (const item of inbox.items) {
          if (!current(pid, epoch)) return;
          if (item?.personaId !== pid || !ID.test(item.id || '') || item.historyStatus !== 'recorded'
              || !/^[a-f0-9]{32}$/.test(item.messageId || '') || item.status !== 'pending'
              || typeof item.text !== 'string' || item.text.length > 1200) continue;
          // The original inbox already committed history; ACK consumes presentation only.
          const ack = await deps.request('/app/api/daily-inbox/ack', { method: 'POST', body: JSON.stringify({ personaId: pid, id: item.id }) });
          if (!current(pid, epoch)) return;
          if (ack?.ok === true && ack.acknowledged === true && ack.id === item.id) {
            emit('history', pid); notify({ category: 'reminder', personaId: pid, id: item.id, text: item.text, recorded: true });
          }
        }
      }
      if (view.busy) return; // Reminders do not wait for a long primary generation.
      const pending = await deps.request('/app/api/r27/proactive/pending?persona_id=' + pid);
      if (!current(pid, epoch)) return;
      if (pending?.ok === true && Array.isArray(pending.items) && pending.items.length <= 20) {
        for (const item of pending.items) {
          if (!current(pid, epoch)) return;
          if (!ID.test(item?.event_id || '') || typeof item.text !== 'string' || item.text.length > 280 || item.status !== 'queued') continue;
          const ack = await deps.request('/app/api/r27/proactive/ack', { method: 'POST', body: JSON.stringify({ personaId: pid, eventId: item.event_id }) });
          if (!current(pid, epoch)) return;
          if (ack?.ok === true && ack.status === 'presented' && ack.historyStatus?.status === 'recorded') {
            emit('history', pid); notify({ category: 'proactive', personaId: pid, id: item.event_id, text: item.text, recorded: true });
          }
        }
      }
      if (!generating && current(pid, epoch) && deps.locked() !== true) {
        generating = true;
        // Separate from heartbeat/inbox: a slow bounded generation cannot stop view freshness.
        void deps.tick(pid).catch(() => {}).finally(() => { generating = false; });
      }
    } catch { /* original idempotent reads may be polled again, never repeat a model send here */ }
    finally { polling = false; }
  }
  function reply(pid, requestId, result) {
    if (result?.ok !== true || result.history_warning || result.historyStatus === 'unknown'
        || !/^[a-f0-9]{32}$/.test(result.message_id || '')) return false;
    const content = typeof result.text === 'string' ? result.text : typeof result.reply === 'string' ? result.reply
      : Array.isArray(result.parts) ? result.parts.map(x => typeof x === 'string' ? x : x?.text || '').join('\n') : '';
    return notify({ category: 'reply', personaId: pid, id: result.message_id || requestId, text: content, recorded: true });
  }
  function start() { if (!timer && !stopped) { timer = deps.every(() => { void pulse(); }, 15000); timer?.unref?.(); } }
  function stop() { stopped = true; deps.clear(timer); deps.notifier.dismiss(); }
  return { pulse, notify, reply, start, stop };
}
module.exports = { create };
