'use strict';
const crypto = require('node:crypto');
const { normalizeComputerTaskRequest } = require('./computer-task-protocol');
const { resolveComputerIntent } = require('./computer-intent-router');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { createWebSiteAuthorizer, siteContextOptions } = require('./computer-web-site-scope');
const { createWebSiteTransport, attachWebSiteRelay } = require('./computer-web-site-relay');
const { waitForComputerPreparation } = require('./computer-task-preparation');
const { ARGS } = require('./computer-web-runtime-loader');
const { createWebSiteObserver } = require('./computer-web-site-observer');
const { createWebModelAuthorizer } = require('./computer-web-model-scope');
const { readWebCoordinationFailure } = require('./computer-web-coordinator');
const { PLAN_FAILURE_MESSAGES } = require('./computer-plan-diagnostics');
const { createPageCreationLease } = require('./computer-browser-page-creation');
const { createSiteInputScope } = require('./computer-web-site-input');
const { createSiteFormReader } = require('./computer-web-site-form');
const { createSiteTransactionSession } = require('./computer-web-site-transaction');
const { resolveSyntheticContract, matchesContract } = require('./computer-web-site-contract');
const { createSitePreparationScope, createSitePreparationRunner } = require('./computer-web-site-preparation');
const { PREPARE } = require('./computer-web-capabilities');
const { createSiteTransactionTransport } = require('./computer-web-site-transaction-transport');
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === fields.slice().sort().join(',');
const fail = (code, error) => ({ ok: false, code, error, goalVerified: false });
// Bootstrap remains upload-free. The distinct observation intent additionally
// requires a recipient-bound grant and the existing coordinator; no inputs.
function createWebSiteTaskHost({ driver, confirm = async () => false, current = () => false, busy = () => false,
  coordinator = null, confirmModel = async () => false,
  publish = () => {}, publishView = () => {}, onSettled = () => {}, transportDependencies = {},
  onEvent = () => {}, browserVisibility = 'visible', syntheticContract = null, now = Date.now,
  confirmTransaction = null, transactionTransportDependencies = {} } = {}) {
  if (confirmTransaction !== null && typeof confirmTransaction !== 'function') throw Error('invalid_transaction_confirmation');
  let active = null, healthy = true, disposed = false, view = null, expiryTimer;
  const used = new Set();
  const hostCurrent = () => { try { return !disposed && current() === true; } catch { return false; } };
  const notify = () => { try { onSettled(); } catch { /* UI only */ } };
  const event = (phase, run, code = null) => { try { onEvent(Object.freeze({ phase, code,
    v: 1, run: crypto.createHash('sha256').update(run.requestId).digest('hex').slice(0, 12),
    step: run.steps, sequence: run.lastToolSequence,
    stage: run.stage || 'authorization',
    resources: run.relay?.diagnostics().fulfilled || 0, nativePending: run.pending + (run.transport?.diagnostics().nativePending || 0),
    queued: run.relay?.diagnostics().queued || 0 })); } catch { /* diagnostics not permission */ } };
  function show(phase, site = null, coordination = null, transaction = null) {
    clearTimeout(expiryTimer);
    view = phase === null ? null : Object.freeze({ version: 1, phase, goalVerified: false, planRevision: 0,
      nextDecision: coordination?.nextDecision || (['planning', 'running'].includes(phase) ? 'observe' : 'finish'),
      subgoals: coordination?.subgoals || [], missingInformation: coordination?.missingInformation || [],
      ...(coordination ? { planRevision: coordination.planRevision } : {}),
      ...(site ? { site: Object.freeze(site) } : {}), ...(transaction ? { transaction: Object.freeze(transaction) } : {}) });
    try { publishView(view); } catch { /* presentation only */ }
    if (site) { expiryTimer = setTimeout(() => { if (view?.site === site) show(phase); }, Math.max(1, site.expiresAtMs - now())); expiryTimer.unref?.(); }
  }
  function release(run) {
    if (active !== run || !run.returned || !run.cleanupDone || run.pending || run.transport?.diagnostics().nativePending
        || run.relay?.diagnostics().pending || driver?.isBusy?.() || coordinator?.isBusy()
        || run.modelScope?.diagnostics().pending || run.transaction?.diagnostics().busy || run.formReader?.diagnostics().busy
        || run.transactionTransport?.diagnostics().busy) return;
    active = null;
    if (run.fenced) {
      show(healthy ? 'stopped' : 'uncertain');
      try { publish(healthy ? 'stopped' : 'uncertain', healthy ? '动态页面会话退出已结算；没有恢复旧结果或重试。' : '动态页面清理未核实；请重启应用后再试。'); } catch { /* UI only */ }
    }
    notify();
  }
  const live = run => active === run && !run.controller.signal.aborted && hostCurrent() && now() < run.expiresAtMs;
  function track(run, operation, late) {
    run.pending++;
    return Promise.resolve().then(operation).then(async value => {
      if (late && !live(run)) { await late(value); throw Error('stopped'); } return value;
    }).finally(() => { run.pending--; release(run); });
  }
  const wait = (run, operation, late, capture) => waitForComputerPreparation(() => {
    const pending = track(run, () => { if (!live(run)) throw Error('stopped'); return operation(); }, late);
    capture?.(pending); return pending;
  }, { controller: run.controller, expiresAtMs: run.expiresAtMs, current: () => live(run), now });
  function close(run) {
    if (run.cleanup) return run.cleanup;
    run.pageCreation?.beginCleanup(); run.browser?.beginCleanup?.(); run.controller.abort(); run.authorizer?.cancel();
    run.modelAuthorizer?.cancel(); run.modelScope?.revoke(); run.inputScope?.revoke();
      run.preparationScope?.revoke();
    run.siteAuthorizer?.cancel(); run.transport?.close(); run.transactionTransport?.close(); run.scope?.revoke(); run.network?.revoke();
    // G2-H1-3 占用合并：事务会话先撤回（迟到回调不复活），表单 reader 在 observer 之前释放
    //（reader 的 edits 账本取自 observer 的 inputSession，先释放 reader 再释放会话持有者）。
    run.transaction?.cancel();
    run.cleanup = (async () => {
      try {
        try { if (run.formReader) await track(run, () => run.formReader.dispose()); } catch { healthy = false; }
        try { if (run.observer) await track(run, () => run.observer.dispose()); } catch { healthy = false; }
        run.cleanupStage = 'context';
        try { if (run.context) await track(run, () => run.context.close()); } catch { healthy = false; }
        run.cleanupStage = 'browser'; if (run.browser) await track(run, () => run.browser.close());
        run.pageCreation?.browserExitConfirmed();
        if (run.pageAttempt) await run.pageAttempt.catch(() => {});
        // Reader disposal invalidates authority; it does not settle an already
        // issued DOM read. Close the browser first, then await those same reads.
        await Promise.allSettled([...run.transactionReads]);
        // Cancellation is not native settlement. Retain the same dialog,
        // POST/DNS/TLS/response-close owners until their actual work settles.
        await Promise.all([run.transaction?.whenIdle(), run.transactionTransport?.whenIdle()]);
      } catch { healthy = false; }
      finally { run.cleanupDone = true; release(run); }
    })();
    return run.cleanup;
  }
  function status() {
    if (active) release(active);
    const runtime = driver?.status?.(), reason = disposed ? 'exiting' : !healthy ? 'cleanup_failed'
      : active || coordinator?.isBusy() || busy() === true ? 'busy' : runtime?.available === true ? 'ready' : runtime?.reason || 'runtime_unavailable';
    return Object.freeze({ available: reason === 'ready', reason, input: false, modelUpload: false });
  }
  function cancel() {
    show(null); if (!active) return false;
    active.cancelled = true; void close(active); return true;
  }
  async function runTask(raw) {
    const observing = Object.hasOwn(raw || {}, 'siteObserve');
    const editing = Object.hasOwn(raw || {}, 'siteInput');
    // G2-H1-3（2026-10-16）：提交意图只认原文派生（intent.siteSubmit）；renderer 附加的布尔值
    // 既不能被 exact 接受，也会在下方与 intent 对照时被拒。提交必须同时具备输入能力。
    const submitting = Object.hasOwn(raw || {}, 'siteSubmit');
    if (!exact(raw, ['requestId', 'request', 'url', 'expiresAtMs', 'siteRender', ...(observing ? ['siteObserve'] : []), ...(editing ? ['siteInput'] : []), ...(submitting ? ['siteSubmit'] : [])]) || raw.siteRender !== true
        || editing && (raw.siteInput !== true || !observing)
        || submitting && (raw.siteSubmit !== true || !editing)
        || observing && (raw.siteObserve !== true || !coordinator)
        || !/^[a-f0-9]{48}$/.test(raw.requestId || '')
        || !exact(raw.request, ['protocolVersion', 'mode', 'task', 'maxSteps', 'maxDurationSeconds'])) return fail('invalid_request', '动态页面任务格式无效。');
    const normalized = normalizeComputerTaskRequest(raw.request), intent = normalized.ok && resolveComputerIntent(normalized.request.task);
    if (!normalized.ok || intent?.siteRender !== true || Boolean(intent.siteObserve) !== observing || Boolean(intent.siteInput) !== editing || Boolean(intent.siteSubmit) !== submitting || intent.url !== raw.url || !Number.isSafeInteger(raw.expiresAtMs)
        || raw.expiresAtMs <= now() || raw.expiresAtMs > now() + normalized.request.maxDurationSeconds * 1000)
      return fail('invalid_request', '仅明确的动态页面加载任务可进入；不从布尔值升级旧任务。');
    if (used.has(raw.requestId) || used.size >= 4096) return fail('expired_request', '任务标识已使用，不能重放。');
    if (!status().available || !hostCurrent()) return fail('busy', '运行时或其他任务尚未就绪。');
    const contract = submitting ? resolveSyntheticContract(raw.url, { contract: syntheticContract }) : null;
    if (submitting && !contract) return fail('site_submit_unavailable', '提交功能尚未开放；当前仅可信主机指定的自有合成业务可准备事务，没有启动浏览器或发送请求。');
    const run = { requestId: raw.requestId, request: normalized.request, url: raw.url, expiresAtMs: raw.expiresAtMs,
      controller: new AbortController(), pending: 0, steps: 0, returned: false, cleanupDone: false,
      toolIds: new Set(), lastToolSequence: 0, transactionReads: new Set() };
    active = run; used.add(raw.requestId); show('planning'); notify(); let result;
    const timer = setTimeout(() => { if (active === run) void close(run); }, Math.max(1, run.expiresAtMs - now())); timer.unref?.();
    try {
      // The ordinary network scope is only a private parent. It cannot issue a
      // request or launch here before the single native SITE proposal approves.
      run.authorizer = createWebRequestAuthorizer({ current: () => live(run), now, browserVisibility, confirm: async () => live(run) });
      run.network = await wait(run, () => run.authorizer.authorize({ requestId: run.requestId, task: run.request.task,
        url: run.url, search: null, maxSteps: run.request.maxSteps, maxDurationSeconds: run.request.maxDurationSeconds, expiresAtMs: run.expiresAtMs }));
      if (!run.network) return result = fail('site_authorization_denied', '原任务网络范围无效，未启动。');
      run.siteAuthorizer = createWebSiteAuthorizer({ current: () => live(run), now,
        confirm: (proposal, options) => track(run, () => confirm(proposal, options)) });
      run.scope = await wait(run, () => run.siteAuthorizer.authorize({ networkScope: run.network,
        resources: [{ url: run.url, type: 'document' }], automaticAssets: 'same-origin-bootstrap-v1', ...(editing ? { ordinaryInput: true } : {}) }));
      if (!run.scope) return result = fail('site_authorization_denied', '未批准动态页面范围，没有启动浏览器或发送站点请求。');
      run.offScope = run.scope.onRevoked(() => run.controller.abort()); event('authorized', run);
      if (editing) { run.inputScope = createSiteInputScope(run.scope, run.network); if (!run.inputScope) throw Error('site_input_denied'); }
      if (submitting) {
        run.preparationScope = createSitePreparationScope({ scope: run.scope, networkScope: run.network, inputScope: run.inputScope, contract });
        if (!run.preparationScope) throw Error('site_transaction_setup_failed');
      }
      if (observing) {
        run.recipient = await wait(run, () => coordinator.recipient({ signal: run.controller.signal, expiresAtMs: run.expiresAtMs }));
        run.modelAuthorizer = createWebModelAuthorizer({ confirm: (proposal, options) => track(run, () => confirmModel(proposal, options)),
          current: () => live(run), readRecipient: () => run.recipient, now });
        run.modelScope = await wait(run, () => run.modelAuthorizer.authorize({ requestId: run.requestId,
          networkScope: run.network, siteScope: run.scope, siteFields: true,
          ...(editing ? { siteInputScope: run.inputScope } : {}), ...(submitting ? { sitePreparationScope: run.preparationScope } : {}), recipient: run.recipient }));
        if (!run.modelScope) return result = fail('site_model_denied', '动态链接与普通字段标签回传未批准；没有启动浏览器或模型。');
      }
      run.transport = createWebSiteTransport({ ...transportDependencies, scope: run.scope, now, onSettled: () => release(run) });
      if (!run.transport) throw Error('transport');
      run.stage = 'launch';
      run.browser = await wait(run, () => driver.launch({ headless: browserVisibility === 'background',
        chromiumSandbox: true, timeout: Math.min(15000, run.scope.remainingMs()), args: [...ARGS] }, run.scope), value => value.close());
      run.stage = 'context';
      run.context = await wait(run, () => run.browser.newContext(siteContextOptions()), value => value.close());
      run.pageCreation = createPageCreationLease({ context: run.context,
        onUnexpectedClose: () => run.controller.abort() });
      run.stage = 'relay';
      run.relay = await wait(run, () => attachWebSiteRelay({ context: run.context, scope: run.scope,
        transport: run.transport, onSettled: () => release(run) }));
      run.stage = 'page';
      run.page = await wait(run, () => run.pageCreation.create(), value => value.close(), pending => { run.pageAttempt = pending; });
      if (!run.relay?.bindPage(run.page)) throw Error('page');
      show('running'); publish('running', observing ? '正在加载并观察动态链接与普通字段标签；按已批准范围交给固定模型，不读原值、不填写或提交。'
        : '正在加载动态页面；自动接纳受限同源脚本/样式/JSON，不回传模型，不填写或提交。');
      run.steps = 1;
      event('loading', run);
      run.stage = 'navigation';
      await wait(run, () => run.page.goto(run.url, { waitUntil: 'load', timeout: Math.min(8000, run.scope.remainingMs()) }));
      // A short bounded quiet period measures bootstrap completion, NOT business
      // success, arbitrary page timers or a license to keep a live session open.
      const quietDeadline = Math.min(run.expiresAtMs, now() + 8000);
      while (live(run)) {
        const state = run.relay.diagnostics();
        if (state.failure) throw Error('relay');
        if (!state.pending && now() - state.changedAt >= 200) break;
        if (now() >= quietDeadline) throw Error('settling');
        await wait(run, () => new Promise(resolve => setTimeout(resolve, 20)));
      }
      const state = run.relay.diagnostics();
      if (!live(run) || run.page.url() !== run.url || state.failure || state.pending || state.fulfilled < 1) throw Error('bootstrap');
      if (observing) {
        // Close bootstrap admission before any field observation/model turn.
        // No pending network request may cross this irreversible boundary.
        if (!run.relay.freezeBootstrap()) throw Error('site_network_not_drained');
        run.stage = 'observation';
        run.observer = await wait(run, () => createWebSiteObserver({ page: run.page, scope: run.scope,
          networkScope: run.network, includeFields: run.modelScope.allowsSiteFields(run.scope),
          inputScope: run.inputScope, relay: run.relay, now,
          onInputReady: submitting ? value => { run.inputSession = value.inputSession; run.observerReadBinding = value.readBinding; } : null }), value => value.dispose());
        // G2-H1-3 设计依据（2026-10-16 读码确认）：inputSession 的 claim 语义是
        // "Opt-in before the first write" —— owner 一旦建立，fill 会额外要求输入元素位于
        // 真实 form 内（computer-web-site-input.js:107-110），且 claim 之后 attempts>0 会拒绝
        // 再次 claim。因此来源账本与事务会话必须在**首次填写之前**建立（下方 coordinator 之前）。
        if (submitting) {
          try {
            if (!contract || !run.inputSession || typeof run.observerReadBinding !== 'function') throw Error('site_transaction_denied');
            run.formReader = await wait(run, () => createSiteFormReader({ inputSession: run.inputSession, scope: run.scope,
              networkScope: run.network, inputScope: run.inputScope, page: run.page,
              readBinding: run.observerReadBinding, contract }), value => value.dispose());
            if (confirmTransaction) run.transactionTransport = createSiteTransactionTransport({ ...transportDependencies,
              ...transactionTransportDependencies, scope: run.scope, networkScope: run.network, inputScope: run.inputScope,
              // G2-H4-D：把本任务已选定的自有合成业务合同交给传输层 —— 只有它才允许在**真实响应**上
              // 签发一次性业务证据。生产默认 syntheticContract=null → 这里为 null → 永不签发（不改变默认行为）。
              businessContract: contract, now, onSettled: () => release(run) });
            run.transaction = createSiteTransactionSession({ scope: run.scope, networkScope: run.network,
              inputScope: run.inputScope, readTransaction: options => {
                const reading = track(run, async () => {
                  const raw = await run.formReader.readTransaction(options);
                  if (!live(run) || options.signal.aborted || !matchesContract(raw, { contract }).ok) throw Error('site_transaction_contract_denied');
                  return raw;
                });
                run.transactionReads.add(reading);
                reading.finally(() => run.transactionReads.delete(reading)).catch(() => {});
                return reading;
              },
              // SITE/model scope consent is NOT transaction consent.
              confirm: (preview, options) => confirmTransaction ? track(run, () => confirmTransaction(preview, options)) : false,
              send: (request, options) => run.transactionTransport ? run.transactionTransport.send(request, options)
                : Promise.reject(Error('site_transaction_send_not_wired')),
              current: () => live(run), now });
            run.preparationRunner = createSitePreparationRunner({ preparationScope: run.preparationScope,
              transaction: run.transaction, readBinding: run.observerReadBinding, now });
          } catch {
            // Retain acquired owners for close(); no silent downgrade to G1.
            event('transaction_setup_failed', run, 'site_transaction_setup_failed');
            throw Error('site_transaction_setup_failed');
          }
        }
        const initial = await wait(run, () => run.observer.navigation());
        run.stage = 'coordination';
        result = await wait(run, () => coordinator.run({ request: run.request, requestId: run.requestId,
          networkScope: run.network, siteScope: run.scope, siteInputScope: run.inputScope, sitePreparationScope: run.preparationScope,
          modelScope: run.modelScope, recipient: run.recipient,
          initial, signal: run.controller.signal, expiresAtMs: run.expiresAtMs,
          invoke: async tool => {
            const filling = tool?.tool === 'web_fill_site';
            const preparing = tool?.tool === PREPARE.name;
            if (preparing && run.steps >= run.request.maxSteps) throw Error('site_transaction_budget_exceeded');
            if (!exact(tool, ['requestId', 'sequence', 'tool', 'args']) || !['web_observe', ...(editing ? ['web_fill_site'] : []), ...(submitting ? [PREPARE.name] : [])].includes(tool.tool)
                || !/^[a-f0-9]{48}$/.test(tool.requestId || '') || run.toolIds.has(tool.requestId)
                || (!filling && !exact(tool.args, [])) || !run.modelScope.allowsSiteObservation(run.scope)
                || filling && !run.modelScope.allowsSiteInput(run.inputScope)
                || preparing && (!run.writes || !run.modelScope.allowsSitePreparation(run.preparationScope) || !run.preparationRunner?.canPrepare())
                || run.preparationRunner?.isPrepared()
                || !Number.isInteger(tool.sequence) || tool.sequence <= run.lastToolSequence || tool.sequence > run.request.maxSteps
                || run.steps >= run.request.maxSteps || run.relay.diagnostics().failure) throw Error('site_tool_denied');
            run.toolIds.add(tool.requestId); run.lastToolSequence = tool.sequence;
            run.steps++;
            if (preparing) {
              run.stage = 'transaction-preparation'; event('transaction_prepare_started', run);
              try {
                const proof = await wait(run, () => run.preparationRunner.prepare());
                const { fieldCount, expiresAtMs } = run.preparationRunner.diagnostics();
                run.transactionPrepared = Object.freeze({ fieldCount, expiresAtMs });
                event('transaction_prepared', run); return proof;
              } catch { event('transaction_prepare_failed', run, 'site_transaction_not_prepared'); throw Error('site_transaction_not_prepared'); }
            }
            if (filling) {
              const written = await wait(run, () => run.observer.fill(tool.args)); run.writes = (run.writes || 0) + 1;
              return written;
            }
            const observed = await wait(run, () => run.observer.observe());
            run.observations = (run.observations || 0) + 1; return observed;
          }, onProgress: coordination => { if (live(run)) {
            show('running', null, coordination);
            publish('running', run.transactionPrepared ? '事务准备已核验，等待公开计划结束；尚未批准或发送。'
              : run.writes ? '普通字段写入已核验，正在核对剩余字段与事务准备；尚未提交。' : '正在观察动态页面普通字段。');
          } },
          verifyDocument: () => wait(run, () => run.observer.verify()) }));
        if (!live(run) || !await wait(run, () => run.observer.verify()).then(value => value.ok)
            || run.relay.diagnostics().failure) throw Error('site_document_changed');
        if (!run.observations) return result = fail('site_observation_missing', '模型未取得普通链接观察证据；未宣称观察完成，没有点击或输入。');
        if (editing && !run.writes) return result = fail('site_input_missing', '模型未取得普通字段写后证据；本次没有声称填写完成。');
        // H2: only the Agent tool can prepare after verified input; the
        // transaction session was established before the first input.
        // Diagnostics retain no plaintext/body hash/URL/approval token.
        if (submitting) {
          if (result?.ok !== true || result.coordination?.nextDecision !== 'finish') {
            return result = fail('site_coordination_incomplete', run.transactionPrepared
              ? '精确事务已准备，但协调尚未正常结束；没有批准或发送，不代表业务完成。'
              : '普通字段写入已核验，但模型提前结束，未完成事务准备与公开计划收口；没有批准或发送提交事务。');
          }
          // H2: the Agent tool is the ONLY prepare owner. No automatic second
          // call after coordination, and no success if the tool was omitted.
          if (!run.transactionPrepared) throw Error('site_transaction_not_prepared');
          if (confirmTransaction) {
            // G2-H4-C：事务状态 DTO。默认只有传输事实；**只有主机实际消费到私有业务证据**
            // 时才额外带上有限业务事实（记录号/服务版本），且 goalVerified 始终为 false
            // —— 业务创建成功不等于用户所有复合子目标完成，也不用于任何批准决策。
            const state = (status, attempted = false, responseStatus = null, business = null, reason = null) =>
              (run.transactionView = Object.freeze({ status, attempted, responseStatus, goalVerified: false,
                ...(reason === 'user_cancelled' ? { reason } : {}),
                ...(business ? { recordId: business.recordId, ...(business.serverRevision ? { serverRevision: business.serverRevision } : {}) } : {}) }));
            if (run.steps >= run.request.maxSteps) {
              state('not-sent'); return result = fail('site_transaction_budget_exceeded', '原任务步数不足，未打开提交核对或发送，没有延长预算。');
            }
            const review = run.preparationRunner.review();
            if (!review) { state('not-sent'); throw Error('site_transaction_not_prepared'); }
            run.steps++; run.stage = 'transaction-confirmation'; state('confirming');
            show('waiting', null, result.coordination, run.transactionView); event('transaction_confirmation_started', run);
            const approval = await wait(run, () => run.transaction.approve({ transactionId: review.transactionId, revision: review.revision }));
            if (!approval) {
              const userCancelled = run.transaction.diagnostics().declineReason === 'user_cancelled';
              state('not-sent', false, null, null, userCancelled ? 'user_cancelled' : null);
              event('transaction_not_sent', run, userCancelled ? 'user_cancelled' : null);
              return result = fail(userCancelled ? 'site_transaction_cancelled' : 'site_transaction_not_sent',
                userCancelled ? '你已取消本次提交；内容没有发送，也不会自动重试。'
                  : '本次提交未发送：未取得有效的最终批准，或核对期间内容、目标、期限发生变化；没有自动重试。');
            }
            run.stage = 'transaction-send'; state('sending');
            show('running', null, result.coordination, run.transactionView); event('transaction_send_started', run);
            const sent = await wait(run, () => run.transaction.execute(approval));
            const business = sent.business || null;
            state(business ? 'business-verified' : sent.status === 'response-received' ? 'response-received' : sent.attempted ? 'uncertain' : 'not-sent',
              sent.attempted, sent.responseStatus, business);
            event('transaction_send_finished', run, business ? 'business-verified' : sent.status);
            if (sent.status !== 'response-received') return result = fail(sent.attempted ? 'site_transaction_uncertain' : 'site_transaction_not_sent',
              sent.attempted ? '提交已尝试，但请求或结果未核实；结果不确定，不自动重试，请自行核对。' : '提交前内容或目标核验失败；没有发送，不自动重试。');
            if (business) return result = { ...result, ok: true, code: 'site_transaction_business_verified', goalVerified: false,
              text: `本次业务已核验：自有合成服务确知接受并写入本次精确内容（记录 ${business.recordId}）。这不等于任意网站的保存或提交，也不代表用户其余复合子目标完成；页面网络仍冻结，没有自动重试。` };
            return result = { ...result, ok: true, code: 'site_transaction_response_received', goalVerified: false,
              text: '一次精确请求的响应已收到；业务结果尚未核验，不代表保存或提交目标完成。页面网络仍冻结，没有自动重试。' };
          }
          return result = { ...result, ok: true, code: 'site_transaction_prepared', goalVerified: false,
            text: `普通字段已写入并核验；精确事务已准备（${run.transactionPrepared.fieldCount}个字段），尚未批准或发送。当前仅自有合成业务，网络仍冻结，不代表业务目标完成。` };
        }
        result = { ...result, text: editing
          ? `动态页面普通字段已写入并核验${run.writes || 0}次；网络保持冻结，未保存、同步站点或提交；不代表业务目标完成。`
          : '动态页面链接、普通字段标签观察与公开计划已返回；加载网络已冻结，没有读取正文或字段原值，未点击、填写或提交，不代表业务目标完成。' };
        return result;
      }
      result = { ok: true, code: 'site_bootstrap_loaded', goalVerified: false,
        text: `动态页面加载检查结束：${state.fulfilled}项受限资源；路由拦截${state.optionalBlocked}项可选请求（图片/字体等默认不加载，CSP拦截不计入此数）。未回传模型、未填写、未提交；不代表业务任务完成。`,
        site: { javaScript: true, input: false, submitted: false, modelUpload: false, resources: state.fulfilled,
          optionalBlocked: state.optionalBlocked, expiresAtMs: Math.min(now() + 15000, run.expiresAtMs) } };
      return result;
    } catch (error) {
      if (run.transactionView) {
        const attempted = run.transaction?.diagnostics().attempted === true;
        run.transactionView = Object.freeze({ status: attempted ? 'uncertain' : 'not-sent', attempted, responseStatus: null, goalVerified: false });
      }
      const coordination = readWebCoordinationFailure(error);
      const diagnostic = run.relay?.diagnostics().failure || run.transport?.diagnostics().lastFailure
        || coordination?.code || run.pageCreation?.failureCode()
        || (['site_input_denied', 'site_input_uncertain', 'site_transaction_setup_failed', 'site_transaction_not_prepared',
          'site_transaction_budget_exceeded'].includes(error?.message) ? error.message : null);
      event('failed', run, diagnostic || 'site_bootstrap_stopped');
      const labels = { site_transaction_setup_failed: '提交事务初始化失败，已停止；没有降级为普通填写或发送请求。',
        site_transaction_not_prepared: '普通字段可能已填写，但精确提交事务未准备成功；任务已停止，没有批准、发送或重试。',
        site_transaction_budget_exceeded: '原任务步数不足，未准备提交事务；没有延长预算或发送请求。',
        site_outbound_denied: '页面试图请求未授权地址、参数、方法或页面，已在出站前停止。',
        site_network_frozen: '加载阶段网络已冻结；页面的后续自动请求已拦截，任务停止，没有传送字段内容或重试。',
        site_input_outbound_denied: '普通输入期间出现自动请求，已在出站前阻断；结果不确定，任务已停止，没有保存或重试。',
        site_input_uncertain: '普通输入已尝试，但写后状态或退出未核实；结果不确定，未自动重试。',
        site_input_denied: '普通输入的字段身份、期限或许可未通过核验；未继续填写。',
        browser_context_closed: '浏览器在准备页面时意外关闭；任务已停止，等待本次浏览器退出核实，不自动重试。',
        browser_page_creation_failed: '浏览器未能创建本次页面；任务已停止，没有更换浏览器或关闭沙箱重试。',
        site_dns_denied: '站点DNS没有可核验的公网地址，未绕过Fake-IP或改变Clash。',
        site_response_denied: '响应类型、编码或状态不符合动态页面中继范围，未跟随跳转。' };
      if (run.transactionView?.attempted) return result = fail('site_transaction_uncertain', '提交已尝试，之后取消、超时或环境变化；结果不确定，不自动重试，请自行核对。');
      return result = fail(run.cancelled ? 'cancelled' : diagnostic || 'site_bootstrap_stopped',
        run.cancelled ? '动态页面任务已取消。' : labels[diagnostic] || (coordination
          ? `${PLAN_FAILURE_MESSAGES[coordination.code] || '动态观察协调已停止。'}阶段：${coordination.stage}；错误码：${coordination.code}。${editing ? '可能已发出普通输入，未保存或提交' : '未填写或提交'}，没有重试。`
          : '动态页面加载或观察未核实，已停止，没有重试或改用其他浏览器。'));
    } finally {
      clearTimeout(timer); const cleanup = close(run);
      let fence; await Promise.race([cleanup, new Promise(resolve => { fence = setTimeout(resolve, 2000); })]); clearTimeout(fence);
      const drained = run.cleanupDone && !run.pending && !run.transport?.diagnostics().nativePending
        && !coordinator?.isBusy() && !run.modelScope?.diagnostics().pending
        && !run.relay?.diagnostics().pending && !driver?.isBusy?.()
        && !run.transaction?.diagnostics().busy && !run.formReader?.diagnostics().busy && !run.transactionTransport?.diagnostics().busy;
      if (!drained) {
        const knownClose = run.cleanupStage === 'browser' && run.pending === 1
          && !coordinator?.isBusy() && !run.modelScope?.diagnostics().pending
          && !run.transport?.diagnostics().nativePending && !run.relay?.diagnostics().pending
          && !run.transaction?.diagnostics().busy && !run.formReader?.diagnostics().busy && !run.transactionTransport?.diagnostics().busy && healthy;
        if (!knownClose) healthy = false;
        run.fenced = true;
        if (result) { delete result.site; delete result.text; delete result.coordination; Object.assign(result, fail(knownClose ? 'browser_cleanup_pending' : 'browser_cleanup_uncertain',
          knownClose ? '正在等待本次浏览器退出结算；没有恢复任务或旧结果。' : '仍有未结算原生操作，结果不确定；停止后不重试。')); }
        show(knownClose ? 'stopping' : 'uncertain'); publish(knownClose ? 'stopping' : 'uncertain', result?.error || '正在停止。');
      } else if (!healthy) {
        if (result) { delete result.site; delete result.text; delete result.coordination; Object.assign(result, fail('browser_cleanup_uncertain', '动态页面资源清理未核实，原结果丢弃。')); }
        show('uncertain');
      } else { show(run.transactionView?.status === 'uncertain' ? 'uncertain' : result?.ok ? 'partial' : 'stopped', result?.ok ? result.site : null,
        result?.ok ? result.coordination : null, run.transactionView);
        // Publish while this run still owns its counters, before release clears it.
        // Business verification is a finite host receipt, not verification of every user subgoal.
        publish(run.transactionView?.status === 'uncertain' ? 'uncertain'
          : result?.ok && result.code === 'site_transaction_business_verified' && run.transactionView?.status === 'business-verified'
            ? 'business_verified' : result?.code === 'site_transaction_cancelled' ? 'cancelled' : result?.ok ? 'partial' : 'stopped',
          result?.error || result?.text || '动态页面任务已结束；请核对事务结果。'); }
      run.returned = true; release(run);
      run.offScope?.(); event(drained && healthy ? 'settled' : 'stopping', run, result?.code || 'site_bootstrap_stopped');
    }
  }
  return Object.freeze({ run: runTask, cancel, status, isBusy: () => { if (active) release(active); return !!active; },
    clear: () => show(null), publicState: () => { if (!hostCurrent()) return null; return view; },
    progress: () => active ? { steps: active.steps, maxSteps: active.request.maxSteps, expiresAtMs: active.expiresAtMs,
      createdAtMs: active.expiresAtMs - active.request.maxDurationSeconds * 1000,
      targetDisplayName: active.transactionView?.status === 'confirming' ? '精确事务待核对（尚未发送）'
        : active.transactionView?.status === 'sending' ? '精确事务一次发送（业务结果待核验）'
        : active.transactionView?.status === 'business-verified' ? '本次提交已核验'
        : active.transactionView?.status === 'response-received' ? '请求已发送（业务结果待核验）'
        : active.transactionView?.status === 'uncertain' ? '提交结果不确定'
        : active.transactionView?.status === 'not-sent' ? '本次事务未发送'
        : active.inputScope ? '动态普通字段输入（网络冻结，未提交）' : active.modelScope ? '动态链接与字段标签观察（无输入/提交）' : '动态页面加载（无模型回传/填写）' } : null,
    diagnostics: () => ({ taskActive: !!active, taskPending: active?.pending || 0, healthy,
      pageCreation: active?.pageCreation?.diagnostics() || null,
      relay: active?.relay?.diagnostics() || null, transport: active?.transport?.diagnostics() || null,
      transaction: active?.transaction?.diagnostics() || null, transactionPrepared: active?.transactionPrepared || null,
      transactionTransport: active?.transactionTransport?.diagnostics() || null }),
    dispose: async () => { disposed = true; clearTimeout(expiryTimer); if (active) await close(active);
      if (active) release(active); show(null); return Object.freeze({ ok: !active && healthy }); } });
}
module.exports = { createWebSiteTaskHost };
