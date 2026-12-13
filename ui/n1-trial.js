'use strict';
(() => {
  const api = window.n1Trial, byId = id => document.getElementById(id);
  let sending = false;
  const notice = value => { byId('notice').textContent = value || ''; };
  function render(state) {
    if (state.error) { notice(state.error); return false; }
    if (state.revision !== 'ph1-r20-n1-max-isolated' || state.model !== 'deepseek-flash'
        || state.thinking?.type !== 'enabled' || state.reasoning_effort !== 'max') {
      notice('后端身份或MAX参数不符合试用版，已停止。'); return false;
    }
    byId('version').textContent = state.revision + ' · 工作＋陪伴 · 独立资料';
    byId('key-status').textContent = state.keyReady ? '已用于本次会话，退出即移除' : '未填写';
    byId('input').disabled = byId('send').disabled = !state.keyReady || state.faulted || sending;
    byId('persona').textContent = state.persona;
    const messages = byId('messages');
    if (state.rows.length) messages.replaceChildren();
    for (const row of state.rows) {
      const element = document.createElement('article'); element.className = 'message ' + row.role;
      const label = document.createElement('div'); label.className = 'speaker';
      label.textContent = (row.role === 'user' ? '你' : '鲸鱼娘') + ' · '
        + new Date(row.ts * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      const bubble = document.createElement('div'); bubble.className = 'bubble';
      const bubbles = window.whaleChatPresentation.renderText(document, bubble, row.content, undefined,
        row.role === 'user', async value => { if (!await api.copy(value)) throw Error('copy_failed'); });
      element.append(label, ...bubbles);
      for (const part of bubbles) part.addEventListener('contextmenu', async event => {
        if (document.getSelection()?.toString()) return;
        event.preventDefault(); await api.chatContextMenu({ text: part.chatText ?? row.content });
      });
      if (row.meta?.desktop_input_pending) {
        const pending = document.createElement('div'); pending.className = 'pending';
        pending.textContent = '未确认收到回复 · 不会自动补发'; element.append(pending);
      }
      messages.append(element);
    }
    messages.scrollTop = messages.scrollHeight;
    notice(state.lastError);
    return true;
  }
  byId('key-form').addEventListener('submit', async event => {
    event.preventDefault();
    const value = byId('key').value; byId('key').value = '';
    const state = await api.credential(value); if (render(state) && state.keyReady) {
      byId('setup').open = false; byId('input').focus();
    }
  });
  byId('forget-key').addEventListener('click', async () => render(await api.credential('')));
  byId('quit').addEventListener('click', () => api.quit());
  byId('composer').addEventListener('submit', async event => {
    event.preventDefault();
    const text = byId('input').value;
    if (sending || !text.trim()) return;
    sending = true; byId('send').disabled = byId('input').disabled = true;
    byId('send').textContent = '回复中'; notice('MAX正在思考与回复；关闭窗口不能撤销已发请求。');
    try {
      const state = await api.send(text); sending = false;
      if (render(state) && !state.error) byId('input').value = '';
    } catch { notice('本地连接中断，没有自动重发。'); }
    finally {
      sending = false; byId('send').textContent = '发送';
      const state = await api.state(); render(state); if (!byId('input').disabled) byId('input').focus();
    }
  });
  byId('input').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault(); byId('composer').requestSubmit();
    }
  });
  api.state().then(state => { if (render(state)) api.ready(state.revision); }).catch(() => notice('后端未就绪，未连接旧工作台。'));
})();
