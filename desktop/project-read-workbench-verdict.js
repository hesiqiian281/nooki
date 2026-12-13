'use strict';
const WORKBENCH_WATCHDOG_MS = 130000, WORKBENCH_PROBE_WATCHDOG_MS = 28000;
const FAILURES = ['workbench_watchdog', 'metrics_timeout', 'metrics_protocol_failed', 'owner_disconnected', 'workbench_condition_timeout', 'workbench_failed'];
const NORMAL_ENDINGS = ['window_closed', 'app_quit', 'probe_complete', 'launcher_stopped'];
const CHILD_OUTCOMES = ['body_captured', 'user_denied', 'cancelled', 'released', 'not_started', 'document_changed', 'owner_gone', 'failed', 'incomplete'];
function classifyWorkbenchClose(report) {
  const complete = report?.entry?.busy === false && report?.entry?.evidenceComplete !== false
    && report?.disposed === true && report?.windows === 0 && report?.handlers === 0 && report?.networkAllowed === 0;
  return Object.freeze({ version: 'dev-read-workbench-close-v1', evidenceComplete: complete,
    taskOutcome: complete ? report.entry.outcome || 'not_started' : 'incomplete',
    reason: complete ? 'workbench_closed' : 'workbench_cleanup_unverified', exitCode: complete ? 0 : 3, goalVerified: false });
}
function workbenchFailureCode(error, termination) {
  if (termination === 'watchdog') return 'workbench_watchdog';
  const value = error?.code || error?.message;
  return FAILURES.includes(value) ? value : 'workbench_failed';
}
function classifyWorkbenchRun(report) {
  const cleanup = classifyWorkbenchClose(report), ending = report?.termination;
  const knownEnding = [...NORMAL_ENDINGS, 'watchdog', 'metrics_protocol_failed', 'launcher_disconnected', 'probe_failed'].includes(ending);
  const termination = knownEnding ? ending : 'unknown';
  const rawChild = report?.entry?.outcome;
  const childOutcome = CHILD_OUTCOMES.includes(rawChild) ? rawChild : report?.entry?.phase === 'idle' || !rawChild && cleanup.taskOutcome === 'not_started' ? 'not_started' : 'unknown';
  let reason = cleanup.reason, diagnosticOutcome = cleanup.evidenceComplete ? 'completed' : 'cleanup_unverified';
  let exitCode = cleanup.exitCode;
  if (termination === 'watchdog') {
    reason = 'workbench_watchdog'; diagnosticOutcome = 'watchdog_expired'; exitCode = cleanup.evidenceComplete ? 1 : 3;
  } else if (report?.failureCode != null || report?.passed === false && !Object.hasOwn(report, 'failureCode') || !NORMAL_ENDINGS.includes(termination)) {
    reason = report?.failureCode != null ? workbenchFailureCode({ code: report.failureCode }, termination)
      : termination === 'metrics_protocol_failed' ? 'metrics_protocol_failed' : termination === 'launcher_disconnected' ? 'owner_disconnected' : 'workbench_failed';
    diagnosticOutcome = 'failed'; exitCode = cleanup.evidenceComplete ? 1 : 3;
  }
  return Object.freeze({ version: 'dev-read-workbench-run-v1', termination, diagnosticOutcome, reason, exitCode,
    childOutcome, cleanupEvidenceComplete: cleanup.evidenceComplete,
    deadlineMs: report?.scenario === 'interactive' ? WORKBENCH_WATCHDOG_MS : WORKBENCH_PROBE_WATCHDOG_MS, goalVerified: false });
}
function formatWorkbenchDiagnostic(verdict) {
  const first = verdict.reason === 'workbench_watchdog'
    ? `外层隔离工作台已达到原${verdict.deadlineMs / 1000}秒诊断时限（workbench_watchdog）。`
    : verdict.reason === 'workbench_exit_mismatch' ? '外层进程退出结果与主机结论不一致（workbench_exit_mismatch）。'
    : ['metrics_timeout', 'metrics_protocol_failed'].includes(verdict.reason)
      ? `外层进程见证回执未确认（${verdict.reason}）。` : `外层隔离诊断未正常完成（${verdict.reason}）。`;
  const child = { body_captured: '已捕获本次样例正文', user_denied: '用户已拒绝', not_started: '尚未开始', released: '已释放', cancelled: '已取消' }[verdict.childOutcome] || '未验证';
  return `${first}正文状态：${child}；资源收尾证据：${verdict.cleanupEvidenceComplete ? '完整' : '不完整'}；诊断退出码：${verdict.exitCode}。没有续期或自动重试。`;
}
function workbenchLaunchFailure(verdict, actualExitCode) {
  if (verdict.exitCode !== 0) return verdict;
  return Object.freeze({ ...verdict, diagnosticOutcome: 'failed', reason: 'workbench_exit_mismatch',
    exitCode: actualExitCode === null || actualExitCode === 3 ? 3 : 1 });
}
function isExpectedWorkbenchWatchdog(report, verdict) {
  const expectedChild = { 'watchdog-completed': 'body_captured', 'watchdog-idle': 'not_started' }[report?.scenario];
  return Boolean(expectedChild && report.termination === 'watchdog' && verdict.reason === 'workbench_watchdog'
    && verdict.exitCode === 1 && verdict.cleanupEvidenceComplete === true && verdict.childOutcome === expectedChild);
}
module.exports = { classifyWorkbenchClose, classifyWorkbenchRun, workbenchFailureCode, formatWorkbenchDiagnostic,
  workbenchLaunchFailure, isExpectedWorkbenchWatchdog, WORKBENCH_WATCHDOG_MS, WORKBENCH_PROBE_WATCHDOG_MS };
