'use strict';

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { petAssetContentType, resolvePetAssetPath } = require('./pet-assets');

const root = path.join(os.tmpdir(), 'whale-pet-ui');

test('pet protocol resolves same-origin paths under the UI root', () => {
  assert.equal(resolvePetAssetPath(root, 'whalepet://app/pet.html'), path.join(root, 'pet.html'));
  assert.equal(resolvePetAssetPath(root, 'whalepet://app/assets/live2d/c_0120/c_0120.moc3'),
    path.join(root, 'assets', 'live2d', 'c_0120', 'c_0120.moc3'));
  assert.equal(resolvePetAssetPath(root, 'whalepet://app/pet-interactions.mjs'),
    path.join(root, 'pet-interactions.mjs'));
});

test('pet protocol rejects other origins, malformed escapes, and path traversal', () => {
  assert.equal(resolvePetAssetPath(root, 'file:///pet.html'), null);
  assert.equal(resolvePetAssetPath(root, 'whalepet://elsewhere/pet.html'), null);
  assert.equal(resolvePetAssetPath(root, 'whalepet://app/%E0%A4%A'), null);
  assert.equal(resolvePetAssetPath(root, 'whalepet://app/%2e%2e%5c..%5cdesktop%5cmain.js'), null);
  assert.equal(resolvePetAssetPath(root, 'whalepet://app/%2f..%2f..%2fdesktop%2fmain.js'), null);
});

test('pet static resources receive explicit content types', () => {
  assert.equal(petAssetContentType('pet.html'), 'text/html; charset=utf-8');
  assert.equal(petAssetContentType('pet-interactions.mjs'), 'text/javascript; charset=utf-8');
  assert.equal(petAssetContentType('model3.json'), 'application/json; charset=utf-8');
  assert.equal(petAssetContentType('model.moc3'), 'application/octet-stream');
  assert.equal(petAssetContentType('shader.frag'), 'text/plain; charset=utf-8');
});
