'use strict';
const { normalizeComputerTaskRequest } = require('./computer-task-protocol');
const { normalizeWebResource } = require('./computer-resource-authorization');
const { createWebRequestAuthorizer, webDocumentTarget, allowsWebDocumentURL } = require('./computer-web-request-scope');
const { bingSearchIntent, bingResultsProposal } = require('./computer-web-bing-search');
const { publicContentProposal } = require('./computer-web-public-content');
const { createSemanticNavigationBrowser } = require('./computer-web-navigation');
const { waitForComputerPreparation } = require('./computer-task-preparation');
const { createWebModelAuthorizer } = require('./computer-web-model-scope');
const { normalizeClarification } = require('./computer-clarification');
const { readWebCoordinationFailure } = require('./computer-web-coordinator');
const { PLAN_FAILURE_MESSAGES } = require('./computer-plan-diagnostics');
const { carryTlsFailure, readTlsFailure, tlsFailureText } = require('./computer-web-tls-diagnostic');
const { carryResponseFailure, readResponseFailure, responseFailureText } = require('./computer-web-response-diagnostic');
const { readDocumentRedirectReceipt } = require('./computer-web-redirect-policy');
const { resolveComputerIntent } = require('./computer-intent-router');
const { createWebFormDraftAuthorizer, textValid } = require('./computer-web-form-draft');
const { createWebSiteTaskHost } = require('./computer-web-site-task-host');
const crypto = require('node:crypto');
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
const TOKEN = /^[a-f0-9]{48}$/;
const coordinatorMessages = Object.freeze({
  ...PLAN_FAILURE_MESSAGES,
  web_model_failed: '模型服务请求失败；尚未取得可用模型规划，不代表浏览器崩溃。',
  web_protocol_denied: '模型响应或工具协议未通过核验，未继续执行。',
  web_model_empty: '模型未返回可用正文或工具调用；没有执行下一步。',
  web_model_multiple_calls: '模型在一回合提出多个工具调用；没有拆分、执行或重试。',
  web_model_arguments_json: '模型工具参数不是有效JSON；没有修补参数或执行。',
  web_model_turn_denied: '模型回合的响应格式或用量回执未通过核验。',
  web_plan_denied: '公开计划未建立或计划字段未通过核验；没有执行动作。',
  web_initial_receipt_denied: '公开计划建立时，初始导航证据未通过核验（可能过期）；没有使用旧证据。',
  web_progress_denied: '公开计划/进度的主机回执未通过核验。',
  web_permission_denied: '模型调用前的单次回传许可未通过核验。',
  web_action_denied: '模型提出的工具或参数不属于当前许可；没有执行。',
  web_tool_receipt_denied: '工具结果或主机证据未通过核验；没有继续执行。',
  web_selection_denied: '最终来源选择或任务结果未通过核验；没有展示未核实答案。',
  web_session_protocol_denied: '任务会话、接收方或预算状态未通过核验。',
  web_budget_exceeded: '模型用量或原任务预算已到上限，未继续调用。',
  web_time_limit: '模型协调等待超时，未自动重试。',
  web_execution_uncertain: '执行或模型调用结果不确定，已停止。',
  web_configuration_denied: '协调配置或输入校验失败，未继续调用。',
  web_backend_unavailable: '本地协调后端不可用，未继续调用。',
  web_backend_changed: '本地协调后端身份已变化，旧任务已停止。',
  web_backend_rejected: '本地协调桥请求被拒绝，未继续调用。',
  web_recipient_changed: '模型接收方配置已变化，旧许可不能继续使用。',
  web_recipient_denied: '模型接收方配置未通过核验。',
  web_source_expired_or_changed: '来源证据已过期或变化，未使用旧来源。',
  web_coordination_stopped: '模型协调已取消、过期或不可用。',
  web_coordinator_stopped: '本地协调循环失败，未取得有效任务结果。',
  web_coordination_uncertain: '模型协调或回传结果未通过核验。',
  cancelled: '本次模型协调已取消。',
});
const failure = (code, error, detail = null) => ({ ok: false, code, error, goalVerified: false,
  ...(detail && typeof detail === 'object' ? { detail } : {}), ...(code === 'cancelled' ? { cancelled: true } : {}) });
const messages = Object.freeze({ runtime_unavailable: '独立浏览器运行时尚未配置；没有打开网页或改用普通应用控制。',
  coordinator_unavailable: '浏览器任务协调与回传许可尚未接通；没有启动任务。',
  busy: '已有任务或原生清理尚未结算，请先停止并等待。', cleanup_failed: '独立浏览器清理不确定，请重启应用后再试。',
  profile_limit: '本进程独立浏览器会话配额已用完，请重启应用。', exiting: '应用正在退出，不能开始浏览器任务。' });
const networkMessages = Object.freeze({
  dns_alidns_denied: '本次阿里公共DNS的回答或连接范围未通过核验；已停止，不放行保留地址、不更换服务。',
  dns_alidns_failed: '本次阿里公共DNS连接或解析失败；已停止，不自动改用系统DNS或其他服务。',
  dns_alidns_timeout: '本次阿里公共DNS超时；已停止，不自动重试或改变Clash。',
  connection_lease_denied: '本次Bing直连的短时DNS许可或实际TLS响应证明无效/过期；已丢弃网页，不换地址或自动重试。',
  dns_denied: '站点DNS未返回可核验的公网地址（可能是Fake-IP或本地地址）；已停止，未取得网页。不会关闭Clash或直接放行保留地址。',
  dns_failed: '站点DNS解析失败；已停止，未取得网页，不自动改用其他DNS或重试。',
  proxy_denied: '当前代理路线不符合已批准的连接范围；已停止，不改变系统或Clash设置。',
  proxy_failed: '当前代理路线核验失败；已停止，不改变系统或Clash设置。',
  network_changed: '请求期间DNS或代理路线发生变化；已丢弃网页并停止，不自动重试。',
  response_denied: '站点响应不符合受限静态HTML范围；已丢弃并停止，不放行压缩、跳转或脚本。',
  network_timeout: '站点请求超时；已停止，不自动重试。',
  tls_error: '站点TLS连接失败；已停止，不跳过证书校验。',
  tls_identity: '站点TLS身份或连接地址未核实；已停止，不跳过证书校验。',
  proxy_error: '代理连接失败；已停止，不改用其他代理或直连重试。',
  proxy_rejected: '代理未接受本次受限连接；已停止，不改用其他代理或直连重试。',
  request_error: '站点连接失败；已停止，不自动重试。',
  request_failed: '站点连接未核实；已停止，不自动重试。'
});

// Main-only task owner. Network permission grants NO model upload. The private
// backend coordinator additionally requires recipient-bound model permission;
// the local fixture seam never receives that authority.
function createWebTaskHost({ driver = null, localCoordinator = null, coordinator = null, clarify = async () => ({ ok: false }),
  publishView = () => {}, confirmModel = async () => false, confirmDraft = async () => false, confirmSite = async () => false, onSiteEvent = () => {}, confirm = async () => false, confirmContent = null, confirmSearchResults = null,
  current = () => false, busy = () => false, publish = () => {}, onSettled = () => {}, onFailure = () => {}, onTiming = () => {}, onView = () => {},
  transportDependencies = {}, now = Date.now, preparationClock = {}, managerFactory = createSemanticNavigationBrowser,
  browserVisibility = 'visible', combineReadConsent = false, syntheticContract = null,
  confirmSiteTransaction = null, transactionTransportDependencies = {} } = {}) {
  if (!['visible', 'background'].includes(browserVisibility)) throw Error('invalid_browser_visibility');
  let active = null, disposed = false, view = null, answerTimer = null, draftTimer = null, lastMode = 'read'; const retired = new Set();
  function show(phase, coordination) {
    clearTimeout(answerTimer); answerTimer = null;
    clearTimeout(draftTimer); draftTimer = null;
    const draft = coordination?.draft && now() < coordination.draft.expiresAtMs ? coordination.draft : null;
    // An answer that is already past its deadline keeps ONLY its kind: the workspace still needs
    // to explain the expiry, but its content (query, source, results) is dropped here and never
    // reaches the renderer. Without this, a task that outlives the short evidence window would
    // hand the renderer nothing at all, so the "expired and cleared" notice could never appear.
    const rawAnswer = coordination?.answer || null;
    const answer = rawAnswer
      ? (now() < rawAnswer.expiresAtMs ? rawAnswer : Object.freeze({ kind: rawAnswer.kind, expired: true }))
      : null;
    view = phase === null ? null : Object.freeze({ version: 1, phase, goalVerified: false,
      planRevision: coordination?.planRevision || 0, nextDecision: coordination?.nextDecision || 'observe',
      subgoals: Object.freeze((coordination?.subgoals || []).map(row => Object.freeze({ ...row }))),
      missingInformation: Object.freeze([...(coordination?.missingInformation || [])]), ...(answer ? { answer } : {}), ...(draft ? { draft } : {}) });
    if (view && draft) {
      draftTimer = setTimeout(() => {
        if (view?.draft !== draft) return;
        const { draft: _old, ...rest } = view; view = Object.freeze(rest);
        try { publishView(view); } catch { /* presentation only */ }
      }, Math.max(1, draft.expiresAtMs - now())); draftTimer.unref?.();
    }
    // Only a LIVE answer needs the strip-at-deadline timer. An expired stub is already the end
    // state - it carries no content and must survive, otherwise the renderer could never say
    // that the evidence window closed (and a stub has no expiry to schedule against anyway).
    if (view && answer && answer.expired !== true) {
      answerTimer = setTimeout(() => {
        answerTimer = null; if (view?.answer !== answer) return;
        const { answer: _old, ...rest } = view; view = Object.freeze(rest);
        try { publishView(view); } catch { /* presentation is not authority */ }
      }, Math.max(1, answer.expiresAtMs - now())); answerTimer.unref?.();
    }
    // Acceptance diagnostic: record what the renderer is actually handed. Structural only -
    // the phase, whether an answer key rode along and whether it was live or an expiry stub.
    try { onView?.(Object.freeze({ phase, answer: answer ? (answer.expired === true ? 'stub' : 'live') : 'none',
      hasAnswerKey: view ? Object.hasOwn(view, 'answer') : false })); } catch { /* diagnostics cannot grant authority */ }
    try { publishView(view); } catch { /* notification cannot grant authority */ }
  }
  const currentHost = () => { try { return !disposed && current() === true; } catch { return false; } };
  function matchesCombinedRead(run, proposal, search) {
    // Reconstruct the reviewed bounded proposal; skipping a second dialog must
    // not also skip its exact operation, target, query or scope validation.
    const target = { pageId: search ? proposal?.pageId : run.requestId,
      documentId: search ? proposal?.documentId : run.requestId,
      generation: proposal?.generation, url: proposal?.url };
    const expected = search ? bingResultsProposal(run.scope, target) : publicContentProposal(run.scope, target);
    return Boolean(expected && exact(proposal, Object.keys(expected))
      && Object.keys(expected).every(key => JSON.stringify(expected[key]) === JSON.stringify(proposal[key])));
  }
  const manager = managerFactory({ driver, current: currentHost, transportDependencies, now,
    onSettled: () => { if (active) release(active); },
    contentConfirm: async (proposal, options) => {
      const run = active;
      if (!run || options?.signal?.aborted || !live(run) || !run.modelScope?.allowsPublicContent() || typeof confirmContent !== 'function') return false;
      if (run.modelScope.allowsLocalRead(run.scope)) return matchesCombinedRead(run, proposal, false);
      // 同 searchConfirm：同一任务内"读取公开正文"这一档批准一次即覆盖后续同档读取。
      // 每任务 2 次额度、只读单一正文区当前可见段落（4000 字符/12000 字节）、拒绝表单/字段/
      // 编辑区/嵌入页/敏感内容、已回传不可撤回等约束全部由授权层继续把关（2026-10-14 批准）。
      // 任务级记忆：任务结束即失效。
      if (run.publicContentApproved === true) return live(run) && run.modelScope?.allowsPublicContent() === true;
      const approved = await track(run, () => confirmContent(Object.freeze({ ...proposal, recipient: run.recipient.recipient,
        model: run.recipient.model, revision: run.recipient.revision }), options));
      if (approved !== true) return false;
      if (!live(run) || !run.modelScope?.allowsPublicContent()) return false;
      run.publicContentApproved = true;
      return true;
    },
    searchConfirm: async (proposal, options) => {
      const run = active;
      if (!run || options?.signal?.aborted || !live(run) || !run.modelScope?.allowsSearchResults() || typeof confirmSearchResults !== 'function') return false;
      if (run.modelScope.allowsLocalRead(run.scope)) return matchesCombinedRead(run, proposal, true);
      // 同一任务内，用户已经批准过"读取搜索结果"这一档，就不再逐次追问：每任务 2 次的额度、
      // 只读范围（不含外站、不含表单字段、最多 10 条/4000 字符）、已回传不可撤回等约束全部由
      // 授权层继续把关——逐次问同一件事只增加操作，不增加安全（2026-10-14 用户批准效率优先）。
      // 这是任务级记忆：任务结束即失效；换任务必须重新确认。
      if (run.searchResultsApproved === true) return live(run) && run.modelScope?.allowsSearchResults() === true;
      const approved = await track(run, () => confirmSearchResults(Object.freeze({ ...proposal, recipient: run.recipient.recipient,
        model: run.recipient.model, revision: run.recipient.revision }), options));
      if (approved !== true) return false;
      if (!live(run) || !run.modelScope?.allowsSearchResults()) return false;
      run.searchResultsApproved = true;
      return true;
    } });
  const notify = () => { try { onSettled(); } catch { /* notification is not authority */ } };
  const siteHost = createWebSiteTaskHost({ driver, current: currentHost, confirm: confirmSite,
    coordinator, confirmModel, syntheticContract, confirmTransaction: confirmSiteTransaction, transactionTransportDependencies,
    busy: () => Boolean(active || manager.diagnostics().activeSlots || manager.diagnostics().nativePending || coordinator?.isBusy() || busy()),
    transportDependencies, now, browserVisibility, publish, publishView, onSettled: notify, onEvent: onSiteEvent });
  function release(run) {
    const state = manager.diagnostics();
    if (run.returned && run.pending === 0 && !state.activeSlots && !state.nativePending
        && coordinator?.isBusy() !== true && !run.modelScope?.diagnostics().pending && active === run) {
      active = null;
      if (run.cleanupPending && currentHost()) {
        const phase = state.reason === 'ready' ? 'stopped' : 'uncertain';
        show(phase, { planRevision: 0, nextDecision: 'finish', subgoals: [], missingInformation: [] });
        try { publish(phase, phase === 'stopped' ? '浏览器退出已核实；本次任务已结束，没有恢复旧动作、结果预览或自动重试。'
          : '浏览器退出或资源释放失败；本次任务保持停止，没有恢复旧动作或结果。'); } catch { /* presentation only */ }
      }
      notify();
    }
  }
  function status() {
    if (active) release(active);
    const state = manager.diagnostics();
    const reason = disposed ? 'exiting' : active || siteHost.isBusy() ? 'busy' : !siteHost.diagnostics().healthy ? 'cleanup_failed' : state.reason !== 'ready' ? state.reason
      : !coordinator && typeof localCoordinator !== 'function' ? 'coordinator_unavailable' : 'ready';
    return Object.freeze({ available: reason === 'ready', reason,
      message: messages[reason] || (coordinator
        ? '仅本次批准站点的静态文档与链接；回传链接元数据须另行确认，不读取登录状态，不填写或提交。'
        : '仅本次批准站点的静态文档导航；不读取登录状态，不填写或提交，不向模型回传。'),
      modelUpload: false, input: false });
  }
  const isBusy = () => { if (active) release(active); const state = manager.diagnostics();
    return Boolean(active || state.activeSlots || state.nativePending || coordinator?.isBusy() || siteHost.isBusy()); };
  function track(run, operation) {
    run.pending++;
    return Promise.resolve().then(operation).finally(() => { run.pending--; release(run); });
  }
  const live = run => active === run && !run.controller.signal.aborted && currentHost() && now() < run.expiresAtMs;
  const wait = (run, operation) => waitForComputerPreparation(() => track(run, () => {
    if (!live(run)) throw Error('stopped'); return operation();
  }), { ...preparationClock, controller: run.controller, expiresAtMs: run.expiresAtMs, current: () => live(run), now });
  async function close(run) {
    if (run.cleanup) return run.cleanup;
    run.controller.abort(); run.authorizer?.cancel(); run.scope?.revoke();
    run.modelAuthorizer?.cancel(); run.modelScope?.revoke(); run.draftScope?.revoke();
    show(null);
    run.cleanup = Promise.resolve().then(async () => {
      const closed = await run.session?.close(); run.session = null; run.scope = null;
      run.cleanupPending = closed?.pending === true;
      return closed?.ok !== false;
    });
    return run.cleanup;
  }
  function cancel() { if (!active) { show(null); return false; } active.cancelled = true;
    active.exitWaitController?.abort(); void close(active).catch(() => {}); return true; }
  async function runTask(raw) {
    const fields = ['requestId', 'request', 'url', 'expiresAtMs'];
    for (const key of ['search', 'formDraft']) if (Object.hasOwn(raw || {}, key)) fields.push(key);
    if (!exact(raw, fields) || !TOKEN.test(raw.requestId || '')
        || !exact(raw.request, ['protocolVersion', 'mode', 'task', 'maxSteps', 'maxDurationSeconds'])
        || !raw.url || normalizeWebResource(raw.url) !== raw.url) return failure('invalid_request', '浏览器主机任务格式无效。');
    const normalized = normalizeComputerTaskRequest(raw.request);
    if (!normalized.ok) return failure('invalid_request', '浏览器任务内容或预算格式无效。');
    const intent = resolveComputerIntent(raw.request.task), formDraft = intent.formDraft === true;
    if (formDraft !== Object.hasOwn(raw, 'formDraft') || (formDraft && (raw.formDraft !== true || intent.url !== raw.url || !coordinator || Object.hasOwn(raw, 'search'))))
      return failure('invalid_request', '草稿模式必须来自原任务的明确本地草稿意图，不能由布尔值扩权。');
    const derived = bingSearchIntent(raw.request.task);
    if (derived?.search && !Object.hasOwn(raw, 'search')) return failure('invalid_request', '搜索任务缺少主机确定的搜索范围。');
    if (Object.hasOwn(raw, 'search') && (derived?.kind !== 'browser-semantic' || derived.url !== raw.url
        || !exact(raw.search, ['path', 'query']) || raw.search.path !== derived.search.path || raw.search.query !== derived.search.query))
      return failure('invalid_request', '搜索范围必须由原任务和固定Bing合同确定，不能修改站点或搜索词。');
    if (!normalized.ok || !Number.isFinite(raw.expiresAtMs) || raw.expiresAtMs <= now()
        || raw.expiresAtMs > now() + normalized.request.maxDurationSeconds * 1000)
      return failure('invalid_request', '浏览器任务或原截止无效。');
    const readiness = status();
    if (!readiness.available) return failure('browser_' + readiness.reason, readiness.message);
    if (retired.has(raw.requestId) || retired.size >= 4096) return failure('expired_request', '浏览器任务标识已使用或额度已用完。');
    if (!currentHost() || busy() === true) return failure('busy', messages.busy);
    const request = Object.freeze({ ...normalized.request });
    const run = { requestId: raw.requestId, url: raw.url, formDraft, draftRows: [], draftFields: [], search: Object.hasOwn(raw, 'search') ? derived.search : null, request, expiresAtMs: raw.expiresAtMs,
      createdAtMs: raw.expiresAtMs - request.maxDurationSeconds * 1000, controller: new AbortController(),
      pending: 0, steps: 0, sequence: 0, calls: new Set(), toolBusy: false, returned: false, questions: 0 };
    retired.add(run.requestId); active = run; notify();
    show('planning');
    run.authorizer = createWebRequestAuthorizer({ now, current: () => live(run), browserVisibility,
      bingRedirectsEnabled: transportDependencies.bingRedirectsEnabled === true,
      confirm: (proposal, options) => track(run, () => confirm(proposal, options)) });
    let result, stage = 'network_consent';
    // R5 per-stage timing (user-approved, 2026-10-10). Only the stage NAME and elapsed
    // milliseconds are retained - never the task text, a URL, a page or a credential.
    const stageMarks = [{ stage, atMs: now() }];
    const enterStage = name => { stageMarks.push({ stage: name, atMs: now() }); return name; };
    try {
      run.scope = await wait(run, () => run.authorizer.authorize({ requestId: run.requestId, task: request.task,
        url: run.url, search: run.search, maxSteps: request.maxSteps, maxDurationSeconds: request.maxDurationSeconds,
        expiresAtMs: run.expiresAtMs }));
      if (!run.scope || !live(run)) return result = failure('cancelled', '本次浏览器许可未批准或已失效。');
      if (formDraft) {
        stage = enterStage('draft_consent');
        run.draftAuthorizer = createWebFormDraftAuthorizer({ now, current: () => live(run),
          confirm: (proposal, options) => track(run, () => confirmDraft(proposal, options)) });
        run.draftScope = await wait(run, () => run.draftAuthorizer.authorize(run.scope));
        if (!run.draftScope || !live(run)) return result = failure('cancelled', '本地表单草稿未批准；未准备浏览器或调用模型。');
      }
      if (coordinator && (!run.search || typeof confirmSearchResults === 'function')) {
        stage = enterStage('recipient');
        run.recipient = await wait(run, () => coordinator.recipient({ signal: run.controller.signal, expiresAtMs: run.expiresAtMs }));
        run.modelAuthorizer = createWebModelAuthorizer({ now, current: () => live(run), readRecipient: () => run.recipient, combineReadConsent,
          confirm: (proposal, options) => track(run, () => confirmModel(proposal, options)) });
        stage = enterStage('model_consent');
        run.modelScope = await wait(run, () => run.modelAuthorizer.authorize({ requestId: run.requestId,
          networkScope: run.scope, recipient: run.recipient, publicContent: !formDraft && !run.search && typeof confirmContent === 'function',
          ...(formDraft ? { draftScope: run.draftScope } : {}),
          ...(run.search ? { searchResults: true } : {}) }));
        if (!run.modelScope || !live(run)) return result = failure('cancelled', '本次链接元数据回传未批准；没有启动模型或浏览器。');
      }
      stage = enterStage('browser_prepare');
      run.session = await wait(run, () => manager.prepare(run.scope, formDraft ? { draftScope: run.draftScope } : {}));
      if (!run.session || !live(run)) return result = failure('browser_unavailable', '独立浏览器准备未核实，没有继续任务。');
      const invoke = async rawTool => {
        if (!live(run) || run.toolBusy || !exact(rawTool, ['requestId', 'sequence', 'tool', 'args'])
            || (run.search && !(rawTool.tool === 'web_navigate' && rawTool.args?.url === webDocumentTarget(run.scope, 'search'))
              && !['web_read_search_results', 'web_ask_user'].includes(rawTool.tool))
            || (!run.search && rawTool.tool === 'web_read_search_results')
            || !TOKEN.test(rawTool.requestId || '') || run.calls.has(rawTool.requestId)
            || rawTool.sequence !== run.sequence + 1 || !Number.isSafeInteger(rawTool.sequence)
            || !['web_navigate', 'web_observe', 'web_follow', 'web_ask_user', 'web_read_public_content', 'web_read_search_results', 'web_observe_draft', 'web_fill_draft'].includes(rawTool.tool)
            || (!formDraft && ['web_observe_draft', 'web_fill_draft'].includes(rawTool.tool))
            || (formDraft && !(run.steps === 0 && rawTool.tool === 'web_navigate') && !['web_observe_draft', 'web_fill_draft', 'web_ask_user'].includes(rawTool.tool))
            || (rawTool.tool === 'web_observe_draft' && (!exact(rawTool.args, []) || !run.modelScope?.allowsFormDraft(run.scope)))
            || (rawTool.tool === 'web_fill_draft' && (!run.modelScope?.allowsFormDraft(run.scope)
              || !exact(rawTool.args, ['snapshotRef', 'ref', 'text']) || !TOKEN.test(rawTool.args.snapshotRef || '')
              || !Number.isInteger(rawTool.args.ref) || rawTool.args.ref < 1 || rawTool.args.ref > 60 || !textValid(rawTool.args.text)))
            || (rawTool.tool === 'web_read_search_results' && (!coordinator || !run.modelScope?.allowsSearchResults()
              || !exact(rawTool.args, []) || typeof run.session?.readSearchResults !== 'function'))
            || (rawTool.tool === 'web_read_public_content' && (!coordinator || !run.modelScope?.allowsPublicContent()
              || !exact(rawTool.args, []) || typeof run.session?.readPublicContent !== 'function'))
            || (rawTool.tool === 'web_ask_user' && (!coordinator || !run.modelScope?.live() || !normalizeClarification(rawTool.args) || run.questions >= 2))
            || (rawTool.tool === 'web_navigate' && (!exact(rawTool.args, ['url'])
              || !allowsWebDocumentURL(run.scope, rawTool.args.url)))
            || (rawTool.tool === 'web_observe' && !exact(rawTool.args, []))
            || (rawTool.tool === 'web_follow' && (!exact(rawTool.args, ['snapshotRef', 'ref'])
              || !TOKEN.test(rawTool.args.snapshotRef || '') || !Number.isInteger(rawTool.args.ref)
              || rawTool.args.ref < 1 || rawTool.args.ref > 60))) {
          void close(run); return failure('web_tool_denied', '浏览器工具格式、顺序或任务范围无效，已停止。');
        }
        if (run.steps >= request.maxSteps) { void close(run); return failure('step_limit', '原任务步数已用完。'); }
        run.calls.add(rawTool.requestId); run.sequence = rawTool.sequence; run.steps++; run.toolBusy = true;
        // Capture JSON arguments BEFORE async scheduling. No host handles/URLs
        // outside the approved scope, arbitrary selectors or JS arguments.
        const tool = rawTool.tool, args = tool === 'web_ask_user' ? normalizeClarification(rawTool.args) : Object.freeze({ ...rawTool.args });
        try {
          if (tool === 'web_ask_user') {
            run.questions++;
            const before = await wait(run, () => run.session.invalidateReferences());
            if (!before?.ok || !Number.isInteger(before.generation) || before.generation < 1 || before.generation > 40
                || !allowsWebDocumentURL(run.scope, before.url) || !live(run)) throw Error('document_changed');
            show('waiting', view); publish('needs_answer', '请选择原任务的普通信息；答复不增加权限，等待计入原时限。');
            const answer = await wait(run, () => clarify(normalizeClarification(args), {
              sessionId: run.requestId, requestId: rawTool.requestId, observationToken: crypto.randomBytes(24).toString('hex'),
              generation: before.generation, expiresAtMs: run.expiresAtMs, signal: run.controller.signal,
              current: () => live(run) && run.modelScope.live() && run.session?.live() === true }));
            if (answer?.ok !== true || answer.status !== 'answered' || !args.choices.map(item => item.trim()).includes(answer.selected)) throw Error('answer_denied');
            const after = await wait(run, () => run.session.invalidateReferences());
            if (!after?.ok || before.generation !== after.generation || before.url !== after.url || !run.modelScope.live()) throw Error('document_changed');
            show('running', view); publish('running', '普通信息已答复；旧链接引用已撤销，后续操作仍需当前任务许可。');
            return Object.freeze({ ok: true, status: 'answered', selected: answer.selected, generation: after.generation, url: after.url });
          }
          const answer = await wait(run, () => tool === 'web_navigate' ? run.session.navigate(webDocumentTarget(run.scope, 'search', args.url)
            ? { mode: 'search' } : { mode: 'navigate', url: args.url })
            : tool === 'web_observe_draft' ? run.session.observeDraft()
            : tool === 'web_fill_draft' ? run.session.fillDraft(args)
            : tool === 'web_observe' ? run.session.observe()
            : tool === 'web_read_public_content' ? run.session.readPublicContent()
            : tool === 'web_read_search_results' ? run.session.readSearchResults() : run.session.follow(args));
          if (!answer?.ok) {
            const draftMessages = {
              draft_scope_denied: '本地草稿许可或会话已失效；已停止，不改用其他输入方式。',
              draft_observation_denied: '临时页面或普通字段无法可靠识别；未读取原值，已停止。',
              draft_fields_ambiguous: '当前普通字段全部同名且缺少可区分的分组标签；未猜测目标或输入，请核对页面后重新建立任务。',
              draft_no_writable_fields: '当前页面没有可核验的普通可写字段；没有反复观察或询问是否继续输入，已停止。',
              draft_input_denied: '草稿字段引用、属性或期限已变化；未继续填写，请重新建立任务。',
              draft_input_uncertain: '本地草稿输入可能已发出但未能核验；已停止，不自动重试，也未同步网站或提交。',
            };
            if (['web_observe_draft', 'web_fill_draft'].includes(tool) && Object.hasOwn(draftMessages, answer?.code))
              run.toolStop = failure(answer.code, draftMessages[answer.code]);
            if (tool === 'web_navigate' && answer?.code === 'navigation_uncertain' && Object.hasOwn(networkMessages, answer.networkCode))
              run.toolStop = carryResponseFailure(carryTlsFailure(failure('web_' + answer.networkCode, networkMessages[answer.networkCode]
                + (tlsFailureText(answer) ? ' TLS诊断：' + tlsFailureText(answer) + '；不跳过证书校验，不自动重试。' : '')
                + (answer.networkCode === 'response_denied' && responseFailureText(answer)
                  ? ' 响应诊断：' + responseFailureText(answer) + '。临时浏览器已随任务停止关闭；没有自动重试。' : '')), answer), answer);
            const redirectReason = readResponseFailure(answer)?.responseReason;
            if (transportDependencies.bingRedirectsEnabled === true && redirectReason?.startsWith('redirect_') && live(run) && run.questions < 2) {
              // Informational question only: neither option grants a new site,
              // login, cookies or a continuation. The old network scope is closed.
              run.questions++; run.redirectQuestionRequested = true;
              publish('needs_answer', '跳转超出当前范围或无法核验，已停止联网；等待本机选择，答复不交给模型或新增访问许可。');
              show('needs_user');
              const question = normalizeClarification({
                question: '站点要求跳转，但目标超出本次范围或无法核验。未请求新目标。你希望如何处理？两种选择都不授权继续访问。',
                choices: ['结束本次任务', '先人工核对目标，之后新建任务'] });
              const choice = await wait(run, () => clarify(question, { sessionId: run.requestId, requestId: rawTool.requestId,
                observationToken: crypto.randomBytes(24).toString('hex'), generation: 0, expiresAtMs: run.expiresAtMs,
                signal: run.controller.signal, current: () => live(run), answerUse: 'local-stop' }));
              run.redirectQuestionStatus = choice?.ok === true && choice.status === 'answered'
                && question.choices.includes(choice.selected) ? 'answered'
                : ['question_expired', 'question_refused', 'busy', 'cancelled'].includes(choice?.status) ? choice.status : 'question_refused';
              const notice = { answered: '本机选择已处理；原任务已结束，未新增访问许可。',
                question_expired: '本机选择等待已到期，提问已清除；未新增访问许可。',
                question_refused: '本机提问未建立，未继续操作。', busy: '已有其他提问，本次提问未建立。',
                cancelled: '本机提问已取消，未继续操作。' }[run.redirectQuestionStatus];
              run.toolStop = carryResponseFailure(carryTlsFailure(Object.freeze({ ...run.toolStop,
                error: run.toolStop.error + ' ' + notice }), run.toolStop), run.toolStop);
            }
            const searchMessages = { bing_no_results: '当前Bing页面显示本次查询的无结果提示；已停止，不推断源站或目标成功。',
              bing_structure_mismatch: 'Bing页面不符合当前候选结果读取结构；没有把缺失结果当作正常无结果，已停止。',
              bing_read_limit: 'Bing结果读取超过本次节点、条数或累计预算；已停止，不截断冒充完整。',
              // Diagnosis-carrying sub-codes: one shared code used to hide which structural
              // gate actually fired (the repeated lesson of this project).
              bing_denied_ready: '页面尚未完成加载，结果结构无法核验；已停止，不重试。',
              bing_denied_query: '本次查询不满足读取合同；已停止。',
              bing_denied_interactive: 'Bing页面含交互或隐私元素，候选读取合同不允许读取；已停止。',
              bing_denied_container: 'Bing页面缺少预期的结果容器或搜索表单结构；已停止，不把缺失当作无结果。',
              bing_denied_inputs: 'Bing页面表单含预期外的输入元素；已停止。',
              bing_denied_invisible: '结果容器或搜索框当前不可见；已停止。',
              bing_denied_no_rows: '结果容器内没有候选结果条目（页面结构与本机读取合同不符）；已停止，不推断目标完成。',
              bing_denied_row_shape: '结果条目结构与候选合同不符；已停止。',
              bing_denied_row_text: '结果条目的标题/摘要/链接不满足合同；已停止。',
              bing_denied_no_title: '未取得可用结果或页面标题；已停止。' };
            if (tool === 'web_read_search_results' && Object.hasOwn(searchMessages, answer?.code))
              run.toolStop = failure(answer.code, searchMessages[answer.code],
                answer?.detail && typeof answer.detail === 'object' ? answer.detail : null);
            void close(run); return run.toolStop || failure('web_tool_stopped', '浏览器操作未核实，已停止，不自动重试。');
          }
          if (tool === 'web_observe_draft') run.draftFields = answer.elements.filter(row => row.actionAvailable === true && row.ambiguous === false)
            .map(row => ({ ref: row.ref, name: row.name, snapshotRef: answer.snapshotRef }));
          if (tool === 'web_fill_draft') {
            const field = run.draftFields.find(row => row.snapshotRef === args.snapshotRef && row.ref === args.ref);
            if (!field) throw Error('draft_field_unverified');
            run.draftFields = [];
            run.draftRows = run.draftRows.filter(row => row.label !== field.name);
            run.draftRows.push(Object.freeze({ label: field.name, text: args.text }));
            run.preview = Object.freeze({ localDraftOnly: true, networkWrites: false, submitted: false, goalVerified: false,
              expiresAtMs: Math.min(run.expiresAtMs, now() + 15000), rows: Object.freeze([...run.draftRows]) });
            show('running', { ...view, draft: run.preview });
          }
          return answer;
        } catch { void close(run); return failure('web_tool_uncertain', '操作或观察结果不确定，已停止。'); }
        finally { run.toolBusy = false; }
      };
      // Initial navigation consumes an ordinary step and sequence number.
      stage = enterStage('initial_navigation');
      const first = await invoke({ requestId: run.requestId, sequence: 1, tool: 'web_navigate',
        args: { url: run.search ? webDocumentTarget(run.scope, 'search') : run.url } });
      if (!first.ok) return result = first;
      run.redirect = readDocumentRedirectReceipt(first);
      if (run.redirect) publish('running', `主进程已核验并跟随${run.redirect.redirectCount}次同站搜索跳转；离线浏览器按原查询地址呈现受限文档，不代表正在浏览实际跳转地址。`);
      if (run.search && !run.modelScope) return result = { ok: true, status: 'partial', outcome: 'partial', documentOutcome: 'document_loaded', goalVerified: false,
        text: '本次Bing查询文档已取得；搜索结果读取与模型回传尚未接入，未打开外站，也未验证搜索或整个任务完成。' };
      if (coordinator) {
        stage = enterStage('coordination');
        result = await wait(run, () => coordinator.run({ request, requestId: run.requestId,
          networkScope: run.scope, modelScope: run.modelScope, draftScope: run.draftScope, recipient: run.recipient, initial: first, invoke,
          signal: run.controller.signal, expiresAtMs: run.expiresAtMs,
          verifyDocument: () => wait(run, () => run.session.invalidateReferences()),
          onProgress: coordination => { if (!live(run)) throw Error('stopped');
            show('running', { ...coordination, ...(run.preview ? { draft: run.preview } : {}) }); publish('running', '公开计划已更新；步骤证据不等于整体目标完成。'); } }));
        if (!live(run) || result?.ok !== true || result.goalVerified !== false) throw Error('stopped');
        if (formDraft) result = { ...result, text: run.draftRows.length
          ? '临时页面副本中的草稿已核验；未同步网站、未提交。会话已关闭，以下仅为本次草稿短时预览。'
          : '尚无核验成功的本地草稿；未同步网站、未提交。',
          coordination: { ...result.coordination, ...(run.preview ? { draft: run.preview } : {}) } };
        // Own the returned envelope: final cleanup may downgrade it before the
        // awaiting caller receives it, even if a coordinator returned a frozen object.
        result = { ...result }; return result;
      }
      stage = enterStage('local_coordination');
      await wait(run, () => localCoordinator(Object.freeze({ task: request.task, invoke,
        remaining: () => Object.freeze({ steps: Math.max(0, request.maxSteps - run.steps), expiresAtMs: run.expiresAtMs }) })));
      if (!live(run)) throw Error('stopped');
      return result = { ok: true, status: 'partial', outcome: 'partial', documentOutcome: 'document_loaded', goalVerified: false,
        text: '已取得本次受限文档，尚未验证搜索结果或整个任务完成。' };
    } catch (error) {
      if (process.env.WEB_HOST_DEBUG) console.error('[host-throw]', error && error.message, '\n', error && error.stack);
      const diagnostic = readWebCoordinationFailure(error);
      const code = now() >= run.expiresAtMs ? 'time_limit' : run.cancelled ? 'cancelled'
        : diagnostic?.code || 'browser_task_stopped';
      stage = diagnostic?.stage || stage;
      return result = run.toolStop || failure(code, (coordinatorMessages[code]
        || '浏览器任务已停止或结果不确定。') + ` 阶段：${stage}；错误码：${code}。`
        + ' 浏览器会随本次任务结束关闭；没有自动重试，页面加载不代表任务完成。', error?.detail || (diagnostic?.readCheck ? { check: diagnostic.readCheck } : null));
    }
    finally {
      let cleanupSettled = false;
      // Only a normal, already host-verified Bing answer may wait for the SAME
      // known browser exit. Never retain drafts, site writes, failures or a
      // returned pending-task result for later resurrection.
      const answer = run.search && result?.ok === true && result.coordination?.answer;
      const waitForAnswerExit = answer?.kind === 'bing-search-results' && answer.expired !== true
        && Number.isSafeInteger(answer.expiresAtMs) && answer.expiresAtMs > now()
        && typeof manager.whenIdle === 'function';
      const discard = (code, message) => {
        for (const key of Object.keys(result)) delete result[key];
        Object.assign(result, failure(code, message));
      };
      try {
        cleanupSettled = await close(run);
        if (!cleanupSettled && run.cleanupPending && waitForAnswerExit && !run.cancelled && currentHost()) {
          stage = enterStage('browser_exit');
          run.exitWaitController = new AbortController();
          show('stopping');
          publish('stopping', '搜索结果已读回，正在核实本次浏览器退出；尚未交付摘要，不增加请求或预算。');
          try {
            const settled = await waitForComputerPreparation(() => track(run, () => manager.whenIdle()), {
              ...preparationClock, controller: run.exitWaitController,
              expiresAtMs: Math.min(run.expiresAtMs, answer.expiresAtMs),
              current: () => !run.cancelled && currentHost(), now,
            });
            const state = manager.diagnostics();
            if (settled?.ok === true && !state.activeSlots && !state.nativePending
                && ['ready', 'profile_limit'].includes(state.reason)) {
              cleanupSettled = true; run.cleanupPending = false;
            } else { run.cleanupPending = false; } // real cleanup failure, never partial success
          } catch {
            const code = run.cancelled ? 'cancelled' : now() >= run.expiresAtMs ? 'time_limit'
              : now() >= answer.expiresAtMs ? 'web_source_expired_or_changed' : 'browser_task_stopped';
            discard(code, code === 'web_source_expired_or_changed' ? '等待浏览器退出期间搜索摘要已过期，已清除；没有重查或续期。'
              : code === 'time_limit' ? '原任务期限已到，搜索摘要未交付；仍等待原退出结算，不重试。'
                : '本次结果交付已停止并清除摘要；没有恢复任务或重试。');
          }
        }
        // Cancellation/lock/deadline may race even a fast normal close. Revoked
        // action scope is expected during teardown; only independent task state
        // and the original evidence deadline govern this final presentation.
        if (waitForAnswerExit && result?.ok === true && (run.cancelled || !currentHost() || now() >= run.expiresAtMs || now() >= answer.expiresAtMs)) {
          const code = run.cancelled ? 'cancelled' : now() >= run.expiresAtMs ? 'time_limit'
            : now() >= answer.expiresAtMs ? 'web_source_expired_or_changed' : 'browser_task_stopped';
          discard(code, '本次搜索结果已取消、过期或环境已变化，未交付旧摘要；没有自动重试。');
        }
      }
      finally {
        if (!cleanupSettled && result?.ok === true) {
          // A return in try has already captured this object reference. Mutate
          // the host-owned envelope rather than reassigning an invisible replacement.
          for (const key of Object.keys(result)) delete result[key];
          Object.assign(result, failure(run.cleanupPending ? 'browser_cleanup_pending' : 'browser_cleanup_uncertain', run.cleanupPending
            ? '页面上下文已关闭，正在等待浏览器进程退出；本次任务已停止并清除预览，退出核实前不会开始新任务，也不自动重试。'
            : '临时浏览器清理未核实，任务已停止；没有自动重试或开始新任务。已丢弃结果预览，请先等待清理或重启应用。'));
        }
        // Presentation only, after the SAME host-owned cleanup/freshness gates.
        // Keep partial/goalVerified:false; a search snippet is not source verification.
        if (cleanupSettled && result?.ok === true && waitForAnswerExit) {
          result.code = 'web_search_results_read';
        }
        run.draftRows = []; run.draftFields = []; run.preview = null;
        run.returned = true;
        if (run.redirectQuestionRequested && !run.redirectQuestionStatus)
          run.redirectQuestionStatus = now() >= run.expiresAtMs ? 'question_expired' : run.cancelled ? 'cancelled' : 'question_refused';
        const stageDurations = stageMarks.map((row, index) => Object.freeze({
          stage: row.stage,
          durationMs: Math.max(0, (stageMarks[index + 1]?.atMs ?? now()) - row.atMs),
        })).filter(row => row.durationMs > 0);
        if (result?.ok === false) {
          // Only host-owned stage/code/counts. No task, provider message or page.
          try { onFailure(Object.freeze({ stage, code: result.code, steps: run.steps,
            ...(readTlsFailure(result) ? { tlsReason: readTlsFailure(result) } : {}),
            ...(result.code === 'web_response_denied' ? readResponseFailure(result) || {} : {}),
            ...(run.redirectQuestionStatus ? { questionStatus: run.redirectQuestionStatus } : {}),
            ...(typeof result?.detail?.check === 'string' ? { readCheck: result.detail.check } : {}),
            stageDurations })); } catch { /* logging cannot retry or grant */ }
        } else if (result?.ok === true) {
          // The approved per-stage timing contract, also on SUCCESS: the performance baseline
          // (R5/R6) is collected from ordinary successful runs, which previously logged nothing.
          // Same shape as onFailure carries - stage names and milliseconds, never content.
          try { onTiming(Object.freeze({ steps: run.steps, stageDurations })); } catch { /* timing cannot grant */ }
        }
        // Only publish terminal presentation after cleanup settles. Failed/cancelled
        // tasks must never resurrect plan, question or source contents. Visibility and
        // cleanup failures still clear the whole view; presentation grants no authority.
        if (cleanupSettled && currentHost()) {
          if (result?.ok && !run.cancelled) show(result.outcome, result.coordination
            || { planRevision: 0, nextDecision: 'finish', subgoals: [], missingInformation: [] });
          else show(run.cancelled || result?.code === 'cancelled' ? 'stopped' : 'uncertain',
            { planRevision: 0, nextDecision: 'finish', subgoals: [], missingInformation: [] });
        }
        try { publish(result?.ok ? result.code === 'web_search_results_read' ? 'search_results' : 'partial' : result?.code === 'browser_cleanup_pending' ? 'stopping' : result?.code === 'cancelled' ? 'stopped' : 'uncertain',
          (result?.text || result?.error || '浏览器任务未完成。')
            + (result?.ok && run.redirect ? ` 主进程已跟随${run.redirect.redirectCount}次同站搜索跳转；离线浏览器保留原查询地址，并非实时打开实际跳转地址。` : '')); } catch { /* no retry on notification failure */ }
        release(run); notify();
      }
    }
  }
  return Object.freeze({ run: raw => {
    if (isBusy()) return Promise.resolve(failure('browser_busy', messages.busy));
    const siteIntent = typeof raw?.request?.task === 'string' && resolveComputerIntent(raw.request.task).siteRender === true;
    if (Object.hasOwn(raw || {}, 'siteRender') || siteIntent) {
      lastMode = 'site'; show(null); return siteHost.run(raw);
    }
    lastMode = 'read'; siteHost.clear(); return runTask(raw);
  }, status, isBusy, cancel: () => { const read = cancel(), site = siteHost.cancel(); return read || site; }, publicState: () => {
    if (lastMode === 'site') return siteHost.publicState();
    if (!currentHost()) { show(null); return null; }
    if (view?.answer && now() >= view.answer.expiresAtMs) { const { answer: _old, ...rest } = view; show(view.phase, rest); }
    return view;
  },
    backendExited: epoch => { coordinator?.backendExited(epoch); if (active) release(active); notify(); },
    progress: () => siteHost.progress() || (active ? Object.freeze({ steps: active.steps, maxSteps: active.request.maxSteps,
      createdAtMs: active.createdAtMs, expiresAtMs: active.expiresAtMs,
      targetDisplayName: active.formDraft ? '后台受控浏览器（临时本地草稿，未同步网站）'
        : browserVisibility === 'background' ? '后台受控浏览器（静态只读）' : '独立受控浏览器（受限文档）' }) : null),
    diagnostics: () => Object.freeze({ ...manager.diagnostics(), taskPending: active?.pending || 0,
      taskActive: Boolean(active), modelUpload: false, input: false,
      coordinator: coordinator?.diagnostics() || null, site: siteHost.diagnostics() }),
    dispose: async () => { disposed = true; cancel(); const site = await siteHost.dispose(), read = await manager.dispose();
      return Object.freeze({ ...read, ok: read?.ok === true && site.ok === true }); } });
}
module.exports = { createWebTaskHost };
