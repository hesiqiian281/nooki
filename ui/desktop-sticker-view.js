(function (root) {
  'use strict';
  const MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
  function source(payload, expectedId) {
    if (!payload || payload.asset_id !== expectedId || !/^[a-zA-Z0-9_-]{1,80}$/.test(expectedId)
      || !MIMES.has(payload.mime) || typeof payload.base64 !== 'string' || payload.base64.length > 5592408
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.base64)
      || payload.base64.length === 0) throw new Error('invalid_sticker_payload');
    return `data:${payload.mime};base64,${payload.base64}`;
  }
  async function present(container, assetId, loadAsset, document) {
    // Host endpoint must authorize current persona. No remote URL is accepted.
    const payload = await loadAsset(assetId);
    const image = document.createElement('img');
    image.alt = '表情'; image.width = 160; image.loading = 'lazy';
    image.src = source(payload, assetId);
    image.addEventListener('error', () => { image.remove(); });
    container.appendChild(image);
    return image;
  }
  const api = Object.freeze({ source, present });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WhaleDesktopStickerView = api;
})(typeof globalThis === 'object' ? globalThis : this);
