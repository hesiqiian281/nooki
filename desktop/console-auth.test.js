'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { addDesktopConsoleAuthHeader } = require('./console-auth');

const baseUrl = 'http://127.0.0.1:18181';
const request = (url, webContentsId = 42) => ({ url, webContentsId });

test('adds the short-lived app token only to console API calls in the trusted app window', () => {
  const headers = addDesktopConsoleAuthHeader(
    request(`${baseUrl}/console/api/admin/status`),
    { Accept: 'application/json' }, 'one-run-secret', baseUrl, 42,
  );
  assert.equal(headers.Accept, 'application/json');
  assert.equal(headers.Authorization, 'Bearer one-run-secret');
});

test('does not leak the token to other web contents, origins, or non-console routes', () => {
  const original = { Accept: 'application/json' };
  for (const details of [
    request(`${baseUrl}/console/api/state`, 7),
    request('https://example.com/console/api/state'),
    request(`${baseUrl}/app/api/state`),
    request(`${baseUrl}/console`),
  ]) {
    assert.equal(
      addDesktopConsoleAuthHeader(details, original, 'one-run-secret', baseUrl, 42),
      original,
    );
  }
});

test('leaves requests unchanged until the backend has issued an app token', () => {
  const headers = { Accept: 'application/json' };
  assert.equal(
    addDesktopConsoleAuthHeader(
      request(`${baseUrl}/console/api/state`), headers, '', baseUrl, 42,
    ),
    headers,
  );
});
