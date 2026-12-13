'use strict';

// One line per local-task request, so a stuck run can be reconstructed from the
// desktop log alone. Same shape as desktop/computer-audit.js: a pure formatter,
// no dependencies, no production caller.
//
// Privacy: exactly five names are read. The request body (`arguments`), and any
// payload/output/result a future caller bolts on, is never touched, so a typed
// secret cannot reach the log even when the entry object carries one.
//
// Whitelist: contractVersion / capability / requestId / code / atMs, in that
// fixed order. Everything else is dropped.

// requestId is capped at 80 by desktop/local-task-scope.contract.js:82, and every
// real contractVersion fits the same shape ("local-task-v0",
// engine/core/local_task_contract.json:2, and a future "local-task-v0.1").
// Narrowing both to one charset is what keeps a Windows path or a sentence out of
// the log: anything else becomes "invalid". A dot is allowed for version strings;
// path separators, colons and whitespace are not.
const SAFE_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
// A capability name or a status code is a lower-case token, never free text.
// The underscore is part of the vocabulary, not an accident: every code on both
// sides (desktop/local-task-scope.contract.js:78-108 and
// engine/core/local_task_protocol.py:178-227) is snake_case, e.g. scope_cancelled,
// host_result_invalid, synthetic_completed. Without "_" every real code would be
// flattened to "other" and the line would stop saying what happened.
const NAME_RE = /^[a-z][a-z0-9_-]{0,40}$/;

function safeId(value) {
  return typeof value === 'string' && SAFE_ID_RE.test(value) ? value : 'invalid';
}

function safeName(value) {
  return typeof value === 'string' && NAME_RE.test(value) ? value : 'other';
}

function formatLocalTaskAudit(entry) {
  const source = entry && typeof entry === 'object' ? entry : {};
  const parts = [
    'contractVersion=' + safeId(source.contractVersion),
    'capability=' + safeName(source.capability),
    'requestId=' + safeId(source.requestId),
    'code=' + safeName(source.code),
  ];
  // A zero, fractional or non-numeric timestamp is garbled, not epoch zero: drop it
  // rather than print a lie.
  if (Number.isInteger(source.atMs) && source.atMs > 0) parts.push('atMs=' + source.atMs);
  return parts.join(' ');
}

module.exports = { formatLocalTaskAudit };
