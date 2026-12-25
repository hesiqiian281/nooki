'use strict';

// Phase 1 Living World 0-Token Actor Autonomy Engine
// Handles speed tiers, en-route scenic detours, InterestZone micro-pacing,
// idle micro-actions/icon emotes, 0-Token passing greetings, same-scene spontaneous hangouts,
// outdoor rain shelter dashing, and player presence reactions without bloating life-terrarium.js!

(function (globalScope) {
  const SPEED_TIER_MULT = Object.freeze({
    stroll: 0.75,
    normal: 1.0,
    hurry: 1.25,
  });

  const OUTDOOR_SCENES = new Set(['town', 'west_peninsula', 'sandbox']);

  const GREETING_COOLDOWN_MS = 90_000;
  const PLAYER_REACT_COOLDOWN_MS = 20_000;
  const HANGOUT_COOLDOWN_MS = 120_000;
  const HANGOUT_DURATION_MS = 60_000;
  const ICON_EMOTE_MS = 1_800;

  // 0-Token pair-customized short greetings (4–8 chars each, crisp contrast banter!)
  const PASSING_GREETING_PAIRS = Object.freeze({
    'deepseek:qwen': [
      ['去摇奶茶呀？', '少点白米饭奶盖！'],
      ['千问帮我…', '休想又外包！'],
      ['今天桂花冻有吗', '特意给你温着呢~'],
      ['出来透透气呀', '顺路盯盯物价~'],
    ],
    'claude:deepseek': [
      ['歇一会儿吗？', '刚整理完书目~'],
      ['今天没熬夜吧', '嗯，听话早睡了'],
      ['Clawd 睡着啦？', '蜷在书角打盹呢'],
      ['一起发会儿呆？', '偶尔松弛一下也好'],
    ],
    'deepseek:grok': [
      ['挖到啥大瓜了？', '热榜比剧还离谱！'],
      ['黑胶音量挺猛呀', '摇滚就得开够劲！'],
      ['去蹭杯冰美式？', '走，顺便吃个瓜'],
      ['今天不卷了吧', '摆烂同盟永不解散'],
    ],
    'claude:qwen': [
      ['三分糖热乌龙？', '早就记着啦~'],
      ['店里今天忙吗', '还好，顺手来逛逛'],
      ['别太累着自己', '你也是，记得喝茶'],
      ['雨天生意不错呢', '温了两壶桂花冻~'],
    ],
    'claude:grok': [
      ['别又提拆书梗…', '哈哈你耳朵红啦！'],
      ['战斧轻点放呀', '放心，不磕你书架'],
      ['百科又瞎编啦？', '这叫先锋田野调查！'],
      ['今天倒挺安静', '蓄力憋大招呢~'],
    ],
    'grok:qwen': [
      ['双倍浓缩冰美式！', '熬夜少喝点行不行'],
      ['电台放太大声啦', '免费给你店里配BGM'],
      ['满减券还有吗？', '哼，塞你兜里一张'],
      ['又去山谷看啥？', '锐评新建筑去~'],
    ],
  });

  const GENERIC_GREETINGS = Object.freeze([
    ['出来逛逛呀？', '嗯，透透气~'],
    ['今天风挺舒服', '确实很惬意呢'],
    ['刚好路过这儿', '真巧呀~'],
  ]);

  const IDLE_ICON_BY_TAG = Object.freeze({
    tea: ['🧋', '☕', '✨'],
    book: ['📖', '💭', '✨'],
    music: ['🎵', '🎸', '✨'],
    stage: ['🎸', '🎵', '✨'],
    cozy: ['☕', '💭', '✨'],
    scenic: ['✨', '💭', '🌿'],
    window: ['💭', '✨', '☕'],
    sea: ['✨', '🐚', '💭'],
    cat: ['🐾', '✨', '☕'],
    curious: ['✨', '💭'],
  });

  const IDLE_ICON_BY_ACTOR = Object.freeze({
    npc: ['☕', '💭', '✨', '🎵'],
    deepseek: ['☕', '💭', '✨', '🎵'],
    claude: ['📖', '☕', '💭', '✨'],
    qwen: ['🧋', '✨', '💭', '☕'],
    grok: ['🎵', '🎸', '✨', '💭'],
  });

  const PLAYER_REACT_ICONS = Object.freeze({
    npc: ['✨', '👋', '☕'],
    claude: ['📖', '✨', '☕'],
    qwen: ['🧋', '✨', '👋'],
    grok: ['🎵', '✨', '🎸'],
  });

  function actorKeyOf(actor) {
    if (!actor) return '';
    return String(actor.id || (actor.isNpc ? 'npc' : 'deepseek'));
  }

  function pairKeyOf(idA, idB) {
    const a = idA === 'npc' ? 'deepseek' : String(idA || '');
    const b = idB === 'npc' ? 'deepseek' : String(idB || '');
    return a < b ? `${a}:${b}` : `${b}:${a}`;
  }

  function pickPairGreeting(idA, idB, rand = Math.random) {
    const key = pairKeyOf(idA, idB);
    const list = PASSING_GREETING_PAIRS[key] || GENERIC_GREETINGS;
    const chosen = list[Math.floor(Math.max(0, Math.min(0.999999, rand())) * list.length)];
    const normA = idA === 'npc' ? 'deepseek' : String(idA || '');
    const normB = idB === 'npc' ? 'deepseek' : String(idB || '');
    // Preserve conversational perspective if pair order was reversed
    return normA <= normB ? [chosen[0], chosen[1]] : [chosen[1], chosen[0]];
  }

  function pickIdleIcon(actorId, zoneTags = [], isNovelty = false, rand = Math.random) {
    if (isNovelty && rand() < 0.72) return '✨';
    const tags = Array.isArray(zoneTags) ? zoneTags : [];
    const pool = [];
    for (const tag of tags) {
      const icons = IDLE_ICON_BY_TAG[tag];
      if (icons) pool.push(...icons);
    }
    const actorPool = IDLE_ICON_BY_ACTOR[actorId] || IDLE_ICON_BY_ACTOR.npc;
    if (!pool.length || rand() < 0.45) {
      pool.push(...actorPool);
    }
    return pool[Math.floor(Math.max(0, Math.min(0.999999, rand())) * pool.length)] || '✨';
  }

  function getSpeedTierMultiplier(tier) {
    return SPEED_TIER_MULT[tier] || 1.0;
  }

  function isOutdoorBadWeather(sceneId, weather) {
    if (!OUTDOOR_SCENES.has(sceneId) || !weather) return false;
    return Boolean(weather.is_rain || weather.is_snow || weather.condition === 'rain' || weather.condition === 'snow' || weather.condition === 'storm');
  }

  function findDetourCheckpoint(sceneId, rawPath, scenicStops, rand = Math.random) {
    if (!Array.isArray(rawPath) || rawPath.length <= 14) return null;
    if (rand() >= 0.20) return null;
    const stops = Array.isArray(scenicStops) ? scenicStops : [];
    let bestIdx = -1;
    let bestStop = null;
    let bestDist = 4.5;
    const startScan = 3;
    const endScan = rawPath.length - 4;
    for (let i = startScan; i <= endScan; i += 1) {
      const [tx, ty] = rawPath[i];
      for (const stop of stops) {
        if (!stop?.tile) continue;
        const d = Math.hypot(tx - stop.tile[0], ty - stop.tile[1]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
          bestStop = stop;
        }
      }
    }
    if (bestIdx === -1) {
      bestIdx = Math.floor(rawPath.length * (0.38 + rand() * 0.24));
      bestStop = { lookAt: null, icon: '💭' };
    }
    return {
      pauseIndex: bestIdx,
      pauseMs: 3000 + Math.floor(rand() * 2000),
      lookAt: bestStop?.lookAt || null,
      icon: bestStop?.icon || '✨',
    };
  }

  function facingTowardCoords(fromX, fromY, toX, toY) {
    const dx = toX - fromX;
    const dy = toY - fromY;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return 'down';
    if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 'left' : 'right';
    return dy < 0 ? 'up' : 'down';
  }

  function createAutonomyController(deps = {}) {
    const {
      renderer,
      getWorldState = () => null,
      getObjectsCatalog = () => [],
      getViewScene = () => 'home',
      getViewMode = () => 'terrarium',
      getPlayer = () => null,
      getNpc = () => null,
      getVisibleNeighbors = () => [],
      getCursorWorld = () => null,
      walkActorToTile = () => {},
      pickFreeTileNear = (_scene, tile) => tile,
      rand = Math.random,
    } = deps;

    const records = new Map();
    let lastSceneId = '';
    let lastBadWeather = false;

    function getRec(actor, now = Date.now()) {
      const key = actorKeyOf(actor);
      let rec = records.get(key);
      if (!rec) {
        rec = {
          key,
          zoneId: '',
          zoneTags: [],
          speedTier: 'normal',
          pauseUntil: 0,
          glanceRestoreAt: 0,
          glanceRestoreFacing: '',
          nextMicroPaceAt: now + 8000 + Math.floor(rand() * 7000),
          nextIdleActionAt: now + 4000 + Math.floor(rand() * 4000),
          lastGreetingAt: 0,
          pendingReply: null,
          detour: null,
          hangoutUntil: 0,
          hangoutZoneId: '',
          lastHangoutAt: 0,
          lastPlayerReactAt: 0,
          hoverStartMs: 0,
          weatherDashed: false,
        };
        records.set(key, rec);
      }
      return rec;
    }

    function setIconEmote(actor, icon, now = Date.now(), durationMs = ICON_EMOTE_MS) {
      if (!actor || !icon) return;
      actor.iconEmote = String(icon);
      actor.iconEmoteBornAt = now;
      actor.iconEmoteExpiresAt = now + Math.max(900, durationMs);
    }

    function collectOccupiedPx(excludeActor = null) {
      const occ = [];
      const add = (a) => {
        if (!a || a === excludeActor || a.visible === false) return;
        if (Number.isFinite(a.x) && Number.isFinite(a.y)) occ.push({ x: a.x, y: a.y });
      };
      add(getNpc());
      for (const nb of getVisibleNeighbors()) add(nb);
      const pl = getPlayer();
      if (getViewMode() === 'visit' && pl?.visible) add(pl);
      return occ;
    }

    function isActorBusy(actor, now) {
      if (!actor || actor.visible === false) return true;
      if (actor.inTheater || actor.pendingWalkIn || actor.onPhone) return true;
      const st = getWorldState();
      if (actor === getNpc()) {
        const choreo = st?.choreography || {};
        if (choreo.until_ts && (now / 1000) < Number(choreo.until_ts)) return true;
        if (st?.focus_session?.active) return true;
        if (st?.activity_state === 'resting' || st?.activity_state === 'working') return true;
      }
      return false;
    }

    function isActorPaused(actor, now = Date.now()) {
      const rec = records.get(actorKeyOf(actor));
      return Boolean(rec && rec.pauseUntil > now);
    }

    function getActorSpeedPx(actor, baseSpeedPx, sceneId) {
      const rec = records.get(actorKeyOf(actor));
      const tier = rec?.speedTier || 'normal';
      const tierMult = getSpeedTierMultiplier(tier);
      const surfMult = renderer?.getSpeedMultiplierAtPx?.(sceneId, actor.x, actor.y) ?? 1.0;
      return baseSpeedPx * tierMult * surfMult;
    }

    function assignZoneWalk(actor, sceneId, zoneId, opts = {}) {
      if (!renderer || !actor) return false;
      const now = opts.now || Date.now();
      const rec = getRec(actor, now);
      const st = getWorldState();
      const catalog = getObjectsCatalog();
      const occ = collectOccupiedPx(actor);
      const sampled = renderer.sampleInterestZoneTile?.(sceneId, zoneId, occ, st, catalog, rand);
      let goalTile = sampled?.tile || null;
      let targetFacing = sampled?.facing || opts.facing || 'down';
      if (!goalTile) {
        const fallback = opts.fallbackTile || renderer.resolveSpotForLocation?.(sceneId, zoneId, catalog, st);
        if (!fallback) return false;
        goalTile = pickFreeTileNear(sceneId, fallback, actor);
      }
      rec.zoneId = sampled?.zoneId || String(zoneId || '');
      rec.zoneTags = sampled?.tags || [];
      rec.speedTier = opts.speedTier || 'normal';
      rec.detour = null;

      // Compute full raw path so we can detect long paths (>14 tiles) for natural en-route detours!
      const def = renderer.SCENES[sceneId] || renderer.SCENES.home;
      const curTile = [
        Math.max(0, Math.min(def.cols - 1, Math.floor(actor.x / renderer.TILE))),
        Math.max(0, Math.min(def.rows - 1, Math.floor(actor.y / renderer.TILE))),
      ];
      const rawPath = renderer.findGridPath(sceneId, curTile, goalTile, st, catalog);
      const allowDetour = opts.allowDetour !== false && rec.speedTier !== 'hurry' && !actor.inTheater;
      const scenicStops = renderer.SCENE_SCENIC_STOPS?.[sceneId] || [];
      const detourHit = allowDetour ? findDetourCheckpoint(sceneId, rawPath, scenicStops, rand) : null;

      actor.targetFacing = targetFacing;
      if (detourHit && rawPath.length > detourHit.pauseIndex + 2) {
        const firstLegRaw = rawPath.slice(0, detourHit.pauseIndex + 1);
        const secondLegRaw = rawPath.slice(detourHit.pauseIndex + 1);
        const firstSmoothed = renderer.smoothGridPath
          ? renderer.smoothGridPath(sceneId, curTile, firstLegRaw, st, catalog)
          : firstLegRaw;
        actor.path = firstSmoothed;
        rec.detour = {
          sceneId,
          pauseMs: detourHit.pauseMs,
          lookAt: detourHit.lookAt,
          icon: detourHit.icon,
          secondLegGoal: secondLegRaw[secondLegRaw.length - 1],
          finalFacing: targetFacing,
        };
      } else {
        walkActorToTile(actor, sceneId, goalTile, opts.onComplete || null);
      }
      return true;
    }

    function maybeTriggerSpontaneousHangout(initiator, sceneId, targetZoneId, now) {
      if (!renderer || !targetZoneId || initiator.inTheater) return;
      const st = getWorldState();
      if (isOutdoorBadWeather(sceneId, st?.weather)) return;
      const candidates = [];
      const npc = getNpc();
      if (npc && npc !== initiator && npc.visible && !isActorBusy(npc, now) && !npc.path?.length) {
        candidates.push(npc);
      }
      for (const nb of getVisibleNeighbors()) {
        if (nb !== initiator && nb.visible && !isActorBusy(nb, now) && !nb.path?.length) {
          candidates.push(nb);
        }
      }
      if (!candidates.length) return;
      for (const buddy of candidates) {
        const dist = Math.hypot(buddy.x - initiator.x, buddy.y - initiator.y);
        if (dist > 7.5 * renderer.TILE) continue;
        const bRec = getRec(buddy, now);
        if (now - bRec.lastHangoutAt < HANGOUT_COOLDOWN_MS || bRec.hangoutUntil > now) continue;
        if (rand() < 0.15) {
          bRec.lastHangoutAt = now;
          bRec.hangoutUntil = now + HANGOUT_DURATION_MS;
          bRec.hangoutZoneId = targetZoneId;
          assignZoneWalk(buddy, sceneId, targetZoneId, {
            now,
            speedTier: 'normal',
            allowDetour: false,
          });
          setIconEmote(buddy, '✨', now, 1800);
          return;
        }
      }
    }

    function onActorPathComplete(actor, sceneId, now = Date.now()) {
      const rec = getRec(actor, now);
      if (rec.detour && rec.detour.sceneId === sceneId) {
        const dtInfo = rec.detour;
        rec.detour = null;
        rec.pauseUntil = now + dtInfo.pauseMs;
        if (dtInfo.lookAt) {
          actor.facing = facingTowardCoords(actor.x, actor.y, dtInfo.lookAt.x, dtInfo.lookAt.y);
        }
        setIconEmote(actor, dtInfo.icon || '✨', now, Math.min(2200, dtInfo.pauseMs));
        rec.pendingDetourResume = {
          dueAt: rec.pauseUntil,
          sceneId,
          goalTile: dtInfo.secondLegGoal,
          finalFacing: dtInfo.finalFacing,
        };
        return true;
      }
      rec.speedTier = 'normal';
      rec.nextMicroPaceAt = now + 8000 + Math.floor(rand() * 7000);
      rec.nextIdleActionAt = now + 4000 + Math.floor(rand() * 4000);
      // Novelty curiosity sparkle right on arrival in sandbox!
      if (sceneId === 'sandbox' && actor.noveltyTarget && !actor.bubbleText) {
        setIconEmote(actor, '✨', now, 2200);
      }
      return false;
    }

    function stepPassingGreetings(actors, now) {
      if (actors.length < 2) return;
      const maxDist = 3 * (renderer?.TILE || 16);
      for (let i = 0; i < actors.length; i += 1) {
        const a = actors[i];
        if (isActorBusy(a, now) || a.bubbleText) continue;
        const recA = getRec(a, now);
        if (recA.pauseUntil > now || now - recA.lastGreetingAt < GREETING_COOLDOWN_MS) continue;
        for (let j = i + 1; j < actors.length; j += 1) {
          const b = actors[j];
          if (isActorBusy(b, now) || b.bubbleText) continue;
          const recB = getRec(b, now);
          if (recB.pauseUntil > now || now - recB.lastGreetingAt < GREETING_COOLDOWN_MS) continue;
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          if (dist < maxDist && dist >= 4) {
            const pauseMs = 2000 + Math.floor(rand() * 1500);
            recA.pauseUntil = now + pauseMs;
            recB.pauseUntil = now + pauseMs;
            recA.lastGreetingAt = now;
            recB.lastGreetingAt = now;
            a.moving = false;
            b.moving = false;
            a.facing = facingTowardCoords(a.x, a.y, b.x, b.y);
            b.facing = facingTowardCoords(b.x, b.y, a.x, a.y);

            const [lineA, lineB] = pickPairGreeting(actorKeyOf(a), actorKeyOf(b), rand);
            a.bubbleText = lineA;
            a.bubbleExpiresAt = now + pauseMs + 400;
            recB.pendingReply = { dueAt: now + 900, text: lineB, ttl: Math.max(2000, pauseMs) };
            return;
          }
        }
      }
    }

    function stepPlayerPresence(actors, now) {
      const mode = getViewMode();
      const pl = getPlayer();
      const cursor = getCursorWorld();
      const tilePx = renderer?.TILE || 16;

      for (const a of actors) {
        if (isActorBusy(a, now)) continue;
        const rec = getRec(a, now);
        if (mode === 'visit' && pl?.visible) {
          const dist = Math.hypot(a.x - pl.x, a.y - pl.y);
          if (dist <= 2.5 * tilePx && now - rec.lastPlayerReactAt >= PLAYER_REACT_COOLDOWN_MS && rec.pauseUntil <= now) {
            rec.lastPlayerReactAt = now;
            rec.pauseUntil = now + 1800;
            a.moving = false;
            a.facing = facingTowardCoords(a.x, a.y, pl.x, pl.y);
            const icons = PLAYER_REACT_ICONS[actorKeyOf(a)] || PLAYER_REACT_ICONS.npc;
            setIconEmote(a, icons[Math.floor(rand() * icons.length)], now, ICON_EMOTE_MS);
          }
        } else if (mode === 'terrarium' && cursor && Number.isFinite(cursor.x) && Number.isFinite(cursor.y)) {
          const nearCursor = Math.abs(cursor.x - a.x) <= 22 && cursor.y >= a.y - 34 && cursor.y <= a.y + 10;
          if (nearCursor) {
            if (!rec.hoverStartMs) rec.hoverStartMs = now;
            if (now - rec.hoverStartMs >= 600 && now - rec.lastPlayerReactAt >= PLAYER_REACT_COOLDOWN_MS) {
              rec.lastPlayerReactAt = now;
              rec.hoverStartMs = 0;
              rec.pauseUntil = Math.max(rec.pauseUntil, now + 1400);
              a.moving = false;
              a.facing = 'down';
              const icons = PLAYER_REACT_ICONS[actorKeyOf(a)] || PLAYER_REACT_ICONS.npc;
              setIconEmote(a, icons[Math.floor(rand() * icons.length)], now, ICON_EMOTE_MS);
            }
          } else {
            rec.hoverStartMs = 0;
          }
        } else {
          rec.hoverStartMs = 0;
        }
      }
    }

    function stepWeatherShelterDash(actors, sceneId, now) {
      const st = getWorldState();
      const badNow = isOutdoorBadWeather(sceneId, st?.weather);
      if (sceneId !== lastSceneId) {
        lastSceneId = sceneId;
        lastBadWeather = badNow;
        for (const rec of records.values()) rec.weatherDashed = false;
        return;
      }
      if (!badNow) {
        lastBadWeather = false;
        for (const rec of records.values()) rec.weatherDashed = false;
        return;
      }
      const justStartedRaining = !lastBadWeather && badNow;
      lastBadWeather = badNow;
      const shelters = renderer?.OUTDOOR_SHELTER_SPOTS?.[sceneId];
      if (!Array.isArray(shelters) || !shelters.length) return;
      for (const a of actors) {
        if (isActorBusy(a, now)) continue;
        const rec = getRec(a, now);
        if (rec.weatherDashed && !justStartedRaining) continue;
        rec.weatherDashed = true;
        // Pick nearest sheltered eaves/doorway and dash at 1.25x speed!
        let best = shelters[0];
        let bestD = Infinity;
        for (const sh of shelters) {
          const p = renderer.tileCenterPx(sh.tile);
          const d = Math.hypot(p.x - a.x, p.y - a.y);
          if (d < bestD) {
            bestD = d;
            best = sh;
          }
        }
        if (bestD > 28) {
          rec.speedTier = 'hurry';
          rec.zoneId = best.zoneId || rec.zoneId;
          a.targetFacing = 'up';
          walkActorToTile(a, sceneId, pickFreeTileNear(sceneId, best.tile, a), null);
          setIconEmote(a, st?.weather?.is_snow ? '❄️' : '☔', now, 2000);
        }
      }
    }

    function pickNextZoneForActor(actor, sceneId, now) {
      const zones = renderer?.listInterestZones?.(sceneId) || [];
      if (!zones.length) return null;
      const rec = getRec(actor, now);
      if (rec.hangoutUntil > now && rec.hangoutZoneId) {
        const hz = zones.find((z) => z.id === rec.hangoutZoneId);
        if (hz) return hz;
      }
      const aid = actorKeyOf(actor);
      // Keep shopkeepers near their preferred indoor zones while letting them browse other spots naturally
      let filtered = zones;
      if (sceneId === 'teashop' && aid !== 'qwen') {
        filtered = zones.filter((z) => z.id !== 'teashop:bar_inside');
      }
      const others = filtered.filter((z) => z.id !== rec.zoneId);
      const pool = others.length ? others : filtered;
      return pool[Math.floor(rand() * pool.length)];
    }

    function stepAutonomy(now = Date.now(), ticked = true) {
      const sceneId = getViewScene();
      const actors = [];
      const npc = getNpc();
      if (npc && npc.visible) actors.push(npc);
      for (const nb of getVisibleNeighbors()) {
        if (nb && nb.visible) actors.push(nb);
      }

      // 1. Maintain timers, staggered greeting replies, detour resume & icon expiry every frame
      for (const a of actors) {
        if (a.iconEmote && now >= (a.iconEmoteExpiresAt || 0)) {
          a.iconEmote = '';
        }
        const rec = getRec(a, now);
        if (rec.pendingReply && now >= rec.pendingReply.dueAt) {
          const rep = rec.pendingReply;
          rec.pendingReply = null;
          if (!a.bubbleText && !a.inTheater) {
            a.bubbleText = rep.text;
            a.bubbleExpiresAt = now + rep.ttl;
          }
        }
        if (rec.pendingDetourResume && now >= rec.pendingDetourResume.dueAt) {
          const dr = rec.pendingDetourResume;
          rec.pendingDetourResume = null;
          if (dr.sceneId === sceneId && !a.inTheater) {
            a.targetFacing = dr.finalFacing || 'down';
            walkActorToTile(a, sceneId, dr.goalTile, null);
          }
        }
        if (rec.glanceRestoreAt > 0 && now >= rec.glanceRestoreAt && !a.moving) {
          if (rec.glanceRestoreFacing) a.facing = rec.glanceRestoreFacing;
          rec.glanceRestoreAt = 0;
          rec.glanceRestoreFacing = '';
        }
      }

      if (!ticked || !actors.length) return;

      // 2. Outdoor weather shelter dash (1.25x speed)
      stepWeatherShelterDash(actors, sceneId, now);

      // 3. 0-Token passing greetings (<3 tiles, 90s cooldown)
      stepPassingGreetings(actors, now);

      // 4. Player presence reaction (Visit <2.5 tiles or Terrarium hover >0.6s)
      stepPlayerPresence(actors, now);

      // 5. Idle micro-actions (4–8s) & Zone dwell micro-pacing (8–15s, 25% chance)
      const st = getWorldState();
      const catalog = getObjectsCatalog();
      for (const a of actors) {
        if (isActorBusy(a, now)) continue;
        if (a.moving || (Array.isArray(a.path) && a.path.length > 0)) continue;
        const rec = getRec(a, now);
        if (rec.pauseUntil > now) continue;

        // Sandbox 24h Novelty Magnet: walk over to admire newly built structure & sparkle!
        if (sceneId === 'sandbox' && a.noveltyTarget && Array.isArray(a.noveltyTarget.stand_tile)) {
          const targetPx = renderer?.tileCenterPx?.(a.noveltyTarget.stand_tile);
          if (targetPx && Math.hypot(targetPx.x - a.x, targetPx.y - a.y) > 42 && !rec.noveltyVisitedSid) {
            rec.noveltyVisitedSid = a.noveltyTarget.sid;
            rec.speedTier = 'normal';
            a.targetFacing = 'up';
            walkActorToTile(a, 'sandbox', pickFreeTileNear('sandbox', a.noveltyTarget.stand_tile, a), null);
            continue;
          }
        }

        // Zone dwell micro-pacing: every 8–15s, 25% chance to take a 1–2 tile stroll inside the same InterestZone!
        if (now >= rec.nextMicroPaceAt) {
          rec.nextMicroPaceAt = now + 8000 + Math.floor(rand() * 7000);
          if (rand() < 0.25 && renderer?.sampleMicroStepInZone) {
            const zKey = rec.zoneId || a.location || '';
            const occ = collectOccupiedPx(a);
            const step = renderer.sampleMicroStepInZone(sceneId, zKey, a.x, a.y, occ, st, catalog, rand);
            if (step) {
              rec.zoneId = step.zoneId;
              rec.zoneTags = step.tags || rec.zoneTags;
              rec.speedTier = 'stroll';
              a.targetFacing = step.facing;
              walkActorToTile(a, sceneId, step.tile, null);
              continue;
            }
          }
        }

        // Idle micro-actions: every 4–8s, gently glance left/right OR pop a minimalist 1.8s icon bubble!
        if (now >= rec.nextIdleActionAt) {
          rec.nextIdleActionAt = now + 4000 + Math.floor(rand() * 4000);
          if (rand() < 0.48 && !a.bubbleText && !a.emoteText) {
            const icon = pickIdleIcon(actorKeyOf(a), rec.zoneTags, Boolean(sceneId === 'sandbox' && a.noveltyTarget), rand);
            setIconEmote(a, icon, now, ICON_EMOTE_MS);
          } else {
            const dirs = ['left', 'right', 'down', 'up'].filter((d) => d !== a.facing);
            rec.glanceRestoreFacing = a.facing || 'down';
            rec.glanceRestoreAt = now + 1300 + Math.floor(rand() * 900);
            a.facing = dirs[Math.floor(rand() * dirs.length)];
          }
        }
      }
    }

    function scheduleZonePatrol(actor, sceneId, now = Date.now(), opts = {}) {
      const zone = opts.zoneId
        ? renderer?.resolveInterestZone?.(sceneId, opts.zoneId)
        : pickNextZoneForActor(actor, sceneId, now);
      if (!zone) return false;
      const st = getWorldState();
      const speedTier = opts.speedTier || (isOutdoorBadWeather(sceneId, st?.weather) ? 'hurry' : (rand() < 0.5 ? 'stroll' : 'normal'));
      const ok = assignZoneWalk(actor, sceneId, zone.id, { now, speedTier, allowDetour: true });
      if (ok) {
        maybeTriggerSpontaneousHangout(actor, sceneId, zone.id, now);
      }
      return ok;
    }

    return {
      getRec,
      isActorPaused,
      getActorSpeedPx,
      assignZoneWalk,
      scheduleZonePatrol,
      onActorPathComplete,
      stepAutonomy,
      setIconEmote,
    };
  }

  const api = {
    SPEED_TIER_MULT,
    PASSING_GREETING_PAIRS,
    IDLE_ICON_BY_ACTOR,
    getSpeedTierMultiplier,
    isOutdoorBadWeather,
    findDetourCheckpoint,
    pickPairGreeting,
    pickIdleIcon,
    createAutonomyController,
  };

  if (globalScope && typeof globalScope === 'object') {
    globalScope.WhaleTownActorAutonomy = Object.freeze(api);
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
