(function (root) {
  'use strict';
  const PID = /^p_[a-f0-9]{8}$/, ASSET = /^u_[a-f0-9]{32}$/;
  const STATES = new Set(['queued', 'suppressed', 'provider_unavailable', 'inflight', 'pending',
    'cooldown_or_changed', 'budget_or_calls', 'blocked', 'discarded', 'unknown', 'not_authorized']);
  const GENERIC = new Set(['本角色已导入图片', '内置图标/资源预览', '未标注', '本地图片', '图片']);
  const labelValid = value => typeof value === 'string' && value.length <= 40 && !/[\u0000-\u001f\u007f]/.test(value);
  function create(document, api, options = {}) {
    let persona = '', generation = 0, ticking = false, sequence = 0, messageGeneration = 0;
    const images = new Map(), recalled = new Set();
    const panels = new Set();
    const visible = options.isVisible || (() => document.visibilityState === 'visible');
    const selected = options.getPersona || (() => persona);
    const node = (tag, value = '') => { const element = document.createElement(tag); element.textContent = value; return element; };
    const active = (pid, epoch) => epoch === generation && pid === persona && PID.test(pid)
      && selected() === pid && visible() === true;
    function clearPanel(panel) {
      panel.request++;
      panel.list.replaceChildren();
      panel.status.textContent = '当前角色标签，尚未读取';
      panel.targetStatus.textContent = '默认创建端为桌面；QQ 未授权，不会外发';
      panel.refresh.disabled = !PID.test(persona);
    }
    function setPersona(value) {
      const next = typeof value === 'string' && PID.test(value) ? value : '';
      if (next === persona) return;
      persona = next; generation++;
      resetMessages(); recalled.clear();
      for (const panel of panels) { clearPanel(panel); if (PID.test(persona)) void refresh(panel); }
    }
    async function saveLabel(panel, input, button, status, assetId, pid, epoch) {
      if (button.disabled || !active(pid, epoch)) return;
      const label = input.value;
      if (!labelValid(label)) { status.textContent = '标签最多40字，请使用单行文字'; return; }
      button.disabled = input.disabled = true; status.textContent = '等待本机确认与保存回执';
      try {
        const result = await api.labelSticker({ personaId: pid, assetId, label });
        if (!active(pid, epoch) || panel.list.isConnected === false) return;
        if (result?.cancelled === true) { status.textContent = '已取消，标签未保存'; return; }
        if (result?.ok === true && result.asset_id === assetId && labelValid(result.label) && result.label === label.trim()) {
          input.value = result.label;
          status.textContent = result.label ? '标签已保存；下次同角色聊天可参与选图' : '标签已清空；不参与模型选图';
        } else status.textContent = '保存回执未确认，请刷新核对；没有自动重试';
      } catch { if (active(pid, epoch)) status.textContent = '保存回执未确认，请刷新核对；没有自动重试'; }
      finally { if (active(pid, epoch)) button.disabled = input.disabled = false; }
    }
    async function refresh(panel) {
      const pid = persona, epoch = generation;
      if (!active(pid, epoch)) return false;
      const request = ++panel.request;
      panel.refresh.disabled = true; panel.list.replaceChildren(); panel.status.textContent = '读取当前角色标签';
      const isCurrent = () => active(pid, epoch) && request === panel.request;
      const results = await Promise.allSettled([
        Promise.resolve().then(() => api.getStickerCatalog(pid)),
        Promise.resolve().then(() => api.deliveryTarget(pid)),
      ]);
      if (!isCurrent()) return false;
      const catalog = results[0].status === 'fulfilled' ? results[0].value : null;
      if (catalog?.ok === true && Array.isArray(catalog.items) && catalog.items.length <= 256) {
        let count = 0;
        for (const item of catalog.items) {
          if (typeof item?.asset_id !== 'string' || !ASSET.test(item.asset_id)) continue;
          if (++count > 64) break;
          const row = node('div'), caption = node('label', item.asset_id), input = node('input');
          input.type = 'text'; input.maxLength = 40; input.placeholder = '最多40字；留空不参与模型选图';
          input.value = labelValid(item.label) && !GENERIC.has(item.label.trim()) ? item.label.trim() : '';
          const save = node('button', '确认并保存标签'), status = node('small'); save.type = 'button';
          caption.append(input); row.append(caption, save, status); panel.list.append(row);
          save.addEventListener('click', () => saveLabel(panel, input, save, status, item.asset_id, pid, epoch));
        }
        panel.status.textContent = count ? '仅列本角色导入图片；无标签不进入模型目录' : '本角色还没有导入图片；应用图标不会冒充表情';
      } else panel.status.textContent = '标签目录读取未确认，不表示没有图片';
      const target = results[1].status === 'fulfilled' ? results[1].value : null;
      panel.targetStatus.textContent = target?.ok === true && target.personaId === pid
        && target.defaultTarget === 'desktop' && target.qqAvailable === false && target.permissionStatus === 'not_authorized'
        && target.schedulerOwner === 'r28-desktop'
        ? '默认创建端：桌面；QQ 未授权；调度所有者：r28-desktop'
        : '送达状态未确认；未改变默认桌面，也未启用QQ';
      panel.refresh.disabled = false;
      return true;
    }
    function mountSettings(container) {
      if (!container || typeof container.append !== 'function') return null;
      const box = node('section'), title = node('strong', '本角色表情标签与送达边界');
      const explanation = node('p', '标签和不透明ID会随本角色当前聊天发给模型，用于同轮选图；图片不额外识图或外发。标签只是描述，不产生权限；无标签不选图。');
      const refreshButton = node('button', '刷新当前角色标签'); refreshButton.type = 'button';
      const status = node('p'), list = node('div'), target = node('fieldset'), legend = node('legend', '新提醒默认送达目标（只读）');
      const desktop = node('input'), qq = node('input'), desktopLabel = node('label', '桌面：创建端'), qqLabel = node('label', 'QQ：未授权');
      const name = 'r28-target-' + ++sequence;
      desktop.type = qq.type = 'radio'; desktop.name = qq.name = name;
      desktop.checked = true; qq.checked = false; desktop.disabled = qq.disabled = true;
      desktopLabel.append(desktop); qqLabel.append(qq); target.append(legend, desktopLabel, qqLabel);
      const targetStatus = node('p'); box.append(title, explanation, refreshButton, status, list, target, targetStatus); container.append(box);
      const buildButton=node('button','核对 R28 实际后端'),buildStatus=node('p');buildButton.type='button';box.append(buildButton,buildStatus);
      buildButton.addEventListener('click',async()=>{
        if(buildButton.disabled)return;buildButton.disabled=true;buildStatus.textContent='读取非敏感构建标识';
        try{const value=await api.r28Build();buildStatus.textContent=value?.ok===true && value.revision==='ph1-r28-unified-daily' && value.schedulerOwner==='r28-desktop' && value.newReminderQqSenderEnabled===false
          ? '实际后端：ph1-r28-unified-daily；新提醒协调器：r28-desktop；新QQ送达未启用'
          : '后端标识未确认；请保留当前资料与启动日志';}
        catch{buildStatus.textContent='后端标识读取未确认；没有自动重试';}finally{buildButton.disabled=false;}
      });
      const panel = { box, refresh: refreshButton, status, list, targetStatus, request: 0 };
      panels.add(panel); clearPanel(panel);
      refreshButton.addEventListener('click', () => { if (!refreshButton.disabled) void refresh(panel); });
      if (PID.test(persona)) void refresh(panel);
      return box;
    }
    async function pulse() {
      const pid = persona, epoch = generation;
      if (!active(pid, epoch)) return { status: 'inactive' };
      try {
        const view = await api.r28View(pid);
        if (!active(pid, epoch)) return { status: 'stale' };
        if (view?.ok !== true || view.personaId !== pid || !Number.isSafeInteger(view.viewEpoch) || view.viewEpoch < 0
            || view.visible !== true || typeof view.chatting !== 'boolean') return { status: 'unconfirmed' };
        if (view.chatting) return { status: 'suppressed' };
        // Visibility heartbeat remains available while a slow generation is in flight.
        if (ticking) return { status: 'inflight' };
        ticking = true;
        try {
          const result = await api.r28Tick(pid);
          if (!active(pid, epoch)) return { status: 'stale' };
          return { status: result?.ok === true && STATES.has(result.status) ? result.status : 'unconfirmed' };
        } finally { ticking = false; }
      } catch { return { status: active(pid, epoch) ? 'unconfirmed' : 'stale' }; }
    }
    function resetMessages() {
      messageGeneration++;
      for (const item of images.values()) { item.image?.remove(); item.status?.remove(); if(item.timer)(options.clear || clearTimeout)(item.timer); }
      images.clear();
    }
    function recall(messageId, pid = persona) {
      if (pid !== persona || typeof messageId !== 'string' || !messageId) return;
      const key = pid + ':' + messageId;
      recalled.add(key); const item=images.get(key);item?.image?.remove();item?.status?.remove();if(item?.timer)(options.clear || clearTimeout)(item.timer);images.delete(key);
    }
    async function renderSticker(container, value) {
      const pid = value?.personaId, epoch = generation, messageEpoch = messageGeneration;
      if (!container || !ASSET.test(value?.asset_id || '') || typeof value?.messageId !== 'string'
          || !/^[A-Za-z0-9_-]{1,128}$/.test(value.messageId)) return false;
      const key = pid + ':' + value.messageId, ticket = { image: null, status:null, timer:null };
      const stillCurrent = () => active(pid, epoch) && messageEpoch === messageGeneration
        && container.isConnected !== false && !recalled.has(key) && images.get(key) === ticket
        && (typeof value.current !== 'function' || value.current() === true);
      if (!active(pid, epoch) || recalled.has(key)) return false;
      const previous=images.get(key);previous?.image?.remove();previous?.status?.remove();if(previous?.timer)(options.clear || clearTimeout)(previous.timer);images.set(key,ticket);
      ticket.status=node('small','表情加载中…');ticket.status.className='r33-sticker-status';container.append(ticket.status);
      const failed=()=>{if(!stillCurrent())return;ticket.image?.remove();ticket.status.textContent='表情未能显示，文字回复已保留。';if(ticket.timer)(options.clear || clearTimeout)(ticket.timer);ticket.timer=null;};
      const validView = view => view?.ok === true && view.personaId === pid && view.visible === true
        && Number.isSafeInteger(view.viewEpoch) && view.viewEpoch >= 0;
      try {
        const before = await api.r28View(pid);
        if (!stillCurrent() || !validView(before)) { failed(); return false; }
        const payload = await api.loadSticker({ personaId: pid, assetId: value.asset_id });
        if (!stillCurrent()) return false;
        const after = await api.r28View(pid);
        if (!stillCurrent() || !validView(after) || before.viewEpoch !== after.viewEpoch) { failed(); return false; }
        const source = options.stickerSource || root.WhaleDesktopStickerView?.source;
        if (typeof source !== 'function') { failed(); return false; }
        const image = node('img'); image.alt = '本角色表情'; image.width = 160; image.loading = 'eager';
        const src = source(payload, value.asset_id);
        if (!stillCurrent()) return false;
        image.addEventListener('error', failed);
        image.addEventListener('load',()=>{if(!stillCurrent())return;if(ticket.timer)(options.clear || clearTimeout)(ticket.timer);ticket.timer=null;ticket.status.textContent='';image.classList?.add('r33-sticker-arriving');void api.stickerPresented?.({personaId:pid,assetId:value.asset_id,messageId:value.messageId});});
        ticket.image = image; container.append(image);
        ticket.timer=(options.schedule || setTimeout)(failed,10000);ticket.timer?.unref?.();image.src=src;return true;
      } catch { failed(); return false; }
      finally { if(!ticket.image && !stillCurrent()){ticket.status?.remove();if(images.get(key)===ticket)images.delete(key);} }
    }
    return { setPersona, mountSettings, pulse, resetMessages, recall, renderSticker };
  }
  if (typeof module === 'object' && module.exports) module.exports = { create };
  else root.WhaleR28Daily = { create };
})(typeof window === 'object' ? window : globalThis);
