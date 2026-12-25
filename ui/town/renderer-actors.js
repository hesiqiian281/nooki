'use strict';

(function (globalScope) {
  const Scenes = (globalScope && globalScope.WhaleTownRendererScenes)
    || (typeof require === 'function' ? require('./renderer-scenes') : null);
  const Fx = (globalScope && globalScope.WhaleTownRendererFx)
    || (typeof require === 'function' ? require('./renderer-fx') : null);
  if (!Scenes || !Fx) throw new Error('renderer-scenes.js and renderer-fx.js must be loaded before renderer-actors.js');

  const {
    TILE,
    DIR_OFFSET,
    px,
  } = Scenes;

  const {
    OUTDOOR_WEATHER_SCENES,
    resolveWeatherIntensity,
    isPointInActivePuddle,
    drawWarmLightHalo,
    drawPixelEllipseRing,
  } = Fx;

  function drawShelfGiftIcon(ctx, iconId, pxX, pxY, interiorsImg) {
    if (iconId === 'cake' && interiorsImg?.complete) {
      ctx.drawImage(interiorsImg, 11 * 16, 14 * 16, 16, 16, pxX - 2, pxY - 2, 14, 14);
      return;
    }
    if (iconId === 'globe' && interiorsImg?.complete) {
      ctx.drawImage(interiorsImg, 12 * 16, 66 * 16, 16, 24, pxX - 1, pxY - 4, 12, 16);
      return;
    }
    if (iconId === 'plant' && interiorsImg?.complete) {
      ctx.drawImage(interiorsImg, 12 * 16, 45 * 16, 16, 16, pxX - 2, pxY - 2, 14, 14);
      return;
    }
    const palette = {
      soda: ['#38bdf8', '#e0f2fe'],
      coffee: ['#92400e', '#fde68a'],
      candle: ['#f59e0b', '#fef3c7'],
      whale: ['#5bb5cf', '#f8fafc'],
      vinyl: ['#1e293b', '#ec4899'],
    };
    const [main, hi] = palette[iconId] || ['#5bb5cf', '#fef3c7'];
    px(ctx, pxX, pxY, 10, 10, '#2c221d');
    px(ctx, pxX + 1, pxY + 1, 8, 8, main);
    px(ctx, pxX + 2, pxY + 2, 3, 3, hi);
  }

  function drawPixelModProp(ctx, wx, wy, tag, colorHex) {
    const col = colorHex || '#e59247';
    px(ctx, wx - 6, wy - 4, 12, 4, 'rgba(0,0,0,0.22)');
    if (tag === 'pet_cat' || tag === 'pet_dog') {
      px(ctx, wx - 6, wy - 12, 12, 9, col);
      px(ctx, wx - 5, wy - 15, 3, 3, col);
      px(ctx, wx + 2, wy - 15, 3, 3, col);
      px(ctx, wx - 3, wy - 9, 2, 2, '#1e1b18');
      px(ctx, wx + 1, wy - 9, 2, 2, '#1e1b18');
      return;
    }
    px(ctx, wx - 6, wy - 12, 12, 10, '#3b2b22');
    px(ctx, wx - 5, wy - 11, 10, 8, col);
    px(ctx, wx - 3, wy - 9, 6, 3, '#fffbeb');
  }

  function drawSpeechBubble(ctx, anchorX, anchorY, text, worldW, bounds = null) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    ctx.save();
    ctx.font = 'bold 8.5px "Segoe UI", "Microsoft YaHei", sans-serif';
    const maxLineW = 162;
    const maxLines = 3;
    const lines = [];
    let cur = '';
    for (let i = 0; i < clean.length; i += 1) {
      const ch = clean[i];
      const next = cur + ch;
      if (cur && ctx.measureText(next).width > maxLineW) {
        lines.push(cur);
        cur = ch;
        if (lines.length >= maxLines) break;
      } else {
        cur = next;
      }
    }
    if (cur && lines.length < maxLines) {
      lines.push(cur);
    } else if (lines.length === maxLines) {
      const consumed = lines.reduce((sum, l) => sum + l.length, 0);
      if (consumed < clean.length) {
        const last = lines[maxLines - 1];
        lines[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : `${last}…`;
      }
    }
    if (!lines.length) {
      ctx.restore();
      return;
    }

    let widest = 0;
    for (const line of lines) {
      const w = Math.ceil(ctx.measureText(line).width);
      if (w > widest) widest = w;
    }
    const padX = 6;
    const padY = 4;
    const lineH = 10.5;
    const minX = bounds && Number.isFinite(bounds.minX) ? bounds.minX : 0;
    const maxX = bounds && Number.isFinite(bounds.maxX) ? bounds.maxX : worldW;
    const minY = bounds && Number.isFinite(bounds.minY) ? bounds.minY : 0;
    const actorScale = bounds && Number(bounds.actorScale) > 0 ? Number(bounds.actorScale) : 1.0;
    const maxAllowedW = Math.max(46, Math.floor(maxX - minX - 8));
    const boxW = Math.min(180, maxAllowedW, Math.max(46, widest + padX * 2));
    const boxH = Math.ceil(lines.length * lineH + padY * 2);
    const bx = Math.max(minX + 4, Math.min(maxX - boxW - 4, Math.round(anchorX - boxW / 2)));
    const by = Math.max(minY + 4, Math.round(anchorY - Math.round(30 * actorScale) - boxH));

    px(ctx, bx - 1, by, boxW + 2, boxH, '#2c221d');
    px(ctx, bx, by - 1, boxW, boxH + 2, '#2c221d');
    px(ctx, bx, by, boxW, boxH, '#fffdf7');
    px(ctx, bx, by + boxH - 2, boxW, 2, '#eadbc2');
    const tailX = Math.max(bx + 6, Math.min(bx + boxW - 10, Math.round(anchorX - 2)));
    px(ctx, tailX, by + boxH, 4, 3, '#fffdf7');
    px(ctx, tailX - 1, by + boxH, 1, 3, '#2c221d');
    px(ctx, tailX + 4, by + boxH, 1, 3, '#2c221d');

    ctx.fillStyle = '#2b211a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < lines.length; i += 1) {
      const ly = by + padY + lineH * (i + 0.5);
      ctx.fillText(lines[i], bx + boxW / 2, ly);
    }
    ctx.restore();
  }

  function drawIconEmote(ctx, anchorX, anchorY, icon, bornAt, expiresAt, nowMs, actorScale = 1.0) {
    const clean = String(icon || '').trim();
    if (!clean) return;
    const total = Math.max(400, (expiresAt || 0) - (bornAt || 0));
    const elapsed = Math.max(0, (nowMs || Date.now()) - (bornAt || 0));
    if (elapsed > total) return;
    const fadeIn = Math.min(1, elapsed / 200);
    const fadeOut = Math.min(1, Math.max(0, (total - elapsed) / 360));
    const alpha = Math.max(0, Math.min(1, fadeIn * fadeOut));
    if (alpha <= 0.02) return;
    const sc = Number(actorScale) > 0 ? Number(actorScale) : 1.0;
    const lift = Math.round(Math.sin(Math.min(1, elapsed / 450) * Math.PI * 0.5) * 3);
    const boxW = 16;
    const boxH = 14;
    const bx = Math.round(anchorX - boxW / 2);
    const by = Math.round(anchorY - Math.round(31 * sc) - boxH - lift);

    ctx.save();
    ctx.globalAlpha = alpha;
    px(ctx, bx - 1, by, boxW + 2, boxH, '#2c221d');
    px(ctx, bx, by - 1, boxW, boxH + 2, '#2c221d');
    px(ctx, bx, by, boxW, boxH, '#fffdf7');
    px(ctx, bx, by + boxH - 2, boxW, 2, '#eadbc2');
    const tailX = Math.round(anchorX - 1);
    px(ctx, tailX, by + boxH, 3, 2, '#fffdf7');
    px(ctx, tailX - 1, by + boxH, 1, 2, '#2c221d');
    px(ctx, tailX + 3, by + boxH, 1, 2, '#2c221d');
    ctx.font = '9px "Segoe UI Emoji", "Apple Color Emoji", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#2b211a';
    ctx.fillText(clean, bx + boxW / 2, by + boxH / 2 + 0.5);
    ctx.restore();
  }

  function drawNametag(ctx, x, y, label, bg) {
    ctx.save();
    ctx.font = '600 6.5px "Segoe UI", "Microsoft YaHei", sans-serif';
    const tw = Math.ceil(ctx.measureText(label).width);
    const w = tw + 7;
    const h = 9.5;
    const bx = Math.round(x - w / 2);
    const by = Math.round(y + 5);
    ctx.fillStyle = bg || 'rgba(18, 22, 30, 0.72)';
    ctx.fillRect(bx, by, w, h);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 0.5;
    ctx.strokeRect(bx + 0.25, by + 0.25, w - 0.5, h - 0.5);
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + w / 2, by + h / 2 + 0.3);
    ctx.restore();
  }

  function createActorRenderer(deps = {}) {
    const {
      assets,
      getSkinOverride,
      isActorSheetSkin,
    } = deps;

    const surfaceMarks = [];
    const lastMarkPos = new Map();

    function recordActorSurfaceMark(sceneId, actorKey, actor, surface, nowMs, st) {
      if (!actor || !actor.moving) return;
      let markKind = '';
      let markIntensity = 'moderate';
      if (surface === 'sand' || surface === 'shallow_water' || surface === 'deep_water') {
        markKind = surface;
      } else if (surface === 'land' && OUTDOOR_WEATHER_SCENES.has(sceneId) && st?.weather) {
        const w = st.weather;
        const cond = String(w.condition || '').toLowerCase();
        const isSnow = Boolean(w.is_snow || cond === 'snow');
        const isRain = Boolean(w.is_rain || cond === 'rain' || cond === 'storm');
        const intensity = resolveWeatherIntensity(w);
        if (isSnow && (intensity === 'moderate' || intensity === 'heavy')) {
          markKind = 'snow_step';
          markIntensity = intensity;
        } else if (isRain && (intensity === 'moderate' || intensity === 'heavy') && isPointInActivePuddle(sceneId, actor.x, actor.y, intensity, st)) {
          markKind = 'puddle_splash';
          markIntensity = intensity;
        }
      }
      if (!markKind) return;

      const key = `${sceneId}:${actorKey}`;
      const prev = lastMarkPos.get(key);
      const minDist = markKind === 'deep_water'
        ? 8.0
        : (markKind === 'shallow_water' ? 6.8 : (markKind === 'puddle_splash' ? 7.5 : (markKind === 'snow_step' ? 6.6 : 6.2)));
      if (prev && Math.hypot(actor.x - prev.x, actor.y - prev.y) < minDist) return;
      const side = prev ? -prev.side : 1;
      lastMarkPos.set(key, { x: actor.x, y: actor.y, side });
      const facing = actor.facing || 'down';
      let ox = 0;
      let oy = 0;
      if (markKind === 'sand' || markKind === 'snow_step') {
        if (facing === 'left' || facing === 'right') oy = side * 1.8;
        else ox = side * 2.1;
      }
      surfaceMarks.push({
        sceneId,
        kind: markKind,
        intensity: markIntensity,
        x: actor.x + ox,
        y: actor.y + oy,
        bornAt: nowMs,
      });
      if (surfaceMarks.length > 84) surfaceMarks.splice(0, surfaceMarks.length - 84);
    }

    function drawSurfaceMarks(ctx, sceneId, nowMs) {
      for (let i = surfaceMarks.length - 1; i >= 0; i -= 1) {
        const m = surfaceMarks[i];
        const ttl = m.kind === 'deep_water'
          ? 1050
          : (m.kind === 'shallow_water' ? 800 : (m.kind === 'puddle_splash' ? 540 : (m.kind === 'snow_step' ? 3200 : 2400)));
        const age = nowMs - m.bornAt;
        if (age > ttl) {
          surfaceMarks.splice(i, 1);
          continue;
        }
        if (m.sceneId !== sceneId) continue;
        const t = Math.max(0, Math.min(1, age / ttl));
        const fade = 1 - t;
        if (m.kind === 'sand') {
          const a = (0.36 * fade * fade).toFixed(2);
          px(ctx, Math.round(m.x - 1), Math.round(m.y - 1), 2, 1.5, `rgba(128, 84, 42, ${a})`);
          px(ctx, Math.round(m.x), Math.round(m.y), 1.5, 1, `rgba(98, 62, 28, ${(0.28 * fade * fade).toFixed(2)})`);
        } else if (m.kind === 'snow_step') {
          const mul = m.intensity === 'heavy' ? 1.0 : 0.62;
          const a = (0.56 * fade * fade * mul).toFixed(2);
          const hi = (0.40 * fade * fade * mul).toFixed(2);
          px(ctx, Math.round(m.x - 1), Math.round(m.y - 1), 2, 1.5, `rgba(124, 156, 194, ${a})`);
          px(ctx, Math.round(m.x - 1), Math.round(m.y + 0.5), 2, 0.8, `rgba(246, 252, 255, ${hi})`);
        } else if (m.kind === 'puddle_splash') {
          const isHeavy = m.intensity === 'heavy';
          const rx = 2.4 + t * (isHeavy ? 6.8 : 4.8);
          const ry = rx * 0.44;
          drawPixelEllipseRing(ctx, m.x, m.y - 0.5, rx, ry, `rgba(228, 248, 255, ${(0.72 * fade).toFixed(2)})`);
          const nDrops = isHeavy ? 5 : 3;
          for (let k = 0; k < nDrops; k += 1) {
            const ang = -Math.PI * (0.14 + 0.72 * (k / Math.max(1, nDrops - 1)));
            const dist = 2 + t * (isHeavy ? 7.5 : 5.2);
            const dx = Math.round(m.x + Math.cos(ang) * dist);
            const dy = Math.round(m.y - 1 + Math.sin(ang) * dist * 0.72 - Math.sin(t * Math.PI) * 3.0);
            px(ctx, dx, dy, 1, 1, `rgba(224, 246, 255, ${(0.88 * fade).toFixed(2)})`);
          }
        } else if (m.kind === 'shallow_water') {
          const rx = 3.2 + t * 5.2;
          const ry = rx * 0.42;
          const a = (0.50 * fade).toFixed(2);
          drawPixelEllipseRing(ctx, m.x, m.y - 1, rx, ry, `rgba(232, 250, 255, ${a})`);
        } else {
          const rx = 4.5 + t * 8.5;
          const ry = rx * 0.45;
          const a = (0.60 * fade).toFixed(2);
          drawPixelEllipseRing(ctx, m.x, m.y - 4, rx, ry, `rgba(224, 248, 255, ${a})`);
        }
      }
    }

    function drawLanternTrail(ctx, trail) {
      if (!Array.isArray(trail) || !trail.length) return;
      const now = Date.now();
      for (let i = 0; i < trail.length; i += 1) {
        const pt = trail[i];
        const age = now - (pt.bornAt || 0);
        if (age < 0 || age > 950) continue;
        const t = 1 - age / 950;
        const alpha = (t * 0.58).toFixed(3);
        const rx = Math.round(pt.x);
        const ry = Math.round(pt.y);
        px(ctx, rx - 2, ry - 1, 4, 1, `rgba(186, 230, 253, ${alpha})`);
        if (i % 2 === 0) {
          px(ctx, rx, ry - 2 - Math.floor((1 - t) * 3), 2, 2, `rgba(254, 240, 138, ${(t * 0.72).toFixed(3)})`);
        }
      }
    }

    function drawLanternVisitorFx(ctx, fx, animTick) {
      if (!fx || !Number.isFinite(fx.x) || !Number.isFinite(fx.y)) return;
      const now = Date.now();
      const dur = Math.max(200, Number(fx.durationMs) || 600);
      const t = Math.max(0, Math.min(1, (now - (fx.startedAt || 0)) / dur));
      if (t >= 1) return;
      const isSpawn = fx.phase === 'spawn';
      const cx = Math.round(fx.x);
      const cy = Math.round(fx.y);
      const rippleR = isSpawn ? Math.round(6 + t * 18) : Math.round(4 + t * 20);
      const rippleAlpha = ((1 - t) * 0.72).toFixed(3);
      ctx.save();
      ctx.strokeStyle = `rgba(125, 211, 252, ${rippleAlpha})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rippleR, Math.max(3, Math.round(rippleR * 0.45)), 0, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + (isSpawn ? -t * 2.4 : t * 2.2) + animTick * 0.04;
        const rad = isSpawn ? (1 - t) * 16 + 3 : t * 18 + 3;
        const mx = Math.round(cx + Math.cos(ang) * rad);
        const my = Math.round(cy - 6 - (isSpawn ? (1 - t) * 10 : t * 20) + Math.sin(ang) * 4);
        const moteA = ((isSpawn ? Math.sin(t * Math.PI) : (1 - t)) * 0.9).toFixed(3);
        px(ctx, mx, my, 2, 2, i % 2 === 0 ? `rgba(186, 230, 253, ${moteA})` : `rgba(254, 240, 138, ${moteA})`);
      }
      ctx.restore();
    }

    function drawLimeZuCharacter(ctx, actor, isWhale, animTick, extra = null) {
      const x = Math.round(actor.x);
      const y = Math.round(actor.y);
      const facing = actor.facing || 'down';
      const moving = Boolean(actor.moving);
      const onPhone = Boolean(isWhale && actor.onPhone);
      const walkDist = Number(actor.walkDist || 0);
      const fadeAlpha = extra && Number.isFinite(extra.fadeAlpha) ? Math.max(0, Math.min(1, extra.fadeAlpha)) : 1;
      const sceneScale = extra && Number(extra.actorScale) > 0 ? Number(extra.actorScale) : 1.0;
      const isLanternVisitor = !isWhale;
      const lanternOn = Boolean(isLanternVisitor && extra?.lanternOn);

      const stridePhase = Math.floor(walkDist / 4.8) % 4;
      const shadowExtra = moving && (stridePhase === 1 || stridePhase === 3) ? Math.round(2 * sceneScale) : 0;
      const isShallow = extra?.surface === 'shallow_water';
      const isDeep = extra?.surface === 'deep_water';
      const inWater = isShallow || isDeep;
      // 32px chibi sprite sits at dy0 = y - 29 + wadeSink (bottom y + 3; head/hood rows 1..19, torso 20..27, boots 28..31)
      // shallow_water -> submerge ~5px (boots/ankles only); deep_water -> submerge ~10.5px (waist/chest, shoulders & head clearly above!)
      const wadeSink = isDeep ? 2.5 : (isShallow ? 1.0 : 0);
      const waterLineY = isDeep ? Math.round(y - 5) : Math.round(y - 1);
      const waterBob = isDeep
        ? (moving ? Math.sin(walkDist * 0.42) * 0.95 : Math.sin(animTick * 0.14 + x * 0.15) * 0.75)
        : (isShallow
          ? (moving ? Math.sin(walkDist * 0.45) * 0.45 : Math.sin(animTick * 0.14 + x * 0.15) * 0.35)
          : 0);
      ctx.save();
      if (inWater) {
        if (isLanternVisitor) {
          ctx.globalAlpha = 0.94 * fadeAlpha;
          const auraPulse = 0.16 + Math.sin(animTick * 0.18) * 0.04;
          drawWarmLightHalo(ctx, x, y - Math.round(12 * sceneScale), Math.round(18 * sceneScale), auraPulse * fadeAlpha, 'rgba(125, 211, 252, 0.36)');
        }
        // Submerged soft aqua shadow + depth-matched pulsing pixel water rings
        px(ctx, x - (isDeep ? 7 : 5), waterLineY - 1, isDeep ? 14 : 10, isDeep ? 3 : 2, isDeep ? 'rgba(12, 74, 110, 0.32)' : 'rgba(14, 116, 144, 0.22)');
        const ringCycle = moving
          ? ((animTick * (isDeep ? 0.12 : 0.1) + walkDist * 0.06) % 1)
          : ((animTick * 0.04 + (x % 7) * 0.13) % 1);
        const rx1 = (isDeep ? 7.0 : 5.0) + ringCycle * (moving ? (isDeep ? 6.0 : 4.2) : (isDeep ? 3.5 : 2.2));
        drawPixelEllipseRing(ctx, x, waterLineY, rx1, rx1 * 0.42, `rgba(232, 250, 255, ${((isDeep ? 0.74 : 0.64) * (1 - ringCycle * 0.72)).toFixed(2)})`);
        if (isDeep || moving) {
          const ring2 = (ringCycle + 0.5) % 1;
          const rx2 = (isDeep ? 5.8 : 4.2) + ring2 * (moving ? (isDeep ? 5.2 : 3.4) : 2.6);
          drawPixelEllipseRing(ctx, x, waterLineY + 0.5, rx2, rx2 * 0.42, `rgba(186, 236, 255, ${((isDeep ? 0.58 : 0.48) * (1 - ring2 * 0.75)).toFixed(2)})`);
        }
      } else if (isLanternVisitor) {
        ctx.globalAlpha = 0.94 * fadeAlpha;
        // Soft sea-glass firefly aura marking the poetic cross-screen projection
        const auraPulse = 0.16 + Math.sin(animTick * 0.18) * 0.04;
        drawWarmLightHalo(ctx, x, y - Math.round(12 * sceneScale), Math.round(18 * sceneScale), auraPulse * fadeAlpha, 'rgba(125, 211, 252, 0.36)');
        const sw = Math.round(16 * sceneScale);
        const sh = Math.max(4, Math.round(4 * sceneScale));
        px(ctx, x - Math.round(sw / 2) - shadowExtra / 2, y - Math.round(2 * sceneScale), sw + shadowExtra, sh, 'rgba(56, 189, 248, 0.24)');
      } else {
        const sw = Math.round(14 * sceneScale);
        const sh = Math.max(4, Math.round(4 * sceneScale));
        px(ctx, x - Math.round(sw / 2) - shadowExtra / 2, y - Math.round(2 * sceneScale), sw + shadowExtra, sh, 'rgba(16, 16, 22, 0.28)');
      }

      // Clip lower ~30% of legs beneath the waterline when wading in shallow water
      if (inWater) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x - 24, y - 46, 48, waterLineY - (y - 46));
        ctx.clip();
      }

      // Distance-locked 4-phase split-body pixel-stride cadence (real alternating feet + skirt/cloak swish!)
      const customKey = isWhale
        ? (actor.spriteKey === 'claude' ? 'claudeCustom'
          : (actor.spriteKey === 'qwen' ? 'qwenCustom'
            : (actor.spriteKey === 'grok' ? 'grokCustom' : 'whaleCustom')))
        : 'lanternVisitor';
      const actorSlotMap = {
        whaleCustom: 'actor:whale',
        lanternVisitor: 'actor:lantern',
        claudeCustom: 'actor:claude',
        qwenCustom: 'actor:qwen',
        grokCustom: 'actor:grok',
      };
      const actorSkin = getSkinOverride(actorSlotMap[customKey] || '');
      const singleActorSkin = actorSkin && !isActorSheetSkin(actorSkin.img, actorSkin.meta) ? actorSkin : null;
      const customSheet = actorSkin && !singleActorSkin ? actorSkin.img : assets[customKey];
      const hasCustomSheet = Boolean(singleActorSkin || (customSheet?.complete && customSheet.naturalWidth > 0));
      if (singleActorSkin) {
        const sc = (singleActorSkin.meta.scale || 1.0) * sceneScale;
        const offY = (singleActorSkin.meta.offsetY || 0) * sceneScale;
        const natW = singleActorSkin.img.naturalWidth;
        const natH = singleActorSkin.img.naturalHeight;
        const targetH = Math.max(18, Math.round(32 * sc));
        const targetW = Math.min(Math.round(targetH * 1.45), Math.max(14, Math.round(targetH * (natW / Math.max(1, natH)))));
        const footAnchorY = Math.round(y + 3 * sceneScale + offY + wadeSink + waterBob);
        const walkWave = Math.sin(walkDist * 0.42);
        const stepDir = stridePhase === 1 ? -1 : (stridePhase === 3 ? 1 : 0);
        const hopY = moving ? (stepDir === 0 ? -1.2 : -0.2) : (onPhone ? (animTick % 16 < 8 ? 0 : -0.8) : 0);
        const tiltRad = moving ? walkWave * 0.042 : 0;
        const breath = moving ? 0 : Math.sin(animTick * 0.1) * 0.018;
        if (moving && !inWater && (stridePhase === 1 || stridePhase === 3)) {
          const dustX = facing === 'left' ? x + 5 : (facing === 'right' ? x - 7 : x + (stridePhase === 1 ? -4 : 4));
          px(ctx, dustX, y - 1, 2, 1.5, isLanternVisitor ? 'rgba(186, 230, 253, 0.65)' : 'rgba(255, 248, 225, 0.58)');
        }
        ctx.save();
        ctx.translate(Math.round(x), Math.round(footAnchorY));
        const flipSign = facing === 'left' ? -1 : 1;
        ctx.scale(flipSign * (1 - breath * 0.65), 1 + breath);
        ctx.imageSmoothingEnabled = natW > 96;
        ctx.imageSmoothingQuality = 'high';
        if (moving && natH >= 16) {
          // Subtle 2-layer stride for single-PNG skins: alternating left/right foot micro-lift + upper body sway
          const sFootY = Math.round(natH * 0.82);
          const sFootH = Math.max(1, natH - sFootY);
          const dFootH = Math.max(2, Math.round(targetH * 0.18));
          const dFootY = -dFootH;
          const halfSw = Math.max(1, Math.floor(natW / 2));
          const halfDw = targetW / 2;
          const leftLift = stridePhase === 1 ? -1.5 : 0;
          const rightLift = stridePhase === 3 ? -1.5 : 0;
          const scissor = stepDir * 1.1;
          ctx.drawImage(singleActorSkin.img, 0, sFootY, halfSw, sFootH, -halfDw - scissor, dFootY + leftLift, halfDw, dFootH);
          ctx.drawImage(singleActorSkin.img, halfSw, sFootY, natW - halfSw, sFootH, scissor, dFootY + rightLift, halfDw, dFootH);
          ctx.save();
          ctx.translate(stepDir * 0.45, hopY);
          if (tiltRad) ctx.rotate(tiltRad);
          const sUpperH = Math.min(natH, Math.round(natH * 0.85));
          const dUpperH = Math.round(targetH * 0.85);
          ctx.drawImage(singleActorSkin.img, 0, 0, natW, sUpperH, -halfDw, -targetH, targetW, dUpperH);
          ctx.restore();
        } else {
          ctx.translate(0, hopY);
          if (tiltRad) ctx.rotate(tiltRad);
          ctx.drawImage(singleActorSkin.img, -targetW / 2, -targetH, targetW, targetH);
        }
        ctx.restore();
      } else if (hasCustomSheet) {
        const colMap = { down: 0, left: 1, right: 2, up: 3 };
        const col = onPhone ? 0 : (colMap[facing] ?? 0);
        const row = isWhale
          ? ((onPhone || actor.holdingProp) ? 1 : 0)
          : (lanternOn ? 1 : 0);
        const cellW = Math.max(16, Math.round(customSheet.naturalWidth / 4));
        const cellH = Math.max(16, Math.round(customSheet.naturalHeight / 2));
        const sx0 = col * cellW;
        const sy0 = row * cellH;
        const skinSc = (actorSkin ? (actorSkin.meta.scale || 1.0) : 1.0) * sceneScale;
        const skinOffY = (actorSkin ? (actorSkin.meta.offsetY || 0) : 0) * sceneScale;
        const drawSize = 32;
        const scaledSize = Math.round(drawSize * skinSc);
        const dx0 = Math.round(x - scaledSize / 2);
        const dy0 = Math.round(y - scaledSize + 3 * sceneScale + skinOffY + wadeSink + waterBob);

        ctx.save();
        ctx.imageSmoothingEnabled = cellW > 48;
        if (ctx.imageSmoothingEnabled) ctx.imageSmoothingQuality = 'high';
        if (moving && cellW >= 24 && cellH >= 24) {
          // 4-phase RPG stride (works proportionally for 128x64, 256x128, and custom scales)
          const stepDir = stridePhase === 1 ? -1 : (stridePhase === 3 ? 1 : 0);
          const dUnit = scaledSize / 32;
          const sUnitX = cellW / 32;
          const sUnitY = cellH / 32;
          const bodyLift = stepDir === 0 ? -1 * dUnit : 0;
          const headSway = stepDir * 0.5 * dUnit;
          const hemSway = -stepDir * 0.85 * dUnit;

          // Subtle ground stepping dust fleck behind trailing foot on dry land
          if (stepDir !== 0 && !inWater) {
            const dustX = facing === 'left' ? x + 5 : (facing === 'right' ? x - 7 : x + stepDir * 4);
            px(ctx, dustX, y - 1, 2, 1.5, isLanternVisitor ? 'rgba(186, 230, 253, 0.65)' : 'rgba(255, 248, 225, 0.58)');
          }

          const sBootY = Math.round(27 * sUnitY);
          const sBootH = Math.max(1, cellH - sBootY);
          const dBootY = Math.round(27 * dUnit);
          const dBootH = Math.max(1, scaledSize - dBootY);

          // 1. Boots / Feet layer — real alternating step instead of glued hopping!
          if (facing === 'left' || facing === 'right') {
            const dirSign = facing === 'right' ? 1 : -1;
            const frontShift = stepDir === 0 ? 0 : (stepDir * 2.1 * dUnit * dirSign);
            const backShift = -frontShift;
            const frontLift = stepDir === 0 ? 0 : -1.1 * dUnit;
            const sFootX = Math.round(8 * sUnitX);
            const sFootW = Math.round(16 * sUnitX);
            const dFootX = Math.round(8 * dUnit);
            const dFootW = Math.round(16 * dUnit);
            // Rear boot first, then front boot (true profile scissor stride!)
            ctx.drawImage(customSheet, sx0 + sFootX, sy0 + sBootY, sFootW, sBootH, dx0 + dFootX + backShift, dy0 + dBootY, dFootW, dBootH);
            ctx.drawImage(customSheet, sx0 + sFootX, sy0 + sBootY, sFootW, sBootH, dx0 + dFootX + frontShift, dy0 + dBootY + frontLift, dFootW, dBootH);
          } else {
            const leftLift = stridePhase === 1 ? -1.6 * dUnit : 0;
            const rightLift = stridePhase === 3 ? -1.6 * dUnit : 0;
            const sHalfW = Math.round(16 * sUnitX);
            const dHalfW = Math.round(16 * dUnit);
            ctx.drawImage(customSheet, sx0, sy0 + sBootY, sHalfW, sBootH, dx0, dy0 + dBootY + leftLift, dHalfW, dBootH);
            ctx.drawImage(customSheet, sx0 + sHalfW, sy0 + sBootY, cellW - sHalfW, sBootH, dx0 + dHalfW, dy0 + dBootY + rightLift, scaledSize - dHalfW, dBootH);
          }

          // 2. Skirt / Cloak Hem layer — gentle swish opposite to stride!
          const sHemY = Math.round(22 * sUnitY);
          const sHemH = Math.round(6 * sUnitY);
          const dHemY = Math.round(22 * dUnit);
          const dHemH = Math.round(6 * dUnit);
          ctx.drawImage(customSheet, sx0, sy0 + sHemY, cellW, sHemH, dx0 + hemSway, dy0 + dHemY + bodyLift, scaledSize, dHemH);

          // 3. Upper Body & Head layer — smooth passing lift & subtle sway!
          const sUpperH = Math.round(23 * sUnitY);
          const dUpperH = Math.round(23 * dUnit);
          ctx.drawImage(customSheet, sx0, sy0, cellW, sUpperH, dx0 + headSway, dy0 + bodyLift, scaledSize, dUpperH);
        } else {
          const idleBob = moving
            ? -Math.abs(Math.sin(walkDist * 0.42)) * 1.8
            : (onPhone
              ? (animTick % 16 < 8 ? 0 : -0.8)
              : (animTick % 36 < 6 ? -0.5 : 0));
          ctx.drawImage(customSheet, sx0, sy0, cellW, cellH, dx0, dy0 + idleBob, scaledSize, scaledSize);
        }
        ctx.restore();
      } else {
        let sheet = null;
        let frameIdx = 0;
        if (onPhone && assets.whalePhone?.complete) {
          sheet = assets.whalePhone;
          const phoneAge = Math.max(0, Math.floor((Date.now() - (actor.phoneStartedAt || 0)) / 120));
          frameIdx = phoneAge < 5 ? phoneAge : 5 + (phoneAge % 4);
        } else if (moving) {
          sheet = isWhale ? assets.whaleRun : assets.playerRun;
          const runStep = walkDist > 0 ? (Math.floor(walkDist / 5.5) % 6) : (Math.floor(animTick / 2) % 6);
          frameIdx = (DIR_OFFSET[facing] ?? 18) + runStep;
        } else {
          sheet = isWhale ? assets.whaleIdle : assets.playerIdle;
          frameIdx = (DIR_OFFSET[facing] ?? 18) + (Math.floor(animTick / 6) % 6);
        }

        if (sheet && sheet.complete && sheet.naturalWidth > 0) {
          const fw = Math.round(16 * sceneScale);
          const fh = Math.round(32 * sceneScale);
          ctx.drawImage(sheet, frameIdx * 16, 0, 16, 32, Math.round(x - fw / 2), Math.round(y - fh + 4 * sceneScale + wadeSink + waterBob), fw, fh);
        } else {
          px(ctx, x - Math.round(5 * sceneScale), Math.round(y - 16 * sceneScale + wadeSink + waterBob), Math.round(10 * sceneScale), Math.round(14 * sceneScale), isWhale ? '#5bb5cf' : '#38bdf8');
          px(ctx, x - Math.round(4 * sceneScale), Math.round(y - 22 * sceneScale + wadeSink + waterBob), Math.round(8 * sceneScale), Math.round(7 * sceneScale), '#fde2cc');
        }
      }

      if (inWater) {
        ctx.restore();
        // Foreground semi-transparent aqua waterline band + bright foam highlight across submerged ankles/waist
        const waveShift = Math.round(Math.sin(animTick * 0.22 + x * 0.2) * (isDeep ? 1.5 : 1.0));
        const bandHalf = isDeep ? 7 : 5;
        px(ctx, x - bandHalf, waterLineY - 1, bandHalf * 2, isDeep ? 2 : 1.5, isDeep ? 'rgba(64, 186, 224, 0.62)' : 'rgba(125, 218, 244, 0.52)');
        px(ctx, x - bandHalf + 1 + waveShift, waterLineY - 1, isDeep ? 4 : 3, 1, 'rgba(240, 252, 255, 0.88)');
        px(ctx, x + 1 - waveShift, waterLineY, isDeep ? 4 : 3, 1, 'rgba(224, 247, 255, 0.76)');
        // Pixel splash droplets kicking up behind & beside character when wading!
        if (moving) {
          const sp = (walkDist * 0.35) % 1;
          const splashH = isDeep ? 4.2 : 2.6;
          const arcY = Math.round(Math.sin(sp * Math.PI) * splashH);
          const dirX = facing === 'left' ? 1 : (facing === 'right' ? -1 : 0);
          px(ctx, Math.round(x - bandHalf - sp * 2.6 + dirX * 2), waterLineY - 1 - arcY, 1.5, 1.5, 'rgba(240, 252, 255, 0.9)');
          px(ctx, Math.round(x + bandHalf - 1 + sp * 2.6 + dirX * 2), waterLineY - 1 - Math.round(Math.sin(((sp + 0.45) % 1) * Math.PI) * (splashH * 0.85)), 1.5, 1.5, 'rgba(224, 247, 255, 0.84)');
          if (isDeep && (stridePhase === 1 || stridePhase === 3)) {
            px(ctx, Math.round(x + dirX * 4 + (stridePhase === 1 ? -2 : 2)), waterLineY - 3, 1, 1, 'rgba(255, 255, 255, 0.92)');
          }
        }
      }

      if (lanternOn && !hasCustomSheet) {
        const sway = moving ? Math.round(Math.sin(walkDist * 0.35) * 1.2) : (animTick % 16 < 8 ? 0 : 1);
        const lx = facing === 'left' ? x - 11 : x + 7;
        const ly = y - 13 + sway;
        px(ctx, lx + 1, ly - 3, 2, 2, '#78350f');
        px(ctx, lx, ly - 1, 4, 1, '#92400e');
        px(ctx, lx, ly, 4, 5, '#fef08a');
        px(ctx, lx + 1, ly + 1, 2, 3, '#fffbeb');
        px(ctx, lx, ly + 5, 4, 1, '#b45309');
      } else if (isLanternVisitor) {
        // Gentle orbiting stardust firefly wisp around the custom hooded Lantern Visitor
        const wx = x + Math.round(Math.cos(animTick * 0.14) * 11 * sceneScale);
        const wy = y - Math.round(18 * sceneScale) + Math.round(Math.sin(animTick * 0.2) * 3 * sceneScale);
        px(ctx, wx, wy, 2, 2, lanternOn ? '#fef08a' : '#bae6fd');
      }

      if (onPhone) {
        const bob = animTick % 8 < 4 ? -1 : 0;
        px(ctx, x + Math.round(6 * sceneScale), y - Math.round(30 * sceneScale) + bob, 6, 8, '#1e293b');
        px(ctx, x + Math.round(6 * sceneScale) + 1, y - Math.round(30 * sceneScale) + 1 + bob, 4, 6, '#4ade80');
      } else if (isWhale && actor.activityState === 'resting') {
        const zy = y - Math.round(32 * sceneScale) - (animTick % 4);
        px(ctx, x + Math.round(7 * sceneScale), zy, 5, 1, '#fef3c7');
        px(ctx, x + Math.round(7 * sceneScale) + 2, zy + 1, 2, 1, '#fef3c7');
        px(ctx, x + Math.round(7 * sceneScale), zy + 2, 5, 1, '#fef3c7');
      } else if (isWhale && actor.activityState === 'working') {
        px(ctx, x + Math.round(7 * sceneScale), y - Math.round(30 * sceneScale), 4, 4, animTick % 4 < 2 ? '#5bb5cf' : '#fde047');
      }

      if (!extra?.skipNametag && fadeAlpha > 0.25) {
        const tagBg = extra?.tagBg || (isWhale ? 'rgba(30, 92, 114, 0.84)' : 'rgba(14, 72, 92, 0.78)');
        drawNametag(
          ctx,
          x,
          isDeep ? waterLineY + 2 : y + Math.round((sceneScale - 1) * 3),
          actor.label || (isWhale ? 'TA' : '萤光旅人'),
          tagBg,
        );
      }

      if (isWhale && actor.emoteText && !actor.bubbleText) {
        ctx.save();
        ctx.font = 'bold 8px "Segoe UI", "Microsoft YaHei", sans-serif';
        const txt = String(actor.emoteText).slice(0, 14);
        const tw = Math.ceil(ctx.measureText(txt).width);
        const bx = Math.round(x - (tw + 8) / 2);
        const by = Math.round(y - Math.round(42 * sceneScale));
        px(ctx, bx, by, tw + 8, 12, 'rgba(15, 23, 42, 0.80)');
        ctx.fillStyle = '#fde68a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, bx + (tw + 8) / 2, by + 6);
        ctx.restore();
      }
      ctx.restore();
    }

    function drawRooftopOccupantBadges(ctx, st, npc, neighbors, animTick) {
      // Maps enterable Pure Town buildings to rooftop pill anchors + warm window glow coordinates
      const buildings = [
        { id: 'home', rx: 10.5 * TILE, ry: 1.0 * TILE, wx: 12.5 * TILE, wy: 5.5 * TILE, tag: '🏠 小屋' },
        { id: 'teashop', rx: 30.5 * TILE, ry: 2.8 * TILE, wx: 30.5 * TILE, wy: 8.5 * TILE, tag: '🧋 在店' },
        { id: 'library', rx: 24.0 * TILE, ry: 2.8 * TILE, wx: 24.0 * TILE, wy: 8.5 * TILE, tag: '📖 在读' },
        { id: 'vinyl_room', rx: 38.5 * TILE, ry: 2.8 * TILE, wx: 38.5 * TILE, wy: 8.5 * TILE, tag: '💿 电台' },
      ];
      const occupantsByBldg = { home: [], teashop: [], library: [], vinyl_room: [] };
      const compScene = String(st?.scene || 'home');
      const compLoc = String(st?.location || '');
      const th = st?.active_theater;
      const outdoorTownTheater = Boolean(th && th.active && th.scene === 'town');
      const compInOutdoorTheater = outdoorTownTheater
        && (!Array.isArray(th.participants) || th.participants.includes('deepseek'));
      if (!compInOutdoorTheater) {
        if (compScene === 'home') {
          occupantsByBldg.home.push({ sheet: assets.whaleCustom, name: npc?.label || '鲸鱼娘', label: '🛋️ 小屋' });
        } else if (compScene === 'teashop' || compLoc === 'town:cafe' || compLoc.startsWith('teashop:')) {
          occupantsByBldg.teashop.push({ sheet: assets.whaleCustom, name: npc?.label || '鲸鱼娘', label: '🧋 喝茶' });
        } else if (compScene === 'library' || compLoc === 'town:bookstore' || compLoc.startsWith('library:')) {
          occupantsByBldg.library.push({ sheet: assets.whaleCustom, name: npc?.label || '鲸鱼娘', label: '📖 翻书' });
        } else if (compScene === 'vinyl_room' || compLoc === 'town:vinyl_kiosk' || compLoc.startsWith('vinyl:')) {
          occupantsByBldg.vinyl_room.push({ sheet: assets.whaleCustom, name: npc?.label || '鲸鱼娘', label: '💿 听黑胶' });
        }
      }

      const roster = Array.isArray(st?.neighbors) ? st.neighbors : [];
      const spriteMap = { claude: assets.claudeCustom, qwen: assets.qwenCustom, grok: assets.grokCustom };
      for (const row of roster) {
        if (!row?.id) continue;
        if (outdoorTownTheater && row.in_theater) continue;
        const bId = row.interior_scene || (
          row.scene === 'home'
            ? 'home'
            : (row.location === 'town:cafe'
              ? 'teashop'
              : (row.location === 'town:bookstore'
                ? 'library'
                : (row.location === 'town:vinyl_kiosk' || row.scene === 'vinyl_room' ? 'vinyl_room' : '')))
        );
        if (bId && occupantsByBldg[bId]) {
          occupantsByBldg[bId].push({
            sheet: spriteMap[row.id] || assets.whaleCustom,
            name: row.name || row.id,
            label: row.in_theater
              ? '🍵 茶话会'
              : (bId === 'home'
                ? '☕ 串门'
                : (bId === 'teashop'
                  ? '🧋 摇奶茶'
                  : (bId === 'vinyl_room' ? '💿 打碟中' : '📖 看书'))),
          });
        }
      }

      const bob = Math.sin(animTick * 0.12) * 1.1;
      for (const b of buildings) {
        const occ = occupantsByBldg[b.id];
        if (!occ || !occ.length) continue;
        // Warm glowing window light signifying the shop/home is occupied & cozy inside!
        drawWarmLightHalo(ctx, b.wx, b.wy, 28, 0.28, 'rgba(255, 206, 110, 0.42)');

        const shown = occ.slice(0, 3);
        const tagText = shown.some((o) => o.label.includes('茶话会')) ? '🍵 茶话会' : shown[0].label;
        ctx.save();
        ctx.font = 'bold 6.5px "Segoe UI", "Microsoft YaHei", sans-serif';
        const tw = Math.ceil(ctx.measureText(tagText).width);
        const avatarsW = shown.length * 10 + (shown.length > 1 ? (shown.length - 1) * 1.5 : 0);
        const boxW = Math.round(avatarsW + tw + 11);
        const boxH = 14;
        const bx = Math.round(b.rx - boxW / 2);
        const by = Math.round(b.ry + bob);

        ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
        ctx.fillRect(bx, by, boxW, boxH);
        ctx.strokeStyle = 'rgba(253, 224, 71, 0.65)';
        ctx.lineWidth = 0.8;
        ctx.strokeRect(bx + 0.4, by + 0.4, boxW - 0.8, boxH - 0.8);
        // Tiny downward pointer triangle
        ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
        ctx.fillRect(Math.round(b.rx - 2), by + boxH, 4, 2);

        let curX = bx + 3;
        for (const o of shown) {
          if (o.sheet?.complete && o.sheet.naturalWidth > 0) {
            ctx.drawImage(o.sheet, 5, 2, 22, 20, curX, by + 2, 10, 10);
          } else {
            ctx.fillStyle = '#38bdf8';
            ctx.fillRect(curX + 1, by + 3, 8, 8);
          }
          curX += 11.5;
        }
        ctx.fillStyle = '#fef3c7';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(tagText, curX + 1, by + boxH / 2 + 0.3);
        ctx.restore();
      }
    }

    return {
      recordActorSurfaceMark,
      drawSurfaceMarks,
      drawLanternTrail,
      drawLanternVisitorFx,
      drawLimeZuCharacter,
      drawRooftopOccupantBadges,
    };
  }

  const api = {
    drawShelfGiftIcon,
    drawPixelModProp,
    drawSpeechBubble,
    drawIconEmote,
    drawNametag,
    createActorRenderer,
  };

  if (globalScope && typeof globalScope === 'object') {
    globalScope.WhaleTownRendererActors = Object.freeze(api);
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
