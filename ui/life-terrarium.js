(function initWhaleLifeTerrarium() {
  if (typeof window === 'undefined' || !window.whaleApp) {
    return;
  }

  const byId = (id) => document.getElementById(id);
  const rendererApi = window.whaleLifeTownRenderer || null;
  const renderer = rendererApi ? rendererApi.createRenderer() : null;
  const THEME_STORAGE_KEY = 'whale_life_town_theme_id';
  const BUBBLE_TTL_MS = 5500;

  const VALID_SCENES = new Set(['home', 'town', 'sandbox', 'west_peninsula', 'teashop', 'library', 'vinyl_room']);
  const SCENE_TITLES = {
    home: '温馨公寓',
    town: '溪畔慢街',
    sandbox: '山谷自由领地',
    west_peninsula: '河西灯塔半岛',
    teashop: 'Qwen 大小姐奶茶店',
    library: 'Claude 溪畔图书馆',
    vinyl_room: 'Grok 黑胶电台屋',
  };
  function normScene(s, fallback = 'home') {
    const raw = String(s || '').trim();
    return VALID_SCENES.has(raw) ? raw : fallback;
  }

  const LOC_META = {
    'home:desk': '公寓 · 书房电脑桌',
    'home:desk_reader': '公寓 · 桌角读物',
    'home:player_desk': '公寓 · 跨屏传讯角',
    'home:greenhouse': '公寓 · 灵感温室花房',
    'home:shelf': '公寓 · 书房展柜',
    'home:window': '公寓 · 阳光玻璃花房',
    'home:wall': '公寓 · 便签心事墙',
    'home:sofa': '公寓 · 壁炉客厅',
    'home:bed': '公寓 · 独立卧室',
    'home:balcony': '公寓 · 玄关大门',
    'town:cafe': '溪畔慢街 · Qwen 大小姐奶茶店',
    'town:bookstore': '溪畔慢街 · Claude 溪畔图书馆',
    'teashop:counter': 'Qwen 奶茶店 · 手摇特调吧台',
    'teashop:booths': 'Qwen 奶茶店 · 蓝金丝绒卡座',
    'teashop:window': 'Qwen 奶茶店 · 拱形观景大窗',
    'library:shelf_workshop': 'Claude 图书馆 · 书架 1 记忆典藏架',
    'library:shelf_memory': 'Claude 图书馆 · 书架 2 日记与心事架',
    'library:shelf_chronicle': 'Claude 图书馆 · 书架 3 编年史与工坊架',
    'library:reading_desk': 'Claude 图书馆 · 绿灯阅读长桌',
    'library:cat_nook': 'Claude 图书馆 · 橘猫暖椅角',
    'town:post_office': '溪畔慢街 · 时空邮局',
    'town:vinyl_kiosk': '溪畔慢街 · 黑胶唱片亭',
    'vinyl:dj_booth': 'Grok 黑胶电台屋 · DJ 直播台',
    'vinyl:dj_console': 'Grok 黑胶电台屋 · DJ 音频中控台',
    'vinyl:stage': 'Grok 黑胶电台屋 · 迷你摇滚舞台',
    'vinyl:rack': 'Grok 黑胶电台屋 · 黑胶唱片墙',
    'vinyl:lounge': 'Grok 黑胶电台屋 · 真空管试听角',
    'vinyl:window': 'Grok 黑胶电台屋 · 观景木窗',
    'town:bulletin': '溪畔慢街 · 水鸟广场布告栏',
    'town:board': '溪畔慢街 · 水鸟石雕喷泉',
    'town:shop': '溪畔慢街 · 杂货礼品铺',
    'town:neighbor_1': '溪畔慢街 · 东街青苔小屋',
    'town:neighbor_2': '溪畔慢街 · 东街暖蜜小屋',
    'town:park': '溪畔慢街 · 曲溪篝火公园',
    'town:bottle_cove': '溪畔慢街 · 南湖漂流瓶沙滩',
    'town:ferry_dock': '溪畔慢街 · 南湾扩展渡口',
    'plot:market_stall_1': '溪畔慢街 · 暖灯集市 1 号摊位',
    'plot:market_stall_2': '溪畔慢街 · 暖灯集市 2 号摊位',
    'plot:plaza_west': '溪畔慢街 · 水鸟广场西展位',
    'west:lighthouse': '河西灯塔半岛 · 星见灯塔',
    'west:stargaze_deck': '河西灯塔半岛 · 观星木露台',
    'west:picnic': '河西灯塔半岛 · 林间野餐坪',
    'plot:fishing_pier': '河西灯塔半岛 · 海角钓鱼栈桥',
    'sandbox:free': '东郊 · 山谷自由领地',
    'plot:farm_east': '山谷自由领地 · 草莓菜园',
    'plot:mine_cave': '山谷自由领地 · 北崖水晶矿洞',
    'plot:ranch_south': '山谷自由领地 · 云朵牧场',
    'plot:orchard_ne': '山谷自由领地 · 东北向阳坡',
    'plot:meadow_east_1': '山谷自由领地 · 西南草坪 A',
    'plot:meadow_east_2': '山谷自由领地 · 中南草坪 B',
  };

  let currentPersonaId = '';
  let currentPersonaName = '鲸鱼娘';
  let worldState = null;
  let objectsCatalog = [];
  let pluginErrors = [];
  let mcpBindings = [];
  let mcpServers = [];
  let starterTemplates = [];
  let neighborProfiles = [];
  let activeBoardTab = 'residents';
  let townTargetFps = (() => {
    try {
      return Number(localStorage.getItem('nooki_town_fps')) === 60 ? 60 : 30;
    } catch { return 30; }
  })();
  let miniTerrariumHidden = (() => {
    try {
      return localStorage.getItem('nooki_mini_terrarium_hidden') === '1';
    } catch { return false; }
  })();
  let memoryHibernateEnabled = (() => {
    try {
      return localStorage.getItem('nooki_memory_hibernate') !== '0';
    } catch { return true; }
  })();
  let lastRenderFrameTs = 0;
  let hiddenHibernateTimer = null;

  function isCurrentSnowWeather() {
    const w = worldState?.weather;
    if (!w || typeof w !== 'object') return false;
    const cond = String(w.condition || '').toLowerCase();
    return Boolean(w.is_snow || cond === 'snow');
  }

  function shrinkCanvasBuffer(id) {
    const c = byId(id);
    if (c && (c.width > 1 || c.height > 1)) {
      c.width = 1;
      c.height = 1;
    }
  }

  function applyMiniTerrariumVisibility() {
    const card = byId('life-terrarium-card');
    if (card) card.hidden = miniTerrariumHidden;
    if (miniTerrariumHidden) {
      shrinkCanvasBuffer('life-terrarium-canvas');
    }
  }

  function getEffectiveNpcScene(st = worldState) {
    if (renderer?.resolveEffectiveCompanionScene) {
      return renderer.resolveEffectiveCompanionScene(st, 'home');
    }
    const rawScene = normScene(st?.scene, 'home');
    const loc = String(st?.location || '');
    const th = st?.active_theater;
    const outdoorTownTheater = Boolean(
      th && th.active && th.scene === 'town'
      && (!Array.isArray(th.participants) || th.participants.includes('deepseek')),
    );
    if (!outdoorTownTheater) {
      if (rawScene === 'teashop' || loc === 'town:cafe' || loc.startsWith('teashop:')) return 'teashop';
      if (rawScene === 'library' || loc === 'town:bookstore' || loc.startsWith('library:')) return 'library';
      if (rawScene === 'vinyl_room' || loc === 'town:vinyl_kiosk' || loc.startsWith('vinyl:')) return 'vinyl_room';
    }
    return rawScene;
  }

  function pruneTownMemory(opts = {}) {
    if (!renderer || typeof renderer.releaseUnusedAssets !== 'function') return;
    const forceDeep = Boolean(opts.forceDeep);
    if (!forceDeep && !memoryHibernateEnabled) return;
    if (forceDeep) {
      shrinkCanvasBuffer('life-town-canvas');
      shrinkCanvasBuffer('life-town-minimap');
      shrinkCanvasBuffer('life-terrarium-canvas');
      polaroidCache.clear();
      renderer.releaseUnusedAssets([], { keepSnow: false });
      return;
    }
    const keepSnow = isCurrentSnowWeather();
    if (isTownMode()) {
      renderer.releaseUnusedAssets([viewScene], { keepSnow });
      return;
    }
    shrinkCanvasBuffer('life-town-canvas');
    shrinkCanvasBuffer('life-town-minimap');
    if (miniTerrariumHidden) {
      shrinkCanvasBuffer('life-terrarium-canvas');
      renderer.releaseUnusedAssets([], { keepSnow: false });
      return;
    }
    const npcScene = getEffectiveNpcScene(worldState);
    const miniScene = (worldState?.active_theater?.active && worldState.active_theater.scene)
      ? normScene(worldState.active_theater.scene, 'town')
      : npcScene;
    renderer.releaseUnusedAssets([miniScene], { keepSnow });
  }
  let activeModTab = 'installed';
  let editingModId = '';
  let pendingModSpriteDataUrl = '';
  let shopCatalog = [];
  let minimapCollapsed = false;
  let focusAutoCompleting = false;
  let pendingPolaroidDataUrl = '';
  const polaroidCache = new Map();
  let weatherLocation = null;
  let weatherPresets = [];
  let availableThemes = [];
  let selectedThemeId = (() => {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) || 'limezu_cozy';
    } catch {
      return 'limezu_cozy';
    }
  })();

  let viewScene = 'home';
  let lastBackendScene = '';
  let lastBackendLoc = '';
  let lastBackendBubbleTs = 0;
  let animTick = 0;
  let animAccum = 0;
  let rafId = 0;
  let lastRafTs = 0;
  let miniLoopTimer = null;
  let drawerCloseTimer = null;
  let unsubStream = null;
  let unsubBackend = null;
  let unsubDesktopReaction = null;
  let actionBusy = false;
  let hoverObj = null;
  let hoverNpc = false;
  let hoverNeighbor = null;
  let hoverOfflineTrace = null;
  let cursorWorld = null;
  let lastCamera = null;
  const smoothCam = { x: NaN, y: NaN, scene: '' };
  const miniSmoothCam = { x: NaN, y: NaN, scene: '' };
  let miniThrottleFrame = 0;

  // 1+3 Starter Neighbors (Claude / Qwen / Grok) + Single-Call Director Theater State
  const neighborActors = new Map();
  const NEIGHBOR_TAG_BG = {
    claude: 'rgba(180, 83, 9, 0.86)',
    qwen: 'rgba(29, 78, 216, 0.86)',
    grok: 'rgba(153, 27, 27, 0.86)',
  };
  const THEATER_EMOTION_LABELS = {
    smirk: '😏 挑刺',
    sigh: '😮‍💨 叹气',
    sweat: '💧 心虚',
    sparkle: '✨ 闪耀',
    laugh: '😆 乐了',
    calm: '📖 淡定',
    pout: '💢 傲娇',
  };
  const THEATER_SPOT_OFFSETS = {
    claude: [-2, 0],
    qwen: [2, 0],
    grok: [0, 1],
  };

  let theaterBusy = false;
  let activeTheaterKey = '';
  let activeTheaterBeatIdx = -1;
  let theaterPausedLocal = false;
  let localReplayTheater = null;
  let lastCelebrationEventId = 0;
  let celebrationEggTimers = [];
  let selectedTeaBase = 'brown_sugar_milk';
  let selectedTeaTopping = 'boba';
  let selectedTeaTaster = 'qwen';

  function playDoorChime(enteringInterior = true) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = enteringInterior ? [1046.5, 1318.5] : [880, 659.25];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.09);
        gain.gain.setValueAtTime(0.001, now + idx * 0.09);
        gain.gain.exponentialRampToValueAtTime(0.055, now + idx * 0.09 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + idx * 0.09 + 0.36);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.09);
        osc.stop(now + idx * 0.09 + 0.38);
      });
      setTimeout(() => {
        void ctx.close?.();
      }, 650);
    } catch { /* ignore audio policy errors */ }
  }

  // Option C Dual-View State: default pure 'terrarium' (0 RPG dissonance) <-> optional 'visit' (提灯萤光旅人)
  let viewMode = 'terrarium';
  let terrariumFollowNpc = true;
  const terrariumCamTarget = { x: NaN, y: NaN, scene: '' };
  let visitorFx = null; // { phase: 'spawn'|'despawn', x, y, startedAt, durationMs }
  let toastTimer = null;
  let panDragging = false;
  let panMoved = false;
  let panSuppressNextClick = false;
  let panStartClient = { x: 0, y: 0 };
  let panStartTarget = { x: 0, y: 0 };

  // Interactive Sandbox Build Mode State (Auto-Tile Paint / Auto-Fence / Free Place / Move / Presets!)
  let sandboxBuildMode = false;
  let sandboxBuildZoom = 1.5;
  let sandboxTool = 'tile:dirt';
  let sandboxBlueprint = 'cottage';
  let sandboxFlipX = false;
  let sandboxRot = 0;
  let sandboxDragging = false;
  let sandboxPaintOp = null;
  const sandboxPendingCells = new Map();
  let sandboxMovingItem = null; // { kind: 'structure'|'mod', id, w, h, label }
  let sandboxGhost = null;      // { tx, ty, w, h, valid, label }

  // Dual Characters: Player (user-controlled) + Whale NPC (strictly autonomous!)
  const startPlayerPx = renderer ? renderer.tileCenterPx(renderer.SCENES.home.defaultPlayerTile) : { x: 264, y: 205 };
  const startNpcPx = renderer ? renderer.tileCenterPx(renderer.SCENES.home.defaultNpcTile) : { x: 136, y: 205 };

  const player = {
    x: startPlayerPx.x,
    y: startPlayerPx.y,
    facing: 'down',
    moving: false,
    visible: false,
    walkDist: 0,
    lastTrailDist: 0,
    trail: [],
    lastFacingChangeAt: 0,
    path: [],
    pendingAction: null,
    bubbleText: '',
    bubbleExpiresAt: 0,
    label: '萤光旅人',
  };

  const npc = {
    x: startNpcPx.x,
    y: startNpcPx.y,
    facing: 'down',
    moving: false,
    walkDist: 0,
    lastFacingChangeAt: 0,
    path: [],
    onPhone: false,
    phoneStartedAt: 0,
    phoneUntil: 0,
    bubbleText: '',
    bubbleExpiresAt: 0,
    activityState: 'idle',
    emoteText: '',
    visible: true,
    label: '鲸鱼娘',
  };

  const keysHeld = new Set();

  function clearHeldKeys() {
    keysHeld.clear();
  }

  function getSandboxModFootprint(mod) {
    if (!mod) return { w: 4, h: 4 };
    const placed = worldState?.sandbox?.mod_placements?.[mod.object_id];
    if (placed && Number.isFinite(placed.w) && Number.isFinite(placed.h)) {
      return { w: Math.max(2, Number(placed.w)), h: Math.max(2, Number(placed.h)) };
    }
    const pm = renderer?.PLOT_METADATA?.[mod.location];
    if (pm && Number.isFinite(pm.w) && Number.isFinite(pm.h)) {
      return { w: Math.max(2, Number(pm.w)), h: Math.max(2, Number(pm.h)) };
    }
    return { w: 4, h: 4 };
  }

  function syncSandboxModBlueprintOptions() {
    const group = byId('life-sandbox-mod-optgroup');
    const sel = byId('life-sandbox-blueprint');
    if (!group || !sel) return;
    group.textContent = '';
    const sbMods = objectsCatalog.filter((m) => (
      m && m.is_custom && m.enabled !== false && m.scene === 'sandbox'
      && !renderer?.PLOT_METADATA?.[m.location]?.anchored
    ));
    group.label = `🧩 Mod 设施 (${sbMods.length})`;
    group.hidden = sbMods.length === 0;
    for (const mod of sbMods) {
      const fp = getSandboxModFootprint(mod);
      const opt = document.createElement('option');
      opt.value = `mod:${mod.object_id}`;
      opt.textContent = `🧩 ${mod.name} (${fp.w}×${fp.h})`;
      group.append(opt);
    }
    if (String(sandboxBlueprint || '').startsWith('mod:')) {
      const exists = sbMods.some((m) => `mod:${m.object_id}` === sandboxBlueprint);
      if (!exists) {
        sandboxBlueprint = 'cottage';
        sel.value = 'cottage';
      } else {
        sel.value = sandboxBlueprint;
      }
    }
  }

  function getSandboxPlacementSpec(bpKey, flipX, rot) {
    const key = String(bpKey || 'cottage');
    if (key.startsWith('mod:')) {
      const modId = key.slice(4);
      const mod = objectsCatalog.find((m) => m?.is_custom && m.object_id === modId);
      const fp = getSandboxModFootprint(mod);
      return {
        bp: {
          w: fp.w,
          h: fp.h,
          label: mod?.name || modId,
          palette: mod?.palette_preset || 'sea_teal',
          category: 'mod',
          dir4: false,
        },
        isMod: true,
        modId,
        hasDir4: false,
        w: fp.w,
        h: fp.h,
        flipX: false,
        rot: 0,
      };
    }
    const bp = renderer?.SANDBOX_BLUEPRINTS?.[key] || { w: 4, h: 4, label: '山谷建筑', palette: 'warm_amber', category: 'building', dir4: true };
    const hasDir4 = Boolean(bp.dir4);
    const normRot = hasDir4 && [0, 90, 180, 270].includes(Number(rot)) ? Number(rot) : 0;
    const normFlip = hasDir4 ? false : Boolean(flipX);
    const swapFp = Boolean(bp.swapFootprint) && (normRot === 90 || normRot === 270);
    const w = swapFp ? bp.h : bp.w;
    const h = swapFp ? bp.w : bp.h;
    return { bp, isMod: false, modId: '', hasDir4, w, h, flipX: normFlip, rot: normRot };
  }

  function cycleSandboxOrientation() {
    const bp = renderer?.SANDBOX_BLUEPRINTS?.[sandboxBlueprint];
    const hasDir4 = Boolean(bp?.dir4);
    if (hasDir4) {
      sandboxFlipX = false;
      sandboxRot = (sandboxRot + 90) % 360;
    } else {
      sandboxRot = 0;
      sandboxFlipX = !sandboxFlipX;
    }
    if (sandboxGhost && sandboxTool === 'place') {
      const spec = getSandboxPlacementSpec(sandboxBlueprint, sandboxFlipX, sandboxRot);
      sandboxGhost = {
        ...sandboxGhost,
        w: spec.w,
        h: spec.h,
        flipX: spec.flipX,
        rot: spec.rot,
        blueprint: sandboxBlueprint,
        valid: canPlaceSandboxRect(sandboxGhost.tx, sandboxGhost.ty, spec.w, spec.h),
      };
    }
    syncSandboxBarUi();
    renderAllCanvases();
  }

  function formatRelTs(ts) {
    const val = Number(ts) || 0;
    if (!val) return '';
    const d = new Date(val * 1000);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function locLabel(locKey) {
    if (LOC_META[locKey]) return LOC_META[locKey];
    const key = String(locKey || '');
    if (key.startsWith('plot:')) {
      const mod = objectsCatalog.find((o) => o?.is_custom && o.location === key);
      if (mod?.name) return `${SCENE_TITLES[mod.scene] || '山谷自由领地'} · ${mod.name}`;
      return `山谷自由领地 · 扩展地块 (${key.slice(5)})`;
    }
    return key || '温馨小屋';
  }

  function syncSandboxBarUi() {
    const bar = byId('life-sandbox-bar');
    const toggleBtn = byId('life-sandbox-build-toggle');
    const palette = byId('life-sandbox-palette');
    const hintEl = byId('life-town-controls-hint');
    const inSandbox = viewScene === 'sandbox';
    if (!inSandbox && sandboxBuildMode) {
      sandboxBuildMode = false;
      sandboxMovingItem = null;
      sandboxGhost = null;
      sandboxDragging = false;
    }
    if (bar) bar.hidden = !inSandbox;
    if (toggleBtn) {
      toggleBtn.classList.toggle('is-active', sandboxBuildMode);
      toggleBtn.textContent = sandboxBuildMode ? '✅ 退出建造' : '🔨 建造模式';
    }
    const zoomBtn = byId('life-sandbox-zoom-btn');
    if (zoomBtn) {
      zoomBtn.textContent = sandboxBuildZoom < 1.7 ? '🔎 近景细节' : '🔍 俯瞰全谷';
    }
    const rotBtn = byId('life-sandbox-rotate-btn');
    if (rotBtn) {
      const spec = getSandboxPlacementSpec(sandboxBlueprint, sandboxFlipX, sandboxRot);
      let orientText = '🔄 正面 (R)';
      if (spec.hasDir4) {
        orientText = spec.rot === 90
          ? '🔄 朝东 (R)'
          : (spec.rot === 180 ? '🔄 朝北 (R)' : (spec.rot === 270 ? '🔄 朝西 (R)' : '🔄 朝南 (R)'));
      } else {
        orientText = spec.flipX ? '🔄 镜像 (R)' : '🔄 正面 (R)';
      }
      rotBtn.textContent = orientText;
      rotBtn.classList.toggle('is-active', spec.flipX || spec.rot !== 0);
    }
    if (palette) palette.hidden = !sandboxBuildMode;
    document.querySelectorAll('[data-sb-tool]').forEach((el) => {
      el.classList.toggle('is-active', el.getAttribute('data-sb-tool') === sandboxTool);
    });
    if (hintEl) {
      hintEl.classList.toggle('is-build-mode', inSandbox && sandboxBuildMode);
      if (inSandbox && sandboxBuildMode) {
        if (sandboxTool === 'move') {
          hintEl.textContent = sandboxMovingItem
            ? `正在挪动「${sandboxMovingItem.label}」· 点击绿色空地放下（右键或 ESC 取消）`
            : '建造模式 · 点击任意山谷建筑或设施 Mod 即可挪动位置';
        } else if (sandboxTool === 'place') {
          hintEl.textContent = '建造模式 · 按 R 翻转/旋转朝向 · 滚轮缩放俯瞰全谷 · 单击绿色空地放下';
        } else if (sandboxTool === 'remove') {
          hintEl.textContent = '建造模式 · 点击已有自建建筑或摆件即可收起拆除（滚轮可缩放视野）';
        } else {
          hintEl.textContent = '建造模式 · 左键按住拖动自由铺路/围栏/荷花池 · 滚轮缩放视野 · WASD 漫游';
        }
      } else if (viewMode === 'visit') {
        hintEl.textContent = '提灯串门模式 · WASD 移动 (Shift 加速) · 点击地板或建筑走近互动 · 点「结束串门」回到生态瓶视角';
      } else {
        hintEl.textContent = '生态瓶视角 · 拖拽/WASD 漫游镜头 · 点击角色或建筑直接互动 · 点「🏮 提灯串门」可化身旅人漫步';
      }
    }
  }

  function showSelfFeedback(text, durationMs = 4000) {
    const clean = String(text || '').trim();
    if (!clean) return;
    if (viewMode === 'visit' && player.visible) {
      showBubble(player, clean, durationMs);
      return;
    }
    const toast = byId('life-town-toast');
    if (!toast) return;
    toast.textContent = clean;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      toast.hidden = true;
    }, Math.max(1800, Number(durationMs) || 3600));
  }

  function syncViewModeUi() {
    const visitBtn = byId('life-town-visit-btn');
    const followBtn = byId('life-town-follow-btn');
    const isVisit = viewMode === 'visit';
    if (visitBtn) {
      visitBtn.classList.toggle('is-active', isVisit);
      visitBtn.setAttribute('aria-pressed', isVisit ? 'true' : 'false');
      visitBtn.textContent = isVisit ? '✨ 结束串门' : '🏮 提灯串门';
    }
    if (followBtn) {
      followBtn.hidden = isVisit;
      followBtn.classList.toggle('is-active', !isVisit && terrariumFollowNpc);
      followBtn.setAttribute('aria-pressed', (!isVisit && terrariumFollowNpc) ? 'true' : 'false');
      followBtn.textContent = npc.visible ? `🎯 追踪${currentPersonaName}` : `🎯 寻访${currentPersonaName}`;
    }
    syncSandboxBarUi();
  }

  function findNearestWalkableTile(sceneId, startTx, startTy) {
    if (!renderer) return [startTx, startTy];
    const def = renderer.SCENES[sceneId] || renderer.SCENES.home;
    const grid = renderer.getWalkGrid ? renderer.getWalkGrid(sceneId, worldState, objectsCatalog) : renderer.WALK_GRIDS[sceneId];
    const clampX = (x) => Math.max(0, Math.min(def.cols - 1, Math.round(x)));
    const clampY = (y) => Math.max(0, Math.min(def.rows - 1, Math.round(y)));
    const cx = clampX(startTx);
    const cy = clampY(startTy);
    if (grid?.[cy]?.[cx] === 1) return [cx, cy];
    for (let r = 1; r <= 7; r += 1) {
      for (let dy = -r; dy <= r; dy += 1) {
        for (let dx = -r; dx <= r; dx += 1) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = clampX(cx + dx);
          const ny = clampY(cy + dy);
          if (grid?.[ny]?.[nx] === 1) return [nx, ny];
        }
      }
    }
    return def.doorTile || [cx, cy];
  }

  function setViewMode(nextMode) {
    const target = nextMode === 'visit' ? 'visit' : 'terrarium';
    if (target === viewMode) {
      syncViewModeUi();
      return;
    }
    closePopovers();
    keysHeld.clear();
    if (target === 'visit') {
      const def = renderer?.SCENES[viewScene] || renderer?.SCENES.home;
      let spawnTile = def?.doorTile || [12, 12];
      if (renderer && lastCamera) {
        const midTx = Math.floor((lastCamera.camX + lastCamera.viewW / 2) / renderer.TILE);
        const midTy = Math.floor((lastCamera.camY + lastCamera.viewH / 2) / renderer.TILE);
        spawnTile = findNearestWalkableTile(viewScene, midTx, midTy);
      }
      const pos = renderer ? renderer.tileCenterPx(spawnTile) : { x: player.x, y: player.y };
      player.x = pos.x;
      player.y = pos.y;
      player.facing = 'down';
      player.moving = false;
      player.path = [];
      player.pendingAction = null;
      player.trail = [];
      player.lastTrailDist = player.walkDist || 0;
      player.visible = true;
      visitorFx = { phase: 'spawn', x: pos.x, y: pos.y, startedAt: Date.now(), durationMs: 650 };
      viewMode = 'visit';
      showBubble(player, '萤光凝聚完成，提灯来小镇逛逛~', 3400);
    } else {
      player.path = [];
      player.pendingAction = null;
      player.moving = false;
      player.bubbleText = '';
      terrariumFollowNpc = false;
      terrariumCamTarget.x = player.x;
      terrariumCamTarget.y = player.y;
      terrariumCamTarget.scene = viewScene;
      visitorFx = { phase: 'despawn', x: player.x, y: player.y, startedAt: Date.now(), durationMs: 550 };
      viewMode = 'terrarium';
      showSelfFeedback('已化作萤光散去 · 切回纯净桌面生态瓶视角', 2800);
    }
    syncViewModeUi();
    renderAllCanvases();
  }

  function toggleVisitMode() {
    setViewMode(viewMode === 'visit' ? 'terrarium' : 'visit');
  }

  function canPlaceSandboxRect(tx, ty, w, h, skipId = '') {
    const b = renderer?.SANDBOX_BOUNDS || { x0: 4, x1: 55, y0: 9, y1: 35 };
    if (tx < b.x0 || ty < b.y0 || tx + w - 1 > b.x1 || ty + h > b.y1) return false;
    for (let x = tx; x < tx + w; x += 1) {
      for (let y = ty; y <= ty + h; y += 1) {
        if (x <= 6 && y >= 14 && y <= 18) return false; // Protected West Archway Entrance!
      }
    }
    const sb = worldState?.sandbox || {};
    for (const s of sb.structures || []) {
      if (s.sid === skipId) continue;
      if (tx < s.tx + s.w && tx + w > s.tx && ty < s.ty + s.h + 1 && ty + h + 1 > s.ty) return false;
    }
    const dynLayout = renderer?.resolveDynamicPlotLayout?.(objectsCatalog, 'sandbox', sb);
    for (const d of dynLayout?.dynamicObjects || []) {
      if (d.modId === skipId) continue;
      if (tx < d.tx + d.w && tx + w > d.tx && ty < d.ty + d.h + 1 && ty + h + 1 > d.ty) return false;
    }
    return true;
  }

  async function runSandboxOp(op, payload) {
    const res = await window.whaleApp.lifeWorldSandboxOp?.({
      personaId: currentPersonaId,
      op,
      payload,
    });
    if (res?.ok && res.state) {
      applyWorldState(res.state);
      if (res.summary) showSelfFeedback(res.summary, 3800);
      return true;
    }
    if (res?.error) showSelfFeedback(res.error, 3800);
    return false;
  }

  function applyOptimisticSandboxCell(tx, ty) {
    const b = renderer?.SANDBOX_BOUNDS || { x0: 4, x1: 55, y0: 9, y1: 35 };
    if (tx < b.x0 || ty < b.y0 || tx > b.x1 || ty > b.y1) return;
    if (!worldState) return;
    if (!worldState.sandbox) worldState.sandbox = { preset: 'wild_valley', tiles: {}, fences: {}, structures: [], mod_placements: {} };
    const sb = worldState.sandbox;
    const key = `${tx},${ty}`;
    if (sandboxTool.startsWith('tile:')) {
      const tileKind = sandboxTool.slice(5);
      if (tileKind === 'pond' && tx <= 6 && ty >= 14 && ty <= 18) return;
      sb.tiles[key] = tileKind;
      sandboxPaintOp = { op: 'paint_tiles', keyName: 'tile', val: tileKind };
      sandboxPendingCells.set(key, [tx, ty]);
    } else if (sandboxTool.startsWith('fence:')) {
      const style = sandboxTool.slice(6);
      if (tx <= 6 && ty >= 14 && ty <= 18) return;
      sb.fences[key] = style;
      sandboxPaintOp = { op: 'paint_fences', keyName: 'style', val: style };
      sandboxPendingCells.set(key, [tx, ty]);
    } else if (sandboxTool === 'erase') {
      if (sb.fences && sb.fences[key]) {
        delete sb.fences[key];
        sandboxPaintOp = { op: 'paint_fences', keyName: 'style', val: 'none' };
        sandboxPendingCells.set(key, [tx, ty]);
      } else if (sb.tiles && sb.tiles[key]) {
        delete sb.tiles[key];
        sandboxPaintOp = { op: 'paint_tiles', keyName: 'tile', val: 'grass' };
        sandboxPendingCells.set(key, [tx, ty]);
      }
    }
    renderAllCanvases();
  }

  function flushSandboxPaint() {
    sandboxDragging = false;
    if (!sandboxPendingCells.size || !sandboxPaintOp) return;
    const cells = Array.from(sandboxPendingCells.values());
    const meta = sandboxPaintOp;
    sandboxPendingCells.clear();
    sandboxPaintOp = null;
    void runSandboxOp(meta.op, { cells, [meta.keyName]: meta.val });
  }

  function openSandboxPresetPopover() {
    openGenericObjectPopover('切换山谷自由领地布局模板', [
      { label: '🌿 荒野初开（小木屋 + 留白草坡）', primary: true, onClick: () => void runSandboxOp('apply_preset', { preset: 'wild_valley' }) },
      { label: '🌾 田园牧歌（风车 + 育苗棚 + 石板大道）', onClick: () => void runSandboxOp('apply_preset', { preset: 'pastoral_farm' }) },
      { label: '♨️ 森系温泉庭院（木栈道 + 露天温泉 + 凉亭）', onClick: () => void runSandboxOp('apply_preset', { preset: 'forest_onsen' }) },
      { label: '✨ 纯净草坡空画布（一键平整从零创作）', onClick: () => void runSandboxOp('apply_preset', { preset: 'blank_meadow' }) },
    ], '套用后仍可随时自由手绘道路、围栏与挪动建筑');
  }

  function openFerryExpansionPopover() {
    openGenericObjectPopover('南湾扩展渡口 · 世界航线牌', [
      { label: '🏘️ 溪畔慢街（水鸟广场 · 咖啡馆 · 邮局 · 唱片亭）', primary: viewScene !== 'town', onClick: () => switchScene('town', '靠岸抵达 · 溪畔慢街', [33, 31]) },
      { label: '🌿 东郊 · 山谷自由领地（自由建造沙盒 & Mod 区）', primary: viewScene === 'town', onClick: () => switchScene('sandbox', '穿过东门 · 山谷自由领地', [3, 16]) },
      { label: '🏮 西桥 · 河西灯塔半岛（观星露台 · 钓鱼栈桥）', onClick: () => switchScene('west_peninsula', '跨过木桥 · 河西灯塔半岛', [28, 12]) },
      { label: '🏠 回到温馨栖隅公寓', onClick: () => switchScene('home', `推门回到${currentPersonaName}的温馨公寓`, [23, 26]) },
    ], '标准多图 Portal 协议已就绪：未来第三方扩图 Mod（map.json）将自动挂接为这里的新航线！');
  }

  function isTownMode() {
    return document.body.classList.contains('life-town-mode');
  }

  function isDrawerOpen() {
    const drawer = byId('life-world-drawer');
    return Boolean(drawer && !drawer.hidden && drawer.classList.contains('is-open'));
  }

  function hasOpenModal() {
    return Boolean(
      !byId('life-shop-panel')?.hidden
      || !byId('life-mod-panel')?.hidden
      || !byId('life-desk-panel')?.hidden
      || !byId('life-weather-panel')?.hidden
      || !byId('life-greenhouse-panel')?.hidden
      || !byId('life-bottles-panel')?.hidden
      || !byId('life-polaroid-panel')?.hidden
      || !byId('life-teashop-panel')?.hidden
      || !byId('life-neighbor-chat-panel')?.hidden
      || !byId('life-vinyl-dj-panel')?.hidden
      || !byId('life-vinyl-shop-panel')?.hidden
      || !byId('life-library-panel')?.hidden,
    );
  }

  function showBubble(actor, text, durationMs = BUBBLE_TTL_MS) {
    const clean = String(text || '').trim();
    if (!clean) return;
    actor.bubbleText = clean;
    actor.bubbleExpiresAt = Date.now() + durationMs;
  }

  function closeAllModals() {
    stopDjPollTimer();
    for (const id of [
      'life-shop-panel',
      'life-mod-panel',
      'life-desk-panel',
      'life-weather-panel',
      'life-greenhouse-panel',
      'life-bottles-panel',
      'life-polaroid-panel',
      'life-teashop-panel',
      'life-neighbor-chat-panel',
      'life-vinyl-dj-panel',
      'life-vinyl-shop-panel',
      'life-library-panel',
    ]) {
      const el = byId(id);
      if (el) el.hidden = true;
    }
    stopSkinPreviewLoop();
  }

  function closePopovers() {
    const pop = byId('life-town-popover');
    if (pop) {
      pop.hidden = true;
      pop.classList.remove('is-neighbor-card');
    }
    const toolboxPop = byId('life-town-toolbox-popover');
    if (toolboxPop) toolboxPop.hidden = true;
    byId('life-town-toolbox-btn')?.setAttribute('aria-expanded', 'false');
    const themePop = byId('life-town-theme-popover');
    if (themePop) themePop.hidden = true;
    byId('life-town-theme-btn')?.setAttribute('aria-expanded', 'false');
    const audioPop = byId('life-town-audio-popover');
    if (audioPop) audioPop.hidden = true;
    byId('life-town-audio-btn')?.setAttribute('aria-expanded', 'false');
    const tip = byId('life-town-tooltip');
    if (tip) tip.hidden = true;
  }

  function buildTransitionSub() {
    const w = worldState?.weather || {};
    const tz = w.timezone || weatherLocation?.timezone || '';
    const tInfo = renderer ? renderer.localTimeForTimezone(tz) : { hhmm: '12:00' };
    const sky = renderer ? renderer.skyState(w) : { label: '' };
    const cityPart = w.city || weatherLocation?.city || '';
    const temp = w.temp_c != null ? ` ${w.temp_c}℃` : '';
    const wText = w.label ? `${cityPart ? `${cityPart} ` : ''}${w.label}${temp}` : '微风宜人';
    return `${tInfo.hhmm}${sky.label ? ` ${sky.label}` : ''} · ${wText}`;
  }

  function walkActorToTile(actor, sceneId, goalTile, pendingAction) {
    if (!renderer) {
      if (pendingAction) void runPlayerArrival(pendingAction);
      return;
    }
    const def = renderer.SCENES[sceneId] || renderer.SCENES.home;
    const curTile = [
      Math.max(0, Math.min(def.cols - 1, Math.floor(actor.x / renderer.TILE))),
      Math.max(0, Math.min(def.rows - 1, Math.floor(actor.y / renderer.TILE))),
    ];
    const rawPath = renderer.findGridPath(sceneId, curTile, goalTile, worldState, objectsCatalog);
    actor.path = renderer.smoothGridPath
      ? renderer.smoothGridPath(sceneId, curTile, rawPath, worldState, objectsCatalog)
      : rawPath;
    if (actor === player) {
      player.pendingAction = pendingAction || null;
      if (!actor.path.length && player.pendingAction) {
        const act = player.pendingAction;
        player.pendingAction = null;
        void runPlayerArrival(act);
      }
    } else {
      actor.onPathComplete = typeof pendingAction === 'function' ? pendingAction : null;
      if (!actor.path.length && actor.onPathComplete) {
        const cb = actor.onPathComplete;
        actor.onPathComplete = null;
        cb();
      }
    }
  }

  function switchScene(targetScene, bannerTitle, arrivalTile = null) {
    const next = normScene(targetScene, 'home');
    if (!renderer) {
      viewScene = next;
      updateHudSceneButtons();
      syncSandboxBarUi();
      syncAmbientAudioContext();
      return;
    }
    closeAllModals();
    closePopovers();
    clearHeldKeys();
    const doSwap = () => {
      viewScene = next;
      const def = renderer.SCENES[next] || renderer.SCENES.home;
      let spawnTile = Array.isArray(arrivalTile) ? arrivalTile : def.doorTile;
      const grid = renderer.getWalkGrid ? renderer.getWalkGrid(next, worldState, objectsCatalog) : renderer.WALK_GRIDS?.[next];
      if (grid && (!grid[spawnTile[1]] || grid[spawnTile[1]][spawnTile[0]] !== 1)) {
        // Guard against spawning inside a doorway collision rect (e.g. teashop/library door)
        const fallback = def.doorTile || def.defaultPlayerTile || [1, 1];
        if (grid[fallback[1]]?.[fallback[0]] === 1) {
          spawnTile = fallback;
        } else {
          let best = fallback;
          let bestDist = Infinity;
          for (let gy = 0; gy < grid.length; gy += 1) {
            for (let gx = 0; gx < (grid[gy]?.length || 0); gx += 1) {
              if (grid[gy][gx] !== 1) continue;
              const d = Math.hypot(gx - spawnTile[0], gy - spawnTile[1]);
              if (d < bestDist) {
                bestDist = d;
                best = [gx, gy];
              }
            }
          }
          spawnTile = best;
        }
      }
      const pPos = renderer.tileCenterPx(spawnTile);
      player.x = pPos.x;
      player.y = pPos.y;
      player.facing = next === 'town' ? 'down' : (next === 'sandbox' ? 'right' : (next === 'west_peninsula' ? 'left' : 'up'));
      player.path = [];
      player.moving = false;
      player.pendingAction = null;
      player.trail = [];
      player.lastTrailDist = player.walkDist || 0;
      player.visible = viewMode === 'visit';
      visitorFx = viewMode === 'visit'
        ? { phase: 'spawn', x: pPos.x, y: pPos.y, startedAt: Date.now(), durationMs: 550 }
        : null;
      smoothCam.scene = '';
      smoothCam.x = NaN;
      smoothCam.y = NaN;

      syncNpcPositionForScene(true);
      syncNeighborsFromState(true);
      terrariumFollowNpc = npc.visible;
      terrariumCamTarget.scene = next;
      if (npc.visible) {
        terrariumCamTarget.x = npc.x;
        terrariumCamTarget.y = npc.y;
      } else {
        const focusPx = Array.isArray(arrivalTile)
          ? pPos
          : { x: (def.cols * renderer.TILE) / 2, y: (def.rows * renderer.TILE) / 2 };
        terrariumCamTarget.x = focusPx.x;
        terrariumCamTarget.y = focusPx.y;
      }
      hoverObj = null;
      hoverNpc = false;
      hoverNeighbor = null;
      hoverOfflineTrace = null;
      pruneTownMemory();
      updateHudSceneButtons();
      syncViewModeUi();
      renderAllCanvases();
      if (next === 'library') {
        void ensureLibraryData(false);
      }
      syncAmbientAudioContext();
    };

    if (isTownMode()) {
      const enteringShop = next === 'teashop' || next === 'library' || next === 'vinyl_room';
      const leavingShop = (viewScene === 'teashop' || viewScene === 'library' || viewScene === 'vinyl_room') && next === 'town';
      if (enteringShop || leavingShop) playDoorChime(enteringShop);
      const defaultTitles = {
        home: `推门回到${currentPersonaName}的温馨公寓`,
        town: '步入溪畔慢街 · 水鸟喷泉与慢生活城镇',
        sandbox: '穿过东门拱门 · 来到山谷自由领地',
        west_peninsula: '跨过拱形木桥 · 步入河西灯塔半岛',
        teashop: '叮铃~ 推门进入 Qwen 大小姐奶茶甜品店',
        library: '叮铃~ 推门进入 Claude 溪畔图书馆',
        vinyl_room: '叮铃~ 推门进入 Grok 黑胶电台屋（ON AIR）',
      };
      const title = bannerTitle || defaultTitles[next] || SCENE_TITLES[next];
      renderer.startTransition(title, buildTransitionSub(), doSwap);
    } else {
      doSwap();
    }
  }

  const LIVING_PATROL_ANCHORS = {
    teashop: {
      qwen: [
        { tile: [4, 5], facing: 'down', holdProp: true, lines: ['手摇桂花乌龙，甜度刚好~', '刚熬好的黑糖波霸热腾腾的', '哼，今天这杯奶盖拉花堪称完美'] },
        { tile: [14, 9], facing: 'right', holdProp: true, lines: ['顺手整理一下丝绒卡座的茶点~', '这块草莓千层切得真齐整'] },
        { tile: [12, 6], facing: 'up', holdProp: false, lines: ['看看窗外天气，待会儿会不会有人避雨呢', '街角人来人往的，真热闹'] },
      ],
      guest: [
        { tile: [14, 9], facing: 'right', holdProp: true },
        { tile: [12, 6], facing: 'up', holdProp: false },
        { tile: [6, 10], facing: 'up', holdProp: true },
        { tile: [14, 11], facing: 'right', holdProp: false },
      ],
    },
    library: {
      claude: [
        { tile: [4, 6], facing: 'down', holdProp: true, lines: ['正在整理本周的栖隅编年史札记…', '这批旧书的批注很值得一读'] },
        { tile: [3, 6], facing: 'up', holdProp: true, lines: ['核对一下工坊档案架的编号'] },
        { tile: [8, 6], facing: 'up', holdProp: true, lines: ['记忆典藏架又添了几册新笔记'] },
        { tile: [12, 6], facing: 'up', holdProp: false, lines: ['听着窗外的风声，思绪反而更清晰了'] },
        { tile: [15, 8], facing: 'right', holdProp: false, lines: ['小橘今天睡得很安稳呢'] },
      ],
      guest: [
        { tile: [15, 6], facing: 'up', holdProp: true },
        { tile: [12, 6], facing: 'up', holdProp: false },
        { tile: [15, 8], facing: 'right', holdProp: false },
        { tile: [8, 8], facing: 'left', holdProp: true },
      ],
    },
    vinyl_room: {
      grok: [
        { tile: [4, 10], facing: 'down', holdProp: true, lines: ['ON AIR！今晚电台歌单我亲自把关~', '双唱盘转速刚好，想切电脑里的歌直接点台子！', '哼，这盘黑胶底噪比外面的热搜顺耳多了'] },
        { tile: [5, 9], facing: 'up', holdProp: false, lines: ['刚调完舞台电吉他音色，来扫两下试试？'] },
        { tile: [18, 9], facing: 'up', holdProp: true, lines: ['唱片柜新进了好几张白噪音黑胶，随便挑！'] },
      ],
      guest: [
        { tile: [14, 8], facing: 'right', holdProp: false },
        { tile: [18, 11], facing: 'down', holdProp: false },
        { tile: [12, 6], facing: 'up', holdProp: false },
        { tile: [5, 9], facing: 'up', holdProp: false },
      ],
    },
    home: {
      visitor: [
        { tile: [16, 20], facing: 'down', holdProp: true },
        { tile: [20, 8], facing: 'up', holdProp: false },
        { tile: [24, 10], facing: 'up', holdProp: false },
        { tile: [24, 21], facing: 'up', holdProp: true },
      ],
      npc: [
        { tile: [16, 20], facing: 'down' },
        { tile: [20, 8], facing: 'up' },
        { tile: [24, 10], facing: 'up' },
        { tile: [38, 12], facing: 'up' },
        { tile: [39, 25], facing: 'down' },
      ],
    },
  };

  const HOME_DROPIN_GREETINGS = {
    qwen: {
      enter: '叮咚~ 顺路提了两杯热奶茶来公寓串门！',
      leave: '茶喝完啦，我先回奶茶店看看去，有空再来玩~',
      lines: ['这间公寓的胡桃木配色还挺舒服嘛', '阳光花房看出去的景色真不错~'],
    },
    claude: {
      enter: '打扰啦，带了本新书来阳光花房借点光~',
      leave: '时间差不多了，我先回图书馆整理书目，回头见。',
      lines: ['飘窗边光线柔和，很适合静静翻几页书', '花房里的绿植养得很有生机呢'],
    },
    grok: {
      enter: '哟，我来蹭个沙发顺便汇报今日热搜大瓜！',
      leave: '行，我去黑胶电台继续吃瓜了，拜拜~',
      lines: ['你们公寓这沙发比电台亭舒服多了！', '刚才路过广场又看到个离谱热搜哈哈'],
    },
  };

  const homeLocalDropIn = {
    enteredHomeAt: 0,
    nextTryAt: 0,
    visitorId: '',
    leaveAt: 0,
    leaving: false,
  };

  function actorCurrentTile(actor) {
    if (!renderer || !actor) return null;
    return [Math.floor(actor.x / renderer.TILE), Math.floor(actor.y / renderer.TILE)];
  }

  function getOccupiedTileSet(sceneId, excludeActor = null) {
    const occ = new Set();
    const addActor = (a) => {
      if (!a || a === excludeActor || a.visible === false) return;
      const t = actorCurrentTile(a);
      if (t) occ.add(`${t[0]},${t[1]}`);
      if (Array.isArray(a.path) && a.path.length) {
        const dst = a.path[a.path.length - 1];
        if (Array.isArray(dst)) occ.add(`${dst[0]},${dst[1]}`);
      }
    };
    if (sceneId === viewScene) {
      addActor(player);
      addActor(npc);
    }
    for (const nb of neighborActors.values()) {
      if (nb.scene === sceneId && !nb.pendingWalkIn) addActor(nb);
    }
    return occ;
  }

  function pickFreeTileNear(sceneId, desiredTile, excludeActor = null) {
    const base = findNearestWalkableTile(sceneId, desiredTile[0], desiredTile[1]);
    const occ = getOccupiedTileSet(sceneId, excludeActor);
    if (!occ.has(`${base[0]},${base[1]}`)) return base;
    const grid = renderer?.getWalkGrid
      ? renderer.getWalkGrid(sceneId, worldState, objectsCatalog)
      : renderer?.WALK_GRIDS?.[sceneId];
    if (!grid) return base;
    const rows = grid.length;
    const cols = grid[0]?.length || 0;
    for (let r = 1; r <= 3; r += 1) {
      for (let dy = -r; dy <= r; dy += 1) {
        for (let dx = -r; dx <= r; dx += 1) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = base[0] + dx;
          const ny = base[1] + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          if (grid[ny][nx] !== 1) continue;
          if (!occ.has(`${nx},${ny}`)) return [nx, ny];
        }
      }
    }
    return base;
  }

  function pickPatrolListForNeighbor(sceneId, nid) {
    if (sceneId === 'teashop') {
      return nid === 'qwen' ? LIVING_PATROL_ANCHORS.teashop.qwen : LIVING_PATROL_ANCHORS.teashop.guest;
    }
    if (sceneId === 'library') {
      return nid === 'claude' ? LIVING_PATROL_ANCHORS.library.claude : LIVING_PATROL_ANCHORS.library.guest;
    }
    if (sceneId === 'vinyl_room') {
      return nid === 'grok' ? LIVING_PATROL_ANCHORS.vinyl_room.grok : LIVING_PATROL_ANCHORS.vinyl_room.guest;
    }
    if (sceneId === 'home') {
      return LIVING_PATROL_ANCHORS.home.visitor;
    }
    return null;
  }

  function syncNpcPositionForScene(snapImmediate) {
    if (!renderer) return;
    const effScene = getEffectiveNpcScene(worldState);
    const inTeashop = viewScene === 'teashop' && effScene === 'teashop';
    const inLibrary = viewScene === 'library' && effScene === 'library';
    const inVinylRoom = viewScene === 'vinyl_room' && effScene === 'vinyl_room';
    npc.visible = effScene === viewScene;
    if (!npc.visible) {
      npc.path = [];
      npc.moving = false;
      return;
    }
    const rawSpot = inTeashop
      ? [13, 9]
      : (inLibrary
        ? [10, 10]
        : (inVinylRoom ? [14, 8] : renderer.resolveSpotForLocation(viewScene, worldState?.location, objectsCatalog, worldState)));
    const spot = pickFreeTileNear(viewScene, rawSpot, npc);
    if (snapImmediate) {
      const pos = renderer.tileCenterPx(spot);
      npc.x = pos.x;
      npc.y = pos.y;
      npc.path = [];
      npc.moving = false;
      npc.nextPatrolAt = Date.now() + 20000 + Math.random() * 14000;
    } else {
      npc.onPhone = false;
      walkActorToTile(npc, viewScene, spot, null);
    }
  }

  function syncNeighborsFromState(snapImmediate = false) {
    if (!renderer) return;
    const now = Date.now();
    if (snapImmediate) {
      if (viewScene === 'home') {
        homeLocalDropIn.enteredHomeAt = now;
        homeLocalDropIn.nextTryAt = now + 28000 + Math.random() * 16000;
      } else {
        homeLocalDropIn.visitorId = '';
        homeLocalDropIn.leaving = false;
      }
    }
    const rows = Array.isArray(worldState?.neighbors) ? worldState.neighbors : [];
    const seen = new Set();
    for (const row of rows) {
      if (!row || !row.id) continue;
      const nid = String(row.id);
      seen.add(nid);
      let nbScene = normScene(row.scene, 'town');
      let effectiveLoc = String(row.location || 'town:cafe');
      let inCurrentInterior = false;
      let shouldWalkInFromDoor = false;
      let walkInDoorTile = null;
      let walkInLine = '';

      const naturallyInTeashop = row.interior_scene === 'teashop' || effectiveLoc === 'town:cafe' || nbScene === 'teashop';
      const naturallyInLibrary = row.interior_scene === 'library' || effectiveLoc === 'town:bookstore' || nbScene === 'library';
      const naturallyInVinyl = row.interior_scene === 'vinyl_room' || effectiveLoc === 'town:vinyl_kiosk' || nbScene === 'vinyl_room';
      const isLocalHomeGuest = viewScene === 'home' && homeLocalDropIn.visitorId === nid && !row.in_theater;

      if (viewScene === 'teashop' && (nid === 'qwen' || naturallyInTeashop)) {
        nbScene = 'teashop';
        effectiveLoc = nid === 'qwen' ? 'teashop:bar_inside' : 'teashop:booths';
        inCurrentInterior = true;
        if (nid === 'qwen' && !naturallyInTeashop && !row.in_theater) {
          shouldWalkInFromDoor = true;
          walkInDoorTile = renderer.SCENES.teashop.doorTile;
          walkInLine = '听见风铃响了~ 刚去街上逛了圈，今天想喝点什么？';
        }
      } else if (viewScene === 'library' && (nid === 'claude' || naturallyInLibrary)) {
        nbScene = 'library';
        effectiveLoc = nid === 'claude' ? 'library:librarian_seat' : 'library:shelf_chronicle';
        inCurrentInterior = true;
        if (nid === 'claude' && !naturallyInLibrary && !row.in_theater) {
          shouldWalkInFromDoor = true;
          walkInDoorTile = renderer.SCENES.library.doorTile;
          walkInLine = '抱歉久等，刚去外面透了口气，请随便看书~';
        }
      } else if (viewScene === 'vinyl_room' && (nid === 'grok' || naturallyInVinyl)) {
        nbScene = 'vinyl_room';
        effectiveLoc = nid === 'grok' ? 'vinyl:dj_booth' : 'vinyl:lounge';
        inCurrentInterior = true;
        if (nid === 'grok' && !naturallyInVinyl && !row.in_theater) {
          shouldWalkInFromDoor = true;
          walkInDoorTile = renderer.SCENES.vinyl_room.doorTile;
          walkInLine = '哟，终于推门进来了？DJ 台已经热好管，随便挑黑胶！';
        }
      } else if (isLocalHomeGuest) {
        nbScene = 'home';
        effectiveLoc = nid === 'claude' ? 'home:window' : 'home:sofa';
        inCurrentInterior = true;
      } else if (!row.in_theater && naturallyInTeashop) {
        nbScene = 'teashop';
      } else if (!row.in_theater && naturallyInLibrary) {
        nbScene = 'library';
      } else if (!row.in_theater && naturallyInVinyl) {
        nbScene = 'vinyl_room';
      }

      const baseSpot = renderer.resolveSpotForLocation(nbScene, effectiveLoc, objectsCatalog, worldState);
      const existingActor = neighborActors.get(nid);
      const isNew = !existingActor;
      const desiredSpot = row.in_theater
        ? [baseSpot[0] + (THEATER_SPOT_OFFSETS[nid]?.[0] || 0), baseSpot[1] + (THEATER_SPOT_OFFSETS[nid]?.[1] || 0)]
        : baseSpot;
      const targetTile = pickFreeTileNear(nbScene, desiredSpot, existingActor || null);
      const targetPx = renderer.tileCenterPx(targetTile);

      let actor = existingActor;
      if (!actor) {
        actor = {
          id: nid,
          label: String(row.name || nid),
          name: String(row.name || nid),
          title: String(row.title || ''),
          spriteKey: String(row.sprite_key || nid),
          propIcon: String(row.prop_icon || ''),
          accent: String(row.accent || '#f59e0b'),
          tagBg: NEIGHBOR_TAG_BG[nid] || 'rgba(30, 41, 59, 0.84)',
          scene: nbScene,
          location: effectiveLoc,
          homeAnchorTile: targetTile,
          statusText: String(row.status_text || ''),
          holdingProp: Boolean(row.holding_prop || inCurrentInterior),
          inTheater: Boolean(row.in_theater),
          noveltyTarget: row.novelty_target || null,
          x: targetPx.x,
          y: targetPx.y,
          facing: 'down',
          targetFacing: 'down',
          moving: false,
          walkDist: 0,
          lastFacingChangeAt: 0,
          path: [],
          bubbleText: '',
          bubbleExpiresAt: 0,
          emoteText: '',
          patrolIdx: 0,
          nextPatrolAt: now + 14000 + Math.random() * 14000,
          pendingWalkIn: null,
          visible: nbScene === viewScene,
        };
        neighborActors.set(nid, actor);
      } else {
        const sceneChanged = actor.scene !== nbScene;
        const movedSpot = sceneChanged || actor.location !== effectiveLoc;
        actor.label = String(row.name || nid);
        actor.name = String(row.name || nid);
        actor.title = String(row.title || '');
        actor.propIcon = String(row.prop_icon || actor.propIcon);
        actor.accent = String(row.accent || actor.accent);
        actor.statusText = String(row.status_text || '');
        actor.holdingProp = Boolean(row.holding_prop || inCurrentInterior);
        actor.inTheater = Boolean(row.in_theater);
        actor.noveltyTarget = row.novelty_target || null;
        actor.location = effectiveLoc;
        actor.homeAnchorTile = targetTile;

        if (sceneChanged || snapImmediate || isNew) {
          actor.scene = nbScene;
          actor.path = [];
          actor.moving = false;
          actor.pendingWalkIn = null;
          if (shouldWalkInFromDoor && walkInDoorTile) {
            const doorPx = renderer.tileCenterPx(walkInDoorTile);
            actor.x = doorPx.x;
            actor.y = doorPx.y;
            actor.facing = 'up';
            actor.visible = false;
            actor.pendingWalkIn = {
              dueAt: now + 850 + Math.floor(Math.random() * 550),
              doorTile: walkInDoorTile,
              targetTile,
              facing: 'down',
              line: walkInLine,
            };
          } else if (nbScene === 'home' && viewScene === 'home' && sceneChanged && !snapImmediate && !row.in_theater) {
            // Backend scheduled apartment drop-in while player is already at home -> walk in from front door!
            const homeDoor = renderer.SCENES.home.doorTile;
            const doorPx = renderer.tileCenterPx(homeDoor);
            actor.x = doorPx.x;
            actor.y = doorPx.y;
            actor.facing = 'up';
            actor.visible = true;
            const greet = HOME_DROPIN_GREETINGS[nid]?.enter || '叮咚~ 顺路来公寓串个门！';
            actor.bubbleText = greet;
            actor.bubbleExpiresAt = now + 5200;
            walkActorToTile(actor, 'home', targetTile, null);
          } else {
            actor.x = targetPx.x;
            actor.y = targetPx.y;
            actor.visible = actor.scene === viewScene;
          }
          actor.nextPatrolAt = now + 15000 + Math.random() * 14000;
        } else if (movedSpot && !actor.pendingWalkIn) {
          walkActorToTile(actor, nbScene, targetTile, null);
        }
        if (!actor.pendingWalkIn) {
          actor.visible = actor.scene === viewScene;
        }
      }
      // Freshly created actor that needs natural door walk-in on first entry into shop
      if (isNew && snapImmediate && shouldWalkInFromDoor && walkInDoorTile) {
        const doorPx = renderer.tileCenterPx(walkInDoorTile);
        actor.x = doorPx.x;
        actor.y = doorPx.y;
        actor.facing = 'up';
        actor.visible = false;
        actor.pendingWalkIn = {
          dueAt: now + 850 + Math.floor(Math.random() * 550),
          doorTile: walkInDoorTile,
          targetTile,
          facing: 'down',
          line: walkInLine,
        };
      }
      if (actor.inTheater && !actor.moving) {
        actor.facing = nid === 'claude' ? 'right' : (nid === 'qwen' ? 'left' : 'up');
      }
    }
    for (const key of Array.from(neighborActors.keys())) {
      if (!seen.has(key)) neighborActors.delete(key);
    }
  }

  function getVisibleNeighborsList() {
    const out = [];
    for (const actor of neighborActors.values()) {
      actor.visible = actor.scene === viewScene && !actor.pendingWalkIn;
      if (actor.visible) out.push(actor);
    }
    return out;
  }

  function getAllNeighborsList() {
    return Array.from(neighborActors.values());
  }

  function getCurrentSceneActorScale() {
    const sc = Number(renderer?.SCENES?.[viewScene]?.actorScale);
    return sc > 0 ? sc : 1.0;
  }

  function hitTestNeighbor(wx, wy) {
    const sc = getCurrentSceneActorScale();
    for (const actor of neighborActors.values()) {
      if (!actor.visible) continue;
      if (Math.abs(wx - actor.x) <= 12 * sc && wy >= actor.y - 28 * sc && wy <= actor.y + 4 * sc) {
        return actor;
      }
    }
    return null;
  }

  function actorDisplayName(actorKey) {
    if (actorKey === 'deepseek') return currentPersonaName || '鲸鱼娘';
    const nb = neighborActors.get(actorKey);
    if (nb) return nb.name;
    return { claude: 'Claude', qwen: 'Qwen', grok: 'Grok' }[actorKey] || actorKey;
  }

  function clearTheaterBubbles() {
    for (const actor of neighborActors.values()) {
      actor.bubbleText = '';
      actor.emoteText = '';
    }
  }

  function syncTheaterPlayback() {
    const bar = byId('life-theater-bar');
    const th = localReplayTheater || worldState?.active_theater;
    const isReplay = Boolean(th && th.replay === true);
    const isValid = Boolean(th && th.active && Array.isArray(th.beats) && th.beats.length > 0);
    theaterCtrl?.syncSceneBadges?.();
    if (!isValid) {
      if (bar) bar.hidden = true;
      const row = byId('life-theater-interject-row');
      if (row) row.hidden = true;
      if (activeTheaterBeatIdx !== -1) {
        clearTheaterBubbles();
        activeTheaterBeatIdx = -1;
      }
      return;
    }
    if (th.scene_id !== activeTheaterKey) {
      activeTheaterKey = String(th.scene_id || '');
      activeTheaterBeatIdx = -1;
      theaterPausedLocal = false;
      const row = byId('life-theater-interject-row');
      if (row) row.hidden = true;
    }
    if (theaterPausedLocal) {
      if (bar) bar.hidden = true;
      return;
    }
    // Non-intrusive ambient rule: if theater is running in ANOTHER scene, do NOT show bar on top of current room — only pulse that scene's tab!
    const thScene = normScene(th.scene, 'town');
    if (!isReplay && isTownMode() && thScene !== viewScene) {
      if (bar) bar.hidden = true;
      return;
    }

    const nowSec = Date.now() / 1000;
    const elapsed = Math.max(0, nowSec - Number(th.started_ts || nowSec));
    let acc = 0;
    let beatIdx = -1;
    for (let i = 0; i < th.beats.length; i += 1) {
      const dur = Math.max(4, Math.min(8, Number(th.beats[i]?.duration_sec) || 6));
      if (elapsed < acc + dur) {
        beatIdx = i;
        break;
      }
      acc += dur;
    }
    if (beatIdx === -1) {
      if (isReplay) localReplayTheater = null;
      else theaterPausedLocal = true;
      clearTheaterBubbles();
      if (bar) bar.hidden = true;
      activeTheaterBeatIdx = -1;
      return;
    }

    const beat = th.beats[beatIdx];
    const beatText = String(beat.text || beat.line || '');
    const speakerName = actorDisplayName(beat.actor);
    if (beatIdx !== activeTheaterBeatIdx) {
      activeTheaterBeatIdx = beatIdx;
      clearTheaterBubbles();
      const durMs = (Math.max(4, Number(beat.duration_sec) || 6) + 1) * 1000;
      const emoBadge = THEATER_EMOTION_LABELS[beat.emotion] || '';
      if (beat.actor === 'deepseek') {
        showBubble(npc, beatText, durMs);
        npc.emoteText = emoBadge;
      } else {
        const nb = neighborActors.get(beat.actor);
        if (nb) {
          showBubble(nb, beatText, durMs);
          nb.emoteText = emoBadge;
        }
      }
      const locTag = byId('life-theater-loc-tag');
      const progEl = byId('life-theater-progress');
      const spkEl = byId('life-theater-speaker');
      const txtEl = byId('life-theater-text');
      const hookEl = byId('life-theater-hook');
      const interjectBtn = byId('life-theater-interject-btn');
      if (locTag) locTag.textContent = isReplay ? `📼 重演 · ${locLabel(th.location || 'town:cafe')}` : `🍵 ${locLabel(th.location || 'town:cafe')}`;
      if (progEl) progEl.textContent = `${beatIdx + 1} / ${th.beats.length}`;
      if (spkEl) spkEl.textContent = emoBadge ? `${speakerName} · ${emoBadge.split(' ')[0]}` : speakerName;
      if (txtEl) txtEl.textContent = beatText;
      if (hookEl) hookEl.textContent = isReplay ? '馆藏剧目 0-Token 原地重演 · 可按下方「📸 拍立得」定格收藏' : String(th.user_join_hook || '随时点击右侧按钮加入她们的讨论');
      if (interjectBtn) interjectBtn.hidden = isReplay || Boolean(th.interject_reply);
      const sideBubble = byId('life-terrarium-bubble');
      if (sideBubble) sideBubble.textContent = `${isReplay ? '📼' : '🍵'} ${speakerName}：${beatText}`;
    }
    if (bar) bar.hidden = false;
  }

  function replayTheaterFromArchive(item) {
    const beats = Array.isArray(item?.beats)
      ? item.beats
        .filter((b) => b && typeof b === 'object' && String(b.text || b.line || '').trim())
        .map((b) => ({
          actor: String(b.actor || 'deepseek'),
          text: String(b.text || b.line || '').trim(),
          emotion: String(b.emotion || ''),
          duration_sec: Math.max(4, Math.min(8, Number(b.duration_sec) || 5)),
        }))
      : [];
    if (!beats.length) return;

    closeAllModals();
    closePopovers();
    const loc = String(item.location || 'town:cafe');
    const inferredScene = normScene(item.scene || loc.split(':')[0], 'town');
    if (!isTownMode()) enterTownMode(inferredScene);
    else if (viewScene !== inferredScene) switchScene(inferredScene, `📼 重演 · ${locLabel(loc)}`);

    localReplayTheater = {
      active: true,
      replay: true,
      scene_id: `replay_${Date.now()}`,
      scene: inferredScene,
      location: loc,
      participants: Array.isArray(item.participants) ? [...item.participants] : [],
      beats,
      started_ts: Date.now() / 1000,
    };
    activeTheaterKey = '';
    activeTheaterBeatIdx = -1;
    theaterPausedLocal = false;
    syncTheaterPlayback();
    showSelfFeedback('📼 正在 0-Token 原地重演这一幕，随时可点「📸 拍立得」收藏！', 3200);
  }

  async function triggerGroupTheater(opts = {}) {
    if (theaterBusy) return;
    const isSilent = Boolean(opts.silent);
    theaterBusy = true;
    const btn = byId('life-town-theater-btn');
    if (btn && !isSilent) {
      btn.disabled = true;
      btn.textContent = '🎬 导演中…';
    }
    if (!isSilent) {
      showSelfFeedback('正在召唤街角茶话会微剧本（单次导演调用）…', 3000);
    }
    try {
      const res = await window.whaleApp.lifeWorldTheaterTrigger?.({
        personaId: currentPersonaId,
        triggerKind: opts.triggerKind || 'auto',
        location: opts.location || '',
        mode: opts.mode || 'standard',
        participants: opts.participants,
        topicTitle: opts.topicTitle || '',
        force: true,
      });
      if (res?.ok && res.state) {
        theaterPausedLocal = false;
        activeTheaterKey = '';
        activeTheaterBeatIdx = -1;
        applyWorldState(res.state);
        const th = res.theater || res.state?.active_theater;
        if (!isSilent && th?.source === 'fallback') {
          const reasonMap = {
            timeout: '模型响应超时',
            no_api_key: '未配置 API Key',
            invalid_json: '模型返回格式异常',
            llm_disabled: '已关闭模型调用',
          };
          const reasonTxt = reasonMap[th.fallback_reason] || th.fallback_reason || '模型暂不可用';
          showSelfFeedback(`茶话会已切至兜底剧本（原因：${reasonTxt}）`, 4200);
        }
        if (!isSilent && th && isTownMode()) {
          const thScene = normScene(th.scene, 'town');
          if (viewScene !== thScene) {
            switchScene(thScene, `街角茶话会 · ${locLabel(th.location)}`);
          }
          if (renderer && viewMode === 'terrarium') {
            const spotPx = renderer.tileCenterPx(renderer.resolveSpotForLocation(thScene, th.location, objectsCatalog, worldState));
            terrariumFollowNpc = false;
            terrariumCamTarget.scene = thScene;
            terrariumCamTarget.x = spotPx.x;
            terrariumCamTarget.y = spotPx.y;
            syncViewModeUi();
          }
        }
      } else if (!isSilent && res?.error) {
        showSelfFeedback(res.error, 3800);
      }
    } finally {
      theaterBusy = false;
      if (btn && !isSilent) {
        btn.disabled = false;
        btn.textContent = '🍵 茶话会';
      }
    }
  }

  function toggleInlineTheaterInterject() {
    const row = byId('life-theater-interject-row');
    const input = byId('life-theater-interject-input');
    if (!row) {
      void interjectCurrentTheater();
      return;
    }
    row.hidden = !row.hidden;
    if (!row.hidden && input) {
      input.value = '';
      input.focus();
    }
  }

  async function submitInlineTheaterInterject() {
    const th = worldState?.active_theater;
    const input = byId('life-theater-interject-input');
    const sendBtn = byId('life-theater-interject-send');
    const row = byId('life-theater-interject-row');
    const userLine = String(input?.value || '').trim().slice(0, 100);
    if (!th || !userLine) {
      input?.focus?.();
      return;
    }
    const played = Array.isArray(th.beats) ? th.beats.slice(0, Math.max(1, activeTheaterBeatIdx + 1)) : [];
    // Immediately halt remaining old script & turn participants toward the user!
    theaterPausedLocal = true;
    clearTheaterBubbles();
    if (row) row.hidden = true;
    if (sendBtn) sendBtn.disabled = true;
    const txtEl = byId('life-theater-text');
    const spkEl = byId('life-theater-speaker');
    if (spkEl) spkEl.textContent = '你（中途插话）';
    if (txtEl) txtEl.textContent = `「${userLine}」—— 大家转头看向你，正在接梗…`;
    showSelfFeedback(`💬 ${userLine}`, 4200);
    try {
      const exec = theaterCtrl
        ? theaterCtrl.runInlineInterject(userLine, {
          sceneId: th.scene_id || '',
          playedBeats: played,
          location: th.location || '',
          participants: th.participants || [],
        })
        : window.whaleApp.lifeWorldTheaterInterjectReply?.({
          personaId: currentPersonaId,
          sceneId: th.scene_id || '',
          userLine,
          playedBeats: played,
          location: th.location || '',
          participants: th.participants || [],
        });
      const res = await exec;
      if (res?.ok && res.state) {
        theaterPausedLocal = false;
        activeTheaterKey = '';
        activeTheaterBeatIdx = -1;
        applyWorldState(res.state);
      } else {
        theaterPausedLocal = false;
        showSelfFeedback(res?.error || '接梗响应失败，已恢复播放', 3200);
      }
    } finally {
      if (sendBtn) sendBtn.disabled = false;
      if (input) input.value = '';
    }
  }

  async function interjectCurrentTheater() {
    const th = worldState?.active_theater;
    if (!th || !Array.isArray(th.beats)) return;
    const played = th.beats.slice(0, Math.max(1, activeTheaterBeatIdx + 1));
    theaterPausedLocal = true;
    clearTheaterBubbles();
    const bar = byId('life-theater-bar');
    if (bar) bar.hidden = true;
    const res = await window.whaleApp.lifeWorldTheaterInterject?.({
      personaId: currentPersonaId,
      sceneId: th.scene_id || '',
      playedBeats: played,
      note: th.log_summary || '',
    });
    if (res?.ok && res.state) {
      applyWorldState(res.state);
    }
    openCompanionChat();
    showSelfFeedback('已暂停剧场并将刚才的台词同步给鲸鱼娘，直接输入你想接的梗吧~', 4600);
  }

  async function dismissCurrentTheater() {
    if (localReplayTheater) {
      localReplayTheater = null;
      activeTheaterBeatIdx = -1;
      clearTheaterBubbles();
      const bar = byId('life-theater-bar');
      if (bar) bar.hidden = true;
      return;
    }
    const th = worldState?.active_theater;
    theaterPausedLocal = true;
    clearTheaterBubbles();
    const bar = byId('life-theater-bar');
    if (bar) bar.hidden = true;
    if (th?.scene_id) {
      const res = await window.whaleApp.lifeWorldTheaterDismiss?.({
        personaId: currentPersonaId,
        sceneId: th.scene_id,
      });
      if (res?.ok && res.state) applyWorldState(res.state);
    }
  }

  const NEIGHBOR_FALLBACK_ACTIONS = Object.freeze({
    claude: [
      { id: 'bookmark', icon: '🔖', label: '求一枚馆长批注书签' },
      { id: 'clawd', icon: '🦀', label: '逗一逗小螃蟹 Clawd' },
    ],
    qwen: [
      { id: 'pouch', icon: '🎋', label: '翻青花锦囊（每日彩蛋）' },
      { id: 'qianwen_help', icon: '🧋', label: '喊「千问帮我」盲盒特调' },
    ],
    grok: [
      { id: 'radio_roast', icon: '📻', label: '听电台今日锐评' },
      { id: 'grok_wiki', icon: '📖', label: '翻离谱《Grok 百科》' },
    ],
  });

  async function deleteNeighborBondMemory(neighborId, memoryId, text) {
    const nid = String(neighborId || '').trim().toLowerCase();
    if (!nid) return false;
    const res = await window.whaleApp.lifeWorldNeighborMemoryDelete?.({
      personaId: currentPersonaId,
      neighborId: nid,
      memoryId: String(memoryId || ''),
      text: String(text || ''),
    });
    if (res?.ok) {
      if (res.state) applyWorldState(res.state);
      renderBoardResidents();
      showSelfFeedback('已删除这条邻里羁绊回忆（仅影响邻里互动记忆，不影响主聊天）。', 2800);
      return true;
    }
    showSelfFeedback(res?.error || '删除邻里回忆失败。', 3000);
    return false;
  }

  const NEIGHBOR_QUICK_CHIPS = Object.freeze({
    claude: ['在忙哪卷藏书？', 'Clawd 今天乖吗？', '给我条今天的小建议'],
    qwen: ['今天哪杯特调最火？', '街上刚有什么新鲜事？', '这天气适合喝啥？'],
    grok: ['今晚电台放什么歌？', '锐评一下最近科技圈', '讲个离谱 Grok 百科'],
  });
  const neighborChatSessions = new Map();
  let activeNeighborChatId = '';
  let neighborChatBusy = false;

  function getNeighborLiveRow(nid) {
    return (Array.isArray(worldState?.neighbors) ? worldState.neighbors : []).find((r) => r?.id === nid) || {};
  }

  function renderNeighborChatModal() {
    const panel = byId('life-neighbor-chat-panel');
    if (!panel || !activeNeighborChatId) return;
    const nid = activeNeighborChatId;
    const nb = neighborActors.get(nid) || { id: nid, name: actorDisplayName(nid), title: '小镇邻里', propIcon: '' };
    const live = getNeighborLiveRow(nid);
    const name = String(live.name || nb.name || actorDisplayName(nid));
    const titleText = String(live.title || nb.title || '小镇邻里');
    const moodLabel = String(live.mood_label || '悠闲');
    const bondScore = Math.max(0, Math.min(100, Number(live.bond_score ?? 15)));
    const bondTier = String(live.bond_tier || '初识邻里');

    const iconEl = byId('life-nb-chat-icon');
    if (iconEl) {
      if (nb.propIcon) {
        iconEl.src = nb.propIcon;
        iconEl.hidden = false;
      } else {
        iconEl.hidden = true;
      }
    }
    const titleEl = byId('life-nb-chat-title');
    if (titleEl) titleEl.textContent = `${name} · ${titleText}`;
    const moodEl = byId('life-nb-chat-mood');
    if (moodEl) moodEl.textContent = `此刻 · ${moodLabel}`;
    const bondLbl = byId('life-nb-chat-bond-label');
    if (bondLbl) bondLbl.textContent = `${bondTier} · ${bondScore}/100`;
    const bondFill = byId('life-nb-chat-bond-fill');
    if (bondFill) bondFill.style.width = `${bondScore}%`;

    const msgBox = byId('life-nb-chat-messages');
    if (msgBox) {
      msgBox.textContent = '';
      const list = neighborChatSessions.get(nid) || [];
      for (const m of list) {
        const row = document.createElement('div');
        row.className = m.role === 'user' ? 'life-nb-msg is-user' : 'life-nb-msg is-neighbor';

        const bubble = document.createElement('div');
        bubble.className = m.loading ? 'life-nb-bubble is-loading' : (m.error ? 'life-nb-bubble is-error' : 'life-nb-bubble');

        if (m.role !== 'user') {
          const senderRow = document.createElement('div');
          senderRow.className = 'life-nb-bubble-head';
          const sender = document.createElement('span');
          sender.className = 'life-nb-bubble-sender';
          sender.textContent = name;
          senderRow.append(sender);
          if (m.badge) {
            const b = document.createElement('span');
            b.className = 'life-nb-bubble-badge';
            b.textContent = m.badge;
            senderRow.append(b);
          }
          bubble.append(senderRow);
        }

        const body = document.createElement('div');
        body.className = 'life-nb-bubble-text';
        body.textContent = String(m.text || '');
        bubble.append(body);
        row.append(bubble);
        msgBox.append(row);
      }
      msgBox.scrollTop = msgBox.scrollHeight;
    }

    const chipsBox = byId('life-nb-chat-chips');
    if (chipsBox) {
      chipsBox.textContent = '';
      const chips = NEIGHBOR_QUICK_CHIPS[nid] || [];
      for (const promptText of chips) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'life-nb-chat-chip';
        chip.disabled = neighborChatBusy;
        chip.textContent = promptText;
        chip.addEventListener('click', () => void sendNeighborChatMessage(promptText));
        chipsBox.append(chip);
      }
    }

    const inputEl = byId('life-nb-chat-input');
    const sendBtn = byId('life-nb-chat-send');
    if (inputEl) {
      inputEl.disabled = neighborChatBusy;
      inputEl.placeholder = `顺嘴跟 ${name} 聊两句…（Enter 发送）`;
    }
    if (sendBtn) {
      sendBtn.disabled = neighborChatBusy;
      sendBtn.textContent = neighborChatBusy ? '回话中…' : '发送';
    }
  }

  function openNeighborChatModal(nb) {
    if (!nb?.id) return;
    closePopovers();
    closeAllModals();
    const nid = nb.id;
    activeNeighborChatId = nid;
    const live = getNeighborLiveRow(nid);
    if (!neighborChatSessions.has(nid) || !neighborChatSessions.get(nid).length) {
      const opener = String(live.live_thought || live.status_text || nb.statusText || '嘿，路过顺嘴打个招呼呀~');
      neighborChatSessions.set(nid, [
        { role: 'assistant', text: opener, badge: '此刻动态', opener: true },
      ]);
    }
    const panel = byId('life-neighbor-chat-panel');
    if (panel) panel.hidden = false;
    renderNeighborChatModal();
    requestAnimationFrame(() => byId('life-nb-chat-input')?.focus());
  }

  async function sendNeighborChatMessage(rawText = '') {
    if (!activeNeighborChatId || neighborChatBusy) return;
    const inputEl = byId('life-nb-chat-input');
    const text = String(rawText || inputEl?.value || '').trim();
    if (!text) return;
    if (inputEl) inputEl.value = '';

    const nid = activeNeighborChatId;
    const nb = neighborActors.get(nid) || { id: nid, location: 'town:board' };
    const live = getNeighborLiveRow(nid);
    const list = neighborChatSessions.get(nid) || [];
    const history = list
      .filter((m) => !m.opener && !m.loading && !m.error && (m.role === 'user' || m.role === 'assistant'))
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.text }));

    list.push({ role: 'user', text });
    const loadingEntry = { role: 'assistant', text: `${String(live.name || actorDisplayName(nid))} 抬眼听你说话…`, loading: true };
    list.push(loadingEntry);
    neighborChatSessions.set(nid, list.slice(-18));
    neighborChatBusy = true;
    renderNeighborChatModal();

    try {
      const res = await window.whaleApp.lifeWorldNeighborInteract?.({
        personaId: currentPersonaId,
        neighborId: nid,
        kind: 'chat',
        text,
        location: nb.location || live.location || 'town:board',
        history,
      });
      const curList = neighborChatSessions.get(nid) || [];
      const idx = curList.indexOf(loadingEntry);
      if (res?.ok) {
        if (res.state) applyWorldState(res.state);
        const freshNb = neighborActors.get(nid) || nb;
        showBubble(freshNb, res.bubble || res.reply || '嗯~', 6500);
        const bondNote = Number(res.bond_delta || 0) > 0 ? `+${res.bond_delta} 羁绊` : '';
        const replyItem = { role: 'assistant', text: String(res.reply || ''), badge: bondNote };
        if (idx >= 0) curList.splice(idx, 1, replyItem);
        else curList.push(replyItem);
        neighborChatSessions.set(nid, curList.slice(-18));
      } else {
        const errItem = { role: 'assistant', text: String(res?.error || '刚刚没搭上话，稍后再试试。'), error: true };
        if (idx >= 0) curList.splice(idx, 1, errItem);
        else curList.push(errItem);
      }
    } catch {
      const curList = neighborChatSessions.get(nid) || [];
      const idx = curList.indexOf(loadingEntry);
      const errItem = { role: 'assistant', text: '网络抖了一下，再发一次试试吧。', error: true };
      if (idx >= 0) curList.splice(idx, 1, errItem);
      else curList.push(errItem);
    } finally {
      neighborChatBusy = false;
      renderNeighborChatModal();
      requestAnimationFrame(() => byId('life-nb-chat-input')?.focus());
    }
  }

  function openNeighborPopover(nb, lastResult = null, opts = {}) {
    if (!nb) return;
    const pop = byId('life-town-popover');
    if (!pop) return;
    const live = getNeighborLiveRow(nb.id);
    const name = String(live.name || nb.name || nb.id);
    const titleText = String(live.title || nb.title || '小镇邻里');
    const moodLabel = String(live.mood_label || '悠闲');
    const liveThought = String(live.live_thought || live.status_text || nb.statusText || '正在溪畔慢街悠闲漫步');
    const bondScore = Math.max(0, Math.min(100, Number(live.bond_score ?? 15)));
    const bondTier = String(live.bond_tier || '初识邻里');
    const sigActions = Array.isArray(live.signature_actions) && live.signature_actions.length
      ? live.signature_actions
      : (NEIGHBOR_FALLBACK_ACTIONS[nb.id] || []);
    const pairPartner = nb.id === 'grok' ? 'claude' : (nb.id === 'claude' ? 'grok' : 'claude');
    const invItems = Array.isArray(worldState?.inventory) ? worldState.inventory : [];
    let giftExpanded = Boolean(opts.giftExpanded);

    pop.textContent = '';
    pop.classList.add('is-neighbor-card');

    // Header
    const head = document.createElement('div');
    head.className = 'life-town-popover-title life-nb-pop-head';
    const headLeft = document.createElement('span');
    headLeft.className = 'life-nb-pop-head-left';
    if (nb.propIcon) {
      const img = document.createElement('img');
      img.className = 'life-neighbor-prop-preview';
      img.src = nb.propIcon;
      img.alt = '';
      headLeft.append(img);
    }
    headLeft.append(document.createTextNode(`${name} · ${titleText}`));
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'life-nb-pop-close';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => closePopovers());
    head.append(headLeft, closeBtn);
    pop.append(head);

    // Mood + Bond Bar
    const metaRow = document.createElement('div');
    metaRow.className = 'life-nb-pop-meta';
    const moodBadge = document.createElement('span');
    moodBadge.className = 'life-nb-pop-pill';
    moodBadge.textContent = `此刻 · ${moodLabel}`;
    const bondBadge = document.createElement('span');
    bondBadge.className = 'life-nb-pop-bond-label';
    bondBadge.textContent = `${bondTier} · ${bondScore}/100`;
    metaRow.append(moodBadge, bondBadge);
    pop.append(metaRow);

    const barTrack = document.createElement('div');
    barTrack.className = 'life-nb-pop-bond-track';
    const barFill = document.createElement('div');
    barFill.className = 'life-nb-pop-bond-fill';
    barFill.style.width = `${bondScore}%`;
    barTrack.append(barFill);
    pop.append(barTrack);

    const sub = document.createElement('div');
    sub.className = 'life-town-popover-sub';
    sub.textContent = liveThought;
    pop.append(sub);

    // Compact reply box ONLY when user just triggered a signature action or gift
    const replyBox = document.createElement('div');
    replyBox.className = 'life-nb-pop-reply';
    if (lastResult && lastResult.reply) {
      replyBox.hidden = false;
      const rBadge = document.createElement('div');
      rBadge.className = 'life-nb-pop-reply-badge';
      const coinPart = Number(lastResult.coins_delta || 0) > 0 ? ` · +${lastResult.coins_delta} 🐚` : '';
      rBadge.textContent = `${String(lastResult.badge || name)}${coinPart}`;
      const rBody = document.createElement('div');
      rBody.className = 'life-nb-pop-reply-text';
      rBody.textContent = String(lastResult.reply || '');
      replyBox.append(rBadge, rBody);
    } else {
      replyBox.hidden = true;
    }
    pop.append(replyBox);

    let busy = false;
    const interactiveControls = [];
    const setBusy = (nextBusy, hintText = '') => {
      busy = nextBusy;
      for (const ctrl of interactiveControls) ctrl.disabled = nextBusy;
      if (nextBusy && hintText) {
        replyBox.hidden = false;
        replyBox.textContent = '';
        const p = document.createElement('div');
        p.className = 'life-nb-pop-reply-text is-loading';
        p.textContent = hintText;
        replyBox.append(p);
      }
    };

    const runInteract = async (payload, loadingText) => {
      if (busy) return;
      setBusy(true, loadingText);
      try {
        const res = await window.whaleApp.lifeWorldNeighborInteract?.({
          personaId: currentPersonaId,
          neighborId: nb.id,
          location: nb.location || live.location || 'town:board',
          ...payload,
        });
        if (res?.ok) {
          if (res.state) applyWorldState(res.state);
          const freshNb = neighborActors.get(nb.id) || nb;
          showBubble(freshNb, res.bubble || res.reply || '嗯~', 6500);
          openNeighborPopover(freshNb, res, { giftExpanded: false });
          return;
        }
        setBusy(false);
        replyBox.hidden = false;
        replyBox.textContent = '';
        const errEl = document.createElement('div');
        errEl.className = 'life-nb-pop-reply-text is-error';
        errEl.textContent = String(res?.error || '刚刚没搭上话，稍后再试试。');
        replyBox.append(errEl);
      } catch {
        setBusy(false);
      }
    };

    // Primary CTA: Open Dedicated Mini-Chat Window!
    const chatOpenBtn = document.createElement('button');
    chatOpenBtn.type = 'button';
    chatOpenBtn.className = 'surf-mini-btn is-primary';
    chatOpenBtn.textContent = `💬 跟 ${name} 顺嘴聊两句`;
    chatOpenBtn.addEventListener('click', () => openNeighborChatModal(nb));
    interactiveControls.push(chatOpenBtn);
    pop.append(chatOpenBtn);

    // Per-neighbor Signature Actions (clean & uncrowded)
    if (sigActions.length) {
      const sigGroup = document.createElement('div');
      sigGroup.className = 'life-nb-pop-actions';
      for (const act of sigActions) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'surf-mini-btn';
        btn.textContent = `${act.icon ? `${act.icon} ` : ''}${act.label || act.id}`;
        btn.addEventListener('click', () => {
          void runInteract({ kind: 'signature', actionId: act.id }, `${name} 正在回应…`);
        });
        interactiveControls.push(btn);
        sigGroup.append(btn);
      }
      pop.append(sigGroup);
    }

    // Collapsible Gift Picker (keeps card airy until clicked)
    const giftWrap = document.createElement('div');
    giftWrap.className = 'life-nb-pop-gift-wrap';
    if (invItems.length) {
      if (!giftExpanded) {
        const toggleGiftBtn = document.createElement('button');
        toggleGiftBtn.type = 'button';
        toggleGiftBtn.className = 'surf-mini-btn';
        toggleGiftBtn.textContent = `🎁 送一件背包小礼物（共 ${invItems.length} 件）`;
        toggleGiftBtn.addEventListener('click', () => {
          giftExpanded = true;
          openNeighborPopover(nb, lastResult, { giftExpanded: true });
        });
        interactiveControls.push(toggleGiftBtn);
        giftWrap.append(toggleGiftBtn);
      } else {
        const giftRow = document.createElement('div');
        giftRow.className = 'life-nb-pop-gift-row';
        const giftSel = document.createElement('select');
        giftSel.className = 'life-nb-pop-select';
        giftSel.setAttribute('aria-label', '选择要送的背包礼物');
        for (const item of invItems) {
          const opt = document.createElement('option');
          opt.value = String(item.inv_id || '');
          opt.textContent = `🎁 ${item.title || '小礼物'}`;
          giftSel.append(opt);
        }
        const giftBtn = document.createElement('button');
        giftBtn.type = 'button';
        giftBtn.className = 'surf-mini-btn is-primary';
        giftBtn.textContent = '送出';
        giftBtn.addEventListener('click', () => {
          const picked = giftSel.value;
          if (!picked) return;
          void runInteract({ kind: 'gift', invId: picked }, `把小礼物递给 ${name}…`);
        });
        interactiveControls.push(giftSel, giftBtn);
        giftRow.append(giftSel, giftBtn);
        giftWrap.append(giftRow);
      }
    } else {
      const shopHintBtn = document.createElement('button');
      shopHintBtn.type = 'button';
      shopHintBtn.className = 'life-nb-pop-link-btn';
      shopHintBtn.textContent = '🎁 背包空着 · 去杂货礼品铺挑礼物 ->';
      shopHintBtn.addEventListener('click', () => {
        closePopovers();
        openShopPanel(false);
      });
      interactiveControls.push(shopHintBtn);
      giftWrap.append(shopHintBtn);
    }
    pop.append(giftWrap);

    // Secondary Footer Actions
    const footRow = document.createElement('div');
    footRow.className = 'life-nb-pop-foot';
    const teaBtn = document.createElement('button');
    teaBtn.type = 'button';
    teaBtn.className = 'surf-mini-btn';
    teaBtn.textContent = '🍵 撮合茶话会';
    teaBtn.addEventListener('click', () => {
      closePopovers();
      void triggerGroupTheater({
        triggerKind: 'auto',
        location: nb.location === 'town:neighbor_1' || nb.location === 'town:neighbor_2' ? 'town:cafe' : nb.location,
        participants: [nb.id, pairPartner, 'deepseek'],
      });
    });
    const chatCompBtn = document.createElement('button');
    chatCompBtn.type = 'button';
    chatCompBtn.className = 'surf-mini-btn';
    chatCompBtn.textContent = `📱 跟${currentPersonaName}聊 TA`;
    chatCompBtn.addEventListener('click', () => {
      closePopovers();
      openCompanionChat();
    });
    interactiveControls.push(teaBtn, chatCompBtn);
    footRow.append(teaBtn, chatCompBtn);
    pop.append(footRow);

    pop.hidden = false;
    pop.style.left = '50%';
    pop.style.top = '50%';
    pop.style.transform = 'translate(-50%, -50%)';
  }

  async function runPlayerArrival(act) {
    if (!act) return;
    if (act.facing) player.facing = act.facing;
    if (act.portalTo) {
      switchScene(act.portalTo, '', act.arrivalTile || null);
      return;
    }
    if (act.interactNpc) {
      if (viewMode === 'visit' && player.visible) {
        const dx = player.x - npc.x;
        const dy = player.y - npc.y;
        if (Math.abs(dx) > Math.abs(dy)) npc.facing = dx > 0 ? 'right' : 'left';
        else npc.facing = dy > 0 ? 'down' : 'up';
      } else {
        npc.facing = 'down';
      }
      showBubble(npc, '嗯？找我有事呀~', 4500);
      openNpcInteractionPopover();
      return;
    }
    if (act.panel === 'desk') {
      openDeskPanel();
      return;
    }
    if (act.panel === 'bookstore') {
      openGenericObjectPopover('Claude 溪畔图书馆（三大实体书架）', [
        { label: '🚪 推门进入图书馆室内', primary: true, onClick: () => switchScene('library', '推门而入 · Claude 溪畔图书馆', [11, 11]) },
        { label: '📚 直接查阅三大书架（记忆 / 日记 / 编年史）', onClick: () => void openLibraryPanel('diary') },
        { label: `叫上${currentPersonaName}来图书馆看书 ✨`, onClick: () => void inviteCompanionTo('library', 'library:reading_desk', 'Claude 溪畔图书馆') },
      ], '浑天仪记忆架 + 窗边蓝瓶日记架 + 木梯编年史架 · 推门感受木质门铃与静谧翻书声');
      return;
    }
    if (act.panel === 'shop' || act.panel === 'shelf') {
      openShopPanel(act.panel === 'shelf');
      return;
    }
    if (act.interactNeighbor) {
      const targetNb = neighborActors.get(act.interactNeighbor);
      if (targetNb) {
        targetNb.facing = 'down';
        openNeighborPopover(targetNb);
      }
      return;
    }
    if (act.panel === 'cafe') {
      openGenericObjectPopover('Qwen 大小姐奶茶甜品店', [
        { label: '🚪 推门进店 · 2 步手摇奶茶特调', primary: true, onClick: () => switchScene('teashop', '推门而入 · Qwen 大小姐奶茶甜品店', [12, 11]) },
        { label: '🧋 直接打开手摇奶茶特调台', onClick: () => openTeashopPanel() },
        { label: '🍵 在店里开一场今日热搜茶话会', onClick: () => void triggerGroupTheater({ triggerKind: 'surf', location: 'town:cafe', participants: ['grok', 'claude', 'qwen', 'deepseek'] }) },
        { label: '打开冲浪播报看今日热榜 ↗', onClick: () => { exitTownMode(); document.querySelector('.nav-item[data-page="surf"]')?.click(); } },
        { label: `叫上${currentPersonaName}来奶茶店喝一杯 ✨`, onClick: () => void inviteCompanionTo('teashop', 'teashop:booths', 'Qwen 奶茶甜品店') },
      ], '青瓷蓝金装修 · Qwen 大小姐坐镇的手摇奶茶甜品主场');
      return;
    }
    if (act.panel === 'teashop_mixer') {
      openTeashopPanel();
      return;
    }
    if (act.panel === 'teashop_booths') {
      openGenericObjectPopover('蓝金丝绒卡座 · 下午茶雅座', [
        { label: '🧋 去吧台摇一杯手摇特调', primary: true, onClick: () => openTeashopPanel() },
        { label: '🍵 叫邻居围坐卡座开场茶话会', onClick: () => void triggerGroupTheater({ triggerKind: 'surf', location: 'teashop:booths', participants: ['qwen', 'claude', 'grok', 'deepseek'] }) },
        { label: `叫上${currentPersonaName}坐进卡座歇会儿 ✨`, onClick: () => void inviteCompanionTo('teashop', 'teashop:booths', '蓝金丝绒卡座') },
      ], '三层点心塔与热奶茶已备好 · 随时邀请伙伴围坐八卦');
      return;
    }
    if (act.panel === 'library_memory_shelf' || act.panel === 'library_workshop') {
      void openLibraryPanel('memory');
      return;
    }
    if (act.panel === 'library_diary_shelf' || act.panel === 'library_memory') {
      void openLibraryPanel('diary');
      return;
    }
    if (act.panel === 'library_chronicle') {
      void openLibraryPanel('chronicle');
      return;
    }
    if (act.panel === 'library_desk') {
      const lastRead = readLastLibraryBookmark();
      const deskActions = [];
      if (lastRead && lastRead.bookId) {
        deskActions.push({
          label: `继续翻阅：《${lastRead.bookTitle || '上次那本书'}》第 ${Number(lastRead.page || 0) + 1} 页`,
          primary: true,
          onClick: () => void openLibraryPanel(lastRead.shelf || 'diary', { bookId: lastRead.bookId, page: Number(lastRead.page || 0) }),
        });
      }
      deskActions.push({
        label: '全馆关键词检索（横跨三座书架）',
        primary: !lastRead?.bookId,
        onClick: () => void openLibraryPanel(libraryPanelCtrl?.getActiveTab?.() || 'diary', { focusSearch: true }),
      });
      deskActions.push({
        label: '在长桌旁开一场书友漫谈',
        onClick: () => void triggerGroupTheater({ triggerKind: 'auto', location: 'library:reading_desk', participants: ['claude', 'deepseek', 'qwen'] }),
      });
      deskActions.push({
        label: `叫上${currentPersonaName}一起来长桌读书 ✨`,
        onClick: () => void inviteCompanionTo('library', 'library:reading_desk', '绿灯阅读长桌'),
      });
      openGenericObjectPopover(
        '绿灯阅读长桌 · 馆长快捷台',
        deskActions,
        lastRead?.bookTitle
          ? `桌上的烫金书还夹着你上次的丝带书签（《${lastRead.bookTitle}》），绿台灯暖暖亮着。`
          : '复古翠绿银行灯微暖发亮，可一键检索三座书架的全部记忆、日记与小镇编年史。',
      );
      return;
    }
    if (act.panel === 'library_cat') {
      showSelfFeedback('橘猫缩在红绒暖椅上发出呼噜呼噜的声音，Claude 笑着递来一盏红茶 🐈☕', 4400);
      return;
    }
    if (act.panel === 'bulletin') {
      setDrawerOpen(true, 'residents');
      return;
    }
    if (act.panel === 'fountain') {
      openGenericObjectPopover('水鸟石雕喷泉广场', [
        { label: '听听喷泉水声放空片刻', primary: true, onClick: () => showSelfFeedback('水鸟石雕喷出的水花真清凉~', 4000) },
        { label: `叫上${currentPersonaName}来喷泉边碰头 ✨`, onClick: () => void inviteCompanionTo('town', 'town:board', '水鸟喷泉广场') },
        { label: '📸 拍一张水鸟广场拍立得', onClick: () => openPolaroidPanel() },
      ], '溪畔慢街的心脏地带 · 四周通往东郊沙盒、西岸灯塔与南湾渡口');
      return;
    }
    if (act.panel === 'post_office') {
      openGenericObjectPopover('溪畔时空邮局', [
        { label: '先去南湾写一只时空漂流瓶 🌊', primary: true, onClick: () => openBottlesPanel() },
        { label: `叫上${currentPersonaName}来邮局门口逛逛 ✨`, onClick: () => void inviteCompanionTo('town', 'town:post_office', '时空邮局') },
      ], '复古红邮筒已落成 · 后续扩展将开放延时信件');
      return;
    }
    if (act.panel === 'vinyl_kiosk') {
      openGenericObjectPopover('Grok 黑胶电台屋（ON AIR）', [
        { label: '🚪 推门进入黑胶电台屋', primary: true, onClick: () => switchScene('vinyl_room', '推门而入 · Grok 黑胶电台屋', [12, 11]) },
        { label: '🎛️ 直接打开本机音频中控台', onClick: () => void openVinylDjPanel() },
        { label: '💿 逛黑胶唱片柜 & 今日推歌', onClick: () => void openVinylShopPanel() },
        { label: `叫上${currentPersonaName}来电台屋听黑胶 ✨`, onClick: () => void inviteCompanionTo('vinyl_room', 'vinyl:lounge', 'Grok 黑胶电台屋') },
      ], '内置迷你摇滚舞台 + 本机系统音频控制台 + 可解锁白噪音黑胶商店');
      return;
    }
    if (act.panel === 'vinyl_dj') {
      void openVinylDjPanel();
      return;
    }
    if (act.panel === 'vinyl_shop') {
      void openVinylShopPanel();
      return;
    }
    if (act.panel === 'vinyl_stage') {
      openGenericObjectPopover('迷你摇滚舞台 · 乐器试音台', [
        { label: '🎸 拨一段独立电吉他和弦', primary: true, onClick: () => void playVinylStageInstrument('guitar') },
        { label: '🥁 敲一组复古爵士鼓过门', onClick: () => void playVinylStageInstrument('drums') },
        { label: '🎹 弹一段 80s 模拟合成器琶音', onClick: () => void playVinylStageInstrument('synth') },
        { label: '🎤 清麦试音广播开场叮咚', onClick: () => void playVinylStageInstrument('mic') },
      ], '点击任意乐器即刻在舞台试音演奏，顺便听 DJ 台后的 Grok 毒舌点评（每日首次演奏 +4🐚 & 羁绊）');
      return;
    }
    if (act.panel === 'vinyl_lounge') {
      openGenericObjectPopover('真空管音箱 · 丝绒试听角', [
        { label: '🎛️ 打开本机音频控制台切首歌', primary: true, onClick: () => void openVinylDjPanel() },
        { label: '🍵 叫大家围坐试听角开场茶话会', onClick: () => void triggerGroupTheater({ triggerKind: 'surf', location: 'vinyl:lounge', participants: ['grok', 'claude', 'qwen', 'deepseek'] }) },
        { label: `叫上${currentPersonaName}窝进丝绒沙发听歌 ✨`, onClick: () => void inviteCompanionTo('vinyl_room', 'vinyl:lounge', '真空管沙发试听角') },
      ], '暖金电子管微微发热，最适合捧杯热咖啡听黑胶放松片刻');
      return;
    }
    if (act.panel === 'neighbor') {
      openGenericObjectPopover('东街居民小屋', [
        { label: '在花坛门口敲敲门打个招呼', primary: true, onClick: () => showSelfFeedback('小院收拾得干干净净，静待新邻居入住 🏡', 4000) },
        { label: `叫上${currentPersonaName}来东街散步 ✨`, onClick: () => void inviteCompanionTo('town', act.objId || 'town:neighbor_1', '东街居民小院') },
      ], '温暖的小屋已打扫完毕 · 静待新 AI 伙伴入住');
      return;
    }
    if (act.panel === 'ferry') {
      openFerryExpansionPopover();
      return;
    }
    if (act.panel === 'lighthouse') {
      const wCity = worldState?.weather?.city || weatherLocation?.city || '河西半岛';
      const wLabel = worldState?.weather?.label || '微风宜人';
      openGenericObjectPopover('星见海角灯塔', [
        { label: '登塔眺望海湾与天色', primary: true, onClick: () => showSelfFeedback(`海风轻拂，${wCity}此刻${wLabel}，灯塔光束很温柔 🏮`, 4500) },
        { label: `叫上${currentPersonaName}一起来灯塔看海 ✨`, onClick: () => void inviteCompanionTo('west_peninsula', 'west:lighthouse', '星见灯塔') },
        { label: '📸 拍一张灯塔拍立得', onClick: () => openPolaroidPanel() },
      ], '黄昏与夜晚灯塔会自动亮起旋转暖金光束');
      return;
    }
    if (act.panel === 'stargaze') {
      openGenericObjectPopover('河西观星木露台', [
        { label: '透过黄铜望远镜看看远方天空 🔭', primary: true, onClick: () => showSelfFeedback('透过望远镜望向远方云海，整个人都静下来了 ✨', 4500) },
        { label: `叫上${currentPersonaName}来露台吹风观星 ✨`, onClick: () => void inviteCompanionTo('west_peninsula', 'west:stargaze_deck', '观星木露台') },
        { label: '📸 拍一张半岛风景拍立得', onClick: () => openPolaroidPanel() },
      ], '过西桥独享的静谧一角');
      return;
    }
    if (act.panel === 'picnic') {
      openGenericObjectPopover('林间野餐草坪', [
        { label: '在红白野餐布上晒晒太阳歇会儿', primary: true, onClick: () => showSelfFeedback('在软软的野餐布旁听风声真舒服~', 4000) },
        { label: `叫上${currentPersonaName}一起来野餐 ✨`, onClick: () => void inviteCompanionTo('west_peninsula', 'west:picnic', '林间野餐坪') },
      ], '篮子里还备着暖茶和点心');
      return;
    }
    if (act.panel === 'east_trail') {
      openGenericObjectPopover('东谷石阶 · 预留扩建小路', [
        { label: '🗺️ 打开远航/扩图路线面板', primary: true, onClick: () => openFerryExpansionPopover() },
        { label: `叫上${currentPersonaName}来东谷石阶看远山 ✨`, onClick: () => void inviteCompanionTo('sandbox', 'sandbox:east_trail', '东谷石阶路口') },
      ], '这条蜿蜒向东的石阶小路直通未来新领地 · 预留给二期地图与第三方扩图 Mod 无缝挂接');
      return;
    }
    if (act.panel === 'sandbox_structure' && act.structureId) {
      const sLabel = act.label || '山谷建筑';
      openGenericObjectPopover(sLabel, [
        { label: `在「${sLabel}」旁欣赏一下风景`, primary: true, onClick: () => showSelfFeedback(`亲手建起来的「${sLabel}」越看越顺眼 ✨`, 4000) },
        { label: `叫上${currentPersonaName}来参观「${sLabel}」 ✨`, onClick: () => void inviteCompanionTo('sandbox', 'sandbox:free', sLabel) },
        { label: '🔄 旋转朝向（南/东/北/西）', onClick: () => void runSandboxOp('rotate_structure', { sid: act.structureId }) },
        { label: '🛣️ 从入口自动铺一条石板路连到这里', onClick: () => void runSandboxOp('connect_path', { from: 'entrance', to: act.structureId, style: 'cobble' }) },
        { label: '🪵 自动给它围一圈带门木栅栏', onClick: () => void runSandboxOp('surround_fence', { target: act.structureId, style: 'wood' }) },
        {
          label: '🔨 开启建造模式挪动或拆除',
          onClick: () => {
            sandboxBuildMode = true;
            sandboxTool = 'move';
            syncSandboxBarUi();
          },
        },
      ], '山谷自由领地自建建筑 · 支持一键连路、自动围栅栏与自由搬家');
      return;
    }
    if (act.panel === 'wall') {
      setDrawerOpen(true);
      return;
    }
    if (act.panel === 'window') {
      void openWeatherPanel();
      return;
    }
    if (act.panel === 'park') {
      const wCity = worldState?.weather?.city || weatherLocation?.city || '溪畔慢街';
      const wLabel = worldState?.weather?.label || '微风宜人';
      openGenericObjectPopover('曲溪篝火公园', [
        {
          label: '听听曲溪水声和篝火噼啪声',
          primary: true,
          onClick: () => showSelfFeedback(`曲溪微风轻拂：${wCity} · ${wLabel}`, 4500),
        },
        {
          label: `叫上${currentPersonaName}一起来溪畔散步 ✨`,
          onClick: () => void inviteCompanionTo('town', 'town:park', '曲溪篝火公园'),
        },
      ], `此刻窗外天气：${wCity} · ${wLabel}`);
      return;
    }
    if (act.panel === 'plot' && act.plotId) {
      openPlotPopover(act.plotId);
      return;
    }
    if (act.panel === 'player_desk') {
      openWorkstationPopover();
      return;
    }
    if (act.panel === 'greenhouse') {
      openGreenhousePanel();
      return;
    }
    if (act.panel === 'bottles') {
      openBottlesPanel();
      return;
    }
    if (act.panel === 'sofa' || act.panel === 'bed') {
      showSelfFeedback('壁炉暖洋洋的，小屋里很安静舒服~', 3600);
    }
  }

  function setActorFacing(actor, dx, dy, hysteresisMs = 130) {
    const adx = Math.abs(dx);
    const ady = Math.abs(dy);
    if (adx < 0.01 && ady < 0.01) return;
    const desired = adx >= ady ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    if (desired === actor.facing) return;
    const now = Date.now();
    // Apply brief facing hysteresis on near-45° diagonals so walking never twitches left/down!
    const nearDiagonal = adx > 0.01 && ady > 0.01 && Math.abs(adx - ady) < Math.max(adx, ady) * 0.35;
    if (nearDiagonal && now - (actor.lastFacingChangeAt || 0) < hysteresisMs) return;
    actor.facing = desired;
    actor.lastFacingChangeAt = now;
  }

  function stepPathActor(actor, speedPxPerSec, dt, onArrived) {
    if (!renderer || !actor.path.length) {
      actor.moving = false;
      return;
    }
    const step = Math.max(0.2, speedPxPerSec * dt);
    const nextTile = actor.path[0];
    const target = renderer.tileCenterPx(nextTile);
    const dx = target.x - actor.x;
    const dy = target.y - actor.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 0.01) setActorFacing(actor, dx, dy, 130);

    actor.moving = true;
    if (dist <= step) {
      actor.walkDist = (actor.walkDist || 0) + dist;
      actor.x = target.x;
      actor.y = target.y;
      actor.path.shift();
      if (!actor.path.length) {
        actor.moving = false;
        onArrived?.();
      }
    } else {
      actor.x += (dx / dist) * step;
      actor.y += (dy / dist) * step;
      actor.walkDist = (actor.walkDist || 0) + step;
    }
  }

  function pushLanternTrailPoint() {
    if (viewMode !== 'visit' || !player.visible) return;
    if ((player.walkDist || 0) - (player.lastTrailDist || 0) < 10) return;
    player.lastTrailDist = player.walkDist || 0;
    player.trail.push({ x: player.x, y: player.y, bornAt: Date.now() });
    if (player.trail.length > 10) player.trail.shift();
  }

  function clampTerrariumTarget(sceneId, x, y) {
    const def = renderer?.SCENES[sceneId] || renderer?.SCENES.home;
    const worldW = (def?.cols || 28) * (renderer?.TILE || 16);
    const worldH = (def?.rows || 20) * (renderer?.TILE || 16);
    return {
      x: Math.max(0, Math.min(worldW, x)),
      y: Math.max(0, Math.min(worldH, y)),
    };
  }

  function stepKeyboardPlayer(dt) {
    if (!renderer || !isTownMode() || hasOpenModal() || !keysHeld.size) return false;
    let vx = 0;
    let vy = 0;
    if (keysHeld.has('ArrowLeft') || keysHeld.has('KeyA')) vx -= 1;
    if (keysHeld.has('ArrowRight') || keysHeld.has('KeyD')) vx += 1;
    if (keysHeld.has('ArrowUp') || keysHeld.has('KeyW')) vy -= 1;
    if (keysHeld.has('ArrowDown') || keysHeld.has('KeyS')) vy += 1;
    if (!vx && !vy) return false;

    const sprinting = keysHeld.has('ShiftLeft') || keysHeld.has('ShiftRight');
    const len = Math.hypot(vx, vy) || 1;
    const ux = vx / len;
    const uy = vy / len;

    // Terrarium View (default): WASD / Arrow keys gently pan camera without any RPG avatar!
    if (viewMode !== 'visit' || !player.visible) {
      closePopovers();
      if (terrariumCamTarget.scene !== viewScene || !Number.isFinite(terrariumCamTarget.x)) {
        const seedX = lastCamera ? lastCamera.camX + lastCamera.viewW / 2 : npc.x;
        const seedY = lastCamera ? lastCamera.camY + lastCamera.viewH / 2 : npc.y;
        terrariumCamTarget.x = seedX;
        terrariumCamTarget.y = seedY;
        terrariumCamTarget.scene = viewScene;
      }
      if (terrariumFollowNpc) {
        terrariumFollowNpc = false;
        syncViewModeUi();
      }
      const panSpeed = sprinting ? 215 : 130;
      const clamped = clampTerrariumTarget(viewScene, terrariumCamTarget.x + ux * panSpeed * dt, terrariumCamTarget.y + uy * panSpeed * dt);
      terrariumCamTarget.x = clamped.x;
      terrariumCamTarget.y = clamped.y;
      return true;
    }

    player.path = [];
    player.pendingAction = null;
    closePopovers();

    const pavedBoost = viewScene === 'sandbox'
      && ['dirt', 'cobble', 'wood'].includes(renderer.getSandboxTileType?.(worldState, player.x, player.y))
      ? 1.12
      : 1.0;
    const surfaceSpeedMult = renderer.getSpeedMultiplierAtPx?.(viewScene, player.x, player.y) ?? 1.0;
    const targetSpeed = (sprinting ? 116 : 68) * pavedBoost * surfaceSpeedMult;
    player.curSpeed = (player.curSpeed || targetSpeed * 0.45) + (targetSpeed - (player.curSpeed || targetSpeed * 0.45)) * Math.min(1, dt * 11);
    const step = player.curSpeed * dt;
    setActorFacing(player, vx, vy, 90);

    // Foot-point collision on purpose: the sprite is 32px but the body box must
    // stay 1 tile so 1-tile doorways and corridors remain passable.
    const bodyFits = (x, y) => renderer.isWalkablePx(viewScene, x, y, worldState, objectsCatalog);

    const oldX = player.x;
    const oldY = player.y;
    const nextX = player.x + ux * step;
    if (vx !== 0) {
      if (bodyFits(nextX, player.y)) {
        player.x = nextX;
      } else if (vy === 0) {
        for (const offset of [-4, 4, -7, 7]) {
          if (bodyFits(nextX, player.y + offset)) {
            const slideY = player.y + Math.sign(offset) * Math.min(Math.abs(offset), step * 0.85);
            if (bodyFits(player.x, slideY)) {
              player.y = slideY;
            }
            break;
          }
        }
      }
    }
    const nextY = player.y + uy * step;
    if (vy !== 0) {
      if (bodyFits(player.x, nextY)) {
        player.y = nextY;
      } else if (vx === 0) {
        for (const offset of [-4, 4, -7, 7]) {
          if (bodyFits(player.x + offset, nextY)) {
            const slideX = player.x + Math.sign(offset) * Math.min(Math.abs(offset), step * 0.85);
            if (bodyFits(slideX, player.y)) {
              player.x = slideX;
            }
            break;
          }
        }
      }
    }
    const movedDist = Math.hypot(player.x - oldX, player.y - oldY);
    player.moving = movedDist > 0.02;
    player.walkDist = (player.walkDist || 0) + movedDist;
    if (player.moving) pushLanternTrailPoint();
    return true;
  }

  function stepSmoothCamera(dt) {
    if (!renderer || !isTownMode()) return;
    const vp = byId('life-town-viewport');
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    let focusX = player.x;
    let focusY = player.y;
    if (viewMode !== 'visit' || !player.visible) {
      if (terrariumFollowNpc && npc.visible) {
        terrariumCamTarget.x = npc.x;
        terrariumCamTarget.y = npc.y;
        terrariumCamTarget.scene = viewScene;
      } else if (terrariumCamTarget.scene !== viewScene || !Number.isFinite(terrariumCamTarget.x)) {
        const def = renderer.SCENES[viewScene] || renderer.SCENES.home;
        terrariumCamTarget.scene = viewScene;
        terrariumCamTarget.x = npc.visible ? npc.x : (def.cols * renderer.TILE) / 2;
        terrariumCamTarget.y = npc.visible ? npc.y : (def.rows * renderer.TILE) / 2;
      }
      focusX = terrariumCamTarget.x;
      focusY = terrariumCamTarget.y;
    }

    const activeZoomOverride = viewScene === 'sandbox' && sandboxBuildMode ? sandboxBuildZoom : null;
    const ideal = renderer.computeCamera(viewScene, rect.width, rect.height, focusX, focusY, null, activeZoomOverride);
    if (smoothCam.scene !== viewScene || !Number.isFinite(smoothCam.x) || !Number.isFinite(smoothCam.y)) {
      smoothCam.x = ideal.camX;
      smoothCam.y = ideal.camY;
      smoothCam.scene = viewScene;
      return;
    }
    const alpha = panDragging ? 1 : (1 - Math.exp(-9.5 * dt));
    smoothCam.x += (ideal.camX - smoothCam.x) * alpha;
    smoothCam.y += (ideal.camY - smoothCam.y) * alpha;
    if (Math.abs(ideal.camX - smoothCam.x) < 0.15) smoothCam.x = ideal.camX;
    if (Math.abs(ideal.camY - smoothCam.y) < 0.15) smoothCam.y = ideal.camY;
  }

  function stepMiniSmoothCamera(dt) {
    if (!renderer) return;
    const npcScene = getEffectiveNpcScene(worldState);
    const effLoc = (npcScene === 'teashop' && String(worldState?.location || '') === 'town:cafe')
      ? 'teashop:booths'
      : ((npcScene === 'library' && String(worldState?.location || '') === 'town:bookstore')
        ? 'library:reading_desk'
        : worldState?.location);
    const npcSnapshot = {
      ...npc,
      scene: npcScene,
      ...(npcScene === viewScene
        ? {}
        : renderer.tileCenterPx(renderer.resolveSpotForLocation(npcScene, effLoc, objectsCatalog, worldState))),
    };
    const tracker = renderer.resolveSmartTrackerTarget
      ? renderer.resolveSmartTrackerTarget(npcScene, npcSnapshot, worldState, objectsCatalog)
      : { sceneId: npcScene, x: npcSnapshot.x, y: npcSnapshot.y };
    const def = renderer.SCENES[tracker.sceneId] || renderer.SCENES.home;
    const worldW = def.cols * renderer.TILE;
    const worldH = def.rows * renderer.TILE;
    const idealX = Math.max(0, Math.min(worldW - renderer.MINI_W, tracker.x - renderer.MINI_W / 2));
    const idealY = Math.max(0, Math.min(worldH - renderer.MINI_H, tracker.y - renderer.MINI_H * 0.58));
    if (miniSmoothCam.scene !== tracker.sceneId || !Number.isFinite(miniSmoothCam.x) || !Number.isFinite(miniSmoothCam.y)) {
      miniSmoothCam.scene = tracker.sceneId;
      miniSmoothCam.x = idealX;
      miniSmoothCam.y = idealY;
      return;
    }
    const alpha = 1 - Math.exp(-5.5 * dt);
    miniSmoothCam.x += (idealX - miniSmoothCam.x) * alpha;
    miniSmoothCam.y += (idealY - miniSmoothCam.y) * alpha;
    if (Math.abs(idealX - miniSmoothCam.x) < 0.25) miniSmoothCam.x = idealX;
    if (Math.abs(idealY - miniSmoothCam.y) < 0.25) miniSmoothCam.y = idealY;
  }

  const autonomyCtrl = (renderer && window.WhaleTownActorAutonomy?.createAutonomyController)
    ? window.WhaleTownActorAutonomy.createAutonomyController({
      renderer,
      getWorldState: () => worldState,
      getObjectsCatalog: () => objectsCatalog,
      getViewScene: () => viewScene,
      getViewMode: () => viewMode,
      getPlayer: () => player,
      getNpc: () => npc,
      getVisibleNeighbors: () => getVisibleNeighborsList(),
      getCursorWorld: () => cursorWorld,
      walkActorToTile,
      pickFreeTileNear,
    })
    : null;

  const theaterCtrl = (renderer && window.WhaleTownTheaterController?.createTheaterController)
    ? window.WhaleTownTheaterController.createTheaterController({
      renderer,
      autonomyCtrl,
      getWorldState: () => worldState,
      getViewScene: () => viewScene,
      getViewMode: () => viewMode,
      isTownMode,
      isTheaterBusy: () => theaterBusy,
      getPlayer: () => player,
      getNpc: () => npc,
      getVisibleNeighbors: () => getVisibleNeighborsList(),
      actorDisplayName,
      triggerSpontaneousTheater: (opts) => triggerGroupTheater(opts),
      submitInterjectReply: (userLine, ctx) => window.whaleApp.lifeWorldTheaterInterjectReply?.({
        personaId: currentPersonaId,
        sceneId: ctx.sceneId || '',
        userLine,
        playedBeats: ctx.playedBeats || [],
        location: ctx.location || '',
        participants: ctx.participants || [],
      }),
    })
    : null;

  const desktopReactionsCtrl = window.WhaleTownDesktopReactions?.createDesktopReactionsController
    ? window.WhaleTownDesktopReactions.createDesktopReactionsController({
      ambientAudioCtrl: {
        setMediaDucking: (ducked) => ambientAudioCtrl?.setMediaDucking?.(ducked),
      },
      getViewScene: () => viewScene,
      walkNpcToSpot: (sceneId, locationKey, facing) => {
        if (!renderer || viewScene !== sceneId || !npc.visible || npc.onPhone) return;
        const rawSpot = renderer.resolveSpotForLocation(sceneId, locationKey, objectsCatalog, worldState);
        const dest = pickFreeTileNear(sceneId, rawSpot, npc);
        npc.targetFacing = facing || 'down';
        walkActorToTile(npc, sceneId, dest, null);
      },
      showNpcBubble: (text, durationMs) => showBubble(npc, text, durationMs),
      showNpcEmote: (symbol, durationMs) => {
        const ts = Date.now();
        npc.iconEmote = String(symbol || '');
        npc.iconEmoteBornAt = ts;
        npc.iconEmoteExpiresAt = ts + Math.max(800, Number(durationMs) || 2200);
      },
      showToast: (text, durationMs) => showSelfFeedback(text, durationMs),
      onVisualChange: () => {
        if (!document.hidden) renderAllCanvases();
      },
    })
    : null;

  function stepSimulation(dt = 0.05, ticked = true) {
    const now = Date.now();
    if (npc.bubbleText && now > npc.bubbleExpiresAt) npc.bubbleText = '';
    if (player.bubbleText && now > player.bubbleExpiresAt) player.bubbleText = '';
    if (npc.onPhone && now > npc.phoneUntil) {
      npc.onPhone = false;
    }
    if (visitorFx && now >= (visitorFx.startedAt || 0) + (visitorFx.durationMs || 600)) {
      if (visitorFx.phase === 'despawn') {
        player.visible = false;
        player.trail = [];
      }
      visitorFx = null;
    }
    if (player.trail.length) {
      player.trail = player.trail.filter((pt) => now - (pt.bornAt || 0) <= 950);
    }

    const usedKeys = stepKeyboardPlayer(dt);
    if (viewMode === 'visit' && player.visible && !usedKeys) {
      if (player.path.length > 0) {
        const pathSurfaceMult = renderer.getSpeedMultiplierAtPx?.(viewScene, player.x, player.y) ?? 1.0;
        const pathTargetSpeed = 82 * pathSurfaceMult;
        player.curSpeed = (player.curSpeed || 36) + (pathTargetSpeed - (player.curSpeed || 36)) * Math.min(1, dt * 10);
      } else {
        player.curSpeed = 0;
      }
      stepPathActor(player, player.curSpeed || 82, dt, () => {
        player.curSpeed = 0;
        if (player.pendingAction) {
          const act = player.pendingAction;
          player.pendingAction = null;
          void runPlayerArrival(act);
        }
      });
      if (player.moving) pushLanternTrailPoint();
    } else if (viewMode !== 'visit') {
      player.moving = false;
      player.curSpeed = 0;
    }

    // Purposeful NPC choreography (NO aimless frantic wandering right after chat actions or focus!)
    const nowSec = now / 1000;
    const choreo = worldState?.choreography || {};
    const choreoActive = Boolean(choreo.until_ts && nowSec < Number(choreo.until_ts));
    const focusActive = Boolean(worldState?.focus_session?.active);
    npc.emoteText = choreoActive && choreo.emote ? String(choreo.emote) : '';

    const quietModeActive = Boolean(desktopReactionsCtrl?.isQuietMode?.());
    const quietSpeedScale = desktopReactionsCtrl?.getSpeedScale?.() ?? 1.0;

    if (npc.visible && !npc.onPhone) {
      if (autonomyCtrl?.isActorPaused?.(npc, now)) {
        npc.moving = false;
      } else if (npc.path.length > 0) {
        const npcSpeed = (autonomyCtrl
          ? autonomyCtrl.getActorSpeedPx(npc, 52, viewScene)
          : 52 * (renderer?.getSpeedMultiplierAtPx?.(viewScene, npc.x, npc.y) ?? 1.0)) * quietSpeedScale;
        stepPathActor(npc, npcSpeed, dt, () => {
          if (autonomyCtrl?.onActorPathComplete?.(npc, viewScene, now)) return;
          if (npc.targetFacing) {
            npc.facing = npc.targetFacing;
            npc.targetFacing = '';
          } else {
            const loc = String(worldState?.location || '');
            npc.facing = (loc === 'home:player_desk' || loc === 'home:desk' || loc === 'home:window' || loc === 'home:shelf')
              ? 'up'
              : 'down';
          }
        });
      } else if (
        ticked
        && !choreoActive
        && !focusActive
        && worldState?.activity_state !== 'resting'
        && worldState?.activity_state !== 'working'
        && now >= (npc.nextPatrolAt || 0)
        && renderer
      ) {
        npc.nextPatrolAt = now + 22000 + Math.random() * 16000;
        if (autonomyCtrl?.scheduleZonePatrol?.(npc, viewScene, now)) {
          // Handled by InterestZone + detour + hangout autonomy controller
        } else if (viewScene === 'home') {
          const spots = LIVING_PATROL_ANCHORS.home.npc;
          const pick = spots[Math.floor(Math.random() * spots.length)];
          const dest = pickFreeTileNear('home', pick.tile, npc);
          npc.targetFacing = pick.facing || 'down';
          walkActorToTile(npc, 'home', dest, null);
        } else {
          const anchor = renderer.resolveSpotForLocation(viewScene, worldState?.location, objectsCatalog, worldState);
          const dx = Math.floor(Math.random() * 5) - 2;
          const dy = Math.floor(Math.random() * 5) - 2;
          const dest = pickFreeTileNear(viewScene, [anchor[0] + dx, anchor[1] + dy], npc);
          walkActorToTile(npc, viewScene, dest, null);
        }
      }
    } else {
      npc.moving = false;
    }

    // Apartment Drop-in (串门) local lifecycle when player relaxes at home and no neighbor is already visiting
    if (ticked && viewScene === 'home' && renderer && worldState?.activity_state !== 'resting' && !focusActive) {
      const anyHomeVisitor = Array.from(neighborActors.values()).some((nb) => nb.scene === 'home' && !nb.inTheater);
      if (!anyHomeVisitor && !homeLocalDropIn.visitorId && homeLocalDropIn.nextTryAt > 0 && now >= homeLocalDropIn.nextTryAt) {
        const candidates = Array.from(neighborActors.values()).filter((nb) => !nb.inTheater && nb.scene !== 'home');
        if (candidates.length) {
          const guest = candidates[Math.floor(Math.random() * candidates.length)];
          const homeDoor = renderer.SCENES.home.doorTile;
          const doorPx = renderer.tileCenterPx(homeDoor);
          const firstSpot = pickFreeTileNear('home', guest.id === 'claude' ? [20, 8] : [12, 20], guest);
          homeLocalDropIn.visitorId = guest.id;
          homeLocalDropIn.leaveAt = now + 75000 + Math.random() * 35000;
          homeLocalDropIn.leaving = false;
          guest.scene = 'home';
          guest.location = guest.id === 'claude' ? 'home:window' : 'home:sofa';
          guest.x = doorPx.x;
          guest.y = doorPx.y;
          guest.facing = 'up';
          guest.visible = true;
          guest.holdingProp = true;
          guest.pendingWalkIn = null;
          guest.bubbleText = HOME_DROPIN_GREETINGS[guest.id]?.enter || '叮咚~ 顺路来公寓串门！';
          guest.bubbleExpiresAt = now + 5200;
          guest.nextPatrolAt = now + 18000 + Math.random() * 12000;
          walkActorToTile(guest, 'home', firstSpot, null);
        } else {
          homeLocalDropIn.nextTryAt = now + 45000;
        }
      } else if (homeLocalDropIn.visitorId && !homeLocalDropIn.leaving && now >= homeLocalDropIn.leaveAt) {
        const guest = neighborActors.get(homeLocalDropIn.visitorId);
        if (guest && guest.scene === 'home' && !guest.inTheater) {
          homeLocalDropIn.leaving = true;
          guest.bubbleText = HOME_DROPIN_GREETINGS[guest.id]?.leave || '先回镇上啦，回头见~';
          guest.bubbleExpiresAt = now + 4200;
          walkActorToTile(guest, 'home', renderer.SCENES.home.doorTile, () => {
            homeLocalDropIn.visitorId = '';
            homeLocalDropIn.leaving = false;
            homeLocalDropIn.nextTryAt = Date.now() + 90000 + Math.random() * 45000;
            syncNeighborsFromState(false);
          });
        } else {
          homeLocalDropIn.visitorId = '';
          homeLocalDropIn.leaving = false;
        }
      }
    }

    // Step 3 Starter Neighbors (Claude / Qwen / Grok) 0-Token living patrol, natural door walk-in & theater playback!
    for (const nb of neighborActors.values()) {
      if (nb.bubbleText && now > nb.bubbleExpiresAt) nb.bubbleText = '';
      if (nb.pendingWalkIn && now >= nb.pendingWalkIn.dueAt) {
        const wi = nb.pendingWalkIn;
        nb.pendingWalkIn = null;
        if (nb.scene === viewScene) {
          const doorPx = renderer.tileCenterPx(wi.doorTile);
          nb.x = doorPx.x;
          nb.y = doorPx.y;
          nb.visible = true;
          nb.facing = 'up';
          nb.targetFacing = wi.facing || 'down';
          if (wi.line) {
            nb.bubbleText = wi.line;
            nb.bubbleExpiresAt = now + 4800;
          }
          const dest = pickFreeTileNear(viewScene, wi.targetTile, nb);
          walkActorToTile(nb, viewScene, dest, null);
          nb.nextPatrolAt = now + 16000 + Math.random() * 14000;
        }
      }
      if (autonomyCtrl?.isActorPaused?.(nb, now)) {
        nb.moving = false;
      } else if (nb.path.length > 0) {
        const nbSpeed = (autonomyCtrl
          ? autonomyCtrl.getActorSpeedPx(nb, 48, nb.scene)
          : 48 * (renderer?.getSpeedMultiplierAtPx?.(nb.scene, nb.x, nb.y) ?? 1.0)) * quietSpeedScale;
        stepPathActor(nb, nbSpeed, dt, () => {
          if (nb.onPathComplete) {
            const cb = nb.onPathComplete;
            nb.onPathComplete = null;
            cb();
          }
          if (autonomyCtrl?.onActorPathComplete?.(nb, nb.scene, now)) return;
          nb.facing = nb.inTheater
            ? (nb.id === 'claude' ? 'right' : (nb.id === 'qwen' ? 'left' : 'up'))
            : (nb.targetFacing || 'down');
        });
      } else {
        nb.moving = false;
        if (
          ticked
          && nb.visible
          && nb.scene === viewScene
          && !nb.inTheater
          && !nb.pendingWalkIn
          && !(homeLocalDropIn.visitorId === nb.id && homeLocalDropIn.leaving)
          && now >= (nb.nextPatrolAt || 0)
          && renderer
        ) {
          nb.nextPatrolAt = now + 15000 + Math.random() * 18000;
          const anchors = pickPatrolListForNeighbor(viewScene, nb.id);
          if (autonomyCtrl?.scheduleZonePatrol?.(nb, viewScene, now)) {
            const pool = anchors && anchors.length
              ? anchors[Math.floor(Math.random() * anchors.length)]?.lines
              : (viewScene === 'home' ? HOME_DROPIN_GREETINGS[nb.id]?.lines : null);
            if (!quietModeActive && Array.isArray(pool) && pool.length && !nb.bubbleText && Math.random() < 0.28) {
              nb.bubbleText = pool[Math.floor(Math.random() * pool.length)];
              nb.bubbleExpiresAt = now + 4500;
            }
          } else if (anchors && anchors.length > 1) {
            const nextIdx = (Number(nb.patrolIdx || 0) + 1 + Math.floor(Math.random() * (anchors.length - 1))) % anchors.length;
            nb.patrolIdx = nextIdx;
            const pick = anchors[nextIdx];
            const dest = pickFreeTileNear(viewScene, pick.tile, nb);
            nb.targetFacing = pick.facing || 'down';
            if (typeof pick.holdProp === 'boolean') nb.holdingProp = pick.holdProp;
            walkActorToTile(nb, viewScene, dest, null);
            const pool = Array.isArray(pick.lines) && pick.lines.length
              ? pick.lines
              : (viewScene === 'home' ? HOME_DROPIN_GREETINGS[nb.id]?.lines : null);
            if (!quietModeActive && pool && pool.length && !nb.bubbleText && Math.random() < 0.42) {
              nb.bubbleText = pool[Math.floor(Math.random() * pool.length)];
              nb.bubbleExpiresAt = now + 4500;
            }
          } else if (Array.isArray(nb.homeAnchorTile)) {
            // Outdoor gentle scenic stroll around their current landmark
            const dx = Math.floor(Math.random() * 7) - 3;
            const dy = Math.floor(Math.random() * 7) - 3;
            const dest = pickFreeTileNear(viewScene, [nb.homeAnchorTile[0] + dx, nb.homeAnchorTile[1] + dy], nb);
            nb.targetFacing = ['down', 'left', 'right', 'up'][Math.floor(Math.random() * 4)];
            walkActorToTile(nb, viewScene, dest, null);
          }
        }
      }
    }
    autonomyCtrl?.stepAutonomy?.(now, ticked);
    theaterCtrl?.step?.(now, ticked);
    if (ticked) syncTheaterPlayback();

    // Live Pomodoro Focus Greenhouse countdown tick (1x per second)
    if (ticked && focusActive && animTick % 20 === 0) {
      syncFocusCountdown();
    }
  }

  function renderAllCanvases() {
    if (!renderer) return;
    npc.label = currentPersonaName || '鲸鱼娘';
    npc.activityState = String(worldState?.activity_state || 'idle');

    if (isTownMode()) {
      const townCanvas = byId('life-town-canvas');
      const vp = byId('life-town-viewport');
      const activeFocusX = (viewMode === 'visit' && player.visible)
        ? player.x
        : (Number.isFinite(terrariumCamTarget.x) ? terrariumCamTarget.x : npc.x);
      const activeFocusY = (viewMode === 'visit' && player.visible)
        ? player.y
        : (Number.isFinite(terrariumCamTarget.y) ? terrariumCamTarget.y : npc.y);
      if (townCanvas && vp) {
        const rect = vp.getBoundingClientRect();
        const visNeighbors = getVisibleNeighborsList();
        lastCamera = renderer.renderWorld(townCanvas, {
          sceneId: viewScene,
          cssW: rect.width,
          cssH: rect.height,
          focusX: activeFocusX,
          focusY: activeFocusY,
          smoothCam: smoothCam.scene === viewScene ? smoothCam : null,
          state: worldState,
          customObjects: objectsCatalog,
          player: player.visible ? player : null,
          visitorFx,
          npc,
          neighbors: visNeighbors,
          animTick,
          hoverObj,
          hoverNpc,
          hoverNeighbor,
          hoverOfflineTrace,
          desktopVisual: desktopReactionsCtrl?.getVisualState?.() || null,
          buildMode: viewScene === 'sandbox' && sandboxBuildMode,
          buildGhost: viewScene === 'sandbox' && sandboxBuildMode ? sandboxGhost : null,
          zoomOverride: viewScene === 'sandbox' && sandboxBuildMode ? sandboxBuildZoom : null,
          showBubble: true,
        });
      }
      const minimapWrap = byId('life-town-minimap-wrap');
      const minimapCanvas = byId('life-town-minimap');
      const minimapTitle = byId('life-town-minimap-title');
      if (minimapWrap) {
        const showMap = viewScene !== 'home' && viewScene !== 'teashop' && viewScene !== 'library' && viewScene !== 'vinyl_room';
        minimapWrap.hidden = !showMap;
        minimapWrap.classList.toggle('is-collapsed', minimapCollapsed);
        if (minimapTitle) minimapTitle.textContent = `${SCENE_TITLES[viewScene] || '溪畔慢街'}全图`;
        if (showMap && !minimapCollapsed && minimapCanvas && renderer.renderMinimap) {
          renderer.renderMinimap(minimapCanvas, {
            sceneId: viewScene,
            state: worldState,
            customObjects: objectsCatalog,
            player: player.visible ? player : null,
            npc,
            neighbors: getVisibleNeighborsList(),
            camera: lastCamera,
          });
        }
      }
    }

    // Only draw sidebar mini terrarium when in Pure Chat AND user hasn't collapsed it!
    const miniCanvas = byId('life-terrarium-canvas');
    if (miniCanvas && !isTownMode() && !miniTerrariumHidden) {
      const npcScene = getEffectiveNpcScene(worldState);
      const effLoc = (npcScene === 'teashop' && String(worldState?.location || '') === 'town:cafe')
        ? 'teashop:booths'
        : ((npcScene === 'library' && String(worldState?.location || '') === 'town:bookstore')
          ? 'library:reading_desk'
          : worldState?.location);
      const npcSpot = renderer.tileCenterPx(renderer.resolveSpotForLocation(npcScene, effLoc, objectsCatalog, worldState));
      const trackerNpc = npcScene === viewScene
        ? { ...npc, scene: npcScene }
        : { ...npc, scene: npcScene, x: npcSpot.x, y: npcSpot.y };
      const miniScene = (worldState?.active_theater?.active && worldState.active_theater.scene)
        ? normScene(worldState.active_theater.scene, 'town')
        : npcScene;
      renderer.renderMiniTerrarium(miniCanvas, {
        sceneId: npcScene,
        state: worldState,
        customObjects: objectsCatalog,
        npc: trackerNpc,
        neighbors: getAllNeighborsList().map((nb) => ({ ...nb, visible: true })),
        smoothCam: miniSmoothCam.scene === miniScene ? miniSmoothCam : null,
        desktopVisual: desktopReactionsCtrl?.getVisualState?.() || null,
        animTick,
      });
    }
    miniThrottleFrame = (miniThrottleFrame + 1) % 600;
  }

  function updateHudSceneButtons() {
    byId('life-town-scene-home')?.classList.toggle('active', viewScene === 'home');
    byId('life-town-scene-town')?.classList.toggle('active', viewScene === 'town');
    byId('life-town-scene-teashop')?.classList.toggle('active', viewScene === 'teashop');
    byId('life-town-scene-library')?.classList.toggle('active', viewScene === 'library');
    byId('life-town-scene-vinyl_room')?.classList.toggle('active', viewScene === 'vinyl_room');
    byId('life-town-scene-sandbox')?.classList.toggle('active', viewScene === 'sandbox');
    byId('life-town-scene-west')?.classList.toggle('active', viewScene === 'west_peninsula');
  }

  // ── Phase A2：Grok 黑胶电台屋（DJ 音频中控台 + 黑胶商店推歌 + 舞台乐器） ──
  let djPollTimer = null;
  let djBusy = false;
  let vinylShopData = null;

  function stopDjPollTimer() {
    if (djPollTimer) {
      clearInterval(djPollTimer);
      djPollTimer = null;
    }
  }

  function getOwnedVinylIds() {
    const fromState = Array.isArray(worldState?.owned_vinyls) ? worldState.owned_vinyls : [];
    const fromShop = Array.isArray(vinylShopData?.owned_vinyls) ? vinylShopData.owned_vinyls : [];
    return [...new Set([...fromState, ...fromShop].map(String).filter(Boolean))];
  }

  function renderOwnedVinylButtons(container) {
    if (!container) return;
    container.textContent = '';
    const owned = getOwnedVinylIds();
    const presets = window.whaleTownAmbientAudio?.VINYL_AMBIENT_PRESETS || {};
    const curPreset = ambientAudioCtrl?.getState?.()?.vinylPreset || '';

    const autoBtn = document.createElement('button');
    autoBtn.type = 'button';
    autoBtn.className = !curPreset ? 'life-choice-chip is-selected' : 'life-choice-chip';
    autoBtn.textContent = '🌿 自动随场景切换';
    autoBtn.addEventListener('click', () => {
      ambientAudioCtrl?.setVinylPreset?.('');
      renderOwnedVinylButtons(container);
    });
    container.append(autoBtn);

    if (!owned.length) {
      const hint = document.createElement('span');
      hint.className = 'muted';
      hint.textContent = '暂未解锁黑胶专盘，去唱片柜挑一张就能在这里随时播~';
      container.append(hint);
      return;
    }

    for (const vid of owned) {
      const meta = presets[vid];
      if (!meta) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = curPreset === vid ? 'life-choice-chip is-selected' : 'life-choice-chip';
      btn.textContent = `💿 ${meta.title}`;
      btn.addEventListener('click', () => {
        ambientAudioCtrl?.setVinylPreset?.(curPreset === vid ? '' : vid);
        renderOwnedVinylButtons(container);
      });
      container.append(btn);
    }
  }

  function renderDjStatusUi(res) {
    const disc = byId('life-dj-disc');
    const appEl = byId('life-dj-app');
    const pillEl = byId('life-dj-status-pill');
    const titleEl = byId('life-dj-title');
    const artistEl = byId('life-dj-artist');
    const toggleBtn = byId('life-dj-toggle');
    const statusEl = byId('life-vinyl-dj-status');

    const playing = Boolean(res?.hasSession && res.status === 'playing');
    if (disc) disc.classList.toggle('is-spinning', playing);

    if (!res || res.supported === false) {
      if (appEl) appEl.textContent = '系统不支持';
      if (pillEl) pillEl.textContent = '不可用';
      if (titleEl) titleEl.textContent = '当前系统不支持 Windows 媒体中控';
      if (artistEl) artistEl.textContent = res?.error || '仅支持 Windows 10/11 原生 SMTC 接口。';
      return;
    }

    if (!res.hasSession) {
      if (appEl) appEl.textContent = '未检测到播放器';
      if (pillEl) {
        pillEl.textContent = '待机';
        pillEl.classList.remove('is-playing');
      }
      if (titleEl) titleEl.textContent = '电脑当前没有正在播放的音频';
      if (artistEl) artistEl.textContent = '打开网易云、QQ 音乐、Spotify 或浏览器放首歌后点击「同步」即可接管。';
      if (toggleBtn) toggleBtn.textContent = '⏯ 播放 / 暂停';
    } else {
      if (appEl) appEl.textContent = res.appName || '系统音频';
      if (pillEl) {
        pillEl.textContent = playing ? '▶ 播放中' : (res.status === 'paused' ? '⏸ 已暂停' : '⏹ 已停止');
        pillEl.classList.toggle('is-playing', playing);
      }
      if (titleEl) titleEl.textContent = res.title || '正在播放音频（无曲目标题）';
      const metaParts = [res.artist, res.album].filter(Boolean);
      if (artistEl) artistEl.textContent = metaParts.length ? metaParts.join(' · ') : `来源：${res.appName || '系统音频'}`;
      if (toggleBtn) toggleBtn.textContent = playing ? '⏸ 暂停' : '▶ 继续播放';
    }
    if (statusEl) {
      const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
      statusEl.textContent = `最近同步 ${nowStr} · Windows SMTC 原生连接`;
    }
    renderOwnedVinylButtons(byId('life-dj-vinyl-deck'));
  }

  async function refreshDjMediaStatus() {
    if (djBusy) return;
    try {
      const res = await window.whaleApp.mediaStatus?.();
      renderDjStatusUi(res);
    } catch { /* ignore */ }
  }

  async function sendDjMediaAction(action) {
    if (djBusy) return;
    djBusy = true;
    const statusEl = byId('life-vinyl-dj-status');
    if (statusEl) statusEl.textContent = '正在向本机播放器发送指令…';
    try {
      const res = await window.whaleApp.mediaControl?.(action);
      if (res?.ok) {
        renderDjStatusUi(res);
        const grokNb = neighborActors.get('grok');
        if (grokNb && viewScene === 'vinyl_room') {
          const line = action === 'next'
            ? '切下一首！换换耳朵~'
            : (action === 'previous' ? '倒带重听这首？眼光不错嘛。' : '唱针咔哒一声，安排妥当！');
          showBubble(grokNb, line, 4200);
        }
      } else if (statusEl) {
        statusEl.textContent = res?.error || '指令未能送达，请确认本机播放器已开启。';
      }
    } finally {
      djBusy = false;
    }
  }

  async function openVinylDjPanel() {
    closePopovers();
    closeAllModals();
    const panel = byId('life-vinyl-dj-panel');
    if (!panel) return;
    panel.hidden = false;
    renderOwnedVinylButtons(byId('life-dj-vinyl-deck'));
    await refreshDjMediaStatus();
    stopDjPollTimer();
    djPollTimer = setInterval(() => {
      const p = byId('life-vinyl-dj-panel');
      if (!p || p.hidden || document.hidden) {
        stopDjPollTimer();
        return;
      }
      void refreshDjMediaStatus();
    }, 4500);
  }

  function renderVinylShopPanel(extraPick = null) {
    const coinsEl = byId('life-vinyl-shop-coins');
    const coins = Number(worldState?.coins ?? vinylShopData?.coins ?? 120);
    if (coinsEl) coinsEl.textContent = `🐚 ${coins}`;

    const catEl = byId('life-vinyl-catalog-list');
    if (catEl) {
      catEl.textContent = '';
      const ownedSet = new Set(getOwnedVinylIds());
      const items = Array.isArray(vinylShopData?.catalog) ? vinylShopData.catalog : [];
      const curPreset = ambientAudioCtrl?.getState?.()?.vinylPreset || '';
      for (const item of items) {
        const isOwned = Boolean(item.owned || ownedSet.has(item.id));
        const isPlaying = isOwned && curPreset === item.id;
        const card = document.createElement('article');
        card.className = isPlaying ? 'life-vinyl-card is-playing' : 'life-vinyl-card';

        const disc = document.createElement('div');
        disc.className = 'life-vinyl-cover-dot';
        disc.style.borderColor = String(item.cover_color || '#f59e0b');
        disc.textContent = '💿';

        const info = document.createElement('div');
        info.className = 'life-vinyl-card-info';
        const head = document.createElement('div');
        head.className = 'life-vinyl-card-head';
        const strong = document.createElement('strong');
        strong.textContent = String(item.title || item.id);
        const tag = document.createElement('span');
        tag.className = isOwned ? 'life-nb-pop-pill' : 'life-vinyl-price-pill';
        tag.textContent = isOwned ? (isPlaying ? '播放中' : '已拥有') : `🐚 ${item.price}`;
        head.append(strong, tag);

        const sub = document.createElement('div');
        sub.className = 'life-vinyl-card-sub';
        sub.textContent = String(item.subtitle || '');
        const note = document.createElement('div');
        note.className = 'life-vinyl-card-note';
        note.textContent = `Grok 评：${String(item.grok_note || '')}`;
        info.append(head, sub, note);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = isOwned ? (isPlaying ? 'surf-mini-btn' : 'surf-mini-btn is-primary') : 'surf-mini-btn is-primary';
        btn.textContent = isOwned ? (isPlaying ? '⏹ 切回场景音' : '▶ 放上唱盘') : `购买 (${item.price}🐚)`;
        btn.addEventListener('click', async () => {
          if (isOwned) {
            ambientAudioCtrl?.setVinylPreset?.(isPlaying ? '' : item.id);
            renderVinylShopPanel();
            showSelfFeedback(isPlaying ? '已切回场景自适应白噪音' : `💿 正在播放 ${item.title}`, 3200);
            return;
          }
          btn.disabled = true;
          const statusEl = byId('life-vinyl-shop-status');
          try {
            const res = await window.whaleApp.lifeWorldVinylBuy?.({
              personaId: currentPersonaId,
              vinylId: item.id,
            });
            if (res?.ok) {
              if (res.state) applyWorldState(res.state);
              if (vinylShopData && Array.isArray(vinylShopData.catalog)) {
                vinylShopData.catalog = vinylShopData.catalog.map((c) => (c.id === item.id ? { ...c, owned: true } : c));
                vinylShopData.owned_vinyls = getOwnedVinylIds();
              }
              ambientAudioCtrl?.setVinylPreset?.(item.id);
              renderVinylShopPanel();
              if (statusEl) statusEl.textContent = res.reply || `已解锁并开始播放 ${item.title}！`;
              const grokNb = neighborActors.get('grok');
              if (grokNb) showBubble(grokNb, res.reply || `${item.title} 归你啦！`, 6000);
            } else if (statusEl) {
              statusEl.textContent = res?.error || '购买失败，贝壳币够吗？';
            }
          } finally {
            btn.disabled = false;
          }
        });

        card.append(disc, info, btn);
        catEl.append(card);
      }
    }

    const picksEl = byId('life-vinyl-picks-list');
    if (picksEl) {
      picksEl.textContent = '';
      const basePicks = Array.isArray(vinylShopData?.daily_picks) ? vinylShopData.daily_picks : [];
      const shown = extraPick ? [extraPick, ...basePicks.slice(0, 2)] : basePicks;
      for (const pk of shown) {
        const row = document.createElement('div');
        row.className = 'life-vinyl-pick-card';
        const left = document.createElement('div');
        left.className = 'life-vinyl-pick-main';
        const head = document.createElement('div');
        head.className = 'life-vinyl-card-head';
        const s = document.createElement('strong');
        s.textContent = String(pk.song || '');
        const g = document.createElement('span');
        g.className = 'life-nb-pop-pill';
        g.textContent = String(pk.genre || '电台精选');
        head.append(s, g);
        const c = document.createElement('div');
        c.className = 'life-vinyl-card-note';
        c.textContent = `Grok：${String(pk.comment || '')}`;
        left.append(head, c);

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'surf-mini-btn';
        copyBtn.textContent = '📋 复制歌名';
        copyBtn.addEventListener('click', () => {
          try { navigator.clipboard?.writeText?.(String(pk.song || '')); } catch { /* ignore */ }
          showSelfFeedback(`已复制「${pk.song}」，去播放器搜一下听听吧 🎵`, 3000);
        });
        row.append(left, copyBtn);
        picksEl.append(row);
      }
    }
  }

  async function openVinylShopPanel() {
    closePopovers();
    closeAllModals();
    const panel = byId('life-vinyl-shop-panel');
    if (!panel) return;
    panel.hidden = false;
    const statusEl = byId('life-vinyl-shop-status');
    if (statusEl) statusEl.textContent = '正在翻看黑胶唱片架…';
    const res = await window.whaleApp.lifeWorldVinylCatalog?.(currentPersonaId);
    if (res?.ok) {
      vinylShopData = res;
      if (statusEl) statusEl.textContent = '买完黑胶后，在右上角「白噪音」或 DJ 台都能随时切换播放~';
      renderVinylShopPanel();
    } else if (statusEl) {
      statusEl.textContent = res?.error || '读取黑胶唱片柜失败。';
    }
  }

  async function requestGrokMusicRecommend() {
    const btn = byId('life-vinyl-recommend-btn');
    const input = byId('life-vinyl-mood-input');
    const statusEl = byId('life-vinyl-shop-status');
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = '挑碟中…';
    if (statusEl) statusEl.textContent = 'Grok 正在唱片架里帮你翻压箱底黑胶…';
    try {
      const res = await window.whaleApp.lifeWorldVinylRecommend?.({
        personaId: currentPersonaId,
        mood: String(input?.value || '').trim(),
      });
      if (res?.ok && res.pick) {
        renderVinylShopPanel(res.pick);
        if (statusEl) statusEl.textContent = `Grok 甩出一张压箱底：《${res.pick.song}》！`;
        const grokNb = neighborActors.get('grok');
        if (grokNb) showBubble(grokNb, `拿去听《${res.pick.song.slice(0, 22)}》！`, 5500);
      } else if (statusEl) {
        statusEl.textContent = res?.error || '挑歌没成功，再试一次。';
      }
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }

  async function playVinylStageInstrument(instrument) {
    ambientAudioCtrl?.playStageInstrument?.(instrument);
    renderer?.triggerCelebrationFx?.('fireworks_tea', 5.5 * renderer.TILE, 7.5 * renderer.TILE, 'vinyl_room');
    const res = await window.whaleApp.lifeWorldVinylJam?.({
      personaId: currentPersonaId,
      instrument,
    });
    if (res?.ok) {
      if (res.state) applyWorldState(res.state);
      const grokNb = neighborActors.get('grok');
      const grokLine = res.bubble || res.reply || '节奏挺稳的嘛！';
      if (grokNb) showBubble(grokNb, grokLine, 6200);
      const actionMap = {
        guitar: '🎸 扫了一段独立电吉他和弦',
        drums: '🥁 敲了一段利落的爵士鼓过门',
        synth: '🎹 弹出一段复古合成器琶音',
        mic: '🎤 轻轻清了清麦试音',
      };
      const actionText = actionMap[instrument] || '🎵 在舞台试了一段音';
      const bonus = res.first_today ? `（今日首演 +${res.coins_delta || 4}🐚 · Grok 羁绊 +1）` : '';
      showSelfFeedback(grokNb ? `${actionText}${bonus}` : `🎵 ${grokLine}${bonus}`, 4600);
    }
  }

  function syncTeashopChipSelection() {
    document.querySelectorAll('[data-tea-base]').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.getAttribute('data-tea-base') === selectedTeaBase);
    });
    document.querySelectorAll('[data-tea-topping]').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.getAttribute('data-tea-topping') === selectedTeaTopping);
    });
    document.querySelectorAll('[data-tea-taster]').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.getAttribute('data-tea-taster') === selectedTeaTaster);
    });
  }

  function renderTeashopPanel(latestDrink = null) {
    syncTeashopChipSelection();
    const resBox = byId('life-tea-result-box');
    const resTitle = byId('life-tea-result-title');
    const resText = byId('life-tea-result-reaction');
    const histEl = byId('life-tea-history');
    const drinks = Array.isArray(worldState?.teashop_drinks) ? worldState.teashop_drinks : [];
    const featured = latestDrink || (drinks.length ? drinks[drinks.length - 1] : null);
    if (resBox && resTitle && resText) {
      if (featured) {
        resBox.hidden = false;
        const tasterId = featured.taster_id || featured.taster || 'qwen';
        const tasterName = featured.taster_name || actorDisplayName(tasterId);
        resTitle.textContent = `🧋 ${featured.drink_name || '手摇特调'} · ${tasterName}试喝点评（+${Number(featured.coins_delta || 6)}🐚）`;
        resText.textContent = featured.reaction || '好喝到想再续一杯！';
      } else {
        resBox.hidden = true;
      }
    }
    if (histEl) {
      histEl.textContent = '';
      if (!drinks.length) {
        const empty = document.createElement('div');
        empty.className = 'muted';
        empty.textContent = '还没有摇过特调，试试把「白米饭奶盖」递给鲸鱼娘或 Grok 吧~';
        histEl.append(empty);
      } else {
        for (const item of drinks.slice(-6).reverse()) {
          const card = document.createElement('div');
          card.className = 'life-shop-card';
          const head = document.createElement('div');
          head.className = 'life-shop-card-head';
          const title = document.createElement('strong');
          const tasterId = item.taster_id || item.taster || 'qwen';
          title.textContent = `${item.drink_name || '手摇特调'} → ${item.taster_name || actorDisplayName(tasterId)}`;
          const badge = document.createElement('span');
          badge.className = 'muted';
          badge.textContent = `+${Number(item.coins_delta || 6)}🐚`;
          head.append(title, badge);
          const desc = document.createElement('div');
          desc.className = 'muted';
          desc.textContent = item.reaction || '';
          card.append(head, desc);
          histEl.append(card);
        }
      }
    }
  }

  function openTeashopPanel() {
    closeAllModals();
    closePopovers();
    const panel = byId('life-teashop-panel');
    if (!panel) return;
    panel.hidden = false;
    renderTeashopPanel();
  }

  async function submitTeashopMix() {
    const btn = byId('life-tea-mix-btn');
    const statusEl = byId('life-teashop-status');
    if (btn) btn.disabled = true;
    if (statusEl) statusEl.textContent = '摇壶哗啦哗啦摇匀中…';
    try {
      const res = await window.whaleApp.lifeWorldTeashopMix?.({
        personaId: currentPersonaId,
        baseId: selectedTeaBase,
        toppingId: selectedTeaTopping,
        tasterId: selectedTeaTaster,
      });
      if (res?.ok && res.state) {
        applyWorldState(res.state);
        const drink = res.tasting || res.drink || null;
        renderTeashopPanel(drink);
        if (drink) {
          const tasterKey = drink.taster_id || drink.taster || 'qwen';
          const targetActor = tasterKey === 'deepseek' ? npc : neighborActors.get(tasterKey);
          if (targetActor && targetActor.visible) {
            showBubble(targetActor, drink.reaction || '好喝！', 6000);
          }
          if (statusEl) {
            statusEl.textContent = `✨ 「${drink.drink_name}」出杯成功 (+${Number(drink.coins_delta || 6)}🐚)${drink.weather_bonus ? ' · 雨天限定加成！' : ''}`;
          }
        }
      } else if (statusEl) {
        statusEl.textContent = res?.error || '摇奶茶失败，请稍后重试。';
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ── Claude 溪畔图书馆三大实体书架模块已拆至 ui/town/library-panel.js ──
  const libraryPanelCtrl = window.whaleTownLibrary?.createLibraryPanel({
    byId,
    getPersonaId: () => currentPersonaId,
    getPersonaName: () => currentPersonaName,
    getWorldState: () => worldState,
    getObjectsCatalog: () => objectsCatalog,
    locLabel: (k) => locLabel(k),
    actorDisplayName: (id) => actorDisplayName(id),
    closeAllModals: () => closeAllModals(),
    closePopovers: () => closePopovers(),
    exitTownMode: () => exitTownMode(),
    openModWorkshop: (loc, tab) => openModWorkshop(loc, tab),
    replayTheater: (item) => replayTheaterFromArchive(item),
    deleteNeighborMemory: (payload) => deleteNeighborBondMemory(payload?.neighborId, payload?.memoryId, payload?.text),
  }) || null;

  function readLastLibraryBookmark() { return libraryPanelCtrl?.readLastLibraryBookmark?.() || null; }
  function ensureLibraryData(force = false) { return libraryPanelCtrl?.ensureLibraryData?.(force); }
  function openLibraryPanel(tab = 'memory', opts = {}) { return libraryPanelCtrl?.openLibraryPanel?.(tab, opts); }
  function formatObjectTooltip(hit) { return libraryPanelCtrl?.formatObjectTooltip?.(hit) || (hit ? `${hit.label} — ${hit.hint}` : ''); }

  function syncTownClock() {
    const clockEl = byId('life-town-clock');
    if (!clockEl) return;
    const w = worldState?.weather || {};
    const tz = w.timezone || weatherLocation?.timezone || '';
    const tInfo = renderer ? renderer.localTimeForTimezone(tz) : { hhmm: '00:00' };
    const sky = renderer ? renderer.skyState(w) : { label: '' };
    clockEl.textContent = sky.label ? `${tInfo.hhmm} ${sky.label}` : tInfo.hhmm;
  }

  function syncChatToggleBtn() {
    const btn = byId('life-town-toggle-chat');
    if (!btn) return;
    const collapsed = document.body.classList.contains('life-town-chat-collapsed');
    btn.textContent = collapsed ? '给她发消息 📱' : '收起消息 📱';
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  }

  function openCompanionChat() {
    document.body.classList.remove('life-town-chat-collapsed');
    syncChatToggleBtn();
    requestAnimationFrame(() => byId('chat-input')?.focus());
  }

  function renderHudAndTicker() {
    const st = worldState;
    const locKey = String(st?.location || 'home:sofa');
    const locText = locLabel(locKey);
    const coins = Number(st?.coins ?? 120);

    const sideLoc = byId('life-terrarium-loc');
    if (sideLoc) sideLoc.textContent = locText;

    const w = st?.weather;
    const cityPrefix = w?.city || weatherLocation?.city || '';
    const temp = w?.temp_c != null ? ` ${w.temp_c}℃` : '';
    const weatherText = w?.label ? `${cityPrefix ? `${cityPrefix} ` : ''}${w.label}${temp}` : '设置城市 ▾';

    const sideW = byId('life-terrarium-weather');
    if (sideW) sideW.textContent = w?.label ? `${w.label}${temp}` : '公寓实时';

    const sideBubble = byId('life-terrarium-bubble');
    if (sideBubble) {
      sideBubble.textContent = st?.bubble || `${currentPersonaName}正在${locText.split('·')[1]?.trim() || '休息'}…`;
    }

    const hudW = byId('life-town-weather');
    if (hudW) hudW.textContent = `${weatherText} ▾`;

    const coinsEl = byId('life-town-coins');
    if (coinsEl) coinsEl.textContent = `🐚 ${coins}`;

    const modeEl = byId('life-world-mode-pill');
    if (modeEl) {
      const pm = st?.priority_mode || 'autonomous';
      modeEl.textContent = pm === 'work' ? '工作中（锁定）' : pm === 'chat_active' ? '聊天陪伴中' : '自主活动中';
    }
    syncTownClock();
    updateHudSceneButtons();

    const drawerLoc = byId('life-world-drawer-loc');
    if (drawerLoc) drawerLoc.textContent = locText;

    const tLoc = byId('life-town-ticker-loc');
    const tText = byId('life-town-ticker-text');
    const tLink = byId('life-town-ticker-link');
    const logs = Array.isArray(st?.activity_log) ? st.activity_log : [];
    const companionLogs = logs.filter((r) => r?.actor !== 'player');
    const latest = companionLogs.length ? companionLogs[companionLogs.length - 1] : (logs.length ? logs[logs.length - 1] : null);
    if (tLoc) tLoc.textContent = `${currentPersonaName} · ${locText}`;
    if (tText) {
      tText.textContent = latest?.summary || '用 WASD 或点击地板自由走动，点击鲸鱼娘或家具互动。';
    }
    if (tLink) {
      if (latest?.artifact_ref && /^https?:\/\//i.test(latest.artifact_ref)) {
        tLink.hidden = false;
        tLink.onclick = () => {
          if (latest.meta?.surf_item_id && window.whaleSurf?.openDetail) {
            void window.whaleSurf.openDetail(latest.meta.surf_item_id);
          } else {
            void window.whaleApp.openExternal?.(latest.artifact_ref);
          }
        };
      } else {
        tLink.hidden = true;
        tLink.onclick = null;
      }
    }
  }

  function renderBoardTownStatus() {
    const el = byId('life-board-town-status');
    if (!el) return;
    el.textContent = '';
    const st = worldState;
    const ts = st?.town_status;
    if (!ts) {
      const m = document.createElement('span');
      m.className = 'muted';
      m.textContent = '正在同步栖隅实时状态…';
      el.append(m);
      return;
    }

    const addLine = (keyText, valText, extraCls = '') => {
      const row = document.createElement('div');
      row.className = extraCls ? `life-gazette-line ${extraCls}` : 'life-gazette-line';
      const k = document.createElement('span');
      k.className = 'life-gazette-key';
      k.textContent = keyText;
      const v = document.createElement('span');
      v.textContent = valText;
      row.append(k, v);
      el.append(row);
    };

    const tempPart = ts.temp_c !== null && ts.temp_c !== undefined ? ` ${ts.temp_c}℃` : '';
    const phaseTime = `${ts.day_phase || '白昼'} ${ts.local_time || ''}`.trim();
    addLine('天象', `${ts.city || '溪畔慢街'} · ${ts.weather_label || '晴朗'}${tempPart}${phaseTime ? ` · ${phaseTime}` : ''}`);

    const modeMap = { work: '工作中锁定', chat_active: '聊天陪伴中', autonomous: '自主活动中' };
    const shells = Number(st?.wallet?.shells ?? st?.shells ?? 0);
    const customCnt = Number(ts.custom_structure_count || 0);
    const atmoParts = [modeMap[ts.priority_mode] || '自主活动中'];
    if (shells > 0) atmoParts.push(`贝壳 ${shells}`);
    if (customCnt > 0) atmoParts.push(`山谷已建 ${customCnt} 座`);
    if (ts.theater_active) atmoParts.push(`茶话会进行中（${locLabel(ts.theater_location || 'town:cafe')}）`);
    addLine('氛围', atmoParts.join(' · '));

    const compLoc = locLabel(st?.location || 'home:sofa');
    addLine('搭档', `${currentPersonaName}此刻在「${compLoc}」`, 'is-companion');

    const summonBtn = byId('life-bulletin-summon-comp');
    if (summonBtn) {
      summonBtn.textContent = `广场 · 叫上${currentPersonaName}来水鸟广场碰头`;
    }
  }

  function renderInspectorDrawer() {
    if (!isDrawerOpen()) return;
    const st = worldState;
    renderBoardTownStatus();

    const drivesEl = byId('life-world-drives');
    if (drivesEl) {
      drivesEl.textContent = '';
      const drives = st?.drives || {};
      const items = [
        ['fatigue', '疲惫度'],
        ['curiosity', '好奇心'],
        ['social', '社交欲'],
        ['env_stimulus', '环境刺激'],
      ];
      for (const [k, lbl] of items) {
        const pct = Math.max(0, Math.min(100, Math.round(Number(drives[k] || 0) * 100)));
        const card = document.createElement('div');
        card.className = 'life-drive-card';
        const meta = document.createElement('div');
        meta.className = 'life-drive-meta';
        const name = document.createElement('span');
        name.textContent = lbl;
        const val = document.createElement('strong');
        val.textContent = `${pct}%`;
        meta.append(name, val);
        const track = document.createElement('div');
        track.className = 'life-drive-track';
        const fill = document.createElement('div');
        fill.className = k === 'fatigue' && pct >= 62 ? 'life-drive-fill is-warn' : 'life-drive-fill';
        fill.style.width = `${pct}%`;
        track.append(fill);
        card.append(meta, track);
        drivesEl.append(card);
      }
    }

    const objList = byId('life-world-objects-list');
    if (objList) {
      objList.textContent = '';
      for (const obj of objectsCatalog) {
        if (obj.is_custom && obj.enabled === false) continue;
        const aff = Array.isArray(obj.affordances) && obj.affordances[0];
        if (!aff) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = obj.is_custom ? 'surf-mini-btn is-primary' : 'surf-mini-btn';
        btn.textContent = obj.is_custom ? `Mod · ${aff.label || obj.name}` : (aff.label || obj.name);
        btn.addEventListener('click', () => {
          const isPlayerOutdoorMod = Boolean(obj.is_custom && obj.scene !== 'home');
          void triggerObjectAction(obj.object_id, aff.id, {
            showPlayerFeedback: isPlayerOutdoorMod,
            performedBy: isPlayerOutdoorMod ? 'player' : 'companion',
          });
        });
        objList.append(btn);
      }
    }
    renderBoardResidents();
    renderBoardModsList();

    const shelfEl = byId('life-world-shelf-list');
    if (shelfEl) {
      shelfEl.textContent = '';
      const shelfItems = Array.isArray(st?.shelf_items) ? [...st.shelf_items].reverse() : [];
      if (!shelfItems.length) {
        const empty = document.createElement('div');
        empty.className = 'muted';
        empty.textContent = '置物架还是空的，去小镇杂货铺买件礼物送给她吧！';
        shelfEl.append(empty);
      } else {
        for (const item of shelfItems.slice(0, 8)) {
          const row = document.createElement('div');
          row.className = 'life-shelf-chip';
          const title = document.createElement('strong');
          title.textContent = item.title || '小物件';
          row.append(title);
          if (item.note) {
            const note = document.createElement('span');
            note.className = 'muted';
            note.textContent = item.note;
            row.append(note);
          }
          shelfEl.append(row);
        }
      }
    }

    const arcsEl = byId('life-world-arcs-drafts');
    if (arcsEl) {
      arcsEl.textContent = '';
      const arcsObj = st?.ongoing_arcs && typeof st.ongoing_arcs === 'object' ? Object.values(st.ongoing_arcs) : [];
      const drafts = Array.isArray(st?.unsent_drafts) ? st.unsent_drafts : [];
      for (const arc of arcsObj.slice(0, 4)) {
        const card = document.createElement('div');
        card.className = 'life-shelf-chip';
        const title = document.createElement('strong');
        title.textContent = `在读书目 · ${arc.title || arc.arc_id}`;
        const sub = document.createElement('span');
        sub.className = 'muted';
        sub.textContent = `${arc.chapter || '进行中'} · 进度 ${Number(arc.progress_pct || 0)}%`;
        card.append(title, sub);
        arcsEl.append(card);
      }
      for (const draft of drafts.slice(-3).reverse()) {
        const card = document.createElement('div');
        card.className = 'life-shelf-chip';
        const title = document.createElement('strong');
        title.textContent = `心事墙便签${draft.reason ? ` · ${draft.reason}` : ''}`;
        const sub = document.createElement('span');
        sub.className = 'muted';
        sub.textContent = draft.text || '';
        card.append(title, sub);
        arcsEl.append(card);
      }
      if (!arcsObj.length && !drafts.length) {
        const empty = document.createElement('div');
        empty.className = 'muted';
        empty.textContent = '把 txt/md 放到 data/her_desk/ 她就会慢慢阅读；或点心事墙写便签。';
        arcsEl.append(empty);
      }

      // Populate Overview corkboard bottom sticky-note & shelf teasers
      const noteTitleEl = byId('life-bulletin-note-title');
      const noteTimeEl = byId('life-bulletin-note-time');
      const noteTeaserEl = byId('life-bulletin-note-teaser');
      if (noteTitleEl) noteTitleEl.textContent = `${currentPersonaName} · 心事墙便签`;
      const latestDraft = drafts.length ? drafts[drafts.length - 1] : null;
      if (noteTimeEl) noteTimeEl.textContent = latestDraft?.reason ? String(latestDraft.reason) : '';
      if (noteTeaserEl) {
        noteTeaserEl.textContent = latestDraft?.text
          ? String(latestDraft.text).slice(0, 88)
          : (st?.bubble ? `「${st.bubble}」` : '点公寓心事墙写下想说的话，或等她散步回来悄悄留便签。');
      }
      const shelfTeaserEl = byId('life-bulletin-shelf-teaser');
      if (shelfTeaserEl) {
        shelfTeaserEl.textContent = '';
        const topArc = arcsObj[0];
        const line1 = document.createElement('div');
        line1.textContent = topArc
          ? `在读：《${topArc.title || topArc.arc_id}》 ${Number(topArc.progress_pct || 0)}%`
          : '在读：书桌暂空（放入 data/her_desk/ 自动阅读）';
        const shelfArr = Array.isArray(st?.shelf_items) ? [...st.shelf_items].reverse() : [];
        const line2 = document.createElement('div');
        line2.textContent = shelfArr.length
          ? `藏品：${shelfArr.slice(0, 3).map((x) => x.title || '小物件').join(' · ')}`
          : '藏品：置物架还是空的，点下方按钮送她第一件礼物~';
        shelfTeaserEl.append(line1, line2);
      }
    }

    const timelineEl = byId('life-world-timeline');
    if (timelineEl) {
      timelineEl.textContent = '';
      const logs = Array.isArray(st?.activity_log) ? [...st.activity_log].reverse() : [];
      if (!logs.length) {
        const empty = document.createElement('div');
        empty.className = 'muted';
        empty.textContent = '今天还没有新的外部记录，她正安静待在小屋里。';
        timelineEl.append(empty);
      } else {
        for (const row of logs.slice(0, 14)) {
          const card = document.createElement('div');
          card.className = 'life-timeline-row';
          const meta = document.createElement('div');
          meta.className = 'life-timeline-meta';
          const locSpan = document.createElement('span');
          const actorTag = row.actor === 'player' ? '你 · ' : '';
          locSpan.textContent = `${actorTag}${locLabel(row.location)}${row.kind === 'work' ? ' · 工作' : ''}`;
          const tsSpan = document.createElement('span');
          tsSpan.textContent = formatRelTs(row.ts);
          meta.append(locSpan, tsSpan);

          const body = document.createElement('div');
          body.className = 'life-timeline-text';
          body.textContent = row.summary || '';
          card.append(meta, body);

          if (row.artifact_ref && /^https?:\/\//i.test(row.artifact_ref)) {
            const linkBtn = document.createElement('button');
            linkBtn.type = 'button';
            linkBtn.className = 'life-timeline-link';
            linkBtn.textContent = '查看真实来源 ↗';
            linkBtn.addEventListener('click', () => {
              if (row.meta?.surf_item_id && window.whaleSurf?.openDetail) {
                setDrawerOpen(false);
                void window.whaleSurf.openDetail(row.meta.surf_item_id);
              } else {
                void window.whaleApp.openExternal?.(row.artifact_ref);
              }
            });
            card.append(linkBtn);
          }
          timelineEl.append(card);
        }
      }
    }
  }

  function renderShopPanel() {
    const panel = byId('life-shop-panel');
    if (!panel || panel.hidden) return;
    const coins = Number(worldState?.coins ?? 120);
    const balEl = byId('life-shop-balance');
    if (balEl) balEl.textContent = `当前贝壳币：🐚 ${coins}（和她聊天自动攒币）`;

    const shopEl = byId('life-shop-items');
    if (shopEl) {
      shopEl.textContent = '';
      for (const item of shopCatalog) {
        const card = document.createElement('div');
        card.className = 'life-shop-card';
        const info = document.createElement('div');
        info.className = 'life-shop-card-info';
        const title = document.createElement('strong');
        title.textContent = `${item.title} · 🐚 ${item.price}`;
        const desc = document.createElement('small');
        desc.textContent = item.desc || '';
        info.append(title, desc);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'surf-mini-btn is-primary';
        btn.textContent = '购买';
        btn.disabled = coins < Number(item.price || 0);
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          const res = await window.whaleApp.lifeWorldShopBuy?.({
            personaId: currentPersonaId,
            itemId: item.id,
          });
          const statusEl = byId('life-shop-status');
          if (res?.ok && res.state) {
            applyWorldState(res.state);
            if (statusEl) statusEl.textContent = `已买下「${item.title}」放进你的背包，现在可以送给她摆上置物架！`;
          } else if (statusEl) {
            statusEl.textContent = res?.error || '购买失败';
          }
          renderShopPanel();
        });
        card.append(info, btn);
        shopEl.append(card);
      }
    }

    const bagEl = byId('life-bag-items');
    if (bagEl) {
      bagEl.textContent = '';
      const inv = Array.isArray(worldState?.inventory) ? worldState.inventory : [];
      if (!inv.length) {
        const empty = document.createElement('div');
        empty.className = 'muted';
        empty.textContent = '背包空空的，先从左边货架挑一件小礼物买下来吧~';
        bagEl.append(empty);
      } else {
        for (const row of inv) {
          const card = document.createElement('div');
          card.className = 'life-shop-card';
          const info = document.createElement('div');
          info.className = 'life-shop-card-info';
          const title = document.createElement('strong');
          title.textContent = row.title || '小物件';
          const sub = document.createElement('small');
          sub.textContent = '已收入背包 · 可送给鲸鱼娘摆上小屋置物架';
          info.append(title, sub);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'surf-mini-btn is-primary';
          btn.textContent = '送给她并上架';
          btn.addEventListener('click', async () => {
            btn.disabled = true;
            const note = String(byId('life-gift-note-input')?.value || '').trim();
            const res = await window.whaleApp.lifeWorldShopGift?.({
              personaId: currentPersonaId,
              invId: row.inv_id,
              note,
            });
            const statusEl = byId('life-shop-status');
            if (res?.ok && res.state) {
              applyWorldState(res.state);
              if (byId('life-gift-note-input')) byId('life-gift-note-input').value = '';
              if (statusEl) statusEl.textContent = `已把「${row.title}」送给她并摆上小屋置物架啦！`;
              showBubble(npc, `哇！谢谢你的「${String(row.title).slice(0, 8)}」`, 5500);
            } else if (statusEl) {
              statusEl.textContent = res?.error || '送礼失败';
            }
            renderShopPanel();
          });
          card.append(info, btn);
          bagEl.append(card);
        }
      }
    }

    const shelfPrev = byId('life-shop-shelf-preview');
    if (shelfPrev) {
      shelfPrev.textContent = '';
      const shelfItems = Array.isArray(worldState?.shelf_items) ? [...worldState.shelf_items].reverse() : [];
      if (!shelfItems.length) {
        const empty = document.createElement('div');
        empty.className = 'muted';
        empty.textContent = '置物架目前还没有陈列礼物。';
        shelfPrev.append(empty);
      } else {
        for (const s of shelfItems.slice(0, 6)) {
          const chip = document.createElement('div');
          chip.className = 'life-shelf-chip';
          const t = document.createElement('strong');
          t.textContent = s.title || '收藏品';
          chip.append(t);
          if (s.note) {
            const n = document.createElement('span');
            n.className = 'muted';
            n.textContent = s.note;
            chip.append(n);
          }
          shelfPrev.append(chip);
        }
      }
    }
  }

  async function openShopPanel(focusBag = false) {
    closeAllModals();
    closePopovers();
    const panel = byId('life-shop-panel');
    if (!panel) return;
    panel.hidden = false;
    if (!shopCatalog.length) {
      const res = await window.whaleApp.lifeWorldShop?.();
      if (res?.ok && Array.isArray(res.items)) shopCatalog = res.items;
    }
    renderShopPanel();
    if (focusBag) byId('life-gift-note-input')?.focus();
  }

  async function installStarterTemplateById(templateId, statusTargetEl) {
    if (!templateId) return false;
    if (statusTargetEl) statusTargetEl.textContent = '正在一键安装官方示例玩法…';
    try {
      const res = await window.whaleApp.lifeWorldPluginsInstallTemplate?.(templateId);
      if (res?.ok) {
        if (Array.isArray(res.objects)) objectsCatalog = res.objects;
        if (Array.isArray(res.templates)) starterTemplates = res.templates;
        renderModWorkshop();
        renderInspectorDrawer();
        renderAllCanvases();
        const modName = res.created?.name || templateId;
        if (statusTargetEl) statusTargetEl.textContent = `已一键安装「${modName}」，现在走去对应地块即可互动！`;
        showBubble(player, `✨ 已建好「${modName}」！`, 4500);
        return true;
      }
      const errText = Array.isArray(res?.errors) ? res.errors.join('；') : (res?.error || '安装失败');
      if (statusTargetEl) statusTargetEl.textContent = errText;
      return false;
    } catch {
      if (statusTargetEl) statusTargetEl.textContent = '安装官方示例玩法失败。';
      return false;
    }
  }

  async function loadStarterTemplates() {
    try {
      const res = await window.whaleApp.lifeWorldPluginsTemplates?.();
      if (res?.ok && Array.isArray(res.templates)) {
        starterTemplates = res.templates;
        renderModWorkshop();
      }
    } catch { /* ignore */ }
  }

  function setBoardTab(tabName) {
    const mapped = tabName === 'overview' ? 'residents' : tabName;
    const clean = ['residents', 'journal', 'mods'].includes(mapped) ? mapped : 'residents';
    activeBoardTab = clean;
    document.querySelectorAll('.life-board-tab').forEach((btn) => {
      const on = btn.dataset.boardTab === clean;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.life-board-pane').forEach((pane) => {
      pane.hidden = pane.dataset.boardPane !== clean;
    });
    if (clean === 'residents') {
      renderBoardTownStatus();
      renderBoardResidents();
      if (!neighborProfiles.length) void loadNeighborProfiles();
    } else if (clean === 'mods') {
      renderBoardMcpList();
      renderBoardModsList();
      if (!objectsCatalog.length) void loadObjectsCatalog();
      if (!mcpBindings.length) void loadMcpBindingsStatus();
    }
  }

  async function loadNeighborProfiles() {
    try {
      const res = await window.whaleApp.lifeWorldNeighbors?.(currentPersonaId);
      if (res?.ok && Array.isArray(res.neighbors)) {
        neighborProfiles = res.neighbors;
        renderBoardResidents();
      }
    } catch { /* ignore */ }
  }

  function renderBoardResidents() {
    const listEl = byId('life-board-residents-list');
    if (!listEl) return;
    listEl.textContent = '';
    const liveMap = new Map();
    for (const row of (Array.isArray(worldState?.neighbors) ? worldState.neighbors : [])) {
      if (row?.id) liveMap.set(String(row.id), row);
    }
    const profiles = neighborProfiles.length
      ? neighborProfiles
      : (Array.isArray(worldState?.neighbors) ? worldState.neighbors : []);

    const countRibbon = byId('life-bulletin-residents-count');
    if (countRibbon) {
      countRibbon.textContent = `在镇住民去向墙 · ${profiles.length + 1} 位`;
    }

    const spriteClassFor = (id) => {
      if (id === 'claude') return 'is-claude';
      if (id === 'qwen') return 'is-qwen';
      if (id === 'grok') return 'is-grok';
      return 'is-whale';
    };
    const pinClassFor = (id) => {
      if (id === 'claude') return 'is-rust';
      if (id === 'qwen') return 'is-indigo';
      if (id === 'grok') return 'is-gold';
      return 'is-blue';
    };
    const accentFor = (id, fallback) => {
      if (fallback) return fallback;
      if (id === 'claude') return '#a64e2a';
      if (id === 'qwen') return '#42569e';
      if (id === 'grok') return '#98621a';
      return '#365882';
    };

    // 1) Companion Pinned Postcard
    const compCard = document.createElement('article');
    compCard.className = 'life-resident-card';
    const compPin = document.createElement('span');
    compPin.className = 'life-pin is-blue life-resident-pin-top';
    compCard.append(compPin);

    const compTop = document.createElement('div');
    compTop.className = 'life-resident-postcard-top';
    const compPortrait = document.createElement('div');
    compPortrait.className = 'life-resident-portrait-box is-whale';
    const compSprite = document.createElement('div');
    compSprite.className = 'life-resident-sprite is-whale';
    compPortrait.append(compSprite);

    const compInfo = document.createElement('div');
    compInfo.className = 'life-resident-info-col';
    const compNameRow = document.createElement('div');
    compNameRow.className = 'life-resident-name-row';
    const cName = document.createElement('strong');
    cName.textContent = currentPersonaName;
    cName.style.color = '#365882';
    const compMoodStamp = document.createElement('span');
    compMoodStamp.className = 'life-resident-mood-stamp';
    compMoodStamp.textContent = worldState?.mood?.label || '平静惬意';
    compNameRow.append(cName, compMoodStamp);

    const cRole = document.createElement('div');
    cRole.className = 'life-resident-role-sub';
    cRole.textContent = '主角搭档 · 温馨公寓';
    const compLive = document.createElement('div');
    compLive.className = 'life-resident-live';
    compLive.textContent = `此刻：${locLabel(worldState?.location || 'home:sofa')}`;
    compInfo.append(compNameRow, cRole, compLive);
    compTop.append(compPortrait, compInfo);
    compCard.append(compTop);

    const compThought = document.createElement('p');
    compThought.className = 'life-resident-thought';
    const cues = Array.isArray(worldState?.brain_cues) ? worldState.brain_cues.filter(Boolean) : [];
    compThought.textContent = worldState?.bubble
      ? `「${worldState.bubble}」`
      : (cues.length ? `惦记着：${cues.slice(0, 2).join('；')}` : '「正安静待在小屋里等你随时来找我聊天~」');
    compCard.append(compThought);

    const compActions = document.createElement('div');
    compActions.className = 'life-resident-card-actions';
    const goCompBtn = document.createElement('button');
    goCompBtn.type = 'button';
    goCompBtn.className = 'life-signpost-btn';
    goCompBtn.textContent = '去找 TA';
    goCompBtn.addEventListener('click', () => {
      const targetScene = getEffectiveNpcScene(worldState);
      setDrawerOpen(false);
      if (viewScene !== targetScene) switchScene(targetScene, locLabel(worldState?.location || 'home:sofa'));
      terrariumFollowNpc = true;
      syncViewModeUi();
    });
    const compTeaBtn = document.createElement('button');
    compTeaBtn.type = 'button';
    compTeaBtn.className = 'life-signpost-btn is-primary';
    compTeaBtn.textContent = '邀茶话会';
    compTeaBtn.addEventListener('click', () => {
      setDrawerOpen(false);
      void triggerGroupTheater({ triggerKind: 'auto', participants: ['deepseek', 'claude', 'qwen'] });
    });
    compActions.append(goCompBtn, compTeaBtn);
    compCard.append(compActions);
    listEl.append(compCard);

    if (!profiles.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = '正在加载小镇住民档案…';
      listEl.append(empty);
      return;
    }

    // 2) Neighbor Pinned Postcards (Claude / Qwen / Grok)
    for (const prof of profiles) {
      const nid = String(prof.id || '');
      const live = liveMap.get(nid) || prof;
      const card = document.createElement('article');
      card.className = 'life-resident-card';

      const pin = document.createElement('span');
      pin.className = `life-pin ${pinClassFor(nid)} life-resident-pin-top`;
      card.append(pin);

      const top = document.createElement('div');
      top.className = 'life-resident-postcard-top';
      const sprCls = spriteClassFor(nid);
      const portrait = document.createElement('div');
      portrait.className = `life-resident-portrait-box ${sprCls}`;
      const sprite = document.createElement('div');
      sprite.className = `life-resident-sprite ${sprCls}`;
      portrait.append(sprite);

      const info = document.createElement('div');
      info.className = 'life-resident-info-col';
      const nameRow = document.createElement('div');
      nameRow.className = 'life-resident-name-row';
      const strong = document.createElement('strong');
      strong.textContent = prof.name || nid;
      strong.style.color = accentFor(nid, prof.accent);
      nameRow.append(strong);
      const moodLbl = live.mood_label || prof.mood_label;
      if (moodLbl) {
        const moodStamp = document.createElement('span');
        moodStamp.className = 'life-resident-mood-stamp';
        moodStamp.textContent = moodLbl;
        nameRow.append(moodStamp);
      }

      const roleSub = document.createElement('div');
      roleSub.className = 'life-resident-role-sub';
      roleSub.textContent = prof.title || '栖隅住民';

      const liveTag = document.createElement('div');
      liveTag.className = 'life-resident-live';
      const livePlace = locLabel(live.location || '');
      liveTag.textContent = `此刻：${livePlace}`;

      info.append(nameRow, roleSub, liveTag);
      top.append(portrait, info);
      card.append(top);

      const thoughtTxt = live.live_thought || prof.live_thought || live.status_text || prof.contrast_summary || '';
      if (thoughtTxt) {
        const thoughtP = document.createElement('p');
        thoughtP.className = 'life-resident-thought';
        thoughtP.textContent = thoughtTxt.startsWith('「') ? thoughtTxt : `「${thoughtTxt}」`;
        card.append(thoughtP);
      }

      const acts = document.createElement('div');
      acts.className = 'life-resident-card-actions';
      const goBtn = document.createElement('button');
      goBtn.type = 'button';
      goBtn.className = 'life-signpost-btn';
      goBtn.textContent = '去找 TA';
      goBtn.addEventListener('click', () => {
        const targetScene = normScene(live.interior_scene || live.scene, 'town');
        setDrawerOpen(false);
        if (viewScene !== targetScene) switchScene(targetScene, `去找 ${prof.name || nid}`);
        const actor = neighborActors.get(nid);
        if (actor && viewMode === 'terrarium') {
          terrariumFollowNpc = false;
          terrariumCamTarget.scene = targetScene;
          terrariumCamTarget.x = actor.x;
          terrariumCamTarget.y = actor.y;
          syncViewModeUi();
        }
      });
      const teaBtn = document.createElement('button');
      teaBtn.type = 'button';
      teaBtn.className = 'life-signpost-btn is-primary';
      teaBtn.textContent = '邀茶话会';
      teaBtn.addEventListener('click', () => {
        setDrawerOpen(false);
        const partner = nid === 'grok' ? 'claude' : 'grok';
        void triggerGroupTheater({ triggerKind: 'auto', participants: [nid, partner, 'deepseek'] });
      });
      acts.append(goBtn, teaBtn);
      card.append(acts);

      const details = document.createElement('details');
      details.className = 'life-resident-details';
      const summary = document.createElement('summary');
      const bondScore = Math.max(0, Math.min(100, Number(live.bond_score ?? prof.bond_score ?? 15)));
      const bondTier = String(live.bond_tier || prof.bond_tier || '初识邻里');
      summary.textContent = `档案与默契 · ${bondTier} (${bondScore}/100)`;
      const dBody = document.createElement('div');
      dBody.className = 'life-resident-details-body';

      const rawEntries = Array.isArray(live.memory_entries) && live.memory_entries.length
        ? live.memory_entries
        : (Array.isArray(prof.memory_entries) && prof.memory_entries.length ? prof.memory_entries : []);
      const memEntries = rawEntries.length
        ? rawEntries.slice(-4).reverse()
        : (Array.isArray(live.memories) && live.memories.length
          ? live.memories
          : (Array.isArray(prof.memories) ? prof.memories : [])
        ).slice(-4).reverse().map((txt) => ({ id: '', text: String(txt) }));
      for (const entry of memEntries) {
        const item = document.createElement('div');
        item.className = 'life-resident-memory-item';
        const txtSpan = document.createElement('span');
        txtSpan.className = 'life-resident-memory-text';
        txtSpan.textContent = `共同回忆：${entry.text}`;
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'life-resident-memory-del';
        delBtn.title = '删除这条邻里羁绊回忆';
        delBtn.setAttribute('aria-label', '删除这条邻里羁绊回忆');
        delBtn.textContent = '×';
        delBtn.addEventListener('click', async () => {
          delBtn.disabled = true;
          try {
            await deleteNeighborBondMemory(nid, entry.id, entry.text);
          } finally {
            delBtn.disabled = false;
          }
        });
        item.append(txtSpan, delBtn);
        dBody.append(item);
      }
      if (prof.persona_brief) {
        const briefP = document.createElement('p');
        briefP.className = 'life-resident-meta';
        briefP.textContent = prof.persona_brief;
        dBody.append(briefP);
      }
      if (prof.quirks) {
        const qP = document.createElement('p');
        qP.className = 'life-resident-sub';
        qP.textContent = `标志小细节：${prof.quirks}`;
        dBody.append(qP);
      }
      if (prof.speech_style) {
        const styleP = document.createElement('p');
        styleP.className = 'life-resident-sub';
        styleP.textContent = `说话风格：${prof.speech_style}`;
        dBody.append(styleP);
      }
      if (prof.schedule_summary) {
        const schedP = document.createElement('p');
        schedP.className = 'life-resident-sub';
        schedP.textContent = `日常作息：${prof.schedule_summary}`;
        dBody.append(schedP);
      }

      const noteRow = document.createElement('div');
      noteRow.className = 'life-resident-note-row';
      const input = document.createElement('input');
      input.type = 'text';
      input.maxLength = 240;
      input.placeholder = '补充人设细节或口癖（茶话会导演自动生效）';
      input.value = String(prof.custom_note || '');
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'surf-mini-btn is-primary';
      saveBtn.textContent = '保存';
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        try {
          const res = await window.whaleApp.lifeWorldNeighborSave?.({
            neighborId: nid,
            customNote: input.value.trim(),
          });
          if (res?.ok) {
            if (Array.isArray(res.neighbors)) neighborProfiles = res.neighbors;
            showSelfFeedback(`已保存 ${prof.name || nid} 的补充人设~`, 2800);
          } else {
            showSelfFeedback(res?.error || '保存失败', 3200);
          }
        } finally {
          saveBtn.disabled = false;
        }
      });
      noteRow.append(input, saveBtn);
      dBody.append(noteRow);

      details.append(summary, dBody);
      card.append(details);
      listEl.append(card);
    }
  }

  async function toggleModEnabled(modId, enabled, statusEl) {
    const res = await window.whaleApp.lifeWorldPluginsToggle?.({ modId, enabled });
    if (res?.ok) {
      if (Array.isArray(res.objects)) objectsCatalog = res.objects;
      if (Array.isArray(res.templates)) starterTemplates = res.templates;
      renderInspectorDrawer();
      renderModWorkshop();
      renderAllCanvases();
      const msg = enabled ? `已启用 Mod（${modId}）` : `已停用 Mod（${modId}），配置仍保留`;
      if (statusEl) statusEl.textContent = msg;
      showSelfFeedback(msg, 3000);
    } else {
      const errMsg = res?.error || '切换 Mod 状态失败';
      if (statusEl) statusEl.textContent = errMsg;
      showSelfFeedback(errMsg, 3200);
    }
  }

  async function deleteModById(modId, modName, statusEl) {
    const okConfirm = window.confirm(`确定要卸载「${modName || modId}」吗？\n这会删除 data/life_plugins/${modId}/ 目录并移除它在小镇里的摆放。`);
    if (!okConfirm) return;
    const res = await window.whaleApp.lifeWorldPluginsDelete?.({ modId, personaId: currentPersonaId });
    if (res?.ok) {
      if (Array.isArray(res.objects)) objectsCatalog = res.objects;
      if (Array.isArray(res.templates)) starterTemplates = res.templates;
      if (res.state) applyWorldState(res.state);
      renderInspectorDrawer();
      renderModWorkshop();
      renderAllCanvases();
      const msg = `已卸载 Mod「${modName || modId}」`;
      if (statusEl) statusEl.textContent = msg;
      showSelfFeedback(msg, 3200);
    } else {
      const errMsg = res?.error || '卸载 Mod 失败';
      if (statusEl) statusEl.textContent = errMsg;
      showSelfFeedback(errMsg, 3400);
    }
  }

  const MOD_ARCHETYPE_LABELS = {
    '': '通用互动摆件',
    plot_grid: '种植菜园',
    timed_gather: '采集探索',
    companion_pet: '牧场小动物',
    shop_stall: '集市摊位 / 扭蛋',
  };

  const MOD_SPRITE_EMOJI = {
    pet_cat: '🐱',
    pet_dog: '🐶',
    farm_sheep: '🐑',
    farm_chicken: '🐥',
    crop_patch: '🍓',
    fishing_spot: '🎣',
    mine_cart: '⛏️',
    gacha_machine: '🎰',
    flower_stall: '💐',
    tea_cart: '🧋',
    potted_plant: '🪴',
    coffee_cup: '☕',
    vinyl_player: '💿',
    arcade_cabinet: '🕹️',
    book_stack: '📚',
    snack_box: '🍪',
    desk_toy: '🧸',
  };

  function slugifyAutoModId(name) {
    const ascii = String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 28);
    if (ascii.length >= 2) return ascii;
    let hash = 2166136261;
    const raw = String(name || 'mod');
    for (let i = 0; i < raw.length; i += 1) {
      hash ^= raw.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `mod_${(hash >>> 0).toString(36).slice(0, 8)}`;
  }

  function setModTab(tabName) {
    const clean = ['installed', 'gallery', 'studio', 'skins'].includes(tabName) ? tabName : 'installed';
    activeModTab = clean;
    document.querySelectorAll('.life-mod-tab').forEach((btn) => {
      const on = btn.dataset.modTab === clean;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.life-mod-pane').forEach((pane) => {
      pane.hidden = pane.dataset.modPane !== clean;
    });
    if (clean === 'studio') updateModStudioPreview();
    if (clean === 'skins') {
      renderSkinWorkshop();
      startSkinPreviewLoop();
    } else {
      stopSkinPreviewLoop();
    }
  }

  function buildModSpecFromForm() {
    const modName = String(byId('life-mod-name')?.value || '').trim();
    const rawId = String(byId('life-mod-id')?.value || '').trim().toLowerCase();
    const modId = rawId || editingModId || slugifyAutoModId(modName || 'custom_item');
    const rawLoc = String(byId('life-mod-location')?.value || 'home:sofa');
    const location = rawLoc === '__custom__' ? `plot:${modId.slice(0, 36)}` : rawLoc;
    const archetype = String(byId('life-mod-archetype')?.value || '').trim();
    const spriteTag = String(byId('life-mod-sprite')?.value || 'desk_toy');
    const palette = String(byId('life-mod-palette')?.value || 'sea_teal');
    const visualPreset = String(byId('life-mod-visual-preset')?.value || '').trim();
    const actionLabel = String(byId('life-mod-action-label')?.value || '').trim() || '互动一下';
    const fatigueDelta = Number(byId('life-mod-fatigue')?.value ?? -0.1);
    const cooldownMin = Number(byId('life-mod-cooldown')?.value ?? 45);
    const hint = String(byId('life-mod-hint')?.value || '').trim();
    const spec = {
      schema_version: archetype ? 2 : 1,
      id: modId,
      name: modName || '未命名设施',
      location,
      sprite_tag: spriteTag,
      palette_preset: palette,
      ...(visualPreset ? { visual_preset: visualPreset } : {}),
      affordances: [
        {
          id: archetype === 'plot_grid' ? 'plant_water' : (archetype === 'companion_pet' ? 'feed_pet' : 'interact'),
          label: actionLabel,
          satisfies: fatigueDelta < 0 ? { fatigue: 0.7 } : { curiosity: 0.65 },
          fatigue_delta: Number.isFinite(fatigueDelta) ? fatigueDelta : -0.1,
          cooldown_min: Number.isFinite(cooldownMin) ? cooldownMin : 45,
          narrative_hint: hint,
        },
      ],
    };
    if (archetype) {
      spec.archetype = archetype;
      if (archetype === 'plot_grid') {
        spec.vars = { stages: '111000' };
        spec.gameplay = { slots: 6, crop_name: spec.name, reward_coins: 24, reward_icon: 'cake' };
        spec.affordances.push({
          id: 'harvest',
          label: `收获${spec.name.slice(0, 8)}`,
          satisfies: { curiosity: 0.45, social: 0.25 },
          fatigue_delta: 0.03,
          cooldown_min: Math.max(5, Math.min(spec.affordances[0].cooldown_min, 15)),
          narrative_hint: hint,
        });
      } else if (archetype === 'companion_pet') {
        spec.vars = { hunger: 65, affinity: 20 };
        spec.gameplay = {
          species: spriteTag.includes('chicken') ? 'chicken' : (spriteTag.includes('cat') ? 'cat' : 'sheep'),
          product_name: `${spec.name}小礼物`,
          reward_coins: 20,
          reward_icon: 'whale',
        };
        spec.affordances.push({
          id: 'collect_produce',
          label: '收获贴心小产出',
          satisfies: { curiosity: 0.35 },
          fatigue_delta: 0.02,
          cooldown_min: 30,
          narrative_hint: hint,
        });
      } else if (archetype === 'timed_gather') {
        spec.gameplay = {
          verb: actionLabel.slice(0, 12),
          loot_table: [
            { id: `${modId}_common`, title: `${spec.name}常见收获`, weight: 65, coins: 15, icon: 'soda', rarity: 'common' },
            { id: `${modId}_rare`, title: `${spec.name}稀有珍藏`, weight: 25, coins: 38, icon: 'whale', rarity: 'rare', to_bag: true },
          ],
        };
      } else if (archetype === 'shop_stall') {
        spec.gameplay = {
          verb: actionLabel.slice(0, 12),
          cost_coins: 15,
          loot_table: [
            { id: `${modId}_gift`, title: `${spec.name}限定小物`, weight: 60, coins: 0, icon: 'whale', rarity: 'rare', to_bag: true },
            { id: `${modId}_luck`, title: `${spec.name}幸运签`, weight: 40, coins: 22, icon: 'candle', rarity: 'common' },
          ],
        };
      }
    }
    return spec;
  }

  function updateModStudioPreview() {
    const spec = buildModSpecFromForm();
    const bubbleEl = byId('life-mod-preview-bubble');
    const titleEl = byId('life-mod-preview-title');
    const subEl = byId('life-mod-preview-sub');
    const badgeEl = byId('life-mod-preview-badge');
    const imgEl = byId('life-mod-preview-sprite');
    const clearBtn = byId('life-mod-sprite-clear');
    const jsonEl = byId('life-mod-json-preview');

    const firstAff = spec.affordances?.[0];
    if (bubbleEl) bubbleEl.textContent = `「${firstAff?.label || '互动一下'}」`;
    if (titleEl) titleEl.textContent = `${spec.name} (${spec.id})`;
    if (subEl) {
      const archLabel = MOD_ARCHETYPE_LABELS[spec.archetype || ''] || spec.archetype || '通用互动摆件';
      subEl.textContent = `${locLabel(spec.location)} · ${archLabel}`;
    }
    if (pendingModSpriteDataUrl && imgEl && badgeEl) {
      imgEl.src = pendingModSpriteDataUrl;
      imgEl.hidden = false;
      badgeEl.hidden = true;
      if (clearBtn) clearBtn.hidden = false;
    } else if (imgEl && badgeEl) {
      imgEl.hidden = true;
      imgEl.removeAttribute('src');
      badgeEl.hidden = false;
      badgeEl.textContent = MOD_SPRITE_EMOJI[spec.sprite_tag] || '🧩';
      if (clearBtn) clearBtn.hidden = true;
    }
    if (jsonEl) {
      jsonEl.textContent = JSON.stringify(spec, null, 2);
    }
  }

  function resetModStudio() {
    editingModId = '';
    pendingModSpriteDataUrl = '';
    byId('life-mod-form')?.reset();
    const fileInput = byId('life-mod-sprite-file');
    if (fileInput) fileInput.value = '';
    const hintEl = byId('life-mod-sprite-hint');
    if (hintEl) hintEl.textContent = '可选 ≤512KB PNG';
    const modeLabel = byId('life-mod-studio-mode-label');
    if (modeLabel) modeLabel.textContent = '极简造物（自动生成 Mod ID，高级项已折叠）';
    const cancelBtn = byId('life-mod-cancel-edit-btn');
    if (cancelBtn) cancelBtn.hidden = true;
    const submitBtn = byId('life-mod-create-btn');
    if (submitBtn) submitBtn.textContent = '创建并立即放进小镇';
    const resBox = byId('life-mod-preview-result');
    if (resBox) {
      resBox.hidden = true;
      resBox.textContent = '';
    }
    updateModStudioPreview();
  }

  function loadModIntoStudioForEdit(mod) {
    if (!mod) return;
    editingModId = String(mod.object_id || mod.id || '');
    pendingModSpriteDataUrl = '';
    const idEl = byId('life-mod-id');
    const nameEl = byId('life-mod-name');
    const locEl = byId('life-mod-location');
    const archEl = byId('life-mod-archetype');
    const sprEl = byId('life-mod-sprite');
    const palEl = byId('life-mod-palette');
    const visEl = byId('life-mod-visual-preset');
    const actEl = byId('life-mod-action-label');
    const fatEl = byId('life-mod-fatigue');
    const cdEl = byId('life-mod-cooldown');
    const hintEl = byId('life-mod-hint');
    if (idEl) idEl.value = editingModId;
    if (nameEl) nameEl.value = String(mod.name || '');
    if (locEl) {
      const targetLoc = String(mod.location || 'home:sofa');
      const hasOpt = Array.from(locEl.options).some((o) => o.value === targetLoc);
      locEl.value = hasOpt ? targetLoc : '__custom__';
    }
    if (archEl) archEl.value = String(mod.archetype || '');
    if (sprEl && mod.sprite_tag) sprEl.value = String(mod.sprite_tag);
    if (palEl && mod.palette_preset) palEl.value = String(mod.palette_preset);
    if (visEl) visEl.value = String(mod.visual_preset || '');
    const aff = Array.isArray(mod.affordances) ? mod.affordances[0] : null;
    if (actEl) actEl.value = String(aff?.label || '互动一下');
    if (fatEl) fatEl.value = String(aff?.fatigue_delta ?? -0.1);
    if (cdEl) cdEl.value = String(aff?.cooldown_min ?? 45);
    if (hintEl) hintEl.value = String(aff?.narrative_hint || '');

    const modeLabel = byId('life-mod-studio-mode-label');
    if (modeLabel) modeLabel.textContent = `正在编辑 Mod：${mod.name || editingModId}（保存将更新 object.json）`;
    const cancelBtn = byId('life-mod-cancel-edit-btn');
    if (cancelBtn) cancelBtn.hidden = false;
    const submitBtn = byId('life-mod-create-btn');
    if (submitBtn) submitBtn.textContent = '保存修改并热重载';
    const sprHint = byId('life-mod-sprite-hint');
    if (sprHint) sprHint.textContent = mod.has_custom_sprite ? '已存有自定义 sprite.png（重选可覆盖）' : '可选 ≤512KB PNG';
    setModTab('studio');
    updateModStudioPreview();
  }

  async function runModStudioPreview(specOverride = null) {
    const resBox = byId('life-mod-preview-result');
    const btn = byId('life-mod-preview-run-btn');
    const spec = specOverride || buildModSpecFromForm();
    if (btn) btn.disabled = true;
    if (resBox) {
      resBox.hidden = false;
      resBox.classList.remove('is-error');
      resBox.textContent = '正在纯内存校验并试跑一次互动…';
    }
    try {
      const res = await window.whaleApp.lifeWorldPluginsPreview?.({
        spec,
        personaId: currentPersonaId,
      });
      if (!resBox) return;
      resBox.textContent = '';
      if (res?.ok) {
        resBox.classList.remove('is-error');
        const sr = res.sample_result || {};
        const head = document.createElement('strong');
        head.textContent = `✅ 校验通过 · 试跑动作「${sr.action_label || '互动'}」`;
        const sum = document.createElement('span');
        sum.textContent = sr.summary || '互动执行正常。';
        const bub = document.createElement('small');
        const coinNote = sr.coins_delta ? ` · 贝壳币 ${sr.coins_delta > 0 ? '+' : ''}${sr.coins_delta}` : '';
        bub.textContent = `气泡预览：${sr.bubble || '…'}${coinNote}`;
        resBox.append(head, sum, bub);
        const bubbleEl = byId('life-mod-preview-bubble');
        if (bubbleEl && sr.bubble) bubbleEl.textContent = `「${sr.bubble}」`;
      } else {
        resBox.classList.add('is-error');
        const errs = Array.isArray(res?.errors) ? res.errors.join('；') : (res?.error || '校验未通过');
        resBox.textContent = `❌ 试跑未通过：${errs}`;
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function enterSandboxPlaceMod(modId) {
    if (!modId) return;
    closeAllModals();
    setDrawerOpen(false);
    if (viewScene !== 'sandbox') switchScene('sandbox', '山谷建造摆放 Mod');
    sandboxBuildMode = true;
    sandboxTool = 'place';
    sandboxBlueprint = `mod:${modId}`;
    sandboxMovingItem = null;
    syncSandboxModBlueprintOptions();
    const sel = byId('life-sandbox-blueprint');
    if (sel) sel.value = sandboxBlueprint;
    syncSandboxBarUi();
    showSelfFeedback('已在山谷建造栏选中该 Mod，点击绿色空地即可摆放位置~', 3600);
  }

  function buildModManagementCard(mod, statusEl, { closeModalsOnLocate = false, allowEditInStudio = false } = {}) {
    const isEnabled = mod.enabled !== false;
    const card = document.createElement('div');
    card.className = 'life-shop-card';
    const info = document.createElement('div');
    info.className = 'life-shop-card-info';
    const t = document.createElement('strong');
    const iconLead = MOD_SPRITE_EMOJI[mod.sprite_tag] || '🧩';
    t.textContent = `${iconLead} ${mod.name} (${mod.object_id})`;
    if (!isEnabled) {
      const badge = document.createElement('span');
      badge.className = 'life-mod-badge-off';
      badge.textContent = '已停用';
      t.append(badge);
    }
    const s = document.createElement('small');
    const archTag = mod.archetype ? ` · ${MOD_ARCHETYPE_LABELS[mod.archetype] || mod.archetype}` : '';
    const sprTag = mod.has_custom_sprite ? ' · 自定义PNG' : '';
    s.textContent = `位置：${locLabel(mod.location)}${archTag}${sprTag}`;
    info.append(t, s);

    const actions = document.createElement('div');
    actions.className = 'life-shop-card-actions';

    if (isEnabled) {
      if (mod.scene === 'sandbox' && !renderer?.PLOT_METADATA?.[mod.location]?.anchored) {
        const placeBtn = document.createElement('button');
        placeBtn.type = 'button';
        placeBtn.className = 'surf-mini-btn';
        placeBtn.textContent = '🔨 摆放';
        placeBtn.addEventListener('click', () => enterSandboxPlaceMod(mod.object_id));
        actions.append(placeBtn);
      }
      const locBtn = document.createElement('button');
      locBtn.type = 'button';
      locBtn.className = 'surf-mini-btn';
      locBtn.textContent = '定位';
      locBtn.addEventListener('click', () => {
        if (closeModalsOnLocate) closeAllModals();
        setDrawerOpen(false);
        const targetScene = normScene(mod.scene, 'sandbox');
        if (viewScene !== targetScene) switchScene(targetScene, mod.name || mod.object_id);
      });
      actions.append(locBtn);

      const aff = Array.isArray(mod.affordances) && mod.affordances[0];
      if (aff) {
        const actBtn = document.createElement('button');
        actBtn.type = 'button';
        actBtn.className = 'surf-mini-btn';
        actBtn.textContent = aff.label || '互动';
        actBtn.addEventListener('click', () => {
          if (closeModalsOnLocate) closeAllModals();
          void triggerObjectAction(mod.object_id, aff.id, {
            showPlayerFeedback: true,
            performedBy: mod.scene !== 'home' ? 'player' : 'companion',
          });
        });
        actions.append(actBtn);
      }
    }

    if (allowEditInStudio) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'surf-mini-btn';
      editBtn.textContent = '编辑';
      editBtn.addEventListener('click', () => loadModIntoStudioForEdit(mod));
      actions.append(editBtn);
    }

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'surf-mini-btn';
    toggleBtn.textContent = isEnabled ? '停用' : '启用';
    toggleBtn.addEventListener('click', () => {
      toggleBtn.disabled = true;
      void toggleModEnabled(mod.object_id, !isEnabled, statusEl).finally(() => {
        toggleBtn.disabled = false;
      });
    });
    actions.append(toggleBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'surf-mini-btn is-danger';
    delBtn.textContent = '卸载';
    delBtn.addEventListener('click', () => {
      delBtn.disabled = true;
      void deleteModById(mod.object_id, mod.name, statusEl).finally(() => {
        delBtn.disabled = false;
      });
    });
    actions.append(delBtn);

    card.append(info, actions);
    return card;
  }

  async function loadMcpBindingsStatus() {
    try {
      const res = await window.whaleApp.lifeWorldMcpStatus?.();
      if (res?.ok) {
        mcpBindings = Array.isArray(res.bindings) ? res.bindings : [];
        mcpServers = Array.isArray(res.servers) ? res.servers : [];
        renderBoardMcpList();
      }
    } catch { /* ignore */ }
  }

  function renderBoardMcpList() {
    const listEl = byId('life-board-mcp-list');
    if (!listEl) return;
    listEl.textContent = '';
    if (!mcpBindings.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = '正在读取地标建筑只读实源与 MCP 插座状态…';
      listEl.append(empty);
      return;
    }

    for (const b of mcpBindings) {
      const card = document.createElement('div');
      card.className = 'life-mcp-card';

      const head = document.createElement('div');
      head.className = 'life-mcp-card-head';
      const titleBox = document.createElement('div');
      titleBox.className = 'life-mcp-card-title';

      const dot = b.health_status === 'ok'
        ? '🟢'
        : (b.health_status === 'degraded' ? '🟡' : (b.enabled ? '⚪' : '⏸️'));
      const strong = document.createElement('strong');
      strong.textContent = `${dot} ${b.icon || '🔌'} ${b.building_name}`;
      const sub = document.createElement('small');
      const syncTxt = b.last_sync_ts ? ` · 上次同步 ${formatRelTs(b.last_sync_ts)}${b.cached ? '（缓存）' : ''}` : ' · 尚未同步';
      sub.textContent = `${b.source_label || '内置实源'}${syncTxt}`;
      titleBox.append(strong, sub);

      const testBtn = document.createElement('button');
      testBtn.type = 'button';
      testBtn.className = 'surf-mini-btn';
      testBtn.textContent = '🔄 同步';
      testBtn.addEventListener('click', async () => {
        testBtn.disabled = true;
        testBtn.textContent = '同步中…';
        try {
          const res = await window.whaleApp.lifeWorldMcpBindingTest?.({
            buildingId: b.building_id,
            forceRefresh: true,
          });
          if (Array.isArray(res?.bindings)) mcpBindings = res.bindings;
          renderBoardMcpList();
          if (res?.ok) {
            showSelfFeedback(`「${b.building_name}」实源同步成功~`, 2800);
          } else {
            const note = res?.result?.human_note || res?.error || '外部接口暂不可用，已自动降级。';
            showSelfFeedback(`「${b.building_name}」已降级：${note}`, 3600);
          }
        } finally {
          testBtn.disabled = false;
          testBtn.textContent = '🔄 同步';
        }
      });
      head.append(titleBox, testBtn);
      card.append(head);

      if (b.health_status === 'degraded' && b.last_error) {
        const degP = document.createElement('p');
        degP.className = 'life-mcp-preview is-degraded';
        degP.textContent = `降级提示：外面的接口有点卡（${b.last_error}），已回落内置内容。`;
        card.append(degP);
      } else if (b.preview_text) {
        const prevP = document.createElement('p');
        prevP.className = 'life-mcp-preview';
        prevP.textContent = b.preview_text;
        card.append(prevP);
      } else if (b.desc) {
        const descP = document.createElement('p');
        descP.className = 'life-resident-sub';
        descP.textContent = b.desc;
        card.append(descP);
      }

      const details = document.createElement('details');
      details.className = 'life-resident-details';
      const summary = document.createElement('summary');
      summary.textContent = `⚙️ 配置数据源（缓存 TTL ${b.cache_ttl_min || 15} 分钟）`;

      const form = document.createElement('form');
      form.className = 'life-mcp-form';

      const modeLabel = document.createElement('label');
      modeLabel.textContent = '数据源类型';
      const modeSel = document.createElement('select');
      [
        ['builtin', '内置本地实源（零配置推荐）'],
        ['rss', '外部只读 RSS / Atom 订阅'],
        ['mcp', '外部只读 MCP 工具'],
      ].forEach(([val, lbl]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = lbl;
        if (b.mode === val) opt.selected = true;
        modeSel.append(opt);
      });
      modeLabel.append(modeSel);

      const rssLabel = document.createElement('label');
      rssLabel.textContent = 'RSS / Atom 订阅地址（仅 https:// 或 http://）';
      const rssInput = document.createElement('input');
      rssInput.type = 'url';
      rssInput.placeholder = 'https://example.com/feed.xml';
      rssInput.value = b.rss_url || '';
      rssLabel.append(rssInput);

      const srvLabel = document.createElement('label');
      srvLabel.textContent = 'MCP 服务 ID（需先在 life_world_mcp.json 配置）';
      const srvInput = document.createElement('input');
      srvInput.type = 'text';
      srvInput.placeholder = mcpServers.length ? `可用：${mcpServers.map((s) => s.id).join(', ')}` : '如：weekly_mcp';
      srvInput.value = b.mcp_server_id || '';
      srvLabel.append(srvInput);

      const toolLabel = document.createElement('label');
      toolLabel.textContent = '只读 MCP 工具名（写/执行词自动拦截）';
      const toolInput = document.createElement('input');
      toolInput.type = 'text';
      toolInput.placeholder = '如：get_latest_digest';
      toolInput.value = b.mcp_tool || '';
      toolLabel.append(toolInput);

      const ttlLabel = document.createElement('label');
      ttlLabel.textContent = '缓存时间 TTL（分钟，1–60）';
      const ttlInput = document.createElement('input');
      ttlInput.type = 'number';
      ttlInput.min = '1';
      ttlInput.max = '60';
      ttlInput.value = String(b.cache_ttl_min || 15);
      ttlLabel.append(ttlInput);

      const syncFieldVisibility = () => {
        const m = modeSel.value;
        rssLabel.hidden = m !== 'rss';
        srvLabel.hidden = m !== 'mcp';
        toolLabel.hidden = m !== 'mcp';
      };
      modeSel.addEventListener('change', syncFieldVisibility);
      syncFieldVisibility();

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'surf-mini-btn is-primary';
      saveBtn.textContent = '保存地标绑定';

      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        saveBtn.disabled = true;
        try {
          const res = await window.whaleApp.lifeWorldMcpBindingSave?.({
            buildingId: b.building_id,
            mode: modeSel.value,
            enabled: true,
            rssUrl: rssInput.value.trim(),
            mcpServerId: srvInput.value.trim(),
            mcpTool: toolInput.value.trim(),
            cacheTtlMin: Number(ttlInput.value || 15),
          });
          if (res?.ok) {
            if (Array.isArray(res.bindings)) mcpBindings = res.bindings;
            renderBoardMcpList();
            showSelfFeedback(`已保存「${b.building_name}」的数据源绑定~`, 2800);
          } else {
            showSelfFeedback(res?.error || '保存绑定失败', 3400);
          }
        } finally {
          saveBtn.disabled = false;
        }
      });

      form.append(modeLabel, rssLabel, srvLabel, toolLabel, ttlLabel, saveBtn);
      details.append(summary, form);
      card.append(details);
      listEl.append(card);
    }
  }

  function renderBoardModsList() {
    const listEl = byId('life-board-mods-list');
    if (!listEl) return;
    listEl.textContent = '';
    const customMods = objectsCatalog.filter((o) => o?.is_custom);
    if (!customMods.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = '当前还没有安装自定义 Mod，点击右上角「Mod 工坊」新建或安装官方玩法。';
      listEl.append(empty);
      return;
    }
    for (const mod of customMods) {
      listEl.append(buildModManagementCard(mod, byId('life-mod-status')));
    }
  }

  function renderModWorkshop() {
    syncSandboxModBlueprintOptions();

    const customMods = objectsCatalog.filter((o) => o?.is_custom);
    const countEl = byId('life-mod-tab-installed-count');
    if (countEl) countEl.textContent = String(customMods.length);

    const errBox = byId('life-mod-errors-box');
    if (errBox) {
      errBox.textContent = '';
      if (Array.isArray(pluginErrors) && pluginErrors.length > 0) {
        errBox.hidden = false;
        const head = document.createElement('strong');
        head.textContent = `⚠️ 有 ${pluginErrors.length} 个 Mod 加载异常（已自动隔离，不影响小镇运行）：`;
        errBox.append(head);
        for (const pe of pluginErrors) {
          const line = document.createElement('div');
          const msg = Array.isArray(pe.errors) ? pe.errors.join('；') : String(pe.errors || '配置有误');
          line.textContent = `• ${pe.dir || '未知目录'}：${msg}`;
          errBox.append(line);
        }
      } else {
        errBox.hidden = true;
      }
    }

    const tplEl = byId('life-mod-templates-list');
    if (tplEl) {
      tplEl.textContent = '';
      if (!starterTemplates.length) {
        const empty = document.createElement('div');
        empty.className = 'muted';
        empty.textContent = '正在加载官方精选玩法…';
        tplEl.append(empty);
      } else {
        for (const tpl of starterTemplates) {
          const card = document.createElement('div');
          card.className = 'life-mod-gallery-card';

          const head = document.createElement('div');
          head.className = 'life-mod-gallery-head';
          const info = document.createElement('div');
          info.className = 'life-shop-card-info';
          const t = document.createElement('strong');
          const lead = MOD_SPRITE_EMOJI[tpl.sprite_tag] || '✨';
          t.textContent = `${lead} ${tpl.title}`;
          const s = document.createElement('small');
          s.textContent = tpl.desc || '';
          info.append(t, s);
          head.append(info);

          const tags = document.createElement('div');
          tags.className = 'life-mod-gallery-tags';
          const tagTexts = [
            locLabel(tpl.location),
            MOD_ARCHETYPE_LABELS[tpl.archetype || ''] || tpl.archetype || '玩法',
            ...(Array.isArray(tpl.action_labels) ? tpl.action_labels.slice(0, 2) : []),
          ];
          for (const txt of tagTexts) {
            if (!txt) continue;
            const tg = document.createElement('span');
            tg.className = 'life-mod-tag';
            tg.textContent = txt;
            tags.append(tg);
          }

          const foot = document.createElement('div');
          foot.className = 'life-shop-card-actions';
          if (tpl.installed) {
            const statusSpan = document.createElement('span');
            statusSpan.className = 'muted';
            statusSpan.textContent = tpl.enabled === false ? '已安装（已停用）' : '已安装 ✓';
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'surf-mini-btn is-danger';
            delBtn.textContent = '卸载';
            delBtn.addEventListener('click', () => {
              delBtn.disabled = true;
              void deleteModById(tpl.mod_id || tpl.template_id, tpl.title, byId('life-mod-status')).finally(() => {
                delBtn.disabled = false;
              });
            });
            foot.append(statusSpan, delBtn);
          } else {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'surf-mini-btn is-primary';
            btn.textContent = '一键安装';
            btn.addEventListener('click', async () => {
              btn.disabled = true;
              await installStarterTemplateById(tpl.template_id, byId('life-mod-status'));
            });
            foot.append(btn);
          }

          card.append(head, tags, foot);
          tplEl.append(card);
        }
      }
    }

    const listEl = byId('life-mod-installed-list');
    if (!listEl) return;
    listEl.textContent = '';
    if (!customMods.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = '还没有自定义 Mod。可以切到「✨ 精选玩法」一键安装，或点右上角去「🛠️ 创作台」新建！';
      listEl.append(empty);
      return;
    }
    for (const mod of customMods) {
      listEl.append(buildModManagementCard(mod, byId('life-mod-status'), { closeModalsOnLocate: true, allowEditInStudio: true }));
    }
  }

  function openModWorkshop(preselectLocation, initialTab = '') {
    closeAllModals();
    closePopovers();
    const panel = byId('life-mod-panel');
    if (!panel) return;
    panel.hidden = false;
    if (preselectLocation) {
      resetModStudio();
      const locSel = byId('life-mod-location');
      if (locSel) {
        const hasOpt = Array.from(locSel.options).some((o) => o.value === preselectLocation);
        locSel.value = hasOpt ? preselectLocation : '__custom__';
      }
      const plotMeta = renderer?.PLOT_METADATA?.[preselectLocation];
      const archSel = byId('life-mod-archetype');
      if (archSel && plotMeta?.archetypeHint) archSel.value = plotMeta.archetypeHint;
      setModTab(initialTab || 'studio');
    } else {
      setModTab(initialTab || activeModTab || 'installed');
    }
    renderModWorkshop();
    updateModStudioPreview();
    void loadObjectsCatalog();
    void loadStarterTemplates();
    void loadTownSkins();
  }

  // ── 路线 C：皮肤工坊模块已拆至 ui/town/skin-workshop.js ─────────────────
  const skinWorkshopCtrl = window.whaleTownSkinWorkshop?.createSkinWorkshop({
    byId,
    getRendererApi: () => rendererApi,
    getRenderer: () => renderer,
    getViewScene: () => viewScene,
    validScenes: VALID_SCENES,
    switchScene: (s) => switchScene(s),
    closeAllModals: () => closeAllModals(),
    closePopovers: () => closePopovers(),
    openModWorkshop: (loc, tab) => openModWorkshop(loc, tab),
    getActiveModTab: () => activeModTab,
  }) || null;

  function stopSkinPreviewLoop() { skinWorkshopCtrl?.stopSkinPreviewLoop?.(); }
  function startSkinPreviewLoop() { skinWorkshopCtrl?.startSkinPreviewLoop?.(); }
  function renderSkinWorkshop() { skinWorkshopCtrl?.renderSkinWorkshop?.(); }
  function loadTownSkins() { return skinWorkshopCtrl?.loadTownSkins?.(); }
  function bindSkinWorkshop() { skinWorkshopCtrl?.bindSkinWorkshop?.(); }

  // ── Phase 2：场景自适应 WebAudio 白噪音（ui/town/ambient-audio.js） ─────
  function renderAmbientAudioUi(st) {
    if (!st) return;
    const playing = Boolean(st.enabled);
    const sideBtn = byId('life-terrarium-audio-btn');
    if (sideBtn) {
      sideBtn.textContent = playing ? '🔊' : '🔇';
      sideBtn.classList.toggle('is-active', playing);
      sideBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
      sideBtn.title = playing ? `白噪音开启中：${st.label}（点击静音）` : `场景白噪音：${st.label}（点击开启）`;
    }
    const hudBtn = byId('life-town-audio-btn');
    if (hudBtn) {
      hudBtn.textContent = playing ? '🔊 白噪音' : '🔇 白噪音';
      hudBtn.classList.toggle('is-active', playing);
    }
    const sceneLabel = byId('life-town-audio-scene-label');
    if (sceneLabel) sceneLabel.textContent = st.label || '场景白噪音';
    const toggleBtn = byId('life-town-audio-toggle');
    if (toggleBtn) toggleBtn.textContent = playing ? '静音' : '开启声音';
    const volPct = Math.round((Number(st.volume) || 0) * 100);
    const volInput = byId('life-town-audio-volume');
    const volVal = byId('life-town-audio-vol-val');
    if (volInput && Number(volInput.value) !== volPct) volInput.value = String(volPct);
    if (volVal) volVal.textContent = `${volPct}%`;
    const vinylBox = byId('life-town-audio-vinyls');
    if (vinylBox) {
      const owned = getOwnedVinylIds();
      vinylBox.hidden = !owned.length;
      if (owned.length) renderOwnedVinylButtons(vinylBox);
    }
  }

  const ambientAudioCtrl = window.whaleTownAmbientAudio?.createAmbientAudio({
    onStateChange: renderAmbientAudioUi,
  }) || null;

  function syncAmbientAudioContext() {
    if (!ambientAudioCtrl) return;
    const w = worldState?.weather || null;
    const timeBucket = renderer?.skyState?.(w)?.bucket || 'day';
    const activeScene = isTownMode() ? viewScene : getEffectiveNpcScene(worldState);
    ambientAudioCtrl.updateContext({
      scene: activeScene,
      weather: w,
      timeBucket,
    });
  }

  function bindAmbientAudioControls() {
    if (!ambientAudioCtrl) return;
    byId('life-terrarium-audio-btn')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      syncAmbientAudioContext();
      const on = ambientAudioCtrl.toggle();
      showSelfFeedback(on ? `🔊 已开启白噪音：${ambientAudioCtrl.getState().label}` : '🔇 已关闭场景白噪音', 3000);
    });
    byId('life-town-audio-btn')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const pop = byId('life-town-audio-popover');
      if (!pop) return;
      const opening = pop.hidden;
      closePopovers();
      if (opening) {
        syncAmbientAudioContext();
        pop.hidden = false;
        byId('life-town-audio-btn')?.setAttribute('aria-expanded', 'true');
      }
    });
    byId('life-town-audio-toggle')?.addEventListener('click', () => {
      syncAmbientAudioContext();
      ambientAudioCtrl.toggle();
    });
    byId('life-town-audio-volume')?.addEventListener('input', (ev) => {
      const pct = Math.max(0, Math.min(100, Number(ev.target?.value || 0) || 0));
      syncAmbientAudioContext();
      ambientAudioCtrl.setVolume(pct / 100);
    });
    byId('life-town-stage')?.addEventListener('pointerdown', () => {
      ambientAudioCtrl.unlockIfEnabled();
    }, { passive: true });
    syncAmbientAudioContext();
    renderAmbientAudioUi(ambientAudioCtrl.getState());
  }

  async function applyWeatherLocationChoice(loc, statusPrefix = '') {
    const statusEl = byId('life-weather-status');
    if (statusEl) statusEl.textContent = `正在切换到「${loc.city}」并同步实时天气…`;
    const res = await window.whaleApp.lifeWorldWeatherSetLocation?.({
      personaId: currentPersonaId,
      mode: loc.mode || 'manual',
      city: loc.city,
      admin: loc.admin || '',
      country: loc.country || '',
      lat: loc.lat,
      lon: loc.lon,
      timezone: loc.timezone || 'Asia/Shanghai',
      refresh: true,
    });
    if (res?.ok) {
      if (res.location) weatherLocation = res.location;
      if (res.state) applyWorldState(res.state);
      renderWeatherPanel();
      if (statusEl) {
        statusEl.textContent = `${statusPrefix}已同步「${loc.city}（${loc.timezone || '本地时区'}）」的实时天气与昼夜光影！`;
      }
    } else if (statusEl) {
      statusEl.textContent = res?.error || '切换城市失败，请稍后重试。';
    }
  }

  function renderWeatherResults(rows) {
    const list = byId('life-weather-results');
    if (!list) return;
    list.textContent = '';
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = '没有搜到匹配的城市，可以换个城市名（如 成都 / 眉山 / 东京 / Osaka）试试。';
      list.append(empty);
      return;
    }
    for (const row of rows) {
      const card = document.createElement('div');
      card.className = 'life-shop-card';
      const info = document.createElement('div');
      info.className = 'life-shop-card-info';
      const t = document.createElement('strong');
      t.textContent = [row.city, row.admin, row.country].filter(Boolean).join(' · ');
      const s = document.createElement('small');
      s.textContent = `时区：${row.timezone || 'Asia/Shanghai'} · 坐标 ${row.lat}, ${row.lon}`;
      info.append(t, s);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'surf-mini-btn is-primary';
      btn.textContent = '设为当前城市';
      btn.addEventListener('click', () => void applyWeatherLocationChoice(row));
      card.append(info, btn);
      list.append(card);
    }
  }

  function renderWeatherPanel() {
    const curEl = byId('life-weather-current');
    const loc = weatherLocation || {};
    const w = worldState?.weather || {};
    if (curEl) {
      const place = [loc.country, loc.admin, loc.city || w.city].filter(Boolean).join(' · ') || '未设置';
      const tz = loc.timezone || w.timezone || 'Asia/Shanghai';
      const cond = w.label ? `${w.label}${w.temp_c != null ? ` ${w.temp_c}℃` : ''}` : '待刷新';
      curEl.textContent = `当前：${place}（${tz}）· 实况：${cond}`;
    }
    const presetsEl = byId('life-weather-presets');
    if (presetsEl) {
      presetsEl.textContent = '';
      for (const p of weatherPresets) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = p.city === loc.city ? 'surf-mini-btn is-primary' : 'surf-mini-btn';
        btn.textContent = p.city;
        btn.addEventListener('click', () => void applyWeatherLocationChoice(p));
        presetsEl.append(btn);
      }
    }
  }

  async function openWeatherPanel() {
    closeAllModals();
    closePopovers();
    const panel = byId('life-weather-panel');
    if (!panel) return;
    panel.hidden = false;
    const res = await window.whaleApp.lifeWorldWeatherLocation?.();
    if (res?.ok) {
      weatherLocation = res.location || null;
      if (Array.isArray(res.presets)) weatherPresets = res.presets;
    }
    renderWeatherPanel();
    byId('life-weather-search-input')?.focus();
  }

  function openDeskPanel() {
    closeAllModals();
    closePopovers();
    const panel = byId('life-desk-panel');
    const body = byId('life-desk-body');
    if (!panel || !body) return;
    panel.hidden = false;
    body.textContent = '';

    const work = worldState?.work || {};
    const statusCard = document.createElement('div');
    statusCard.className = 'life-shelf-chip';
    const stTitle = document.createElement('strong');
    stTitle.textContent = work.active ? `正在处理工作：${work.title || '任务进行中'}` : '书桌当前空闲';
    const stSub = document.createElement('span');
    stSub.className = 'muted';
    stSub.textContent = '把任意 .txt / .md 电子书或笔记放入 data/her_desk/ 目录，她就会自动分章阅读并记住进度。';
    statusCard.append(stTitle, stSub);
    body.append(statusCard);

    const arcsObj = worldState?.ongoing_arcs && typeof worldState.ongoing_arcs === 'object'
      ? Object.values(worldState.ongoing_arcs)
      : [];
    if (arcsObj.length) {
      for (const arc of arcsObj) {
        const row = document.createElement('div');
        row.className = 'life-shelf-chip';
        const t = document.createElement('strong');
        t.textContent = `在读：《${arc.title || arc.arc_id}》`;
        const s = document.createElement('span');
        s.className = 'muted';
        s.textContent = `${arc.chapter || '阅读中'} · 进度 ${Number(arc.progress_pct || 0)}%`;
        row.append(t, s);
        body.append(row);
      }
    } else {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = '书桌角落暂时还没有正在读的书稿。';
      body.append(empty);
    }
  }

  function openGenericObjectPopover(titleText, items, subtitleText = '', iconSrc = '') {
    const pop = byId('life-town-popover');
    if (!pop) return;
    pop.textContent = '';
    pop.classList.remove('is-neighbor-card');
    const title = document.createElement('div');
    title.className = 'life-town-popover-title';
    if (iconSrc) {
      const img = document.createElement('img');
      img.className = 'life-neighbor-prop-preview';
      img.src = iconSrc;
      img.alt = '';
      title.append(img);
    }
    title.append(document.createTextNode(titleText));
    pop.append(title);
    if (subtitleText) {
      const sub = document.createElement('div');
      sub.className = 'life-town-popover-sub';
      sub.textContent = subtitleText;
      pop.append(sub);
    }
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = item.primary ? 'surf-mini-btn is-primary' : 'surf-mini-btn';
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        closePopovers();
        item.onClick?.();
      });
      pop.append(btn);
    }
    pop.hidden = false;
    pop.style.left = '50%';
    pop.style.top = '50%';
    pop.style.transform = 'translate(-50%, -50%)';
  }

  function describeModLiveStatus(mod) {
    const vars = (worldState?.object_vars && worldState.object_vars[mod.object_id]) || {};
    if (mod.archetype === 'plot_grid') {
      const stages = String(vars.stages || '111000');
      const ready = [...stages].filter((c) => c === '3').length;
      const growing = [...stages].filter((c) => c === '1' || c === '2').length;
      return `6 格菜园状态：${ready} 格已成熟可收获 · ${growing} 格生长中`;
    }
    if (mod.archetype === 'companion_pet') {
      const affinity = Number(vars.affinity ?? 20);
      const hunger = Number(vars.hunger ?? 65);
      return `牧场小动物状态：亲密度 ${affinity} · 饱食度 ${hunger}%`;
    }
    if (mod.archetype === 'timed_gather') {
      return '点击立即采集，稀有掉落将自动赚取贝壳币或放进你的随身背包！';
    }
    if (mod.archetype === 'shop_stall') {
      return `集市摊位已开张 · 当前拥有 🐚 ${Number(worldState?.coins ?? 120)}`;
    }
    return `已放置于 ${locLabel(mod.location)}`;
  }

  function openPlotPopover(plotId) {
    const dynSlot = renderer?.resolveDynamicPlotLayout?.(objectsCatalog, viewScene, worldState?.sandbox)?.byPlotId?.[plotId] || null;
    const plotMeta = renderer?.PLOT_METADATA?.[plotId]
      || dynSlot
      || { label: locLabel(plotId), hint: '可扩展地块', scene: viewScene };
    const targetScene = normScene(plotMeta.scene || viewScene, 'town');
    const installed = objectsCatalog.filter((o) => o?.is_custom && o.location === plotId);
    if (installed.length > 0) {
      const primaryMod = installed[0];
      const actions = [];
      for (const mod of installed) {
        const affs = Array.isArray(mod.affordances) ? mod.affordances : [];
        for (let i = 0; i < affs.length; i += 1) {
          const aff = affs[i];
          actions.push({
            label: installed.length > 1 ? `${mod.name} · ${aff.label}` : aff.label,
            primary: i === 0,
            // Player interacts independently — NEVER hijacks or teleports Whale Maid!
            onClick: () => void triggerObjectAction(mod.object_id, aff.id, {
              showPlayerFeedback: true,
              performedBy: 'player',
            }),
          });
        }
      }
      actions.push({
        label: `叫上${currentPersonaName}一起来逛 ✨`,
        onClick: () => void inviteCompanionTo(targetScene, plotId, primaryMod.name || plotMeta.label),
      });
      if (targetScene === 'sandbox' && !plotMeta.anchored) {
        actions.push({
          label: '🔨 建造模式挪动此设施',
          onClick: () => enterSandboxPlaceMod(primaryMod.object_id),
        });
      }
      actions.push({
        label: '✏️ 在工坊编辑此 Mod',
        onClick: () => {
          openModWorkshop(null, 'studio');
          loadModIntoStudioForEdit(primaryMod);
        },
      });
      actions.push({
        label: '⏸️ 停用此 Mod（保留配置）',
        onClick: () => void toggleModEnabled(primaryMod.object_id, false, byId('life-mod-status')),
      });
      actions.push({
        label: '🗑️ 卸载此 Mod',
        onClick: () => void deleteModById(primaryMod.object_id, primaryMod.name, byId('life-mod-status')),
      });
      openGenericObjectPopover(primaryMod.name || plotMeta.label, actions, describeModLiveStatus(primaryMod));
      return;
    }

    const actions = [];
    if (plotMeta.suggestedTemplate) {
      actions.push({
        label: '一键安装推荐官方玩法 ✨',
        primary: true,
        onClick: () => void installStarterTemplateById(plotMeta.suggestedTemplate, null),
      });
    }
    actions.push({
      label: '打开 Mod 工坊自定义此地块',
      primary: !plotMeta.suggestedTemplate,
      onClick: () => openModWorkshop(plotId),
    });
    actions.push({
      label: `叫上${currentPersonaName}来这边逛逛 ✨`,
      onClick: () => void inviteCompanionTo(targetScene, plotId, plotMeta.label),
    });
    openGenericObjectPopover(plotMeta.label, actions, `这块自然地块目前空着：${plotMeta.hint}`);
  }

  function openNpcInteractionPopover() {
    const invCount = Array.isArray(worldState?.inventory) ? worldState.inventory.length : 0;
    openGenericObjectPopover(`和${currentPersonaName}互动`, [
      { label: '给她发消息 📱（看她掏手机）', primary: true, onClick: () => openCompanionChat() },
      { label: invCount > 0 ? `送出背包里的礼物 (${invCount}件)` : '去商店挑件礼物送给她', onClick: () => void openShopPanel(invCount > 0) },
      { label: '一起开启灵感温室专注种花 🌱', onClick: () => openGreenhousePanel() },
      { label: '看看她的手账与驱力状态', onClick: () => setDrawerOpen(true) },
      { label: '让她做一次自主生活决定', onClick: () => void runManualTick() },
    ]);
  }

  function openWorkstationPopover() {
    const deskItems = Array.isArray(worldState?.player_desk_items) ? worldState.player_desk_items : [];
    const actions = [];
    for (const prop of deskItems) {
      actions.push({
        label: `🍵 领下她摆在传讯角的「${prop.label}」(+5🐚)`,
        primary: true,
        onClick: async () => {
          const res = await window.whaleApp.lifeWorldDeskPropConsume?.({
            personaId: currentPersonaId,
            propId: prop.prop_id,
          });
          if (res?.ok && res.state) {
            applyWorldState(res.state);
            showSelfFeedback(`隔着屏幕收下${prop.label}，暖乎乎的~`, 4200);
          }
        },
      });
    }
    actions.push({
      label: worldState?.focus_session?.active ? '🌱 查看进行中的专注花房' : '🌱 在传讯角开启跨屏专注种花',
      primary: !deskItems.length,
      onClick: () => openGreenhousePanel(),
    });
    actions.push({
      label: '🛠️ 召唤内置 Agent 小工匠协助',
      onClick: () => window.whaleAgentDrawer?.open?.(),
    });
    actions.push({
      label: '📸 拍一张小屋传讯角拍立得',
      onClick: () => openPolaroidPanel(),
    });
    const sub = deskItems.length
      ? `小屋跨屏传讯角正摆着：${deskItems.map((d) => d.label).join('、')}`
      : '她在小屋里为你留的跨屏小桌 · 聊到热茶/点心时她会摆在这里给你打气';
    openGenericObjectPopover('跨屏传讯角 · 留给你的小书桌', actions, sub);
  }

  function syncFocusCountdown() {
    const btn = byId('life-town-focus-btn');
    const fs = worldState?.focus_session;
    if (!fs?.active) {
      if (btn) {
        btn.textContent = '🌱 花房';
        btn.classList.remove('is-primary');
      }
      return;
    }
    const nowSec = Date.now() / 1000;
    const remSec = Math.max(0, Math.ceil((fs.ends_ts || nowSec) - nowSec));
    const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
    const ss = String(remSec % 60).padStart(2, '0');
    if (btn) {
      btn.textContent = `🌱 ${mm}:${ss}`;
      btn.classList.add('is-primary');
    }
    const timerEl = byId('life-focus-timer-display');
    if (timerEl) timerEl.textContent = `${mm}:${ss}`;
    const progEl = byId('life-focus-progress');
    if (progEl) {
      const total = Math.max(60, (fs.ends_ts || nowSec + 60) - (fs.started_ts || nowSec));
      const pct = Math.max(0, Math.min(100, Math.round(((nowSec - (fs.started_ts || nowSec)) / total) * 100)));
      progEl.style.width = `${pct}%`;
    }
    if (remSec <= 0 && !focusAutoCompleting) {
      focusAutoCompleting = true;
      void (async () => {
        try {
          const res = await window.whaleApp.lifeWorldFocusComplete?.({ personaId: currentPersonaId });
          if (res?.ok && res.state) applyWorldState(res.state);
        } finally {
          focusAutoCompleting = false;
        }
      })();
    }
  }

  function renderGreenhousePanel() {
    const panel = byId('life-greenhouse-panel');
    if (!panel || panel.hidden) return;
    const fs = worldState?.focus_session;
    const activeBox = byId('life-focus-active-box');
    const form = byId('life-focus-form');
    if (activeBox) activeBox.hidden = !fs?.active;
    if (form) form.hidden = Boolean(fs?.active);
    if (fs?.active) {
      const meta = byId('life-focus-plant-meta');
      if (meta) meta.textContent = `正在专注「${fs.title || '专注时光'}」· 培育：${fs.plant_name || '花苗'}`;
      syncFocusCountdown();
    }
    const list = byId('life-greenhouse-collection');
    if (list) {
      list.textContent = '';
      const flowers = Array.isArray(worldState?.greenhouse_flowers) ? [...worldState.greenhouse_flowers].reverse() : [];
      if (!flowers.length) {
        const empty = document.createElement('div');
        empty.className = 'muted';
        empty.textContent = '窗台花架还空着，开启一次专注种下你的第一株花吧！';
        list.append(empty);
      } else {
        for (const flw of flowers.slice(0, 12)) {
          const chip = document.createElement('div');
          chip.className = 'life-shelf-chip';
          const t = document.createElement('strong');
          t.textContent = `🌸 ${flw.name}（${flw.title || '专注'}）`;
          const s = document.createElement('span');
          s.className = 'muted';
          s.textContent = `${formatRelTs(flw.bloomed_ts)}${flw.weather_label ? ` · ${flw.weather_label}` : ''}`;
          chip.append(t, s);
          list.append(chip);
        }
      }
    }
  }

  function openGreenhousePanel() {
    closeAllModals();
    closePopovers();
    const panel = byId('life-greenhouse-panel');
    if (!panel) return;
    panel.hidden = false;
    renderGreenhousePanel();
  }

  function renderBottlesPanel() {
    const panel = byId('life-bottles-panel');
    if (!panel || panel.hidden) return;
    const list = byId('life-bottles-list');
    if (!list) return;
    list.textContent = '';
    const collected = Array.isArray(worldState?.drift_bottles?.collected)
      ? [...worldState.drift_bottles.collected].reverse()
      : [];
    if (!collected.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = '还没在沙滩捡过漂流瓶，点右上角打捞第一只吧~';
      list.append(empty);
      return;
    }
    for (const row of collected.slice(0, 12)) {
      const card = document.createElement('div');
      card.className = 'life-shelf-chip';
      const title = document.createElement('strong');
      title.textContent = `🍾 ${row.author || '远方来信'} · ${formatRelTs(row.opened_ts)}`;
      const body = document.createElement('span');
      body.className = 'muted';
      body.textContent = row.text || '';
      card.append(title, body);
      list.append(card);
    }
  }

  function openBottlesPanel() {
    closeAllModals();
    closePopovers();
    const panel = byId('life-bottles-panel');
    if (!panel) return;
    panel.hidden = false;
    renderBottlesPanel();
  }

  function composePolaroidPreview(captionText) {
    const preview = byId('life-polaroid-preview');
    const srcCanvas = byId('life-town-canvas');
    if (!preview || !srcCanvas) return '';
    const ctx = preview.getContext('2d');
    if (!ctx) return '';
    const W = 320;
    const H = 270;
    preview.width = W;
    preview.height = H;
    ctx.imageSmoothingEnabled = false;

    // Warm retro ivory Polaroid paper border
    ctx.fillStyle = '#faf6ee';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#dfd5c3';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, W - 2, H - 2);

    // Inner photo frame (296x196)
    const fx = 12;
    const fy = 12;
    const fw = 296;
    const fh = 196;
    ctx.fillStyle = '#181a22';
    ctx.fillRect(fx, fy, fw, fh);
    if (srcCanvas.width > 0 && srcCanvas.height > 0) {
      const ratio = Math.max(fw / srcCanvas.width, fh / srcCanvas.height);
      const dw = Math.round(srcCanvas.width * ratio);
      const dh = Math.round(srcCanvas.height * ratio);
      const dx = fx + Math.round((fw - dw) / 2);
      const dy = fy + Math.round((fh - dh) / 2);
      ctx.save();
      ctx.beginPath();
      ctx.rect(fx, fy, fw, fh);
      ctx.clip();
      ctx.drawImage(srcCanvas, dx, dy, dw, dh);
      ctx.restore();
    }
    ctx.strokeStyle = '#c8bca6';
    ctx.lineWidth = 1;
    ctx.strokeRect(fx - 0.5, fy - 0.5, fw + 1, fh + 1);

    // Handwritten caption + real city/weather/time stamp on bottom strip
    const caption = String(captionText || '').trim() || `栖隅 · ${SCENE_TITLES[viewScene] || '温馨公寓'}`;
    const w = worldState?.weather || {};
    const tz = w.timezone || weatherLocation?.timezone || '';
    const tInfo = renderer ? renderer.localTimeForTimezone(tz) : { hhmm: '12:00' };
    const today = new Date().toISOString().slice(0, 10);
    const stamp = `${today} ${tInfo.hhmm} · ${w.city || weatherLocation?.city || '栖隅'} ${w.label || ''}`.trim();

    ctx.fillStyle = '#2b241d';
    ctx.font = 'bold 14px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(caption.slice(0, 26), 16, 218);

    ctx.fillStyle = '#8b7b66';
    ctx.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillText(stamp.slice(0, 40), 16, 242);

    pendingPolaroidDataUrl = preview.toDataURL('image/png');
    return pendingPolaroidDataUrl;
  }

  function renderPolaroidGallery() {
    const gal = byId('life-polaroid-gallery');
    if (!gal) return;
    gal.textContent = '';
    const rows = Array.isArray(worldState?.polaroids) ? [...worldState.polaroids].reverse() : [];
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = '相片墙还没有照片，按下左边的快门冲洗第一张拍立得吧！';
      gal.append(empty);
      return;
    }
    for (const row of rows.slice(0, 8)) {
      const card = document.createElement('div');
      card.className = 'life-polaroid-card';
      const img = document.createElement('img');
      img.alt = row.caption || '像素拍立得';
      const cached = polaroidCache.get(row.photo_id);
      if (cached) {
        img.src = cached;
      } else {
        void (async () => {
          const res = await window.whaleApp.lifeWorldPolaroidsGet?.(row.photo_id);
          if (res?.ok && res.data_url) {
            polaroidCache.set(row.photo_id, res.data_url);
            img.src = res.data_url;
          }
        })();
      }
      const cap = document.createElement('strong');
      cap.textContent = row.caption || '栖隅瞬间';
      const meta = document.createElement('small');
      meta.textContent = `${formatRelTs(row.taken_ts)} ${row.city || ''} ${row.weather_label || ''}`.trim();
      card.append(img, cap, meta);
      gal.append(card);
    }
  }

  function openPolaroidPanel() {
    closeAllModals();
    closePopovers();
    const panel = byId('life-polaroid-panel');
    if (!panel) return;
    const capInput = byId('life-polaroid-caption');
    if (capInput && !capInput.value.trim()) {
      const deskProp = Array.isArray(worldState?.player_desk_items) && worldState.player_desk_items.length
        ? ` · ${worldState.player_desk_items[worldState.player_desk_items.length - 1].label}`
        : '';
      capInput.value = `${SCENE_TITLES[viewScene] || '栖隅公寓'}漫步${deskProp}`;
    }
    composePolaroidPreview(capInput?.value || '');
    panel.hidden = false;
    renderPolaroidGallery();
  }

  function applyWorldState(nextState) {
    if (!nextState || typeof nextState !== 'object') return;
    worldState = nextState;
    syncAmbientAudioContext();

    const nextScene = normScene(nextState.scene, 'home');
    const nextLoc = String(nextState.location || 'home:sofa');
    const nextBubbleTs = Number(nextState.bubble_ts || 0);

    // Only pop speech bubble when backend emits a genuinely NEW bubble (and auto-expire in 5.5s!)
    if (nextState.bubble && nextBubbleTs > 0 && nextBubbleTs !== lastBackendBubbleTs) {
      lastBackendBubbleTs = nextBubbleTs;
      showBubble(npc, nextState.bubble, BUBBLE_TTL_MS);
    }

    if (!lastBackendScene) {
      viewScene = nextScene;
      syncNpcPositionForScene(true);
      syncNeighborsFromState(true);
    } else if (nextScene !== lastBackendScene || nextLoc !== lastBackendLoc) {
      syncNpcPositionForScene(false);
      syncNeighborsFromState(false);
    } else {
      syncNeighborsFromState(false);
    }

    // Phase 3: Trigger real-world celebration FX (DSH success fireworks/tea or late-night emerald lamp)
    const cel = nextState.last_celebration;
    const celId = Number(cel?.event_id || 0);
    if (cel && celId > 0 && celId !== lastCelebrationEventId) {
      const isInitialSeed = lastCelebrationEventId === 0;
      lastCelebrationEventId = celId;
      const ageSec = (Date.now() / 1000) - Number(cel.ts || 0);
      if (!isInitialSeed || (ageSec >= -5 && ageSec <= 90)) {
        const anchorActor = cel.kind === 'late_night_care'
          ? (neighborActors.get('claude') || npc)
          : npc;
        const targetScene = cel.kind === 'late_night_care' && viewScene === 'library'
          ? 'library'
          : (anchorActor.scene || nextScene);
        renderer?.triggerCelebrationFx?.(cel.fx || 'fireworks_tea', anchorActor.x, anchorActor.y, targetScene);
        if (cel.message) showBubble(npc, cel.message, 6000);
        celebrationEggTimers.forEach((tid) => clearTimeout(tid));
        celebrationEggTimers = [];
        const eggs = Array.isArray(cel.egg_lines) ? cel.egg_lines : [];
        eggs.slice(0, 2).forEach((egg, idx) => {
          const tid = setTimeout(() => {
            const nb = neighborActors.get(egg.actor);
            if (nb && nb.visible) {
              showBubble(nb, egg.text, 4800);
            } else if (idx === 0) {
              showSelfFeedback(`${actorDisplayName(egg.actor)}：${egg.text}`, 4500);
            }
          }, 1500 + idx * 2100);
          celebrationEggTimers.push(tid);
        });
      }
    }

    lastBackendScene = nextScene;
    lastBackendLoc = nextLoc;
    syncTheaterPlayback();
    renderHudAndTicker();
    syncViewModeUi();
    renderInspectorDrawer();
    renderShopPanel();
    renderGreenhousePanel();
    renderBottlesPanel();
    renderPolaroidGallery();
    syncFocusCountdown();
    renderAllCanvases();
  }

  async function triggerObjectAction(objectId, actionId, opts = false) {
    if (actionBusy || !objectId || !actionId) return;
    const cfg = typeof opts === 'boolean' ? { showPlayerFeedback: opts } : (opts || {});
    const showPlayerFeedback = Boolean(cfg.showPlayerFeedback);
    const performedBy = cfg.performedBy === 'player' ? 'player' : 'companion';
    actionBusy = true;
    try {
      const res = await window.whaleApp.lifeWorldAction?.({
        personaId: currentPersonaId,
        objectId,
        actionId,
        performedBy,
      });
      if (res?.state) applyWorldState(res.state);
      if (showPlayerFeedback && res?.summary) {
        showSelfFeedback(res.summary, 4800);
      }
    } finally {
      actionBusy = false;
    }
  }

  async function inviteCompanionTo(scene, location, label) {
    if (actionBusy || !location) return;
    actionBusy = true;
    try {
      const res = await window.whaleApp.lifeWorldInvite?.({
        personaId: currentPersonaId,
        scene: normScene(scene, 'town'),
        location,
        label: label || locLabel(location),
      });
      if (res?.ok && res.state) {
        applyWorldState(res.state);
        showSelfFeedback(`招了招手叫${currentPersonaName}一起来逛~`, 4000);
      } else if (res?.error) {
        showSelfFeedback(res.error, 4200);
      }
    } finally {
      actionBusy = false;
    }
  }

  async function runManualTick() {
    const res = await window.whaleApp.lifeWorldTick?.({ personaId: currentPersonaId, force: true });
    if (res?.state) applyWorldState(res.state);
  }

  function clientToWorld(canvas, clientX, clientY) {
    if (!canvas || !lastCamera) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const normX = (clientX - rect.left) / rect.width;
    const normY = (clientY - rect.top) / rect.height;
    if (normX < 0 || normY < 0 || normX > 1 || normY > 1) return null;
    return {
      x: lastCamera.camX + normX * lastCamera.viewW,
      y: lastCamera.camY + normY * lastCamera.viewH,
      rect,
      clientX,
      clientY,
    };
  }

  function isPointOnNpc(wx, wy) {
    if (!npc.visible) return false;
    const sc = getCurrentSceneActorScale();
    return Math.abs(wx - npc.x) <= 12 * sc && wy >= npc.y - 28 * sc && wy <= npc.y + 4 * sc;
  }

  function positionTooltip(text, clientX, clientY) {
    const tip = byId('life-town-tooltip');
    const vp = byId('life-town-viewport');
    if (!tip || !vp || !text) {
      if (tip) tip.hidden = true;
      return;
    }
    tip.textContent = text;
    tip.hidden = false;
    const vpRect = vp.getBoundingClientRect();
    const left = Math.max(8, Math.min(vpRect.width - 230, clientX - vpRect.left + 12));
    const top = Math.max(8, Math.min(vpRect.height - 34, clientY - vpRect.top - 30));
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  function stopAllLoops() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastRafTs = 0;
    lastRenderFrameTs = 0;
    if (miniLoopTimer) {
      clearInterval(miniLoopTimer);
      miniLoopTimer = null;
    }
  }

  function rafFrame(ts) {
    rafId = 0;
    if (document.hidden || !isTownMode()) return;
    if (townTargetFps < 60 && lastRenderFrameTs > 0 && (ts - lastRenderFrameTs) < 31) {
      rafId = requestAnimationFrame(rafFrame);
      return;
    }
    lastRenderFrameTs = ts;
    const dt = lastRafTs > 0
      ? Math.min(0.06, Math.max(0.001, (ts - lastRafTs) / 1000))
      : 1 / townTargetFps;
    lastRafTs = ts;

    animAccum += dt;
    let ticked = false;
    while (animAccum >= 0.05) {
      animAccum -= 0.05;
      animTick += 1;
      ticked = true;
      if (animTick % 200 === 0) syncTownClock();
    }

    stepSimulation(dt, ticked);
    stepSmoothCamera(dt);
    stepMiniSmoothCamera(dt);
    renderAllCanvases();
    rafId = requestAnimationFrame(rafFrame);
  }

  function syncLoop() {
    if (document.hidden) {
      stopAllLoops();
      if (memoryHibernateEnabled && !hiddenHibernateTimer) {
        hiddenHibernateTimer = setTimeout(() => {
          hiddenHibernateTimer = null;
          if (document.hidden) pruneTownMemory({ forceDeep: true });
        }, 25000);
      }
      return;
    }
    if (hiddenHibernateTimer) {
      clearTimeout(hiddenHibernateTimer);
      hiddenHibernateTimer = null;
    }
    if (isTownMode()) {
      if (miniLoopTimer) {
        clearInterval(miniLoopTimer);
        miniLoopTimer = null;
      }
      renderAllCanvases();
      if (!rafId) {
        lastRafTs = 0;
        lastRenderFrameTs = 0;
        rafId = requestAnimationFrame(rafFrame);
      }
      return;
    }
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
      lastRafTs = 0;
      lastRenderFrameTs = 0;
    }
    if (miniTerrariumHidden) {
      if (miniLoopTimer) {
        clearInterval(miniLoopTimer);
        miniLoopTimer = null;
      }
      return;
    }
    if (!miniLoopTimer) {
      // Folded 260x130 desktop terrarium smart tracker runs at low-power 5 FPS (200ms) & pauses when hidden!
      miniLoopTimer = setInterval(() => {
        if (document.hidden || isTownMode() || miniTerrariumHidden) return;
        animTick += 1;
        stepSimulation(0.2, true);
        stepMiniSmoothCamera(0.2);
        renderAllCanvases();
        if (animTick % 150 === 0) syncTownClock();
      }, 200);
    }
    stepMiniSmoothCamera(0.2);
    renderAllCanvases();
  }

  function setDrawerOpen(open, preferredTab) {
    const drawer = byId('life-world-drawer');
    const backdrop = byId('life-bulletin-backdrop');
    const inspectorBtn = byId('life-town-inspector-btn');
    if (!drawer) return;
    if (drawerCloseTimer) {
      clearTimeout(drawerCloseTimer);
      drawerCloseTimer = null;
    }
    if (inspectorBtn) inspectorBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      window.whaleAgentDrawer?.close?.();
      window.whaleSurf?.closeDrawer?.();
      if (preferredTab) activeBoardTab = preferredTab;
      drawer.hidden = false;
      if (backdrop) backdrop.hidden = false;
      requestAnimationFrame(() => {
        drawer.classList.add('is-open');
        if (backdrop) backdrop.classList.add('is-open');
        document.body.classList.add('life-world-drawer-open');
        setBoardTab(activeBoardTab);
        renderInspectorDrawer();
        if (!neighborProfiles.length) void loadNeighborProfiles();
      });
    } else {
      drawer.classList.remove('is-open');
      if (backdrop) backdrop.classList.remove('is-open');
      document.body.classList.remove('life-world-drawer-open');
      drawerCloseTimer = setTimeout(() => {
        drawerCloseTimer = null;
        if (!drawer.classList.contains('is-open')) {
          drawer.hidden = true;
          if (backdrop) backdrop.hidden = true;
        }
      }, 240);
    }
  }

  function enterTownMode() {
    const chatNav = document.querySelector('.nav-item[data-page="chat"]');
    if (chatNav && !chatNav.classList.contains('active')) {
      chatNav.click();
    }
    window.whaleAgentDrawer?.close?.();
    window.whaleSurf?.closeDrawer?.();
    // Default pure full-screen town with right companion chat collapsed!
    document.body.classList.add('life-town-mode', 'life-town-chat-collapsed');
    const stage = byId('life-town-stage');
    if (stage) stage.hidden = false;
    closeAllModals();
    closePopovers();
    syncChatToggleBtn();
    smoothCam.scene = '';
    smoothCam.x = NaN;
    smoothCam.y = NaN;
    syncNpcPositionForScene(true);
    syncNeighborsFromState(true);
    syncTheaterPlayback();
    terrariumFollowNpc = npc.visible;
    terrariumCamTarget.scene = viewScene;
    if (npc.visible) {
      terrariumCamTarget.x = npc.x;
      terrariumCamTarget.y = npc.y;
    } else if (renderer) {
      const def = renderer.SCENES[viewScene] || renderer.SCENES.home;
      terrariumCamTarget.x = (def.cols * renderer.TILE) / 2;
      terrariumCamTarget.y = (def.rows * renderer.TILE) / 2;
    }

    // Cinematic doorway entrance animation into her room!
    if (renderer) {
      const title = viewScene === 'home'
        ? `推开视窗 · ${currentPersonaName}的温馨公寓`
        : `展开世界 · ${SCENE_TITLES[viewScene] || '溪畔慢街'}`;
      renderer.startTransition(title, buildTransitionSub(), null);
    }
    updateHudSceneButtons();
    syncViewModeUi();
    syncLoop();
    renderHudAndTicker();
    void loadObjectsCatalog();
    void loadThemesCatalog();
    void (async () => {
      const locRes = await window.whaleApp.lifeWorldWeatherLocation?.();
      if (locRes?.ok && locRes.location) {
        weatherLocation = locRes.location;
        if (Array.isArray(locRes.presets)) weatherPresets = locRes.presets;
        renderHudAndTicker();
      }
    })();
  }

  function exitTownMode() {
    if (!isTownMode() && !isDrawerOpen()) return;
    setDrawerOpen(false);
    closeAllModals();
    closePopovers();
    keysHeld.clear();
    panDragging = false;
    panMoved = false;
    // Return cleanly to default Terrarium View so no lingering RPG avatar remains on next visit
    viewMode = 'terrarium';
    player.visible = false;
    player.path = [];
    player.pendingAction = null;
    player.trail = [];
    visitorFx = null;
    document.body.classList.remove('life-town-mode', 'life-town-chat-collapsed');
    const stage = byId('life-town-stage');
    if (stage) stage.hidden = true;
    miniSmoothCam.scene = '';
    miniSmoothCam.x = NaN;
    miniSmoothCam.y = NaN;
    syncViewModeUi();
    syncChatToggleBtn();
    pruneTownMemory();
    syncLoop();
  }

  function toggleTownMode() {
    if (isTownMode()) exitTownMode();
    else enterTownMode();
  }

  async function loadObjectsCatalog() {
    try {
      const res = await window.whaleApp.lifeWorldObjects?.();
      if (res?.ok && Array.isArray(res.objects)) {
        objectsCatalog = res.objects;
        pluginErrors = Array.isArray(res.plugin_errors) ? res.plugin_errors : [];
        syncSandboxModBlueprintOptions();
        renderInspectorDrawer();
        renderModWorkshop();
        renderAllCanvases();
      }
    } catch { /* ignore */ }
  }

  function loadImageDataUrl(dataUrl) {
    return new Promise((resolve) => {
      if (!dataUrl) {
        resolve(null);
        return;
      }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  }

  async function applyThemeSelection(themeId) {
    selectedThemeId = String(themeId || 'limezu_cozy');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, selectedThemeId);
    } catch { /* ignore */ }
    if (!renderer) return;
    if (selectedThemeId === 'limezu_cozy') {
      renderer.setThemeImages('limezu_cozy', { home: null, town: null });
      renderThemeList();
      renderAllCanvases();
      return;
    }
    try {
      const [homeRes, townRes] = await Promise.all([
        window.whaleApp.lifeWorldThemeAsset?.({ themeId: selectedThemeId, fileName: 'home_bg.png' }),
        window.whaleApp.lifeWorldThemeAsset?.({ themeId: selectedThemeId, fileName: 'town_bg.png' }),
      ]);
      const [homeImg, townImg] = await Promise.all([
        loadImageDataUrl(homeRes?.ok ? homeRes.dataUrl : ''),
        loadImageDataUrl(townRes?.ok ? townRes.dataUrl : ''),
      ]);
      renderer.setThemeImages(selectedThemeId, { home: homeImg, town: townImg });
    } catch {
      renderer.setThemeImages('limezu_cozy', { home: null, town: null });
    }
    renderThemeList();
    renderAllCanvases();
  }

  function renderThemeList() {
    const list = byId('life-town-theme-list');
    if (!list) return;
    list.textContent = '';
    const items = availableThemes.length
      ? availableThemes
      : [{ id: 'limezu_cozy', name: 'LimeZu 现代小屋 + 静谧小镇（内置）', builtin: true }];
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = item.id === selectedThemeId ? 'life-town-theme-item is-selected' : 'life-town-theme-item';
      const label = document.createElement('span');
      label.textContent = item.name || item.id;
      const mark = document.createElement('span');
      mark.textContent = item.id === selectedThemeId ? '✓' : item.builtin ? '内置' : '外置';
      btn.append(label, mark);
      btn.addEventListener('click', () => {
        void applyThemeSelection(item.id);
        closePopovers();
      });
      list.append(btn);
    }
  }

  async function loadThemesCatalog() {
    try {
      const res = await window.whaleApp.lifeWorldThemes?.();
      if (res?.ok && Array.isArray(res.themes)) {
        availableThemes = res.themes;
        if (selectedThemeId !== 'limezu_cozy' && availableThemes.some((t) => t.id === selectedThemeId)) {
          await applyThemeSelection(selectedThemeId);
        } else {
          renderThemeList();
        }
      }
    } catch { /* ignore */ }
  }

  async function refreshAndSubscribe(personaId) {
    const pid = String(personaId || currentPersonaId || '');
    const res = await window.whaleApp.lifeWorldState?.(pid);
    if (res?.ok && res.state) applyWorldState(res.state);
    await window.whaleApp.lifeWorldSubscribe?.(pid);
  }

  function bindUi() {
    const card = byId('life-terrarium-card');
    card?.addEventListener('click', () => toggleTownMode());
    card?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleTownMode();
      }
    });

    byId('life-town-exit-btn')?.addEventListener('click', () => exitTownMode());
    byId('life-town-inspector-btn')?.addEventListener('click', () => setDrawerOpen(!isDrawerOpen(), 'residents'));
    byId('life-world-close')?.addEventListener('click', () => setDrawerOpen(false));
    byId('life-bulletin-backdrop')?.addEventListener('click', () => setDrawerOpen(false));
    byId('life-bulletin-go-sandbox')?.addEventListener('click', () => {
      setDrawerOpen(false);
      switchScene('sandbox', '穿过东门 · 山谷自由领地', [3, 16]);
    });
    byId('life-bulletin-go-west')?.addEventListener('click', () => {
      setDrawerOpen(false);
      switchScene('west_peninsula', '跨过木桥 · 河西灯塔半岛', [28, 12]);
    });
    byId('life-bulletin-summon-comp')?.addEventListener('click', () => {
      setDrawerOpen(false);
      void inviteCompanionTo('town', 'town:board', '水鸟喷泉广场');
    });
    byId('life-bulletin-open-journal')?.addEventListener('click', () => setBoardTab('journal'));
    byId('life-town-scene-home')?.addEventListener('click', () => switchScene('home'));
    byId('life-town-scene-town')?.addEventListener('click', () => switchScene('town'));
    byId('life-town-scene-teashop')?.addEventListener('click', () => switchScene('teashop'));
    byId('life-town-scene-library')?.addEventListener('click', () => switchScene('library'));
    byId('life-town-scene-vinyl_room')?.addEventListener('click', () => switchScene('vinyl_room'));
    byId('life-town-scene-sandbox')?.addEventListener('click', () => switchScene('sandbox'));
    byId('life-town-scene-west')?.addEventListener('click', () => switchScene('west_peninsula'));

    // Step 3: Qwen Teashop Mixer & Claude Library Bookshelves bindings
    byId('life-teashop-close')?.addEventListener('click', () => closeAllModals());
    byId('life-nb-chat-close')?.addEventListener('click', () => closeAllModals());
    byId('life-nb-chat-send')?.addEventListener('click', () => void sendNeighborChatMessage());
    byId('life-nb-chat-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void sendNeighborChatMessage();
      }
    });
    byId('life-nb-chat-clear')?.addEventListener('click', () => {
      if (!activeNeighborChatId || neighborChatBusy) return;
      const live = getNeighborLiveRow(activeNeighborChatId);
      const opener = String(live.live_thought || live.status_text || '重新开个话头聊聊吧~');
      neighborChatSessions.set(activeNeighborChatId, [{ role: 'assistant', text: opener, badge: '此刻动态', opener: true }]);
      renderNeighborChatModal();
    });
    byId('life-nb-chat-open-bonds')?.addEventListener('click', () => {
      closeAllModals();
      void openLibraryPanel('chronicle', { bookId: 'chron:bonds' });
    });
    byId('life-vinyl-dj-close')?.addEventListener('click', () => closeAllModals());
    byId('life-dj-prev')?.addEventListener('click', () => void sendDjMediaAction('previous'));
    byId('life-dj-toggle')?.addEventListener('click', () => void sendDjMediaAction('toggle'));
    byId('life-dj-next')?.addEventListener('click', () => void sendDjMediaAction('next'));
    byId('life-dj-refresh')?.addEventListener('click', () => void refreshDjMediaStatus());
    byId('life-dj-open-shop')?.addEventListener('click', () => void openVinylShopPanel());
    byId('life-vinyl-shop-close')?.addEventListener('click', () => closeAllModals());
    byId('life-shop-open-dj')?.addEventListener('click', () => void openVinylDjPanel());
    byId('life-vinyl-recommend-btn')?.addEventListener('click', () => void requestGrokMusicRecommend());
    byId('life-vinyl-mood-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void requestGrokMusicRecommend();
      }
    });
    document.querySelectorAll('[data-tea-base]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedTeaBase = btn.getAttribute('data-tea-base') || 'brown_sugar_milk';
        syncTeashopChipSelection();
      });
    });
    document.querySelectorAll('[data-tea-topping]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedTeaTopping = btn.getAttribute('data-tea-topping') || 'boba';
        syncTeashopChipSelection();
      });
    });
    document.querySelectorAll('[data-tea-taster]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedTeaTaster = btn.getAttribute('data-tea-taster') || 'qwen';
        syncTeashopChipSelection();
      });
    });
    byId('life-tea-mix-btn')?.addEventListener('click', () => void submitTeashopMix());
    byId('life-tea-theater-btn')?.addEventListener('click', () => {
      closeAllModals();
      void triggerGroupTheater({
        triggerKind: 'drink',
        location: viewScene === 'teashop' ? 'teashop:booths' : 'town:cafe',
        participants: ['qwen', 'claude', 'grok', 'deepseek'],
      });
    });
    libraryPanelCtrl?.bindLibraryPanel?.();
    byId('life-town-visit-btn')?.addEventListener('click', () => toggleVisitMode());
    byId('life-town-theater-btn')?.addEventListener('click', () => void triggerGroupTheater({ triggerKind: 'auto' }));
    byId('life-theater-interject-btn')?.addEventListener('click', () => toggleInlineTheaterInterject());
    byId('life-theater-interject-send')?.addEventListener('click', () => void submitInlineTheaterInterject());
    byId('life-theater-interject-chat')?.addEventListener('click', () => void interjectCurrentTheater());
    byId('life-theater-interject-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        void submitInlineTheaterInterject();
      }
    });
    byId('life-theater-dismiss-btn')?.addEventListener('click', () => void dismissCurrentTheater());
    byId('life-town-follow-btn')?.addEventListener('click', () => {
      const npcScene = getEffectiveNpcScene(worldState);
      if (npcScene !== viewScene) {
        switchScene(npcScene, `镜头追踪 · 正在${SCENE_TITLES[npcScene] || '小屋'}的${currentPersonaName}`);
        return;
      }
      terrariumFollowNpc = true;
      terrariumCamTarget.x = npc.x;
      terrariumCamTarget.y = npc.y;
      terrariumCamTarget.scene = viewScene;
      syncViewModeUi();
      showSelfFeedback(`镜头已锁定追踪 ${currentPersonaName}`, 2400);
    });

    // Sandbox Interactive Build Mode Bar
    byId('life-sandbox-build-toggle')?.addEventListener('click', (e) => {
      e.currentTarget?.blur?.();
      clearHeldKeys();
      sandboxBuildMode = !sandboxBuildMode;
      sandboxMovingItem = null;
      sandboxGhost = null;
      flushSandboxPaint();
      closePopovers();
      syncSandboxBarUi();
      renderAllCanvases();
    });
    document.querySelectorAll('[data-sb-tool]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.currentTarget?.blur?.();
        clearHeldKeys();
        const tool = btn.getAttribute('data-sb-tool');
        if (!tool) return;
        sandboxTool = tool;
        sandboxMovingItem = null;
        sandboxGhost = null;
        syncSandboxBarUi();
      });
    });
    byId('life-sandbox-blueprint')?.addEventListener('mousedown', () => clearHeldKeys());
    byId('life-sandbox-blueprint')?.addEventListener('focus', () => clearHeldKeys());
    byId('life-sandbox-blueprint')?.addEventListener('change', (e) => {
      clearHeldKeys();
      sandboxBlueprint = String(e.currentTarget.value || 'cottage');
      if (renderer?.SANDBOX_BLUEPRINTS?.[sandboxBlueprint]?.dir4) {
        sandboxFlipX = false;
      } else {
        sandboxRot = 0;
      }
      sandboxTool = 'place';
      sandboxMovingItem = null;
      e.currentTarget?.blur?.();
      syncSandboxBarUi();
    });
    byId('life-sandbox-rotate-btn')?.addEventListener('click', (e) => {
      e.currentTarget?.blur?.();
      clearHeldKeys();
      cycleSandboxOrientation();
    });
    byId('life-sandbox-zoom-btn')?.addEventListener('click', (e) => {
      e.currentTarget?.blur?.();
      clearHeldKeys();
      sandboxBuildZoom = sandboxBuildZoom < 1.7 ? 2.0 : 1.35;
      syncSandboxBarUi();
      renderAllCanvases();
    });
    byId('life-sandbox-preset-btn')?.addEventListener('click', (e) => {
      e.currentTarget?.blur?.();
      clearHeldKeys();
      openSandboxPresetPopover();
    });

    byId('life-town-shop-btn')?.addEventListener('click', () => {
      closePopovers();
      void openShopPanel(false);
    });
    byId('life-shop-close')?.addEventListener('click', () => closeAllModals());
    byId('life-town-mod-btn')?.addEventListener('click', () => {
      closePopovers();
      openModWorkshop();
    });
    bindSkinWorkshop();
    bindAmbientAudioControls();
    window.whaleApp.onGameWatchStatus?.((st) => {
      const badge = byId('life-terrarium-watch-badge');
      if (!badge) return;
      const on = Boolean(st?.watching);
      badge.hidden = !on;
      if (on) {
        const g = String(st?.gameLabel || '').replace(/^正在玩/, '').trim();
        badge.textContent = g ? `🎮 围观 · ${g.slice(0, 10)}` : '🎮 围观中';
        badge.title = `正在安静围观：${st?.gameLabel || '游戏画面'}（切出游戏自动暂停）`;
      }
    });
    byId('life-mod-close')?.addEventListener('click', () => closeAllModals());
    byId('life-desk-close')?.addEventListener('click', () => closeAllModals());
    byId('life-town-weather')?.addEventListener('click', () => {
      closePopovers();
      void openWeatherPanel();
    });
    byId('life-weather-close')?.addEventListener('click', () => closeAllModals());
    byId('life-town-focus-btn')?.addEventListener('click', () => {
      closePopovers();
      openGreenhousePanel();
    });
    byId('life-greenhouse-close')?.addEventListener('click', () => closeAllModals());
    byId('life-bottles-close')?.addEventListener('click', () => closeAllModals());
    byId('life-town-polaroid-btn')?.addEventListener('click', () => openPolaroidPanel());
    byId('life-polaroid-close')?.addEventListener('click', () => closeAllModals());

    // Focus Greenhouse buttons
    document.querySelectorAll('[data-focus-min]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mins = Number(btn.getAttribute('data-focus-min') || 25);
        const title = String(byId('life-focus-title-input')?.value || '专注时光').trim() || '专注时光';
        const statusEl = byId('life-greenhouse-status');
        if (statusEl) statusEl.textContent = '正在阳光花房种下专注花苗…';
        const res = await window.whaleApp.lifeWorldFocusStart?.({
          personaId: currentPersonaId,
          title,
          durationMin: mins,
        });
        if (res?.ok && res.state) {
          applyWorldState(res.state);
          if (statusEl) statusEl.textContent = `已种下花苗，陪你专注 ${mins} 分钟！`;
        }
      });
    });
    byId('life-focus-complete-btn')?.addEventListener('click', async () => {
      const res = await window.whaleApp.lifeWorldFocusComplete?.({ personaId: currentPersonaId });
      if (res?.ok && res.state) {
        applyWorldState(res.state);
        const statusEl = byId('life-greenhouse-status');
        if (statusEl) statusEl.textContent = '✨ 专注完成！花朵已盛开并永久摆上阳光窗台 (+30 贝壳币)';
      }
    });
    byId('life-focus-cancel-btn')?.addEventListener('click', async () => {
      const res = await window.whaleApp.lifeWorldFocusCancel?.({ personaId: currentPersonaId });
      if (res?.ok && res.state) applyWorldState(res.state);
    });

    // Drift Bottles Pier form & beachcombing
    byId('life-bottle-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const textEl = byId('life-bottle-text');
      const delayEl = byId('life-bottle-delay');
      const statusEl = byId('life-bottles-status');
      const text = String(textEl?.value || '').trim();
      if (!text) return;
      const res = await window.whaleApp.lifeWorldBottlesThrow?.({
        personaId: currentPersonaId,
        text,
        delayHours: Number(delayEl?.value || 0),
      });
      if (res?.ok && res.state) {
        applyWorldState(res.state);
        if (textEl) textEl.value = '';
        if (statusEl) statusEl.textContent = '🌊 漂流瓶已经封好软木塞漂向南湖啦！';
        showSelfFeedback('封好一只时空漂流瓶抛向了南湖 🌊', 4200);
      } else if (statusEl) {
        statusEl.textContent = res?.error || '投出漂流瓶失败';
      }
    });
    byId('life-bottle-pick-btn')?.addEventListener('click', async () => {
      const statusEl = byId('life-bottles-status');
      const res = await window.whaleApp.lifeWorldBottlesPick?.({ personaId: currentPersonaId });
      if (res?.ok && res.state) {
        applyWorldState(res.state);
        const author = res.bottle?.author || '远方旅人';
        if (statusEl) statusEl.textContent = `🍾 捡起了「${author}」的来信 (+8 贝壳币)！`;
        showSelfFeedback(`在沙滩捡到了「${author}」的漂流瓶 (+8🐚)`, 4500);
      }
    });
    byId('life-bottles-invite-btn')?.addEventListener('click', () => {
      closeAllModals();
      void inviteCompanionTo('town', 'town:bottle_cove', '南湖漂流瓶沙滩');
    });

    // Pixel Polaroid Camera controls
    byId('life-polaroid-caption')?.addEventListener('input', (e) => {
      composePolaroidPreview(e.currentTarget.value);
    });
    byId('life-polaroid-retake-btn')?.addEventListener('click', () => {
      composePolaroidPreview(byId('life-polaroid-caption')?.value || '');
    });
    byId('life-polaroid-open-dir')?.addEventListener('click', () => void window.whaleApp.lifeWorldOpenPolaroidsDir?.());
    byId('life-polaroid-save-btn')?.addEventListener('click', async () => {
      const btn = byId('life-polaroid-save-btn');
      const statusEl = byId('life-polaroid-status');
      const cap = String(byId('life-polaroid-caption')?.value || '').trim();
      const dataUrl = composePolaroidPreview(cap) || pendingPolaroidDataUrl;
      if (!dataUrl) return;
      if (btn) btn.disabled = true;
      if (statusEl) statusEl.textContent = '正在冲洗像素拍立得相片…';
      try {
        const res = await window.whaleApp.lifeWorldPolaroidsSave?.({
          personaId: currentPersonaId,
          dataUrl,
          caption: cap,
          scene: viewScene,
          location: worldState?.location || '',
        });
        if (res?.ok && res.state) {
          if (res.photo_id) polaroidCache.set(res.photo_id, dataUrl);
          applyWorldState(res.state);
          if (statusEl) statusEl.textContent = '📸 冲洗完成！已永久存入像素拍立得相片墙！';
        } else if (statusEl) {
          statusEl.textContent = res?.error || '保存拍立得失败';
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('life-weather-search-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = String(byId('life-weather-search-input')?.value || '').trim();
      const statusEl = byId('life-weather-status');
      const btn = byId('life-weather-search-btn');
      if (btn) btn.disabled = true;
      if (statusEl) statusEl.textContent = '正在搜索全球城市坐标与时区…';
      try {
        const res = await window.whaleApp.lifeWorldWeatherSearch?.(q);
        renderWeatherResults(res?.ok && Array.isArray(res.results) ? res.results : []);
        if (statusEl) statusEl.textContent = res?.ok ? `找到 ${(res.results || []).length} 个城市，点击即可同步天气。` : (res?.error || '搜索失败');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('life-weather-autodetect')?.addEventListener('click', async () => {
      const btn = byId('life-weather-autodetect');
      const statusEl = byId('life-weather-status');
      if (btn) btn.disabled = true;
      if (statusEl) statusEl.textContent = '正在检测网络位置并核对电脑本地时区…';
      try {
        let sysTz = '';
        try { sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { sysTz = ''; }
        const res = await window.whaleApp.lifeWorldWeatherAutoDetect?.({ systemTz: sysTz });
        if (!res?.ok) {
          if (statusEl) statusEl.textContent = res?.error || '自动定位失败，请直接手动搜索城市。';
          return;
        }
        if (res.mismatch && res.detected) {
          if (statusEl) statusEl.textContent = res.warning || '检测到代理时区不一致，已暂停自动覆盖。';
          renderWeatherResults([res.detected]);
        } else if (res.detected) {
          await applyWeatherLocationChoice(res.detected, '自动定位成功，');
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('life-desk-read-btn')?.addEventListener('click', async () => {
      closeAllModals();
      await triggerObjectAction('home:desk_reader', 'read_desk_book');
    });
    byId('life-desk-tidy-btn')?.addEventListener('click', async () => {
      closeAllModals();
      await triggerObjectAction('home:desk', 'tidy_desk');
    });
    byId('life-desk-note-btn')?.addEventListener('click', async () => {
      closeAllModals();
      await triggerObjectAction('home:wall', 'write_draft_note');
    });

    byId('life-town-toggle-chat')?.addEventListener('click', () => {
      const collapsed = document.body.classList.toggle('life-town-chat-collapsed');
      syncChatToggleBtn();
      if (!collapsed) requestAnimationFrame(() => byId('chat-input')?.focus());
    });

    const handleTick = async (btn) => {
      if (btn) btn.disabled = true;
      try {
        await runManualTick();
      } finally {
        if (btn) btn.disabled = false;
      }
    };
    byId('life-world-tick-btn')?.addEventListener('click', (e) => handleTick(e.currentTarget));
    byId('life-drawer-tick-btn')?.addEventListener('click', (e) => handleTick(e.currentTarget));

    const handleReloadMods = async (btn) => {
      if (btn) btn.disabled = true;
      try {
        const res = await window.whaleApp.lifeWorldPluginsReload?.();
        if (res?.ok && Array.isArray(res.objects)) {
          objectsCatalog = res.objects;
          pluginErrors = Array.isArray(res.plugin_errors) ? res.plugin_errors : [];
          syncSandboxModBlueprintOptions();
          renderInspectorDrawer();
          renderModWorkshop();
          renderAllCanvases();
          const st = byId('life-mod-status');
          if (st) {
            const errPart = pluginErrors.length ? `（${pluginErrors.length} 个异常已隔离）` : '';
            st.textContent = `已重新加载，当前共 ${objectsCatalog.filter((o) => o.is_custom).length} 个自定义 Mod${errPart}。`;
          }
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    };
    byId('life-world-reload-mods')?.addEventListener('click', (e) => handleReloadMods(e.currentTarget));
    byId('life-board-mods-reload')?.addEventListener('click', (e) => handleReloadMods(e.currentTarget));
    byId('life-board-mcp-refresh')?.addEventListener('click', () => void loadMcpBindingsStatus());
    byId('life-board-open-workshop')?.addEventListener('click', () => {
      setDrawerOpen(false);
      openModWorkshop();
    });
    byId('life-board-residents-refresh')?.addEventListener('click', () => void loadNeighborProfiles());
    document.querySelectorAll('.life-board-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => setBoardTab(tabBtn.dataset.boardTab || 'journal'));
    });
    document.querySelectorAll('.life-mod-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => setModTab(tabBtn.dataset.modTab || 'installed'));
    });
    byId('life-mod-go-studio-btn')?.addEventListener('click', () => {
      resetModStudio();
      setModTab('studio');
    });
    byId('life-mod-cancel-edit-btn')?.addEventListener('click', () => resetModStudio());
    byId('life-mod-preview-run-btn')?.addEventListener('click', () => void runModStudioPreview());
    byId('life-mod-reload-btn')?.addEventListener('click', (e) => handleReloadMods(e.currentTarget));
    byId('life-mod-open-dir')?.addEventListener('click', () => void window.whaleApp.lifeWorldOpenPluginsDir?.());

    byId('life-mod-sprite-file')?.addEventListener('change', (e) => {
      const file = e.currentTarget?.files?.[0];
      const hintEl = byId('life-mod-sprite-hint');
      if (!file) return;
      if (file.type !== 'image/png' && !file.name.toLowerCase().endsWith('.png')) {
        if (hintEl) hintEl.textContent = '仅支持 PNG 图片';
        return;
      }
      if (file.size > 512 * 1024) {
        if (hintEl) hintEl.textContent = 'PNG 体积需 ≤ 512KB';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        pendingModSpriteDataUrl = String(reader.result || '');
        if (hintEl) hintEl.textContent = `已选 ${file.name} (${Math.max(1, Math.round(file.size / 1024))}KB)`;
        updateModStudioPreview();
      };
      reader.readAsDataURL(file);
    });
    byId('life-mod-sprite-clear')?.addEventListener('click', () => {
      pendingModSpriteDataUrl = '';
      const f = byId('life-mod-sprite-file');
      if (f) f.value = '';
      const hintEl = byId('life-mod-sprite-hint');
      if (hintEl) hintEl.textContent = '可选 ≤512KB PNG';
      updateModStudioPreview();
    });

    byId('life-mod-json-import-btn')?.addEventListener('click', () => {
      const raw = String(byId('life-mod-json-import')?.value || '').trim();
      const statusEl = byId('life-mod-status');
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          if (statusEl) statusEl.textContent = 'JSON 顶层必须是对象';
          return;
        }
        loadModIntoStudioForEdit({
          object_id: parsed.id || '',
          name: parsed.name || '',
          location: parsed.location || 'home:sofa',
          archetype: parsed.archetype || '',
          sprite_tag: parsed.sprite_tag || 'desk_toy',
          palette_preset: parsed.palette_preset || 'sea_teal',
          visual_preset: parsed.visual_preset || '',
          affordances: Array.isArray(parsed.affordances) ? parsed.affordances : [],
        });
        if (statusEl) statusEl.textContent = '已导入草案到创作台，正在自动校验试跑…';
        void runModStudioPreview(parsed);
      } catch (err) {
        if (statusEl) statusEl.textContent = `JSON 解析失败：${err?.message || '格式错误'}`;
      }
    });

    [
      'life-mod-id', 'life-mod-name', 'life-mod-location', 'life-mod-archetype',
      'life-mod-sprite', 'life-mod-palette', 'life-mod-visual-preset',
      'life-mod-action-label', 'life-mod-fatigue', 'life-mod-cooldown', 'life-mod-hint',
    ].forEach((elId) => {
      byId(elId)?.addEventListener('input', () => updateModStudioPreview());
      byId(elId)?.addEventListener('change', () => updateModStudioPreview());
    });

    byId('life-mod-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const modName = String(byId('life-mod-name')?.value || '').trim();
      if (!modName) return;
      const spec = buildModSpecFromForm();
      const btn = byId('life-mod-create-btn');
      const statusEl = byId('life-mod-status');
      if (btn) btn.disabled = true;
      try {
        const res = await window.whaleApp.lifeWorldPluginsCreate?.({
          spec,
          spriteDataUrl: pendingModSpriteDataUrl,
        });
        if (res?.ok) {
          if (Array.isArray(res.objects)) objectsCatalog = res.objects;
          if (Array.isArray(res.plugin_errors)) pluginErrors = res.plugin_errors;
          if (Array.isArray(res.templates)) starterTemplates = res.templates;
          const wasEditing = Boolean(editingModId);
          resetModStudio();
          setModTab('installed');
          if (statusEl) {
            statusEl.textContent = wasEditing
              ? `已保存 Mod「${modName}」修改并热重载！`
              : `已创建 Mod「${modName}」(${spec.id}) 并立即放进小镇！`;
          }
          renderModWorkshop();
          renderInspectorDrawer();
          renderAllCanvases();
        } else if (statusEl) {
          statusEl.textContent = Array.isArray(res?.errors) ? res.errors.join('；') : (res?.error || '创建失败');
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('life-mod-ai-btn')?.addEventListener('click', () => {
      const idea = String(byId('life-mod-ai-prompt')?.value || '').trim();
      if (!idea) return;
      closeAllModals();
      window.whaleAgentDrawer?.open?.();
      const input = byId('agent-interject-input');
      if (input) {
        input.value = `请严格按照 whale-town-mod Skill (Schema V2 + 10 大预设 Plot Slots 与任意 plot:<id> 自动空地分配 + 4 大内置玩法原型 plot_grid/timed_gather/companion_pet/shop_stall + visual_preset) 规范，为栖隅·Nooki 小镇制作并校验一个声明式 Mod（放到 data/life_plugins/）：${idea}`;
        input.focus();
      }
    });

    byId('life-shelf-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const titleInput = byId('life-shelf-title');
      const noteInput = byId('life-shelf-note');
      const submitBtn = byId('life-shelf-submit');
      const title = String(titleInput?.value || '').trim();
      if (!title) return;
      if (submitBtn) submitBtn.disabled = true;
      try {
        const res = await window.whaleApp.lifeWorldShelfAdd?.({
          personaId: currentPersonaId,
          title,
          note: String(noteInput?.value || '').trim(),
          icon: 'whale',
        });
        if (res?.ok && res.state) {
          applyWorldState(res.state);
          if (titleInput) titleInput.value = '';
          if (noteInput) noteInput.value = '';
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    byId('life-town-toolbox-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = byId('life-town-toolbox-popover');
      if (!pop) return;
      const nextHidden = !pop.hidden;
      closePopovers();
      pop.hidden = nextHidden;
      byId('life-town-toolbox-btn')?.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
    });

    byId('life-town-theme-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = byId('life-town-theme-popover');
      if (!pop) return;
      const nextHidden = !pop.hidden;
      closePopovers();
      pop.hidden = nextHidden;
      byId('life-town-theme-btn')?.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
      if (!nextHidden) void loadThemesCatalog();
    });
    byId('life-town-theme-refresh')?.addEventListener('click', () => void loadThemesCatalog());
    byId('life-town-theme-open-dir')?.addEventListener('click', () => void window.whaleApp.lifeWorldOpenThemesDir?.());

    byId('life-world-open-surf')?.addEventListener('click', () => {
      exitTownMode();
      document.querySelector('.nav-item[data-page="surf"]')?.click();
    });

    // Phone reception animation whenever user sends a chat message!
    window.addEventListener('whale:chat-sent', () => {
      npc.onPhone = true;
      npc.phoneStartedAt = Date.now();
      npc.phoneUntil = Date.now() + 25000;
      npc.path = [];
      npc.moving = false;
      showBubble(npc, '📱 收到你的消息啦，看看…', 4500);
      renderAllCanvases();
    });
    window.addEventListener('whale:chat-replied', () => {
      if (npc.onPhone) {
        npc.phoneUntil = Date.now() + 2200;
      }
    });

    // Player WASD / Arrow keyboard movement (never hijacks inputs!)
    window.addEventListener('keydown', (e) => {
      const libPanel = byId('life-library-panel');
      if (libPanel && !libPanel.hidden) {
        clearHeldKeys();
        libraryPanelCtrl?.handleKeydown?.(e);
        return;
      }
      const nbChatPanel = byId('life-neighbor-chat-panel');
      const vinylDjPanel = byId('life-vinyl-dj-panel');
      const vinylShopPanel = byId('life-vinyl-shop-panel');
      if ((nbChatPanel && !nbChatPanel.hidden) || (vinylDjPanel && !vinylDjPanel.hidden) || (vinylShopPanel && !vinylShopPanel.hidden)) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeAllModals();
        }
        clearHeldKeys();
        return;
      }
      if (!isTownMode() || hasOpenModal()) {
        clearHeldKeys();
        return;
      }
      const tag = String(document.activeElement?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) {
        clearHeldKeys();
        return;
      }
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        e.preventDefault();
        keysHeld.add(e.code);
      } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        keysHeld.add(e.code);
      } else if (e.code === 'KeyR' && viewScene === 'sandbox' && sandboxBuildMode) {
        e.preventDefault();
        cycleSandboxOrientation();
      } else if (e.code === 'KeyP') {
        e.preventDefault();
        openPolaroidPanel();
      } else if (e.code === 'KeyV') {
        e.preventDefault();
        toggleVisitMode();
      } else if (e.key === 'Escape') {
        clearHeldKeys();
        sandboxMovingItem = null;
        sandboxGhost = null;
        syncSandboxBarUi();
        closeAllModals();
        closePopovers();
      }
    });
    window.addEventListener('keyup', (e) => {
      keysHeld.delete(e.code);
      const k = String(e.key || '').toLowerCase();
      if (k === 'w') keysHeld.delete('KeyW');
      else if (k === 'a') keysHeld.delete('KeyA');
      else if (k === 's') keysHeld.delete('KeyS');
      else if (k === 'd') keysHeld.delete('KeyD');
      else if (k === 'shift') {
        keysHeld.delete('ShiftLeft');
        keysHeld.delete('ShiftRight');
      }
    });
    window.addEventListener('blur', () => clearHeldKeys());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearHeldKeys();
    });

    // Collapsible Town Minimap Toggle & Click-to-Walk!
    byId('life-town-minimap-toggle')?.addEventListener('click', () => {
      minimapCollapsed = !minimapCollapsed;
      const btn = byId('life-town-minimap-toggle');
      if (btn) btn.textContent = minimapCollapsed ? '展开' : '收起';
      renderAllCanvases();
    });
    byId('life-town-minimap')?.addEventListener('click', (e) => {
      if (!renderer || viewScene === 'home' || viewScene === 'teashop' || viewScene === 'library' || viewScene === 'vinyl_room' || hasOpenModal()) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const normX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const normY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const def = renderer.SCENES[viewScene] || renderer.SCENES.town;
      const tx = Math.floor(normX * def.cols);
      const ty = Math.floor(normY * def.rows);
      closePopovers();
      if (viewMode === 'visit' && player.visible) {
        walkActorToTile(player, viewScene, [tx, ty], null);
        showSelfFeedback('提灯沿着小地图快步前往~', 2400);
      } else {
        terrariumFollowNpc = false;
        terrariumCamTarget.scene = viewScene;
        const clamped = clampTerrariumTarget(viewScene, tx * renderer.TILE + 8, ty * renderer.TILE + 8);
        terrariumCamTarget.x = clamped.x;
        terrariumCamTarget.y = clamped.y;
        syncViewModeUi();
      }
    });

    const townCanvas = byId('life-town-canvas');
    if (townCanvas && renderer) {
      const updateSandboxGhost = (tx, ty) => {
        if (sandboxTool === 'place') {
          const spec = getSandboxPlacementSpec(sandboxBlueprint, sandboxFlipX, sandboxRot);
          sandboxGhost = {
            tx,
            ty,
            w: spec.w,
            h: spec.h,
            blueprint: spec.isMod ? '' : sandboxBlueprint,
            flipX: spec.flipX,
            rot: spec.rot,
            valid: canPlaceSandboxRect(tx, ty, spec.w, spec.h, spec.isMod ? spec.modId : ''),
            label: spec.bp.label,
          };
        } else if (sandboxTool === 'move' && sandboxMovingItem) {
          const { w, h, id, label, blueprint, flipX, rot } = sandboxMovingItem;
          sandboxGhost = { tx, ty, w, h, blueprint, flipX, rot, valid: canPlaceSandboxRect(tx, ty, w, h, id), label };
        } else {
          const b = renderer.SANDBOX_BOUNDS || { x0: 4, x1: 55, y0: 9, y1: 35 };
          const valid = tx >= b.x0 && tx <= b.x1 && ty >= b.y0 && ty <= b.y1;
          sandboxGhost = { tx, ty, w: 1, h: 1, valid, label: '' };
        }
      };

      townCanvas.addEventListener('wheel', (e) => {
        if (viewScene !== 'sandbox' || !sandboxBuildMode || hasOpenModal()) return;
        e.preventDefault();
        const delta = e.deltaY > 0 ? -0.15 : 0.15;
        sandboxBuildZoom = Math.max(1.1, Math.min(2.2, Math.round((sandboxBuildZoom + delta) * 20) / 20));
        syncSandboxBarUi();
        renderAllCanvases();
      }, { passive: false });

      townCanvas.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || hasOpenModal()) return;
        if (viewScene === 'sandbox' && sandboxBuildMode) {
          const info = clientToWorld(townCanvas, e.clientX, e.clientY);
          if (!info) return;
          const tx = Math.floor(info.x / renderer.TILE);
          const ty = Math.floor(info.y / renderer.TILE);
          if (sandboxTool.startsWith('tile:') || sandboxTool.startsWith('fence:') || sandboxTool === 'erase') {
            sandboxDragging = true;
            applyOptimisticSandboxCell(tx, ty);
          }
          return;
        }
        if (viewMode === 'terrarium' && lastCamera) {
          panDragging = true;
          panMoved = false;
          panStartClient = { x: e.clientX, y: e.clientY };
          panStartTarget = {
            x: Number.isFinite(terrariumCamTarget.x) && terrariumCamTarget.scene === viewScene
              ? terrariumCamTarget.x
              : lastCamera.camX + lastCamera.viewW / 2,
            y: Number.isFinite(terrariumCamTarget.y) && terrariumCamTarget.scene === viewScene
              ? terrariumCamTarget.y
              : lastCamera.camY + lastCamera.viewH / 2,
          };
        }
      });
      window.addEventListener('mouseup', () => {
        if (sandboxDragging) flushSandboxPaint();
        if (panDragging) {
          if (panMoved) panSuppressNextClick = true;
          panDragging = false;
          panMoved = false;
          townCanvas.style.cursor = 'default';
        }
      });
      townCanvas.addEventListener('contextmenu', (e) => {
        if (viewScene === 'sandbox' && sandboxBuildMode && sandboxMovingItem) {
          e.preventDefault();
          sandboxMovingItem = null;
          sandboxGhost = null;
          syncSandboxBarUi();
        }
      });

      townCanvas.addEventListener('mousemove', (e) => {
        if (hasOpenModal()) return;
        if (panDragging && viewMode === 'terrarium' && lastCamera) {
          const dx = e.clientX - panStartClient.x;
          const dy = e.clientY - panStartClient.y;
          if (!panMoved && Math.hypot(dx, dy) > 6) {
            panMoved = true;
            closePopovers();
            if (terrariumFollowNpc) {
              terrariumFollowNpc = false;
              syncViewModeUi();
            }
          }
          if (panMoved) {
            const zoom = Math.max(1, Number(lastCamera.zoom) || 2);
            const clamped = clampTerrariumTarget(viewScene, panStartTarget.x - dx / zoom, panStartTarget.y - dy / zoom);
            terrariumCamTarget.scene = viewScene;
            terrariumCamTarget.x = clamped.x;
            terrariumCamTarget.y = clamped.y;
            townCanvas.style.cursor = 'grabbing';
            positionTooltip('', 0, 0);
            return;
          }
        }
        const info = clientToWorld(townCanvas, e.clientX, e.clientY);
        cursorWorld = info ? { x: info.x, y: info.y } : null;
        if (!info) {
          hoverObj = null;
          hoverNpc = false;
          sandboxGhost = null;
          positionTooltip('', 0, 0);
          return;
        }
        if (viewScene === 'sandbox' && sandboxBuildMode) {
          const tx = Math.floor(info.x / renderer.TILE);
          const ty = Math.floor(info.y / renderer.TILE);
          hoverNpc = false;
          hoverObj = null;
          updateSandboxGhost(tx, ty);
          townCanvas.style.cursor = 'crosshair';
          if (sandboxDragging) applyOptimisticSandboxCell(tx, ty);
          positionTooltip(
            sandboxMovingItem
              ? `放置「${sandboxMovingItem.label}」(${tx}, ${ty})`
              : (sandboxTool === 'place' ? `点击放置「${sandboxGhost?.label || '建筑'}」(${tx}, ${ty})` : `建造画笔 (${tx}, ${ty})`),
            e.clientX,
            e.clientY,
          );
          return;
        }
        if (isPointOnNpc(info.x, info.y)) {
          hoverNpc = true;
          hoverNeighbor = null;
          hoverObj = null;
          townCanvas.style.cursor = 'pointer';
          positionTooltip(
            viewMode === 'visit'
              ? `${currentPersonaName} — 点击走近互动 / 发消息 / 送礼`
              : `${currentPersonaName} — 点击直接互动 / 发消息 / 送礼`,
            e.clientX,
            e.clientY,
          );
          return;
        }
        hoverNpc = false;
        const hitNb = hitTestNeighbor(info.x, info.y);
        if (hitNb) {
          hoverNeighbor = hitNb;
          hoverObj = null;
          townCanvas.style.cursor = 'pointer';
          positionTooltip(`${hitNb.name} · ${hitNb.title} — ${hitNb.statusText || '点击互动'}`, e.clientX, e.clientY);
          return;
        }
        hoverNeighbor = null;
        const hitTrace = desktopReactionsCtrl?.hitTestOfflineTrace?.(viewScene, info.x, info.y) || null;
        if (hitTrace) {
          hoverOfflineTrace = hitTrace;
          hoverObj = null;
          townCanvas.style.cursor = 'pointer';
          positionTooltip(`✨ ${hitTrace.label} — ${hitTrace.hint}`, e.clientX, e.clientY);
          return;
        }
        hoverOfflineTrace = null;
        const hit = renderer.hitTestObject(viewScene, info.x, info.y, objectsCatalog, worldState);
        hoverObj = hit;
        townCanvas.style.cursor = hit ? 'pointer' : (viewMode === 'terrarium' ? 'grab' : 'default');
        positionTooltip(formatObjectTooltip(hit), e.clientX, e.clientY);
      });
      townCanvas.addEventListener('mouseleave', () => {
        cursorWorld = null;
        hoverObj = null;
        hoverNpc = false;
        hoverNeighbor = null;
        hoverOfflineTrace = null;
        sandboxGhost = null;
        if (!panDragging) townCanvas.style.cursor = 'default';
        positionTooltip('', 0, 0);
      });
      townCanvas.addEventListener('click', (e) => {
        if (hasOpenModal()) return;
        if (panSuppressNextClick) {
          panSuppressNextClick = false;
          return;
        }
        const info = clientToWorld(townCanvas, e.clientX, e.clientY);
        if (!info) return;
        closePopovers();

        if (viewScene === 'sandbox' && sandboxBuildMode) {
          const tx = Math.floor(info.x / renderer.TILE);
          const ty = Math.floor(info.y / renderer.TILE);
          if (sandboxTool === 'place') {
            const spec = getSandboxPlacementSpec(sandboxBlueprint, sandboxFlipX, sandboxRot);
            if (!canPlaceSandboxRect(tx, ty, spec.w, spec.h, spec.isMod ? spec.modId : '')) {
              showSelfFeedback('这里和别的设施冲突或太靠边啦，换块绿色空地试试~', 3200);
              return;
            }
            if (spec.isMod) {
              void runSandboxOp('move_mod', {
                mod_id: spec.modId,
                tx,
                ty,
                w: spec.w,
                h: spec.h,
              });
              showSelfFeedback(`已将 Mod「${spec.bp.label}」摆放到 (${tx}, ${ty})~`, 3000);
              return;
            }
            void runSandboxOp('place_structure', {
              blueprint: sandboxBlueprint,
              name: spec.bp.label,
              palette: spec.bp.palette,
              flipX: spec.flipX,
              rot: spec.rot,
              tx,
              ty,
            });
            return;
          }
          if (sandboxTool === 'move') {
            if (!sandboxMovingItem) {
              const hit = renderer.hitTestObject('sandbox', info.x, info.y, objectsCatalog, worldState);
              if (hit?.structureId) {
                sandboxMovingItem = {
                  kind: 'structure',
                  id: hit.structureId,
                  w: hit.w,
                  h: hit.h,
                  label: hit.label,
                  blueprint: hit.blueprint,
                  flipX: Boolean(hit.flipX),
                  rot: Number(hit.rot || 0),
                };
                syncSandboxBarUi();
                showSelfFeedback(`已拿起「${hit.label}」，点绿色空地放下~`, 3200);
              } else if (hit?.modId && hit.movable) {
                sandboxMovingItem = { kind: 'mod', id: hit.modId, w: hit.w, h: hit.h, label: hit.label };
                syncSandboxBarUi();
                showSelfFeedback(`已拿起设施「${hit.label}」，点绿色空地放下~`, 3200);
              } else {
                showSelfFeedback('请点击一座山谷建筑或可移动设施（北崖矿洞固定在山壁上哦）', 3200);
              }
              return;
            }
            const item = sandboxMovingItem;
            if (!canPlaceSandboxRect(tx, ty, item.w, item.h, item.id)) {
              showSelfFeedback('这个位置放不下，找一块绿色空地吧~', 3000);
              return;
            }
            sandboxMovingItem = null;
            sandboxGhost = null;
            syncSandboxBarUi();
            if (item.kind === 'structure') {
              void runSandboxOp('move_structure', { sid: item.id, tx, ty });
            } else {
              void runSandboxOp('move_mod', { mod_id: item.id, tx, ty, w: item.w, h: item.h });
            }
            return;
          }
          if (sandboxTool === 'remove') {
            const hit = renderer.hitTestObject('sandbox', info.x, info.y, objectsCatalog, worldState);
            if (hit?.structureId) {
              void runSandboxOp('remove_structure', { sid: hit.structureId });
            } else if (hit?.modId) {
              void deleteModById(hit.modId, hit.label, byId('life-mod-status'));
            } else {
              showSelfFeedback('点击一座自建建筑或自定义 Mod 即可拆除卸载~', 2800);
            }
            return;
          }
          return;
        }

        if (isPointOnNpc(info.x, info.y)) {
          if (viewMode === 'visit' && player.visible) {
            const npcTile = [Math.floor(npc.x / renderer.TILE), Math.floor(npc.y / renderer.TILE)];
            walkActorToTile(player, viewScene, [npcTile[0], npcTile[1] + 1], { interactNpc: true });
          } else {
            void runPlayerArrival({ interactNpc: true });
          }
          return;
        }
        const hitNb = hitTestNeighbor(info.x, info.y);
        if (hitNb) {
          if (viewMode === 'visit' && player.visible) {
            const nbTile = [Math.floor(hitNb.x / renderer.TILE), Math.floor(hitNb.y / renderer.TILE)];
            walkActorToTile(player, viewScene, [nbTile[0], nbTile[1] + 1], { interactNeighbor: hitNb.id });
          } else {
            void runPlayerArrival({ interactNeighbor: hitNb.id });
          }
          return;
        }
        const hitTrace = desktopReactionsCtrl?.hitTestOfflineTrace?.(viewScene, info.x, info.y) || null;
        if (hitTrace) {
          hoverOfflineTrace = null;
          desktopReactionsCtrl.collectOfflineTrace(hitTrace.id);
          return;
        }
        const hit = renderer.hitTestObject(viewScene, info.x, info.y, objectsCatalog, worldState);
        if (hit) {
          const actionSpec = {
            portalTo: hit.portalTo,
            arrivalTile: hit.arrivalTile,
            panel: hit.panel,
            plotId: hit.plotId,
            structureId: hit.structureId,
            objId: hit.id,
            label: hit.label,
            facing: hit.facing,
          };
          if (viewMode === 'visit' && player.visible) {
            walkActorToTile(player, viewScene, hit.standTile, actionSpec);
          } else {
            void runPlayerArrival(actionSpec);
          }
          return;
        }
        if (viewMode === 'visit' && player.visible) {
          const tile = [Math.floor(info.x / renderer.TILE), Math.floor(info.y / renderer.TILE)];
          walkActorToTile(player, viewScene, tile, null);
        } else {
          terrariumFollowNpc = false;
          terrariumCamTarget.scene = viewScene;
          const clamped = clampTerrariumTarget(viewScene, info.x, info.y);
          terrariumCamTarget.x = clamped.x;
          terrariumCamTarget.y = clamped.y;
          syncViewModeUi();
        }
      });
    }

    document.addEventListener('click', (e) => {
      if (!e.target?.closest?.('#life-town-popover, #life-town-canvas, #life-town-toolbox-popover, #life-town-toolbox-btn, #life-town-theme-popover, #life-town-theme-btn, #life-sandbox-bar, #life-theater-bar')) {
        closePopovers();
      }
    });

    unsubStream = window.whaleApp.onLifeWorldState?.((st) => applyWorldState(st));
    unsubBackend = window.whaleApp.onBackendState?.((st) => {
      if (st?.ready) void refreshAndSubscribe(currentPersonaId);
    });
    unsubDesktopReaction = window.whaleApp.onDesktopReaction?.((ev) => {
      desktopReactionsCtrl?.handleEvent?.(ev);
    });
    document.addEventListener('visibilitychange', syncLoop);
    window.addEventListener('beforeunload', () => {
      stopAllLoops();
      if (hiddenHibernateTimer) clearTimeout(hiddenHibernateTimer);
      if (toastTimer) clearTimeout(toastTimer);
      unsubStream?.();
      unsubBackend?.();
      unsubDesktopReaction?.();
      desktopReactionsCtrl?.dispose?.();
      void window.whaleApp.lifeWorldUnsubscribe?.();
    });
    let assetRepaintPending = false;
    renderer?.onAssetLoaded?.(() => {
      if (assetRepaintPending || document.hidden) return;
      assetRepaintPending = true;
      requestAnimationFrame(() => {
        assetRepaintPending = false;
        if (!document.hidden && (isTownMode() || !miniTerrariumHidden)) {
          renderAllCanvases();
        }
      });
    });
    applyMiniTerrariumVisibility();
    syncViewModeUi();
    syncLoop();
    void refreshAndSubscribe(currentPersonaId);
  }

  function setTownFps(fps) {
    townTargetFps = Number(fps) === 60 ? 60 : 30;
    try { localStorage.setItem('nooki_town_fps', String(townTargetFps)); } catch { /* ignore */ }
    lastRenderFrameTs = 0;
  }

  function setMiniTerrariumHidden(hidden) {
    miniTerrariumHidden = Boolean(hidden);
    try { localStorage.setItem('nooki_mini_terrarium_hidden', miniTerrariumHidden ? '1' : '0'); } catch { /* ignore */ }
    if (!miniTerrariumHidden) {
      miniSmoothCam.scene = '';
      miniSmoothCam.x = NaN;
      miniSmoothCam.y = NaN;
    }
    applyMiniTerrariumVisibility();
    pruneTownMemory();
    syncLoop();
  }

  function setMemoryHibernate(enabled) {
    memoryHibernateEnabled = Boolean(enabled);
    try { localStorage.setItem('nooki_memory_hibernate', memoryHibernateEnabled ? '1' : '0'); } catch { /* ignore */ }
    if (memoryHibernateEnabled) pruneTownMemory();
  }

  function getPerfSettings() {
    return {
      townFps: townTargetFps,
      miniTerrariumHidden,
      memoryHibernateEnabled,
    };
  }

  function onPersonaChanged(personaId, personaName) {
    const nextId = String(personaId || '');
    if (personaName) currentPersonaName = personaName;
    if (nextId !== currentPersonaId || !worldState) {
      currentPersonaId = nextId;
      lastBackendScene = '';
      lastBackendLoc = '';
      lastBackendBubbleTs = 0;
      void refreshAndSubscribe(nextId);
    } else {
      renderHudAndTicker();
      renderInspectorDrawer();
    }
  }

  window.whaleLifeTerrarium = Object.freeze({
    onPersonaChanged,
    enterTownMode,
    exitTownMode,
    toggleTownMode,
    isTownMode,
    toggleVisitMode,
    setViewMode,
    getViewMode: () => viewMode,
    openDrawer: () => setDrawerOpen(true),
    closeDrawer: () => setDrawerOpen(false),
    isDrawerOpen,
    getPerfSettings,
    setTownFps,
    setMiniTerrariumHidden,
    setMemoryHibernate,
    pruneTownMemory,
    getDesktopReactionsState: () => desktopReactionsCtrl?.getVisualState?.() || null,
    setRapidSwitchEmoteEnabled: (enabled) => desktopReactionsCtrl?.setRapidSwitchEnabled?.(enabled),
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindUi, { once: true });
  } else {
    bindUi();
  }
})();
