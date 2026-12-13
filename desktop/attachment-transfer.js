const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function safeDownloadName(value) {
  let name = String(value || 'attachment').split(/[\\/]/).pop();
  name = name.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').slice(0, 120);
  if (!name || /^\.+$/.test(name)) name = 'attachment';
  if (RESERVED_WINDOWS_NAME.test(name)) name = `_${name}`;
  return name;
}

function createProgressBody(value, onProgress, chunkSize = 256 * 1024) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value || []);
  const size = Math.max(1, Math.floor(Number(chunkSize) || 256 * 1024));
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      const end = Math.min(bytes.length, offset + size);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
      if (typeof onProgress === 'function') onProgress(offset, bytes.length);
    },
  });
}

module.exports = { createProgressBody, safeDownloadName };
