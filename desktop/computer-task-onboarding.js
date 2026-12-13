'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const { normalizeComputerTaskRequest } = require('./computer-task-protocol');
const { normalizeRecipient } = require('./computer-authorization-policy');
const { sameAppIdentity } = require('./windows-app-identity');
const { waitForComputerPreparation, isComputerPreparationStop } = require('./computer-task-preparation');
const refValid = value => typeof value === 'string' && /^[a-f0-9]{48}$/.test(value);
const failure = (code, error) => ({ ok: false, code, error, ...(code === 'cancelled' ? { cancelled: true } : {}) });

// Literal suggestions, not semantic inference, permission, or executable lookup.
// Quoted task content is excluded; a longer overlapping name wins (QQ音乐 != QQ).
function matchTaskApplications(task, rows) {
  const text = task.replace(/"[^"\n]*"|'[^'\n]*'|“[^”\n]*”|「[^」\n]*」/g, ' ').normalize('NFC').toLowerCase();
  const hits = [];
  for (const row of rows) {
    const aliases = [...new Set([row.name, ...(row.aliases || [])].filter(value => typeof value === 'string' && value.trim().length >= 2))];
    for (const value of aliases) {
      const name = value.trim().normalize('NFC').toLowerCase();
      let from = 0, index;
      while ((index = text.indexOf(name, from)) !== -1) {
        const end = index + name.length; from = end;
        if ((/^[a-z0-9]/.test(name) && /[a-z0-9]/.test(text[index - 1] || ''))
            || (/[a-z0-9]$/.test(name) && /[a-z0-9]/.test(text[end] || ''))) continue;
        hits.push({ row, index, end });
      }
    }
  }
  return rows.filter(row => hits.some(hit => hit.row === row && !hits.some(other => other.index <= hit.index && other.end >= hit.end
    && other.end - other.index > hit.end - hit.index)));
}

// 准备阶段（发现/选窗/授权确认）的独立预算：不占用任务时限。到点仍未完成即取消；
// 完成后任务从执行那一刻起拿到完整的 maxDurationSeconds。
const ONBOARDING_BUDGET_MS = 5 * 60 * 1000;

// Offer ordering only: rows whose alias/name/window title literally appears in the task
// come first, so the user is not hunting through unrelated programs. Auto-route keeps
// using the strict matchTaskApplications; ranking never binds or authorizes anything.
function rankTaskApplications(task, rows) {
  const text = task.replace(/"[^"\n]*"|'[^'\n]*'|“[^”\n]*”|「[^」\n]*」/g, ' ').normalize('NFC').toLowerCase();
  const score = row => {
    let best = 0;
    for (const value of [...(row.aliases || []), row.name, row.windowTitle]) {
      if (typeof value !== 'string' || value.trim().length < 2) continue;
      const name = value.trim().normalize('NFC').toLowerCase();
      if (name && text.includes(name)) best = Math.max(best, value === row.name || (row.aliases || []).includes(value) ? 2 : 1);
    }
    return best;
  };
  return rows.map((row, index) => ({ row, index, score: score(row) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(entry => entry.row);
}

function createComputerTaskOnboarding(deps) {
  const now = deps.now || Date.now, setTimer = deps.preparationClock?.setTimer || setTimeout,
    clearTimer = deps.preparationClock?.clearTimer || clearTimeout;
  let active = null;
  // Includes cancel-before-start tombstones. Never evict and revive an old ID.
  const retired = new Set();
  function current(run) { return active === run && !run.controller.signal.aborted && !deps.unavailable()
    && now() < run.expiresAtMs && deps.readPolicy().revision === run.policyRevision; }
  function finish(run, abort = true) {
    clearTimer(run.timer); if (abort) run.controller.abort();
    if (active === run) active = null; deps.onSettled?.();
  }
  function arm(run, deadline = run.expiresAtMs) {
    clearTimer(run.timer);
    run.timer = setTimer(() => { if (active !== run) return;
      run.controller.abort(); deps.cancelConfiguration?.(); finish(run);
      deps.publish('expired', '任务准备或目标提问已到准备预算（5 分钟）；没有自动续接，请重新发送任务。');
    }, Math.max(1, deadline - now())); run.timer?.unref?.();
  }
  function cancel(requestId) {
    if (requestId !== undefined && !refValid(requestId)) return failure('invalid_request', '取消标识无效。');
    if (requestId && !retired.has(requestId)) {
      if (retired.size >= 4096) return failure('capacity', '任务准备标识额度已用完，请重新启动应用。');
      retired.add(requestId);
    }
    const run = active;
    if (run && (!requestId || run.requestId === requestId)) { run.controller.abort(); deps.cancelConfiguration?.(); finish(run); }
    return { ok: true };
  }
  async function wait(run, operation) {
    return waitForComputerPreparation(operation, { ...deps.preparationClock, now, controller: run.controller,
      expiresAtMs: run.expiresAtMs, current: () => current(run) });
  }
  async function recipientCurrent(run) {
    const recipient = normalizeRecipient(await wait(run, signal => deps.modelStatus(signal)));
    return current(run) && recipient?.revision === run.recipient.revision;
  }
  async function handoff(run, apps) {
    if (!(await recipientCurrent(run))) return failure('scope_changed', '模型或任务范围变化，没有继续执行。');
    if (!apps.length || !deps.enabled()) return failure('not_ready', '没有有效应用权限，任务未执行。');
    // 准备阶段有独立预算：任务时限从执行开始那一刻全额起算，不再扣除准备耗时。
    const continuation = Object.freeze({ requestId: run.requestId,
      expiresAtMs: now() + run.request.maxDurationSeconds * 1000,
      appIds: Object.freeze(apps.map(row => row.id)), policyRevision: run.policyRevision,
      recipientRevision: run.recipient.revision, controller: run.controller });
    finish(run, false); // No asynchronous gap: execution claims its slot immediately.
    return deps.executePrepared(run.request, continuation);
  }
  function question(run, rows, incomplete) {
    const questionRef = crypto.randomBytes(24).toString('hex');
    run.question = { ref: questionRef, expiresAtMs: Math.min(run.expiresAtMs, now() + 30000,
      ...rows.filter(row => row.requiresAuthorization).map(row => row.expiresAtMs)),
      options: new Map(rows.map(row => [row.ref, row])) };
    arm(run, run.question.expiresAtMs);
    deps.publish('needs_permission', '请在操控电脑工作区选择实际应用；准备阶段有独立预算，不占用任务时长。');
    return { ok: false, code: 'preparation_question', question: { ref: questionRef, requestId: run.requestId,
      expiresAtMs: run.question.expiresAtMs, incomplete,
      message: incomplete ? '应用目录未完整读取，请明确选择实际应用。没有可靠路径可取消并手动登记；不会猜路径。'
        : '请核对这次任务的实际应用。需要新增权限时会弹本机确认；同意后任务从执行那一刻全额计时（准备阶段不占任务时长），不重发任务。',
      choices: rows.map(row => ({ ref: row.ref, name: row.name, windowTitle: row.windowTitle,
        kind: row.kind, requiresAuthorization: row.requiresAuthorization })) } };
  }
  async function prepare(raw) {
    if (!raw || Object.keys(raw).some(key => !['requestId', 'request'].includes(key)) || !refValid(raw.requestId))
      return failure('invalid_request', '任务准备格式无效。');
    const normalized = normalizeComputerTaskRequest(raw.request);
    if (!normalized.ok || normalized.request.resource || normalized.request.choiceRef)
      return normalized.ok ? failure('invalid_request', '此入口只准备普通应用任务。') : normalized;
    if (retired.has(raw.requestId)) return failure('expired_preparation', '任务标识已使用或取消，不能重放。');
    if (retired.size >= 4096) return failure('capacity', '任务准备标识额度已用完，请重新启动应用。');
    retired.add(raw.requestId);
    if (active || deps.entryBusy() || deps.busy() || deps.unavailable()) return failure('busy', '已有任务或授权正在处理，或应用不可用。');
    const request = normalized.request, run = { requestId: raw.requestId, request, controller: new AbortController(),
      // 这个 deadline 是准备阶段独立预算（发现/选窗/授权确认），不占任务时长；
      // 任务时长在 handoff 时从执行那一刻全额重新起算。
      expiresAtMs: now() + ONBOARDING_BUDGET_MS,
      policyRevision: deps.readPolicy().revision, question: null };
    active = run; arm(run); deps.onConfigurationStarted?.();
    try {
      run.recipient = normalizeRecipient(await wait(run, signal => deps.modelStatus(signal)));
      if (!run.recipient) return failure('model_unconfigured', '请先配置视觉模型与截图接收方；普通聊天在线不代表电脑协助可用。');
      deps.publish('resolving', '正在按任务核对本机应用；尚未启动或读取画面。');
      const discovered = await wait(run, () => deps.discover(run));
      if (!discovered?.ok) return discovered;
      if (!(await recipientCurrent(run))) return failure('scope_changed', '截图接收方或任务范围变化，没有继续。');
      const policy = deps.readPolicy(), approved = deps.enabled() && policy.recipientRevision === run.recipient.revision ? policy.apps : [];
      const rows = [], seen = new Set();
      for (const candidate of discovered.candidates) {
        const privateRow = deps.candidate(candidate.ref);
        if (!privateRow) continue;
        const imagePath = privateRow.identity?.imagePath || privateRow.catalog?.imagePath;
        const existing = approved.find(app => privateRow.identity ? sameAppIdentity(app, privateRow.identity, false)
          : app.imagePath.toLowerCase() === imagePath.toLowerCase());
        const key = existing ? existing.id : imagePath.toLowerCase();
        if (seen.has(key)) continue; seen.add(key);
        const authorized = Boolean(existing && (candidate.kind === 'running' || existing.launch));
        // 窗口标题是用户真正会说的名字（注册名可能是 exe 名 Weixin，而任务里写的是微信），
        // 所以它只参与「字面命中」这一步：能不能自动续跑仍由 requiresAuthorization 决定。
        const titleAlias = candidate.kind === 'running' && typeof candidate.windowTitle === 'string'
          ? [candidate.windowTitle] : [];
        rows.push({ ...candidate, app: authorized ? existing : null, imagePath,
          aliases: [...(existing?.aliases || []), path.win32.basename(imagePath, '.exe'), ...titleAlias],
          requiresAuthorization: !authorized, expiresAtMs: privateRow.expires });
      }
      for (const app of approved) {
        if (seen.has(app.id)) continue;
        // Approved-only entries still require fresh native identity before input.
        if (!app.launch) continue;
        rows.push({ ref: crypto.randomBytes(24).toString('hex'), name: app.name, aliases: app.aliases,
          windowTitle: '已批准应用；执行前重新核验', kind: 'approved', app, requiresAuthorization: false });
      }
      const matched = matchTaskApplications(request.task, rows);
      // No fallback to an unrelated sole approved app. Catalog ambiguity/partial
      // scans always ask; only explicit unique approved literal names auto-route.
      if (!discovered.installedUnavailable && matched.length && matched.length <= 2
          && matched.every(row => !row.requiresAuthorization)) return await handoff(run, matched.map(row => row.app));
      // 任务里点名的应用排最前：matched 为空时（别名不一致）用户也能一眼看到可能的目标。
      const offered = rankTaskApplications(request.task, matched.length ? matched : rows);
      if (!offered.length) return failure('target_not_found', '没有可靠应用候选，请先手动登记 GUI exe；没有猜测路径或启动命令。');
      return question(run, offered, discovered.installedUnavailable === true);
    } catch (error) {
      if (!isComputerPreparationStop(error)) throw error;
      return failure(now() >= run.expiresAtMs ? 'time_limit' : 'cancelled', '任务准备已停止或到准备预算，没有自动重发；重新发送即重新准备。');
    } finally { if (active === run && !run.question) finish(run); }
  }
  async function answer(raw) {
    if (!raw || Object.keys(raw).some(key => !['requestId', 'questionRef', 'candidateRef', 'task', 'allowLaunch'].includes(key))
        || !refValid(raw.requestId) || !refValid(raw.questionRef) || !refValid(raw.candidateRef)
        || typeof raw.task !== 'string' || raw.task.length > 1000 || typeof raw.allowLaunch !== 'boolean')
      return failure('invalid_request', '目标答复格式无效。');
    const run = active, asked = run?.question;
    if (!run || !asked || raw.requestId !== run.requestId || asked.ref !== raw.questionRef)
      return failure('expired_preparation', '旧问题已失效，不能用于新任务。');
    run.question = null; arm(run); // Consume before any async confirmation.
    try {
      const option = asked.options.get(raw.candidateRef);
      if (!current(run) || now() >= asked.expiresAtMs || raw.task.trim() !== run.request.task || !option)
        return failure('expired_preparation', '任务内容、目标、权限或提问期限变化，没有续接。');
      if (!(await recipientCurrent(run))) return failure('scope_changed', '截图接收方变化，没有批准或继续。');
      let application = option.app;
      if (option.requiresAuthorization) {
        if (option.kind === 'installed' && !raw.allowLaunch) return failure('launch_not_allowed', '未明确同意启动，任务已结束，没有登记或执行。');
        const configured = await wait(run, () => deps.configure(option.ref, { allowLaunch: raw.allowLaunch, alias: '' }, run));
        if (!configured?.ok) return configured;
        // Only the synchronous approval of this exact candidate can move the
        // policy revision. An arbitrary preferences update cannot renew scope.
        const policy = deps.readPolicy();
        application = policy.apps.find(app => sameAppIdentity(app, run.approvedIdentity, false));
        if (!application || policy.recipientRevision !== run.recipient.revision || !current(run))
          return failure('scope_changed', '本次实际应用批准未核验，没有继续。');
      } else if (raw.allowLaunch) return failure('invalid_request', '旧权限不能通过答复隐式扩大启动范围。');
      return await handoff(run, [application]);
    } catch (error) {
      if (!isComputerPreparationStop(error)) throw error;
      return failure(now() >= run.expiresAtMs ? 'time_limit' : 'cancelled', '任务准备已停止或到准备预算，迟到答复不会执行。');
    } finally { if (active === run) finish(run); }
  }
  return Object.freeze({ prepare, answer, cancel, isBusy: () => Boolean(active),
    owns: run => active === run && current(run) });
}
module.exports = { createComputerTaskOnboarding, matchTaskApplications, rankTaskApplications, ONBOARDING_BUDGET_MS };
