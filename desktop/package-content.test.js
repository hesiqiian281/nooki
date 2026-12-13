'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { build } = require('../package.json');
const matcher = require('minimatch');
const match = typeof matcher === 'function' ? matcher : matcher.minimatch;
// Mirrors positive inclusion followed by global exclusions; the real archive
// is separately inspected by audit-b7-package.cjs after electron-builder runs.
function allowed(file, rules) {
  return rules.some(rule => !rule.startsWith('!') && match(file, rule, { dot: true }))
    && !rules.some(rule => rule.startsWith('!') && match(file, rule.slice(1), { dot: true }));
}
test('engine package excludes credentials, live data, private uploads and caches', () => {
  const rules = build.extraResources.find(row => row.from === 'engine').filter;
  for (const file of ['.env', '.env.local', 'core/.env.backup', 'data/personas.json',
    'logs/chat.log', '.venv/pyvenv.cfg', 'core/__pycache__/memory.cpython-313.pyc',
    'core/x.pyc', 'core/x.pyo', 'backups/old.json', 'stickers/user/private.png',
    'napcat/config/webui.json', 'models/private.bin', 'test_persona_b7_integration.py', 'test_owned_draft_model.py', 'test_owned_draft_service.py']) {
    assert.equal(allowed(file, rules), false, file);
  }
  for (const file of ['bot.py', 'core/desktop_memory.py', 'plugins/desktop_app.py',
    'webadmin/index.html', 'webadmin/desktop/index.html', 'webadmin/desktop/api.js',
    'webadmin/desktop/management.js', 'webadmin/desktop/management.css',
    'webadmin/desktop/tokens.css', 'webadmin/desktop/console-theme.css',
    'webadmin/desktop/stage-profile-editor.js', 'webadmin/desktop/relation-events.js',
    'core/computer_model_config.py', 'core/owned_draft_model.py', 'core/owned_draft_service.py', 'core/console_desktop.py', 'stickers/README.md']) assert.equal(allowed(file, rules), true, file);
});
test('app package keeps runtime UI/helpers but excludes development SDK and tests', () => {
  for (const file of ['desktop/main.js', 'desktop/preload.js', 'desktop/windows-input.ps1',
    'desktop/computer-task-entry.js', 'desktop/computer-authorization-policy.js', 'desktop/computer-draft-authorization.js', 'desktop/computer-draft-transaction.contract.js', 'desktop/computer-owned-drafts.js', 'desktop/windows-text-destination.js', 'desktop/windows-text-destination.ps1', 'desktop/windows-draft-read.js', 'desktop/windows-draft-read.ps1', 'desktop/windows-app-identity.ps1',
    'desktop/computer-app-catalog.js', 'desktop/computer-app-dispatcher.js', 'desktop/windows-app-host.js', 'desktop/windows-app-host.ps1',
    'desktop/computer-action-review.js', 'desktop/computer-submit-evidence.js', 'desktop/computer-submit-adapters.js',
    'desktop/computer-geometry.js', 'desktop/computer-geometry-diagnostics.js',
    'desktop/computer-overlay.js', 'desktop/computer-overlay-preload.js', 'desktop/computer-task-preview.js',
    'desktop/windows-overlay-watch.js', 'ui/computer-overlay.html', 'ui/computer-overlay-ui.js', 'ui/computer-overlay.css', 'ui/computer-preview-ui.js',
    'desktop/computer-owned-draft-host.js', 'desktop/computer-owned-draft-ipc.js', 'desktop/computer-owned-draft-authorization.js',
    'desktop/computer-owned-draft-model-protocol.js', 'desktop/computer-owned-draft-agent.js', 'desktop/computer-owned-draft-transport.js',
    'ui/computer-owned-draft-ui.js', 'ui/computer-owned-draft.css',
    'ui/app.js', 'ui/computer-task-ui.js', 'ui/expression-scheduler.js', 'ui/live2d/runtime/pet-live2d.bundle.js']) {
    assert.equal(allowed(file, build.files), true, file);
  }
  for (const file of ['desktop/package-content.test.js', 'desktop/computer-owned-draft-model-host.test.js', 'desktop/computer-owned-draft-transport.test.js', 'desktop/computer-owned-draft-agent.test.js', 'desktop/computer-owned-drafts.test.js', 'desktop/computer-owned-draft-host.test.js', 'desktop/computer-owned-draft-ui.test.js', 'desktop/computer-owned-draft-authorization.test.js', 'desktop/computer-owned-draft-save.test.js', 'desktop/windows-input-fixture.js', 'desktop/computer-pointer-packet.test.js', 'desktop/vendor/cubism/Framework/src/model.ts',
    'desktop/live2d-entry.ts', 'desktop/vite.config.mjs', 'engine/.env', 'scripts/expression-smoke.cjs']) {
    assert.equal(allowed(file, build.files), false, file);
  }
});
test('read-only native identity helper is an external packaged resource, not inside asar only', () => {
  assert.equal(build.extraResources.some(row => row.from === 'desktop/windows-app-identity.ps1'
    && row.to === 'desktop/windows-app-identity.ps1'), true);
});

test('submit body reader is an external packaged resource next to its JavaScript wrapper', () => {
  // helperPath() resolves helpers from process.resourcesPath/desktop when packaged,
  // so the script must ship as a resource and the wrapper must ship inside the asar.
  assert.equal(build.extraResources.some(row => row.from === 'desktop/windows-submit-body-read.ps1'
    && row.to === 'desktop/windows-submit-body-read.ps1'), true);
  for (const file of ['desktop/windows-submit-body-read.js', 'desktop/windows-submit-body-read.ps1'])
    assert.equal(allowed(file, build.files), true, file);
  assert.equal(allowed('desktop/windows-submit-body-read.test.js', build.files), false);
});

test('application dispatch helper is a separate external packaged resource', () => {
  assert.equal(build.extraResources.some(row => row.from === 'desktop/windows-app-host.ps1'
    && row.to === 'desktop/windows-app-host.ps1'), true);
});

test('A4a fixed writer and shared readonly source are external resources; private runtime included, tests/probes excluded', () => {
  for (const file of ['desktop/windows-owned-text-write.ps1', 'desktop/windows-owned-text-write.cs', 'desktop/windows-text-destination.ps1'])
    assert.equal(build.extraResources.some(row => row.from === file && row.to === file), true, file);
  for (const file of ['desktop/computer-owned-draft-publisher.js', 'desktop/windows-owned-text-write.js'])
    assert.equal(allowed(file, build.files), true, file);
  for (const file of ['desktop/computer-owned-draft-publisher.test.js', 'desktop/windows-owned-text-write.test.js',
    'desktop/computer-owned-draft-write-host.test.js', 'scripts/owned-draft-write-host-probe.cjs',
    'scripts/owned-draft-write-probe.cjs', 'scripts/owned-draft-write-native-probe.ps1'])
    assert.equal(allowed(file, build.files), false, file);
});
test('actual resource audit distinguishes app private data from Python library assets', () => {
  const { forbiddenResource } = require('../scripts/audit-b7-package.cjs');
  assert.equal(forbiddenResource('runtime/Lib/site-packages/segno-1.6.6.data/data/share/man/man1/segno.1'), false);
  for (const name of ['engine/data/personas.json', 'engine/core/backups/old.json',
    'engine/.env', 'runtime/.env.local', 'runtime/data/memory.json',
    'runtime/Lib/site-packages/core/__pycache__/x.pyc', 'engine/stickers/user/private.png']) {
    assert.equal(forbiddenResource(name), true, name);
  }
});

test('installer ships the third-party notices file as a resource', () => {
  const entry = build.extraResources.find(row => row.from === 'THIRD-PARTY-NOTICES.md');
  assert.ok(entry, 'THIRD-PARTY-NOTICES.md must be packaged as an extraResource');
  assert.equal(entry.to, 'THIRD-PARTY-NOTICES.md');
  assert.equal(allowed('THIRD-PARTY-NOTICES.md', build.files), false,
    'the notices file is delivered as a resource, not through build.files');
});

test('installer ships the product LICENSE as a resource', () => {
  const entry = build.extraResources.find(row => row.from === 'LICENSE');
  assert.ok(entry, 'LICENSE must be packaged as an extraResource');
  assert.equal(entry.to, 'LICENSE');
  assert.equal(allowed('LICENSE', build.files), false,
    'the LICENSE is delivered as a resource, not through build.files');
});
