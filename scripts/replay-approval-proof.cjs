#!/usr/bin/env node
'use strict';
// replay-approval-proof.cjs - decides whether a native consent box was really answered.
//
// Why the approver log is the evidence, not the click: the box that deps.confirm(...) awaits is
// desktop/main.js:896-916 -> dialog.showMessageBox(mainWindow, {...}). On Windows that is a TaskDialog
// (#32770 owning real Button child HWNDs), i.e. a native window outside the renderer DOM, so no
// Runtime.evaluate can touch it and no DOM snapshot can prove it closed. The only durable trace is the
// approver's own line order (scripts/replay-native.ps1, -Action approve):
//   detected     an hwnd/blocked/approved row names the box title  -> the card was really drawn
//     -> approved    a click was delivered (UIA InvokePattern or win32 BM_CLICK on the button HWND)
//       -> approval_confirmed  the #32770 of that title is gone within -ConfirmMs  -> the promise settled
// A delivered click is not an approval: ClickButton posts WM_COMMAND/BM_CLICK and returns success even
// when the dialog stays open (that is what "clicked but unconsumed" means below).
//
// The post_focus rows are reported as warnings: answering the box hands activation back to its owner
// (the app), and desktop/computer-confirm-action.js:66-74 refuses the next guarded frame unless the
// allowlisted target is foreground, which is how runs 70bb7bc15b91 / b88723acde69 died after a
// successful approval. Failing the run for it would be wrong (the approval itself worked); hiding it
// would lose the actual cause of the following pause.

const CODES = {
  logMissing: 'approval_log_missing',
  notObserved: 'approval_not_observed',
  notClicked: 'approval_not_clicked',
  unconsumed: 'approval_unconsumed',
  unconfirmed: 'approval_unconfirmed'
};

const WARNINGS = {
  focusLost: 'target_focus_not_restored',
  notInstrumented: 'confirmation_not_instrumented',
  leftUnanswered: 'optional_dialog_left_unanswered'
};

function parseLog(text) {
  const rows = [];
  let badLines = 0;
  const source = String(text == null ? '' : text);
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed[0] !== '{') { badLines += 1; continue; }
    let row = null;
    try { row = JSON.parse(trimmed); } catch { badLines += 1; continue; }
    if (!row || typeof row !== 'object' || !row.action) { badLines += 1; continue; }
    rows.push(row);
  }
  return { rows, badLines };
}

function titleOf(row) { return String((row && row.title) || ''); }
function kindOf(row) { return String((row && row.kind) || ''); }

// detected/approved/... are per-dialog facts; a title may legitimately appear twice
// (b88723acde69 answered configure at 10:32:18 and the box lined up a second time 5 s later,
// 70bb7bc15b91), so every list keeps all occurrences and the judge only asks "at least one".
function summarize(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const out = {
    started: null, proofEnabled: false, timeoutSeconds: 0, allowCount: 0,
    detected: [], approved: [], blocked: [], attempts: [], confirmed: [], unconsumed: [],
    uiaUnavailable: [], postFocus: [], errors: [], badHwndRows: 0
  };
  for (const row of list) {
    const action = String(row.action || '');
    if (action === 'approver_started') {
      out.started = row;
      out.proofEnabled = row.approvalProof === true;
      out.timeoutSeconds = Number(row.timeoutSeconds) || 0;
      out.allowCount = Number(row.allowCount) || 0;
    } else if (action === 'hwnd') {
      for (const entry of Array.isArray(row.rows) ? row.rows : []) {
        const className = String((entry && entry.className) || '');
        if (className !== '#32770') continue;
        out.detected.push({ title: titleOf(entry), className, at: String(row.ts || '') });
      }
    } else if (action === 'approved') {
      out.approved.push({ kind: kindOf(row), title: titleOf(row), button: String(row.button || ''),
        source: String(row.source || ''), at: String(row.ts || '') });
      out.detected.push({ title: titleOf(row), className: '#32770', at: String(row.ts || '') });
    } else if (action === 'blocked') {
      out.blocked.push({ kind: kindOf(row), title: titleOf(row), reason: String(row.reason || ''), at: String(row.ts || '') });
      out.detected.push({ title: titleOf(row), className: '#32770', at: String(row.ts || '') });
    } else if (action === 'attempt') {
      out.attempts.push({ kind: kindOf(row), title: titleOf(row), reason: String(row.reason || ''), at: String(row.ts || '') });
      out.detected.push({ title: titleOf(row), className: '#32770', at: String(row.ts || '') });
    } else if (action === 'approval_confirmed') {
      out.confirmed.push({ kind: kindOf(row), title: titleOf(row), button: String(row.button || ''),
        source: String(row.source || ''), waitedMs: Number(row.waitedMs) || 0, at: String(row.ts || '') });
    } else if (action === 'approval_unconsumed') {
      out.unconsumed.push({ kind: kindOf(row), title: titleOf(row), button: String(row.button || ''),
        source: String(row.source || ''), waitedMs: Number(row.waitedMs) || 0, at: String(row.ts || '') });
    } else if (action === 'uia_unavailable') {
      out.uiaUnavailable.push({ title: titleOf(row), reason: String(row.reason || ''), at: String(row.ts || '') });
    } else if (action === 'post_focus') {
      out.postFocus.push({ tag: String(row.tag || ''), set: row.set === true, restored: row.restored === true,
        tries: Number(row.tries) || 0, skipped: String(row.skipped || ''),
        targetPid: Number(row.targetPid) || 0, foregroundPid: Number(row.foregroundPid) || 0,
        foregroundTitle: String(row.foregroundTitle || ''), at: String(row.ts || '') });
    } else if (action === 'error') {
      out.errors.push({ reason: String(row.reason || ''), at: String(row.ts || '') });
    }
  }
  return out;
}

// "required" and "optional" differ in two ways. A required dialog must have appeared in the log, while an
// optional one is judged only when it did appear (a scenario that never reaches a typing step legitimately
// produces no step-confirm box). And a box the approver deliberately left alone is a policy refusal, not a
// failure, for an optional dialog: 0aeb9226fa9c / 48c3ac5aa80a / 36514bb51cc8 logged
// "dialog not in allowlist; left unanswered" for '额外确认这一步电脑操作？' while configure was approved --
// the two-entry allowlist of 2026-10-23 did exactly what it was told. A click that was attempted and did not
// reach the button stays a failure either way, as does a box that stayed open after a click.
function normalizeExpectation(expectation) {
  const input = expectation && typeof expectation === 'object' ? expectation : {};
  const normalize = value => (Array.isArray(value) ? value : [])
    .filter(item => item && item.title)
    .map(item => ({
      kind: String(item.kind || ''),
      title: String(item.title),
      button: item.button == null ? '' : String(item.button)
    }));
  return {
    required: normalize(input.required).map(item => Object.assign(item, { required: true })),
    optional: normalize(input.optional).map(item => Object.assign(item, { required: false })),
    requireConfirmation: input.requireConfirmation !== false
  };
}

// A row matches when the kind is named (the same title can serve two flows) or the title is equal.
function matches(row, want) {
  if (!row) return false;
  if (want.kind && row.kind === want.kind) return true;
  return Boolean(want.title) && row.title === want.title;
}

function mentioned(sum, want) {
  const hits = sum.detected.concat(sum.approved, sum.blocked, sum.attempts, sum.confirmed, sum.unconsumed);
  return hits.some(row => matches(row, want));
}

function judgeText(text, expectation) {
  const parsed = parseLog(text);
  return judge(parsed.rows, expectation, { badLines: parsed.badLines, bytes: String(text == null ? '' : text).length });
}

function judge(rows, expectation, meta) {
  const sum = summarize(rows);
  const expect = normalizeExpectation(expectation);
  const facts = meta || {};
  const checks = [];
  const warnings = [];
  const result = (ok, code, extra) => Object.assign({
    ok, code: ok ? '' : code, checks, warnings,
    summary: {
      started: Boolean(sum.started), proofEnabled: sum.proofEnabled, rows: Array.isArray(rows) ? rows.length : 0,
      badLines: Number(facts.badLines) || 0, detected: sum.detected.map(row => row.title),
      approved: sum.approved.map(row => row.kind + '|' + row.title + '|' + row.source),
      blocked: sum.blocked.map(row => row.title + '|' + row.reason),
      attempts: sum.attempts.map(row => row.title + '|' + row.reason),
      confirmed: sum.confirmed.map(row => row.kind + '|' + row.title),
      unconsumed: sum.unconsumed.map(row => row.kind + '|' + row.title),
      postFocus: sum.postFocus.map(row => row.tag + '|set=' + (row.set ? '1' : '0') + '|restored=' + (row.restored ? '1' : '0'))
    }
  }, extra || {});

  if (!Array.isArray(rows) || rows.length === 0) {
    checks.push({ name: 'log_present', ok: false, detail: 'approver log has no readable rows' });
    return result(false, CODES.logMissing);
  }
  checks.push({ name: 'log_present', ok: true, detail: 'rows=' + rows.length + ' bad_lines=' + (Number(facts.badLines) || 0)
    + ' started=' + (sum.started ? 'yes' : 'no') + ' allow_count=' + sum.allowCount });
  const errored = sum.errors.length ? sum.errors[0].reason : '';
  if (errored) warnings.push({ code: 'approver_error', detail: errored });

  const requireConfirmation = expect.requireConfirmation && sum.proofEnabled;
  if (!sum.proofEnabled) {
    warnings.push({ code: WARNINGS.notInstrumented,
      detail: 'approver ran without -ApprovalProof: no approval_confirmed row can exist, only the click is verified' });
  }

  const wanted = [];
  for (const want of expect.required) wanted.push(want);
  for (const want of expect.optional) if (mentioned(sum, want)) wanted.push(want);

  let code = '';
  for (const want of wanted) {
    const label = want.kind || want.title;
    const observed = mentioned(sum, want);
    const approved = sum.approved.filter(row => matches(row, want));
    const unconsumed = sum.unconsumed.filter(row => matches(row, want));
    const confirmed = sum.confirmed.filter(row => matches(row, want));
    const buttonOk = approved.length > 0 && (!want.button || approved[0].button === want.button);

    checks.push({ name: 'detected:' + label, ok: observed,
      detail: observed ? 'title=' + want.title : 'no hwnd/blocked/approved row names "' + want.title + '"' });
    if (!observed) { code = code || CODES.notObserved; continue; }

    const clickDetail = approved.length
      ? 'source=' + approved[0].source + ' button=' + approved[0].button + ' clicks=' + approved.length
      : 'blocked=' + (sum.blocked.length ? sum.blocked.map(row => row.reason).join(';') : '-')
        + ' attempts=' + (sum.attempts.length ? sum.attempts.map(row => row.reason).join(';') : '-');
    // An optional dialog the approver refused by policy (allowlist or gate) is the designed outcome.
    // An attempted-but-unreachable button is not: that is the approver failing at its one job.
    const policyRefusal = !want.required
      && sum.blocked.some(row => matches(row, want))
      && !sum.attempts.some(row => matches(row, want));
    checks.push({ name: 'clicked:' + label, ok: buttonOk || policyRefusal,
      detail: policyRefusal ? 'optional dialog left unanswered by policy: ' + clickDetail : clickDetail });
    if (policyRefusal) {
      warnings.push({ code: WARNINGS.leftUnanswered, detail: 'title=' + want.title + ' ' + clickDetail });
      continue;
    }
    if (!buttonOk) { code = code || CODES.notClicked; continue; }

    checks.push({ name: 'consumed:' + label, ok: unconsumed.length === 0,
      detail: unconsumed.length ? 'dialog still open ' + unconsumed[0].waitedMs + 'ms after the click' : 'no approval_unconsumed row' });
    if (unconsumed.length) { code = code || CODES.unconsumed; continue; }

    if (!requireConfirmation) {
      checks.push({ name: 'confirmed:' + label, ok: true, detail: 'not instrumented' });
      continue;
    }
    checks.push({ name: 'confirmed:' + label, ok: confirmed.length > 0,
      detail: confirmed.length ? 'waited_ms=' + confirmed[0].waitedMs : 'no approval_confirmed row for "' + want.title + '"' });
    if (confirmed.length === 0) code = code || CODES.unconfirmed;
  }

  // The approval can be perfect and the run still starves, because the host only proceeds when the
  // allowlisted target is foreground. Report that instead of letting the next pause look unexplained.
  for (const row of sum.postFocus) {
    // set=false only says SetForegroundWindow() returned false; a run where the target already owns the
    // foreground (d4b1694994c4: foregroundPid == targetPid) never lost it.
    if (row.set || row.restored || row.skipped) continue;
    if (Number(row.foregroundPid) === Number(row.targetPid)) continue;
    warnings.push({ code: WARNINGS.focusLost, detail: 'tag=' + row.tag + ' target_pid=' + row.targetPid
      + ' foreground=' + row.foregroundPid + ' "' + row.foregroundTitle + '"' });
  }

  if (code) return result(false, code);
  if (wanted.length === 0) warnings.push({ code: 'nothing_expected', detail: 'no dialog was expected for this run' });
  return result(true, '');
}

module.exports = { CODES, WARNINGS, parseLog, summarize, judge, judgeText };

// Read-only inspection: node scripts/replay-approval-proof.cjs <approver.log> [--kind <kind>] [--no-confirm]
if (require.main === module) {
  const fs = require('node:fs');
  const argv = process.argv.slice(2);
  const file = argv.find(item => item && item[0] !== '-') || '';
  const kindAt = argv.indexOf('--kind');
  const kind = kindAt >= 0 ? String(argv[kindAt + 1] || '') : '';
  const titleAt = argv.indexOf('--title');
  const title = titleAt >= 0 ? String(argv[titleAt + 1] || '') : '';
  if (!file) {
    console.error('usage: node scripts/replay-approval-proof.cjs <approver.log> [--kind <kind>] [--title <dialog title>] [--no-confirm]');
    process.exit(64);
  }
  const text = fs.readFileSync(file, 'utf8');
  const expectation = {
    required: title || kind ? [{ kind, title }] : [],
    requireConfirmation: argv.indexOf('--no-confirm') < 0
  };
  const verdict = judgeText(text, expectation);
  console.log(JSON.stringify(verdict, null, 2));
  process.exit(verdict.ok ? 0 : 1);
}
