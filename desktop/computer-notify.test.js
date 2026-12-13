'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const { createComputerNotifier, notificationForStatus, NOTIFY_STATUSES, CLEAR_STATUSES } = require('./computer-notify');

function fakeNotification({ supported = true, showThrows = false } = {}) {
  const rows = [];
  class Fake {
    static isSupported() { return supported; }
    constructor(options) { this.options = options; this.handlers = new Map(); }
    on(event, handler) { this.handlers.set(event, handler); return this; }
    show() { if (showThrows) throw Error('show failed'); rows.push(this); }
    close() { this.closed = true; }
    emit(event) { this.handlers.get(event)?.(); }
  }
  return { Fake, rows };
}

test('a needs-user status raises one notification and repeats do not spam', () => {
  const { Fake, rows } = fakeNotification();
  const n = createComputerNotifier({ Notification: Fake });
  assert.equal(n.notify({ key: 'needs_review', title: 't', body: 'b' }), true);
  assert.equal(n.notify({ key: 'needs_review', title: 't', body: 'b' }), false, 'same key must not repeat');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].options.timeoutType, 'never');
  // Switching to another item replaces the old one.
  assert.equal(n.notify({ key: 'needs_answer', title: 't2', body: 'b2' }), true);
  assert.equal(rows[0].closed, true, 'the previous notification is dismissed');
  assert.equal(rows[1].options.title, 't2');
});

test('clicking activates once and dismisses; dismiss clears state', () => {
  const { Fake, rows } = fakeNotification();
  const n = createComputerNotifier({ Notification: Fake });
  let activations = 0;
  n.notify({ key: 'needs_review', title: 't', body: 'b', onActivate: () => { activations++; } });
  rows[0].emit('click');
  assert.equal(activations, 1);
  assert.equal(n.isActive(), false, 'a clicked notification is dismissed');
  assert.equal(rows[0].closed, true);
  n.notify({ key: 'needs_review', title: 't', body: 'b' });
  n.dismiss();
  assert.equal(n.isActive(), false);
  assert.equal(n.activeKey(), '');
  assert.equal(rows[1].closed, true);
});

test('an activate handler that throws cannot break the task', () => {
  const { Fake, rows } = fakeNotification();
  const n = createComputerNotifier({ Notification: Fake });
  n.notify({ key: 'needs_review', title: 't', body: 'b', onActivate: () => { throw Error('focus blew up'); } });
  assert.doesNotThrow(() => rows[0].emit('click'));
  assert.equal(n.isActive(), false);
});

test('unsupported or throwing notifications fail closed without raising', () => {
  const unsupported = createComputerNotifier({ Notification: fakeNotification({ supported: false }).Fake });
  assert.equal(unsupported.notify({ key: 'needs_review', title: 't', body: 'b' }), false);
  assert.equal(unsupported.isActive(), false);
  assert.equal(createComputerNotifier({ Notification: null }).notify({ key: 'x', title: 't', body: 'b' }), false);
  const logs = [];
  const throwing = createComputerNotifier({ Notification: fakeNotification({ showThrows: true }).Fake,
    log: (...args) => logs.push(args.join(' ')) });
  assert.equal(throwing.notify({ key: 'needs_review', title: 't', body: 'b' }), false, 'show() failure is not an exception');
  assert.equal(throwing.isActive(), false);
  assert.match(logs.join('\n'), /Computer notification failed/);
});

test('status mapping only covers statuses that genuinely wait for the user', () => {
  assert.ok(NOTIFY_STATUSES.has('needs_review') && NOTIFY_STATUSES.has('needs_answer'));
  assert.equal(notificationForStatus('running', 'x'), null);
  assert.equal(notificationForStatus('idle', 'x'), null);
  assert.ok(CLEAR_STATUSES.has('running') && CLEAR_STATUSES.has('completed') && CLEAR_STATUSES.has('business_verified'));
  for (const status of ['search_results', 'cancelled']) {
    assert(CLEAR_STATUSES.has(status)); assert.equal(notificationForStatus(status, 'finite terminal'), null);
  }
  const review = notificationForStatus('needs_review', '');
  assert.equal(review.key, 'needs_review');
  assert.ok(review.title.length > 0 && review.body.length > 0);
  const answer = notificationForStatus('needs_answer', '请选择要发送的联系人');
  assert.equal(answer.key, 'needs_answer');
  assert.match(answer.body, /请选择要发送的联系人/);
  // Oversized messages are truncated, never passed through whole.
  assert.ok(notificationForStatus('needs_answer', 'x'.repeat(500)).body.length <= 200);
});

test('stale, dismissed and duplicate clicks cannot activate an old task or close its successor', () => {
  const { Fake, rows } = fakeNotification(), n = createComputerNotifier({ Notification: Fake });
  let activated = 0;
  n.notify({ key: 'old', onActivate: () => { activated++; } });
  n.notify({ key: 'new', onActivate: () => { activated++; } });
  rows[0].emit('click'); rows[0].emit('close'); rows[0].emit('failed');
  assert.equal(activated, 0); assert.equal(n.activeKey(), 'new'); assert.notEqual(rows[1].closed, true);
  rows[1].emit('click'); rows[1].emit('click');
  assert.equal(activated, 1); assert.equal(n.isActive(), false);
  n.notify({ key: 'cancelled', onActivate: () => { activated++; } }); n.dismiss(); rows[2].emit('click');
  assert.equal(activated, 1);
});

test('activation may publish a replacement without the previous click dismissing the new reminder', () => {
  const { Fake, rows } = fakeNotification(), n = createComputerNotifier({ Notification: Fake });
  n.notify({ key: 'first', onActivate: () => n.notify({ key: 'second' }) }); rows[0].emit('click');
  assert.equal(n.activeKey(), 'second'); assert.notEqual(rows[1].closed, true);
});

test('probe, native failure and throwing diagnostics never escape or leak native exception content', () => {
  class BadProbe { static isSupported() { throw Error('private probe'); } }
  assert.equal(createComputerNotifier({ Notification: BadProbe }).notify({ key: 'x' }), false);
  const failing = createComputerNotifier({ Notification: fakeNotification({ showThrows: true }).Fake,
    log: () => { throw Error('private diagnostic'); } });
  assert.equal(failing.notify({ key: 'x' }), false); assert.equal(failing.isActive(), false);
  const { Fake, rows } = fakeNotification(), logs = [];
  const n = createComputerNotifier({ Notification: Fake, log: (...args) => logs.push(args) });
  n.notify({ key: 'failed' }); rows[0].emit('failed', Error('private failure'));
  assert.equal(n.isActive(), false); assert.match(JSON.stringify(logs), /native_failed/);
  assert.doesNotMatch(JSON.stringify(logs), /private failure/);
  assert.equal(n.notify({ key: 'retry' }), true);
});

test('scan wait is not silent and all new-task, pause and terminal phases remove obsolete reminders', () => {
  assert.equal(notificationForStatus('scan_required').key, 'scan_required');
  for (const phase of ['resolving', 'launching', 'activating', 'pause_requested', 'resume_pending', 'stopping',
    'partial', 'needs_user', 'blocked', 'stopped', 'uncertain']) assert.equal(CLEAR_STATUSES.has(phase), true, phase);
});

test('actual main notification wiring clears stale tasks, suppresses foreground reminders and never sends input', () => {
  const source = fs.readFileSync(require.resolve('./main'), 'utf8');
  const start = source.indexOf('let computerNotifier = null;'), end = source.indexOf('function publishComputerGeometryDiagnostics(');
  assert(start >= 0 && end > start);
  const { Fake, rows } = fakeNotification(); let focused = false, focuses = 0, flashes = 0;
  const context = vm.createContext({ createComputerNotifier, notificationForStatus, CLEAR_STATUSES,
    Notification: Fake, log() {}, mainWindow: { isDestroyed: () => false, isFocused: () => focused,
      isMinimized: () => false, show() {}, focus() { focuses++; }, flashFrame() { flashes++; } } });
  vm.runInContext(source.slice(start, end), context);
  context.syncComputerNotification('scan_required', '请扫码'); assert.equal(rows.length, 1); assert(flashes > 0);
  context.syncComputerNotification('blocked', 'stop'); rows[0].emit('click'); assert.equal(focuses, 0);
  context.syncComputerNotification('needs_answer', 'choose'); rows[1].emit('click'); rows[1].emit('click');
  assert.equal(focuses, 1);
  context.syncComputerNotification('needs_review', 'review'); focused = true;
  context.syncComputerNotification('needs_review', 'review'); assert.equal(rows[2].closed, true);
  assert.equal(rows.length, 3);
});
