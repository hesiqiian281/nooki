'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  COMPUTER_TOOL_MAX_WAIT_MS,
  LEGACY_TOOL_MAX_WAIT_MS,
  resolveDesktopToolDeadline,
} = require('./tool-request-deadline');

test('computer requests allow a local confirmation window without extending the backend expiry', () => {
  const now = 10_000;
  assert.equal(resolveDesktopToolDeadline('computer_click', now + 90_000, now), now + 90_000);
  assert.equal(resolveDesktopToolDeadline('computer_click', now + 600_000, now), now + COMPUTER_TOOL_MAX_WAIT_MS);
  assert.equal(resolveDesktopToolDeadline('computer_click', now + 12_000, now), now + 12_000);
  assert.equal(resolveDesktopToolDeadline('computer_hotkey', null, now), now + COMPUTER_TOOL_MAX_WAIT_MS);
});

test('legacy UIA requests keep their existing shorter deadline', () => {
  const now = 50_000;
  assert.equal(resolveDesktopToolDeadline('invoke_element', now + 90_000, now), now + LEGACY_TOOL_MAX_WAIT_MS);
  assert.equal(resolveDesktopToolDeadline('list_windows', null, now), now + 20_000);
  assert.equal(resolveDesktopToolDeadline('', now + 5000, now), now + 5000);
  assert.equal(resolveDesktopToolDeadline(null, null, now), null);
});

test('user question ceiling matches broker while the server and original task can still end it sooner', () => {
  const now = 10000;
  for (const duration of [4000, 65000, 90000, 110000, 120000, 180000]) {
    assert.equal(resolveDesktopToolDeadline('computer_ask_user', now + duration, now), now + Math.min(duration, 120000));
  }
  assert.equal(resolveDesktopToolDeadline('computer_ask_user', null, now), now + 120000);
  assert.equal(resolveDesktopToolDeadline('computer_type_text', now + 120000, now), now + 120000);
  assert.equal(resolveDesktopToolDeadline('computer_type_text', now + 600000, now), now + COMPUTER_TOOL_MAX_WAIT_MS);
});
