'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { PORT: dailyPort } = require('./daily-preview');
const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
const webadminHtml = fs.readFileSync(path.join(__dirname, '../engine/webadmin/index.html'), 'utf8');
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
test('dual-surface webadmin console parses cleanly and cleanly separates Desktop vs QQ consoles', () => {
  const blocks = webadminHtml.match(/<script>([\s\S]*?)<\/script>/g) || [];
  assert(blocks.length >= 1, 'webadmin/index.html should contain inline script');
  blocks.forEach((blk, idx) => {
    const code = blk.replace(/^<script>|<\/script>$/g, '');
    new vm.Script(code, { filename: `webadmin-inline-${idx}.js` });
  });
  assert.match(webadminHtml, /const DESKTOP_CORE_TABS = new Map\(\[/);
  for (const id of [
    'core', 'persona', 'f_relation', 'f_diary', 'f_life', 'f_self_view', 'facts', 'f_reminder',
    'f_voice', 'gallery', 'status', 'health', 'prompts', 'tools', 'logs',
  ]) {
    assert(webadminHtml.includes(`['${id}',`), `DESKTOP_CORE_TABS missing ${id}`);
  }
  assert.match(webadminHtml, /function isDesktopSurface\(\)/);
  assert.match(webadminHtml, /function isQqSurface\(\)/);
  assert.match(webadminHtml, /function buildQqCore\(\)/);
  assert.match(webadminHtml, /function buildNeighborBondsCard\(/);
  assert.match(webadminHtml, /whale-console-tab/);
  assert.match(webadminHtml, /const defaultTab = isDesktopOffline\(\) \? 'core' : 'home';/);
  assert.match(html, /<div class="console-banner" hidden>/);
  assert.match(html, /id="qq-console-frame"/);
  assert.match(html, /class="qq-side"/);
  assert.match(html, /id="open-qq-classic-browser"/);
  const qqPageJs = fs.readFileSync(path.join(__dirname, '../ui/qq-page.js'), 'utf8');
  assert.doesNotMatch(qqPageJs, /\binnerHTML\b/);
  assert.match(qqPageJs, /function syncQqIndicator\(/);
  assert.match(html, /id="qq-navind"/);
  const terrariumJs = fs.readFileSync(path.join(__dirname, '../ui/life-terrarium.js'), 'utf8');
  assert.match(terrariumJs, /byId\('life-town-scene-vinyl_room'\)\?\.addEventListener\('click', \(\) => switchScene\('vinyl_room'\)\)/);
});
