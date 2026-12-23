(function initWhaleSurf() {
  if (typeof window === 'undefined' || !window.whaleApp) {
    return;
  }

  const byId = (id) => document.getElementById(id);
  const DRAWER_WIDTH_STORAGE_KEY = 'whale_agent_drawer_w';

  let currentPersonaId = '';
  let currentPersonaName = '鲸鱼娘';
  let dayFilter = 'all';
  let topicFilter = '';
  let searchQuery = '';
  let lastFeed = null;
  let activeDetailItem = null;
  let drawerCloseTimer = null;
  let prefsDraftFeeds = [];
  let loadedOnce = false;
  const pendingThreadOps = new Map();
  const expandedNetizenIds = new Set();
  const animatedRevealKeys = new Set();

  function markAnimatedReveal(key, ttlMs = 450) {
    if (!key) return;
    animatedRevealKeys.add(key);
    setTimeout(() => {
      animatedRevealKeys.delete(key);
    }, ttlMs);
  }

  function formatRelativeTime(ts) {
    const val = Number(ts) || 0;
    if (!val) return '最近';
    const diffSec = Math.max(0, Math.floor(Date.now() / 1000 - val));
    if (diffSec < 90) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    const d = new Date(val * 1000);
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }

  function formatDayTitle(dayStr) {
    if (!dayStr) return '';
    const parts = String(dayStr).split('-');
    if (parts.length !== 3) return dayStr;
    return `${Number(parts[1])}月${Number(parts[2])}日`;
  }

  function clampDrawerWidth(px) {
    const vw = window.innerWidth || 1280;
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

  function isDrawerOpen() {
    const drawer = byId('surf-drawer');
    return Boolean(drawer && !drawer.hidden && drawer.classList.contains('is-open'));
  }

  function setDrawerOpen(open) {
    const drawer = byId('surf-drawer');
    if (!drawer) return;
    if (drawerCloseTimer) {
      clearTimeout(drawerCloseTimer);
      drawerCloseTimer = null;
    }
    if (open) {
      window.whaleAgentDrawer?.close?.();
      window.whaleLifeTerrarium?.closeDrawer?.();
      drawer.hidden = false;
      requestAnimationFrame(() => {
        drawer.classList.add('is-open');
        document.body.classList.add('surf-drawer-open');
      });
    } else {
      drawer.classList.remove('is-open');
      document.body.classList.remove('surf-drawer-open');
      drawerCloseTimer = setTimeout(() => {
        drawerCloseTimer = null;
        if (!drawer.classList.contains('is-open')) drawer.hidden = true;
      }, 240);
    }
  }

  function getDisplayThread(item) {
    if (Array.isArray(item?.thread) && item.thread.length) {
      return item.thread;
    }
    const list = [];
    if (item?.comment?.text) {
      const isAuto = item.comment.origin === 'auto';
      list.push({
        id: `comment-${item.id}`,
        kind: 'comment',
        origin: item.comment.origin || 'manual',
        user_text: isAuto ? '' : `@${item.comment.persona_name || currentPersonaName} 评价一下`,
        ...(isAuto ? { mention_target: '@你' } : {}),
        reply_text: item.comment.text,
        persona_name: item.comment.persona_name || currentPersonaName,
      });
    }
    if (item?.ai_summary && (item.ai_summary.takeaway || item.ai_summary.bullets?.length)) {
      list.push({
        id: `summary-${item.id}`,
        kind: 'summary',
        user_text: `@${currentPersonaName} 总结一下这个`,
        reply_text: item.ai_summary.takeaway || '',
        bullets: Array.isArray(item.ai_summary.bullets) ? item.ai_summary.bullets : [],
        persona_name: currentPersonaName,
      });
    }
    return list;
  }

  function appendUserThreadRow(pair, userText) {
    const row = document.createElement('div');
    row.className = 'surf-thread-msg is-user';
    const avatar = document.createElement('span');
    avatar.className = 'surf-thread-avatar';
    avatar.textContent = '你';

    const bubble = document.createElement('div');
    bubble.className = 'surf-thread-bubble';
    const author = document.createElement('span');
    author.className = 'surf-thread-author';
    author.textContent = '你';
    bubble.append(author);

    const clean = String(userText || '').trim();
    const match = /^(@\S+)\s*(.*)$/s.exec(clean);
    if (match) {
      const mention = document.createElement('span');
      mention.className = 'surf-thread-mention';
      mention.textContent = match[1];
      bubble.append(mention);
      if (match[2]) {
        const rest = document.createElement('span');
        rest.className = 'surf-thread-text';
        rest.textContent = match[2];
        bubble.append(rest);
      }
    } else {
      const txt = document.createElement('span');
      txt.className = 'surf-thread-text';
      txt.textContent = clean;
      bubble.append(txt);
    }

    row.append(avatar, bubble);
    pair.append(row);
  }

  function buildThreadPairEl(entry) {
    const pair = document.createElement('div');
    pair.className = 'surf-thread-pair';
    if (entry?.user_text) {
      appendUserThreadRow(pair, entry.user_text);
    }

    const animateReply = Boolean(entry?.id && animatedRevealKeys.has(`reply:${entry.id}`));
    const row = document.createElement('div');
    row.className = animateReply ? 'surf-thread-msg is-assistant is-reply-enter' : 'surf-thread-msg is-assistant';
    const pName = entry?.persona_name || currentPersonaName || '鲸鱼娘';
    const avatar = document.createElement('span');
    avatar.className = 'surf-thread-avatar';
    avatar.textContent = pName.slice(0, 1);

    const bubble = document.createElement('div');
    bubble.className = 'surf-thread-bubble';
    const author = document.createElement('span');
    author.className = 'surf-thread-author';
    author.textContent = pName;
    const mentionTarget = String(
      entry?.mention_target || (!entry?.user_text && entry?.origin === 'auto' ? '@你' : ''),
    ).trim();
    let replyBody = String(entry?.reply_text || entry?.takeaway || '');
    if (mentionTarget && replyBody.startsWith(mentionTarget)) {
      replyBody = replyBody.slice(mentionTarget.length).trimStart();
    }
    const replySpan = document.createElement('span');
    replySpan.className = 'surf-thread-text';
    replySpan.textContent = replyBody;
    if (mentionTarget) {
      const mention = document.createElement('span');
      mention.className = 'surf-thread-mention';
      mention.textContent = mentionTarget;
      bubble.append(author, mention, replySpan);
    } else {
      bubble.append(author, replySpan);
    }

    if (Array.isArray(entry?.bullets) && entry.bullets.length) {
      const ul = document.createElement('ul');
      ul.className = 'surf-thread-bullets';
      entry.bullets.forEach((b, bIdx) => {
        const li = document.createElement('li');
        if (animateReply) {
          li.className = 'is-bullet-enter';
          li.style.setProperty('--bullet-idx', String(Math.min(bIdx, 5)));
        }
        li.textContent = b;
        ul.append(li);
      });
      bubble.append(ul);
    }

    row.append(avatar, bubble);
    pair.append(row);
    return pair;
  }

  function buildPendingThreadPairEl(userText, pendingText, itemId = '') {
    const pair = document.createElement('div');
    const animate = Boolean(itemId && animatedRevealKeys.has(`pending:${itemId}`));
    pair.className = animate ? 'surf-thread-pair is-entering' : 'surf-thread-pair';
    if (userText) {
      appendUserThreadRow(pair, userText);
    }
    const row = document.createElement('div');
    row.className = 'surf-thread-msg is-assistant is-pending';
    const avatar = document.createElement('span');
    avatar.className = 'surf-thread-avatar';
    avatar.textContent = (currentPersonaName || '鲸').slice(0, 1);

    const bubble = document.createElement('div');
    bubble.className = 'surf-thread-bubble';
    const author = document.createElement('span');
    author.className = 'surf-thread-author';
    author.textContent = currentPersonaName || '鲸鱼娘';
    const spark = document.createElement('span');
    spark.className = 'surf-thinking-spark';
    spark.setAttribute('aria-hidden', 'true');
    spark.textContent = '✦';
    const txt = document.createElement('span');
    txt.className = 'surf-thread-text surf-thinking-shimmer';
    txt.textContent = pendingText || '正在思考回复…';
    bubble.append(author, spark, txt);
    row.append(avatar, bubble);
    pair.append(row);
    return pair;
  }

  function startChatWithItem(item) {
    if (!item) return;
    if (typeof window.whaleChatAttachSurfCard === 'function') {
      window.whaleChatAttachSurfCard({
        item_id: item.id,
        id: item.id,
        title: item.title || '',
        url: item.url || '',
        summary: item.summary || '',
        source_name: item.source_name || '',
        source_badge: item.source_badge || '热',
        source_tone: item.source_tone || 'teal',
        match_label: item.match_label || '',
        comment: item.comment?.text || '',
      });
      return;
    }
    const summaryLine = item.summary ? `\n摘要：${item.summary}` : '';
    const commentLine = item.comment?.text ? `\n你刚才点评说：“${item.comment.text}”` : '';
    const promptText = `我在「冲浪播报」看到这条「${item.source_name || '热点'}」的内容：《${item.title || ''}》${summaryLine}${commentLine}`;
    if (typeof window.whaleChatQuickCompose === 'function') {
      window.whaleChatQuickCompose(promptText, { focus: true });
    }
  }

  function updateCardFooterInPlace(itemId, item) {
    if (!itemId || !item) return false;
    const cards = document.querySelectorAll('#surf-feed .surf-card[data-surf-item-id]');
    let updatedAny = false;
    for (const card of cards) {
      if (card.dataset.surfItemId !== itemId) continue;
      const oldFoot = card.querySelector('.surf-card-foot');
      renderCardFooter(card, item);
      const newFoot = card.lastElementChild;
      if (oldFoot && newFoot && newFoot !== oldFoot) {
        oldFoot.replaceWith(newFoot);
      }
      updatedAny = true;
    }
    return updatedAny;
  }

  function refreshCardOrFeed(item) {
    if (!item?.id || !updateCardFooterInPlace(item.id, item)) {
      renderFeed();
    }
  }

  function mergeUpdatedItem(updated, { animateLatest = false } = {}) {
    if (!updated?.id) return;
    if (animateLatest) {
      const thread = getDisplayThread(updated);
      const latest = thread[thread.length - 1];
      if (latest?.id) markAnimatedReveal(`reply:${latest.id}`);
    }
    if (lastFeed && Array.isArray(lastFeed.items)) {
      const idx = lastFeed.items.findIndex((it) => it.id === updated.id);
      if (idx >= 0) lastFeed.items[idx] = { ...lastFeed.items[idx], ...updated };
    }
    if (activeDetailItem && activeDetailItem.id === updated.id) {
      activeDetailItem = { ...activeDetailItem, ...updated };
      renderDetailDrawer(activeDetailItem);
    }
    refreshCardOrFeed(updated);
  }

  async function requestComment(item, btnEl, { force = false } = {}) {
    if (!item?.id || !window.whaleApp.surfComment) return;
    if (btnEl) btnEl.disabled = true;
    markAnimatedReveal(`pending:${item.id}`);
    pendingThreadOps.set(item.id, {
      userText: `@${currentPersonaName} 评价一下`,
      pendingText: `${currentPersonaName}正在翻看这条热点…`,
    });
    if (activeDetailItem && activeDetailItem.id === item.id) {
      renderDetailDrawer(activeDetailItem);
    }
    refreshCardOrFeed(item);

    try {
      const res = await window.whaleApp.surfComment({
        itemId: item.id,
        personaId: currentPersonaId,
        force,
      });
      pendingThreadOps.delete(item.id);
      if (!res?.ok) {
        const statusEl = byId('surf-status-line');
        if (statusEl && res?.error) statusEl.textContent = res.error;
        if (activeDetailItem && activeDetailItem.id === item.id) {
          renderDetailDrawer(activeDetailItem);
        }
        refreshCardOrFeed(item);
        return;
      }
      const updated = res.item || { ...item, comment: res.comment };
      mergeUpdatedItem(updated, { animateLatest: true });
    } catch {
      pendingThreadOps.delete(item.id);
      if (activeDetailItem && activeDetailItem.id === item.id) {
        renderDetailDrawer(activeDetailItem);
      }
      refreshCardOrFeed(item);
    } finally {
      if (btnEl) btnEl.disabled = false;
    }
  }

  async function requestSummary(item, btnEl, { force = false } = {}) {
    if (!item?.id || !window.whaleApp.surfSummarize) return;
    if (btnEl) btnEl.disabled = true;
    markAnimatedReveal(`pending:${item.id}`);
    pendingThreadOps.set(item.id, {
      userText: `@${currentPersonaName} 总结一下这个`,
      pendingText: '正在梳理核心要点…',
    });
    if (activeDetailItem && activeDetailItem.id === item.id) {
      renderDetailDrawer(activeDetailItem);
    }
    refreshCardOrFeed(item);

    try {
      const res = await window.whaleApp.surfSummarize({
        itemId: item.id,
        personaId: currentPersonaId,
        force,
      });
      pendingThreadOps.delete(item.id);
      if (!res?.ok) {
        const statusEl = byId('surf-status-line');
        if (statusEl && res?.error) statusEl.textContent = res.error;
        if (activeDetailItem && activeDetailItem.id === item.id) {
          renderDetailDrawer(activeDetailItem);
        }
        refreshCardOrFeed(item);
        return;
      }
      const updated = res.item || { ...item, ai_summary: res.ai_summary };
      mergeUpdatedItem(updated, { animateLatest: true });
    } catch {
      pendingThreadOps.delete(item.id);
      if (activeDetailItem && activeDetailItem.id === item.id) {
        renderDetailDrawer(activeDetailItem);
      }
      refreshCardOrFeed(item);
    } finally {
      if (btnEl) btnEl.disabled = false;
    }
  }

  async function requestReply(item, rawText, inputEl, btnEl) {
    const cleanText = String(rawText || '').trim();
    if (!item?.id || !cleanText || !window.whaleApp.surfReply) return;
    if (btnEl) btnEl.disabled = true;
    if (inputEl) inputEl.value = '';
    const userDisplay = cleanText.startsWith('@') ? cleanText : `@${currentPersonaName} ${cleanText}`;
    markAnimatedReveal(`pending:${item.id}`);
    pendingThreadOps.set(item.id, {
      userText: userDisplay,
      pendingText: '正在组织回复…',
    });
    if (activeDetailItem && activeDetailItem.id === item.id) {
      renderDetailDrawer(activeDetailItem);
    }
    refreshCardOrFeed(item);

    try {
      const res = await window.whaleApp.surfReply({
        itemId: item.id,
        personaId: currentPersonaId,
        text: cleanText,
      });
      pendingThreadOps.delete(item.id);
      if (!res?.ok) {
        const statusEl = byId('surf-status-line');
        if (statusEl && res?.error) statusEl.textContent = res.error;
        if (activeDetailItem && activeDetailItem.id === item.id) {
          renderDetailDrawer(activeDetailItem);
        }
        refreshCardOrFeed(item);
        return;
      }
      const updated = res.item || { ...item, thread: res.thread };
      mergeUpdatedItem(updated, { animateLatest: true });
    } catch {
      pendingThreadOps.delete(item.id);
      if (activeDetailItem && activeDetailItem.id === item.id) {
        renderDetailDrawer(activeDetailItem);
      }
      refreshCardOrFeed(item);
    } finally {
      if (btnEl) btnEl.disabled = false;
    }
  }

  function renderCardFooter(card, item) {
    const foot = document.createElement('div');
    foot.className = 'surf-card-foot';

    const thread = getDisplayThread(item);
    const pendingOp = pendingThreadOps.get(item.id);
    if (thread.length || pendingOp) {
      const preview = document.createElement('div');
      preview.className = 'surf-thread-preview';
      for (const entry of thread.slice(-1)) {
        preview.append(buildThreadPairEl(entry));
      }
      if (pendingOp) {
        preview.append(buildPendingThreadPairEl(pendingOp.userText, pendingOp.pendingText, item.id));
      }
      if (thread.length > 1) {
        const moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'surf-mini-btn';
        moreBtn.textContent = `查看全部 ${thread.length} 条互动 ↗`;
        moreBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void openDetail(item.id, item);
        });
        preview.append(moreBtn);
      }
      foot.append(preview);
    }

    const bar = document.createElement('div');
    bar.className = 'surf-card-foot-bar';

    const leftStatus = document.createElement('div');
    leftStatus.className = 'surf-card-tags';
    if (Number(item.netizen_comment_count || 0) > 0) {
      const cPill = document.createElement('span');
      cPill.className = 'surf-summary-pill';
      cPill.textContent = `热评 ${item.netizen_comment_count}`;
      leftStatus.append(cPill);
    }
    bar.append(leftStatus);

    const actions = document.createElement('div');
    actions.className = 'surf-card-actions';
    const isBusy = Boolean(pendingOp);
    const hasComment = Boolean(item.comment?.text || thread.some((t) => t.kind === 'comment'));
    const hasSummary = Boolean(item.ai_summary?.takeaway || thread.some((t) => t.kind === 'summary'));

    if (!hasComment) {
      const cBtn = document.createElement('button');
      cBtn.type = 'button';
      cBtn.className = 'surf-mini-btn is-primary';
      cBtn.textContent = `@${currentPersonaName} 评价一下`;
      cBtn.disabled = isBusy;
      cBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void requestComment(item, cBtn, { force: false });
      });
      actions.append(cBtn);
    }

    const sumBtn = document.createElement('button');
    sumBtn.type = 'button';
    sumBtn.className = 'surf-mini-btn';
    sumBtn.textContent = hasSummary ? '查看详情' : `@${currentPersonaName} 总结一下`;
    sumBtn.disabled = !hasSummary && isBusy;
    sumBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (hasSummary) {
        void openDetail(item.id, item);
      } else {
        void requestSummary(item, sumBtn, { force: false });
      }
    });
    actions.append(sumBtn);

    const chatBtn = document.createElement('button');
    chatBtn.type = 'button';
    chatBtn.className = 'surf-mini-btn';
    chatBtn.textContent = '分享到聊天 ↗';
    chatBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      startChatWithItem(item);
    });
    actions.append(chatBtn);

    bar.append(actions);
    foot.append(bar);
    card.append(foot);
  }

  function renderMatchPills(item) {
    const wrap = document.createElement('div');
    wrap.className = 'surf-card-tags';
    if (item.match_label) {
      const pill = document.createElement('span');
      pill.className = 'surf-match-pill';
      pill.textContent = item.match_label;
      wrap.append(pill);
    }
    return wrap;
  }

  function renderHeroCard(item) {
    const card = document.createElement('article');
    card.className = 'surf-card surf-card-hero';
    card.dataset.surfItemId = item.id || '';

    const banner = document.createElement('div');
    banner.className = 'surf-card-hero-banner';
    banner.dataset.tone = item.source_tone || 'teal';
    banner.addEventListener('click', () => void openDetail(item.id, item));

    const mono = document.createElement('div');
    mono.className = 'surf-cover-monogram';
    mono.textContent = item.source_badge || '热';

    const overlay = document.createElement('div');
    overlay.className = 'surf-card-hero-overlay';
    const srcLine = document.createElement('div');
    srcLine.className = 'surf-card-hero-source';
    const badge = document.createElement('span');
    badge.className = 'surf-source-badge';
    badge.textContent = item.source_badge || '热';
    const srcText = document.createElement('span');
    srcText.textContent = `${item.source_name || '热点'} · ${formatRelativeTime(item.published_ts)}`;
    srcLine.append(badge, srcText);

    const h3 = document.createElement('h3');
    h3.className = 'surf-card-hero-title';
    h3.textContent = item.title || '';
    overlay.append(srcLine, h3);
    banner.append(mono, overlay);
    card.append(banner);

    const body = document.createElement('div');
    body.className = 'surf-card-hero-body';
    if (item.summary) {
      const p = document.createElement('p');
      p.className = 'surf-card-summary';
      p.textContent = item.summary;
      body.append(p);
    }
    body.append(renderMatchPills(item));
    card.append(body);

    renderCardFooter(card, item);
    return card;
  }

  function renderRowCard(item, rankIdx) {
    const card = document.createElement('article');
    card.className = 'surf-card';
    card.dataset.surfItemId = item.id || '';

    const row = document.createElement('div');
    row.className = 'surf-card-row';
    row.addEventListener('click', () => void openDetail(item.id, item));

    const idxEl = document.createElement('div');
    idxEl.className = 'surf-card-index';
    idxEl.textContent = String(rankIdx).padStart(2, '0');

    const main = document.createElement('div');
    main.className = 'surf-card-main';
    const meta = document.createElement('div');
    meta.className = 'surf-card-meta-row';
    const badge = document.createElement('span');
    badge.className = 'surf-source-badge';
    badge.textContent = item.source_badge || '热';
    const metaText = document.createElement('span');
    metaText.textContent = `${item.source_name || '热点'} · ${formatRelativeTime(item.published_ts)}`;
    meta.append(badge, metaText);

    const title = document.createElement('h3');
    title.className = 'surf-card-title';
    title.textContent = item.title || '';
    main.append(meta, title);

    if (item.summary) {
      const p = document.createElement('p');
      p.className = 'surf-card-summary';
      p.textContent = item.summary;
      main.append(p);
    }
    main.append(renderMatchPills(item));

    const thumb = document.createElement('div');
    thumb.className = 'surf-card-thumb';
    thumb.dataset.tone = item.source_tone || 'teal';
    thumb.textContent = item.source_badge || '热';

    row.append(idxEl, main, thumb);
    card.append(row);
    renderCardFooter(card, item);
    return card;
  }

  function renderTopicPills() {
    const host = byId('surf-topic-pills');
    if (!host) return;
    host.textContent = '';
    const catalog = Array.isArray(lastFeed?.topics_catalog) ? lastFeed.topics_catalog : [];
    const selected = new Set(lastFeed?.settings?.topics || []);
    const visibleTopics = catalog.filter((t) => selected.has(t.id));
    if (!visibleTopics.length) return;

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `surf-pill${topicFilter === '' ? ' active' : ''}`;
    allBtn.textContent = '全部分类';
    allBtn.addEventListener('click', () => {
      topicFilter = '';
      void loadFeed();
    });
    host.append(allBtn);

    for (const t of visibleTopics) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `surf-pill${topicFilter === t.id ? ' active' : ''}`;
      btn.textContent = t.label;
      btn.addEventListener('click', () => {
        topicFilter = topicFilter === t.id ? '' : t.id;
        void loadFeed();
      });
      host.append(btn);
    }
  }

  function renderFeed() {
    const listEl = byId('surf-feed-list');
    const mastTitle = byId('surf-masthead-title');
    const mastMeta = byId('surf-masthead-meta');
    const statusLine = byId('surf-status-line');
    if (!listEl) return;

    const issueNo = lastFeed?.issue_number || 1;
    if (mastTitle) mastTitle.textContent = '《今日冲浪播报》';
    if (mastMeta) {
      const refreshDesc = lastFeed?.last_refresh_ts ? ` · 更新于 ${formatRelativeTime(lastFeed.last_refresh_ts)}` : '';
      mastMeta.textContent = `第 ${issueNo} 期 · ${currentPersonaName}整理转播${refreshDesc}`;
    }

    renderTopicPills();
    listEl.textContent = '';
    const items = Array.isArray(lastFeed?.items) ? lastFeed.items : [];
    if (!items.length) {
      if (statusLine) {
        statusLine.textContent = lastFeed?.total_count
          ? '当前筛选条件下没有匹配的热点，可以切换日期或清空关键词。'
          : '还没有缓存的热点，点击右上角「刷新热点」马上拉取（零大模型消耗）。';
      }
      return;
    }

    const statusValues = Object.values(lastFeed?.source_status || {}).filter(Boolean);
    const totalSources = statusValues.length;
    const okSources = statusValues.filter((s) => s.ok).length;
    if (statusLine) {
      statusLine.textContent = okSources
        ? `当前展示 ${items.length} 条（已连通 ${okSources}/${totalSources} 个数据源），默认仅看列表，需要点评再点击对应卡片。`
        : `当前展示 ${items.length} 条历史缓存热点。`;
    }

    const todayStr = lastFeed?.today || '';
    const yesterdayStr = lastFeed?.yesterday || '';
    let currentGroupDay = null;
    items.forEach((item, idx) => {
      const pday = item.published_day || todayStr;
      if (dayFilter === 'all' && pday && pday !== currentGroupDay) {
        currentGroupDay = pday;
        const div = document.createElement('div');
        div.className = 'surf-day-divider';
        const tag = pday === todayStr ? '今天' : (pday === yesterdayStr ? '昨天' : pday);
        const small = document.createElement('small');
        small.textContent = formatDayTitle(pday);
        div.append(document.createTextNode(tag), small);
        listEl.append(div);
      }
      listEl.append(idx === 0 ? renderHeroCard(item) : renderRowCard(item, idx + 1));
    });
  }

  function renderPrefsPanel() {
    const topicsEl = byId('surf-pref-topics');
    const sourcesEl = byId('surf-pref-sources');
    const kwEl = byId('surf-pref-keywords');
    const memEl = byId('surf-pref-use-memory');
    const autoEl = byId('surf-pref-auto');
    const shareEl = byId('surf-pref-share');
    const intervalEl = byId('surf-pref-interval');
    const quietEl = byId('surf-pref-quiet');
    const customListEl = byId('surf-custom-feeds-list');

    const settings = lastFeed?.settings || {};
    const selectedTopics = new Set(settings.topics || []);
    const selectedSources = new Set(settings.sources || []);
    prefsDraftFeeds = Array.isArray(settings.custom_feeds) ? settings.custom_feeds.map((r) => ({ ...r })) : [];

    if (topicsEl) {
      topicsEl.textContent = '';
      for (const t of lastFeed?.topics_catalog || []) {
        const lbl = document.createElement('label');
        const checked = selectedTopics.has(t.id);
        lbl.className = `surf-check-chip${checked ? ' is-checked' : ''}`;
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = t.id;
        cb.checked = checked;
        cb.addEventListener('change', () => lbl.classList.toggle('is-checked', cb.checked));
        lbl.append(cb, document.createTextNode(t.label));
        topicsEl.append(lbl);
      }
    }

    if (sourcesEl) {
      sourcesEl.textContent = '';
      for (const s of lastFeed?.sources_catalog || []) {
        const lbl = document.createElement('label');
        const checked = selectedSources.has(s.id);
        lbl.className = `surf-check-chip${checked ? ' is-checked' : ''}`;
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = s.id;
        cb.checked = checked;
        cb.addEventListener('change', () => lbl.classList.toggle('is-checked', cb.checked));
        lbl.append(cb, document.createTextNode(s.name));
        sourcesEl.append(lbl);
      }
    }

    if (kwEl) kwEl.value = Array.isArray(settings.custom_keywords) ? settings.custom_keywords.join(', ') : '';
    if (memEl) memEl.checked = settings.use_memory_interests !== false;
    if (autoEl) autoEl.checked = settings.auto_surf_enabled !== false;
    if (shareEl) shareEl.checked = settings.auto_proactive_share !== false;
    if (intervalEl) intervalEl.value = String(settings.auto_surf_interval_min || 120);
    if (quietEl) quietEl.value = String(settings.quiet_hours || '00:00-08:00');
    if (customListEl) renderCustomFeedsList();
  }

  function renderCustomFeedsList() {
    const customListEl = byId('surf-custom-feeds-list');
    if (!customListEl) return;
    customListEl.textContent = '';
    for (const row of prefsDraftFeeds) {
      const li = document.createElement('li');
      li.className = 'surf-custom-feed-row';
      const name = document.createElement('strong');
      name.textContent = row.name || '自定义源';
      const urlSpan = document.createElement('span');
      urlSpan.className = 'surf-custom-feed-url';
      urlSpan.textContent = row.url || '';
      urlSpan.title = row.url || '';
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'surf-mini-btn';
      del.textContent = '移除';
      del.addEventListener('click', () => {
        prefsDraftFeeds = prefsDraftFeeds.filter((r) => r.url !== row.url);
        renderCustomFeedsList();
      });
      li.append(name, urlSpan, del);
      customListEl.append(li);
    }
  }

  async function savePreferences() {
    const saveBtn = byId('surf-pref-save');
    const statusEl = byId('surf-pref-status');
    const topics = [...document.querySelectorAll('#surf-pref-topics input:checked')].map((el) => el.value);
    const sources = [...document.querySelectorAll('#surf-pref-sources input:checked')].map((el) => el.value);
    const custom_keywords = String(byId('surf-pref-keywords')?.value || '').trim();
    const use_memory_interests = Boolean(byId('surf-pref-use-memory')?.checked);
    const auto_surf_enabled = Boolean(byId('surf-pref-auto')?.checked);
    const auto_proactive_share = Boolean(byId('surf-pref-share')?.checked);
    const auto_surf_interval_min = Number(byId('surf-pref-interval')?.value || 120);
    const quiet_hours = String(byId('surf-pref-quiet')?.value || '00:00-08:00').trim();

    if (saveBtn) saveBtn.disabled = true;
    if (statusEl) statusEl.textContent = '正在保存并重新计算排序…';
    try {
      const res = await window.whaleApp.surfSaveSettings?.({
        personaId: currentPersonaId,
        topics,
        sources,
        custom_keywords,
        custom_feeds: prefsDraftFeeds,
        use_memory_interests,
        auto_surf_enabled,
        auto_proactive_share,
        auto_surf_interval_min,
        quiet_hours,
      });
      if (res?.ok) {
        if (statusEl) statusEl.textContent = '已保存并应用排序。';
        await loadFeed();
      } else if (statusEl) {
        statusEl.textContent = res?.error || '保存失败。';
      }
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  function renderDetailDrawer(item, { loadingDetail = false, detailError = '' } = {}) {
    const badgeEl = byId('surf-drawer-badge');
    const sourceEl = byId('surf-drawer-source');
    const timeEl = byId('surf-drawer-time');
    const coverEl = byId('surf-drawer-cover');
    const monoEl = byId('surf-drawer-monogram');
    const tagsEl = byId('surf-drawer-tags');
    const titleEl = byId('surf-drawer-title');
    const detailEl = byId('surf-drawer-detail');
    const netizenBox = byId('surf-drawer-netizen-box');
    const threadBox = byId('surf-drawer-thread-box');
    const openTop = byId('surf-drawer-open-top');
    const openBtn = byId('surf-drawer-open-btn');
    const chatBtn = byId('surf-drawer-chat-btn');

    if (!item) return;
    if (badgeEl) badgeEl.textContent = item.source_badge || '热';
    if (sourceEl) sourceEl.textContent = item.source_name || '热点详情';
    if (timeEl) timeEl.textContent = formatRelativeTime(item.published_ts);
    if (coverEl) coverEl.dataset.tone = item.source_tone || 'teal';
    if (monoEl) monoEl.textContent = item.source_badge || '热';
    if (titleEl) titleEl.textContent = item.title || '';

    if (tagsEl) {
      tagsEl.textContent = '';
      if (item.match_label) {
        const p = document.createElement('span');
        p.className = 'surf-match-pill';
        p.textContent = item.match_label;
        tagsEl.append(p);
      }
    }

    if (detailEl) {
      detailEl.textContent = '';
      const fullText = String(item.detail_text || '').trim();
      const sumText = String(item.summary || '').trim();
      const displayBody = fullText
        || (loadingDetail ? `${sumText ? `${sumText}\n\n` : ''}正在提取干净正文…`
          : (detailError ? `${sumText ? `${sumText}\n\n` : ''}（${detailError}）`
            : (sumText || '该条目暂无正文摘要，可点击下方「打开原帖」在浏览器查看完整原文。')));
      for (const para of displayBody.split(/\n{2,}/)) {
        const cleanPara = para.trim();
        if (!cleanPara) continue;
        const p = document.createElement('p');
        p.textContent = cleanPara;
        detailEl.append(p);
      }
    }

    if (netizenBox) {
      netizenBox.textContent = '';
      const comments = Array.isArray(item.netizen_comments) ? item.netizen_comments : [];
      const nHead = document.createElement('div');
      nHead.className = 'surf-drawer-box-head';
      const nLbl = document.createElement('span');
      nLbl.className = 'surf-section-label';
      nLbl.textContent = comments.length ? `网友热评 (${comments.length})` : '网友热评';
      nHead.append(nLbl);
      netizenBox.append(nHead);

      if (loadingDetail && !item.netizen_comments_fetched) {
        const loadingNote = document.createElement('div');
        loadingNote.className = 'surf-netizen-note';
        loadingNote.textContent = '正在抓取原帖评论…';
        netizenBox.append(loadingNote);
      } else if (!comments.length) {
        const emptyNote = document.createElement('div');
        emptyNote.className = 'surf-netizen-note';
        emptyNote.textContent = item.netizen_comments_note || '该来源暂未获取到公开评论，可点击下方「打开原帖」查看完整讨论。';
        netizenBox.append(emptyNote);
      } else {
        const expanded = expandedNetizenIds.has(item.id);
        const animateExpanded = expanded && animatedRevealKeys.has(`netizen:${item.id}`);
        const visible = expanded ? comments : comments.slice(0, 3);
        const listEl = document.createElement('div');
        listEl.className = 'surf-netizen-list';
        visible.forEach((c, idx) => {
          const row = document.createElement('div');
          row.className = animateExpanded && idx >= 3 ? 'surf-netizen-item is-netizen-enter' : 'surf-netizen-item';
          if (animateExpanded && idx >= 3) {
            row.style.setProperty('--row-idx', String(Math.min(idx - 3, 6)));
          }
          const meta = document.createElement('div');
          meta.className = 'surf-netizen-meta';
          const author = document.createElement('span');
          author.className = 'surf-netizen-author';
          author.textContent = c.author || '网友';
          meta.append(author);
          if (Number(c.likes || 0) > 0) {
            const likes = document.createElement('span');
            likes.className = 'surf-netizen-likes';
            likes.textContent = `赞 ${c.likes}`;
            meta.append(likes);
          }
          const body = document.createElement('div');
          body.className = 'surf-netizen-text';
          body.textContent = c.text || '';
          row.append(meta, body);
          listEl.append(row);
        });
        netizenBox.append(listEl);

        if (comments.length > 3) {
          const toggleBtn = document.createElement('button');
          toggleBtn.type = 'button';
          toggleBtn.className = 'surf-mini-btn';
          toggleBtn.textContent = expanded ? '收起部分评论' : `显示更多评论（还有 ${comments.length - 3} 条）`;
          toggleBtn.addEventListener('click', () => {
            if (expandedNetizenIds.has(item.id)) {
              expandedNetizenIds.delete(item.id);
            } else {
              expandedNetizenIds.add(item.id);
              markAnimatedReveal(`netizen:${item.id}`, 500);
            }
            renderDetailDrawer(item);
          });
          netizenBox.append(toggleBtn);
        }
      }
    }

    if (threadBox) {
      threadBox.textContent = '';
      const pendingOp = pendingThreadOps.get(item.id);
      const isBusy = Boolean(pendingOp);
      const tHead = document.createElement('div');
      tHead.className = 'surf-drawer-box-head';
      const tLbl = document.createElement('span');
      tLbl.className = 'surf-section-label';
      tLbl.textContent = '互动评论区';

      const quickRow = document.createElement('div');
      quickRow.className = 'surf-drawer-quick-row';

      const cBtn = document.createElement('button');
      cBtn.type = 'button';
      cBtn.className = item.comment?.text ? 'surf-mini-btn' : 'surf-mini-btn is-primary';
      cBtn.textContent = `@${currentPersonaName} ${item.comment?.text ? '换一句点评' : '评价一下'}`;
      cBtn.disabled = isBusy;
      cBtn.addEventListener('click', () => void requestComment(item, cBtn, { force: Boolean(item.comment?.text) }));

      const sBtn = document.createElement('button');
      sBtn.type = 'button';
      sBtn.className = 'surf-mini-btn';
      sBtn.textContent = `@${currentPersonaName} ${item.ai_summary?.takeaway ? '重新总结' : '总结一下'}`;
      sBtn.disabled = isBusy;
      sBtn.addEventListener('click', () => void requestSummary(item, sBtn, { force: Boolean(item.ai_summary?.takeaway) }));

      quickRow.append(cBtn, sBtn);
      tHead.append(tLbl, quickRow);
      threadBox.append(tHead);

      const thread = getDisplayThread(item);
      if (thread.length || pendingOp) {
        const listEl = document.createElement('div');
        listEl.className = 'surf-thread-list';
        for (const entry of thread) {
          listEl.append(buildThreadPairEl(entry));
        }
        if (pendingOp) {
          listEl.append(buildPendingThreadPairEl(pendingOp.userText, pendingOp.pendingText, item.id));
        }
        threadBox.append(listEl);
      } else {
        const emptyTip = document.createElement('div');
        emptyTip.className = 'surf-netizen-note';
        emptyTip.textContent = `点上方快捷按钮，或在下方直接 @${currentPersonaName} 围绕这条热点聊两句。`;
        threadBox.append(emptyTip);
      }

      const form = document.createElement('form');
      form.className = 'surf-thread-form';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'surf-thread-input';
      input.placeholder = `@${currentPersonaName} 围绕这条热点聊两句…`;
      input.disabled = isBusy;
      const sendBtn = document.createElement('button');
      sendBtn.type = 'submit';
      sendBtn.className = 'surf-mini-btn is-primary';
      sendBtn.textContent = '发送';
      sendBtn.disabled = isBusy;
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        void requestReply(item, input.value, input, sendBtn);
      });
      form.append(input, sendBtn);
      threadBox.append(form);
    }

    const canOpen = Boolean(item.url);
    if (openTop) openTop.disabled = !canOpen;
    if (openBtn) openBtn.disabled = !canOpen;
    if (chatBtn) chatBtn.disabled = !item.title;
  }

  async function openDetail(itemId, fallbackCard = null) {
    const fromFeed = lastFeed?.items?.find((it) => it.id === itemId);
    const seed = fromFeed || (fallbackCard ? {
      id: itemId || fallbackCard.item_id,
      title: fallbackCard.title || '',
      url: fallbackCard.url || '',
      summary: fallbackCard.summary || '',
      source_name: fallbackCard.source_name || '',
      source_badge: fallbackCard.source_badge || '热',
      source_tone: fallbackCard.source_tone || 'teal',
      match_label: fallbackCard.match_label || '',
      comment: fallbackCard.comment ? { text: fallbackCard.comment, persona_name: currentPersonaName } : null,
      published_ts: Date.now() / 1000,
    } : null);

    if (seed) {
      activeDetailItem = seed;
      renderDetailDrawer(seed, { loadingDetail: !seed.detail_text || !seed.netizen_comments_fetched });
    }
    setDrawerOpen(true);

    const targetId = itemId || seed?.id;
    if (!targetId || !window.whaleApp.surfItem) return;
    const res = await window.whaleApp.surfItem({
      itemId: targetId,
      personaId: currentPersonaId,
      fetchDetail: true,
    });
    if (res?.ok && res.item) {
      if (seed && !res.item.comment && seed.comment) {
        res.item.comment = seed.comment;
      }
      activeDetailItem = res.item;
      if (lastFeed && Array.isArray(lastFeed.items)) {
        const idx = lastFeed.items.findIndex((it) => it.id === res.item.id);
        if (idx >= 0) lastFeed.items[idx] = { ...lastFeed.items[idx], ...res.item };
      }
      renderDetailDrawer(res.item, { loadingDetail: false, detailError: res.detail_error || '' });
    } else if (seed) {
      renderDetailDrawer(seed, { loadingDetail: false, detailError: res?.error || '' });
    }
  }

  async function loadFeed() {
    if (!window.whaleApp.surfFeed) return null;
    const res = await window.whaleApp.surfFeed({
      personaId: currentPersonaId,
      day: dayFilter,
      topic: topicFilter,
      query: searchQuery,
    });
    if (res?.ok) {
      lastFeed = res;
      loadedOnce = true;
      renderFeed();
      if (byId('surf-prefs-panel') && !byId('surf-prefs-panel').hidden) {
        renderPrefsPanel();
      }
    }
    return res;
  }

  async function refresh() {
    const btn = byId('surf-refresh-btn');
    const statusEl = byId('surf-status-line');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '抓取中…';
    }
    if (statusEl) statusEl.textContent = '正在抓取开启的热点源与订阅…';
    try {
      const res = await window.whaleApp.surfRefresh?.(currentPersonaId);
      await loadFeed();
      if (res?.ok && statusEl) {
        const statuses = Object.values(res.source_status || {}).filter(Boolean);
        const okCnt = statuses.filter((s) => s.ok).length;
        const failed = statuses.filter((s) => s.ok === false);
        if (failed.length > 0 && okCnt > 0) {
          statusEl.textContent = `已更新完成（连通 ${okCnt}/${statuses.length} 个源，跳过 ${failed.length} 个慢/异常源如 ${failed[0].name}）：新增 ${res.new_count || 0} 条，共保留 ${res.total_count || 0} 条（零 Token）。`;
        } else if (failed.length > 0 && okCnt === 0) {
          statusEl.textContent = `本次 ${failed.length} 个源均未连通（如 ${failed[0].name}：${failed[0].error || '网络异常'}），已保留现有 ${res.total_count || 0} 条缓存。`;
        } else {
          statusEl.textContent = `已更新完成（连通 ${okCnt} 个源）：新增 ${res.new_count || 0} 条，共保留 ${res.total_count || 0} 条（本次未消耗大模型 Token）。`;
        }
      } else if (res && !res.ok && statusEl) {
        statusEl.textContent = res.error || '刷新失败。';
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '刷新热点';
      }
    }
  }

  async function triggerWander() {
    const btn = byId('surf-wander-btn');
    const statusEl = byId('surf-status-line');
    if (!window.whaleApp.surfTick) return;
    if (btn) {
      btn.disabled = true;
      btn.textContent = '冲浪中…';
    }
    try {
      const res = await window.whaleApp.surfTick({ personaId: currentPersonaId, force: true });
      await loadFeed();
      if (res?.ok && res.action === 'shared' && statusEl) {
        statusEl.textContent = `${currentPersonaName}逛了一圈并挑选《${res.item?.title || '热点'}》发到聊天里啦。`;
      } else if (res?.ok && statusEl) {
        statusEl.textContent = res.reason === 'no_fresh_item' ? '近期热点都已经看过啦，先「刷新热点」再让她逛吧。' : '她逛了一圈并写进今天的日常记录里了。';
      } else if (res && !res.ok && statusEl) {
        statusEl.textContent = res.error || '这次冲浪没成功。';
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '让她逛逛';
      }
    }
  }

  function bindUi() {
    restoreDrawerWidth();

    byId('surf-refresh-btn')?.addEventListener('click', () => void refresh());
    byId('surf-wander-btn')?.addEventListener('click', () => void triggerWander());

    const prefsBtn = byId('surf-prefs-toggle');
    const prefsPanel = byId('surf-prefs-panel');
    prefsBtn?.addEventListener('click', () => {
      if (!prefsPanel) return;
      const open = prefsPanel.hidden;
      prefsPanel.hidden = !open;
      prefsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) renderPrefsPanel();
    });

    byId('surf-custom-feed-add')?.addEventListener('click', () => {
      const nameEl = byId('surf-custom-feed-name');
      const urlEl = byId('surf-custom-feed-url');
      const url = String(urlEl?.value || '').trim();
      const name = String(nameEl?.value || '').trim();
      if (!/^https?:\/\/\S+$/i.test(url)) {
        const st = byId('surf-pref-status');
        if (st) st.textContent = '请输入合法的 http(s) 订阅链接。';
        return;
      }
      if (!prefsDraftFeeds.some((r) => r.url === url)) {
        prefsDraftFeeds.push({ id: `cf_${Date.now()}`, name: name || url.replace(/^https?:\/\//i, '').split('/')[0], url });
        renderCustomFeedsList();
      }
      if (nameEl) nameEl.value = '';
      if (urlEl) urlEl.value = '';
    });

    byId('surf-pref-save')?.addEventListener('click', () => void savePreferences());

    for (const dayBtn of document.querySelectorAll('#surf-day-pills [data-surf-day]')) {
      dayBtn.addEventListener('click', () => {
        dayFilter = dayBtn.dataset.surfDay || 'all';
        for (const b of document.querySelectorAll('#surf-day-pills [data-surf-day]')) {
          b.classList.toggle('active', b.dataset.surfDay === dayFilter);
        }
        void loadFeed();
      });
    }

    let searchTimer = null;
    byId('surf-search-input')?.addEventListener('input', (evt) => {
      searchQuery = String(evt.target.value || '').trim();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => void loadFeed(), 220);
    });

    byId('surf-drawer-close')?.addEventListener('click', () => setDrawerOpen(false));
    const openOriginal = () => {
      if (activeDetailItem?.url) void window.whaleApp.openExternal?.(activeDetailItem.url);
    };
    byId('surf-drawer-open-top')?.addEventListener('click', openOriginal);
    byId('surf-drawer-open-btn')?.addEventListener('click', openOriginal);
    byId('surf-drawer-chat-btn')?.addEventListener('click', () => startChatWithItem(activeDetailItem));

    const resizeHandle = byId('surf-resize-handle');
    if (resizeHandle) {
      let dragging = false;
      let latestWidth = 0;
      const onPointerMove = (evt) => {
        if (!dragging) return;
        latestWidth = applyDrawerWidth((window.innerWidth || 1280) - evt.clientX);
      };
      const finishDrag = () => {
        if (!dragging) return;
        dragging = false;
        document.body.classList.remove('surf-drawer-resizing');
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', finishDrag);
        window.removeEventListener('pointercancel', finishDrag);
        if (latestWidth > 0) applyDrawerWidth(latestWidth, { persist: true });
      };
      resizeHandle.addEventListener('pointerdown', (evt) => {
        if (evt.button !== 0 && evt.pointerType === 'mouse') return;
        evt.preventDefault();
        dragging = true;
        latestWidth = clampDrawerWidth(byId('surf-drawer')?.getBoundingClientRect().width || 400);
        document.body.classList.add('surf-drawer-resizing');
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
    }
  }

  async function onEnterPage({ personaId = '', personaName = '' } = {}) {
    if (personaId !== undefined) currentPersonaId = String(personaId || '');
    if (personaName) currentPersonaName = personaName;
    const feedRes = await loadFeed();
    if (loadedOnce && feedRes && Number(feedRes.total_count || 0) === 0 && !Number(feedRes.last_refresh_ts || 0)) {
      await refresh();
    }
  }

  function onPersonaChanged(personaId, personaName) {
    currentPersonaId = String(personaId || '');
    if (personaName) currentPersonaName = personaName;
    if (lastFeed) void loadFeed();
  }

  window.whaleSurf = Object.freeze({
    onEnterPage,
    onPersonaChanged,
    openDetail,
    closeDrawer: () => setDrawerOpen(false),
    isDrawerOpen,
    refresh,
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindUi, { once: true });
  } else {
    bindUi();
  }
})();
