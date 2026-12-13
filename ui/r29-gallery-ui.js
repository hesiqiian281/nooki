(function (root) {
  'use strict';
  const PID = /^p_[a-f0-9]{8}$/, ASSET = /^u_[a-f0-9]{32}$/, GENERATION = /^[a-f0-9]{32}$/;
  const LABELS = { unauthorized: '尚未关联图库；可关联原管理器目录或选择已有目录', unavailable: '图库暂不可用，未删除或复制原图片',
    capacity_exceeded: '图库超出安全容量；请在原管理器整理，当前未列图' };
  function create(document, api, options = {}) {
    const configured = options.configuredGallery === true, revision = options.revision || 'ph1-r29-existing-gallery';
    let persona = '', epoch = 0, request = 0, busy = false, panel, button, grid, status, controls, offset = 0, current = null;
    let search, filter, count, searchTimer = null, preview, previewMode = false, zoom;
    const selected = options.getPersona || (() => persona), visible = options.isVisible || (() => document.visibilityState === 'visible');
    const externalBusy = options.isBusy || (() => false);
    const node = (tag, text = '') => { const value = document.createElement(tag); value.textContent = text; return value; };
    const active = (pid, version) => pid === persona && PID.test(pid) && selected() === pid && epoch === version && visible() === true;
    const ready = () => active(persona, epoch) && !busy && !externalBusy();
    function metadata(value, pid) {
      return value?.ok === true && value.personaId === pid && typeof value.authorized === 'boolean'
        && (GENERATION.test(value.generation || '') || !value.authorized && value.generation === null) ? value : null;
    }
    function paint() {
      if (!controls) return;
      for (const control of controls.all) control.disabled = !ready();
      controls.previous.disabled = !ready() || !current || offset === 0;
      controls.next.disabled = !ready() || !current?.more;
      controls.revoke.disabled = !ready() || current?.authorized !== true || configured && current?.source !== 'native';
    }
    function reset() {
      if (searchTimer !== null) { (options.clear || clearTimeout)(searchTimer); searchTimer = null; }
      request++; busy = false; offset = 0; current = null;
      grid?.replaceChildren(); if (grid)grid.hidden=false;if (panel) panel.hidden = true;
      if (preview) { preview.replaceChildren(); preview.hidden = true; }
      previewMode = false;
      if(zoom){zoom.textContent='放大预览';zoom.setAttribute('aria-pressed','false');}
      if (button) button.setAttribute?.('aria-expanded', 'false');
      if (status) status.textContent = '仅关联已有图库，不导入或复制；点击打开后才读取';
    }
    function setPersona(value) {
      const next = PID.test(value || '') ? value : '';
      if (next === persona) return;
      persona = next; epoch++; busy = false; reset(); paint();
    }
    async function authorize(source) {
      if (!ready()) return;
      const pid = persona, version = epoch, ticket = ++request; busy = true; current = null; grid.replaceChildren(); paint();
      status.textContent = '等待本机目录选择/原生授权；不会自动发送';
      try {
        const value = await api.authorizeGallery({ personaId: pid, source });
        if (!active(pid, version) || ticket !== request) return;
        if (value?.cancelled === true) { status.textContent = '已取消，原图库未修改'; return; }
        const safe = metadata(value, pid);
        if (!safe || safe.authorized !== true) { status.textContent = '关联回执未确认，请刷新核对；没有自动重试'; return; }
        current = safe; status.textContent = '目录已关联；准备读取受控图片目录';
      } catch { if (active(pid, version) && ticket === request) status.textContent = '关联回执未确认，请刷新核对；没有自动重试'; }
      finally { if (active(pid, version) && ticket === request) { busy = false; paint(); } }
      if (active(pid, version) && ticket === request && current?.authorized && !panel.hidden) await refresh(0);
    }
    async function revoke() {
      if (!ready() || current?.authorized !== true) return;
      const pid = persona, version = epoch, ticket = ++request; busy = true; current = null; grid.replaceChildren(); paint();
      status.textContent = '等待解除关联回执；不删除原图库';
      try {
        const safe = metadata(await api.revokeGallery(pid), pid);
        if (!active(pid, version) || ticket !== request) return;
        current = safe;
        status.textContent = safe?.authorized === false ? '已解除当前角色关联；未删除原图片'
          : configured && safe?.authorized && safe.source === 'managed' ? '已恢复已配置图库；原图片未修改'
            : '解除回执未确认，请刷新核对；没有自动重试';
      } catch { if (active(pid, version) && ticket === request) status.textContent = '解除回执未确认，请刷新核对；没有自动重试'; }
      finally { if (active(pid, version) && ticket === request) { busy = false; paint(); } }
    }
    function viewValid(value, pid) {
      return value?.ok === true && value.personaId === pid && value.visible === true
        && (configured ? typeof value.chatting === 'boolean' : value.chatting === false)
        && Number.isSafeInteger(value.viewEpoch) && value.viewEpoch >= 0;
    }
    async function choose(item, pid, version, ticket, catalogGeneration) {
      if (!ready() || !active(pid, version) || ticket !== request) return;
      busy = true; paint(); status.textContent = '安全读取选中图片，准备加入待发附件';
      try {
        const before = await api.r28View(pid);
        if (!active(pid, version) || ticket !== request) return;
        if (!viewValid(before, pid)) { status.textContent = '当前活动状态已变化，未加入附件'; return; }
        const payload = await api.loadSticker({ personaId: pid, assetId: item.asset_id });
        if (!active(pid, version) || ticket !== request) return;
        const safeSource = options.stickerSource || root.WhaleDesktopStickerView?.source;
        if (typeof safeSource !== 'function') throw Error('missing_source');
        safeSource(payload, item.asset_id);
        const state = metadata(await api.galleryState(pid), pid), after = await api.r28View(pid);
        if (!active(pid, version) || ticket !== request) return;
        if (!state?.authorized || state.generation !== catalogGeneration || !viewValid(after, pid)
            || before.viewEpoch !== after.viewEpoch || externalBusy()) { status.textContent = '当前活动或图库关联已变化，未加入附件'; return; }
        const stillCurrent = () => active(pid, version) && ticket === request && current?.generation === catalogGeneration;
        const queued = await options.queueImage?.(payload, { personaId: pid, assetId: item.asset_id, label: item.label, current: stillCurrent });
        if (stillCurrent() && queued === true) {
          reset(); paint(); options.focusInput?.();
        } else if (stillCurrent()) status.textContent = '未确认加入附件，请查看待发预览；没有自动发送或重试';
      } catch { if (active(pid, version) && ticket === request) status.textContent = '图片已不可用或读取未确认；未加入附件，没有自动发送'; }
      finally { if (active(pid, version) && ticket === request) { busy = false; paint(); } }
    }
    async function enlarge(item, pid, version, ticket, catalogGeneration) {
      if (!ready() || !active(pid, version) || ticket !== request) return;
      preview.replaceChildren(); preview.hidden = false;
      const caption = node('p', item.label), image = node('img'), use = node('button','选这张'), back = node('button','返回列表');
      use.type = back.type = 'button'; use.disabled = true; image.alt = '放大预览';
      preview.append(image,caption,use,back); grid.hidden = true;
      back.addEventListener('click', () => { preview.hidden = true; grid.hidden = false; });
      use.addEventListener('click', () => choose(item,pid,version,ticket,catalogGeneration));
      try {
        const payload = await api.loadSticker({personaId:pid,assetId:item.asset_id});
        if (!active(pid,version) || ticket !== request || current?.generation !== catalogGeneration || panel.hidden) return;
        const source = options.stickerSource || root.WhaleDesktopStickerView?.source;
        image.addEventListener('error',()=>{use.disabled=true;caption.textContent='图片暂不可用；没有加入待发';});
        image.addEventListener('load',()=>{if(active(pid,version)&&ticket===request)use.disabled=false;});
        image.src = source(payload,item.asset_id);
      } catch { if (active(pid,version)&&ticket===request) caption.textContent='预览未确认；没有加入待发'; }
    }
    async function thumbnails(items, pid, version, ticket) {
      let cursor = 0;
      const stillCurrent = () => active(pid, version) && ticket === request && panel?.hidden === false;
      const worker = async () => {
        while (cursor < items.length && stillCurrent()) {
          const item = items[cursor++];
          try {
            const payload = await api.loadSticker({ personaId: pid, assetId: item.value.asset_id });
            if (!stillCurrent() || item.image.isConnected === false) return;
            const safeSource = options.stickerSource || root.WhaleDesktopStickerView?.source;
            if (typeof safeSource !== 'function') return;
            item.image.src = safeSource(payload, item.value.asset_id);
          } catch { if (stillCurrent()) item.image.alt = '图片暂不可用'; }
        }
      };
      await Promise.all([worker(), worker()]);
    }
    async function refresh(nextOffset = 0) {
      if (!ready()) return;
      const pid = persona, version = epoch, ticket = ++request; busy = true; grid.replaceChildren(); grid.hidden = false; if(preview)preview.hidden=true; current = null; paint();
      status.textContent = '读取当前角色已授权的图库';
      try {
        const state = metadata(await api.galleryState(pid), pid);
        if (!active(pid, version) || ticket !== request) return;
        if (!state) { status.textContent = '关联状态未确认，不表示图库为空'; return; }
        current = state;
        if (!state.authorized) { status.textContent = configured ? '已配置图库暂无可用目录；可打开原图库管理检查或导入，无需逐角色绑定' : LABELS.unauthorized; return; }
        const value = await api.galleryCatalog(pid, nextOffset, search?.value || '', filter?.value || ''), safe = metadata(value, pid);
        if (!active(pid, version) || ticket !== request) return;
        if (!safe || safe.generation !== state.generation || !Array.isArray(safe.items) || safe.items.length > 64
            || safe.limit !== 64 || safe.status === 'ready' && !Number.isSafeInteger(safe.total) || typeof safe.more !== 'boolean') {
          status.textContent = '图库目录回执未确认，不表示没有图片'; return;
        }
        current = safe; offset = nextOffset;
        if (count) count.textContent = Number.isSafeInteger(safe.total) ? '共 ' + safe.total + ' 张' : '数量未确认';
        if (filter && Array.isArray(value.tags)) {
          const selectedTag = filter.value;
          const all = node('option', '全部分类'); all.value = '';
          filter.replaceChildren(all);
          for (const tag of value.tags) {
            if (typeof tag !== 'string' || !tag.trim() || tag.length > 40) continue;
            const option = node('option', tag); option.value = tag; filter.append(option);
          }
          filter.value = selectedTag;
        }
        if (safe.status !== 'ready') { status.textContent = LABELS[safe.status] || '图库状态未确认'; return; }
        const images = [];
        for (const item of safe.items) {
          if (!ASSET.test(item?.asset_id || '') || typeof item.label !== 'string' || item.label.length > 80) continue;
          const choice = node('button'), image = node('img'), caption = node('span', item.label);
          choice.type = 'button'; choice.className = 'r29-gallery-choice'; image.alt = '图库预览'; image.width = image.height = 80; image.loading = 'lazy';
          choice.append(image, caption); grid.append(choice); images.push({ image, value: item });
          choice.addEventListener('click', () => previewMode ? enlarge(item,pid,version,ticket,safe.generation) : choose(item, pid, version, ticket, safe.generation));
        }
        status.textContent = safe.total ? '第 ' + (offset + 1) + '–' + (offset + safe.items.length) + ' 张，共 ' + safe.total + ' 张；点击只加入待发附件'
          : '当前关联目录没有可用图片；原图库未修改';
        void thumbnails(images, pid, version, ticket);
      } catch { if (active(pid, version)) status.textContent = '图库读取未确认，不表示图库为空；没有自动重试'; }
      finally { if (active(pid, version) && ticket === request) { busy = false; paint(); } }
    }
    function mount(openButton, container) {
      if (!openButton || !container || panel) return null;
      button = openButton; panel = container; panel.hidden = true;
      const title = node('strong', '表情图库'), note = node('p', configured
        ? '直接使用原图库，导入与分类仍在原管理入口。点击图片加入待发附件，发送后才使用图片理解；回复期间也可选下一批图片。'
        : '此处只关联已有目录，不导入、复制或重新分类。AI只读可用标签和ID；选中后进入待发附件，由你点击发送才使用现有图片视觉通道。');
      note.className = 'r29-gallery-note';
      const managed = node('button', '关联原管理器导入目录'), native = node('button', '选择已有图库目录'), clear = node('button', '解除当前角色关联'), reload = node('button', '刷新图库'), manager = node('button', '打开原图库管理'), close = node('button', '收起');
      if (configured) clear.textContent = '恢复原图库';
      const previous = node('button', '上一页'), next = node('button', '下一页'), build = node('button', '核对实际后端'), buildStatus = node('p');
      for (const control of [managed, native, clear, reload, manager, close, previous, next, build]) control.type = 'button';
      status = node('p'); status.className = 'r29-gallery-status'; grid = node('div'); grid.className = 'r29-gallery-grid';
      search = node('input'); search.type = 'search'; search.maxLength = 120; search.value = '';
      search.placeholder = '搜索描述 / 关键词…'; search.setAttribute('aria-label', '搜索表情描述或关键词');
      filter = node('select'); filter.setAttribute('aria-label', '筛选表情分类'); filter.value = '';
      const all = node('option', '全部分类'); all.value = ''; filter.append(all);
      count = node('span', '尚未读取'); count.className = 'r29-gallery-count';
      const header = node('div'); header.className = 'r29-gallery-header'; header.append(title, count, close);
      zoom = node('button','放大预览'); zoom.type='button'; zoom.setAttribute('aria-pressed','false');
      header.append(zoom);
      zoom.addEventListener('click',()=>{previewMode=!previewMode;zoom.setAttribute('aria-pressed',String(previewMode));zoom.textContent=previewMode?'恢复点选':'放大预览';if(!previewMode){preview.hidden=true;grid.hidden=false;}status.textContent=previewMode?'点击图片可放大查看，再选入待发':'点击图片加入待发并返回输入框';});
      preview = node('div'); preview.className='r33-gallery-preview'; preview.hidden=true;
      const toolbar = node('div'); toolbar.className = 'r29-gallery-search'; toolbar.append(search, filter, reload);
      const actions = node('div'); actions.className = 'r29-gallery-actions';
      actions.append(...(configured ? [native, clear, manager] : [managed, native, clear, manager]));
      const paging = node('div'); paging.className = 'r29-gallery-paging'; paging.append(previous, next);
      panel.append(header, toolbar, grid, preview, paging, status);
      const secondary = options.managementContainer || node('details');
      if (!options.managementContainer) { const summary = node('summary', '图库管理与诊断'); secondary.append(summary); panel.append(secondary); }
      secondary.append(note, actions, build, buildStatus);
      controls = { all: [managed, native, clear, reload, manager, previous, next, build], previous, next, revoke: clear };
      managed.addEventListener('click', () => authorize('managed')); native.addEventListener('click', () => authorize('native')); clear.addEventListener('click', revoke);
      reload.addEventListener('click', () => refresh(0)); previous.addEventListener('click', () => refresh(Math.max(0, offset - 64)));
      next.addEventListener('click', () => { if (current?.more && Number.isSafeInteger(current.nextOffset)) void refresh(current.nextOffset); });
      manager.addEventListener('click', () => { if (ready()) options.openManager?.(); });
      close.addEventListener('click', reset);
      const scheduleSearch = () => {
        // Invalidate old results immediately, even while a previous read is in flight.
        request++; busy = false; current = null; grid.replaceChildren(); paint();
        if (searchTimer !== null) (options.clear || clearTimeout)(searchTimer);
        searchTimer = (options.schedule || setTimeout)(() => { searchTimer = null; if (!panel.hidden) void refresh(0); }, 250);
      };
      search.addEventListener('input', scheduleSearch); filter.addEventListener('change', scheduleSearch);
      document.addEventListener?.('pointerdown', event => {
        if (!panel.hidden && !panel.contains(event.target) && !button.contains(event.target)) reset();
      });
      document.addEventListener?.('keydown', event => { if (!panel.hidden && event.key === 'Escape') { reset(); button.focus?.(); } });
      button.addEventListener('click', () => { if (!ready()) return; if (!panel.hidden) return reset(); panel.hidden = false; button.setAttribute?.('aria-expanded', 'true'); void refresh(0); });
      build.addEventListener('click', async () => {
        if (!ready()) return; const pid = persona, version = epoch; build.disabled = true; buildStatus.textContent = '读取非敏感后端标识';
        try { const value = await api.r28Build(); if (active(pid, version)) buildStatus.textContent = value?.ok === true && value.revision === revision
          && value.schedulerOwner === 'r28-desktop' && value.newReminderQqSenderEnabled === false
          ? '实际后端：' + revision + '；新提醒QQ送达未启用，原QQ通道设置不变' : '后端标识未确认，请保留资料与启动日志'; }
        catch { if (active(pid, version)) buildStatus.textContent = '后端标识读取未确认，没有自动重试'; }
        finally { if (active(pid, version)) build.disabled = false; }
      });
      reset(); paint(); return panel;
    }
    return { setPersona, mount, refresh, reset };
  }
  if (typeof module === 'object' && module.exports) module.exports = { create };
  else root.WhaleR29Gallery = { create };
})(typeof window === 'object' ? window : globalThis);
