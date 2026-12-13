'use strict';
(() => {
  const api = window.n1Trial, byId = id => document.getElementById(id);
  let sending = false;
  const notice = value => { byId('notice').textContent = value || ''; };
  function render(state) {
    if (state.error) { notice(state.error); return false; }
    if (state.revision !== 'ph1-r22-b-dsh-controlled' || state.model !== 'deepseek-flash'
        || state.thinking?.type !== 'enabled' || state.reasoning_effort !== 'max') {
      notice('后端身份或MAX参数不符合试用版，已停止。'); return false;
    }
    byId('version').textContent = state.revision + ' · B / 聊天MAX / DSH OFF · 独立资料';
    byId('key-status').textContent = state.keyReady ? '已用于本次会话，退出即移除' : '未填写';
    byId('input').disabled = byId('send').disabled = !state.keyReady || state.faulted || sending;
    byId('persona').textContent = state.persona;
    byId('short-style').textContent = state.style;
    const messages = byId('messages');
    if (state.rows.length) messages.replaceChildren();
    for (const row of state.rows.filter(row => row.content)) {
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
    let pendingNotice = '';
    sending = true; byId('send').disabled = byId('input').disabled = true;
    byId('send').textContent = '受理中'; notice('正在核对消息用途。');
    try {
      const state = await api.send(text); sending = false;
      if (state.work) {
        renderWork(state.state); pendingNotice = state.routed.message || (state.routed.kind === 'duplicate' ? '同一来源消息没有重复创建任务。' : '任务已待批准，尚未执行。'); notice(pendingNotice);
        byId('input').value = '';
      } else if (render(state) && !state.error) byId('input').value = '';
      else if (state.error) pendingNotice = state.error;
    } catch { notice('本地连接中断，没有自动重发。'); }
    finally {
      sending = false; byId('send').textContent = '发送';
      const state = await api.state(); render(state); if (pendingNotice) notice(pendingNotice); if (!byId('input').disabled) byId('input').focus();
    }
  });
  const phases = { awaiting_approval: '待批准', approval_dialog: '等待你的批准', running: '正在只读核对',
    verifying: '主机正在核验', cancelling: '正在停止，尚未确认回收', completed: '已完成（字面核对）',
    partial: '部分完成', pending: '待核实', failed: '失败，未自动重试', cancelled: '已取消', denied: '已拒绝',
    expired: '已过期', uncertain: '结果或退出未确认' };
  const progress = { executor_started: '执行器已启动', reading: '范围核对通过，正在读取', read_completed: '读取已返回，等待主机核验' };
  const expanded = new Set();
  function renderWork(state) {
    if (state.error) notice(state.error);
    const list = byId('work-tasks'); list.replaceChildren();
    for (const task of state.tasks || []) {
      const card = document.createElement('article'); card.className = 'work-task';
      const heading = document.createElement('strong'); heading.textContent = phases[task.phase] || '状态未确认';
      const source = document.createElement('p'); source.textContent = task.sourceText;
      const identity = document.createElement('p'); identity.className = 'muted';
      identity.textContent = `任务 ${task.id} · ${task.resourceName} · 截止 ${new Date(task.deadline).toLocaleTimeString()}`;
      card.append(heading, source, identity);
      if (task.phase === 'awaiting_approval') {
        const approve = document.createElement('button'); approve.textContent = '核对范围并批准';
        approve.onclick = async () => renderWork(await window.readonlyWork.approve(task.id)); card.append(approve);
      }
      if (['awaiting_approval', 'approval_dialog', 'running', 'verifying', 'cancelling'].includes(task.phase)) {
        const stop = document.createElement('button'); stop.textContent = '停止任务'; stop.disabled = task.phase === 'cancelling';
        stop.onclick = async () => renderWork(await window.readonlyWork.cancel(task.id)); card.append(stop);
      }
      const details = document.createElement('details'); details.open = expanded.has(task.id);
      const summary = document.createElement('summary'); summary.textContent = '查看公开进度与范围';
      const body = document.createElement('pre'); body.textContent = `资源SHA256：${task.resourceSHA256}\nDSH最多2次 / OFF / 每次8192 / 零重试\n人民币条件预留上限：${task.budget.ceilingCNY}元；非供应商硬限额\n`
        + (task.progress.some(item => item.phase === 'reading') ? `已批准工具：whale_read_resource / ${task.resourceId} / 最多一次\n` : '')
        + task.progress.map(item => `${new Date(item.at).toLocaleTimeString()} ${progress[item.phase] || '状态变化'}`).join('\n');
      details.append(summary, body); details.ontoggle = () => details.open ? expanded.add(task.id) : expanded.delete(task.id);
      card.append(details);
      if (task.result) {
        const result = document.createElement('pre'); result.className = 'work-result';
        result.textContent = task.result.report || `${phases[task.phase] || task.phase}\n${(task.result.unverified || []).join('\n')}`;
        card.append(result);
        const boundary = document.createElement('p'); boundary.className = 'muted';
        boundary.textContent = task.result.execution || '未取得完整核验结果。'; card.append(boundary);
      }
      list.append(card);
    }
  }
  window.readonlyWork.onChanged(renderWork);
  window.readonlyWork.state().then(renderWork);
  byId('input').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault(); byId('composer').requestSubmit();
    }
  });
  api.state().then(state => { if (render(state)) api.ready(state.revision); }).catch(() => notice('后端未就绪，未连接旧工作台。'));
})();
