'use strict';

(function (globalScope) {
  const Scenes = (globalScope && globalScope.WhaleTownRendererScenes)
    || (typeof require === 'function' ? require('./renderer-scenes') : null);
  const Fx = (globalScope && globalScope.WhaleTownRendererFx)
    || (typeof require === 'function' ? require('./renderer-fx') : null);
  if (!Scenes || !Fx) throw new Error('renderer-scenes.js and renderer-fx.js must be loaded before renderer-atlas.js');

  const {
    TILE,
    PALETTE_PRESET_HEX,
    PLOT_METADATA,
    SANDBOX_BLUEPRINTS,
    HOME_FLOOR_MASK,
    SCENES,
    SCENE_LAYER_CONFIGS,
    townCliffBottomY,
    townWestRiverMaxX,
    townSouthShoreY,
    townEastHillMinX,
    isTownWater,
    isTownBeach,
    isTownSquare,
    isTownRoad,
    sandboxCliffBottomY,
    sandboxEastHillMinX,
    sandboxSouthRimY,
    isPeninsulaWater,
    isPeninsulaRoad,
    px,
    blit,
    blitRect,
  } = Scenes;

  const {
    OUTDOOR_WEATHER_SCENES,
    resolveWeatherIntensity,
    snowOverlayKey,
    snowStemSkipped,
    drawWindowWeatherParticles,
    resolveWindowBackdropVariant,
  } = Fx;

  function createAtlasManager(deps = {}) {
    const {
      clearWaterfallCache,
      drawPelicanFountainWaterV6,
      drawShelfGiftIcon,
      drawPixelModProp,
    } = deps;

    const assets = {};
    let assetsVersion = 0;

    const pendingAssets = new Set();
    let assetLoadedListener = null;

    function loadAsset(key, relPath) {
      if (typeof Image === 'undefined' || !key || !relPath) return;
      if (assets[key] || pendingAssets.has(key)) return;
      pendingAssets.add(key);
      const img = new Image();
      img.onload = () => {
        pendingAssets.delete(key);
        assets[key] = img;
        assetsVersion += 1;
        if (typeof assetLoadedListener === 'function') {
          try { assetLoadedListener(key); } catch { /* ignore */ }
        }
      };
      img.onerror = () => {
        pendingAssets.delete(key);
      };
      img.src = relPath;
    }

    function onAssetLoaded(cb) {
      assetLoadedListener = typeof cb === 'function' ? cb : null;
    }

    const skinImages = Object.create(null);
    const skinMeta = Object.create(null);

    function setSkinOverrides(overridesMap) {
      const next = overridesMap && typeof overridesMap === 'object' ? overridesMap : {};
      for (const oldKey of Object.keys(skinImages)) {
        if (!next[oldKey]) {
          try {
            skinImages[oldKey].onload = null;
            skinImages[oldKey].onerror = null;
            skinImages[oldKey].src = '';
          } catch { /* ignore */ }
          delete skinImages[oldKey];
          delete skinMeta[oldKey];
        }
      }
      for (const oldKey of Object.keys(skinMeta)) {
        if (!next[oldKey]) delete skinMeta[oldKey];
      }
      for (const [slotKey, entry] of Object.entries(next)) {
        if (!entry || typeof entry !== 'object' || typeof entry.dataUrl !== 'string' || !entry.dataUrl) continue;
        const prevMeta = skinMeta[slotKey];
        skinMeta[slotKey] = {
          scale: Math.max(0.5, Math.min(2.0, Number(entry.scale) || 1.0)),
          offsetY: Math.max(-32, Math.min(32, Math.round(Number(entry.offsetY) || 0))),
          mode: entry.mode === 'single' || entry.mode === 'sheet' ? entry.mode : 'auto',
          updatedAt: Number(entry.updatedAt) || 0,
          dataUrl: entry.dataUrl,
        };
        if (prevMeta && prevMeta.dataUrl === entry.dataUrl && skinImages[slotKey]?.complete) {
          continue;
        }
        if (typeof Image === 'undefined') continue;
        const img = new Image();
        img.onload = () => {
          if (skinMeta[slotKey]?.dataUrl !== entry.dataUrl) return;
          skinImages[slotKey] = img;
          assetsVersion += 1;
          if (typeof assetLoadedListener === 'function') {
            try { assetLoadedListener(`skin:${slotKey}`); } catch { /* ignore */ }
          }
        };
        img.src = entry.dataUrl;
      }
      assetsVersion += 1;
      if (typeof assetLoadedListener === 'function') {
        try { assetLoadedListener('skins'); } catch { /* ignore */ }
      }
    }

    function getSkinOverride(slotKey) {
      const img = skinImages[slotKey];
      const meta = skinMeta[slotKey];
      if (!img || !meta || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
      return { img, meta };
    }

    function isActorSheetSkin(img, meta) {
      if (!img || !meta) return false;
      if (meta.mode === 'sheet') return true;
      if (meta.mode === 'single') return false;
      return (img.naturalWidth === 128 && img.naturalHeight === 64)
        || (img.naturalWidth === 256 && img.naturalHeight === 128);
    }

    function evictAssetKey(key) {
      pendingAssets.delete(key);
      const img = assets[key];
      if (img && typeof img === 'object') {
        try {
          img.onload = null;
          img.onerror = null;
          img.src = '';
        } catch { /* ignore */ }
      }
      delete assets[key];
    }

    const base = 'assets/town/limezu/';
    let coreSpritesLoaded = false;
    function ensureCoreSprites() {
      if (coreSpritesLoaded) return;
      coreSpritesLoaded = true;
      loadAsset('roomBuilder', `${base}room_builder_16x16.png`);
      loadAsset('interiors', `${base}interiors_16x16.png`);
      loadAsset('serene', `${base}serene_village_16x16.png`);
      loadAsset('campfire', `${base}campfire_16x16.png`);
      loadAsset('waterWaves', `${base}water_waves_16x16.png`);
      loadAsset('whaleCustom', `${base}whale_custom_sheet.png`);
      loadAsset('lanternVisitor', `${base}lantern_visitor_sheet.png`);
      loadAsset('claudeCustom', `${base}claude_custom_sheet.png`);
      loadAsset('qwenCustom', `${base}qwen_custom_sheet.png`);
      loadAsset('grokCustom', `${base}grok_custom_sheet.png`);
      loadAsset('propLantern', `${base}prop_lantern.png`);
      loadAsset('propClaudeBook', `${base}prop_claude_book.png`);
      loadAsset('propQwenFan', `${base}prop_qwen_fan.png`);
      loadAsset('propGrokAxe', `${base}prop_grok_axe.png`);
    }

    // Legacy whole-scene *_hd.png fallbacks are NO LONGER eagerly preloaded (saves ~45 MB RAM on startup!)
    const LEGACY_HD_PATHS = {
      home: ['hdHome', 'assets/town/hd/home_hd.png'],
      town: ['hdTown', 'assets/town/hd/town_hd.png'],
      sandbox: ['hdSandbox', 'assets/town/hd/sandbox_hd.png'],
      west_peninsula: ['hdWest', 'assets/town/hd/west_hd.png'],
      teashop: ['hdTeashop', 'assets/town/hd/teashop_hd.png'],
      library: ['hdLibrary', 'assets/town/hd/library_hd.png'],
    };

    function getHdSceneImage(sceneId) {
      const entry = LEGACY_HD_PATHS[sceneId];
      if (!entry) return null;
      const [key, relPath] = entry;
      if (!assets[key]) loadAsset(key, relPath);
      const img = assets[key];
      return img && img.complete && img.naturalWidth > 0 ? img : null;
    }

    const SANDBOX_TILE_ASSETS = [
      ['sbTile:dirt', 'assets/town/hd/layers/sandbox/tiles/dirt.png'],
      ['sbTile:cobble', 'assets/town/hd/layers/sandbox/tiles/cobble.png'],
      ['sbTile:wood', 'assets/town/hd/layers/sandbox/tiles/wood.png'],
      ['sbTile:wood_v', 'assets/town/hd/layers/sandbox/tiles/wood_v.png'],
      ['sbTile:pond', 'assets/town/hd/layers/sandbox/tiles/pond.png'],
      ['sbTile:flower', 'assets/town/hd/layers/props/wildflower_tuft.png'],
      ['sbFence:wood', 'assets/town/hd/layers/props/low_fence.png'],
      ['sbFence:hedge', 'assets/town/hd/layers/props/blossom_shrub.png'],
    ];

    function ensurePropSnowOverlay(fileRel) {
      if (!fileRel || snowStemSkipped(fileRel)) return;
      const key = snowOverlayKey(fileRel);
      if (!key) return;
      loadAsset(`propSnowLight:${key}`, `assets/town/hd/layers/weather_snow/light/${key}`);
      loadAsset(`propSnowHeavy:${key}`, `assets/town/hd/layers/weather_snow/heavy/${key}`);
    }

    // On-demand per-scene loader: only decodes textures for the active scene(s) & active weather!
    function ensureSceneAssets(sceneId, opts = {}) {
      ensureCoreSprites();
      const cfg = SCENE_LAYER_CONFIGS[sceneId];
      const snowActive = Boolean(opts.snowActive);
      const activeWinVar = String(opts.windowVariant || 'day_clear');
      if (cfg) {
        if (cfg.ground) loadAsset(`layerGround:${sceneId}`, cfg.ground);
        if (snowActive && OUTDOOR_WEATHER_SCENES.has(sceneId)) {
          loadAsset(`layerSnowGround:${sceneId}`, `assets/town/hd/layers/${sceneId}/weather_snow_ground.png`);
        }
        if (cfg.windowBackdrop?.variants) {
          const variants = cfg.windowBackdrop.variants;
          if (variants.day_clear) loadAsset(`layerWin:${sceneId}:day_clear`, variants.day_clear);
          if (activeWinVar && variants[activeWinVar]) {
            loadAsset(`layerWin:${sceneId}:${activeWinVar}`, variants[activeWinVar]);
          }
        }
        for (const prop of cfg.props || []) {
          if (prop.file) {
            loadAsset(`layerProp:${prop.file}`, prop.file);
            if (snowActive && OUTDOOR_WEATHER_SCENES.has(sceneId)) {
              ensurePropSnowOverlay(prop.file);
            }
          }
        }
      }
      if (sceneId === 'sandbox') {
        for (const [k, p] of SANDBOX_TILE_ASSETS) loadAsset(k, p);
        for (const [bpKey, bpCfg] of Object.entries(SANDBOX_BLUEPRINTS)) {
          if (bpCfg.file) {
            loadAsset(`sbBp:${bpKey}`, bpCfg.file);
            if (snowActive) ensurePropSnowOverlay(bpCfg.file);
          }
          if (bpCfg.sideFile) {
            loadAsset(`sbBpSide:${bpKey}`, bpCfg.sideFile);
            if (snowActive) ensurePropSnowOverlay(bpCfg.sideFile);
          }
          if (bpCfg.backFile) {
            loadAsset(`sbBpBack:${bpKey}`, bpCfg.backFile);
            if (snowActive) ensurePropSnowOverlay(bpCfg.backFile);
          }
        }
      }
    }

    // Release textures & offscreen caches for scenes no longer displayed (cuts ~80-120 MB RAM!)
    function releaseUnusedAssets(keepSceneIds = [], opts = {}) {
      const keepScenes = new Set(Array.isArray(keepSceneIds) ? keepSceneIds.filter(Boolean) : []);
      const keepSnow = Boolean(opts.keepSnow);
      const keepPropFiles = new Set();
      const keepSnowKeys = new Set();

      for (const sid of keepScenes) {
        const cfg = SCENE_LAYER_CONFIGS[sid];
        if (!cfg) continue;
        for (const prop of cfg.props || []) {
          if (!prop.file) continue;
          keepPropFiles.add(prop.file);
          if (keepSnow && OUTDOOR_WEATHER_SCENES.has(sid) && !snowStemSkipped(prop.file)) {
            keepSnowKeys.add(snowOverlayKey(prop.file));
          }
        }
        if (sid === 'sandbox' && keepSnow) {
          for (const bpCfg of Object.values(SANDBOX_BLUEPRINTS)) {
            for (const f of [bpCfg.file, bpCfg.sideFile, bpCfg.backFile]) {
              if (f && !snowStemSkipped(f)) keepSnowKeys.add(snowOverlayKey(f));
            }
          }
        }
      }

      for (const key of Object.keys(assets)) {
        if (key.startsWith('layerGround:')) {
          const sid = key.slice('layerGround:'.length);
          if (!keepScenes.has(sid)) evictAssetKey(key);
        } else if (key.startsWith('layerSnowGround:')) {
          const sid = key.slice('layerSnowGround:'.length);
          if (!keepSnow || !keepScenes.has(sid)) evictAssetKey(key);
        } else if (key.startsWith('layerWin:')) {
          const sid = key.split(':')[1] || '';
          if (!keepScenes.has(sid)) evictAssetKey(key);
        } else if (key.startsWith('layerProp:')) {
          const fileRel = key.slice('layerProp:'.length);
          if (!keepPropFiles.has(fileRel)) evictAssetKey(key);
        } else if (key.startsWith('propSnowLight:') || key.startsWith('propSnowHeavy:')) {
          const skey = key.slice(key.indexOf(':') + 1);
          if (!keepSnow || !keepSnowKeys.has(skey)) evictAssetKey(key);
        } else if (key.startsWith('sbBp') || key.startsWith('sbTile:') || key.startsWith('sbFence:')) {
          if (!keepScenes.has('sandbox')) evictAssetKey(key);
        } else if (key.startsWith('hd') && key.length > 2) {
          evictAssetKey(key);
        }
      }

      for (const sid of Object.keys(bgCache)) {
        if (!keepScenes.has(sid) && bgCache[sid]?.canvas) {
          bgCache[sid].canvas.width = 1;
          bgCache[sid].canvas.height = 1;
          bgCache[sid].canvas = null;
          bgCache[sid].key = '';
        }
      }
      if (!keepScenes.has('town')) {
        clearWaterfallCache?.();
      }
      if (keepScenes.size === 0) {
        for (const sheetKey of ['roomBuilder', 'interiors', 'serene', 'campfire', 'waterWaves']) {
          evictAssetKey(sheetKey);
        }
        coreSpritesLoaded = false;
      }
    }

    function drawSnowOverlayOnSprite(targetCtx, fileRel, dx, dy, dw, dh, snowIntensity) {
      if (!snowIntensity || !fileRel || snowStemSkipped(fileRel)) return;
      ensurePropSnowOverlay(fileRel);
      const key = snowOverlayKey(fileRel);
      const lightImg = assets[`propSnowLight:${key}`];
      const heavyImg = assets[`propSnowHeavy:${key}`];
      const lightOk = Boolean(lightImg && lightImg.complete && lightImg.naturalWidth > 0);
      const heavyOk = Boolean(heavyImg && heavyImg.complete && heavyImg.naturalWidth > 0);
      if (!lightOk && !heavyOk) return;
      targetCtx.save();
      targetCtx.imageSmoothingEnabled = false;
      if (snowIntensity === 'light') {
        if (lightOk) {
          targetCtx.globalAlpha = 0.88;
          targetCtx.drawImage(lightImg, dx, dy, dw, dh);
        }
      } else if (snowIntensity === 'moderate') {
        if (lightOk) {
          targetCtx.globalAlpha = 1.0;
          targetCtx.drawImage(lightImg, dx, dy, dw, dh);
        }
        if (heavyOk) {
          targetCtx.globalAlpha = 0.52;
          targetCtx.drawImage(heavyImg, dx, dy, dw, dh);
        }
      } else if (heavyOk) {
        targetCtx.globalAlpha = 1.0;
        targetCtx.drawImage(heavyImg, dx, dy, dw, dh);
      } else if (lightOk) {
        targetCtx.globalAlpha = 1.0;
        targetCtx.drawImage(lightImg, dx, dy, dw, dh);
      }
      targetCtx.restore();
    }

    function getLayeredSceneData(sceneId, opts = {}) {
      const cfg = SCENE_LAYER_CONFIGS[sceneId];
      if (!cfg) return null;
      ensureSceneAssets(sceneId, opts);
      const groundImg = assets[`layerGround:${sceneId}`];
      if (!groundImg || !groundImg.complete || groundImg.naturalWidth <= 0) return null;
      let windowBackdrop = null;
      if (cfg.windowBackdrop?.variants) {
        const resolvedVariants = {};
        for (const vKey of Object.keys(cfg.windowBackdrop.variants)) {
          const wImg = assets[`layerWin:${sceneId}:${vKey}`];
          if (wImg && wImg.complete && wImg.naturalWidth > 0) {
            resolvedVariants[vKey] = wImg;
          }
        }
        if (resolvedVariants.day_clear || Object.keys(resolvedVariants).length > 0) {
          windowBackdrop = {
            x: cfg.windowBackdrop.x,
            y: cfg.windowBackdrop.y,
            w: cfg.windowBackdrop.w,
            h: cfg.windowBackdrop.h,
            variants: resolvedVariants,
          };
        }
      }
      const resolvedProps = [];
      for (const prop of cfg.props || []) {
        const img = assets[`layerProp:${prop.file}`];
        if (!img || !img.complete || img.naturalWidth <= 0) continue;
        resolvedProps.push({
          ...prop,
          img,
        });
      }
      return { groundImg, windowBackdrop, props: resolvedProps };
    }

    function drawLayeredGround(targetCtx, layered, worldW, worldH, sky, st, animTick, sceneId = '') {
      if (!layered) return;
      const wb = layered.windowBackdrop;
      if (wb) {
        const weather = st?.weather || {};
        const variant = resolveWindowBackdropVariant(weather, sky);
        if (sceneId && SCENE_LAYER_CONFIGS[sceneId]?.windowBackdrop?.variants?.[variant]) {
          loadAsset(`layerWin:${sceneId}:${variant}`, SCENE_LAYER_CONFIGS[sceneId].windowBackdrop.variants[variant]);
        }
        const winImg = wb.variants[variant] || wb.variants.day_clear || Object.values(wb.variants)[0];
        const isRain = Boolean(weather.is_rain || weather.condition === 'rain' || weather.condition === 'storm');
        const isSnow = Boolean(weather.is_snow || weather.condition === 'snow');
        targetCtx.save();
        targetCtx.imageSmoothingEnabled = false;
        targetCtx.beginPath();
        targetCtx.rect(wb.x, wb.y, wb.w, wb.h);
        targetCtx.clip();
        if (winImg) {
          targetCtx.drawImage(winImg, wb.x, wb.y, wb.w, wb.h);
        }
        // Live animated sky/sea weather particles drawn BEHIND the transparent glass cutout (masked cleanly by wood mullions & curtains!)
        const isWideBay = wb.w >= 120;
        if (variant === 'night_clear') {
          const twinkle = animTick % 18 < 9;
          if (isWideBay) {
            px(targetCtx, wb.x + 34, wb.y + 17, 1, 1, twinkle ? '#fef9c3' : '#93c5fd');
            px(targetCtx, wb.x + 66, wb.y + 9, 1.5, 1.5, twinkle ? '#bfdbfe' : '#fef08a');
            px(targetCtx, wb.x + 105, wb.y + 9, 1.5, 1.5, twinkle ? '#fef08a' : '#cbd5e1');
            px(targetCtx, wb.x + 143, wb.y + 18, 1, 1, twinkle ? '#cbd5e1' : '#fef9c3');
            // Shimmering moonlight glints on the sea below the crescent moon
            for (let m = 0; m < 4; m += 1) {
              const phase = (animTick + m * 7) % 20;
              if (phase < 10) {
                const mx = wb.x + 84 + ((m * 5 + (phase > 5 ? 2 : 0)) % 14);
                const my = wb.y + 46 + m * 7;
                px(targetCtx, mx, my, 4, 1, 'rgba(254, 249, 195, 0.72)');
              }
            }
          } else {
            px(targetCtx, wb.x + Math.round(wb.w * 0.16), wb.y + Math.round(wb.h * 0.22), 1, 1, twinkle ? '#fef9c3' : '#93c5fd');
            px(targetCtx, wb.x + Math.round(wb.w * 0.36), wb.y + Math.round(wb.h * 0.16), 1.5, 1.5, twinkle ? '#bfdbfe' : '#fef08a');
            px(targetCtx, wb.x + Math.round(wb.w * 0.84), wb.y + Math.round(wb.h * 0.26), 1, 1, twinkle ? '#fef08a' : '#cbd5e1');
          }
        } else if (isWideBay && (variant === 'day_clear' || variant === 'dawn' || variant === 'dusk')) {
          const glintCol = variant === 'dusk'
            ? 'rgba(253, 186, 116, 0.65)'
            : (variant === 'dawn' ? 'rgba(254, 215, 170, 0.65)' : 'rgba(255, 255, 255, 0.62)');
          for (let g = 0; g < 5; g += 1) {
            const phase = (animTick + g * 9) % 24;
            if (phase < 10) {
              const gx = wb.x + 28 + ((g * 33 + Math.floor(animTick / 16) * 7) % 130);
              const gy = wb.y + 48 + (g % 4) * 7;
              px(targetCtx, gx, gy, 3, 1, glintCol);
            }
          }
        }
        if (isSnow || isRain) {
          drawWindowWeatherParticles(targetCtx, wb.x, wb.y, wb.w, wb.h, animTick, {
            isSnow,
            isRain,
            isNight: variant === 'night_rain' || sky?.bucket === 'night',
            intensity: resolveWeatherIntensity(weather),
          });
        }
        targetCtx.restore();
      }
      targetCtx.save();
      targetCtx.imageSmoothingEnabled = false;
      targetCtx.drawImage(layered.groundImg, 0, 0, worldW, worldH);
      if (sceneId && OUTDOOR_WEATHER_SCENES.has(sceneId) && st?.weather) {
        const w = st.weather;
        const cond = String(w.condition || '').toLowerCase();
        const isSnow = Boolean(w.is_snow || cond === 'snow');
        const isRain = Boolean(w.is_rain || cond === 'rain' || cond === 'storm');
        const intensity = resolveWeatherIntensity(w);
        if (isSnow && intensity) {
          loadAsset(`layerSnowGround:${sceneId}`, `assets/town/hd/layers/${sceneId}/weather_snow_ground.png`);
          const snowGround = assets[`layerSnowGround:${sceneId}`];
          if (snowGround && snowGround.complete && snowGround.naturalWidth > 0) {
            targetCtx.imageSmoothingEnabled = true;
            targetCtx.globalAlpha = intensity === 'heavy' ? 1.0 : (intensity === 'moderate' ? 0.68 : 0.30);
            targetCtx.drawImage(snowGround, 0, 0, worldW, worldH);
            targetCtx.globalAlpha = 1.0;
            targetCtx.imageSmoothingEnabled = false;
          }
        } else if (isRain && intensity) {
          const dampAlpha = intensity === 'heavy' ? 0.16 : (intensity === 'moderate' ? 0.10 : 0.04);
          targetCtx.fillStyle = `rgba(16, 28, 46, ${dampAlpha})`;
          targetCtx.fillRect(0, 0, worldW, worldH);
        }
      }
      targetCtx.restore();
    }

    function pushSceneLayerProps(targetCtx, layered, renderList, sceneId, sky, st, animTick) {
      if (!layered || !Array.isArray(layered.props)) return;
      const w = st?.weather || {};
      const cond = String(w.condition || '').toLowerCase();
      const snowIntensity = OUTDOOR_WEATHER_SCENES.has(sceneId) && (w.is_snow || cond === 'snow')
        ? resolveWeatherIntensity(w)
        : '';
      for (const prop of layered.props) {
        const skin = prop.sprite ? getSkinOverride(`prop:${sceneId}/${prop.sprite}`) : null;
        renderList.push({
          footY: prop.footY,
          draw: () => {
            targetCtx.save();
            if (skin) {
              const sc = skin.meta.scale || 1.0;
              const offY = skin.meta.offsetY || 0;
              const natW = skin.img.naturalWidth;
              const natH = skin.img.naturalHeight;
              const boxW = prop.w * sc;
              const boxH = prop.h * sc;
              const fit = Math.min(boxW / natW, boxH / natH);
              const dw = natW * fit;
              const dh = natH * fit;
              const dx = prop.x + (prop.w - dw) / 2;
              const dy = prop.y + prop.h - dh + offY;
              targetCtx.imageSmoothingEnabled = natW > 128;
              targetCtx.imageSmoothingQuality = 'high';
              targetCtx.drawImage(skin.img, dx, dy, dw, dh);
            } else {
              targetCtx.imageSmoothingEnabled = false;
              targetCtx.drawImage(prop.img, prop.x, prop.y, prop.w, prop.h);
              if (snowIntensity && prop.file) {
                drawSnowOverlayOnSprite(targetCtx, prop.file, prop.x, prop.y, prop.w, prop.h, snowIntensity);
              }
            }
            targetCtx.restore();
            if (sceneId === 'town' && prop.id === 'fountain') {
              drawPelicanFountainWaterV6?.(targetCtx, prop, sky, st, animTick);
            }
          },
        });
      }
    }
    loadAsset('whaleIdle', `${base}whale_idle_16x16.png`);
    loadAsset('whaleRun', `${base}whale_run_16x16.png`);
    loadAsset('whalePhone', `${base}whale_phone_16x16.png`);
    loadAsset('whaleSit', `${base}whale_sit_16x16.png`);
    loadAsset('playerIdle', `${base}player_idle_16x16.png`);
    loadAsset('playerRun', `${base}player_run_16x16.png`);

    const bgCache = {
      home: { key: '', canvas: null },
      town: { key: '', canvas: null },
      sandbox: { key: '', canvas: null },
      west_peninsula: { key: '', canvas: null },
    };
    const customImages = { themeId: 'limezu_cozy', home: null, town: null, sandbox: null, west_peninsula: null };

    function setThemeImages(themeId, images) {
      customImages.themeId = String(themeId || 'limezu_cozy');
      customImages.home = images?.home || null;
      customImages.town = images?.town || null;
      bgCache.home.key = '';
      bgCache.town.key = '';
      bgCache.sandbox.key = '';
      bgCache.west_peninsula.key = '';
    }

    function bakeHomeGround(ctx, sky, state) {
      const def = SCENES.home;
      const W = def.cols * TILE;
      const H = def.rows * TILE;
      const rb = assets.roomBuilder;
      const it = assets.interiors;

      // Architectural dark exterior void highlighting non-rectangular stepped loft shape!
      px(ctx, 0, 0, W, H, '#181a22');

      // Subtle architectural drop shadow around outer silhouette
      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          if ((HOME_FLOOR_MASK[ty]?.[tx] || 0) > 0) {
            px(ctx, tx * TILE - 3, ty * TILE - 3, TILE + 6, TILE + 6, '#2b2d3b');
          }
        }
      }

      // Draw each wing's distinct flooring
      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          const z = HOME_FLOOR_MASK[ty]?.[tx] || 0;
          if (!z) continue;
          if (rb?.complete) {
            if (z === 1) blit(ctx, rb, 14 + (tx % 2), 11 + (ty % 2), tx, ty);       // Bedroom warm carpet
            else if (z === 2) blit(ctx, rb, 11 + (tx % 2), 7 + (ty % 2), tx, ty);   // Sunroom cream sunlit tiles
            else if (z === 5) blit(ctx, rb, 11 + (tx % 2), 11 + (ty % 2), tx, ty);  // Entryway cool slate tiles
            else blit(ctx, rb, 11 + (tx % 3), 13 + (ty % 2), tx, ty);               // Herringbone warm wood
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, z === 1 ? '#bfb5a4' : z === 2 ? '#e6dec6' : '#c69262');
          }
        }
      }

      // Draw REAL north walls above each northern room face + interior partition walls!
      const drawWallStrip = (x0, x1, topY, wallStyleRow) => {
        for (let tx = x0; tx <= x1; tx += 1) {
          if (rb?.complete) {
            blit(ctx, rb, 1, wallStyleRow, tx, topY);
            blit(ctx, rb, 1, wallStyleRow + 1, tx, topY + 1);
          } else {
            px(ctx, tx * TILE, topY * TILE, TILE, 32, '#e3d5be');
          }
          // Floor AO shadow right beneath wall
          px(ctx, tx * TILE, (topY + 2) * TILE, TILE, 4, 'rgba(24, 18, 14, 0.22)');
        }
      };

      // North walls for Wing A (Bedroom), Wing B (Recessed Sunroom), Wing C (Study)
      drawWallStrip(2, 8, 1, 19);    // Bedroom warm neutral wainscoting
      drawWallStrip(10, 16, 2, 9);   // Sunroom soft mint-cream conservatory wall
      drawWallStrip(18, 25, 1, 11);  // Study warm wood paneling

      // Interior Partition Walls (real architectural dividers with crisp white/dark ceiling caps & doorway frames!)
      const drawPartitionColumn = (tx, y0, y1) => {
        for (let ty = y0; ty <= y1; ty += 1) {
          px(ctx, tx * TILE + 2, ty * TILE, TILE - 4, TILE, '#323544');
          px(ctx, tx * TILE + 4, ty * TILE, TILE - 8, TILE, '#e5dccb');
        }
        // Wall end-cap trim
        px(ctx, tx * TILE + 2, y1 * TILE + TILE - 4, TILE - 4, 4, '#6e523a');
      };
      const drawPartitionRow = (x0, x1, ty) => {
        for (let tx = x0; tx <= x1; tx += 1) {
          if (rb?.complete) {
            blit(ctx, rb, 1, 19, tx, ty);
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#d8cab4');
          }
          px(ctx, tx * TILE, ty * TILE, TILE, 4, '#323544');
          px(ctx, tx * TILE, (ty + 1) * TILE, TILE, 4, 'rgba(24, 18, 14, 0.2)');
        }
      };

      // Wing A <-> Wing B divider (open archway at ty 6..7)
      drawPartitionColumn(9, 1, 5);
      drawPartitionColumn(9, 8, 9);
      // Wing A <-> Wing D divider (open archway at tx 6..7)
      drawPartitionRow(2, 5, 9);
      drawPartitionRow(8, 8, 9);
      // Wing B <-> Wing C divider (open archway at ty 6..8)
      drawPartitionColumn(17, 1, 5);
      drawPartitionColumn(17, 9, 9);
      // Wing C <-> Wing E divider (open archway at tx 20..21)
      drawPartitionRow(18, 19, 10);
      drawPartitionRow(22, 24, 10);
      // Wing D <-> Wing E divider (open archway at ty 13..15)
      drawPartitionColumn(17, 11, 12);
      drawPartitionColumn(17, 16, 17);

      // Floor rugs
      if (it?.complete) {
        blit(ctx, it, 0, 42, 3, 6, 3, 2);     // Bedroom sage rug
        blit(ctx, it, 7, 15, 8, 13, 4, 3);    // Living room ornate Persian rug
        blit(ctx, it, 11, 18, 19, 15, 2, 1);  // Entryway green welcome mat
      }

      // Live sky behind BOTH sunroom bay windows (tx 10..12 & tx 14..16, ty 2..3)
      for (const wx of [10, 14]) {
        px(ctx, wx * TILE + 2, 2 * TILE + 2, 3 * TILE - 4, 2 * TILE - 4, sky.skyTop);
        px(ctx, wx * TILE + 2, 3 * TILE, 3 * TILE - 4, TILE - 2, sky.skyBot);
      }

      if (it?.complete) {
        // Wing A · Bedroom
        blit(ctx, it, 8, 22, 3, 1, 2, 2);     // Painting above bed
        blit(ctx, it, 10, 1, 2, 3, 3, 3);     // Cozy blue bed
        blit(ctx, it, 14, 54, 5, 3, 1, 1);    // Bedside lamp
        blit(ctx, it, 7, 48, 6, 2, 2, 3);     // Wooden wardrobe
        blit(ctx, it, 9, 66, 8, 3, 1, 2);     // Standing mirror

        // Wing B · Recessed Glass Sunroom Conservatory
        blit(ctx, it, 4, 24, 10, 2, 3, 2);    // Left bay window w/ curtains
        blit(ctx, it, 4, 24, 14, 2, 3, 2);    // Right bay window w/ curtains
        blit(ctx, it, 10, 47, 12, 2, 2, 1);   // Fairy string lights
        blit(ctx, it, 10, 44, 10, 4, 2, 2);   // Potted ficus
        blit(ctx, it, 12, 45, 16, 4, 1, 1);   // Potted plant
        blit(ctx, it, 7, 13, 12, 6, 3, 1);    // Sunroom tea table
        blit(ctx, it, 12, 13, 13, 6, 1, 1);   // Tea & pastry plate

        // Wing C · Study & Collectible Gallery
        blit(ctx, it, 0, 41, 18, 1, 2, 1);    // Corkboard (home:wall)
        blit(ctx, it, 10, 66, 21, 1, 2, 2);   // World map
        blit(ctx, it, 10, 47, 23, 1, 2, 1);   // Fairy lights
        blit(ctx, it, 10, 68, 18, 3, 2, 2);   // Display bookcase L
        blit(ctx, it, 12, 68, 20, 3, 2, 2);   // Display bookcase M
        blit(ctx, it, 14, 68, 22, 3, 2, 2);   // Display bookcase R
        blit(ctx, it, 12, 66, 25, 4, 1, 2);   // Vintage globe
        blit(ctx, it, 5, 10, 21, 6, 3, 2);    // Computer desk base
        blit(ctx, it, 13, 3, 21, 5, 2, 2);    // Modern PC monitor
        blit(ctx, it, 5, 36, 23, 6, 2, 2);    // Open study book desk

        // Wing D · Sunken Fireplace Living Room + User's Dual-Monitor Workstation!
        blit(ctx, it, 4, 68, 5, 11, 2, 2);    // Stone fireplace
        blit(ctx, it, 12, 54, 7, 11, 1, 2);   // Standing floor lamp beside sofa
        blit(ctx, it, 4, 72, 8, 12, 3, 2);    // Plush cream 3-seat sofa
        blit(ctx, it, 7, 13, 8, 15, 3, 1);    // Coffee table
        blit(ctx, it, 11, 14, 9, 15, 1, 1);   // Strawberry cake
        blit(ctx, it, 10, 44, 5, 15, 2, 2);   // Living corner ficus

        // User's Dedicated Dual-Monitor Creator/Gaming Workstation (tx 13..15, ty 11..12)
        const wx0 = 13 * TILE;
        const wy0 = 11 * TILE;
        // Desk shadow + dark walnut top & oak trim
        px(ctx, wx0 + 1, wy0 + 20, 46, 8, 'rgba(18, 16, 22, 0.28)');
        px(ctx, wx0 + 1, wy0 + 6, 46, 17, '#3f2e22');
        px(ctx, wx0 + 2, wy0 + 7, 44, 13, '#5c4230');
        px(ctx, wx0 + 2, wy0 + 7, 44, 2, '#7c5b43');
        // Desk legs
        px(ctx, wx0 + 3, wy0 + 23, 3, 6, '#2b2018');
        px(ctx, wx0 + 42, wy0 + 23, 3, 6, '#2b2018');
        // Left Ultra-Wide Code Monitor + Right Status Monitor
        px(ctx, wx0 + 4, wy0 - 1, 18, 12, '#1e293b');
        px(ctx, wx0 + 5, wy0, 16, 9, '#0f172a');
        px(ctx, wx0 + 11, wy0 + 11, 4, 2, '#475569');
        px(ctx, wx0 + 24, wy0, 14, 11, '#1e293b');
        px(ctx, wx0 + 25, wy0 + 1, 12, 8, '#0f172a');
        px(ctx, wx0 + 29, wy0 + 11, 4, 2, '#475569');
        // Deskmat + RGB Mechanical Keyboard + Mouse + Coaster Spot (for Whale Maid's hot tea!)
        px(ctx, wx0 + 6, wy0 + 13, 28, 6, '#1e2433');
        px(ctx, wx0 + 8, wy0 + 14, 16, 4, '#334155');
        px(ctx, wx0 + 9, wy0 + 15, 14, 1, '#38bdf8');
        px(ctx, wx0 + 9, wy0 + 17, 14, 1, '#a78bfa');
        px(ctx, wx0 + 27, wy0 + 15, 4, 3, '#64748b');
        // Warm cork coaster on right side of desk
        px(ctx, wx0 + 37, wy0 + 14, 7, 5, '#b07b4f');
        px(ctx, wx0 + 38, wy0 + 15, 5, 3, '#c99463');
        // Ergonomic swivel chair tucked slightly in front (tx 14, ty 12..13)
        px(ctx, wx0 + 17, wy0 + 22, 12, 8, '#1e293b');
        px(ctx, wx0 + 18, wy0 + 23, 10, 5, '#334155');
        px(ctx, wx0 + 19, wy0 + 21, 8, 2, '#38bdf8');

        // Wing E · Tiled Entryway Foyer & REAL Double-Panel Wooden Door!
        blitRect(ctx, it, 64, 880, 32, 32, 18 * TILE, 11 * TILE, 32, 32);  // Clean intact dresser
        blit(ctx, it, 13, 44, 22, 11, 2, 2);  // Potted palm
        blitRect(ctx, it, 80, 416, 32, 32, 20 * TILE, 16 * TILE, 32, 32);  // REAL wood double exit door!
      }

      // Draw real gifted shelf item pixel icons onto the Study Display Bookcase!
      const shelfItems = Array.isArray(state?.shelf_items) ? state.shelf_items : [];
      for (let i = 0; i < Math.min(6, shelfItems.length); i += 1) {
        const item = shelfItems[shelfItems.length - 1 - i];
        const sx = 18 * TILE + 5 + i * 15;
        const sy = 3 * TILE + 6;
        drawShelfGiftIcon(ctx, item.icon || 'whale', sx, sy, it);
      }
    }

    function drawFenceRect(ctx, sv, x0, y0, x1, y1, gateLeftY) {
      if (!sv?.complete) return;
      // Top fence rail
      blit(ctx, sv, 4, 15, x0, y0);
      for (let x = x0 + 1; x < x1; x += 1) blit(ctx, sv, 5, 15, x, y0);
      blit(ctx, sv, 6, 15, x1, y0);
      // Bottom fence rail
      blit(ctx, sv, 4, 17, x0, y1);
      for (let x = x0 + 1; x < x1; x += 1) blit(ctx, sv, 5, 17, x, y1);
      blit(ctx, sv, 6, 17, x1, y1);
      // Left & right rails (leave an inviting open gate on west side!)
      for (let y = y0 + 1; y < y1; y += 1) {
        if (y !== gateLeftY) blit(ctx, sv, 4, 16, x0, y);
        blit(ctx, sv, 6, 16, x1, y);
      }
    }

    function drawWaterbirdFountainBase(ctx, bx, by) {
      // 48x48px Carved Stone Octagonal Plaza Fountain topped by a White-Marble Waterbird Statue!
      const cx = bx + 24;
      const cy = by + 26;
      // Soft ambient ground shadow
      px(ctx, cx - 22, cy - 11, 44, 27, 'rgba(20, 28, 38, 0.24)');
      px(ctx, cx - 18, cy - 15, 36, 34, 'rgba(20, 28, 38, 0.20)');

      // Stepped carved octagonal stone curb
      px(ctx, cx - 20, cy - 12, 40, 24, '#475569');
      px(ctx, cx - 16, cy - 16, 32, 32, '#475569');
      px(ctx, cx - 19, cy - 11, 38, 22, '#94a3b8');
      px(ctx, cx - 15, cy - 15, 30, 30, '#94a3b8');
      px(ctx, cx - 18, cy - 10, 36, 18, '#cbd5e1');
      px(ctx, cx - 14, cy - 14, 28, 26, '#cbd5e1');
      // Subtle top stone rim highlight
      px(ctx, cx - 13, cy - 14, 26, 2, '#f1f5f9');

      // Sparkling turquoise circular fountain pool
      px(ctx, cx - 15, cy - 8, 30, 16, '#1f98ca');
      px(ctx, cx - 12, cy - 11, 24, 22, '#1f98ca');
      px(ctx, cx - 13, cy - 7, 26, 14, '#38bdf8');
      px(ctx, cx - 10, cy - 10, 20, 20, '#38bdf8');
      px(ctx, cx - 11, cy - 9, 22, 2, '#7dd3fc');

      // Central sculpted marble pedestal & upper scallop water bowl
      px(ctx, cx - 4, cy - 4, 8, 9, '#94a3b8');
      px(ctx, cx - 3, cy - 4, 6, 8, '#cbd5e1');
      px(ctx, cx - 9, cy - 9, 18, 6, '#64748b');
      px(ctx, cx - 8, cy - 10, 16, 5, '#e2e8f0');
      px(ctx, cx - 7, cy - 10, 14, 3, '#67e8f9');

      // Graceful White-Marble Pixel Waterbird (Heron / Swan) Statue perched atop the bowl!
      // Slender legs + plump feathered body + folded wing
      px(ctx, cx - 2, cy - 13, 1, 4, '#64748b');
      px(ctx, cx + 1, cy - 13, 1, 4, '#64748b');
      px(ctx, cx - 6, cy - 17, 11, 5, '#cbd5e1');
      px(ctx, cx - 5, cy - 18, 9, 4, '#f8fafc');
      px(ctx, cx - 4, cy - 16, 6, 2, '#e2e8f0'); // Folded wing contour
      px(ctx, cx - 7, cy - 18, 3, 2, '#e2e8f0'); // Tail feathers
      // Graceful S-curved neck + head + dark eye + skyward golden beak!
      px(ctx, cx + 2, cy - 23, 3, 6, '#f8fafc');
      px(ctx, cx + 1, cy - 24, 4, 3, '#ffffff');
      px(ctx, cx + 4, cy - 23, 1, 1, '#1e293b'); // Crisp stone eye
      px(ctx, cx + 5, cy - 25, 3, 2, '#f59e0b'); // Golden beak tilted skyward!
      px(ctx, cx + 7, cy - 26, 2, 1, '#fbbf24');
    }

    function drawArchedWoodenBridge(ctx, tx0 = 8, ty0 = 24, tw = 2, th = 5) {
      const x0 = tx0 * TILE;
      const y0 = ty0 * TILE;
      const w = tw * TILE;
      const h = th * TILE;

      px(ctx, x0 - 2, y0 + 16, w + 4, h - 32, 'rgba(12, 34, 58, 0.24)');
      for (const py of [y0 + 20, y0 + 42, y0 + 60]) {
        px(ctx, x0 + 2, py, 4, 10, '#422a1a');
        px(ctx, x0 + w - 6, py, 4, 10, '#422a1a');
      }

      px(ctx, x0 + 1, y0 + 2, w - 2, h - 4, '#5e3a20');
      for (let py = y0 + 4; py < y0 + h - 4; py += 5) {
        const rel = Math.abs((py - (y0 + h / 2)) / (h / 2));
        const plankCol = rel < 0.35 ? '#d09458' : (rel < 0.7 ? '#b87c44' : '#9c6635');
        px(ctx, x0 + 3, py, w - 6, 4, plankCol);
        px(ctx, x0 + 3, py + 4, w - 6, 1, '#6b4226');
      }

      px(ctx, x0 + 1, y0 + 3, 3, h - 6, '#7a4b29');
      px(ctx, x0 + 2, y0 + 3, 1, h - 6, '#d9a46c');
      px(ctx, x0 + w - 4, y0 + 3, 3, h - 6, '#7a4b29');
      px(ctx, x0 + w - 3, y0 + 3, 1, h - 6, '#d9a46c');
      for (const postY of [y0 + 2, y0 + 22, y0 + 42, y0 + 60, y0 + h - 7]) {
        px(ctx, x0, postY, 5, 5, '#4b2d18');
        px(ctx, x0 + 1, postY + 1, 3, 3, '#c88c52');
        px(ctx, x0 + w - 5, postY, 5, 5, '#4b2d18');
        px(ctx, x0 + w - 4, postY + 1, 3, 3, '#c88c52');
      }
    }

    function drawHorizontalBridge(ctx, tx0, ty0, tw, th) {
      // Hand-crafted wide horizontal arched cedar bridge spanning West River -> West Lighthouse Peninsula!
      const x0 = tx0 * TILE;
      const y0 = ty0 * TILE;
      const w = tw * TILE;
      const h = th * TILE;
      px(ctx, x0 + 6, y0 + h - 2, w - 12, 8, 'rgba(12, 34, 58, 0.26)');
      for (let px0 = x0 + 12; px0 < x0 + w - 10; px0 += 22) {
        px(ctx, px0, y0 + h - 2, 5, 10, '#422a1a');
      }
      px(ctx, x0 + 1, y0 + 2, w - 2, h - 4, '#5e3a20');
      for (let px0 = x0 + 3; px0 < x0 + w - 4; px0 += 5) {
        const rel = Math.abs((px0 - (x0 + w / 2)) / (w / 2));
        const col = rel < 0.35 ? '#d69c5e' : (rel < 0.7 ? '#bc8147' : '#a16b38');
        px(ctx, px0, y0 + 4, 4, h - 8, col);
        px(ctx, px0 + 4, y0 + 4, 1, h - 8, '#6b4226');
      }
      // Top & bottom curved wooden handrails + bollards + bridgehead lanterns!
      px(ctx, x0 + 2, y0 + 2, w - 4, 3, '#7a4b29');
      px(ctx, x0 + 2, y0 + 3, w - 4, 1, '#e0ac73');
      px(ctx, x0 + 2, y0 + h - 5, w - 4, 3, '#7a4b29');
      px(ctx, x0 + 2, y0 + h - 4, w - 4, 1, '#e0ac73');
      for (let bx = x0 + 2; bx <= x0 + w - 7; bx += 22) {
        px(ctx, bx, y0, 5, 6, '#4b2d18');
        px(ctx, bx + 1, y0 + 1, 3, 3, '#d49a60');
        px(ctx, bx, y0 + h - 6, 5, 6, '#4b2d18');
        px(ctx, bx + 1, y0 + h - 5, 3, 3, '#d49a60');
      }
    }

    function drawPostOffice(ctx, tx0, ty0) {
      // Cobalt-slate roof Time-Delayed Post Office (`tx 27..31, ty 4..7`, 80×64px)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      px(ctx, x - 2, y + 54, 84, 11, 'rgba(18, 24, 38, 0.24)');
      // Cream timber lower facade & stone foundation
      px(ctx, x + 3, y + 26, 74, 32, '#f3e5c8');
      px(ctx, x + 3, y + 53, 74, 6, '#94a3b8');
      px(ctx, x + 3, y + 26, 4, 32, '#d8c39b');
      px(ctx, x + 73, y + 26, 4, 32, '#d8c39b');
      // Pitched slate-blue shingle roof
      px(ctx, x - 2, y + 14, 84, 15, '#2b4c7e');
      px(ctx, x + 3, y + 6, 74, 10, '#365f9b');
      px(ctx, x + 10, y + 1, 60, 6, '#4876b5');
      for (let rx = x + 2; rx < x + 78; rx += 8) {
        px(ctx, rx, y + 20, 6, 2, '#1e3a5f');
        px(ctx, rx + 3, y + 12, 5, 2, '#284a77');
      }
      // Gable brass clock & envelope emblem
      px(ctx, x + 34, y + 9, 12, 12, '#fef3c7');
      px(ctx, x + 35, y + 10, 10, 10, '#ffffff');
      px(ctx, x + 39, y + 11, 2, 5, '#1e293b');
      px(ctx, x + 39, y + 14, 4, 1, '#1e293b');
      // Warm glazed windows & arched oak post door
      px(ctx, x + 10, y + 34, 16, 12, '#334155');
      px(ctx, x + 12, y + 36, 12, 8, '#fde68a');
      px(ctx, x + 54, y + 34, 16, 12, '#334155');
      px(ctx, x + 56, y + 36, 12, 8, '#fde68a');
      px(ctx, x + 32, y + 35, 16, 24, '#6b4226');
      px(ctx, x + 34, y + 37, 12, 10, '#bae6fd');
      px(ctx, x + 44, y + 48, 2, 3, '#fbbf24');
      // Crisp Crimson Vintage Pillar Postbox on porch!
      px(ctx, x + 6, y + 48, 8, 13, '#dc2626');
      px(ctx, x + 5, y + 46, 10, 3, '#991b1b');
      px(ctx, x + 8, y + 51, 4, 2, '#1e293b');
    }

    function drawVinylKiosk(ctx, tx0, ty0) {
      // Warm Cedar Street Vinyl Music Pavilion (`tx 35..38, ty 5..8`, 64×64px)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      px(ctx, x - 1, y + 53, 66, 10, 'rgba(18, 24, 38, 0.24)');
      // Warm walnut booth walls + counter + vinyl record shelf
      px(ctx, x + 4, y + 24, 56, 32, '#8b5a34');
      px(ctx, x + 7, y + 27, 50, 17, '#1e2436');
      // Colorful album sleeves displayed inside window
      for (let i = 0; i < 5; i += 1) {
        const cols = ['#f472b6', '#38bdf8', '#fbbf24', '#34d399', '#a78bfa'];
        px(ctx, x + 10 + i * 9, y + 31, 7, 9, cols[i]);
        px(ctx, x + 12 + i * 9, y + 33, 3, 3, '#fffbeb');
      }
      // Counter ledge
      px(ctx, x + 3, y + 44, 58, 4, '#d69f66');
      px(ctx, x + 6, y + 48, 52, 8, '#6e4323');
      // Striped retro awning & rooftop vinyl emblem!
      for (let i = 0; i < 8; i += 1) {
        px(ctx, x + i * 8, y + 14, 8, 11, i % 2 === 0 ? '#e11d48' : '#fef3c7');
      }
      px(ctx, x + 2, y + 7, 60, 8, '#4c2c1a');
      // Iconic vinyl record sign perched atop the kiosk
      px(ctx, x + 23, y + 1, 18, 13, '#0f172a');
      px(ctx, x + 25, y + 2, 14, 11, '#1e293b');
      px(ctx, x + 29, y + 5, 6, 5, '#f43f5e');
      px(ctx, x + 31, y + 7, 2, 1, '#fef08a');
    }

    function drawNeighborCottage(ctx, tx0, ty0, roofMain, roofHi, nameTag) {
      // Cozy East Street Resident Cottage (64×64px, 4×4 tiles)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      px(ctx, x - 2, y + 52, 68, 11, 'rgba(18, 24, 38, 0.24)');
      px(ctx, x + 4, y + 26, 56, 30, '#f5ebd6');
      px(ctx, x + 4, y + 51, 56, 5, '#9ca3af');
      // Pitched cozy roof + chimney
      px(ctx, x + 48, y + 4, 8, 14, '#7c5339');
      px(ctx, x - 1, y + 15, 66, 13, roofMain);
      px(ctx, x + 4, y + 8, 56, 8, roofHi);
      px(ctx, x + 12, y + 3, 40, 6, roofHi);
      // Warm windows with flowerboxes + oak front door
      px(ctx, x + 9, y + 33, 13, 11, '#475569');
      px(ctx, x + 11, y + 35, 9, 7, '#fde68a');
      px(ctx, x + 8, y + 44, 15, 4, '#6b4226');
      px(ctx, x + 10, y + 42, 3, 2, '#fb7185');
      px(ctx, x + 15, y + 42, 3, 2, '#facc15');
      px(ctx, x + 42, y + 33, 13, 11, '#475569');
      px(ctx, x + 44, y + 35, 9, 7, '#fde68a');
      px(ctx, x + 26, y + 36, 12, 20, '#7c4a26');
      px(ctx, x + 35, y + 46, 2, 2, '#fbbf24');
      // Cute garden mailbox & wooden nameplate
      px(ctx, x + 56, y + 46, 6, 9, '#475569');
      px(ctx, x + 55, y + 45, 8, 4, roofMain);
      if (nameTag) {
        px(ctx, x + 16, y + 24, 32, 8, '#5c3a21');
        px(ctx, x + 17, y + 25, 30, 6, '#f6e7c8');
      }
    }

    function drawBulletinBoard(ctx, tx0, ty0) {
      const x = tx0 * TILE + 2;
      const y = ty0 * TILE + 4;
      px(ctx, x + 1, y + 22, 26, 4, 'rgba(18, 24, 38, 0.24)');
      px(ctx, x + 4, y + 10, 3, 14, '#5e3a20');
      px(ctx, x + 21, y + 10, 3, 14, '#5e3a20');
      px(ctx, x, y + 2, 28, 16, '#6b4226');
      px(ctx, x + 2, y + 4, 24, 12, '#c89b62');
      // Pinned pastel town notices!
      px(ctx, x + 4, y + 6, 6, 7, '#fef9c3');
      px(ctx, x + 12, y + 5, 7, 8, '#e0f2fe');
      px(ctx, x + 20, y + 7, 5, 6, '#fce7f3');
      px(ctx, x + 6, y + 5, 2, 2, '#ef4444');
      px(ctx, x + 15, y + 4, 2, 2, '#3b82f6');
      // Small shingle canopy top
      px(ctx, x - 2, y, 32, 3, '#4b2d18');
    }

    function drawValleyArchway(ctx, x, y, vertical = true) {
      // Hand-crafted Wooden Archway Portal Gate between Town <-> Sandbox!
      if (vertical) {
        px(ctx, x + 2, y + 2, 8, 12, '#5e3a20');
        px(ctx, x + 2, y + 54, 8, 12, '#5e3a20');
        px(ctx, x, y + 8, 12, 4, '#8a5730');
        px(ctx, x, y + 58, 12, 4, '#8a5730');
        // Hanging warm archway lantern on top pillar
        px(ctx, x + 3, y + 14, 5, 6, '#fde047');
        px(ctx, x + 3, y + 48, 5, 6, '#fde047');
        // Wooden directional arrow signpost
        px(ctx, x + 1, y - 4, 16, 8, '#7c4a26');
        px(ctx, x + 2, y - 3, 14, 6, '#efe0be');
      } else {
        px(ctx, x + 2, y, 8, 60, '#5e3a20');
      }
    }

    function drawFerryDock(ctx, tx0, ty0) {
      // South Bay Expansion Ferry Pier + Moored Rowboat + Expansion Route Sign (`tx 31..35, ty 32..36`)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      // Timber pier planks jutting into bay (`tx 32..34, ty 32..35`)
      px(ctx, x + 16, y, 48, 62, '#6b4226');
      for (let py = y + 2; py < y + 60; py += 5) {
        px(ctx, x + 18, py, 44, 4, py % 10 === 2 ? '#c2884f' : '#b27842');
      }
      // Corner bollards & warm dock lantern
      for (const [bx, by] of [[x + 16, y + 2], [x + 59, y + 2], [x + 16, y + 56], [x + 59, y + 56]]) {
        px(ctx, bx, by, 5, 6, '#4b2d18');
        px(ctx, bx + 1, by + 1, 3, 3, '#d49a60');
      }
      px(ctx, x + 59, y + 46, 5, 10, '#1e293b');
      px(ctx, x + 60, y + 48, 3, 4, '#fde047');
      // Moored white-and-blue wooden rowboat bobbing beside the pier
      px(ctx, x + 2, y + 36, 14, 24, '#f8fafc');
      px(ctx, x + 4, y + 38, 10, 20, '#38bdf8');
      px(ctx, x + 5, y + 44, 8, 4, '#b87c44');
      px(ctx, x + 5, y + 52, 8, 3, '#b87c44');
    }

    function drawScenicEmptyPlotPad(ctx, sv, tx, ty, w, h, style) {
      const x0 = tx * TILE;
      const y0 = ty * TILE;
      const pw = w * TILE;
      const ph = h * TILE;
      if (style === 'market_rug') {
        px(ctx, x0 + 2, y0 + 3, pw - 4, ph - 5, 'rgba(138, 102, 62, 0.28)');
        px(ctx, x0 + 4, y0 + 4, pw - 8, ph - 8, '#dec293');
        px(ctx, x0 + 6, y0 + 6, pw - 12, ph - 12, '#efe0be');
        px(ctx, x0 + 6, y0 + 8, pw - 12, 2, '#d49a6a');
        px(ctx, x0 + 6, y0 + ph - 10, pw - 12, 2, '#d49a6a');
        for (const [cx0, cy0] of [[x0 + 3, y0 + 3], [x0 + pw - 6, y0 + 3], [x0 + 3, y0 + ph - 6], [x0 + pw - 6, y0 + ph - 6]]) {
          px(ctx, cx0, cy0, 3, 3, '#7c4a26');
        }
        return;
      }
      px(ctx, x0 + 6, y0 + 5, pw - 12, ph - 10, 'rgba(176, 228, 126, 0.24)');
      px(ctx, x0 + 10, y0 + 9, pw - 20, ph - 18, 'rgba(218, 198, 152, 0.34)');
      px(ctx, x0 + 8, y0 + 8, 4, 3, '#cbd5e1');
      px(ctx, x0 + pw - 12, y0 + 8, 4, 3, '#cbd5e1');
      px(ctx, x0 + 8, y0 + ph - 11, 4, 3, '#cbd5e1');
      px(ctx, x0 + pw - 12, y0 + ph - 11, 4, 3, '#cbd5e1');
      if (sv?.complete) {
        blit(ctx, sv, 2, 13, tx, ty + h - 1);
      }
      px(ctx, x0 + pw - 11, y0 + ph - 13, 2, 8, '#6b4226');
      px(ctx, x0 + pw - 15, y0 + ph - 16, 10, 5, '#b67d47');
      px(ctx, x0 + pw - 14, y0 + ph - 15, 8, 3, '#ebd4a7');
    }

    function bakeTownGround(ctx, weather) {
      const def = SCENES.town;
      const sv = assets.serene;
      const isSnow = Boolean(weather?.is_snow || weather?.condition === 'snow');
      const streetLamps = [
        [17, 14], [25, 14], [17, 20], [25, 20],
        [20, 9], [27, 20], [34, 15], [13, 20], [42, 15], [31, 30],
      ];

      // 1. Multi-layered textured meadow grass base
      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          const hash = (tx * 73 + ty * 137 + (tx * ty) * 19) & 255;
          if (sv?.complete) {
            blit(ctx, sv, 3 + (hash % 3), 0, tx, ty);
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#74b861');
          }
          if (hash % 7 === 0) {
            px(ctx, tx * TILE + 2, ty * TILE + 2, 12, 12, 'rgba(176, 232, 114, 0.14)');
          } else if (hash % 11 === 0) {
            px(ctx, tx * TILE + 1, ty * TILE + 3, 13, 10, 'rgba(48, 106, 52, 0.10)');
          }
          if (
            ty > townCliffBottomY(tx)
            && ty < townSouthShoreY(tx)
            && tx > townWestRiverMaxX(ty)
            && tx < townEastHillMinX(ty)
            && !isTownRoad(tx, ty)
            && !isTownWater(tx, ty)
            && !isTownBeach(tx, ty)
          ) {
            if (hash % 5 === 1) {
              const gx = tx * TILE + 3 + (hash % 8);
              const gy = ty * TILE + 5 + ((hash >> 3) % 7);
              px(ctx, gx, gy, 1, 3, '#4c8c42');
              px(ctx, gx + 1, gy + 1, 1, 2, '#99dc6e');
              px(ctx, gx + 2, gy, 1, 3, '#589c4c');
            } else if (hash % 9 === 2) {
              const cx0 = tx * TILE + 4 + (hash % 7);
              const cy0 = ty * TILE + 4 + ((hash >> 2) % 7);
              px(ctx, cx0, cy0 + 1, 3, 1, '#589949');
              px(ctx, cx0 + 1, cy0, 1, 3, '#a4e378');
            }
          }
        }
      }

      // 2. Organic Winding Dirt Footpaths & Rounded Cobblestone Waterbird Plaza!
      for (let ty = 3; ty < def.rows - 3; ty += 1) {
        for (let tx = 3; tx < def.cols; tx += 1) {
          if (!isTownRoad(tx, ty)) continue;
          const x0 = tx * TILE;
          const y0 = ty * TILE;
          const hash = (tx * 37 + ty * 61) & 255;
          if (sv?.complete) {
            const dirtCol = hash % 4 === 0 ? 9 : 10;
            const dirtRow = dirtCol === 9 ? (1 + (hash % 3)) : 2;
            blit(ctx, sv, dirtCol, dirtRow, tx, ty);
          } else {
            px(ctx, x0, y0, TILE, TILE, '#cfa468');
          }

          const inAlley = ty >= 9 && ty <= 10 && tx >= 15 && tx <= 38;
          if (sv?.complete && (isTownSquare(tx, ty) || inAlley || hash % 7 === 0)) {
            blit(ctx, sv, (tx + ty) % 3, 3 + (ty % 2), tx, ty);
          }

          const rN = isTownRoad(tx, ty - 1);
          const rS = isTownRoad(tx, ty + 1);
          const rW = isTownRoad(tx - 1, ty);
          const rE = isTownRoad(tx + 1, ty);
          if (!rN) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((tx * 5 + i) % 4 === 0) ? 3 : 2;
              px(ctx, x0 + i, y0, 2, d, '#6fb25d');
              px(ctx, x0 + i, y0 + d, 2, 1, '#9c7848');
            }
          }
          if (!rS) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((tx * 7 + i) % 4 === 0) ? 3 : 2;
              px(ctx, x0 + i, y0 + TILE - d, 2, d, '#68aa56');
              px(ctx, x0 + i, y0 + TILE - d - 1, 2, 1, '#b68a52');
            }
          }
          if (!rW) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((ty * 5 + i) % 4 === 0) ? 3 : 2;
              px(ctx, x0, y0 + i, d, 2, '#6fb25d');
              px(ctx, x0 + d, y0 + i, 1, 2, '#9c7848');
            }
          }
          if (!rE) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((ty * 3 + i) % 4 === 0) ? 3 : 2;
              px(ctx, x0 + TILE - d, y0 + i, d, 2, '#68aa56');
              px(ctx, x0 + TILE - d - 1, y0 + i, 1, 2, '#b68a52');
            }
          }
          if (!rN && !rW) px(ctx, x0, y0, 5, 5, '#6fb25d');
          if (!rN && !rE) px(ctx, x0 + TILE - 5, y0, 5, 5, '#6fb25d');
          if (!rS && !rW) px(ctx, x0, y0 + TILE - 5, 5, 5, '#68aa56');
          if (!rS && !rE) px(ctx, x0 + TILE - 5, y0 + TILE - 5, 5, 5, '#68aa56');
        }
      }

      // 3. Organic Curved Natural Terrain Borders!
      for (let tx = 0; tx < def.cols; tx += 1) {
        const botY = townCliffBottomY(tx);
        for (let ty = 0; ty <= botY; ty += 1) {
          if (sv?.complete) {
            if (ty === 0) blit(ctx, sv, 1 + (tx % 4), 7, tx, ty);
            else if (ty === botY) blit(ctx, sv, (tx % 2 === 0) ? 1 : 4, 10, tx, ty);
            else blit(ctx, sv, 2 + ((tx + ty) % 2), 8, tx, ty);
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, ty === botY ? '#7a6c60' : '#5a8f4d');
          }
        }
        px(ctx, tx * TILE, (botY + 1) * TILE, TILE, 4, 'rgba(26, 36, 28, 0.22)');
      }

      // NW Mountain Waterfall cascading into West River
      px(ctx, 1 * TILE + 2, 1 * TILE + 6, 2 * TILE + 8, 3 * TILE + 10, '#38bdf8');
      px(ctx, 1 * TILE + 6, 1 * TILE + 6, 2 * TILE, 3 * TILE + 10, '#7dd3fc');
      px(ctx, 1 * TILE, 1 * TILE + 6, 3, 3 * TILE + 8, '#5c524a');
      px(ctx, 3 * TILE + 9, 1 * TILE + 6, 3, 3 * TILE + 8, '#5c524a');

      // Curved East Foothills (leaving ty 15..19 open for East Archway Portal -> Sandbox!)
      for (let ty = 3; ty < def.rows - 4; ty += 1) {
        const minX = townEastHillMinX(ty);
        for (let tx = minX; tx < def.cols; tx += 1) {
          if (sv?.complete) {
            if (tx === minX) blit(ctx, sv, 0, 8 + (ty % 2), tx, ty);
            else blit(ctx, sv, 2 + (tx % 2), 8, tx, ty);
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#6e655c');
          }
        }
        if (minX < def.cols) px(ctx, minX * TILE - 3, ty * TILE, 3, TILE, 'rgba(26, 36, 28, 0.16)');
      }

      // Sweeping Crescent Golden Sandy Beach Cove (town:bottle_cove)
      for (let ty = 30; ty <= 34; ty += 1) {
        for (let tx = 17; tx <= 28; tx += 1) {
          if (!isTownBeach(tx, ty)) continue;
          const x0 = tx * TILE;
          const y0 = ty * TILE;
          px(ctx, x0, y0, TILE, TILE, '#ebd396');
          const h = (tx * 29 + ty * 47) & 15;
          px(ctx, x0 + 3 + (h % 8), y0 + 4 + ((h >> 1) % 7), 2, 1, '#d6b66f');
          px(ctx, x0 + 8 - (h % 5), y0 + 10, 2, 1, '#f7e6b8');
          const bN = isTownBeach(tx, ty - 1);
          const bW = isTownBeach(tx - 1, ty);
          const bE = isTownBeach(tx + 1, ty);
          if (!bN) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((tx * 3 + i) % 4 === 0) ? 4 : 2;
              px(ctx, x0 + i, y0, 2, d, '#6fb25d');
              px(ctx, x0 + i, y0 + d, 2, 1, '#c8aa68');
            }
          }
          if (!bW) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((ty * 3 + i) % 4 === 0) ? 4 : 2;
              px(ctx, x0, y0 + i, d, 2, '#6fb25d');
            }
          }
          if (!bE) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((ty * 5 + i) % 4 === 0) ? 4 : 2;
              px(ctx, x0 + TILE - d, y0 + i, d, 2, '#6fb25d');
            }
          }
          if (!bN && !bW) px(ctx, x0, y0, 6, 6, '#6fb25d');
          if (!bN && !bE) px(ctx, x0 + TILE - 6, y0, 6, 6, '#6fb25d');
        }
      }

      // Unified Organic Water Layer (West River + SW Creek + South Bay)
      for (let ty = 3; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          if (!isTownWater(tx, ty)) continue;
          const x0 = tx * TILE;
          const y0 = ty * TILE;
          if (sv?.complete) blit(ctx, sv, 12, 1, tx, ty);
          else px(ctx, x0, y0, TILE, TILE, '#4ea6e0');

          const wN = ty > 0 && isTownWater(tx, ty - 1);
          const wS = ty < def.rows - 1 && isTownWater(tx, ty + 1);
          const wW = tx > 0 && isTownWater(tx - 1, ty);
          const wE = tx < def.cols - 1 && isTownWater(tx + 1, ty);
          const beachN = ty > 0 && isTownBeach(tx, ty - 1);

          if (!wN && ty > townCliffBottomY(tx) + 1) {
            if (beachN) {
              px(ctx, x0, y0, TILE, 3, '#d6b66f');
              px(ctx, x0, y0 + 3, TILE, 2, '#93d9ff');
              px(ctx, x0 + 2, y0 + 4, 10, 1, 'rgba(255,255,255,0.65)');
            } else {
              px(ctx, x0, y0, TILE, 3, '#5d9b4d');
              px(ctx, x0, y0 + 3, TILE, 3, '#9a774b');
              px(ctx, x0, y0 + 6, TILE, 1, '#7dd3fc');
            }
          }
          if (!wS) {
            px(ctx, x0, y0 + TILE - 3, TILE, 3, '#5d9b4d');
            px(ctx, x0, y0 + TILE - 5, TILE, 2, '#9a774b');
            px(ctx, x0, y0 + TILE - 6, TILE, 1, '#7dd3fc');
          }
          if (!wW) {
            px(ctx, x0, y0, 3, TILE, '#5d9b4d');
            px(ctx, x0 + 3, y0, 2, TILE, '#9a774b');
          }
          if (!wE) {
            px(ctx, x0 + TILE - 3, y0, 3, TILE, '#5d9b4d');
            px(ctx, x0 + TILE - 5, y0, 2, TILE, '#9a774b');
          }
          if (!wN && !wW && !beachN) px(ctx, x0, y0, 5, 5, '#68aa56');
          if (!wN && !wE && !beachN) px(ctx, x0 + TILE - 5, y0, 5, 5, '#68aa56');
          if (!wS && !wW) px(ctx, x0, y0 + TILE - 5, 5, 5, '#68aa56');
          if (!wS && !wE) px(ctx, x0 + TILE - 5, y0 + TILE - 5, 5, 5, '#68aa56');
        }
      }

      // Creek lily pads & emerald cattails
      for (const [lx, ly, hasPink] of [[5, 25, true], [11, 27, false], [12, 30, true]]) {
        const px0 = lx * TILE + 4;
        const py0 = ly * TILE + 5;
        px(ctx, px0, py0, 7, 5, '#2f855a');
        px(ctx, px0 + 1, py0 + 1, 5, 3, '#48bb78');
        if (hasPink) {
          px(ctx, px0 + 2, py0, 3, 2, '#f472b6');
          px(ctx, px0 + 3, py0, 1, 1, '#fef08a');
        }
      }
      for (const [rx, ry] of [[4, 23], [11, 25], [14, 29], [15, 32], [5, 31]]) {
        const rx0 = rx * TILE + 5;
        const ry0 = ry * TILE + 6;
        px(ctx, rx0, ry0, 1, 7, '#2f7d44');
        px(ctx, rx0 + 3, ry0 + 1, 1, 6, '#3e9650');
        px(ctx, rx0 - 1, ry0 - 1, 3, 3, '#78350f');
      }

      // 4. Pure Cozy Town Civic Architecture, Bridges, Portals & Market Rugs!
      if (sv?.complete) {
        // 4a. NW Raised Stone Terrace + Blue-roof Home Cottage
        blitRect(ctx, sv, 0, 112, 96, 64, 5 * TILE, 5 * TILE, 96, 64);
        blit(ctx, sv, 10, 37, 6, 3, 5, 4);

        // 4b. North Cultural Street: Cafe, Bookstore, Time-Delayed Post Office & Street Vinyl Pavilion!
        blit(ctx, sv, 0, 25, 15, 4, 5, 4);
        blit(ctx, sv, 6, 29, 21, 4, 4, 4);
        drawPostOffice(ctx, 27, 4);
        drawVinylKiosk(ctx, 35, 5);

        // 4c. Central Gift Shop & Two Charming East-Street Neighbor Cottages!
        blit(ctx, sv, 10, 29, 28, 14, 5, 4);
        drawNeighborCottage(ctx, 34, 21, '#4b8662', '#64a37d', true);  // Neighbor #1: Sage Cottage
        drawNeighborCottage(ctx, 39, 21, '#c48332', '#df9f49', true);  // Neighbor #2: Honey Cottage

        // 4d. Bridges & Regional Portals!
        drawHorizontalBridge(ctx, 1, 18, 6, 3);                        // West River Bridge -> West Peninsula!
        drawArchedWoodenBridge(ctx, 8, 24, 2, 5);                      // SW Creek Park Footbridge
        drawValleyArchway(ctx, 45 * TILE + 2, 15 * TILE + 6, true);    // East Valley Archway -> Sandbox!
        drawFerryDock(ctx, 31, 32);                                    // South Bay Expansion Ferry Dock!

        // 4e. Town-Native Cozy Street Stalls (3 scenic rugs/clearings — ZERO farm/ranch clutter!)
        drawScenicEmptyPlotPad(ctx, sv, 24, 24, 4, 3, 'market_rug');   // plot:market_stall_1
        drawScenicEmptyPlotPad(ctx, sv, 29, 24, 4, 3, 'market_rug');   // plot:market_stall_2
        drawScenicEmptyPlotPad(ctx, sv, 12, 15, 4, 4, 'clearing');     // plot:plaza_west

        // 4f. Central Waterbird Stone Fountain Plaza + Wooden Town Bulletin Board + Streetlamps!
        drawWaterbirdFountainBase(ctx, 20 * TILE, 16 * TILE);
        drawBulletinBoard(ctx, 18, 14);
        blit(ctx, sv, 2, 12, 19, 16);
        blit(ctx, sv, 4, 12, 23, 16);
        blit(ctx, sv, 5, 12, 19, 18);
        blit(ctx, sv, 3, 12, 23, 18);

        for (const [lx, ly] of streetLamps) {
          px(ctx, lx * TILE + 7, ly * TILE + 2, 2, 13, '#334155');
          px(ctx, lx * TILE + 5, ly * TILE, 6, 5, '#1e293b');
          px(ctx, lx * TILE + 6, ly * TILE + 1, 4, 3, '#fde047');
        }

        // 5. Charming Town Street Details (mailboxes, flower boxes, benches, shrubs, blossoms)
        blit(ctx, sv, 7, 16, 11, 6, 1, 2);
        blit(ctx, sv, 8, 13, 14, 7, 1, 2);
        blit(ctx, sv, 4, 18, 20, 7, 1, 1);
        blit(ctx, sv, 5, 18, 25, 7, 1, 1);
        blit(ctx, sv, 6, 18, 33, 17, 1, 1);
        blit(ctx, sv, 7, 18, 12, 21, 1, 1);
        blit(ctx, sv, 7, 12, 14, 12);
        blit(ctx, sv, 7, 12, 26, 12);
        blit(ctx, sv, 7, 12, 39, 11);
        blit(ctx, sv, 7, 12, 33, 22);
        blit(ctx, sv, 7, 12, 43, 22);

        const blossoms = [
          [5, 11, 2], [11, 12, 4], [15, 20, 5], [26, 13, 3], [33, 9, 4], [40, 10, 2],
          [11, 28, 3], [17, 30, 5], [37, 29, 4], [41, 29, 2], [7, 17, 4], [43, 14, 2],
        ];
        for (const [fx, fy, fc] of blossoms) blit(ctx, sv, fc, 12, fx, fy);
        blit(ctx, sv, 15, 29, 13, 24, 2, 1);
        if (isSnow) px(ctx, 0, 0, def.cols * TILE, def.rows * TILE, 'rgba(235, 245, 255, 0.22)');
      }
    }

    function bakeSandboxGround(ctx, weather) {
      // Fixed Scenic Natural Frame for `sandbox` (44×32): North Cliff + Crystal Mine Mouth, West Archway, East Hill, South Brook!
      const def = SCENES.sandbox;
      const sv = assets.serene;
      const isSnow = Boolean(weather?.is_snow || weather?.condition === 'snow');

      // 1. Lush open valley meadow base
      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          const hash = (tx * 67 + ty * 131 + (tx * ty) * 17) & 255;
          if (sv?.complete) blit(ctx, sv, 3 + (hash % 3), 0, tx, ty);
          else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#74b861');
          if (hash % 9 === 0) px(ctx, tx * TILE + 2, ty * TILE + 2, 12, 12, 'rgba(176, 232, 114, 0.14)');
          else if (hash % 13 === 0) px(ctx, tx * TILE + 2, ty * TILE + 3, 12, 10, 'rgba(48, 106, 52, 0.08)');
          if (tx >= 4 && tx <= 39 && ty >= 5 && ty <= 27 && hash % 7 === 1) {
            px(ctx, tx * TILE + 4 + (hash % 7), ty * TILE + 6, 1, 3, '#4c8c42');
            px(ctx, tx * TILE + 5 + (hash % 7), ty * TILE + 7, 1, 2, '#99dc6e');
          }
        }
      }

      // 2. Curved North Cliff + Natural Crystal Mine Cave Mouth (`tx 20..26, ty 1..4`)
      for (let tx = 0; tx < def.cols; tx += 1) {
        const botY = sandboxCliffBottomY(tx);
        for (let ty = 0; ty <= botY; ty += 1) {
          if (sv?.complete) {
            if (ty === 0) blit(ctx, sv, 1 + (tx % 4), 7, tx, ty);
            else if (ty === botY) blit(ctx, sv, (tx % 2 === 0) ? 1 : 4, 10, tx, ty);
            else blit(ctx, sv, 2 + ((tx + ty) % 2), 8, tx, ty);
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#6e655c');
          }
        }
        px(ctx, tx * TILE, (botY + 1) * TILE, TILE, 4, 'rgba(26, 36, 28, 0.20)');
      }
      // Natural Crystal Mine Cave carved right into North Cliff!
      if (sv?.complete) {
        blit(ctx, sv, 0, 17, 20, 2, 2, 2);
        blit(ctx, sv, 2, 17, 25, 2, 2, 2);
      }
      px(ctx, 22 * TILE + 2, 1 * TILE + 4, 3 * TILE - 4, 2 * TILE + 12, '#171923');
      px(ctx, 22 * TILE, 1 * TILE + 4, 4, 2 * TILE + 12, '#6b4226');
      px(ctx, 25 * TILE - 4, 1 * TILE + 4, 4, 2 * TILE + 12, '#6b4226');
      px(ctx, 22 * TILE - 1, 1 * TILE + 2, 3 * TILE + 2, 5, '#8a5730');
      px(ctx, 22 * TILE + 4, 3 * TILE + 14, 3 * TILE - 8, 16, '#8b8378');
      for (let r = 0; r < 5; r += 1) px(ctx, 23 * TILE - 2, 3 * TILE + 8 + r * 5, 20, 2, '#5e3c24');
      px(ctx, 23 * TILE + 1, 3 * TILE + 6, 2, 24, '#cbd5e1');
      px(ctx, 23 * TILE + 13, 3 * TILE + 6, 2, 24, '#cbd5e1');
      px(ctx, 23 * TILE + 6, 1 * TILE + 10, 4, 5, '#fde047');

      // 3. East Rolling Hillside & West Woodland Rim (with wide open West Archway at ty 14..18!)
      for (let ty = 3; ty < def.rows - 2; ty += 1) {
        const minX = sandboxEastHillMinX(ty);
        for (let tx = minX; tx < def.cols; tx += 1) {
          if (sv?.complete) blit(ctx, sv, tx === minX ? 0 : (2 + (tx % 2)), 8 + (ty % 2), tx, ty);
          else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#6e655c');
        }
        if (ty < 14 || ty > 18) {
          for (let tx = 0; tx <= 2; tx += 1) {
            if (sv?.complete) blit(ctx, sv, 2 + (tx % 2), 8, tx, ty);
            else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#5b7a4b');
          }
        }
      }

      // 4. South Sparkling Valley Brook (`ty >= sandboxSouthRimY(tx)`)
      for (let tx = 0; tx < def.cols; tx += 1) {
        const rimY = sandboxSouthRimY(tx);
        for (let ty = rimY; ty < def.rows; ty += 1) {
          if (sv?.complete) blit(ctx, sv, 12, 1, tx, ty);
          else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#4ea6e0');
          if (ty === rimY) {
            px(ctx, tx * TILE, ty * TILE, TILE, 3, '#5d9b4d');
            px(ctx, tx * TILE, ty * TILE + 3, TILE, 3, '#9a774b');
            px(ctx, tx * TILE, ty * TILE + 6, TILE, 1, '#7dd3fc');
          }
        }
      }

      // 5. Protected West Entrance Plaza & Carved Wooden Archway back to Town (`tx 0..3, ty 14..18`)
      for (let ty = 15; ty <= 17; ty += 1) {
        for (let tx = 0; tx <= 4; tx += 1) {
          if (sv?.complete) blit(ctx, sv, 10, 2, tx, ty);
          else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#cfa468');
        }
      }
      drawValleyArchway(ctx, 2 * TILE, 14 * TILE + 6, true);
      if (isSnow) px(ctx, 0, 0, def.cols * TILE, def.rows * TILE, 'rgba(235, 245, 255, 0.22)');
    }

    function drawRoundedClipPath(ctx, x, y, w, h, rTL, rTR, rBR, rBL) {
      ctx.beginPath();
      ctx.moveTo(x + rTL, y);
      ctx.lineTo(x + w - rTR, y);
      if (rTR > 0) ctx.quadraticCurveTo(x + w, y, x + w, y + rTR);
      ctx.lineTo(x + w, y + h - rBR);
      if (rBR > 0) ctx.quadraticCurveTo(x + w, y + h, x + w - rBR, y + h);
      ctx.lineTo(x + rBL, y + h);
      if (rBL > 0) ctx.quadraticCurveTo(x, y + h, x, y + h - rBL);
      ctx.lineTo(x, y + rTL);
      if (rTL > 0) ctx.quadraticCurveTo(x, y, x + rTL, y);
      ctx.closePath();
    }

    function drawSandboxAutoTiles(ctx, sb) {
      // Auto-Tile Ground Painter: seamless HD pixel textures sampled from Town with organic rounded edges!
      const tiles = sb?.tiles;
      if (!tiles || typeof tiles !== 'object') return;
      const at = (x, y) => tiles[`${x},${y}`] || '';
      const isPath = (t) => t === 'dirt' || t === 'cobble' || t === 'wood';

      for (const [key, kind] of Object.entries(tiles)) {
        const [tx, ty] = key.split(',').map(Number);
        if (!Number.isFinite(tx) || !Number.isFinite(ty)) continue;
        const x0 = tx * TILE;
        const y0 = ty * TILE;
        const hash = (tx * 37 + ty * 59) & 255;
        const hash2 = ((tx * 91 + ty * 43 + (tx ^ ty) * 19) & 255);

        if (kind === 'dirt' || kind === 'cobble' || kind === 'wood') {
          const sameOrPath = (x, y) => (kind === 'wood' ? at(x, y) === 'wood' : isPath(at(x, y)));
          const rN = sameOrPath(tx, ty - 1);
          const rS = sameOrPath(tx, ty + 1);
          const rW = sameOrPath(tx - 1, ty);
          const rE = sameOrPath(tx + 1, ty);
          const inset = kind === 'wood' ? 0.5 : 1.5;
          const mN = rN ? 0 : inset;
          const mS = rS ? 0 : inset;
          const mW = rW ? 0 : inset;
          const mE = rE ? 0 : inset;
          const rx = x0 + mW;
          const ry = y0 + mN;
          const rw = TILE - mW - mE;
          const rh = TILE - mN - mS;
          const rad = kind === 'wood' ? 1.5 : 4.5;
          const rTL = (!rN && !rW) ? rad : 0;
          const rTR = (!rN && !rE) ? rad : 0;
          const rBR = (!rS && !rE) ? rad : 0;
          const rBL = (!rS && !rW) ? rad : 0;
          const isVerticalWood = kind === 'wood' && (rN || rS) && !rW && !rE;
          const tex = isVerticalWood && assets['sbTile:wood_v']?.complete
            ? assets['sbTile:wood_v']
            : assets[`sbTile:${kind}`];
          const tileSpan = tex && tex.naturalWidth >= 128 ? 4 : 2;
          const srcX = (((tx % tileSpan) + tileSpan) % tileSpan) * 32;
          const srcY = (((ty % tileSpan) + tileSpan) % tileSpan) * 32;
          ctx.save();
          drawRoundedClipPath(ctx, rx, ry, rw, rh, rTL, rTR, rBR, rBL);
          ctx.clip();
          if (tex?.complete && tex.naturalWidth >= 64) {
            ctx.imageSmoothingEnabled = kind === 'cobble';
            if (kind === 'cobble') ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(tex, srcX, srcY, 32, 32, x0, y0, TILE, TILE);
          } else if (kind === 'dirt') {
            px(ctx, x0, y0, TILE, TILE, '#d5af76');
          } else if (kind === 'cobble') {
            px(ctx, x0, y0, TILE, TILE, '#c2b8a6');
          } else {
            px(ctx, x0, y0, TILE, TILE, '#b57b45');
          }
          // Soft grounding trim ONLY along outer edges exposed to grass (ZERO inner tile seams!)
          if (kind === 'wood') {
            if (!rN) px(ctx, rx, ry, rw, 1, 'rgba(68, 38, 18, 0.72)');
            if (!rS) px(ctx, rx, ry + rh - 1.2, rw, 1.2, 'rgba(50, 27, 12, 0.80)');
            if (!rW) px(ctx, rx, ry, 1, rh, 'rgba(68, 38, 18, 0.65)');
            if (!rE) px(ctx, rx + rw - 1, ry, 1, rh, 'rgba(50, 27, 12, 0.68)');
          } else if (kind === 'cobble') {
            if (!rN) px(ctx, rx, ry, rw, 1, 'rgba(92, 82, 68, 0.42)');
            if (!rS) px(ctx, rx, ry + rh - 1.2, rw, 1.2, 'rgba(72, 62, 50, 0.48)');
            if (!rW) px(ctx, rx, ry, 1, rh, 'rgba(92, 82, 68, 0.38)');
            if (!rE) px(ctx, rx + rw - 1, ry, 1, rh, 'rgba(72, 62, 50, 0.42)');
          } else {
            // Soft warm feathered earth-to-grass blend
            if (!rN) px(ctx, rx, ry, rw, 1.2, 'rgba(138, 114, 62, 0.30)');
            if (!rS) px(ctx, rx, ry + rh - 1.2, rw, 1.2, 'rgba(116, 94, 48, 0.32)');
            if (!rW) px(ctx, rx, ry, 1.2, rh, 'rgba(138, 114, 62, 0.26)');
            if (!rE) px(ctx, rx + rw - 1.2, ry, 1.2, rh, 'rgba(116, 94, 48, 0.28)');
          }
          ctx.restore();
          // Tiny organic grass blades softening outer path corners
          if (kind !== 'wood' && !rN && !rW) px(ctx, x0 + 1, y0 + 1, 2, 1.5, 'rgba(118, 156, 66, 0.72)');
          if (kind !== 'wood' && !rS && !rE) px(ctx, x0 + TILE - 3, y0 + TILE - 2.5, 2, 1.5, 'rgba(104, 142, 56, 0.72)');
        } else if (kind === 'flower') {
          const flImg = assets['sbTile:flower'];
          if (flImg?.complete && flImg.naturalWidth > 0) {
            const flip = ((tx * 13 + ty * 7) & 1) === 1;
            const ox = ((hash % 3) - 1) * 1.2;
            const oy = (((hash >> 2) % 3) - 1) * 0.9;
            ctx.save();
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            if (flip) {
              ctx.translate(x0 + TILE / 2 + ox, y0 + TILE / 2 + oy);
              ctx.scale(-1, 1);
              ctx.drawImage(flImg, -(TILE + 4) / 2, -(TILE + 3) / 2, TILE + 4, TILE + 3);
            } else {
              ctx.drawImage(flImg, x0 - 2 + ox, y0 - 2 + oy, TILE + 4, TILE + 3);
            }
            ctx.restore();
          } else {
            px(ctx, x0 + 1, y0 + 1, TILE - 2, TILE - 2, 'rgba(134, 210, 102, 0.30)');
            const palette = ['#fb7185', '#facc15', '#60a5fa', '#f472b6', '#ffffff'];
            for (let f = 0; f < 4; f += 1) {
              const fx = x0 + 2 + ((hash + f * 5) % 10);
              const fy = y0 + 2 + ((hash + f * 7) % 10);
              px(ctx, fx, fy + 2, 1, 2, '#2f7d44');
              px(ctx, fx - 1, fy, 3, 2, palette[(hash + f) % palette.length]);
            }
          }
        } else if (kind === 'pond') {
          const pN = at(tx, ty - 1) === 'pond';
          const pS = at(tx, ty + 1) === 'pond';
          const pW = at(tx - 1, ty) === 'pond';
          const pE = at(tx + 1, ty) === 'pond';
          const mN = pN ? 0 : 2.5;
          const mS = pS ? 0 : 2.0;
          const mW = pW ? 0 : 2.0;
          const mE = pE ? 0 : 2.0;
          const wx0 = x0 + mW;
          const wy0 = y0 + mN;
          const ww = TILE - mW - mE;
          const wh = TILE - mN - mS;
          const rTL = (!pN && !pW) ? 6.0 : 0;
          const rTR = (!pN && !pE) ? 6.0 : 0;
          const rBR = (!pS && !pE) ? 6.0 : 0;
          const rBL = (!pS && !pW) ? 6.0 : 0;
          // 1. Soft grassy-sand sunken shoreline rim (blends naturally into HD grass without grey box walls)
          ctx.save();
          drawRoundedClipPath(ctx, wx0 - (pW ? 0 : 1.6), wy0 - (pN ? 0 : 1.8), ww + (pW ? 0 : 1.6) + (pE ? 0 : 1.6), wh + (pN ? 0 : 1.8) + (pS ? 0 : 1.6), rTL + 1.2, rTR + 1.2, rBR + 1.2, rBL + 1.2);
          ctx.fillStyle = '#9ea16f';
          ctx.fill();
          ctx.restore();
          ctx.save();
          drawRoundedClipPath(ctx, wx0 - (pW ? 0 : 0.8), wy0 - (pN ? 0 : 1.0), ww + (pW ? 0 : 0.8) + (pE ? 0 : 0.8), wh + (pN ? 0 : 1.0) + (pS ? 0 : 0.8), rTL + 0.5, rTR + 0.5, rBR + 0.5, rBL + 0.5);
          ctx.fillStyle = '#b99f6b';
          ctx.fill();
          ctx.restore();
          // 2. Seamless 4x4 HD calm turquoise water clipped inside rounded pond contour
          const waterTex = assets['sbTile:pond'];
          const wSpan = waterTex && waterTex.naturalWidth >= 128 ? 4 : 2;
          const wSrcX = (((tx % wSpan) + wSpan) % wSpan) * 32;
          const wSrcY = (((ty % wSpan) + wSpan) % wSpan) * 32;
          ctx.save();
          drawRoundedClipPath(ctx, wx0, wy0, ww, wh, rTL, rTR, rBR, rBL);
          ctx.clip();
          if (waterTex?.complete && waterTex.naturalWidth >= 64) {
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(waterTex, wSrcX, wSrcY, 32, 32, x0, y0, TILE, TILE);
          } else {
            px(ctx, wx0, wy0, ww, wh, '#3696b8');
          }
          // Soft depth shading along bank edges + shallow shoreline foam line
          if (!pN) {
            px(ctx, wx0, wy0, ww, 2.2, 'rgba(18, 66, 86, 0.34)');
            px(ctx, wx0, wy0 + 2.2, ww, 0.8, 'rgba(204, 245, 255, 0.38)');
          }
          if (!pS) px(ctx, wx0, wy0 + wh - 1.4, ww, 1.4, 'rgba(218, 248, 255, 0.45)');
          if (!pW) px(ctx, wx0, wy0, 1.4, wh, 'rgba(22, 80, 102, 0.22)');
          if (!pE) px(ctx, wx0 + ww - 1.4, wy0, 1.4, wh, 'rgba(22, 80, 102, 0.22)');
          ctx.restore();
          // 3. Occasional irregular smooth shore pebbles (never repeating every tile like bricks!)
          if (!pN && hash2 % 3 === 0) {
            const pxOff = 2 + (hash % 7);
            px(ctx, x0 + pxOff, y0 + 0.8, 3.8, 2.2, '#7d7a67');
            px(ctx, x0 + pxOff + 0.5, y0 + 1.0, 2.8, 1.2, '#b6b19a');
          }
          if (!pS && hash2 % 4 === 1) {
            const pxOff = 3 + (hash % 6);
            px(ctx, x0 + pxOff, y0 + TILE - 2.4, 3.5, 2.0, '#85826d');
            px(ctx, x0 + pxOff + 0.5, y0 + TILE - 2.1, 2.5, 1.1, '#afa992');
          }
          if (!pW && hash2 % 3 === 2) {
            px(ctx, x0 + 0.7, y0 + 4 + (hash % 6), 2.2, 3.5, '#9d9882');
          }
          if (!pE && hash2 % 3 === 1) {
            px(ctx, x0 + TILE - 2.8, y0 + 3 + (hash % 6), 2.2, 3.5, '#9d9882');
          }
          // 4. Sparse, naturally scattered circular lily pads & occasional pink lotus flower!
          if (hash2 % 9 === 0) {
            const lx = x0 + 4 + (hash % 5);
            const ly = y0 + 4 + ((hash >> 3) % 5);
            ctx.save();
            ctx.fillStyle = '#266d3e';
            ctx.beginPath();
            ctx.ellipse(lx + 2.5, ly + 2.2, 3.2, 2.2, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#4cb36c';
            ctx.beginPath();
            ctx.ellipse(lx + 2.3, ly + 1.9, 2.3, 1.5, 0, 0.25, Math.PI * 1.9);
            ctx.fill();
            if (hash % 2 === 0) {
              px(ctx, lx + 1.4, ly + 0.5, 2.4, 1.8, '#f9a8d4');
              px(ctx, lx + 2.1, ly + 0.9, 1.0, 1.0, '#fef08a');
            }
            ctx.restore();
          }
        }
      }
    }

    function pushSandboxFencesRenderables(ctx, sb, renderables) {
      const fences = sb?.fences;
      if (!fences || typeof fences !== 'object') return;
      const has = (x, y, style) => fences[`${x},${y}`] === style;
      const hdWood = assets['sbFence:wood'];
      const hdHedge = assets['sbFence:hedge'];
      for (const [key, style] of Object.entries(fences)) {
        const [tx, ty] = key.split(',').map(Number);
        if (!Number.isFinite(tx) || !Number.isFinite(ty)) continue;
        const x0 = tx * TILE;
        const y0 = ty * TILE;
        const cN = has(tx, ty - 1, style);
        const cS = has(tx, ty + 1, style);
        const cW = has(tx - 1, ty, style);
        const cE = has(tx + 1, ty, style);
        renderables.push({
          footY: y0 + 13,
          draw: () => {
            if (style === 'hedge') {
              if (hdHedge?.complete && hdHedge.naturalWidth > 0) {
                const flip = ((tx * 7 + ty * 11) & 1) === 1;
                const dw = 22;
                const dh = 19;
                const dx = x0 - 3;
                const dy = y0 - 4;
                ctx.save();
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                if (flip) {
                  ctx.translate(dx + dw / 2, dy + dh / 2);
                  ctx.scale(-1, 1);
                  ctx.drawImage(hdHedge, -dw / 2, -dh / 2, dw, dh);
                } else {
                  ctx.drawImage(hdHedge, dx, dy, dw, dh);
                }
                ctx.restore();
                return;
              }
              px(ctx, x0 + 1, y0 + 4, 14, 11, '#1e5631');
              px(ctx, x0 + 2, y0 + 2, 12, 10, '#2e7d32');
              px(ctx, x0 + 4, y0 + 3, 8, 5, '#4caf50');
              if (cW) px(ctx, x0, y0 + 3, 4, 10, '#2e7d32');
              if (cE) px(ctx, x0 + 12, y0 + 3, 4, 10, '#2e7d32');
              if (cN) px(ctx, x0 + 3, y0, 10, 5, '#2e7d32');
              if (cS) px(ctx, x0 + 3, y0 + 11, 10, 5, '#1e5631');
              if ((tx + ty) % 3 === 0) px(ctx, x0 + 6, y0 + 6, 2, 2, '#fb7185');
            } else {
              if (hdWood?.complete && hdWood.naturalWidth > 0) {
                ctx.save();
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                if (cN || cS) {
                  // Vertical connector rails shaded to match HD rustic wood fence
                  if (cN) {
                    px(ctx, x0 + 6, y0 - 1, 4, 9, '#5b361c');
                    px(ctx, x0 + 7, y0 - 1, 2, 9, '#a66b3c');
                  }
                  if (cS) {
                    px(ctx, x0 + 6, y0 + 7, 4, 10, '#5b361c');
                    px(ctx, x0 + 7, y0 + 7, 2, 10, '#a66b3c');
                  }
                }
                if (cW || cE || (!cN && !cS)) {
                  // Draw HD rustic fence segment (72x48 sprite -> clean 18x14 world px with soft overlap into neighbors)
                  const dw = (cW || cE) ? 18 : 16;
                  const dx = cW && !cE ? x0 - 2 : (cE && !cW ? x0 : x0 - 1);
                  ctx.drawImage(hdWood, 0, 0, hdWood.naturalWidth, hdWood.naturalHeight, dx, y0 - 1, dw, 16);
                } else {
                  // Pure vertical run: crop single center rustic fence post from HD low_fence.png!
                  const pw = Math.round(hdWood.naturalWidth * 0.34);
                  const px0 = Math.round((hdWood.naturalWidth - pw) / 2);
                  ctx.drawImage(hdWood, px0, 0, pw, hdWood.naturalHeight, x0 + 4, y0 - 1, 8, 16);
                }
                ctx.restore();
                return;
              }
              // Fallback vector cedar fence rails & corner post
              if (cW) {
                px(ctx, x0, y0 + 5, 8, 3, '#8a5730');
                px(ctx, x0, y0 + 10, 8, 2, '#6b4226');
              }
              if (cE) {
                px(ctx, x0 + 8, y0 + 5, 8, 3, '#8a5730');
                px(ctx, x0 + 8, y0 + 10, 8, 2, '#6b4226');
              }
              if (cN) px(ctx, x0 + 6, y0, 4, 8, '#7a4b29');
              if (cS) px(ctx, x0 + 6, y0 + 8, 4, 8, '#7a4b29');
              px(ctx, x0 + 5, y0 + 2, 6, 12, '#5e3a20');
              px(ctx, x0 + 6, y0 + 3, 4, 9, '#c68b52');
              px(ctx, x0 + 6, y0 + 2, 4, 2, '#e3b27e');
            }
          },
        });
      }
    }

    function drawSandboxBlueprintSprite(ctx, bp, x, y, w, h, flipX, rot, animTick, isGhost = false, snowIntensity = '') {
      const bpMeta = SANDBOX_BLUEPRINTS[bp] || {};
      const bpSkin = getSkinOverride(`blueprint:${bp}`);
      const normRot = ((Number(rot) || 0) % 360 + 360) % 360;
      const isSide = normRot === 90 || normRot === 270;
      const isBack = normRot === 180;
      const sideSprite = !bpSkin && isSide ? assets[`sbBpSide:${bp}`] : null;
      const backSprite = !bpSkin && isBack ? assets[`sbBpBack:${bp}`] : null;
      const useSideSprite = Boolean(sideSprite && sideSprite.complete && sideSprite.naturalWidth > 0);
      const useBackSprite = Boolean(backSprite && backSprite.complete && backSprite.naturalWidth > 0);
      const hdSprite = bpSkin ? bpSkin.img : (useSideSprite ? sideSprite : (useBackSprite ? backSprite : assets[`sbBp:${bp}`]));
      const activeFileRel = bpSkin ? '' : (useSideSprite ? bpMeta.sideFile : (useBackSprite ? bpMeta.backFile : bpMeta.file));
      if (!hdSprite || !hdSprite.complete || hdSprite.naturalWidth <= 0) return false;

      const natW = hdSprite.naturalWidth;
      const natH = hdSprite.naturalHeight;
      const padTop = Number(bpMeta.padTop || 8);
      // Symmetrical-base towers/pavilions (e.g. windmill, gazebo) always size from canonical (bpMeta.w, bpMeta.h) so 4-way scale stays 100% consistent!
      const refW = bpMeta.swapFootprint ? w : ((Number(bpMeta.w) || (w / TILE)) * TILE);
      const refH = bpMeta.swapFootprint ? h : ((Number(bpMeta.h) || (h / TILE)) * TILE);
      const targetMaxW = (useSideSprite && bpMeta.sideMaxW)
        ? Number(bpMeta.sideMaxW)
        : ((useBackSprite && bpMeta.backMaxW)
          ? Number(bpMeta.backMaxW)
          : ((bpMeta.maxW && !useSideSprite) ? Number(bpMeta.maxW) : (refW + 10)));
      const targetMaxH = refH + padTop;
      const skinScale = bpSkin ? (bpSkin.meta.scale || 1.0) : 1.0;
      const skinOffY = bpSkin ? (bpSkin.meta.offsetY || 0) : 0;
      const sc = Math.min(targetMaxW / natW, targetMaxH / natH) * skinScale;
      const dw = Math.round(natW * sc);
      const dh = Math.round(natH * sc);
      const dx = Math.round(x + (w - dw) / 2);
      const dy = Math.round(y + h - dh + 2 + skinOffY);
      const cx = dx + dw / 2;
      const cy = dy + dh / 2;
      // 4-way rules: East(90)=side, West(270)=mirrored side, North(180)=back (or mirrored front if no back), South(0)=front (+ optional flipX)
      const effectiveFlipX = useSideSprite
        ? (normRot === 270)
        : (useBackSprite ? false : (isBack || (isSide && !useSideSprite) ? true : Boolean(flipX)));

      if (!isGhost) {
        px(ctx, dx + Math.round(dw * 0.12), y + h - 4, Math.round(dw * 0.76), 5, 'rgba(20, 26, 18, 0.22)');
      }
      ctx.save();
      if (isGhost) ctx.globalAlpha = 0.72;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (effectiveFlipX) {
        ctx.translate(cx, cy);
        ctx.scale(-1, 1);
        ctx.drawImage(hdSprite, -dw / 2, -dh / 2, dw, dh);
        if (!isGhost && snowIntensity && activeFileRel) {
          drawSnowOverlayOnSprite(ctx, activeFileRel, -dw / 2, -dh / 2, dw, dh, snowIntensity);
        }
      } else {
        ctx.drawImage(hdSprite, dx, dy, dw, dh);
        if (!isGhost && snowIntensity && activeFileRel) {
          drawSnowOverlayOnSprite(ctx, activeFileRel, dx, dy, dw, dh, snowIntensity);
        }
      }
      ctx.restore();

      if (isGhost) return true;
      // Live animated environmental details synced with 4-way orientation!
      if (bp === 'onsen_pavilion') {
        const steamBaseY = isBack ? (y + h - 28) : (y + h - 18);
        for (let i = 0; i < 3; i += 1) {
          const age = (Math.floor(animTick / 3) + i * 5) % 16;
          const sy = steamBaseY - age;
          const sx = x + Math.round(w * 0.32) + i * 10 + Math.round(Math.sin((animTick + i * 4) * 0.15) * 2);
          px(ctx, sx, sy, 3, 2, `rgba(255, 255, 255, ${Math.max(0.08, 0.56 - age * 0.032).toFixed(2)})`);
        }
      } else if (bp === 'campfire_camp') {
        const emBaseX = normRot === 90
          ? x + Math.round(w * 0.74)
          : (normRot === 270 ? x + Math.round(w * 0.24) : (isBack ? x + Math.round(w * 0.72) : x + Math.round(w * 0.48)));
        const emBaseY = isBack ? (y + Math.round(h * 0.42)) : (y + h - 8);
        for (let em = 0; em < 3; em += 1) {
          const eAge = (animTick + em * 6) % 16;
          const ex = emBaseX + Math.round(Math.sin((eAge + em * 3) * 0.4) * 3);
          const ey = emBaseY - Math.floor(eAge * 0.7);
          px(ctx, ex, ey, 1.5, 1.5, em % 2 === 0 ? '#fde047' : '#fb923c');
        }
      } else if (bp === 'cottage') {
        const leftChimney = normRot === 90 || isBack || (normRot === 0 && effectiveFlipX);
        const chimneyX = leftChimney ? (dx + Math.round(dw * 0.20)) : (dx + Math.round(dw * 0.78));
        for (let sm = 0; sm < 2; sm += 1) {
          const sAge = (Math.floor(animTick / 4) + sm * 8) % 18;
          px(ctx, chimneyX + Math.floor(sAge * 0.35), dy + 2 - sAge, 3, 2, `rgba(255,255,255,${Math.max(0.06, 0.46 - sAge * 0.022).toFixed(2)})`);
        }
      }
      return true;
    }

    function pushSandboxStructureRenderable(ctx, s, animTick, renderables, snowIntensity = '') {
      const x = s.tx * TILE;
      const y = s.ty * TILE;
      const w = s.w * TILE;
      const h = s.h * TILE;
      const accent = PALETTE_PRESET_HEX[s.palette] || '#d4a24e';
      const bp = String(s.blueprint || 'cottage');
      renderables.push({
        footY: y + h - 2,
        draw: () => {
          if (drawSandboxBlueprintSprite(ctx, bp, x, y, w, h, Boolean(s.flipX), Number(s.rot || 0), animTick, false, snowIntensity)) {
            return;
          }
          px(ctx, x + 2, y + h - 7, w - 4, 8, 'rgba(18, 24, 38, 0.24)');
          if (bp === 'cottage') {
            px(ctx, x + 4, y + 24, w - 8, h - 28, '#f5ebd6');
            px(ctx, x + 4, y + h - 8, w - 8, 4, '#94a3b8');
            px(ctx, x + w - 16, y + 4, 7, 14, '#7c5339');
            px(ctx, x, y + 14, w, 13, accent);
            px(ctx, x + 5, y + 7, w - 10, 8, accent);
            px(ctx, x + 12, y + 3, w - 24, 5, '#fffbeb');
            px(ctx, x + 9, y + 32, 12, 10, '#334155');
            px(ctx, x + 11, y + 34, 8, 6, '#fde68a');
            px(ctx, x + w - 21, y + 32, 12, 10, '#334155');
            px(ctx, x + w - 19, y + 34, 8, 6, '#fde68a');
            px(ctx, x + Math.floor(w / 2) - 6, y + h - 22, 12, 18, '#7c4a26');
          } else if (bp === 'greenhouse_shed') {
            px(ctx, x + 4, y + 22, w - 8, h - 26, '#e0f2fe');
            px(ctx, x + 4, y + 22, w - 8, 3, '#475569');
            px(ctx, x + 4, y + h - 8, w - 8, 4, '#6b4226');
            px(ctx, x + 2, y + 10, w - 4, 13, '#bae6fd');
            px(ctx, x + 8, y + 5, w - 16, 6, '#e0f2fe');
            for (let gx = x + 10; gx < x + w - 8; gx += 12) px(ctx, gx, y + 12, 2, h - 20, '#64748b');
            // Blooming seedlings visible inside glass walls!
            px(ctx, x + 12, y + 38, 10, 8, '#22c55e');
            px(ctx, x + 26, y + 36, 12, 10, '#16a34a');
            px(ctx, x + 42, y + 38, 10, 8, '#4ade80');
            px(ctx, x + 30, y + 34, 4, 3, '#fb7185');
          } else if (bp === 'onsen_pavilion') {
            // Timber roof + steaming turquoise stone hot spring!
            px(ctx, x + 4, y + 24, w - 8, h - 28, '#64748b');
            px(ctx, x + 8, y + 28, w - 16, h - 36, '#38bdf8');
            px(ctx, x + 11, y + 31, w - 22, 4, '#7dd3fc');
            px(ctx, x + 6, y + 16, 4, h - 22, '#6b4226');
            px(ctx, x + w - 10, y + 16, 4, h - 22, '#6b4226');
            px(ctx, x, y + 8, w, 10, '#334155');
            px(ctx, x + 6, y + 3, w - 12, 6, '#475569');
            // Animated rising hot spring steam wisps!
            for (let i = 0; i < 3; i += 1) {
              const sy = y + 34 - ((Math.floor(animTick / 3) + i * 5) % 14);
              px(ctx, x + 16 + i * 14, sy, 3, 4, 'rgba(255, 255, 255, 0.72)');
            }
          } else if (bp === 'windmill') {
            px(ctx, x + 10, y + 18, w - 20, h - 22, '#e7dcc8');
            px(ctx, x + 12, y + 10, w - 24, 10, accent);
            px(ctx, x + Math.floor(w / 2) - 4, y + h - 16, 8, 12, '#6b4226');
            // Rotating wooden windmill blades!
            const cx = x + Math.floor(w / 2);
            const cy = y + 18;
            const ang = animTick * 0.06;
            for (let b = 0; b < 4; b += 1) {
              const a = ang + (b * Math.PI) / 2;
              for (let r = 3; r <= 18; r += 3) {
                px(ctx, Math.round(cx + Math.cos(a) * r) - 1, Math.round(cy + Math.sin(a) * r) - 1, 3, 3, r > 7 ? '#fef3c7' : '#7c4a26');
              }
            }
            px(ctx, cx - 2, cy - 2, 5, 5, '#4b2d18');
          } else if (bp === 'gazebo') {
            px(ctx, x + 4, y + h - 14, w - 8, 10, '#b87c44');
            px(ctx, x + 7, y + 16, 4, h - 26, '#7c4a26');
            px(ctx, x + w - 11, y + 16, 4, h - 26, '#7c4a26');
            px(ctx, x + 14, y + h - 20, w - 28, 6, '#925d32');
            px(ctx, x, y + 8, w, 10, accent);
            px(ctx, x + 8, y + 3, w - 16, 6, '#fef3c7');
            px(ctx, x + Math.floor(w / 2) - 2, y + 19, 4, 5, '#fde047');
          } else if (bp === 'campfire_camp') {
            // Cozy canvas tent + crackling campfire!
            px(ctx, x + 4, y + 12, 24, 18, '#fef3c7');
            px(ctx, x + 8, y + 6, 16, 8, accent);
            px(ctx, x + 12, y + 18, 8, 12, '#334155');
            px(ctx, x + 28, y + 30, 12, 8, '#7c4a26');
            px(ctx, x + 31, y + 27 - (animTick % 2), 6, 6, '#f97316');
            px(ctx, x + 32, y + 29 - (animTick % 2), 4, 3, '#fde047');
          } else {
            // Free artisan stall
            px(ctx, x + 5, y + 14, 3, h - 18, '#6b4226');
            px(ctx, x + w - 8, y + 14, 3, h - 18, '#6b4226');
            px(ctx, x + 6, y + h - 18, w - 12, 12, '#8a5730');
            for (let i = 0; i < 6; i += 1) {
              px(ctx, x + 2 + i * Math.floor((w - 4) / 6), y + 6, Math.floor((w - 4) / 6), 9, i % 2 === 0 ? accent : '#fffbeb');
            }
          }
        },
      });
    }

    function drawLighthouse(ctx, tx0, ty0) {
      // Cape Starlight Striped Coastal Lighthouse (`tx 6..10, ty 4..9`, 80×96px)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      px(ctx, x + 6, y + 78, 68, 14, 'rgba(18, 24, 38, 0.25)');
      // Stone cliff plinth + keeper door
      px(ctx, x + 10, y + 66, 60, 22, '#94a3b8');
      px(ctx, x + 14, y + 64, 52, 6, '#cbd5e1');
      px(ctx, x + 34, y + 72, 12, 16, '#6b4226');
      // Tapered red-and-white lighthouse shaft
      px(ctx, x + 22, y + 18, 36, 48, '#f8fafc');
      px(ctx, x + 22, y + 28, 36, 10, '#dc2626');
      px(ctx, x + 22, y + 48, 36, 10, '#dc2626');
      px(ctx, x + 37, y + 40, 6, 6, '#1e293b');
      // Gallery walkway + glass lantern dome + crimson cap
      px(ctx, x + 17, y + 16, 46, 4, '#334155');
      px(ctx, x + 25, y + 6, 30, 11, '#fef08a');
      px(ctx, x + 29, y + 8, 22, 7, '#ffffff');
      px(ctx, x + 22, y + 1, 36, 6, '#b91c1c');
      px(ctx, x + 38, y - 3, 4, 5, '#fbbf24');
    }

    function drawStargazeDeck(ctx, tx0, ty0) {
      // Elevated Cedar Stargazing Terrace + Brass Telescope (`tx 15..21, ty 5..9`, 112×80px)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      px(ctx, x + 2, y + 66, 108, 10, 'rgba(18, 24, 38, 0.24)');
      px(ctx, x + 4, y + 8, 104, 62, '#9e6838');
      for (let py = y + 10; py < y + 66; py += 6) {
        px(ctx, x + 6, py, 100, 5, py % 12 === 10 ? '#c88e55' : '#b77d47');
      }
      // Perimeter wooden railings + front entry steps
      px(ctx, x + 4, y + 6, 104, 4, '#5e3a20');
      px(ctx, x + 4, y + 6, 4, 62, '#5e3a20');
      px(ctx, x + 104, y + 6, 4, 62, '#5e3a20');
      px(ctx, x + 4, y + 66, 36, 4, '#5e3a20');
      px(ctx, x + 72, y + 66, 36, 4, '#5e3a20');
      // Brass stargazing telescope on tripod
      px(ctx, x + 48, y + 36, 2, 16, '#475569');
      px(ctx, x + 56, y + 36, 2, 16, '#475569');
      px(ctx, x + 42, y + 26, 22, 6, '#eab308');
      px(ctx, x + 40, y + 24, 6, 5, '#fef08a');
      // Cozy wooden deck bench & corner warm lanterns
      px(ctx, x + 74, y + 36, 22, 10, '#7c4a26');
      px(ctx, x + 75, y + 37, 20, 4, '#d69c5e');
      px(ctx, x + 8, y + 10, 5, 6, '#fde047');
      px(ctx, x + 99, y + 10, 5, 6, '#fde047');
    }

    function drawPicnicLawn(ctx, tx0, ty0) {
      // Red-and-white gingham picnic blanket + wicker basket (`tx 16..20, ty 14..17`)
      const x = tx0 * TILE + 8;
      const y = ty0 * TILE + 6;
      const w = 64;
      const h = 48;
      for (let py = 0; py < h; py += 8) {
        for (let px0 = 0; px0 < w; px0 += 8) {
          const even = ((px0 / 8) + (py / 8)) % 2 === 0;
          px(ctx, x + px0, y + py, 8, 8, even ? '#fffbeb' : '#fb7185');
        }
      }
      px(ctx, x - 1, y - 1, w + 2, 2, '#be123c');
      px(ctx, x - 1, y + h - 1, w + 2, 2, '#be123c');
      // Wicker picnic basket + tea cup + book
      px(ctx, x + 22, y + 16, 16, 12, '#b47441');
      px(ctx, x + 24, y + 18, 12, 8, '#d9a46c');
      px(ctx, x + 26, y + 12, 8, 4, '#7c4a26');
      px(ctx, x + 42, y + 22, 6, 5, '#fef9c3');
      px(ctx, x + 10, y + 26, 8, 7, '#38bdf8');
    }

    function bakePeninsulaGround(ctx, weather) {
      const def = SCENES.west_peninsula;
      const sv = assets.serene;
      const isSnow = Boolean(weather?.is_snow || weather?.condition === 'snow');

      // 1. Lush island grass + sparkling ocean coastline
      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          const hash = (tx * 71 + ty * 127) & 255;
          if (isPeninsulaWater(tx, ty)) {
            if (sv?.complete) blit(ctx, sv, 12, 1, tx, ty);
            else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#4ea6e0');
            const wN = ty > 0 && isPeninsulaWater(tx, ty - 1);
            const wS = ty < def.rows - 1 && isPeninsulaWater(tx, ty + 1);
            const wW = tx > 0 && isPeninsulaWater(tx - 1, ty);
            const wE = tx < def.cols - 1 && isPeninsulaWater(tx + 1, ty);
            if (!wN) {
              px(ctx, tx * TILE, ty * TILE, TILE, 3, '#5d9b4d');
              px(ctx, tx * TILE, ty * TILE + 3, TILE, 3, '#9a774b');
              px(ctx, tx * TILE, ty * TILE + 6, TILE, 1, '#7dd3fc');
            }
            if (!wS) px(ctx, tx * TILE, ty * TILE + TILE - 3, TILE, 3, '#5d9b4d');
            if (!wW) px(ctx, tx * TILE, ty * TILE, 3, TILE, '#5d9b4d');
            if (!wE) px(ctx, tx * TILE + TILE - 3, ty * TILE, 3, TILE, '#5d9b4d');
          } else {
            if (sv?.complete) blit(ctx, sv, 3 + (hash % 3), 0, tx, ty);
            else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#74b861');
            if (isPeninsulaRoad(tx, ty)) {
              if (sv?.complete) blit(ctx, sv, hash % 3 === 0 ? 9 : 10, 2, tx, ty);
              else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#cfa468');
            } else if (hash % 6 === 1) {
              px(ctx, tx * TILE + 4 + (hash % 7), ty * TILE + 6, 1, 3, '#4c8c42');
              px(ctx, tx * TILE + 5 + (hash % 7), ty * TILE + 7, 1, 2, '#99dc6e');
            }
          }
        }
      }

      // 2. Peninsula Landmarks, East Bridge back to Town, and Coastal Fishing Pier!
      drawHorizontalBridge(ctx, 28, 12, 6, 3);
      drawLighthouse(ctx, 6, 4);
      drawStargazeDeck(ctx, 15, 5);
      drawPicnicLawn(ctx, 16, 14);

      // Peninsula Fishing Pier (`tx 10..12, ty 19..23`)
      if (sv?.complete) {
        blit(ctx, sv, 10, 3, 10, 19, 2, 4);
        blit(ctx, sv, 10, 5, 12, 20, 1, 2);
      } else {
        px(ctx, 10 * TILE, 19 * TILE, 3 * TILE, 5 * TILE, '#b87c44');
      }
      px(ctx, 10 * TILE + 2, 23 * TILE - 1, 3, 5, '#4b3322');
      px(ctx, 12 * TILE - 5, 23 * TILE - 1, 3, 5, '#4b3322');
      px(ctx, 12 * TILE + 3, 20 * TILE + 2, 10, 8, '#7c4a26');
      px(ctx, 12 * TILE + 4, 20 * TILE + 3, 8, 3, '#b47441');

      // West Expansion Trailhead Signpost (`tx 5, ty 13`)
      if (sv?.complete) {
        blit(ctx, sv, 8, 13, 5, 13, 1, 2);
        for (const [fx, fy, fc] of [[11, 9, 4], [14, 15, 2], [21, 12, 5], [24, 15, 3], [8, 17, 4]]) {
          blit(ctx, sv, fc, 12, fx, fy);
        }
      }
      if (isSnow) px(ctx, 0, 0, def.cols * TILE, def.rows * TILE, 'rgba(235, 245, 255, 0.22)');
    }

    function drawVisualPresetMod(ctx, mod, slot, animTick, colorHex) {
      const preset = String(mod.visual_preset || '');
      const sx = slot.tx * TILE + Math.round((slot.w * TILE - 32) / 2);
      const sy = slot.ty * TILE + Math.round((slot.h * TILE - 28) / 2);
      if (preset === 'cottage') {
        px(ctx, sx - 2, sy + 24, 36, 5, 'rgba(15, 23, 42, 0.26)');
        px(ctx, sx, sy + 10, 32, 16, '#e7d2ad');
        px(ctx, sx + 12, sy + 16, 8, 10, '#7c4a26');
        px(ctx, sx + 3, sy + 14, 6, 5, '#fef08a');
        px(ctx, sx + 23, sy + 14, 6, 5, '#fef08a');
        px(ctx, sx - 3, sy + 4, 38, 8, colorHex);
        px(ctx, sx + 1, sy, 30, 5, colorHex);
        return true;
      }
      if (preset === 'pond') {
        px(ctx, sx - 2, sy + 6, 36, 18, '#64748b');
        px(ctx, sx, sy + 8, 32, 14, '#38bdf8');
        px(ctx, sx + 4 + (animTick % 8), sy + 12, 8, 1, 'rgba(255,255,255,0.75)');
        if (animTick % 12 < 6) px(ctx, sx + 14, sy + 5 - (animTick % 4), 2, 3, 'rgba(255,255,255,0.7)');
        return true;
      }
      if (preset === 'campfire') {
        px(ctx, sx + 4, sy + 14, 24, 10, '#8b7355');
        px(ctx, sx + 11, sy + 11, 10, 8, '#f97316');
        px(ctx, sx + 13, sy + 12 - (animTick % 2), 6, 5, '#fde047');
        return true;
      }
      if (preset === 'statue') {
        px(ctx, sx + 6, sy + 20, 20, 6, '#94a3b8');
        px(ctx, sx + 10, sy + 8, 12, 13, '#e2e8f0');
        px(ctx, sx + 12, sy + 3, 8, 6, colorHex);
        return true;
      }
      return false;
    }

    function drawLivePlotMod(ctx, mod, slot, st, animTick, renderables) {
      const plot = slot || PLOT_METADATA[mod.location];
      if (!plot) return false;
      const archetype = String(mod.archetype || '');
      const colorHex = PALETTE_PRESET_HEX[mod.palette_preset] || '#5bb5cf';
      const objVars = (st?.object_vars && st.object_vars[mod.id || mod.object_id]) || mod.vars || {};

      if (mod.visual_preset && !archetype) {
        renderables.push({
          footY: (plot.ty + plot.h) * TILE - 4,
          draw: () => drawVisualPresetMod(ctx, mod, plot, animTick, colorHex),
        });
        return true;
      }

      if (archetype === 'plot_grid') {
        const stages = String(objVars.stages || '111000').padEnd(6, '0');
        const baseX = (plot.tx + 1) * TILE;
        const baseY = (plot.ty + 1) * TILE;
        const cellW = plot.w >= 7 ? 32 : 16;
        const cellH = plot.h >= 6 ? 32 : 18;
        // Draw movable tilled soil bed & rustic wooden fence dynamically around the farm's live coordinates!
        px(ctx, plot.tx * TILE + 8, plot.ty * TILE + 8, plot.w * TILE - 16, plot.h * TILE - 16, '#8d623b');
        for (let row = 0; row < 2; row += 1) {
          for (let col = 0; col < 3; col += 1) {
            const bx = baseX + col * cellW + 2;
            const by = baseY + row * cellH + 3;
            px(ctx, bx, by, cellW - 4, cellH - 6, '#6e4726');
            px(ctx, bx + 2, by + 3, cellW - 8, 2, '#58371c');
            px(ctx, bx + 2, by + 9, cellW - 8, 2, '#58371c');
          }
        }
        drawFenceRect(ctx, assets.serene, plot.tx, plot.ty, plot.tx + plot.w - 1, plot.ty + plot.h - 1, plot.ty + Math.floor(plot.h / 2));
        for (let i = 0; i < 6; i += 1) {
          const col = i % 3;
          const row = Math.floor(i / 3);
          const stage = Math.max(0, Math.min(3, Number(stages[i]) || 0));
          const cx = baseX + col * cellW + Math.round(cellW / 2);
          const cy = baseY + row * cellH + Math.round(cellH * 0.65);
          renderables.push({
            footY: cy + 4,
            draw: () => {
              if (stage === 0) {
                px(ctx, cx - 5, cy - 3, 2, 2, '#d6b687');
                px(ctx, cx + 3, cy - 1, 2, 2, '#d6b687');
                return;
              }
              if (stage === 1) {
                px(ctx, cx - 1, cy - 5, 2, 5, '#4ade80');
                px(ctx, cx - 4, cy - 6, 3, 2, '#86efac');
                px(ctx, cx + 1, cy - 6, 3, 2, '#4ade80');
                return;
              }
              if (stage === 2) {
                px(ctx, cx - 7, cy - 8, 14, 9, '#2f7d44');
                px(ctx, cx - 6, cy - 10, 12, 7, '#4aa35a');
                px(ctx, cx - 3, cy - 9, 2, 2, '#fef9c3');
                px(ctx, cx + 2, cy - 7, 2, 2, '#ffffff');
                return;
              }
              px(ctx, cx - 8, cy - 10, 16, 11, '#266d3a');
              px(ctx, cx - 7, cy - 12, 14, 9, '#3e9650');
              px(ctx, cx - 5, cy - 9, 3, 3, '#ef4444');
              px(ctx, cx + 2, cy - 10, 3, 3, '#fb7185');
              px(ctx, cx - 1, cy - 5, 3, 3, '#ef4444');
              if ((animTick + i * 5) % 18 < 6) {
                px(ctx, cx + 4, cy - 14, 2, 2, '#fef08a');
              }
            },
          });
        }
        return true;
      }

      if (archetype === 'companion_pet') {
        const species = String(mod.gameplay?.species || mod.sprite_tag || 'sheep');
        const isChicken = species.includes('chicken');
        const isCat = species.includes('cat') || species.includes('dog');
        const affinity = Number(objVars.affinity || 0);
        // Draw movable fenced meadow pasture, water trough & hay bale dynamically!
        px(ctx, (plot.tx + 1) * TILE, (plot.ty + 1) * TILE, (plot.w - 2) * TILE, (plot.h - 2) * TILE, 'rgba(134, 210, 102, 0.28)');
        drawFenceRect(ctx, assets.serene, plot.tx, plot.ty, plot.tx + plot.w - 1, plot.ty + plot.h - 1, plot.ty + Math.floor(plot.h / 2));
        px(ctx, (plot.tx + 1) * TILE + 4, (plot.ty + 1) * TILE + 4, 20, 9, '#6e4526');
        px(ctx, (plot.tx + 1) * TILE + 6, (plot.ty + 1) * TILE + 6, 16, 5, '#38bdf8');
        px(ctx, (plot.tx + plot.w - 3) * TILE + 2, (plot.ty + 1) * TILE + 4, 16, 10, '#eab308');
        px(ctx, (plot.tx + plot.w - 3) * TILE + 4, (plot.ty + 1) * TILE + 6, 12, 3, '#fef08a');
        const minX = (plot.tx + 1.2) * TILE;
        const maxX = (plot.tx + plot.w - 1.2) * TILE;
        const minY = (plot.ty + 1.8) * TILE;
        const maxY = (plot.ty + plot.h - 1.0) * TILE;
        const spanX = Math.max(12, maxX - minX);
        const spanY = Math.max(12, maxY - minY);

        for (let i = 0; i < 2; i += 1) {
          const t = animTick * 0.025 + i * 3.1;
          const ax = Math.round(minX + ((Math.sin(t * (0.7 + i * 0.25)) + 1) * 0.5) * spanX);
          const ay = Math.round(minY + ((Math.cos(t * (0.55 + i * 0.2)) + 1) * 0.5) * spanY);
          const hop = (Math.floor(animTick / 4 + i * 2) % 2 === 0) ? -1 : 0;
          const facingRight = Math.cos(t * (0.7 + i * 0.25)) >= 0;
          renderables.push({
            footY: ay + 3,
            draw: () => {
              px(ctx, ax - 7, ay - 1, 14, 4, 'rgba(18, 28, 20, 0.26)');
              if (isChicken) {
                px(ctx, ax - 4, ay - 8 + hop, 8, 7, '#fffbeb');
                px(ctx, facingRight ? ax + 3 : ax - 5, ay - 7 + hop, 2, 2, '#f97316');
                px(ctx, ax - 1, ay - 10 + hop, 3, 2, '#ef4444');
              } else if (isCat) {
                drawPixelModProp(ctx, ax, ay + hop, 'pet_cat', colorHex);
              } else {
                px(ctx, ax - 5, ay - 3, 2, 4, '#334155');
                px(ctx, ax + 3, ay - 3, 2, 4, '#334155');
                px(ctx, ax - 8, ay - 11 + hop, 16, 9, '#f8fafc');
                px(ctx, ax - 6, ay - 13 + hop, 12, 3, '#ffffff');
                px(ctx, ax - 7, ay - 6 + hop, 14, 3, '#e2e8f0');
                const hx = facingRight ? ax + 4 : ax - 9;
                px(ctx, hx, ay - 10 + hop, 5, 5, '#475569');
                px(ctx, hx + (facingRight ? 3 : 1), ay - 8 + hop, 1, 1, '#ffffff');
              }
              if (affinity >= 25 && (animTick + i * 13) % 36 < 10) {
                px(ctx, ax - 1, ay - 17, 3, 2, '#fb7185');
                px(ctx, ax, ay - 15, 1, 1, '#fb7185');
              }
            },
          });
        }
        return true;
      }

      if (archetype === 'timed_gather') {
        const tag = String(mod.sprite_tag || '');
        if (plot.id === 'plot:fishing_pier' || tag === 'fishing_spot') {
          const rx = (plot.tx + 2) * TILE + 12;
          const ry = (plot.ty + 3) * TILE + 4;
          const bob = Math.floor(Math.sin(animTick * 0.2) * 1.5);
          renderables.push({
            footY: ry + 12,
            draw: () => {
              px(ctx, rx - 3, ry - 10, 2, 12, '#854d0e');
              px(ctx, rx - 1, ry - 12, 2, 4, '#a16207');
              px(ctx, rx + 1, ry - 10, 1, 18 + bob, 'rgba(241, 245, 249, 0.72)');
              px(ctx, rx, ry + 8 + bob, 3, 2, '#ef4444');
              px(ctx, rx, ry + 10 + bob, 3, 2, '#ffffff');
              const ring = (animTick % 12) < 6 ? 4 : 6;
              px(ctx, rx - ring + 1, ry + 11, ring * 2, 1, 'rgba(224, 242, 254, 0.65)');
            },
          });
          return true;
        }
        if (plot.id === 'plot:mine_cave' || tag === 'mine_cart') {
          const mx = (plot.tx + Math.floor(plot.w / 2)) * TILE + 8;
          const my = (plot.ty + plot.h - 1) * TILE + 8;
          renderables.push({
            footY: my + 4,
            draw: () => {
              // HD layered sandbox already includes detailed hand-painted crystal carts & cave rails — only add soft crystal glints!
              if (assets['layerGround:sandbox']?.complete && assets['layerGround:sandbox'].naturalWidth > 0) {
                if (animTick % 18 < 6) px(ctx, mx + 26, my - 10, 2, 2, '#e0f2fe');
                if ((animTick + 9) % 18 < 6) px(ctx, mx - 38, my + 2, 2, 2, '#ddd6fe');
                return;
              }
              px(ctx, mx - 9, my - 1, 18, 4, 'rgba(15, 23, 42, 0.3)');
              px(ctx, mx - 8, my - 10, 16, 9, '#475569');
              px(ctx, mx - 7, my - 9, 14, 7, '#64748b');
              px(ctx, mx - 5, my - 13, 4, 4, '#38bdf8');
              px(ctx, mx + 1, my - 14, 4, 5, '#fbbf24');
              px(ctx, mx - 1, my - 11, 3, 3, '#a78bfa');
              px(ctx, mx - 6, my - 2, 3, 3, '#1e293b');
              px(ctx, mx + 3, my - 2, 3, 3, '#1e293b');
              if (animTick % 16 < 5) px(ctx, mx + 2, my - 16, 2, 2, '#fef08a');
            },
          });
          return true;
        }
      }

      if (archetype === 'shop_stall' || plot.isDynamicReserve) {
        const sx = plot.tx * TILE + Math.round((plot.w * TILE - 28) / 2);
        const sy = plot.ty * TILE + Math.round((plot.h * TILE - 24) / 2);
        renderables.push({
          footY: sy + 24,
          draw: () => {
            if (mod.visual_preset && drawVisualPresetMod(ctx, mod, plot, animTick, colorHex)) return;
            px(ctx, sx - 2, sy + 20, 32, 5, 'rgba(20, 20, 28, 0.25)');
            px(ctx, sx, sy + 4, 2, 18, '#6b4226');
            px(ctx, sx + 26, sy + 4, 2, 18, '#6b4226');
            px(ctx, sx + 1, sy + 13, 26, 9, '#8a5730');
            px(ctx, sx + 2, sy + 14, 24, 3, '#c8925a');
            for (let i = 0; i < 6; i += 1) {
              px(ctx, sx - 1 + i * 5, sy, 5, 7, i % 2 === 0 ? colorHex : '#fffbeb');
            }
            px(ctx, sx - 1, sy + 7, 30, 2, '#3b2b22');
            if (mod.sprite_tag === 'gacha_machine') {
              px(ctx, sx + 10, sy + 8, 8, 6, '#e0f2fe');
              px(ctx, sx + 12, sy + 10, 2, 2, '#f472b6');
              px(ctx, sx + 15, sy + 11, 2, 2, '#fbbf24');
            } else if (mod.sprite_tag === 'flower_stall') {
              px(ctx, sx + 6, sy + 10, 5, 4, '#fb7185');
              px(ctx, sx + 13, sy + 10, 5, 4, '#facc15');
              px(ctx, sx + 20, sy + 10, 4, 4, '#60a5fa');
            } else {
              px(ctx, sx + 9, sy + 10, 6, 4, '#f8fafc');
              px(ctx, sx + 17, sy + 10, 5, 4, colorHex);
              if (animTick % 12 < 6) px(ctx, sx + 11, sy + 7, 1, 2, 'rgba(255,255,255,0.8)');
            }
          },
        });
        return true;
      }

      return false;
    }

    function getOrBakeGround(sceneId, sky, state) {
      const def = SCENES[sceneId] || SCENES.home;
      const W = def.cols * TILE;
      const H = def.rows * TILE;
      const shelfSig = Array.isArray(state?.shelf_items)
        ? state.shelf_items.map((x) => `${x.item_id}:${x.icon || ''}`).join(',')
        : '';
      const isSnow = Boolean(state?.weather?.is_snow || state?.weather?.condition === 'snow');
      const hasExt = Boolean(customImages[sceneId]);
      const cacheKey = `${assetsVersion}|${customImages.themeId}|${hasExt ? 1 : 0}|${sky.bucket}|${isSnow ? 1 : 0}|${shelfSig}`;

      if (bgCache[sceneId]?.key === cacheKey && bgCache[sceneId].canvas) {
        return bgCache[sceneId].canvas;
      }
      if (typeof document === 'undefined') return null;

      const off = document.createElement('canvas');
      off.width = W;
      off.height = H;
      const octx = off.getContext('2d');
      octx.imageSmoothingEnabled = false;

      const extImg = customImages[sceneId];
      if (extImg && extImg.complete && extImg.naturalWidth > 0) {
        octx.drawImage(extImg, 0, 0, W, H);
      } else if (sceneId === 'town') {
        bakeTownGround(octx, state?.weather);
      } else if (sceneId === 'sandbox') {
        bakeSandboxGround(octx, state?.weather);
      } else if (sceneId === 'west_peninsula') {
        bakePeninsulaGround(octx, state?.weather);
      } else {
        bakeHomeGround(octx, sky, state);
      }

      bgCache[sceneId] = { key: cacheKey, canvas: off };
      return off;
    }

    return {
      assets,
      customImages,
      loadAsset,
      onAssetLoaded,
      setSkinOverrides,
      getSkinOverride,
      isActorSheetSkin,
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
    };
  }

  const api = {
    createAtlasManager,
  };

  if (globalScope && typeof globalScope === 'object') {
    globalScope.WhaleTownRendererAtlas = Object.freeze(api);
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
