'use strict';

// Zero-RAM, zero-flash targeted window screen peek & silent game co-play watch.
// Captures ONLY the exact external Win32 HWND window via Electron desktopCapturer
// (never flashes Nooki, never captures Nooki itself, never captures adjacent WeChat/private windows).

const SELF_WINDOW_RE = /(?:栖隅|\bnooki\b|鲸鱼娘工作台)/i;
const PRIVACY_WINDOW_RE = /(?:password|1password|bitwarden|keepass|bank|alipay|网银|支付|收银台|付款|无痕|incognito|inprivate|登录|注册|验证|2fa|otp|微信|wechat|weixin|qq邮箱|163邮箱|收件箱|\binbox\b)/i;

function computeDHashFromBgra(buf, width = 9, height = 8) {
  if (!buf || buf.length < width * height * 4) return '';
  let bits = '';
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      const i1 = (y * width + x) * 4;
      const i2 = (y * width + x + 1) * 4;
      const l1 = buf[i1] * 0.114 + buf[i1 + 1] * 0.587 + buf[i1 + 2] * 0.299;
      const l2 = buf[i2] * 0.114 + buf[i2 + 1] * 0.587 + buf[i2 + 2] * 0.299;
      bits += l1 > l2 ? '1' : '0';
    }
  }
  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex;
}

function hammingDistanceHex(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb || sa.length !== sb.length) return 64;
  let dist = 0;
  for (let i = 0; i < sa.length; i += 1) {
    let x = parseInt(sa[i], 16) ^ parseInt(sb[i], 16);
    while (x) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

function isSafeWindowSourceName(name) {
  const clean = String(name || '').trim();
  if (!clean) return false;
  if (SELF_WINDOW_RE.test(clean)) return false;
  if (PRIVACY_WINDOW_RE.test(clean)) return false;
  return true;
}

function pickTargetWindowSource(sources, target) {
  if (!Array.isArray(sources) || !sources.length || !target || typeof target !== 'object') return null;
  const hwnd = Number(target.hwnd || 0);
  if (Number.isFinite(hwnd) && hwnd > 0) {
    const exactPrefix = `window:${hwnd}:`;
    const byHwnd = sources.find((src) => String(src?.id || '').startsWith(exactPrefix));
    if (byHwnd && isSafeWindowSourceName(byHwnd.name)) return byHwnd;
  }
  const wantTitle = String(target.title || '').trim().toLowerCase();
  if (wantTitle && wantTitle.length >= 2) {
    const byTitle = sources.find((src) => {
      const sname = String(src?.name || '').trim();
      return isSafeWindowSourceName(sname) && sname.toLowerCase().includes(wantTitle);
    });
    if (byTitle) return byTitle;
  }
  return null;
}

async function captureTargetWindow({
  desktopCapturer,
  target,
  maxWidth = 960,
  maxHeight = 540,
  quality = 78,
}) {
  if (!desktopCapturer?.getSources) {
    return { ok: false, error: '当前运行环境不支持窗口抓图。' };
  }
  if (!target || typeof target !== 'object') {
    return { ok: false, error: '当前没有可查看的外部非隐私窗口。' };
  }
  // Pass 1 (zero-RAM probe): verify the target HWND exists and is not minimized
  // before asking Electron to rasterize thumbnails across all desktop windows.
  try {
    const probeSources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 1, height: 1 },
      fetchWindowIcons: false,
    });
    const probeHit = pickTargetWindowSource(probeSources, target);
    if (!probeHit || (probeHit.thumbnail && probeHit.thumbnail.isEmpty?.())) {
      return { ok: false, error: '目标窗口当前已最小化或不可截取。' };
    }
  } catch (err) {
    return { ok: false, error: `获取窗口列表失败：${err?.message || '未知错误'}` };
  }

  let sources;
  try {
    sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: maxWidth, height: maxHeight },
      fetchWindowIcons: false,
    });
  } catch (err) {
    return { ok: false, error: `获取窗口画面失败：${err?.message || '未知错误'}` };
  }
  const matched = pickTargetWindowSource(sources, target);
  const matchedName = String(matched?.name || '');
  const matchedThumb = matched?.thumbnail || null;
  // Release references to all non-matching window NativeImages immediately.
  if (Array.isArray(sources)) sources.length = 0;
  sources = null;
  if (!matched || !matchedThumb || matchedThumb.isEmpty?.()) {
    return { ok: false, error: '目标窗口当前已最小化或不可截取。' };
  }
  let dhash = '';
  try {
    const tiny = matchedThumb.resize({ width: 9, height: 8, quality: 'good' });
    const bmp = tiny?.toBitmap?.();
    if (bmp) dhash = computeDHashFromBgra(bmp, 9, 8);
  } catch { /* non-fatal */ }

  let jpegBuf;
  try {
    jpegBuf = matchedThumb.toJPEG(quality);
  } catch (err) {
    return { ok: false, error: `编码画面失败：${err?.message || '未知错误'}` };
  }
  if (!jpegBuf || jpegBuf.length < 1000) {
    return { ok: false, error: '目标窗口画面为空白或受保护。' };
  }
  if (jpegBuf.length > 460 * 1024) {
    // Re-encode slightly more compactly if a noisy frame exceeds ~460 KB
    try {
      jpegBuf = matchedThumb.toJPEG(62);
    } catch { /* keep original */ }
  }
  return {
    ok: true,
    dataUrl: `data:image/jpeg;base64,${jpegBuf.toString('base64')}`,
    dhash,
    bytes: jpegBuf.length,
    sourceName: matchedName,
  };
}

module.exports = {
  computeDHashFromBgra,
  hammingDistanceHex,
  isSafeWindowSourceName,
  pickTargetWindowSource,
  captureTargetWindow,
};
