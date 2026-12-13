'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { activityExpression, normalizeEmotion, randomExpression } = require('../ui/pet-behavior');

test('pet expression follows activity first and otherwise follows the mood', () => {
  assert.equal(activityExpression('thinking', 'joy'), 'thinking');
  assert.equal(activityExpression('error', 'sad'), 'error');
  assert.equal(activityExpression('idle', 'joy'), 'playful');
  assert.equal(activityExpression('speaking', 'sad'), 'sad');
  assert.equal(activityExpression('speaking', 'calm'), 'speaking');
  assert.equal(activityExpression('idle', 'calm'), 'neutral');
  assert.equal(normalizeEmotion('not-a-mood'), 'neutral');
});

test('face interaction chooses randomly from the full model-backed pool without immediate repeats', () => {
  const pool = ['neutral', 'speaking', 'playful', 'sad'];
  assert.equal(randomExpression(pool, 'speaking', () => 0), 'playful');
  assert.equal(randomExpression(pool, 'speaking', () => 0.99), 'sad');
  assert.equal(randomExpression(['neutral'], null), null);
});

test('pet artwork and menu adapt to narrow or short work areas', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'ui', 'pet.css'), 'utf8');
  assert.match(css, /height:\s*min\(340px,\s*100vh\)/);
  assert.match(css, /\.pet-window\.menu-open\.menu-overlay[^\{]*\{[^}]*width:\s*min\(184px,\s*calc\(100%\s*-\s*14px\)\)/s);
});
