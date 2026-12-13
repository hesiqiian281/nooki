'use strict';

// C1 only: owned temporary evidence, never the application log or a user-selected root.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { formatLocalTaskAudit } = require('../../desktop/local-task-audit');

const VERSION = 'local-task-audit-v1';
const CONTRACT = 'local-task-v0';
const MAX_LINE = 2048;
const MAX_SEGMENT = 1024 * 1024;
const MAX_TOTAL = 4 * MAX_SEGMENT;
const RESERVATION = 5 * MAX_LINE;
const ID = /^[a-f0-9]{32}$/;
const CODES = new Set(['completed', 'scope_cancelled', 'scope_closed', 'scope_expired', 'scope_invalid',
  'request_invalid', 'scope_mismatch', 'request_replayed', 'capability_unavailable', 'arguments_invalid',
  'budget_exhausted', 'host_result_invalid', 'host_failed']);
const REJECTIONS = new Set(['policy_denied', 'audit_unavailable', 'caller_cancelled', 'caller_expired',
  'caller_config_changed', 'caller_result_invalid', 'caller_cleanup_failed']);
const WITHHELD = new Set(['cancelled', 'expired', 'config_changed', 'owner_gone', 'publish_failed']);
const error = () => new Error('audit_unavailable');

function plainFields(value, keys) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).length === keys.length && keys.every(key =>
    Object.hasOwn(descriptors, key) && descriptors[key].enumerable && Object.hasOwn(descriptors[key], 'value'));
}

function encodeEvent(event, fields, seq) {
  const head = { auditVersion: VERSION, seq, event };
  if (!Number.isSafeInteger(seq) || seq < 1) throw error();
  if (event === 'terminal') {
    if (!plainFields(fields, ['requestId', 'code', 'delivery', 'atMs']) || typeof fields.requestId !== 'string' || !ID.test(fields.requestId)
        || !CODES.has(fields.code) || !['local_ready', 'withheld', 'failed'].includes(fields.delivery)
        || (fields.delivery === 'local_ready' && fields.code !== 'completed')
        || !Number.isSafeInteger(fields.atMs) || fields.atMs <= 0) throw error();
    return { ...head, summary: formatLocalTaskAudit({ contractVersion: CONTRACT, capability: 'local_read',
      requestId: fields.requestId, code: fields.code, atMs: fields.atMs }), delivery: fields.delivery };
  }
  const keys = event === 'accepted' ? ['requestId', 'atMs'] : ['requestId', 'reason', 'atMs'];
  if (!plainFields(fields, keys) || typeof fields.requestId !== 'string' || !ID.test(fields.requestId)
      || !Number.isSafeInteger(fields.atMs) || fields.atMs <= 0) throw error();
  if (event === 'accepted') return { ...head, contractVersion: CONTRACT, capability: 'local_read',
    requestId: fields.requestId, atMs: fields.atMs };
  const allowed = event === 'withheld' ? WITHHELD : ['caller_rejected', 'caller_stopped'].includes(event) ? REJECTIONS : null;
  if (!allowed?.has(fields.reason)) throw error();
  return { ...head, requestId: fields.requestId, reason: fields.reason, atMs: fields.atMs };
}

function openJournal(io, { maxBytes = MAX_SEGMENT } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < RESERVATION || maxBytes > MAX_SEGMENT) throw error();
  let directory, fd;
  try {
    const parent = io.realpathSync(os.tmpdir());
    directory = io.mkdtempSync(path.join(parent, 'whale-l0-c1-'));
    const stat = io.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || io.realpathSync(directory) !== directory
        || path.dirname(directory) !== parent) throw error();
    fd = io.openSync(path.join(directory, 'audit.jsonl'), 'wx', 0o600);
  } catch {
    // Keep any owned evidence; never delete an unknown or pre-existing directory.
    if (fd !== undefined) { try { io.closeSync(fd); } catch { /* initialization already failed */ } }
    throw error();
  }
  let closed = false, failed = false, seq = 0, written = 0, reserved = false;
  let requestId = null, accepted = false, terminal = false, terminalCode = null, withheld = false;

  function reserve() {
    if (closed || failed || reserved || written + RESERVATION > maxBytes) throw error();
    reserved = true;
  }

  function append(event, fields) {
    if (closed || failed || !reserved || seq >= 5) throw error();
    const record = encodeEvent(event, fields, seq + 1);
    const id = fields.requestId;
    // One request per journal: strict order prevents a forged/orphan completion on readback.
    if ((requestId && requestId !== id) || (event === 'accepted' && (accepted || seq))
        || (event === 'terminal' && (!accepted || terminal || withheld))
        || (event === 'withheld' && (!terminal || withheld))
        || (event === 'caller_stopped' && (!accepted || terminal || withheld))
        || (event === 'caller_rejected' && fields.reason !== 'caller_cleanup_failed' && seq)) throw error();
    const buffer = Buffer.from(JSON.stringify(record) + '\n', 'utf8');
    if (buffer.length > MAX_LINE || written + buffer.length > maxBytes) throw error();
    try {
      let offset = 0;
      while (offset < buffer.length) {
        const size = io.writeSync(fd, buffer, offset, buffer.length - offset, null);
        if (!Number.isInteger(size) || size < 1 || size > buffer.length - offset) throw error();
        offset += size;
      }
      io.fsyncSync(fd);
    } catch { failed = true; throw error(); }
    seq++;
    written += buffer.length;
    requestId = id;
    if (event === 'accepted') accepted = true;
    if (event === 'terminal') { terminal = true; terminalCode = fields.code; }
    if (event === 'withheld' || event === 'caller_stopped') withheld = true;
  }

  function close() {
    if (closed) return;
    closed = true;
    try { io.closeSync(fd); } catch { failed = true; throw error(); }
  }

  return Object.freeze({ reserve, append, close,
    location: () => directory,
    status: () => Object.freeze({ closed, failed, entries: seq, bytes: written, accepted, terminal, terminalCode, withheld }) });
}

function createAuditJournal() {
  if (arguments.length) throw error();
  return openJournal(fs);
}
// Trusted in-process test assembly only; no CLI/IPC/JSON route to this port.
function createAuditJournalForTest(io, options) { return openJournal({ ...fs, ...io }, options); }

// Pure metadata inspection: no file opens, no result bodies, no permission restoration.
function inspectAuditText(text) {
  const uncertain = Object.freeze({ state: 'uncertain', resumable: false });
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_TOTAL
      || !text.endsWith('\n') || !text.length) return uncertain;
  const lines = text.slice(0, -1).split('\n');
  if (lines.length > 5) return uncertain;
  let id = null, accepted = false, terminal = false, code = null, delivery = null, blocked = false;
  try {
    for (let i = 0; i < lines.length; i++) {
      if (Buffer.byteLength(lines[i] + '\n', 'utf8') > MAX_LINE) return uncertain;
      const row = JSON.parse(lines[i]);
      let fields;
      if (row.event === 'terminal') {
        if (typeof row.summary !== 'string') return uncertain;
        const match = /^contractVersion=local-task-v0 capability=local_read requestId=([a-f0-9]{32}) code=([a-z_]+) atMs=([0-9]+)$/.exec(row.summary);
        if (!match) return uncertain;
        fields = { requestId: match[1], code: match[2], delivery: row.delivery, atMs: Number(match[3]) };
      } else {
        fields = row.event === 'accepted' ? { requestId: row.requestId, atMs: row.atMs }
          : { requestId: row.requestId, reason: row.reason, atMs: row.atMs };
      }
      const canonical = encodeEvent(row.event, fields, i + 1);
      if (!plainFields(row, Object.keys(canonical)) || Object.keys(canonical).some(key => row[key] !== canonical[key])
          || (id && fields.requestId !== id)) return uncertain;
      id = fields.requestId;
      if (row.event === 'accepted') {
        if (i !== 0 || accepted) return uncertain;
        accepted = true;
      } else if (row.event === 'terminal') {
        if (!accepted || terminal || blocked) return uncertain;
        terminal = true; code = fields.code; delivery = fields.delivery;
      } else if (row.event === 'withheld') {
        if (!terminal || blocked) return uncertain;
        blocked = true;
      } else if (row.event === 'caller_stopped') {
        if (!accepted || terminal || blocked) return uncertain;
        blocked = true;
      } else {
        if (fields.reason !== 'caller_cleanup_failed' && i !== 0) return uncertain;
        blocked = true;
      }
    }
  } catch { return uncertain; }
  // local_ready is eligibility, NOT delivery or overall business success.
  return Object.freeze({ state: accepted && !terminal ? 'uncertain' : blocked ? 'withheld' : terminal ? 'terminal_recorded' : 'uncertain',
    resumable: false, contractCode: code, localReadyRecorded: delivery === 'local_ready' && !blocked });
}

module.exports = { createAuditJournal, createAuditJournalForTest, inspectAuditText };
