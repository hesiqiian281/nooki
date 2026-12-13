'use strict';
const fs = require('node:fs/promises');
const MAX_BACKEND_LOG_BYTES = 50 * 1024 * 1024;
const MAX_BACKEND_LOG_QUEUE_BYTES = 1024 * 1024;
// 没有任何一处长期握着文件句柄：轮转在 Windows 上随时合法，慢盘只会让有界队列丢记录，
// 既不会无限增长，也不会把引擎的管道读端堵住。
function createBackendLogSink(file, options = {}) {
  const {
    maxBytes = MAX_BACKEND_LOG_BYTES,
    onError = () => {},
    maxQueueBytes = MAX_BACKEND_LOG_QUEUE_BYTES,
  } = options;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw Error('invalid_log_limit');
  if (!Number.isSafeInteger(maxQueueBytes) || maxQueueBytes < 1) throw Error('invalid_log_queue_limit');
  const queue = [];
  let queued = 0;
  let active = null;
  let reported = false;
  let dropped = 0;

  function report(error) {
    if (reported) return;
    reported = true;
    onError(error);
  }

  async function appendChunk(bytes) {
    for (let offset = 0; offset < bytes.length;) {
      let size = 0;
      try { size = (await fs.stat(file)).size; } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (size >= maxBytes) { await fs.rename(file, file + '.old'); size = 0; }
      const length = Math.min(bytes.length - offset, maxBytes - size);
      await fs.appendFile(file, bytes.subarray(offset, offset + length));
      offset += length;
    }
  }

  function pump() {
    if (active) return;
    active = (async () => {
      try {
        while (queue.length) {
          const chunk = queue.shift();
          queued -= chunk.length;
          await appendChunk(chunk);
        }
        reported = false;
      } catch (error) {
        queue.length = 0;
        queued = 0;
        report(error);
      } finally {
        active = null;
      }
    })();
  }

  return {
    write(chunk) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      if (!bytes.length) return true;
      if (bytes.length > maxQueueBytes) { dropped += bytes.length; report(Error('backend_log_overflow')); return false; }
      while (queued + bytes.length > maxQueueBytes && queue.length) {
        const stale = queue.shift();
        queued -= stale.length;
        dropped += stale.length;
        report(Error('backend_log_overflow'));
      }
      queue.push(bytes);
      queued += bytes.length;
      pump();
      return true;
    },
    async flush() {
      while (active) await active;
    },
    stats() {
      return { queued, dropped, drained: active === null };
    },
  };
}
module.exports = { createBackendLogSink, MAX_BACKEND_LOG_BYTES, MAX_BACKEND_LOG_QUEUE_BYTES };
