'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { DEFAULT_ENGINE_PORT, resolveEnginePort } = require('./engine-port');

const read = (relative) => fs.readFileSync(path.join(__dirname, relative), 'utf8');

test('the packaged default is unchanged', () => {
  assert.equal(DEFAULT_ENGINE_PORT, 18181);
  assert.equal(resolveEnginePort(undefined), 18181);
  assert.equal(resolveEnginePort(''), 18181);
});

test('only a plain port number overrides the default', () => {
  assert.equal(resolveEnginePort('18182'), 18182);
  assert.equal(resolveEnginePort(' 18183 '), 18183);
  assert.equal(resolveEnginePort(18184), 18184);
  assert.equal(resolveEnginePort('1'), 1);
  assert.equal(resolveEnginePort('65535'), 65535);
});

test('malformed or out-of-range values fall back instead of failing launch', () => {
  for (const raw of [null, '   ', 'abc', '18182abc', '18.5', '+18182', '0123x', '１８１８２']) {
    assert.equal(resolveEnginePort(raw), 18181, String(raw));
  }
  for (const raw of ['0', '65536', '99999', '-1', 0, -5]) {
    assert.equal(resolveEnginePort(raw), 18181, String(raw));
  }
});

test('a custom fallback is honoured', () => {
  assert.equal(resolveEnginePort('nope', 19000), 19000);
  assert.equal(resolveEnginePort('19001', 19000), 19001);
});

test('main preserves ordinary environment port selection while packaged daily is pinned by its prepared state', () => {
  const source = read('main.js');
  const declaration = source.match(/^const PORT = .*;$/gm);
  assert.equal(declaration?.length, 1);
  for (const raw of [undefined, '18181', '19000', 'invalid']) {
    for (const dailyRelease of [null, { port: 18281 }]) {
      const actual = vm.runInNewContext(declaration[0] + ';PORT', { dailyRelease, resolveEnginePort, process: { env: { WHALE_ENGINE_PORT: raw } } });
      assert.equal(actual, dailyRelease ? 18281 : resolveEnginePort(raw));
    }
  }
  assert.doesNotMatch(source, /const PORT = 18181;/);
  assert.match(source, /const \{ resolveEnginePort \} = require\('\.\/engine-port'\);/);
});

test('the chosen port is what the python backend is told to bind', () => {
  assert.match(read('backend-bridge.js'), /PORT: String\(deps\.PORT\),/);
});

test('the console banner shows the port the instance actually uses', () => {
  const source = read('../ui/app.js');
  assert.doesNotMatch(source, /127\.0\.0\.1:18181/);
  assert.match(source, /\$\('console-origin'\)\.textContent = state\.baseUrl;/);
});
