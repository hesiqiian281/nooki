'use strict';
/* global setPage, showToast, refreshNapcatStatus */
// QQ 与 NapCat 独立控制台：与「角色与模型」像素级对齐的单层左栏 + WAAPI 水滴滑条。
// All provider configuration remains in the backend; only bounded diagnostics reach the native panes.
(() => {
  const byId = id => document.getElementById(id);
  const api = window.whaleApp;
  let repairId = '';
  let activeView = 'native:napcat';
  let qqBaseUrl = '';
  let qqReady = false;
  let qqTheme = 'deepsea';
  let qqFrameLoaded = false;
  let qqUnloadTimer = null;

  byId('settings-open-qq').addEventListener('click', () => setPage('qq'));

  function cancelQqUnload() {
    if (qqUnloadTimer) {
      clearTimeout(qqUnloadTimer);
      qqUnloadTimer = null;
    }
  }

  function unloadQqFrame() {
    cancelQqUnload();
    const page = byId('page-qq');
    if (page?.classList.contains('active') && activeView.startsWith('tab:')) return;
    const frame = byId('qq-console-frame');
    if (!frame || !qqFrameLoaded) return;
    try {
      frame.src = 'about:blank';
      delete frame.dataset.qqOrigin;
    } catch { /* ignore */ }
    qqFrameLoaded = false;
  }

  function scheduleQqUnload(delayMs = 15000) {
    cancelQqUnload();
    if (!qqFrameLoaded) return;
    qqUnloadTimer = setTimeout(() => {
      qqUnloadTimer = null;
      unloadQqFrame();
    }, delayMs);
  }

  function syncQqFrameTheme(theme = qqTheme, explicitOrigin = '') {
    qqTheme = theme || qqTheme;
    const frame = byId('qq-console-frame');
    if (!frame || !qqFrameLoaded || !qqBaseUrl) return;
    try {
      const origin = explicitOrigin || new URL(qqBaseUrl).origin;
      frame.contentWindow?.postMessage({ type: 'whale-theme', theme: qqTheme }, origin);
    } catch { /* ignore */ }
  }

  // 与「角色与模型」1:1 同款 WAAPI 水滴滑条指示器
  function syncQqIndicator(animate) {
    const nav = byId('qq-nav');
    const ind = byId('qq-navind');
    if (!nav || !ind) return;
    const active = nav.querySelector('.qq-nitem.active');
    let target = null;
    let short = false;
    const grp = active?.closest('.qq-ngroup');
    if (active && active.offsetHeight && (!grp || !grp.classList.contains('collapsed') || nav.classList.contains('searching'))) {
      target = active;
    } else if (grp) {
      const head = grp.querySelector('.qq-navgroup');
      if (head && head.offsetHeight) {
        target = head;
        short = true;
      }
    }
    if (!target) {
      ind.style.opacity = '0';
      return;
    }
    const nr = nav.getBoundingClientRect();
    const tr = target.getBoundingClientRect();
    if (!tr.height) {
      ind.style.opacity = '0';
      return;
    }
    const toY = (tr.top - nr.top) + (short ? (tr.height - 15) / 2 : 0);
    const toH = short ? 15 : tr.height;
    const prevY = Number.isFinite(parseFloat(ind.dataset.y)) ? parseFloat(ind.dataset.y) : toY;
    const prevH = Number.isFinite(parseFloat(ind.dataset.h)) ? parseFloat(ind.dataset.h) : toH;
    ind.dataset.y = String(toY);
    ind.dataset.h = String(toH);
    ind.style.opacity = '1';
    ind.style.transform = `translateY(${toY}px)`;
    ind.style.height = `${toH}px`;
    if (!animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dist = toY - prevY;
    if (Math.abs(dist) < 2) return;
    const mid = Math.max(22, Math.abs(dist) * 0.5 + toH);
    if (typeof ind.animate === 'function') {
      ind.animate([
        { transform: `translateY(${prevY}px) scaleX(1)`, height: `${prevH}px`, borderRadius: '3px', offset: 0, easing: 'cubic-bezier(.5,0,.9,.55)' },
        { transform: `translateY(${prevY + dist * 0.10}px) scaleX(.55)`, height: '7px', borderRadius: '4px', offset: 0.16, easing: 'cubic-bezier(.45,0,.75,.5)' },
        { transform: `translateY(${prevY + dist * 0.62}px) scaleX(.5)`, height: `${mid}px`, borderRadius: '7px', offset: 0.60, easing: 'cubic-bezier(.12,.72,.25,1)' },
        { transform: `translateY(${toY}px) scaleX(1)`, height: `${toH}px`, borderRadius: '3px', offset: 1 },
      ], { duration: 430, easing: 'linear', fill: 'none' });
    }
  }

  function updateQqSideBadge(data) {
    const ava = byId('qq-side-ava');
    const sub = byId('qq-side-sub');
    if (!ava || !sub) return;
    const enabled = data?.enabled !== false;
    const connected = Boolean(data?.onebot_connected);
    const loggedIn = Boolean(data?.qq_logged_in || connected);
    ava.classList.toggle('online', enabled && loggedIn);
    ava.classList.toggle('offline', !enabled || !loggedIn);
    if (!enabled) {
      sub.textContent = '通道未启用';
      sub.classList.remove('red');
    } else if (connected) {
      sub.textContent = 'QQ 已连接';
      sub.classList.remove('red');
    } else if (loggedIn) {
      sub.textContent = '待连 OneBot';
      sub.classList.remove('red');
    } else {
      sub.textContent = 'QQ 未登录';
      sub.classList.add('red');
    }
  }

  function loadQqConsoleTab(tabId) {
    cancelQqUnload();
    const frame = byId('qq-console-frame');
    const offline = byId('qq-console-offline');
    if (!frame) return;
    if (!qqReady || !qqBaseUrl) {
      frame.hidden = true;
      if (offline) offline.hidden = false;
      return;
    }
    frame.hidden = false;
    if (offline) offline.hidden = true;
    const cleanTab = String(tabId || 'home').replace(/^#?tab-/, '');
    const wantedBase = `${qqBaseUrl}/console?surface=qq&hide_nav=1`;
    if (qqFrameLoaded && frame.dataset.qqOrigin === wantedBase) {
      try {
        const origin = new URL(qqBaseUrl).origin;
        frame.contentWindow?.postMessage({ type: 'whale-console-tab', tab: cleanTab }, origin);
        return;
      } catch { /* fall through to reload */ }
    }
    frame.dataset.qqOrigin = wantedBase;
    frame.src = `${wantedBase}&theme=${encodeURIComponent(qqTheme)}#tab-${encodeURIComponent(cleanTab)}`;
    qqFrameLoaded = true;
  }

  function switchQqView(view, animate = true) {
    activeView = String(view || 'native:napcat');
    const page = byId('page-qq');
    if (!page) return;
    page.querySelectorAll('.qq-nitem[data-qq-view]').forEach(btn => {
      const isCur = btn.dataset.qqView === activeView;
      btn.classList.toggle('active', isCur);
      if (isCur) {
        const grp = btn.closest('.qq-ngroup');
        if (grp?.classList.contains('collapsed')) grp.classList.remove('collapsed');
      }
    });
    const isTab = activeView.startsWith('tab:');
    page.querySelectorAll('.qq-native-pane[data-qq-pane]').forEach(pane => {
      const match = !isTab && pane.dataset.qqPane === activeView;
      pane.hidden = !match;
      pane.classList.toggle('active', match);
    });
    const framePane = byId('qq-frame-pane');
    if (framePane) framePane.hidden = !isTab;
    requestAnimationFrame(() => syncQqIndicator(animate));
    if (isTab) {
      loadQqConsoleTab(activeView.slice(4));
      if (logging || logBusy) void stopLogs();
    } else {
      scheduleQqUnload(15000);
      if (activeView !== 'native:logs' && (logging || logBusy)) void stopLogs();
    }
  }

  byId('qq-side-head')?.addEventListener('click', () => switchQqView('native:napcat'));

  // 左侧分组折叠（grid-template-rows 弹性过渡）、键盘支持、点击切换、搜索过滤
  const qqNav = byId('qq-nav');
  if (qqNav) {
    const toggleGroup = (head) => {
      const grp = head.closest('.qq-ngroup');
      if (!grp) return;
      grp.classList.toggle('collapsed');
      clearTimeout(head._t);
      head._t = setTimeout(() => syncQqIndicator(true), 330);
    };
    qqNav.addEventListener('click', (event) => {
      const groupBtn = event.target.closest('.qq-navgroup');
      if (groupBtn) {
        toggleGroup(groupBtn);
        return;
      }
      const itemBtn = event.target.closest('.qq-nitem[data-qq-view]');
      if (itemBtn) {
        switchQqView(itemBtn.dataset.qqView, true);
      }
    });
    qqNav.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const groupBtn = event.target.closest('.qq-navgroup');
      if (groupBtn) {
        event.preventDefault();
        toggleGroup(groupBtn);
      }
    });
  }

  const searchInput = byId('qq-nav-search');
  if (searchInput && qqNav) {
    const applySearch = () => {
      const q = searchInput.value.trim().toLowerCase();
      qqNav.classList.toggle('searching', Boolean(q));
      qqNav.querySelectorAll('.qq-ngroup').forEach(group => {
        let visibleCount = 0;
        group.querySelectorAll('.qq-nitem').forEach(btn => {
          const hay = `${btn.textContent || ''} ${btn.dataset.qqKw || ''}`.toLowerCase();
          const match = !q || hay.includes(q);
          btn.hidden = !match;
          if (match) visibleCount += 1;
        });
        group.classList.toggle('empty', Boolean(q && visibleCount === 0));
      });
      requestAnimationFrame(() => syncQqIndicator(false));
    };
    searchInput.addEventListener('input', applySearch);
    searchInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        searchInput.value = '';
        applySearch();
      }
    });
  }

  byId('qq-console-frame')?.addEventListener('load', () => syncQqFrameTheme());
  window.addEventListener('resize', () => {
    if (visible()) syncQqIndicator(false);
  });

  byId('open-qq-classic-browser')?.addEventListener('click', async () => {
    if (!qqBaseUrl) {
      showToast('本机服务尚未就绪，稍后再试。');
      return;
    }
    const ok = await api.openExternal?.(`${qqBaseUrl}/console?surface=full&theme=${encodeURIComponent(qqTheme)}`);
    if (!ok) showToast('未能打开浏览器，请确认本机服务已在线。');
  });

  window.whaleQqConsole = {
    onEnter({ baseUrl = '', ready = false, theme = 'deepsea' } = {}) {
      if (baseUrl) qqBaseUrl = baseUrl;
      qqReady = Boolean(ready);
      qqTheme = theme || qqTheme;
      cancelQqUnload();
      requestAnimationFrame(() => syncQqIndicator(false));
      if (activeView.startsWith('tab:')) loadQqConsoleTab(activeView.slice(4));
    },
    onLeave() {
      scheduleQqUnload(15000);
    },
    onBackendState(ready, baseUrl = '', theme = '') {
      qqReady = Boolean(ready);
      if (baseUrl) qqBaseUrl = baseUrl;
      if (theme) qqTheme = theme;
      const page = byId('page-qq');
      if (page?.classList.contains('active') && activeView.startsWith('tab:')) {
        loadQqConsoleTab(activeView.slice(4));
      } else if (!qqReady) {
        const offline = byId('qq-console-offline');
        if (offline) offline.hidden = false;
      }
    },
    onNapcatStatus: updateQqSideBadge,
    syncTheme: syncQqFrameTheme,
    openView: switchQqView,
  };

  byId('diagnose-napcat').addEventListener('click', async () => {
    const button = byId('diagnose-napcat'); if (button.disabled) return;
    button.disabled = true; repairId = ''; byId('repair-napcat').disabled = true;
    byId('napcat-connection-status').textContent = '正在核对本机 OneBot 目标…';
    byId('napcat-connection-facts').replaceChildren();
    byId('napcat-connection-choices').replaceChildren();
    const codes = {
      channel_disabled: 'QQ 通道未启用，请在设置中启用并重启本机服务。',
      no_local_client: '没有找到对应的本机反向 WebSocket。请在 NapCat 面板核对配置；不会按名称修改远程连接。',
      multiple_local_clients: '存在多个本机目标。请在下方明确选择要切换的一条；其他连接不变。',
      authentication_mismatch: '连接认证不匹配。可选择下方目标，再确认同步当前工作台认证；令牌不会显示。',
      target_mismatch: 'NapCat 目标端口与当前工作台不同，这会导致机器人连不上。',
      client_disabled: '目标地址正确，但这条 OneBot 客户端被禁用。',
      target_ready: '本机地址、启用状态和认证一致；如仍未连入，请在 NapCat 面板查看连接错误。',
    };
    try {
      const result = await api.napcatConnection();
      byId('napcat-connection-status').textContent = codes[result?.code] || result?.error || '未能完成核对。';
      const fact = (label, text) => {
        const term = document.createElement('dt'), value = document.createElement('dd');
        term.textContent = label; value.textContent = text; byId('napcat-connection-facts').append(term, value);
      };
      if (result?.expected_url) fact('本工作台期望', result.expected_url);
      for (const target of result?.targets || []) {
        const description = `端口 ${target.port} · ${target.enabled ? '已启用' : '禁用'} · 认证${target.token_matches ? '一致' : '不一致'}`;
        fact('NapCat 本机目标', description);
        if (!target.repair_id) continue;
        const label = document.createElement('label'), input = document.createElement('input'), text = document.createElement('span');
        input.type = 'radio'; input.name = 'napcat-repair-target';
        text.textContent = '选择这条：' + description;
        input.addEventListener('change', () => { repairId = target.repair_id; byId('repair-napcat').disabled = false; });
        label.append(input, text); byId('napcat-connection-choices').append(label);
      }
    } catch { byId('napcat-connection-status').textContent = '本机服务无法完成诊断，请先检查服务状态。'; }
    finally { button.disabled = false; }
  });
  byId('repair-napcat').addEventListener('click', async () => {
    if (!repairId) return;
    const id = repairId; repairId = ''; byId('repair-napcat').disabled = true;
    byId('napcat-connection-choices').replaceChildren();
    try {
      const result = await api.napcatRepair(id);
      byId('napcat-connection-status').textContent = result?.cancelled ? '已取消，未修改连接。请重新检测后再操作。'
        : result?.message || result?.error || '结果未确认，请重新检测。';
      void refreshNapcatStatus();
    } catch { byId('napcat-connection-status').textContent = '结果未确认，不会自动重试；请检测状态。'; }
  });
  let logging = false, logBusy = false, generation = 0, statusTicks = 0;
  const visible = () => byId('page-qq').classList.contains('active') && !document.hidden;
  const logsPaneVisible = () => visible() && activeView === 'native:logs';
  const logStates = { stopped: '已暂停日志订阅。', connecting: '正在连接 NapCat 实时日志…', streaming: '正在接收运行日志（仅安全诊断摘要）。',
    unavailable: '实时日志不可用；请检查 NapCat WebUI、登录与权限。不会自动重试。',
    disconnected: '实时日志连接已结束；需要时请手动重新开始。', expired: '日志订阅已到期或来源已变化，请手动重新开始。', channel_disabled: 'QQ 通道未启用。' };
  function renderLogs(result) {
    byId('napcat-log-status').textContent = logStates[result?.state] || result?.error || '日志状态未确认。';
    const reasons = { login_failed: 'WebUI 登录失败，请先检测状态。', auth_failed: '日志凭证已失效；请检测状态后手动开始。',
      stream_transport: '实时连接失败或被中断。', http_error: '日志接口返回 HTTP 错误。', not_event_stream: '接口没有返回实时日志流，请核对 NapCat 版本及登录状态。' };
    if (reasons[result?.reason]) byId('napcat-log-status').textContent += ' ' + reasons[result.reason];
    if (Number.isSafeInteger(result?.received) && Number.isSafeInteger(result?.filtered)) {
      byId('napcat-log-status').textContent += ` 累计接收 ${result.received} 条，隐藏非诊断内容 ${result.filtered} 条。`;
    }
    const output = byId('napcat-log-output');
    output.textContent = (Array.isArray(result?.lines) ? result.lines : []).join('\n') || (result?.received > 0
      ? '已接到实时日志；当前内容已按隐私规则隐藏。可在浏览器面板查看原始日志。'
      : '订阅后尚未收到新日志。这里只接收开始查看后的日志，不读取历史日志文件。');
    if (byId('napcat-log-follow').checked) output.scrollTop = output.scrollHeight;
    logging = ['streaming', 'connecting'].includes(result?.state);
    byId('napcat-log-start').disabled = logging; byId('napcat-log-stop').disabled = !logging;
  }
  async function stopLogs() {
    logging = false; generation++;
    byId('napcat-log-start').disabled = false; byId('napcat-log-stop').disabled = true;
    byId('napcat-log-status').textContent = logStates.stopped;
    try { await api.napcatRuntimeLogs('stop'); } catch {}
  }
  byId('napcat-log-start').addEventListener('click', async () => {
    if (logBusy || !logsPaneVisible()) return;
    logBusy = true; const revision = ++generation;
    try { const result = await api.napcatRuntimeLogs('start'); if (revision === generation && logsPaneVisible()) renderLogs(result); }
    catch { if (revision === generation) renderLogs({ state: 'unavailable' }); }
    finally { logBusy = false; }
  });
  byId('napcat-log-stop').addEventListener('click', () => { void stopLogs(); });
  byId('napcat-log-clear').addEventListener('click', async () => {
    const revision = generation;
    try { const result = await api.napcatRuntimeLogs('clear'); if (revision === generation && logsPaneVisible()) renderLogs(result); }
    catch { showToast('日志清除未确认，请稍后再试。'); }
  });
  const observer = new MutationObserver(() => { if (!visible() && (logging || logBusy)) void stopLogs(); });
  observer.observe(byId('page-qq'), { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', () => { if (!visible() && (logging || logBusy)) void stopLogs(); });
  const timer = setInterval(async () => {
    if (!visible()) { if (logging) void stopLogs(); return; }
    if (++statusTicks % 2 === 0) void refreshNapcatStatus();
    if (!logging || logBusy || !logsPaneVisible()) return;
    logBusy = true; const revision = ++generation;
    try { const result = await api.napcatRuntimeLogs('poll'); if (revision === generation && logsPaneVisible()) renderLogs(result); }
    catch { if (revision === generation) { renderLogs({ state: 'unavailable' }); void stopLogs(); } }
    finally { logBusy = false; }
  }, 3000);
  window.addEventListener('beforeunload', () => { clearInterval(timer); cancelQqUnload(); observer.disconnect(); void stopLogs(); }, { once: true });
})();
