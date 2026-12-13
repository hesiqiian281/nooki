'use strict';

const { computerCaptureFailureText } = require('./computer-format');
const { sameAppIdentity } = require('./windows-app-identity');
const { windowKey } = require('./computer-window-lease');

// 窗口观测截图（整窗 / 客户区裁剪 / 缩略图兜底）与可选窗口清单。
// 依赖全部由主进程注入：state 走 getter/setter，其余走惰性 getter。
function createComputerWindowCapture(deps) {
  const clock = deps.now || Date.now;
async function captureComputerWindowObservation(sourceId, {
  ...options
} = {}) {
  const grant = options.resourceGrant || options.leaseBinding?.v2Grant || options.expectedBinding?.v2Grant;
  const scope = grant?.documentScope;
  return deps.computerOverlay.withoutDecoration(async () => {
    if (scope && (!(await deps.computerV2Entry.verifyGrant(grant)) || !(await scope.check()))) {
      if (deps.computerV2Entry.isGrantCurrent(grant)) deps.computerV2Entry.cancel();
      return { ok: false, status: 'document_changed', error: '新文档授权或内容证据失效；未截取或上传画面。' };
    }
    // 测试注入点：不传时用模块内的默认实现。
    const captureRaw = deps.captureComputerWindowObservationRaw || captureComputerWindowObservationRaw;
    const captured = await captureRaw(sourceId, { ...options, ...(scope ? { requireForeground: true } : {}) });
    if (scope && captured.ok && (!(await scope.check()) || !(await deps.computerV2Entry.verifyGrant(grant)))) {
      captured.observation.dataUrl = ''; if (deps.computerV2Entry.isGrantCurrent(grant)) deps.computerV2Entry.cancel();
      return { ok: false, status: 'document_changed', error: '捕获期间新文档范围变化；截图已丢弃。' };
    }
    return captured;
  });
}
// 只裁到屏幕内那部分的画面要补回整窗尺寸：屏幕外的区域本来就点不到，补成黑边不影响任何判定，
// 但下游拿到的仍是「整窗画面」，坐标映射与客户区校验不需要知道这次补过边。
function padComputerObservation(image, { fullWidth, fullHeight, offsetX, offsetY }) {
  try {
    const size = image?.getSize?.();
    if (!size?.width || !size?.height) return null;
    if (!Number.isInteger(fullWidth) || !Number.isInteger(fullHeight)) return null;
    if (!Number.isInteger(offsetX) || !Number.isInteger(offsetY)) return null;
    if (offsetX < 0 || offsetY < 0 || offsetX + size.width > fullWidth || offsetY + size.height > fullHeight) return null;
    if (typeof image.getBitmap !== 'function') return null;
    const bitmap = image.getBitmap();
    if (!Buffer.isBuffer(bitmap) || bitmap.length !== size.width * size.height * 4) return null;
    const canvas = Buffer.alloc(fullWidth * fullHeight * 4);
    const rowBytes = size.width * 4;
    for (let y = 0; y < size.height; y += 1) {
      bitmap.copy(canvas, ((offsetY + y) * fullWidth + offsetX) * 4, y * rowBytes, (y + 1) * rowBytes);
    }
    const padded = deps.nativeImage.createFromBitmap(canvas, { width: fullWidth, height: fullHeight });
    return padded && padded.isEmpty?.() === false ? padded : null;
  } catch { return null; }
}

async function captureComputerWindowObservationRaw(sourceId, {
  expectedBinding,
  leaseBinding,
  resourceGrant,
  expectedProcessId = 0,
  expectedTitle,
  expectedDisplayId,
  requireForeground = false,
  probe = false,
  // 只有「调用方拿到这一帧之后马上就要重抓一帧」的路径才打开它（见 computer-resume.js）：
  // 跨屏拖动让 displayId/dpi 变，但身份、标题、客户区像素尺寸不变，此时旧帧一律作废。
  allowDisplayMove = false,
} = {}) {
  if (deps.systemScreenLocked || deps.quitting) return { ok: false, status: 'locked', error: '系统已锁屏，电脑协助截图已取消。' };
  if (deps.screenAnalysisRequestInProgress) return { ok: false, status: 'busy', error: '屏幕分析正在运行。' };
  if (deps.screenCaptureInProgress) return { ok: false, status: 'busy', error: '另一项屏幕捕获正在进行。' };
  // 内联兜底：某些窗口（微信 4.1 这类硬件渲染应用）窗口缩略图恒为 0×0，但屏幕抓取可用。
  // 按窗口矩形从显示器截图里裁剪——下游已强制目标窗口在前台，裁出来就是同一画面；
  // 屏幕抓取天然不含被遮挡内容，因此不放松任何隐私边界。
  // 屏幕裁剪兜底的每个出口都留名字：早先 8 个 return null 全是静默的，
  // 「窗口缩略图是空的」和「裁剪失败」在日志里长得一模一样，只能靠猜。
  async function captureDisplayWindowRegion({ displayId, windowRect, captureCurrent }) {
    const skip = (reason, detail) => {
      deps.log('Computer capture fallback skipped', 'reason=' + reason + (detail ? '; ' + detail : ''));
      return { ok: false, reason };
    };
    if (!displayId || !windowRect) return skip('no_window_rect');
    const display = deps.screen.getAllDisplays().find(row => String(row.id) === String(displayId));
    if (!display) return skip('display_missing');
    // 注意坐标空间：inspection 的 windowRect 是**物理像素**（原生 GetWindowRect），
    // 而 Electron 的 display.bounds 是 DIP——所以只有显示器范围需要转换，
    // 窗口矩形**不能再转一次**（曾因此双重缩放，裁出比屏幕还大的图 → 比例校验失败）。
    const bounds = deps.screen.dipToScreenRect(null, display.bounds);
    const rect = { x: windowRect.x, y: windowRect.y, width: windowRect.width, height: windowRect.height };
    if (!bounds || rect.width < 8 || rect.height < 8) return skip('window_too_small');
    // 用户把窗口拖到屏幕边缘是常规操作。整窗落在屏内就原样裁；只露一部分就裁露出来的那块，
    // 再把画面补回整窗尺寸——几何一律以整窗为准，下游的坐标映射与客户区校验不用知道补过边。
    const left = Math.max(rect.x, bounds.x);
    const top = Math.max(rect.y, bounds.y);
    const right = Math.min(rect.x + rect.width, bounds.x + bounds.width);
    const bottom = Math.min(rect.y + rect.height, bounds.y + bounds.height);
    const visible = { x: left, y: top, width: right - left, height: bottom - top };
    if (visible.width < 8 || visible.height < 8) {
      return skip('outside_display', 'window=' + rect.x + ',' + rect.y + ' ' + rect.width + 'x' + rect.height
        + '; display=' + bounds.x + ',' + bounds.y + ' ' + bounds.width + 'x' + bounds.height);
    }
    const sources = await deps.desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.max(1, Math.round(bounds.width)), height: Math.max(1, Math.round(bounds.height)) },
      fetchWindowIcons: false,
    });
    if (!captureCurrent?.() || deps.screenCaptureEpoch !== epoch) return skip('capture_stale');
    const source = sources.find(item => String(item.id) === 'screen:' + displayId + ':0') || sources[0];
    const size = source?.thumbnail?.getSize?.();
    if (!source || !size?.width || !size?.height || source.thumbnail.isEmpty?.() === true) return skip('source_empty');
    const scaleX = size.width / bounds.width, scaleY = size.height / bounds.height;
    const crop = {
      x: Math.max(0, Math.round((visible.x - bounds.x) * scaleX)),
      y: Math.max(0, Math.round((visible.y - bounds.y) * scaleY)),
      width: Math.round(visible.width * scaleX),
      height: Math.round(visible.height * scaleY),
    };
    crop.width = Math.min(crop.width, size.width - crop.x);
    crop.height = Math.min(crop.height, size.height - crop.y);
    if (crop.width < 8 || crop.height < 8) return skip('crop_too_small');
    let region = null;
    try { region = source.thumbnail.crop(crop); } catch { return skip('crop_failed'); }
    if (!region) return skip('crop_failed');
    const clipped = visible.x !== rect.x || visible.y !== rect.y
      || visible.width !== rect.width || visible.height !== rect.height;
    if (!clipped) return { ok: true, image: region };
    const regionSize = region.getSize?.();
    const padded = padComputerObservation(region, {
      fullWidth: Math.max(regionSize?.width || 0, Math.round(rect.width * scaleX)),
      fullHeight: Math.max(regionSize?.height || 0, Math.round(rect.height * scaleY)),
      offsetX: Math.round((visible.x - rect.x) * scaleX),
      offsetY: Math.round((visible.y - rect.y) * scaleY),
    });
    if (!padded) return skip('pad_failed');
    return { ok: true, image: padded };
  }
  // 原生抓帧快路：只读地取一次客户区帧，命中就直接顶替 Electron 缩略图那一段。
  // 只在 inspect 已把 nativeTarget 绑到具体窗口之后才会被调用（handle 来自解析出的窗口源，
  // expectedProcessId 只取 inspect 核验过的 processId），popup / probe / 空图缓存帧一律不试。
  // 任何一条不满足都只回 status，由调用方原样走 Electron 路径：不重试、不降质、不改观察结构。
  async function captureNativeClientFrame({ handle: windowHandle, inspection: inspected, skipThumbnail: skipIt }) {
    const native = deps.computerWindowCaptureNative, sinkDir = deps.computerWindowCaptureSinkDir;
    if (!native || typeof native.captureWindowFrame !== 'function' || typeof deps.computerInputWorkerWarm !== 'function'
        || typeof sinkDir !== 'string' || !sinkDir) {
      return { frame: null, nativeStatus: 'unavailable', nativeCapture: 0 };
    }
    if (skipIt) return { frame: null, nativeStatus: 'skipped_probe', nativeCapture: 0 };
    const authority = leaseBinding || expectedBinding;
    if (authority?.v2Lease?.root?.handle !== windowHandle && authority?.v2Lease) {
      return { frame: null, nativeStatus: 'skipped_popup', nativeCapture: 0 };
    }
    const processId = Number(inspected?.processId);
    if (!Number.isInteger(processId) || processId <= 0) return { frame: null, nativeStatus: 'skipped_identity', nativeCapture: 0 };
    // worker 冷（不存在或握手未到）时不许试：冷首帧要付 spawn 与 Add-Type，比 Electron 缩略图更慢。
    if (deps.computerInputWorkerWarm() !== true) return { frame: null, nativeStatus: 'skipped_cold', nativeCapture: 0 };
    const started = clock();
    let receipt;
    try {
      receipt = await native.captureWindowFrame({ windowHandle, expectedProcessId: processId, sinkDir });
    } catch {
      return { frame: null, nativeStatus: 'threw', nativeCapture: clock() - started };
    }
    // clientFrame 标记「这一帧已经是客户区坐标系里的像素」，主流程据此跳过整窗裁剪。
    const settle = (nativeStatus, frame) => ({ frame: frame || null, nativeStatus, nativeCapture: clock() - started,
      clientFrame: nativeStatus === 'ok' && Boolean(frame) });
    if (receipt?.ok !== true) return settle(typeof receipt?.status === 'string' && receipt.status ? receipt.status : 'failed');
    // 快路帧必须与 inspect 的几何逐整数一致，否则宁可回落：下游的 client 裁剪按 inspect 的矩形做。
    const sameRect = (a, b) => Boolean(a && b) && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
    if (!sameRect(receipt.windowRect, inspected.windowRect) || !sameRect(receipt.clientRect, inspected.clientRect)) {
      return settle('rect_mismatch');
    }
    const image = deps.nativeImage.createFromBuffer(Buffer.from(String(receipt.base64 || ''), 'base64'));
    const size = image?.getSize?.();
    if (!size || size.width !== receipt.width || size.height !== receipt.height) return settle('decode_failed');
    const frame = deps.encodeComputerObservation(image, (bytes) => deps.nativeImage.createFromBuffer(bytes));
    if (!frame) return settle('encode_failed');
    return settle('ok', frame);
  }

  const epoch = deps.screenCaptureEpoch;
  const displaysBefore = deps.getComputerDisplaySnapshot();
  const fingerprintBefore = deps.normalizeDisplayFingerprint(displaysBefore);
  if (!fingerprintBefore) return { ok: false, status: 'target_changed', error: '显示器信息无法安全读取。' };
  const captureGrant = resourceGrant || leaseBinding?.v2Grant || expectedBinding?.v2Grant;
  const captureCurrent = () => !deps.quitting && !deps.systemScreenLocked
    && (!captureGrant || deps.computerV2Entry.isGrantCurrent(captureGrant));
  if (!captureCurrent()) return { ok: false, status: 'cancelled', error: '捕获授权已撤销，没有读取窗口画面。' };
  let ownedObservation = null, adoptedObservation = false;
  // windowThumb 是缩略图这一段（取源 + 编码/缩放）的总额，拆成 thumbFetch（getSources 往返）与
  // thumbEncode（缩略图编码/缩放）两段；拆分只加计时，不改任何拍照参数。
  // nativeCapture/nativeStatus 是原生抓帧快路专用键，与 Electron 专用键各记各的：
  // 快路命中时 thumbFetch/thumbEncode 保持 0；快路失败时它只记自己的耗时，windowThumb 仍只含 Electron 那一段。
  const timing = { sources: 0, inspect: 0, windowThumb: 0, thumbFetch: 0, thumbEncode: 0, fallback: 0,
    afterInspect: 0, nativeCapture: 0, nativeStatus: 'none', sourcesCached: 0 };
  let fallbackFailure = '';
  const timingStarted = clock();
  deps.screenCaptureInProgress = true;
  try {
    const sourcesStarted = clock();
    const windows = await deps.getInspectableWindowSources();
    timing.sources = clock() - sourcesStarted;
    // sourcesCached 只说明上面那趟 desktopCapturer 往返有没有被短 TTL 缓存省掉；
    // 隐私门与自带窗口排除在每次调用里都照跑，所以缓存命中不代表跳过了任何检查。
    timing.sourcesCached = windows.sourcesCached === true ? 1 : 0;
    if (!captureCurrent()) return { ok: false, status: 'cancelled', error: '捕获授权已撤销，没有读取窗口画面。' };
    const window = windows.find((item) => item.id === sourceId);
    const handle = deps.parseWindowSourceHandle(sourceId);
    if (!window || !handle) {
      return { ok: false, status: 'target_changed', error: '窗口已关闭，或无法绑定到一个有效显示器。' };
    }
    // 标题不是窗口身份（编辑器未保存加 "*"、微信收消息加 "(3)"）：句柄已由上面的 sourceId 命中
    // 证明还是同一个窗口，进程与类名由本次前后两次 inspectComputerTargetBinding 各自再核；
    // 文档窗口的从严语义在 computer-assist-observe.js 的 documentScope 分支，不经过这里。
    // 曾经这里把标题不一致直接判 target_changed，于是「抓帧与标题刷新撞车」就白丢一帧：
    // 真机 run 38020bc15f85 里 05:46:07.284 标题刷成 "*新建 文本文档.txt - Notepad"，
    // 07.292 那次抓帧读到新标题、手上却是旧 expectedTitle，07.410 判死、07.688 重试才成功。
    if (expectedTitle && window.name !== expectedTitle) {
      deps.log('Computer capture title refreshed', 'from=' + String(expectedTitle) + '; to=' + String(window.name)
        + '; handle=' + handle);
    }
    if (expectedBinding && !deps.sameDisplayFingerprint(expectedBinding.displayFingerprint, displaysBefore)) {
      return { ok: false, status: 'target_changed', error: '目标显示器已变化。' };
    }
    const nativeTarget = { handle, processId: Number(expectedProcessId) || 0, title: window.name };
    const inspectStarted = clock();
    const inspection = await deps.runWindowsInputScript('inspect', nativeTarget);
    timing.inspect = clock() - inspectStarted;
    if (!captureCurrent()) return { ok: false, status: 'cancelled', error: '窗口核验期间任务已停止，没有继续截图。' };
    if (!inspection.ok) return inspection;
    const displayId = deps.resolveNativeDisplayId(inspection.display?.rect, displaysBefore,
      (bounds) => deps.screen.dipToScreenRect(null, bounds), window.displayId);
    // 解析不出唯一显示器永远拒绝；只有「解析成功但换了一块屏」才可能被 allowDisplayMove 放行。
    if (!displayId || (expectedDisplayId && expectedDisplayId !== displayId)
        || (expectedBinding && expectedBinding.displayId !== displayId && allowDisplayMove !== true)) {
      return { ok: false, status: 'target_changed', error: '无法将原生监视器唯一匹配到显示器；没有开放输入。' };
    }
    if (requireForeground && inspection.foreground !== true) {
      return { ok: false, status: 'target_not_foreground', error: '请将所选应用保持在前台后重新开始。' };
    }

    if (leaseBinding) {
      // Host-only provisional binding: no old image size is reused. The lease
      // and recipient are checked before any nonzero thumbnail capture.
      const leaseSnapshot = await deps.readComputerWindowLease(leaseBinding);
      const leaseIdentityNow = await deps.readWindowAppIdentity(sourceId, { signal: leaseBinding.v2Grant.signal, scriptPath: deps.app.isPackaged
        ? deps.path.join(process.resourcesPath, 'desktop', 'windows-app-identity.ps1') : deps.path.join(__dirname, 'windows-app-identity.ps1') });
      const leaseCheck = leaseBinding.v2Lease.evaluate(leaseSnapshot, leaseIdentityNow);
      const granted = await deps.computerV2Entry.verifyGrant(leaseBinding.v2Grant);
      // 跨屏拖动后帧键（dpi 与显示器内矩形）必然变，matches 一定为假；此时只放行「租约自身判定仍然通过」
      // 的情形——身份、前台、可见、敏感窗口、弹窗因果一个都不松，而且这一帧随后必然是全新截图。
      // 客户区尺寸按 DIP 比，不按像素：换到缩放不同的屏，Windows 会按新 DPI 重新栅格化窗口，像素尺寸
      // 必然变（真机 1516x1011@144dpi → 1009x673@96dpi），逻辑尺寸才是那块窗口真实的大小（差 2 DIP）。
      // DIP 都变了才说明用户真改了窗口大小，旧绑定里的图像比例与坐标系才真的作废。
      const clientSizeKept = deps.sameClientDipSize(leaseBinding.clientRect, leaseBinding.dpi,
        leaseSnapshot?.target?.clientRect, leaseSnapshot?.target?.dpi);
      const displayMoved = allowDisplayMove === true && leaseCheck.ok === true
        && leaseCheck.confirmationRequired !== true && clientSizeKept;
      const leaseMatched = leaseBinding.v2Lease.matches(leaseSnapshot, leaseIdentityNow);
      if (!granted || !(leaseMatched || displayMoved)) {
        // 真机 2026-10-23 run d50e414d6a8a：这一条只报了结论，分不清 evaluate 栽在哪条判据上，
        // 而四种失败的原因与修法完全不同。判据本身一条都不动，只把它的裁决和各分项证据写出来；
        // 这里只有布尔与闭集状态码，不带标题、路径或任何原生原文。
        deps.log('Computer capture refused', 'gate=lease; granted=' + Boolean(granted) + '; matched=' + Boolean(leaseMatched)
          + '; moved=' + Boolean(displayMoved) + '; allowDisplayMove=' + Boolean(allowDisplayMove)
          + '; clientSizeKept=' + Boolean(clientSizeKept) + '; dpi=' + (leaseBinding.dpi ?? 'none')
          + '->' + (leaseSnapshot?.target?.dpi ?? 'none')
          + '; status=' + String(leaseCheck.status || 'none')
          + '; live=' + Boolean(leaseBinding.v2Lease.live())
          + '; rootKey=' + Boolean(leaseSnapshot?.ok === true && windowKey(leaseSnapshot.root) === windowKey(leaseBinding.v2Lease.root))
          + '; identity=' + Boolean(leaseIdentityNow && sameAppIdentity(leaseBinding.v2Lease.identity, leaseIdentityNow))
          + '; nativeStatus=' + String(leaseSnapshot?.nativeStatus || 'none'));
        return { ok: false, status: 'target_changed', leaseStatus: leaseCheck.status,
          error: '重拍前租约核验失败，没有取得新观察帧。' };
      }
      // 重锚必须留一条可 grep 的记录：真机上只看得见 target_changed，分不清是换屏还是换窗。
      if (!leaseMatched && displayMoved) deps.logComputerTargetDisplayReanchor(leaseBinding, { displayId,
        dpi: leaseSnapshot?.target?.dpi, clientRect: leaseSnapshot?.target?.clientRect });
    }
    if (!captureCurrent()) return { ok: false, status: 'cancelled', error: '捕获权限已失效。' };
    // 实测：1600×1200 要 5.3 秒（WGC 首帧 5 秒超时），0×0 只要 0.2 秒，源清单/id/display_id 不变。
    // 两种调用点：
    //   probe=true  —— 这一帧只用来核验租约/绑定（重锁与恢复探测，见 rebindComputerApplicationWindow），
    //                  不当作展示帧：后台窗口的 WGC 首帧必然超时，直接不请求缩略图，画面走下方
    //                  「屏幕抓取 + 按窗口矩形裁剪」兜底（裁剪区就是用户实际看到的那块）。
    //   probe=false —— 展示帧（首帧、每一步观察、恢复握手），请求 1600×1200，行为不变。
    // 空图缓存不是终身判决：窗口重新绘制（最小化还原、换渲染路径）之后缩略图可能又有画面了。
    // 超过这个间隔就再真问一次，只偶尔付一次 WGC 首帧超时，不至于一次空图就永久降级成屏幕裁剪。
    const emptyThumbRetryMs = 60000;
    const cachedEmptyThumb = deps.computerEmptyThumbSources.get(sourceId);
    const knownEmptyThumb = Boolean(window.name) && cachedEmptyThumb?.name === window.name
      && clock() - Number(cachedEmptyThumb.at || 0) < emptyThumbRetryMs;
    const skipThumbnail = probe || knownEmptyThumb;
    // 原生抓帧快路：单次只读尝试，命中就不再请求缩略图；跳过或失败时原样走下面的 Electron 路径。
    const nativeAttempt = await captureNativeClientFrame({ handle, inspection, skipThumbnail });
    timing.nativeCapture = nativeAttempt.nativeCapture;
    timing.nativeStatus = nativeAttempt.nativeStatus;
    let capturedImage = nativeAttempt.frame;
    const nativeClientFrame = nativeAttempt.clientFrame === true && Boolean(capturedImage);
    // 快路帧就是客户区帧，没有缩略图源清单：afterCapture 只按 id/名字/handle 认窗口，
    // 给它一份等价的最小清单即可（display_id 用 inspect 解析出的显示提示）。
    let sources = capturedImage ? [{ id: window.id, name: window.name, display_id: displayId }] : [];
    if (!capturedImage) {
      const thumbStarted = clock();
      sources = await deps.desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: skipThumbnail ? { width: 0, height: 0 } : { width: 1600, height: 1200 },
        fetchWindowIcons: false,
      });
      timing.thumbFetch = clock() - thumbStarted;
    }
    try {
      if (deps.screenCaptureEpoch !== epoch || !captureCurrent()) {
        return { ok: false, status: 'locked', error: '屏幕状态已变化；截图已丢弃。' };
      }
      if (!capturedImage) {
        const capturedSource = sources.find((item) => item.id === sourceId);
        if (!capturedSource || capturedSource.name !== window.name
            || (capturedSource.display_id && String(capturedSource.display_id) !== displayId)) {
          return { ok: false, status: 'target_changed', error: '系统返回的窗口截图与所选窗口身份不匹配。' };
        }
        const encodeStarted = clock();
        capturedImage = skipThumbnail ? null
          : deps.encodeComputerObservation(capturedSource.thumbnail, (bytes) => deps.nativeImage.createFromBuffer(bytes));
        timing.thumbEncode = clock() - encodeStarted;
        timing.windowThumb = timing.thumbFetch + timing.thumbEncode;
        const thumbWidth = capturedSource.thumbnail?.getSize?.()?.width ?? 0;
        if (thumbWidth > 0) deps.computerEmptyThumbSources.delete(sourceId);
        // probe 的 0×0 是「没问」，不是「问过还是空」：不能写进空图缓存，否则会把后续的真正
        // 展示帧也降级成 0×0（一个探测帧不该改变别的帧怎么拍）。
        else if (!skipThumbnail) {
          if (deps.computerEmptyThumbSources.size >= 16) deps.computerEmptyThumbSources.clear();
          deps.computerEmptyThumbSources.set(sourceId, { name: window.name, at: clock() });
        }
        if (!capturedImage && !skipThumbnail) {
          // 诊断（纯数字）：区分"缩略图为空/未绘制"与"画面过大压不进 512 KB"。
          const thumbSize = capturedSource.thumbnail?.getSize?.();
          deps.log('Computer capture rejected',
            `thumb=${thumbSize?.width ?? 0}x${thumbSize?.height ?? 0}; empty=${capturedSource.thumbnail?.isEmpty?.() === true}`);
        }
      }
      // 兜底：有些窗口（微信 4.1 这类硬件渲染应用）窗口缩略图恒为 0×0，但**屏幕抓取可用**。
      // 改用"屏幕截图 + 按窗口矩形裁剪"：下游已强制目标窗口为前台，裁出来的就是用户实际看到的
      // 同一画面（屏幕抓取天然不含被遮挡内容，不放松任何隐私边界）。
      if (!capturedImage) {
        const fallbackStarted = clock();
        const fallback = await captureDisplayWindowRegion({
          displayId, windowRect: inspection.windowRect, captureCurrent,
        });
        timing.fallback = clock() - fallbackStarted;
        if (fallback?.ok === true) {
          capturedImage = deps.encodeComputerObservation(fallback.image, (bytes) => deps.nativeImage.createFromBuffer(bytes));
          const regionSize = fallback.image.getSize?.();
          deps.log('Computer capture fallback', 'screenRegion=' + (regionSize?.width || 0) + 'x' + (regionSize?.height || 0)
            + '; ok=' + Boolean(capturedImage));
          if (!capturedImage) fallbackFailure = 'encode_failed';
        } else {
          fallbackFailure = fallback?.reason || 'unavailable';
        }
      }
      if (!capturedImage) {
        ownedObservation = null;
        return { ok: false, status: 'capture_failed', error: computerCaptureFailureText(fallbackFailure) };
      }
      const captured = capturedImage;
      // C4: the capture covers the whole window, including the title bar and borders,
      // but only the client area can receive input. Cropping to the client area removes
      // points that could never be clicked, so a model reading coordinates off the image
      // is no longer refused for aiming at the frame. The client-area check downstream is
      // unchanged; this only stops offering an image larger than the clickable region.
      // 快路帧本身就是客户区帧：再按 windowRect 裁一次会缩小约 1.3%（631x444 -> 615x436），
      // 而下游仍按 clientRect 映射这张图 ⇒ 右/下边界永远点不到。只有整窗语义的帧才裁剪。
      const observation = nativeClientFrame
        ? captured
        : deps.cropComputerObservationToClient(captured, inspection.windowRect, inspection.clientRect);
      if (observation !== captured) captured.dataUrl = ''; // release the uncropped pixels
      ownedObservation = observation;
      const binding = deps.createComputerTargetBinding({
        source: { ...window, displayId },
        inspection,
        imageWidth: observation.imageWidth,
        imageHeight: observation.imageHeight,
        displays: displaysBefore,
      });
      if (!binding) return { ok: false, status: 'mapping_failed', error: '无法将窗口截图绑定到有效 HWND、客户区、DPI 和显示器。' };
      const mappingInput = {
        imageWidth: observation.imageWidth,
        imageHeight: observation.imageHeight,
        windowRect: binding.windowRect,
        clientRect: binding.clientRect,
      };
      const captureAuthority = leaseBinding || expectedBinding;
      const popupCapture = captureAuthority?.v2Lease && captureAuthority.v2Lease.root.handle !== binding.handle;
      const mapping = popupCapture ? deps.resolveOwnedPopupCaptureMapping(mappingInput) : deps.resolveCaptureMapping(mappingInput);
      if (!mapping) {
        // The capture never reached the point stage, so this is the earliest place the
        // geometry chain can be explained: image size against both candidate rects.
        deps.publishComputerGeometryDiagnostics({ binding, mapping: null, inputInFlight: false }, 'mapping_failed', {}, null);
        return { ok: false, status: 'mapping_failed', error: '窗口截图比例与物理窗口尺寸不匹配；安全起见不开放坐标输入。' };
      }
      const captureDrift = expectedBinding && deps.describeComputerTargetDrift(expectedBinding, binding, { allowDisplayMove });
      if (captureDrift && captureDrift.ok !== true) {
        return { ok: false, status: 'target_changed', error: '窗口、截图尺寸、DPI 或显示器在协助过程中发生变化；操作已停止。' };
      }
      if (captureDrift?.drift === 'display') deps.logComputerTargetDisplayReanchor(expectedBinding, binding);
      if (captureDrift?.drift === 'geometry') deps.logComputerTargetReanchor(expectedBinding, binding);
      if (!deps.sameDisplayFingerprint(fingerprintBefore, deps.getComputerDisplaySnapshot())) {
        return { ok: false, status: 'target_changed', error: '捕获期间显示器布局变化；截图已丢弃。' };
      }
      const authority = leaseBinding || expectedBinding || (resourceGrant ? { v2Grant: resourceGrant, v2Identity: resourceGrant.identity } : null);
      const guardedBinding = authority?.v2Grant ? Object.freeze({ ...binding,
        v2Grant: authority.v2Grant, v2Identity: authority.v2Identity,
        ...(authority.v2Lease ? { v2Lease: authority.v2Lease } : {}) }) : binding;
      const afterStarted = clock();
      const afterCapture = await deps.inspectComputerTargetBinding(guardedBinding, { requireForeground, windowSources: sources });
      timing.afterInspect = clock() - afterStarted;
      if (!afterCapture.ok || !captureCurrent() || deps.screenCaptureEpoch !== epoch) {
        observation.dataUrl = '';
        return afterCapture.ok ? { ok: false, status: 'locked', error: '捕获期间屏幕状态变化；截图已丢弃。' } : afterCapture;
      }
      adoptedObservation = true;
      // 矩阵要按 run 记录缩放与落点，所以并进这一行；拼法必须是函数内的局部实现 ——
      // 有些测试把本函数整段切进 vm 沙箱跑，模块级 helper 在那里不存在。
      const rectSpan = (rect) => { const r = rect || {}; return r.x + ',' + r.y + ' ' + r.width + 'x' + r.height; };
      deps.log('Computer capture timing', 'sources=' + timing.sources + 'ms; inspect=' + timing.inspect
        + 'ms; windowThumb=' + timing.windowThumb + 'ms; thumbFetch=' + timing.thumbFetch + 'ms'
        + '; thumbEncode=' + timing.thumbEncode + 'ms; fallback=' + timing.fallback
        + 'ms; afterInspect=' + timing.afterInspect + 'ms; image=' + observation.imageWidth + 'x' + observation.imageHeight
        + '; total=' + (clock() - timingStarted) + 'ms'
        + '; dpi=' + guardedBinding.dpi
        + '; view=' + (mapping && mapping.kind ? mapping.kind : 'none')
        + '; scale=' + (mapping ? Math.round(mapping.scaleX * 10000) + '/' + Math.round(mapping.scaleY * 10000) : '0/0')
        + '; window=' + rectSpan(guardedBinding.windowRect)
        + '; client=' + rectSpan(guardedBinding.clientRect)
        + '; nativeCapture=' + timing.nativeCapture + 'ms; nativeStatus=' + timing.nativeStatus
        + '; sourcesCached=' + timing.sourcesCached);
      return { ok: true, binding: guardedBinding,
      mapping, observation, inspection, source: window };
    } finally {
      sources.length = 0;
    }
  } catch (error) {
    return { ok: false, status: 'capture_failed', error: error.message || '所选应用窗口截图失败。' };
  } finally {
    if (ownedObservation && !adoptedObservation) ownedObservation.dataUrl = '';
    deps.screenCaptureInProgress = false;
  }
}

async function refreshComputerTargetWindowList() {
  const windows = await deps.getInspectableWindowSources();
  const displays = deps.getDisplayOptions();
  const displayIds = new Set(displays.map((display) => display.id));
  const safeWindows = windows.filter((item) => !item.displayId || displayIds.has(item.displayId)).map((item) => ({
    id: item.id,
    name: item.name,
    displayId: item.displayId,
    displayLabel: displays.find((display) => display.id === item.displayId)?.label || '预览时核验显示器',
  }));
  deps.computerSelectableWindows = new Map(safeWindows.map((item) => [item.id, Object.freeze({ ...item })]));
  deps.computerSelectableWindowsExpiresAtMs = clock() + 60_000;
  return safeWindows;
}

  return {
    captureComputerWindowObservation,
    padComputerObservation,
    captureComputerWindowObservationRaw,
    refreshComputerTargetWindowList,
  };
}

module.exports = { createComputerWindowCapture };
