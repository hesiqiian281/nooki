(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  else root.whaleRelationEvents = value.create(root.document, root.whaleApp);
})(globalThis, function () {
  'use strict';
  function payload(context, draft) {
    return { ...draft, personaId: context.personaId, mode: context.mode, revision: context.relationship?.growth_revision || 0 };
  }
  function create(document, api) {
    const $ = id => document.getElementById(id);
    let hooks;
    let roleKey = '';
    let sources = [];
    function status(value) { $('relation-event-status').textContent = value; }
    function list(events) {
      $('relation-events-list').replaceChildren(...events.map(event => {
        const li = document.createElement('li');
        const text = document.createElement('span');
        text.textContent = `${event.label} · ${event.quote} · ${event.corrected || event.correction ? '已纠正，不再采信' : '已登记'}${event.correction ? ' · ' + event.correction.reason : ''}`;
        li.append(text);
        if (!event.corrected && !event.correction) {
          const button = document.createElement('button');
          button.type = 'button'; button.className = 'text-button'; button.textContent = '纠正此证据';
          button.addEventListener('click', () => { void submit({ action: 'correct', eventId: event.id, reason: $('relation-event-reason').value }); });
          li.append(button);
        }
        return li;
      }));
    }
    function render(value) {
      if (!hooks) return;
      const context = hooks.context();
      const key = context.personaId + '/' + context.mode;
      if (key !== roleKey) {
        $('relation-event-quote').value = ''; $('relation-event-reason').value = '';
        $('relation-event-confirmed').checked = false; status(''); roleKey = key;
      }
      sources = context.sources || [];
      const selected = $('relation-event-source').value;
      $('relation-event-source').replaceChildren(...[{ message_id: '', content: '请选择本会话用户原话' }, ...sources].map(row => {
        const option = document.createElement('option'); option.value = row.message_id; option.textContent = row.content.slice(0, 60); return option;
      }));
      if (sources.some(row => row.message_id === selected)) $('relation-event-source').value = selected;
      list(value?.relation_events || []);
      $('relation-events-panel').querySelectorAll('input, textarea, select, button').forEach(control => {
        control.disabled = context.busy || !value?.enabled;
      });
    }
    async function submit(draft) {
      if (!hooks) return;
      const context = hooks.context();
      if (context.busy || !context.relationship?.enabled) return;
      hooks.busy(true); render(context.relationship);
      try {
        const result = await api.relationEvent(payload(context, draft));
        if (!result?.ok) throw new Error(result?.error || '尚未确认保存，请刷新核对，未自动重试。');
        hooks.accept(result.relationship);
        $('relation-event-confirmed').checked = false;
        status(draft.action === 'correct' ? '已记录纠正；证据不再采信，未倒算关系数值。' : '事件已登记；用户报告不等于客观事实核验。');
      } catch (error) { status(error.message); }
      finally { hooks.busy(false); render(hooks.context().relationship); }
    }
    $('relation-event-source').addEventListener('change', () => {
      $('relation-event-quote').value = (sources.find(row => row.message_id === $('relation-event-source').value)?.content || '').slice(0, 120);
      $('relation-event-confirmed').checked = false;
    });
    $('relation-event-submit').addEventListener('click', () => { void submit({ action: 'confirm', sourceMessageId: $('relation-event-source').value,
      quote: $('relation-event-quote').value, kind: $('relation-event-kind').value, reason: $('relation-event-reason').value, confirmed: $('relation-event-confirmed').checked }); });
    $('relation-events-refresh').addEventListener('click', async () => {
      if (!hooks || hooks.context().busy) return;
      const context = hooks.context(); hooks.busy(true); render(context.relationship);
      let loaded;
      try {
        const result = await api.relationEvents(context.personaId);
        if (!result?.ok) throw new Error(result?.error || '日志无法读取');
        loaded = result.events || [];
        status('显示保留的全部事件；最多 256 条，满后不自动删除。');
      } catch (error) { status(error.message); }
      finally { hooks.busy(false); render(hooks.context().relationship); if (loaded) list(loaded); }
    });
    return { bind(value) { hooks = value; }, render };
  }
  return { create, payload };
});
