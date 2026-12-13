'use strict';
(function (root) {
  function restoreComposer({ input, text, document, scope, currentScope, blocked, changed,
    schedule = callback => root.requestAnimationFrame(callback), origin = document.activeElement }) {
    const available = () => currentScope() === scope && !blocked()
      && input.isConnected !== false && !input.disabled && !input.readOnly;
    if (typeof text !== 'string' || !text || !available()) return false;
    // Re-edit is local drafting, not a destructive replacement or a new send.
    const present = input.value === text || input.value.endsWith('\n' + text);
    const value = present ? input.value : input.value ? input.value + '\n' + text : text;
    input.value = value;
    changed(value);
    const focus = () => {
      if (!available() || input.value !== value) return;
      if (document.activeElement !== input && document.activeElement !== origin
          && document.activeElement !== document.body) return;
      input.focus({ preventScroll: true });
      input.setSelectionRange(value.length, value.length);
    };
    focus();
    // The click/native menu may restore focus after its handler returns.
    schedule(focus);
    return true;
  }
  function install({ api, document, currentScope, busy, quote, recall, edit, cancelQueued, toast, reminder }) {
    const bindings = new WeakMap();
    const live = (row, scope) => row.isConnected !== false && currentScope() === scope;
    function recalled(row, scope, messageId, editText = '') {
      row.replaceChildren(); row.className = 'message recalled-message';
      row.dataset.messageId = messageId || '';
      const label = document.createElement('span'); label.textContent = '你撤回了一条消息';
      const button = document.createElement('button'); button.type = 'button'; button.textContent = '重新编辑';
      let restoring = false;
      button.addEventListener('click', async () => {
        if (restoring) return;
        if (!live(row, scope) || busy()) return toast('请等待当前操作完成。');
        restoring = true;
        try {
          if (!editText && messageId) {
            const result = await recall(messageId, scope);
            if (!live(row, scope)) return;
            if (!result?.ok) return toast(result?.error || '无法恢复原文。');
            editText = result.edit_text || '';
          }
          if (editText && live(row, scope) && !busy()) edit(editText, scope, button);
        } finally { restoring = false; }
      });
      row.append(label, button);
      row.title = '本地聊天撤回；不撤销已发生的模型调用、QQ消息或已保存记忆。';
    }
    function bind(row, { role, text, parts, attachments = [] }) {
      const scope = currentScope();
      if (bindings.has(row)) row.removeEventListener('contextmenu', bindings.get(row));
      const handler = async event => {
        if (row.classList.contains('recalled-message') || document.getSelection()?.toString()) return;
        const bubble = event.target.closest?.('.bubble');
        if (!bubble || !row.contains(bubble)) return;
        event.preventDefault();
        const messageId = row.dataset.messageId || '';
        // The bubble menu always copies its original text, even over code.
        // Code-only copying belongs to the block's dedicated button.
        const selectedText = bubble.chatText ?? bubble.querySelector('.bubble-text')?.textContent ?? text;
        const queued = row.classList.contains('queued-user');
        const action = await api.chatContextMenu({ text: String(selectedText || ''), quote: Boolean(messageId),
          recall: role === 'user' && (queued || Boolean(messageId) && !busy()), batch: parts?.length > 1,
          ...(role==='assistant' && /^r_[a-f0-9]{24}$/.test(row.dataset.reminderSource||'')?{reminder:true}:{}) });
        if (!live(row, scope)) return;
        if(role==='assistant' && ['reminder-edit','reminder-cancel','reminder-details'].includes(action)
          && /^r_[a-f0-9]{24}$/.test(row.dataset.reminderSource||'')){
          reminder?.({personaId:row.dataset.reminderPersona,source:row.dataset.reminderSource,action:action.slice(9)});return;
        }
        if (action === 'quote' && messageId) quote({ messageId, role, content: text });
        if (action !== 'recall' || role !== 'user') return;
        if (queued) {
          const item = cancelQueued(row);
          if (item) recalled(row, scope, '', item.text);
          else toast('这条消息已开始发送；请等待结果后再撤回。');
          return;
        }
        if (busy()) return toast('回复进行中，暂不能撤回已投递消息。');
        if (!root.confirm('仅从本地后续聊天上下文撤回；已发生的模型调用、已保存记忆和 QQ 消息不撤销。继续吗？')) return;
        const result = await recall(messageId, scope);
        if (!live(row, scope)) return;
        if (!result?.ok) return toast(result?.error || '撤回失败，消息保留。');
        recalled(row, scope, messageId, result.edit_text || (attachments.length ? '' : text));
      };
      bindings.set(row, handler);
      row.addEventListener('contextmenu', handler);
    }
    return { bind, recalled };
  }
  function installDrop({ document, target, accept, unavailable, toast }) {
    const files = event => Array.from(event.dataTransfer?.types || []).includes('Files');
    let depth = 0, processing = false;
    const reset = () => { depth = 0; target.classList.remove('file-drag-over'); };
    // Prevent Electron navigating to any dropped file, including outside the composer.
    document.addEventListener('dragover', event => { if (files(event)) event.preventDefault(); });
    document.addEventListener('drop', event => { if (files(event)) { event.preventDefault(); reset(); } });
    target.addEventListener('dragenter', event => { if (files(event)) { event.preventDefault(); depth++; target.classList.add('file-drag-over'); } });
    target.addEventListener('dragleave', () => { if (--depth <= 0) reset(); });
    target.addEventListener('drop', async event => {
      if (!files(event)) return;
      event.preventDefault(); reset();
      if (processing || unavailable()) return toast('请等待当前上传/发送结束，并先发送或取消待发文字。');
      const dropped = Array.from(event.dataTransfer?.files || []);
      if (!dropped.length || dropped.length > 4) return toast('一次请拖入1–4个普通文件。');
      processing = true;
      try { await accept(dropped); } catch { toast('文件未能添加，请检查格式和大小。'); }
      finally { processing = false; }
    });
    root.addEventListener?.('blur', reset);
    return { reset };
  }
  const api = { install, installDrop, restoreComposer };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.whaleChatInteractions = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
