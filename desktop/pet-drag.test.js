'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPetDragSession, updatePetDragSession } = require('./pet-drag');

const bounds = { x: -300, y: 700, width: 320, height: 340 };
const displays = [
  { x: -1920, y: 0, width: 1920, height: 1080 },
  { x: 0, y: 0, width: 2560, height: 1440 },
];

test('pet drag sessions are fresh per pointer gesture and do not accumulate movement error', () => {
  const first = createPetDragSession(12, { x: 100, y: 200 }, bounds);
  assert.deepEqual(updatePetDragSession(first, 12, { x: 102, y: 202 }, displays), { moved: false, bounds: null });
  assert.deepEqual(updatePetDragSession(first, 12, { x: 120, y: 220 }, displays), {
    moved: true,
    bounds: { x: -280, y: 720, width: 320, height: 340 },
  });

  const second = createPetDragSession(12, { x: 300, y: 400 }, { ...bounds, x: -280, y: 720 });
  assert.deepEqual(updatePetDragSession(second, 12, { x: 320, y: 390 }, displays), {
    moved: true,
    bounds: { x: -260, y: 710, width: 320, height: 340 },
  });
});

test('drag updates reject other renderers and malformed coordinates', () => {
  const session = createPetDragSession(12, { x: 100, y: 100 }, bounds);
  assert.equal(updatePetDragSession(session, 13, { x: 200, y: 200 }, displays), null);
  assert.equal(updatePetDragSession(session, 12, { x: Number.NaN, y: 200 }, displays), null);
  assert.equal(createPetDragSession(0, { x: 0, y: 0 }, bounds), null);
});

test('drag clamps far-off movement so part of the pet remains reachable on a display', () => {
  const session = createPetDragSession(12, { x: 100, y: 100 }, bounds);
  const moved = updatePetDragSession(session, 12, { x: 9000, y: -8000 }, displays);
  assert.equal(moved.moved, true);
  const targetDisplay = displays.find((display) => display.x === 0);
  assert.ok(moved.bounds.x < targetDisplay.x + targetDisplay.width);
  assert.ok(moved.bounds.x + moved.bounds.width > targetDisplay.x);
  assert.ok(moved.bounds.y < targetDisplay.y + targetDisplay.height);
  assert.ok(moved.bounds.y + moved.bounds.height > targetDisplay.y);
  assert.equal(updatePetDragSession(session, 12, { x: 500, y: 500 }, []), null);
});
