'use strict';

(function (global) {
  function createLibraryPanel(deps) {
    const byId = deps.byId;
    let activeLibraryTab = 'memory';
    const LIBRARY_LAST_READ_KEY = 'nooki_library_last_read_v1';
    let libraryDataCache = { personaId: '', fetchedAt: 0, memoryView: null, overview: null, agentData: null };
    let libraryOpenBookId = '';
    let libraryOpenPage = 0;
    let librarySearchQuery = '';
    let libraryCatalog = null;
    let libraryBusy = false;

  function normalizeLibraryShelf(raw) {
    const k = String(raw || '').trim();
    if (k === 'diary' || k === 'memory' || k === 'chronicle') return k;
    if (k === 'workshop') return 'memory';
    return 'memory';
  }

  function readLastLibraryBookmark() {
    try {
      const raw = window.localStorage?.getItem(LIBRARY_LAST_READ_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      if (parsed.personaId && deps.getPersonaId() && parsed.personaId !== deps.getPersonaId()) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function saveLastLibraryBookmark(shelf, book, page) {
    try {
      window.localStorage?.setItem(LIBRARY_LAST_READ_KEY, JSON.stringify({
        personaId: deps.getPersonaId() || '',
        shelf: normalizeLibraryShelf(shelf),
        bookId: String(book?.id || ''),
        bookTitle: String(book?.title || ''),
        page: Math.max(0, Number(page) || 0),
        savedAt: Date.now(),
      }));
    } catch {
      /* ignore */
    }
  }

  function formatShortDate(value) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      const d = new Date(value * 1000);
      if (Number.isFinite(d.getTime())) {
        const pad = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      }
    }
    const str = String(value || '').trim();
    if (!str) return '';
    return str.replace('T', ' ').slice(0, 16);
  }

  function isMemoryRowPinned(row) {
    return row?.desktop_pinned === true
      || (row?.desktop_pinned === undefined && row?.important === true && ['manual', 'confirmed'].includes(row?.source));
  }

  function monthSpineTitle(ym) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    if (!m) return '每日日记';
    const cnMonths = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
    const idx = Number(m[2]) - 1;
    const cn = cnMonths[idx] || `${Number(m[2])}`;
    return `${cn}月日记`;
  }

  function monthFullTitle(ym) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    if (!m) return `${deps.getPersonaName()}的每日日记`;
    return `${m[1]}年${Number(m[2])}月日记`;
  }

  async function ensureLibraryData(force = false) {
    const now = Date.now();
    const fresh = !force
      && libraryDataCache.personaId === (deps.getPersonaId() || '')
      && now - libraryDataCache.fetchedAt < 15000
      && (libraryDataCache.memoryView || libraryDataCache.overview);
    if (fresh) {
      libraryCatalog = buildLibraryCatalog();
      return libraryCatalog;
    }
    const pid = deps.getPersonaId() || '';
    const [memRes, ovRes, agRes] = await Promise.all([
      window.whaleApp.memoryView?.(pid).catch(() => null),
      window.whaleApp.getCompanionMemoryOverview?.(pid).catch(() => null),
      window.whaleApp.agentState?.().catch(() => null),
    ]);
    libraryDataCache = {
      personaId: pid,
      fetchedAt: Date.now(),
      memoryView: memRes?.ok ? memRes : libraryDataCache.personaId === pid ? libraryDataCache.memoryView : null,
      overview: ovRes?.ok ? ovRes : libraryDataCache.personaId === pid ? libraryDataCache.overview : null,
      agentData: agRes || libraryDataCache.agentData,
    };
    libraryCatalog = buildLibraryCatalog();
    return libraryCatalog;
  }

  function buildLibraryCatalog() {
    const memView = libraryDataCache.memoryView || {};
    const overview = libraryDataCache.overview || {};
    const agentData = libraryDataCache.agentData || {};
    const activeFacts = (Array.isArray(memView.facts) ? memView.facts : []).filter((r) => r && r.active !== false);
    const pendingCandidates = (Array.isArray(memView.candidates) ? memView.candidates : []).filter((r) => r && r.status === 'pending');
    const pinnedFacts = activeFacts.filter(isMemoryRowPinned);

    const makeMemoryEntry = (row) => {
      const pinned = isMemoryRowPinned(row);
      const srcTag = row.linked_channel === 'qq' ? 'QQ 互通' : (row.persona ? '桌面私聊' : '共享记忆');
      return {
        id: String(row.id || ''),
        title: `${srcTag} · ${row.memory_type || 'fact'}`,
        meta: formatShortDate(row.updated || row.created) || '长期记忆',
        body: String(row.text || ''),
        sub: row.desktop_provenance?.quote ? `原话摘录：「${String(row.desktop_provenance.quote).slice(0, 88)}」` : '',
        pinned,
        memoryRow: row,
      };
    };

    const prefFacts = activeFacts.filter((r) => ['preference', 'task'].includes(r.memory_type));
    const boundaryFacts = activeFacts.filter((r) => r.memory_type === 'boundary');
    const eventFacts = activeFacts.filter((r) => ['event', 'relationship'].includes(r.memory_type));
    const otherFacts = activeFacts.filter((r) => !['preference', 'task', 'boundary', 'event', 'relationship', 'diary'].includes(r.memory_type));
    const legacyDiaryFacts = activeFacts.filter((r) => r.memory_type === 'diary');

    // ── Shelf 1: 书架 1 · 记忆典藏架 (左一 · 浑天仪档案柜) ──
    const shelfMemoryBooks = [
      {
        id: 'mem:pinned',
        shelf: 'memory',
        tier: 0,
        spineTitle: '金书签卷',
        title: '金色书签卷 · 置顶核心记忆',
        tone: 'gold',
        ribbon: true,
        perPage: 3,
        countLabel: `${pinnedFacts.length}`,
        guidance: `夹了金色书签的 ${pinnedFacts.length} 条核心记忆，每次聊天都会优先放进她的脑海里。`,
        marginalia: '点右上角「夹上金书签 / 取消金书签」可随时调整置顶，不必切去主面板。',
        entries: pinnedFacts.map(makeMemoryEntry),
        emptyText: '还没有夹上金色书签的核心记忆。翻开旁边任意记忆卷，点击「夹上金书签」即可收进这卷。',
      },
      {
        id: 'mem:pref',
        shelf: 'memory',
        tier: 0,
        spineTitle: '偏好日常',
        title: '偏好与日常手账',
        tone: 'emerald',
        perPage: 3,
        countLabel: `${prefFacts.length}`,
        guidance: `记录着你的口味、作息、日常习惯与待办事项（共 ${prefFacts.length} 条）。`,
        marginalia: '她最常翻这一卷——比如你爱喝什么、习惯几点睡、最近在忙什么。',
        entries: prefFacts.map(makeMemoryEntry),
        emptyText: '平时聊起喜欢的饮品、作息或手头事项时，会自动整理进这本偏好与日常手账。',
      },
      {
        id: 'mem:boundary',
        shelf: 'memory',
        tier: 0,
        spineTitle: '约定边界',
        title: '约定与边界备忘录',
        tone: 'burgundy',
        perPage: 3,
        countLabel: `${boundaryFacts.length}`,
        guidance: `你们说好的相处默契与雷区边界（共 ${boundaryFacts.length} 条）。`,
        marginalia: 'Claude 会把这卷放在最顺手的位置，提醒大家时刻尊重你的节奏。',
        entries: boundaryFacts.map(makeMemoryEntry),
        emptyText: '暂无特别记下的相处边界，你可以在聊天或长期记忆页随时补充。',
      },
      {
        id: 'mem:event',
        shelf: 'memory',
        tier: 0,
        spineTitle: '共同经历',
        title: '共同经历与关系录',
        tone: 'navy',
        perPage: 3,
        countLabel: `${eventFacts.length}`,
        guidance: `一起经历过的大小事与关系节点（共 ${eventFacts.length} 条）。`,
        marginalia: '每一次一起熬夜、逛小镇、完成任务，都会慢慢沉淀在这卷里。',
        entries: eventFacts.map(makeMemoryEntry),
        emptyText: '还没有归档的共同经历条目，多和她聊聊近况或一起在小镇逛逛吧。',
      },
      {
        id: 'mem:fact',
        shelf: 'memory',
        tier: 1,
        spineTitle: '对话摘录',
        title: '对话事实摘录',
        tone: 'walnut',
        perPage: 3,
        countLabel: `${otherFacts.length}`,
        guidance: `零散记下的背景事实与对话细节（共 ${otherFacts.length} 条）。`,
        marginalia: '想让某条零散事实永远被记住，可以顺手给它夹上一枚金书签。',
        entries: otherFacts.map(makeMemoryEntry),
        emptyText: '目前没有其他归类事实。',
      },
      {
        id: 'mem:candidates',
        shelf: 'memory',
        tier: 1,
        spineTitle: '待审核笺',
        title: '待审核记忆候选笺',
        tone: 'plum',
        perPage: 3,
        countLabel: `${pendingCandidates.length}`,
        guidance: `系统暂存了 ${pendingCandidates.length} 条待你核对的候选记忆，批准后才会生效。`,
        marginalia: '如需批量批准或拒绝候选条目，可点右下角「长期记忆总表」处理。',
        entries: pendingCandidates.map((c) => ({
          id: String(c.id || ''),
          title: `候选 · ${c.category || 'fact'}`,
          meta: `置信度 ${c.confidence ?? '-'}`,
          body: String(c.text || ''),
          sub: c.provenance?.quote ? `原话：「${String(c.provenance.quote).slice(0, 88)}」` : '',
        })),
        emptyText: '书案干干净净，目前没有等待审核的候选记忆。',
      },
    ];

    // ── Shelf 2: 书架 2 · 日记与心事架 (中左 · 窗边蓝星光瓶) ──
    const reflection = overview.reflection || null;
    const reflectionEntries = [];
    if (reflection?.summary) {
      reflectionEntries.push({
        id: 'refl:summary',
        title: `${deps.getPersonaName()}眼中的你`,
        meta: formatShortDate(reflection.updated_at) || '最新印象',
        body: String(reflection.summary || ''),
        traits: Array.isArray(reflection.traits) ? reflection.traits : [],
      });
    }
    if (Array.isArray(reflection?.milestones) && reflection.milestones.length) {
      reflectionEntries.push({
        id: 'refl:milestones',
        title: '已解锁的关系里程碑',
        meta: `共 ${reflection.milestones.length} 枚`,
        body: reflection.milestones.map((m) => `· ${m.title || '暖心一刻'}${m.note ? `：${m.note}` : ''}`).join('\n'),
      });
    }
    if (Array.isArray(reflection?.shared_moments) && reflection.shared_moments.length) {
      reflectionEntries.push({
        id: 'refl:moments',
        title: '她记得的近期片段',
        meta: `${reflection.shared_moments.length} 段`,
        body: reflection.shared_moments.map((m) => `· ${m}`).join('\n'),
      });
    }

    const diaries = Array.isArray(overview.diaries) ? overview.diaries : [];
    const monthBuckets = new Map();
    for (const d of diaries) {
      const rawDate = String(d?.date || '').trim();
      const ymMatch = /^(\d{4}-\d{2})/.exec(rawDate);
      const ym = ymMatch ? ymMatch[1] : 'recent';
      if (!monthBuckets.has(ym)) monthBuckets.set(ym, []);
      monthBuckets.get(ym).push(d);
    }
    const sortedMonths = [...monthBuckets.keys()].sort((a, b) => b.localeCompare(a));
    const diaryTones = ['burgundy', 'rose', 'sienna', 'walnut'];
    const monthlyDiaryBooks = sortedMonths.map((ym, idx) => {
      const rows = monthBuckets.get(ym) || [];
      return {
        id: `diary:month:${ym}`,
        shelf: 'diary',
        tier: 0,
        spineTitle: monthSpineTitle(ym),
        title: monthFullTitle(ym),
        tone: diaryTones[idx % diaryTones.length],
        ribbon: idx === 0,
        perPage: 2,
        countLabel: `${rows.length}篇`,
        guidance: `${monthFullTitle(ym)}共收录 ${rows.length} 篇，每到一个新月份，书架都会自动为你装订新的一册。`,
        marginalia: '窗边的阳光最适合读日记。想留住今天的记忆，点右下角「帮她写今日日记」就行。',
        entries: rows.map((d, i) => ({
          id: `d:${ym}:${i}`,
          title: d.date || '今日日记',
          postmark: d.mood ? `心情 · ${d.mood}` : '栖隅晴雨签',
          body: String(d.text || ''),
        })),
        emptyText: '这一册日记还空着，点右下角「帮她写今日日记」就能写下第一页。',
      };
    });
    if (!monthlyDiaryBooks.length) {
      monthlyDiaryBooks.push({
        id: 'diary:month:starter',
        shelf: 'diary',
        tier: 0,
        spineTitle: '每日日记',
        title: `${deps.getPersonaName()}的每日日记`,
        tone: 'burgundy',
        ribbon: true,
        perPage: 2,
        countLabel: '0篇',
        guidance: '日记本已经包好了酒红精装封皮，只等写下第一篇今日日记。',
        marginalia: '聊完天或做完一件事后，点右下角「帮她写今日日记」就会按月份自动归册。',
        entries: [],
        emptyText: '这个角色还没有写过日记；点下方「帮她写今日日记」，她会把今天聊过的话轻轻记下来。',
      });
    }

    const bottles = Array.isArray(deps.getWorldState()?.bottles) ? [...deps.getWorldState().bottles].reverse() : [];
    const drafts = Array.isArray(deps.getWorldState()?.unsent_drafts) ? [...deps.getWorldState().unsent_drafts].reverse() : [];

    const shelfDiaryBooks = [
      {
        id: 'diary:reflection',
        shelf: 'diary',
        tier: 0,
        spineTitle: '她眼中的你',
        title: `她眼中的你 · ${deps.getPersonaName()}的印象手记`,
        tone: 'emerald',
        ribbon: true,
        perPage: 2,
        countLabel: '画像',
        guidance: `${deps.getPersonaName()}根据长期记忆和近期相处写下的印象画像。`,
        marginalia: '随着聊得越来越久，她对你的印象标签和共同记忆会悄悄丰满起来。',
        entries: reflectionEntries,
        emptyText: '她还在慢慢熟悉你，多聊几次后这里会自动浮现出「她眼中的你」。',
      },
      ...monthlyDiaryBooks,
      {
        id: 'diary:bottles',
        shelf: 'diary',
        tier: 1,
        spineTitle: '心事漂流瓶',
        title: '星光漂流瓶 · 心事笺集',
        tone: 'navy',
        ribbon: true,
        perPage: 2,
        countLabel: `${bottles.length}只`,
        guidance: `南湖沙滩与窗边收拢来的 ${bottles.length} 只发光蓝玻璃瓶。`,
        marginalia: '点击书架下层发光的小蓝瓶，也可以直接拆开对应那一只漂流瓶。',
        entries: bottles.map((b, i) => ({
          id: `bottle:${i}`,
          title: b.from === 'player' ? '你投进南湖的漂流瓶' : `${deps.actorDisplayName(b.from || 'companion')}留下的漂流瓶`,
          postmark: formatShortDate(b.ts || b.created_at) || '南湖拾遗',
          body: String(b.text || b.message || b.content || ''),
          sub: b.reply ? `回信：「${b.reply}」` : '',
        })),
        emptyText: '窗边蓝玻璃瓶里还空荡荡的，去南湖漂流瓶沙滩投一只漂流瓶吧。',
      },
      {
        id: 'diary:drafts',
        shelf: 'diary',
        tier: 1,
        spineTitle: '未寄出草稿',
        title: '未寄出的信笺草稿',
        tone: 'plum',
        perPage: 2,
        countLabel: `${drafts.length}封`,
        guidance: `她写到一半又不好意思发出去的 ${drafts.length} 封小草稿。`,
        marginalia: '有些话没在聊天框里发出来，但都被 Claude 替她仔细夹进了这本紫封小册。',
        entries: drafts.map((d, i) => ({
          id: `draft:${i}`,
          title: d.title || d.topic || `未寄出的信笺 #${i + 1}`,
          postmark: formatShortDate(d.ts || d.created_at) || '深夜草稿',
          body: String(d.text || d.body || d.summary || ''),
        })),
        emptyText: '暂时没有未寄出的草稿，她最近心里话都直接跟你说了。',
      },
    ];
    if (legacyDiaryFacts.length) {
      shelfDiaryBooks.push({
        id: 'diary:legacy',
        shelf: 'diary',
        tier: 1,
        spineTitle: '往日随笔',
        title: '往日日记摘录',
        tone: 'teal',
        perPage: 3,
        countLabel: `${legacyDiaryFacts.length}篇`,
        guidance: `从旧日记档案整理出来的 ${legacyDiaryFacts.length} 段随笔。`,
        marginalia: '这些老随笔同样支持一键夹上金色书签。',
        entries: legacyDiaryFacts.map(makeMemoryEntry),
        emptyText: '暂无旧日记摘录。',
      });
    }

    // ── Shelf 3: 书架 3 · 编年史与工坊架 (右侧 · 木梯与地球仪) ──
    const activityLogs = Array.isArray(deps.getWorldState()?.activity_log) ? [...deps.getWorldState().activity_log].reverse() : [];
    const dailyMemories = Array.isArray(deps.getWorldState()?.daily_memories) ? [...deps.getWorldState().daily_memories].reverse() : [];
    const chronicleEntries = [
      ...dailyMemories.map((m, i) => ({
        id: `dm:${i}`,
        title: `每日小记 · ${m.date || '栖隅'}`,
        postmark: m.weather || '小镇风物',
        body: String(m.summary || m.text || ''),
      })),
      ...activityLogs.map((log, i) => ({
        id: `log:${i}`,
        title: deps.locLabel(log.location || 'home:sofa'),
        meta: `${log.actor === 'player' ? '你的足迹' : deps.getPersonaName()}${log.ts ? ` · ${formatShortDate(log.ts)}` : ''}`,
        body: String(log.summary || '在栖隅度过了静谧的一刻。'),
      })),
    ];

    const theaterHistory = Array.isArray(deps.getWorldState()?.theater_history) ? [...deps.getWorldState().theater_history].reverse() : [];
    const drinks = Array.isArray(deps.getWorldState()?.teashop_drinks) ? [...deps.getWorldState().teashop_drinks].reverse() : [];
    const theaterEntries = [
      ...theaterHistory.map((item, i) => {
        const cast = Array.isArray(item.participants) ? item.participants.map(deps.actorDisplayName).join(' × ') : '邻居们';
        const validBeats = Array.isArray(item.beats)
          ? item.beats.filter((b) => b && typeof b === 'object' && String(b.text || b.line || '').trim())
          : [];
        const beatsText = validBeats.length
          ? validBeats.map((b) => `${deps.actorDisplayName(b.actor)}：「${String(b.text || b.line || '').trim()}」`).join('\n')
          : (item.log_summary || '一场热热闹闹的小镇街角漫谈。');
        const modeTag = (item.source || item.mode) === 'llm' ? 'AI 导演' : '离线剧场';
        return {
          id: `th:${i}`,
          title: `茶话会 · ${item.trigger_title || item.topic || item.log_summary?.slice(0, 18) || '小镇日常'}`,
          postmark: `${cast} · ${modeTag}`,
          body: beatsText,
          replayTheater: validBeats.length ? { ...item, beats: validBeats } : null,
        };
      }),
      ...drinks.map((dr, i) => ({
        id: `dr:${i}`,
        title: `奶茶店品鉴 · ${dr.drink_name || '手摇特调'}`,
        postmark: `${deps.actorDisplayName(dr.taster || 'qwen')} 试喝`,
        body: String(dr.reaction || '香甜顺口的一杯小镇特调。'),
      })),
    ];

    const rawShelf = Array.isArray(deps.getWorldState()?.shelf_items)
      ? deps.getWorldState().shelf_items
      : (Array.isArray(deps.getWorldState()?.shelf) ? deps.getWorldState().shelf : []);
    const shelfCollectEntries = [...rawShelf].reverse().map((item, i) => ({
      id: `sh:${i}`,
      title: item.title || '小屋藏品',
      postmark: item.source === 'gift' ? '你送的礼物' : '玻璃展柜',
      body: String(item.note || '安安静静摆在她的玻璃展柜里。'),
    }));

    const sessions = Array.isArray(agentData?.sessions) ? agentData.sessions : [];
    const plugins = Array.isArray(agentData?.plugins) ? agentData.plugins : [];
    const customMods = deps.getObjectsCatalog().filter((o) => o && (o.is_custom || o.source === 'plugin'));
    const workshopEntries = [
      {
        id: 'ws:status',
        title: 'DSH Agent 工坊实况',
        postmark: agentData?.running ? '运行中' : '待命中',
        body: `当前模型：${agentData?.model || '默认配置'}\n历史会话：${sessions.length} 条 · 已装插件：${plugins.length} 个 · 已装小镇 Mod：${customMods.length} 个`,
      },
      ...customMods.map((mod, i) => ({
        id: `mod:${i}`,
        title: `小镇 Mod · ${mod.name || mod.object_id || mod.id}`,
        postmark: mod.archetype || '互动摆件',
        body: String(mod.description || `放置位置：${deps.locLabel(mod.location || 'home:sofa')}`),
      })),
      ...sessions.slice(0, 12).map((s, i) => ({
        id: `ses:${i}`,
        title: `工坊会话 · ${s.title || s.id || '记录'}`,
        postmark: s.active ? '当前会话' : '历史归档',
        body: String(s.preview || s.cwd || '在 Agent 工坊里协作推进的项目记录。'),
      })),
    ];

    const BOND_KIND_LABELS = {
      chat: '顺嘴搭话',
      gift: '赠礼留念',
      signature: '专属互动',
      theater: '茶话剧场',
      teashop: '奶茶试喝',
      bond: '邻里来往',
    };
    const neighborList = Array.isArray(deps.getWorldState()?.neighbors) ? deps.getWorldState().neighbors : [];
    const rawBondsMap = (deps.getWorldState()?.neighbor_bonds && typeof deps.getWorldState().neighbor_bonds === 'object')
      ? deps.getWorldState().neighbor_bonds
      : {};
    const bondEntries = [];
    for (const nid of ['claude', 'qwen', 'grok']) {
      const nbRow = neighborList.find((r) => r?.id === nid) || {};
      const bondRow = rawBondsMap[nid] && typeof rawBondsMap[nid] === 'object' ? rawBondsMap[nid] : {};
      const nbName = String(nbRow.name || deps.actorDisplayName(nid));
      const nbScore = Math.max(0, Math.min(100, Number(nbRow.bond_score ?? bondRow.score ?? 15)));
      const nbTier = String(nbRow.bond_tier || '初识邻里');
      const seenTexts = new Set();
      const sourceEntries = Array.isArray(nbRow.memory_entries) && nbRow.memory_entries.length
        ? nbRow.memory_entries
        : (Array.isArray(bondRow.memory_entries) ? bondRow.memory_entries : []);
      for (const e of sourceEntries) {
        const text = String(e?.text || '').trim();
        if (!text || seenTexts.has(text)) continue;
        seenTexts.add(text);
        const tsNum = Number(e?.ts || 0);
        const kLabel = BOND_KIND_LABELS[String(e?.kind || 'bond')] || '邻里来往';
        bondEntries.push({
          id: `bond:${nid}:${String(e?.id || bondEntries.length)}`,
          _ts: tsNum,
          title: `${nbName} · ${nbTier} (${nbScore}/100)`,
          postmark: `${kLabel}${tsNum ? ` · ${formatShortDate(tsNum)}` : ''}`,
          body: text,
          deleteBond: { neighborId: nid, memoryId: String(e?.id || ''), text },
        });
      }
      const legacyMems = Array.isArray(nbRow.memories) && nbRow.memories.length
        ? nbRow.memories
        : (Array.isArray(bondRow.memories) ? bondRow.memories : []);
      for (let i = 0; i < legacyMems.length; i += 1) {
        const text = String(legacyMems[i] || '').trim();
        if (!text || seenTexts.has(text)) continue;
        seenTexts.add(text);
        const tsNum = Number(bondRow.last_ts || 0);
        bondEntries.push({
          id: `bond:${nid}:legacy:${i}`,
          _ts: tsNum,
          title: `${nbName} · ${nbTier} (${nbScore}/100)`,
          postmark: `邻里来往${tsNum ? ` · ${formatShortDate(tsNum)}` : ''}`,
          body: text,
          deleteBond: { neighborId: nid, memoryId: '', text },
        });
      }
    }
    bondEntries.sort((a, b) => Number(b._ts || 0) - Number(a._ts || 0));

    const milestoneEntries = activeFacts
      .filter((r) => r.tier === 'L3_milestone')
      .map((r) => ({
        id: String(r.id || ''),
        title: r.arc_key ? `完结脉络 · ${String(r.arc_key).replace(/^arc:/, '')}` : '高光里程碑',
        postmark: formatShortDate(r.updated || r.created) || '里程碑',
        body: String(r.text || ''),
      }));

    const shelfChronicleBooks = [
      {
        id: 'chron:milestones',
        shelf: 'chronicle',
        tier: 0,
        spineTitle: '高光里程',
        title: '高光编年史 · L3 里程碑卷',
        tone: 'gold',
        ribbon: true,
        perPage: 3,
        countLabel: `${milestoneEntries.length}`,
        guidance: `收录了 ${milestoneEntries.length} 条从完结项目、共同高光沉淀下来的 L3 长期里程碑（日常聊天 0 Token 不占上下文）。`,
        marginalia: '每当一个重要项目、课程或游戏旅程告一段落，它会被安静地压成一句话收进这本金边卷里。',
        entries: milestoneEntries,
        emptyText: '还没有沉淀完成的 L3 里程碑。当你推进完一个阶段性大事或项目收尾时，它会自动收录到这里。',
      },
      {
        id: 'chron:log',
        shelf: 'chronicle',
        tier: 0,
        spineTitle: '栖隅编年',
        title: '栖隅编年史 · 小镇见闻录',
        tone: 'navy',
        ribbon: true,
        perPage: 3,
        countLabel: `${chronicleEntries.length}`,
        guidance: `记录着小镇里发生过的 ${chronicleEntries.length} 条生活足迹与每日风物。`,
        marginalia: '每次散步、看雪、买礼物和闲逛，都会被温柔地记进这本蓝金烫金大典。',
        entries: chronicleEntries,
        emptyText: '小镇编年史刚刚翻开扉页，出门逛逛溪畔慢街就会记下第一笔见闻。',
      },
      {
        id: 'chron:theater',
        shelf: 'chronicle',
        tier: 0,
        spineTitle: '茶话剧集',
        title: '街角茶话会 · 剧集与试喝录',
        tone: 'sienna',
        perPage: 2,
        countLabel: `${theaterEntries.length}`,
        guidance: `收录了 ${theaterHistory.length} 场邻居茶话会台词回放与 ${drinks.length} 篇奶茶试喝手记。`,
        marginalia: '去 Qwen 奶茶店摇杯特调，或者点底栏「茶话会」就能录进新剧集。',
        entries: theaterEntries,
        emptyText: '还没有录制过街角茶话会，约上 Qwen、Claude 和 Grok 聊一局吧。',
      },
      {
        id: 'chron:bonds',
        shelf: 'chronicle',
        tier: 0,
        spineTitle: '邻里羁绊',
        title: '邻里羁绊与来往录（Claude · Qwen · Grok）',
        tone: 'plum',
        ribbon: true,
        perPage: 3,
        countLabel: `${bondEntries.length}`,
        guidance: `收录了你与三位小镇邻里的 ${bondEntries.length} 条互动羁绊记录（与主聊天长期记忆分账保存）。`,
        marginalia: '点击街角任意邻里顺嘴搭句话、送礼或触发彩蛋，都会落笔在这本手账里；不想要的条目也可随时单条划掉。',
        entries: bondEntries,
        emptyText: '还没有记下邻里羁绊回忆。去溪畔慢街找 Claude、Qwen 或 Grok 搭句话、送件小礼物吧。',
      },
      {
        id: 'chron:shelf',
        shelf: 'chronicle',
        tier: 1,
        spineTitle: '置物图鉴',
        title: '玻璃置物架 · 藏品图鉴',
        tone: 'emerald',
        perPage: 3,
        countLabel: `${shelfCollectEntries.length}`,
        guidance: `陈列着 ${shelfCollectEntries.length} 件你送的礼物与小镇纪念藏品。`,
        marginalia: '去溪畔慢街杂货铺买份小礼物送给她，图鉴里就会多出一张藏品页。',
        entries: shelfCollectEntries,
        emptyText: '玻璃置物架还空着，去杂货礼品铺挑件小礼物送给她吧。',
      },
      {
        id: 'chron:workshop',
        shelf: 'chronicle',
        tier: 1,
        spineTitle: '工坊卷宗',
        title: '工坊与小镇 Mod 卷宗',
        tone: 'walnut',
        perPage: 3,
        countLabel: `${customMods.length + sessions.length}`,
        guidance: `汇总了 ${customMods.length} 个已装小镇 Mod 与 ${sessions.length} 条 Agent 工坊会话。`,
        marginalia: '点右下角「Mod 工坊」可以随时增装或创作新的互动摆件。',
        entries: workshopEntries,
        emptyText: '工坊卷宗待命中。',
      },
    ];

    const shelves = {
      memory: {
        key: 'memory',
        name: '书架 1 · 记忆典藏架',
        subtitle: '浑天仪档案柜 · 按类别分卷整理长期记忆与金色书签',
        statText: `${activeFacts.length} 条记忆 · ${pinnedFacts.length} 枚金书签`,
        tiers: [
          { tag: '上层 · 核心金书签、偏好与约定边界', books: shelfMemoryBooks.filter((b) => b.tier === 0) },
          { tag: '下层 · 对话摘录与待审核记忆笺', books: shelfMemoryBooks.filter((b) => b.tier === 1) },
        ],
        books: shelfMemoryBooks,
      },
      diary: {
        key: 'diary',
        name: '书架 2 · 日记与心事架',
        subtitle: '窗边蓝星光瓶 · 她眼中的你、按月装订的每日日记与漂流瓶',
        statText: `${diaries.length} 篇月度日记 · ${bottles.length + drafts.length} 份漂流瓶与草稿`,
        tiers: [
          { tag: '上层 · 每日日记与画像（每月自动长出一册）', sunlit: true, books: shelfDiaryBooks.filter((b) => b.tier === 0) },
          { tag: '下层 · 蓝星光漂流瓶与未寄出草稿', sunlit: true, showBottles: true, books: shelfDiaryBooks.filter((b) => b.tier === 1) },
        ],
        books: shelfDiaryBooks,
        bottles,
        drafts,
      },
      chronicle: {
        key: 'chronicle',
        name: '书架 3 · 编年史与工坊架',
        subtitle: '木梯与地球仪 · 栖隅大事记、茶话会剧集、藏品图鉴与 Mod 卷宗',
        statText: `${chronicleEntries.length} 条见闻 · ${theaterEntries.length} 场剧集 · ${customMods.length} 个 Mod`,
        tiers: [
          { tag: '上层 · 栖隅世界线与街角茶话会剧集', books: shelfChronicleBooks.filter((b) => b.tier === 0) },
          { tag: '下层 · 置物架藏品图鉴与工坊 Mod 卷宗', books: shelfChronicleBooks.filter((b) => b.tier === 1) },
        ],
        books: shelfChronicleBooks,
      },
    };

    return {
      shelves,
      allBooks: [...shelfMemoryBooks, ...shelfDiaryBooks, ...shelfChronicleBooks],
      stats: {
        memoryCount: activeFacts.length,
        pinnedCount: pinnedFacts.length,
        diaryCount: diaries.length,
        bottleCount: bottles.length + drafts.length,
        chronicleCount: chronicleEntries.length,
        workshopCount: customMods.length + sessions.length,
      },
    };
  }

  function formatObjectTooltip(hit) {
    if (!hit) return '';
    const stats = libraryCatalog?.stats;
    if (hit.id === 'library:shelf_workshop') {
      const badge = stats ? `（${stats.memoryCount} 条记忆 · ${stats.pinnedCount} 枚金书签）` : '';
      return `${hit.label}${badge} — ${hit.hint}`;
    }
    if (hit.id === 'library:shelf_memory') {
      const badge = stats ? `（${stats.diaryCount} 篇日记 · ${stats.bottleCount} 只心事瓶）` : '';
      return `${hit.label}${badge} — ${hit.hint}`;
    }
    if (hit.id === 'library:shelf_chronicle') {
      const badge = stats ? `（${stats.chronicleCount} 条见闻 · ${stats.workshopCount} 卷工坊）` : '';
      return `${hit.label}${badge} — ${hit.hint}`;
    }
    if (hit.id === 'library:reading_desk') {
      const last = readLastLibraryBookmark();
      if (last?.bookTitle) {
        return `${hit.label}（上次读到《${last.bookTitle}》第 ${Number(last.page || 0) + 1} 页）— 点击续读或全馆检索`;
      }
    }
    return `${hit.label} — ${hit.hint}`;
  }

  function setLibraryGuidance(titleText, bodyText) {
    const titleEl = byId('life-library-claude-title');
    const statusEl = byId('life-library-status');
    if (titleEl && titleText) titleEl.textContent = titleText;
    if (statusEl && bodyText) statusEl.textContent = bodyText;
  }

  function syncLibraryResumeButton() {
    const resumeBtn = byId('life-library-resume-btn');
    if (!resumeBtn) return;
    const last = readLastLibraryBookmark();
    if (last?.bookId && !libraryOpenBookId) {
      resumeBtn.hidden = false;
      resumeBtn.textContent = `续读《${String(last.bookTitle || '上次').slice(0, 10)}》`;
    } else {
      resumeBtn.hidden = true;
    }
  }

  function findLibraryBook(bookId) {
    return libraryCatalog?.allBooks?.find((b) => b.id === bookId) || null;
  }

  function openLibraryBook(bookId, page = 0) {
    const book = findLibraryBook(bookId);
    if (!book) return;
    activeLibraryTab = book.shelf;
    libraryOpenBookId = book.id;
    libraryOpenPage = Math.max(0, Number(page) || 0);
    librarySearchQuery = '';
    const searchInput = byId('life-library-search-input');
    const clearBtn = byId('life-library-search-clear');
    if (searchInput) searchInput.value = '';
    if (clearBtn) clearBtn.hidden = true;
    saveLastLibraryBookmark(book.shelf, book, libraryOpenPage);
    renderLibraryCurrentView();
  }

  function closeLibraryBook() {
    libraryOpenBookId = '';
    libraryOpenPage = 0;
    renderLibraryCurrentView();
  }

  async function toggleLibraryMemoryPin(row) {
    if (!row?.id || libraryBusy || typeof window.whaleApp?.memoryMutate !== 'function') return;
    const memView = libraryDataCache.memoryView;
    if (!memView) return;
    const pinned = isMemoryRowPinned(row);
    libraryBusy = true;
    setLibraryGuidance('馆长 Claude · 正在整理书签', pinned ? '正在取下这枚金色书签…' : '正在夹上金色书签，设为置顶核心记忆…');
    try {
      const res = await window.whaleApp.memoryMutate({
        personaId: deps.getPersonaId() || '',
        revision: memView.revision,
        factsRevision: memView.facts_revision,
        requestId: `lib-pin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        action: pinned ? 'unpin' : 'pin',
        id: row.id,
        confirmed: true,
      });
      if (res?.ok && res.view) {
        libraryDataCache.memoryView = res.view;
        libraryDataCache.fetchedAt = Date.now();
        libraryCatalog = buildLibraryCatalog();
        setLibraryGuidance('馆长 Claude · 书签已更新', pinned ? '已取下金色书签。' : '已夹上金色书签！这卷记忆已收入《金色书签卷》。');
      } else {
        setLibraryGuidance('馆长 Claude · 书签未保存', res?.error || '未能修改金书签状态，请稍后再试。');
      }
    } catch (err) {
      setLibraryGuidance('馆长 Claude · 书签未保存', err?.message || '未能修改金书签状态。');
    } finally {
      libraryBusy = false;
      renderLibraryCurrentView();
    }
  }

  async function triggerLibraryWriteDiary() {
    if (libraryBusy || typeof window.whaleApp?.runCompanionMemoryAction !== 'function') return;
    const btn = byId('life-library-write-diary-btn');
    libraryBusy = true;
    if (btn) btn.disabled = true;
    setLibraryGuidance('馆长 Claude · 正在装订新日记', `正在让 ${deps.getPersonaName()} 结合今天聊过的话与小镇经历写下今日日记…`);
    try {
      const res = await window.whaleApp.runCompanionMemoryAction({
        personaId: deps.getPersonaId() || '',
        action: 'write_diary',
      });
      if (!res?.ok) {
        setLibraryGuidance('馆长 Claude · 写日记暂未完成', res?.error || '写日记失败，请检查模型配置。');
      } else {
        await ensureLibraryData(true);
        const latestDiaryBook = libraryCatalog?.shelves?.diary?.books?.find((b) => b.id.startsWith('diary:month:'));
        if (latestDiaryBook) {
          openLibraryBook(latestDiaryBook.id, 0);
        } else {
          activeLibraryTab = 'diary';
          renderLibraryCurrentView();
        }
        setLibraryGuidance('馆长 Claude · 新页已入册', `今日日记已经装订进书架 2（${res.model || '后台模型'}），快翻翻看吧。`);
      }
    } catch (err) {
      setLibraryGuidance('馆长 Claude · 写日记暂未完成', err?.message || '写日记失败。');
    } finally {
      libraryBusy = false;
      if (btn) btn.disabled = false;
    }
  }

  function renderLibrarySearchResults(content, query) {
    const q = query.trim().toLowerCase();
    const hits = [];
    const books = libraryCatalog?.allBooks || [];
    for (const book of books) {
      const perSpread = (book.perPage || 3) * 2;
      book.entries.forEach((entry, idx) => {
        const hay = `${entry.title || ''} ${entry.body || ''} ${entry.sub || ''} ${entry.postmark || ''} ${book.title || ''}`.toLowerCase();
        if (hay.includes(q)) {
          hits.push({
            book,
            entry,
            page: Math.floor(idx / perSpread),
          });
        }
      });
    }

    const panel = document.createElement('div');
    panel.className = 'life-lib-search-panel';

    const banner = document.createElement('div');
    banner.className = 'life-lib-shelf-banner';
    const bTitle = document.createElement('div');
    bTitle.className = 'life-lib-shelf-banner-title';
    bTitle.textContent = `全馆关键词检索：「${query.trim()}」`;
    const bStat = document.createElement('span');
    bStat.className = 'life-lib-shelf-banner-stat';
    bStat.textContent = `横跨三座书架 · 共命中 ${hits.length} 条`;
    banner.append(bTitle, bStat);
    panel.append(banner);

    if (!hits.length) {
      const empty = document.createElement('div');
      empty.className = 'life-lib-hit-card';
      const p = document.createElement('p');
      p.className = 'life-lib-hit-snippet';
      p.textContent = `三座书架里暂时没有找到包含「${query.trim()}」的日记、长期记忆或小镇见闻。`;
      empty.append(p);
      panel.append(empty);
      content.append(panel);
      setLibraryGuidance('馆长 Claude · 全馆检索', `没找到「${query.trim()}」，换个更短的词试试，或点右上角 × 回到书架。`);
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'life-lib-search-grid';
    const shelfPrefix = { memory: '书架 1', diary: '书架 2', chronicle: '书架 3' };
    for (const h of hits.slice(0, 24)) {
      const card = document.createElement('article');
      card.className = 'life-lib-hit-card';
      const head = document.createElement('div');
      head.className = 'life-lib-hit-head';
      const badge = document.createElement('span');
      badge.className = `life-lib-hit-badge is-${h.book.shelf}`;
      badge.textContent = `${shelfPrefix[h.book.shelf] || '馆藏'} · ${h.book.spineTitle}`;
      const meta = document.createElement('span');
      meta.className = 'life-lib-entry-meta';
      meta.textContent = h.entry.postmark || h.entry.meta || h.entry.title || '';
      head.append(badge, meta);

      const snippet = document.createElement('p');
      snippet.className = 'life-lib-hit-snippet';
      const rawBody = String(h.entry.body || h.entry.title || '');
      snippet.textContent = rawBody.length > 96 ? `${rawBody.slice(0, 96)}…` : rawBody;

      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'life-lib-hit-jump';
      jumpBtn.textContent = `翻开此页（第 ${h.page + 1} 跨页）->`;
      jumpBtn.addEventListener('click', () => openLibraryBook(h.book.id, h.page));

      card.append(head, snippet, jumpBtn);
      grid.append(card);
    }
    panel.append(grid);
    content.append(panel);
    setLibraryGuidance('馆长 Claude · 全馆检索', `在三座书架里替你翻出了 ${hits.length} 条记录，点任意一张「翻开此页」就能直达对应书页。`);
  }

  function renderLibraryBookSpread(content, book) {
    const perPage = book.perPage || 3;
    const perSpread = perPage * 2;
    const totalEntries = book.entries.length;
    const totalSpreads = Math.max(1, Math.ceil(totalEntries / perSpread));
    const curSpread = Math.max(0, Math.min(totalSpreads - 1, libraryOpenPage));
    libraryOpenPage = curSpread;
    saveLastLibraryBookmark(book.shelf, book, curSpread);

    const wrap = document.createElement('div');
    wrap.className = 'life-lib-reader-wrap';

    // Top Silk Ribbon Switcher (all books on this shelf)
    const shelfObj = libraryCatalog?.shelves?.[book.shelf];
    const ribbons = document.createElement('div');
    ribbons.className = 'life-lib-ribbons';
    for (const sibling of (shelfObj?.books || [])) {
      const rbtn = document.createElement('button');
      rbtn.type = 'button';
      rbtn.className = sibling.id === book.id ? 'life-lib-ribbon-tab is-active' : 'life-lib-ribbon-tab';
      rbtn.textContent = sibling.spineTitle;
      rbtn.addEventListener('click', () => openLibraryBook(sibling.id, 0));
      ribbons.append(rbtn);
    }
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'life-lib-ribbon-back';
    backBtn.textContent = '放回书架 (Esc)';
    backBtn.addEventListener('click', () => closeLibraryBook());
    ribbons.append(backBtn);
    wrap.append(ribbons);

    // Burgundy Hardcover + 2 Parchment Pages
    const hardcover = document.createElement('div');
    hardcover.className = 'life-lib-hardcover';
    const spread = document.createElement('div');
    spread.className = 'life-lib-spread';

    const startIdx = curSpread * perSpread;
    const leftItems = book.entries.slice(startIdx, startIdx + perPage);
    const rightItems = book.entries.slice(startIdx + perPage, startIdx + perSpread);

    const buildPage = (sideCls, pageTitle, items, isFirstLeft) => {
      const pageEl = document.createElement('div');
      pageEl.className = `life-lib-page ${sideCls}`;

      const head = document.createElement('div');
      head.className = 'life-lib-page-head';
      const titleEl = document.createElement('span');
      titleEl.className = 'life-lib-page-title';
      titleEl.textContent = pageTitle;
      const badgeEl = document.createElement('span');
      badgeEl.className = 'life-lib-postmark';
      badgeEl.textContent = isFirstLeft
        ? `共 ${totalEntries} 条`
        : `第 ${curSpread * 2 + (sideCls === 'is-left' ? 1 : 2)} 页`;
      head.append(titleEl, badgeEl);
      pageEl.append(head);

      const list = document.createElement('div');
      list.className = 'life-lib-entry-list';
      if (!items.length) {
        const emptyCard = document.createElement('article');
        emptyCard.className = 'life-lib-entry';
        const p = document.createElement('p');
        p.className = 'life-lib-entry-body';
        p.textContent = isFirstLeft && !totalEntries
          ? (book.emptyText || '这一页还是空白的，等待未来的故事落笔。')
          : '这一面留作空白扉页，方便日后继续添写。';
        emptyCard.append(p);
        list.append(emptyCard);
      } else {
        for (const entry of items) {
          const card = document.createElement('article');
          card.className = entry.pinned ? 'life-lib-entry is-pinned' : 'life-lib-entry';

          const eHead = document.createElement('div');
          eHead.className = 'life-lib-entry-head';
          const eMeta = document.createElement('span');
          eMeta.className = 'life-lib-entry-meta';
          eMeta.textContent = entry.title || '馆藏条目';
          eHead.append(eMeta);

          if (entry.postmark || entry.meta) {
            const pm = document.createElement('span');
            pm.className = 'life-lib-postmark';
            pm.textContent = entry.postmark || entry.meta;
            eHead.append(pm);
          }

          if (entry.replayTheater && typeof deps.replayTheater === 'function') {
            const rpBtn = document.createElement('button');
            rpBtn.type = 'button';
            rpBtn.className = 'life-lib-replay-btn';
            rpBtn.textContent = '▶ 重演这一幕';
            rpBtn.title = '0-Token 原地重放这场茶话会，期间可随时按拍立得截图收藏';
            rpBtn.addEventListener('click', () => deps.replayTheater(entry.replayTheater));
            eHead.append(rpBtn);
          }

          if (entry.deleteBond && typeof deps.deleteNeighborMemory === 'function') {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'life-lib-delete-btn';
            delBtn.textContent = '× 删掉';
            delBtn.title = '仅从邻里羁绊记录中移除这条，不影响主聊天长期记忆';
            delBtn.addEventListener('click', async () => {
              delBtn.disabled = true;
              try {
                const ok = await deps.deleteNeighborMemory(entry.deleteBond);
                if (ok) {
                  libraryCatalog = buildLibraryCatalog();
                  renderLibraryCurrentView();
                }
              } finally {
                delBtn.disabled = false;
              }
            });
            eHead.append(delBtn);
          }

          if (entry.memoryRow && entry.memoryRow.editable !== false) {
            const bmBtn = document.createElement('button');
            bmBtn.type = 'button';
            bmBtn.className = entry.pinned ? 'life-lib-bookmark-btn is-pinned' : 'life-lib-bookmark-btn';
            bmBtn.textContent = entry.pinned ? '已夹金书签' : '夹上金书签';
            bmBtn.disabled = libraryBusy;
            bmBtn.addEventListener('click', () => void toggleLibraryMemoryPin(entry.memoryRow));
            eHead.append(bmBtn);
          }
          card.append(eHead);

          if (Array.isArray(entry.traits) && entry.traits.length) {
            const tr = document.createElement('div');
            tr.className = 'life-lib-trait-row';
            for (const trait of entry.traits) {
              const chip = document.createElement('span');
              chip.className = 'life-lib-trait-chip';
              chip.textContent = String(trait);
              tr.append(chip);
            }
            card.append(tr);
          }

          if (entry.body) {
            const body = document.createElement('p');
            body.className = 'life-lib-entry-body';
            body.textContent = entry.body;
            card.append(body);
          }
          if (entry.sub) {
            const sub = document.createElement('p');
            sub.className = 'life-lib-entry-sub';
            sub.textContent = entry.sub;
            card.append(sub);
          }
          list.append(card);
        }
      }
      pageEl.append(list);

      if (sideCls === 'is-right' && book.marginalia) {
        const note = document.createElement('div');
        note.className = 'life-lib-marginalia';
        note.textContent = `Claude 眉批：${book.marginalia}`;
        pageEl.append(note);
      }
      return pageEl;
    };

    spread.append(
      buildPage('is-left', book.title, leftItems, true),
      buildPage('is-right', `${book.spineTitle} · 续页`, rightItems, false),
    );
    hardcover.append(spread);

    // Pager Controls
    const pager = document.createElement('div');
    pager.className = 'life-lib-pager';
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'life-lib-pager-btn';
    prevBtn.textContent = '← 上一跨页';
    prevBtn.disabled = curSpread <= 0;
    prevBtn.addEventListener('click', () => {
      if (curSpread > 0) {
        libraryOpenPage = curSpread - 1;
        renderLibraryCurrentView();
      }
    });

    const pageInfo = document.createElement('span');
    pageInfo.className = 'life-lib-pager-info';
    pageInfo.textContent = `第 ${curSpread + 1} / ${totalSpreads} 跨页 · 支持键盘 ← / → 翻页，Esc 放回书架`;

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'life-lib-pager-btn';
    nextBtn.textContent = '下一跨页 →';
    nextBtn.disabled = curSpread >= totalSpreads - 1;
    nextBtn.addEventListener('click', () => {
      if (curSpread < totalSpreads - 1) {
        libraryOpenPage = curSpread + 1;
        renderLibraryCurrentView();
      }
    });

    pager.append(prevBtn, pageInfo, nextBtn);
    hardcover.append(pager);
    wrap.append(hardcover);
    content.append(wrap);

    setLibraryGuidance(`正在翻阅：《${book.title}》`, book.guidance || '使用方向键 ← / → 翻页，按 Esc 放回胡桃木书架。');
  }

  function renderLibraryShelfView(content, shelfObj) {
    const banner = document.createElement('div');
    banner.className = 'life-lib-shelf-banner';
    banner.setAttribute('data-shelf', shelfObj.key);
    const bTitle = document.createElement('div');
    bTitle.className = 'life-lib-shelf-banner-title';
    bTitle.textContent = `${shelfObj.name} · ${shelfObj.subtitle}`;
    const bStat = document.createElement('span');
    bStat.className = 'life-lib-shelf-banner-stat';
    bStat.textContent = shelfObj.statText;
    banner.append(bTitle, bStat);
    content.append(banner);

    for (const tier of shelfObj.tiers) {
      const tierEl = document.createElement('section');
      tierEl.className = tier.sunlit ? 'life-lib-tier is-sunlit' : 'life-lib-tier';
      const tag = document.createElement('span');
      tag.className = 'life-lib-tier-tag';
      tag.textContent = tier.tag;
      tierEl.append(tag);

      const row = document.createElement('div');
      row.className = 'life-lib-tier-row';

      for (const book of tier.books) {
        const count = book.entries.length;
        const spineW = Math.max(52, Math.min(84, 52 + Math.round(Math.sqrt(count) * 7)));
        const spineH = Math.max(136, Math.min(164, 140 + (book.ribbon ? 14 : 0) + Math.min(10, count)));

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `life-lib-spine tone-${book.tone || 'walnut'}`;
        btn.style.setProperty('--spine-w', `${spineW}px`);
        btn.style.setProperty('--spine-h', `${spineH}px`);
        btn.setAttribute('aria-label', `${book.title}（${book.countLabel}）`);

        const titleSpan = document.createElement('span');
        titleSpan.className = 'life-lib-spine-title';
        titleSpan.textContent = book.spineTitle;

        const cntSpan = document.createElement('span');
        cntSpan.className = 'life-lib-spine-count';
        cntSpan.textContent = book.countLabel;

        btn.append(titleSpan, cntSpan);
        if (book.ribbon) {
          const rib = document.createElement('span');
          rib.className = 'life-lib-spine-ribbon';
          btn.append(rib);
        }

        btn.addEventListener('mouseenter', () => {
          setLibraryGuidance(`准备抽出：《${book.title}》`, book.guidance);
        });
        btn.addEventListener('focus', () => {
          setLibraryGuidance(`准备抽出：《${book.title}》`, book.guidance);
        });
        btn.addEventListener('click', () => openLibraryBook(book.id, 0));
        row.append(btn);
      }

      if (tier.showBottles) {
        const bottlesWrap = document.createElement('div');
        bottlesWrap.className = 'life-lib-bottles-group';
        const bottleItems = [
          ...(shelfObj.bottles || []).slice(0, 3).map((b, idx) => ({
            label: formatShortDate(b.ts || b.created_at).slice(5, 10) || `瓶#${idx + 1}`,
            height: [76, 68, 82][idx % 3],
            bookId: 'diary:bottles',
            page: Math.floor(idx / 4),
            hint: `拆开漂流瓶：「${String(b.text || b.message || '').slice(0, 36)}」`,
          })),
          ...(shelfObj.drafts || []).slice(0, 2).map((d, idx) => ({
            label: '密语',
            height: 64 + (idx % 2) * 10,
            bookId: 'diary:drafts',
            page: Math.floor(idx / 4),
            hint: `拆开未寄出草稿：「${String(d.title || d.text || '').slice(0, 36)}」`,
          })),
        ];
        const displayBottles = bottleItems.length
          ? bottleItems.slice(0, 4)
          : [
              { label: '星愿', height: 74, bookId: 'diary:bottles', page: 0, hint: '窗边空星光瓶 · 去南湖投一只漂流瓶就会在这里发亮。' },
              { label: '心笺', height: 64, bookId: 'diary:drafts', page: 0, hint: '存放她未寄出的深夜草稿。' },
            ];
        for (const item of displayBottles) {
          const bBtn = document.createElement('button');
          bBtn.type = 'button';
          bBtn.className = 'life-lib-bottle-btn';
          bBtn.style.setProperty('--bottle-h', `${item.height}px`);
          bBtn.setAttribute('aria-label', item.hint);
          const cork = document.createElement('span');
          cork.className = 'life-lib-bottle-cork';
          const neck = document.createElement('span');
          neck.className = 'life-lib-bottle-neck';
          const body = document.createElement('span');
          body.className = 'life-lib-bottle-body';
          const btag = document.createElement('span');
          btag.className = 'life-lib-bottle-tag';
          btag.textContent = item.label;
          body.append(btag);
          bBtn.append(cork, neck, body);
          bBtn.addEventListener('mouseenter', () => setLibraryGuidance('窗边星光漂流瓶', item.hint));
          bBtn.addEventListener('click', () => openLibraryBook(item.bookId, item.page));
          bottlesWrap.append(bBtn);
        }
        row.append(bottlesWrap);

        const callout = document.createElement('div');
        callout.className = 'life-lib-bottle-callout';
        const cStrong = document.createElement('strong');
        cStrong.textContent = '星光漂流瓶';
        const cTxt = document.createTextNode('点击任意发光小蓝瓶，直接拆开她的心事笺或未寄出的草稿。');
        callout.append(cStrong, cTxt);
        row.append(callout);
      } else {
        const stack = document.createElement('div');
        stack.className = 'life-lib-decor-stack';
        stack.setAttribute('aria-hidden', 'true');
        for (const cls of ['b1', 'b2', 'b3']) {
          const db = document.createElement('span');
          db.className = `life-lib-decor-book ${cls}`;
          stack.append(db);
        }
        row.append(stack);
      }

      const plank = document.createElement('div');
      plank.className = 'life-lib-plank';
      tierEl.append(row, plank);
      content.append(tierEl);
    }

    setLibraryGuidance(`馆长 Claude · ${shelfObj.name}`, `${shelfObj.subtitle}。悬停书脊查看导读，点击抽出来双页翻阅。`);
  }

  function renderLibraryCurrentView() {
    const content = byId('life-library-content');
    if (!content) return;
    document.querySelectorAll('[data-lib-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-lib-tab') === activeLibraryTab && !librarySearchQuery.trim());
    });
    content.textContent = '';
    syncLibraryResumeButton();

    if (!libraryCatalog) {
      const loading = document.createElement('div');
      loading.className = 'life-lib-shelf-banner';
      loading.textContent = 'Claude 正在绿灯桌旁为你整理三座胡桃木书架…';
      content.append(loading);
      return;
    }

    if (librarySearchQuery.trim()) {
      renderLibrarySearchResults(content, librarySearchQuery);
      return;
    }

    if (libraryOpenBookId) {
      const book = findLibraryBook(libraryOpenBookId);
      if (book) {
        renderLibraryBookSpread(content, book);
        return;
      }
      libraryOpenBookId = '';
    }

    const shelfObj = libraryCatalog.shelves[activeLibraryTab] || libraryCatalog.shelves.memory;
    renderLibraryShelfView(content, shelfObj);
  }

  async function renderLibraryPanel(tab = activeLibraryTab, opts = {}) {
    activeLibraryTab = normalizeLibraryShelf(tab);
    if (!opts.keepBook) {
      libraryOpenBookId = String(opts.bookId || '');
      libraryOpenPage = Math.max(0, Number(opts.page) || 0);
    }
    if (!opts.keepSearch) {
      librarySearchQuery = '';
      const searchInput = byId('life-library-search-input');
      const clearBtn = byId('life-library-search-clear');
      if (searchInput) searchInput.value = '';
      if (clearBtn) clearBtn.hidden = true;
    }
    renderLibraryCurrentView();
    await ensureLibraryData(Boolean(opts.force));
    renderLibraryCurrentView();
    if (opts.focusSearch) {
      requestAnimationFrame(() => byId('life-library-search-input')?.focus());
    }
  }

  async function openLibraryPanel(tab = 'memory', opts = {}) {
    deps.closeAllModals();
    deps.closePopovers();
    const panel = byId('life-library-panel');
    if (!panel) return;
    panel.hidden = false;
    await renderLibraryPanel(tab, opts);
  }


    function bindLibraryPanel() {
      byId('life-library-close')?.addEventListener('click', () => {
        libraryOpenBookId = '';
        librarySearchQuery = '';
        deps.closeAllModals();
      });
      document.querySelectorAll('[data-lib-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          void renderLibraryPanel(btn.getAttribute('data-lib-tab') || 'memory');
        });
      });
      const libSearchInput = byId('life-library-search-input');
      const libSearchClear = byId('life-library-search-clear');
      libSearchInput?.addEventListener('input', () => {
        librarySearchQuery = String(libSearchInput.value || '');
        if (libSearchClear) libSearchClear.hidden = !librarySearchQuery.trim();
        renderLibraryCurrentView();
      });
      libSearchClear?.addEventListener('click', () => {
        librarySearchQuery = '';
        if (libSearchInput) libSearchInput.value = '';
        libSearchClear.hidden = true;
        renderLibraryCurrentView();
      });
      byId('life-library-resume-btn')?.addEventListener('click', () => {
        const last = readLastLibraryBookmark();
        if (last?.bookId) openLibraryBook(last.bookId, Number(last.page || 0));
      });
      byId('life-library-write-diary-btn')?.addEventListener('click', () => {
        void triggerLibraryWriteDiary();
      });
      byId('life-library-open-memory')?.addEventListener('click', () => {
        deps.closeAllModals();
        deps.exitTownMode();
        byId('open-memory')?.click();
      });
      byId('life-library-open-mod')?.addEventListener('click', () => {
        deps.openModWorkshop();
      });
    }

    function handleKeydown(e) {
      const activeTag = String(document.activeElement?.tagName || '').toUpperCase();
      const inSearch = document.activeElement?.id === 'life-library-search-input';
      if (e.key === 'Escape') {
        e.preventDefault();
        if (inSearch && librarySearchQuery.trim()) {
          librarySearchQuery = '';
          const inp = byId('life-library-search-input');
          const clr = byId('life-library-search-clear');
          if (inp) inp.value = '';
          if (clr) clr.hidden = true;
          renderLibraryCurrentView();
        } else if (libraryOpenBookId) {
          closeLibraryBook();
        } else {
          deps.closeAllModals();
        }
        return;
      }
      if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA' && activeTag !== 'SELECT' && libraryOpenBookId) {
        const book = findLibraryBook(libraryOpenBookId);
        if (book) {
          const totalSpreads = Math.max(1, Math.ceil(book.entries.length / ((book.perPage || 3) * 2)));
          if (e.key === 'ArrowLeft' && libraryOpenPage > 0) {
            e.preventDefault();
            libraryOpenPage -= 1;
            renderLibraryCurrentView();
          } else if (e.key === 'ArrowRight' && libraryOpenPage < totalSpreads - 1) {
            e.preventDefault();
            libraryOpenPage += 1;
            renderLibraryCurrentView();
          }
        }
      }
    }

    return {
      getActiveTab: () => activeLibraryTab,
      readLastLibraryBookmark,
      ensureLibraryData,
      openLibraryPanel,
      renderLibraryPanel,
      renderLibraryCurrentView,
      openLibraryBook,
      formatObjectTooltip,
      bindLibraryPanel,
      handleKeydown,
    };
  }

  global.whaleTownLibrary = Object.freeze({ createLibraryPanel });
})(window);
