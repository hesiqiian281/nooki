'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { shouldFollowChatAppend } = require('../ui/chat-scroll');

test('chat follows new messages only when already at or near the bottom', () => {
  assert.equal(shouldFollowChatAppend({ scrollTop: 900, clientHeight: 500, scrollHeight: 1400 }), true);
  assert.equal(shouldFollowChatAppend({ scrollTop: 850, clientHeight: 500, scrollHeight: 1400 }), true);
  assert.equal(shouldFollowChatAppend({ scrollTop: 600, clientHeight: 500, scrollHeight: 1400 }), false);
});
test('viewport grid cannot grow with persona sidebar at reduced logical height', () => {
  const fs = require('node:fs'), path = require('node:path');
  const css = fs.readFileSync(path.join(__dirname, '../ui/layout-fixes.css'), 'utf8');
  assert.match(css, /\.shell\s*\{[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.sidebar\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto/);
  assert.match(css, /\.sidebar\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0/);
  const chat = fs.readFileSync(path.join(__dirname, '../ui/chat.css'), 'utf8');
  assert.match(chat, /\.chat-relationship-body\s*\{[^}]*max-height:\s*min\(112px,14vh\)[^}]*overflow:\s*auto/);
  // Actual geometry at 100/125% is checked by persona-b7-smoke.cjs, not this
  // source-level guard alone.
});

test('R5 reduced-height and narrow viewports keep the input area usable (static layout contract)', () => {
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '../ui/app.css'), 'utf8');
  // Reduced logical height must shrink the fixed-height chrome so the input area stays usable.
  assert.match(css, /@media\s*\(max-height:\s*700px\)/);
  assert.match(css, /@media\s*\(max-width:\s*1050px\)/);
  // The shell is viewport-height based and inner regions scroll, so input is never pushed off-screen.
  assert.match(css, /height:\s*100vh/);
  assert.match(css, /overflow-y:\s*auto/);
});
