'use strict';
// Phase 3 (v0.3.0): 0-Token Cross-Screen Desktop Reaction Controller & Offline Traces
// Consumes sanitized desktop signals from main process via preload.onDesktopReaction.
// Zero LLM calls, pure state/canvas controller (no HTML injection), zero OS toast spam.

(function initDesktopReactionsModule(globalScope) {
  const RAPID_SWITCH_KEY = 'nooki_desktop_rapid_switch_emote';
  const OFFLINE_TRACES_KEY = 'nooki_desktop_offline_traces_v1';
  const MAX_OFFLINE_TRACES = 2;
  const TRACE_TTL_MS = 18 * 3_600_000;
  const BACKUP_OFFLINE_AWAY_MS = 2 * 3_600_000;

  // Fixed, verified pixel spots across scenes for cozy clickable "while you were away" traces
  const OFFLINE_TRACE_CATALOG = Object.freeze([
    Object.freeze({
      id: 'home_milktea',
      scene: 'home',
      x: 444,
      y: 325,
      footY: 362,
      kind: 'milktea',
      label: '半杯桂花乌龙奶茶',
      hint: '点击拾起看看是谁来串过门',
      story: '杯壁还留着一点温热，杯套上写着：「趁你不在我偷偷来串了个门，桂花乌龙三分糖给你留着啦——Qwen」',
    }),
    Object.freeze({
      id: 'home_note',
      scene: 'home',
      x: 384,
      y: 114,
      footY: 146,
      kind: 'note',
      label: '茶桌角的折角便签',
      hint: '点击展开这张留下的便签',
      story: '茶桌下压着一张淡蓝便签：「刚才风有点大，我顺手把窗边的绿植往里挪了挪，忙完记得回来喘口气。」',
    }),
    Object.freeze({
      id: 'town_bottle',
      scene: 'town',
      x: 248,
      y: 468,
      footY: 472,
      kind: 'bottle',
      label: '潮汐送上岸的玻璃瓶',
      hint: '点击拾起海滩上的小漂流瓶',
      story: '趁你离开这阵子，退潮把一只装着细贝壳的玻璃瓶冲上了岸，里面卷着纸条：「今天的云像一团刚出炉的舒芙蕾。」',
    }),
    Object.freeze({
      id: 'vinyl_sleeve',
      scene: 'vinyl_room',
      x: 304,
      y: 214,
      footY: 226,
      kind: 'vinyl',
      label: '试听角的黑胶唱片封套',
      hint: '点击翻看封套背面留的字条',
      story: '封套背面夹着 Grok 的便签：「刚才电台放了首超绝的雨夜爵士，给你留了张试听盘，回来随时切着听！」',
    }),
    Object.freeze({
      id: 'library_bookmark',
      scene: 'library',
      x: 128,
      y: 126,
      footY: 144,
      kind: 'bookmark',
      label: '绿灯书桌上的金穗书签',
      hint: '点击拾起书签并整理好书页',
      story: '书页间夹着一枚带松香的金穗书签，Claude 用钢笔写着：「第 114 页有一段描写海雾的句子，留给你回来再翻。」',
    }),
    Object.freeze({
      id: 'teashop_coaster',
      scene: 'teashop',
      x: 262,
      y: 148,
      footY: 158,
      kind: 'milktea',
      label: '卡座上的涂鸦猫爪杯垫',
      hint: '点击翻看杯垫背面的小涂鸦',
      story: '杯垫背面画了只打盹的小鲸鱼：「今天下午卡座阳光特别好，下次记得来尝新熬的黑糖波霸~」',
    }),
  ]);

  const TRACE_BY_ID = new Map(OFFLINE_TRACE_CATALOG.map((t) => [t.id, t]));

  function createDesktopReactionsController(opts = {}) {
    const storage = opts.storage || (typeof window !== 'undefined' ? window.localStorage : null);
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const ambientAudioCtrl = opts.ambientAudioCtrl || null;
    const getViewScene = typeof opts.getViewScene === 'function' ? opts.getViewScene : () => 'home';
    const walkNpcToSpot = typeof opts.walkNpcToSpot === 'function' ? opts.walkNpcToSpot : () => {};
    const showNpcBubble = typeof opts.showNpcBubble === 'function' ? opts.showNpcBubble : () => {};
    const showNpcEmote = typeof opts.showNpcEmote === 'function' ? opts.showNpcEmote : () => {};
    const showToast = typeof opts.showToast === 'function' ? opts.showToast : () => {};
    const onVisualChange = typeof opts.onVisualChange === 'function' ? opts.onVisualChange : () => {};

    let rapidSwitchEnabled = true;
    try {
      const saved = storage?.getItem(RAPID_SWITCH_KEY);
      if (saved === '0' || saved === 'false') rapidSwitchEnabled = false;
    } catch { /* ignore */ }

    let quietCompanionMode = false;
    let watchingMedia = false;
    let lowBattery = false;
    let dimLevel = 0;
    let lastTraceSpawnAt = 0;
    let hiddenSince = 0;
    let offlineTraces = loadPersistedTraces();

    function loadPersistedTraces() {
      try {
        const raw = JSON.parse(storage?.getItem(OFFLINE_TRACES_KEY) || '[]');
        if (!Array.isArray(raw)) return [];
        const ts = now();
        const out = [];
        const seen = new Set();
        for (const item of raw) {
          const def = TRACE_BY_ID.get(String(item?.id || ''));
          const bornAt = Number(item?.bornAt || 0);
          if (!def || seen.has(def.id)) continue;
          if (bornAt > 0 && ts - bornAt > TRACE_TTL_MS) continue;
          seen.add(def.id);
          out.push({ ...def, bornAt: bornAt || ts });
          if (out.length >= MAX_OFFLINE_TRACES) break;
        }
        return out;
      } catch {
        return [];
      }
    }

    function persistTraces() {
      try {
        storage?.setItem(
          OFFLINE_TRACES_KEY,
          JSON.stringify(offlineTraces.map((t) => ({ id: t.id, bornAt: t.bornAt }))),
        );
      } catch { /* ignore */ }
    }

    function spawnOfflineTraces(requestedCount = 1) {
      const ts = now();
      if (lastTraceSpawnAt > 0 && ts - lastTraceSpawnAt < BACKUP_OFFLINE_AWAY_MS) return [];
      const roomLeft = MAX_OFFLINE_TRACES - offlineTraces.length;
      if (roomLeft <= 0) return [];

      const count = Math.max(1, Math.min(roomLeft, Number(requestedCount) || 1));
      const existingIds = new Set(offlineTraces.map((t) => t.id));
      const curScene = String(getViewScene() || 'home');
      const available = OFFLINE_TRACE_CATALOG.filter((t) => !existingIds.has(t.id));
      if (!available.length) return [];

      const spawned = [];
      // Prefer placing the first surprise trace in the current scene (or home) so the user discovers it naturally
      const preferred = available.filter((t) => t.scene === curScene)
        .concat(available.filter((t) => t.scene === 'home' && t.scene !== curScene));
      const firstPool = preferred.length ? preferred : available;
      const firstPick = firstPool[Math.floor((ts / 997) % firstPool.length)];
      if (firstPick) {
        const entry = { ...firstPick, bornAt: ts };
        offlineTraces.push(entry);
        spawned.push(entry);
      }

      if (spawned.length < count) {
        const rest = available.filter((t) => t.id !== firstPick?.id && t.scene !== firstPick?.scene);
        const secondPool = rest.length ? rest : available.filter((t) => t.id !== firstPick?.id);
        if (secondPool.length) {
          const secondPick = secondPool[Math.floor((ts / 1993) % secondPool.length)];
          const entry = { ...secondPick, bornAt: ts };
          offlineTraces.push(entry);
          spawned.push(entry);
        }
      }

      if (spawned.length) {
        lastTraceSpawnAt = ts;
        persistTraces();
        onVisualChange(getVisualState());
      }
      return spawned;
    }

    function handleEvent(ev) {
      if (!ev || typeof ev !== 'object' || !ev.type) return false;
      const type = String(ev.type);

      if (type === 'game_exit') {
        const cleanName = String(ev.gameName || '').trim().slice(0, 32);
        const label = cleanName ? `《${cleanName}》` : '游戏';
        walkNpcToSpot('home', 'home:sofa', 'down');
        showNpcEmote('👋', 1800);
        showNpcBubble(`刚从${label}退出来，这把顺不顺？`, 6500);
        onVisualChange(getVisualState());
        return true;
      }

      if (type === 'deep_flow_start') {
        quietCompanionMode = true;
        walkNpcToSpot('home', 'home:desk', 'up');
        showNpcEmote('📖', 2200);
        onVisualChange(getVisualState());
        return true;
      }

      if (type === 'deep_flow_end') {
        quietCompanionMode = false;
        if (ev.shouldGreet) {
          showNpcEmote('☕', 2000);
          showNpcBubble('忙完这一大段啦？喝口水活动下肩膀吧~', 6200);
        }
        onVisualChange(getVisualState());
        return true;
      }

      if (type === 'rapid_switch') {
        if (!rapidSwitchEnabled || quietCompanionMode) return false;
        // Subtle icon emote ONLY — zero text popup!
        showNpcEmote('💭', 2200);
        return true;
      }

      if (type === 'media_fullscreen') {
        watchingMedia = Boolean(ev.active);
        ambientAudioCtrl?.setMediaDucking?.(watchingMedia);
        if (watchingMedia) {
          walkNpcToSpot('home', 'home:sofa', 'down');
        }
        onVisualChange(getVisualState());
        return true;
      }

      if (type === 'low_battery') {
        lowBattery = Boolean(ev.active);
        dimLevel = lowBattery ? 0.26 : 0;
        if (lowBattery && ev.shouldSpeak) {
          showNpcEmote('🔋', 2200);
          showNpcBubble('快插电，我这边灯都跟着暗了…', 6500);
        } else if (!lowBattery && ev.plugged) {
          showNpcEmote('✨', 2000);
        }
        onVisualChange(getVisualState());
        return true;
      }

      if (type === 'unlock_welcome') {
        showNpcEmote('✨', 2800);
        if (!quietCompanionMode) {
          showNpcBubble('回来啦，刚刚一切安好~', 3200);
        }
        onVisualChange(getVisualState());
        return true;
      }

      if (type === 'sedentary_90m') {
        // Zero OS notification! Quietly stretch by the window with a warm coffee icon.
        walkNpcToSpot('home', 'home:window', 'up');
        showNpcEmote('☕', 3200);
        onVisualChange(getVisualState());
        return true;
      }

      if (type === 'offline_traces') {
        spawnOfflineTraces(Number(ev.count) || 1);
        return true;
      }

      return false;
    }

    function hitTestOfflineTrace(sceneId, wx, wy) {
      if (!Number.isFinite(wx) || !Number.isFinite(wy)) return null;
      for (const tr of offlineTraces) {
        if (tr.scene !== sceneId) continue;
        if (Math.hypot(wx - tr.x, wy - tr.y) <= 16) return tr;
      }
      return null;
    }

    function collectOfflineTrace(traceId) {
      const idx = offlineTraces.findIndex((t) => t.id === traceId);
      if (idx < 0) return null;
      const [removed] = offlineTraces.splice(idx, 1);
      persistTraces();
      showNpcEmote('✨', 1800);
      showToast(`✨ ${removed.label}：${removed.story}`, 7000);
      onVisualChange(getVisualState());
      return removed;
    }

    function getVisualState() {
      return {
        dimLevel,
        lowBattery,
        watchingMedia,
        quietCompanionMode,
        rapidSwitchEnabled,
        offlineTraces: offlineTraces.map((t) => ({ ...t })),
      };
    }

    function setRapidSwitchEnabled(enabled) {
      rapidSwitchEnabled = Boolean(enabled);
      try {
        storage?.setItem(RAPID_SWITCH_KEY, rapidSwitchEnabled ? '1' : '0');
      } catch { /* ignore */ }
      onVisualChange(getVisualState());
      return rapidSwitchEnabled;
    }

    // Backup visibility tracker in renderer so minimizing/hiding >= 2h always spawns offline traces cleanly
    const onVisibilityChange = () => {
      if (!doc) return;
      if (doc.hidden) {
        if (!hiddenSince) hiddenSince = now();
      } else if (hiddenSince > 0) {
        const awayMs = now() - hiddenSince;
        hiddenSince = 0;
        if (awayMs >= BACKUP_OFFLINE_AWAY_MS) {
          spawnOfflineTraces(awayMs >= 4 * 3_600_000 ? 2 : 1);
        }
      }
    };
    doc?.addEventListener?.('visibilitychange', onVisibilityChange);

    return {
      handleEvent,
      spawnOfflineTraces,
      hitTestOfflineTrace,
      collectOfflineTrace,
      getVisualState,
      getSpeedScale: () => (quietCompanionMode ? 0.65 : 1.0),
      isQuietMode: () => quietCompanionMode,
      isRapidSwitchEnabled: () => rapidSwitchEnabled,
      setRapidSwitchEnabled,
      dispose() {
        doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      },
    };
  }

  const exported = Object.freeze({
    OFFLINE_TRACE_CATALOG,
    MAX_OFFLINE_TRACES,
    createDesktopReactionsController,
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  else globalScope.WhaleTownDesktopReactions = exported;
})(typeof window !== 'undefined' ? window : globalThis);
