(function initWhaleAgentDrawer() {
  if (typeof window === 'undefined' || !window.whaleApp || typeof window.whaleApp.agentState !== 'function') {
    return;
  }

  const byId = (id) => document.getElementById(id);
  const PHASE_LABELS = {
    idle: '待命',
    ready: '就绪',
    starting: '启动中',
    running: '执行中',
    awaiting_approval: '待审批',
    completed: '已完成',
    cancelled: '已停止',
    failed: '出错',
    interrupted: '已中断',
  };

  const STATUS_ICONS = {
    pending: '○',
    in_progress: '⏳',
    completed: '✓',
    failed: '✗',
  };

  const PERMISSION_META = {
    'read-only': { label: '仅可查看', icon: '👁' },
    'workspace-write': { label: '工作区内修改', icon: '🛡' },
    'danger-full-access': { label: '完全权限', icon: '⚠' },
  };

  let currentState = null;
  let selectedTaskId = '';
  let freshSessionView = false;
  let activeTab = 'live';
  let configDirty = false;
  let elapsedTimer = null;
  let lastThreadKey = '';
  let subagentsSheetOpen = false;
  let draftAttachments = [];
  const MAX_DRAWER_ATTACHMENTS = 8;
  const DRAWER_IMAGE_MIMES = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
  };
  const DRAWER_WIDTH_STORAGE_KEY = 'whale_agent_drawer_w';
  const openDetailsIds = new Set();
  const thoughtModeOverrides = new Map();
  const completedListeners = new Set();
  const THOUGHT_MODE_ORDER = ['zh', 'bilingual', 'raw'];
  const THOUGHT_MODE_BADGE = { zh: '译', bilingual: '双', raw: '原' };
  const THOUGHT_MODE_LABEL = { zh: '仅译文', bilingual: '中英对照', raw: '仅原文' };

  let drawerCloseTimer = null;

  function clampDrawerWidth(px) {
    const vw = typeof window !== 'undefined' ? (window.innerWidth || 1280) : 1280;
    const maxW = Math.max(360, Math.min(760, Math.floor(vw * 0.62)));
    return Math.max(320, Math.min(maxW, Math.round(Number(px) || 400)));
  }

  function applyDrawerWidth(px, { persist = false } = {}) {
    const width = clampDrawerWidth(px);
    document.documentElement.style.setProperty('--drawer-w', `${width}px`);
    if (persist) {
      try {
        window.localStorage?.setItem(DRAWER_WIDTH_STORAGE_KEY, String(width));
      } catch { /* ignore */ }
    }
    return width;
  }

  function restoreDrawerWidth() {
    try {
      const raw = window.localStorage?.getItem(DRAWER_WIDTH_STORAGE_KEY);
      if (!raw) return;
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        applyDrawerWidth(parsed);
      }
    } catch { /* ignore */ }
  }

  function formatCachePct(pct) {
    if (typeof pct !== 'number' || !Number.isFinite(pct)) return '';
    const clamped = Math.max(0, Math.min(100, pct));
    if (clamped === 0 || clamped === 100) return `${clamped}%`;
    return `${clamped.toFixed(1)}%`;
  }

  function calcCacheHitPct(cacheRead, promptTotal) {
    const cr = Math.max(0, Number(cacheRead) || 0);
    const total = Math.max(0, Number(promptTotal) || 0);
    if (total <= 0) return null;
    if (cr <= 0) return 0;
    if (cr >= total) return 100;
    return Math.min(99.9, Math.max(0, Math.floor((cr / total) * 1000) / 10));
  }

  function formatTokensCompact(n) {
    const v = Math.max(0, Number(n) || 0);
    if (v >= 1000000) return `${(v / 1000000).toFixed(v >= 10000000 ? 1 : 2)}M`;
    if (v >= 1000) return `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k`;
    return String(Math.round(v));
  }

  function formatElapsed(startedAt, finishedAt) {
    if (!startedAt) return '00:00';
    const sec = Math.max(0, Math.floor(((finishedAt || Date.now()) - startedAt) / 1000));
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function formatDuration(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    if (ms < 10000) return `${(ms / 1000).toFixed(1)}s`;
    const totalSec = Math.round(ms / 1000);
    if (totalSec < 60) return `${totalSec}s`;
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
  }

  function buildTimingTooltip(task, busy) {
    if (!task?.startedAt) return '';
    const wallMs = Math.max(0, ((busy ? Date.now() : (task.finishedAt || Date.now())) - task.startedAt));
    const t = task.timing;
    if (!t || typeof t !== 'object') {
      return `总用时 ${formatDuration(wallMs) || '0s'}`;
    }
    const llmMs = Math.max(0, Number(t.llmMs) || 0);
    const toolMs = Math.max(0, Number(t.toolMs) || 0);
    const waitMs = Math.max(0, Number(t.approvalWaitMs) || 0);
    const accounted = llmMs + toolMs + waitMs;
    if (accounted <= 0) {
      return `总用时 ${formatDuration(wallMs) || '0s'}`;
    }
    const otherMs = Math.max(0, wallMs - accounted);
    const segs = [
      `模型思考/生成 ${formatDuration(llmMs) || '0s'}`,
      `工具执行 ${formatDuration(toolMs) || '0s'}`,
    ];
    if (waitMs > 0) segs.push(`等待审批 ${formatDuration(waitMs)}`);
    if (otherMs >= 1000) segs.push(`其他间隙 ${formatDuration(otherMs)}`);
    return `总用时 ${formatDuration(wallMs) || '0s'}（${segs.join(' · ')}）`;
  }

  function refreshLiveSubagentClocks() {
    const now = Date.now();
    for (const el of document.querySelectorAll('.agent-subagent-dur[data-active="true"]')) {
      const startedAt = Number(el.dataset.startedAt || 0);
      if (startedAt > 0) {
        el.textContent = formatDuration(Math.max(0, now - startedAt));
      }
    }
  }

  function isDrawerNearBottom() {
    const body = document.querySelector('.agent-drawer-body');
    if (!body) return true;
    return body.scrollHeight - body.scrollTop - body.clientHeight < 72;
  }

  function scrollDrawerToBottom() {
    const body = document.querySelector('.agent-drawer-body');
    if (body) body.scrollTop = body.scrollHeight;
  }

  function syncElapsedTicker(task) {
    const busy = Boolean(task && ['starting', 'running', 'awaiting_approval'].includes(task.status));
    const timerEl = byId('agent-progress-timer');
    if (timerEl) {
      timerEl.hidden = !task?.startedAt;
      if (task?.startedAt) {
        timerEl.textContent = formatElapsed(task.startedAt, busy ? null : task.finishedAt);
        timerEl.title = buildTimingTooltip(task, busy);
      } else {
        timerEl.removeAttribute('title');
      }
    }
    if (busy && !elapsedTimer) {
      elapsedTimer = setInterval(() => {
        const active = currentState?.activeTask;
        const el = byId('agent-progress-timer');
        if (!active || !['starting', 'running', 'awaiting_approval'].includes(active.status)) {
          clearInterval(elapsedTimer);
          elapsedTimer = null;
          return;
        }
        if (el) {
          el.textContent = formatElapsed(active.startedAt, null);
          el.title = buildTimingTooltip(active, true);
        }
        refreshLiveSubagentClocks();
      }, 1000);
    } else if (!busy && elapsedTimer) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  }

  function setActiveTab(tab) {
    const target = tab === 'history' || tab === 'settings' ? tab : 'live';
    activeTab = target;
    for (const btn of document.querySelectorAll('[data-agent-tab]')) {
      const isAct = btn.dataset.agentTab === target;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    }
    for (const pane of document.querySelectorAll('[data-agent-pane]')) {
      const isAct = pane.dataset.agentPane === target;
      pane.classList.toggle('active', isAct);
      pane.hidden = !isAct;
    }
    const footer = byId('agent-drawer-footer');
    if (footer) footer.hidden = target !== 'live';
    if (target !== 'live') {
      const dock = byId('agent-status-dock');
      if (dock) dock.hidden = true;
      const saToggle = byId('agent-subagents-toggle');
      if (saToggle) saToggle.hidden = true;
      const saSheet = byId('agent-subagents-sheet');
      if (saSheet) saSheet.hidden = true;
    } else if (currentState) {
      renderLiveCard(currentState);
    }
  }

  function drawerOpen() {
    const drawer = byId('agent-drawer');
    return Boolean(drawer && !drawer.hidden && drawer.classList.contains('is-open'));
  }

  function setDrawerOpen(open) {
    const drawer = byId('agent-drawer');
    const toggle = byId('agent-drawer-toggle');
    if (!drawer) return;
    if (drawerCloseTimer) {
      clearTimeout(drawerCloseTimer);
      drawerCloseTimer = null;
    }
    if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      window.whaleSurf?.closeDrawer?.();
      window.whaleLifeTerrarium?.closeDrawer?.();
      drawer.hidden = false;
      requestAnimationFrame(() => {
        drawer.classList.add('is-open');
        document.body.classList.add('agent-drawer-open');
      });
    } else {
      drawer.classList.remove('is-open');
      document.body.classList.remove('agent-drawer-open');
      drawerCloseTimer = setTimeout(() => {
        drawerCloseTimer = null;
        if (!drawer.classList.contains('is-open')) drawer.hidden = true;
      }, 250);
    }
  }

  function formatTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return '';
    }
  }

  function renderPill(st) {
    const pill = byId('agent-drawer-toggle');
    const text = byId('agent-pill-text');
    if (!pill || !text || !st) return;
    const phase = st.phase || 'idle';
    pill.dataset.phase = phase;
    if (phase === 'awaiting_approval') {
      text.textContent = 'Agent · 等待确认';
      return;
    }
    if (phase === 'starting') {
      text.textContent = 'Agent · 启动中…';
      return;
    }
    if (phase === 'running') {
      const steps = st.activeTask?.steps || [];
      const runningStep = [...steps].reverse().find((s) => s.status === 'in_progress') || steps[steps.length - 1];
      const stepLabel = runningStep
        ? (runningStep.kindLabel || runningStep.title || '处理中')
        : (st.activeTask?.thoughtSummary ? '思考中' : '处理中');
      text.textContent = `Agent · ${stepLabel} (${steps.length}步)`;
      return;
    }
    text.textContent = st.hasApiKey ? 'Agent · 待命' : 'Agent · 未配 API';
  }

  function renderPermissionMode(st) {
    const mode = st?.config?.permissionMode || 'workspace-write';
    const meta = PERMISSION_META[mode] || PERMISSION_META['workspace-write'];
    const trigger = byId('agent-perm-trigger');
    const icon = byId('agent-perm-icon');
    const label = byId('agent-perm-label');
    if (trigger) trigger.dataset.mode = mode;
    if (icon) icon.textContent = meta.icon;
    if (label) label.textContent = meta.label;
    for (const opt of document.querySelectorAll('#agent-perm-menu [data-perm-mode]')) {
      const selected = opt.dataset.permMode === mode;
      opt.classList.toggle('is-selected', selected);
      opt.setAttribute('aria-checked', selected ? 'true' : 'false');
    }
  }

  function renderApproval(st) {
    const card = byId('agent-approval-banner');
    if (!card) return;
    const req = st?.pendingApproval;
    if (!req) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    byId('agent-approval-title').textContent = `${req.kindLabel || '工具操作'} · ${req.summaryText || req.title || ''}`;
    byId('agent-approval-cwd').textContent = `目录：${req.cwd || ''}`;
    byId('agent-approval-args').textContent = req.inputSummary || '（无附加参数）';
    const allowTaskBtn = byId('agent-approval-allow-task');
    if (allowTaskBtn) {
      allowTaskBtn.textContent = `本次任务放行「${req.kindLabel || '同类操作'}」`;
    }
    card.dataset.approvalId = req.approvalId || '';
  }

  function inferLegacyStepDisplay(step) {
    const rawTitle = String(step.title || '工具调用').trim();
    let label = step.kindLabel && step.kindLabel !== '工具操作' ? step.kindLabel : '';
    let summary = step.summaryText || '';
    if (!label) {
      const low = rawTitle.toLowerCase();
      if (/^(pwsh|bash|shell|exec|terminal|cmd)/.test(low)) label = '执行命令';
      else if (/^(read|view|ls|list|stat)/.test(low)) label = '读取文件';
      else if (/^(edit|write|create|patch|str_replace)/.test(low)) label = '编辑文件';
      else if (/^(glob|grep|search|find)/.test(low)) label = '搜索文件';
      else if (/^(skill|todo|plan|think)/.test(low)) label = '加载技能';
      else if (/^(web_|fetch|http|browser)/.test(low)) label = '访问网页';
      else label = step.kindLabel || '工具操作';
    }
    if (!summary && step.inputSummary) {
      try {
        const parsed = JSON.parse(step.inputSummary);
        if (parsed && typeof parsed === 'object') {
          const picked = parsed.description || parsed.file_path || parsed.path || parsed.pattern || parsed.query || parsed.name || parsed.command || '';
          if (typeof picked === 'string' && picked.trim()) {
            const firstLine = picked.trim().split(/\r?\n/)[0].trim();
            summary = firstLine.length > 72 ? `${firstLine.slice(0, 72)}…` : firstLine;
          }
        }
      } catch { /* non-json summary */ }
    }
    return { label, summary: summary || rawTitle };
  }

  function buildLegacyTimeline(task) {
    const items = [];
    const steps = Array.isArray(task.steps) ? task.steps : [];
    for (const s of steps) {
      const display = inferLegacyStepDisplay(s);
      items.push({ type: 'tool', ...s, kindLabel: display.label, summaryText: display.summary });
    }
    if (task.thoughtSummary) {
      items.push({ type: 'thought', id: `${task.id}-legacy-th`, text: task.thoughtSummary });
    }
    if (task.output && String(task.output).trim()) {
      items.push({ type: 'text', id: `${task.id}-legacy-tx`, text: String(task.output).trim() });
    }
    return items;
  }

  function formatThoughtPreview(text, streaming = false) {
    const norm = String(text || '').replace(/\s+/g, ' ').trim();
    if (!norm) return '';
    if (streaming) {
      return norm.length > 72 ? `…${norm.slice(-72)}` : norm;
    }
    return norm.length > 80 ? `${norm.slice(0, 80)}…` : norm;
  }

  function formatThoughtTimingTooltip(item) {
    const total = Number(item?.llmTotalMs) || 0;
    if (total <= 0) return '';
    const ttft = Math.max(0, Number(item?.ttftMs) || 0);
    const decode = Math.max(0, Number(item?.decodeMs) || (total > ttft ? total - ttft : 0));
    const parts = [];
    if (ttft > 0) parts.push(`首字等待 ${formatDuration(ttft)}`);
    if (decode > 0) parts.push(`生成 ${formatDuration(decode)}`);
    return parts.length ? parts.join(' · ') : `耗时 ${formatDuration(total)}`;
  }

  function applyThoughtDurationBadge(summaryEl, item) {
    if (!summaryEl) return;
    const total = Number(item?.llmTotalMs) || 0;
    let durEl = summaryEl.querySelector('.agent-tl-thought-dur');
    if (total <= 0) {
      if (durEl) durEl.remove();
      return;
    }
    if (!durEl) {
      durEl = document.createElement('span');
      durEl.className = 'agent-tl-thought-dur';
      summaryEl.append(durEl);
    }
    durEl.textContent = formatDuration(total);
    const tip = formatThoughtTimingTooltip(item);
    durEl.title = tip;
    if (tip) summaryEl.title = tip;
  }

  function resolveThoughtDisplayMode(key) {
    const override = thoughtModeOverrides.get(key);
    if (override && THOUGHT_MODE_BADGE[override]) return override;
    const cfgMode = currentState?.config?.thoughtDisplayMode;
    return cfgMode && THOUGHT_MODE_BADGE[cfgMode] ? cfgMode : 'zh';
  }

  function renderThoughtBodyContent(body, item, mode) {
    if (!body) return;
    const raw = String(item?.text || '');
    const zh = String(item?.translatedText || '').trim();
    if (!zh || mode === 'raw') {
      body.textContent = raw;
      return;
    }
    if (mode === 'zh') {
      body.textContent = zh;
      return;
    }
    // Bilingual view: Chinese translation on top, muted original underneath (DOM nodes only).
    body.textContent = '';
    const zhBlock = document.createElement('div');
    zhBlock.className = 'agent-tl-thought-zh';
    zhBlock.textContent = zh;
    const rawBlock = document.createElement('div');
    rawBlock.className = 'agent-tl-thought-raw';
    rawBlock.textContent = raw;
    body.append(zhBlock, rawBlock);
  }

  function looksLikeEnglishThought(text) {
    const raw = String(text || '').trim();
    if (raw.length < 16) return false;
    const cleaned = raw
      .replace(/`[^`\n]{1,160}`/g, ' ')
      .replace(/(?:https?:\/\/\S+|[A-Za-z]:\\[^\s,;:)]+|\/(?:[\w.-]+\/)+[\w.-]*)/g, ' ');
    const cjk = (cleaned.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (cleaned.match(/[A-Za-z]/g) || []).length;
    if (latin < 12) return false;
    const total = cjk + latin;
    return total > 0 && (cjk / total) < 0.35;
  }

  function syncThoughtVisuals(details, item, key, isStreaming) {
    if (!details) return;
    const summary = details.querySelector('summary');
    const preview = details.querySelector('.agent-tl-thought-preview');
    const body = details.querySelector('.agent-tl-thought-body');
    const mode = resolveThoughtDisplayMode(key);
    const hasZh = Boolean(String(item?.translatedText || '').trim());
    const translating = Boolean(item?.translating);
    const taskId = details.dataset.taskId || String(key || '').split(':')[0] || '';
    const thoughtId = details.dataset.thoughtId || item?.id || '';
    const canManualTranslate = !hasZh && !translating && !isStreaming
      && Boolean(taskId && thoughtId)
      && typeof window.whaleApp.agentTranslateThought === 'function'
      && looksLikeEnglishThought(item?.text);

    if (preview) {
      const previewSource = (hasZh && mode !== 'raw') ? item.translatedText : (item?.text || '');
      preview.textContent = formatThoughtPreview(previewSource, isStreaming);
    }

    if (summary) {
      let langBtn = summary.querySelector('.agent-tl-thought-lang');
      if (hasZh || translating || canManualTranslate) {
        if (!langBtn) {
          langBtn = document.createElement('button');
          langBtn.type = 'button';
          langBtn.className = 'agent-tl-thought-lang';
          langBtn.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            const liveItem = details._thoughtItemRef || item;
            const liveKey = details._thoughtKey || key;
            const liveTaskId = details.dataset.taskId || String(liveKey || '').split(':')[0] || '';
            const liveThoughtId = details.dataset.thoughtId || liveItem?.id || '';
            const liveHasZh = Boolean(String(liveItem?.translatedText || '').trim());
            const liveTranslating = Boolean(liveItem?.translating);
            if (!liveHasZh && !liveTranslating) {
              if (!liveTaskId || !liveThoughtId || typeof window.whaleApp.agentTranslateThought !== 'function') return;
              liveItem.translating = true;
              syncThoughtVisuals(details, liveItem, liveKey, details.dataset.streaming === 'true');
              void window.whaleApp.agentTranslateThought(liveTaskId, liveThoughtId)
                .then((res) => {
                  liveItem.translating = false;
                  if (res?.ok && res.translatedText) {
                    liveItem.translatedText = String(res.translatedText);
                  }
                  syncThoughtVisuals(details, liveItem, liveKey, details.dataset.streaming === 'true');
                })
                .catch(() => {
                  liveItem.translating = false;
                  syncThoughtVisuals(details, liveItem, liveKey, details.dataset.streaming === 'true');
                });
              return;
            }
            const cur = resolveThoughtDisplayMode(liveKey);
            const next = THOUGHT_MODE_ORDER[(THOUGHT_MODE_ORDER.indexOf(cur) + 1) % THOUGHT_MODE_ORDER.length];
            thoughtModeOverrides.set(liveKey, next);
            syncThoughtVisuals(details, liveItem, liveKey, details.dataset.streaming === 'true');
          });
          const durEl = summary.querySelector('.agent-tl-thought-dur');
          if (durEl) summary.insertBefore(langBtn, durEl);
          else summary.append(langBtn);
        }
        if (canManualTranslate) {
          langBtn.textContent = '译';
          langBtn.dataset.mode = 'manual';
          langBtn.classList.add('is-manual-trigger');
          langBtn.title = '点击补翻这条思考为中文';
        } else {
          langBtn.classList.remove('is-manual-trigger');
          langBtn.textContent = (!hasZh && translating) ? '译…' : (THOUGHT_MODE_BADGE[mode] || '译');
          langBtn.dataset.mode = mode;
          langBtn.title = (!hasZh && translating)
            ? '正在翻译思考链…（点击可切换 译 / 双 / 原）'
            : `思考显示模式：${THOUGHT_MODE_LABEL[mode] || '仅译文'}（点击切换 译 / 双 / 原）`;
        }
      } else if (langBtn) {
        langBtn.remove();
      }
    }

    if (body) {
      const bodyNearBottom = details.open && (body.scrollHeight - body.scrollTop - body.clientHeight) < 32;
      renderThoughtBodyContent(body, item, mode);
      if (bodyNearBottom) body.scrollTop = body.scrollHeight;
    }
    details._thoughtItemRef = item;
    details._thoughtKey = key;
  }

  function createThoughtElement(taskId, item, isStreaming) {
    const thoughtId = item.id || 'th-1';
    const key = `${taskId}:${thoughtId}`;
    const details = document.createElement('details');
    details.className = 'agent-tl-thought';
    details.dataset.taskId = String(taskId || '');
    details.dataset.thoughtId = thoughtId;
    details.dataset.streaming = isStreaming ? 'true' : 'false';
    if (openDetailsIds.has(key)) {
      details.open = true;
    }
    const summary = document.createElement('summary');
    const label = document.createElement('span');
    label.className = 'agent-tl-thought-label';
    label.textContent = isStreaming ? '💭 正在思考' : '💭 思考过程';
    const preview = document.createElement('span');
    preview.className = 'agent-tl-thought-preview';
    summary.append(label, preview);
    applyThoughtDurationBadge(summary, item);

    const body = document.createElement('div');
    body.className = 'agent-tl-thought-body';
    details.append(summary, body);
    syncThoughtVisuals(details, item, key, isStreaming);

    details.addEventListener('toggle', () => {
      if (details.open) {
        openDetailsIds.add(key);
        if (details.dataset.streaming === 'true') {
          body.scrollTop = body.scrollHeight;
        }
      } else {
        openDetailsIds.delete(key);
      }
    });
    return details;
  }

  function finalizeStreamingThoughts(timelineEl) {
    if (!timelineEl) return;
    for (const el of timelineEl.querySelectorAll('.agent-tl-thought[data-streaming="true"]')) {
      el.dataset.streaming = 'false';
      const label = el.querySelector('.agent-tl-thought-label');
      if (label) label.textContent = '💭 思考过程';
      if (el._thoughtItemRef && el._thoughtKey) {
        syncThoughtVisuals(el, el._thoughtItemRef, el._thoughtKey, false);
      } else {
        const preview = el.querySelector('.agent-tl-thought-preview');
        const body = el.querySelector('.agent-tl-thought-body');
        if (preview && body) {
          preview.textContent = formatThoughtPreview(body.textContent || '', false);
        }
      }
    }
  }

  function renderTimeline(container, task, busy) {
    if (!container) return;
    container.textContent = '';
    const items = Array.isArray(task?.timeline) && task.timeline.length
      ? task.timeline
      : buildLegacyTimeline(task || {});
    const omitted = Math.max(0, Math.floor(Number(task?.timelineOmitted) || 0));
    if (omitted > 0) {
      const note = document.createElement('div');
      note.className = 'agent-tl-omitted';
      note.textContent = `已折叠更早的 ${omitted} 条过程，以下为最新记录`;
      container.append(note);
    }
    let lastThoughtIdx = -1;
    items.forEach((it, idx) => {
      if (it.type === 'thought') lastThoughtIdx = idx;
    });
    let hasTextNode = false;

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.type === 'thought') {
        const isStreaming = Boolean(busy && i === lastThoughtIdx && i === items.length - 1 && item.source !== 'acp_final');
        const thoughtEl = createThoughtElement(task.id, { ...item, id: item.id || `th-${i}` }, isStreaming);
        container.append(thoughtEl);
        continue;
      }

      if (item.type === 'tool') {
        const key = `${task.id}:tool:${item.toolCallId || i}`;
        const details = document.createElement('details');
        details.className = 'agent-tl-tool';
        details.dataset.status = item.status || 'completed';
        details.dataset.kind = item.kind || 'other';
        if (openDetailsIds.has(key)) details.open = true;
        details.addEventListener('toggle', () => {
          if (details.open) openDetailsIds.add(key);
          else openDetailsIds.delete(key);
        });
        const summary = document.createElement('summary');
        const icon = document.createElement('span');
        icon.className = 'agent-step-status';
        icon.textContent = STATUS_ICONS[item.status] || '•';
        const kind = document.createElement('span');
        kind.className = 'agent-step-kind';
        kind.textContent = item.kindLabel || item.kind || '工具';
        const title = document.createElement('span');
        title.className = 'agent-step-title';
        const primaryLabel = item.summaryText || item.title || '工具调用';
        title.textContent = primaryLabel;
        title.title = `${item.title || ''} · ${primaryLabel}`;
        summary.append(icon, kind, title);
        const durText = formatDuration(item.durationMs);
        const approvalWaitMs = Math.max(0, Number(item.approvalWaitMs) || 0);
        if (durText) {
          const dur = document.createElement('span');
          dur.className = 'agent-tl-tool-dur';
          dur.textContent = durText;
          if (approvalWaitMs > 2000) {
            dur.title = `纯执行 ${durText} · 含等待审批 ${formatDuration(approvalWaitMs)}`;
          }
          summary.append(dur);
        }
        details.append(summary);

        const parts = [];
        if (item.title) parts.push(`工具：${item.title}`);
        if (approvalWaitMs > 2000) parts.push(`等待审批：${formatDuration(approvalWaitMs)}（已从工具纯执行耗时中剥离）`);
        if (item.inputSummary) parts.push(`参数：\n${item.inputSummary}`);
        if (item.outputText) parts.push(`输出：\n${item.outputText}`);
        if (parts.length) {
          const body = document.createElement('div');
          body.className = 'agent-step-detail';
          body.textContent = parts.join('\n\n');
          details.append(body);
        }
        container.append(details);
        continue;
      }

      if (item.type === 'text' && String(item.text || '').trim()) {
        hasTextNode = true;
        const div = document.createElement('div');
        div.className = 'agent-tl-text';
        div.dataset.textId = item.id || `tx-${i}`;
        div.textContent = String(item.text || '').trim();
        container.append(div);
      }
    }
    if (!hasTextNode && String(task?.output || '').trim()) {
      const fallbackDiv = document.createElement('div');
      fallbackDiv.className = 'agent-tl-text';
      fallbackDiv.dataset.textId = `${task?.id || 'task'}-output-fallback`;
      fallbackDiv.textContent = String(task.output).trim();
      container.append(fallbackDiv);
    }
    const inlineSubagents = arguments[3]?.inlineSubagents !== false;
    if (inlineSubagents) {
      renderSubagents(container, task, busy);
    }
  }

  function renderSubagentsSheet(task, busy) {
    const toggle = byId('agent-subagents-toggle');
    const countEl = byId('agent-subagents-count');
    const sheet = byId('agent-subagents-sheet');
    const sheetTitle = byId('agent-subagents-sheet-title');
    const sheetBody = byId('agent-subagents-sheet-body');
    const list = Array.isArray(task?.subagents) ? task.subagents : [];

    if (!list.length) {
      subagentsSheetOpen = false;
      if (toggle) {
        toggle.hidden = true;
        toggle.classList.remove('is-open');
        toggle.setAttribute('aria-expanded', 'false');
        delete toggle.dataset.status;
      }
      if (countEl) countEl.textContent = '0';
      if (sheet) sheet.hidden = true;
      if (sheetBody) sheetBody.textContent = '';
      return;
    }

    const activeCount = list.filter((sa) => {
      const s = String(sa?.status || '').toLowerCase();
      return s === 'running' || s === 'working' || (busy && !s);
    }).length;
    const failedCount = list.filter((sa) => {
      const s = String(sa?.status || '').toLowerCase();
      return s === 'failed' || s === 'error';
    }).length;
    const aggStatus = activeCount > 0 ? 'running' : (failedCount > 0 ? 'failed' : 'completed');

    if (toggle) {
      toggle.hidden = activeTab !== 'live';
      toggle.dataset.status = aggStatus;
      toggle.classList.toggle('is-open', subagentsSheetOpen);
      toggle.setAttribute('aria-expanded', subagentsSheetOpen ? 'true' : 'false');
    }
    if (countEl) countEl.textContent = String(list.length);
    if (sheetTitle) {
      sheetTitle.textContent = activeCount > 0 ? `子代理 (${list.length} · ${activeCount} 运行中)` : `子代理 (${list.length})`;
    }
    if (sheet && sheetBody) {
      sheetBody.textContent = '';
      renderSubagents(sheetBody, task, busy);
      sheet.hidden = activeTab !== 'live' || !subagentsSheetOpen;
    }
  }

  function renderUsageStrip(task) {
    const strip = byId('agent-usage-strip');
    if (!strip) return false;
    const u = task?.usage;
    const inputTokens = Math.max(0, Number(u?.inputTokens) || 0);
    const outputTokens = Math.max(0, Number(u?.outputTokens) || 0);
    const cacheRead = Math.max(0, Number(u?.cacheReadTokens) || 0);
    const cacheWrite = Math.max(0, Number(u?.cacheWriteTokens) || 0);
    const totalTokens = Math.max(0, Number(u?.totalTokens) || (inputTokens + cacheRead + cacheWrite + outputTokens));
    const isRunning = task?.status === 'running' || task?.status === 'starting';
    const lastTps = Number(u?.lastTokensPerSec) || 0;
    const avgTps = Number(u?.avgTokensPerSec) || 0;
    const displayTps = isRunning ? (lastTps || avgTps) : (avgTps || lastTps);
    const ctxUsed = Math.max(0, Number(u?.contextUsed) || 0);
    const ctxSize = Math.max(0, Number(u?.contextSize) || 0);

    if (!u || (!totalTokens && !displayTps && !ctxUsed)) {
      strip.hidden = true;
      strip.textContent = '';
      strip.removeAttribute('title');
      return false;
    }

    strip.textContent = '';
    const appendItem = (label, value, itemTitle = '') => {
      const span = document.createElement('span');
      span.className = 'agent-usage-item';
      if (itemTitle) span.title = itemTitle;
      const lbl = document.createTextNode(`${label} `);
      const val = document.createElement('strong');
      val.textContent = value;
      span.append(lbl, val);
      strip.append(span);
    };

    if (totalTokens > 0) {
      appendItem('总量', formatTokensCompact(totalTokens));
    }

    const promptTotal = inputTokens + cacheRead + cacheWrite;
    const totalCacheHitPct = calcCacheHitPct(cacheRead, promptTotal);
    const hasLastStepCache = typeof u.lastCacheHitPct === 'number' && Number.isFinite(u.lastCacheHitPct);
    const hasMainAvgCache = typeof u.mainAvgCacheHitPct === 'number' && Number.isFinite(u.mainAvgCacheHitPct);
    const displayCachePct = hasLastStepCache
      ? u.lastCacheHitPct
      : (hasMainAvgCache ? u.mainAvgCacheHitPct : totalCacheHitPct);

    const subInput = Math.max(0, Number(u?.subagentInputTokens) || 0);
    const subCacheRead = Math.max(0, Number(u?.subagentCacheReadTokens) || 0);
    const subCacheWrite = Math.max(0, Number(u?.subagentCacheWriteTokens) || 0);
    const subOutput = Math.max(0, Number(u?.subagentOutputTokens) || 0);
    const subTotal = subInput + subCacheRead + subCacheWrite + subOutput;

    const cacheTipLines = [];
    if (hasLastStepCache) {
      const stepCr = Math.max(0, Number(u?.lastStepCacheReadTokens) || 0);
      const stepUncached = Math.max(0, Number(u?.lastStepUncachedInputTokens) || 0);
      cacheTipLines.push(`本步缓存命中: ${formatCachePct(u.lastCacheHitPct)}（命中 ${formatTokensCompact(stepCr)} / 新增 ${formatTokensCompact(stepUncached)}）`);
    }
    if (hasMainAvgCache) {
      cacheTipLines.push(`主线程累计命中: ${formatCachePct(u.mainAvgCacheHitPct)}`);
    }
    if (subTotal > 0 && totalCacheHitPct !== null) {
      cacheTipLines.push(`含子代理总计命中: ${formatCachePct(totalCacheHitPct)}（子代理消耗 ${formatTokensCompact(subTotal)}）`);
    } else if (!cacheTipLines.length && totalCacheHitPct !== null) {
      cacheTipLines.push(`缓存命中: ${formatCachePct(totalCacheHitPct)}`);
    }

    if (displayCachePct !== null && (cacheRead > 0 || Number(u?.stepsWithUsage) > 0)) {
      appendItem('缓存', formatCachePct(displayCachePct), cacheTipLines.join('\n'));
    }
    if (displayTps > 0) {
      appendItem('速度', `${displayTps.toFixed(1)} tok/s`);
    }
    if (ctxUsed > 0) {
      const ctxVal = ctxSize > 0
        ? `${Math.min(100, Math.round((ctxUsed / ctxSize) * 100))}%`
        : formatTokensCompact(ctxUsed);
      appendItem('上下文', ctxVal);
    }

    if (!strip.childNodes.length) {
      strip.hidden = true;
      return false;
    }
    const tipParts = [...cacheTipLines];
    if (totalTokens > 0) {
      tipParts.push(`总 Token: ${totalTokens.toLocaleString()} (新增输入 ${inputTokens.toLocaleString()} + 缓存命中 ${cacheRead.toLocaleString()}${cacheWrite > 0 ? ` + 缓存写入 ${cacheWrite.toLocaleString()}` : ''} + 输出 ${outputTokens.toLocaleString()})`);
    }
    if (lastTps > 0 || avgTps > 0) {
      tipParts.push(`生成速度: 当前 ${lastTps.toFixed(1)} tok/s / 平均 ${avgTps.toFixed(1)} tok/s`);
    }
    if (ctxUsed > 0) {
      tipParts.push(`上下文占用: ${ctxUsed.toLocaleString()}${ctxSize > 0 ? ` / ${ctxSize.toLocaleString()}` : ''}`);
    }
    strip.title = tipParts.join('\n');
    strip.hidden = false;
    return true;
  }

  function renderSubagents(container, task, busy) {
    const list = Array.isArray(task?.subagents) ? task.subagents : [];
    if (!container || !list.length) return;
    const panel = document.createElement('div');
    panel.className = 'agent-subagents-panel';
    const subLabels = {
      running: '执行中',
      working: '执行中',
      idle: '待命',
      waiting: '待命',
      completed: '已完成',
      stopped: '已停止',
      failed: '失败',
      error: '失败',
    };
    list.forEach((sa, idx) => {
      const key = `${task.id || 'cur'}:sa:${sa.id || idx}`;
      const details = document.createElement('details');
      details.className = 'agent-subagent-card';
      const st = String(sa.status || (busy ? 'running' : 'completed')).toLowerCase();
      details.dataset.status = st;
      if (openDetailsIds.has(key)) details.open = true;
      details.addEventListener('toggle', () => {
        if (details.open) openDetailsIds.add(key);
        else openDetailsIds.delete(key);
      });

      const summary = document.createElement('summary');
      const badge = document.createElement('span');
      badge.className = 'agent-subagent-badge';
      badge.textContent = '子代理';
      const label = document.createElement('span');
      label.className = 'agent-subagent-label';
      label.textContent = sa.label || (sa.id ? `子代理 ${String(sa.id).slice(0, 6)}` : `子代理 #${idx + 1}`);
      const steps = Array.isArray(sa.steps) ? sa.steps : [];
      const activeStep = [...steps].reverse().find(s => s.status === 'in_progress') || steps[steps.length - 1];
      const meta = document.createElement('span');
      meta.className = 'agent-subagent-meta';
      const stateWord = subLabels[st] || st;
      const stepNote = activeStep ? `${activeStep.name}${activeStep.summary ? `·${activeStep.summary}` : ''}` : '';
      meta.textContent = [stateWord, steps.length ? `${steps.length}步` : '', stepNote].filter(Boolean).join(' · ');
      summary.append(badge, label, meta);

      const saStarted = Number(sa.startedAt) || 0;
      const saActive = Boolean(busy && (st === 'running' || st === 'working' || !st));
      const saEnd = saActive ? Date.now() : (Number(sa.updatedAt) || saStarted);
      if (saStarted > 0) {
        const durEl = document.createElement('span');
        durEl.className = 'agent-subagent-dur';
        durEl.dataset.startedAt = String(saStarted);
        durEl.dataset.active = saActive ? 'true' : 'false';
        durEl.textContent = formatDuration(Math.max(0, saEnd - saStarted));
        summary.append(durEl);
      }
      details.append(summary);

      const body = document.createElement('div');
      body.className = 'agent-subagent-body';
      if (steps.length) {
        const ul = document.createElement('ul');
        ul.className = 'agent-subagent-steps';
        steps.forEach((s) => {
          const li = document.createElement('li');
          const ico = STATUS_ICONS[s.status] || '•';
          li.textContent = `${ico} ${s.name}${s.summary ? ` — ${s.summary}` : ''}`;
          ul.append(li);
        });
        body.append(ul);
      }
      if (sa.lastMessage) {
        const msgEl = document.createElement('p');
        msgEl.className = 'agent-subagent-msg';
        msgEl.textContent = sa.lastMessage;
        body.append(msgEl);
      }
      if (!steps.length && !sa.lastMessage) {
        const empty = document.createElement('p');
        empty.className = 'agent-subagent-msg';
        empty.textContent = '子代理已启动，等待工具调用…';
        body.append(empty);
      }
      details.append(body);
      panel.append(details);
    });
    container.append(panel);
  }

  function renderSteps(listEl, steps) {
    if (!listEl) return;
    listEl.textContent = '';
    const rows = Array.isArray(steps) ? steps : [];
    for (const step of rows) {
      const li = document.createElement('li');
      li.className = 'agent-step-item';
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      const icon = document.createElement('span');
      icon.className = 'agent-step-status';
      icon.textContent = STATUS_ICONS[step.status] || '•';
      const title = document.createElement('span');
      title.className = 'agent-step-title';
      title.textContent = step.summaryText || step.title || '工具调用';
      const kind = document.createElement('span');
      kind.className = 'agent-step-kind';
      kind.textContent = step.kindLabel || step.kind || '工具';
      summary.append(icon, kind, title);
      details.append(summary);

      const parts = [];
      if (step.inputSummary) parts.push(`参数：\n${step.inputSummary}`);
      if (step.outputText) parts.push(`输出：\n${step.outputText}`);
      if (parts.length) {
        const body = document.createElement('div');
        body.className = 'agent-step-detail';
        body.textContent = parts.join('\n\n');
        details.append(body);
      }
      li.append(details);
      listEl.append(li);
    }
  }

  function renderContextPill(st, sameSessionTasks) {
    const pill = byId('agent-context-pill');
    if (!pill) return;
    const sess = st?.currentSession;
    if (!sess) {
      pill.hidden = true;
      pill.textContent = '';
      pill.removeAttribute('data-state');
      return;
    }
    const continuity = st?.continuity;
    if (continuity && continuity.projectSessionId === sess.id && continuity.mode === 'fallback') {
      pill.hidden = false;
      pill.dataset.state = 'warn';
      pill.textContent = '⚠ 上次续接失败 · 已开新上下文';
      pill.title = continuity.resumeError || '原 DSH 会话无法恢复，已自动开启新会话';
      return;
    }
    if (sess.dshSessionId) {
      const turnTotal = Math.max(Number(sess.taskCount || 0), sameSessionTasks.length);
      const shortId = String(sess.dshSessionId).slice(0, 6);
      pill.hidden = false;
      pill.dataset.state = 'linked';
      pill.textContent = `● 上下文连续 · 第 ${Math.max(1, turnTotal)} 轮 · #${shortId}`;
      pill.title = `当前持续复用同一 DSH 会话（${sess.dshSessionId}）`;
      return;
    }
    pill.hidden = false;
    pill.dataset.state = 'fresh';
    pill.textContent = '○ 新空白上下文';
    pill.title = '本会话首次执行时将建立独立上下文';
  }

  function renderSessionThread(st, displayedTask, sameSessionTasks) {
    const container = byId('agent-thread-history');
    if (!container) return;
    const priorTasks = (!freshSessionView && st?.currentSessionId)
      ? sameSessionTasks.filter((t) => t.id !== displayedTask?.id).slice(-12)
      : [];
    const nextKey = `${freshSessionView ? 'fresh' : (st?.currentSessionId || '')}|${priorTasks.map((t) => {
      const zhCount = Array.isArray(t.timeline)
        ? t.timeline.filter((it) => it && it.type === 'thought' && String(it.translatedText || '').trim()).length
        : 0;
      return `${t.id}:${t.status}:${t.stepCount || 0}:${zhCount}`;
    }).join(',')}`;
    if (nextKey === lastThreadKey) return;
    lastThreadKey = nextKey;
    container.textContent = '';
    if (!priorTasks.length) {
      container.hidden = true;
      return;
    }
    container.hidden = false;

    const header = document.createElement('div');
    header.className = 'agent-thread-header';
    header.textContent = `本会话历史轮次（前 ${priorTasks.length} 轮 · 上下文已续接）`;
    container.append(header);

    priorTasks.forEach((turn, idx) => {
      const key = `turn:${turn.id}`;
      const details = document.createElement('details');
      details.className = 'agent-turn-item';
      if (openDetailsIds.has(key)) details.open = true;
      details.addEventListener('toggle', () => {
        if (details.open) openDetailsIds.add(key);
        else openDetailsIds.delete(key);
      });

      const summary = document.createElement('summary');
      summary.className = 'agent-turn-summary';
      const metaRow = document.createElement('div');
      metaRow.className = 'agent-turn-meta';
      const statusText = PHASE_LABELS[turn.status] || turn.status || '已结束';
      const stepCount = Math.max(
        Number(turn.stepCount) || 0,
        Number(turn.totalSteps) || 0,
        Array.isArray(turn.steps) ? turn.steps.length : 0,
      );
      metaRow.textContent = `第 ${idx + 1} 轮 · ${formatTime(turn.startedAt)} · ${statusText} · ${stepCount} 步`;

      const promptLine = document.createElement('div');
      promptLine.className = 'agent-turn-prompt';
      promptLine.textContent = String(turn.prompt || '').replace(/\s+/g, ' ').trim();

      summary.append(metaRow, promptLine);
      const replyPreviewText = String(turn.output || turn.error || '').replace(/\s+/g, ' ').trim();
      if (replyPreviewText) {
        const replyLine = document.createElement('div');
        replyLine.className = 'agent-turn-reply';
        replyLine.textContent = replyPreviewText;
        summary.append(replyLine);
      }
      details.append(summary);

      const body = document.createElement('div');
      body.className = 'agent-turn-body';
      const fullPrompt = document.createElement('p');
      fullPrompt.className = 'agent-turn-full-prompt';
      fullPrompt.textContent = turn.prompt || '';
      const turnTimeline = document.createElement('div');
      turnTimeline.className = 'agent-timeline';
      renderTimeline(turnTimeline, turn, false);
      body.append(fullPrompt, turnTimeline);
      if (turn.error) {
        const errEl = document.createElement('p');
        errEl.className = 'agent-live-error';
        errEl.textContent = turn.error;
        body.append(errEl);
      }
      details.append(body);
      container.append(details);
    });
  }

  function renderLiveCard(st) {
    const wasNearBottom = isDrawerNearBottom();
    const headDot = byId('agent-head-dot');
    const badge = byId('agent-phase-badge');
    const meta = byId('agent-live-meta');
    const promptEl = byId('agent-live-prompt');
    const progressBar = byId('agent-progress-bar');
    const progressText = byId('agent-progress-text');
    const timelineEl = byId('agent-timeline');
    const stepsEl = byId('agent-steps-list');
    const outputEl = byId('agent-live-output');
    const stallEl = byId('agent-stall-banner');
    const errorEl = byId('agent-live-error');
    const recoveryBar = byId('agent-recovery-bar');
    const resumeSnapshotBtn = byId('agent-resume-snapshot-btn');
    const stopBtn = byId('agent-stop-btn');
    const compactBtn = byId('agent-compact-btn');
    const interjectInput = byId('agent-interject-input');
    const interjectBtn = byId('agent-interject-send');
    const footerHint = byId('agent-footer-hint');
    const settingsDot = byId('agent-settings-dot');
    const historyCount = byId('agent-history-count');
    const projNameEl = byId('agent-active-project-name');
    const projCwdEl = byId('agent-active-project-cwd');
    if (!st) return;

    const phase = st.phase || 'idle';
    if (headDot) headDot.dataset.phase = phase;
    if (badge) {
      badge.dataset.phase = phase;
      badge.textContent = PHASE_LABELS[phase] || phase;
    }
    if (settingsDot) settingsDot.hidden = Boolean(st.hasApiKey);
    if (historyCount) historyCount.textContent = String((st.sessions || []).length);
    if (projNameEl) {
      projNameEl.textContent = st.currentSession
        ? `项目：${st.currentSession.title}`
        : '未绑定项目（派发任务时将自动创建）';
    }
    if (projCwdEl) {
      projCwdEl.textContent = st.currentSession?.cwd || st.config?.cwd || '';
      projCwdEl.title = projCwdEl.textContent;
    }

    const busy = Boolean(st.activeTask && ['starting', 'running', 'awaiting_approval'].includes(st.activeTask.status));
    if (stopBtn) stopBtn.disabled = !busy;
    if (compactBtn) compactBtn.disabled = busy || !st.hasApiKey;
    if (interjectInput) {
      interjectInput.placeholder = busy
        ? '随时插话补充或纠正方向（发送后会打断当前步并继续）…'
        : '直接给 Agent 下达任务（或在聊天里自然告诉鲸鱼娘）…';
    }
    if (interjectBtn) interjectBtn.textContent = busy ? '插话' : '执行';
    if (footerHint) {
      footerHint.textContent = busy
        ? '运行中'
        : (st.hasApiKey ? (st.config?.model || '-') : '未配 API Key');
      footerHint.title = footerHint.textContent;
    }

    const displayed = st.activeTask
      || (freshSessionView
        ? null
        : ((selectedTaskId ? (st.tasks || []).find((t) => t.id === selectedTaskId) : null)
          || (st.tasks || [])[0]
          || null));

    const sameSessionTasks = st.currentSessionId
      ? [...(st.tasks || [])]
        .filter((t) => t.projectSessionId === st.currentSessionId)
        .sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0))
      : [];
    if (st.activeTask && st.activeTask.projectSessionId === st.currentSessionId
        && !sameSessionTasks.some((t) => t.id === st.activeTask.id)) {
      sameSessionTasks.push(st.activeTask);
    }
    renderContextPill(st, sameSessionTasks);
    renderSessionThread(st, displayed, sameSessionTasks);

    syncElapsedTicker(displayed);

    if (!displayed) {
      const statusDock = byId('agent-status-dock');
      if (meta) meta.textContent = freshSessionView ? '已开启新会话 · 待命' : '暂无运行中的任务';
      if (promptEl) {
        promptEl.textContent = freshSessionView
          ? '新会话已就绪，原有上下文已清空。可以直接在下方输入新任务，或在聊天里自然告诉鲸鱼娘。'
          : '在聊天里直接让鲸鱼娘帮干活，或在下方输入框直接派发任务。';
      }
      if (progressBar) progressBar.hidden = true;
      renderUsageStrip(null);
      if (statusDock) statusDock.hidden = true;
      renderSubagentsSheet(null, false);
      if (timelineEl) timelineEl.textContent = '';
      if (stepsEl) { stepsEl.hidden = true; stepsEl.textContent = ''; }
      if (outputEl) { outputEl.hidden = true; outputEl.textContent = ''; }
      if (stallEl) { stallEl.hidden = true; stallEl.textContent = ''; }
      if (errorEl) { errorEl.hidden = true; errorEl.textContent = ''; }
      if (recoveryBar) recoveryBar.hidden = true;
      return;
    }

    const statusLabel = PHASE_LABELS[displayed.status] || displayed.status;
    if (meta) {
      const origin = displayed.source === 'chat' ? '聊天自动派发' : '抽屉直发';
      const turnIdx = sameSessionTasks.findIndex((t) => t.id === displayed.id);
      const turnPrefix = turnIdx >= 0 ? `第 ${turnIdx + 1} 轮 · ` : '';
      const imgSuffix = Number(displayed.imageCount) > 0 ? ` · 附带 ${displayed.imageCount} 张原图` : '';
      const fileSuffix = Number(displayed.fileCount) > 0 ? ` · 附带 ${displayed.fileCount} 个文件` : '';
      meta.textContent = `${turnPrefix}${origin}${imgSuffix}${fileSuffix} · ${statusLabel} · ${formatTime(displayed.startedAt)}`;
    }
    if (promptEl) promptEl.textContent = displayed.prompt || '';

    const steps = Array.isArray(displayed.steps) ? displayed.steps : [];
    const totalSteps = Math.max(Number(displayed.stepCount) || 0, Number(displayed.totalSteps) || 0, steps.length);
    const runningStep = [...steps].reverse().find((s) => s.status === 'in_progress');
    if (progressBar && progressText) {
      progressBar.hidden = false;
      progressBar.dataset.phase = displayed.status || 'running';
      if (displayed.status === 'starting') {
        progressText.textContent = '正在启动托管 DSH 工作区…';
      } else if (displayed.status === 'awaiting_approval') {
        progressText.textContent = `等待你确认：${st.pendingApproval?.summaryText || st.pendingApproval?.title || '工具操作'}`;
      } else if (displayed.status === 'running') {
        if (runningStep) {
          progressText.textContent = `第 ${totalSteps} 步 · ${runningStep.kindLabel || '执行'}：${runningStep.summaryText || runningStep.title}`;
        } else if (displayed.thoughtSummary) {
          progressText.textContent = `第 ${totalSteps} 步完成 · 模型思考下一步…`;
        } else {
          progressText.textContent = totalSteps ? `已执行 ${totalSteps} 步 · 整理输出中…` : '模型正在思考方案…';
        }
      } else if (displayed.status === 'completed') {
        progressText.textContent = `已完成 · 共 ${totalSteps} 步`;
      } else if (displayed.status === 'cancelled') {
        progressText.textContent = `已停止 · 已执行 ${totalSteps} 步`;
      } else if (displayed.stopReason === 'max_tokens') {
        progressText.textContent = `已触及长度上限（被截断） · 已执行 ${totalSteps} 步`;
      } else {
        progressText.textContent = `${statusLabel} · ${totalSteps} 步`;
      }
      progressText.title = progressText.textContent;
    }

    const hasUsage = renderUsageStrip(displayed);
    const statusDock = byId('agent-status-dock');
    if (statusDock) {
      const showProgress = Boolean(progressBar && !progressBar.hidden);
      statusDock.hidden = activeTab !== 'live' || (!showProgress && !hasUsage);
    }

    const isDisplayedBusy = busy && displayed.id === st.activeTask?.id;
    renderSubagentsSheet(displayed, isDisplayedBusy);

    if (stepsEl) { stepsEl.hidden = true; stepsEl.textContent = ''; }
    if (outputEl) { outputEl.hidden = true; outputEl.textContent = ''; }
    renderTimeline(timelineEl, displayed, isDisplayedBusy, { inlineSubagents: false });

    if (stallEl) {
      const sw = busy && displayed.stallWarning ? displayed.stallWarning : null;
      if (sw) {
        const mins = Math.max(1, Math.round(Number(sw.silentMs || 0) / 60000));
        stallEl.hidden = false;
        stallEl.textContent = sw.runningTool
          ? `⏳ 工具「${sw.runningTool.summaryText || sw.runningTool.title}」仍在执行（已静默 ${mins} 分钟，已取消硬超时不会强杀）。如怀疑卡在交互确认，可随时点「停止」或让鲸鱼娘中断。`
          : `⚠️ 已有 ${mins} 分钟未收到模型响应（可能是网络或网关卡住，未自动终止）。可继续等待，或点「停止」后使用「核对现场并续跑」。`;
      } else {
        stallEl.hidden = true;
        stallEl.textContent = '';
      }
    }
    if (errorEl) {
      const err = String(displayed.error || '').trim();
      errorEl.hidden = !err;
      errorEl.textContent = err;
    }
    if (recoveryBar) {
      const recoverable = !busy && ['failed', 'cancelled', 'interrupted'].includes(displayed.status);
      recoveryBar.hidden = !recoverable;
      if (resumeSnapshotBtn) {
        resumeSnapshotBtn.dataset.taskId = recoverable ? (displayed.id || '') : '';
      }
    }
    if (busy && wasNearBottom) {
      scrollDrawerToBottom();
    }
  }

  function renderConfig(st) {
    if (!st || configDirty) return;
    const cfg = st.config || {};
    const proto = byId('agent-cfg-protocol');
    const baseUrl = byId('agent-cfg-baseurl');
    const model = byId('agent-cfg-model');
    const apiKey = byId('agent-cfg-apikey');
    const cwd = byId('agent-cfg-cwd');
    const permSelect = byId('agent-cfg-permission');
    const autoDispatch = byId('agent-cfg-autodispatch');
    const autoRead = byId('agent-cfg-autoread');
    const imageInputEl = byId('agent-cfg-image-input');
    const idleMinEl = byId('agent-cfg-idle-min');
    const maxTokensEl = byId('agent-cfg-max-tokens');
    const translateThoughtEl = byId('agent-cfg-translate-thought');
    const thoughtModeEl = byId('agent-cfg-thought-mode');
    const pluginNote = byId('agent-plugins-note');

    if (proto) proto.value = cfg.protocol || 'openai-completions';
    if (baseUrl) baseUrl.value = cfg.baseUrl || '';
    if (model) model.value = cfg.model || '';
    if (apiKey) {
      apiKey.value = '';
      apiKey.placeholder = st.hasApiKey ? `已保存（${st.apiKeyMasked || '****'}），留空保持不变` : '填写 API Key（本地加密存储）';
    }
    if (cwd) cwd.value = cfg.cwd || '';
    if (permSelect) permSelect.value = cfg.permissionMode || 'workspace-write';
    if (autoDispatch) autoDispatch.checked = cfg.autoDispatchFromChat !== false;
    if (autoRead) autoRead.checked = cfg.autoApproveReadOnly !== false;
    if (imageInputEl) imageInputEl.checked = cfg.supportsImageInput !== false;
    if (idleMinEl && document.activeElement !== idleMinEl) {
      idleMinEl.value = String(cfg.promptIdleTimeoutMin ?? 0);
    }
    if (maxTokensEl && document.activeElement !== maxTokensEl) {
      maxTokensEl.value = String(cfg.maxTokens ?? 0);
    }
    if (translateThoughtEl) translateThoughtEl.checked = cfg.translateThought !== false;
    if (thoughtModeEl && document.activeElement !== thoughtModeEl) {
      thoughtModeEl.value = cfg.thoughtDisplayMode || 'zh';
    }
    if (pluginNote) {
      const sourceTag = st.dshSource === 'managed' ? '托管版' : '全局版';
      const dshInfo = st.dshAvailable ? `DSH ${st.dshVersion || '已就绪'}（${sourceTag}）` : '未检测到本机 DSH';
      const nodeInfo = st.nodeVersion ? ` · Node v${st.nodeVersion}` : '';
      const customCount = Array.isArray(st.plugins) ? st.plugins.length : 0;
      const compatMsg = st.dshCompat?.message ? ` · ${st.dshCompat.message}` : '';
      pluginNote.textContent = `${dshInfo}${nodeInfo} · 已安装自定义插件 ${customCount} 个${compatMsg}`;
      pluginNote.style.color = st.dshCompat?.level === 'warn' ? 'var(--warn)' : '';
    }
    renderPluginsList(st);
  }

  function renderPluginsList(st) {
    const listEl = byId('agent-plugins-list');
    if (!listEl || !st) return;
    listEl.textContent = '';
    const items = Array.isArray(st.plugins) ? st.plugins : [];
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = '暂无额外安装的自定义插件（原生 DSH 核心工具已自带）。';
      listEl.append(li);
      return;
    }
    for (const item of items) {
      const li = document.createElement('li');
      li.className = 'agent-plugin-item';
      const meta = document.createElement('div');
      meta.className = 'agent-plugin-meta';
      const nameEl = document.createElement('span');
      nameEl.className = 'agent-plugin-name';
      nameEl.textContent = item.name;
      nameEl.title = item.name;
      const verEl = document.createElement('span');
      verEl.className = 'agent-plugin-ver';
      verEl.textContent = item.version || '';
      meta.append(nameEl, verEl);

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'agent-mini-btn';
      rmBtn.textContent = '卸载';
      rmBtn.addEventListener('click', async () => {
        const statusEl = byId('agent-plugin-status');
        rmBtn.disabled = true;
        if (statusEl) statusEl.textContent = `正在卸载 ${item.name}…`;
        const res = await window.whaleApp.agentRemovePlugin?.(item.name);
        if (res?.ok) {
          if (statusEl) statusEl.textContent = `已卸载 ${item.name}`;
          if (res.state) renderAll(res.state);
        } else if (statusEl) {
          statusEl.textContent = res?.error || '卸载失败';
          rmBtn.disabled = false;
        }
      });
      li.append(meta, rmBtn);
      listEl.append(li);
    }
  }

  function renderSessions(st) {
    const listEl = byId('agent-sessions-list');
    if (!listEl || !st) return;
    listEl.textContent = '';
    const rows = Array.isArray(st.sessions) ? st.sessions : [];
    if (!rows.length) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = '还没有保存的项目会话，点上方「＋ 选目录新建」或直接派任务自动生成。';
      listEl.append(li);
      return;
    }
    for (const row of rows) {
      const li = document.createElement('li');
      li.className = 'agent-session-item' + (row.id === st.currentSessionId ? ' is-current' : '');
      const top = document.createElement('div');
      top.className = 'agent-session-top';
      const titleEl = document.createElement('span');
      titleEl.className = 'agent-session-title';
      titleEl.textContent = row.title || row.id;
      titleEl.title = row.title || row.id;

      const actions = document.createElement('div');
      actions.className = 'agent-session-actions';
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'agent-mini-btn';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const res = await window.whaleApp.agentDeleteSession?.(row.id);
        if (res?.ok && res.state) renderAll(res.state);
      });
      actions.append(delBtn);
      top.append(titleEl, actions);

      const cwdEl = document.createElement('div');
      cwdEl.className = 'agent-session-cwd';
      cwdEl.textContent = `${row.cwd} · ${row.taskCount || 0} 轮`;
      cwdEl.title = row.cwd;
      li.append(top, cwdEl);

      li.addEventListener('click', async () => {
        const res = await window.whaleApp.agentSwitchSession?.(row.id);
        if (res?.ok) {
          freshSessionView = false;
          selectedTaskId = (st.tasks || []).find((t) => t.projectSessionId === row.id)?.id || '';
          setActiveTab('live');
          if (res.state) renderAll(res.state);
        }
      });
      listEl.append(li);
    }
  }

  function renderHistory(st) {
    const listEl = byId('agent-history-list');
    if (!listEl || !st) return;
    listEl.textContent = '';
    const rows = Array.isArray(st.tasks) ? st.tasks : [];
    if (!rows.length) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = '还没有任务记录。';
      listEl.append(li);
      return;
    }
    for (const row of rows.slice(0, 12)) {
      const li = document.createElement('li');
      li.className = 'agent-history-item';
      const head = document.createElement('div');
      head.className = 'agent-history-head';
      const left = document.createElement('span');
      left.textContent = `${PHASE_LABELS[row.status] || row.status} · ${row.stepCount || 0} 步`;
      const right = document.createElement('span');
      right.textContent = formatTime(row.startedAt);
      head.append(left, right);
      const body = document.createElement('div');
      body.className = 'agent-history-prompt';
      body.textContent = row.prompt || '';
      li.append(head, body);
      li.addEventListener('click', () => {
        freshSessionView = false;
        selectedTaskId = row.id;
        setActiveTab('live');
        renderLiveCard(currentState);
      });
      listEl.append(li);
    }
  }

  function renderAll(st) {
    currentState = st;
    renderPill(st);
    renderPermissionMode(st);
    renderApproval(st);
    renderLiveCard(st);
    renderConfig(st);
    renderSessions(st);
    renderHistory(st);
  }

  async function refresh() {
    const res = await window.whaleApp.agentState();
    if (res?.ok && res.state) renderAll(res.state);
    return currentState;
  }

  function renderDrawerAttachments() {
    const listEl = byId('agent-drawer-attachments');
    if (!listEl) return;
    listEl.textContent = '';
    if (!draftAttachments.length) {
      listEl.hidden = true;
      return;
    }
    listEl.hidden = false;
    draftAttachments.forEach((item, idx) => {
      const chip = document.createElement('div');
      chip.className = 'agent-drawer-att-chip';
      if (item.kind === 'image' && item.data_url) {
        const thumb = document.createElement('img');
        thumb.className = 'agent-drawer-att-thumb';
        thumb.src = item.data_url;
        thumb.alt = '';
        chip.append(thumb);
      } else {
        const icon = document.createElement('span');
        icon.className = 'agent-drawer-att-icon';
        icon.textContent = '文';
        chip.append(icon);
      }
      const nameEl = document.createElement('span');
      nameEl.className = 'agent-drawer-att-name';
      nameEl.textContent = item.name || '附件';
      nameEl.title = item.localPath || item.name || '';
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'agent-drawer-att-rm';
      rmBtn.textContent = '×';
      rmBtn.setAttribute('aria-label', `移除 ${item.name || '附件'}`);
      rmBtn.addEventListener('click', () => {
        draftAttachments.splice(idx, 1);
        renderDrawerAttachments();
      });
      chip.append(nameEl, rmBtn);
      listEl.append(chip);
    });
  }

  function addDrawerAttachmentItems(items) {
    if (!Array.isArray(items) || !items.length) return;
    for (const raw of items) {
      if (draftAttachments.length >= MAX_DRAWER_ATTACHMENTS) break;
      if (!raw || typeof raw !== 'object') continue;
      const name = String(raw.name || '附件').slice(0, 120);
      const localPath = String(raw.localPath || '').trim();
      const size = Math.max(0, Number(raw.size) || 0);
      const dedupeKey = localPath || `${name}\0${size}`;
      const dup = draftAttachments.some((d) => (d.localPath || `${d.name}\0${d.size}`) === dedupeKey);
      if (dup && !raw.allowDup) continue;
      draftAttachments.push({
        name,
        kind: raw.kind === 'image' ? 'image' : 'document',
        size,
        localPath,
        ...(raw.data_url ? { data_url: String(raw.data_url) } : {}),
        ...(raw.attachmentId ? { attachmentId: String(raw.attachmentId) } : {}),
      });
    }
    renderDrawerAttachments();
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve) => {
      if (!file || typeof FileReader !== 'function') return resolve('');
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
  }

  async function ingestDrawerFileList(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const picked = [];
    for (const file of files.slice(0, MAX_DRAWER_ATTACHMENTS)) {
      const name = String(file.name || 'attachment').slice(0, 120);
      const dot = name.lastIndexOf('.');
      const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
      const isImage = String(file.type || '').startsWith('image/') || Boolean(DRAWER_IMAGE_MIMES[ext]);
      const localPath = typeof window.whaleApp.getPathForFile === 'function'
        ? window.whaleApp.getPathForFile(file)
        : '';
      const item = {
        name,
        kind: isImage ? 'image' : 'document',
        size: Math.max(0, Number(file.size) || 0),
        localPath,
        allowDup: isImage && !localPath,
      };
      if (isImage && item.size > 0 && item.size <= 8 * 1024 * 1024) {
        const dataUrl = await readFileAsDataUrl(file);
        if (dataUrl) item.data_url = dataUrl;
      }
      if (item.localPath || item.data_url) picked.push(item);
    }
    addDrawerAttachmentItems(picked);
  }

  async function dispatchFromChat({ prompt, cwd = '', personaId = '', chatContext = '', sessionId = '', action = '', title = '', images = [], attachments = [] }) {
    freshSessionView = false;
    setActiveTab('live');
    setDrawerOpen(true);
    if (action === 'cancel') {
      const stopRes = await window.whaleApp.agentStop?.();
      await refresh();
      return {
        ok: Boolean(stopRes?.ok),
        cancelled: true,
        stopped: Boolean(stopRes?.stopped),
        action: 'cancel',
      };
    }
    const busyTask = currentState?.activeTask
      && ['starting', 'running', 'awaiting_approval'].includes(currentState.activeTask.status)
      ? currentState.activeTask
      : null;
    if (busyTask && (action === 'interject' || (action !== 'new' && (!sessionId || sessionId === busyTask.projectSessionId)))) {
      return window.whaleApp.agentInterject({
        text: prompt,
        source: 'chat',
        personaId,
        chatContext,
        images,
        attachments,
      });
    }
    const effectiveAction = action === 'interject' ? (sessionId ? 'resume' : '') : action;
    return window.whaleApp.agentRun({
      prompt,
      cwd,
      source: 'chat',
      personaId,
      chatContext,
      sessionId,
      action: effectiveAction,
      title,
      images,
      attachments,
    });
  }

  function buildReceiptElement(task) {
    if (!task) return null;
    const details = document.createElement('details');
    details.className = 'chat-agent-receipt';
    const summary = document.createElement('summary');
    const stepCount = Math.max(
      Number(task.stepCount) || 0,
      Number(task.totalSteps) || 0,
      Array.isArray(task.steps) ? task.steps.length : 0,
    );
    const statusText = PHASE_LABELS[task.status] || task.status || '已结束';
    summary.textContent = `查看 Agent 原始回执与工具过程（${statusText} · ${stepCount} 步）`;
    details.append(summary);

    const body = document.createElement('div');
    body.className = 'chat-agent-receipt-body';
    if (task.cwd) {
      const cwdEl = document.createElement('div');
      cwdEl.className = 'muted';
      cwdEl.textContent = `工作目录：${task.cwd}`;
      body.append(cwdEl);
    }
    if (Array.isArray(task.steps) && task.steps.length) {
      const ul = document.createElement('ul');
      ul.className = 'agent-steps-list';
      renderSteps(ul, task.steps);
      body.append(ul);
    }
    if (task.output) {
      const pre = document.createElement('pre');
      pre.textContent = task.output;
      body.append(pre);
    }
    if (task.error) {
      const err = document.createElement('p');
      err.className = 'agent-live-error';
      err.textContent = task.error;
      body.append(err);
    }
    details.append(body);
    return details;
  }

  function bindUi() {
    const toggle = byId('agent-drawer-toggle');
    const closeBtn = byId('agent-drawer-close');
    const resizeHandle = byId('agent-resize-handle');
    const subagentsToggle = byId('agent-subagents-toggle');
    const subagentsClose = byId('agent-subagents-close');
    const resetBtn = byId('agent-reset-btn');
    const stopBtn = byId('agent-stop-btn');
    const compactBtn = byId('agent-compact-btn');
    const resumeSnapshotBtn = byId('agent-resume-snapshot-btn');
    const approveAllow = byId('agent-approval-allow');
    const approveAllowTask = byId('agent-approval-allow-task');
    const approveReject = byId('agent-approval-reject');
    const interjectForm = byId('agent-interject-form');
    const interjectInput = byId('agent-interject-input');
    const attachBtn = byId('agent-attach-btn');
    const drawerFooter = byId('agent-drawer-footer');
    const saveCfgBtn = byId('agent-cfg-save');
    const chooseCwdBtn = byId('agent-cfg-choose-cwd');
    const fetchModelsBtn = byId('agent-cfg-fetch-models');
    const openProfileBtn = byId('agent-cfg-open-profile');
    const newProjectBtn = byId('agent-new-project-btn');
    const pluginInstallBtn = byId('agent-plugin-install');
    const pluginSpecInput = byId('agent-plugin-spec');
    const pluginStatusEl = byId('agent-plugin-status');
    const cfgStatus = byId('agent-cfg-status');

    toggle?.addEventListener('click', () => {
      const next = !drawerOpen();
      setDrawerOpen(next);
      if (next) {
        if (currentState && !currentState.hasApiKey && !currentState.activeTask) {
          setActiveTab('settings');
        }
        void refresh();
      }
    });
    closeBtn?.addEventListener('click', () => setDrawerOpen(false));
    restoreDrawerWidth();
    if (resizeHandle) {
      let dragging = false;
      let latestWidth = 0;
      const onPointerMove = (evt) => {
        if (!dragging) return;
        const vw = window.innerWidth || 1280;
        latestWidth = applyDrawerWidth(vw - evt.clientX);
      };
      const finishDrag = () => {
        if (!dragging) return;
        dragging = false;
        document.body.classList.remove('agent-drawer-resizing');
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', finishDrag);
        window.removeEventListener('pointercancel', finishDrag);
        if (latestWidth > 0) applyDrawerWidth(latestWidth, { persist: true });
      };
      resizeHandle.addEventListener('pointerdown', (evt) => {
        if (evt.button !== 0 && evt.pointerType === 'mouse') return;
        evt.preventDefault();
        dragging = true;
        latestWidth = clampDrawerWidth(byId('agent-drawer')?.getBoundingClientRect().width || 400);
        document.body.classList.add('agent-drawer-resizing');
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', finishDrag);
        window.addEventListener('pointercancel', finishDrag);
      });
      resizeHandle.addEventListener('dblclick', () => {
        document.documentElement.style.removeProperty('--drawer-w');
        try {
          window.localStorage?.removeItem(DRAWER_WIDTH_STORAGE_KEY);
        } catch { /* ignore */ }
      });
      window.addEventListener('resize', () => {
        if (document.documentElement.style.getPropertyValue('--drawer-w')) {
          const cur = parseFloat(document.documentElement.style.getPropertyValue('--drawer-w'));
          if (Number.isFinite(cur) && cur > 0) applyDrawerWidth(cur);
        }
      });
    }
    subagentsToggle?.addEventListener('click', () => {
      subagentsSheetOpen = !subagentsSheetOpen;
      const sheet = byId('agent-subagents-sheet');
      if (sheet) sheet.hidden = !subagentsSheetOpen;
      subagentsToggle.classList.toggle('is-open', subagentsSheetOpen);
      subagentsToggle.setAttribute('aria-expanded', subagentsSheetOpen ? 'true' : 'false');
    });
    subagentsClose?.addEventListener('click', () => {
      subagentsSheetOpen = false;
      const sheet = byId('agent-subagents-sheet');
      if (sheet) sheet.hidden = true;
      if (subagentsToggle) {
        subagentsToggle.classList.remove('is-open');
        subagentsToggle.setAttribute('aria-expanded', 'false');
      }
    });
    for (const tabBtn of document.querySelectorAll('[data-agent-tab]')) {
      tabBtn.addEventListener('click', () => setActiveTab(tabBtn.dataset.agentTab));
    }
    resetBtn?.addEventListener('click', async () => {
      resetBtn.disabled = true;
      try {
        await window.whaleApp.agentResetSession();
        selectedTaskId = '';
        freshSessionView = true;
        setActiveTab('live');
        await refresh();
        byId('agent-interject-input')?.focus();
      } finally {
        resetBtn.disabled = false;
      }
    });
    stopBtn?.addEventListener('click', async () => {
      stopBtn.disabled = true;
      await window.whaleApp.agentStop();
    });

    resumeSnapshotBtn?.addEventListener('click', async () => {
      const taskId = resumeSnapshotBtn.dataset.taskId || '';
      resumeSnapshotBtn.disabled = true;
      freshSessionView = false;
      selectedTaskId = '';
      try {
        await window.whaleApp.agentResumeWithSnapshot?.(taskId);
        await refresh();
      } finally {
        resumeSnapshotBtn.disabled = false;
      }
    });

    approveAllow?.addEventListener('click', async () => {
      const id = byId('agent-approval-banner')?.dataset.approvalId || '';
      await window.whaleApp.agentApprove(id, true);
    });
    approveAllowTask?.addEventListener('click', async () => {
      const id = byId('agent-approval-banner')?.dataset.approvalId || '';
      await window.whaleApp.agentApprove(id, true, { allowKindForTask: true });
    });
    approveReject?.addEventListener('click', async () => {
      const id = byId('agent-approval-banner')?.dataset.approvalId || '';
      await window.whaleApp.agentApprove(id, false);
    });
    compactBtn?.addEventListener('click', async () => {
      const busy = Boolean(currentState?.activeTask && ['starting', 'running', 'awaiting_approval'].includes(currentState.activeTask.status));
      if (busy) return;
      compactBtn.disabled = true;
      try {
        freshSessionView = false;
        setActiveTab('live');
        await window.whaleApp.agentRun({ prompt: '/compact', source: 'drawer' });
      } finally {
        compactBtn.disabled = false;
      }
    });

    for (const id of ['agent-cfg-protocol', 'agent-cfg-baseurl', 'agent-cfg-model', 'agent-cfg-apikey', 'agent-cfg-cwd', 'agent-cfg-permission', 'agent-cfg-autodispatch', 'agent-cfg-autoread', 'agent-cfg-image-input', 'agent-cfg-idle-min', 'agent-cfg-max-tokens', 'agent-cfg-translate-thought', 'agent-cfg-thought-mode']) {
      byId(id)?.addEventListener('input', () => { configDirty = true; });
      byId(id)?.addEventListener('change', () => { configDirty = true; });
    }

    const permTrigger = byId('agent-perm-trigger');
    const permMenu = byId('agent-perm-menu');
    const permConfirm = byId('agent-perm-confirm');
    const permConfirmCancel = byId('agent-perm-confirm-cancel');
    const permConfirmOk = byId('agent-perm-confirm-ok');

    async function applyPermissionMode(mode) {
      if (permMenu) permMenu.hidden = true;
      if (permConfirm) permConfirm.hidden = true;
      permTrigger?.setAttribute('aria-expanded', 'false');
      const res = await window.whaleApp.agentUpdateConfig({ permissionMode: mode });
      if (res?.ok && res.state) {
        configDirty = false;
        renderAll(res.state);
      }
    }

    permTrigger?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (!permMenu) return;
      const nextOpen = permMenu.hidden;
      permMenu.hidden = !nextOpen;
      permTrigger.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    });

    for (const opt of document.querySelectorAll('#agent-perm-menu [data-perm-mode]')) {
      opt.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const mode = opt.dataset.permMode;
        if (!mode) return;
        if (permMenu) permMenu.hidden = true;
        permTrigger?.setAttribute('aria-expanded', 'false');
        if (mode === currentState?.config?.permissionMode) return;
        if (mode === 'danger-full-access') {
          if (permConfirm) permConfirm.hidden = false;
          return;
        }
        void applyPermissionMode(mode);
      });
    }

    permConfirmCancel?.addEventListener('click', () => {
      if (permConfirm) permConfirm.hidden = true;
    });
    permConfirmOk?.addEventListener('click', () => {
      void applyPermissionMode('danger-full-access');
    });

    document.addEventListener('click', (ev) => {
      if (permMenu && !permMenu.hidden && !byId('agent-perm-wrap')?.contains(ev.target)) {
        permMenu.hidden = true;
        permTrigger?.setAttribute('aria-expanded', 'false');
      }
    });

    chooseCwdBtn?.addEventListener('click', async () => {
      const res = await window.whaleApp.agentChooseCwd();
      if (res?.ok && res.state) {
        configDirty = false;
        renderAll(res.state);
        if (cfgStatus) cfgStatus.textContent = '已更新工作目录';
      }
    });

    openProfileBtn?.addEventListener('click', async () => {
      await window.whaleApp.agentOpenProfileDir();
    });

    newProjectBtn?.addEventListener('click', async () => {
      const res = await window.whaleApp.agentCreateSession?.({ pickCwd: true });
      if (res?.ok && res.state) {
        freshSessionView = true;
        selectedTaskId = '';
        setActiveTab('live');
        renderAll(res.state);
        byId('agent-interject-input')?.focus();
      }
    });

    pluginInstallBtn?.addEventListener('click', async () => {
      const spec = (pluginSpecInput?.value || '').trim();
      if (!spec) {
        if (pluginStatusEl) pluginStatusEl.textContent = '请先输入插件包名、GitHub 地址或本地目录路径。';
        return;
      }
      pluginInstallBtn.disabled = true;
      if (pluginStatusEl) pluginStatusEl.textContent = `正在通过原生 DSH CLI 安装 ${spec}（可能需要几十秒）…`;
      try {
        const res = await window.whaleApp.agentInstallPlugin?.(spec);
        if (res?.ok) {
          if (pluginSpecInput) pluginSpecInput.value = '';
          if (pluginStatusEl) pluginStatusEl.textContent = `安装完成：${spec}（下次启动 Agent 自动加载）`;
          if (res.state) renderAll(res.state);
        } else if (pluginStatusEl) {
          pluginStatusEl.textContent = res?.error || '插件安装失败';
        }
      } finally {
        pluginInstallBtn.disabled = false;
      }
    });

    fetchModelsBtn?.addEventListener('click', async () => {
      if (cfgStatus) cfgStatus.textContent = '正在拉取模型列表…';
      fetchModelsBtn.disabled = true;
      try {
        const res = await window.whaleApp.agentListModels?.({
          baseUrl: byId('agent-cfg-baseurl')?.value || '',
          apiKey: byId('agent-cfg-apikey')?.value || '',
        });
        if (!res?.ok) {
          if (cfgStatus) cfgStatus.textContent = res?.error || '拉取模型失败';
          return;
        }
        const listEl = byId('agent-cfg-model-list');
        if (listEl) {
          listEl.textContent = '';
          for (const id of res.models || []) {
            const opt = document.createElement('option');
            opt.value = id;
            listEl.append(opt);
          }
        }
        const modelInput = byId('agent-cfg-model');
        if (res.models?.length && modelInput && !res.models.includes(modelInput.value.trim())) {
          modelInput.value = res.models[0];
          configDirty = true;
        }
        if (cfgStatus) {
          cfgStatus.textContent = res.models?.length
            ? `已拉取 ${res.models.length} 个模型，点击模型输入框可下拉选择`
            : '接口未返回模型列表，可直接手填';
        }
      } finally {
        fetchModelsBtn.disabled = false;
      }
    });

    saveCfgBtn?.addEventListener('click', async () => {
      const patch = {
        protocol: byId('agent-cfg-protocol')?.value || 'openai-completions',
        baseUrl: byId('agent-cfg-baseurl')?.value || '',
        model: byId('agent-cfg-model')?.value || '',
        cwd: byId('agent-cfg-cwd')?.value || '',
        permissionMode: byId('agent-cfg-permission')?.value || 'workspace-write',
        autoDispatchFromChat: Boolean(byId('agent-cfg-autodispatch')?.checked),
        autoApproveReadOnly: Boolean(byId('agent-cfg-autoread')?.checked),
        supportsImageInput: Boolean(byId('agent-cfg-image-input')?.checked),
        promptIdleTimeoutMin: Math.max(0, Math.min(240, Number(byId('agent-cfg-idle-min')?.value || 0) || 0)),
        maxTokens: Math.max(0, Math.min(524288, Math.round(Number(byId('agent-cfg-max-tokens')?.value || 0) || 0))),
        translateThought: Boolean(byId('agent-cfg-translate-thought')?.checked),
        thoughtDisplayMode: byId('agent-cfg-thought-mode')?.value || 'zh',
      };
      const rawKey = (byId('agent-cfg-apikey')?.value || '').trim();
      if (rawKey) patch.apiKey = rawKey;
      const res = await window.whaleApp.agentUpdateConfig(patch);
      if (res?.ok && res.state) {
        configDirty = false;
        renderAll(res.state);
        if (cfgStatus) cfgStatus.textContent = '已保存设置';
      } else if (cfgStatus) {
        cfgStatus.textContent = res?.error || '保存失败';
      }
    });

    attachBtn?.addEventListener('click', async () => {
      if (typeof window.whaleApp.agentPickAttachments !== 'function') return;
      const res = await window.whaleApp.agentPickAttachments();
      if (res?.ok && Array.isArray(res.items) && res.items.length) {
        addDrawerAttachmentItems(res.items);
        interjectInput?.focus({ preventScroll: true });
      }
    });

    if (drawerFooter && interjectForm) {
      let dragDepth = 0;
      const hasFiles = (evt) => Array.from(evt.dataTransfer?.types || []).includes('Files');
      const resetDrag = () => {
        dragDepth = 0;
        interjectForm.classList.remove('is-drag-over');
      };
      drawerFooter.addEventListener('dragenter', (evt) => {
        if (!hasFiles(evt)) return;
        evt.preventDefault();
        evt.stopPropagation();
        dragDepth += 1;
        interjectForm.classList.add('is-drag-over');
      });
      drawerFooter.addEventListener('dragover', (evt) => {
        if (!hasFiles(evt)) return;
        evt.preventDefault();
        evt.stopPropagation();
      });
      drawerFooter.addEventListener('dragleave', (evt) => {
        if (!hasFiles(evt)) return;
        evt.stopPropagation();
        dragDepth -= 1;
        if (dragDepth <= 0) resetDrag();
      });
      drawerFooter.addEventListener('drop', (evt) => {
        if (!hasFiles(evt)) return;
        evt.preventDefault();
        evt.stopPropagation();
        resetDrag();
        void ingestDrawerFileList(evt.dataTransfer?.files);
        interjectInput?.focus({ preventScroll: true });
      });
    }

    interjectInput?.addEventListener('paste', (evt) => {
      const clipFiles = Array.from(evt.clipboardData?.items || [])
        .filter((item) => item.kind === 'file' && String(item.type || '').startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter(Boolean);
      if (!clipFiles.length) return;
      evt.preventDefault();
      void ingestDrawerFileList(clipFiles);
    });

    interjectInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        interjectForm?.requestSubmit();
      }
    });

    interjectForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawText = (interjectInput?.value || '').trim();
      const pending = draftAttachments.slice();
      if (!rawText && !pending.length) return;
      const text = rawText || '请查看随消息附带的文件或图片并处理。';
      const images = pending
        .filter((item) => item.kind === 'image' && item.data_url)
        .map(({ data_url, name, localPath }) => ({ data_url, name: name || '', localPath: localPath || '' }));
      const attachments = pending
        .filter((item) => item.kind !== 'image' || item.localPath)
        .map((item) => ({
          attachmentId: item.attachmentId || '',
          name: item.name || '',
          kind: item.kind || 'document',
          size: Number(item.size) || 0,
          localPath: item.localPath || '',
        }));
      interjectInput.value = '';
      draftAttachments = [];
      renderDrawerAttachments();
      freshSessionView = false;
      setActiveTab('live');
      const busy = Boolean(currentState?.activeTask && ['starting', 'running', 'awaiting_approval'].includes(currentState.activeTask.status));
      if (busy) {
        await window.whaleApp.agentInterject({ text, source: 'drawer', images, attachments });
      } else {
        await window.whaleApp.agentRun({ prompt: text, source: 'drawer', images, attachments });
      }
    });

    window.whaleApp.onAgentState?.((st) => {
      if (st?.activeTask) {
        freshSessionView = false;
        selectedTaskId = st.activeTask.id;
      }
      if (st?.pendingApproval) {
        setActiveTab('live');
        setDrawerOpen(true);
      }
      renderAll(st);
    });

    window.whaleApp.onAgentDelta?.((chunk) => {
      if (chunk?.kind === 'thought_translation') {
        const targetTask = (currentState?.activeTask && currentState.activeTask.id === chunk.taskId)
          ? currentState.activeTask
          : (currentState?.tasks || []).find((t) => t && t.id === chunk.taskId);
        if (!targetTask || !Array.isArray(targetTask.timeline)) return;
        const thoughtItem = targetTask.timeline.find((it) => it && it.type === 'thought' && it.id === chunk.thoughtId);
        if (!thoughtItem) return;
        thoughtItem.translatedText = String(chunk.translatedText || '');
        thoughtItem.translating = Boolean(chunk.translating);
        if (targetTask !== currentState?.activeTask) {
          lastThreadKey = '';
        }
        const key = `${targetTask.id}:${thoughtItem.id}`;
        const matches = document.querySelectorAll(
          `#agent-timeline .agent-tl-thought[data-task-id="${targetTask.id}"][data-thought-id="${thoughtItem.id}"], `
          + `#agent-thread-history .agent-tl-thought[data-task-id="${targetTask.id}"][data-thought-id="${thoughtItem.id}"]`,
        );
        for (const details of matches) {
          syncThoughtVisuals(details, thoughtItem, key, details.dataset.streaming === 'true');
        }
        return;
      }

      if (!currentState?.activeTask || currentState.activeTask.id !== chunk?.taskId) return;
      const wasNearBottom = isDrawerNearBottom();
      const piece = chunk.text || '';
      if (!Array.isArray(currentState.activeTask.timeline)) currentState.activeTask.timeline = [];
      const tl = currentState.activeTask.timeline;
      const timelineEl = byId('agent-timeline');

      if (chunk.kind === 'thought') {
        const isReplace = Boolean(chunk.replace);
        const isFinalized = Boolean(chunk.finalized);
        const targetById = chunk.thoughtId
          ? tl.find((it) => it && it.type === 'thought' && it.id === chunk.thoughtId)
          : null;
        const last = tl[tl.length - 1];
        let thoughtItem = targetById || (last && last.type === 'thought' && (!chunk.thoughtId || last.id === chunk.thoughtId) ? last : null);
        if (thoughtItem) {
          thoughtItem.text = isReplace
            ? piece.slice(0, 12000)
            : (String(thoughtItem.text || '') + piece).slice(0, 12000);
          thoughtItem.source = isFinalized ? 'acp_final' : (thoughtItem.source || 'stream');
          thoughtItem.updatedAt = Date.now();
          if (Number(chunk.llmTotalMs) > 0) {
            thoughtItem.llmTotalMs = Number(chunk.llmTotalMs);
            thoughtItem.ttftMs = Number(chunk.ttftMs) || 0;
            thoughtItem.decodeMs = Number(chunk.decodeMs) || 0;
          }
        } else {
          thoughtItem = {
            type: 'thought',
            id: chunk.thoughtId || `th-${tl.length + 1}`,
            text: piece.slice(0, 12000),
            source: isFinalized ? 'acp_final' : 'stream',
            ts: Date.now(),
            updatedAt: Date.now(),
            ...(Number(chunk.llmTotalMs) > 0 ? {
              llmTotalMs: Number(chunk.llmTotalMs),
              ttftMs: Number(chunk.ttftMs) || 0,
              decodeMs: Number(chunk.decodeMs) || 0,
            } : {}),
          };
          tl.push(thoughtItem);
        }
        currentState.activeTask.thoughtSummary = thoughtItem.text.slice(-240);
        if (timelineEl) {
          let details = timelineEl.querySelector(`.agent-tl-thought[data-thought-id="${thoughtItem.id}"]`);
          const streamingFlag = !isFinalized;
          if (!details) {
            finalizeStreamingThoughts(timelineEl);
            details = createThoughtElement(currentState.activeTask.id, thoughtItem, streamingFlag);
            timelineEl.append(details);
          } else {
            details.dataset.streaming = streamingFlag ? 'true' : 'false';
            const summary = details.querySelector('summary');
            const label = details.querySelector('.agent-tl-thought-label');
            if (label) label.textContent = streamingFlag ? '💭 正在思考' : '💭 思考过程';
            applyThoughtDurationBadge(summary, thoughtItem);
            const key = `${currentState.activeTask.id}:${thoughtItem.id}`;
            syncThoughtVisuals(details, thoughtItem, key, streamingFlag);
          }
          if (wasNearBottom) scrollDrawerToBottom();
        }
        return;
      }

      currentState.activeTask.output = (currentState.activeTask.output || '') + piece;
      const last = tl[tl.length - 1];
      let textNodeId = '';
      if (last && last.type === 'text') {
        last.text = (last.text || '') + piece;
        textNodeId = last.id || `tx-${tl.length - 1}`;
      } else {
        textNodeId = `tx-${tl.length + 1}`;
        tl.push({ type: 'text', id: textNodeId, text: piece, ts: Date.now() });
      }
      if (timelineEl) {
        finalizeStreamingThoughts(timelineEl);
        let el = timelineEl.querySelector(`.agent-tl-text[data-text-id="${textNodeId}"]`);
        if (!el) {
          el = document.createElement('div');
          el.className = 'agent-tl-text';
          el.dataset.textId = textNodeId;
          timelineEl.append(el);
        }
        el.textContent = String(tl[tl.length - 1].text || '').trim();
        if (wasNearBottom) scrollDrawerToBottom();
      }
    });

    window.whaleApp.onAgentCompleted?.((payload) => {
      for (const fn of completedListeners) {
        try { fn(payload?.task); } catch { /* ignore */ }
      }
    });

    void refresh();
  }

  window.whaleAgentDrawer = Object.freeze({
    refresh,
    open: () => setDrawerOpen(true),
    close: () => setDrawerOpen(false),
    isOpen: drawerOpen,
    setTab: setActiveTab,
    getTab: () => activeTab,
    getState: () => currentState,
    getRoutingSessions: () => (Array.isArray(currentState?.routingSessions) ? currentState.routingSessions : []),
    autoDispatchEnabled: () => Boolean(currentState?.hasApiKey && currentState?.config?.autoDispatchFromChat !== false),
    dispatchFromChat,
    openWithPrompt(promptText) {
      setDrawerOpen(true);
      setActiveTab('live');
      const input = byId('agent-interject-input');
      if (input) {
        input.value = String(promptText || '').trim();
        input.focus({ preventScroll: true });
      }
    },
    buildReceiptElement,
    onCompleted: (fn) => {
      if (typeof fn !== 'function') return () => {};
      completedListeners.add(fn);
      return () => completedListeners.delete(fn);
    },
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindUi, { once: true });
  } else {
    bindUi();
  }
})();
