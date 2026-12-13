'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getPetActivity, normalizePetActivity, normalizePetEmotion, PET_ACTIVITIES } = require('./pet-state');

test('pet activity only accepts known renderer-independent states', () => {
  for (const activity of Object.keys(PET_ACTIVITIES)) {
    assert.equal(normalizePetActivity(activity), activity);
  }
  assert.equal(normalizePetActivity('run-shell'), 'idle');
  assert.equal(normalizePetActivity(null), 'idle');
  assert.equal(normalizePetActivity({ activity: 'speaking' }), 'idle');
});

test('pet activity payloads have fixed safe copy for each state', () => {
  assert.deepEqual(getPetActivity('thinking'), {
    activity: 'thinking', emotion: 'neutral', label: '想一想', bubble: '让我理一下，马上回你。',
  });
  assert.equal(getPetActivity('unknown').activity, 'idle');
  assert.equal(getPetActivity('speaking', 'joy').emotion, 'joy');
  assert.equal(normalizePetEmotion('run-shell'), 'neutral');
});
