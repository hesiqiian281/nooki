'use strict';
// Diagnostic evidence only. No task permits, source paths, body text or business-success verdict.
const fs = require('node:fs'), path = require('node:path');
const SCENARIOS = Object.freeze(['subset','cancel','late','outside','idle-close','confirm-cancel','close-ready']);
const NAME = /^project-read-t2c2-ui-[A-Za-z0-9]{6,32}$/;
const FILES = new Set(['session-summary.json','launcher.json']);
const CODES = new Set(['none','released','cancelled','selection_cancelled','selection_invalid','admission_denied',
  'document_changed','task_changed','clock_invalid','expired','owner_gone','locked','hidden','parent_stopped',
  'owned_copy_read_verified','approval_invalid','approval_required','approval_denied','read_declined','user_rejected','source_unavailable',
  'source_withheld','audit_failed','cleanup_pending','owner_cleanup_failed','owner_close_receipt_missing',
  'owner_spawn_failed','owner_stdin_failed','owner_forced_exit','owner_reply_invalid','owner_reply_limit','owner_stderr_limit']);
const PHASES = new Set(['idle','admitted','picking','selected','selecting','awaiting_confirmation','reading','ready','closed','stopped','failed','cancelled']);
const ENDINGS = new Set(['window_closed','app_quit','watchdog','probe_complete','diagnostic_failed']);
function fail(code) { const e = new Error(code); e.code = code; throw e; }
function integer(n) { return Number.isSafeInteger(n) && n >= 0 ? n : null; }
function code(v) { return CODES.has(v) ? v : 'unknown'; }
function phase(v) { return PHASES.has(v) ? v : 'unknown'; }
function presentOwnedWindow(window, interactive = false) {
  if (typeof interactive !== 'boolean') fail('presentation_invalid');
  if (!interactive) return null; // hidden probes never show, center or focus a window
  if (!window || window.isDestroyed()) fail('window_unavailable');
  window.center(); window.show(); window.focus();
  const visible = window.isVisible() === true;
  if (!visible) fail('interactive_window_not_visible');
  return Object.freeze({ requested: true, visibleAfterShow: visible, focusedAfterShow: window.isFocused() === true });
}
function parseArgs(args) {
  if (!args.length) return Object.freeze({ mode: 'interactive' });
  if (args.length === 1 && args[0] === '--help') return Object.freeze({ mode: 'help' });
  if (args.length === 1 && args[0] === '--probe-all') return Object.freeze({ mode: 'probe-all' });
  if (args[0] === '--probe' && (args.length === 1 || args.length === 2 && SCENARIOS.includes(args[1])))
    return Object.freeze({ mode: 'probe', scenario: args[1] || 'subset' });
  if (args.length === 2 && args[0] === '--report' && NAME.test(args[1])) return Object.freeze({ mode: 'report', stageName: args[1] });
  fail('arguments_invalid');
}
function ownedStage(root, name) {
  if (!NAME.test(name)) fail('stage_invalid');
  const base = path.join(root, '.runtime-cache'), stage = path.join(base, name);
  for (const p of [base, stage]) {
    const s = fs.lstatSync(p);
    if (!s.isDirectory() || s.isSymbolicLink() || fs.realpathSync(p) !== path.join(fs.realpathSync(root), path.relative(root,p))) fail('stage_invalid');
  }
  return stage;
}
function writeRecord(root, name, file, record) {
  if (!FILES.has(file)) fail('record_invalid');
  const bytes = Buffer.from(JSON.stringify(record,null,2)+'\n');
  if (bytes.length > 32768) fail('record_limit');
  const fd = fs.openSync(path.join(ownedStage(root,name),file),'wx');
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function readRecord(root, name, file) {
  if (!FILES.has(file)) fail('record_invalid');
  const target = path.join(ownedStage(root,name),file), before = fs.lstatSync(target);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 32768) fail('record_invalid');
  const fd = fs.openSync(target,'r');
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) fail('record_invalid');
    const bytes = Buffer.alloc(32769), count = fs.readSync(fd,bytes,0,bytes.length,0);
    if (count > 32768) fail('record_limit');
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,count)));
  } finally { fs.closeSync(fd); }
}
function buildSummary({ stageName, scenario, termination, before = {}, after = {}, sourceBefore = {}, sourceAfter = {}, evidence = {}, failed = false, presentation = {} }) {
  if (!NAME.test(stageName) || !['interactive',...SCENARIOS].includes(scenario) || !ENDINGS.has(termination)) fail('summary_invalid');
  const outer = evidence.receipt, close = outer?.closed, receipt = outer?.receipt;
  const parent = receipt?.parent, native = receipt?.native, io = parent?.sourceImport?.io;
  const workers = Array.isArray(close?.nativeWorkers) ? close.nativeWorkers : null;
  const started = after.started === true, pending = sourceAfter.pending === true || after.fileSelectionPending === true;
  const ownerClosed = after.exited === true && after.exitCode === 0 && close?.cleanup === 'complete'
    && close.outstanding === 0 && close.failed === false && outer.inputThreadExited === true && parent?.cleanup === 'complete'
    && parent?.journal?.closed === true && parent.journal.pendingHandles === 0;
  const nativeClosed = workers !== null && workers.every(w => w.exited === true && Number.isSafeInteger(w.pid))
    && (workers.length === 0 ? !native?.started : workers.length === 1 && native?.pid === workers[0].pid
      && native.exited === true && native.exitCode === 0 && native.pending === false
      && native.cleanup === 'complete' && native.lastState?.ownedHandles === 0);
  const cleanupVerified = !pending && after.cleanup === 'complete' && (!started || ownerClosed && nativeClosed);
  const audit = receipt?.audit;
  const auditRecorded = /^[a-f0-9]{64}$/.test(audit?.sha256 || '') && integer(audit?.byteCount) !== null;
  const originalExpiry = integer(receipt?.originalExpiresAtMs), effectiveExpiry = integer(receipt?.effectiveExpiresAtMs);
  const timedOut = termination === 'watchdog', sessionFailed = failed === true || timedOut;
  const presentationComplete = scenario !== 'interactive' || presentation.ready === true && presentation.requested === true && presentation.visibleAfterShow === true;
  return Object.freeze({ schema: 'owned-copy-session-summary-v1', stageName, scenario, termination,
    evidenceKind: scenario === 'interactive' ? 'manual-session-host-evidence' : 'hidden-probe-with-fake-dialogs',
    realUserAcceptance: false, goalVerified: false, productionReady: false, arbitraryUserRootsSupported: false,
    completedAtMs: Date.now(), failed: sessionFailed,
    presentation: { ready: presentation.ready === true, requested: presentation.requested === true,
      showEvents: integer(presentation.showEvents), visibleAfterShow: typeof presentation.visibleAfterShow === 'boolean' ? presentation.visibleAfterShow : null,
      focusedAfterShow: typeof presentation.focusedAfterShow === 'boolean' ? presentation.focusedAfterShow : null },
    beforeClose: { phase: phase(before.phase), reason: code(before.reason), actionsUsed: integer(before.actionsUsed) },
    sourceSelection: { phase: phase(sourceBefore.phase), reason: code(sourceBefore.reason), selectedFiles: integer(sourceBefore.selectedFiles), pendingAfterClose: pending },
    owner: { started, exited: after.exited === true, exitCode: integer(after.exitCode), originalCloseObserved: Boolean(close),
      inputThreadExited: outer?.inputThreadExited === true, registeredWorkers: workers?.length ?? null,
      exitedWorkers: workers?.filter(w=>w.exited === true).length ?? null },
    native: { started: native?.started === true, exited: native?.exited === true, exitCode: integer(native?.exitCode),
      ownedHandles: integer(native?.lastState?.ownedHandles) },
    io: io ? { readBytes: integer(io.readBytes), readCalls: integer(io.readCalls), openAttempts: integer(io.openAttempts),
      readBytesUnknown: io.readBytesUnknown !== false, physicalReadUpperBound: integer(io.physicalReadUpperBound) } : null,
    budget: { originalExpiresAtMs: originalExpiry, effectiveExpiresAtMs: effectiveExpiry,
      deadlineNotExtended: originalExpiry !== null && effectiveExpiry !== null && effectiveExpiry <= originalExpiry,
      originalModelRequests: integer(before.originalBudget?.modelRequestsReserved) },
    audit: auditRecorded ? { recordedSha256: audit.sha256, recordedBytes: audit.byteCount, verifiedByThisReporter: false } : null,
    cleanup: cleanupVerified ? 'complete' : 'pending_or_unverified', cleanupVerified,
    evidenceComplete: !sessionFailed && presentationComplete && cleanupVerified && (!started || auditRecorded && originalExpiry !== null && effectiveExpiry !== null && effectiveExpiry <= originalExpiry) });
}
function validateSummary(value, stageName) {
  if (value?.schema !== 'owned-copy-session-summary-v1' || value.stageName !== stageName || !NAME.test(stageName)
      || !['interactive',...SCENARIOS].includes(value.scenario) || !ENDINGS.has(value.termination)
      || value.productionReady !== false || value.goalVerified !== false || value.realUserAcceptance !== false
      || value.arbitraryUserRootsSupported !== false || typeof value.cleanupVerified !== 'boolean'
      || typeof value.evidenceComplete !== 'boolean' || !['complete','pending_or_unverified'].includes(value.cleanup)
      || value.cleanupVerified !== (value.cleanup === 'complete') || value.evidenceComplete && (!value.cleanupVerified || value.failed !== false)) fail('summary_invalid');
  // Re-project a bounded whitelist; a copied/mutated report is never a permit or a goal verdict.
  return Object.freeze({ stageName, scenario: value.scenario, termination: value.termination,
    cleanup: value.cleanup, cleanupVerified: value.cleanupVerified, evidenceComplete: value.evidenceComplete && value.termination !== 'watchdog'
      && (value.scenario !== 'interactive' || value.presentation?.ready === true && value.presentation?.requested === true && value.presentation?.visibleAfterShow === true),
    presentationVerified: value.scenario === 'interactive' && value.presentation?.ready === true && value.presentation?.requested === true && value.presentation?.visibleAfterShow === true,
    goalVerified: false, realUserAcceptance: false, productionReady: false });
}
module.exports = Object.freeze({ SCENARIOS, presentOwnedWindow, parseArgs, ownedStage, writeRecord, readRecord, buildSummary, validateSummary });
