'use strict';
const crypto = require('node:crypto');
const INPUT = new Set(['computer_invoke_element', 'computer_set_text', 'computer_transfer_text', 'computer_click',
  'computer_double_click', 'computer_scroll', 'computer_drag', 'computer_type_text', 'computer_hotkey']);
const READ = new Set(['computer_inspect_ui', 'computer_screenshot', 'computer_wait',
  'computer_wait_for', 'computer_zoom']);
const TOKEN = /^[a-f0-9]{48}$/;
// Only a whole-text write leaves a draft the user can still see and decide about. A later
// hotkey could be Enter, which is a send this ledger cannot tell apart, so it voids the claim.
const DRAFT_WRITE = new Set(['computer_type_text']);
// Waiting for something to happen is not looking at it: only these three return a new picture or a
// fresh field snapshot. computer_wait / computer_wait_for in READ prove nothing about the draft.
const DRAFT_READ = new Set(['computer_inspect_ui', 'computer_screenshot', 'computer_zoom']);
// The only thing this ledger learns about the target of a text write is its structural control
// type, which the host already puts on the delivered input itself (computer-tool-router.js:572-576:
// hit.control_type = targetMetadata.controlType, never a label and never the text). Document and
// RichEdit are the body of Notepad/Word - the same pair computer-tool-request.js:820 mints
// allowDocumentText from - and Edit is a plain input box such as WeChat's message draft. A missing
// or unknown hit receipt stays unclassified, so a permission is never read as a write.
function draftTargetKind(hit) {
  const control = hit && typeof hit === 'object' ? hit.control_type : null;
  if (control === 'ControlType.Document' || control === 'ControlType.RichEdit') return 'document';
  return control === 'ControlType.Edit' ? 'input' : 'unknown';
}
// No task, title, argument, field text, image or model assertion is kept in this ledger.
function createComputerGoalEvidence({ sessionId, expiresAtMs, now = Date.now }) {
  if (!TOKEN.test(sessionId) || !Number.isFinite(expiresAtMs)) throw Error('invalid_evidence_scope');
  const facts = new Map(), requests = new Set(), targetKind = new Map(); let uncertain = false;
  function record(request, result, generation) {
    if (request?.runId !== sessionId || !TOKEN.test(request.requestId) || requests.has(request.requestId)
        || request.generation !== generation || !Number.isInteger(generation) || generation < 0
        || now() >= expiresAtMs || facts.size >= 160 || !result || typeof result.ok !== 'boolean') return null;
    if (result.uncertain === true || result.status === 'uncertain') { uncertain = true; return null; }
    if (!result.ok || result.status === 'paused') return null;
    const tool = request.toolName;
    const kind = INPUT.has(tool) ? 'input_delivered' : READ.has(tool) ? 'observation_available'
      : tool === 'computer_ask_user' && result.status === 'answered' ? 'information_answered'
      : tool === 'computer_switch_app' ? 'scope_changed' : null;
    if (!kind) return null;
    const capturedAtMs = now();
    // Two different windows, and confusing them broke a live run. This one is the receipt the
    // engine holds as proof a step really happened: engine/core/computer_task_state.py:172 refuses
    // any receipt whose window is wider than 60s, so the host may never hand out a longer one.
    const receiptExpiresAtMs = Math.min(expiresAtMs, capturedAtMs + 60000);
    const fact = Object.freeze({ version: 1, source: 'electron-main', ref: crypto.randomBytes(24).toString('hex'),
      tool, kind, generation, capturedAtMs, expiresAtMs: receiptExpiresAtMs });
    requests.add(request.requestId); facts.set(fact.ref, fact);
    // Kept beside the frozen receipt, not inside it: the engine echoes every receipt key back and
    // finish() compares them key for key, so widening the receipt shape would be a contract change.
    if (DRAFT_WRITE.has(tool)) targetKind.set(fact.ref, draftTargetKind(result.hit));
    // 投递后引擎自动补拍：the router recaptures right after every delivered input and returns that
    // frame inside the same tool result ({ status: 'input_sent', observation } -
    // computer-tool-router.js 450-451 / 567-577), so it never becomes a tool_result of its own and
    // draftReads could only ever be filled by a model that chose to look again - which is why a
    // written draft never closed out. This receipt has the same shape as a DRAFT_READ one but is
    // flagged auto, so a log reader sees nobody asked for this read. Only the arrival of the frame
    // is kept: the picture is dropped here, and no field text is read, compared or inferred.
    if (DRAFT_WRITE.has(tool) && typeof result.observation === 'string' && result.observation) {
      // Strictly later than the delivery: the capture runs only after the input helper returned.
      // The +1 keeps that order visible when both land in the same millisecond (and under an
      // injected clock that returns one fixed value).
      const auto = Object.freeze({ version: 1, source: 'electron-main', ref: crypto.randomBytes(24).toString('hex'),
        tool, kind: 'observation_available', generation, capturedAtMs: Math.max(now(), capturedAtMs + 1),
        expiresAtMs: receiptExpiresAtMs, auto: true });
      facts.set(auto.ref, auto);
    }
    return fact;
  }
  function finish(raw, task, generation) {
    // Backend output is a proposal/summary, not an independent goal verifier.
    const delivered = [...facts.values()].filter(row => row.kind === 'input_delivered');
    if (uncertain || raw?.uncertain === true) return { ok: false, uncertain: true, goalVerified: false,
      outcome: 'uncertain', error: '输入结果不确定；已停止，不会自动重试。' };
    if (raw?.ok !== true) return { ...raw, ok: false, goalVerified: false,
      ...(delivered.length ? { outcome: 'partial', error: `已投递 ${delivered.length} 个输入动作，但目标未验证；${String(raw?.error || '任务已中断。').slice(0, 300)}` } : {}) };
    const state = raw.coordination;
    if (!state || state.version !== 1 || state.goalVerified !== false || !['partial', 'needs_user'].includes(state.outcome)
        || !Array.isArray(state.facts) || state.facts.length > 160 || !Array.isArray(state.subgoals)
        || state.subgoals.length > 6) return { ok: false, outcome: 'needs_user', goalVerified: false,
      error: '结构化结果缺失或无效；不能确认任务完成，请核对实际窗口。' };
    const supplied = new Set();
    for (const fact of state.facts) {
      const issued = fact && facts.get(fact.ref);
      if (!issued || supplied.has(fact.ref) || Object.keys(fact).length !== Object.keys(issued).length
          || Object.keys(issued).some(key => fact[key] !== issued[key]))
        return { ok: false, outcome: 'uncertain', uncertain: true, goalVerified: false, error: '结果引用了未签发或不一致的证据；已停止。' };
      supplied.add(fact.ref);
    }
    const plan = state.plan;
    // A missing task string is a mismatch, not a crash: this ledger refuses to certify a plan
    // it cannot compare against the wording the user actually approved.
    const taskText = typeof task === 'string' ? task.trim() : '';
    if (plan !== null && (!plan || !taskText || plan.goal !== taskText || plan.route !== 'native-app'
        || !Number.isInteger(plan.planRevision) || plan.planRevision < 1 || plan.planRevision > 3
        || !Array.isArray(plan.subgoals) || !plan.subgoals.length || plan.subgoals.length > 6))
      return { ok: false, outcome: 'needs_user', goalVerified: false, error: '计划与原任务不一致，不能确认完成。' };
    // Which facts may still speak for this task is the session scope, not the receipt window: real
    // run 9ec82fa3bff8 spent 66s between its first click and the verdict, and a 60s receipt must not
    // turn that green run into 旧证据已失效. The receipt window above stays the engine's rule.
    const live = value => Boolean(value) && value.generation === generation && now() < expiresAtMs;
    const subgoals = [], usedRefs = new Set();
    if (plan) {
      const ids = new Set();
      for (const row of plan.subgoals) {
        if (!row || typeof row.id !== 'string' || !/^[a-z][a-z0-9_]{0,23}$/.test(row.id) || ids.has(row.id)
            || typeof row.title !== 'string' || !row.title.trim() || row.title.length > 120
            || !['observation_available', 'input_delivered', 'goal_verified'].includes(row.successCriteria)
            || !(INPUT.has(row.tool) || READ.has(row.tool) || ['computer_ask_user', 'computer_switch_app'].includes(row.tool)))
          return { ok: false, goalVerified: false, outcome: 'needs_user', error: '子目标结果格式无效。' };
        ids.add(row.id);
        const claim = state.subgoals.find(value => value?.id === row.id);
        const refs = Array.isArray(claim?.evidenceRefs) ? claim.evidenceRefs : [];
        if (refs.length > 1) return { ok: false, goalVerified: false, outcome: 'needs_user', error: '证据引用超出上限。' };
        const evidence = refs.length === 1 && supplied.has(refs[0]) && facts.get(refs[0]);
        if (refs.length && (!evidence || usedRefs.has(refs[0]))) return { ok: false, uncertain: true,
          goalVerified: false, outcome: 'uncertain', error: '子目标引用了未知或重复证据，已停止。' };
        if (evidence) usedRefs.add(refs[0]);
        const valid = evidence && live(evidence) && evidence.tool === row.tool;
        // A read-only frame taken after an input proves the run looked again; it never proves the text is right.
        const observed = valid && evidence.kind === 'input_delivered'
          && [...facts.values()].some(value => live(value)
            && value.kind === 'observation_available' && value.capturedAtMs > evidence.capturedAtMs);
        subgoals.push({ id: row.id, title: row.title, successCriteria: row.successCriteria,
          status: valid ? (observed ? 'input_observed' : evidence.kind) : evidence ? 'stale_evidence' : 'pending',
          goalVerified: false });
      }
    }
    const settled = subgoals.length > 0 && subgoals.every(row => ['input_delivered', 'input_observed',
      'observation_available', 'information_answered', 'scope_changed'].includes(row.status));
    const observed = subgoals.filter(row => row.status === 'input_observed').length;
    // Draft close-out: the text write must be the last delivered input of this generation (a later
    // click or hotkey voids it - Enter is a send this ledger cannot see) and a read-only frame must
    // follow it. Even then it only says the text was written, never that it is right: neither the old
    // field value nor the new one is ever read back, here or in the document case below.
    const current = [...facts.values()].filter(live);
    const inputs = current.filter(value => value.kind === 'input_delivered');
    const lastInput = inputs.length ? inputs.reduce((left, right) => right.capturedAtMs >= left.capturedAtMs ? right : left) : null;
    const draft = (lastInput && DRAFT_WRITE.has(lastInput.tool)
      && inputs.every(value => value === lastInput || value.capturedAtMs < lastInput.capturedAtMs)) ? lastInput : null;
    // A frame the engine recaptured itself counts exactly like one the model asked for: both are a
    // look at the same window after the text landed. DRAFT_READ itself is untouched; the auto flag
    // only lets that receipt in and lets the wording name how many of the checks were automatic.
    const draftChecks = draft ? current.filter(value => value.kind === 'observation_available'
      && (DRAFT_READ.has(value.tool) || value.auto === true) && value.capturedAtMs > draft.capturedAtMs) : [];
    const draftReads = draftChecks.length, draftAutoReads = draftChecks.filter(value => value.auto === true).length;
    const draftClosed = Boolean(draft) && draftReads > 0;
    const outcome = draftClosed ? 'completed' : delivered.length ? 'partial' : 'needs_user';
    // A document body is not an input box and nothing in front of it is a send key, so the draft
    // sentence would be wrong there; an unclassified target must not be guessed as either one.
    // Lead/limits describe the known target type. Counts, automatic-frame provenance
    // and no-replay facts remain independent of wording and never certify text correctness.
    const draftKind = draft ? targetKind.get(draft.ref) || 'unknown' : 'unknown';
    const draftLead = draftKind === 'document' ? '正文输入已投递'
      : draftKind === 'input' ? '草稿输入已投递'
        : '文字输入已投递，目标控件类型尚未核实，既不能确认写进了文档正文，也不能确认写进了输入框';
    const draftLimit = draftKind === 'document'
      ? '本机不读回字段内容，本机也不回读文档正文，写进去的文字是否正确只能靠画面核对。'
      : '本机不读回字段内容，写进去的文字是否正确请按窗口内容确认。';
    const heading = draftClosed
      ? `${draftLead}——本机投递 ${delivered.length} 个输入动作，最后一步是写入文字，之后做过 ${draftReads} 次只读画面核对${draftAutoReads ? `（其中 ${draftAutoReads} 次是投递后引擎自动补拍，不是模型主动读的）` : ''}；没有自动重放，${draftLimit}`
      : delivered.length
        ? settled
          ? `本机已投递 ${delivered.length} 个输入动作，每一步都拿到了本机证据${observed ? `（其中 ${observed} 步随后做过只读核对）` : ''}；没有自动重放，是否达成请按窗口内容确认。`
          : `本机已投递 ${delivered.length} 个输入动作；整体目标尚未验证。`
        : '本次没有已证实的输入投递；目标尚未完成验证。';
    const summary = typeof state.modelSummary === 'string' ? state.modelSummary.slice(0, 500) : '';
    const unresolved = subgoals.filter(row => ['pending', 'stale_evidence'].includes(row.status)).length;
    const limit = unresolved ? `\n还有 ${unresolved} 项子目标缺少有效主机证据；本次输入结束不代表整个任务已核验完成。` : '';
    const progress = subgoals.map(row => `${row.title}：${{ pending: '未取得证据', stale_evidence: '旧证据已失效',
      input_delivered: '输入已投递，效果未验证', input_observed: '输入已投递，之后做过只读核对',
      observation_available: '只读观察已返回',
      information_answered: '信息已答复，不是许可', scope_changed: '批准应用已切换' }[row.status] || '未验证'}`).join('\n');
    return { ok: true, outcome, goalVerified: false, text: `${heading}${limit}\n${progress}${summary ? '\n模型陈述（未验证）：' + summary : ''}`.slice(0, 1800),
      coordination: { version: 1, planRevision: plan?.planRevision || 0, subgoals, inputDelivered: delivered.length, goalVerified: false } };
  }
  // receipts() is diagnostics only: every receipt is frozen and holds no task text, field content
  // or image, so listing them exposes nothing the ledger does not already print.
  return Object.freeze({ record, finish, clear: () => { facts.clear(); requests.clear(); targetKind.clear(); },
    size: () => facts.size, receipts: () => [...facts.values()] });
}
module.exports = { createComputerGoalEvidence };
