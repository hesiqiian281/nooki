'use strict';

// 电脑协助的「目标绑定族」整段从 main.js 原样搬出（批次 4 第九刀）：读窗口租约、两条重锚日志、
// inspectComputerTargetBinding（保活核验的总判据）、rebindComputerApplicationWindow（窗口消失后的改绑），
// 五个函数一字未动，只有自由标识符改成注入的 deps。依赖全部惰性注入 —— 工厂创建时一个都不取值，
// 否则会把主进程状态提前读一遍。所有这些名字在函数体里只读（0 处标识符赋值、0 处成员赋值），
// 所以只需要 getter，没有 setter。
// 段内互相调用（inspectComputerTargetBinding → readComputerWindowLease / logComputerTargetReanchor /
// logComputerTargetDisplayReanchor）直接调本模块函数名，不走 deps：它们就是这里的闭包，
// 走 deps 会绕回 main.js 的同名绑定。
// 注意 deps.createComputerTargetBinding 指的是 desktop/computer-window-target.js 的绑定构造函数，
// 与本文件的工厂 createComputerTargetBinding(deps) 同名但不是一回事：main.js 里前者是既有导入，
// 所以那边的工厂导入用了别名。

function createComputerTargetBinding(deps) {
function readComputerWindowLease(contextOrBinding, { discover = false } = {}) {
  const binding = contextOrBinding.binding || contextOrBinding;
  const lease = contextOrBinding.windowLease || binding.v2Lease;
  return deps.readWindowLease(lease.root.handle, lease.identity.processId, {
    targetHandle: discover ? '' : binding.handle, signal: binding.v2Grant?.signal,
    scriptPath: deps.app.isPackaged ? deps.path.join(deps.process.resourcesPath, 'desktop', 'windows-window-lease.ps1')
      : deps.path.join(deps.__dirname, 'windows-window-lease.ps1'),
  });
}

function logComputerTargetReanchor(expected, current) {
  deps.log('Computer target reanchored', 'drift=geometry; window=' + deps.computerRectText(current.windowRect)
    + ' (was ' + deps.computerRectText(expected.windowRect) + '); client=' + deps.computerRectText(current.clientRect)
    + ' (was ' + deps.computerRectText(expected.clientRect) + ')');
}

// 跨屏拖动不是换窗：身份、标题、客户区像素尺寸都没变，只是所在显示器与 DPI 变了。
// 旧截图的坐标只对旧显示器成立，所以这条日志只出现在「马上要重抓一帧」的路径上。
function logComputerTargetDisplayReanchor(expected, current) {
  deps.log('Computer target display reanchored', 'from=' + expected.displayId + ' to=' + current.displayId
    + '; dpi=' + expected.dpi + '->' + current.dpi
    + '; width=' + current.clientRect.width + '; height=' + current.clientRect.height);
}

// 窗口身份是 handle（外加同一核验里的应用实例指纹与租约 matches），标题只是显示文本：
// 编辑器未保存会在前面加 "*"，记事本、Word 写一次字变一次。所以标题不一致只把绑定标题跟上，
// 不当作换了窗口 —— 否则每写一次字都要人工点一次继续。
function logComputerTargetTitleRefreshed(expected, source) {
  deps.log('Computer target title refreshed', 'from=' + String(expected.title || '') + '; to=' + String(source.name || '')
    + '; handle=' + deps.parseWindowSourceHandle(source.id));
}

async function inspectComputerTargetBinding(expectedBinding, { requireForeground = true, windowSources = null, allowDisplayMove = false } = {}) {
  if (deps.systemScreenLocked || deps.quitting) return { ok: false, status: 'locked', error: '屏幕已锁定或应用正在退出。' };
  if (!expectedBinding || !deps.sameDisplayFingerprint(expectedBinding.displayFingerprint, deps.getComputerDisplaySnapshot())) {
    return { ok: false, status: 'target_changed', error: '显示器拓扑、位置或缩放已变化；电脑协助已停止。' };
  }
  const epoch = deps.screenCaptureEpoch;
  const timingStarted = Date.now();
  const timing = { identity: 0, lease: 0, sources: 0, inspect: 0 };
  try {
    if (expectedBinding.v2Grant) {
      if (!(await deps.computerV2Entry.verifyGrant(expectedBinding.v2Grant))) return { ok: false, status: 'target_changed', error: '应用权限或截图接收方已变化，后续动作已停止。' };
      const identityStarted = Date.now();
      const identity = await deps.readWindowAppIdentity(expectedBinding.sourceId, {
        signal: expectedBinding.v2Grant.signal, scriptPath: deps.app.isPackaged
          ? deps.path.join(deps.process.resourcesPath, 'desktop', 'windows-app-identity.ps1')
          : deps.path.join(deps.__dirname, 'windows-app-identity.ps1') });
      timing.identity = Date.now() - identityStarted;
      if (!deps.sameAppIdentity(identity, expectedBinding.v2Identity)) return { ok: false, status: 'target_changed', error: '应用进程实例或文件指纹已变化。' };
      if (expectedBinding.v2Lease) {
        const leaseStarted = Date.now();
        const snapshot = await readComputerWindowLease(expectedBinding);
        timing.lease = Date.now() - leaseStarted;
        const leaseCheck = expectedBinding.v2Lease.evaluate(snapshot, identity);
        // Native confirmation temporarily focuses the workbench. Let the bounded
        // confirmation loop wait for the same target; never authorize background input.
        if (leaseCheck.status === 'target_not_foreground') return { ok: false, status: 'target_not_foreground', error: '请切回原目标窗口，再核验这一步。' };
        // 标题已经不进帧键（编辑器会加 "*"），所以「标题变成敏感词」这条必须在这里自己拦住：
        // reanchor 只重算几何、不重跑策略，漏掉这一条就等于把标题的敏感目标判定删掉了。
        if (leaseCheck.status === 'sensitive_popup') {
          return { ok: false, status: 'target_changed', error: '目标窗口的标题命中敏感目标规则；电脑协助已停止。' };
        }
        // 拖动只让帧键漂移；前台、可见、同一 handle、同 dpi、同客户区尺寸仍由 reanchor 自己再核一遍。
        if (!expectedBinding.v2Lease.matches(snapshot, identity)) {
          const reanchored = leaseCheck.ok === true && leaseCheck.confirmationRequired !== true
            ? expectedBinding.v2Lease.reanchor(snapshot, identity) : null;
          // 跨屏拖动后帧键里的 dpi 与显示器内矩形必然变，reanchor 把 dpi 变化当身份变化拒绝；
          // 只有调用方马上要重抓一帧（allowDisplayMove）且租约自身仍通过时，才把判定交给下面的绑定比较
          // ——尺寸、标题、handle 一个都不松，日志也由那条路径补上。
          const displayOnly = allowDisplayMove === true && leaseCheck.ok === true && leaseCheck.confirmationRequired !== true;
          if (!reanchored || reanchored.ok !== true) {
            if (!displayOnly) return { ok: false, status: 'target_changed', error: '窗口租约或当前观察帧已变化，旧提案不可执行。' };
          } else {
            deps.log('Computer lease reanchored', 'moved=' + (reanchored.moved ? 1 : 0) + '; version=' + reanchored.version);
          }
        }
      }
    }
    const sourcesStarted = Date.now();
    // The caller may hand over the very enumeration its frame came from: that list
    // is newer than anything fetched here, and re-gating it costs no round trip.
    const sources = windowSources ? deps.selectInspectableWindowSources(windowSources) : await deps.getInspectableWindowSources({ fresh: true });
    timing.sources = Date.now() - sourcesStarted;
    const source = sources.find((item) => item.id === expectedBinding.sourceId);
    if (!source || deps.parseWindowSourceHandle(source.id) !== expectedBinding.handle) {
      return { ok: false, status: 'target_changed', error: '所选窗口身份已变化；电脑协助已停止。' };
    }
    if (source.name !== expectedBinding.title) logComputerTargetTitleRefreshed(expectedBinding, source);
    const inspectStarted = Date.now();
    const inspected = await deps.runWindowsInputScript('inspect', deps.computerNativeTarget(expectedBinding));
    timing.inspect = Date.now() - inspectStarted;
    if (!inspected.ok) return inspected;
    const displayId = deps.resolveNativeDisplayId(inspected.display?.rect, deps.getComputerDisplaySnapshot(),
      (bounds) => deps.screen.dipToScreenRect(null, bounds), source.displayId);
    // 解析不出来（显示器拓扑里没有唯一匹配）永远拒绝；只有「解析成功但换了一块屏」才可能被 allowDisplayMove 放行。
    if (!displayId || (displayId !== expectedBinding.displayId && allowDisplayMove !== true)) {
      return { ok: false, status: 'target_changed', error: '无法唯一匹配原目标显示器。' };
    }
    if (deps.screenCaptureEpoch !== epoch || deps.systemScreenLocked) {
      return { ok: false, status: 'locked', error: '屏幕状态已变化；电脑协助已停止。' };
    }
    const current = deps.createComputerTargetBinding({
      source: { ...source, displayId },
      inspection: inspected,
      imageWidth: expectedBinding.imageWidth,
      imageHeight: expectedBinding.imageHeight,
      displays: deps.getComputerDisplaySnapshot(),
    });
    const drift = current && deps.describeComputerTargetDrift(expectedBinding, current, { allowDisplayMove });
    if (!drift || drift.ok !== true) {
      return { ok: false, status: 'target_changed', error: '窗口、客户区、DPI 或显示器发生变化；请重新选择并截取。' };
    }
    if (drift.drift === 'display') logComputerTargetDisplayReanchor(expectedBinding, current);
    if (drift.drift === 'geometry') logComputerTargetReanchor(expectedBinding, current);
    if (requireForeground && inspected.foreground !== true) {
      return { ok: false, status: 'target_not_foreground', error: '所选应用已不在前台；电脑协助已停止。' };
    }
    deps.log('Computer binding timing', 'identity=' + timing.identity + 'ms; lease=' + timing.lease
      + 'ms; sources=' + timing.sources + 'ms; reused=' + (windowSources ? 1 : 0)
      + '; inspect=' + timing.inspect + 'ms; total=' + (Date.now() - timingStarted) + 'ms');
    // displayChanged 交给调用方判断：只有它马上就要重抓一帧时，这次重锚才是安全的。
    return drift.drift === 'display'
      ? { ok: true, source, inspection: inspected, binding: current, displayChanged: true }
      : { ok: true, source, inspection: inspected, binding: current };
  } catch (error) {
    return { ok: false, status: 'target_changed', error: error.message || '无法重新核验目标窗口。' };
  }
}

async function rebindComputerApplicationWindow(context, cause, options = {}) {
  const before = context?.binding;
  const reject = reason => { deps.log('Computer window rebind rejected', 'reason=' + reason + '; cause=' + cause); return null; };
  if (!before?.sourceId) return reject('no_binding');
  if (deps.activeComputerAssist !== context || context.cancelled || context.terminalStatus || !context.authorization) return reject('not_active');
  if (context.authorization.documentScope) return reject('document_scope');
  if (context.applicationScopes?.size) return reject('multi_app');
  // 已经发出的输入绝不重放：窗口没了就停下，由人来判断。
  if (context.inputInFlight || context.toolInFlight || context.verifyingInput) return reject('input_in_flight');
  if (!deps.REBINDABLE_STATUSES.has(context.session.get().status)) return reject('not_running');
  if (!before.v2Identity || !deps.sameAppIdentity(before.v2Identity, context.authorization.identity)) return reject('grant_mismatch');
  // Resume rebinds before it re-focuses the new window, so it cannot demand foreground yet.
  const requireForeground = options.requireForeground !== false;
  // 自动继续不等人去点那个窗口：先把候选窗口自己叫回前台，再按前台要求拍新帧。
  const focusCandidate = options.focusCandidate === true;
  // probe：这次改绑抓帧只为核验候选窗口的租约/绑定（重锁核验、恢复探测），不请求 1600×1200 缩略图——
  // 后台窗口的 WGC 首帧必然 5-6 秒超时。新画面仍由屏幕抓取兜底产生，下游的身份/几何核验一条不减。
  const probe = options.probe === true;
  const signal = context.authorization.signal;
  const appHostScript = deps.app.isPackaged ? deps.path.join(deps.process.resourcesPath, 'desktop', 'windows-app-host.ps1')
    : deps.path.join(deps.__dirname, 'windows-app-host.ps1');
  const leaseScript = deps.app.isPackaged ? deps.path.join(deps.process.resourcesPath, 'desktop', 'windows-window-lease.ps1')
    : deps.path.join(deps.__dirname, 'windows-window-lease.ps1');
  const identityScript = deps.app.isPackaged ? deps.path.join(deps.process.resourcesPath, 'desktop', 'windows-app-identity.ps1')
    : deps.path.join(deps.__dirname, 'windows-app-identity.ps1');
  for (let round = 0; round < deps.REBIND_ROUNDS; round += 1) {
    if (round) await deps.waitForComputerState(deps.REBIND_ROUND_DELAY_MS, () => deps.activeComputerAssist === context && !context.cancelled);
    if (deps.activeComputerAssist !== context || context.cancelled) return reject('not_active');
    if (!(await deps.computerV2Entry.verifyGrant(context.authorization))) return reject('grant_changed');
    const listing = await deps.runWindowsAppHost('list', null, { scriptPath: appHostScript, signal });
    if (!listing?.ok) return reject('list_' + (listing?.status || 'failed'));
    const candidates = (listing.windows || [])
      .filter(row => row.processId === before.processId && row.id !== before.sourceId && row.minimized !== true)
      .slice(0, deps.REBIND_CANDIDATE_LIMIT);
    for (const row of candidates) {
      if (deps.activeComputerAssist !== context || context.cancelled) return reject('not_active');
      const identity = await deps.readWindowAppIdentity(row.id, { signal, scriptPath: identityScript });
      if (!deps.sameAppIdentity(identity, before.v2Identity)) { deps.log('Computer window rebind identity mismatch', 'candidate=' + row.id); continue; }
      if (focusCandidate) {
        // activate 会还原最小化窗口、核验进程实例并确认已经在前台；叫不回来就换下一个候选。
        const activated = await deps.runWindowsAppHost('activate', { sourceId: row.id, identity },
          { signal, scriptPath: appHostScript });
        if (!activated?.ok) {
          deps.log('Computer window rebind activate failed', 'candidate=' + row.id + '; status=' + (activated?.status || 'failed'));
          continue;
        }
      }
      const captured = await deps.captureComputerWindowObservation(row.id, {
        expectedProcessId: before.processId, expectedTitle: row.name,
        resourceGrant: context.authorization, requireForeground,
        ...(probe ? { probe: true } : {}),
      });
      if (!captured?.ok) {
        deps.log('Computer window rebind capture failed', 'candidate=' + row.id + '; status=' + (captured?.status || 'failed'));
        continue;
      }
      const snapshot = await deps.readWindowLease(captured.binding.handle, captured.binding.processId, {
        targetHandle: captured.binding.handle, signal, scriptPath: leaseScript,
      });
      const lease = snapshot.ok && snapshot.target.handle === captured.binding.handle
        && snapshot.target.processId === captured.binding.processId && (snapshot.target.foreground || !requireForeground)
        ? deps.createComputerWindowLease({ root: snapshot.root, identity, allowPopups: true,
          expiresAtMs: Math.min(context.authorization.expiresAtMs, context.session.get().expiresAtMs) }) : null;
      if (!lease) { captured.observation.dataUrl = ''; continue; }
      const bound = Object.freeze({ ...captured.binding, v2Identity: identity, v2Grant: before.v2Grant, v2Lease: lease });
      const watch = deps.watchComputerApplicationLease(context, lease, bound);
      if (!(await watch.ready) || !lease.live()) { watch.stop?.(); lease.invalidate(); captured.observation.dataUrl = ''; continue; }
      if (deps.activeComputerAssist !== context || context.cancelled) {
        watch.stop?.(); lease.invalidate(); captured.observation.dataUrl = ''; return reject('not_active');
      }
      const previousLease = context.windowLease, previousWatch = context.leaseWatch;
      context.windowLease = lease; context.leaseWatch = watch;
      context.binding = bound; context.mapping = captured.mapping; context.leaseReady = true;
      previousWatch?.stop?.(); previousLease?.invalidate();
      const token = deps.crypto.randomBytes(24).toString('hex'), rotated = context.session.issueObservation(token);
      if (context.observation) context.observation.dataUrl = '';
      if (rotated) {
        context.observation = captured.observation;
        context.observationCapturedAtMs = Date.now(); context.observationToken = token; context.uiaSnapshotToken = '';
      } else captured.observation.dataUrl = '';
      deps.computerTaskPreview.clear(); deps.desktopToolSnapshots.clear();
      // 改绑可能发生在运行中，也可能发生在暂停中（恢复握手的第一步）：界面必须说真话——
      // 说成 running 会让「继续」按钮消失，而恢复其实还没完成。
      const boundStatus = context.session.get().status;
      const rebindStatus = context.leaseRenewing ? 'resume_pending'
        : deps.REBIND_DEFERRED_STATUSES.has(boundStatus) ? 'paused' : 'running';
      deps.publishComputerAssistStatus(rebindStatus, {
        running: '原目标窗口已关闭；已改绑同一应用的窗口并重拍画面。旧截图和旧坐标作废，不会重放已经发出的输入。',
        paused: '原目标窗口已关闭；已改绑同一应用的窗口并重拍画面。仍处于暂停，点「继续」核验后再输入。',
        resume_pending: '原目标窗口已关闭；已改绑同一应用的窗口并重拍画面。旧截图和旧坐标作废，正在按新画面继续。',
      }[rebindStatus]);
      deps.log('Computer window rebound', 'cause=' + cause + '; from=' + before.sourceId + '; to=' + captured.binding.sourceId
        + '; title=' + String(captured.binding.title || '').slice(0, 40) + '; token=' + (rotated ? 1 : 0));
      return captured;
    }
  }
  return reject('no_candidate');
}

  return {
    readComputerWindowLease,
    logComputerTargetReanchor,
    logComputerTargetDisplayReanchor,
    inspectComputerTargetBinding,
    rebindComputerApplicationWindow,
  };
}

module.exports = { createComputerTargetBinding };
