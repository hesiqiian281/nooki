'use strict';

// Phase 2 Spontaneous 2-Person Duo Theater & Mid-Stream Interject Controller
// Detects 0-Token proximity encounters (<4 tiles, 45–90m randomized cooldown),
// plays a 1.5s warm-up emote before on-demand single-call director generation (zero wasted tokens!),
// drives non-intrusive scene-tab pulse badges, and handles true mid-stream interject continuation!

(function (globalScope) {
  const MIN_COOLDOWN_MS = 45 * 60 * 1000;
  const MAX_COOLDOWN_MS = 90 * 60 * 1000;
  const COOLDOWN_STORAGE_KEY = 'nooki_spontaneous_theater_next_ts';
  const PROXIMITY_TILES = 4.0;
  const TRIO_RADIUS_TILES = 5.5;
  const WARMUP_MS = 1500;

  const SCENE_DEFAULT_LOC = Object.freeze({
    home: 'home:sofa',
    teashop: 'teashop:booths',
    library: 'library:reading_desk',
    vinyl_room: 'vinyl:lounge',
    west_peninsula: 'west:picnic',
    sandbox: 'sandbox:free',
    town: 'town:board',
  });

  const SCENE_NAMES_ZH = Object.freeze({
    home: '温馨公寓',
    teashop: '奶茶店',
    library: '图书馆',
    vinyl_room: '黑胶屋',
    west_peninsula: '灯塔半岛',
    sandbox: '山谷领地',
    town: '溪畔慢街',
  });

  function resolveEncounterLocation(sceneId, cx, cy) {
    if (sceneId === 'home') {
      return cy < 230 ? 'home:window' : 'home:sofa';
    }
    if (sceneId === 'teashop') {
      return cx < 165 ? 'teashop:counter' : 'teashop:booths';
    }
    if (sceneId === 'library') {
      return cx > 210 ? 'library:cat_nook' : 'library:reading_desk';
    }
    if (sceneId === 'vinyl_room') {
      return cx < 180 ? 'vinyl:stage' : 'vinyl:lounge';
    }
    if (sceneId === 'west_peninsula') {
      return cy < 130 ? 'west:stargaze_deck' : 'west:picnic';
    }
    if (sceneId === 'town') {
      if (cy < 225) {
        if (cx < 420) return 'town:bookstore';
        if (cx < 555) return 'town:cafe';
        return 'town:vinyl_kiosk';
      }
      if (cx < 260 && cy > 340) return 'town:park';
      return 'town:board';
    }
    return SCENE_DEFAULT_LOC[sceneId] || 'town:board';
  }

  function actorTheaterId(actor) {
    if (!actor) return '';
    const raw = String(actor.id || '');
    if (!raw || raw === 'npc' || raw === 'companion') return 'deepseek';
    if (['deepseek', 'claude', 'qwen', 'grok'].includes(raw)) return raw;
    return '';
  }

  function detectProximityCluster(actors, tilePx = 16, rand = Math.random) {
    if (!Array.isArray(actors) || actors.length < 2) return null;
    const maxDist = PROXIMITY_TILES * tilePx;
    const trioDist = TRIO_RADIUS_TILES * tilePx;
    for (let i = 0; i < actors.length; i += 1) {
      const a = actors[i];
      const idA = actorTheaterId(a);
      if (!idA) continue;
      for (let j = i + 1; j < actors.length; j += 1) {
        const b = actors[j];
        const idB = actorTheaterId(b);
        if (!idB || idB === idA) continue;
        const d = Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0));
        if (d <= maxDist) {
          const cx = ((a.x || 0) + (b.x || 0)) / 2;
          const cy = ((a.y || 0) + (b.y || 0)) / 2;
          const cluster = [a, b];
          const ids = [idA, idB];
          // 75% duo_chat (2 actors), 25% trio standard (if a 3rd actor is nearby)
          const wantTrio = rand() >= 0.75;
          if (wantTrio) {
            for (let k = 0; k < actors.length; k += 1) {
              if (k === i || k === j) continue;
              const c = actors[k];
              const idC = actorTheaterId(c);
              if (!idC || ids.includes(idC)) continue;
              if (Math.hypot((c.x || 0) - cx, (c.y || 0) - cy) <= trioDist) {
                cluster.push(c);
                ids.push(idC);
                break;
              }
            }
          }
          return {
            actors: cluster,
            participants: ids,
            mode: ids.length === 2 ? 'duo_chat' : 'standard',
            cx,
            cy,
          };
        }
      }
    }
    return null;
  }

  function nextCooldownMs(rand = Math.random) {
    const r = Math.max(0, Math.min(0.999999, rand()));
    return Math.round(MIN_COOLDOWN_MS + r * (MAX_COOLDOWN_MS - MIN_COOLDOWN_MS));
  }

  function facingToward(fromX, fromY, toX, toY) {
    const dx = toX - fromX;
    const dy = toY - fromY;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return 'down';
    if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 'left' : 'right';
    return dy < 0 ? 'up' : 'down';
  }

  function createTheaterController(deps = {}) {
    const {
      renderer,
      autonomyCtrl = null,
      getWorldState = () => null,
      getViewScene = () => 'home',
      getViewMode = () => 'terrarium',
      isTownMode = () => false,
      isTheaterBusy = () => false,
      getPlayer = () => null,
      getNpc = () => null,
      getVisibleNeighbors = () => [],
      actorDisplayName = (id) => id,
      triggerSpontaneousTheater = async () => {},
      submitInterjectReply = async () => {},
      getStorage = () => (typeof localStorage !== 'undefined' ? localStorage : null),
      rand = Math.random,
    } = deps;

    let nextEligibleTs = 0;
    let pendingWarmup = null;
    let interjectBusy = false;

    function loadCooldown(now) {
      if (nextEligibleTs > 0) return nextEligibleTs;
      try {
        const st = getStorage();
        const saved = Number(st?.getItem?.(COOLDOWN_STORAGE_KEY) || 0);
        if (Number.isFinite(saved) && saved > now - MAX_COOLDOWN_MS) {
          nextEligibleTs = saved;
          return nextEligibleTs;
        }
      } catch { /* ignore storage errors */ }
      // Give user a peaceful 2-minute window on very first launch before checking spontaneous encounters
      nextEligibleTs = now + 120_000;
      return nextEligibleTs;
    }

    function commitCooldown(now) {
      nextEligibleTs = now + nextCooldownMs(rand);
      try {
        getStorage()?.setItem?.(COOLDOWN_STORAGE_KEY, String(nextEligibleTs));
      } catch { /* ignore */ }
    }

    function setNextEligibleForTest(ts) {
      nextEligibleTs = Number(ts) || 0;
    }

    function canRunSpontaneous(now) {
      const st = getWorldState();
      if (!st || !isTownMode() || isTheaterBusy() || interjectBusy || pendingWarmup) return false;
      if (st.focus_session?.active) return false;
      if (st.activity_state === 'resting' || st.activity_state === 'working') return false;
      const th = st.active_theater;
      if (th && th.active && (now / 1000) < Number(th.expires_ts || 0)) return false;
      if (now < loadCooldown(now)) return false;
      return true;
    }

    function step(now = Date.now(), ticked = true) {
      if (pendingWarmup && now >= pendingWarmup.fireAt) {
        const job = pendingWarmup;
        pendingWarmup = null;
        if (job.sceneId === getViewScene() && !isTheaterBusy()) {
          void triggerSpontaneousTheater({
            mode: job.mode,
            participants: job.participants,
            location: job.location,
            triggerKind: 'auto',
            silent: true,
          });
        }
      }
      if (!ticked || !canRunSpontaneous(now)) return false;

      const sceneId = getViewScene();
      const actors = [];
      const npc = getNpc();
      if (npc && npc.visible && !npc.onPhone && !npc.inTheater) actors.push(npc);
      for (const nb of getVisibleNeighbors()) {
        if (nb && nb.visible && !nb.inTheater && !nb.pendingWalkIn) actors.push(nb);
      }
      const cluster = detectProximityCluster(actors, renderer?.TILE || 16, rand);
      if (!cluster) return false;

      commitCooldown(now);
      // 1.5s warm-up: turn actors to face each other & pop tiny 💬 icon emote while director runs on demand!
      for (const act of cluster.actors) {
        act.moving = false;
        act.facing = facingToward(act.x || 0, act.y || 0, cluster.cx, cluster.cy);
        if (autonomyCtrl?.setIconEmote) {
          autonomyCtrl.setIconEmote(act, '💬', now, WARMUP_MS + 500);
        }
        const rec = autonomyCtrl?.getRec?.(act, now);
        if (rec) rec.pauseUntil = Math.max(rec.pauseUntil || 0, now + WARMUP_MS + 600);
      }
      pendingWarmup = {
        fireAt: now + WARMUP_MS,
        sceneId,
        mode: cluster.mode,
        participants: cluster.participants,
        location: resolveEncounterLocation(sceneId, cluster.cx, cluster.cy),
      };
      return true;
    }

    function syncSceneBadges(doc = typeof document !== 'undefined' ? document : null) {
      if (!doc) return;
      const st = getWorldState();
      const viewScene = getViewScene();
      const th = st?.active_theater;
      const nowSec = Date.now() / 1000;
      const live = Boolean(
        th && th.active && Array.isArray(th.beats) && th.beats.length > 0
        && nowSec < Number(th.expires_ts || (nowSec + 60)),
      );
      const thScene = live ? String(th.scene || 'town') : '';
      const names = live
        ? (Array.isArray(th.participants) ? th.participants : []).map((id) => actorDisplayName(id)).filter(Boolean)
        : [];
      const whoText = names.length >= 2 ? `${names.slice(0, 2).join(' 和 ')}` : '大家';
      const placeText = SCENE_NAMES_ZH[thScene] || '小镇';

      for (const sId of Object.keys(SCENE_NAMES_ZH)) {
        const btn = doc.getElementById(`life-town-scene-${sId}`);
        if (!btn) continue;
        if (!btn.dataset.baseTitle) {
          btn.dataset.baseTitle = btn.getAttribute('title') || '';
        }
        const showPulse = live && thScene === sId && thScene !== viewScene;
        btn.classList.toggle('is-theater-live', showPulse);
        if (showPulse) {
          btn.setAttribute('title', `💬 ${whoText}正在${placeText}闲聊（点击切换围观）`);
        } else if (btn.dataset.baseTitle) {
          btn.setAttribute('title', btn.dataset.baseTitle);
        } else {
          btn.removeAttribute('title');
        }
      }
    }

    function turnParticipantsTowardUser(participants) {
      const mode = getViewMode();
      const pl = getPlayer();
      const targetX = mode === 'visit' && pl?.visible ? pl.x : null;
      const targetY = mode === 'visit' && pl?.visible ? pl.y : null;
      const pSet = new Set(Array.isArray(participants) ? participants : []);
      const npc = getNpc();
      if (npc && npc.visible && (!pSet.size || pSet.has('deepseek'))) {
        npc.moving = false;
        npc.path = [];
        npc.facing = targetX !== null ? facingToward(npc.x, npc.y, targetX, targetY) : 'down';
      }
      for (const nb of getVisibleNeighbors()) {
        if (!nb || !nb.visible) continue;
        if (pSet.size && !pSet.has(nb.id)) continue;
        nb.moving = false;
        nb.path = [];
        nb.facing = targetX !== null ? facingToward(nb.x, nb.y, targetX, targetY) : 'down';
      }
    }

    async function runInlineInterject(userLine, context = {}) {
      const clean = String(userLine || '').trim().slice(0, 100);
      if (!clean || interjectBusy) return { ok: false, error: '请输入想插话的内容' };
      interjectBusy = true;
      try {
        turnParticipantsTowardUser(context.participants || []);
        return await submitInterjectReply(clean, context);
      } finally {
        interjectBusy = false;
      }
    }

    return {
      step,
      syncSceneBadges,
      turnParticipantsTowardUser,
      runInlineInterject,
      setNextEligibleForTest,
    };
  }

  const api = {
    MIN_COOLDOWN_MS,
    MAX_COOLDOWN_MS,
    PROXIMITY_TILES,
    resolveEncounterLocation,
    detectProximityCluster,
    nextCooldownMs,
    createTheaterController,
  };

  if (globalScope && typeof globalScope === 'object') {
    globalScope.WhaleTownTheaterController = Object.freeze(api);
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
