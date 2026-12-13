'use strict';

const { createNamedLookupAudit } = require('./computer-named-lookup-audit');

// 电脑协助总入口由 main.js 拆出。运行状态依赖惰性注入，工厂创建时不提前读取主进程状态。
// 名称查找诊断只统计已发生的有限查找；不改变恢复顺序或主机许可。
// 文案与拒绝原因码（fresh_inspection_required / element_ref_geom_unavailable / search_enter_refused 等）
// 全部留在字符串字面量里，一个 deps 前缀都没有。

function createComputerToolRequest(deps) {
async function executeComputerToolRequest(args, request) {
  const context = deps.activeComputerAssist;
  if (!context || request.runId !== context.sessionId
      || !deps.computerRequestIsCurrent(context, request.requestId)) {
    return { ok: false, status: 'cancelled', error: '电脑协助已停止、超时或不属于当前授权任务。' };
  }
  context.activeRequestId = request.requestId;
  context.commitEvidenceCheck = null;
  const wait = context.actionWait || (operation => operation());
  if (context.authorization?.documentScope && !context.authorization.documentScope.permitsTool(request.toolName)) {
    deps.stopComputerSessionForSafety(context, 'observation_only', '本次新文档任务仅允许截图与等待；其他工具已拒绝。');
    return { ok: false, status: 'blocked', error: '只读查看不允许控件读取、滚动、输入、保存或切应用。' };
  }
  if (request.toolName === 'computer_ask_user' && !deps.normalizeClarification(args)) {
    deps.stopComputerSessionForSafety(context, 'question_refused', '问题涉及秘密、禁止范围或格式无效；没有请求用户回传。');
    return { ok: false, status: 'blocked', error: '不能通过提问索取秘密或批准禁止操作。' };
  }
  const seenToken = context.observationToken;
  const isReadOnly = ['computer_inspect_ui', 'computer_screenshot', 'computer_wait', 'computer_wait_for', 'computer_zoom'].includes(request.toolName);
  if (!isReadOnly && request.toolName !== 'computer_ask_user' && context.requiresFreshInputInspection) {
    // Refused before anything is sent, so hand the step back and name the one call that clears this
    // gate. Ending the run here killed run 9ef01a19d6c2 on 2026-10-19 03:30: the model had rolled
    // back a stale click, taken a screenshot, then asked to scroll - and got a dead task at 2/40.
    context.freshInspectionRefusals = (context.freshInspectionRefusals || 0) + 1;
    if (context.freshInspectionRefusals > deps.FRESH_INSPECTION_REFUSAL_LIMIT) {
      deps.stopComputerSessionForSafety(context, 'fresh_inspection_required', '恢复后反复没有重新检查控件；没有执行旧坐标输入。');
      return { ok: false, status: 'blocked', stepConsumed: false,
        error: '恢复后必须先重新检查输入框，不能直接使用旧引用或猜测坐标。没有发出输入。' };
    }
    return { ok: false, status: 'fresh_inspection_required', stepConsumed: false,
      error: '这一步没有执行，也没有发出任何输入：上一次动作被本机退回（或刚从暂停恢复）后，必须先调 computer_inspect_ui 取一次新的控件检查，再重提这一步。只读截图不算控件检查。' };
  }
  const budget = isReadOnly
    ? context.session.consumeReadOnlyStep()
    : context.session.consumeAction(context.observationToken);
  if (!budget.ok) {
    // Say what actually happened: a stale screenshot and a spent budget are different
    // repairs, and the old shared wording reported both as "out of steps".
    const budgetMessage = budget.status === 'stale_observation'
      ? '这张截图已经过期（中间刷新过画面），这一步没有执行，画面也没有变。请用最新截图重新操作一次。'
      : budget.status === 'expired'
        ? '本次电脑协助的时长已经到上限。'
        : budget.status === 'limit_reached'
          ? '本次电脑协助的步数已经到上限。'
          : '这一步没有执行（状态：' + (budget.status || 'unknown') + '）。';
    return { ok: false, status: budget.status, stepConsumed: false, error: budgetMessage };
  }
  context.stepConsumed = !isReadOnly;
  // The exact token this request consumed. A refusal hands back this one and nothing else, so a
  // pending token left by an earlier request can never be refunded by a later one.
  context.consumedActionToken = isReadOnly ? '' : seenToken;
  deps.publishComputerAssistStatus('running', `${isReadOnly ? '只读观察（不扣动作步数）' : `第 ${budget.steps + (context.authorization?.schedulingSteps || 0)} 步`}：${deps.ACTION_LABELS[request.toolName] || '检查动作'}。`, request.toolName);

  const stillCurrent = () => !context.toolAbortController?.signal.aborted && deps.computerRequestIsCurrent(context, request.requestId);

  // 条件等待必须排在前台检查之前，否则"等窗口回到前台"会被前台检查先拒绝；它自己承担参数校验与超时。
  const conditionWait = await deps.handleComputerConditionWait({ args, request, context, stillCurrent, wait, deps: deps.computerObservationToolDeps() });
  if (conditionWait) return conditionWait;

  // The target check is a native probe: a throw here (helper missing, spawn failure, IPC timeout) used
  // to skip every branch below and land in the handler's tool_failed arm. Classify it as a zero-input
  // refusal instead, so the rollback channel can hand this step back. The recovery sits on the probe's
  // own promise, never around wait(): wait() also rejects when the request fence aborts or expires, and
  // that rejection is how a pause or the deadline is classified - catching it here would turn both
  // into a native failure.
  const targetFailure = {};
  const targetCheck = await wait(() => deps.recoverNativeProbe(targetFailure,
    () => deps.inspectComputerTargetBinding(context.binding, { requireForeground: true })));
  if (targetFailure.error) return deps.computerNativeThrowReceipt(context, 'target_check', targetFailure.error);
  if (!targetCheck.ok) {
    if (context.windowLease && context.session.get().generation !== request.generation) {
      return { ok: false, status: 'paused', stepConsumed: !isReadOnly, error: '窗口检查期间任务已暂停，旧提案作废。' };
    }
    if (context.windowLease && !context.inputInFlight && !context.manualPause) {
      void deps.refreshComputerWindowLease(context);
      return { ok: false, status: 'paused', stepConsumed: !isReadOnly, error: '旧窗口帧已变化；先冻结并重拍，不执行旧提案。' };
    }
    deps.stopComputerSessionForSafety(context, targetCheck.status || 'target_changed', targetCheck.error);
    return { ok: false, status: targetCheck.status || 'target_changed', error: targetCheck.error };
  }
  if (!stillCurrent()) return { ok: false, status: 'cancelled', error: '电脑协助已停止；没有开始新动作。' };

  if (request.toolName === 'computer_ask_user') return deps.askComputerTaskQuestion(context, args, request, seenToken);
  if (request.toolName === 'computer_switch_app') return deps.switchComputerApplication(context, args.app_ref);
  if (context.applicationScopes && request.toolName === 'computer_hotkey' && ['CTRL+C', 'CTRL+V'].includes(args.combo.toUpperCase())) {
    // Nothing reached the keyboard helper: a policy refusal with zero input hands the step
    // back instead of ending the run. The engine already hides these combos from the enum;
    // this is the layer for a model that replays parameters from an earlier task.
    return { ok: false, status: 'clipboard_scope_required', stepConsumed: false,
      error: '剪贴板来源和去向未经单独批准；本批不开放跨应用复制粘贴。这次没有发出任何输入：改用 computer_transfer_text，或把这一步换成窗口内的点击与输入。' };
  }

  // 只读观察族（等待/截图/局部放大/控件检查）：判定顺序与短路点留在本函数，实现放在文件末尾。
  const readOnlyReceipt = await deps.handleComputerReadOnlyObservation({ args, request, context, stillCurrent, wait, deps: deps.computerObservationToolDeps() });
  if (readOnlyReceipt) return readOnlyReceipt;

  // 元素调用 / 定向写入 / 两应用文字传输：三个工具共用一条前置校验，实现放在文件末尾。
  const elementTextReceipt = await deps.performComputerElementTextTool(args, request, context, stillCurrent, wait);
  if (elementTextReceipt) return elementTextReceipt;

  // A ref-aimed step names a control the host measured in the last snapshot, so its point is
  // computed here instead of being eyeballed by the model. Everything after this block is the
  // unchanged pixel path - projection, native hit test, policy, confirmation, expected-target
  // binding - so a ref never buys a weaker gate than a coordinate.
  let refAimed = null;
  if (['computer_click', 'computer_type_text'].includes(request.toolName)) {
    const refTarget = deps.refAimedComputerTarget(context, args);
    if (refTarget?.code) {
      // rect 与 detail 是「为什么算不出点」的唯一证据：真机下一轮就能看出 Edit 的 UIA 矩形
      // 是不是 0×0，而不必再猜一次。两者都走闭集，不落控件名字或内容。
      deps.logComputerDiagnostic(context, 'target_policy', { tool: request.toolName, requestId: request.requestId,
        status: 'denied', reason: refTarget.code, detail: refTarget.detail || '', rect: refTarget.rect });
      deps.log('Computer control ref refused', 'tool=' + request.toolName + '; reason=' + refTarget.code
        + '; detail=' + (refTarget.detail || 'none')
        + '; ref=' + (refTarget.ref || 'none'));
      // Two aims cannot describe one step. Nothing was inspected, so name the cause the model can
      // act on instead of the generic argument-validation message.
      if (refTarget.code === 'element_ref_conflict') {
        return { ok: false, status: 'element_ref_conflict', stepConsumed: false,
          error: '这一步同时给了控件编号 ref 和坐标（或 target_text）；只能选一种瞄准方式，没有发出任何输入。' };
      }
      const refMessage = refTarget.code === 'element_ref_missing'
        ? '这个控件编号在最新的控件快照里找不到了'
        : deps.ZERO_INPUT_REFUSALS[refTarget.code] || '这个控件现在不可用或者已经不在画面里';
      const rolledBackRef = deps.rollbackComputerStep(context, refTarget.code, refMessage);
      if (rolledBackRef) return rolledBackRef;
      deps.stopComputerSessionForSafety(context, refTarget.code, refMessage + '；没有发出任何输入。');
      return { ok: false, status: 'blocked', error: refMessage + '；没有发出任何输入，也不会按目测坐标重试。' };
    }
    if (refTarget) {
      refAimed = refTarget;
      // One ref, one step: the snapshot token is consumed exactly like computer_invoke_element's.
      context.uiaSnapshotToken = '';
      args = { ...args, x: refTarget.point.x, y: refTarget.point.y };
      delete args.ref;
      deps.log('Computer control ref resolved', 'tool=' + request.toolName + '; ref=' + refTarget.ref
        + '; x=' + refTarget.point.x + '; y=' + refTarget.point.y + '; control=' + refTarget.metadata.controlType);
    }
  }

  // 2026-10-21 real machine: the model sent computer_click{target_text} alone, which the tool
  // description allows, and the projection refused it for carrying no coordinate. The probe only
  // lets the unchanged pipeline run: the helper resolves the label itself and the hit test below
  // overwrites this point with the centre it measured, or the step is refused - the probe is
  // never the click.
  const namedProbeAimed = request.toolName === 'computer_click'
    && typeof args.target_text === 'string' && args.target_text.trim() !== ''
    && !Number.isInteger(args.x) && !Number.isInteger(args.y);
  const mapped = deps.mapComputerInputAction(
    request.toolName, namedProbeAimed ? { ...args, x: 500, y: 500 } : args,
    context.mapping, context.binding.clientRect,
    { windowRect: context.binding.windowRect, clientRect: context.binding.clientRect, dpi: context.binding.dpi },
  );
  if (!mapped) return { ok: false, status: 'denied', stepConsumed: false, error: '坐标超出最新截图客户区或动作参数无效；这一步没有执行。' };

  let targetMetadata = null;
  let searchedForName = false;
  const targetProofs = [];
  if (request.toolName !== 'computer_hotkey') {
    const points = request.toolName === 'computer_drag' ? [mapped.start, mapped.end] : [mapped.point];
    // A ref-aimed element contributes its own identity to the policy list, so a control whose
    // label is irreversible or sensitive is judged by that label even when the point lands on
    // its container. A coordinate-aimed step keeps the list empty here and fills it below.
    const metadataList = refAimed ? [refAimed.metadata] : [];
    // The normalized point behind each projected point, for the C4 diagnosis line only.
    // A named click has no trustworthy coordinate of its own: the helper resolves the label
    // inside the target process and re-tests the resulting point.
    const namedText = request.toolName === 'computer_click' && typeof args.target_text === 'string'
      ? args.target_text.trim() : '';
    const lookupAudit = namedText ? createNamedLookupAudit((...values) => deps.log(...values), {
      runId: context.sessionId, requestId: request.requestId,
    }) : null;
    const measureLookup = (phase, operation) => lookupAudit ? lookupAudit.track(phase, operation) : operation();
    const normalizedPoints = namedText
      ? [{ x: 0, y: 0 }]
      : request.toolName === 'computer_drag'
        ? [{ x: args.start_x, y: args.start_y }, { x: args.end_x, y: args.end_y }]
        : [{ x: args.x, y: args.y }];
    for (let pointIndex = 0; pointIndex < points.length; pointIndex += 1) {
      const point = points[pointIndex];
      let hit = null;
      try {
        for (let namedAttempt = 0; ; namedAttempt += 1) {
          // A thrown hit test is a zero-input refusal, not a dead run: it must reach the branches below
          // as a receipt instead of leaving through the handler's tool_failed arm. The recovery stays on
          // the probe's promise so a fence abort or expiry is still classified as a pause/deadline.
          const hitFailure = {};
          hit = await measureLookup('lookup', () => wait(() => deps.recoverNativeProbe(hitFailure,
            () => deps.runWindowsInputScript('hitTest', deps.computerNativeTarget(context.binding), {
              x: point.screenX,
              y: point.screenY,
              action: {
                expectedWindowRect: context.binding.windowRect,
                expectedClientRect: context.binding.clientRect,
                expectedDpi: context.binding.dpi,
                ...(namedText ? { namedText } : {}),
                // A ref names a control, not the pixels it had when the snapshot was taken. The
                // helper re-finds that control by this identity and aims at the rectangle it holds
                // now, before any ownership or safety check judges the point.
                ...(refAimed && Array.isArray(refAimed.metadata?.runtimeId) && refAimed.metadata.runtimeId.length
                  ? { refRuntimeId: refAimed.metadata.runtimeId,
                    ...(refAimed.metadata.controlType ? { refControlType: refAimed.metadata.controlType } : {}) }
                  : {}),
              },
            }))));
          if (hitFailure.error) return deps.computerNativeThrowReceipt(context, 'hit_test', hitFailure.error);
          // A name can be missing only because it is scrolled out of view. Look again after
          // scrolling, instead of handing the model a miss it would have to guess its way out of.
          // "The window could not be read" is not "the row is gone": the hole may be a subtree
          // that scrolling brings back, so it rides the very same sweep instead of ending the step.
          // A hit test aimed at the client centre can land on *something* (a search result row, an
          // empty panel) while the name itself was never placed. ok alone does not mean "found", so a
          // probe without namedPoint still counts as a miss and keeps the sweep going.
          const namedPlaced = Number.isInteger(hit?.namedPoint?.x) && Number.isInteger(hit?.namedPoint?.y);
          // Only a probe (target_text with no coordinates) needs the helper's own measurement. When
          // the model also gave a point, that point is a real screenshot measurement and keeps the
          // old behaviour; without one, a hit that placed no name is still a miss.
          const namedMissing = namedText !== '' && (hit.ok === false
            ? ['named_target_missing', 'named_target_unreadable']
              .some(status => hit.status === status || hit.error === status)
            : namedProbeAimed && !namedPlaced);
          if (!namedMissing) break;
          if (namedAttempt < deps.NAMED_SCROLL_PLAN.length) {
            if (!(await measureLookup('scroll', () => deps.scrollForNamedTarget(wait, context, namedAttempt)))) break;
            continue;
          }
          // The sweep is over. Type the name into the window own search box once, then
          // re-run the very same named lookup so the click still lands on a verified label.
          if (searchedForName) {
            await measureLookup('dismiss', () => deps.dismissNamedTargetSearch(wait, context));
            break;
          }
          searchedForName = true;
          if (!(await measureLookup('search', () => deps.searchForNamedTarget(wait, context, namedText)))) break;
          await measureLookup('settle', () => new Promise((resolve) => setTimeout(resolve, deps.NAMED_SEARCH_SETTLE_MS)));
        }
      } finally { lookupAudit?.finish(); }
      // Last resort before refusing: the picture the model already holds can still show the name
      // even when no control exports it (WeChat draws its own list rows). Windows OCR reads that
      // same picture locally - no extra model round trip, and no recognised word is logged or sent
      // anywhere. The point it names is hit-tested again, so the row still has to survive every
      // ownership and safety check below before anything is clicked.
      const namedUnplaced = () => hit.ok && namedProbeAimed
        && !(Number.isInteger(hit?.namedPoint?.x) && Number.isInteger(hit?.namedPoint?.y));
      // A helper that refuses outright is as blind as one that never placed the name:
      // "several controls carry this name" without their coordinates, or a subtree it could
      // not read, leaves nothing to act on. The picture can still settle it, so it rides the
      // same last resort - but only when the refusal carried no candidate of its own.
      const namedBlind = hit.ok !== true && namedProbeAimed
        && ['named_target_ambiguous', 'named_target_missing', 'named_target_unreadable']
          .some(status => hit.status === status || hit.error === status)
        && !(Array.isArray(hit.namedCandidates) && hit.namedCandidates.length);
      if (namedUnplaced() || namedBlind) {
        const ocrReading = await wait(() => deps.computerOcr.findTextPoint({
          dataUrl: context.observation?.dataUrl,
          text: namedText,
          mapping: context.mapping,
          clientRect: context.binding.clientRect,
        }));
        deps.log('Computer named target text scan', deps.computerOcr.describeOcrResult(ocrReading?.result));
        if (ocrReading?.point) {
          const ocrFailure = {};
          const ocrHit = await wait(() => deps.recoverNativeProbe(ocrFailure,
            () => deps.runWindowsInputScript('hitTest', deps.computerNativeTarget(context.binding), {
              x: ocrReading.point.screenX,
              y: ocrReading.point.screenY,
              action: {
                expectedWindowRect: context.binding.windowRect,
                expectedClientRect: context.binding.clientRect,
                expectedDpi: context.binding.dpi,
              },
            })));
          if (ocrFailure.error) return deps.computerNativeThrowReceipt(context, 'hit_test', ocrFailure.error);
          if (ocrHit?.ok === true) {
            // Measured, not guessed: the helper just confirmed this point belongs to the target
            // window, so it may stand in for the automation point the name never produced.
            ocrHit.namedPoint = { x: ocrReading.point.screenX, y: ocrReading.point.screenY };
            ocrHit.namedSource = 'ocr';
            hit = ocrHit;
            deps.log('Computer named target found by text', 'ocr=1; rule=' + String(ocrReading.result?.rule || 'unknown')
              + '; ms=' + Number(ocrReading.result?.ms || 0) + '; control=' + deps.readComputerHitMetadata(ocrHit).controlType);
          } else {
            deps.log('Computer named target text refused', 'status=' + String(ocrHit?.status || 'unknown'));
          }
        }
      }
      if (namedUnplaced()) {
        // The probe point hit a control that is not the row this step asked for. Refunding a named
        // miss is honest; clicking the control under the probe would be the wrong row entirely.
        deps.log('Computer named target unresolved',
          'tool=' + request.toolName + '; searched=' + (searchedForName ? 1 : 0)
          + '; control=' + deps.readComputerHitMetadata(hit).controlType);
        return { ok: false, status: 'named_target_missing', stepConsumed: false,
          error: '按名字没有找到「' + namedText.slice(0, 40) + '」这一行：滚动扫过一遍、用窗口自带的搜索框查过、也用本机文字识别在画面上找过一遍，屏幕上没有带这个名字的可点控件（探针点虽然落在别的控件上，但那不是它）。这次没有点击；请先 computer_screenshot 或 computer_inspect_ui 看清名字所在的位置再试。' };
      }

      // Two rows can carry the very same name: a search panel that shows one contact twice, or a
      // list row and a copy of it. When every candidate label is exactly the name that was asked
      // for, the name is not ambiguous at all - only its position is. Take the topmost one, which
      // is what a person does with a search result, and let the checks below judge that point.
      const namedExactDuplicates = () => !hit.ok
        && (hit.status === 'named_target_ambiguous' || hit.error === 'named_target_ambiguous')
        && Array.isArray(hit.namedCandidates) && hit.namedCandidates.length > 1
        && hit.namedCandidates.every(candidate => typeof candidate?.label === 'string'
          && candidate.label.replace(/\s+/g, '') === namedText.replace(/\s+/g, '')
          && Number.isInteger(candidate?.x) && Number.isInteger(candidate?.y));
      if (namedExactDuplicates()) {
        const chosen = hit.namedCandidates.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x))[0];
        deps.log('Computer named target narrowed',
          'status=named_target_ambiguous; of=' + hit.namedCandidates.length
          + '; chosen=' + String(chosen.controlType || 'unknown') + '@' + chosen.x + ',' + chosen.y
          + '; reason=identical_exact_names');
        hit = { ...hit, ok: true, status: 'ok', error: undefined,
          namedPoint: { x: chosen.x, y: chosen.y }, namedSource: 'narrowed' };
      }
      if (!hit.ok) {
        // Record the whole geometry chain before stopping, so the refusal is explained
        // rather than left to a screenshot guess. Diagnosis only; the status decides.
        deps.publishComputerGeometryDiagnostics(context, hit.status,
          { normX: normalizedPoints[pointIndex]?.x, normY: normalizedPoints[pointIndex]?.y,
            imageX: point.imageX, imageY: point.imageY, screenX: point.screenX, screenY: point.screenY },
          hit.geometry);
        if (refAimed && (hit.status === 'ref_target_missing' || hit.error === 'ref_target_missing')) {
          const missingMessage = deps.refMissingMessage(refAimed.ref, hit);
          deps.log('Computer control ref missing', 'tool=' + request.toolName + '; ref=' + refAimed.ref
            + '; scan=' + String(hit.refScan || 'unknown')
            + (hit.foundControlType ? '; found=' + String(hit.foundControlType) : ''));
          deps.logComputerDiagnostic(context, 'target_policy', { tool: request.toolName, requestId: request.requestId,
            status: 'denied', reason: 'ref_target_missing' });
          const missingRollback = deps.rollbackComputerStep(context, 'ref_target_missing', missingMessage);
          // Same hand-back as the other zero-input refusals: the receipt keeps the generic
          // retry_after_rollback status, the message names this cause.
          if (missingRollback) return missingRollback;
          deps.stopComputerSessionForSafety(context, 'ref_target_missing', missingMessage);
          return { ok: false, status: 'blocked', stepConsumed: false, error: missingMessage };
        }
        const namedFailure = ['named_target_missing', 'named_target_ambiguous', 'named_target_invalid',
          'named_target_unreadable']
          .find(status => hit.status === status || hit.error === status);
        if (namedFailure) {
          // A label that resolves to nothing (or to several controls) means the window does
          // not show what the model named. Nothing was sent, so refund the step and let it
          // scroll, re-read the screen, or name a row that is actually visible.
          deps.log('Computer named target refused before input', `status=${namedFailure}; scan=${hit.namedScan || 'null'}; trunc=${hit.namedScanTruncated === true ? 1 : 0}; errors=${Number.isInteger(hit.namedScanErrors) ? hit.namedScanErrors : '?'}; hits=${Array.isArray(hit.namedCandidates) ? hit.namedCandidates.length : 'null'}; keys=${Object.keys(hit).filter(key => /^[A-Za-z]{1,24}$/.test(key)).join(',')}`);
          const frame = [context.binding?.clientRect, context.binding?.windowRect]
            .find(rect => rect && Number.isFinite(rect.width) && rect.width > 0 && Number.isFinite(rect.height) && rect.height > 0);
          const namedCandidates = namedFailure === 'named_target_ambiguous' && Array.isArray(hit.namedCandidates)
            ? hit.namedCandidates.slice(0, 5).map(candidate => {
              const label = typeof candidate?.label === 'string' ? candidate.label.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 24) : '';
              if (!frame || !Number.isInteger(candidate?.x) || !Number.isInteger(candidate?.y)) return label ? '「' + label + '」' : '';
              // Tool coordinates are per-mille of the client area (0..1000), not 0..1.
              const nx = Math.round(Math.min(1, Math.max(0, (candidate.x - frame.x) / frame.width)) * 1000);
              const ny = Math.round(Math.min(1, Math.max(0, (candidate.y - frame.y) / frame.height)) * 1000);
              return '「' + (label || '未命名') + '」（约 ' + nx + ',' + ny + '）';
            }).filter(Boolean)
            : [];
          if (namedFailure === 'named_target_ambiguous') {
            // The refusal hands the model coordinates; the log has to keep the same facts, or the
            // only record of "why was a plainly visible row refused" is the model's retelling.
            // Labels stay out of the log - a control name can be a person or a chat - only their length.
            const audit = Array.isArray(hit.namedCandidates)
              ? hit.namedCandidates.slice(0, 5).map(candidate => (candidate?.controlType || 'unknown')
                + '@' + (Number.isInteger(candidate?.x) ? candidate.x : '?') + ',' + (Number.isInteger(candidate?.y) ? candidate.y : '?')
                + '(labelLen=' + (typeof candidate?.label === 'string' ? candidate.label.length : 0) + ')').join('; ')
              : 'none';
            deps.log('Computer named target candidates', 'status=' + namedFailure + '; ' + (audit || 'none'));
          }
          const namedMessage = namedFailure === 'named_target_ambiguous'
            ? namedCandidates.length
              ? '屏幕上这些控件都带着这个名字：' + namedCandidates.join('、') + '（坐标是 0~1000 的 x,y）。这次没有输入，请挑一个，用 computer_click 的 x/y 直接点它（不要传 target_text）。'
              : '有多个控件写着这个名字，无法确定点哪一个，没有输入。请改用坐标点，或换一个只出现一次的名字。'
            : namedFailure === 'named_target_invalid'
              ? 'target_text 不合法（空白或超过 80 字），没有输入。请传界面上实际显示的那一小段文字。'
              : namedFailure === 'named_target_unreadable'
                ? '窗口这次没读全：屏幕上有控件或整棵子树读不出来，所以「' + namedText.slice(0, 40)
                  + '」既没找到、也不能断定它不存在。没有输入。请先用 computer_inspect_ui 重新看一眼，'
                  + '再按截图里的坐标点，别再用同一个名字重试。'
                : '当前窗口里找不到写着这个名字、且在屏幕上可见的控件（'
                  + lookupAudit.recoveryDescription() + '），没有点击目标条目。'
                  + '请从最新截图里挑一个看得到的条目，或换一个名字；'
                  + '自己补滚时 up 和 down 都要试，别只朝一个方向连滚同一个点。'
                  + '搜索面板顶部的「搜索聊天记录」「搜一搜」这类导航行主机一律不点（点开会抢走前台），所以名字只出现在那里时也算缺失。'
                  + (hit.namedScan === 'incomplete'
                    ? '（提醒：这次扫描因为节点预算用尽没走完，屏幕角落可能还有没看到的地方。）' : '');
          return { ok: false, status: namedFailure, stepConsumed: false, error: namedMessage };
        }
        if (['point_obscured', 'point_outside_client'].includes(hit.status)) {
          // Nothing was sent. A point the model can simply replace must not end the whole
          // task (2026-10-17: a search panel covered it and the run died at 5/40). The
          // status stays descriptive; the refund tells the engine to let the model retry.
          const covering = typeof hit.obscuredBy === 'string' ? hit.obscuredBy.replace(/[^\w.-]/g, '').slice(0, 40) : '';
          const ownPopup = hit.ownPopup === true;
          const popupReason = typeof hit.popupReason === 'string' ? hit.popupReason.replace(/[^\w]/g, '').slice(0, 40) : '';
          deps.log('Computer point refused before input',
            `status=${hit.status}; covering=${covering || 'unknown'}; ownPopup=${hit.ownPopup === true}; popupReason=${popupReason || 'none'}`);
          return { ok: false, status: hit.status, stepConsumed: false,
            error: hit.status === 'point_obscured'
              ? ownPopup
                ? hit.popupUnsafe === true
                  ? '这个弹层里的位置不能点：要么不是普通列表项，要么标签属于会切换界面或破坏性的操作（例如「搜索网络结果」）。没有输入。请点具体的会话或联系人条目，或按 ESC 关掉浮层改在目标窗口里找。'
                  : '这个位置在目标应用自己的弹层里（例如搜索结果浮层），主机目前只允许在目标窗口内点击，没有输入。可以先按 ESC 关掉浮层，或改用其他做法（例如在目标窗口里直接找会话）。'
                : `这个位置被另一个应用的窗口盖住了（不是目标应用${covering ? `，是「${covering}」` : ''}），没有输入。请把挡住的窗口移开或最小化，也可以换一个位置再试。`
              : '这个位置不在目标窗口内，没有输入。请按最新截图重新选点。' };
        }
        if (['target_not_foreground', 'target_geometry_changed'].includes(hit.status)) {
          // 窗口被拖动/移动、或目标被切到后台：有窗口租约的任务改为"冻结 + 自动重新锁定"，
          // 不再直接退任务（用户反馈的"拖动程序就退任务"）。
          if (context.windowLease) {
            void deps.refreshComputerWindowLease(context);
            return { ok: false, status: 'paused', stepConsumed: false,
              error: '目标窗口被移动或被切到后台；已冻结这一步，正在自动重新锁定并等待切回。' };
          }
          deps.stopComputerSessionForSafety(context, hit.status, hit.error);
        }
        return { ok: false, status: hit.status || 'target_changed', error: hit.error || '目标点无法安全核验。' };
      }
      // The helper re-measured the ref's control by identity: this is where the point the snapshot
      // rectangle produced is replaced by the rectangle the control holds now, so the native
      // execute aims at the control instead of at whatever moved into the old rectangle.
      if (refAimed && hit.refAnchored) {
        const anchored = hit.refAnchored;
        if (!Number.isInteger(anchored?.x) || !Number.isInteger(anchored?.y)) {
          return { ok: false, status: 'denied', stepConsumed: false,
            error: '主机按控件身份重新量到的坐标没有回传；这一步没有执行，也不会退回点击原坐标。' };
        }
        point.screenX = anchored.x;
        point.screenY = anchored.y;
        deps.log('Computer ref anchored by identity', 'tool=' + request.toolName + '; ref=' + refAimed.ref
          + '; x=' + point.screenX + '; y=' + point.screenY);
      }
      // A ref names a control the host measured in the last snapshot. If that control moved or
      // was rebuilt, the point now belongs to something else (a list row, a button), and typing
      // there is the real-machine failure of run 377589a5c1d8. Nothing is typed here.
      if (refAimed) {
        const staleRef = deps.staleRefIdentity(refAimed.metadata?.runtimeId, refAimed.metadata?.processId, hit,
          refAimed.metadata?.controlType);
        if (staleRef) {
          const staleMessage = deps.staleRefMessage(refAimed.ref, refAimed.metadata?.controlType, hit);
          deps.log('Computer control ref stale', 'tool=' + request.toolName + '; ref=' + refAimed.ref
            + '; kind=' + (staleRef.kindMismatch === true ? 'mismatch' : 'runtime_id')
            + '; hit=' + JSON.stringify(staleRef.actualRuntimeId)
            + '; expected=' + JSON.stringify(staleRef.expectedRuntimeId)
            + '; hitProcess=' + staleRef.actualProcessId + '; expectedProcess=' + staleRef.expectedProcessId);
          deps.logComputerDiagnostic(context, 'target_policy', { tool: request.toolName, requestId: request.requestId,
            status: 'denied', reason: 'element_ref_stale' });
          const staleRollback = deps.rollbackComputerStep(context, 'element_ref_stale', staleMessage);
          // Same hand-back as the other zero-input refusals (the receipt keeps its error text);
          // only the status names the cause, so the model and the step refund agree on it.
          if (staleRollback) return { ...staleRollback, status: 'element_ref_stale' };
          deps.stopComputerSessionForSafety(context, 'element_ref_stale', staleMessage);
          return { ok: false, status: 'blocked', stepConsumed: false, error: staleMessage };
        }
        // The same kind of control under a new runtime id is a rebuild, not another control.
        // The field proofs below decide, so the drift is logged and the step continues.
        const refDrift = deps.refIdentityDrift(refAimed.metadata?.runtimeId, refAimed.metadata?.processId, hit);
        if (refDrift) {
          deps.log('Computer control ref identity drifted', 'ref=' + refAimed.ref
            + '; type=' + deps.readComputerHitMetadata(hit).controlType
            + '; hit=' + JSON.stringify(refDrift.actualRuntimeId)
            + '; expected=' + JSON.stringify(refDrift.expectedRuntimeId) + '; action=continue');
        }
      }
      if (namedProbeAimed) {
        const namedPoint = hit.namedPoint;
        if (!namedPoint || !Number.isInteger(namedPoint.x) || !Number.isInteger(namedPoint.y)) {
          // The point in hand is the probe, not a measurement of the named control. Refuse the
          // step rather than clicking wherever the client centre happened to be.
          return { ok: false, status: 'denied', stepConsumed: false,
            error: '按名字命中的控件没有回传坐标；这一步没有执行，也不会退回点击探针位置。' };
        }
        // 2026-10-22 run 1659829abe3e: the hit test above runs at the probe point, so its verdict
        // (covered? inside the application's own popup?) describes the probe, never the row the
        // helper measured. That row sat inside WeChat's own search panel; execute then refused the
        // measured pixel as obscured - three times, at the very same coordinates - while the probe
        // point itself had reported nothing wrong. Re-prove the measured point here, and when
        // several rows carry the very same name take the first one that is really clickable.
        const aimCandidates = hit.namedSource === 'narrowed' && Array.isArray(hit.namedCandidates)
          ? hit.namedCandidates
            .filter(candidate => Number.isInteger(candidate?.x) && Number.isInteger(candidate?.y))
            .sort((a, b) => (a.y - b.y) || (a.x - b.x))
            .slice(0, deps.NAMED_REPROVE_LIMIT)
          : [{ x: namedPoint.x, y: namedPoint.y }];
        let aimedHit = null;
        let aimedPoint = null;
        let aimRefusal = null;
        for (const candidate of aimCandidates) {
          const reproofFailure = {};
          const reproof = await wait(() => deps.recoverNativeProbe(reproofFailure,
            () => deps.runWindowsInputScript('hitTest', deps.computerNativeTarget(context.binding), {
              x: candidate.x,
              y: candidate.y,
              action: {
                expectedWindowRect: context.binding.windowRect,
                expectedClientRect: context.binding.clientRect,
                expectedDpi: context.binding.dpi,
              },
            })));
          if (reproofFailure.error) return deps.computerNativeThrowReceipt(context, 'hit_test', reproofFailure.error);
          if (reproof && reproof.ok === true) {
            aimedHit = { ...reproof, namedPoint: { x: candidate.x, y: candidate.y } };
            if (hit.namedSource) aimedHit.namedSource = hit.namedSource;
            aimedPoint = candidate;
            break;
          }
          if (!aimRefusal) aimRefusal = reproof || {};
        }
        if (!aimedHit || !aimedPoint) {
          const refusal = aimRefusal || {};
          // The outer helper catch reports a generic 'rejected' and keeps the code in error; the
          // obstruction branch carries the same code twice. Keep only a code the engine refunds.
          const aimStatus = [refusal.error, refusal.status]
            .find(code => typeof code === 'string' && deps.ZERO_INPUT_REFUSALS[code]) || 'point_obscured';
          const covering = typeof refusal.obscuredBy === 'string' ? refusal.obscuredBy.replace(/[^\w.-]/g, '').slice(0, 40) : '';
          const popupReason = typeof refusal.popupReason === 'string' ? refusal.popupReason.replace(/[^\w]/g, '').slice(0, 40) : '';
          deps.log('Computer named point refused before input',
            'status=' + aimStatus + '; covering=' + (covering || 'unknown') + '; ownPopup=' + (refusal.ownPopup === true)
            + '; popupReason=' + (popupReason || 'none')
            + '; candidates=' + aimCandidates.length);
          return { ok: false, status: aimStatus, stepConsumed: false,
            error: aimStatus === 'point_obscured'
              ? refusal.ownPopup === true
                ? '按名字找到了「' + namedText.slice(0, 40) + '」，但那一行在目标应用自己的弹层里、而且不是能点的普通列表项（例如「搜一搜」这类导航行）；没有输入。请先按 ESC 关掉浮层，或换个名字。'
                : '按名字找到了「' + namedText.slice(0, 40) + '」，但它所在的那个位置被别的窗口盖住了，这一次一个像素都没点。请把挡住的窗口移开或最小化，再看一眼画面重新选点。'
              : '按名字找到了「' + namedText.slice(0, 40) + '」，但那个位置现在点不了；没有输入，请重新看一眼画面再试。' };
        }
        hit = aimedHit;
        point.screenX = aimedPoint.x;
        point.screenY = aimedPoint.y;
        deps.log('Computer named click aimed by name',
          'targetChars=' + namedText.length + '; x=' + point.screenX + '; y=' + point.screenY
          + '; ownPopup=' + (hit.ownPopupClick === true ? 1 : 0) + '; candidates=' + aimCandidates.length);
      }
      // A ref-aimed point is the host's own measurement and a named one is the helper's own, not
      // an eyeballed guess near a field, so snapping either to a nearby editable control would
      // silently move it off the control this step was proved against.
      if (points.length === 1 && !refAimed && !namedProbeAimed
          && ['computer_click', 'computer_type_text'].includes(request.toolName)) {
        const snapped = await deps.snapComputerPoint(wait, context, hit, point, request.toolName);
        if (snapped) hit = snapped;
      }
      // A single scroll is the one input that changes nothing: the wheel moves the application
      // that owns the popup (the helper only ever admits a popup pixel owned by the bound
      // process) and it re-proves the foreground window and the client rectangle before sending.
      const ownPopupScroll = request.toolName === 'computer_scroll' && points.length === 1;
      if (hit.ownPopupClick === true) {
        // The point sits in the application's own popup (WeChat's search dropdown). Only a
        // single left click or a single scroll may be aimed there; the native helper re-proves
        // it at execution, and the two proofs travel as separate action fields.
        if (request.toolName !== 'computer_click' && !ownPopupScroll) {
          return { ok: false, status: 'point_obscured', stepConsumed: false,
            error: '这个位置在目标应用自己的弹层里；只有单次左键和滚动允许在弹层内执行，这一步没有输入。' };
        }
        if (ownPopupScroll) {
          deps.log('Computer scroll allowed over own popup');
        } else if (points.length !== 1) {
          return { ok: false, status: 'point_obscured', stepConsumed: false,
            error: '这个位置在目标应用自己的弹层里；只有单次左键允许在弹层内执行，这一步没有输入。' };
        } else {
          deps.log('Computer own popup click',
            `control=${String(deps.readComputerHitMetadata(hit).controlType || '').replace(/^ControlType\./, '')}`);
        }
      }
      if (hit.obscuredByOwnPopup && !['computer_click', 'computer_type_text'].includes(request.toolName)) {
        // Only point-aimed tools may be re-aimed; anything else on a covered point sends
        // nothing, so refund the step instead of ending the task.
        deps.log('Computer point refused before input', `status=own_popup tool=${request.toolName}`);
        return { ok: false, status: 'point_obscured', stepConsumed: false,
          error: '这个位置被应用自己的窗口盖住了，没有操作。可以先关掉那个窗口（例如按 ESC）再重试。' };
      }
      if (request.toolName === 'computer_drag') {
        const unsafeControl = deps.computerDragUnsafeControl(hit);
        if (unsafeControl) {
          deps.log('Computer drag refused before input', `control=${unsafeControl.replace(/^ControlType\./, '')}`);
          return { ok: false, status: 'drag_target_unsafe', stepConsumed: false,
            error: '这个位置是内容区（文字、列表或输入框），在里面拖动会选中文字或拖走内容，没有执行。请改用 computer_scroll 滚动，或直接点要点的那一条。' };
        }
      }
      metadataList.push(deps.readComputerHitMetadata(hit));
      targetProofs.push(hit);
    }
    // Split the policy verdict. "irreversible" stays a hard stop with no override.
    // A "sensitive" target already classifies as 'confirm' in the policy layer, so it
    // flows through the ordinary confirmation gate below - an ordinary title or settings
    // tab no longer throws the whole task away.
    const blockedRow = metadataList.find((metadata) => deps.computerApplicationTargetRisk(context, metadata) === 'blocked');
    if (blockedRow) {
      const blockedReason = deps.computerApplicationTargetRiskReason(context, blockedRow);
      // 诊断（只写本地日志，不给模型也不回报文）：命中"密码/账号"这类标签时，标签本身可能含
      // 敏感内容，所以只记哈希/长度/是否密码框——用于关联复现，不做内容留存。
      const blockedLabel = typeof blockedRow.label === 'string' ? blockedRow.label.trim() : '';
      deps.log('Computer pixel target blocked by policy',
        `tier=${blockedReason}; labelHash=${blockedLabel ? deps.crypto.createHash('sha256').update(blockedLabel).digest('hex').slice(0, 12) : 'none'}`
        + `; labelLen=${blockedLabel.length}; isPassword=${blockedRow.isPassword === true}`
        + `; controlType=${String(blockedRow.controlType || '').replace(/^ControlType\./, '')}`);
      deps.stopComputerSessionForSafety(context, blockedReason === 'clipboard' ? 'pixel_target_clipboard' : 'pixel_target_irreversible',
        `${deps.computerTargetStopMessage(blockedReason, '像素路径')}命中的是${deps.computerTargetRiskPhrase(blockedReason)}。`);
      return { ok: false, status: 'blocked', error: `${deps.computerTargetStopMessage(blockedReason, '像素路径')}不会尝试其他坐标。` };
    }
    targetMetadata = metadataList.find((metadata) => deps.computerApplicationTargetRisk(context, metadata) === 'confirm') || metadataList[0];
    // Resolve the verified field first: the native value backend and the consent that may
    // already cover it are both keyed on the field the host inspected, not on the model's point.
    let field = points.length === 1 ? deps.inspectComputerOrdinaryField(context, targetProofs[0]) : null;
    const nativeValueWrite = targetMetadata.controlType === 'ControlType.Edit' && points.length === 1
      && deps.computerNativeValueWrite(context, request.toolName, targetProofs[0]);
    const valueWriteConsent = nativeValueWrite ? deps.reuseValueWriteConsent(context, field) : null;
    // Name the tier that triggered the confirmation, so the dialog explains itself.
    const captionPoint = points.some(point => deps.isWindowControlPoint(request.toolName, point, context.binding));
    // Snapping may legally find a *different* editable field near the point (WeChat keeps
    // its search box and the chat draft a few pixels apart), so the purpose the model
    // declared must match the field the host actually resolved. Without this the text
    // lands in the wrong box - and a chat draft can send it.
    const declaredRole = request.toolName === 'computer_type_text' ? (args?.target_role ?? 'any') : 'any';
    if (!['any', 'search', 'draft'].includes(declaredRole)) {
      return { ok: false, status: 'target_role_invalid', stepConsumed: false, error: '目标用途参数无效；没有输入。' };
    }
    if (declaredRole !== 'any') {
      const wantedRole = declaredRole === 'search' ? 'search_query' : 'message_draft';
      if (!field || field.role !== wantedRole) {
        deps.logComputerDiagnostic(context, 'field_policy', { tool: request.toolName, status: 'blocked',
          hasFieldContext: Boolean(targetProofs[0]?.fieldContext), uniqueEdit: field?.context.uniqueEdit, reason: 'target_role_mismatch' });
        deps.log('Computer input refused by declared purpose',
          `declared=${declaredRole}; actual=${field ? field.role : 'unknown'}`);
        return { ok: false, status: 'target_role_mismatch', stepConsumed: false,
          error: declaredRole === 'search'
            ? '这一步声明要输入到搜索框，但核验到的输入框不是搜索框；没有输入。请先点中搜索框再输入。'
            : '这一步声明要输入到聊天输入框，但核验到的不是聊天输入框；没有输入。' };
      }
    }
    const ordinary = field && deps.ordinaryFieldAction(field, request.toolName)
      && (!deps.computerTargetRiskReason(targetMetadata) || deps.isUnlabelledEditTarget(targetMetadata)) && !captionPoint;
    const sensitiveReason = ordinary ? '' : deps.computerTargetRiskReason(targetMetadata) || (captionPoint ? 'window_corner' : '');
    if (context.task && targetMetadata.controlType === 'ControlType.Edit') deps.logComputerDiagnostic(context, 'field_policy', {
      tool: request.toolName, status: ordinary ? 'allow' : 'confirm', hasFieldContext: Boolean(targetProofs[0]?.fieldContext), uniqueEdit: field?.context.uniqueEdit,
      reason: !field ? 'field_unverified' : field.role === 'search_query' ? 'field_search' : field.role === 'message_draft' ? 'field_draft' : field.ordinary ? 'field_user_approved' : 'field_unknown' });
    deps.logComputerDiagnostic(context, 'target_policy', { tool: request.toolName, requestId: request.requestId,
      status: sensitiveReason ? 'confirm' : 'allow', reason: sensitiveReason });
    // The run approval answers one tier only: a plain writable field the host classified as
    // ordinary this step. Unlabelled purpose grants, sensitive targets, window-corner points,
    // two-app text and hotkeys never read it, and every step still re-proves its own field.
    const runConsent = nativeValueWrite && !valueWriteConsent && ordinary
      ? deps.runValueWriteConsentFor(context, targetProofs[0]?.processId) : null;
    const runConsentTarget = runConsent ? deps.computerFocusRestoreTarget(targetProofs[0]) : null;
    const runConsentActive = Boolean(runConsentTarget);
    const actionNeedsConfirmation = request.toolName === 'computer_hotkey'
      ? deps.requiresComputerActionConfirmation('hotkey', { combo: mapped.combo })
      : (nativeValueWrite && !valueWriteConsent && !runConsentActive) || captionPoint
        || (!ordinary && metadataList.some((metadata) => deps.requiresComputerActionConfirmation('pixel', metadata)));
    // Two-app text entry always re-confirms, independently of the label tier.
    const transferNeedsConfirmation = Boolean(context.applicationScopes && request.toolName === 'computer_type_text');
    if (actionNeedsConfirmation || transferNeedsConfirmation || ordinary) {
      // `[].every()` is vacuously true, so an empty proofs array used to slip through
      // and publish `expectedTargets: []`, which the native helper rejects as
      // confirmation_target_invalid before any input. Require a one-to-one match with
      // the points and fail closed with the precise cause instead (2026-10-12 real run).
      if (!targetProofs.length || targetProofs.length !== points.length) {
        deps.log('Computer confirmation target mismatch', `proofs=${targetProofs.length}; points=${points.length}`);
        deps.stopComputerSessionForSafety(context, 'confirmation_target_unknown', '待确认控件身份数量与坐标点数不一致。');
        return { ok: false, status: 'blocked', error: '无法精确核对这一步的控件身份，没有输入。' };
      }
      if (!targetProofs.every(hit => Array.isArray(hit.runtimeId) && hit.runtimeId.length > 0
          && hit.runtimeId.length <= 64 && hit.runtimeId.every(Number.isInteger))) {
        deps.stopComputerSessionForSafety(context, 'confirmation_target_unknown', '无法绑定待确认控件的原生身份。');
        return { ok: false, status: 'blocked', error: '无法精确核对这一步的控件身份，没有输入。' };
      }
      mapped.expectedTargets = targetProofs.map(hit => ({ runtimeId: hit.runtimeId, processId: hit.processId,
        controlTypeBase64: hit.controlTypeBase64, labelBase64: hit.labelBase64, isPassword: hit.isPassword === true }));
    }
    if (targetProofs[0]?.ownPopupClick === true) {
      // The two allowances stay separate action fields so the native helper widens only the
      // gesture the host proved: a scroll carries ownPopupScroll, a click carries ownPopupClick
      // (desktop/windows-input.ps1:1620 pre-check, :1645 scroll branch).
      if (request.toolName === 'computer_scroll') mapped.ownPopupScroll = true;
      else mapped.ownPopupClick = true;
    }
    if (ordinary) mapped.ordinaryFieldScope = deps.nativeFieldScope(field);
    const purposeScope = request.toolName === 'computer_type_text' && !ordinary && field && field.role === 'unknown'
      && deps.isUnlabelledEditTarget(targetMetadata) && !transferNeedsConfirmation && !captionPoint;
    const textFocusProof = request.toolName === 'computer_type_text'
      && (actionNeedsConfirmation || transferNeedsConfirmation) && targetProofs.length === 1
      ? deps.computerFocusRestoreTarget(targetProofs[0]) : null;
    if (request.toolName === 'computer_type_text' && (actionNeedsConfirmation || transferNeedsConfirmation) && !textFocusProof) {
      // 2026-10-21 真机 run a7ab335c64fd：这条路径零输入、确认框都还没弹，却把整轮判死。
      // 一次输入都没发出去就该退回重来（形状与同文件另一处 focus_restore_failed 退回一致），
      // 只有已发过输入或超出退回上限时才停。
      const rolledBackProof = deps.rollbackComputerStep(context, 'focus_restore_failed', '无法绑定确认后待恢复的原输入框；没有输入。');
      if (rolledBackProof) return rolledBackProof;
      deps.stopComputerSessionForSafety(context, 'focus_restore_failed', '无法绑定确认后待恢复的原输入框；没有输入。');
      return { ok: false, status: 'blocked', error: '原字段无法安全恢复；没有输入。' };
    }
    if ((actionNeedsConfirmation || transferNeedsConfirmation) && !(await deps.confirmComputerAction(
      context,
      request.toolName === 'computer_type_text' ? `输入文本：${mapped.text}` : request.toolName,
      { ...targetMetadata, ...(purposeScope ? { fieldPurposeScope: true } : {}),
        ...(textFocusProof ? { focusRestoreProof: textFocusProof, restoreTextFocus: true } : {}),
        pointDetail: points.map(point => `(${point.screenX}, ${point.screenY})`).join(' → '),
        // Only present when a policy tier triggered the confirmation, so the review key of
        // a plain extra-confirmation step stays byte-identical to before.
        ...(sensitiveReason ? { riskPhrase: deps.computerTargetConfirmationPhrase(targetMetadata, sensitiveReason) } : {}),
        actionDetail: nativeValueWrite
          ? '本次使用控件原生写入，绕过已出现缺字的逐键输入。确认后会把当前输入框内容替换为上面的完整文字；请先核对没有需要保留的草稿。不读取原内容，不使用剪贴板，不发送。写入失败或结果不确定时停止，不切换方式重试。同一输入框、同一对话对象在 30 分钟内不再重复询问，但每一步仍重新核对控件身份、可写性与焦点。'
          : purposeScope
          ? '请核对本次文字及字段用途。确认后本任务内所有普通输入框都不再逐个询问；每个输入框仍会重新核验身份、可写性与焦点。发送、保存和提交仍要确认，不用于密码或验证码；应用切换后重新询问。'
          : request.toolName === 'computer_type_text' && deps.isUnlabelledEditTarget(targetMetadata)
          ? '这是无用途标签的输入框，请确认它用于普通文字，不要用于密码、验证码或其他敏感信息。控件必须明确可写且非密码，点击后的焦点必须仍为同一控件。仅授权本次文字输入，不自动发送。'
          : request.toolName === 'computer_scroll' ? `${mapped.direction} / ${mapped.notches} 格`
          : request.toolName === 'computer_drag' ? `${mapped.durationMs} ms`             : '' },
    ))) {
      if (!stillCurrent()) return deps.confirmationInterruptedReceipt(context, request.toolName);
      if (context.confirmationFailureReason === 'focus_restore_failed') {
        deps.stopComputerSessionForSafety(context, 'focus_restore_failed', '你已确认，但原输入框恢复核验失败；没有输入。');
        return { ok: false, status: 'blocked', error: '原输入框恢复失败；没有输入，不自动重试。' };
      }
      if (context.confirmationFailureReason === 'review_expired') {
        deps.stopComputerSessionForSafety(context, 'confirmation_expired',
          '确认超时：核对弹窗一直没人点，这一步没有发出任何输入；任务已停止，重新发起即可。');
        return { ok: false, status: 'confirmation_expired', error: '确认超时，没有发出输入；不自动重试。' };
      }
      // A refused policy target is a policy refusal, not a plain extra-confirmation
      // decline; carry the tier into the message so the final status is actionable.
      deps.stopComputerSessionForSafety(context, sensitiveReason === 'sensitive' ? 'sensitive_target_declined' : 'extra_confirmation_declined',
        sensitiveReason ? `你拒绝了这一步：目标是${deps.computerTargetConfirmationPhrase(targetMetadata, sensitiveReason)}；任务已停止。`
          : '用户拒绝了额外确认；任务已停止。');
      return { ok: false, status: 'cancelled', error: '已拒绝这一步；本次电脑协助已停止。' };
    }
    if (purposeScope && stillCurrent() && context.fieldScopes.approvePurpose(context.binding, targetProofs[0], context.activeGeneration)) {
      field = deps.inspectComputerOrdinaryField(context, targetProofs[0]);
      mapped.ordinaryFieldScope = deps.nativeFieldScope(field);
    }
    // The operator approved replacing this exact field's content once; the same run may
    // reuse that approval while the field identity holds. Re-proving it stays the native
    // helper's job on every step, so this records consent, not permission to skip checks.
    // Recorded after the purpose grant, so the key names the role the next step will see.
    // textFocusProof is required: a dialog that did not run must never mint a key from an
    // earlier field's proof, or the per-field map would name a field nobody approved.
    if (nativeValueWrite && textFocusProof && stillCurrent() && context.confirmedTextFocus && context.approvedFocusProof) {
      const consentKey = deps.computerValueWriteKey(field);
      const consentExpiresAtMs = Math.min(context.session.get().expiresAtMs, Date.now() + deps.VALUE_WRITE_CONSENT_MS);
      context.valueWriteConsent = Object.freeze({ key: consentKey, target: context.approvedFocusProof,
        expiresAtMs: consentExpiresAtMs });
      // The same answer now covers this run's other plain fields of this process.
      context.runValueWriteConsent = Object.freeze({ processId: context.approvedFocusProof.processId,
        expiresAtMs: consentExpiresAtMs });
      deps.rememberValueWriteConsent(consentKey, context.approvedFocusProof);
    }
    // The value pattern can only write into the control that already holds keyboard focus,
    // and the native helper re-proves that focus against the exact target. Reused consent
    // therefore restores it here - the same proof the dialog path gets, minus the dialog.
    // A run approval skips the question, never the proof: it hands this step the same
    // restore-then-re-prove path, aimed at the field this step actually observed.
    const fieldConsent = valueWriteConsent || (runConsentActive
      ? Object.freeze({ target: runConsentTarget, expiresAtMs: runConsent.expiresAtMs, scope: 'run' }) : null);
    let reuseTarget = fieldConsent?.target || null;
    if (fieldConsent && stillCurrent()) {
      const started = Date.now();
      // Re-proving the field before a write is still only a probe: a throw must not turn a zero-input
      // step into a dead run. As above, only the probe's own rejection is recovered.
      const restoredFailure = {};
      const restored = await wait(() => deps.recoverNativeProbe(restoredFailure,
        () => deps.runWindowsInputScript('focus', deps.computerNativeTarget(context.binding), {
          action: { expectedWindowRect: context.binding.windowRect, expectedClientRect: context.binding.clientRect,
            expectedDpi: context.binding.dpi, expectedFocusTarget: fieldConsent.target, ...deps.nativeFieldContextRequired(fieldConsent.target),
            expiresAtMs: fieldConsent.expiresAtMs,
            ...(context.windowLease ? { lease: context.windowLease.inputProof() } : {}) },
          timeoutMs: Math.max(1, Math.min(5000, fieldConsent.expiresAtMs - Date.now())),
        })));
      if (restoredFailure.error) return deps.computerNativeThrowReceipt(context, 'value_write_focus', restoredFailure.error);
      const focused = restored.ok === true && restored.focusRestored === true;
      deps.logComputerDiagnostic(context, 'focus_restore', { ok: focused,
        reason: focused ? 'focus_restored' : restored.error || restored.status, durationMs: Date.now() - started });
      if (!stillCurrent()) return deps.confirmationInterruptedReceipt(context, request.toolName);
      const proof = focused ? deps.restoredTextFocusProof(fieldConsent.target, restored.restoredFocusTarget) : null;
      if (!proof) {
        context.valueWriteConsent = null;
        if (runConsentActive) context.runValueWriteConsent = null;
        deps.forgetValueWriteConsent(deps.computerValueWriteKey(field));
        deps.log('Computer value write consent dropped', `role=${field?.role}; reason=focus_not_restored`);
        return { ok: false, status: 'focus_restore_failed', stepConsumed: false,
          error: '输入框焦点无法恢复；这次没有输入，请先点一下输入框再输入。' };
      }
      reuseTarget = proof;
    }
    if (textFocusProof && (!context.confirmedTextFocus || !context.approvedFocusProof)) {
      const rolledBackProof = deps.rollbackComputerStep(context, 'focus_restore_failed', '确认后的输入框缺少有效焦点回执。');
      if (rolledBackProof) return rolledBackProof;
      deps.stopComputerSessionForSafety(context, 'focus_restore_failed', '确认后的输入框缺少有效焦点回执；没有输入。');
      return { ok: false, status: 'blocked', error: '没有有效的输入框恢复回执，不复用旧坐标。' };
    }
    if (textFocusProof && context.confirmedTextFocus && context.approvedFocusProof) {
      mapped.expectedTargets = [context.approvedFocusProof];
      mapped.useConfirmedFocus = true;
      mapped.confirmedFocusExpiresAtMs = context.confirmedFocusExpiresAtMs;
      if (nativeValueWrite) mapped.useValuePattern = true;
    } else if (fieldConsent) {
      // Verified field, same run, consent still in date, and no dialog stole focus.
      mapped.expectedTargets = [reuseTarget];
      mapped.useConfirmedFocus = true;
      mapped.useValuePattern = true;
      mapped.confirmedFocusExpiresAtMs = fieldConsent.expiresAtMs;
      deps.log('Computer value write consent reused',
        `role=${field.role}; scope=${fieldConsent.scope}; expiresInMs=${fieldConsent.expiresAtMs - Date.now()}`);
    }
    // Mint only after this text action's native consent, never from model fields
    // or an earlier click. The helper rechecks this exact proof before and after
    // the click and requires explicitly writable, non-password Edit controls.
    if (request.toolName === 'computer_type_text' && (actionNeedsConfirmation || field?.ordinary)
        && deps.isUnlabelledEditTarget(targetMetadata) && mapped.expectedTargets?.length === 1) {
      mapped.allowUnlabelledText = true;
    }
    // Notepad, Word and every other body-text editor expose their document area as
    // ControlType.Document / ControlType.RichEdit, which isUnlabelledEditTarget can never cover, so
    // the native helper refused every keystroke (real run f7471f9ebdd8: input_sent=0). This channel
    // stays narrower than a general widening: one text action, an any/draft purpose, one point, a
    // body-text control, no search field, and only where this request's policy tier allowed the
    // input instead of demanding confirmation. The native helper re-proves writability,
    // non-password and focus on that exact control before it accepts a Document/RichEdit target.
    if (request.toolName === 'computer_type_text' && (declaredRole === 'any' || declaredRole === 'draft')
        && (targetMetadata.controlType === 'ControlType.Document' || targetMetadata.controlType === 'ControlType.RichEdit')
        && targetMetadata.isPassword !== true && field?.role !== 'search_query'
        && points.length === 1 && !sensitiveReason && !transferNeedsConfirmation) {
      mapped.allowDocumentText = true;
      deps.log('Computer body-text control accepted for text entry',
        `control=${String(targetMetadata.controlType).replace(/^ControlType\./, '')}; role=${declaredRole}`);
    }
  } else {
    // Same rule for the focus probe in front of a hotkey: a throw is a zero-input refusal that the
    // rollback channel can absorb, not a tool_failed stop.
    const focusFailure = {};
    const focus = await wait(() => deps.recoverNativeProbe(focusFailure,
      () => deps.runWindowsInputScript('focusTest', deps.computerNativeTarget(context.binding))));
    if (focusFailure.error) return deps.computerNativeThrowReceipt(context, 'focus_test', focusFailure.error);
    if (!focus.ok) {
      const rolledBackFocus = deps.rollbackComputerStep(context, focus.status || 'focus_unknown', focus.error);
      if (rolledBackFocus) return rolledBackFocus;
      deps.stopComputerSessionForSafety(context, focus.status || 'focus_unknown', focus.error);
      return { ok: false, status: 'blocked', error: '无法安全判断当前焦点控件；快捷键已拒绝。' };
    }
    targetMetadata = deps.readComputerHitMetadata(focus);
    const focusRisk = deps.computerApplicationTargetRisk(context, targetMetadata);
    // Any 'blocked' verdict is terminal here too, clipboard guard included.
    if (focusRisk === 'blocked') {
      const blockedReason = deps.computerApplicationTargetRiskReason(context, targetMetadata);
      deps.stopComputerSessionForSafety(context, blockedReason === 'clipboard' ? 'focused_target_clipboard' : 'focused_target_irreversible',
        deps.computerTargetStopMessage(blockedReason, '快捷键焦点'));
      return { ok: false, status: 'blocked', error: `${deps.computerTargetStopMessage(blockedReason, '快捷键焦点')}快捷键已拒绝。` };
    }
    const focusReason = focusRisk === 'confirm' ? deps.computerTargetRiskReason(targetMetadata) : '';
    const focusSensitive = focusReason === 'sensitive';
    const field = deps.inspectComputerOrdinaryField(context, focus);
    // Run 5751e1442199: two search Enters, two native dialogs (11.5s, 20.2s), and no window rebound
    // or pause anywhere in the run - the Enter itself is what takes the target away. Refuse before
    // any dialog, without stopping the session and without native input, and hand the step back.
    const enterRefusal = deps.searchFieldEnterRefusal(field, request.toolName, mapped.combo);
    if (enterRefusal) {
      deps.logComputerDiagnostic(context, 'field_policy', { tool: request.toolName, status: 'blocked', reason: 'field_search_enter',
        hasFieldContext: Boolean(focus.fieldContext), uniqueEdit: field?.context?.uniqueEdit });
      return { ok: false, status: 'search_enter_refused', stepConsumed: false,
        error: '搜索框里的回车一律拒绝：微信的搜索回车不会选中结果，只会打开独立的搜索窗口并可能抢走前台。要选中结果请用 computer_click 点那一行（可以给 target_text）。这次没有发出任何输入。' };
    }
    const ordinary = field && deps.ordinaryFieldAction(field, request.toolName, mapped.combo)
      && (!deps.computerTargetRiskReason(targetMetadata) || deps.isUnlabelledEditTarget(targetMetadata));
    const needsConfirmation = !ordinary && (focusRisk === 'confirm' || focusSensitive || deps.requiresComputerActionConfirmation('hotkey', { combo: mapped.combo }));
    if (context.task && targetMetadata.controlType === 'ControlType.Edit') deps.logComputerDiagnostic(context, 'field_policy', {
      tool: request.toolName, status: ordinary ? 'allow' : 'confirm', hasFieldContext: Boolean(focus.fieldContext), uniqueEdit: field?.context.uniqueEdit,
      reason: !field ? 'field_unverified' : ordinary && mapped.combo === 'ENTER' ? 'search_navigation' : field.role === 'message_draft' ? 'field_draft' : field.ordinary ? 'field_user_approved' : 'field_unknown' });
    if (needsConfirmation || ordinary) {
      if (!Array.isArray(focus.runtimeId) || !focus.runtimeId.length || focus.runtimeId.length > 64
          || !focus.runtimeId.every(Number.isInteger)) {
        const rolledBackTarget = deps.rollbackComputerStep(context, 'confirmation_target_unknown', '无法绑定待确认焦点的原生身份。');
        if (rolledBackTarget) return rolledBackTarget;
        deps.stopComputerSessionForSafety(context, 'confirmation_target_unknown', '无法绑定待确认焦点的原生身份。');
        return { ok: false, status: 'blocked', error: '无法精确核对焦点控件，没有发送快捷键。' };
      }
      mapped.expectedTargets = [{ runtimeId: focus.runtimeId, processId: focus.processId,
        controlTypeBase64: focus.controlTypeBase64, labelBase64: focus.labelBase64, isPassword: focus.isPassword === true }];
    }
    if (field && (ordinary || field.ordinary) && mapped.expectedTargets?.length === 1) mapped.ordinaryFieldScope = deps.nativeFieldScope(field);
    const focusRestoreProof = deps.computerFocusRestoreTarget(focus);
    if (needsConfirmation
        && !(await deps.confirmComputerAction(context, `快捷键 ${mapped.combo}`,
          { ...targetMetadata, ...(focusReason ? { riskPhrase: deps.computerTargetConfirmationPhrase(targetMetadata, focusReason) } : {}),
            ...(focusRestoreProof ? { focusRestoreProof } : {}) }))) {
      if (!stillCurrent()) return deps.confirmationInterruptedReceipt(context, request.toolName);
      if (context.confirmationFailureReason === 'focus_restore_failed') {
        const rolledBackRestore = deps.rollbackComputerStep(context, 'focus_restore_failed', '你已确认，但原输入框或恢复后的画面未通过核验。');
        if (rolledBackRestore) return rolledBackRestore;
        deps.stopComputerSessionForSafety(context, 'focus_restore_failed', '你已确认，但原输入框或恢复后的画面未通过核验；没有发送快捷键。');
        return { ok: false, status: 'blocked', error: '原输入框恢复失败；没有发送快捷键，不自动重试。' };
      }
      if (context.confirmationFailureReason === 'review_expired') {
        deps.stopComputerSessionForSafety(context, 'confirmation_expired',
          '确认超时：核对弹窗一直没人点，这一步没有发送快捷键；任务已停止，重新发起即可。');
        return { ok: false, status: 'confirmation_expired', error: '确认超时，没有发送快捷键；不自动重试。' };
      }
      deps.stopComputerSessionForSafety(context, focusSensitive ? 'sensitive_target_declined' : 'extra_confirmation_declined',
        focusSensitive ? `你拒绝了这一步：目标是${deps.computerTargetConfirmationPhrase(targetMetadata, 'sensitive')}；任务已停止。` : '用户拒绝了额外确认；任务已停止。');
      return { ok: false, status: 'cancelled', error: '已拒绝这一步；本次电脑协助已停止。' };
    }
    if (needsConfirmation && context.approvedFocusProof) mapped.expectedTargets = [context.approvedFocusProof];
    if (needsConfirmation && mapped.combo === 'ENTER' && mapped.ordinaryFieldScope
        && field?.role === 'search_query' && field.context.role === 'unknown') {
      // This ambiguous Enter was just explicitly confirmed, not automatically
      // authorized as search navigation. Keep the exact field/context/deadline;
      // do not promote the cached role or grant subsequent Enter calls.
      mapped.ordinaryFieldScope = { ...mapped.ordinaryFieldScope, role: 'ordinary_text' };
    }
  }

  return deps.performComputerNativeInput({ args, request, context, mapped, targetMetadata, refAimed, stillCurrent, wait });
}

  return {
    executeComputerToolRequest,
  };
}

module.exports = { createComputerToolRequest };
