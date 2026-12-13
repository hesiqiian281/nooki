'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { PORT: dailyPort } = require('./daily-preview');
const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
function directives() {
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  return new Map(policy.split(';').filter(part => part.trim()).map(part => {
    const [name, ...values] = part.trim().split(/\s+/); return [name, values];
  }));
}
test('console frame and image policy supports the exact ordinary and daily loopback ports', () => {
  const policy = directives(), origins = ['http://127.0.0.1:18181', `http://127.0.0.1:${dailyPort}`];
  assert.deepEqual(policy.get('frame-src'), origins);
  for (const origin of origins) assert(policy.get('img-src').includes(origin));
});
test('daily console fix does not introduce wildcards, remote frames, inline scripts or direct renderer API access', () => {
  const policy = directives();
  for (const values of policy.values()) assert(!values.some(value => value.includes('*') || value === "'unsafe-inline'" || value === "'unsafe-eval'"));
  assert.deepEqual(policy.get('script-src'), ["'self'"]);
  assert.deepEqual(policy.get('connect-src'), ["'self'"]);
  assert.deepEqual(policy.get('object-src'), ["'none'"]);
  assert.deepEqual(policy.get('base-uri'), ["'none'"]);
  assert.deepEqual(policy.get('form-action'), ["'self'"]);
});
