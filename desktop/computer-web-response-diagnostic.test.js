'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { tagResponseFailure, readResponseFailure, carryResponseFailure, responseFailureText } = require('./computer-web-response-diagnostic');
test('R3t response diagnostic only carries finite private metadata, not IPC labels', () => {
  const source = tagResponseFailure(Object.freeze({}), 'encoding_gzip', 200), target = Object.freeze({});
  assert.deepEqual(readResponseFailure(carryResponseFailure(target, source)), { responseReason: 'encoding_gzip', httpStatus: 200 });
  assert.match(responseFailureText(target), /gzip.*HTTP 200/);
  assert.equal(readResponseFailure({ responseReason: 'encoding_gzip', httpStatus: 200 }), null);
  assert.equal(readResponseFailure({ ...source }), null);
  assert.equal(readResponseFailure(JSON.parse(JSON.stringify(source))), null);
  assert.equal(responseFailureText(carryResponseFailure({}, { responseReason: 'encoding_gzip' })), null);
  assert.equal(Object.isFrozen(readResponseFailure(target)), true);
  assert.deepEqual(JSON.parse(JSON.stringify(target)), {});
});
test('R3t response labels reject arbitrary text and unsafe status metadata', () => {
  for (const reason of ['SECRET cookie', '__proto__', 'constructor', '', null])
    assert.equal(readResponseFailure(tagResponseFailure({}, reason, 200)), null);
  for (const status of ['200', 200.5, 99, 600, NaN, Infinity, { secret: 'cookie' }])
    assert.deepEqual(readResponseFailure(tagResponseFailure({}, 'http_status', status)), { responseReason: 'http_status' });
});

test('R3v only finite redirect host labels survive private cross-layer diagnostics', () => {
  const original = tagResponseFailure({}, 'redirect_cross_origin', 302, 'cn.bing.com');
  const copied = carryResponseFailure({}, original);
  assert.deepEqual(readResponseFailure(copied), { responseReason: 'redirect_cross_origin', httpStatus: 302, redirectHost: 'cn.bing.com' });
  assert.match(responseFailureText(copied), /目标域名：cn\.bing\.com（未批准访问）/);
  assert.equal(readResponseFailure({ ...original }), null);
  for (const host of ['secret.evil.test', 'https://cn.bing.com/?q=SECRET', 'cn.bing.com\nSECRET', 'constructor', { host: 'cn.bing.com' }])
    assert.deepEqual(readResponseFailure(tagResponseFailure({}, 'redirect_cross_origin', 302, host)), { responseReason: 'redirect_cross_origin', httpStatus: 302 });
  assert.doesNotMatch(responseFailureText(tagResponseFailure({}, 'redirect_cross_origin', 302, 'other')), /secret|evil|https/i);
  assert.deepEqual(readResponseFailure(tagResponseFailure({}, 'encoding_gzip', 200, 'cn.bing.com')), { responseReason: 'encoding_gzip', httpStatus: 200 });
});
