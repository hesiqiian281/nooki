'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createComputerBrowserWorkflow } = require('./computer-browser-workflow');
const { createComputerTaskTelemetry } = require('./computer-task-telemetry');
const { bindComputerBrowserEvidenceReader } = require('./computer-browser-scope');
const { createComputerBrowserObservation } = require('./computer-browser-observation');
const URL = 'https://www.microsoft.com/';
const JPEG = 'data:image/jpeg;base64,/9j/2Q==';

test('B5b4 URL confirmation uses 60-second candidate lifetime, not the longer original task budget', async () => {
  const h = fixture(); let value, finish, time = Date.now(); const timers = new Set();
  h.task.expiresAtMs = time + 120000; h.task.request.maxDurationSeconds = 120;
  h.deps.confirmationClock = { now: () => time, setTimer(fn) { const row = { fn }; timers.add(row); return row; }, clearTimer: row => timers.delete(row) };
  h.deps.confirmOpen = supplied => { value = supplied; return new Promise(resolve => { finish = resolve; }); };
  const pending = h.run(); while (!value) await new Promise(resolve => setImmediate(resolve));
  assert.ok(value.expiresAtMs <= Date.now() + 60000); assert.ok(value.expiresAtMs < h.task.expiresAtMs);
  time = value.expiresAtMs; for (const row of timers) row.fn();
  const outcome = await pending; assert.equal(outcome.ok, false); assert.match(outcome.error, /确认.*过期/);
  assert.equal(value.signal.aborted, true); assert.equal(timers.size, 0);
  assert.equal(h.controller.signal.aborted, false); assert.equal(h.calls.includes('network-page'), false); assert.equal(h.payloads.length, 0);
  finish(true); await new Promise(resolve => setImmediate(resolve)); assert.equal(h.calls.includes('network-page'), false);
});
test('B5b3f screenshot confirmation expires independently of original task and aborts native dialog signal', async () => {
  const h = fixture(); let value, done, time = Date.now(), timers = new Set();
  h.deps.confirmationClock = { now: () => time, setTimer(fn) { const row = { fn }; timers.add(row); return row; }, clearTimer: row => timers.delete(row) };
  h.deps.confirmObservation = supplied => { value = supplied; return new Promise(resolve => { done = resolve; }); };
  const pending = h.run();
  while (!value) await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.controller.signal.aborted, false); assert.ok(value.previewExpiresAtMs < h.task.expiresAtMs);
  time = value.previewExpiresAtMs; for (const timer of timers) timer.fn();
  const result = await pending; assert.equal(result.ok, false); assert.match(result.error, /确认.*过期/);
  assert.equal(value.signal.aborted, true); assert.equal(timers.size, 0); assert.equal(h.payloads.length, 0);
  assert.equal(h.captured[0].value.dataUrl, ''); assert.equal(h.calls.includes('close'), true);
  done(true); await new Promise(resolve => setImmediate(resolve)); assert.equal(h.payloads.length, 0);
});
test('B5b3f cancelling either native confirmation passes abort to that dialog and stops subsequent IO', async () => {
  for (const phase of ['confirmOpen', 'confirmObservation']) {
    const h = fixture(); let value;
    h.deps[phase] = supplied => { value = supplied; h.controller.abort(); return new Promise(() => {}); };
    const result = await h.run(); assert.equal(result.ok, false); assert.equal(result.cancelled, true);
    assert.equal(value.signal.aborted, true); assert.equal(h.payloads.length, 0);
    if (phase === 'confirmOpen') assert.equal(h.calls.includes('network-page'), false);
    else assert.equal(h.calls.includes('close'), true);
  }
});
function fixture(options = {}) {
  const controller = new AbortController(), calls = [], payloads = [], captured = [];
  let active = true, configured = true, steps = 0, page, image, cleanup = true;
  const task = { request: { resource: 'web-page-observe', url: URL, task: '解释可见网页', maxSteps: 10, maxDurationSeconds: 60 },
    recipient: { recipient: 'https://model.invalid', model: 'Fixture', revision: 'd'.repeat(64) }, policyRevision: 'c'.repeat(48),
    expiresAtMs: Date.now() + 60000, signal: controller.signal, current: () => active,
    verifyTask: async () => active && configured, consumeStep: () => { if (!active || ++steps > task.request.maxSteps) return false; return true; } };
  const deps = {
    confirmOpen: async () => { calls.push('open-confirm'); return true; },
    confirmObservation: async value => { calls.push('upload-confirm'); captured.push(value); return true; },
    preparePage: async scope => {
      calls.push('network-page');
      const partition = 'whale-browser-' + 'e'.repeat(48), frame = { webContentsId: 11, partition, persistent: false,
        url: URL, isMainFrame: true, processId: 2, routingId: 3, frameTreeNodeId: 4 };
      assert.equal(scope.bind({ webContentsId: 11, partition, persistent: false }), true);
      assert.equal(bindComputerBrowserEvidenceReader(scope, () => frame), true);
      assert.equal(await scope.begin(), true); scope.navigationStarted({ url: URL, isMainFrame: true, isSameDocument: false });
      const request = { id: 1, url: URL, method: 'GET', resourceType: 'mainFrame', webContentsId: 11 };
      assert.equal(scope.allowRequest(request), true);
      assert.equal(scope.responseHeaders({ ...request, statusCode: 200, responseHeaders: { 'Content-Type': ['text/html'], 'Content-Length': ['12'] } }).cancel, undefined);
      assert.equal(await scope.check({ initial: true }), true);
      const assets = { count: 1, manifestDigest: 'a'.repeat(64) };
      const png = Buffer.alloc(33); Buffer.from('89504e470d0a1a0a', 'hex').copy(png); png.writeUInt32BE(13, 8); png.write('IHDR', 12);
      png.writeUInt32BE(2, 16); png.writeUInt32BE(2, 20);
      const observer = createComputerBrowserObservation({ scope, check: () => scope.check(),
        readContext: () => ({ frame, documentDigest: 'b'.repeat(64), assets }),
        subscribePaint: fn => { image = fn; return () => { image = null; }; },
        requestPaint: () => setImmediate(() => image?.({ isEmpty: () => false, getSize: () => ({ width: 2, height: 2 }), toPNG: () => Buffer.from(png) })),
      });
      page = { check: () => scope.check(), preview: () => observer.preview(), resourceSummary: () => assets,
        close: async () => { calls.push('close'); scope.invalidate(); return { ok: cleanup }; } };
      return page;
    },
    encodePreview: bytes => { calls.push('encode'); assert.equal(bytes.length, 33); return { dataUrl: JPEG, imageWidth: 2, imageHeight: 2 }; },
    showPreview: (value, meta) => { calls.push('local-preview'); captured.push({ value, meta }); },
    clearPreview: () => { calls.push('clear'); },
    analyze: async payload => { calls.push('model'); payloads.push(payload); return { ok: true, text: '仅当前画面' }; },
    cancelModel: async () => { calls.push('cancel-model'); }, publish: () => {},
  };
  const workflow = createComputerBrowserWorkflow(deps);
  return { task, deps, controller, calls, payloads, captured, run: () => workflow(task), steps: () => steps,
    expire: () => { active = false; }, reconfigure: () => { configured = false; }, page: () => page, badCleanup: () => { cleanup = false; } };
}

test('B6j web measures actual separate confirmations, page load, single preview, analysis and cleanup without serializing telemetry', async () => {
  const h = fixture(), registry = createComputerTaskTelemetry({ kind: 'entry' }); h.task.telemetry = registry.begin();
  const result = await h.run(); h.task.telemetry.finish(result); const row = registry.snapshot().lastRun;
  assert.equal(row.outcomeCode, 1); assert.equal(row.pendingStages, 0);
  for (const stage of ['resourceConsentMs', 'webLoadMs', 'webPreviewMs', 'observationConsentMs', 'webAnalysisMs', 'resourceCleanupMs'])
    assert.equal(row[`${stage}Calls`], 1, stage);
  assert.equal(row.resourceOpenMs, null); assert.equal(h.steps(), 3); assert.equal(h.payloads.length, 1);
  assert.equal(h.payloads[0].telemetry, undefined); assert.equal(h.payloads[0].tools, undefined);
  assert.doesNotMatch(JSON.stringify(row), /microsoft|model\.invalid|session_id|data:image|可见网页/);
});

test('B6j cancelled web load settles its logical measurement; late page only releases itself, never changes receipt', async () => {
  const h = fixture(), registry = createComputerTaskTelemetry({ kind: 'entry' }); h.task.telemetry = registry.begin();
  let resolve, entered, closed = 0; const started = new Promise(done => { entered = done; });
  h.deps.preparePage = () => { entered(); return new Promise(done => { resolve = done; }); };
  const running = h.run(); await started; h.controller.abort(); const result = await running;
  h.task.telemetry.finish(result); const before = registry.snapshot();
  assert.equal(before.lastRun.outcomeCode, 3); assert.equal(before.lastRun.webLoadMsCalls, 1);
  assert.equal(before.lastRun.webAnalysisMs, null); assert.equal(h.payloads.length, 0);
  resolve({ close: () => { closed++; return { ok: true }; } }); await new Promise(done => setImmediate(done));
  assert.equal(closed, 1); assert.deepEqual(registry.snapshot(), before); assert.equal(h.steps(), 0);
});

test('B6j incomplete browser cleanup cannot report a completed entry even after a valid single-frame response', async () => {
  const h = fixture(), registry = createComputerTaskTelemetry({ kind: 'entry' }); h.task.telemetry = registry.begin(); h.badCleanup();
  const result = await h.run(); h.task.telemetry.finish(result); const row = registry.snapshot().lastRun;
  assert.equal(result.ok, false); assert.equal(row.outcomeCode, 2); assert.equal(row.failedStageCode, 21);
  assert.equal(row.webAnalysisMsCalls, 1); assert.equal(row.resourceCleanupMsCalls, 1);
  assert.equal(h.payloads.length, 1); assert.equal(h.captured[0].value.dataUrl, '');
});
test('B5b3e genuine scope and preview require separate open/upload approvals, fixed single-frame payload and original three steps', async () => {
  const h = fixture(), result = await h.run(); assert.equal(result.ok, true); assert.equal(h.steps(), 3);
  assert.deepEqual(h.calls.filter(x => ['open-confirm', 'network-page', 'local-preview', 'upload-confirm', 'model', 'close'].includes(x)),
    ['open-confirm', 'network-page', 'local-preview', 'upload-confirm', 'model', 'close']);
  const p = h.payloads[0]; assert.equal(p.screenshot, JPEG); assert.equal(p.observation_source, 'browser'); assert.equal(p.observation_only, true);
  assert.equal(p.configuration_revision, h.task.recipient.revision); assert.equal(p.max_steps, 1); assert.ok(p.max_duration_seconds <= 60);
  assert.match(p.session_id, /^[a-f0-9]{48}$/);
  for (const field of ['url', 'html', 'tools', 'window_lease_refresh', 'task_applications', 'text_transfer', 'file']) assert.equal(p[field], undefined);
  assert.equal(h.captured[0].value.dataUrl, ''); assert.equal(h.calls.includes('cancel-model'), false);
});
test('B5b3e cancelling first approval performs zero network/preview/model calls', async () => {
  const h = fixture(); h.deps.confirmOpen = async () => false; assert.equal((await h.run()).ok, false);
  assert.equal(h.calls.includes('network-page'), false); assert.equal(h.payloads.length, 0); assert.equal(h.steps(), 0);
});
test('B5b3e rejecting screenshot approval closes page without upload and clears local preview', async () => {
  const h = fixture(); h.deps.confirmObservation = async () => false;
  assert.equal((await h.run()).ok, false); assert.equal(h.payloads.length, 0); assert.equal(h.steps(), 2);
  assert.equal(h.calls.includes('close'), true); assert.equal(h.captured[0].value.dataUrl, '');
});
test('B5b3e page/app/model changes and preview mutation cannot authorize upload', async () => {
  for (const mode of ['config', 'cancel', 'task', 'pixel', 'assets']) {
    const h = fixture(); h.deps.confirmObservation = async () => {
      if (mode === 'config') h.reconfigure(); if (mode === 'cancel') h.controller.abort(); if (mode === 'task') h.expire();
      if (mode === 'pixel') h.captured[0].value.dataUrl += 'changed';
      if (mode === 'assets') h.page().resourceSummary().manifestDigest = 'f'.repeat(64);
      return true;
    };
    assert.equal((await h.run()).ok, false, mode); assert.equal(h.payloads.length, 0, mode);
  }
});
test('B5b3e deadline/cancellation bounds a pending confirmation; late approve cannot load', async () => {
  for (const mode of ['deadline', 'cancel']) {
    const h = fixture(); let resolve;
    h.deps.confirmOpen = () => new Promise(done => { resolve = done; });
    if (mode === 'deadline') h.task.expiresAtMs = Date.now() + 75;
    const pending = h.run(); await new Promise(done => setImmediate(done)); if (mode === 'cancel') h.controller.abort();
    assert.equal((await pending).ok, false); resolve(true); await new Promise(done => setImmediate(done));
    assert.equal(h.calls.includes('network-page'), false); assert.equal(h.payloads.length, 0);
  }
});
test('B5b3e insufficient total budget rejects before URL confirmation; URL scope cannot include query/login/local', async () => {
  for (const url of ['https://www.microsoft.com/?secret=x', 'https://www.microsoft.com/login', 'https://127.0.0.1/', 'file:///secret', URL]) {
    const h = fixture(); h.task.request.url = url; if (url === URL) h.task.request.maxSteps = 2;
    assert.equal((await h.run()).ok, false); assert.equal(h.calls.includes('open-confirm'), false); assert.equal(h.payloads.length, 0);
  }
});
test('B5b3e forged preview has no provenance and cannot be encoded or uploaded', async () => {
  const h = fixture(), prepare = h.deps.preparePage;
  h.deps.preparePage = async scope => { const page = await prepare(scope); page.preview = async () => ({ kind: 'browser-local-preview', body: Buffer.alloc(1), release() {} }); return page; };
  assert.equal((await h.run()).ok, false); assert.equal(h.calls.includes('encode'), false); assert.equal(h.payloads.length, 0);
});
test('B5b3e cancellation releases hung model call, cancels backend once and rejects late answer', async () => {
  const h = fixture(); let resolve;
  h.deps.analyze = () => { h.controller.abort(); return new Promise(done => { resolve = done; }); };
  assert.equal((await h.run()).ok, false); await new Promise(done => setImmediate(done)); assert.equal(h.calls.filter(x => x === 'cancel-model').length, 1);
  resolve({ ok: true, text: 'late' }); await new Promise(done => setImmediate(done)); assert.equal(h.calls.includes('close'), true);
});
test('B5b3e configuration changes during model request discard even successful answer', async () => {
  const h = fixture(); h.deps.analyze = async () => { h.reconfigure(); return { ok: true, text: 'stale answer' }; };
  assert.equal((await h.run()).ok, false); await new Promise(done => setImmediate(done)); assert.equal(h.calls.includes('cancel-model'), true);
});
test('B5b3e failed cleanup is not advertised as a successful completed task', async () => {
  const h = fixture(); h.badCleanup(); const result = await h.run(); assert.equal(result.ok, false); assert.match(result.error, /清理/);
});
