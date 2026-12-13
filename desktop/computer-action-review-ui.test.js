'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { installComputerActionReviewUI } = require('../ui/computer-action-review-ui');
test('actual HTML and preload expose no workspace approval checkbox, continue button or ACK capability', () => {
  const fs = require('node:fs');
  const html = fs.readFileSync(require.resolve('../ui/index.html'), 'utf8');
  const preload = fs.readFileSync(require.resolve('./preload'), 'utf8');
  assert.doesNotMatch(html, /id="computer-action-review-(ack|continue)"/);
  assert.doesNotMatch(preload, /acknowledgeComputerActionReview/);
});
const tick = () => new Promise(resolve => setImmediate(resolve));
const review = () => ({ sessionId: 'a'.repeat(48), ref: 'b'.repeat(48), action: '输入文本', windowTitle: 'Fixture',
  controlLabel: '<img onerror=unsafe>', sourceLabel: '', proposedText: '完整\n<img onerror=unsafe>' + '文'.repeat(250), expiresAtMs: Date.now() + 30000 });
function evidenceHost({ withChannel = true } = {}) {
  const elements = new Map(), calls = [], toasts = []; let listener, evidenceListener;
  const element = id => {
    if (!elements.has(id)) elements.set(id, { hidden: true, disabled: false, checked: false, value: '', textContent: '',
      listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; } });
    return elements.get(id);
  };
  const api = { computerActionReviewState: () => Promise.resolve({ review: null }),
    onComputerActionReview(fn) { listener = fn; return () => { listener = null; }; },
    acknowledgeComputerActionReview(value) { calls.push(value); return Promise.resolve({ ok: true }); },
    stopComputerAssist: async () => { calls.push('stop'); } };
  if (withChannel) api.onComputerActionReviewEvidence = fn => { evidenceListener = fn; return () => { evidenceListener = null; }; };
  const ui = installComputerActionReviewUI({ api, element, toast: text => toasts.push(text) });
  return { ui, calls, toasts, get: suffix => element('computer-action-review' + suffix),
    emit: value => listener(value), emitEvidence: value => evidenceListener?.(value) };
}

test('cleared review cancel cannot stop a successor task', async () => {
  const h=evidenceHost(); await tick(); h.emit(review()); h.emit(null);
  await h.get('-cancel').listeners.click(); assert.deepEqual(h.calls,[]);
});
const evidence = over => ({ commit: 'save', evidence: { recipient: { grade: 'unreadable', app: '', window: 'w', control: '', password: false },
  body: { grade: 'unreadable', digest: '', bytes: null, units: null, modified: false },
  destination: { grade: 'unreadable', path: null, digest: '', exists: false }, ...over } });
test('a commit step shows the three read-back classes and says "unread" instead of guessing', async () => {
  const h = evidenceHost(); await tick(); h.emit(review()); h.emitEvidence(evidence());
  assert.equal(h.get('-evidence').hidden, false);
  assert.equal(h.get('-evidence-commit').textContent, '保存');
  assert.match(h.get('-evidence-recipient').textContent, /本机未读回/);
  assert.match(h.get('-evidence-body').textContent, /本机未读回/);
  assert.match(h.get('-evidence-destination').textContent, /本机未读回/);
  assert.match(h.get('-evidence-notice').textContent, /读回结果/);
  // The evidence-aware wording replaces the bare C3b1 warning, but never claims
  // that anything was verified.
  assert.doesNotMatch(h.get('-notice').textContent, /未核实收件人、已有输入框全文或保存路径/);
  assert.match(h.get('-notice').textContent, /只在本机弹窗确认一次/);
});
test('verified read-back shows short digests and lengths, never a full hash or a grant', async () => {
  const h = evidenceHost(); await tick(); h.emit(review());
  h.emitEvidence({ commit: 'send', evidence: { recipient: { grade: 'verified', app: 'Notepad++', window: 'new 1 - Notepad++', control: '发送', password: false },
    body: { grade: 'verified', digest: 'a'.repeat(16), bytes: 12, units: 8, modified: true },
    destination: { grade: 'verified', path: 'C:\\out\\note.txt', digest: 'b'.repeat(16), exists: false } } });
  assert.equal(h.get('-evidence-commit').textContent, '发送');
  assert.match(h.get('-evidence-recipient').textContent, /Notepad\+\+/);
  assert.match(h.get('-evidence-body').textContent, /两次读回一致/);
  assert.match(h.get('-evidence-body').textContent, /有未保存修改/);
  assert.match(h.get('-evidence-destination').textContent, /C:\\out\\note\.txt/);
  const flat = [h.get('-evidence-recipient').textContent, h.get('-evidence-body').textContent,
    h.get('-evidence-destination').textContent, h.get('-evidence-notice').textContent].join('\n');
  assert.equal(flat.includes('a'.repeat(64)), false);
  assert.equal(flat.includes('approved'), false); assert.equal(flat.includes('grant'), false);
});
test('a password target never shows a label, and no evidence keeps the exact C3b1 warning', async () => {
  const h = evidenceHost(); await tick(); h.emit(review());
  h.emitEvidence({ commit: 'submit', evidence: { recipient: { grade: 'unreadable', app: '', window: 'w', control: '', password: true },
    body: null, destination: null } });
  assert.match(h.get('-evidence-recipient').textContent, /密码字段/);
  assert.equal(h.get('-evidence-body').textContent, '不适用：这一步不提交正文。');
  assert.equal(h.get('-evidence-destination').textContent, '不适用：这一步不写出文件。');
  // No channel at all: the card is exactly the C3b1 card.
  const bare = evidenceHost({ withChannel: false }); await tick(); bare.emit(review());
  assert.equal(bare.get('-evidence').hidden, true);
  assert.match(bare.get('-notice').textContent, /未核实收件人、已有输入框全文或保存路径/);
  bare.emitEvidence(evidence()); assert.equal(bare.get('-evidence').hidden, true);
});
test('evidence never revives a cleared card, is dropped on a new card, and is unsubscribed on dispose', async () => {
  const h = evidenceHost(); await tick(); h.emit(review()); h.emitEvidence(evidence());
  assert.equal(h.get('-evidence').hidden, false);
  h.emit(null);
  assert.equal(h.get('-evidence').hidden, true); assert.equal(h.get('-evidence-notice').textContent, '');
  h.emitEvidence(evidence()); // late evidence for a cleared card
  assert.equal(h.get('-evidence').hidden, true); assert.equal(h.get('-notice').textContent, '');
  // A new card must not inherit the previous step's evidence.
  h.emit({ ...review(), ref: 'c'.repeat(48) });
  assert.equal(h.get('-evidence').hidden, true);
  assert.match(h.get('-notice').textContent, /未核实收件人、已有输入框全文或保存路径/);
  h.emitEvidence(evidence()); assert.equal(h.get('-evidence').hidden, false);
  h.ui.dispose(); assert.equal(h.get('-evidence').hidden, true);
  h.emitEvidence(evidence()); assert.equal(h.get('-evidence').hidden, true);
});

function host(initial = Promise.resolve({ review: null })) {
  const elements = new Map(), calls = [], toasts = []; let listener, result = Promise.resolve({ ok: true });
  const element = id => {
    if (!elements.has(id)) elements.set(id, { hidden: true, disabled: false, checked: false, value: '', textContent: '',
      listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; } });
    return elements.get(id);
  };
  const api = { computerActionReviewState: () => initial, onComputerActionReview(fn) { listener = fn; return () => { listener = null; }; },
    acknowledgeComputerActionReview(value) { calls.push(value); return result; }, stopComputerAssist: async () => { calls.push('stop'); } };
  const ui = installComputerActionReviewUI({ api, element, toast: text => toasts.push(text) });
  return { ui, calls, toasts, get: suffix => element('computer-action-review' + suffix), emit: value => listener(value), result: value => { result = value; } };
}
test('read-only review preserves literal proposal and has no ACK or continue listeners', async () => {
  const h = host(); await tick(); h.emit(review());
  assert.equal(h.get('-ack').listeners.change, undefined); assert.equal(h.get('-continue').listeners.click, undefined);
  assert.equal(h.get('-text').value, review().proposedText); assert.equal(h.get('-control').textContent, review().controlLabel);
  assert.match(h.get('-notice').textContent, /未核实收件人、已有输入框全文或保存路径/);
  assert.deepEqual(h.calls, []); h.ui.clear();
  assert.equal(h.get('').hidden, true); assert.equal(h.get('-text').value, ''); assert.equal(h.get('-notice').textContent, '');
});
test('unknown body remains explicitly unverified; cancel clears and stops without ACK', async () => {
  const h = host(); await tick(); h.emit({ ...review(), proposedText: null });
  assert.equal(h.get('-text').hidden, true); assert.match(h.get('-notice').textContent, /未核实/);
  await h.get('-cancel').listeners.click(); assert.deepEqual(h.calls, ['stop']); assert.equal(h.get('').hidden, true);
});
test('late initial state cannot resurrect a cleared review; dispose erases body', async () => {
  let resolve; const h = host(new Promise(r => { resolve = r; })); h.emit(review()); h.emit(null);
  resolve({ review: review() }); await tick(); assert.equal(h.get('').hidden, true);
  h.emit(review()); h.ui.dispose(); assert.equal(h.get('-text').value, '');
});

test('reload restores the exact card and evidence from one atomic snapshot', async () => {
  const h = host(Promise.resolve({ ok: true, review: review(), evidence: evidence({
    body: { grade: 'verified', digest: 'a'.repeat(16), bytes: 12, units: 8, modified: false },
  }) }));
  await tick(); assert.equal(h.get('').hidden, false); assert.equal(h.get('-evidence').hidden, false);
  assert.match(h.get('-evidence-body').textContent, /两次读回一致/);
  assert.equal(h.get('-ack').listeners.change, undefined); assert.equal(h.get('-continue').listeners.click, undefined);
  h.ui.dispose();
});

test('a late snapshot cannot attach old evidence to a new card or a disposed interface', async () => {
  for (const change of ['new-card', 'clear', 'dispose']) {
    let resolve; const h = host(new Promise(r => { resolve = r; }));
    h.emit({ ...review(), ref: 'c'.repeat(48) });
    if (change === 'clear') h.emit(null);
    if (change === 'dispose') h.ui.dispose();
    resolve({ ok: true, review: review(), evidence: evidence() }); await tick();
    assert.equal(h.get('-evidence').hidden, true, change);
    assert.equal(h.get('').hidden, change !== 'new-card', change);
  }
});
test('read-only preview never calls the legacy ACK API even across successor cards', async () => {
  const h = host(); await tick(); h.emit(review()); h.emit({ ...review(), ref: 'c'.repeat(48) });
  assert.equal(h.calls.length, 0); assert.equal(h.get('').hidden, false);
  await h.get('-cancel').listeners.click(); assert.deepEqual(h.calls, ['stop']);
  assert.equal(h.get('').hidden, true);
});
