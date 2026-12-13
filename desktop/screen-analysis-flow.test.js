const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeScreenCapture } = require('./screen-analysis-flow');

function createHarness(overrides = {}) {
  let capture = {
    captureId: 'capture-1',
    displayId: 'display-1',
    displayLabel: '显示器 1（主屏）',
    dataUrl: 'data:image/jpeg;base64,synthetic-test-image',
  };
  let locked = false;
  const events = [];
  const statusEvents = [];
  const options = {
    captureId: 'capture-1',
    question: '帮我看一下界面',
    allowDesktopTools: false,
    getCapture: () => capture,
    isLocked: () => locked,
    isBackendReady: () => true,
    confirm: async () => true,
    clearCapture: () => { events.push('clear'); capture = null; },
    notifySubmitted: (captureValue) => events.push(['submitted', captureValue?.captureId]),
    send: async (body) => { events.push(['send', body]); return { ok: true }; },
    getActionStatus: () => '',
    captureVerification: async () => ({ ok: false, error: 'not expected' }),
    onState: (value) => statusEvents.push(value),
    ...overrides,
  };
  return {
    options,
    events,
    statusEvents,
    getCapture: () => capture,
    setCapture: (value) => { capture = value; },
    setLocked: (value) => { locked = value; },
  };
}

test('rejects a stale or mismatched capture without confirmation or sending', async () => {
  const harness = createHarness({ captureId: 'capture-old' });
  const result = await analyzeScreenCapture(harness.options);
  assert.equal(result.ok, false);
  assert.match(result.error, /过期或被清除/);
  assert.deepEqual(harness.events, []);
});

test('locked, unavailable, or overlong requests fail before confirmation', async () => {
  for (const overrides of [
    { isLocked: () => true },
    { isBackendReady: () => false },
    { question: 'x'.repeat(1001) },
  ]) {
    let confirmationCount = 0;
    const harness = createHarness({
      ...overrides,
      confirm: async () => { confirmationCount += 1; return true; },
    });
    const result = await analyzeScreenCapture(harness.options);
    assert.equal(result.ok, false);
    assert.equal(confirmationCount, 0);
    assert.equal(harness.events.some((event) => Array.isArray(event) && event[0] === 'send'), false);
  }
});

test('native confirmation cancellation keeps the local preview and sends nothing', async () => {
  const harness = createHarness({ confirm: async () => false });
  const result = await analyzeScreenCapture(harness.options);
  assert.equal(result.cancelled, true);
  assert.ok(harness.getCapture());
  assert.deepEqual(harness.events, []);
  assert.deepEqual(harness.statusEvents, ['WAIT_SCREEN_CONSENT', 'ABORTED']);
});

test('lock or capture invalidation during confirmation prevents submission', async () => {
  for (const invalidate of [
    (harness) => { harness.setLocked(true); },
    (harness) => { harness.setCapture(null); },
  ]) {
    const harness = createHarness({
      confirm: async () => { invalidate(harness); return true; },
    });
    const result = await analyzeScreenCapture(harness.options);
    assert.equal(result.ok, false);
    assert.match(result.error, /确认期间已失效/);
    assert.equal(harness.events.some((event) => Array.isArray(event) && event[0] === 'send'), false);
    assert.deepEqual(harness.statusEvents, ['WAIT_SCREEN_CONSENT', 'FAILED']);
  }
});

test('approved request clears the preview before sending exactly one synthetic capture', async () => {
  const harness = createHarness();
  const result = await analyzeScreenCapture(harness.options);
  assert.deepEqual(result, { ok: true, submitted: true });
  assert.equal(harness.getCapture(), null);
  assert.deepEqual(harness.events, [
    'clear',
    ['submitted', 'capture-1'],
    ['send', {
      screenshot: 'data:image/jpeg;base64,synthetic-test-image',
      question: '帮我看一下界面',
      allowDesktopTools: false,
      displayId: 'display-1',
    }],
  ]);
  assert.deepEqual(harness.statusEvents, ['WAIT_SCREEN_CONSENT', 'MODEL_TURN', 'DONE']);
});

test('preview remains cleared if the downstream request fails after confirmation', async () => {
  const harness = createHarness({ send: async () => { throw new Error('offline'); } });
  await assert.rejects(analyzeScreenCapture(harness.options), /offline/);
  assert.equal(harness.getCapture(), null);
  assert.deepEqual(harness.events.slice(0, 2), ['clear', ['submitted', 'capture-1']]);
  assert.deepEqual(harness.statusEvents, ['WAIT_SCREEN_CONSENT', 'MODEL_TURN', 'FAILED']);
});

test('desktop assistance is forwarded only after the explicit one-request opt-in', async () => {
  const confirmations = [];
  const harness = createHarness({
    allowDesktopTools: true,
    confirm: async (_capture, options) => {
      confirmations.push(options);
      return true;
    },
  });
  const result = await analyzeScreenCapture(harness.options);
  assert.equal(result.ok, true);
  assert.deepEqual(confirmations, [{ allowDesktopTools: true }]);
  assert.deepEqual(harness.events.at(-1), ['send', {
    screenshot: 'data:image/jpeg;base64,synthetic-test-image',
    question: '帮我看一下界面',
    allowDesktopTools: true,
    displayId: 'display-1',
  }]);
});

test('verified action takes a fresh same-display local preview without sending it', async () => {
  const events = [];
  const harness = createHarness({
    allowDesktopTools: true,
    send: async (body) => {
      events.push(['send', body]);
      return { ok: true, text: '操作已触发，但还不能确认结果。' };
    },
    getActionStatus: () => 'executed_unverified',
    captureVerification: async (displayId) => {
      events.push(['capture-after-action', displayId]);
      return {
        ok: true,
        captureId: 'capture-2',
        displayId,
        displayLabel: '显示器 1（主屏）',
        previewDataUrl: 'data:image/jpeg;base64,verification-image',
        expiresInSeconds: 300,
      };
    },
  });

  const result = await analyzeScreenCapture(harness.options);

  assert.equal(result.actionStatus, 'executed_unverified');
  assert.equal(result.verificationPreview.captureId, 'capture-2');
  assert.deepEqual(events.map((event) => event[0]), ['send', 'capture-after-action']);
  assert.deepEqual(harness.statusEvents, [
    'WAIT_SCREEN_CONSENT', 'MODEL_TURN', 'VERIFY_CAPTURE', 'VERIFY_PREVIEW',
  ]);
});

test('uncertain action is recaptured locally but never automatically retried or sent', async () => {
  let sendCount = 0;
  let captureCount = 0;
  const harness = createHarness({
    allowDesktopTools: true,
    send: async () => { sendCount += 1; return { ok: false, error: 'action uncertain' }; },
    getActionStatus: () => 'uncertain',
    captureVerification: async (displayId) => {
      captureCount += 1;
      return {
        ok: true,
        captureId: 'capture-2',
        displayId,
        displayLabel: '显示器 1（主屏）',
        previewDataUrl: 'data:image/jpeg;base64,verification-image',
        expiresInSeconds: 300,
      };
    },
  });

  const result = await analyzeScreenCapture(harness.options);

  assert.equal(result.ok, false);
  assert.equal(result.actionStatus, 'uncertain');
  assert.equal(sendCount, 1);
  assert.equal(captureCount, 1);
  assert.equal(harness.statusEvents.at(-1), 'VERIFY_PREVIEW_UNCERTAIN');
});

test('post-action preview from a different display is rejected', async () => {
  const harness = createHarness({
    getActionStatus: () => 'executed_unverified',
    captureVerification: async () => ({
      ok: true,
      captureId: 'capture-wrong-display',
      displayId: 'display-2',
      previewDataUrl: 'data:image/jpeg;base64,wrong-display',
    }),
  });
  const result = await analyzeScreenCapture(harness.options);
  assert.equal(result.verificationPreview, undefined);
  assert.equal(result.actionStatus, 'executed_unverified');
  assert.match(result.verificationError, /原显示器/);
});
