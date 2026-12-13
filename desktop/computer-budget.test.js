'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs');
const budget = require('../ui/computer-budget');
test('computer budget persists, restores and migrates the existing storage key without touching active tasks', () => {
  const values = new Map(), storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  assert.deepEqual(budget.read(storage), { steps: 10, seconds: 120 });
  assert.equal(budget.save(storage, { steps: 40, seconds: 600 }).ok, true);
  assert.deepEqual(budget.read(storage), { steps: 40, seconds: 600 });
  const activeRequest = { ...budget.read(storage) };
  budget.save(storage, { steps: 20, seconds: 300 });
  assert.deepEqual(activeRequest, { steps: 40, seconds: 600 });
  assert.equal(values.has('whale.computerBudget'), true);
});
test('invalid edits never overwrite the last valid computer budget, unavailable storage is reported', () => {
  let saved = JSON.stringify({ steps: 12, seconds: 200 });
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  for (const value of [{ steps: 0, seconds: 200 }, { steps: 1.5, seconds: 200 }, { steps: 12, seconds: 601 }]) {
    assert.equal(budget.save(storage, value).ok, false);
    assert.deepEqual(budget.read(storage), { steps: 12, seconds: 200 });
  }
  assert.equal(budget.save({ setItem() { throw Error('blocked'); } }, { steps: 1, seconds: 1 }).ok, false);
  assert.deepEqual(budget.read({ getItem() { throw Error('blocked'); } }), { steps: 10, seconds: 120 });
});
test('computer budget has one owner in the settings dialog, preserving save button and live status', () => {
  const html = fs.readFileSync('ui/index.html', 'utf8');
  for (const id of ['computer-max-steps', 'computer-max-seconds', 'computer-budget-save', 'computer-budget-status']) {
    assert.equal(html.match(new RegExp(`id="${id}"`, 'g')).length, 1);
    assert.ok(html.indexOf(`id="${id}"`) > html.indexOf('id="computer-work-settings"'));
    assert.ok(html.indexOf(`id="${id}"`) < html.indexOf('id="computer-work-setup"'));
  }
  assert.ok(!html.includes('默认10步/120秒'));
});
