'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDesktopToolTargetStore, filterSourcesToDisplay } = require('./desktop-tool-targets');

test('screen assistance sees only windows tagged to the screenshot display', () => {
  const sources = [
    { id: 'window:1:0', name: 'Main monitor app', displayId: 'display-1' },
    { id: 'window:2:0', name: 'Other monitor app', displayId: 'display-2' },
    { id: 'window:3:0', name: 'Unmapped app', displayId: '' },
  ];
  assert.deepEqual(filterSourcesToDisplay(sources, 'display-1'), [sources[0]]);
  assert.deepEqual(filterSourcesToDisplay(sources, 'display-2'), [sources[1]]);
  assert.deepEqual(filterSourcesToDisplay(sources, ''), []);
});

test('target store returns opaque one-use tokens and never exposes window source ids', () => {
  let tokenIndex = 0;
  const store = createDesktopToolTargetStore({
    createToken: () => String(++tokenIndex).padStart(48, '0'),
  });
  const listed = store.issue([
    { id: 'window:123:0', name: 'Notepad', displayId: 'display-2' },
    { id: 'window:456:0', name: 'Browser' },
  ]);
  assert.equal(listed.length, 2);
  assert.equal(listed[0].name, 'Notepad');
  assert.equal(listed[0].display_id, 'display-2');
  assert.equal(JSON.stringify(listed).includes('window:123:0'), false);
  assert.deepEqual(store.consume(listed[0].target_token), {
    id: 'window:123:0', name: 'Notepad', displayId: 'display-2',
  });
  assert.equal(store.consume(listed[0].target_token), null);
});

test('target tokens expire and are invalidated when a fresh window list is issued', () => {
  let time = 10;
  let token = 0;
  const store = createDesktopToolTargetStore({
    createToken: () => String(++token).padStart(48, '0'),
    now: () => time,
    ttlMs: 1000,
  });
  const [expired] = store.issue([{ id: 'window:1:0', name: 'A' }]);
  time += 1001;
  assert.equal(store.consume(expired.target_token), null);
  const [stale] = store.issue([{ id: 'window:2:0', name: 'B' }]);
  store.issue([{ id: 'window:3:0', name: 'C' }]);
  assert.equal(store.consume(stale.target_token), null);
});

test('target store limits results, rejects malformed sources and clears on request', () => {
  let token = 0;
  const store = createDesktopToolTargetStore({
    createToken: () => String(++token).padStart(48, '0'),
  });
  const listed = store.issue([
    null,
    { id: 'window:1:0', name: 'A' },
    ...Array.from({ length: 110 }, (_, index) => ({ id: `window:${index + 2}:0`, name: `W${index}` })),
  ]);
  assert.equal(listed.length, 100);
  store.clear();
  assert.equal(store.consume(listed[0].target_token), null);
});
