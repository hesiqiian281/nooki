'use strict';

(function (global) {
  function createSkinWorkshop(deps) {
    const byId = deps.byId;

  // ── 路线 C：自定义贴图上屏（皮肤工坊 + 四向角色拼装台 + AI 绘图提示词助手） ──
  const QUAD_DIRS = ['down', 'left', 'right', 'up'];
  const QUAD_ORDER_MAP = {
    dlru: ['down', 'left', 'right', 'up'],
    durl: ['down', 'up', 'left', 'right'],
    drlu: ['down', 'right', 'left', 'up'],
  };
  const skinWorkshop = {
    overrides: {},
    group: 'all',
    selectedKey: 'actor:whale',
    workflow: 'quad',
    quadLayout: '2x2',
    quadOrder: 'dlru',
    quadSourceImg: null,
    quadRawCells: { down: null, left: null, right: null, up: null },
    quadPendingDir: 'down',
    rawUploadImg: null,
    draftDataUrl: '',
    previewImg: null,
    previewImgSrc: '',
    defaultImgCache: Object.create(null),
    whaleRefImg: null,
    rafId: 0,
    tick: 0,
    scale: 1.0,
    offsetY: 0,
    mode: 'auto',
    cutout: false,
    tolerance: 34,
    promptSubjects: Object.create(null),
  };

  function getSkinCatalog() {
    const api = deps.getRendererApi();
    return Array.isArray(api?.SKIN_SLOT_CATALOG) ? api.SKIN_SLOT_CATALOG : [];
  }

  function getSelectedSkinSlot() {
    const list = getSkinCatalog();
    return list.find((item) => item.key === skinWorkshop.selectedKey) || list[0] || null;
  }

  function stopSkinPreviewLoop() {
    if (skinWorkshop.rafId) {
      cancelAnimationFrame(skinWorkshop.rafId);
      skinWorkshop.rafId = 0;
    }
  }

  function isQuadActive(slot = getSelectedSkinSlot()) {
    return Boolean(slot && slot.group === 'actor' && skinWorkshop.workflow === 'quad');
  }

  function paintQuadThumbnailsFromSheet(sheetImg) {
    if (!sheetImg || !sheetImg.complete || sheetImg.naturalWidth < 64 || sheetImg.naturalHeight < 32) return;
    const cellW = Math.round(sheetImg.naturalWidth / 4);
    const cellH = Math.round(sheetImg.naturalHeight / 2);
    QUAD_DIRS.forEach((dir, idx) => {
      const thumb = document.querySelector(`[data-quad-thumb="${dir}"]`);
      if (!thumb) return;
      const tctx = thumb.getContext('2d');
      if (!tctx) return;
      tctx.clearRect(0, 0, thumb.width, thumb.height);
      tctx.imageSmoothingEnabled = cellW > 48;
      tctx.drawImage(sheetImg, idx * cellW, 0, cellW, cellH, 2, 2, thumb.width - 4, thumb.height - 4);
    });
  }

  function setSkinPreviewImage(src) {
    const clean = String(src || '');
    if (skinWorkshop.previewImgSrc === clean && skinWorkshop.previewImg) {
      if (isQuadActive() && !hasAnyQuadRawCell()) paintQuadThumbnailsFromSheet(skinWorkshop.previewImg);
      return;
    }
    skinWorkshop.previewImgSrc = clean;
    if (!clean) {
      skinWorkshop.previewImg = null;
      return;
    }
    const img = new Image();
    img.onload = () => {
      if (skinWorkshop.previewImgSrc === clean) {
        skinWorkshop.previewImg = img;
        if (isQuadActive() && !hasAnyQuadRawCell()) {
          paintQuadThumbnailsFromSheet(img);
        }
      }
    };
    img.src = clean;
  }

  function hasAnyQuadRawCell() {
    return QUAD_DIRS.some((d) => Boolean(skinWorkshop.quadRawCells[d]));
  }

  function cutoutAndTrimCanvas(sourceCanvas, doCutout, tolValue = 34) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    if (!ctx) return sourceCanvas;
    ctx.drawImage(sourceCanvas, 0, 0);

    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;

    if (doCutout) {
      const tol = Math.max(8, Math.min(95, Number(tolValue) || 34));
      const tolSq = tol * tol * 3;
      const ix = Math.min(2, Math.max(0, w - 1));
      const iy = Math.min(2, Math.max(0, h - 1));
      const samplePts = [
        [0, 0],
        [w - 1, 0],
        [0, h - 1],
        [w - 1, h - 1],
        [ix, iy],
        [w - 1 - ix, iy],
        [Math.floor(w / 2), 0],
        [0, Math.floor(h / 2)],
        [w - 1, Math.floor(h / 2)],
      ];
      const bgColors = [];
      for (const [sx, sy] of samplePts) {
        const idx = (sy * w + sx) * 4;
        if (data[idx + 3] < 20) continue;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        if (!bgColors.some((c) => ((c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2) < 400)) {
          bgColors.push([r, g, b]);
        }
      }
      if (bgColors.length) {
        const visited = new Uint8Array(w * h);
        const queue = new Int32Array(w * h);
        let qHead = 0;
        let qTail = 0;
        const matchesBg = (pIdx) => {
          const di = pIdx * 4;
          const a = data[di + 3];
          if (a < 20) return true;
          const r = data[di];
          const g = data[di + 1];
          const b = data[di + 2];
          for (let i = 0; i < bgColors.length; i += 1) {
            const dr = r - bgColors[i][0];
            const dg = g - bgColors[i][1];
            const db = b - bgColors[i][2];
            if (dr * dr + dg * dg + db * db <= tolSq) return true;
          }
          return false;
        };
        const enqueue = (px, py) => {
          const p = py * w + px;
          if (visited[p] || !matchesBg(p)) return;
          visited[p] = 1;
          queue[qTail++] = p;
        };
        for (let x = 0; x < w; x += 1) {
          enqueue(x, 0);
          enqueue(x, h - 1);
        }
        for (let y = 1; y < h - 1; y += 1) {
          enqueue(0, y);
          enqueue(w - 1, y);
        }
        while (qHead < qTail) {
          const cur = queue[qHead++];
          data[cur * 4 + 3] = 0;
          const cx = cur % w;
          const cy = (cur - cx) / w;
          if (cx > 0) enqueue(cx - 1, cy);
          if (cx + 1 < w) enqueue(cx + 1, cy);
          if (cy > 0) enqueue(cx, cy - 1);
          if (cy + 1 < h) enqueue(cx, cy + 1);
        }
        ctx.putImageData(imgData, 0, 0);
      }
    }

    // Tight bounding box trim (keep 1-2px padding so feet sit cleanly on bottom)
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (data[(y * w + x) * 4 + 3] > 16) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX >= minX && maxY >= minY) {
      const pad = 1;
      const tx = Math.max(0, minX - pad);
      const ty = Math.max(0, minY - pad);
      const tw = Math.min(w - tx, maxX - minX + 1 + pad * 2);
      const th = Math.min(h - ty, maxY - minY + 1 + pad * 2);
      const trimmed = document.createElement('canvas');
      trimmed.width = tw;
      trimmed.height = th;
      const tctx = trimmed.getContext('2d');
      if (tctx) {
        tctx.drawImage(cv, tx, ty, tw, th, 0, 0, tw, th);
        return trimmed;
      }
    }
    return cv;
  }

  function imageToCanvas(img, maxEdge = 512, sx = 0, sy = 0, sw = 0, sh = 0) {
    const srcW = sw || img.naturalWidth || img.width || 1;
    const srcH = sh || img.naturalHeight || img.height || 1;
    const downScale = Math.min(1, maxEdge / Math.max(srcW, srcH));
    const w = Math.max(1, Math.round(srcW * downScale));
    const h = Math.max(1, Math.round(srcH * downScale));
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = downScale < 1 && srcW > 128;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, sx, sy, srcW, srcH, 0, 0, w, h);
    }
    return cv;
  }

  function mirrorCanvasH(sourceCanvas) {
    const cv = document.createElement('canvas');
    cv.width = sourceCanvas.width;
    cv.height = sourceCanvas.height;
    const ctx = cv.getContext('2d');
    if (ctx) {
      ctx.translate(cv.width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(sourceCanvas, 0, 0);
    }
    return cv;
  }

  function renderSkinProcessedDataUrl() {
    const srcImg = skinWorkshop.rawUploadImg;
    if (!srcImg || !srcImg.naturalWidth || !srcImg.naturalHeight) return '';
    const baseCv = imageToCanvas(srcImg, 512);
    const resultCv = skinWorkshop.cutout
      ? cutoutAndTrimCanvas(baseCv, true, skinWorkshop.tolerance)
      : baseCv;
    return resultCv.toDataURL('image/png');
  }

  function refreshSkinDraftFromUpload() {
    if (!skinWorkshop.rawUploadImg) return;
    const processed = renderSkinProcessedDataUrl();
    skinWorkshop.draftDataUrl = processed;
    setSkinPreviewImage(processed);
    const statusEl = byId('life-skin-status');
    if (statusEl) {
      statusEl.textContent = skinWorkshop.cutout
        ? '已自动去底并裁剪留边，确认效果后点「✨ 上屏生效」即可！'
        : '已载入新贴图预览，可微调缩放与高度后点「✨ 上屏生效」。';
    }
  }

  function updateQuadCellBadges() {
    QUAD_DIRS.forEach((dir) => {
      const btn = document.querySelector(`.life-skin-quad-cell[data-quad-dir="${dir}"]`);
      if (btn) btn.classList.toggle('has-img', Boolean(skinWorkshop.quadRawCells[dir]));
    });
  }

  function rebuildQuadSheet() {
    updateQuadCellBadges();
    if (!hasAnyQuadRawCell()) return;
    const raw = skinWorkshop.quadRawCells;
    const resolved = {
      down: raw.down || raw.left || raw.right || raw.up,
      left: raw.left || (raw.right ? mirrorCanvasH(raw.right) : (raw.down || raw.up)),
      right: raw.right || (raw.left ? mirrorCanvasH(raw.left) : (raw.down || raw.up)),
      up: raw.up || raw.down || raw.left || raw.right,
    };

    // High-detail 256x128 4x2 sprite sheet (64x64 per frame, bottom-aligned feet)
    const CELL = 64;
    const sheet = document.createElement('canvas');
    sheet.width = CELL * 4;
    sheet.height = CELL * 2;
    const sctx = sheet.getContext('2d');
    if (!sctx) return;

    QUAD_DIRS.forEach((dir, colIdx) => {
      const trimmed = cutoutAndTrimCanvas(resolved[dir], skinWorkshop.cutout, skinWorkshop.tolerance);
      const maxW = CELL - 6;
      const maxH = CELL - 5;
      const fit = Math.min(maxW / Math.max(1, trimmed.width), maxH / Math.max(1, trimmed.height));
      const dw = Math.max(4, Math.round(trimmed.width * fit));
      const dh = Math.max(4, Math.round(trimmed.height * fit));
      const dx = colIdx * CELL + Math.round((CELL - dw) / 2);
      const dy = CELL - 1 - dh; // Feet anchored 1px above cell bottom for exact 4-phase boot stride!

      sctx.imageSmoothingEnabled = trimmed.width > CELL * 1.3 || trimmed.height > CELL * 1.3;
      sctx.imageSmoothingQuality = 'high';
      // Row 0: normal walk; Row 1: prop-holding / lantern compatible fallback
      sctx.drawImage(trimmed, 0, 0, trimmed.width, trimmed.height, dx, dy, dw, dh);
      sctx.drawImage(trimmed, 0, 0, trimmed.width, trimmed.height, dx, CELL + dy, dw, dh);

      const thumb = document.querySelector(`[data-quad-thumb="${dir}"]`);
      if (thumb) {
        const tctx = thumb.getContext('2d');
        if (tctx) {
          tctx.clearRect(0, 0, thumb.width, thumb.height);
          tctx.imageSmoothingEnabled = sctx.imageSmoothingEnabled;
          tctx.drawImage(sheet, colIdx * CELL, 0, CELL, CELL, 2, 2, thumb.width - 4, thumb.height - 4);
        }
      }
    });

    const dataUrl = sheet.toDataURL('image/png');
    skinWorkshop.draftDataUrl = dataUrl;
    skinWorkshop.mode = 'sheet';
    const modeSel = byId('life-skin-mode');
    if (modeSel) modeSel.value = 'sheet';
    setSkinPreviewImage(dataUrl);

    const filledCount = QUAD_DIRS.filter((d) => Boolean(raw[d])).length;
    const statusEl = byId('life-skin-status');
    if (statusEl) {
      statusEl.textContent = filledCount === 4
        ? '已自动切分并对齐四向精灵图（256×128）！预览满意后点「✨ 上屏生效」。'
        : `已载入 ${filledCount}/4 个方向（空缺方向已自动镜像/补齐），可继续点击单格补图或直接「✨ 上屏生效」。`;
    }
  }

  function sliceQuadSourceImage() {
    const img = skinWorkshop.quadSourceImg;
    if (!img || !img.naturalWidth || !img.naturalHeight) return;
    const dirs = QUAD_ORDER_MAP[skinWorkshop.quadOrder] || QUAD_ORDER_MAP.dlru;
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (skinWorkshop.quadLayout === '1x4') {
      const cw = natW / 4;
      dirs.forEach((dir, i) => {
        skinWorkshop.quadRawCells[dir] = imageToCanvas(img, 256, Math.round(i * cw), 0, Math.round(cw), natH);
      });
    } else {
      const cw = natW / 2;
      const ch = natH / 2;
      const coords = [
        [0, 0],
        [cw, 0],
        [0, ch],
        [cw, ch],
      ];
      dirs.forEach((dir, i) => {
        const [sx, sy] = coords[i];
        skinWorkshop.quadRawCells[dir] = imageToCanvas(img, 256, Math.round(sx), Math.round(sy), Math.round(cw), Math.round(ch));
      });
    }
    rebuildQuadSheet();
  }

  function loadImageFileHelper(file, onLoaded) {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type || '') && !/\.(png|jpe?g|webp)$/i.test(file.name || '')) {
      const statusEl = byId('life-skin-status');
      if (statusEl) statusEl.textContent = '请选择 PNG / JPG / WebP 图片文件。';
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      const statusEl = byId('life-skin-status');
      if (statusEl) statusEl.textContent = '原图文件过大（上限 12 MB），请压缩后再试。';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => onLoaded(img, file);
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  }

  function enableCutoutCheck() {
    if (!skinWorkshop.cutout) {
      skinWorkshop.cutout = true;
      const cb = byId('life-skin-cutout');
      if (cb) cb.checked = true;
      const tolWrap = byId('life-skin-tol-wrap');
      if (tolWrap) tolWrap.hidden = false;
    }
  }

  function handleQuadSheetFile(file) {
    loadImageFileHelper(file, (img) => {
      // Auto-detect 1x4 horizontal strip if image is very wide (width >= 2.6 * height)
      if (img.naturalWidth >= img.naturalHeight * 2.6) {
        skinWorkshop.quadLayout = '1x4';
        const laySel = byId('life-skin-quad-layout');
        if (laySel) laySel.value = '1x4';
      } else if (Math.abs(img.naturalWidth - img.naturalHeight) < Math.max(img.naturalWidth, img.naturalHeight) * 0.35) {
        skinWorkshop.quadLayout = '2x2';
        const laySel = byId('life-skin-quad-layout');
        if (laySel) laySel.value = '2x2';
      }
      enableCutoutCheck();
      skinWorkshop.quadSourceImg = img;
      sliceQuadSourceImage();
    });
  }

  function handleQuadSingleDirFile(dir, file) {
    if (!QUAD_DIRS.includes(dir)) return;
    loadImageFileHelper(file, (img, rawFile) => {
      if (/jpe?g$/i.test(rawFile.type || rawFile.name || '')) enableCutoutCheck();
      skinWorkshop.quadSourceImg = null;
      skinWorkshop.quadRawCells[dir] = imageToCanvas(img, 256);
      rebuildQuadSheet();
    });
  }

  function handleSkinFileObject(file) {
    if (isQuadActive()) {
      handleQuadSheetFile(file);
      return;
    }
    loadImageFileHelper(file, (img, rawFile) => {
      skinWorkshop.rawUploadImg = img;
      if (/jpe?g$/i.test(rawFile.type || rawFile.name || '')) enableCutoutCheck();
      refreshSkinDraftFromUpload();
    });
  }

  function buildSkinPromptText(slot, subjectRaw) {
    const cleanSubject = String(subjectRaw || '').trim();
    const subjectLine = cleanSubject || '【在这里填写你想画的画面内容】';
    if (!slot) return '';

    if (slot.group === 'actor') {
      if (skinWorkshop.workflow === 'quad') {
        const layoutDesc = skinWorkshop.quadLayout === '1x4'
          ? '1×4 横排四格（从左到右依次为：正面、左侧面、右侧面、背面）'
          : '2×2 四格排布（左上：正面，右上：左侧面，左下：右侧面，右下：背面）';
        return [
          '请绘制一张适合温馨像素小镇 RPG 的【四向角色精灵图】，用于 2D 像素游戏角色换装：',
          `1. 角色形象：${subjectLine}`,
          `2. 构图与排布：严格按 ${layoutDesc} 绘制同一个角色，四个方向的身高比例、头身比（Q版 2~2.5 头身）、服装配色与脚底水平线保持完全一致。`,
          '3. 画风与视角：温暖治愈系 16-bit/32-bit 像素风（星露谷 / LimeZu 复古木屋小镇风格），3/4 俯视 RPG 视角，清晰可爱的像素轮廓，柔和暖色调。',
          '4. 抠图硬性要求：纯白色平坦背景（#FFFFFF），不要画网格分割线、不要写文字标签、不要画脚底投影、不要加任何背景装饰或边框。',
        ].join('\n');
      }
      return [
        '请绘制一张适合温馨像素小镇 RPG 的【单人正面立绘像素角色】：',
        `1. 角色形象：${subjectLine}`,
        '2. 画风与比例：温暖治愈系 16-bit/32-bit 像素风（星露谷 / LimeZu 复古小镇风格），Q版 2~2.5 头身全身像，头到脚完整居中，3/4 俯视 RPG 视角。',
        '3. 抠图硬性要求：纯白色平坦背景（#FFFFFF），不要画地面、不要画脚底阴影、不要写任何文字或水印。',
      ].join('\n');
    }

    if (slot.group === 'town') {
      return [
        `请绘制一张适合温馨像素小镇的【建筑单体贴图】（用于替换「${slot.label}」）：`,
        `1. 建筑外观：${subjectLine}`,
        '2. 画风与视角：温暖治愈系 16-bit/32-bit 像素艺术（星露谷 / LimeZu 溪畔木屋小镇画风），3/4 俯视正面微斜视角，屋顶瓦片、木窗与招牌细节精致。',
        '3. 抠图硬性要求：孤立建筑单体，纯白色平坦背景（#FFFFFF），不要画周围草地、道路、天空或大面积地面阴影，不要写额外水印文字。',
      ].join('\n');
    }

    if (slot.group === 'home') {
      return [
        `请绘制一张适合温馨像素公寓室内的【家具单体贴图】（用于替换「${slot.label}」）：`,
        `1. 家具外观：${subjectLine}`,
        '2. 画风与视角：温暖治愈系 16-bit/32-bit 室内像素艺术（暖木地板与奶油壁炉小屋风格），3/4 俯视正面视角，轮廓清晰，材质柔和温暖。',
        '3. 抠图硬性要求：仅画这一个孤立家具，纯白色平坦背景（#FFFFFF），不要画房间墙壁、地板背景或杂物，不要写任何文字。',
      ].join('\n');
    }

    return [
      `请绘制一张适合像素山谷家园的【户外装饰/建筑单体贴图】（用于替换「${slot.label}」）：`,
      `1. 外观内容：${subjectLine}`,
      '2. 画风与视角：温暖治愈系 16-bit/32-bit 像素艺术（星露谷田园山谷风格），3/4 俯视视角，精致清晰的像素边缘。',
      '3. 抠图硬性要求：仅画单个主体，纯白色平坦背景（#FFFFFF），不要画草地/泥土底座、不要画背景天空或文字。',
    ].join('\n');
  }

  function getPromptPlaceholder(slot) {
    if (!slot) return '描述你想画的内容（留空则保留占位）';
    if (slot.group === 'actor') {
      return '例如：穿米白针织毛衣和海军蓝百褶裙的浅蓝短发少女，头顶有小小鲸鱼发卡';
    }
    if (slot.group === 'town') {
      return '例如：奶油黄墙面与焦糖木屋顶的猫猫法式面包房，橱窗摆满可颂与暖黄吊灯';
    }
    if (slot.group === 'home') {
      return '例如：奶白色云朵布艺双人沙发，搭一条姜黄色格纹针织毛毯与两个小抱枕';
    }
    return '例如：缠满粉白蔷薇的复古木质花架拱门，挂着两盏暖色小玻璃风灯';
  }

  function updateSkinPromptHelper() {
    const slot = getSelectedSkinSlot();
    const subjectInput = byId('life-skin-prompt-subject');
    const outputEl = byId('life-skin-prompt-output');
    if (!slot || !outputEl) return;
    if (subjectInput) {
      subjectInput.placeholder = getPromptPlaceholder(slot);
      const saved = skinWorkshop.promptSubjects[slot.key] || '';
      if (subjectInput.value !== saved) subjectInput.value = saved;
    }
    outputEl.value = buildSkinPromptText(slot, skinWorkshop.promptSubjects[slot.key] || '');
  }

  function drawSkinPreviewFrame() {
    const cv = byId('life-skin-preview-canvas');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const W = cv.width;
    const H = cv.height;
    const slot = getSelectedSkinSlot();
    skinWorkshop.tick += 1;
    const t = skinWorkshop.tick;

    ctx.clearRect(0, 0, W, H);
    // Warm meadow backdrop
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#2a4338');
    grad.addColorStop(0.68, '#395a45');
    grad.addColorStop(1, '#2b4536');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    const groundY = H - 24;
    ctx.fillStyle = 'rgba(255, 248, 225, 0.14)';
    ctx.fillRect(0, groundY, W, 1);

    const img = skinWorkshop.previewImg;
    if (!img || !img.complete || img.naturalWidth <= 0) {
      ctx.fillStyle = 'rgba(255, 244, 214, 0.65)';
      ctx.font = '12px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('正在载入预览…', W / 2, H / 2);
      return;
    }

    const sc = skinWorkshop.scale || 1.0;
    const offY = skinWorkshop.offsetY || 0;
    const isActor = slot?.group === 'actor';

    if (isActor) {
      const isSheet = skinWorkshop.mode === 'sheet'
        || (skinWorkshop.mode === 'auto' && ((img.naturalWidth === 128 && img.naturalHeight === 64) || (img.naturalWidth === 256 && img.naturalHeight === 128)));
      const walkCycleDirs = ['down', 'right', 'up', 'left'];
      const walkDirLabels = { down: '正面', right: '右侧', up: '背面', left: '左侧' };
      const activeWalkDir = walkCycleDirs[Math.floor(t / 75) % 4];
      const stridePhase = Math.floor(t / 10) % 4;
      const stepDir = stridePhase === 1 ? -1 : (stridePhase === 3 ? 1 : 0);

      const drawAt = (cx, isMoving, dir) => {
        ctx.fillStyle = 'rgba(12, 20, 16, 0.34)';
        ctx.beginPath();
        ctx.ellipse(cx, groundY, 16, 4.5, 0, 0, Math.PI * 2);
        ctx.fill();

        const targetH = Math.max(36, Math.round(64 * sc));
        ctx.save();
        if (isSheet) {
          const cellW = Math.max(16, Math.round(img.naturalWidth / 4));
          const cellH = Math.max(16, Math.round(img.naturalHeight / 2));
          const colMap = { down: 0, left: 1, right: 2, up: 3 };
          const col = isMoving ? (colMap[dir] ?? 0) : 0;
          const sx0 = col * cellW;
          const dx0 = Math.round(cx - targetH / 2);
          const dy0 = Math.round(groundY - targetH + offY * 2);
          ctx.imageSmoothingEnabled = cellW > 48;
          if (ctx.imageSmoothingEnabled) ctx.imageSmoothingQuality = 'high';

          if (isMoving) {
            const dUnit = targetH / 32;
            const sUnitX = cellW / 32;
            const sUnitY = cellH / 32;
            const bodyLift = stepDir === 0 ? -1 * dUnit : 0;
            const headSway = stepDir * 0.5 * dUnit;
            const hemSway = -stepDir * 0.85 * dUnit;

            if (stepDir !== 0) {
              const dustX = dir === 'left' ? cx + 10 : (dir === 'right' ? cx - 14 : cx + stepDir * 8);
              ctx.fillStyle = 'rgba(255, 248, 225, 0.55)';
              ctx.fillRect(Math.round(dustX), groundY - 3, 4, 2);
            }

            const sBootY = Math.round(27 * sUnitY);
            const sBootH = Math.max(1, cellH - sBootY);
            const dBootY = Math.round(27 * dUnit);
            const dBootH = Math.max(1, targetH - dBootY);

            if (dir === 'left' || dir === 'right') {
              const dirSign = dir === 'right' ? 1 : -1;
              const frontShift = stepDir === 0 ? 0 : (stepDir * 2.1 * dUnit * dirSign);
              const backShift = -frontShift;
              const frontLift = stepDir === 0 ? 0 : -1.1 * dUnit;
              const sFootX = Math.round(8 * sUnitX);
              const sFootW = Math.round(16 * sUnitX);
              const dFootX = Math.round(8 * dUnit);
              const dFootW = Math.round(16 * dUnit);
              ctx.drawImage(img, sx0 + sFootX, sBootY, sFootW, sBootH, dx0 + dFootX + backShift, dy0 + dBootY, dFootW, dBootH);
              ctx.drawImage(img, sx0 + sFootX, sBootY, sFootW, sBootH, dx0 + dFootX + frontShift, dy0 + dBootY + frontLift, dFootW, dBootH);
            } else {
              const leftLift = stridePhase === 1 ? -1.6 * dUnit : 0;
              const rightLift = stridePhase === 3 ? -1.6 * dUnit : 0;
              const sHalfW = Math.round(16 * sUnitX);
              const dHalfW = Math.round(16 * dUnit);
              ctx.drawImage(img, sx0, sBootY, sHalfW, sBootH, dx0, dy0 + dBootY + leftLift, dHalfW, dBootH);
              ctx.drawImage(img, sx0 + sHalfW, sBootY, cellW - sHalfW, sBootH, dx0 + dHalfW, dy0 + dBootY + rightLift, targetH - dHalfW, dBootH);
            }

            const sHemY = Math.round(22 * sUnitY);
            const sHemH = Math.round(6 * sUnitY);
            const dHemY = Math.round(22 * dUnit);
            const dHemH = Math.round(6 * dUnit);
            ctx.drawImage(img, sx0, sHemY, cellW, sHemH, dx0 + hemSway, dy0 + dHemY + bodyLift, targetH, dHemH);

            const sUpperH = Math.round(23 * sUnitY);
            const dUpperH = Math.round(23 * dUnit);
            ctx.drawImage(img, sx0, 0, cellW, sUpperH, dx0 + headSway, dy0 + bodyLift, targetH, dUpperH);
          } else {
            const idleBob = Math.sin(t * 0.08) > 0.7 ? -1 : 0;
            ctx.drawImage(img, sx0, 0, cellW, cellH, dx0, dy0 + idleBob, targetH, targetH);
          }
        } else {
          const natW = img.naturalWidth;
          const natH = img.naturalHeight;
          const targetW = Math.min(Math.round(targetH * 1.45), Math.max(28, Math.round(targetH * (natW / Math.max(1, natH)))));
          const wave = Math.sin(t * 0.16);
          const hop = isMoving ? (stepDir === 0 ? -2.2 : -0.4) : 0;
          const tilt = isMoving ? wave * 0.042 : 0;
          const breath = isMoving ? 0 : Math.sin(t * 0.09) * 0.022;
          const facingLeft = dir === 'left';
          ctx.translate(cx, Math.round(groundY + offY * 2));
          ctx.scale((facingLeft ? -1 : 1) * (1 - breath * 0.65), 1 + breath);
          ctx.imageSmoothingEnabled = natW > 96;
          ctx.imageSmoothingQuality = 'high';
          if (isMoving && natH >= 16) {
            const sFootY = Math.round(natH * 0.82);
            const sFootH = Math.max(1, natH - sFootY);
            const dFootH = Math.max(4, Math.round(targetH * 0.18));
            const halfSw = Math.max(1, Math.floor(natW / 2));
            const halfDw = targetW / 2;
            const leftLift = stridePhase === 1 ? -3 : 0;
            const rightLift = stridePhase === 3 ? -3 : 0;
            const scissor = stepDir * 2.2;
            ctx.drawImage(img, 0, sFootY, halfSw, sFootH, -halfDw - scissor, -dFootH + leftLift, halfDw, dFootH);
            ctx.drawImage(img, halfSw, sFootY, natW - halfSw, sFootH, scissor, -dFootH + rightLift, halfDw, dFootH);
            ctx.save();
            ctx.translate(stepDir * 0.9, hop);
            if (tilt) ctx.rotate(tilt);
            const sUpperH = Math.min(natH, Math.round(natH * 0.85));
            const dUpperH = Math.round(targetH * 0.85);
            ctx.drawImage(img, 0, 0, natW, sUpperH, -halfDw, -targetH, targetW, dUpperH);
            ctx.restore();
          } else {
            ctx.translate(0, hop);
            ctx.drawImage(img, -targetW / 2, -targetH, targetW, targetH);
          }
        }
        ctx.restore();
      };
      // Left: Idle preview; Right: Walking preview
      drawAt(Math.round(W * 0.28), false, 'down');
      drawAt(Math.round(W * 0.72), true, isSheet ? activeWalkDir : (Math.floor(t / 90) % 2 === 1 ? 'left' : 'right'));
      ctx.fillStyle = 'rgba(255, 245, 220, 0.78)';
      ctx.font = '11px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('待机呼吸', Math.round(W * 0.28), H - 7);
      ctx.fillText(
        isSheet ? `四向真迈步 · ${walkDirLabels[activeWalkDir]}` : '单图分步预览',
        Math.round(W * 0.72),
        H - 7,
      );
    } else {
      // Building / furniture preview + whale height reference on left
      if (!skinWorkshop.whaleRefImg) {
        const wImg = new Image();
        wImg.src = 'assets/town/limezu/whale_custom_sheet.png';
        skinWorkshop.whaleRefImg = wImg;
      }
      const refW = skinWorkshop.whaleRefImg;
      if (refW?.complete && refW.naturalWidth >= 32) {
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = 0.85;
        ctx.drawImage(refW, 0, 0, 32, 32, 26, groundY - 38, 38, 38);
        ctx.restore();
        ctx.fillStyle = 'rgba(255, 245, 220, 0.62)';
        ctx.font = '10px "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('人物参考', 45, H - 7);
      }
      const boxW = Math.round(160 * sc);
      const boxH = Math.round(104 * sc);
      const fit = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
      const dw = Math.round(img.naturalWidth * fit);
      const dh = Math.round(img.naturalHeight * fit);
      const cx = Math.round(W * 0.58);
      ctx.fillStyle = 'rgba(12, 20, 16, 0.28)';
      ctx.beginPath();
      ctx.ellipse(cx, groundY, Math.max(18, Math.round(dw * 0.4)), 5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.imageSmoothingEnabled = img.naturalWidth > 128;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, Math.round(cx - dw / 2), Math.round(groundY - dh + offY), dw, dh);
      ctx.restore();
      ctx.fillStyle = 'rgba(255, 245, 220, 0.72)';
      ctx.font = '11px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('建筑 / 家具上屏比例预览', cx, H - 7);
    }
  }

  function startSkinPreviewLoop() {
    stopSkinPreviewLoop();
    const step = () => {
      const panel = byId('life-mod-panel');
      if (!panel || panel.hidden || deps.getActiveModTab() !== 'skins') {
        skinWorkshop.rafId = 0;
        return;
      }
      drawSkinPreviewFrame();
      skinWorkshop.rafId = requestAnimationFrame(step);
    };
    skinWorkshop.rafId = requestAnimationFrame(step);
  }

  function clearQuadDraft() {
    skinWorkshop.quadSourceImg = null;
    QUAD_DIRS.forEach((d) => { skinWorkshop.quadRawCells[d] = null; });
    updateQuadCellBadges();
  }

  function syncWorkflowVisibility(slot = getSelectedSkinSlot()) {
    const isActor = slot?.group === 'actor';
    const quadOn = isActor && skinWorkshop.workflow === 'quad';

    const wfBar = byId('life-skin-workflow-bar');
    if (wfBar) wfBar.hidden = !isActor;
    document.querySelectorAll('.life-skin-workflow-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.skinWorkflow === skinWorkshop.workflow);
    });

    const quadPanel = byId('life-skin-quad-panel');
    if (quadPanel) quadPanel.hidden = !quadOn;

    const singleUploadWrap = byId('life-skin-single-upload-wrap');
    if (singleUploadWrap) singleUploadWrap.hidden = quadOn;

    const modeRow = byId('life-skin-mode-row');
    if (modeRow) modeRow.hidden = !isActor || quadOn;

    const dropHint = byId('life-skin-drop-hint');
    if (dropHint) {
      dropHint.textContent = quadOn
        ? '把 GPT 画好的 2×2 / 1×4 四视图直接拖到这里，或点下方「✂️ 一键切分 GPT 四视图」'
        : '把 GPT 画好的 PNG / JPG 直接拖到这里，或点下方「📁 选择图片」';
    }
    updateSkinPromptHelper();
    if (quadOn && !hasAnyQuadRawCell() && skinWorkshop.previewImg) {
      paintQuadThumbnailsFromSheet(skinWorkshop.previewImg);
    }
  }

  function syncSkinEditorControls() {
    const slot = getSelectedSkinSlot();
    if (!slot) return;
    const existing = skinWorkshop.overrides[slot.key] || null;
    skinWorkshop.scale = existing ? Number(existing.scale || 1.0) : 1.0;
    skinWorkshop.offsetY = existing ? Number(existing.offsetY || 0) : 0;
    skinWorkshop.mode = existing?.mode || 'auto';
    skinWorkshop.workflow = slot.group === 'actor'
      ? (existing?.mode === 'single' ? 'single' : 'quad')
      : 'single';
    skinWorkshop.rawUploadImg = null;
    skinWorkshop.draftDataUrl = '';
    clearQuadDraft();
    skinWorkshop.cutout = slot.group === 'actor' && skinWorkshop.workflow === 'quad';

    const titleEl = byId('life-skin-slot-title');
    const hintEl = byId('life-skin-slot-hint');
    if (titleEl) titleEl.textContent = slot.label;
    if (hintEl) hintEl.textContent = slot.hint || '';

    const scaleInput = byId('life-skin-scale');
    const scaleVal = byId('life-skin-scale-val');
    if (scaleInput) scaleInput.value = String(skinWorkshop.scale);
    if (scaleVal) scaleVal.textContent = `${skinWorkshop.scale.toFixed(2)}x`;

    const offInput = byId('life-skin-offset-y');
    const offVal = byId('life-skin-offset-val');
    if (offInput) offInput.value = String(skinWorkshop.offsetY);
    if (offVal) offVal.textContent = `${skinWorkshop.offsetY} px`;

    const modeSel = byId('life-skin-mode');
    if (modeSel) modeSel.value = skinWorkshop.mode;

    const cutoutCb = byId('life-skin-cutout');
    const tolWrap = byId('life-skin-tol-wrap');
    if (cutoutCb) cutoutCb.checked = skinWorkshop.cutout;
    if (tolWrap) tolWrap.hidden = !skinWorkshop.cutout;

    const resetBtn = byId('life-skin-reset-btn');
    if (resetBtn) resetBtn.disabled = !existing;

    const statusEl = byId('life-skin-status');
    if (statusEl) {
      statusEl.textContent = existing
        ? '当前正在使用自定义贴图，可微调参数或拖入新图替换。'
        : (slot.group === 'actor'
          ? '先在下方复制提示词给 GPT 出四视图，再拖回预览区一键拼装上屏！'
          : '拖入或选择一张 PNG/JPG 贴图，点「✨ 上屏生效」立即换装。');
    }
    syncWorkflowVisibility(slot);
    setSkinPreviewImage(existing?.dataUrl || slot.defaultSrc);
  }

  function renderSkinWorkshop() {
    const listEl = byId('life-skin-list');
    const countBadge = byId('life-mod-tab-skins-count');
    const totalCustom = Object.keys(skinWorkshop.overrides || {}).length;
    if (countBadge) countBadge.textContent = String(totalCustom);
    if (!listEl) return;
    listEl.textContent = '';

    const catalog = getSkinCatalog();
    const filtered = skinWorkshop.group === 'all'
      ? catalog
      : catalog.filter((item) => item.group === skinWorkshop.group);
    if (!filtered.some((i) => i.key === skinWorkshop.selectedKey) && filtered[0]) {
      skinWorkshop.selectedKey = filtered[0].key;
      syncSkinEditorControls();
    }

    const groupNames = { actor: '人物', town: '溪畔', home: '公寓', blueprint: '山谷' };
    for (const slot of filtered) {
      const custom = skinWorkshop.overrides[slot.key];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'life-skin-slot-card' + (slot.key === skinWorkshop.selectedKey ? ' is-selected' : '');

      const thumb = document.createElement('img');
      thumb.className = 'life-skin-thumb';
      thumb.alt = slot.label;
      thumb.src = custom?.dataUrl || slot.defaultSrc;

      const info = document.createElement('div');
      info.className = 'life-skin-slot-info';
      const title = document.createElement('strong');
      title.textContent = slot.label;
      const sub = document.createElement('small');
      sub.textContent = groupNames[slot.group] || slot.group;
      info.append(title, sub);
      btn.append(thumb, info);

      if (custom) {
        const dot = document.createElement('span');
        dot.className = 'life-skin-custom-dot';
        dot.textContent = '已换肤';
        btn.append(dot);
      }

      btn.addEventListener('click', () => {
        skinWorkshop.selectedKey = slot.key;
        syncSkinEditorControls();
        renderSkinWorkshop();
      });
      listEl.append(btn);
    }
  }

  async function loadTownSkins() {
    try {
      const res = await window.whaleApp?.lifeWorldSkinsList?.();
      if (res?.ok && res.overrides && typeof res.overrides === 'object') {
        skinWorkshop.overrides = res.overrides;
        deps.getRenderer()?.setSkinOverrides?.(skinWorkshop.overrides);
        const countBadge = byId('life-mod-tab-skins-count');
        if (countBadge) countBadge.textContent = String(Object.keys(skinWorkshop.overrides).length);
        if (deps.getActiveModTab() === 'skins') {
          renderSkinWorkshop();
          if (!skinWorkshop.rawUploadImg && !hasAnyQuadRawCell()) syncSkinEditorControls();
        }
      }
    } catch { /* ignore */ }
  }

  function bindSkinWorkshop() {
    byId('life-town-skins-btn')?.addEventListener('click', () => {
      deps.closePopovers();
      deps.openModWorkshop('', 'skins');
    });
    byId('life-skin-open-dir')?.addEventListener('click', async () => {
      await window.whaleApp?.lifeWorldSkinsOpenDir?.();
    });
    byId('life-skin-refresh-btn')?.addEventListener('click', () => {
      void loadTownSkins();
    });
    document.querySelectorAll('.life-skin-filter').forEach((btn) => {
      btn.addEventListener('click', () => {
        skinWorkshop.group = btn.dataset.skinGroup || 'all';
        document.querySelectorAll('.life-skin-filter').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
        renderSkinWorkshop();
      });
    });

    document.querySelectorAll('.life-skin-workflow-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.skinWorkflow === 'single' ? 'single' : 'quad';
        if (skinWorkshop.workflow === next) return;
        skinWorkshop.workflow = next;
        if (next === 'quad') enableCutoutCheck();
        syncWorkflowVisibility();
      });
    });

    byId('life-skin-quad-sheet-input')?.addEventListener('change', (ev) => {
      const file = ev.target?.files?.[0];
      if (file) handleQuadSheetFile(file);
      if (ev.target) ev.target.value = '';
    });

    byId('life-skin-quad-layout')?.addEventListener('change', (ev) => {
      skinWorkshop.quadLayout = String(ev.target?.value || '2x2');
      updateSkinPromptHelper();
      if (skinWorkshop.quadSourceImg) sliceQuadSourceImage();
    });

    byId('life-skin-quad-order')?.addEventListener('change', (ev) => {
      skinWorkshop.quadOrder = String(ev.target?.value || 'dlru');
      if (skinWorkshop.quadSourceImg) sliceQuadSourceImage();
    });

    byId('life-skin-quad-swap-lr')?.addEventListener('click', () => {
      if (!hasAnyQuadRawCell()) {
        const statusEl = byId('life-skin-status');
        if (statusEl) statusEl.textContent = '先切分或拖入四向图，再使用「左右互换」。';
        return;
      }
      const prevLeft = skinWorkshop.quadRawCells.left;
      skinWorkshop.quadRawCells.left = skinWorkshop.quadRawCells.right;
      skinWorkshop.quadRawCells.right = prevLeft;
      rebuildQuadSheet();
    });

    const quadCellInput = byId('life-skin-quad-cell-input');
    document.querySelectorAll('.life-skin-quad-cell').forEach((cellBtn) => {
      const dir = cellBtn.dataset.quadDir || 'down';
      cellBtn.addEventListener('click', () => {
        skinWorkshop.quadPendingDir = dir;
        quadCellInput?.click();
      });
      cellBtn.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        cellBtn.classList.add('is-dragover');
      });
      cellBtn.addEventListener('dragleave', () => {
        cellBtn.classList.remove('is-dragover');
      });
      cellBtn.addEventListener('drop', (ev) => {
        ev.preventDefault();
        cellBtn.classList.remove('is-dragover');
        const file = ev.dataTransfer?.files?.[0];
        if (file) handleQuadSingleDirFile(dir, file);
      });
    });

    quadCellInput?.addEventListener('change', (ev) => {
      const file = ev.target?.files?.[0];
      if (file) handleQuadSingleDirFile(skinWorkshop.quadPendingDir, file);
      if (ev.target) ev.target.value = '';
    });

    byId('life-skin-file-input')?.addEventListener('change', (ev) => {
      const file = ev.target?.files?.[0];
      if (file) handleSkinFileObject(file);
      if (ev.target) ev.target.value = '';
    });

    const dropzone = byId('life-skin-dropzone');
    if (dropzone) {
      dropzone.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        dropzone.classList.add('is-dragover');
      });
      dropzone.addEventListener('dragleave', () => {
        dropzone.classList.remove('is-dragover');
      });
      dropzone.addEventListener('drop', (ev) => {
        ev.preventDefault();
        dropzone.classList.remove('is-dragover');
        const file = ev.dataTransfer?.files?.[0];
        if (file) handleSkinFileObject(file);
      });
    }

    byId('life-skin-cutout')?.addEventListener('change', (ev) => {
      skinWorkshop.cutout = Boolean(ev.target?.checked);
      const tolWrap = byId('life-skin-tol-wrap');
      if (tolWrap) tolWrap.hidden = !skinWorkshop.cutout;
      if (isQuadActive() && hasAnyQuadRawCell()) {
        rebuildQuadSheet();
      } else if (skinWorkshop.rawUploadImg) {
        refreshSkinDraftFromUpload();
      } else {
        // Also allow running cutout on an already-saved custom image!
        const slot = getSelectedSkinSlot();
        const existing = slot ? skinWorkshop.overrides[slot.key] : null;
        if (existing?.dataUrl && skinWorkshop.cutout) {
          const img = new Image();
          img.onload = () => {
            skinWorkshop.rawUploadImg = img;
            refreshSkinDraftFromUpload();
          };
          img.src = existing.dataUrl;
        }
      }
    });

    byId('life-skin-tol')?.addEventListener('input', (ev) => {
      skinWorkshop.tolerance = Number(ev.target?.value || 34) || 34;
      const valEl = byId('life-skin-tol-val');
      if (valEl) valEl.textContent = String(skinWorkshop.tolerance);
      if (skinWorkshop.cutout) {
        if (isQuadActive() && hasAnyQuadRawCell()) rebuildQuadSheet();
        else if (skinWorkshop.rawUploadImg) refreshSkinDraftFromUpload();
      }
    });

    byId('life-skin-scale')?.addEventListener('input', (ev) => {
      skinWorkshop.scale = Number(ev.target?.value || 1.0) || 1.0;
      const valEl = byId('life-skin-scale-val');
      if (valEl) valEl.textContent = `${skinWorkshop.scale.toFixed(2)}x`;
    });

    byId('life-skin-offset-y')?.addEventListener('input', (ev) => {
      skinWorkshop.offsetY = Math.round(Number(ev.target?.value || 0) || 0);
      const valEl = byId('life-skin-offset-val');
      if (valEl) valEl.textContent = `${skinWorkshop.offsetY} px`;
    });

    byId('life-skin-mode')?.addEventListener('change', (ev) => {
      skinWorkshop.mode = String(ev.target?.value || 'auto');
    });

    byId('life-skin-prompt-subject')?.addEventListener('input', (ev) => {
      const slot = getSelectedSkinSlot();
      if (!slot) return;
      skinWorkshop.promptSubjects[slot.key] = String(ev.target?.value || '');
      const outputEl = byId('life-skin-prompt-output');
      if (outputEl) outputEl.value = buildSkinPromptText(slot, skinWorkshop.promptSubjects[slot.key]);
    });

    byId('life-skin-prompt-copy')?.addEventListener('click', async () => {
      const outputEl = byId('life-skin-prompt-output');
      const feedbackEl = byId('life-skin-prompt-feedback');
      const text = String(outputEl?.value || '').trim();
      if (!text) return;
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          copied = true;
        }
      } catch { /* fallback below */ }
      if (!copied && outputEl) {
        outputEl.focus();
        outputEl.select();
        try { copied = document.execCommand('copy'); } catch { copied = false; }
      }
      if (feedbackEl) {
        feedbackEl.textContent = copied
          ? '✅ 已复制完整提示词！直接粘贴给 GPT / 绘图模型，出图后拖进上方预览区即可自动拼装。'
          : '未能自动写入剪贴板，请手动全选下方提示词复制。';
      }
    });

    byId('life-skin-goto-scene')?.addEventListener('click', () => {
      const slot = getSelectedSkinSlot();
      deps.closeAllModals();
      if (slot?.scene && deps.validScenes.has(slot.scene)) {
        if (deps.getViewScene() !== slot.scene) deps.switchScene(slot.scene);
      }
    });

    byId('life-skin-apply-btn')?.addEventListener('click', async () => {
      const slot = getSelectedSkinSlot();
      if (!slot) return;
      const statusEl = byId('life-skin-status');
      const applyBtn = byId('life-skin-apply-btn');
      const existing = skinWorkshop.overrides[slot.key];
      const dataUrl = skinWorkshop.draftDataUrl || '';
      if (!dataUrl && !existing) {
        if (statusEl) statusEl.textContent = '请先拖入或选择一张图片，再点「上屏生效」。';
        return;
      }
      if (applyBtn) applyBtn.disabled = true;
      try {
        const res = await window.whaleApp?.lifeWorldSkinsSave?.({
          slotKey: slot.key,
          dataUrl,
          scale: skinWorkshop.scale,
          offsetY: skinWorkshop.offsetY,
          mode: isQuadActive(slot) && hasAnyQuadRawCell() ? 'sheet' : skinWorkshop.mode,
          label: slot.label,
        });
        if (res?.ok) {
          skinWorkshop.overrides = res.overrides || {};
          skinWorkshop.rawUploadImg = null;
          skinWorkshop.draftDataUrl = '';
          clearQuadDraft();
          deps.getRenderer()?.setSkinOverrides?.(skinWorkshop.overrides);
          renderSkinWorkshop();
          syncSkinEditorControls();
          if (statusEl) statusEl.textContent = `已把「${slot.label}」的新贴图实时上屏！点右上角「去现场看 ↗」即可查看。`;
        } else if (statusEl) {
          statusEl.textContent = res?.error || '保存自定义贴图失败。';
        }
      } finally {
        if (applyBtn) applyBtn.disabled = false;
      }
    });

    byId('life-skin-reset-btn')?.addEventListener('click', async () => {
      const slot = getSelectedSkinSlot();
      if (!slot) return;
      const statusEl = byId('life-skin-status');
      const res = await window.whaleApp?.lifeWorldSkinsRemove?.(slot.key);
      if (res?.ok) {
        skinWorkshop.overrides = res.overrides || {};
        skinWorkshop.rawUploadImg = null;
        skinWorkshop.draftDataUrl = '';
        clearQuadDraft();
        deps.getRenderer()?.setSkinOverrides?.(skinWorkshop.overrides);
        renderSkinWorkshop();
        syncSkinEditorControls();
        if (statusEl) statusEl.textContent = `已将「${slot.label}」还原为默认贴图。`;
      } else if (statusEl) {
        statusEl.textContent = res?.error || '还原失败。';
      }
    });

    syncSkinEditorControls();
    void loadTownSkins();
  }


    return {
      loadTownSkins,
      renderSkinWorkshop,
      syncSkinEditorControls,
      startSkinPreviewLoop,
      stopSkinPreviewLoop,
      bindSkinWorkshop,
    };
  }

  global.whaleTownSkinWorkshop = Object.freeze({ createSkinWorkshop });
})(window);
