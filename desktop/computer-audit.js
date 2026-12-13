'use strict';

// One line per incoming computer tool request, so a stuck run can be
// reconstructed from the desktop log alone. The model's step arguments are the
// only evidence that says *why* it wandered, and nothing recorded them before.
//
// Privacy: free text never reaches the log. Every string argument is replaced by
// its length, and only two closed sets (hotkey combo, field purpose) are copied
// verbatim because they cannot carry user content.

const NUMERIC_KEYS = ['x', 'y', 'w', 'h', 'start_x', 'start_y', 'end_x', 'end_y', 'duration_ms', 'notches', 'ref'];
const LENGTH_KEYS = {
  text: 'textLen',
  target_text: 'targetTextLen',
  app_ref: 'appRefLen',
  snapshot_token: 'snapshotTokenLen',
  target_token: 'targetTokenLen',
};
const DIRECTIONS = new Set(['up', 'down']);
const PURPOSES = new Set(['any', 'search', 'draft']);
// A combo is copied verbatim only when it is shaped like one: optional modifiers plus one key
// from the closed keyboard set. Anything else (a phone number, a sentence) is reduced to a length.
const KEY = /^(?:[A-Z]|[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|ENTER|TAB|ESC|SPACE|BACKSPACE|DELETE|INSERT|HOME|END|PAGEUP|PAGEDOWN|UP|DOWN|LEFT|RIGHT|PRINTSCREEN|MENU|PAUSE)$/;
const MODIFIERS = new Set(['CTRL', 'ALT', 'SHIFT', 'WIN']);

function text(value) {
  return typeof value === 'string' ? value : '';
}

function safeCombo(value) {
  const raw = text(value).trim().toUpperCase();
  if (!raw || raw.length > 32) return '';
  const parts = raw.split('+');
  const key = parts.pop();
  if (!KEY.test(key)) return '';
  if (parts.some(part => !MODIFIERS.has(part)) || new Set(parts).size !== parts.length) return '';
  return parts.concat(key).join('+');
}

function safeId(value) {
  const raw = text(value);
  return /^[A-Za-z0-9_-]{1,40}$/.test(raw) ? raw : '';
}

function formatComputerStepAudit(request) {
  const tool = safeId(request && request.toolName);
  const parts = ['tool=' + (tool || 'unknown')];
  const id = safeId(request && request.requestId);
  if (id) parts.push('request=' + id);
  const args = request && request.args && typeof request.args === 'object' ? request.args : null;
  if (!args) {
    parts.push('args=none');
    return parts.join(' ');
  }
  for (const key of NUMERIC_KEYS) {
    if (!Object.hasOwn(args, key)) continue;
    const value = args[key];
    if (!Number.isFinite(value)) continue;
    parts.push(key + '=' + Math.trunc(value));
  }
  if (DIRECTIONS.has(args.direction)) parts.push('direction=' + args.direction);
  if (Object.hasOwn(args, 'target_role')) {
    parts.push('targetRole=' + (PURPOSES.has(args.target_role) ? args.target_role : 'other'));
  }
  if (Object.hasOwn(args, 'combo')) {
    const combo = safeCombo(args.combo);
    parts.push(combo ? 'combo=' + combo : 'comboLen=' + text(args.combo).length);
  }
  for (const key of Object.keys(LENGTH_KEYS)) {
    if (!Object.hasOwn(args, key)) continue;
    // A non-string where a string belongs is a malformed call, not a zero-length one.
    const value = args[key];
    parts.push(LENGTH_KEYS[key] + '=' + (typeof value === 'string' ? value.length : 'invalid'));
  }
  return parts.join(' ');
}

module.exports = { formatComputerStepAudit };
