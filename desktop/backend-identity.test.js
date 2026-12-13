'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { probeBackendStatus } = require('./backend-identity');

function fakeHttp(handler) {
  const calls = [];
  const httpGet = (options, onResponse) => {
    calls.push(options);
    const listeners = {};
    const req = {
      on(event, cb) { listeners[event] = cb; return req; },
      destroy() { req.destroyed = true; },
      destroyed: false,
    };
    setImmediate(() => handler({ options, onResponse, listeners, req }));
    return req;
  };
  return { calls, httpGet };
}

function respond(statusCode) {
  return ({ onResponse }) => onResponse({ statusCode, resume() {} });
}

test('a 200 from the authenticated status route means our engine is listening', async () => {
  const { calls, httpGet } = fakeHttp(respond(200));
  assert.equal(await probeBackendStatus({ port: 18181, token: 'run-token', httpGet }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/app/api/status');
  assert.equal(calls[0].port, 18181);
  assert.deepEqual(calls[0].headers, { authorization: 'Bearer run-token' });
});

test('a listener that answers without our token is not a ready backend', async () => {
  for (const statusCode of [401, 403, 404, 500]) {
    const { httpGet } = fakeHttp(respond(statusCode));
    assert.equal(await probeBackendStatus({ port: 18181, token: 'run-token', httpGet }), false, 'status ' + statusCode);
  }
});

test('connection errors and hangs resolve false instead of throwing', async () => {
  const { httpGet } = fakeHttp(({ listeners }) => listeners.error(new Error('ECONNREFUSED')));
  assert.equal(await probeBackendStatus({ port: 18181, token: 't', httpGet }), false);
  const hang = fakeHttp(({ listeners, req }) => listeners.timeout());
  assert.equal(await probeBackendStatus({ port: 18181, token: 't', httpGet: hang.httpGet }), false);
  assert.equal(hang.calls.length, 1);
});

test('a probe that throws synchronously still resolves false once', async () => {
  const httpGet = () => { throw new Error('bad options'); };
  assert.equal(await probeBackendStatus({ port: 1, token: 't', httpGet }), false);
});

test('readiness waits on our own engine, gives up on a failed spawn and on app quit', () => {
  const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const start = source.indexOf('async function waitBackend(');
  const body = source.slice(start, source.indexOf('function startBackend(', start));
  assert.ok(start > 0 && body.length > 0, 'waitBackend must stay in main.js');
  assert.match(body, /if \(quitting\) return false;/);
  assert.match(body, /if \(backendLaunchFailed === backend\) return false;/);
  assert.match(body, /probeBackendStatus\(\{ host: HOST, port: PORT, token: appToken \}\)/);
  assert.doesNotMatch(body, /canConnect\(/, 'a listener on the port is not proof of identity');
  assert.match(source, /process\.on\('unhandledRejection'/);
});

test('no token means no authorization header, and the answer is still evaluated', async () => {
  const { calls, httpGet } = fakeHttp(respond(401));
  assert.equal(await probeBackendStatus({ port: 18181, token: '', httpGet }), false);
  assert.deepEqual(calls[0].headers, {});
});
