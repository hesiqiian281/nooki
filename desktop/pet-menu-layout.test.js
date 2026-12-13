'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getPetMenuBounds } = require('./pet-menu-layout');

const area = { x: 0, y: 0, width: 1920, height: 1080 };

test('expression menu expands to the free side without moving the pet artwork', () => {
  const nearRight = getPetMenuBounds({ x: 1580, y: 600, width: 320, height: 340 }, area, true);
  assert.equal(nearRight.side, 'left');
  assert.equal(nearRight.bounds.x + nearRight.shift, 1580);
  assert.equal(nearRight.bounds.width, 516);
  assert.equal(nearRight.shift, 196);
  assert.equal(nearRight.menuOverlay, false);

  const nearLeft = getPetMenuBounds({ x: 20, y: 600, width: 320, height: 340 }, area, true);
  assert.equal(nearLeft.side, 'right');
  assert.equal(nearLeft.bounds.x, 20);

  const negativeDisplay = { x: -1920, y: 0, width: 1920, height: 1080 };
  const negativeOrigin = getPetMenuBounds(
    { x: -380, y: 500, width: 320, height: 340 }, negativeDisplay, true,
  );
  assert.equal(negativeOrigin.side, 'left');
  assert.equal(negativeOrigin.bounds.x + negativeOrigin.shift, -380);
  assert.ok(negativeOrigin.bounds.x >= negativeDisplay.x);
  assert.equal(negativeOrigin.menuOverlay, false);
});

test('closing a left-side menu restores the pet window to its original footprint', () => {
  const closed = getPetMenuBounds({ x: 1384, y: 500, width: 516, height: 340 }, area, false, 'left');
  assert.deepEqual(closed, {
    bounds: { x: 1580, y: 500, width: 320, height: 340 }, side: 'left', shift: 0, menuOverlay: false,
  });
});

test('menu layout stays within small work areas and rejects malformed geometry', () => {
  const narrow = getPetMenuBounds(
    { x: 0, y: 0, width: 320, height: 300 },
    { x: 0, y: 0, width: 420, height: 300 },
    true,
  );
  assert.equal(narrow.bounds.width, 420);
  assert.equal(narrow.menuOverlay, true);
  assert.equal(narrow.shift, 100);
  assert.ok(narrow.bounds.x >= 0);
  assert.ok(narrow.bounds.x + narrow.bounds.width <= 420);
  const shortArea = getPetMenuBounds(
    { x: 80, y: 0, width: 320, height: 340 },
    { x: 0, y: 0, width: 800, height: 260 },
    false,
  );
  assert.equal(shortArea.bounds.height, 260);
  assert.equal(shortArea.bounds.y, 0);
  assert.equal(getPetMenuBounds(null, area, true), null);
});
