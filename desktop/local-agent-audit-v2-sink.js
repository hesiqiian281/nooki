'use strict';

// Handles only a trusted already-opened file. Root/path identity and opening
// are separate host responsibilities; this module does not accept paths.
function createLocalAgentAuditSink(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  const { runId, handle, maxBytes = 8192 } = options;
  if (typeof runId !== 'string' || !/^[a-f0-9]{48}$/.test(runId) || !handle
      || !['write', 'sync', 'close'].every(name => typeof handle[name] === 'function')
      || !Number.isSafeInteger(maxBytes) || maxBytes < 6144 || maxBytes > 1048576) throw Error('audit_sink_invalid');
  const { localAgentAuditRowIssuer } = require('./local-agent-audit-v2.contract');
  let closed = false, closeStarted = false, failed = false, bytes = 0, seq = 0, issuer = null;
  const pending = new Set();
  function observeUnexpectedPromise(value, onSettled) {
    if (!value || !['object', 'function'].includes(typeof value)) return false;
    // Promise.resolve also observes foreign-realm promises and thenables. Even
    // malformed object results hold ownership until their observation settles.
    const actual = Promise.resolve(value);
    pending.add(actual);
    actual.then(result => { pending.delete(actual); onSettled?.(result); }, () => { pending.delete(actual); });
    return true;
  }
  function commit(row) {
    if (closed || failed) throw Error('audit_unavailable');
    try {
      const rowIssuer = localAgentAuditRowIssuer(row);
      if (!rowIssuer || (issuer && issuer !== rowIssuer) || row.runId !== runId || row.seq !== seq + 1 || seq >= 12) throw Error('row_invalid');
      const buffer = Buffer.from(JSON.stringify(row) + '\n', 'utf8');
      if (buffer.length > 512 || bytes + buffer.length > maxBytes) throw Error('capacity');
      let offset = 0;
      while (offset < buffer.length) {
        const written = handle.write(buffer, offset, buffer.length - offset);
        if (observeUnexpectedPromise(written)) throw Error('async_write');
        if (!Number.isSafeInteger(written) || written < 1 || written > buffer.length - offset) throw Error('write_failed');
        offset += written;
      }
      const synced = handle.sync();
      if (observeUnexpectedPromise(synced)) throw Error('async_sync');
      if (synced !== undefined && synced !== true) throw Error('sync_failed');
      issuer = rowIssuer; seq++; bytes += buffer.length; return true;
    } catch { failed = true; throw Error('audit_unavailable'); }
  }
  function close() {
    if (closed) return !failed;
    if (pending.size || closeStarted) return false;
    closeStarted = true;
    try {
      const result = handle.close();
      if (observeUnexpectedPromise(result, value => { if (value === undefined || value === true) closed = true; })) {
        failed = true; return false;
      }
      if (result !== undefined && result !== true) throw Error('close_failed');
      closed = true;
    } catch { failed = true; }
    return closed && !failed;
  }
  return Object.freeze({ enabled: true, commit, close,
    status: () => Object.freeze({ closed, closeStarted, failed, committedBytes: bytes, seq, pending: pending.size }) });
}
module.exports = { createLocalAgentAuditSink };
