'use strict';
// node --test scripts/replay-approval-proof.test.cjs  (真 node: D:/chengku2/node/node.exe)
// Fixtures are shaped after the real approver logs in .runtime-cache/replay-approver-*.log:
// the approve loop writes approver_started, then approved (source win32/uia) or blocked/attempt,
// then post_focus; -ApprovalProof additionally writes approval_confirmed / approval_unconsumed.
const test = require('node:test');
const assert = require('node:assert');

const proof = require('./replay-approval-proof.cjs');

const CONFIGURE = { kind: 'configure', title: '允许应用中的低风险电脑协助', button: '允许并启用自动开始' };
const STEP = { kind: 'step-confirm', title: '额外确认这一步电脑操作？', button: '仅允许这一步', gate: 'type_draft' };

function jsonl(rows) { return rows.map(row => JSON.stringify(row)).join('\n') + '\n'; }
function started(extra) {
  return Object.assign({ ts: '2026-10-24T10:32:17.891Z', action: 'approver_started',
    ownerPid: 42828, allowCount: 3, timeoutSeconds: 240 }, extra || {});
}
function approved(kind, title, button, source, ts) {
  return { ts: ts || '2026-10-24T10:32:18.406Z', action: 'approved', kind, title, button, source: source || 'win32' };
}
function hwndRow(titles, ts) {
  const rows = titles.map(title => ({ className: '#32770', title, visible: true }));
  rows.push({ className: 'Chrome_WidgetWin_1', title: '鲸鱼娘工作台', visible: true });
  return { ts: ts || '2026-10-24T10:32:18.100Z', action: 'hwnd', rows };
}
function postFocus(set, extra) {
  return Object.assign({ ts: '2026-10-24T10:32:18.900Z', action: 'post_focus', tag: 'after-configure',
    set, targetPid: 5732, foregroundPid: set ? 5732 : 22340,
    foregroundTitle: set ? '微信' : 'QQ机器人接入DeepSeek — DeepSeek Harness' }, extra || {});
}

test('real 10-24 shape: box detected and clicked, no confirmation instrumentation', () => {
  const text = jsonl([started(), hwndRow([CONFIGURE.title]), approved('configure', CONFIGURE.title, CONFIGURE.button),
    postFocus(true)]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE] });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.checks));
  assert.deepEqual(verdict.checks.map(check => check.name),
    ['log_present', 'detected:configure', 'clicked:configure', 'consumed:configure', 'confirmed:configure']);
  assert.equal(verdict.summary.approved[0], 'configure|' + CONFIGURE.title + '|win32');
  assert.deepEqual(verdict.warnings.map(row => row.code), [proof.WARNINGS.notInstrumented]);
});

test('proof-enabled approver: click plus dialog-closed confirmation passes clean', () => {
  const text = jsonl([started({ approvalProof: true }), hwndRow([CONFIGURE.title]),
    approved('configure', CONFIGURE.title, CONFIGURE.button),
    { ts: '2026-10-24T10:32:18.650Z', action: 'approval_confirmed', kind: 'configure', title: CONFIGURE.title,
      button: CONFIGURE.button, source: 'win32', waitedMs: 244 },
    postFocus(true)]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE] });
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.warnings, []);
  assert.equal(verdict.summary.confirmed[0], 'configure|' + CONFIGURE.title);
});

test('click delivered but no confirmation row is not an approval', () => {
  const text = jsonl([started({ approvalProof: true }), hwndRow([CONFIGURE.title]),
    approved('configure', CONFIGURE.title, CONFIGURE.button), postFocus(true)]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE] });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, proof.CODES.unconfirmed);
  assert.equal(verdict.checks.find(check => check.name === 'confirmed:configure').ok, false);
});

test('dialog still open after the click fails with the consumed code, not the confirmed one', () => {
  const text = jsonl([started({ approvalProof: true }), hwndRow([CONFIGURE.title]),
    approved('configure', CONFIGURE.title, CONFIGURE.button),
    { ts: '2026-10-24T10:32:21.700Z', action: 'approval_unconsumed', kind: 'configure', title: CONFIGURE.title,
      button: CONFIGURE.button, source: 'win32', waitedMs: 3000,
      reason: 'dialog still present after the click' }]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE] });
  assert.equal(verdict.code, proof.CODES.unconsumed);
  assert.equal(verdict.checks.find(check => check.name === 'consumed:configure').ok, false);
});

test('box never seen fails as not_observed', () => {
  const text = jsonl([started({ approvalProof: true }), hwndRow([]),
    { ts: '2026-10-24T10:32:30.000Z', action: 'heartbeat', tick: 40 }]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE] });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, proof.CODES.notObserved);
});

test('box seen but left unanswered (allowlist mismatch) fails as not_clicked and quotes blocked', () => {
  const text = jsonl([started({ approvalProof: true }), hwndRow(['确认这一步敏感操作？']),
    { ts: '2026-10-24T10:32:19.000Z', action: 'blocked', source: 'hwnd', title: '确认这一步敏感操作？',
      reason: 'dialog not in allowlist; left unanswered' }]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE] });
  assert.equal(verdict.code, proof.CODES.notObserved);

  const text2 = jsonl([started({ approvalProof: true }), hwndRow([CONFIGURE.title]),
    { ts: '2026-10-24T10:32:19.000Z', action: 'blocked', source: 'hwnd', title: CONFIGURE.title,
      reason: 'gate not satisfied for the pending step; left unanswered' }]);
  const verdict2 = proof.judgeText(text2, { required: [CONFIGURE] });
  assert.equal(verdict2.code, proof.CODES.notClicked);
  assert.match(verdict2.checks.find(check => check.name === 'clicked:configure').detail,
    /gate not satisfied for the pending step/);
});

test('a mismatched button label is not an approval of this dialog', () => {
  const text = jsonl([started({ approvalProof: true }), hwndRow([CONFIGURE.title]),
    approved('configure', CONFIGURE.title, '取消'), { ts: 'x', action: 'approval_confirmed',
      kind: 'configure', title: CONFIGURE.title, source: 'win32', waitedMs: 100 }]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE] });
  assert.equal(verdict.code, proof.CODES.notClicked);
});

test('empty or unreadable log fails as log_missing', () => {
  assert.equal(proof.judgeText('', { required: [CONFIGURE] }).code, proof.CODES.logMissing);
  assert.equal(proof.judgeText('not json\n{broken\n', { required: [CONFIGURE] }).code, proof.CODES.logMissing);
});

test('optional dialogs only count when the log mentions them', () => {
  const quiet = jsonl([started({ approvalProof: true }), hwndRow([CONFIGURE.title]),
    approved('configure', CONFIGURE.title, CONFIGURE.button),
    { ts: 'x', action: 'approval_confirmed', kind: 'configure', title: CONFIGURE.title, source: 'win32', waitedMs: 120 }]);
  const withOptional = proof.judgeText(quiet, { required: [CONFIGURE], optional: [STEP] });
  assert.equal(withOptional.ok, true);
  assert.equal(withOptional.checks.some(check => check.name.includes('step-confirm')), false);

  const noisy = jsonl([started({ approvalProof: true }), hwndRow([CONFIGURE.title, STEP.title]),
    approved('configure', CONFIGURE.title, CONFIGURE.button),
    { ts: 'x', action: 'approval_confirmed', kind: 'configure', title: CONFIGURE.title, source: 'win32', waitedMs: 120 },
    approved('step-confirm', STEP.title, STEP.button, 'win32', '2026-10-24T10:32:46.867Z')]);
  const withStep = proof.judgeText(noisy, { required: [CONFIGURE], optional: [STEP] });
  assert.equal(withStep.ok, false);
  assert.equal(withStep.code, proof.CODES.unconfirmed);
  assert.equal(withStep.checks.find(check => check.name === 'clicked:step-confirm').ok, true);
});

test('focus refused after a good approval stays a warning, with the foreground title quoted', () => {
  const text = jsonl([started({ approvalProof: true }), hwndRow([CONFIGURE.title]),
    approved('configure', CONFIGURE.title, CONFIGURE.button),
    { ts: 'x', action: 'approval_confirmed', kind: 'configure', title: CONFIGURE.title, source: 'win32', waitedMs: 120 },
    postFocus(false)]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE] });
  assert.equal(verdict.ok, true);
  const lost = verdict.warnings.find(row => row.code === proof.WARNINGS.focusLost);
  assert.ok(lost, JSON.stringify(verdict.warnings));
  assert.match(lost.detail, /target_pid=5732/);
  assert.match(lost.detail, /DeepSeek Harness/);
});

test('restored focus is not reported as a loss', () => {
  const text = jsonl([started({ approvalProof: true }), hwndRow([CONFIGURE.title]),
    approved('configure', CONFIGURE.title, CONFIGURE.button),
    { ts: 'x', action: 'approval_confirmed', kind: 'configure', title: CONFIGURE.title, source: 'win32', waitedMs: 120 },
    postFocus(false, { restored: true })]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE] });
  assert.deepEqual(verdict.warnings.filter(row => row.code === proof.WARNINGS.focusLost), []);
});

test('requireConfirmation:false keeps a legacy log usable', () => {
  const text = jsonl([started(), hwndRow([CONFIGURE.title]), approved('configure', CONFIGURE.title, CONFIGURE.button)]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE], requireConfirmation: false });
  assert.equal(verdict.ok, true);
});

test('summarize keeps every repeated approval instead of only the first', () => {
  const text = jsonl([started(), hwndRow([CONFIGURE.title]),
    approved('configure', CONFIGURE.title, CONFIGURE.button, 'win32', '2026-10-24T10:28:04.753Z'),
    approved('configure', CONFIGURE.title, CONFIGURE.button, 'win32', '2026-10-24T10:28:09.758Z')]);
  const sum = proof.summarize(proof.parseLog(text).rows);
  assert.equal(sum.approved.length, 2);
  assert.equal(sum.proofEnabled, false);
  assert.equal(sum.allowCount, 3);
});

test('optional dialog refused by policy is a warning, not a failed run (real 10-23 shape)', () => {
  // 0aeb9226fa9c / 48c3ac5aa80a / 36514bb51cc8: configure approved, then the two-entry allowlist left
  // '额外确认这一步电脑操作？' alone on purpose.
  const text = jsonl([started(), hwndRow([CONFIGURE.title]),
    approved('configure', CONFIGURE.title, CONFIGURE.button),
    { ts: '2026-10-23T14:15:20.693Z', action: 'blocked', source: 'hwnd', title: STEP.title,
      reason: 'gate not satisfied for the pending step; left unanswered' }]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE], optional: [STEP] });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.checks));
  assert.deepEqual(verdict.warnings.map(row => row.code).sort(),
    [proof.WARNINGS.leftUnanswered, proof.WARNINGS.notInstrumented].sort());
  assert.equal(verdict.checks.find(check => check.name === 'clicked:step-confirm').ok, true);
});

test('optional dialog whose button was unreachable still fails the run', () => {
  const text = jsonl([started(), hwndRow([CONFIGURE.title, STEP.title]),
    approved('configure', CONFIGURE.title, CONFIGURE.button),
    { ts: 'x', action: 'attempt', title: STEP.title, uiaButtons: [], reason: 'allowlisted dialog found but its button was not reachable' }]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE], optional: [STEP] });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, proof.CODES.notClicked);
});

test('a required dialog refused by the allowlist is still a failed approval', () => {
  const text = jsonl([started(), hwndRow([CONFIGURE.title]),
    { ts: 'x', action: 'blocked', source: 'hwnd', title: CONFIGURE.title, reason: 'dialog not in allowlist; left unanswered' }]);
  const verdict = proof.judgeText(text, { required: [CONFIGURE] });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, proof.CODES.notClicked);
});

test('parseLog tolerates a truncated tail and counts it', () => {
  const parsed = proof.parseLog(jsonl([started(), approved('configure', CONFIGURE.title, CONFIGURE.button)])
    + '{"ts":"2026-10-24T10:32:20');
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.badLines, 1);
  const verdict = proof.judgeText(jsonl([started(), approved('configure', CONFIGURE.title, CONFIGURE.button)]) + '{"x":1', { required: [CONFIGURE] });
  assert.equal(verdict.summary.badLines, 1);
  assert.equal(verdict.ok, true);
});
