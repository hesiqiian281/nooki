'use strict';

const MAX_BUFFERED_LOG_LINES = 8192;
const MAX_BUFFERED_LOG_BYTES = 4 * 1024 * 1024;

function createBufferedLogSink(writeLine, {
  maxLines = MAX_BUFFERED_LOG_LINES,
  maxBytes = MAX_BUFFERED_LOG_BYTES,
} = {}) {
  if (typeof writeLine !== 'function') throw new TypeError('writeLine must be a function');
  let pending = null;
  let pendingBytes = 0;
  let droppedLines = 0;
  let droppedBytes = 0;

  function flush() {
    if (!pending) return;
    const lines = pending;
    const omittedLines = droppedLines;
    const omittedBytes = droppedBytes;
    pending = null;
    pendingBytes = 0;
    droppedLines = 0;
    droppedBytes = 0;
    if (omittedLines) {
      writeLine(`[log buffer truncated: ${omittedLines} entries / ${omittedBytes} bytes omitted]\n`);
    }
    for (const line of lines) writeLine(line);
  }

  return Object.freeze({
    write(line) {
      const value = String(line);
      if (!pending) {
        writeLine(value);
        return;
      }
      const bytes = Buffer.byteLength(value, 'utf8');
      if (pending.length >= maxLines || pendingBytes + bytes > maxBytes) {
        droppedLines += 1;
        droppedBytes += bytes;
        return;
      }
      pending.push(value);
      pendingBytes += bytes;
    },
    begin() {
      if (pending) throw new Error('a log buffer is already active');
      pending = [];
      let flushed = false;
      return () => {
        if (flushed) return;
        flushed = true;
        flush();
      };
    },
    flush,
    get buffering() {
      return pending !== null;
    },
  });
}

module.exports = { MAX_BUFFERED_LOG_BYTES, MAX_BUFFERED_LOG_LINES, createBufferedLogSink };
