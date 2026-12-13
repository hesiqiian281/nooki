(function (root) {
  'use strict';
  function installComputerPreviewUI({ api, element, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
    const details = element('computer-observation-details'), image = element('computer-observation-image');
    let latest = null, seq = -1, timer = null, blocked = true, clearing = false;
    function release() { latest = null; clearTimer(timer); timer = null; image.removeAttribute('src');
      details.hidden = true; element('computer-observation-figure').hidden = true; element('computer-observation-empty').hidden = false; }
    function render() {
      if (!latest || latest.expiresAtMs <= now() || blocked) { release(); return; }
      if (details.open) { image.src = latest.dataUrl; element('computer-observation-figure').hidden = false;
        element('computer-observation-empty').hidden = true; }
      else { image.removeAttribute('src'); element('computer-observation-figure').hidden = true; }
      element('computer-observation-caption').textContent = `本机过程图 · 第 ${latest.step} 步 · 最多保留 15 秒，不进入聊天记录`;
    }
    function accept(frame) {
      if (!Number.isInteger(frame?.seq) || frame.seq <= seq) return;
      seq = frame.seq;
      if (frame.active !== true) { release(); return; }
      if (blocked || clearing || typeof frame.dataUrl !== 'string' || frame.dataUrl.length > 700000
          || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(frame.dataUrl)
          || !Number.isFinite(frame.expiresAtMs) || frame.expiresAtMs <= now() || frame.expiresAtMs > now() + 16000) { release(); return; }
      latest = { dataUrl: frame.dataUrl, expiresAtMs: frame.expiresAtMs,
        step: Number.isInteger(frame.step) && frame.step >= 0 && frame.step <= 40 ? frame.step : 0 };
      details.hidden = false;
      const ownFrame = latest;
      clearTimer(timer); timer = setTimer(() => { if (latest === ownFrame) release(); }, latest.expiresAtMs - now()); timer?.unref?.(); render();
    }
    function status(value) {
      blocked = !['resolving', 'launching', 'activating', 'running'].includes(value);
      if (blocked) release();
    }
    details.addEventListener('toggle', render);
    element('clear-computer-observation').addEventListener('click', async () => { if (clearing) return; clearing = true; release();
      try { const frame = await api.clearComputerPreview(); accept(frame); } catch { /* local copy already released */ }
      finally { clearing = false; } });
    api.onComputerPreview?.(accept);
    release();
    return Object.freeze({ accept, status, release });
  }
  root.whaleComputerPreviewUI = { installComputerPreviewUI };
  if (typeof module === 'object') module.exports = { installComputerPreviewUI };
})(typeof window === 'object' ? window : globalThis);
