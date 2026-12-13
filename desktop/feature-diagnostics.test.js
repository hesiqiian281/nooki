'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { project, registerIpc } = require('./feature-diagnostics');
const fixture = () => ({ schema: 1, scope: 'channel_inventory_only', backend: 'available',
  qq_enabled: true, qq_connected: false, features: [{ id: 'reminder', title: '提醒', switch: true,
    qq: 'offline', desktop: 'not_integrated', note: '未接入' }], limitations: ['只读'], secret: 'never-export' });
test('snapshot is projected; secrets/extra fields never forwarded', () => {
  const value = fixture(); value.features[0].secret = 'never-export';
  const result = project(value);
  assert.equal(result.features[0].qq, 'offline'); assert(!JSON.stringify(result).includes('never-export'));
  assert.equal(project({ ...value, schema: 2 }), null);
  value.features[0].qq = 'pretend_success'; assert.equal(project(value), null);
});
test('fixed endpoint, trusted main frame, no payload, no retry', async () => {
  const handlers = new Map(), calls = [];
  registerIpc({ handle: (k, v) => handlers.set(k, v) }, {
    isTrustedMainFrame: e => e === 'trusted', app: { getVersion: () => '0.1.3', getName: () => 'R25 fixture', isPackaged: true },
    requestApi: async (...args) => { calls.push(args); return fixture(); },
  });
  const run = handlers.get('app:feature-diagnostics');
  assert.equal((await run('untrusted')).ok, false);
  assert.equal((await run('trusted', {})).ok, false); assert.equal(calls.length, 0);
  assert.equal((await run('trusted')).snapshot.qq_connected, false);
  assert.equal(calls.length, 1); assert.equal(calls[0][0], '/app/api/feature-diagnostics');
});
test('errors are sanitized', async () => {
  let run;
  registerIpc({ handle: (_, fn) => { run = fn; } }, { isTrustedMainFrame: () => true,
    requestApi: async () => { throw Error('secret-value'); } });
  const result = await run({}); assert.equal(result.ok, false); assert(!JSON.stringify(result).includes('secret-value'));
});
function element() {
  return { children: [], listeners: {}, textContent: '', appendChild(v) { this.children.push(v); },
    replaceChildren() { this.children = []; }, setAttribute() {}, addEventListener(k, f) { this.listeners[k] = f; } };
}
test('UI repeated click is single-flight; failure clears stale results; retry recovers', async () => {
  const page = element(); let resolve, calls = 0;
  const { install } = require('../ui/feature-diagnostics');
  const ui = install({ getElementById: () => page, createElement: element }, () => { calls++; return new Promise(r => { resolve = r; }); });
  const first = ui.button.listeners.click(); await ui.button.listeners.click(); assert.equal(calls, 1);
  resolve({ ok: true, snapshot: project(fixture()), version: 'v', appName: '测试', packaged: true }); await first;
  assert(ui.output.children.length > 0); assert.equal(ui.button.disabled, false);
  const second = ui.button.listeners.click(); assert.equal(ui.output.children.length, 0);
  resolve({ ok: false, error: '离线' }); await second; assert.equal(ui.status.textContent, '离线');
  const third = ui.button.listeners.click(); resolve({ ok: true, snapshot: project(fixture()), version: 'v', appName: '测试' }); await third;
  assert(ui.output.children.length > 0);
});
