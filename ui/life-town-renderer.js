'use strict';

(function (globalScope) {
  const Scenes = (globalScope && globalScope.WhaleTownRendererScenes)
    || (typeof require === 'function' ? require('./town/renderer-scenes') : null);
  const Fx = (globalScope && globalScope.WhaleTownRendererFx)
    || (typeof require === 'function' ? require('./town/renderer-fx') : null);
  const Atlas = (globalScope && globalScope.WhaleTownRendererAtlas)
    || (typeof require === 'function' ? require('./town/renderer-atlas') : null);
  const Actors = (globalScope && globalScope.WhaleTownRendererActors)
    || (typeof require === 'function' ? require('./town/renderer-actors') : null);
  if (!Scenes || !Fx || !Atlas || !Actors) {
    throw new Error('ui/town/renderer-{scenes,fx,atlas,actors}.js must be loaded before ui/life-town-renderer.js');
  }

  const {
    TILE,
    MINI_W,
    MINI_H,
    SKIN_SLOT_CATALOG,
    PALETTE_PRESET_HEX,
    SV_TREES,
    PLOT_METADATA,
    EXPANSION_RESERVE_LOTS,
    SANDBOX_BLUEPRINTS,
    SANDBOX_BOUNDS,
    HOME_FLOOR_MASK,
    SCENES,
    SCENE_LAYER_CONFIGS,
    INTEREST_ZONES,
    SCENE_SCENIC_STOPS,
    OUTDOOR_SHELTER_SPOTS,
    TOWN_DECOR_TREES,
    SANDBOX_DECOR_TREES,
    PENINSULA_DECOR_TREES,
    WALK_GRIDS,
    SURFACE_MAPS,
    drawTownTree,
    resolveDynamicPlotLayout,
    getSurfaceAtTile,
    getSurfaceAtPx,
    getSpeedMultiplierAtPx,
    getWalkGrid,
    isWalkablePx,
    getSandboxTileType,
    findGridPath,
    smoothGridPath,
    tileCenterPx,
    resolveSpotForLocation,
    facingTowardPoint,
    listInterestZones,
    resolveInterestZone,
    sampleInterestZoneTile,
    sampleMicroStepInZone,
    hitTestObject,
    px,
    localTimeForTimezone,
  } = Scenes;

  const {
    WATER_RUNTIME_META,
    OUTDOOR_RAIN_PUDDLES,
    resolveWeatherIntensity,
    snowOverlayKey,
    buildOrganicPuddleSpans,
    isPointInActivePuddle,
    resolveWaterPalette,
    weatherHash,
    skyState,
    drawWarmLightHalo,
    resolveWindowBackdropVariant,
  } = Fx;

  const {
    drawShelfGiftIcon,
    drawPixelModProp,
    drawSpeechBubble,
    drawIconEmote,
    drawNametag,
  } = Actors;

  function createRenderer() {
    let fx = null;
    const atlas = Atlas.createAtlasManager({
      clearWaterfallCache: () => fx?.clearWaterfallCache?.(),
      drawPelicanFountainWaterV6: (...args) => fx?.drawPelicanFountainWaterV6?.(...args),
      drawShelfGiftIcon,
      drawPixelModProp,
    });
    fx = Fx.createFxRenderer({
      assets: atlas.assets,
    });
    const actors = Actors.createActorRenderer({
      assets: atlas.assets,
      getSkinOverride: atlas.getSkinOverride,
      isActorSheetSkin: atlas.isActorSheetSkin,
    });

    const {
      assets,
      customImages,
      onAssetLoaded,
      setSkinOverrides,
      ensureCoreSprites,
      getHdSceneImage,
      ensureSceneAssets,
      releaseUnusedAssets,
      getLayeredSceneData,
      drawLayeredGround,
      pushSceneLayerProps,
      setThemeImages,
      drawSandboxAutoTiles,
      pushSandboxFencesRenderables,
      drawSandboxBlueprintSprite,
      pushSandboxStructureRenderable,
      drawLivePlotMod,
      getOrBakeGround,
    } = atlas;

    const {
      drawOutdoorRainPuddles,
      drawLiveWaterEffects,
      renderDynamicWeatherAndFurniture,
      triggerCelebrationFx,
      drawCelebrationFx,
    } = fx;

    const {
      recordActorSurfaceMark,
      drawSurfaceMarks,
      drawLanternTrail,
      drawLanternVisitorFx,
      drawLimeZuCharacter,
      drawRooftopOccupantBadges,
    } = actors;

    let transition = null;

    function startTransition(bannerTitle, bannerSub, onSwap) {
      transition = {
        bannerTitle: String(bannerTitle || ''),
        bannerSub: String(bannerSub || ''),
        onSwap,
        swapped: false,
        startedAt: Date.now(),
        durationMs: 650,
      };
    }

    function computeCamera(sceneId, cssW, cssH, focusX, focusY, smoothCam, zoomOverride = null) {
      const def = SCENES[sceneId] || SCENES.home;
      const worldW = def.cols * TILE;
      const worldH = def.rows * TILE;
      const safeW = Math.max(200, Number(cssW) || 640);
      const safeH = Math.max(140, Number(cssH) || 400);
      const minCoverZoom = Math.max(safeW / worldW, safeH / worldH);
      const desiredZoom = Number.isFinite(Number(zoomOverride)) && Number(zoomOverride) > 0 ? Number(zoomOverride) : 2;
      const zoom = Math.max(desiredZoom, minCoverZoom);
      const viewW = Math.min(worldW, Math.max(160, Math.round(safeW / zoom)));
      const viewH = Math.min(worldH, Math.max(120, Math.round(safeH / zoom)));
      const rawX = smoothCam && Number.isFinite(smoothCam.x) ? smoothCam.x : (focusX - viewW / 2);
      const rawY = smoothCam && Number.isFinite(smoothCam.y) ? smoothCam.y : (focusY - viewH / 2);
      const camX = Math.max(0, Math.min(worldW - viewW, Math.round(rawX)));
      const camY = Math.max(0, Math.min(worldH - viewH, Math.round(rawY)));
      return { camX, camY, viewW, viewH, worldW, worldH, zoom };
    }

    function renderWorld(canvas, params) {
      if (!canvas) return null;
      ensureCoreSprites();
      const sceneId = SCENES[params.sceneId] ? params.sceneId : 'home';
      const def = SCENES[sceneId];
      const worldW = def.cols * TILE;
      const worldH = def.rows * TILE;
      const st = params.state || {};
      const sky = skyState(st?.weather);
      const animTick = Number(params.animTick || 0);

      const cam = computeCamera(sceneId, params.cssW, params.cssH, params.focusX, params.focusY, params.smoothCam, params.zoomOverride);
      const HD_SCALE = 2;
      const targetW = cam.viewW * HD_SCALE;
      const targetH = cam.viewH * HD_SCALE;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return cam;
      if (typeof ctx.setTransform === 'function') ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.clearRect(0, 0, targetW, targetH);

      ctx.save();
      ctx.scale(HD_SCALE, HD_SCALE);
      ctx.translate(-cam.camX, -cam.camY);

      const useLayeredCozy = customImages.themeId === 'limezu_cozy' && Boolean(SCENE_LAYER_CONFIGS[sceneId]);
      const layeredScene = useLayeredCozy ? getLayeredSceneData(sceneId) : null;
      const hdImg = customImages.themeId === 'limezu_cozy' && !useLayeredCozy ? getHdSceneImage(sceneId) : null;
      const hasHdBackdrop = Boolean(layeredScene || hdImg || useLayeredCozy);
      if (layeredScene) {
        drawLayeredGround(ctx, layeredScene, worldW, worldH, sky, st, animTick, sceneId);
      } else if (useLayeredCozy) {
        px(ctx, 0, 0, worldW, worldH, '#231913');
      } else if (hdImg) {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(hdImg, 0, 0, worldW, worldH);
        ctx.restore();
      } else {
        const bg = getOrBakeGround(sceneId, sky, st);
        if (bg) ctx.drawImage(bg, 0, 0);
      }

      // Dynamic Auto-Tile Sandbox Ground Layer (roads, boardwalks, flowers, ponds!)
      if (sceneId === 'sandbox' && st?.sandbox) {
        drawSandboxAutoTiles(ctx, st.sandbox);
      }
      // V6 Cozy Pixel Live Water (Waterfall, Creek, South Bay, West Peninsula Ring, Sandbox Lake & Lotus Pond)
      if (layeredScene) {
        drawLiveWaterEffects(ctx, sceneId, layeredScene, sky, st, animTick);
      }
      // Route A: 3-tier organic rain puddles + localized night lamp reflections (drawn strictly under Y-sort props & characters!)
      drawOutdoorRainPuddles(ctx, sceneId, sky, st, animTick);

      // Y-sorted renderables: layered HD props (buildings/trees/fountain) + fallback trees + sandbox fences/structures + live Plot Archetypes + Player + NPC + Neighbors!
      const renderables = [];
      if (layeredScene) {
        pushSceneLayerProps(ctx, layeredScene, renderables, sceneId, sky, st, animTick);
      } else if (!hdImg && assets.serene?.complete) {
        const treeList = sceneId === 'town'
          ? TOWN_DECOR_TREES
          : (sceneId === 'sandbox' ? SANDBOX_DECOR_TREES : (sceneId === 'west_peninsula' ? PENINSULA_DECOR_TREES : []));
        for (const [tx, ty, kind] of treeList) {
          renderables.push({
            footY: ty * TILE + 30,
            draw: () => drawTownTree(ctx, assets.serene, tx, ty, kind),
          });
        }
      }

      if (sceneId === 'sandbox' && st?.sandbox) {
        const sbSnow = (st?.weather?.is_snow || String(st?.weather?.condition || '').toLowerCase() === 'snow')
          ? resolveWeatherIntensity(st.weather)
          : '';
        pushSandboxFencesRenderables(ctx, st.sandbox, renderables);
        for (const s of st.sandbox.structures || []) {
          pushSandboxStructureRenderable(ctx, s, animTick, renderables, sbSnow);
        }
      }

      const customObjs = Array.isArray(params.customObjects) ? params.customObjects : [];
      const dynLayout = sceneId !== 'home' ? resolveDynamicPlotLayout(customObjs, sceneId, st?.sandbox) : { byModId: {} };
      let modIdx = 0;
      for (const mod of customObjs) {
        if (!mod?.is_custom || mod.scene !== sceneId) continue;
        const slot = dynLayout.byModId[mod.object_id] || PLOT_METADATA[mod.location] || null;
        if (sceneId !== 'home' && drawLivePlotMod(ctx, mod, slot, st, animTick, renderables)) {
          modIdx += 1;
          continue;
        }
        const spot = slot?.standTile || def.locationSpots?.[mod.location] || def.defaultNpcTile;
        const mx = spot[0] * TILE + 8 + ((modIdx % 3) - 1) * 14;
        const my = spot[1] * TILE + 8;
        renderables.push({
          footY: my,
          draw: () => drawPixelModProp(ctx, mx, my, mod.sprite_tag || 'desk_toy', PALETTE_PRESET_HEX[mod.palette_preset]),
        });
        modIdx += 1;
      }

      const visitorVisible = Boolean(params.player && params.player.visible !== false);
      const visitorLanternOn = Boolean(visitorVisible && (sky.lightOn || sky.bucket === 'dusk' || sky.bucket === 'night' || st?.weather?.is_rain));
      let visitorFadeAlpha = 1;
      if (params.visitorFx && params.visitorFx.startedAt) {
        const dur = Math.max(200, Number(params.visitorFx.durationMs) || 600);
        const prog = Math.max(0, Math.min(1, (Date.now() - params.visitorFx.startedAt) / dur));
        if (params.visitorFx.phase === 'spawn') visitorFadeAlpha = Math.min(1, prog * 1.15);
        else if (params.visitorFx.phase === 'despawn') visitorFadeAlpha = Math.max(0, 1 - prog);
      }

      if (visitorVisible && Array.isArray(params.player.trail) && params.player.trail.length) {
        drawLanternTrail(ctx, params.player.trail);
      }

      const nowMs = Date.now();
      const playerSurface = visitorVisible ? getSurfaceAtPx(sceneId, params.player.x, params.player.y) : 'land';
      const npcSurface = (params.npc && params.npc.visible !== false) ? getSurfaceAtPx(sceneId, params.npc.x, params.npc.y) : 'land';
      const neighborActors = Array.isArray(params.neighbors) ? params.neighbors : [];
      if (visitorVisible) recordActorSurfaceMark(sceneId, 'player', params.player, playerSurface, nowMs, st);
      if (params.npc && params.npc.visible !== false) recordActorSurfaceMark(sceneId, 'npc', params.npc, npcSurface, nowMs, st);
      for (const nb of neighborActors) {
        if (!nb || nb.visible === false) continue;
        const nbSurf = getSurfaceAtPx(sceneId, nb.x, nb.y);
        recordActorSurfaceMark(sceneId, `nb:${nb.id || nb.name || 'n'}`, nb, nbSurf, nowMs, st);
      }
      drawSurfaceMarks(ctx, sceneId, nowMs);

      // Phase 2 ambient warm pulsing glow ring under chatting theater participants (non-intrusive visual cue!)
      const activeTh = st?.active_theater;
      const thLiveHere = Boolean(
        activeTh && activeTh.active && String(activeTh.scene || 'town') === sceneId
        && (nowMs / 1000) < Number(activeTh.expires_ts || (nowMs / 1000 + 30)),
      );
      if (thLiveHere) {
        const thSet = new Set(Array.isArray(activeTh.participants) ? activeTh.participants : []);
        const pulse = 0.5 + 0.5 * Math.sin(animTick * 0.16);
        const drawChatHalo = (ax, ay) => {
          drawWarmLightHalo(ctx, ax, ay - 2, Math.round(18 + pulse * 4), 0.22 + pulse * 0.10, 'rgba(251, 191, 36, 0.45)');
          ctx.save();
          ctx.strokeStyle = `rgba(253, 224, 71, ${(0.34 + pulse * 0.28).toFixed(2)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.ellipse(Math.round(ax), Math.round(ay + 1), Math.round(10 + pulse * 2.5), Math.round(4.5 + pulse * 1.1), 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        };
        if (params.npc && params.npc.visible !== false && (!thSet.size || thSet.has('deepseek'))) {
          drawChatHalo(params.npc.x, params.npc.y);
        }
        for (const nb of neighborActors) {
          if (nb && nb.visible !== false && (nb.inTheater || thSet.has(nb.id))) {
            drawChatHalo(nb.x, nb.y);
          }
        }
      }

      const actorScale = Number(def.actorScale) > 0 ? Number(def.actorScale) : 1.0;
      const tagShiftY = Math.round((actorScale - 1) * 3);

      if (visitorVisible) {
        renderables.push({
          footY: params.player.y,
          draw: () => drawLimeZuCharacter(ctx, params.player, false, animTick, {
            lanternOn: visitorLanternOn,
            fadeAlpha: visitorFadeAlpha,
            surface: playerSurface,
            actorScale,
            skipNametag: true,
          }),
        });
      }
      if (params.npc && params.npc.visible !== false) {
        renderables.push({
          footY: params.npc.y,
          draw: () => drawLimeZuCharacter(ctx, params.npc, true, animTick, { surface: npcSurface, actorScale, skipNametag: true }),
        });
      }
      for (const nb of neighborActors) {
        if (!nb || nb.visible === false) continue;
        const nbSurf = getSurfaceAtPx(sceneId, nb.x, nb.y);
        renderables.push({
          footY: nb.y,
          draw: () => drawLimeZuCharacter(ctx, nb, true, animTick, { tagBg: nb.tagBg, surface: nbSurf, actorScale, skipNametag: true }),
        });
      }

      // Phase 3: Cozy snack platter on home coffee table during fullscreen media watching
      const desktopVisual = params.desktopVisual && typeof params.desktopVisual === 'object' ? params.desktopVisual : null;
      if (sceneId === 'home' && desktopVisual?.watchingMedia) {
        renderables.push({
          footY: 393,
          draw: () => drawMediaSnackPlatter(ctx, 264, 362, animTick),
        });
      }
      // Phase 3: Clickable offline "while you were away" traces (max 2 active)
      if (desktopVisual && Array.isArray(desktopVisual.offlineTraces)) {
        for (const tr of desktopVisual.offlineTraces) {
          if (!tr || tr.scene !== sceneId) continue;
          const isHovered = Boolean(params.hoverOfflineTrace && params.hoverOfflineTrace.id === tr.id);
          renderables.push({
            footY: Number(tr.footY) || tr.y + 4,
            draw: () => drawOfflineTraceProp(ctx, tr, animTick, isHovered),
          });
        }
      }

      renderables.sort((a, b) => a.footY - b.footY);
      for (const item of renderables) item.draw();

      // Independent post-Y-sort nametag UI pass so furniture never slices character names!
      if (visitorVisible && visitorFadeAlpha > 0.25) {
        const py = playerSurface === 'deep_water' ? Math.round(params.player.y - 3) : Math.round(params.player.y + tagShiftY);
        drawNametag(ctx, Math.round(params.player.x), py, params.player.label || '萤光旅人', 'rgba(14, 72, 92, 0.78)');
      }
      if (params.npc && params.npc.visible !== false) {
        const ny = npcSurface === 'deep_water' ? Math.round(params.npc.y - 3) : Math.round(params.npc.y + tagShiftY);
        drawNametag(ctx, Math.round(params.npc.x), ny, params.npc.label || 'TA', 'rgba(30, 92, 114, 0.84)');
      }
      for (const nb of neighborActors) {
        if (!nb || nb.visible === false) continue;
        const nbSurf = getSurfaceAtPx(sceneId, nb.x, nb.y);
        const by = nbSurf === 'deep_water' ? Math.round(nb.y - 3) : Math.round(nb.y + tagShiftY);
        drawNametag(ctx, Math.round(nb.x), by, nb.label || nb.name || nb.id, nb.tagBg || 'rgba(30, 92, 114, 0.84)');
      }

      if (params.visitorFx) {
        drawLanternVisitorFx(ctx, params.visitorFx, animTick);
      }

      // Dynamic weather particles, fireplace flames, sunbeams, 4-period lighting & warm lamp glows!
      renderDynamicWeatherAndFurniture(ctx, sceneId, sky, st, animTick, worldW, worldH, hasHdBackdrop);

      // Phase 3: Laptop low-battery subtle apartment dim veil (<20% unplugged; clears immediately on plug-in)
      if (sceneId === 'home' && desktopVisual && Number(desktopVisual.dimLevel) > 0) {
        const dimAlpha = Math.max(0, Math.min(0.42, Number(desktopVisual.dimLevel)));
        ctx.save();
        ctx.fillStyle = `rgba(12, 16, 30, ${dimAlpha.toFixed(3)})`;
        ctx.fillRect(0, 0, worldW, worldH);
        ctx.restore();
      }

      // Pure Town Rooftop Occupant Badges & Glowing Warm Windows (see at a glance who's inside each shop/home!)
      if (sceneId === 'town') {
        drawRooftopOccupantBadges(ctx, st, params.npc, neighborActors, animTick);
      }

      // Warm golden hand-lantern light pool around the Lantern Visitor at dusk/night/rain!
      if (visitorLanternOn && visitorFadeAlpha > 0.15) {
        const lOffX = params.player.facing === 'left' ? -10 : 8;
        drawWarmLightHalo(
          ctx,
          params.player.x + lOffX,
          params.player.y - 10,
          36,
          0.34 * visitorFadeAlpha,
          'rgba(255, 214, 118, 0.44)',
        );
      }

      // Sandbox Build Mode Overlay: subtle buildable border + live Green/Red Placement Ghost!
      if (sceneId === 'sandbox' && params.buildMode) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(
          SANDBOX_BOUNDS.x0 * TILE + 0.5,
          SANDBOX_BOUNDS.y0 * TILE + 0.5,
          (SANDBOX_BOUNDS.x1 - SANDBOX_BOUNDS.x0 + 1) * TILE - 1,
          (SANDBOX_BOUNDS.y1 - SANDBOX_BOUNDS.y0 + 1) * TILE - 1,
        );
        const ghost = params.buildGhost;
        if (ghost && Number.isFinite(ghost.tx) && Number.isFinite(ghost.ty)) {
          const gw = Math.max(1, Number(ghost.w || 1));
          const gh = Math.max(1, Number(ghost.h || 1));
          ctx.setLineDash([]);
          ctx.fillStyle = ghost.valid ? 'rgba(52, 211, 153, 0.30)' : 'rgba(248, 113, 113, 0.36)';
          ctx.fillRect(ghost.tx * TILE, ghost.ty * TILE, gw * TILE, gh * TILE);
          if (ghost.blueprint) {
            drawSandboxBlueprintSprite(
              ctx,
              ghost.blueprint,
              ghost.tx * TILE,
              ghost.ty * TILE,
              gw * TILE,
              gh * TILE,
              Boolean(ghost.flipX),
              Number(ghost.rot || 0),
              animTick,
              true,
            );
          }
          ctx.strokeStyle = ghost.valid ? '#34d399' : '#f87171';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(ghost.tx * TILE + 0.5, ghost.ty * TILE + 0.5, gw * TILE - 1, gh * TILE - 1);
        }
        ctx.restore();
      } else if (params.hoverNpc && params.npc && params.npc.visible !== false) {
        ctx.save();
        ctx.strokeStyle = '#5bb5cf';
        ctx.lineWidth = 1.5;
        const hw = Math.round(20 * actorScale);
        const hh = Math.round(32 * actorScale);
        ctx.strokeRect(Math.round(params.npc.x - hw / 2), Math.round(params.npc.y - hh + 4 * actorScale), hw, hh);
        ctx.restore();
      } else if (params.hoverNeighbor && params.hoverNeighbor.visible !== false) {
        ctx.save();
        ctx.strokeStyle = params.hoverNeighbor.accent || '#fbbf24';
        ctx.lineWidth = 1.5;
        const hw = Math.round(20 * actorScale);
        const hh = Math.round(32 * actorScale);
        ctx.strokeRect(Math.round(params.hoverNeighbor.x - hw / 2), Math.round(params.hoverNeighbor.y - hh + 4 * actorScale), hw, hh);
        ctx.restore();
      } else if (params.hoverObj) {
        const o = params.hoverObj;
        ctx.save();
        ctx.strokeStyle = o.portalTo ? '#fbbf24' : (o.plotId || o.structureId ? '#34d399' : '#5bb5cf');
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 2]);
        ctx.strokeRect(o.tx * TILE + 1, o.ty * TILE + 1, o.w * TILE - 2, o.h * TILE - 2);
        ctx.restore();
      }

      // Phase 3: Celebration FX (pixel fireworks + hot tea glint, or late-night emerald lamp glow)
      drawCelebrationFx(ctx, Date.now(), sceneId);

      // Minimalist 1.8s idle/presence icon emotes (only when actor isn't speaking a full bubble)
      if (params.npc?.visible !== false && params.npc?.iconEmote && !params.npc?.bubbleText) {
        drawIconEmote(ctx, params.npc.x, params.npc.y, params.npc.iconEmote, params.npc.iconEmoteBornAt, params.npc.iconEmoteExpiresAt, nowMs, actorScale);
      }
      for (const nb of neighborActors) {
        if (nb && nb.visible !== false && nb.iconEmote && !nb.bubbleText) {
          drawIconEmote(ctx, nb.x, nb.y, nb.iconEmote, nb.iconEmoteBornAt, nb.iconEmoteExpiresAt, nowMs, actorScale);
        }
      }

      // Auto-expiring speech bubbles clamped strictly to visible camera viewport (no left/right clipping!)
      const bubbleBounds = {
        minX: cam.camX,
        maxX: cam.camX + cam.viewW,
        minY: cam.camY,
        actorScale,
      };
      if (params.showBubble && params.npc?.visible !== false && params.npc?.bubbleText) {
        drawSpeechBubble(ctx, params.npc.x, params.npc.y, params.npc.bubbleText, worldW, bubbleBounds);
      }
      if (params.showBubble) {
        for (const nb of neighborActors) {
          if (nb && nb.visible !== false && nb.bubbleText) {
            drawSpeechBubble(ctx, nb.x, nb.y, nb.bubbleText, worldW, bubbleBounds);
          }
        }
      }
      if (params.showBubble && visitorVisible && params.player?.bubbleText) {
        drawSpeechBubble(ctx, params.player.x, params.player.y, params.player.bubbleText, worldW, bubbleBounds);
      }

      ctx.restore();

      // Cinematic 650ms Doorway Entrance / Scene Transition Curtain (in HD_SCALE world space)
      if (transition) {
        ctx.save();
        ctx.scale(HD_SCALE, HD_SCALE);
        const elapsed = Date.now() - transition.startedAt;
        const t = Math.min(1, elapsed / transition.durationMs);
        if (t >= 0.45 && !transition.swapped) {
          transition.swapped = true;
          transition.onSwap?.();
        }
        const cover = t < 0.45 ? (t / 0.45) : (1 - (t - 0.45) / 0.55);
        const alpha = Math.min(0.95, Math.max(0, cover * 1.15));
        const halfW = Math.ceil((cam.viewW / 2) * Math.min(1, cover * 1.15));
        ctx.fillStyle = `rgba(20, 18, 18, ${alpha.toFixed(3)})`;
        ctx.fillRect(0, 0, halfW, cam.viewH);
        ctx.fillRect(cam.viewW - halfW, 0, halfW, cam.viewH);
        if (alpha > 0.35) {
          ctx.fillStyle = `rgba(255, 248, 232, ${Math.min(1, alpha).toFixed(2)})`;
          ctx.font = 'bold 11px "Segoe UI", "Microsoft YaHei", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(transition.bannerTitle, cam.viewW / 2, cam.viewH / 2 - 7);
          if (transition.bannerSub) {
            ctx.fillStyle = `rgba(186, 230, 253, ${Math.min(0.92, alpha).toFixed(2)})`;
            ctx.font = '9px "Segoe UI", "Microsoft YaHei", sans-serif';
            ctx.fillText(transition.bannerSub, cam.viewW / 2, cam.viewH / 2 + 9);
          }
        }
        ctx.restore();
        if (t >= 1) transition = null;
      }

      return cam;
    }

    function drawMediaSnackPlatter(ctx, cx, cy, animTick) {
      const x = Math.round(cx);
      const y = Math.round(cy);
      // Warm wooden snack tray
      px(ctx, x - 11, y - 3, 22, 8, '#5c361d');
      px(ctx, x - 10, y - 2, 20, 6, '#9a6134');
      px(ctx, x - 9, y - 1, 18, 4, '#b87b46');
      // Striped popcorn bucket (left side)
      px(ctx, x - 8, y - 8, 7, 7, '#fef3c7');
      px(ctx, x - 7, y - 8, 2, 7, '#dc2626');
      px(ctx, x - 3, y - 8, 2, 7, '#dc2626');
      px(ctx, x - 9, y - 10, 9, 3, '#fde68a');
      px(ctx, x - 7, y - 11, 5, 2, '#fffbeb');
      // Warm cocoa mug (right side) + gentle rising steam speck
      px(ctx, x + 2, y - 7, 6, 6, '#f8fafc');
      px(ctx, x + 3, y - 6, 4, 2, '#92400e');
      px(ctx, x + 8, y - 6, 2, 4, '#cbd5e1');
      const steamShift = Math.round(Math.sin(animTick * 0.14) * 1.5);
      px(ctx, x + 4 + steamShift, y - 10 - (animTick % 3), 1, 2, 'rgba(255, 251, 235, 0.72)');
    }

    function drawOfflineTraceProp(ctx, trace, animTick, hovered) {
      const x = Math.round(Number(trace.x) || 0);
      const y = Math.round(Number(trace.y) || 0);
      const pulse = 0.5 + 0.5 * Math.sin(animTick * 0.16);
      drawWarmLightHalo(ctx, x, y - 2, Math.round(13 + pulse * 3), 0.24 + pulse * 0.14, 'rgba(253, 224, 71, 0.52)');
      if (trace.kind === 'milktea') {
        px(ctx, x - 4, y - 8, 8, 10, '#f5d0a9');
        px(ctx, x - 3, y - 4, 6, 5, '#d99a6c');
        px(ctx, x - 3, y - 1, 2, 2, '#3b2416');
        px(ctx, x + 1, y - 1, 2, 2, '#3b2416');
        px(ctx, x - 5, y - 9, 10, 2, '#fffbeb');
        px(ctx, x + 1, y - 13, 2, 5, '#ef4444');
      } else if (trace.kind === 'bottle') {
        px(ctx, x - 3, y - 6, 6, 8, 'rgba(125, 211, 252, 0.88)');
        px(ctx, x - 2, y - 9, 4, 3, 'rgba(186, 230, 253, 0.92)');
        px(ctx, x - 1, y - 11, 2, 2, '#b45309');
        px(ctx, x - 1, y - 4, 3, 4, '#fef3c7');
      } else if (trace.kind === 'vinyl') {
        px(ctx, x - 6, y - 6, 9, 9, '#f59e0b');
        px(ctx, x - 5, y - 5, 7, 7, '#7c2d12');
        px(ctx, x + 1, y - 5, 5, 7, '#1e293b');
        px(ctx, x + 2, y - 2, 2, 2, '#ef4444');
      } else if (trace.kind === 'bookmark') {
        px(ctx, x - 3, y - 8, 6, 10, '#1d4ed8');
        px(ctx, x - 2, y - 7, 4, 7, '#3b82f6');
        px(ctx, x - 1, y + 1, 2, 3, '#facc15');
      } else {
        // Folded stationery note
        px(ctx, x - 5, y - 5, 10, 8, '#fef9c3');
        px(ctx, x - 4, y - 3, 8, 1, '#94a3b8');
        px(ctx, x - 4, y - 1, 6, 1, '#94a3b8');
        px(ctx, x + 2, y - 6, 3, 3, '#38bdf8');
      }
      // Subtle bobbing star glint above clickable trace
      const starY = y - 14 - Math.round(pulse * 2);
      px(ctx, x, starY - 1, 1, 3, '#fef08a');
      px(ctx, x - 1, starY, 3, 1, '#fef08a');
      if (hovered) {
        ctx.save();
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(x - 9.5, y - 13.5, 19, 19);
        ctx.restore();
      }
    }

    function renderMinimap(mapCanvas, params) {
      if (!mapCanvas) return;
      const sceneId = SCENES[params?.sceneId] && params.sceneId !== 'home' ? params.sceneId : 'town';
      const def = SCENES[sceneId];
      const scale = sceneId === 'west_peninsula' ? 4 : (sceneId === 'sandbox' ? 2 : 3);
      const W = def.cols * scale;
      const H = def.rows * scale;
      if (mapCanvas.width !== W || mapCanvas.height !== H) {
        mapCanvas.width = W;
        mapCanvas.height = H;
      }
      const mctx = mapCanvas.getContext('2d');
      if (!mctx) return;
      mctx.imageSmoothingEnabled = false;

      const sb = params?.state?.sandbox || {};
      const customObjs = Array.isArray(params?.customObjects) ? params.customObjects : [];

      // Terrain straight from the scene data, so the minimap can never drift
      // away from the collision grid again.
      const water = new Set();
      for (const [wy, wx0, wx1] of def.waterSpans || []) {
        for (let x = Math.max(0, wx0); x <= Math.min(def.cols - 1, wx1); x += 1) water.add(`${x},${wy}`);
      }
      const deck = new Set();
      for (const [dx, dy, dw, dh] of def.deckRects || []) {
        for (let y = dy; y < dy + dh; y += 1) {
          for (let x = dx; x < dx + dw; x += 1) deck.add(`${x},${y}`);
        }
      }
      const land = new Set();
      for (const [ly, lx0, lx1] of def.landSpans || []) {
        for (let x = Math.max(0, lx0); x <= Math.min(def.cols - 1, lx1); x += 1) land.add(`${x},${ly}`);
      }
      const deep = SURFACE_MAPS[sceneId]?.deep || new Set();
      const shallow = SURFACE_MAPS[sceneId]?.shallow || new Set();
      const sand = SURFACE_MAPS[sceneId]?.sand || new Set();
      const walkGrid = getWalkGrid(sceneId, params?.state, customObjs);

      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          const key = `${tx},${ty}`;
          let col = '#6fb25d';
          if (deck.has(key)) col = '#9c6638';
          else if (deep.has(key) && walkGrid[ty]?.[tx] === 1) col = '#2fa4d6';
          else if (shallow.has(key) && walkGrid[ty]?.[tx] === 1) col = '#7ddff5';
          else if (sand.has(key) && walkGrid[ty]?.[tx] === 1) col = '#e7c888';
          else if (water.has(key)) col = '#4ea6e0';
          else if (!walkGrid[ty] || walkGrid[ty][tx] !== 1) col = def.landSpans && !land.has(key) ? '#4ea6e0' : '#6f665d';
          if (sceneId === 'sandbox') {
            const t = sb?.tiles?.[key];
            if (t === 'dirt') col = '#cfa468';
            else if (t === 'cobble') col = '#cbd5e1';
            else if (t === 'wood') col = '#b87c44';
            else if (t === 'flower') col = '#f472b6';
            else if (t === 'pond') col = '#38bdf8';
          }
          mctx.fillStyle = col;
          mctx.fillRect(tx * scale, ty * scale, scale, scale);
        }
      }

      for (const o of def.objects || []) {
        mctx.fillStyle = o.portalTo ? '#f59e0b' : (o.plotId ? '#34d399' : '#dc2626');
        mctx.fillRect(o.tx * scale, o.ty * scale, o.w * scale, o.h * scale);
      }

      if (sceneId === 'sandbox') {
        for (const s of sb?.structures || []) {
          mctx.fillStyle = '#f59e0b';
          mctx.fillRect(s.tx * scale, s.ty * scale, s.w * scale, s.h * scale);
        }
        const sbLayout = resolveDynamicPlotLayout(customObjs, 'sandbox', sb);
        for (const dyn of sbLayout.dynamicObjects) {
          mctx.fillStyle = 'rgba(52, 211, 153, 0.72)';
          mctx.fillRect(dyn.tx * scale, dyn.ty * scale, dyn.w * scale, dyn.h * scale);
        }
      } else if (sceneId === 'west_peninsula') {
        mctx.fillStyle = '#ef4444';
        mctx.fillRect(6 * scale, 4 * scale, 5 * scale, 6 * scale);
        mctx.fillStyle = '#b45309';
        mctx.fillRect(15 * scale, 5 * scale, 7 * scale, 5 * scale);
        mctx.fillStyle = '#fb7185';
        mctx.fillRect(16 * scale, 14 * scale, 5 * scale, 4 * scale);
      }

      // Live Camera Viewport Box
      const cam = params?.camera;
      if (cam && cam.worldW && cam.worldH) {
        mctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
        mctx.lineWidth = 1;
        mctx.strokeRect(
          Math.round((cam.camX / TILE) * scale) + 0.5,
          Math.round((cam.camY / TILE) * scale) + 0.5,
          Math.round((cam.viewW / TILE) * scale),
          Math.round((cam.viewH / TILE) * scale),
        );
      }

      // Neighbor Dots (Claude amber, Qwen blue, Grok crimson)
      if (Array.isArray(params?.neighbors)) {
        for (const nb of params.neighbors) {
          if (!nb || nb.visible === false) continue;
          const bx = Math.round((nb.x / TILE) * scale);
          const by = Math.round((nb.y / TILE) * scale);
          mctx.fillStyle = '#0f172a';
          mctx.fillRect(bx - 2, by - 2, 5, 5);
          mctx.fillStyle = nb.accent || '#f59e0b';
          mctx.fillRect(bx - 1, by - 1, 3, 3);
        }
      }
      // NPC & Player Dots
      if (params?.npc && params.npc.visible !== false) {
        const nx = Math.round((params.npc.x / TILE) * scale);
        const ny = Math.round((params.npc.y / TILE) * scale);
        mctx.fillStyle = '#0f172a';
        mctx.fillRect(nx - 3, ny - 3, 6, 6);
        mctx.fillStyle = '#38bdf8';
        mctx.fillRect(nx - 2, ny - 2, 4, 4);
      }
      if (params?.player && params.player.visible !== false) {
        const px0 = Math.round((params.player.x / TILE) * scale);
        const py0 = Math.round((params.player.y / TILE) * scale);
        mctx.fillStyle = '#0f172a';
        mctx.fillRect(px0 - 3, py0 - 3, 6, 6);
        mctx.fillStyle = '#fde047';
        mctx.fillRect(px0 - 2, py0 - 2, 4, 4);
      }
    }

    function resolveEffectiveCompanionScene(st, fallback = 'home') {
      const rawScene = SCENES[st?.scene] ? st.scene : (SCENES[fallback] ? fallback : 'home');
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

    function resolveSmartTrackerTarget(fallbackScene, npc, state, customObjects) {
      const theater = state?.active_theater;
      if (theater && theater.active && theater.location) {
        const thScene = SCENES[theater.scene] ? theater.scene : (SCENES[fallbackScene] ? fallbackScene : 'town');
        const spot = tileCenterPx(resolveSpotForLocation(thScene, theater.location, customObjects, state));
        return {
          sceneId: thScene,
          x: spot.x,
          y: spot.y,
          mode: 'theater',
          badge: '🍵 茶话会直播',
        };
      }
      const npcScene = resolveEffectiveCompanionScene(state, fallbackScene);
      const effLoc = (npcScene === 'teashop' && String(state?.location || '') === 'town:cafe')
        ? 'teashop:booths'
        : ((npcScene === 'library' && String(state?.location || '') === 'town:bookstore')
          ? 'library:reading_desk'
          : ((npcScene === 'vinyl_room' && String(state?.location || '') === 'town:vinyl_kiosk')
            ? 'vinyl:lounge'
            : state?.location));
      const liveCoords = npc && Number.isFinite(npc.x) && Number.isFinite(npc.y) && npc.scene === npcScene;
      const pos = liveCoords
        ? { x: npc.x, y: npc.y }
        : tileCenterPx(resolveSpotForLocation(npcScene, effLoc, customObjects, state));
      let badge = '';
      if (npc?.onPhone) badge = '📱 回消息中';
      else if (state?.work?.active) badge = '⚡ 工坊协作';
      else if (state?.focus_session?.active) badge = '🌱 专注种花';
      return {
        sceneId: npcScene,
        x: pos.x,
        y: pos.y,
        mode: 'companion',
        badge,
      };
    }

    function renderMiniTerrarium(miniCanvas, params) {
      if (!miniCanvas) return;
      ensureCoreSprites();
      const st = params.state || {};
      const customObjs = Array.isArray(params.customObjects) ? params.customObjects : [];
      const tracker = resolveSmartTrackerTarget(params.sceneId, params.npc, st, customObjs);
      const sceneId = tracker.sceneId;
      const def = SCENES[sceneId];
      const worldW = def.cols * TILE;
      const worldH = def.rows * TILE;
      const sky = skyState(st?.weather);
      const animTick = Number(params.animTick || 0);
      const focusX = Number.isFinite(params.focusX) ? params.focusX : tracker.x;
      const focusY = Number.isFinite(params.focusY) ? params.focusY : tracker.y;

      const mctx = miniCanvas.getContext('2d', { alpha: false }) || miniCanvas.getContext('2d');
      if (!mctx) return;
      // 1x native pixel buffer (260x130) cuts GPU canvas surface VRAM by 75% while keeping pixel art crisp.
      const MINI_HD = 1;
      if (miniCanvas.width !== MINI_W * MINI_HD || miniCanvas.height !== MINI_H * MINI_HD) {
        miniCanvas.width = MINI_W * MINI_HD;
        miniCanvas.height = MINI_H * MINI_HD;
      }
      if (typeof mctx.setTransform === 'function') mctx.setTransform(1, 0, 0, 1, 0, 0);
      mctx.imageSmoothingEnabled = false;
      mctx.fillStyle = '#241a13';
      mctx.fillRect(0, 0, MINI_W * MINI_HD, MINI_H * MINI_HD);

      const rawCamX = params.smoothCam && Number.isFinite(params.smoothCam.x) ? params.smoothCam.x : (focusX - MINI_W / 2);
      const rawCamY = params.smoothCam && Number.isFinite(params.smoothCam.y) ? params.smoothCam.y : (focusY - MINI_H * 0.58);
      const camX = Math.max(0, Math.min(worldW - MINI_W, Math.round(rawCamX)));
      const camY = Math.max(0, Math.min(worldH - MINI_H, Math.round(rawCamY)));

      mctx.save();
      mctx.scale(MINI_HD, MINI_HD);
      mctx.save();
      mctx.translate(-camX, -camY);
      const useMiniLayered = customImages.themeId === 'limezu_cozy' && Boolean(SCENE_LAYER_CONFIGS[sceneId]);
      const miniLayered = useMiniLayered ? getLayeredSceneData(sceneId) : null;
      const miniHdImg = customImages.themeId === 'limezu_cozy' && !useMiniLayered ? getHdSceneImage(sceneId) : null;
      const miniHasHd = Boolean(miniLayered || miniHdImg || useMiniLayered);
      if (miniLayered) {
        drawLayeredGround(mctx, miniLayered, worldW, worldH, sky, st, animTick, sceneId);
      } else if (useMiniLayered) {
        px(mctx, camX, camY, MINI_W, MINI_H, '#241a13');
      } else if (miniHdImg) {
        mctx.save();
        mctx.imageSmoothingEnabled = true;
        mctx.imageSmoothingQuality = 'high';
        mctx.drawImage(miniHdImg, 0, 0, worldW, worldH);
        mctx.restore();
      } else {
        const bg = getOrBakeGround(sceneId, sky, st);
        if (bg) mctx.drawImage(bg, 0, 0);
      }
      if (sceneId === 'sandbox' && st?.sandbox) {
        drawSandboxAutoTiles(mctx, st.sandbox);
      }
      if (miniLayered) {
        drawLiveWaterEffects(mctx, sceneId, miniLayered, sky, st, animTick);
      }
      drawOutdoorRainPuddles(mctx, sceneId, sky, st, animTick);

      const miniRenderables = [];
      if (miniLayered) {
        pushSceneLayerProps(mctx, miniLayered, miniRenderables, sceneId, sky, st, animTick);
      } else if (!miniHdImg && assets.serene?.complete) {
        const treeList = sceneId === 'town'
          ? TOWN_DECOR_TREES
          : (sceneId === 'sandbox' ? SANDBOX_DECOR_TREES : (sceneId === 'west_peninsula' ? PENINSULA_DECOR_TREES : []));
        for (const [tx, ty, kind] of treeList) {
          miniRenderables.push({
            footY: ty * TILE + 30,
            draw: () => drawTownTree(mctx, assets.serene, tx, ty, kind),
          });
        }
      }
      if (sceneId === 'sandbox' && st?.sandbox) {
        const miniSbSnow = (st?.weather?.is_snow || String(st?.weather?.condition || '').toLowerCase() === 'snow')
          ? resolveWeatherIntensity(st.weather)
          : '';
        pushSandboxFencesRenderables(mctx, st.sandbox, miniRenderables);
        for (const s of st.sandbox.structures || []) {
          pushSandboxStructureRenderable(mctx, s, animTick, miniRenderables, miniSbSnow);
        }
      }
      if (sceneId !== 'home' && customObjs.length) {
        const dynLayout = resolveDynamicPlotLayout(customObjs, sceneId, st?.sandbox);
        for (const mod of customObjs) {
          if (!mod?.is_custom || mod.scene !== sceneId) continue;
          const slot = dynLayout.byModId[mod.object_id] || PLOT_METADATA[mod.location] || null;
          drawLivePlotMod(mctx, mod, slot, st, animTick, miniRenderables);
        }
      }
      const miniNowMs = Date.now();
      const npcActor = params.npc ? { ...params.npc, x: tracker.mode === 'companion' ? focusX : (params.npc.x ?? focusX), y: tracker.mode === 'companion' ? focusY : (params.npc.y ?? focusY) } : null;
      const miniNeighbors = Array.isArray(params.neighbors)
        ? params.neighbors.filter((nb) => nb && nb.visible !== false && nb.scene === sceneId)
        : [];
      const miniActorScale = Number(def.actorScale) > 0 ? Number(def.actorScale) : 1.0;
      const miniTagShiftY = Math.round((miniActorScale - 1) * 3);
      drawSurfaceMarks(mctx, sceneId, miniNowMs);
      if (npcActor && (tracker.mode === 'companion' || npcActor.scene === sceneId)) {
        const npcSurf = getSurfaceAtPx(sceneId, npcActor.x, npcActor.y);
        miniRenderables.push({
          footY: npcActor.y,
          draw: () => drawLimeZuCharacter(mctx, npcActor, true, animTick, { surface: npcSurf, actorScale: miniActorScale, skipNametag: true }),
        });
      }
      for (const nb of miniNeighbors) {
        const nbSurf = getSurfaceAtPx(sceneId, nb.x, nb.y);
        miniRenderables.push({
          footY: nb.y,
          draw: () => drawLimeZuCharacter(mctx, nb, true, animTick, { tagBg: nb.tagBg, surface: nbSurf, actorScale: miniActorScale, skipNametag: true }),
        });
      }
      const miniDesktopVisual = params.desktopVisual && typeof params.desktopVisual === 'object' ? params.desktopVisual : null;
      if (sceneId === 'home' && miniDesktopVisual?.watchingMedia) {
        miniRenderables.push({
          footY: 393,
          draw: () => drawMediaSnackPlatter(mctx, 264, 362, animTick),
        });
      }
      if (miniDesktopVisual && Array.isArray(miniDesktopVisual.offlineTraces)) {
        for (const tr of miniDesktopVisual.offlineTraces) {
          if (!tr || tr.scene !== sceneId) continue;
          miniRenderables.push({
            footY: Number(tr.footY) || tr.y + 4,
            draw: () => drawOfflineTraceProp(mctx, tr, animTick, false),
          });
        }
      }
      miniRenderables.sort((a, b) => a.footY - b.footY);
      for (const item of miniRenderables) item.draw();

      if (npcActor && (tracker.mode === 'companion' || npcActor.scene === sceneId)) {
        const npcSurf = getSurfaceAtPx(sceneId, npcActor.x, npcActor.y);
        const ny = npcSurf === 'deep_water' ? Math.round(npcActor.y - 3) : Math.round(npcActor.y + miniTagShiftY);
        drawNametag(mctx, Math.round(npcActor.x), ny, npcActor.label || 'TA', 'rgba(30, 92, 114, 0.84)');
      }
      for (const nb of miniNeighbors) {
        const nbSurf = getSurfaceAtPx(sceneId, nb.x, nb.y);
        const by = nbSurf === 'deep_water' ? Math.round(nb.y - 3) : Math.round(nb.y + miniTagShiftY);
        drawNametag(mctx, Math.round(nb.x), by, nb.label || nb.name || nb.id, nb.tagBg || 'rgba(30, 92, 114, 0.84)');
      }

      renderDynamicWeatherAndFurniture(mctx, sceneId, sky, st, animTick, worldW, worldH, miniHasHd);
      if (sceneId === 'home' && miniDesktopVisual && Number(miniDesktopVisual.dimLevel) > 0) {
        const dimAlpha = Math.max(0, Math.min(0.42, Number(miniDesktopVisual.dimLevel)));
        mctx.save();
        mctx.fillStyle = `rgba(12, 16, 30, ${dimAlpha.toFixed(3)})`;
        mctx.fillRect(0, 0, worldW, worldH);
        mctx.restore();
      }

      if (npcActor && (tracker.mode === 'companion' || npcActor.scene === sceneId) && npcActor.iconEmote && !npcActor.bubbleText) {
        drawIconEmote(mctx, npcActor.x, npcActor.y, npcActor.iconEmote, npcActor.iconEmoteBornAt, npcActor.iconEmoteExpiresAt, miniNowMs, miniActorScale);
      }
      for (const nb of miniNeighbors) {
        if (nb.iconEmote && !nb.bubbleText) {
          drawIconEmote(mctx, nb.x, nb.y, nb.iconEmote, nb.iconEmoteBornAt, nb.iconEmoteExpiresAt, miniNowMs, miniActorScale);
        }
      }

      // Compact clamped mini speech bubble inside the 260×130 tracking window (prioritizes active theater speaker!)
      const speakingNeighbor = miniNeighbors.find((nb) => nb.bubbleText);
      const speakerActor = (tracker.mode === 'theater' && speakingNeighbor)
        ? speakingNeighbor
        : (npcActor?.bubbleText ? npcActor : speakingNeighbor || null);
      const miniText = String(speakerActor?.bubbleText || '').trim();
      if (miniText && speakerActor) {
        const clipped = miniText.length > 16 ? `${miniText.slice(0, 15)}…` : miniText;
        mctx.save();
        mctx.font = 'bold 8px "Segoe UI", "Microsoft YaHei", sans-serif';
        const tw = Math.ceil(mctx.measureText(clipped).width);
        const boxW = Math.min(MINI_W - 12, Math.max(42, tw + 10));
        const boxH = 14;
        const bx = Math.max(camX + 6, Math.min(camX + MINI_W - boxW - 6, Math.round(speakerActor.x - boxW / 2)));
        const by = Math.max(camY + 6, Math.round(speakerActor.y - Math.round(30 * miniActorScale) - 12));
        px(mctx, bx - 1, by, boxW + 2, boxH, '#2c221d');
        px(mctx, bx, by - 1, boxW, boxH + 2, '#2c221d');
        px(mctx, bx, by, boxW, boxH, '#fffdf7');
        px(mctx, bx, by + boxH - 2, boxW, 2, '#eadbc2');
        mctx.fillStyle = '#2b211a';
        mctx.textAlign = 'center';
        mctx.textBaseline = 'middle';
        mctx.fillText(clipped, bx + boxW / 2, by + boxH / 2);
        mctx.restore();
      }
      drawCelebrationFx(mctx, Date.now(), tracker.sceneId);
      mctx.restore();

      // Subtle corner live tracking badge when in active state (phone / focus / agent / theater)
      if (tracker.badge) {
        mctx.save();
        mctx.font = 'bold 8px "Segoe UI", "Microsoft YaHei", sans-serif';
        const bw = Math.ceil(mctx.measureText(tracker.badge).width) + 10;
        px(mctx, 5, 5, bw, 13, 'rgba(15, 23, 42, 0.72)');
        mctx.fillStyle = '#fef08a';
        mctx.textAlign = 'left';
        mctx.textBaseline = 'middle';
        mctx.fillText(tracker.badge, 10, 11.5);
        mctx.restore();
      }
      mctx.restore();
    }

    return {
      TILE,
      MINI_W,
      MINI_H,
      SCENES,
      WALK_GRIDS,
      HOME_FLOOR_MASK,
      SV_TREES,
      PLOT_METADATA,
      EXPANSION_RESERVE_LOTS,
      SKIN_SLOT_CATALOG,
      SANDBOX_BLUEPRINTS,
      SANDBOX_BOUNDS,
      localTimeForTimezone,
      skyState,
      getWalkGrid,
      getSurfaceAtTile,
      getSurfaceAtPx,
      getSpeedMultiplierAtPx,
      getSandboxTileType,
      isWalkablePx,
      findGridPath,
      smoothGridPath,
      resolveDynamicPlotLayout,
      tileCenterPx,
      resolveSpotForLocation,
      INTEREST_ZONES,
      SCENE_SCENIC_STOPS,
      OUTDOOR_SHELTER_SPOTS,
      facingTowardPoint,
      listInterestZones,
      resolveInterestZone,
      sampleInterestZoneTile,
      sampleMicroStepInZone,
      hitTestObject,
      computeCamera,
      resolveSmartTrackerTarget,
      resolveEffectiveCompanionScene,
      setThemeImages,
      setSkinOverrides,
      triggerCelebrationFx,
      startTransition,
      renderWorld,
      renderMinimap,
      renderMiniTerrarium,
      ensureSceneAssets,
      releaseUnusedAssets,
      onAssetLoaded,
    };
  }

  const api = {
    TILE,
    MINI_W,
    MINI_H,
    SCENES,
    SCENE_LAYER_CONFIGS,
    INTEREST_ZONES,
    SCENE_SCENIC_STOPS,
    OUTDOOR_SHELTER_SPOTS,
    WALK_GRIDS,
    HOME_FLOOR_MASK,
    SV_TREES,
    PLOT_METADATA,
    EXPANSION_RESERVE_LOTS,
    SKIN_SLOT_CATALOG,
    SANDBOX_BLUEPRINTS,
    SANDBOX_BOUNDS,
    localTimeForTimezone,
    skyState,
    resolveWindowBackdropVariant,
    resolveWeatherIntensity,
    resolveWaterPalette,
    weatherHash,
    WATER_RUNTIME_META,
    OUTDOOR_RAIN_PUDDLES,
    snowOverlayKey,
    buildOrganicPuddleSpans,
    isPointInActivePuddle,
    getWalkGrid,
    getSurfaceAtTile,
    getSurfaceAtPx,
    getSpeedMultiplierAtPx,
    getSandboxTileType,
    isWalkablePx,
    findGridPath,
    smoothGridPath,
    resolveDynamicPlotLayout,
    tileCenterPx,
    resolveSpotForLocation,
    facingTowardPoint,
    listInterestZones,
    resolveInterestZone,
    sampleInterestZoneTile,
    sampleMicroStepInZone,
    hitTestObject,
    resolveEffectiveCompanionScene(st, fallback = 'home') {
      const rawScene = SCENES[st?.scene] ? st.scene : (SCENES[fallback] ? fallback : 'home');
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
    },
    createRenderer,
  };

  if (globalScope && typeof globalScope === 'object') {
    globalScope.whaleLifeTownRenderer = Object.freeze(api);
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
