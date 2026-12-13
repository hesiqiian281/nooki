'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { exact, integer, ID, CODES, CONTRACT_CODES } = require('./local-task-agent-policy.contract');
const VERSION = 'local-agent-audit-v1';
const EVENTS = new Set(['parent_bound', 'model_reserved', 'tool_reserved', 'host_terminal', 'projection_ready',
  'withheld', 'transport_settled', 'cleanup_terminal']);
const MAX_EVENTS = 24, MAX_LINE = 2048, CAPACITY = MAX_EVENTS * MAX_LINE;
const fields = ['parentId', 'requestId', 'code', 'localSteps', 'modelReservations', 'atMs'];
const fail = () => new Error('audit_failed');
function encode(event, raw, seq) {
  if (!EVENTS.has(event) || !exact(raw, fields) || typeof raw.parentId !== 'string' || typeof raw.requestId !== 'string'
      || !ID.test(raw.parentId) || !ID.test(raw.requestId)
      || !CODES.includes(raw.code) || !integer(raw.localSteps, 1) || !integer(raw.modelReservations, 2)
      || !Number.isSafeInteger(raw.atMs) || raw.atMs < 1) throw fail();
  return { auditVersion: VERSION, seq, event, ...raw };
}
const initial = () => ({ seq: 0, parent: null, steps: 0, models: 0, tool: null,
  terminal: false, completed: false, projected: false, withheld: false, finished: false, requests: new Map() });
function transition(previous, row) {
  const s = { ...previous, requests: new Map(previous.requests) };
  if (s.finished || row.seq !== s.seq + 1 || row.localSteps < s.steps || row.modelReservations < s.models) throw fail();
  if (!s.seq) {
    if (row.event !== 'parent_bound' || row.localSteps || row.modelReservations || row.code !== 'reserved'
        || row.requestId !== row.parentId) throw fail();
    s.parent = row.parentId;
  } else {
    if (row.parentId !== s.parent || row.event === 'parent_bound') throw fail();
    const same = row.localSteps === s.steps && row.modelReservations === s.models;
    if (row.event === 'tool_reserved') {
      if (s.tool || s.withheld || s.steps || row.localSteps !== 1 || row.modelReservations !== s.models
          || row.requestId === s.parent || s.requests.has(row.requestId) || row.code !== 'reserved') throw fail();
      s.tool = row.requestId;
    } else if (row.event === 'host_terminal') {
      if (!same || !s.tool || row.requestId !== s.tool || s.terminal
          || ![...CONTRACT_CODES, 'result_invalid'].includes(row.code)) throw fail();
      s.terminal = true; s.completed = row.code === 'completed';
    } else if (row.event === 'projection_ready') {
      if (!same || !s.terminal || !s.completed || s.projected || s.withheld || row.requestId !== s.tool || row.code !== 'completed') throw fail();
      s.projected = true;
    } else if (row.event === 'model_reserved') {
      if (s.withheld || s.requests.size >= 2 || row.localSteps !== s.steps || row.modelReservations !== s.models + 1
          || s.requests.has(row.requestId) || row.requestId === s.parent || row.requestId === s.tool || row.code !== 'reserved') throw fail();
      s.requests.set(row.requestId, false);
    } else if (row.event === 'transport_settled') {
      if (!same || !s.requests.has(row.requestId) || s.requests.get(row.requestId)
          || !['completed', 'model_failed', 'cancelled'].includes(row.code)) throw fail();
      s.requests.set(row.requestId, true);
    } else if (row.event === 'withheld') {
      if (s.withheld || row.requestId !== s.parent || row.localSteps > s.steps + 1 || row.modelReservations > s.models + 1
          || ['none', 'reserved', 'completed', 'closed'].includes(row.code)) throw fail();
      s.withheld = true;
    } else if (row.event === 'cleanup_terminal') {
      if (!same || row.requestId !== s.parent || [...s.requests.values()].some(value => !value)
          || !['closed', 'cleanup_failed'].includes(row.code)) throw fail();
      s.finished = true;
    } else throw fail();
  }
  s.seq = row.seq; s.steps = row.localSteps; s.models = row.modelReservations; return s;
}
function open(io) {
  let directory, fd;
  try {
    const parent = io.realpathSync(os.tmpdir());
    directory = io.mkdtempSync(path.join(parent, 'whale-local-agent-audit-'));
    const stat = io.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || io.realpathSync(directory) !== directory
        || path.dirname(directory) !== parent) throw fail();
    fd = io.openSync(path.join(directory, 'audit.jsonl'), 'wx', 0o600);
  } catch { if (fd !== undefined) { try { io.closeSync(fd); } catch { /* evidence retained */ } } throw fail(); }
  let closed = false, failed = false, seq = 0, bytes = 0, history = initial();
  function append(event, raw) {
    if (closed || failed || history.finished || seq >= MAX_EVENTS) throw fail();
    const row = encode(event, raw, seq + 1);
    const next = transition(history, row);
    const buffer = Buffer.from(JSON.stringify(row) + '\n', 'utf8');
    if (buffer.length > MAX_LINE || bytes + buffer.length > CAPACITY) throw fail();
    try {
      let offset = 0;
      while (offset < buffer.length) {
        const count = io.writeSync(fd, buffer, offset, buffer.length - offset, null);
        if (!Number.isSafeInteger(count) || count < 1 || count > buffer.length - offset) throw fail();
        offset += count;
      }
      io.fsyncSync(fd);
    } catch { failed = true; throw fail(); }
    history = next; seq++; bytes += buffer.length;
  }
  function close() {
    if (closed) return;
    closed = true;
    try { io.closeSync(fd); } catch { failed = true; throw fail(); }
  }
  return Object.freeze({ append, close, location: () => directory,
    status: () => Object.freeze({ closed, failed, entries: seq, bytes, finished: history.finished }) });
}
function createAgentAudit() { if (arguments.length) throw fail(); return open(fs); }
function createAgentAuditForTest(io) { return open({ ...fs, ...io }); }
function inspectAgentAudit(text) {
  const uncertain = Object.freeze({ state: 'uncertain', resumable: false });
  if (typeof text !== 'string' || !text.endsWith('\n') || Buffer.byteLength(text) > CAPACITY) return uncertain;
  let history = initial();
  const lines = text.slice(0, -1).split('\n');
  if (lines.length > MAX_EVENTS) return uncertain;
  try {
    for (let i = 0; i < lines.length; i++) {
      const row = JSON.parse(lines[i]);
      if (!exact(row, ['auditVersion', 'seq', 'event', ...fields]) || row.auditVersion !== VERSION || row.seq !== i + 1
          || Buffer.byteLength(lines[i] + '\n') > MAX_LINE) return uncertain;
      const raw = Object.fromEntries(fields.map(key => [key, row[key]])); encode(row.event, raw, row.seq);
      history = transition(history, row);
    }
  } catch { return uncertain; }
  return Object.freeze({ state: history.finished ? 'closed' : 'uncertain', resumable: false, entries: lines.length,
    localSteps: history.steps, modelReservations: history.models });
}
module.exports = { createAgentAudit, createAgentAuditForTest, inspectAgentAudit };
