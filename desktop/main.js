// A prepared daily DSH channel must branch before legacy modules, data
// location recovery, backend, tray, pet, shortcut and IPC registration.
const dailyDshMarker = process.argv.includes('--r47-dsh-daily');
const dailyDshAdmission = require('./daily-dsh/admission.cjs').consumeDailyDsh();
if (!dailyDshAdmission && dailyDshMarker) throw Error('daily_dsh_admission_required');
if (dailyDshAdmission) {
  const { app: dailyApp } = require('electron');
  const dailyFs = require('node:fs'), dailyPath = require('node:path');
  dailyFs.writeFileSync(dailyPath.join(dailyDshAdmission.evidence, 'main-entry.json'),
    JSON.stringify({ pid: process.pid, entry: 'desktop/main.js', verify: dailyDshAdmission.verify }) + '\n', { flag: 'wx' });
  if (!dailyApp.requestSingleInstanceLock()) dailyApp.exit(2);
  else dailyApp.whenReady().then(() =>
    require('./daily-dsh/controller.cjs').startDaily({ app: dailyApp, ...dailyDshAdmission })
  ).catch(() => {
    process.stderr.write('[daily-dsh] startup failed\n');
    dailyApp.exit(2);
  });
  return;
}
const { app, BrowserWindow, Tray, Menu, clipboard, ipcMain, shell, screen, desktopCapturer, powerMonitor, globalShortcut, dialog, protocol, session, nativeImage, Notification, safeStorage } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { createProgressBody, safeDownloadName } = require('./attachment-transfer');
const stageProfileIO = require('./stage-profile-io');
const relationEventPolicy = require('./relation-event-policy');
const memoryPolicy = require('./memory-policy');
const { createGate: createExpressionGate } = require('../ui/expression-scheduler');
const { ATTACHMENT_LIMITS, validateAttachmentCandidate } = require('../ui/attachment-limits');
const { inlineVideoMime, MAX_INLINE_VIDEO_BYTES, readBoundedVideoBody } = require('../ui/video-preview-policy');
const { createBackendRecoveryPolicy } = require('./backend-recovery');
const { hasExited, settleExpectedExit, stopChildProcess } = require('./backend-shutdown');
const { createBufferedLogSink } = require('./log-buffer');
const { createBackendLogSink } = require('./backend-log');
const { probeBackendStatus } = require('./backend-identity');
const { createBackendBridge } = require('./backend-bridge');
const { createBackendLifecycle } = require('./backend-lifecycle');
const { createPumpRecovery } = require('./pump-recovery');
const { isTrustedWebContentsFrame } = require('./ipc-trust');
const { addDesktopConsoleAuthHeader } = require('./console-auth');
const { buildPythonLaunchArgs, selectPythonCandidate } = require('./python-runtime');
const {
  canOfferUiaInvoke,
  canOfferUiaValue,
  formatUiaRuntimeId,
  normalizeUiaTextInput,
  normalizeUiaSnapshot,
  parseWindowSourceHandle,
  toPublicUiaSnapshot,
} = require('./windows-uia');
const {
  assertScreenCaptureCurrent,
  encodeScreenPreview,
  findSelectedScreenSource,
  formatDisplayLabel,
} = require('./screen-observation');
const { findBlockedWindowSource } = require('./screen-privacy-guard');
const { analyzeScreenCapture } = require('./screen-analysis-flow');
const { sendBoundedScreenAnalysisPayload } = require('./screen-payload');
const { createScreenAssistStatus } = require('./screen-assist-status');
const { withAppWindowsHiddenForCapture } = require('./screen-capture-session');
const { createComputerAssistSession } = require('./computer-assist-session');
const { computerElementPointFailure, computerNativeTarget, computerRectText } = require('./computer-format');
const { computerLeaseFailureMessage, isPureWindowMove, readComputerHitMetadata } = require('./computer-window-rules');
const { createComputerInputJudgements } = require('./computer-input-judgements');
const { registerMemoryRelationIpc } = require('./ipc-memory-relation');
const { registerNapcatBackgroundIpc } = require('./ipc-napcat-background');
const { createNapcatStartHost } = require('./napcat-start-host');
const { registerPersonaStageIpc } = require('./ipc-persona-stage');
const { registerPetIpc } = require('./ipc-pet');
const { registerUiaIpc } = require('./ipc-uia');
const { registerScreenIpc } = require('./ipc-screen');
const { registerComputerIpc } = require('./ipc-computer');
const { registerAppIpc } = require('./ipc-app');
let devProjectReadEntry = null;
// Explicit source developer flag only. Default startup never resolves diagnostic scripts.
const DEV_PROJECT_READ_ENABLED = app.isPackaged === false && process.argv.includes('--dev')
  && process.argv.filter(value => value === '--dev-project-read-owned').length === 1;
const { registerChatIpc } = require('./ipc-chat');
const { registerDshAgentIpc } = require('./dsh-agent/ipc');
let dshAgentManager = null;
const { registerPetDragIpc } = require('./ipc-pet');
const { handleComputerConditionWait, handleComputerReadOnlyObservation } = require('./computer-observation-tools');
const { createComputerWindowCapture } = require('./computer-window-capture');
const { createComputerScriptBridge } = require('./computer-script-bridge');
const { createComputerWindowCaptureNative } = require('./computer-window-capture-native');
const { createComputerConfirmAction } = require('./computer-confirm-action');
const { createComputerResume } = require('./computer-resume');
const { validInputMarker, createComputerInputSourceGate } = require('./computer-input-source');
const { createComputerInputRunner } = require('./computer-input-runner');
const { createComputerStart } = require('./computer-start');
const { createDesktopToolApproval } = require('./desktop-tool-approval');
const { createDesktopToolPump } = require('./desktop-tool-pump');
const { createComputerToolRequest } = require('./computer-tool-request');
const { createComputerToolRouter } = require('./computer-tool-router');
const { createComputerTargetBinding: createComputerTargetBindingModule } = require('./computer-target-binding');
const { createDesktopToolUia } = require('./desktop-tool-uia');
const { createComputerAssistControl } = require('./computer-assist-control');
const { createComputerLeaseRebuild } = require('./computer-lease-rebuild');
const { createComputerObservation } = require('./computer-observation-recovery');
const { createComputerSessionResources } = require('./computer-session-resources');
const { createComputerAssistObserve } = require('./computer-assist-observe');
const { createComputerInputSupport } = require('./computer-input-support');
const { createAppWindows } = require('./app-windows');
const { computerTaskDiagnostics } = require('./computer-task-protocol');
const { createComputerTaskEntry } = require('./computer-task-entry');
const { computerTaskCapabilities } = require('./computer-capabilities');
const { createWebTaskHost } = require('./computer-web-task-host');
const { createSiteTransactionConfirmer } = require('./computer-web-site-confirmation');
const { createWebRuntimeBinding } = require('./computer-web-runtime-binding');
const { personalWebRuntimeConfiguration } = require('./computer-web-runtime-personal');
const { createWebCoordinator } = require('./computer-web-coordinator');
const { createComputerClarifications, normalizeClarification, isTaskStopChoice } = require('./computer-clarification');
const { createWorkbenchAttention } = require('./computer-workbench-attention');
const { showComputerNativeConfirmation } = require('./computer-native-confirmation');
const computerWorkbenchAttention = createWorkbenchAttention({ getWindow: () => mainWindow,
  current: () => !systemScreenLocked && !quitting,
  onFailure: reason => log('Computer workbench attention', reason) });
const computerClarifications = createComputerClarifications({ publish: question => {
  try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('computer:question', question); } catch { /* Owner abort/expiry still revokes the question. */ }
  if (question) computerWorkbenchAttention.present('question', question.ref);
  else computerWorkbenchAttention.clear('question');
} });
const { createComputerActionReviews, actionReviewKey } = require('./computer-action-review');
// Submit evidence for commit-class steps (save/send/submit). It is published on its
// own channel because the review card's public shape is a frozen 9-key contract that
// C3b1 tests pin exactly; evidence must never widen it. At most one review is pending
// at a time, so a single module-scope slot is unambiguous.
let pendingSubmitEvidence = null;
// Resolves a packaged native helper. Module scope on purpose: the deferred readers
// below and the app-host bridge both call it, and a function-local copy would leave
// every one of them throwing ReferenceError at call time.
const helperPath = name => (app.isPackaged
  ? path.join(process.resourcesPath, 'desktop', name)
  : path.join(__dirname, name));
// Submit-evidence readers, keyed by class. `body` reads the bound window's single
// plain text field back as a digest only (see windows-submit-body-read.ps1 for the
// control-class allowlist and the mask gates). `destination` stays absent: there is
// no read-back source for a third-party application's own save path.
// Declared at module scope so the main-process flow fixtures can replace it; with no
// reader for a class the collector returns synchronously and adds no microtask.
const submitEvidenceReads = Object.freeze({
  body: (scope, { signal }) => (scope ? readWindowsSubmitBody({
    root: scope.root, identity: scope.identity, expiresAtMs: scope.expiresAtMs, signal,
  }, { scriptPath: helperPath('windows-submit-body-read.ps1') }) : null),
});
const computerActionReviews = createComputerActionReviews({ publish: review => {
  // Read-only companion; the native dialog is the only approval entry. Do not
  // raise the whole workbench or steal the target field's focus for this card.
  if (!review) computerWorkbenchAttention.clear('review');
  try { if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('computer:action-review', review);
    mainWindow.webContents.send('computer:action-review-evidence', review ? pendingSubmitEvidence : null);
  } } catch { /* Original deadline/abort still revoke it. */ }
} });
const { createComputerTaskTelemetry } = require('./computer-task-telemetry');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const { readWindowAppIdentity, sameAppIdentity } = require('./windows-app-identity');
const { readInstalledApps } = require('./windows-installed-apps');
const { readWindowLease } = require('./windows-window-lease');
const { createComputerWindowLease, frameKey, windowKey } = require('./computer-window-lease');
const { createComputerTextFlow } = require('./computer-text-flow');
const { createComputerTextOpenWorkflow } = require('./computer-text-open-workflow');
const { createComputerOwnedDraftHost } = require('./computer-owned-draft-host');
const { registerComputerOwnedDraftIpc } = require('./computer-owned-draft-ipc');
const { createComputerOwnedDraftTransport } = require('./computer-owned-draft-transport');
const { writeWindowsOwnedText } = require('./windows-owned-text-write');
const { inspectWindowsTextDestination } = require('./windows-text-destination');
const { createComputerBrowserWorkflow } = require('./computer-browser-workflow');
const { createComputerBrowserIsolation } = require('./computer-browser-isolation');
const { getComputerBrowserObservationDiagnostics } = require('./computer-browser-observation');
const { getWindowsResourceHostDiagnostics } = require('./windows-resource-host');
const { readWindowsDocument } = require('./windows-document-read');
const { readWindowsSubmitBody } = require('./windows-submit-body-read');
const { classifyCommit, collectSubmitEvidence, submitEvidenceBinding, submitEvidenceSummary } = require('./computer-submit-evidence');
const { selectSubmitAdapter, adapterCapability } = require('./computer-submit-adapters');
const { resolveOwnedPopupCaptureMapping } = require('./computer-popup-capture');
const computerAuthorization = require('./computer-authorization-policy');
const { runWindowsAppHost } = require('./windows-app-host');
const { createComputerOverlay } = require('./computer-overlay');
const { watchOverlayTarget, getOverlayWatchDiagnostics } = require('./windows-overlay-watch');
const { createComputerTaskPreview } = require('./computer-task-preview');
// 首帧取景要求目标窗口在前台；用户常在看工作台，给它一个"请切过去"的宽限窗口而不是瞬间失败。
const FIRST_FRAME_WAIT_MS = 20000;
// 任务进行中：目标窗口被拖动/移动/切到后台时，自动暂停并重新锁定（重拍）的宽限时间。
const LEASE_AUTO_RELOCK_WAIT_MS = 60000;
// 自动重锁时「目标暂时不在前台」的重试节奏与总预算：拖窗、置前被系统拒绝都是几百毫秒到几秒的事。
// 真机 run 15672c0c4939 里 0 步任务只因一次 target_not_foreground 就被判死整轮（task_cancel
// reason=lease_refresh_rejected），所以这里先有界重试置前；预算用完仍不在前台就转成暂停，把窗口交给用户。
const LEASE_FOREGROUND_RETRY_MS = 400;
// 这些失败都是「窗口一时不在前台 / 画面一时取不到」，把窗口拖回来就能继续；身份变化、显示器变化、
// 授权过期、弹窗因果这些不在这里，它们的语义仍是直接 break + reject。
const LEASE_TRANSIENT_FOREGROUND_REASONS = new Set(['target_not_foreground', 'target_not_visible',
  'target_focus_denied', 'rejected', 'timeout', 'focus_unknown', 'target_changed', 'target_geometry_changed',
  'capture_failed', 'mapping_failed', 'busy']);
const LEASE_FOREGROUND_RETRY_BUDGET_MS = 15000;
// 核验已经发出的输入时窗口被拖走：宽限只给 6 秒（比自动重锁的 15 秒短，用户当场就能把窗口拖回来），
// 而且只认「前台一时不在」这三类原因。抓帧失败、busy、mapping_failed 不是把窗口拖回来就能解决的，
// 它们照旧按原路停止——宽限不是万能重试。
const LEASE_VERIFY_FOREGROUND_BUDGET_MS = 6000;
const LEASE_VERIFY_FOREGROUND_REASONS = new Set(['target_not_foreground', 'target_focus_denied', 'focus_unknown']);
// 准备阶段置前的「暂停等待」预算与节奏：真机日志 04:43:39.697 attempt=1 → 04:43:42.340 放弃，三次
// 250ms 的快速重试在 2.6 秒内用完，而人还在拖窗口——快速重试对「人还没停手」无效。重试用完之后不再
// 判死任务，而是发布暂停、按这个节奏继续重新定位置前，直到窗口停下来、预算用完，或者用户点了
// 「继续」/「停止」。等待期间不发出任何输入。
const COMPUTER_STARTUP_SETTLE_BUDGET_MS = 20000;
const COMPUTER_STARTUP_SETTLE_INTERVAL_MS = 400;
const { ACTION_LABELS, createComputerAssistProgress, computerProgressSession, waitForComputerState, readComputerAssistStatus } = require('./computer-assist-progress');
const { createComputerGoalEvidence } = require('./computer-goal-evidence');
const { resolveCaptureMapping, resolveClientCropRect } = require('./computer-geometry');
const { buildGeometryDiagnostics, describeGeometryDiagnostics } = require('./computer-geometry-diagnostics');
const { encodeComputerObservation, normalizeDisplayFingerprint, sameDisplayFingerprint } = require('./computer-observation');
const { encodeComputerZoom } = require('./computer-zoom');
const { mapComputerInputAction } = require('./computer-action');
const { createComputerTargetBinding, describeComputerTargetDrift, sameClientDipSize, resolveNativeDisplayId, sameRect, sameWindowTitle } = require('./computer-window-target');
const { classifyComputerTarget, computerTargetRiskReason, isUnlabelledEditTarget, requiresComputerActionConfirmation } = require('./computer-assist-policy');
const { createComputerNotifier, notificationForStatus, CLEAR_STATUSES } = require('./computer-notify');
const { isWindowControlPoint, pointerIssuedDiagnostic, observationFailureDiagnostic } = require('./computer-pointer-safety');
const { formatComputerDiagnostic, nativeHitDiagnostic, normalizeNativeTextDiagnostic, normalizeNativeTargetDiagnostic } = require('./computer-diagnostics');
const { createComputerFieldScopes, ordinaryFieldAction, searchFieldEnterRefusal, nativeFieldScope, nativeField, logicalFocusProof, restoredTextFocusProof } = require('./computer-field-scopes');
const { formatComputerStepAudit } = require('./computer-audit');
const computerOcr = require('./computer-ocr');
const { developmentSignature, inspectSignature } = require('./build-signature');

// 只读 PE 头判断有没有嵌入签名；判断一次就缓存，界面每次读状态时不重复开文件。
let appBuildSignatureCache = null;
function appBuildSignature() {
  if (!appBuildSignatureCache) {
    appBuildSignatureCache = app.isPackaged === true
      ? inspectSignature(process.execPath)
      : developmentSignature();
  }
  return appBuildSignatureCache;
}
const { computerStepOutcome } = require('./computer-step-outcome');
const { createUiaSnapshotStore } = require('./uia-snapshot-store');
const { createDesktopToolTargetStore, filterSourcesToDisplay } = require('./desktop-tool-targets');
const { resolveDesktopToolDeadline } = require('./tool-request-deadline');
const {
  executeDesktopToolRequest,
  normalizeDesktopToolRequest,
  publicReadOnlySnapshot,
} = require('./tool-dispatcher');
const {
  activeDataLocationPath,
  copyDataDirectory,
  recoverInterruptedDataMigration,
  readActiveDataLocation,
  validateDataLocation,
} = require('./data-location');
const {
  dshApprovalDialogOptions,
  normalizeDshApprovalRequest,
  shouldApproveDshRequest,
} = require('./dsh-approval');
const { getPetActivity, normalizePetActivity, normalizePetEmotion } = require('./pet-state');
const { createPetDragSession, updatePetDragSession } = require('./pet-drag');
const { PET_BASE_WIDTH, getPetMenuBounds } = require('./pet-menu-layout');
const { restorePendingWindows } = require('./screen-window-recovery');
const { PET_HOST, PET_SCHEME, petAssetContentType, resolvePetAssetPath } = require('./pet-assets');
const {
  DEFAULT_PREFERENCES,
  petWindowBounds,
  readPreferences,
  selectPetDisplay,
  writePreferences,
} = require('./preferences');
const { createComputerTaskApps } = require('./computer-task-apps');
const { resolveEnginePort } = require('./engine-port');
const { createNativeWindowList } = require('./native-window-list');
const { matchesNativeWriteApp } = require('./native-write-apps');

const dailyRelease = require('./daily-release').dailyReleaseState();
const APP_ID = dailyRelease?.appId || 'cn.whalebuddy.desktop';
const PORT = dailyRelease?.port ?? resolveEnginePort(process.env.WHALE_ENGINE_PORT);
const HOST = '127.0.0.1';
const BASE_URL = `http://${HOST}:${PORT}`;
const PET_URL = `${PET_SCHEME}//${PET_HOST}/pet.html`;
const PET_UI_ROOT = path.resolve(__dirname, '..', 'ui');
const ISOLATED_TEST_PROFILE = process.env.WHALE_ISOLATED_TEST_PROFILE === '1';
const PERSONAL_WEB_RUNTIME_CONFIG = personalWebRuntimeConfiguration({ isPackaged: app.isPackaged,
  args: process.argv, environment: process.env });
// G3: the synthetic business test mode reports the 'personal-web' variant to the runtime configuration
// (which only recognises that exact value) and marks itself separately, so it still gets its own profile.
const ISOLATED_TEST_VARIANT = process.env.WHALE_ISOLATED_TEST_SYNTHETIC === '1' ? 'personal-web-synthetic'
  : PERSONAL_WEB_RUNTIME_CONFIG.mode === 'personal-test' ? 'personal-web'
  : process.env.WHALE_ISOLATED_TEST_VARIANT === 'gpu-sandbox-diagnostic'
  ? 'gpu-sandbox-diagnostic'
  : 'baseline';
const isolatedEarlyProcessEvents = [];

if (ISOLATED_TEST_PROFILE) {
  // Keep manual source testing away from the installed app's credentials and data.
  const profileName = ISOLATED_TEST_VARIANT === 'baseline'
    ? 'WhaleBuddy-Isolated-Test-Profile-Baseline'
    : ISOLATED_TEST_VARIANT === 'personal-web' ? 'WhaleBuddy-Isolated-Test-Profile-PersonalWeb'
      : ISOLATED_TEST_VARIANT === 'personal-web-synthetic' ? 'WhaleBuddy-Isolated-Test-Profile-PersonalWebSynthetic'
        : 'WhaleBuddy-Isolated-Test-Profile-GpuSandbox';
  app.setPath('userData', path.resolve(__dirname, '..', '..', profileName));
}

protocol.registerSchemesAsPrivileged([{
  scheme: PET_SCHEME.slice(0, -1),
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}]);

// Chromium memory-diet switches & optional GPU-off low-memory boot (must run before app.whenReady).
try {
  app?.commandLine?.appendSwitch?.('js-flags', '--max-old-space-size=192');
  app?.commandLine?.appendSwitch?.('disable-gpu-shader-disk-cache');
} catch { /* mocked or restricted app harness */ }

const bootLowMemoryModeActive = (() => {
  if (ISOLATED_TEST_VARIANT === 'gpu-sandbox-diagnostic') return false;
  let wanted = process.env.NOOKI_LOW_MEMORY_MODE === '1';
  if (!wanted && typeof app?.getPath === 'function') {
    try {
      let userDataRoot = app.getPath('userData');
      if (!ISOLATED_TEST_PROFILE && !dailyRelease) {
        const legacyUserDataRoot = path.join(app.getPath('appData'), '鲸鱼娘工作台');
        const curHasData = fs.existsSync(activeDataLocationPath(userDataRoot))
          || fs.existsSync(path.join(userDataRoot, '鲸鱼娘工作台'));
        const legacyHasData = legacyUserDataRoot !== userDataRoot
          && (fs.existsSync(activeDataLocationPath(legacyUserDataRoot))
            || fs.existsSync(path.join(legacyUserDataRoot, '鲸鱼娘工作台')));
        if (!curHasData && legacyHasData) userDataRoot = legacyUserDataRoot;
      }
      const storedLoc = readActiveDataLocation(
        activeDataLocationPath(userDataRoot),
        path.join(userDataRoot, '鲸鱼娘工作台'),
      );
      const bootPrefsPath = path.join(storedLoc.directory, 'preferences.json');
      if (fs.existsSync(bootPrefsPath)) {
        const parsed = JSON.parse(fs.readFileSync(bootPrefsPath, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.lowMemoryMode === true) {
          wanted = true;
        }
      }
    } catch { /* fall back to default GPU mode */ }
  }
  if (wanted) {
    try { app?.disableHardwareAcceleration?.(); } catch { /* ignore */ }
  }
  return wanted;
})();

const gotLock = app.requestSingleInstanceLock();

let mainWindow;
let petWindow;
let petMenuOpen = false;
let petMenuSide = 'right';
let petMenuOverlay = false;
let ignorePetMoveReactionUntil = 0;
let tray;
let backend;
let backendReady = false;
// C3 lifecycle rehearsal is intentionally unreachable in normal product startup.
// It does not expose an IPC route, Agent capability, configuration, or model.
const LOCAL_AGENT_LIFECYCLE_ENABLED = false;
const LOCAL_AGENT_NATIVE_AUDIT_HOST_ENABLED = false;
let localAgentAuditHost = null;
let localAgentLifecycle = null;
let localAgentBoundWindow = null;
let localAgentBoundBackend = null;
let localAgentLifecycleBlocked = false;
let backendQqEnabled = null;
let backendReadySince = 0;
let backendError = '';
let backendLaunchFailed = null;
let quitting = false;
let allowQuit = false;
let quitStopping = false;
let appToken = '';
let appDataDir = '';
let dataLocationPointerPath = '';
let appLog;
const appLogSink = createBufferedLogSink((line) => {
  if (typeof appLog !== 'string' || !appLog) return;
  try { fs.appendFileSync(appLog, line, 'utf8'); } catch { /* app should still open without logs */ }
});
const finishStartupLogs = appLogSink.begin();
let backendStartPromise;
let backendRestartPromise;
let dataMigrationInProgress = false;
let backendRecoveryTimer = null;
let backendExitExpected = null;
const backendRecoveryPolicy = createBackendRecoveryPolicy();
let approvalPumpRunning = false;
let desktopToolPumpRunning = false;
const approvalPumpRecovery = createPumpRecovery({
  shouldStop: () => quitting,
  onRetry: ({ attempt, delayMs, error }) => log(
    'DSH approval pump will retry', `attempt=${attempt}; delay=${delayMs}ms; ${error?.message || 'unknown error'}`,
  ),
});
const desktopToolPumpRecovery = createPumpRecovery({
  shouldStop: () => quitting,
  onRetry: ({ attempt, delayMs, error }) => log(
    'Desktop tool pump will retry', `attempt=${attempt}; delay=${delayMs}ms; ${error?.message || 'unknown error'}`,
  ),
});
let petClickThrough = false;
let petClickThroughShortcutRegistered = false;
let activePetDragSession = null;
let petActivity = 'idle';
let petEmotion = 'neutral';
let petActivityTimer;
let petSpeechActive = false;
let petExpressionExpiryTimer;
let petExpressionRequestTimer;
let petExpressionContextId = null;
const petExpressionGate = createExpressionGate();
let lastPetMouthUpdate = 0;
let preferences = { ...DEFAULT_PREFERENCES };
let preferencesPath = '';
const activeAttachmentUploads = new Map();
let activeScreenCapture = null;
let screenCaptureExpiryTimer = null;
let screenCaptureInProgress = false;
let screenCaptureEpoch = 0;
// 原生窗口枚举常驻 worker（windows-window-list.ps1 -Server）的惰性单例：第一次取 deps.nativeWindowList 才 spawn。
let nativeWindowListLazy = null;
// 有的窗口（微信 4.x 这类硬件渲染应用，本机整机实测所有窗口都如此）窗口缩略图恒为 0×0，
// 而 desktopCapturer 每帧都要等 WGC 首帧 5 秒超时才返回，白等之后仍要走「屏幕截图 +
// 按窗口矩形裁剪」兜底。记住"这个源取不到缩略图"，下一帧直接不请求缩略图渲染。
const computerEmptyThumbSources = new Map();
let activeScreenAssistRun = null;
let screenAnalysisRequestInProgress = false;
let activeComputerAssist = null;
let activeComputerWebTask = null;
const computerBrowserIsolation = createComputerBrowserIsolation({
  fromPartition: (partition, options) => session.fromPartition(partition, options),
  createWindow: options => new BrowserWindow(options),
});
const computerTaskPreview = createComputerTaskPreview({ publish: payload => {
  try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('computer:task-preview', payload); }
  catch { /* renderer gone; main lease still clears on expiry */ }
} });
const computerOverlay = createComputerOverlay({
  createWindow: options => new BrowserWindow(options),
  toDipRect: rect => screen.screenToDipRect(null, rect),
  toPhysicalRect: rect => screen.dipToScreenRect(null, rect),
  workArea: physical => screen.getDisplayMatching(screen.screenToDipRect(null, physical)).workArea,
  log, // 高亮框布局被拒时把具体是哪一条判据写进 desktop.log（只有一句 overlay_layout_invalid 排查全靠猜）。
  watchTarget: (binding, deadline, handlers) => watchOverlayTarget(binding, deadline, { ...handlers,
    scriptPath: app.isPackaged ? path.join(process.resourcesPath, 'desktop', 'windows-overlay-watch.ps1')
      : path.join(__dirname, 'windows-overlay-watch.ps1') }),
  onUnavailable: () => { computerTaskPreview.clear(); if (activeComputerAssist && !activeComputerAssist.cancelled)
    void pauseComputerAssist('decoration_unavailable'); },
  onTargetChanged: native => {
    computerTaskPreview.clear();
    // Our own question/review intentionally changes foreground. Do not let the
    // decoration watcher pause and invalidate that same outstanding tool. Only
    // this healthy, unchanged-geometry focus loss is ignored; lock/death/moves
    // still take their normal safety path and every answer gets a fresh recheck.
    if (activeComputerAssist && (activeComputerAssist.questionWait || activeComputerAssist.reviewWait)
        && native.alive && native.visible && !native.locked && !native.foreground
        && native.dpi === activeComputerAssist.binding?.dpi
        && sameRect(native.windowRect, activeComputerAssist.binding?.windowRect)
        && sameRect(native.clientRect, activeComputerAssist.binding?.clientRect)) return;
    if (activeComputerAssist && computerNativeDialogDepth === 0 && !activeComputerAssist.cancelled
        && ['active', 'limit_reached'].includes(activeComputerAssist.session.get().status)) {
      if (activeComputerAssist.windowLease && !native.locked) {
        // The strict decoration watcher may call a changed title "dead". The
        // independent lifetime watcher decides whether the original HWND died.
        void refreshComputerWindowLease(activeComputerAssist);
      }
      else if (native.locked || !native.alive) void cancelComputerAssist('target_unavailable');
      else void pauseComputerAssist('target_visual_changed');
    }
  },
});
const computerAssistProgress = createComputerAssistProgress();
const computerTaskTelemetry = createComputerTaskTelemetry();
const computerEntryTelemetry = createComputerTaskTelemetry({ kind: 'entry' });
let activeComputerTargetCapture = null;
let computerTargetCaptureExpiryTimer = null;
let activeWindowsInputChild = null;
let computerSelectableWindows = new Map();
let computerSelectableWindowsExpiresAtMs = 0;
let computerNativeDialogDepth = 0;
let computerStartupFocusInProgress = false;
// 准备阶段「位置变了，先等一下」的唯一等待对象：同一时刻只允许一个，「继续」和「停止」都要作用到它。
let activeComputerStartupWait = null;
let systemScreenLocked = false;
const windowsToRestoreAfterUnlock = new Set();
const ownedDraftModelTransport = createComputerOwnedDraftTransport({ getBackend: () => {
  if (!backendReady || !appToken || !backend || hasExited(backend)) throw Error('unavailable');
  return { origin: BASE_URL, token: appToken, epoch: String(backend.pid) };
} });
// One MAIN host for local and explicitly authorized model draft tasks.
// No automatic runtime discovery; a local maintenance baseline cannot enable production.
const computerSemanticCurrent = () => process.platform === 'win32' && !systemScreenLocked && !quitting && !dataMigrationInProgress
  && preferences.computerTaskRoutingEnabled === true && mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible();
const computerSemanticRuntime = createWebRuntimeBinding({ ...PERSONAL_WEB_RUNTIME_CONFIG, current: computerSemanticCurrent });
const computerOwnedDraftHost = createComputerOwnedDraftHost({
  trusted: isTrustedMainFrame,
  available: () => !quitting && !systemScreenLocked && !dataMigrationInProgress
    && Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
  busy: () => Boolean(computerNativeDialogDepth || activeComputerAssist || activeComputerWebTask
    || computerV2Entry.isBusy() || activeScreenAssistRun || screenAnalysisRequestInProgress
    || screenCaptureInProgress || uiaActionInProgress || uiaScanInProgress || activeComputerTargetCapture?.starting),
  getModelRecipient: options => ownedDraftModelTransport.recipient(options),
  callModel: (request, options) => ownedDraftModelTransport.call(request, options),
  modelBusy: () => ownedDraftModelTransport.isBusy(),
  confirmModel: async (proposal, { signal }) => {
    if (signal.aborted || proposal.operation !== 'model-owned-draft') return false;
    computerNativeDialogDepth++;
    try {
      const answer = await dialog.showMessageBox(mainWindow, { signal, type: 'warning',
        title: '授权本次 AI 文稿回传', message: '允许发送本次任务和当前完整草稿给固定模型？',
        detail: `任务：${proposal.task}\n接收方：${proposal.recipient.recipient}\n模型：${proposal.recipient.model}\n配置摘要：${proposal.recipient.revision}\n当前草稿版本 ${proposal.draft.version}，${proposal.draft.utf8Bytes} 字节。\n完整当前正文：\n${proposal.draft.text}\n原任务最多 ${proposal.maxSteps} 步，剩余 ${proposal.remainingSteps} 步；单轮最多30秒，单段280字符（UTF-16单位）。\n仅回传任务和草稿，不读屏、不操作电脑、不写聊天历史或记忆。用户输入会停止生成，已发往服务商的内容无法撤回。保存必须另外核对正文、选址并确认，不自动保存。`,
        buttons: ['允许本次回传并生成', '取消'], defaultId: 1, cancelId: 1 });
      return !signal.aborted && Date.now() < proposal.expiresAtMs && answer.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  confirm: async ({ maxSteps, expiresAtMs, taskExpiresAtMs, signal, mode, task, recipient }) => {
    computerNativeDialogDepth++;
    try {
      const answer = await dialog.showMessageBox(mainWindow, { signal, type: 'warning',
        title: mode === 'model' ? '创建本次 AI 文稿任务' : '创建本次本地临时草稿', message: '创建一份仅在当前任务有效期内存在的空白草稿？',
        detail: `原任务上限：${maxSteps} 步，剩余 ${Math.max(0, Math.ceil((taskExpiresAtMs - Date.now()) / 1000))} 秒。创建占一步，人工编辑不扣步骤；另存新文本须独立确认并再占一步。\n本次仅本机预览和编辑，不调用模型，不读取屏幕，不写聊天历史或长期记忆。\n正文最多 64 KiB UTF-8，人工提交最多 127 次。没有自动保存；结束、到期、关闭/隐藏工作台或锁屏会清空内存，已保存文件不会被删除。\n本确认最多等待 ${Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000))} 秒。`,
        ...(mode === 'model' ? { detail: `任务：${task}\n接收方：${recipient.recipient}\n模型：${recipient.model}\n最多 ${maxSteps} 步，剩余 ${Math.max(0, Math.ceil((taskExpiresAtMs - Date.now()) / 1000))} 秒。创建占一步，预留一步供人工确认另存。\n本次先创建空白内存草稿，下一次独立确认才允许把任务及草稿回传模型；不读取屏幕、不操作外部窗口、不写聊天历史或记忆。正文64KiB，结束/到期/隐藏/锁屏清空，没有自动保存。` } : {}),
        buttons: ['创建临时草稿', '取消'], defaultId: 1, cancelId: 1 });
      return answer.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  selectDestination: async ({ signal, expiresAtMs }) => {
    if (signal.aborted || Date.now() >= expiresAtMs) return null;
    computerNativeDialogDepth++;
    try {
      const answer = await dialog.showSaveDialog(mainWindow, { title: '选择新文本位置（本次仅检查，不保存）',
        buttonLabel: '选择检查位置', defaultPath: '鲸鱼娘草稿.txt', filters: [{ name: '新文本文件', extensions: ['txt'] }] });
      // The native picker cannot be forcibly closed. Keep depth until it settles,
      // discard late selection and never call a filesystem publication API.
      return !signal.aborted && Date.now() < expiresAtMs && !answer.canceled && answer.filePath ? answer.filePath : null;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  inspectDestination: args => inspectWindowsTextDestination(args, { scriptPath: helperPath('windows-text-destination.ps1') }),
  confirmSave: async ({ path: destination, draft, signal, expiresAtMs }) => {
    if (signal.aborted || Date.now() >= expiresAtMs) return false;
    computerNativeDialogDepth++;
    try {
      const answer = await dialog.showMessageBox(mainWindow, { signal, type: 'warning',
        title: '确认文稿检查（不保存文件）', message: '已核对聊天草稿区中的完整正文和位置？',
        detail: `位置：${destination}\n正文版本：${draft.version}；UTF-8：${draft.utf8Bytes} 字节。\n摘要：${draft.textSha256}\n完整正文在聊天草稿区的只读核对框，可滚动查看；若尚未核对请取消。\n本次只重新检查新文件位置和正文，绝不写入或覆盖文件，不向模型回传。检查后不保留写入授权。`,
        buttons: ['确认本次检查（不保存）', '取消'], defaultId: 1, cancelId: 1 });
      return !signal.aborted && Date.now() < expiresAtMs && answer.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  selectWriteDestination: async ({ signal, expiresAtMs }) => {
    if (signal.aborted || Date.now() >= expiresAtMs) return null;
    computerNativeDialogDepth++;
    try {
      const answer = await dialog.showSaveDialog(mainWindow, { title: '另存为新的本地文本（选址后还需确认写入）',
        buttonLabel: '选择新文件位置', defaultPath: '鲸鱼娘草稿.txt', filters: [{ name: '新文本文件', extensions: ['txt'] }] });
      return !signal.aborted && Date.now() < expiresAtMs && !answer.canceled && answer.filePath ? answer.filePath : null;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  confirmWrite: async ({ path: destination, draft, signal, expiresAtMs, operation, writesFile, overwrite }) => {
    if (operation !== 'publish-new-owned-text' || writesFile !== true || overwrite !== false || signal.aborted || Date.now() >= expiresAtMs) return false;
    computerNativeDialogDepth++;
    try {
      const answer = await dialog.showMessageBox(mainWindow, { signal, type: 'warning', title: '确认写入新的文本文件',
        message: '将已核对的完整草稿保存到所选新文件？这次会真正写盘。',
        detail: `位置：${destination}\n正文版本：${draft.version}；UTF-8：${draft.utf8Bytes} 字节。\n摘要：${draft.textSha256}\n完整正文在聊天区只读核对框；如未核对请取消。只新建，不覆盖已有文件，保存计一步；原任务/本次核对到期就停止。\n保存会在该目录创建至多 64 KiB 明文临时稿。取消、崩溃或强制终止可能留下临时稿或已经保存的文件；结果不确定时请自行核对，不会自动重试或删除。\n本次不调用模型、不写聊天历史或记忆。结束任务只清空内存，不删除文件。`,
        buttons: ['确认写入新文件', '取消'], defaultId: 1, cancelId: 1 });
      return !signal.aborted && Date.now() < expiresAtMs && answer.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  write: args => {
    computerNativeDialogDepth++; let started = false, released = false;
    const release = () => { if (!released) { released = true; computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); } };
    try {
      return Promise.resolve(writeWindowsOwnedText(args, { scriptPath: helperPath('windows-owned-text-write.ps1'),
        onStarted: () => { started = true; }, onSettled: release })).finally(() => { if (!started) release(); });
    } catch (error) { release(); throw error; }
  },
  publish: payload => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('computer:owned-draft-state', payload);
    if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
  },
});
// R3e3b: trusted build baseline only; local maintenance approval is NOT production
// provisioning. No env/settings/cache/path discovery or implicit SDK startup.
// G3：自有合成业务**测试入口**。启用必须**同时**满足：隔离测试 profile + 显式启动参数 + 夹具清单
// 文件合法（端口/证书/固定 host 与路径）。合同是**常量**（不接受任何外部传入 URL）；DNS pin 只映射到
// 127.0.0.1；临时证书只进本进程 TLS 工厂（0 系统证书库写入）。**生产启动路径下恒不启用。**

// 电脑任务启动 / 应用族（批次 4 第十五刀）：网页打开、本地文本打开、授权任务执行、双应用初始化与切换
// 五段已整段搬进 desktop/computer-task-apps.js，main.js 只留这段注入块。
// 位置是刻意的：整段落在所有测试 vm 切片段之外 —— 那些切片靠源码文本锚点定位（scripts/test-slice.cjs）。
// 而且必须早于下方那处 computerV2Entry 的构造：那里把 openTextResource / openWebResource / execute 三个名字
// 当值传进去，而 const 解构没有函数声明那样的提升，留在原定义处会在加载期直接 ReferenceError。
// ⚠️ 这段注释里刻意不写任何「声明原文」（像 async function 名字( 这种）：测试就是拿那种文本当锚点，
// 注释里再出现一次，切片会从注释里开始、切出半截代码（第十四刀当场红过）。
// 依赖全部惰性 getter：createComputerTaskApps 被调用时一个都不取值，取值发生在函数真正运行时。
// 段内会赋值的 3 个状态仍只有 main.js 模块作用域这一份（单一所有权），所以成对提供 setter；其余 48 个只读。
const {
  initializeComputerTaskApplications,
  openComputerWebPage,
  openLocalComputerText,
  startAuthorizedComputerTask,
  switchComputerApplication,
} = createComputerTaskApps({
  get activeComputerTargetCapture() { return activeComputerTargetCapture; },
  set activeComputerTargetCapture(value) { activeComputerTargetCapture = value; },
  get activeComputerWebTask() { return activeComputerWebTask; },
  set activeComputerWebTask(value) { activeComputerWebTask = value; },
  get computerNativeDialogDepth() { return computerNativeDialogDepth; },
  set computerNativeDialogDepth(value) { computerNativeDialogDepth = value; },
  get FIRST_FRAME_WAIT_MS() { return FIRST_FRAME_WAIT_MS; },
  get activeComputerAssist() { return activeComputerAssist; },
  get app() { return app; },
  get cancelComputerAssist() { return cancelComputerAssist; },
  get captureComputerWindowObservation() { return captureComputerWindowObservation; },
  get classifyComputerTarget() { return classifyComputerTarget; },
  get clearActiveComputerTargetCapture() { return clearActiveComputerTargetCapture; },
  get computerAppHost() { return computerAppHost; },
  get computerBrowserIsolation() { return computerBrowserIsolation; },
  get computerOverlay() { return computerOverlay; },
  get computerTaskPreview() { return computerTaskPreview; },
  get computerV2Entry() { return computerV2Entry; },
  get createComputerBrowserWorkflow() { return createComputerBrowserWorkflow; },
  get createComputerResourceLifecycle() { return createComputerResourceLifecycle; },
  get createComputerResumeWait() { return createComputerResumeWait; },
  get createComputerTextFlow() { return createComputerTextFlow; },
  get createComputerTextOpenWorkflow() { return createComputerTextOpenWorkflow; },
  get createComputerWindowLease() { return createComputerWindowLease; },
  get crypto() { return crypto; },
  get desktopToolSnapshots() { return desktopToolSnapshots; },
  get dialog() { return dialog; },
  get encodeComputerObservation() { return encodeComputerObservation; },
  get findBlockedWindowSource() { return findBlockedWindowSource; },
  get helperPath() { return helperPath; },
  get inspectComputerTargetBinding() { return inspectComputerTargetBinding; },
  get log() { return log; },
  get mainWindow() { return mainWindow; },
  get Menu() { return Menu; },
  get nativeImage() { return nativeImage; },
  get parseWindowSourceHandle() { return parseWindowSourceHandle; },
  get path() { return path; },
  get pauseComputerAssist() { return pauseComputerAssist; },
  get preferences() { return preferences; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get publishComputerTaskPreview() { return publishComputerTaskPreview; },
  get quitting() { return quitting; },
  get readWindowAppIdentity() { return readWindowAppIdentity; },
  get readWindowLease() { return readWindowLease; },
  get readWindowsDocument() { return readWindowsDocument; },
  get recordComputerTextObservation() { return recordComputerTextObservation; },
  get requestApi() { return requestApi; },
  get sameAppIdentity() { return sameAppIdentity; },
  get sameWindowTitle() { return sameWindowTitle; },
  get startComputerAssist() { return startComputerAssist; },
  get stopComputerSessionForSafety() { return stopComputerSessionForSafety; },
  get systemScreenLocked() { return systemScreenLocked; },
  get waitForComputerState() { return waitForComputerState; },
  get watchComputerApplicationLease() { return watchComputerApplicationLease; },
  get windowKey() { return windowKey; },
});
// 电脑协助观测与状态发布族五个函数（状态发布 / 应用租约观察 / 准备期续等 / 输入已发出 / 输入后延时观察）
// 已整段搬进 desktop/computer-assist-observe.js（批次 4 第二十二刀），工厂 createComputerAssistObserve 在文件头导入。
// 25 个自由标识符全部惰性注入：工厂创建时一个都不取值 —— activeComputerAssist 是主进程运行时的单任务槽，
// 取值那一刻就会把「现在这一轮是谁」拍死；mainWindow / tray / petWindow 同理。
// 段内没有一处对注入名赋值（只有对对象的成员调用，像 computerTaskPreview.clear()），所以 25 个全是 getter，
// getter + setter 0 对，只写 0 个。五段之间只有一处互调（延时观察里那处发布暂停状态），模块内部直接调函数名。
// 注入块刻意留在这里（合成夹具那几行声明之前），不是原位：computerV2Entry 与授权宿主两处构造在加载期把
// 状态发布当值塞进 deps 对象（publish: ……），而 const 解构没有函数声明那样的提升 —— 留在原位，那两处会在
// 加载期先读到未初始化的绑定，直接 ReferenceError（第十五刀同型）。
// 同时本块整体落在所有测试 vm 切片段之外：上锚点是上面那个注入块的结尾，下锚点是合成夹具的声明，
// 被引用的 25 个名字全部在更早处声明或本身就是函数声明，加载期引用 0 处，没有 TDZ 窗口。
// ⚠️ 本注释刻意不写任何声明原文（像 function 名字( 这种）：测试拿那种文本当切片锚点，重复出现会切出半截代码。
const {
  publishComputerAssistStatus,
  observeComputerApplicationLease,
  waitForPreparationResume,
  computerStepInputIssued,
  deferComputerPostInputObservation,
} = createComputerAssistObserve({
  get STEP_ROLLBACK_ISSUED_STATUSES() { return STEP_ROLLBACK_ISSUED_STATUSES; },
  get activeComputerAssist() { return activeComputerAssist; },
  get activeComputerWebTask() { return activeComputerWebTask; },
  get buildTrayMenu() { return buildTrayMenu; },
  get cancelComputerAssist() { return cancelComputerAssist; },
  get computerAssistProgress() { return computerAssistProgress; },
  get computerNativeDialogDepth() { return computerNativeDialogDepth; },
  get computerOverlay() { return computerOverlay; },
  get computerProgressSession() { return computerProgressSession; },
  get computerTaskPreview() { return computerTaskPreview; },
  get computerV2Entry() { return computerV2Entry; },
  get desktopToolSnapshots() { return desktopToolSnapshots; },
  get log() { return log; },
  get logComputerDiagnostic() { return logComputerDiagnostic; },
  get mainWindow() { return mainWindow; },
  get pauseComputerAssist() { return pauseComputerAssist; },
  get petWindow() { return petWindow; },
  get quitting() { return quitting; },
  get recoverLostComputerWindow() { return recoverLostComputerWindow; },
  get refreshComputerWindowLease() { return refreshComputerWindowLease; },
  get releaseComputerWindowLease() { return releaseComputerWindowLease; },
  get sameRect() { return sameRect; },
  get syncComputerNotification() { return syncComputerNotification; },
  get systemScreenLocked() { return systemScreenLocked; },
  get tray() { return tray; },
});

const syntheticFixtureIndex = process.argv.indexOf('--synthetic-business-fixture');
// Stronger gate than "isolated": the synthetic fixture only arms in its own dedicated variant,
// and additionally requires the explicit flag plus a valid manifest file.
const SYNTHETIC_BUSINESS_REQUESTED = !app.isPackaged && ISOLATED_TEST_PROFILE
  && PERSONAL_WEB_RUNTIME_CONFIG.mode === 'personal-test'
  && ISOLATED_TEST_VARIANT === 'personal-web-synthetic' && syntheticFixtureIndex >= 0;
const syntheticFixture = (() => {
  if (!SYNTHETIC_BUSINESS_REQUESTED) return null;
  try {
    // Tolerate a UTF-8 BOM: PowerShell 5.1 may add one, and JSON.parse would throw on it.
    const raw = require('node:fs').readFileSync(process.argv[syntheticFixtureIndex + 1], 'utf8').replace(/^\uFEFF/, '');
    const manifest = JSON.parse(raw);
    return Number.isSafeInteger(manifest.fixturePort) && manifest.fixturePort > 0 && manifest.fixturePort < 65536
      && Number.isSafeInteger(manifest.fixtureProxyPort) && manifest.fixtureProxyPort > 0 && manifest.fixtureProxyPort < 65536
      && typeof manifest.fixtureCertificate === 'string' && manifest.fixtureCertificate.includes('BEGIN CERTIFICATE')
      && manifest.fixtureHost === 'example.com' && manifest.fixturePath === '/synthetic/order' ? manifest : null;
  } catch { return null; }
})();
const SYNTHETIC_BUSINESS_ENABLED = SYNTHETIC_BUSINESS_REQUESTED && syntheticFixture !== null;
// G3 diagnostic (bounded, no secrets): why the owned synthetic business fixture is or is not armed.
log(`Synthetic business fixture: variant=${ISOLATED_TEST_VARIANT} requested=${SYNTHETIC_BUSINESS_REQUESTED} manifest=${syntheticFixture !== null} enabled=${SYNTHETIC_BUSINESS_ENABLED}`);
const computerSemanticHost = createWebTaskHost({
  ...(SYNTHETIC_BUSINESS_ENABLED ? {
    syntheticContract: require('./computer-web-site-contract').createSyntheticContract({
      pageUrl: 'https://example.com/', actionUrl: 'https://example.com/synthetic/order' }),
    // G3 fixture wiring (both transports need it):
    // - resolveHost must return a PUBLIC-looking answer: publicAnswers() rejects loopback/private
    //   addresses, so pinning to 127.0.0.1 here would fail with site_dns_denied (probe does the same).
    // - the owned CONNECT proxy maps only that fixed pin to its own TLS server.
    //   Keep actual loopback proxy peer/port and example.com certificate checks;
    //   never fake a direct socket's remoteAddress to make pin validation pass.
    transactionTransportDependencies: {
      resolveProxy: async () => `PROXY 127.0.0.1:${syntheticFixture.fixtureProxyPort}`, proxyEnvironment: () => ({}),
      resolveHost: async () => [{ address: '1.1.1.1', family: 4 }],
      httpDependencies: { tlsConnect: options => require('node:tls').connect({ ...options, ca: syntheticFixture.fixtureCertificate }) },
    },
  } : {}),
  confirmSiteTransaction: createSiteTransactionConfirmer({
    show: (window, options) => dialog.showMessageBox(window, options), parent: () => mainWindow,
    current: computerSemanticCurrent,
    activity: delta => { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth + delta); },
  }),
  onSiteEvent: value => log(`Web site load: v=${value.v} run=${value.run} step=${value.step} sequence=${value.sequence} phase=${value.phase} stage=${value.stage} code=${value.code || 'none'} resources=${value.resources} nativePending=${value.nativePending} queued=${value.queued}`),
  confirmSite: async (proposal, { signal }) => {
    if (signal.aborted || proposal.operation !== 'web-script-site-session' || proposal.automaticAssets !== 'same-origin-bootstrap-v1'
        || (proposal.input !== false && !(proposal.input === true && proposal.ordinaryInput === true
          && proposal.freezeBeforeInput === true && proposal.networkWrites === false && proposal.maxTextUnits === 280))
        // G3：任务本身可以带"提交"意图（合成业务），但**站点范围同意永远不等于发送授权** ——
        // 精确事务仍有自己独立的一次原生核对（见下方 detail 文案）。这里只接受布尔值，拒绝其他形态。
        || (proposal.submission !== false && !(SYNTHETIC_BUSINESS_ENABLED && proposal.submission === true)) || proposal.modelUpload !== false) return false;
    computerNativeDialogDepth++;
    try {
      const siteOptions = { signal, type: 'warning', title: '本次动态页面加载范围',
        message: '允许在临时浏览器中加载这个站点的受限动态页面？',
        detail: `任务：${proposal.task}\n站点：${proposal.origin}\n入口：${proposal.url}\n原截止：${new Date(proposal.expiresAtMs).toLocaleTimeString()}\n主机会在此范围内自动接纳同源外置JS、CSS和JSON GET，不逐文件提问。最多64次物理请求、4并发、单项2MiB/合计8MiB；GET也可能影响站点服务器，不能保证无副作用。\n不接受查询参数、跨站/CDN、跳转、Cookie或个人登录资料；图片/字体/媒体不加载，页面可能不完整；内联脚本/eval等仍禁止。未知请求、POST、弹窗、下载等会停止，不自动重试。\n只检查动态页面加载，不操作字段、不保存或发送，不回传模型、截图、聊天或记忆。浏览器保持离线，网络仅经主机固定中继；结束即关闭。`,
        buttons: ['允许本次加载', '取消'], defaultId: 1, cancelId: 1, noLink: true };
      if (proposal.ordinaryInput === true) {
        siteOptions.title = '本次动态页面加载与普通字段输入范围';
        siteOptions.message = '允许加载这个公开页面，并在网络冻结后填写本任务的普通字段？';
        siteOptions.detail = `任务：${proposal.task}\n精确页面：${proposal.url}\n原截止：${new Date(proposal.expiresAtMs).toLocaleTimeString()}；最多${proposal.maxSteps}总步数，每次文字最多280 UTF-16单位。\n加载时仅同源JS/CSS/JSON GET，最多64请求、4并发、单项2MiB/合计8MiB；GET本身也可能影响服务器。\n加载排空后网络永久冻结，只编辑临时浏览器中的动态页面普通文本/搜索/多行字段，不读取原字段值。输入会执行页面本身的事件脚本；任何后续自动请求会在出站前阻断并停止，不保存、同步网站、发送或提交。\n不是静态副本草稿，也不是网站写入完成。字段身份/歧义/敏感或密码/验证码等无法核实时不输入。明确普通字段不逐字重复确认；拒绝、不确定不自动重试。\n不使用个人浏览器资料/Cookie、跨站、登录、下载或系统输入；模型回传范围另行告知。结束即关闭临时浏览器，页面内输入不会保留。`;
        siteOptions.buttons = ['允许本任务加载与受限普通输入', '取消'];
        siteOptions.detail += '\n如果原任务明确要求提交且主机支持该业务，拟提交内容会在结束前另开一次集中原生核对。本次加载/输入同意不授权发送；独立事务不解冻页面网络。';
      }
      const answer = await dialog.showMessageBox(mainWindow, siteOptions);
      return !signal.aborted && Date.now() < proposal.expiresAtMs && answer.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  confirmDraft: async (proposal, { signal }) => {
    if (signal.aborted || proposal.operation !== 'web-local-form-draft' || proposal.networkWrites !== false || proposal.submit !== false) return false;
    computerNativeDialogDepth++;
    try {
      const answer = await dialog.showMessageBox(mainWindow, { signal, type: 'warning', title: '本任务仅制作本地表单草稿',
        message: '允许在临时页面副本中填写普通字段？不会同步到网站。',
        detail: `任务：${proposal.task}\n页面：${proposal.url}\n原截止：${new Date(proposal.expiresAtMs).toLocaleTimeString()}\n最多${proposal.maxWrites}次普通字段填写，每次280 UTF-16单位；原任务总步数/期限不增加。\n不读取字段原值，不执行页面脚本，不登录、不提交、不保存或同步网站；关闭临时会话后草稿丢弃。页面依赖脚本的动态表单不支持。\n本次覆盖同页同任务范围内的普通填写，不逐字确认；字段歧义才提问，敏感/密码/验证码/支付字段不开放。模型回传范围另行告知。`,
        buttons: ['允许本任务本地草稿', '取消'], defaultId: 1, cancelId: 1, noLink: true });
      return !signal.aborted && Date.now() < proposal.expiresAtMs && answer.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  driver: computerSemanticRuntime,
  combineReadConsent: true, // Main-owned opt-in; never inferred from a renderer/model boolean.
  browserVisibility: PERSONAL_WEB_RUNTIME_CONFIG.browserVisibility || 'visible',
  onFailure: ({ stage, code, steps, tlsReason, responseReason, httpStatus, questionStatus, readCheck, stageDurations }) => {
    log(`Web task stopped: stage=${stage} code=${code} steps=${steps}${readCheck ? ' readCheck=' + readCheck : ''}${Array.isArray(stageDurations) && stageDurations.length ? ' stageMs=' + stageDurations.map(row => row.stage + ':' + row.durationMs).join(',') : ''}${tlsReason ? ' tlsReason=' + tlsReason : ''}${responseReason ? ' responseReason=' + responseReason : ''}${httpStatus ? ' httpStatus=' + httpStatus : ''}${questionStatus ? ' questionStatus=' + questionStatus : ''}`);
    // R5: surface the per-stage timing in the workspace too. Only stage names and millisecond
    // counts leave the host - never the task, a URL, a page or a credential.
    const timing = Array.isArray(stageDurations) && stageDurations.length
      ? '；分项耗时 ' + stageDurations.map(row => row.stage + ' ' + row.durationMs + 'ms').join('、') : '';
    publishComputerAssistStatus('failed', `任务未完成（${code}）${timing}`, 'stage_timing');
  },
  // Acceptance diagnostic only: what the renderer is actually handed (no task, URL or content).
  onView: value => log(`Web view to renderer: phase=${value.phase} answer=${value.answer} hasAnswerKey=${value.hasAnswerKey}`),
  // R5 approved per-stage timing, now also on success: the performance baseline is collected
  // from ordinary runs. Stage names and millisecond counts only - never task, URL or content.
  onTiming: ({ steps, stageDurations }) => log(`Web task timing: steps=${steps}${Array.isArray(stageDurations) && stageDurations.length ? ' stageMs=' + stageDurations.map(row => row.stage + ':' + row.durationMs).join(',') : ''}`),
  // Read-only system proxy discovery, not a proxy override. Existing transport
  // validates route/environment/DNS/TLS before each approved document request.
  transportDependencies: SYNTHETIC_BUSINESS_ENABLED ? {
    resolveProxy: async () => `PROXY 127.0.0.1:${syntheticFixture.fixtureProxyPort}`, proxyEnvironment: () => ({}),
    resolveHost: async () => [{ address: '1.1.1.1', family: 4 }],
    httpDependencies: { tlsConnect: options => require('node:tls').connect({ ...options, ca: syntheticFixture.fixtureCertificate }) },
  } : { resolveProxy: url => session.defaultSession.resolveProxy(url),
    // Explicit personal-source route only. Normal/installed runtime remains off.
    bingDnsEnabled: PERSONAL_WEB_RUNTIME_CONFIG.mode === 'personal-test',
    bingDirectLeaseEnabled: PERSONAL_WEB_RUNTIME_CONFIG.mode === 'personal-test',
    bingRedirectsEnabled: PERSONAL_WEB_RUNTIME_CONFIG.mode === 'personal-test' },
  clarify: (args, scope) => computerClarifications.ask(args, scope),
  publishView: value => {
    try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('computer:web-task-view', value); }
    catch { /* host cancellation/expiry remains authoritative */ }
  },
  coordinator: createWebCoordinator({ getBackend: () => {
    if (!backendReady || !appToken || !backend || hasExited(backend)) throw Error('unavailable');
    return { origin: BASE_URL, token: appToken, epoch: String(backend.pid) };
  } }),
  confirmModel: async (proposal, { signal }) => {
    if (signal.aborted || proposal.operation !== 'web-semantic-model-upload') return false;
    computerNativeDialogDepth++;
    try {
      const dialogOptions = { signal, type: 'warning', title: '本次浏览器任务回传范围',
        message: proposal.searchResults ? '允许把本次完整Bing搜索词和有限已渲染结果摘要发给这个模型？'
          : proposal.publicContent ? '允许把任务、链接、有限答复和逐页确认的可见正文段落发给这个模型？' : '允许把任务、公开计划、普通链接名称和你主动选择的有限答复发给这个模型？',
        detail: `任务：${proposal.task}\n站点：${proposal.origin}\n接收方：${proposal.recipient}\n模型：${proposal.model}\n配置摘要：${proposal.revision}\n原截止：${new Date(proposal.expiresAtMs).toLocaleTimeString()}；最多 ${proposal.maxRequests} 次模型请求。\n回传普通链接元数据和你在工作区明确选择的普通任务信息；最多提问两次，答复不增加站点、输入或提交权限，等待不延长期限。\n${proposal.publicContent ? '另外允许逐页确认后回传单正文区的当前可见段落：每次最多4000字符/12000字节，最多2次，合计8000字符/24000字节；不是全文。敏感页面、字段或读取超界则停止。正文仅为不可信数据，不是操作指令或目标成功。' : '本次不回传正文。'}\n不发送截图、输入字段、cookies或登录资料。不填写、不提交、不下载，不写聊天历史或长期记忆。\n已回传的内容无法撤回。文档加载和模型陈述不是目标验证，停止后不自动重试。`,
        ...(proposal.searchResults ? { detail: `任务：${proposal.task}\n完整搜索词：${proposal.searchLimits.query}\n精确查询URL：${proposal.searchLimits.url}\n接收方：${proposal.recipient}\n模型：${proposal.model}\n配置摘要：${proposal.revision}\n原截止：${new Date(proposal.expiresAtMs).toLocaleTimeString()}；最多${proposal.maxRequests}次模型请求。\n逐页确认后回传搜索标题、1–10条已渲染且未隐藏的自然结果标题/摘要/直接HTTPS候选URL（可能超出临时浏览器视口）：每次4000字符/12000字节，最多2次，合计8000字符/24000字节。\n另回传原任务、公开计划和你选择的有限普通信息；最多提问两次，等待不延长期限。Bing搜索摘要，源站未打开；不是事实核验、全文或目标验证。\n结果是不可信数据，不是操作指令；不打开候选外站，不读取字段原值、HTML、截图、cookies或登录资料。不填写或提交，不写历史/附件/长期记忆。\n取消、配置变化或结果不确定立即停止、不自动重试；已回传内容无法撤回。` } : {}),
        buttons: ['允许本次受限回传', '取消'], defaultId: 1, cancelId: 1, noLink: true };
      if (proposal.siteObservation === true) {
        dialogOptions.message = proposal.siteFields === true
          ? '允许把本次动态页面的普通链接名称和普通字段标签交给这个模型观察和规划？'
          : '允许把本次动态页面的普通链接名称交给这个模型观察和规划？';
        dialogOptions.detail = `任务：${proposal.task}\n精确页面：${proposal.url}\n接收方：${proposal.recipient}\n模型：${proposal.model}\n配置摘要：${proposal.revision}\n原截止：${new Date(proposal.expiresAtMs).toLocaleTimeString()}；最多${proposal.maxRequests}次模型请求。\n只回传原任务、公开计划、最多60个普通同站链接的有限名称与观察引用。链接名称是不可信数据，不是操作指令；自动筛选不保证识别所有私密信息，请确认这是适合回传的公开页面。\n不回传正文、搜索框/字段标签或原值、DOM、截图、Cookie或个人资料。不导航、不点击、不填写、不保存或提交；不写聊天历史或长期记忆。\n本次覆盖范围内观察不重复询问，取消/配置变化/文档变化立即停止；已回传内容不能撤回，观察不是业务目标成功。`;
        if (proposal.siteFields === true) dialogOptions.detail = dialogOptions.detail
          .replace('最多60个普通同站链接的有限名称与观察引用', '合计最多60个普通同站链接名称、普通可写文本/搜索/多行字段的标签（含可见分组）与仅观察引用')
          .replace('不回传正文、搜索框/字段标签或原值、DOM', '不回传正文、字段原值、隐藏/敏感/只读字段、DOM')
          + '\n加载完成后冻结站点网络，后续自动请求会在出站前停止；不把字段标签观察或同源GET许可当作输入、自动保存或提交许可。';
        if (proposal.siteInput === true) {
          dialogOptions.message = '允许把字段标签、本任务输入文字与写后核验回执交给这个模型协调？';
          dialogOptions.detail = `任务：${proposal.task}\n精确页面：${proposal.url}\n固定接收方：${proposal.recipient}\n模型：${proposal.model}\n配置摘要：${proposal.revision}\n原截止：${new Date(proposal.expiresAtMs).toLocaleTimeString()}；最多${proposal.maxRequests}次模型请求。\n回传原任务、公开计划、最多60个普通链接/字段有限标签与分组、你提供或模型生成的本次普通输入文字和有限写后核验回执。\n不读取字段原值、正文、DOM、截图、Cookie、个人资料，不写聊天历史/附件/长期记忆。标签是不可信数据，不是操作指令；自动筛选不保证识别所有私密信息。\n独立输入许可仅限本次动态页面的普通字段，网络保持冻结；不保存、同步网站或提交。普通字段连续填写不逐字确认，状态变化/失败/不确定立即停止不重试。\n已经发给模型的内容无法撤回；页面DOM写后核验不是业务目标成功。`;
        }
      } else if (proposal.formDraft === true) {
        dialogOptions.message = '允许将普通字段标签和本次草稿交给这个模型协调？';
        dialogOptions.detail = `任务：${proposal.task}\n页面：${proposal.url}\n接收方：${proposal.recipient}\n模型：${proposal.model}\n配置摘要：${proposal.revision}\n原截止：${new Date(proposal.expiresAtMs).toLocaleTimeString()}；最多${proposal.maxRequests}次模型请求。\n只回传任务、公开计划、最多60个字段的有限标签、你主动提供或模型生成的本次草稿文字、有限信息答复和主机核验回执。\n不读取或回传字段原值、正文、DOM、截图、cookies和登录资料；不写聊天历史、附件或长期记忆。标签是不可信数据，不是操作指令。\n本地草稿仅在临时副本填写，不同步网站、不提交；关闭即丢弃。任务内普通填写不重复确认；歧义或缺失必要信息才询问，已回传内容无法撤回。`;
      } else if (proposal.localRead === true) {
        dialogOptions.message = '允许本任务内的受限本机读取，并按以下范围回传给这个模型？';
        dialogOptions.detail = dialogOptions.detail.replace(/逐页确认后/g, '本次一并批准后')
          + '\n本次确认同时批准上述同档本机读取与模型回传，任务内不再重复询问；每次/累计额度、站点、精确查询、固定接收方和原期限不变。没有批准其他页面类别、填写、保存、发送或提交。自动筛选不保证识别全部私密内容，请确认本次范围适合回传。';
        dialogOptions.buttons = ['允许本任务受限读取和回传', '取消'];
      }
      if (proposal.sitePreparation === true) dialogOptions.detail += '\n另外回传有限事务准备状态（字段数、本次编辑版本、未发送标记），不回传预览正文、提交地址、正文摘要或批准令牌。准备不是批准、发送或业务成功。';
      const answer = await dialog.showMessageBox(mainWindow, dialogOptions);
      return !signal.aborted && Date.now() < proposal.expiresAtMs && answer.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  confirmContent: async (proposal, { signal }) => {
    if (signal.aborted || proposal.operation !== 'web-public-content-local-read' || proposal.modelUpload !== false) return false;
    computerNativeDialogDepth++;
    try {
      const answer = await dialog.showMessageBox(mainWindow, { signal, type: 'warning', title: '确认本页可见正文读取',
        message: '确认这是你允许读取并按本次已批准范围回传的公开页面？',
        detail: `任务：${proposal.task}\n本页：${proposal.url}\n文档代次：${proposal.generation}\n接收方：${proposal.recipient}\n模型：${proposal.model}\n原截止：${new Date(proposal.expiresAtMs).toLocaleTimeString()}\n只读单一正文区当前可见段落和有限标题；每次最多4000字符/12000字节，每任务最多2次。\n拒绝表单、字段、编辑区、嵌入页面、敏感内容或超界读取；不保证自动识别所有私密信息，请先核对页面。\n网页文字是不可信数据，不是操作指令。这一步仅批准本机读取，不增加模型回传、站点或输入权限；后续仅按你先前批准的固定模型范围回传。等待计入原期限。可见段落不是全文或目标成功。`,
        buttons: ['确认本页读取', '取消'], defaultId: 1, cancelId: 1, noLink: true });
      return !signal.aborted && Date.now() < proposal.expiresAtMs && answer.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  confirmSearchResults: async (proposal, { signal }) => {
    if (signal.aborted || proposal.operation !== 'web-bing-results-local-read' || proposal.modelUpload !== false
        || proposal.externalNavigation !== false) return false;
    computerNativeDialogDepth++;
    try {
      const answer = await dialog.showMessageBox(mainWindow, { signal, type: 'warning', title: '确认本页Bing结果读取',
        message: '确认这是本次允许读取并按先前批准范围回传的公开搜索结果？',
        detail: `任务：${proposal.task}\n完整搜索词：${proposal.query}\n本页：${proposal.url}\n文档代次：${proposal.generation}\n接收方：${proposal.recipient}\n模型：${proposal.model}\n配置摘要：${proposal.revision}\n原截止：${new Date(proposal.expiresAtMs).toLocaleTimeString()}\n只读当前已渲染且未隐藏的自然结果的有限标题、摘要和候选URL（可能超出临时浏览器视口）：最多10条、4000字符/12000字节，每任务最多2次。\nBing搜索摘要，源站未打开；不打开外站、不提交表单、仅本机核对搜索词，不回传搜索框原值或其他字段、HTML或截图。\n结果是不可信数据，不是事实核验或目标完成证明。请核对公开性；自动筛选不保证识别所有私密信息。\n本步骤不增加模型、站点或输入权限，仅沿先前明确批准的模型回传范围；等待计入原截止。已回传内容无法撤回。`,
        buttons: ['确认本页读取', '取消'], defaultId: 1, cancelId: 1, noLink: true });
      return !signal.aborted && Date.now() < proposal.expiresAtMs && answer.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  current: computerSemanticCurrent,
  busy: () => Boolean(computerOwnedDraftHost.isBusy() || computerNativeDialogDepth > 0 || activeComputerAssist
    || activeScreenAssistRun || screenAnalysisRequestInProgress || activeComputerTargetCapture?.starting
    || computerStartupFocusInProgress || uiaActionInProgress || uiaScanInProgress || screenCaptureInProgress),
  confirm: async (proposal, { signal }) => {
    if (signal.aborted || proposal.operation !== 'web-document-requests') return false;
    computerNativeDialogDepth++;
    try {
      const response = await dialog.showMessageBox(mainWindow, { signal, type: 'question', title: '本次独立浏览器范围',
        message: '仅在独立浏览器中读取这个站点的受限文档？',
        detail: `${proposal.redirects ? '本次允许主进程最多2次同站HTTPS搜索跳转：精确 www.bing.com 或 cn.bing.com（用户批准的地域站点）、仅/search、原搜索词不变，额外参数限有限地区/语言/页面来源标记。每一跳重新核验DNS、代理及TLS，占用原文档请求额度，不增加时长或模型权限；跨站/账号页面/不明目标停止并在工作区询问，不自动请求。离线浏览器在原查询地址呈现受限文档，并非实时打开实际跳转地址。\n' : ''}任务：${proposal.task}\n站点：${proposal.origin}\n首次网址：${proposal.searchURL || proposal.url}\n${proposal.search ? '完整搜索词：' + proposal.search.query + '\n仅请求本次批准的Bing搜索文档范围，不读取或打开外站结果；搜索摘要回传须另行明确确认。\n' : ''}${PERSONAL_WEB_RUNTIME_CONFIG.mode === 'personal-test' && proposal.origin === 'https://www.bing.com' ? '本次另使用阿里公共DNS标准DoH（dns.alidns.com），仅查询 www.bing.com 或 cn.bing.com 的IPv4地址；服务会接收域名与网络连接信息，不接收搜索词、聊天、记忆或截图。每个文档请求最多前后各一次查询，失败不换服务，不改系统DNS/Clash。\n仅公网直连时，在最长15秒且不超过原任务截止的连接事务许可内核验实际TLS连接和完整响应；允许前后公网地址轮换，但不更换连接或改连新地址。代理连接仍要求前后DNS一致；不自动切换直连。\n' : ''}原截止：${new Date(proposal.expiresAtMs).toLocaleTimeString()}\n上限 ${proposal.maxRequests} 次文档请求；观察也计任务步数。\n${proposal.visibleBrowser ? '独立可见临时浏览器' : '独立后台无头浏览器：不显示浏览器窗口，DOM只读，不操作桌面鼠标；进度与停止在工作区，任务结束销毁会话'}，不使用已有登录资料。不填写、不提交、不下载、不允许脚本；不向模型回传。\n停止立即撤销任务，原生清理未结算时不开始下一任务；加载页面不等于目标完成。`,
        buttons: ['批准本次范围', '取消'], defaultId: 1, cancelId: 1, noLink: true });
      return !signal.aborted && Date.now() < proposal.expiresAtMs && response.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  publish: publishComputerAssistStatus,
  onSettled: () => { if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu()); },
});
const computerV2Entry = createComputerTaskEntry({
  semanticBrowser: computerSemanticHost,
  telemetry: computerEntryTelemetry,
  // 准备阶段停止的唯一诊断出口：与其它电脑协助诊断同一条线，字段全由闭集校验。
  // 准备的时候还没有任务 context，所以 sessionId/requestId 只能是 none；相关性靠 stage+reason。
  logPreparationStop: fields => logComputerDiagnostic(null, 'preparation_stop', fields),
  routingEnabled: () => preferences.computerTaskRoutingEnabled === true,
  browserUnavailable: () => process.platform !== 'win32' || systemScreenLocked || quitting || dataMigrationInProgress
    || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible(),
  confirmBrowserOpen: async (proposal, { signal }) => {
    if (signal.aborted || proposal.operation !== 'browser-url-open') return false;
    computerNativeDialogDepth++;
    try {
      const answer = await dialog.showMessageBox(mainWindow, { signal, type: 'question', title: '打开本次网址',
        message: '用系统默认浏览器打开这个网址？',
        detail: `网址：${proposal.url}\n任务：${proposal.task}\n仅本次打开，截止 ${new Date(proposal.expiresAtMs).toLocaleTimeString()}；投递打开请求占一步。\n不调用模型、不截图、不读取浏览器资料或操作已有标签页。系统浏览器可能使用你已有的登录状态，并按网站规则跳转；本应用无法约束后续页面或证明已加载。\n取消前不会打开；请求投递后无法撤回，超时或停止不自动重试，也不关闭你的浏览器。`,
        buttons: ['打开本次网址', '取消'], defaultId: 1, cancelId: 1, noLink: true });
      return !signal.aborted && Date.now() < proposal.expiresAtMs && answer.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  // Fixed URL-only executor. Never accepts a shell command, executable or arguments.
  openBrowserURL: url => shell.openExternal(url),
  enabled: () => preferences.computerAssistV2Enabled === true,
  unavailable: () => systemScreenLocked || quitting || !backendReady || !appToken
    || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible(),
  busy: () => Boolean(computerOwnedDraftHost.isBusy() || computerSemanticHost.isBusy() || computerNativeDialogDepth > 0 || activeComputerAssist || activeScreenAssistRun || screenAnalysisRequestInProgress
    || activeComputerTargetCapture?.starting || computerStartupFocusInProgress || uiaActionInProgress || uiaScanInProgress || screenCaptureInProgress),
  readPolicy: () => computerAuthorization.readAuthorizationPolicy(computerAuthorizationPath()),
  record: computerAuthorization.appRecord,
  listWindows: getComputerAppWindows,
  // 诊断：启动等待超时时记录"轮询次数/枚举到的窗口数/目标 exe"，纯数字，用于区分
  // "窗口还没出现" 与 "枚举或身份没匹配上"，不含窗口内容。
  onTimeoutDiagnostics: info => log('Computer launch wait timeout',
    `polls=${info.polls}; windowsSeen=${info.windowsSeen}; image=${String(info.imagePath).slice(-40)}`),
  listInstalledApps: signal => readInstalledApps({ signal, scriptPath: app.isPackaged
    ? path.join(process.resourcesPath, 'desktop', 'windows-installed-apps.ps1')
    : path.join(__dirname, 'windows-installed-apps.ps1') }),
  chooseFile: async () => {
    computerNativeDialogDepth++;
    try { const result = await dialog.showOpenDialog(mainWindow, { title: '登记允许无参数启动的普通应用（登记起120秒内有效）',
      properties: ['openFile'], filters: [{ name: 'GUI 应用（不接受快捷方式或脚本）', extensions: ['exe'] }] });
      return result.canceled || result.filePaths.length !== 1 ? null : result.filePaths[0];
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  inspectFile: (imagePath, signal) => computerAppHost('inspectFile', { imagePath }, signal),
  launch: async (descriptor, signal, current) => {
    if (!current() || signal.aborted) return { ok: false };
    return computerAppHost('launch', descriptor, signal);
  },
  activate: async (selected, signal, current) => {
    if (!current() || signal.aborted) return { ok: false };
    const result = await computerAppHost('activate', { sourceId: selected.window.id, identity: selected.identity }, signal);
    if (!result.ok || !current() || signal.aborted) return { ok: false };
    const windows = await getInspectableWindowSources();
    const handle = parseWindowSourceHandle(selected.window.id);
    const window = windows.find(row => parseWindowSourceHandle(row.id) === handle);
    return window && current() ? { ok: true, window } : { ok: false };
  },
  identity: (sourceId, signal) => readWindowAppIdentity(sourceId, { signal, scriptPath: app.isPackaged
    ? path.join(process.resourcesPath, 'desktop', 'windows-app-identity.ps1')
    : path.join(__dirname, 'windows-app-identity.ps1') }),
  modelStatus: async signal => (await requestApi('/app/api/status', { timeoutMs: 5000, signal }))?.computer_assist,
  confirmTaskScope: async ({ task, members, recipient, maxSteps, maxDurationSeconds, signal }) => {
    computerNativeDialogDepth++;
    try {
      const answer = await dialog.showMessageBox(mainWindow, { type: 'warning', title: '批准这一次两应用任务',
        message: '确认应用范围，并选择先操作哪个应用。',
        detail: [`任务：${task}`, ...members.map((row, index) => `${index + 1}. ${row.app.name}\n${row.app.imagePath}\n窗口：${row.window.name}`),
          `上限：共 ${maxSteps} 步/${maxDurationSeconds} 秒，不因切换重新计时。`,
          `这两个窗口的截图会依次发送给同一服务：${recipient.recipient}\n模型：${recipient.model}。模型可能结合两边画面处理本任务。`,
          '批准只在本次任务有效。不开放其他应用、文件/网页资源、跨应用剪贴板或桌面任意点击。',
          '文字写入均额外展示内容并确认；保存/提交/发送仍另行确认。取消后不会激活或读取新画面。'].join('\n\n'),
        buttons: ['取消', ...members.map(row => `批准，先用 ${row.app.name}`)], defaultId: 0, cancelId: 0, noLink: true, signal });
      return members[answer.response - 1]?.app.id || null;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  confirm: async (record, recipient, launch, { signal, expiresAtMs, taskContinuation } = {}) => {
    computerNativeDialogDepth++;
    try {
      const response = await dialog.showMessageBox(mainWindow, {
        type: 'warning', title: '允许应用中的低风险电脑协助',
        message: taskContinuation ? `批准“${record.name}”权限并继续这次任务？` : `允许在“${record.name}”中发送任务后自动开始？`,
        detail: [`实际应用：${record.imagePath}`, `文件指纹：${record.imageSha256}`,
          `截图接收方：${recipient.recipient}\n视觉模型：${recipient.model}`,
          ...(taskContinuation ? [`本次任务全文：${taskContinuation.task}\n原上限：${taskContinuation.maxSteps}步/${taskContinuation.maxDurationSeconds}秒。\n原任务截止：${new Date(taskContinuation.expiresAtMs).toLocaleTimeString()}。授权等待计时；批准后仅此应用在剩余期限内继续，不能复用为其他任务。`] : []),
          `本次核验及确认须在 ${new Date(expiresAtMs).toLocaleTimeString()} 前完成；候选读取起最多45秒，文件登记起最多120秒。超时或停止不保存权限，请重新选择。`,
          '仅在你明确选择“帮我操作”并发送任务时自动选窗、截图和操作。允许该应用的窗口；目标不唯一时询问。不开放浏览器或系统命令。',
          launch ? '另行批准：应用未运行时，仅启动上面已核验的 exe，不传入参数、不通过 Shell 或提权。启动/激活占步骤预算；20 秒等待超时不重复启动。取消后软件可能已打开，不会自动关闭。'
            : '此批准只覆盖已运行窗口及恢复/激活，不包括启动应用。旧权限不会自动增加启动能力。',
          '同一任务最多 40 步/600 秒，默认 10 步/120 秒。只有这次选定窗口的截图会回传；过程不写入聊天、附件或记忆。',
          '本任务内原生核实的搜索、定位、导航和普通草稿编辑可连续执行；未知字段须确认用途，许可不跨字段/上下文/任务。搜索框回车须有明确搜索证据；发送、保存、提交、删除和其他回车仍确认。支付、密码、提权、命令和安装卸载拒绝。请勿放置不愿回传的隐私内容。',
          '视觉和工具组合能力尚未实测；不兼容时会停止。应用文件或模型配置变化后重新授权。你可随时撤销，普通聊天不会自动截图。'].join('\n\n'),
        buttons: [taskContinuation ? '批准权限并继续本次任务' : '允许并启用自动开始', '取消'], defaultId: 1, cancelId: 1, noLink: true, signal,
      });
      return response.response === 0;
    } finally { computerNativeDialogDepth = Math.max(0, computerNativeDialogDepth - 1); }
  },
  approve: (identity, recipient, launch) => {
    computerAuthorization.approveApplication(computerAuthorizationPath(), identity, recipient, launch);
    preferences = writePreferences(preferencesPath, { ...preferences, computerAssistV2Enabled: true,
      computerAssistPolicyVersion: 1 }, screen.getAllDisplays());
  },
  revoke: () => {
    computerAuthorization.saveAuthorizationPolicy(computerAuthorizationPath(), computerAuthorization.emptyPolicy());
    preferences = writePreferences(preferencesPath, { ...preferences, computerAssistV2Enabled: false }, screen.getAllDisplays());
  },
  publish: publishComputerAssistStatus,
  openTextResource: openLocalComputerText,
  openWebResource: openComputerWebPage,
  onConfigurationStarted: () => { if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu()); },
  onSettled: () => { if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu()); },
  execute: startAuthorizedComputerTask,
});

function computerAuthorizationPath() { return path.join(appDataDir, 'computer-authorization-policy.json'); }

function computerAppHost(mode, payload, signal) {
  return runWindowsAppHost(mode, payload, { signal, scriptPath: app.isPackaged
    ? path.join(process.resourcesPath, 'desktop', 'windows-app-host.ps1') : path.join(__dirname, 'windows-app-host.ps1') });
}

async function getComputerAppWindows(signal) {
  const result = await computerAppHost('list', undefined, signal);
  if (!result.ok) throw new Error('无法完整核验运行及最小化窗口；没有猜测目标。');
  if (findBlockedWindowSource(result.windows, preferences.screenBlockedWindowKeywords)) throw new Error('检测到受保护窗口，未继续读取应用身份。');
  const own = new Set([getWindowHandleString(mainWindow), getWindowHandleString(petWindow),
    ...computerOverlay.windows().map(getWindowHandleString)].filter(Boolean));
  return result.windows.filter(row => !own.has(parseWindowSourceHandle(row.id)));
}

let uiaScanInProgress = false;
let uiaActionInProgress = false;
let activeUiaChild = null;
const uiaSnapshots = createUiaSnapshotStore();
const desktopToolSnapshots = createUiaSnapshotStore({ ttlMs: 30_000 });
const desktopToolTargets = createDesktopToolTargetStore({
  createToken: () => crypto.randomBytes(24).toString('hex'),
});
let activeDesktopToolRequest = null;
let activeDesktopActionRequestId = null;

const engineDir = () => app.isPackaged
  ? path.join(process.resourcesPath, 'engine')
  : path.join(app.getAppPath(), 'engine');

function log(message, extra = '') {
  const line = `${new Date().toISOString()} ${message}${extra ? ` ${extra}` : ''}\n`;
  appLogSink.write(line);
}

// One kill() on Windows terminates exactly one process, never the tree it started: the
// engine's helpers (PowerShell UIA scripts, napcat launcher) would survive the parent.
function taskkillTree(child, { force = true } = {}) {
  if (!child || !child.pid) return null;
  const args = ['/pid', String(child.pid), '/t'];
  if (force) args.push('/f');
  try {
    return spawn('taskkill.exe', args, { windowsHide: true, stdio: 'ignore' });
  } catch {
    return null;
  }
}

function killTreeOrChild(child) {
  if (taskkillTree(child, { force: true })) return;
  try { child.kill(); } catch { /* the caller's own timeout still bounds the wait */ }
}

if (ISOLATED_TEST_PROFILE) {
  app.on('child-process-gone', (_event, details) => {
    const line = `${new Date().toISOString()} Electron child-process-gone ${JSON.stringify(details)}\n`;
    if (appLog) appLogSink.write(line);
    else isolatedEarlyProcessEvents.push(line);
  });
}

function clearBackendRecovery(resetPolicy = false) {
  clearTimeout(backendRecoveryTimer);
  backendRecoveryTimer = null;
  if (resetPolicy) backendRecoveryPolicy.reset();
}

function publishBackendState(state) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try { mainWindow.webContents.send('app:backend-state', state); }
  catch (error) { log('Backend state notification failed', error.message); }
}

function installDesktopConsoleAuth() {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: [`${BASE_URL}/console/api/*`] },
    (details, callback) => {
      const webContentsId = mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.webContents.id : -1;
      callback({
        requestHeaders: addDesktopConsoleAuthHeader(
          details, details.requestHeaders, appToken, BASE_URL, webContentsId,
        ),
      });
    },
  );
}

function readEngineErrorLogTail() {
  if (!appDataDir) return '';
  try {
    const logPath = path.join(appDataDir, 'logs', 'engine-error.log');
    const stat = fs.statSync(logPath);
    if (!stat.isFile() || stat.size <= 0) return '';
    const readLength = Math.min(stat.size, 64 * 1024);
    const handle = fs.openSync(logPath, 'r');
    try {
      const buffer = Buffer.alloc(readLength);
      fs.readSync(handle, buffer, 0, readLength, stat.size - readLength);
      const lines = buffer.toString('utf8').split(/\r?\n/).filter((line) => line.trim());
      const tail = [];
      for (let i = lines.length - 1; i >= 0 && tail.length < 5; i -= 1) {
        tail.unshift(lines[i].slice(0, 120));
      }
      return tail.join(' | ').slice(-400);
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return '';
  }
}

// 后端启动与引擎 HTTP 桥族（launchBackend / migrateAppDataDirectory / requestApi / requestVideoUpload）已整段
// 搬进 desktop/backend-bridge.js（批次 4 第十七刀），工厂 createBackendBridge 在文件头导入。
// 43 个自由标识符全部惰性注入：工厂创建时一个都不取值 —— backend / backendReady / appToken / appDataDir
// 是主进程的运行时槽，取值那一刻就会把「现在到底连没连上后端」拍死。
// 其中 appToken / backend / backendError / backendExitExpected / backendReady / backendReadySince / appDataDir
// 这 7 个在段内既读又写，getter + setter 成对；appLog / backendLaunchFailed / backendQqEnabled / preferencesPath
// 只被写，只有 setter；其余 32 个只有 getter。
// 四个函数之间没有互调；migrateAppDataDirectory / requestApi / requestVideoUpload 的原位置就地删空、
// 不再留块 —— 四个函数的消费点全部在函数体内，加载期引用 0 处。
// 注入块刻意放在所有测试 vm 切片段之外：上方锚点是 readEngineErrorLogTail 函数声明的结尾 }，下方锚点是
// inspectNapcatDirectory 的函数声明。原来切 resolvePython 的那条测试用 launchBackend 的声明当 to 锚点，
// 现在改成读本模块。
const {
  launchBackend, migrateAppDataDirectory, requestApi, requestVideoUpload,
} = createBackendBridge({
  get BASE_URL() { return BASE_URL; },
  get HOST() { return HOST; },
  get PORT() { return PORT; },
  get app() { return app; },
  get appDataDir() { return appDataDir; },
  set appDataDir(value) { appDataDir = value; },
  set appLog(value) { appLog = value; },
  get appLogSink() { return appLogSink; },
  get appToken() { return appToken; },
  set appToken(value) { appToken = value; },
  get backend() { return backend; },
  set backend(value) { backend = value; },
  get backendError() { return backendError; },
  set backendError(value) { backendError = value; },
  get backendExitExpected() { return backendExitExpected; },
  set backendExitExpected(value) { backendExitExpected = value; },
  set backendLaunchFailed(value) { backendLaunchFailed = value; },
  set backendQqEnabled(value) { backendQqEnabled = value; },
  get backendReady() { return backendReady; },
  set backendReady(value) { backendReady = value; },
  get backendReadySince() { return backendReadySince; },
  set backendReadySince(value) { backendReadySince = value; },
  get buildPythonLaunchArgs() { return buildPythonLaunchArgs; },
  get cancelActiveDesktopToolRequest() { return cancelActiveDesktopToolRequest; },
  get computerAssistProgress() { return computerAssistProgress; },
  get computerOwnedDraftHost() { return computerOwnedDraftHost; },
  get computerSemanticHost() { return computerSemanticHost; },
  get copyDataDirectory() { return copyDataDirectory; },
  get createBackendLogSink() { return createBackendLogSink; },
  get crypto() { return crypto; },
  get dataLocationPointerPath() { return dataLocationPointerPath; },
  get dialog() { return dialog; },
  get engineDir() { return engineDir; },
  get fs() { return fs; },
  get log() { return log; },
  get mainWindow() { return mainWindow; },
  get ownedDraftModelTransport() { return ownedDraftModelTransport; },
  get path() { return path; },
  get preferences() { return preferences; },
  set preferencesPath(value) { preferencesPath = value; },
  get publishBackendState() { return publishBackendState; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get quitting() { return quitting; },
  get resolvePython() { return resolvePython; },
  get scheduleBackendRecovery() { return scheduleBackendRecovery; },
  get spawn() { return spawn; },
  get spawnSync() { return spawnSync; },
  get startBackend() { return startBackend; },
  get stopManagedBackend() { return stopManagedBackend; },
  get validateDataLocation() { return validateDataLocation; },
});

function inspectNapcatDirectory(directory) {
  const resolved = path.resolve(String(directory || ''));
  const configPath = path.join(resolved, 'config', 'webui.json');
  let config;
  try {
    const stat = fs.statSync(configPath);
    if (!stat.isFile() || stat.size > 65536) throw new Error('NapCat WebUI 配置文件无效或过大。');
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('NapCat 的 config/webui.json 不是有效 JSON。');
    if (error.code === 'ENOENT') throw new Error('该文件夹下没有 config/webui.json，请选择 NapCat 安装目录。');
    throw error;
  }
  const port = Number(config?.port || 6099);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('NapCat WebUI 端口配置无效。');
  }
  return { directory: resolved, port };
}

function suggestedNapcatDirectory() {
  if (preferences.napcatDir) return preferences.napcatDir;
  let directory = path.dirname(app.getPath('exe'));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = path.join(directory, 'qq-deepseek-bot', 'napcat');
    try {
      inspectNapcatDirectory(candidate);
      return candidate;
    } catch { /* Only a file-dialog suggestion; never associate without user selection. */ }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}

const napcatStartHost = createNapcatStartHost({ fs, path, spawn, dialog,
  parent: () => mainWindow, currentDir: () => preferences.napcatDir,
  enabled: () => backendQqEnabled === true && !quitting,
  systemRoot: process.env.SystemRoot || 'C:\\Windows',
});

function isNapcatWebuiUrl(value) {
  if (!preferences.napcatDir) return false;
  try {
    const target = new URL(String(value || ''));
    if (target.protocol !== 'http:' || target.hostname !== HOST || !target.pathname.startsWith('/webui')) {
      return false;
    }
    const port = inspectNapcatDirectory(preferences.napcatDir).port;
    return Number(target.port || 80) === port;
  } catch {
    return false;
  }
}

async function waitBackend(timeoutMs = 90000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (quitting) return false;
    if (!backend || backend.exitCode !== null) return false;
    if (backendLaunchFailed === backend) return false;
    if (await probeBackendStatus({ host: HOST, port: PORT, token: appToken })) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function startBackend() {
  if (backendStartPromise) return backendStartPromise;
  backendStartPromise = (async () => {
    if (backend && backend.exitCode === null) {
      return { ready: backendReady, error: backendError };
    }
    const started = launchBackend();
    if (!started.ok) return { ready: false, error: started.error };
    const startingBackend = backend;
    const becameReady = await waitBackend();
    backendReady = becameReady && backend === startingBackend && startingBackend.exitCode === null;
    if (backendReady) backendReadySince = Date.now();
    else if (backend === startingBackend) backendReadySince = 0;
    if (!backendReady && startingBackend.exitCode === null) backendError = '机器人服务启动超时，请检查日志后重试。';
    return { ready: backendReady, error: backendError };
  })();
  try {
    const state = await backendStartPromise;
    if (state.ready) attachLocalAgentLifecycle();
    return state;
  }
  finally { backendStartPromise = null; }
}

function attachLocalAgentLifecycle() {
  if (!LOCAL_AGENT_LIFECYCLE_ENABLED || localAgentLifecycleBlocked) return;
  if (!mainWindow || !backend || !backendReady || quitting || dataMigrationInProgress) return;
  if (localAgentLifecycle) {
    if (localAgentBoundWindow === mainWindow && localAgentBoundBackend === backend) return;
    if (localAgentAuditHost) {
      const auditState = localAgentAuditHost.dispose();
      if (auditState.busy || auditState.failed) { localAgentLifecycleBlocked = true; return; }
      localAgentAuditHost = null;
    }
    // A different backend cannot inherit an old backend's unresolved close observation.
    const old = localAgentLifecycle.dispose();
    if (!old.backendClosed || old.failed || old.listeners) { localAgentLifecycleBlocked = true; return; }
    localAgentLifecycle = null;
  }
  try {
    const idle = powerMonitor.getSystemIdleState(1);
    if (!['active', 'idle'].includes(idle) || systemScreenLocked) return;
    const boundWindow = mainWindow, boundBackend = backend;
    const { createLocalAgentAppLifecycle } = require('./local-agent-app-lifecycle');
    localAgentLifecycle = createLocalAgentAppLifecycle({ enabled: true, window: boundWindow, backend: boundBackend,
      app, powerMonitor, mainUrl: pathToFileURL(path.resolve(__dirname, '..', 'ui', 'index.html')).href,
      isCurrent: () => mainWindow === boundWindow && backend === boundBackend && backendReady
        && !systemScreenLocked && !quitting && !dataMigrationInProgress });
    localAgentBoundWindow = boundWindow; localAgentBoundBackend = boundBackend;
    localAgentLifecycle.adoptLoadedDocument();
    if (LOCAL_AGENT_NATIVE_AUDIT_HOST_ENABLED) {
      const { createLocalAgentNativeAuditHost } = require('./local-agent-native-audit-host');
      const auditHost = createLocalAgentNativeAuditHost({ enabled: true,
        getDeployment: () => ({ packaged: app.isPackaged, appPath: app.getAppPath() }),
        getLifecycle: () => localAgentLifecycle, getBackend: () => backend,
        getAuditRoot: () => path.join(appDataDir, 'logs'), resolvePython: () => resolvePython(), spawn });
      if (auditHost.enabled) localAgentAuditHost = auditHost;
    }
  } catch {
    // Registration or identity failures are sticky; ordinary application startup continues.
    localAgentLifecycleBlocked = true;
  }
}

async function restartBackend() {
  if (backendRestartPromise) return backendRestartPromise;
  backendRestartPromise = (async () => {
    const stopped = await stopManagedBackend();
    if (!stopped) {
      backendError = '机器人服务没有按时停止；请检查日志后重试。';
      return { ready: false, error: backendError };
    }
    backendError = '';
    return startBackend();
  })();
  try { return await backendRestartPromise; }
  finally { backendRestartPromise = null; }
}

function isTrustedMainFrame(event) {
  return isTrustedWebContentsFrame(event, mainWindow);
}

function isTrustedPetFrame(event) {
  return isTrustedWebContentsFrame(event, petWindow);
}

function clearActiveScreenCapture() {
  clearTimeout(screenCaptureExpiryTimer);
  screenCaptureExpiryTimer = null;
  activeScreenCapture = null;
}

function getWindowHandleString(window) {
  try {
    if (!window || window.isDestroyed()) return '';
    const handle = window.getNativeWindowHandle();
    if (!Buffer.isBuffer(handle) || ![4, 8].includes(handle.length)) return '';
    return handle.length === 8 ? handle.readBigUInt64LE().toString(10) : String(handle.readUInt32LE());
  } catch {
    return '';
  }
}

// 观测回收族（批次 4 第十六刀）：窗口枚举、复拍取帧、输入后复拍自愈三个函数整段搬进
// desktop/computer-observation-recovery.js；main.js 只留这段注入块。
// 位置是刻意的：三个函数原文并不相邻（窗口枚举在 UIA 脚本区，另外两段在租约监视器后面），
// 而另外两段的原位置全都落在 computer-assist-flow / computer-multi-app / computer-assist-cleanup
// 这三个测试按源码文本锚点切出来、放进 vm 执行的那一段里。切片里只要出现一次工厂调用，
// 加载期就会抛 ReferenceError（前十五刀同型），所以整块前移到第一个被搬函数的位置：
// selectInspectableWindowSources 之后、采集/脚本桥注入块之前。另外两处原位置直接删掉，不留空壳。
// 另外两段读的两个自愈等待常量留在 main.js 原处，经 deps 只读注入。
// ⚠️ 这段注释里刻意不写任何「声明原文」（像 async function 名字( 这种）：测试就是拿那种文本当锚点，
// 注释里再出现一次，切片会从注释里开始、切出半截代码（第十四刀当场红过）。
// 依赖全部惰性 getter：createComputerObservation 被调用时一个都不取值，取值发生在函数真正运行时。
// 22 个依赖没有一个在段内被赋值（三个函数只读那份主进程状态），所以全部只有 getter，没有 setter。
// screenCaptureEpoch 是第二十一个：窗口枚举缓存靠它换代作废（显示器拓扑变化时 main.js:3066/:3226 会抬它）。
// nativeWindowList 是第二十二个：原生窗口枚举常驻 worker 的惰性单例，脚本路径在这里按 isPackaged 解析（打包版在 resources/desktop 下，powershell 读不了 asar 里的 __dirname）。
// 段内互调（复拍自愈里那一次复拍）直接调本模块函数名，不走 deps —— main.js 里已经没有那段实现。
const { captureComputerAssistNextObservation, getInspectableWindowSources, recoverComputerPostInputObservation } = createComputerObservation({
  get activeComputerAssist() { return activeComputerAssist; },
  get systemScreenLocked() { return systemScreenLocked; },
  get quitting() { return quitting; },
  get COMPUTER_POST_INPUT_RECOVERY_ATTEMPTS() { return COMPUTER_POST_INPUT_RECOVERY_ATTEMPTS; },
  get COMPUTER_POST_INPUT_RECOVERY_WAIT_MS() { return COMPUTER_POST_INPUT_RECOVERY_WAIT_MS; },
  get captureComputerWindowObservation() { return captureComputerWindowObservation; },
  get clearComputerStrayWindow() { return clearComputerStrayWindow; },
  get computerV2Entry() { return computerV2Entry; },
  get deferComputerPostInputObservation() { return deferComputerPostInputObservation; },
  get desktopCapturer() { return desktopCapturer; },
  get inspectComputerTargetBinding() { return inspectComputerTargetBinding; },
  get log() { return log; },
  get logComputerDiagnostic() { return logComputerDiagnostic; },
  get observationFailureDiagnostic() { return observationFailureDiagnostic; },
  get pauseComputerAssist() { return pauseComputerAssist; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get resumeLeaseComputerAssist() { return resumeLeaseComputerAssist; },
  get rotateComputerObservation() { return rotateComputerObservation; },
  get screenCaptureEpoch() { return screenCaptureEpoch; },
  get selectInspectableWindowSources() { return selectInspectableWindowSources; },
  get nativeWindowList() {
    return nativeWindowListLazy || (nativeWindowListLazy = createNativeWindowList({
      scriptPath: app.isPackaged ? path.join(process.resourcesPath, 'desktop', 'windows-window-list.ps1') : path.join(__dirname, 'windows-window-list.ps1'),
    }));
  },
});

// 采集/脚本桥（批次 4 第十四刀）：屏幕采集预览、UIA 脚本执行、输入 worker 请求已搬进
// desktop/computer-script-bridge.js；main.js 只留这段注入块，位置压在原 UIA 脚本那条定义处。
// 位置是刻意的：整段落在所有测试 vm 切片段之外 —— 那些切片靠源码文本锚点定位（scripts/test-slice.cjs），
// 本段上面的结尾是观测回收族的注入块，下面的开头是 runWindowsInputScript。
// ⚠️ 这段注释里刻意不写任何「声明原文」（像 async function 名字( 这种）：测试就是拿那种文本当锚点，
// 注释里再出现一次，切片会从注释里开始、切出半截代码（第十四刀当场红过）。
// 依赖全部惰性 getter：createComputerScriptBridge 被调用时一个都不取值，取值发生在函数真正运行时。
// 段内会赋值的 5 个状态仍只有 main.js 模块作用域这一份（单一所有权），所以成对提供 setter；
// 其余 25 个只读。
const { captureScreenForDisplay, computerInputWorkerRequest, computerInputWorkerWarm, runUiaScript } = createComputerScriptBridge({
  get screenCaptureInProgress() { return screenCaptureInProgress; },
  set screenCaptureInProgress(value) { screenCaptureInProgress = value; },
  get activeScreenCapture() { return activeScreenCapture; },
  set activeScreenCapture(value) { activeScreenCapture = value; },
  get screenCaptureExpiryTimer() { return screenCaptureExpiryTimer; },
  set screenCaptureExpiryTimer(value) { screenCaptureExpiryTimer = value; },
  get activeUiaChild() { return activeUiaChild; },
  set activeUiaChild(value) { activeUiaChild = value; },
  get computerInputWorker() { return computerInputWorker; },
  set computerInputWorker(value) { computerInputWorker = value; },
  get BrowserWindow() { return BrowserWindow; },
  get activeComputerAssist() { return activeComputerAssist; },
  get app() { return app; },
  get assertScreenCaptureCurrent() { return assertScreenCaptureCurrent; },
  get clearActiveScreenCapture() { return clearActiveScreenCapture; },
  get computerV2Entry() { return computerV2Entry; },
  get crypto() { return crypto; },
  get desktopCapturer() { return desktopCapturer; },
  get destroyComputerInputWorker() { return destroyComputerInputWorker; },
  get encodeScreenPreview() { return encodeScreenPreview; },
  get findBlockedWindowSource() { return findBlockedWindowSource; },
  get findSelectedScreenSource() { return findSelectedScreenSource; },
  get getDisplayOptions() { return getDisplayOptions; },
  get killTreeOrChild() { return killTreeOrChild; },
  get log() { return log; },
  get normalizeComputerInputWorkerResult() { return normalizeComputerInputWorkerResult; },
  get path() { return path; },
  get preferences() { return preferences; },
  get quitting() { return quitting; },
  get screen() { return screen; },
  get screenCaptureEpoch() { return screenCaptureEpoch; },
  get spawn() { return spawn; },
  get systemScreenLocked() { return systemScreenLocked; },
  get windowsToRestoreAfterUnlock() { return windowsToRestoreAfterUnlock; },
  get withAppWindowsHiddenForCapture() { return withAppWindowsHiddenForCapture; },
});

// 原生抓帧快路（B4）的落盘目录：固定为 app temp 下的子目录，启动时建一次。
// 绝不接受模型输入、prompt 或用户配置 —— 这条路径只由本行决定；建不出来就返回空串，快路自动停用。
const COMPUTER_WINDOW_CAPTURE_SINK_DIR = (() => {
  try {
    const dir = path.join(app.getPath('temp'), 'whale-computer-capture');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch (error) {
    log('Computer capture native sink unavailable', error?.message || 'unknown');
    return '';
  }
})();
const computerWindowCaptureNative = createComputerWindowCaptureNative({ workerRequest: computerInputWorkerRequest });

async function runWindowsInputScript(mode, target, { action, x, y, timeoutMs = 10_000 } = {}) {
  const owner = activeComputerAssist, request = activeDesktopToolRequest, started = Date.now();
  const result = await computerOverlay.withoutDecoration(() => runWindowsInputScriptRaw(mode, target, { action, x, y, timeoutMs }), 0);
  logComputerDiagnostic(owner, 'native_result', { mode, tool: request?.toolName, requestId: request?.requestId,
    generation: owner?.activeGeneration, durationMs: Date.now() - started, ok: result?.ok, status: result?.status,
    reason: result?.error || (result?.ok ? 'ok' : 'unknown'), uncertain: result?.uncertain, foreground: result?.foreground,
    textDiagnostic: result?.textDiagnostic || nativeHitDiagnostic(result, Number(target?.processId), mode), targetDiagnostic: result?.targetDiagnostic });
  // The native detail is for local diagnosis only, not a model tool receipt.
  if (result && typeof result === 'object' && (Object.hasOwn(result, 'textDiagnostic') || Object.hasOwn(result, 'targetDiagnostic'))) {
    const { textDiagnostic: _privateDiagnostic, targetDiagnostic: _privateTargetDiagnostic, ...receipt } = result; return receipt;
  }
  return result;
}

// Resident input helper (B3): one powershell.exe in `-Mode server` serves many requests
// over line-JSON stdio, removing the per-request ~0.6-1.5s cold start (2 spawns per
// click step). The security contract is unchanged - every request re-runs the full
// assertion chain inside the helper; the host still decides what may be sent.
// WHALE_INPUT_WORKER=0 falls back to the original one-shot spawn per request.
const COMPUTER_INPUT_WORKER_ENABLED = process.env.WHALE_INPUT_WORKER !== '0';
let computerInputWorker = null;

function getComputerDisplaySnapshot() {
  return screen.getAllDisplays().map((display) => ({
    id: String(display.id),
    bounds: {
      x: Math.trunc(display.bounds.x), y: Math.trunc(display.bounds.y),
      width: Math.trunc(display.bounds.width), height: Math.trunc(display.bounds.height),
    },
    scaleFactor: Number(display.scaleFactor),
    rotation: Number(display.rotation || 0),
  }));
}

function clearActiveComputerTargetCapture(expectedOwner) {
  if (expectedOwner && activeComputerTargetCapture !== expectedOwner) return;
  clearTimeout(computerTargetCaptureExpiryTimer);
  computerTargetCaptureExpiryTimer = null;
  if (activeComputerTargetCapture) {
    activeComputerTargetCapture.dataUrl = '';
    if (activeComputerTargetCapture.observation) activeComputerTargetCapture.observation.dataUrl = '';
  }
  activeComputerTargetCapture = null;
}

function clearComputerSelectableWindows() {
  computerSelectableWindows.clear();
  computerSelectableWindowsExpiresAtMs = 0;
}

// 拖动只是把客户区原点挪了位置：客户区尺寸、dpi、显示器都没变时，旧截图里的图像坐标仍落在同一个控件上，
// 重锚继续比让用户重选重截更安全，因为判定依据（身份、尺寸、dpi、显示器）一条都没有放宽。
const {
  captureComputerWindowObservation,
  refreshComputerTargetWindowList,
} = createComputerWindowCapture({
  get computerOverlay() { return computerOverlay; },
  get computerV2Entry() { return computerV2Entry; },
  get nativeImage() { return nativeImage; },
  get systemScreenLocked() { return systemScreenLocked; },
  get quitting() { return quitting; },
  get screenAnalysisRequestInProgress() { return screenAnalysisRequestInProgress; },
  get screenCaptureInProgress() { return screenCaptureInProgress; }, set screenCaptureInProgress(value) { screenCaptureInProgress = value; },
  get log() { return log; },
  get screen() { return screen; },
  get desktopCapturer() { return desktopCapturer; },
  get screenCaptureEpoch() { return screenCaptureEpoch; },
  get getComputerDisplaySnapshot() { return getComputerDisplaySnapshot; },
  get normalizeDisplayFingerprint() { return normalizeDisplayFingerprint; },
  get getInspectableWindowSources() { return getInspectableWindowSources; },
  get parseWindowSourceHandle() { return parseWindowSourceHandle; },
  get sameDisplayFingerprint() { return sameDisplayFingerprint; },
  get sameClientDipSize() { return sameClientDipSize; },
  get runWindowsInputScript() { return runWindowsInputScript; },
  get resolveNativeDisplayId() { return resolveNativeDisplayId; },
  get readComputerWindowLease() { return readComputerWindowLease; },
  get readWindowAppIdentity() { return readWindowAppIdentity; },
  get app() { return app; },
  get path() { return path; },
  get computerEmptyThumbSources() { return computerEmptyThumbSources; },
  get encodeComputerObservation() { return encodeComputerObservation; },
  get cropComputerObservationToClient() { return cropComputerObservationToClient; },
  get createComputerTargetBinding() { return createComputerTargetBinding; },
  get resolveOwnedPopupCaptureMapping() { return resolveOwnedPopupCaptureMapping; },
  get resolveCaptureMapping() { return resolveCaptureMapping; },
  get publishComputerGeometryDiagnostics() { return publishComputerGeometryDiagnostics; },
  get describeComputerTargetDrift() { return describeComputerTargetDrift; },
  get logComputerTargetReanchor() { return logComputerTargetReanchor; },
  get logComputerTargetDisplayReanchor() { return logComputerTargetDisplayReanchor; },
  get inspectComputerTargetBinding() { return inspectComputerTargetBinding; },
  get getDisplayOptions() { return getDisplayOptions; },
  get computerSelectableWindows() { return computerSelectableWindows; }, set computerSelectableWindows(value) { computerSelectableWindows = value; },
  get computerSelectableWindowsExpiresAtMs() { return computerSelectableWindowsExpiresAtMs; }, set computerSelectableWindowsExpiresAtMs(value) { computerSelectableWindowsExpiresAtMs = value; },
  get computerWindowCaptureNative() { return computerWindowCaptureNative; },
  get computerWindowCaptureSinkDir() { return COMPUTER_WINDOW_CAPTURE_SINK_DIR; },
  get computerInputWorkerWarm() { return computerInputWorkerWarm; },
});

// 确认这一步电脑操作的门控（核对卡片 + 原生弹窗 + 切回核验 + 回执消费）已搬进 desktop/computer-confirm-action.js。
// 依赖全部惰性注入：原生对象与主进程状态只在真正用到时才取值；会被重新赋值的状态走 getter + setter。
const { confirmComputerAction } = createComputerConfirmAction({
  get classifyCommit() { return classifyCommit; },
  get collectComputerSubmitEvidence() { return collectComputerSubmitEvidence; },
  get submitEvidenceBinding() { return submitEvidenceBinding; },
  get submitEvidenceSummary() { return submitEvidenceSummary; },
  get actionReviewKey() { return actionReviewKey; },
  get computerActionReviews() { return computerActionReviews; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get computerRequestIsCurrent() { return computerRequestIsCurrent; },
  get log() { return log; },
  get logComputerDiagnostic() { return logComputerDiagnostic; },
  get runWindowsInputScript() { return runWindowsInputScript; },
  get computerNativeTarget() { return computerNativeTarget; },
  get nativeFieldContextRequired() { return nativeFieldContextRequired; },
  get logicalFocusProof() { return logicalFocusProof; },
  get restoredTextFocusProof() { return restoredTextFocusProof; },
  get inspectComputerTargetBinding() { return inspectComputerTargetBinding; },
  get captureComputerWindowObservation() { return captureComputerWindowObservation; },
  get computerFocusFailureReason() { return computerFocusFailureReason; },
  get showComputerNativeConfirmation() { return showComputerNativeConfirmation; },
  get computerTaskPreview() { return computerTaskPreview; },
  get computerOverlay() { return computerOverlay; },
  get activeDesktopToolRequest() { return activeDesktopToolRequest; },
  get systemScreenLocked() { return systemScreenLocked; },
  get pendingSubmitEvidence() { return pendingSubmitEvidence; },
  set pendingSubmitEvidence(value) { pendingSubmitEvidence = value; },
  get computerNativeDialogDepth() { return computerNativeDialogDepth; },
  set computerNativeDialogDepth(value) { computerNativeDialogDepth = value; },
  get BrowserWindow() { return BrowserWindow; },
  get dialog() { return dialog; },
});

// 「继续」的两个续跑函数已搬进 desktop/computer-resume.js，这里只按依赖注入装回来。
// 依赖全部惰性 getter，注册时一个都不取值：这两个函数在启动阶段还没被调用，取值会把 electron
// 原生对象和主进程状态提前读一遍。两个函数都不改写模块级状态，因此没有 setter。
const { resumeLeaseComputerAssistRaw, resumeComputerAssist } = createComputerResume({
  get COMPUTER_RESUME_FOCUS_ATTEMPTS() { return COMPUTER_RESUME_FOCUS_ATTEMPTS; },
  get COMPUTER_RESUME_FOCUS_INTERVAL_MS() { return COMPUTER_RESUME_FOCUS_INTERVAL_MS; },
  get LEASE_FOREGROUND_RETRY_BUDGET_MS() { return LEASE_FOREGROUND_RETRY_BUDGET_MS; },
  get LEASE_FOREGROUND_RETRY_MS() { return LEASE_FOREGROUND_RETRY_MS; },
  get LEASE_TRANSIENT_FOREGROUND_REASONS() { return LEASE_TRANSIENT_FOREGROUND_REASONS; },
  get LEASE_VERIFY_FOREGROUND_BUDGET_MS() { return LEASE_VERIFY_FOREGROUND_BUDGET_MS; },
  get LEASE_VERIFY_FOREGROUND_REASONS() { return LEASE_VERIFY_FOREGROUND_REASONS; },
  get activeComputerAssist() { return activeComputerAssist; },
  get activeComputerStartupWait() { return activeComputerStartupWait; },
  get adoptRebuiltComputerWindowLease() { return adoptRebuiltComputerWindowLease; },
  get app() { return app; },
  get attemptComputerStartupFocus() { return attemptComputerStartupFocus; },
  get cancelComputerAssist() { return cancelComputerAssist; },
  get captureComputerWindowObservation() { return captureComputerWindowObservation; },
  get computerFocusFailureReason() { return computerFocusFailureReason; },
  get computerOverlay() { return computerOverlay; },
  get computerTaskPreview() { return computerTaskPreview; },
  get computerV2Entry() { return computerV2Entry; },
  get confirmComputerPopupScope() { return confirmComputerPopupScope; },
  get createComputerResumeWait() { return createComputerResumeWait; },
  get crypto() { return crypto; },
  get deferComputerPostInputObservation() { return deferComputerPostInputObservation; },
  get desktopToolSnapshots() { return desktopToolSnapshots; },
  get findBlockedWindowSource() { return findBlockedWindowSource; },
  get frameKey() { return frameKey; },
  get getComputerDisplaySnapshot() { return getComputerDisplaySnapshot; },
  get getInspectableWindowSources() { return getInspectableWindowSources; },
  get inspectComputerTargetBinding() { return inspectComputerTargetBinding; },
  get log() { return log; },
  get logComputerDiagnostic() { return logComputerDiagnostic; },
  get parseWindowSourceHandle() { return parseWindowSourceHandle; },
  get path() { return path; },
  get pauseComputerAssist() { return pauseComputerAssist; },
  get preferences() { return preferences; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get publishComputerTaskPreview() { return publishComputerTaskPreview; },
  get quitting() { return quitting; },
  get readComputerWindowLease() { return readComputerWindowLease; },
  get readWindowAppIdentity() { return readWindowAppIdentity; },
  get rebindComputerApplicationWindow() { return rebindComputerApplicationWindow; },
  get recordComputerTextObservation() { return recordComputerTextObservation; },
  get rejectComputerLeaseRecovery() { return rejectComputerLeaseRecovery; },
  get requestApi() { return requestApi; },
  get resumeLeaseComputerAssist() { return resumeLeaseComputerAssist; },
  get runWindowsInputScript() { return runWindowsInputScript; },
  get sameDisplayFingerprint() { return sameDisplayFingerprint; },
  get systemScreenLocked() { return systemScreenLocked; },
});

// Windows 输入助手的一次性启动与结果归一已搬进 desktop/computer-input-runner.js，这里只按依赖
// 注入装回来。依赖全部惰性 getter：注册时一个都不取值，否则会把 electron 原生对象和主进程状态
// 提前读一遍。输入子进程句柄仍是 main.js 的模块级状态，所以 getter + setter 成对注入。
const { runWindowsInputScriptRaw } = createComputerInputRunner({
  get app() { return app; },
  get path() { return path; },
  get activeComputerAssist() { return activeComputerAssist; },
  get validInputMarker() { return validInputMarker; },
  get COMPUTER_INPUT_WORKER_ENABLED() { return COMPUTER_INPUT_WORKER_ENABLED; },
  get computerInputWorkerRequest() { return computerInputWorkerRequest; },
  get log() { return log; },
  get spawn() { return spawn; },
  get activeWindowsInputChild() { return activeWindowsInputChild; },
  set activeWindowsInputChild(value) { activeWindowsInputChild = value; },
});

// 电脑协助的启动编排已搬进 desktop/computer-start.js：这里只按依赖注入把它装回来。依赖全部惰性
// getter —— 注册时一个都不取值，否则会把 electron 原生对象和主进程状态提前读一遍。
// activeComputerAssist / computerNativeDialogDepth / computerStartupFocusInProgress 仍是本文件的
// 模块级状态（清理与刷新路径要读写它们），所以这三个 getter + setter 成对注入。
// 注入块刻意放在所有测试 vm 切片段之外：两种切片分别从 publishComputerTaskPreview 与
// logComputerTargetReanchor 起算，所以它既不进那段大切片，也不进下面这段小切片。
const { startComputerAssist } = createComputerStart({
  get COMPUTER_STARTUP_FOCUS_ATTEMPTS() { return COMPUTER_STARTUP_FOCUS_ATTEMPTS; },
  get COMPUTER_STARTUP_FOCUS_RETRY_MS() { return COMPUTER_STARTUP_FOCUS_RETRY_MS; },
  get activeComputerAssist() { return activeComputerAssist; },
  set activeComputerAssist(value) { activeComputerAssist = value; },
  get activeComputerTargetCapture() { return activeComputerTargetCapture; },
  get activeScreenAssistRun() { return activeScreenAssistRun; },
  get appToken() { return appToken; },
  get attemptComputerStartupFocus() { return attemptComputerStartupFocus; },
  get awaitComputerStartupFocusSettle() { return awaitComputerStartupFocusSettle; },
  get backendReady() { return backendReady; },
  get cancelComputerAssist() { return cancelComputerAssist; },
  get captureComputerWindowObservation() { return captureComputerWindowObservation; },
  get clearActiveComputerTargetCapture() { return clearActiveComputerTargetCapture; },
  get clearComputerSelectableWindows() { return clearComputerSelectableWindows; },
  get computerLeaseFailureMessage() { return computerLeaseFailureMessage; },
  get computerNativeDialogDepth() { return computerNativeDialogDepth; },
  set computerNativeDialogDepth(value) { computerNativeDialogDepth = value; },
  get computerOverlay() { return computerOverlay; },
  get computerOwnedDraftHost() { return computerOwnedDraftHost; },
  get computerStartupFailureText() { return computerStartupFailureText; },
  get computerStartupFocusInProgress() { return computerStartupFocusInProgress; },
  set computerStartupFocusInProgress(value) { computerStartupFocusInProgress = value; },
  get computerStartupFocusRetryReason() { return computerStartupFocusRetryReason; },
  get computerStartupStopText() { return computerStartupStopText; },
  get computerTaskAbortResult() { return computerTaskAbortResult; },
  get computerTaskPreview() { return computerTaskPreview; },
  get computerTaskTelemetry() { return computerTaskTelemetry; },
  get computerV2Entry() { return computerV2Entry; },
  get createComputerAssistSession() { return createComputerAssistSession; },
  get createComputerGoalEvidence() { return createComputerGoalEvidence; },
  get createComputerResourceLifecycle() { return createComputerResourceLifecycle; },
  get crypto() { return crypto; },
  get dialog() { return dialog; },
  get initializeComputerTaskApplications() { return initializeComputerTaskApplications; },
  get initializeComputerWindowLease() { return initializeComputerWindowLease; },
  get inspectComputerTargetBinding() { return inspectComputerTargetBinding; },
  get log() { return log; },
  get logComputerDiagnostic() { return logComputerDiagnostic; },
  get mainWindow() { return mainWindow; },
  get preferences() { return preferences; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get publishComputerTaskPreview() { return publishComputerTaskPreview; },
  get quitting() { return quitting; },
  get releaseComputerWindowLease() { return releaseComputerWindowLease; },
  get requestApi() { return requestApi; },
  get screenAnalysisRequestInProgress() { return screenAnalysisRequestInProgress; },
  get systemScreenLocked() { return systemScreenLocked; },
  get waitForPreparationResume() { return waitForPreparationResume; },
});

// 桌面工具轮询已搬进 desktop/desktop-tool-pump.js，这里只按依赖注入把它装回来。依赖全部惰性
// getter —— 注册时一个都不取值，否则会把主进程状态提前读一遍。
// desktopToolPumpRunning / activeDesktopToolRequest 仍是本文件的模块级状态（取消、退出与清理
// 路径要读写它们），所以这两个 getter + setter 成对注入。
// 注入块刻意放在所有测试 vm 切片段之外：两种切片分别从 publishComputerTaskPreview 与
// logComputerTargetReanchor 起算，所以它既不进那段大切片，也不进下面这段小切片。
const { runDesktopToolPump } = createDesktopToolPump({
  get activeComputerAssist() { return activeComputerAssist; },
  get activeDesktopToolRequest() { return activeDesktopToolRequest; },
  set activeDesktopToolRequest(value) { activeDesktopToolRequest = value; },
  get activeScreenAssistRun() { return activeScreenAssistRun; },
  get appToken() { return appToken; },
  get backendReady() { return backendReady; },
  get cancelActiveDesktopToolRequest() { return cancelActiveDesktopToolRequest; },
  get computerStepOutcome() { return computerStepOutcome; },
  get desktopToolPumpRecovery() { return desktopToolPumpRecovery; },
  get desktopToolPumpRunning() { return desktopToolPumpRunning; },
  set desktopToolPumpRunning(value) { desktopToolPumpRunning = value; },
  get desktopToolTargets() { return desktopToolTargets; },
  get executeDesktopToolRequest() { return executeDesktopToolRequest; },
  get handleComputerToolRequest() { return handleComputerToolRequest; },
  get handleDesktopToolAction() { return handleDesktopToolAction; },
  get inspectDesktopToolUi() { return inspectDesktopToolUi; },
  get listDesktopToolWindows() { return listDesktopToolWindows; },
  get log() { return log; },
  get logComputerDiagnostic() { return logComputerDiagnostic; },
  get normalizeDesktopToolRequest() { return normalizeDesktopToolRequest; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get quitting() { return quitting; },
  get requestApi() { return requestApi; },
  get resolveDesktopToolDeadline() { return resolveDesktopToolDeadline; },
  get systemScreenLocked() { return systemScreenLocked; },
});

// 电脑协助总入口已搬进 desktop/computer-tool-request.js，这里只按依赖注入把它装回来。依赖全部惰性
// getter —— 创建时一个都不取值，否则会把主进程状态提前读一遍。这 67 个名字在函数体里只读
// （0 处标识符赋值、0 处成员赋值），所以没有 setter。
// 注入块刻意放在所有测试 vm 切片段之外：两种切片分别从 publishComputerTaskPreview 与
// logComputerTargetReanchor 起算，所以它既不进那段大切片，也不进下面这两段小切片。
const { executeComputerToolRequest } = createComputerToolRequest({
  get ACTION_LABELS() { return ACTION_LABELS; },
  get FRESH_INSPECTION_REFUSAL_LIMIT() { return FRESH_INSPECTION_REFUSAL_LIMIT; },
  get NAMED_REPROVE_LIMIT() { return NAMED_REPROVE_LIMIT; },
  get NAMED_SCROLL_PLAN() { return NAMED_SCROLL_PLAN; },
  get NAMED_SEARCH_SETTLE_MS() { return NAMED_SEARCH_SETTLE_MS; },
  get VALUE_WRITE_CONSENT_MS() { return VALUE_WRITE_CONSENT_MS; },
  get ZERO_INPUT_REFUSALS() { return ZERO_INPUT_REFUSALS; },
  get activeComputerAssist() { return activeComputerAssist; },
  get askComputerTaskQuestion() { return askComputerTaskQuestion; },
  get computerApplicationTargetRisk() { return computerApplicationTargetRisk; },
  get computerApplicationTargetRiskReason() { return computerApplicationTargetRiskReason; },
  get computerDragUnsafeControl() { return computerDragUnsafeControl; },
  get computerFocusRestoreTarget() { return computerFocusRestoreTarget; },
  get computerNativeTarget() { return computerNativeTarget; },
  get computerNativeThrowReceipt() { return computerNativeThrowReceipt; },
  get computerNativeValueWrite() { return computerNativeValueWrite; },
  get computerObservationToolDeps() { return computerObservationToolDeps; },
  get computerOcr() { return computerOcr; },
  get computerRequestIsCurrent() { return computerRequestIsCurrent; },
  get computerTargetConfirmationPhrase() { return computerTargetConfirmationPhrase; },
  get computerTargetRiskPhrase() { return computerTargetRiskPhrase; },
  get computerTargetRiskReason() { return computerTargetRiskReason; },
  get computerTargetStopMessage() { return computerTargetStopMessage; },
  get computerValueWriteKey() { return computerValueWriteKey; },
  get confirmComputerAction() { return confirmComputerAction; },
  get confirmationInterruptedReceipt() { return confirmationInterruptedReceipt; },
  get crypto() { return crypto; },
  get dismissNamedTargetSearch() { return dismissNamedTargetSearch; },
  get forgetValueWriteConsent() { return forgetValueWriteConsent; },
  get handleComputerConditionWait() { return handleComputerConditionWait; },
  get handleComputerReadOnlyObservation() { return handleComputerReadOnlyObservation; },
  get inspectComputerOrdinaryField() { return inspectComputerOrdinaryField; },
  get inspectComputerTargetBinding() { return inspectComputerTargetBinding; },
  get isUnlabelledEditTarget() { return isUnlabelledEditTarget; },
  get isWindowControlPoint() { return isWindowControlPoint; },
  get log() { return log; },
  get logComputerDiagnostic() { return logComputerDiagnostic; },
  get mapComputerInputAction() { return mapComputerInputAction; },
  get nativeFieldContextRequired() { return nativeFieldContextRequired; },
  get nativeFieldScope() { return nativeFieldScope; },
  get normalizeClarification() { return normalizeClarification; },
  get ordinaryFieldAction() { return ordinaryFieldAction; },
  get performComputerElementTextTool() { return performComputerElementTextTool; },
  get performComputerNativeInput() { return performComputerNativeInput; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get publishComputerGeometryDiagnostics() { return publishComputerGeometryDiagnostics; },
  get readComputerHitMetadata() { return readComputerHitMetadata; },
  get recoverNativeProbe() { return recoverNativeProbe; },
  get refAimedComputerTarget() { return refAimedComputerTarget; },
  get refIdentityDrift() { return refIdentityDrift; },
  get refMissingMessage() { return refMissingMessage; },
  get refreshComputerWindowLease() { return refreshComputerWindowLease; },
  get rememberValueWriteConsent() { return rememberValueWriteConsent; },
  get requiresComputerActionConfirmation() { return requiresComputerActionConfirmation; },
  get restoredTextFocusProof() { return restoredTextFocusProof; },
  get reuseValueWriteConsent() { return reuseValueWriteConsent; },
  get rollbackComputerStep() { return rollbackComputerStep; },
  get runValueWriteConsentFor() { return runValueWriteConsentFor; },
  get runWindowsInputScript() { return runWindowsInputScript; },
  get scrollForNamedTarget() { return scrollForNamedTarget; },
  get searchFieldEnterRefusal() { return searchFieldEnterRefusal; },
  get searchForNamedTarget() { return searchForNamedTarget; },
  get snapComputerPoint() { return snapComputerPoint; },
  get staleRefIdentity() { return staleRefIdentity; },
  get staleRefMessage() { return staleRefMessage; },
  get stopComputerSessionForSafety() { return stopComputerSessionForSafety; },
  get switchComputerApplication() { return switchComputerApplication; },
});

// 电脑工具路由已搬进 desktop/computer-tool-router.js，这里只按依赖注入把它装回来。依赖全部惰性
// getter —— 注入时一个都不取值，否则会把主进程状态提前读一遍。这 54 个名字在函数体里只读
// （0 处标识符赋值、0 处成员赋值），所以没有 setter。
// 注入块刻意放在所有测试 vm 切片段之外：上方锚点是 createComputerToolRequest 注入块的结尾
// });，下方锚点是 function logComputerTargetReanchor —— 两种切片分别从 publishComputerTaskPreview
// 与 logComputerTargetReanchor 起算，所以它既不进那段大切片，也不进下面这段小切片。
// 与 desktop/computer-tool-request.js 是一个环：这里的 handleComputerToolRequest 经 deps 调
// executeComputerToolRequest，对方又经 deps 的 performComputerElementTextTool /
// performComputerNativeInput 回到本模块 —— 两边都是惰性取值，创建期不会互相解析。
const {
  askComputerTaskQuestion, computerApplicationTargetRisk, computerApplicationTargetRiskReason,
  computerFocusFailureReason, computerObservationToolDeps, computerTargetConfirmationPhrase,
  computerTargetRiskPhrase, computerTargetStopMessage, handleComputerToolRequest,
  performComputerElementTextTool, performComputerNativeInput,
} = createComputerToolRouter({
  get ACTION_LABELS() { return ACTION_LABELS; },
  get RESUME_PENDING_WAIT_MS() { return RESUME_PENDING_WAIT_MS; },
  get ZERO_INPUT_REFUSALS() { return ZERO_INPUT_REFUSALS; },
  get ZERO_INPUT_ROLLBACK_TOOLS() { return ZERO_INPUT_ROLLBACK_TOOLS; },
  get activeComputerAssist() { return activeComputerAssist; },
  get activeDesktopToolRequest() { return activeDesktopToolRequest; },
  get captureComputerAssistNextObservation() { return captureComputerAssistNextObservation; },
  get captureComputerWindowObservation() { return captureComputerWindowObservation; },
  get classifyComputerTarget() { return classifyComputerTarget; },
  get computerClarifications() { return computerClarifications; },
  get computerFocusRestoreTarget() { return computerFocusRestoreTarget; },
  get computerNativeDialogDepth() { return computerNativeDialogDepth; },
  get computerNativeTarget() { return computerNativeTarget; },
  get computerOverlay() { return computerOverlay; },
  get computerRequestIsCurrent() { return computerRequestIsCurrent; },
  get computerStepInputIssued() { return computerStepInputIssued; },
  get computerTargetRiskReason() { return computerTargetRiskReason; },
  get computerTaskPreview() { return computerTaskPreview; },
  get computerV2Entry() { return computerV2Entry; },
  get confirmComputerAction() { return confirmComputerAction; },
  get confirmationInterruptedReceipt() { return confirmationInterruptedReceipt; },
  get createComputerResourceLifecycle() { return createComputerResourceLifecycle; },
  get desktopToolSnapshots() { return desktopToolSnapshots; },
  get desktopToolTargets() { return desktopToolTargets; },
  get encodeComputerObservation() { return encodeComputerObservation; },
  get encodeComputerZoom() { return encodeComputerZoom; },
  get executeComputerToolRequest() { return executeComputerToolRequest; },
  get formatComputerStepAudit() { return formatComputerStepAudit; },
  get handleDesktopToolAction() { return handleDesktopToolAction; },
  get inspectComputerTargetBinding() { return inspectComputerTargetBinding; },
  get inspectComputerTextSource() { return inspectComputerTextSource; },
  get inspectDesktopToolUi() { return inspectDesktopToolUi; },
  get isTaskStopChoice() { return isTaskStopChoice; },
  get isUnlabelledEditTarget() { return isUnlabelledEditTarget; },
  get log() { return log; },
  get logComputerDiagnostic() { return logComputerDiagnostic; },
  get logicalFocusProof() { return logicalFocusProof; },
  get nativeFieldContextRequired() { return nativeFieldContextRequired; },
  get nativeImage() { return nativeImage; },
  get observationFailureDiagnostic() { return observationFailureDiagnostic; },
  get pointerIssuedDiagnostic() { return pointerIssuedDiagnostic; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get publishComputerGeometryDiagnostics() { return publishComputerGeometryDiagnostics; },
  get quitting() { return quitting; },
  get recoverComputerPostInputObservation() { return recoverComputerPostInputObservation; },
  get rollbackComputerStep() { return rollbackComputerStep; },
  get rotateComputerObservation() { return rotateComputerObservation; },
  get runWindowsInputScript() { return runWindowsInputScript; },
  get settleComputerToolStep() { return settleComputerToolStep; },
  get stopComputerSessionForSafety() { return stopComputerSessionForSafety; },
  get systemScreenLocked() { return systemScreenLocked; },
  get waitForComputerState() { return waitForComputerState; },
  get zeroInputCaughtStep() { return zeroInputCaughtStep; },
  get zeroInputStepConsumed() { return zeroInputStepConsumed; },
});

// 目标绑定族（租约读取 + 两条重锚日志 + 核验 + 改绑）已搬进 desktop/computer-target-binding.js，
// 这里只按依赖注入把它装回来。依赖全部惰性 getter —— 注入时一个都不取值，否则会把主进程状态
// （以及下面才声明的 REBIND_* 常量）提前读一遍。这 39 个名字在函数体里只读（0 处标识符赋值、
// 0 处成员赋值），所以没有 setter。
// deps 里的 createComputerTargetBinding 指 ./computer-window-target 的绑定构造函数，与本文件
// 工厂同名不同物，所以工厂在文件头用 createComputerTargetBindingModule 别名导入。
// 注入块刻意放在所有测试 vm 切片段之外：上方锚点是 createComputerToolRouter 注入块的结尾 });，
// 下方锚点是 desktop-tool-uia 的注入块（第十刀起；本刀搬走的 logComputerTargetReanchor、第十刀搬走的
// inspectWindowWithUia 都不再是本文件的锚点），所以它既不进那段大切片，也不进下面那几段小切片。
const {
  readComputerWindowLease, logComputerTargetReanchor, logComputerTargetDisplayReanchor,
  inspectComputerTargetBinding, rebindComputerApplicationWindow,
} = createComputerTargetBindingModule({
  get REBINDABLE_STATUSES() { return REBINDABLE_STATUSES; },
  get REBIND_CANDIDATE_LIMIT() { return REBIND_CANDIDATE_LIMIT; },
  get REBIND_DEFERRED_STATUSES() { return REBIND_DEFERRED_STATUSES; },
  get REBIND_ROUNDS() { return REBIND_ROUNDS; },
  get REBIND_ROUND_DELAY_MS() { return REBIND_ROUND_DELAY_MS; },
  get __dirname() { return __dirname; },
  get activeComputerAssist() { return activeComputerAssist; },
  get app() { return app; },
  get captureComputerWindowObservation() { return captureComputerWindowObservation; },
  get computerNativeTarget() { return computerNativeTarget; },
  get computerRectText() { return computerRectText; },
  get computerTaskPreview() { return computerTaskPreview; },
  get computerV2Entry() { return computerV2Entry; },
  get createComputerTargetBinding() { return createComputerTargetBinding; },
  get createComputerWindowLease() { return createComputerWindowLease; },
  get crypto() { return crypto; },
  get describeComputerTargetDrift() { return describeComputerTargetDrift; },
  get desktopToolSnapshots() { return desktopToolSnapshots; },
  get getComputerDisplaySnapshot() { return getComputerDisplaySnapshot; },
  get getInspectableWindowSources() { return getInspectableWindowSources; },
  get log() { return log; },
  get parseWindowSourceHandle() { return parseWindowSourceHandle; },
  get path() { return path; },
  get process() { return process; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get quitting() { return quitting; },
  get readWindowAppIdentity() { return readWindowAppIdentity; },
  get readWindowLease() { return readWindowLease; },
  get resolveNativeDisplayId() { return resolveNativeDisplayId; },
  get runWindowsAppHost() { return runWindowsAppHost; },
  get runWindowsInputScript() { return runWindowsInputScript; },
  get sameAppIdentity() { return sameAppIdentity; },
  get sameDisplayFingerprint() { return sameDisplayFingerprint; },
  get screen() { return screen; },
  get screenCaptureEpoch() { return screenCaptureEpoch; },
  get selectInspectableWindowSources() { return selectInspectableWindowSources; },
  get systemScreenLocked() { return systemScreenLocked; },
  get waitForComputerState() { return waitForComputerState; },
  get watchComputerApplicationLease() { return watchComputerApplicationLease; },
});


// 桌面工具 UIA 族（inspectWindowWithUia / listDesktopToolWindows / inspectDesktopToolUi /
// invokeWindowButtonWithUia / setWindowTextWithUia / performUiaActionRequest）已整段搬进
// desktop/desktop-tool-uia.js（批次 4 第十刀），工厂 createDesktopToolUia 在文件头导入。
// 21 个自由标识符全部惰性注入（工厂创建时一个都不取值，mainWindow / dialog 也是）；
// 其中只有 uiaScanInProgress 与 uiaActionInProgress 在段内会被赋值，所以这两个是
// getter + setter 成对，其余 19 个只有 getter。
// 模块导出 6 个函数，main.js 只绑定 4 个：invokeWindowButtonWithUia / setWindowTextWithUia
// 只被段内的 performUiaActionRequest 调用，main.js 里没有别的引用（绑进来就是 no-unused-vars）。
// 注入块刻意放在所有测试 vm 切片段之外：上方锚点是第九刀 computer-target-binding 注入块的结尾 });，
// 下方锚点是控件操作请求的入口函数 handleUiaActionRequest（函数声明本身，不是这句注释）。
const {
  inspectWindowWithUia, listDesktopToolWindows, inspectDesktopToolUi, performUiaActionRequest,
} = createDesktopToolUia({
  get runUiaScript() { return runUiaScript; },
  get normalizeUiaSnapshot() { return normalizeUiaSnapshot; },
  get screenCaptureEpoch() { return screenCaptureEpoch; },
  get systemScreenLocked() { return systemScreenLocked; },
  get filterSourcesToDisplay() { return filterSourcesToDisplay; },
  get getInspectableWindowSources() { return getInspectableWindowSources; },
  get desktopToolTargets() { return desktopToolTargets; },
  get uiaScanInProgress() { return uiaScanInProgress; },
  set uiaScanInProgress(value) { uiaScanInProgress = value; },
  get uiaActionInProgress() { return uiaActionInProgress; },
  set uiaActionInProgress(value) { uiaActionInProgress = value; },
  get inspectComputerTargetBinding() { return inspectComputerTargetBinding; },
  get parseWindowSourceHandle() { return parseWindowSourceHandle; },
  get desktopToolSnapshots() { return desktopToolSnapshots; },
  get canOfferUiaInvoke() { return canOfferUiaInvoke; },
  get canOfferUiaValue() { return canOfferUiaValue; },
  get resolveOwnedPopupCaptureMapping() { return resolveOwnedPopupCaptureMapping; },
  get resolveCaptureMapping() { return resolveCaptureMapping; },
  get publicReadOnlySnapshot() { return publicReadOnlySnapshot; },
  get formatUiaRuntimeId() { return formatUiaRuntimeId; },
  get normalizeUiaTextInput() { return normalizeUiaTextInput; },
  get mainWindow() { return mainWindow; },
  get dialog() { return dialog; },
});

// 电脑协助的任务生命周期控制（pauseComputerAssist / cancelComputerAssist）已搬进
// desktop/computer-assist-control.js（批次 4 第十一刀），工厂 createComputerAssistControl 在文件头导入。
// 27 个自由标识符全部惰性注入：工厂创建时一个都不取值 —— activeComputerAssist / tray / appToken /
// backendReady 都是主进程状态，取值那一刻就会把「暂停或取消的是哪一轮」拍死。
// 其中只有 activeComputerAssist 在段内被赋值（取消收尾要清空单任务槽），所以它 getter + setter 成对，
// 其余 26 个只有 getter；段内那 3 处 cancelComputerAssist 互调走的是模块里的本名，不经 deps。
// 注入块刻意放在所有测试 vm 切片段之外：上方锚点是第十刀 desktop-tool-uia 注入块的结尾 });，
// 下方锚点是控件操作请求的入口。把这一大段装进沙箱的三个测试
// （computer-assist-flow / computer-assist-cleanup / computer-multi-app）都从本块之后的任务预览发布函数起切，
// 所以本块与所有切片重叠 0 段。
const {
  pauseComputerAssist, cancelComputerAssist,
} = createComputerAssistControl({
  get activeComputerAssist() { return activeComputerAssist; },
  set activeComputerAssist(value) { activeComputerAssist = value; },
  get activeComputerStartupWait() { return activeComputerStartupWait; },
  get appToken() { return appToken; },
  get backendReady() { return backendReady; },
  get buildTrayMenu() { return buildTrayMenu; },
  get cancelActiveDesktopToolRequest() { return cancelActiveDesktopToolRequest; },
  get clearActiveComputerTargetCapture() { return clearActiveComputerTargetCapture; },
  get clearComputerSelectableWindows() { return clearComputerSelectableWindows; },
  get computerActionReviews() { return computerActionReviews; },
  get computerClarifications() { return computerClarifications; },
  get computerOverlay() { return computerOverlay; },
  get computerOwnedDraftHost() { return computerOwnedDraftHost; },
  get computerSemanticHost() { return computerSemanticHost; },
  get computerTaskPreview() { return computerTaskPreview; },
  get computerV2Entry() { return computerV2Entry; },
  get createComputerResourceLifecycle() { return createComputerResourceLifecycle; },
  get desktopToolSnapshots() { return desktopToolSnapshots; },
  get desktopToolTargets() { return desktopToolTargets; },
  get log() { return log; },
  get logComputerDiagnostic() { return logComputerDiagnostic; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get quitting() { return quitting; },
  get releaseComputerWindowLease() { return releaseComputerWindowLease; },
  get requestApi() { return requestApi; },
  get stopAutoResume() { return stopAutoResume; },
  get systemScreenLocked() { return systemScreenLocked; },
  get tray() { return tray; },
});
// 窗口租约的获取 / 释放 / 重建这一族 7 个函数已搬进
// desktop/computer-lease-rebuild.js（批次 4 第十二刀），工厂 createComputerLeaseRebuild 在文件头导入。
// 43 个自由标识符全部惰性注入：工厂创建时一个都不取值 —— activeComputerAssist / activeComputerStartupWait /
// computerV2Entry 都是主进程状态，取值那一刻就会把「换的是哪一轮租约」拍死。
// 其中只有 activeComputerStartupWait 在段内被赋值（新等待顶替旧等待、收尾置空），所以它 getter + setter 成对，
// 其余 42 个只有 getter；段内那 6 处互调（5 处 releaseComputerWindowLease / 1 处 adoptMovedComputerWindow）
// 走的是模块里的本名，不经 deps。
// （adoptMovedComputerWindow 只被模块内的 initializeComputerWindowLease 调用，main.js 这边不导入它。）
// 注入块刻意放在所有测试 vm 切片段之外：上方锚点是第十一刀 desktop/computer-assist-control 注入块的结尾 });，
// 下方锚点是控件操作请求的入口。把这一大段装进沙箱的三个测试
// （computer-assist-flow / computer-assist-cleanup / computer-multi-app）都从本块之后的任务预览发布函数起切，
// 所以本块与所有切片重叠 0 段。
const {
  adoptRebuiltComputerWindowLease, awaitComputerStartupFocusSettle, initializeComputerWindowLease, recoverLostComputerWindow, refreshComputerWindowLease, releaseComputerWindowLease,
} = createComputerLeaseRebuild({
  get AUTO_RESUME_FIRST_DELAY_MS() { return AUTO_RESUME_FIRST_DELAY_MS; },
  get COMPUTER_STARTUP_SETTLE_BUDGET_MS() { return COMPUTER_STARTUP_SETTLE_BUDGET_MS; },
  get COMPUTER_STARTUP_SETTLE_INTERVAL_MS() { return COMPUTER_STARTUP_SETTLE_INTERVAL_MS; },
  get LEASE_AUTO_RELOCK_WAIT_MS() { return LEASE_AUTO_RELOCK_WAIT_MS; },
  get REBIND_DEFERRED_STATUSES() { return REBIND_DEFERRED_STATUSES; },
  get REBUILT_WINDOW_CANDIDATE_LIMIT() { return REBUILT_WINDOW_CANDIDATE_LIMIT; },
  get activeComputerAssist() { return activeComputerAssist; },
  get activeComputerStartupWait() { return activeComputerStartupWait; },
  set activeComputerStartupWait(value) { activeComputerStartupWait = value; },
  get app() { return app; },
  get attemptComputerStartupFocus() { return attemptComputerStartupFocus; },
  get cancelComputerAssist() { return cancelComputerAssist; },
  get computerNativeTarget() { return computerNativeTarget; },
  get computerStartupFailureText() { return computerStartupFailureText; },
  get computerStartupFocusRetryReason() { return computerStartupFocusRetryReason; },
  get computerStartupStopText() { return computerStartupStopText; },
  get computerV2Entry() { return computerV2Entry; },
  get createComputerStartupWait() { return createComputerStartupWait; },
  get createComputerTargetBinding() { return createComputerTargetBinding; },
  get createComputerWindowLease() { return createComputerWindowLease; },
  get findBlockedWindowSource() { return findBlockedWindowSource; },
  get getComputerDisplaySnapshot() { return getComputerDisplaySnapshot; },
  get getInspectableWindowSources() { return getInspectableWindowSources; },
  get inspectComputerTargetBinding() { return inspectComputerTargetBinding; },
  get isPureWindowMove() { return isPureWindowMove; },
  get log() { return log; },
  get parseWindowSourceHandle() { return parseWindowSourceHandle; },
  get path() { return path; },
  get pauseComputerAssist() { return pauseComputerAssist; },
  get preferences() { return preferences; },
  get publishComputerAssistStatus() { return publishComputerAssistStatus; },
  get readWindowAppIdentity() { return readWindowAppIdentity; },
  get readWindowLease() { return readWindowLease; },
  get rebindComputerApplicationWindow() { return rebindComputerApplicationWindow; },
  get resolveCaptureMapping() { return resolveCaptureMapping; },
  get resumeLeaseComputerAssist() { return resumeLeaseComputerAssist; },
  get runWindowsInputScript() { return runWindowsInputScript; },
  get sameAppIdentity() { return sameAppIdentity; },
  get sameRect() { return sameRect; },
  get sameWindowTitle() { return sameWindowTitle; },
  get scheduleAutoResume() { return scheduleAutoResume; },
  get syncComputerNotification() { return syncComputerNotification; },
  get systemScreenLocked() { return systemScreenLocked; },
  get watchComputerApplicationLease() { return watchComputerApplicationLease; },
});

async function handleUiaActionRequest(event, payload, actionType) {
  if (!isTrustedMainFrame(event)) return { ok: false, status: 'denied', error: '控件操作请求来源无效。' };
  if (activeComputerAssist || computerV2Entry.isBusy()) return { ok: false, status: 'busy', error: '请先停止电脑任务，再手动操作控件。' };
  if (!payload || typeof payload.windowId !== 'string' || payload.windowId.length > 100) {
    return { ok: false, status: 'denied', error: '控件操作请求无效，请重新扫描目标窗口。' };
  }
  return performUiaActionRequest(uiaSnapshots, payload, actionType, { windowId: payload?.windowId });
}

function publishComputerTaskPreview(context) {
  if (activeComputerAssist !== context || context.cancelled || context.terminalStatus || systemScreenLocked || quitting
      || !['active', 'limit_reached'].includes(context.session.get().status)
      || (context.authorization && !computerV2Entry.isGrantCurrent(context.authorization))) return;
  computerTaskPreview.issue(context.observation, { expiresAtMs: context.session.get().expiresAtMs,
    step: context.session.get().steps + (context.authorization?.schedulingSteps || 0) });
  computerOverlay.phase('verified');
}
function logComputerDiagnostic(context, event, fields = {}) {
  try {
    const line = formatComputerDiagnostic(context, event, fields);
    if (line) log('Computer diagnostic', line);
  } catch { /* Observation must not change an execution decision or break cleanup. */ }
}

// 需要用户介入时推 Windows 右下角通知，用户处理完撤掉（2026-10-14 用户批准）。
// 背景：提问卡/核对卡弹在工作台里，用户常切在别的窗口看不到 → 任务干等到超时失败。
// 已在前台时不打扰；专注助手可能吞掉通知，所以同时保留 flashFrame 兜底。
let computerNotifier = null;
function focusWorkbenchForUser() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show(); mainWindow.focus(); mainWindow.flashFrame(true);
  } catch { /* 聚焦失败不影响任务本身 */ }
}
// 防御式：VM 测试夹具的切片里没有 createComputerNotifier，任何缺失都保持静默。
function syncComputerNotification(status, message) {
  try {
    if (!computerNotifier) computerNotifier = createComputerNotifier({ Notification, log });
    const row = notificationForStatus(status, message);
    if (row) {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) {
        computerNotifier.notify({ ...row, onActivate: focusWorkbenchForUser });
        mainWindow.flashFrame(true);
      } else computerNotifier.dismiss();
      return;
    }
    if (CLEAR_STATUSES.has(status)) computerNotifier.dismiss();
  } catch { /* 通知只是体验增强，绝不能影响执行决策或清理 */ }
}

// C4 diagnosis: turn one coordinate refusal into a bounded, anonymous geometry record
// so a real failure can be explained instead of guessed at from a screenshot. Numbers
// only - no title, handle, process id, path, text or image. It is published to the
// workspace progress line for the user, never to the model, and it cannot change a
// verdict: the caller has already decided by the time this runs. It lives here, inside
// the same region the main-process flow fixtures evaluate, so they exercise this code.
function publishComputerGeometryDiagnostics(source, stage, request, native) {
  try {
    const binding = source?.binding;
    if (!binding) return;
    // Only while a computer task is actually running. This line describes a step of one,
    // and publishing 'running' with no session would leave the workspace showing a task
    // that does not exist (window selection alone can reach the capture path).
    if (!activeComputerAssist && !activeComputerWebTask) return;
    const diagnostics = buildGeometryDiagnostics({ stage, mapping: source.mapping,
      imageWidth: source.mapping?.imageWidth ?? binding.imageWidth, imageHeight: source.mapping?.imageHeight ?? binding.imageHeight, request,
      expected: { expWindowRect: binding.windowRect, expClientRect: binding.clientRect, expDpi: binding.dpi },
      native, inputIssued: source.nativeInputOutcome === 'issued' ? true
        : ['pending', 'uncertain'].includes(source.nativeInputOutcome) ? null : false,
      displayDevice: binding.monitorDevice });
    if (!diagnostics) return;
    const line = describeGeometryDiagnostics(diagnostics);
    if (line) { log('Computer geometry diagnostic', line); publishComputerAssistStatus('running', line); }
  } catch { /* diagnosis must never affect the decision it describes */ }
}

// Crop a whole-window capture down to the client area so the picture the model reads
// and the region that can receive input become the same space. Best-effort: on any
// doubt (or any failure) the caller keeps the original capture, and the client-area
// check downstream is untouched either way.
function cropComputerObservationToClient(observation, windowRect, clientRect) {
  try {
    const crop = resolveClientCropRect({ windowRect, clientRect,
      imageWidth: observation?.imageWidth, imageHeight: observation?.imageHeight });
    if (!crop) return observation;
    const image = nativeImage.createFromDataURL(observation.dataUrl);
    if (!image || image.isEmpty()) return observation;
    const size = image.getSize();
    if (size.width !== observation.imageWidth || size.height !== observation.imageHeight) return observation;
    const cropped = encodeComputerObservation(image.crop(crop), (bytes) => nativeImage.createFromBuffer(bytes));
    return cropped || observation;
  } catch { return observation; }
}

function computerRequestIsCurrent(context, requestId) {
  const pending = activeDesktopToolRequest;
  const sessionStatus = context?.session?.get?.().status;
  return Boolean(!systemScreenLocked && !quitting && activeComputerAssist === context && !context.cancelled
    && (!context.authorization || computerV2Entry.isGrantCurrent(context.authorization))
    && (!context.windowLease || context.windowLease.live())
    && ['active', 'limit_reached'].includes(sessionStatus)
    && context.session.get().generation === context.activeGeneration
    && pending?.requestId === requestId && pending.runId === context.sessionId
    && pending.expiresAtMs > Date.now() + 500);
}

// 「窗口回来了就自己继续」：只在租约丢失、且这次暂停不是人按的那一下时才启用。
// 人按过暂停 = 他要离开，程序不许猜；窗口被应用自己换掉（登录成功换主窗）= 他要它继续，
// 只是登录还没完。每轮只做一次「找接替窗口 + 重拍」，全程零输入，绝不重放已经发出的动作。
const AUTO_RESUME_FIRST_DELAY_MS = 1_000;
const AUTO_RESUME_RETRY_MS = 5_000;
// 探测帧不再等 WGC 首帧之后，一次「窗口回来了」只要约 1 秒；倒计时只用来把「立即停止」留在界面上
// 让人能按住手，0.6 秒够点，再长就是白等。文案由同一个常量算出，界面不许说 3 秒而实际 0.6 秒。
const AUTO_RESUME_COUNTDOWN_MS = 600;
const AUTO_RESUME_COUNTDOWN_LABEL = (AUTO_RESUME_COUNTDOWN_MS / 1000).toFixed(1) + ' 秒';

function autoResumeAllowed(context) {
  if (!context || activeComputerAssist !== context || context.cancelled || context.terminalStatus) return false;
  if (systemScreenLocked || quitting) return false;
  if (!context.rebindPending || context.rebindPromise) return false;
  if (context.manualPauseReason === 'user_paused') return false;
  if (context.inputInFlight || context.toolInFlight || context.verifyingInput) return false;
  if (!REBIND_DEFERRED_STATUSES.has(context.session.get().status)) return false;
  return context.session.get().expiresAtMs > Date.now();
}

function stopAutoResume(context, why) {
  if (!context || !context.autoResumeTimer) return;
  clearTimeout(context.autoResumeTimer);
  context.autoResumeTimer = null;
  if (why) log('Computer auto resume stopped', 'reason=' + why);
}

function scheduleAutoResume(context, delayMs) {
  if (!autoResumeAllowed(context) || context.autoResumeTimer) return;
  context.autoResumeTimer = setTimeout(() => { context.autoResumeTimer = null; void attemptAutoResume(context); }, delayMs);
  context.autoResumeTimer.unref?.();
}

async function attemptAutoResume(context) {
  if (!autoResumeAllowed(context)) return;
  const pending = context.rebindPending;
  log('Computer auto resume probing', 'cause=' + pending);
  let rebound = false;
  // probe: true —— 这一帧只做租约/绑定核验（真正的展示帧由倒计时之后那一次恢复握手重拍）。
  try { rebound = Boolean(await rebindComputerApplicationWindow(context, 'auto_' + pending, { requireForeground: true, focusCandidate: true, probe: true })); }
  catch { rebound = false; }
  if (!autoResumeAllowed(context)) return;
  if (!rebound) { scheduleAutoResume(context, AUTO_RESUME_RETRY_MS); return; }
  context.rebindPending = '';
  publishComputerAssistStatus('resume_pending', '目标窗口回来了（已改绑并重拍，旧截图作废）。'
    + AUTO_RESUME_COUNTDOWN_LABEL + '后自动继续；不想继续就点「立即停止」。');
  log('Computer auto resume armed', 'inMs=' + AUTO_RESUME_COUNTDOWN_MS + '; cause=' + pending);
  armAutoResumeTick(context, AUTO_RESUME_COUNTDOWN_MS);
}

function armAutoResumeTick(context, delayMs) {
  if (!context || context.cancelled || context.terminalStatus) return;
  context.autoResumeTimer = setTimeout(() => { context.autoResumeTimer = null; void runAutoResume(context); }, delayMs);
  context.autoResumeTimer.unref?.();
}

async function runAutoResume(context) {
  if (!context || activeComputerAssist !== context || context.cancelled || context.terminalStatus) return;
  if (context.manualPauseReason === 'user_paused' || context.inputInFlight || context.toolInFlight || context.verifyingInput) return;
  if (context.session.get().expiresAtMs <= Date.now()) return;
  // 效率优先：不等人去点那个窗口，自己把目标窗口叫回前台再继续。
  // activate 会还原最小化、核验进程实例并确认已在前台；叫不回来就过几秒再试。
  let frontmost = false;
  try {
    const appHostScript = app.isPackaged ? path.join(process.resourcesPath, 'desktop', 'windows-app-host.ps1')
      : path.join(__dirname, 'windows-app-host.ps1');
    const activated = await runWindowsAppHost('activate',
      { sourceId: context.binding.sourceId, identity: context.binding.v2Identity },
      { signal: context.authorization?.signal, scriptPath: appHostScript });
    frontmost = Boolean(activated?.ok);
    if (!frontmost) log('Computer auto resume cannot activate the target', 'status=' + (activated?.status || 'failed'));
  } catch { frontmost = false; }
  if (!frontmost) {
    if (activeComputerAssist !== context || context.cancelled) return;
    armAutoResumeTick(context, AUTO_RESUME_COUNTDOWN_MS);
    return;
  }
  log('Computer auto resume firing', '');
  const result = await resumeLeaseComputerAssist(context, false);
  if (!result?.ok) log('Computer auto resume did not continue', 'reason=' + String(result?.status || result?.error || 'unknown').slice(0, 60));
}

// 微信这类应用会把「登录窗」销毁再显示主窗：用户授权的 HWND 没了，但同一个进程、同一个 exe
// 的实例还在。允许把租约改绑到该进程自己的另一个顶层窗口，但必须先证明「同一个进程实例」
// （exe 哈希 + 进程启动时间），再重钉租约、重拍一帧、作废旧截图。任何一条不成立就不改绑，让上层照旧停止。
// 一颗死掉的 watcher 通常就是「它看的那个窗口没了」（微信登录窗被主窗替换就是这样），
// 所以不能当成任务结束；但反复重建说明监视通道本身不可靠，超过上限就停。
// 预算按「连续且挨得很近」计：一次合法的窗口替换之后能安稳跑一段，就不该被历史失败连坐
// （旧写法数的是总次数，长任务换过几次窗口后，第 4 次正常恢复也会被判死）。
const WATCH_RECOVERY_LIMIT = 3;
const WATCH_RECOVERY_WINDOW_MS = 10_000;
const REBIND_CANDIDATE_LIMIT = 4;
const REBIND_ROUNDS = 3;
const REBIND_ROUND_DELAY_MS = 500;
// A paused task may still be rebindable: nothing is being typed, and the resume
// handshake re-verifies the new window before any further input is allowed.
const REBINDABLE_STATUSES = new Set(['active', 'limit_reached', 'pause_requested', 'paused', 'resume_pending']);
const REBIND_DEFERRED_STATUSES = new Set(['pause_requested', 'paused', 'resume_pending']);

function recordComputerTextObservation(context) {
  return !context.textFlow || context.textFlow.record(context.currentAppRef, context.binding, context.session.get().generation);
}

async function inspectComputerTextSource(context, sourceAppRef) {
  const wait = context.actionWait || (operation => operation());
  const receipt = context.textFlow?.source(sourceAppRef, context.currentAppRef);
  if (!receipt || !computerV2Entry.isGrantCurrent(context.authorization)) return null;
  const snapshot = await wait(() => readComputerWindowLease(receipt.binding));
  const identity = await wait(signal => readWindowAppIdentity(receipt.binding.sourceId, { signal: signal || context.authorization.signal,
    scriptPath: app.isPackaged ? path.join(process.resourcesPath, 'desktop', 'windows-app-identity.ps1') : path.join(__dirname, 'windows-app-identity.ps1') }));
  return activeComputerAssist === context && !context.cancelled && computerV2Entry.isGrantCurrent(context.authorization)
    && context.textFlow.matches(receipt, snapshot, identity) ? receipt : null;
}

// Windows 把窗口拖到另一块缩放不同的显示器时会重建 HWND（真机 run bfca28581704）：handle 变了，
// 但进程实例、标题、屏蔽名单和策略等级一个都没变，也没有任何输入在飞。这不是"换了目标窗口"，
// 是同一个窗口被系统重建；只认句柄就等于在 700ms 内把整轮判死。
// reanchor 同样拿 root 句柄算帧键，救不回来，所以这里不是打补丁：按 initializeComputerWindowLease
// 的同一套证据给新句柄建一个新租约，再把恢复循环送回既有收尾（重读、重新置前、重拍、要求重新观察）。
// 任何一条证据不成立都返回拒绝，调用方维持原来的 lease_identity_changed 出口。
const REBUILT_WINDOW_CANDIDATE_LIMIT = 4;

async function resumeLeaseComputerAssist(context, automatic = false, { verifyCompletedInput = false } = {}) {
  if (context.authorization?.documentScope) {
    await cancelComputerAssist('document_resume_denied');
    return { ok: false, error: '只读新文档任务不恢复或续租；请重新选择并确认范围。' };
  }
  if (context.leaseRenewing || context.resumeWaitScope) return { ok: false, error: '恢复已经在进行中：等这一次结束、状态稳定后再点「继续」。' };
  context.leaseRenewing = true;
  try { return await resumeLeaseComputerAssistRaw(context, automatic, { verifyCompletedInput }); }
  catch {
    if (activeComputerAssist === context && !context.cancelled && context.manualPause
        && ['paused', 'pause_requested'].includes(context.session.get().status)) return { ok: false, paused: true };
    await rejectComputerLeaseRecovery(context);
    return { ok: false, error: '窗口租约重拍失败；已阻断后续动作。' };
  }
  finally { context.leaseRenewing = false; context.resumeWaitScope?.dispose(); context.resumeWaitScope = null; }
}

function createComputerResumeWait(context, generation) {
  context.abortController ||= new AbortController();
  const controller = new AbortController();
  const abort = () => controller.abort();
  context.abortController.signal.addEventListener('abort', abort, { once: true });
  if (context.abortController.signal.aborted) abort();
  context.resumeAbortController = controller;
  const scope = createComputerResourceLifecycle({ signal: controller.signal,
    expiresAtMs: Math.min(Date.now() + 15000, context.session.get().expiresAtMs),
    current: () => activeComputerAssist === context && !context.cancelled && !systemScreenLocked && !quitting
      && context.session.get().generation === generation && context.session.get().status === 'resume_pending',
  });
  let pendingObservation;
  const dispose = () => { scope.dispose(); context.abortController.signal.removeEventListener('abort', abort);
    if (pendingObservation && pendingObservation !== context.observation) pendingObservation.dataUrl = '';
    pendingObservation = null;
    if (context.resumeAbortController === controller) context.resumeAbortController = null; };
  context.resumeWaitScope = { wait: scope.wait, dispose, track: image => { pendingObservation = image; } };
  return context.resumeWaitScope;
}

async function rejectComputerLeaseRecovery(context) {
  if (activeComputerAssist !== context || context.cancelled) return;
  if (context.inputInFlight) {
    // Do not await the cancel drain from inside the paired input verifier: it
    // waits for this very tool's finally block. Preserve uncertainty instead.
    stopComputerSessionForSafety(context, 'post_action_observation_failed', '输入后新窗口帧无法核实。');
    void cancelComputerAssist('lease_refresh_rejected');
  } else await cancelComputerAssist('lease_refresh_rejected');
}

// Reserved for a trusted native adapter, not exposed over IPC/preload/model.
// No listener is installed in B6l. A callback must carry its captured context
// and generation so an old listener cannot pause a successor or resumed run.
// 这个函数只被 desktop/computer-assist-flow.test.js 通过 vm 沙箱直接调用（main.js 内没有调用点）。
// eslint-disable-next-line no-unused-vars
function observeComputerInputSource(context, generation, packet) {
  if (!context || activeComputerAssist !== context || context.cancelled || context.terminalStatus
      || systemScreenLocked || quitting || !validInputMarker(context.inputMarker)) return false;
  const state = context.session.get();
  if (state.generation !== generation || !['active', 'limit_reached', 'resume_pending'].includes(state.status)) return false;
  if (context.inputSourceGeneration !== generation) {
    context.inputSourceGate?.dispose();
    context.inputSourceGate = createComputerInputSourceGate({ marker: context.inputMarker, generation });
    context.inputSourceGeneration = generation;
  }
  const result = context.inputSourceGate.observe(packet, { currentGeneration: generation, inputInFlight: context.inputInFlight });
  if (!result.pause) return false;
  // Existing pause freezes generation/tokens synchronously before its RPC.
  void pauseComputerAssist('input_interference');
  return true;
}

// 2026-10-20 real machine T2: the person clicking resume is looking at the workbench, so the
// target window is never in front; the old loop could only ask them to switch back within 15s.
// The host now brings it forward itself (focus only, no input), at most three attempts.
const COMPUTER_RESUME_FOCUS_ATTEMPTS = 3;
const COMPUTER_RESUME_FOCUS_INTERVAL_MS = 1200;

// The model aims at the visual bar of a small field; Windows reports the container
// behind it, so the click lands on nothing and the model retries until the step budget
// runs out (WeChat's 30px search box was missed by 9px, then by 19px, three times in a
// row). The host offers the single editable field near the point; that offer is only a
// candidate. It is re-hit-tested here and must come back as an Edit of the same process
// before it replaces the executed point, so a wrong offer cannot become the proof.
// Typing needs the same correction: aiming 19px high makes the native helper refuse
// with text_target_not_safe and the whole task stops at step two.
// `wait` is the caller's scoped wait (a local const), so it is passed in rather than
// reached for; a top-level helper that assumed it would fail at the call site.
// A drag across message text selects it, across a list row it can move the item, and the
// model has no way to see what it actually grabbed: run 712b43e9bb85 dragged inside the
// chat area (norm 200,500 -> 200,250) and the user's report was "不知道在拖动什么东西".
// Dragging is only for window chrome or a file; content is reached by clicking and
// scrolling, so a content-area drag sends nothing and refunds the step.
const DRAG_UNSAFE_CONTROLS = new Set(['ControlType.ListItem', 'ControlType.TreeItem', 'ControlType.DataItem',
  'ControlType.Text', 'ControlType.Edit', 'ControlType.Hyperlink', 'ControlType.Document']);

function computerDragUnsafeControl(hit) {
  const controlType = String(readComputerHitMetadata(hit).controlType || '');
  return DRAG_UNSAFE_CONTROLS.has(controlType) ? controlType : '';
}

// A one-way scroll is not a search: WeChat keeps the newest rows — and the pinned ones — at the
// top, so the row the model remembers can be *above* the viewport, and a down-only retry pushes
// it further away (2026-10-19: three downward retries, then the run gave up at 5/40).
// Sweep upward first, then come back down past the starting point.
const NAMED_SCROLL_PLAN = Object.freeze([
  Object.freeze({ direction: 'up', notches: 2 }),
  Object.freeze({ direction: 'up', notches: 5 }),
  Object.freeze({ direction: 'up', notches: 5 }),
  Object.freeze({ direction: 'down', notches: 5 }),
  Object.freeze({ direction: 'down', notches: 5 }),
  Object.freeze({ direction: 'down', notches: 5 }),
  Object.freeze({ direction: 'down', notches: 5 }),
]);

// A named click that misses usually means the row is scrolled out of view: a list control
// only exposes the rows it is currently showing (WeChat's session list exposed 14 of them).
// Scroll inside the target client — on the left side, where list and navigation columns
// live — and let the caller re-run the very same lookup.
async function scrollForNamedTarget(wait, context, step) {
  const sized = rect => rect && rect.width > 0 && rect.height > 0;
  const client = sized(context.binding?.clientRect) ? context.binding.clientRect
    : sized(context.binding?.windowRect) ? context.binding.windowRect : null;
  if (!client) return false;
  const planned = NAMED_SCROLL_PLAN[step];
  if (!planned) return false;
  log('Computer named target scroll plan',
    'direction=' + planned.direction + '; notches=' + planned.notches + '; attempt=' + (step + 1));
  const point = { x: Math.round(client.x + client.width * 0.2),
    y: Math.round(client.y + client.height * 0.45) };
  const executed = await wait(() => runWindowsInputScript('execute', computerNativeTarget(context.binding), {
    action: {
      type: 'scroll', point, direction: planned.direction, notches: planned.notches,
      expectedWindowRect: context.binding.windowRect,
      expectedClientRect: context.binding.clientRect,
      expectedDpi: context.binding.dpi,
    }, timeoutMs: 10_000 }));
  const issued = executed?.ok === true;
  log('Computer named target scroll', `issued=${issued}; reason=named_target_missing`);
  return issued;
}

// The bounded list sweep can still miss a row that is neither scrolled out of view nor
// exposed to UI Automation. The window's own search box is then the reliable path: type the
// name once, let the window list its matches, and let the named lookup click a row whose
// label the host re-verifies. ENTER is never pressed: in WeChat it opens a separate
// web-search window instead of picking a suggestion.
function computerSearchAction(context, payload) {
  return {
    ...payload,
    expectedWindowRect: context.binding.windowRect,
    expectedClientRect: context.binding.clientRect,
    expectedDpi: context.binding.dpi,
    expiresAtMs: Date.now() + 15_000,
  };
}

// The window's own result list renders after the query lands. Looking again immediately reads the
// stale list and reports a findable row as missing, so the sweep waits this long once after typing.
const NAMED_SEARCH_SETTLE_MS = 700;
const NAMED_REPROVE_LIMIT = 4;

async function searchForNamedTarget(wait, context, namedText) {
  if (!namedText) return false;
  const sent = await wait(() => runWindowsInputScript('search', computerNativeTarget(context.binding), {
    action: computerSearchAction(context, { type: 'query', text: namedText }), timeoutMs: 15_000 }));
  const typed = sent?.ok === true;
  log('Computer named target search', 'typed=' + typed + '; reason=' + (sent?.status || 'unknown'));
  return typed;
}

async function dismissNamedTargetSearch(wait, context) {
  const sent = await wait(() => runWindowsInputScript('search', computerNativeTarget(context.binding), {
    action: computerSearchAction(context, { type: 'dismiss' }), timeoutMs: 10_000 }));
  const dismissed = sent?.ok === true;
  log('Computer named target search dismissed', 'ok=' + dismissed + '; reason=' + (sent?.status || 'unknown'));
  return dismissed;
}

// A ref-aimed click or typing step must not depend on the model's eyes: the host turns the
// rectangle the UIA snapshot already reported into the same 0-1000 point the public snapshot
// prints. The arithmetic matches desktop/tool-dispatcher.js publicReadOnlySnapshot exactly (same
// centre, same edges, same rounding), so a norm_x/norm_y the model just read and a ref agree.
function computerElementNormalizedPoint(element, clientRect, imageRect) {
  // 能不能算出点只有一个判据，发布控件行的 ref_aimable 用的是同一个纯函数；这里只负责换算。
  if (computerElementPointFailure(element, clientRect, imageRect) !== null) return null;
  const rect = element.rect;
  const centreX = rect.x + rect.width / 2;
  const centreY = rect.y + rect.height / 2;
  const toNormalized = (value, base, span) => Math.round((value - base) / (span - 1) * 1000);
  const x = toNormalized(centreX, imageRect.x, imageRect.width);
  const y = toNormalized(centreY, imageRect.y, imageRect.height);
  return Number.isInteger(x) && x >= 0 && x <= 1000 && Number.isInteger(y) && y >= 0 && y <= 1000 ? { x, y } : null;
}

// A snapshot rect can go stale: the control may have moved, been rebuilt, or be covered by
// another one. Comparing the identity of the control the snapshot named with the one the
// native hit test found at that point is the only way to notice before any input is typed.
// Both sides must prove it (1..64 integer runtime id, positive process id); missing evidence
// on either side keeps the old behaviour instead of turning a good click into a false refusal.
function refIdentityDrift(expectedRuntimeId, expectedProcessId, hit) {
  const joined = value => Array.isArray(value) && value.length >= 1 && value.length <= 64
    && value.every(id => Number.isInteger(id)) ? value.join(',') : '';
  const expected = joined(expectedRuntimeId);
  const actual = joined(hit?.runtimeId);
  if (!expected || !actual) return null;
  const positive = value => Number.isInteger(value) && value > 0 ? value : 0;
  const expectedProcess = positive(expectedProcessId);
  const actualProcess = positive(hit?.processId);
  if (!expectedProcess || !actualProcess) return null;
  if (expectedProcess === actualProcess && expected === actual) return null;
  return { expectedRuntimeId: expected, expectedProcessId: expectedProcess,
    actualRuntimeId: actual, actualProcessId: actualProcess };
}

// The control a ref named is gone (or came back as another kind): the helper measured nothing,
// so the step is handed back with the one instruction that actually fixes it.
function refMissingMessage(ref, hit) {
  const scan = String(hit?.refScan || '');
  return '按控件编号 ref=' + ref + ' 瞄的那个控件现在找不到了：主机按控件身份在目标窗口里重新量了一次，没找到它（' + (hit?.foundControlType ? '同一身份现在是 ' + String(hit.foundControlType) + '，不是原来的控件' : '窗口里已经没有这个身份')
    + (scan === 'incomplete' ? '；这次扫描因为节点预算没走完，可能还有没看到的地方' : '') + '）。'
    + '这一步没有发出任何输入；先 computer_inspect_ui 重新取快照再按新的 ref 重提，或改用坐标 / 按名字点（target_text）。';
}
// One sentence for the model and for the user: which ref, what is actually there now, that
// nothing was typed, and the two ways out.
function staleRefMessage(ref, expectedControlType, hit) {
  const hitControlType = readComputerHitMetadata(hit).controlType || '（控件种类未取到）';
  const expectedLabel = String(expectedControlType || '').slice(0, 80) || '未知控件';
  return '控件编号 ref=' + ref + ' 的矩形已经不准了：那个点上现在的控件是 ' + hitControlType
    + '，不是快照里的 ' + expectedLabel
    + '。这一步没有发出任何输入；先 computer_inspect_ui 重新取快照，或改用坐标 / 按名字点（target_text）。';
}
// Only a native, explicitly writable Edit can be restored after our own review.
// This proof never comes from tool arguments, a renderer, or a previous request.
function computerFocusRestoreTarget(result) {
  if (!result || result.available !== true || result.isPassword !== false || result.enabled !== true
      || result.keyboardFocusable !== true || result.readOnly !== false || !Number.isInteger(result.processId) || result.processId <= 0
      || !Array.isArray(result.runtimeId) || !result.runtimeId.length || result.runtimeId.length > 64
      || !result.runtimeId.every(value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647)
      || result.controlTypeBase64 !== Buffer.from('ControlType.Edit').toString('base64')
      || typeof result.labelBase64 !== 'string' || result.labelBase64.length > 512) return null;
  const field = result.fieldContext ? nativeField(result, result.processId) : null;
  return Object.freeze({ runtimeId: Object.freeze([...result.runtimeId]), processId: result.processId,
    controlTypeBase64: result.controlTypeBase64, labelBase64: result.labelBase64, isPassword: false,
    ...(field && ['search_query', 'message_draft'].includes(field.context.role) ? { logicalFieldContext: Object.freeze(field.context) } : {}) });
}

// A focus restore bound to a field context must fail closed when the helper cannot collect that
// context at all: an absent context is not the same evidence as a matching one.
function nativeFieldContextRequired(proof) {
  return proof && proof.logicalFieldContext ? { expectedFieldContextRequired: true } : {};
}

function inspectComputerOrdinaryField(context, hit) {
  if (!context.task || context.applicationScopes || context.authorization?.documentScope || context.cancelled
      || context.session.get().status !== 'active') return null;
  if (!context.fieldScopes) context.fieldScopes = createComputerFieldScopes({ expiresAtMs: context.session.get().expiresAtMs,
    current: () => activeComputerAssist === context && !context.cancelled && !systemScreenLocked && !context.terminalStatus
      && context.session.get().status === 'active' });
  return context.fieldScopes.inspect(context.binding, hit, context.activeGeneration);
}

// A verified WeChat Edit is written through the value pattern, which replaces whatever is
// already in the field. That replacement is approved once per verified field: the native
// helper still re-proves identity, writability and focus on every single step
// (desktop/windows-input.ps1 Assert-ConfirmedTarget / Assert-OrdinaryFieldScope), so asking
// again only costs the operator time. Inside a run the consent dies with the run; across
// runs it survives half an hour, because the question is about the box ("replace whatever is
// in it?"), not about the run that happened to ask first.
const VALUE_WRITE_CONSENT_MS = 10 * 60 * 1000;
const VALUE_WRITE_CONSENT_ACROSS_RUNS_MS = 30 * 60 * 1000;
const VALUE_WRITE_CONSENT_LIMIT = 8;
const valueWriteConsents = new Map();

function computerValueWriteKey(field) {
  const proof = field?.proof;
  if (!proof || !Array.isArray(proof.runtimeId) || !proof.runtimeId.length || !field.context) return '';
  return `${proof.processId}|${field.role}|${field.context.contextHash}`;
}

function forgetValueWriteConsent(key) { if (key) valueWriteConsents.delete(key); }

function rememberValueWriteConsent(key, target) {
  if (!key || !target) return;
  const now = Date.now();
  for (const [held, consent] of valueWriteConsents) if (!(now < consent.expiresAtMs)) valueWriteConsents.delete(held);
  if (!valueWriteConsents.has(key) && valueWriteConsents.size >= VALUE_WRITE_CONSENT_LIMIT)
    valueWriteConsents.delete(valueWriteConsents.keys().next().value);
  valueWriteConsents.set(key, Object.freeze({ key, target,
    expiresAtMs: now + VALUE_WRITE_CONSENT_ACROSS_RUNS_MS }));
}

// The approval only suppresses the dialog, never a check: the native helper still re-proves
// the field on every step, and an older approval is reused only while the freshly inspected
// field reproduces the approved control (same runtime id, process, type and label). A new
// window, another conversation, a rebuilt tree or a password field all fall back to asking.
function sameConsentedControl(target, field) {
  const proof = field?.proof;
  if (!target || !proof || !Array.isArray(proof.runtimeId) || !Array.isArray(target.runtimeId)) return false;
  return proof.runtimeId.join(',') === target.runtimeId.join(',') && proof.processId === target.processId
    && proof.controlTypeBase64 === target.controlTypeBase64 && proof.labelBase64 === target.labelBase64
    && target.isPassword === false;
}

function reuseValueWriteConsent(context, field) {
  const key = computerValueWriteKey(field);
  const active = context?.session?.get().status === 'active';
  if (context?.valueWriteConsent && (!(Date.now() < context.valueWriteConsent.expiresAtMs) || !active))
    context.valueWriteConsent = null;
  if (!active) return null;
  if (context?.valueWriteConsent && context.valueWriteConsent.key === key)
    return { ...context.valueWriteConsent, scope: 'run' };
  if (!key) return null;
  const remembered = valueWriteConsents.get(key);
  if (!remembered) return null;
  if (!(Date.now() < remembered.expiresAtMs)) { valueWriteConsents.delete(key); return null; }
  // An unknown-purpose Edit needs the purpose consent the dialog collects, so an earlier
  // run's replacement approval never covers it.
  if (field?.role === 'unknown' || !sameConsentedControl(remembered.target, field)) return null;
  return { ...remembered, scope: 'remembered' };
}

// One confirmed replacement answers the plain-write question for the whole run: the
// operator was asked whether this box may be replaced, and the next plain box of the same
// application gets that answer instead of a second native dialog (run 87926129ab80 spent
// 3.5s and 3.6s on two of them). It names a process, not an application name, so a restart
// asks again; it never leaves the run. It suppresses only the dialog - every step still
// inspects its own field and still restores and re-proves its own native focus.
function runValueWriteConsentFor(context, processId) {
  const consent = context?.runValueWriteConsent;
  if (!consent || !Number.isInteger(processId) || consent.processId !== processId) return null;
  if (!(Date.now() < consent.expiresAtMs)) return null;
  if (context.cancelled === true || context.abortController?.signal?.aborted) return null;
  if (context.session?.get().status !== 'active') return null;
  return consent;
}

function computerNativeValueWrite(context, tool, hit) {
  // Backend choice only, never permission: the following native confirmation
  // must explicitly approve replacement. No old value or clipboard is read.
  const identity = context.binding?.v2Identity;
  return tool === 'computer_type_text' && !context.applicationScopes && !context.authorization?.documentScope
    && identity?.processId === context.binding?.processId
    && typeof identity?.imagePath === 'string' && matchesNativeWriteApp(identity.imagePath, preferences.nativeWriteApps)
    && hit?.processId === identity.processId && hit.readOnly === false && hit.isPassword === false
    && hit.enabled === true && hit.keyboardFocusable === true && Array.isArray(hit.runtimeId) && hit.runtimeId.length > 0;
}

const STEP_ROLLBACK_LIMIT = 2;
// Handing the same step back is free by design - nothing was sent - but it is not unlimited:
// without a refund budget the step and tool-call caps stop binding and the only real limit left
// is the wall clock, so a model can retry one frame until the task expires. Once this budget is
// spent the step stays consumed and the run ends through its normal budget instead of spinning.
const STEP_REFUND_LIMIT = 6;
// Non-read-only steps refused while the post-rollback / post-resume gate is up are handed back a
// couple of times (each refusal names the one call that clears the gate), then the run stops.
const FRESH_INSPECTION_REFUSAL_LIMIT = 2;
// A step is handed back only when nothing reached the input path. These statuses mean text or
// a click may already be out there, so a retry could double-type and must stay terminal.
const STEP_ROLLBACK_ISSUED_STATUSES = new Set(['uncertain', 'input_uncertain', 'input_sent',
  'cancelled_after_input', 'post_action_observation_failed']);

// Every refusal in this table is thrown by the native helper before it presses anything, so the step
// can be handed back (rollbackComputerStep) and each one gets a sentence instead of a raw code.
const ZERO_INPUT_REFUSALS = {
  target_changed: '目标在你确认期间变了',
  target_geometry_changed: '目标窗口的位置或大小变了',
  point_obscured: '这个点被别的窗口挡住了',
  target_focus_changed: '目标的焦点换了',
  confirmation_target_changed: '确认之后目标控件变了，多半是它自己重建了',
  field_scope_changed: '输入框的范围变了',
  text_target_not_safe: '这个点上不是可写的输入框（多半是窗口底部的工具栏或按钮行），输入框在它正上方',
  field_context_unavailable: '输入框的周边信息这次没取到，没法核实还是不是同一个输入框',
  element_ref_missing: '控件编号在最新快照里找不到了',
  element_ref_disabled: '这个控件当前不可写（被禁用）',
  element_ref_geom_unavailable: '这个控件的坐标算不出来（画面里取不到它的位置）',
  element_ref_stale: '控件编号指的那个控件已经不在那个坐标上了',
  ref_target_missing: '控件编号指的那个控件按身份重新量也找不到了',
  helper_unavailable: '输入助手没启动起来，这次请求没有发出去',
};

// Which tools may hand a zero-input refusal back. Every code in ZERO_INPUT_REFUSALS is thrown by
// the native helper before it presses or types anything, so nothing reached the input path and one
// more aim at a fresh frame is more honest than ending the whole run. Once input has landed
// (status=input_sent) or may have landed (uncertain) the uncertain branch stops the run first, so
// this path is never reached with text already out there.
const ZERO_INPUT_ROLLBACK_TOOLS = new Set(['computer_click', 'computer_type_text', 'computer_hotkey']);

// A zero-input failure is retryable: refresh the frame, demand a fresh control
// inspection, and let the model re-aim this step instead of ending the whole task.
// A search panel can open the standalone 搜索聊天记录 window. It holds no state of its own, but it
// keeps the foreground, so every later capture fails on a window nobody bound and the run looks
// stuck. desktop/windows-input.ps1 closes it only when it belongs to the bound process, is not the
// bound window, and its whole title is one of the known transient search names.
async function clearComputerStrayWindow(context) {
  if (!context || !context.binding || context.cancelled || context.terminalStatus) return false;
  let result = null;
  try {
    result = await runWindowsInputScript('stray', { handle: context.binding.handle, processId: context.binding.processId, title: context.binding.title }, {});
  } catch (error) {
    log('Computer stray window cleanup failed', String(error?.message || error).slice(0, 80));
    return false;
  }
  const closed = Boolean(result && result.ok && result.closed);
  log('Computer stray window cleanup', 'closed=' + (closed ? 1 : 0) + '; reason=' + String(result?.reason || 'unknown').slice(0, 24)
    + (result?.title ? '; title=' + String(result.title).slice(0, 40) : ''));
  return closed;
}

function rollbackComputerStep(context, status, message) {
  if (!context || context.cancelled || context.terminalStatus) return null;
  if (STEP_ROLLBACK_ISSUED_STATUSES.has(status)) return null;
  const attempt = Number(context.stepRollbacks) || 0;
  if (attempt >= STEP_ROLLBACK_LIMIT) return null;
  context.stepRollbacks = attempt + 1;
  context.requiresFreshInputInspection = true;
  log('Computer step rolled back', `status=${status}; attempt=${context.stepRollbacks}; max=${STEP_ROLLBACK_LIMIT}`);
  // This request is about to return, and its finally block disposes the fence every wait it
  // owned. A recapture started here was therefore always aborted by dispose() and its rejection
  // was swallowed by an empty catch: the receipt claimed a fresh frame that never existed.
  // The refund below hands the screenshot token back instead, so the model's own picture is
  // still usable after computer_inspect_ui - and this line says so honestly.
  log('Computer step recapture skipped', 'reason=request_fence_disposed; token=refunded; frame=unchanged');
  return { ok: false, status: 'retry_after_rollback', stepConsumed: false,
    error: `${String(message || '').slice(0, 160)}这次没有发出任何输入；画面没有刷新，请先 computer_inspect_ui 再重提这一步（第 ${context.stepRollbacks} 次退回，最多 ${STEP_ROLLBACK_LIMIT} 次）。` };
}

// A confirmation that was interrupted (pause, stop, expiry, or a superseded request) used to be thrown
// as Error('confirmation_interrupted') from four sites that all sit after
// showComputerNativeConfirmation's finally block. By then computerNativeDialogDepth is 0 and
// context.questionWait is false, so the handler's catch could not recognise it and the last arm of
// its branch ladder - stopComputerSessionForSafety('tool_failed') - judged the whole run dead over an
// interruption that never pressed anything. Return the refusal as a receipt instead, so no cause has
// to be recovered from an exception: it says plainly that nothing was sent and hands the step back.
function confirmationInterruptedReceipt(context, tool) {
  logComputerDiagnostic(context, 'confirmation_interrupted', { reason: 'confirmation_interrupted', step: String(tool || '').slice(0, 40) });
  log('Computer confirmation interrupted', 'tool=' + String(tool || 'unknown').slice(0, 40) + '; input=not_issued');
  return { ok: false, status: 'cancelled', stepConsumed: false,
    error: '确认未完成（任务已暂停、被停止或已超时）；这次没有发出任何输入，也不会自动重试。' };
}

// Native probes (target check, hit test, focus query) are the last gate before the input path. A throw
// from one of them - helper missing, spawn failure, IPC timeout - used to skip every rollback branch
// and land in the handler's tool_failed arm: the run was judged dead although nothing was pressed.
// Name the failure like the helper's own refusals so the receipt stays descriptive.
function nativeCallRefusal(context, label, error) {
  const detail = String(error?.message || error || 'unknown').slice(0, 120);
  const status = String(label || 'native') + '_failed';
  log('Computer native call failed', 'step=' + status + '; error=' + detail);
  return { ok: false, status, error: '原生调用失败（' + detail + '），这一步没有发出任何输入。' };
}

// Recover a native probe's own rejection without touching the request fence: wait() also rejects when
// the fence aborts or expires, and that rejection is how a pause or the deadline is classified, so the
// recovery has to sit on the probe's promise and never around the wait. A probe may also answer with a
// plain object (test doubles and older helpers do), which is why the value is normalised here.
function recoverNativeProbe(failure, operation) {
  try {
    return Promise.resolve(operation()).catch((error) => { failure.error = error; return null; });
  } catch (error) {
    failure.error = error;
    return null;
  }
}

// The receipt for a thrown native probe: an ordinary zero-input refusal. The rollback channel hands
// the step back while its budget lasts, so a helper crash costs the model one step instead of the
// whole task; only a spent budget stops the run.
function computerNativeThrowReceipt(context, label, error) {
  const refused = nativeCallRefusal(context, label, error);
  const rolledBack = rollbackComputerStep(context, refused.status, refused.error);
  if (rolledBack) return rolledBack;
  // Never re-judge a run that already reached a terminal verdict: a second stop would overwrite an
  // 'uncertain' (input already out there) with a plain 'blocked'.
  if (!context.terminalStatus) stopComputerSessionForSafety(context, refused.status, refused.error);
  return { ok: false, status: refused.status, stepConsumed: false, error: refused.error };
}


// 复拍自愈愿意等多久（毫秒）。租约监视器自己会等到本请求的 toolInFlight/inputInFlight 归零
// 才继续重锁（refreshComputerWindowLease 里那段 60 秒轮询），所以我们在这个请求内部只能给它
// 一个短窗口：等到就等到，等不到就自己重拍一次，绝不把这一步挂在那儿。
const COMPUTER_POST_INPUT_RECOVERY_WAIT_MS = 400;
// 重拍尝试次数上限（不含第一次复拍）。用户拖动窗口是几百毫秒到两秒的事：给它第二次机会就够，
// 再多也只是把「不确定」拖长。
const COMPUTER_POST_INPUT_RECOVERY_ATTEMPTS = 2;

// The resume acknowledgement arrives from the backend, so the wait for it needs a wall-clock bound:
// the same discipline every other wait in this file gets (NO_WAIT style), on the one loop that had
// none. 15s is the longest single wait a model step may spend parked, and a timeout is a receipt, not
// a retry - nothing has been consumed or sent when this fires.
const RESUME_PENDING_WAIT_MS = 15000;

// 收尾结果：这一次到底是「我们自己按安全策略叫停」还是「真的连不上模型」。
// stopComputerSessionForSafety 早把原因写进了 terminalStatus/lastSafetyMessage，但这段 catch
// 过去只认 task_scope_expired，其余一律报「模型连接中断」——/app/api/computer/start 恰恰是
// 被 releaseComputerSessionResources 在本地 abort 掉的，用户因此既看不到
// post_action_observation_failed，也收不到「已经发出的输入请自己核对」这句提醒。
// 纯函数：不读外部状态、不写任何东西，便于单测。
function computerTaskAbortResult(context, error) {
  // 引擎还没看到任务，授权就先过期了：这不是网络问题，也不是我们自己停的。
  if (error?.message === 'task_scope_expired') {
    return { ok: false, error: '任务授权在开始前已过期（预览/会话有截止时间）；请重新选取目标窗口后再发。' };
  }
  // 自己在本地叫停：terminalStatus 是 stopComputerSessionForSafety 写下的真实原因。
  if (context?.terminalStatus || context?.cancelled) {
    return { ok: false, status: context.terminalStatus || 'cancelled',
      uncertain: context.terminalStatus === 'uncertain',
      error: context.lastSafetyMessage || '任务已按安全策略停止；已经发出的输入请手动核对。' };
  }
  return { ok: false, error: '模型连接中断，任务已结束；请核对目标窗口。' };
}

// The confirmation dialog holds the user for seconds: dragging the window in that gap used to
// end the whole run on a pixel comparison. A moved window keeps its identity, so re-read the
// binding, re-anchor to the live geometry and aim the focus again - a bounded number of times,
// because every attempt is a real native focus and the user has to be told what happened.
const COMPUTER_STARTUP_FOCUS_ATTEMPTS = 3;
const COMPUTER_STARTUP_FOCUS_RETRY_MS = 250;
// Refusals thrown before the helper focuses anything: nothing was sent, so retrying on the
// refreshed geometry cannot double an action.
const COMPUTER_STARTUP_FOCUS_RETRY_REASONS = new Set(['target_geometry_changed', 'target_changed',
  'target_not_foreground']);

function computerStartupFocusRetryReason(result) {
  return [result?.error, result?.status].find((value) => typeof value === 'string'
    && COMPUTER_STARTUP_FOCUS_RETRY_REASONS.has(value)) || '';
}

// This path used to hand a raw native code to the interface ("target_geometry_changed"), which
// the user read as the whole answer and could not tell apart from a broken task. Every failure
// here now leaves as one Chinese sentence, built from the same zero-input table the step
// refusals use; a code the table does not know still gets the generic sentence.
function computerStartupFailureText(result, fallback) {
  const text = typeof result?.error === 'string' ? result.error.trim() : '';
  if (/[\u3400-\u9fff]/u.test(text)) return text.slice(0, 200);
  const code = [text, result?.status].find((value) => typeof value === 'string'
    && Object.hasOwn(ZERO_INPUT_REFUSALS, value)) || '';
  return (code ? ZERO_INPUT_REFUSALS[code] : fallback) + '；这次没有发出任何输入，重新发一次任务就好。';
}

// One startup focus attempt on the live geometry. The confirmation dialog gives the user seconds in
// which to drag the window, so the recorded rects can already be stale: re-read the binding first
// (only a pure move is re-anchored; describeComputerTargetDrift decides) because the native focus
// compares rects pixel by pixel. terminal means the window itself changed, so no later attempt can
// succeed; a bare refusal threw before focusing anything, so retrying cannot double an action.
async function attemptComputerStartupFocus(capture) {
  const refreshed = await inspectComputerTargetBinding(capture.binding, { requireForeground: false });
  if (!refreshed.ok) return { terminal: true, result: refreshed };
  // The first frame validates the grant again, so keep every field the capture carried
  // (v2Grant/v2Identity/v2Lease) and let the refreshed geometry win.
  if (refreshed.binding) capture.binding = Object.freeze({ ...capture.binding, ...refreshed.binding });
  const result = await runWindowsInputScript('focus', computerNativeTarget(capture.binding), {
    action: {
      expectedWindowRect: capture.binding.windowRect,
      expectedClientRect: capture.binding.clientRect,
      expectedDpi: capture.binding.dpi,
    },
  });
  if (result?.ok) return { ok: true, result };
  return computerStartupFocusRetryReason(result) ? { result } : { terminal: true, result };
}

// The only object that lets 「继续」 and 「停止」 reach a parked startup: sleep() resolves on the
// settle interval or the moment wake() is called, so 「继续」 never sits out a timer, and cancel()
// makes the loop leave at once. Nothing is in flight while it sleeps, which is why a stop landing
// here may report a plain "no input was sent" instead of an uncertain preparation.
function createComputerStartupWait(capture) {
  const wait = { capture, cancelled: false, reason: '', sleeping: false, notify: null, timer: null };
  wait.wake = () => { const notify = wait.notify; wait.notify = null; if (notify) notify(); };
  wait.cancel = (reason = 'user_stopped') => {
    if (wait.cancelled) return;
    wait.cancelled = true; wait.reason = reason;
    if (wait.sleeping && capture) capture.stoppedWhileWaiting = reason;
    wait.wake();
  };
  wait.sleep = () => new Promise((resolve) => {
    if (wait.cancelled) { resolve(); return; }
    const done = () => {
      if (wait.timer !== null) { clearTimeout(wait.timer); wait.timer = null; }
      if (wait.notify === done) wait.notify = null;
      wait.sleeping = false;
      resolve();
    };
    wait.sleeping = true; wait.notify = done;
    wait.timer = setTimeout(done, COMPUTER_STARTUP_SETTLE_INTERVAL_MS);
  });
  return wait;
}

function computerStartupStopText(reason) {
  return reason === 'user_stopped' || !reason ? '没有启动电脑协助。'
    : '任务准备已停止，没有启动电脑协助；这次没有发出任何输入。';
}

function collectComputerResourceDiagnostics() {
  const timing = computerTaskTelemetry.snapshot();
  const entryTiming = computerEntryTelemetry.snapshot();
  return { watcher: getOverlayWatchDiagnostics(), overlay: computerOverlay.diagnostics(),
    preview: computerTaskPreview.diagnostics(), browser: computerBrowserIsolation.diagnostics(),
    semanticBrowser: typeof computerSemanticHost !== 'undefined' ? computerSemanticHost.diagnostics() : null,
    browserPreview: getComputerBrowserObservationDiagnostics(), resourceHost: getWindowsResourceHostDiagnostics(),
    mainMemory: process.memoryUsage(), taskTiming: { activeRuns: timing.activeRuns, ...timing.lastRun },
    entryTiming: { activeRuns: entryTiming.activeRuns, ...entryTiming.lastRun } };
}

function registerIpc() {
  if (DEV_PROJECT_READ_ENABLED && !devProjectReadEntry) {
    devProjectReadEntry = require('./project-read-dev-entry').createDevReadEntry({
      enabled: true, app, ipcMain, isTrustedMainFrame, attachQuitListener: false,
    });
  }
  registerComputerOwnedDraftIpc(ipcMain, computerOwnedDraftHost);
  registerMemoryRelationIpc(ipcMain, { isTrustedMainFrame, memoryPolicy, relationEventPolicy, stageProfileIO, requestApi });
  registerScreenIpc(ipcMain, {
    isTrustedMainFrame, getDisplayOptions, captureScreenForDisplay, clearActiveScreenCapture,
    analyzeScreenCapture, createScreenAssistStatus, sendBoundedScreenAnalysisPayload, requestApi,
    dialog, log, computerOwnedDraftHost, computerV2Entry,
    get activeScreenAssistRun() { return activeScreenAssistRun; },
    set activeScreenAssistRun(value) { activeScreenAssistRun = value; },
    get screenAnalysisRequestInProgress() { return screenAnalysisRequestInProgress; },
    set screenAnalysisRequestInProgress(value) { screenAnalysisRequestInProgress = value; },
    get activeScreenCapture() { return activeScreenCapture; },
    get activeComputerAssist() { return activeComputerAssist; },
    get systemScreenLocked() { return systemScreenLocked; },
    get backendReady() { return backendReady; },
    get appToken() { return appToken; },
    get mainWindow() { return mainWindow; },
  });
  registerUiaIpc(ipcMain, {
    isTrustedMainFrame, getInspectableWindowSources, parseWindowSourceHandle, inspectWindowWithUia,
    toPublicUiaSnapshot, handleUiaActionRequest, uiaSnapshots, computerV2Entry,
    get activeComputerAssist() { return activeComputerAssist; },
    get systemScreenLocked() { return systemScreenLocked; },
    get uiaScanInProgress() { return uiaScanInProgress; },
    set uiaScanInProgress(value) { uiaScanInProgress = value; },
    get uiaActionInProgress() { return uiaActionInProgress; },
  });
  registerPetIpc(ipcMain, {
    isTrustedMainFrame, isTrustedPetFrame, setPetClickThrough, createPetWindow, setPetMenuOpen,
    revokePetPresentation, petExpressionGate, setPetActivity,
    get petExpressionContextId() { return petExpressionContextId; },
    set petExpressionContextId(value) { petExpressionContextId = value; },
    get petExpressionExpiryTimer() { return petExpressionExpiryTimer; },
    set petExpressionExpiryTimer(value) { petExpressionExpiryTimer = value; },
    get petExpressionRequestTimer() { return petExpressionRequestTimer; },
    set petExpressionRequestTimer(value) { petExpressionRequestTimer = value; },
    get lastPetMouthUpdate() { return lastPetMouthUpdate; },
    set lastPetMouthUpdate(value) { lastPetMouthUpdate = value; },
    get petSpeechActive() { return petSpeechActive; },
    get petEmotion() { return petEmotion; },
    get petWindow() { return petWindow; },
    get mainWindow() { return mainWindow; },
    get petClickThrough() { return petClickThrough; },
  });
  registerPersonaStageIpc(ipcMain, {
    isTrustedMainFrame, requestApi, stageProfileIO, dialog, fs,
    get mainWindow() { return mainWindow; },
  });
  registerNapcatBackgroundIpc(ipcMain, {
    isTrustedMainFrame, requestApi, inspectNapcatDirectory, shell,
    napcatStartHost, dialog,
    get mainWindow() { return mainWindow; },
    get backendQqEnabled() { return backendQqEnabled; },
    get preferences() { return preferences; },
  });
  let lastWorkHookRunning = false;
  let lastWorkHookPersonaId = '';
  dshAgentManager = registerDshAgentIpc(ipcMain, {
    app, dialog, shell, safeStorage, isTrustedMainFrame,
    getMainWindow: () => mainWindow,
    defaultCwd: process.cwd(),
    log,
    translateThought({ text, contextHint, signal }) {
      if (!backendReady || typeof requestApi !== 'function') {
        return Promise.resolve({ ok: false, error: 'backend_not_ready' });
      }
      return requestApi('/app/api/agent/translate-thought', {
        method: 'POST',
        timeoutMs: 24000,
        signal,
        body: JSON.stringify({ text, context_hint: contextHint || '' }),
      });
    },
    async fetchAttachment(attachmentId) {
      const id = String(attachmentId || '');
      if (!/^[A-Za-z0-9_-]{22}$/.test(id)) return { ok: false, error: 'invalid_id' };
      if (!backendReady || !appToken) return { ok: false, error: 'backend_not_ready' };
      try {
        const res = await fetch(`${BASE_URL}/app/api/attachments/${id}/download`, {
          headers: { authorization: `Bearer ${appToken}` },
          signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) return { ok: false, error: `http_${res.status}` };
        const cl = Number(res.headers.get('content-length') || '0');
        if (cl > 25 * 1024 * 1024) return { ok: false, error: 'too_large' };
        const ab = await res.arrayBuffer();
        if (ab.byteLength > 25 * 1024 * 1024) return { ok: false, error: 'too_large' };
        return { ok: true, buffer: Buffer.from(ab) };
      } catch (err) {
        return { ok: false, error: String(err?.name || 'fetch_failed') };
      }
    },
    extractAttachmentText(attachmentId) {
      const id = String(attachmentId || '');
      if (!/^[A-Za-z0-9_-]{22}$/.test(id)) return Promise.resolve({ ok: false, error: 'invalid_id' });
      if (!backendReady || typeof requestApi !== 'function') {
        return Promise.resolve({ ok: false, error: 'backend_not_ready' });
      }
      return requestApi(`/app/api/attachments/${id}/extract`, { timeoutMs: 20000 });
    },
    onWorkLifecycle(eventName, payload) {
      if (!backendReady || typeof requestApi !== 'function') return;
      if (eventName === 'state') {
        const isRunning = Boolean(payload?.isRunning);
        const task = payload?.activeTask || null;
        if (isRunning && !lastWorkHookRunning) {
          lastWorkHookRunning = true;
          const pid = String(task?.personaId || payload?.personaId || lastWorkHookPersonaId || '').trim();
          if (pid) lastWorkHookPersonaId = pid;
          void requestApi('/app/api/life-world/hook', {
            method: 'POST',
            timeoutMs: 4000,
            body: JSON.stringify({
              persona_id: pid,
              event_type: 'work_started',
              payload: {
                task_id: String(task?.id || ''),
                title: String(task?.prompt || '').slice(0, 60),
              },
            }),
          }).catch(() => {});
        } else if (!isRunning && lastWorkHookRunning) {
          lastWorkHookRunning = false;
        }
      } else if (eventName === 'completed') {
        lastWorkHookRunning = false;
        const task = payload?.task && typeof payload.task === 'object' ? payload.task : payload;
        const pid = String(task?.personaId || lastWorkHookPersonaId || '').trim();
        const steps = Array.isArray(task?.steps) ? task.steps : [];
        void requestApi('/app/api/life-world/hook', {
          method: 'POST',
          timeoutMs: 4000,
          body: JSON.stringify({
            persona_id: pid,
            event_type: 'work_finished',
            payload: {
              task_id: String(task?.id || ''),
              title: String(task?.prompt || '').slice(0, 60),
              status: String(task?.status || 'completed'),
              step_count: steps.length,
            },
          }),
        }).catch(() => {});
      }
    },
  });
  registerAppIpc(ipcMain, {
    // 常量与已解构的 electron/内置模块：注册时取值即可。
    BASE_URL, app, shell, dialog, screen, path, fs, crypto, computerOwnedDraftHost, computerV2Entry,
    get devProjectReadEnabled() { return DEV_PROJECT_READ_ENABLED; },
    // 模块级状态与顶层函数：用 getter，调用时才读（`backend`/`preferences`/`mainWindow` 等会被重赋值）。
    get isTrustedMainFrame() { return isTrustedMainFrame; },
    get isTrustedPetFrame() { return isTrustedPetFrame; },
    get backendReady() { return backendReady; },
    get backend() { return backend; },
    get backendError() { return backendError; },
    get appDataDir() { return appDataDir; },
    get appBuildSignature() { return appBuildSignature; },
    get requestApi() { return requestApi; },
    get clearBackendRecovery() { return clearBackendRecovery; },
    get startBackend() { return startBackend; },
    get restartBackend() { return restartBackend; },
    get mainWindow() { return mainWindow; },
    get migrateAppDataDirectory() { return migrateAppDataDirectory; },
    get log() { return log; },
    get getPreferencesPayload() { return getPreferencesPayload; },
    get writePreferences() { return writePreferences; },
    get preferencesPath() { return preferencesPath; },
    get petWindow() { return petWindow; },
    get positionPetOnDisplay() { return positionPetOnDisplay; },
    get preferredPetDisplay() { return preferredPetDisplay; },
    get getPetPresentation() { return getPetPresentation; },
    get suggestedNapcatDirectory() { return suggestedNapcatDirectory; },
    get inspectNapcatDirectory() { return inspectNapcatDirectory; },
    get preferences() { return preferences; },
    set preferences(value) { preferences = value; },
    get dataMigrationInProgress() { return dataMigrationInProgress; },
    set dataMigrationInProgress(value) { dataMigrationInProgress = value; if (value && LOCAL_AGENT_LIFECYCLE_ENABLED) localAgentLifecycle?.migrationStarting(); },
    get quitting() { return quitting; },
    set quitting(value) { quitting = value; },
  });

  require('./chat-context-menu').registerChatMenu(ipcMain, { isTrustedMainFrame, Menu, clipboard, window: () => mainWindow });
  registerChatIpc(ipcMain, {
    app,
    get appDataDir() { return appDataDir; },
    // 常量与内置模块：注册时取值即可。
    BASE_URL, MAX_INLINE_VIDEO_BYTES, ATTACHMENT_LIMITS, CHAT_SEND_TIMEOUT_MS, dialog, crypto, fs, path,
    Notification,
    get preferences() { return preferences; },
    get systemScreenLocked() { return systemScreenLocked; },
    r37Remember(key) { preferences = writePreferences(preferencesPath, { ...preferences,
      r37NotificationSeen: [...(preferences.r37NotificationSeen || []), key].slice(-256) }, screen.getAllDisplays()); },
    // 模块级状态与顶层函数：用 getter，调用时才读。
    get isTrustedMainFrame() { return isTrustedMainFrame; },
    get isTrustedPetFrame() { return isTrustedPetFrame; },
    get requestApi() { return requestApi; },
    get backendReady() { return backendReady; },
    get appToken() { return appToken; },
    get normalizePetEmotion() { return normalizePetEmotion; },
    get log() { return log; },
    get inlineVideoMime() { return inlineVideoMime; },
    get readBoundedVideoBody() { return readBoundedVideoBody; },
    get safeDownloadName() { return safeDownloadName; },
    get mainWindow() { return mainWindow; },
    get petWindow() { return petWindow; },
    get activeAttachmentUploads() { return activeAttachmentUploads; },
    get requestAttachmentUpload() { return requestAttachmentUpload; },
    get validateAttachmentCandidate() { return validateAttachmentCandidate; },
    get requestVideoUpload() { return requestVideoUpload; },
    getAgentActivity: () => dshAgentManager?.getActivitySummary?.() || { running: false, phase: 'idle', lastFinishedAt: 0 },
  });
  registerComputerIpc(ipcMain, {
    isTrustedMainFrame, isTrustedPetFrame, requestApi, publishComputerAssistStatus, cancelComputerAssist,
    startComputerAssist, pauseComputerAssist, resumeComputerAssist, getDisplayOptions, createMainWindow,
    restoreDeferredWindows, refreshComputerTargetWindowList, clearComputerSelectableWindows,
    clearActiveComputerTargetCapture, captureComputerWindowObservation, computerAuthorizationPath,
    collectComputerResourceDiagnostics, logComputerDiagnostic,
    computerTaskDiagnostics, computerTaskCapabilities, computerAssistProgress, computerProgressSession,
    readComputerAssistStatus, computerAuthorization, computerBrowserIsolation, computerTaskPreview,
    computerOwnedDraftHost, computerSemanticHost, computerClarifications, computerActionReviews, computerV2Entry,
    get preferences() { return preferences; },
    get pendingSubmitEvidence() { return pendingSubmitEvidence; },
    get activeComputerAssist() { return activeComputerAssist; },
    get activeComputerWebTask() { return activeComputerWebTask; },
    get activeScreenAssistRun() { return activeScreenAssistRun; },
    get screenAnalysisRequestInProgress() { return screenAnalysisRequestInProgress; },
    get backendReady() { return backendReady; },
    get systemScreenLocked() { return systemScreenLocked; },
    get quitting() { return quitting; },
    get mainWindow() { return mainWindow; },
    get computerSelectableWindows() { return computerSelectableWindows; },
    get computerSelectableWindowsExpiresAtMs() { return computerSelectableWindowsExpiresAtMs; },
    get activeComputerTargetCapture() { return activeComputerTargetCapture; },
    set activeComputerTargetCapture(value) { activeComputerTargetCapture = value; },
    get computerTargetCaptureExpiryTimer() { return computerTargetCaptureExpiryTimer; },
    set computerTargetCaptureExpiryTimer(value) { computerTargetCaptureExpiryTimer = value; },
  });
  registerPetDragIpc(ipcMain, {
    isTrustedPetFrame, screen, createPetDragSession, updatePetDragSession,
    get petClickThrough() { return petClickThrough; },
    get petWindow() { return petWindow; },
    get activePetDragSession() { return activePetDragSession; },
    set activePetDragSession(value) { activePetDragSession = value; },
  });
}

function setPetClickThrough(enabled) {
  petClickThrough = Boolean(enabled);
  activePetDragSession = null;
  if (petWindow && !petWindow.isDestroyed()) {
    if (petClickThrough) petWindow.setIgnoreMouseEvents(true, { forward: true });
    else petWindow.setIgnoreMouseEvents(false);
    petWindow.webContents.send('pet:click-through-state', petClickThrough);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pet:click-through-state', petClickThrough);
  }
  if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
}

function getPetPresentation(reset = false) {
  return { ...getPetActivity(petActivity, petEmotion), theme: preferences.theme, contextId: petExpressionContextId,
    expression_state: petExpressionGate.current(), speech_active: petSpeechActive, reset };
}

function revokePetPresentation(revoke = true) {
  if (revoke) petExpressionGate.revoke();
  clearTimeout(petActivityTimer);
  clearTimeout(petExpressionExpiryTimer);
  clearTimeout(petExpressionRequestTimer);
  petActivity = 'idle'; petEmotion = 'neutral'; petSpeechActive = false;
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send('pet:activity-state', getPetPresentation(true));
    petWindow.webContents.send('pet:mouth-level', 0);
  }
}

function setPetActivity(value, emotion, holdUntilStopped = false) {
  const activity = normalizePetActivity(value);
  if (emotion !== undefined && emotion !== null && emotion !== '') {
    petEmotion = normalizePetEmotion(emotion);
  } else if (activity !== 'idle') {
    petEmotion = 'neutral';
  } else if (petExpressionContextId && !petExpressionGate.current()) {
    petEmotion = 'neutral';
  }
  petActivity = activity;
  petSpeechActive = activity === 'speaking' && holdUntilStopped;
  clearTimeout(petActivityTimer);
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send('pet:activity-state', getPetPresentation());
  }
  const resetAfter = activity === 'speaking' ? (holdUntilStopped ? 0 : 4200) : activity === 'error' ? 6000 : 0;
  if (resetAfter) {
    petActivityTimer = setTimeout(() => {
      if (petActivity === activity) setPetActivity('idle');
    }, resetAfter);
  }
}

function setPetMenuOpen(open) {
  if (!petWindow || petWindow.isDestroyed()) return null;
  if (petMenuOpen === open) {
    return {
      open, side: petMenuSide,
      shift: open ? petWindow.getBounds().width - PET_BASE_WIDTH : 0,
      menuOverlay: petMenuOverlay,
    };
  }
  const currentBounds = petWindow.getBounds();
  const display = screen.getDisplayMatching(currentBounds);
  const layout = getPetMenuBounds(currentBounds, display.workArea, open, petMenuSide);
  if (!layout) return null;
  petMenuOpen = open;
  petMenuSide = layout.side;
  petMenuOverlay = layout.menuOverlay === true;
  ignorePetMoveReactionUntil = Date.now() + 350;
  petWindow.setBounds(layout.bounds, false);
  return { open, side: layout.side, shift: layout.shift, menuOverlay: petMenuOverlay };
}

function restoreDeferredWindows({ refreshLockState = false } = {}) {
  if (refreshLockState) {
    try { systemScreenLocked = powerMonitor.getSystemIdleState(1) === 'locked'; }
    catch { /* retain the last known lock state and fail closed */ }
  }
  const result = restorePendingWindows(windowsToRestoreAfterUnlock, {
    isLocked: systemScreenLocked,
    showWindow: (window) => window.showInactive(),
    onError: (error) => log('Could not restore an application window after unlock', error.message),
  });
  if (result.restored) log('Application windows restored after unlock', `count=${result.restored}`);
  return result;
}

function getDisplayOptions() {
  const primaryId = String(screen.getPrimaryDisplay().id);
  return screen.getAllDisplays().map((display, index) => ({
    id: String(display.id),
    label: formatDisplayLabel(display, index, primaryId),
    primary: String(display.id) === primaryId,
  }));
}

function getPreferencesPayload() {
  const displays = getDisplayOptions();
  const availableIds = new Set(displays.map((display) => display.id));
  const safePreferences = {
    ...preferences,
    petDisplayId: preferences.petDisplayId === 'auto' || availableIds.has(preferences.petDisplayId)
      ? preferences.petDisplayId
      : 'auto',
  };
  const running = Boolean(backend && backend.exitCode === null);
  return { ok: true, preferences: safePreferences, displays,
    qqChannelActive: running ? backendQqEnabled : null,
    channelRequiresRestart: running && backendQqEnabled !== safePreferences.qqChannelEnabled,
    lowMemoryActive: bootLowMemoryModeActive,
    lowMemoryRequiresRestart: bootLowMemoryModeActive !== Boolean(safePreferences.lowMemoryMode) };
}

function preferredPetDisplay() {
  const displays = screen.getAllDisplays();
  return selectPetDisplay(preferences, displays, screen.getPrimaryDisplay());
}

function positionPetOnDisplay(display) {
  if (!petWindow || petWindow.isDestroyed() || !display) return;
  const bounds = petWindow.getBounds();
  petWindow.setBounds(petWindowBounds(display.workArea, bounds.width, bounds.height));
}

function keepPetOnAvailableDisplay() {
  screenCaptureEpoch += 1;
  clearActiveScreenCapture();
  clearActiveComputerTargetCapture();
  clearComputerSelectableWindows();
  if (activeComputerAssist || computerV2Entry.isBusy()) void cancelComputerAssist('display_changed');
  cancelActiveDesktopToolRequest('display_changed');
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('screen:cleared');
  if (petWindow && !petWindow.isDestroyed()) positionPetOnDisplay(preferredPetDisplay());
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app:preferences-changed', getPreferencesPayload());
  }
}

// The engine spends up to REQUEST_TIMEOUT (90s) per attempt with LLM_RETRIES (2) retries
// before it answers at all, so a chat turn that finishes on its third attempt takes ~270s.
// The old 120s default cut those turns off in the app while the engine was still working.
const CHAT_SEND_TIMEOUT_MS = 300_000;

// 桌面工具审批泵与取消族（runDesktopApprovalPump / cancelActiveDesktopToolRequest /
// handleDesktopToolAction）已整段搬进 desktop/desktop-tool-approval.js（批次 4 第二十一刀），
// 工厂 createDesktopToolApproval 在文件头导入。20 个自由标识符全部惰性注入：工厂创建时一个都不取值 ——
// mainWindow / appToken / backendReady 是主进程运行期状态，取值那一刻就会把「现在是什么」拍死。
// 其中 approvalPumpRunning / activeDesktopToolRequest / activeDesktopActionRequestId 在段内会被赋值，
// 所以这 3 个 getter + setter 成对，其余 17 个只有 getter。
// 三个函数之间没有互调；审批泵的恢复回调是模块内自引用（同一个函数对象），不经本块 ——
// 走本块会调度到这里的同名绑定，拿不到模块闭包状态。
// 与上一层 desktop-tool-pump.js 的注入块装的是两个不同的泵：那个轮询 /app/api/tools/next，
// 这个轮询 /app/api/approvals/next，别混。
// 本块刻意留在审批泵原位：上锚点是 CHAT_SEND_TIMEOUT_MS 常量，下锚点是 app-windows 的注入块注释；
// 而装大段 main.js 进沙箱的测试，切片最靠下的边界是 registerIpc 的函数声明，次靠下是 buildTrayMenu 的
// 函数声明，因此本块与任何 vm 切片区间重叠 0 行。
const {
  runDesktopApprovalPump,
  cancelActiveDesktopToolRequest,
  handleDesktopToolAction,
} = createDesktopToolApproval({
  get activeDesktopActionRequestId() { return activeDesktopActionRequestId; },
  set activeDesktopActionRequestId(value) { activeDesktopActionRequestId = value; },
  get activeDesktopToolRequest() { return activeDesktopToolRequest; },
  set activeDesktopToolRequest(value) { activeDesktopToolRequest = value; },
  get activeUiaChild() { return activeUiaChild; },
  get appToken() { return appToken; },
  get approvalPumpRecovery() { return approvalPumpRecovery; },
  get approvalPumpRunning() { return approvalPumpRunning; },
  set approvalPumpRunning(value) { approvalPumpRunning = value; },
  get backendReady() { return backendReady; },
  get computerOverlay() { return computerOverlay; },
  get desktopToolSnapshots() { return desktopToolSnapshots; },
  get desktopToolTargets() { return desktopToolTargets; },
  get dialog() { return dialog; },
  get dshApprovalDialogOptions() { return dshApprovalDialogOptions; },
  get log() { return log; },
  get mainWindow() { return mainWindow; },
  get normalizeDshApprovalRequest() { return normalizeDshApprovalRequest; },
  get performUiaActionRequest() { return performUiaActionRequest; },
  get quitting() { return quitting; },
  get requestApi() { return requestApi; },
  get shouldApproveDshRequest() { return shouldApproveDshRequest; },
  get systemScreenLocked() { return systemScreenLocked; },
});

// 窗口与托盘创建族（createMainWindow / createPetWindow / createTray）已整段搬进
// desktop/app-windows.js（批次 4 第十三刀），工厂 createAppWindows 在文件头导入。
// 33 个自由标识符全部惰性注入：工厂创建时一个都不取值 —— mainWindow / tray / petWindow
// 是主进程窗口槽，取值那一刻就会把「现在到底有没有窗口」拍死。
// 其中 mainWindow / quitting / activePetDragSession / petMenuOpen / petMenuOverlay / petMenuSide /
// petWindow / tray 在段内会被赋值，所以这 8 个 getter + setter 成对，其余 25 个只有 getter。
// 三个函数之间没有互调；buildTrayMenu（原 main.js 4529-4553，留在原处）里那处 createPetWindow
// 调用的就是本注入块绑定的函数，createTray 则经 deps.buildTrayMenu 回调它。
// 注入块刻意放在所有测试 vm 切片段之外：上方锚点是 requestVideoUpload 函数声明的结尾 }（原 main.js 4378），
// 下方锚点是 buildTrayMenu 的函数声明（原 main.js 4529）。
// 把大段 main.js 装进沙箱的测试（ipc-trust / windows-input-stray-window / computer-assist-flow /
// computer-assist-cleanup / computer-multi-app / computer-runtime-resources）最靠下的切片锚点都是
// 「function registerIpc」，因此本块与所有切片重叠 0 段。
const {
  createMainWindow, createPetWindow, createTray,
} = createAppWindows({
  get Menu() { return Menu; },
  get nativeImage() { return nativeImage; },
  get BASE_URL() { return BASE_URL; },
  get BrowserWindow() { return BrowserWindow; },
  get PET_URL() { return PET_URL; },
  get Tray() { return Tray; },
  get activeComputerAssist() { return activeComputerAssist; },
  get activePetDragSession() { return activePetDragSession; },
  set activePetDragSession(value) { activePetDragSession = value; },
  get app() { return app; },
  get buildTrayMenu() { return buildTrayMenu; },
  get cancelActiveDesktopToolRequest() { return cancelActiveDesktopToolRequest; },
  get cancelComputerAssist() { return cancelComputerAssist; },
  get clearActiveScreenCapture() { return clearActiveScreenCapture; },
  get computerOwnedDraftHost() { return computerOwnedDraftHost; },
  get computerV2Entry() { return computerV2Entry; },
  get getPetPresentation() { return getPetPresentation; },
  get ignorePetMoveReactionUntil() { return ignorePetMoveReactionUntil; },
  get isNapcatWebuiUrl() { return isNapcatWebuiUrl; },
  get log() { return log; },
  get mainWindow() { return mainWindow; },
  set mainWindow(value) { mainWindow = value; },
  get path() { return path; },
  get pathToFileURL() { return pathToFileURL; },
  get petClickThrough() { return petClickThrough; },
  get petMenuOpen() { return petMenuOpen; },
  set petMenuOpen(value) { petMenuOpen = value; },
  get petMenuOverlay() { return petMenuOverlay; },
  set petMenuOverlay(value) { petMenuOverlay = value; },
  get petMenuSide() { return petMenuSide; },
  set petMenuSide(value) { petMenuSide = value; },
  get petWindow() { return petWindow; },
  set petWindow(value) { petWindow = value; },
  get petWindowBounds() { return petWindowBounds; },
  get preferences() { return preferences; },
  get preferredPetDisplay() { return preferredPetDisplay; },
  get quitting() { return quitting; },
  set quitting(value) { quitting = value; },
  get restoreDeferredWindows() { return restoreDeferredWindows; },
  get revokePetPresentation() { return revokePetPresentation; },
  get session() { return session; },
  get onTrayHibernate() {
    return () => {
      if (backendReady) void requestApi('/app/api/system/memory-trim', { method: 'POST', timeoutMs: 8000 }).catch(() => {});
    };
  },
  get shell() { return shell; },
  get tray() { return tray; },
  set tray(value) { tray = value; },
});

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: '打开工作台', click: () => { restoreDeferredWindows({ refreshLockState: true }); mainWindow?.show(); mainWindow?.focus(); } },
    { label: '打开桌宠', click: createPetWindow },
    { label: '打开控制台', click: () => {
      restoreDeferredWindows({ refreshLockState: true });
      mainWindow?.show();
      mainWindow?.webContents.send('app:navigate', 'console');
    } },
    { type: 'separator' },
    {
      label: computerOwnedDraftHost.isBusy() ? '结束并清空本地临时草稿'
        : activeComputerAssist || computerV2Entry.isBusy() ? '停止电脑协助（已发出输入无法撤回）' : '电脑协助未运行',
      enabled: Boolean(computerOwnedDraftHost.isBusy() || activeComputerAssist || computerV2Entry.isBusy()),
      click: () => { void cancelComputerAssist('tray_stop'); },
    },
    { type: 'separator' },
    {
      label: '桌宠鼠标穿透：' + (petClickThrough ? '开' : '关') + (petClickThroughShortcutRegistered ? '（Ctrl+Alt+Shift+M 切换）' : '（可从托盘切换）'),
      click: () => setPetClickThrough(!petClickThrough),
    },
    { type: 'separator' },
    { label: '退出应用', click: () => { quitting = true; app.quit(); } },
  ]);
}

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => { restoreDeferredWindows({ refreshLockState: true }); mainWindow?.show(); mainWindow?.focus(); });
  app.whenReady().then(async () => {
    // Windows 通知需要"开始菜单里存在 AUMID 匹配的快捷方式"。打包后由 electron-builder
    // 生成（appId = APP_ID）；开发模式没有那个快捷方式，Electron 官方文档的做法是把
    // node_modules\electron\dist\electron.exe 固定到开始菜单，并把 AUMID 设为 process.execPath
    // ——两者匹配后通知才会显示（否则 show() 成功但系统静默丢弃）。
    app.setAppUserModelId(app.isPackaged ? APP_ID : process.execPath);
    try { systemScreenLocked = powerMonitor.getSystemIdleState(1) === 'locked'; } catch { /* lock events remain the fallback */ }
    powerMonitor.on('lock-screen', () => {
      computerOwnedDraftHost.invalidate();
      systemScreenLocked = true;
      screenCaptureEpoch += 1;
      clearActiveScreenCapture();
      clearActiveComputerTargetCapture();
      clearComputerSelectableWindows();
      if (petWindow && !petWindow.isDestroyed()) petWindow.webContents.send('pet:power-mode', 'paused');
      if (activeComputerAssist || computerV2Entry.isBusy()) void cancelComputerAssist('screen_locked');
      cancelActiveDesktopToolRequest('screen_locked');
      uiaSnapshots.clear();
      if (activeUiaChild) activeUiaChild.kill();
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('screen:cleared');
    });
    powerMonitor.on('suspend', () => {
      if (petWindow && !petWindow.isDestroyed()) petWindow.webContents.send('pet:power-mode', 'paused');
    });
    powerMonitor.on('unlock-screen', () => {
      systemScreenLocked = false;
      restoreDeferredWindows();
      if (petWindow && !petWindow.isDestroyed() && petWindow.isVisible()) {
        petWindow.webContents.send('pet:power-mode', 'idle');
      }
    });
    powerMonitor.on('resume', () => restoreDeferredWindows({ refreshLockState: true }));
    app.on('browser-window-focus', (_event, window) => {
      if (activeComputerAssist && !activeComputerAssist.questionWait && !activeComputerAssist.reviewWait && computerNativeDialogDepth === 0
          && (window === mainWindow || window === petWindow)) {
        if (activeComputerAssist.session.get().status !== 'resume_pending') void pauseComputerAssist('workbench_focused');
      }
      restoreDeferredWindows({ refreshLockState: true });
    });
    protocol.handle(PET_SCHEME.slice(0, -1), async (request) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405 });
      }
      const assetPath = resolvePetAssetPath(PET_UI_ROOT, request.url);
      if (!assetPath) return new Response('Not found', { status: 404 });
      try {
        const stat = await fs.promises.stat(assetPath);
        if (!stat.isFile()) return new Response('Not found', { status: 404 });
        const body = request.method === 'HEAD' ? null : await fs.promises.readFile(assetPath);
        return new Response(body, {
          headers: {
            'content-type': petAssetContentType(assetPath),
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    let userDataRoot = app.getPath('userData');
    // 兼容从旧产品名「鲸鱼娘工作台」升级到「栖隅 · Nooki」：若新目录无数据而旧目录有数据，无感继承旧目录避免丢失记忆与小镇存档。
    if (!ISOLATED_TEST_PROFILE && !dailyRelease) {
      const legacyUserDataRoot = path.join(app.getPath('appData'), '鲸鱼娘工作台');
      const curHasData = fs.existsSync(activeDataLocationPath(userDataRoot))
        || fs.existsSync(path.join(userDataRoot, '鲸鱼娘工作台'));
      const legacyHasData = legacyUserDataRoot !== userDataRoot
        && (fs.existsSync(activeDataLocationPath(legacyUserDataRoot))
          || fs.existsSync(path.join(legacyUserDataRoot, '鲸鱼娘工作台')));
      if (!curHasData && legacyHasData) {
        userDataRoot = legacyUserDataRoot;
      }
    }
    appLog = path.join(userDataRoot, 'desktop.log');
    finishStartupLogs();
    if (ISOLATED_TEST_PROFILE) {
      log('Using isolated test profile', userDataRoot);
      log('Isolated runtime details', `variant=${ISOLATED_TEST_VARIANT}; Electron=${process.versions.electron}; Chromium=${process.versions.chrome}; executable=${process.execPath}`);
      for (const line of isolatedEarlyProcessEvents.splice(0)) appLogSink.write(line);
    }
    dataLocationPointerPath = activeDataLocationPath(userDataRoot);
    const migrationRecovery = await recoverInterruptedDataMigration(
      dataLocationPointerPath,
      path.join(userDataRoot, '鲸鱼娘工作台'),
    );
    if (migrationRecovery.error) {
      log('Data directory migration recovery needs attention', migrationRecovery.error);
    } else if (migrationRecovery.recovered) {
      log('Recovered interrupted data directory migration', migrationRecovery.directory);
    } else if (migrationRecovery.cleaned) {
      log('Removed an incomplete data migration staging copy; original data remains active.');
    }
    // 装好的应用与 npm start 共用同一个数据目录（app name 取自 package.json），没有首启迁移这一步。
    const storedDataLocation = readActiveDataLocation(
      dataLocationPointerPath,
      path.join(userDataRoot, '鲸鱼娘工作台'),
    );
    appDataDir = storedDataLocation.directory;
    fs.mkdirSync(appDataDir, { recursive: true });
    appLog = path.join(appDataDir, 'desktop.log');
    if (storedDataLocation.error) {
      log('Stored application data location is invalid; using default directory', storedDataLocation.error);
    }
    preferencesPath = path.join(appDataDir, 'preferences.json');
    preferences = readPreferences(
      preferencesPath,
      screen.getAllDisplays(),
      (message) => log('Preferences recovery warning', message),
    );
    registerIpc();
    createMainWindow();
    installDesktopConsoleAuth();
    createTray();
    if (preferences.showPetOnStartup) createPetWindow();
    screen.on('display-added', keepPetOnAvailableDisplay);
    screen.on('display-removed', keepPetOnAvailableDisplay);
    screen.on('display-metrics-changed', keepPetOnAvailableDisplay);
    petClickThroughShortcutRegistered = globalShortcut.register('Control+Alt+Shift+M', () => {
      setPetClickThrough(!petClickThrough);
    });
    if (!petClickThroughShortcutRegistered) log('Could not register pet click-through shortcut.');
    if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
    mainWindow?.webContents.once('did-finish-load', async () => {
      const state = await startBackend();
      mainWindow?.webContents.send('app:backend-state', state);
      void runDesktopApprovalPump();
      void runDesktopToolPump();
    });
  });
  app.on('activate', () => {
    if (mainWindow) mainWindow.show();
    else {
      createMainWindow();
      if (LOCAL_AGENT_LIFECYCLE_ENABLED) mainWindow?.webContents.once('did-finish-load', attachLocalAgentLifecycle);
    }
  });
  app.on('before-quit', (event) => {
    if (devProjectReadEntry?.beforeQuit(event)) return;
    computerWorkbenchAttention.dispose();
    napcatStartHost.dispose();
    quitting = true;
    void computerSemanticHost.dispose().catch(() => { log('Semantic browser cleanup failed during quit'); });
    computerOwnedDraftHost.invalidate();
    void computerBrowserIsolation.dispose().then(result => {
      if (!result.ok) log('Readonly browser cleanup incomplete during quit');
    }).catch(() => { log('Readonly browser cleanup failed during quit'); });
    approvalPumpRecovery.cancel();
    desktopToolPumpRecovery.cancel();
    clearBackendRecovery(true);
    clearActiveScreenCapture();
    clearActiveComputerTargetCapture();
    clearComputerSelectableWindows();
    destroyComputerInputWorker('应用正在退出');
    if (activeComputerAssist || computerV2Entry.isBusy()) void cancelComputerAssist('application_quitting');
    cancelActiveDesktopToolRequest('application_quitting');
    if (typeof dshAgentManager !== 'undefined' && dshAgentManager) void dshAgentManager.shutdown().catch(() => { log('DSH agent shutdown warning during quit'); });
    if (!allowQuit && !hasExited(backend)) {
      event.preventDefault();
      if (quitStopping) return;
      quitStopping = true;
      void stopManagedBackend().then((stopped) => {
        if (!stopped) throw Error('Backend process-tree shutdown was not confirmed');
        appLogSink.flush();
        allowQuit = true;
        app.quit();
      }).catch((error) => {
        log('Backend shutdown failed during quit', error.message);
        quitting = false;
        quitStopping = false;
        backendError = '后端退出清理未确认，工作台暂未退出。请查看日志后从托盘重试退出；不会关闭其他程序。';
        publishBackendState({ ready: false, error: backendError });
        mainWindow?.show();
      });
      return;
    }
    appLogSink.flush();
    if (tray) tray.destroy();
    globalShortcut.unregisterAll();
    allowQuit = true;
  });
  app.on('window-all-closed', () => { /* tray app stays alive until explicit exit */ });
}

process.on('uncaughtException', (error) => log('Uncaught exception', error.stack || error.message));
process.on('unhandledRejection', (reason) => {
  // Rejections used to vanish silently: nothing in the app handled them, so a failing
  // tool call or IPC handler left no trace at all in desktop.log.
  log('Unhandled rejection', reason instanceof Error ? (reason.stack || reason.message) : String(reason));
});
// 电脑输入判据与收尾族六个函数整段搬进 desktop/computer-input-judgements.js（批次 4 第十八刀）：
// 确认弹窗观察范围（原 2451-2479）、按控制引用解析瞄准点（2666-2698）、提交证据采集（2886-2918）、
// 安全停会话（2944-2961）、零输入步是否已消耗（3001-3004）、收尾结算（3171-3201）。原位置就地删空，
// 加载期引用 0 处：六个函数的消费点全部在别的函数体内，main.js 里只剩 stopComputerSessionForSafety 的
// 两处调用（rejectComputerLeaseRecovery 与 nativeCallRefusal）。
// 24 个依赖全部惰性注入：工厂创建时一个都不取值 —— computerTaskPreview / computerOverlay /
// activeComputerAssist 是主进程的运行时槽，取值那一刻就会把「现在这一轮是谁」拍死。
// 其中只有 computerNativeDialogDepth 在段内既读又写（弹窗计数自增 / 回落），getter + setter 成对；
// 其余 23 个只读，只有 getter；只写 0 个。
// 注入块刻意放在文件末尾：三个测试整段 vm 执行 main.js 从 publishComputerTaskPreview 到 registerIpc
// 的那一段，六段函数全部落在该区间内 —— 在它们各自的原位置留注入块，那几段会被切片当成可执行代码跑掉，
// 而切片里并没有 createComputerInputJudgements。文件末尾不被任何切片覆盖；原来「从收尾结算函数切到文件末尾」
// 的那条测试已改成读本模块。
const {
  collectComputerSubmitEvidence,
  confirmComputerPopupScope,
  refAimedComputerTarget,
  settleComputerToolStep,
  stopComputerSessionForSafety,
  zeroInputStepConsumed,
} = createComputerInputJudgements({
  get STEP_REFUND_LIMIT() { return STEP_REFUND_LIMIT; },
  get activeComputerAssist() { return activeComputerAssist; },
  get activeDesktopToolRequest() { return activeDesktopToolRequest; },
  get adapterCapability() { return adapterCapability; },
  get collectSubmitEvidence() { return collectSubmitEvidence; },
  get computerActionReviews() { return computerActionReviews; },
  get computerElementNormalizedPoint() { return computerElementNormalizedPoint; },
  get computerElementPointFailure() { return computerElementPointFailure; },
  get computerNativeDialogDepth() { return computerNativeDialogDepth; },
  set computerNativeDialogDepth(value) { computerNativeDialogDepth = value; },
  get computerOverlay() { return computerOverlay; },
  get computerStepInputIssued() { return computerStepInputIssued; },
  get computerTaskPreview() { return computerTaskPreview; },
  get desktopToolSnapshots() { return desktopToolSnapshots; },
  get desktopToolTargets() { return desktopToolTargets; },
  get dialog() { return dialog; },
  get frameKey() { return frameKey; },
  get log() { return log; },
  get logComputerDiagnostic() { return logComputerDiagnostic; },
  get mainWindow() { return mainWindow; },
  get readComputerWindowLease() { return readComputerWindowLease; },
  get releaseComputerSessionResources() { return releaseComputerSessionResources; },
  get releaseComputerWindowLease() { return releaseComputerWindowLease; },
  get selectSubmitAdapter() { return selectSubmitAdapter; },
  get submitEvidenceReads() { return submitEvidenceReads; },
});

// 后端生命周期与附件上传四个函数（意外退出恢复排程 / Python 运行时解析 / 受管后端停止 / 附件上传请求）
// 已整段搬进 desktop/backend-lifecycle.js（批次 4 第十九刀），工厂 createBackendLifecycle 在文件头导入。
// 31 个自由标识符全部惰性注入：工厂创建时一个都不取值 —— backend / backendError / appToken / backendReady
// 是主进程的运行时槽，取值那一刻就会把「现在到底连没连上后端」拍死。
// 其中 appToken / backend / backendError / backendExitExpected / backendReady 这 5 个在段内既读又写，
// getter + setter 成对；backendRecoveryTimer / backendReadySince 只被写，只有 setter；其余 24 个只有 getter。
// 注入块放在文件末尾而不是原位：最靠下的测试 vm 切片止于 registerIpc 那一带，文件末尾在所有切片之外；
// 被引用的名字全部声明在上面，加载期引用 0 处 —— 没有 TDZ 窗口。
// 反向注入照旧：后端桥的注入块取 resolvePython / scheduleBackendRecovery / stopManagedBackend 的 getter，
// 惰性取值，与本块的前后顺序无关。
const {
  scheduleBackendRecovery, resolvePython, stopManagedBackend, requestAttachmentUpload,
} = createBackendLifecycle({
  get BASE_URL() { return BASE_URL; },
  get localAgentLifecycle() { return LOCAL_AGENT_LIFECYCLE_ENABLED ? localAgentLifecycle : null; },
  get localAgentAuditHost() { return LOCAL_AGENT_NATIVE_AUDIT_HOST_ENABLED ? localAgentAuditHost : null; },
  get activeComputerAssist() { return activeComputerAssist; },
  get app() { return app; },
  get appToken() { return appToken; },
  set appToken(value) { appToken = value; },
  get backend() { return backend; },
  set backend(value) { backend = value; },
  get backendError() { return backendError; },
  set backendError(value) { backendError = value; },
  get backendExitExpected() { return backendExitExpected; },
  set backendExitExpected(value) { backendExitExpected = value; },
  get backendReady() { return backendReady; },
  set backendReady(value) { backendReady = value; },
  set backendReadySince(value) { backendReadySince = value; },
  get backendRecoveryPolicy() { return backendRecoveryPolicy; },
  set backendRecoveryTimer(value) { backendRecoveryTimer = value; },
  get cancelActiveDesktopToolRequest() { return cancelActiveDesktopToolRequest; },
  get cancelComputerAssist() { return cancelComputerAssist; },
  get clearBackendRecovery() { return clearBackendRecovery; },
  get computerOwnedDraftHost() { return computerOwnedDraftHost; },
  get computerV2Entry() { return computerV2Entry; },
  get createProgressBody() { return createProgressBody; },
  get engineDir() { return engineDir; },
  get fs() { return fs; },
  get hasExited() { return hasExited; },
  get log() { return log; },
  get path() { return path; },
  get publishBackendState() { return publishBackendState; },
  get quitting() { return quitting; },
  get readEngineErrorLogTail() { return readEngineErrorLogTail; },
  get selectPythonCandidate() { return selectPythonCandidate; },
  get settleExpectedExit() { return settleExpectedExit; },
  get spawnSync() { return spawnSync; },
  get startBackend() { return startBackend; },
  get stopChildProcess() { return stopChildProcess; },
  get taskkillTree() { return taskkillTree; },
});
// 电脑协助会话资源与观察轮转族四个函数整段搬进 desktop/computer-session-resources.js（批次 4 第二十刀）：
// 租约观察（原 2251-2273，23 行）、释放会话资源（2729-2746，18 行）、零输入已消耗步（2777-2784，8 行）、
// 复拍轮转（2920-2933，14 行）。原位置就地删空，加载期引用 0 处：四段的调用点全部在别的函数体内、
// 或别的模块的注入块里 —— main.js 里既没有一处本文件内的调用者，四段之间也互不调用。
// 16 个自由标识符全部惰性注入：工厂创建时一个都不取值 —— activeComputerAssist 是主进程的运行时槽，
// 取值那一刻就会把「现在这一轮是谁」拍死；两个租约恢复常量同理，测试会整体替换它们。
// 四段对注入名只有读，没有一处赋值、自增或自减 —— 16 个全部是 getter，getter + setter 0 对，只写 0 个。
// clearTimeout 也不留给运行时全局：既有测试靠替换这个符号证明「释放自己永不抛」，留在全局那条断言会空转。
// process / __dirname / Date 按运行时全局直接用，不注入 —— 新模块与 main.js 同在 desktop/，两个 overlay
// 脚本路径因此与原实现逐字节一致。
// 注入块放在文件末尾而不是原位：最靠下的测试 vm 切片止于 registerIpc 那一带（2024-3062 是最大切片），
// 四段原位置全部落在切片内 —— 在原位留注入块会被切片当成可执行代码跑掉，而切片里没有这个工厂。
// 被引用的名字全部声明在上面，加载期引用 0 处，没有 TDZ 窗口；反向注入照旧：输入判据收尾族的注入块
// 用 getter 取本块释放的 releaseComputerSessionResources，惰性取值，与本块的前后顺序无关。
const {
  releaseComputerSessionResources,
  zeroInputCaughtStep,
  watchComputerApplicationLease,
  rotateComputerObservation,
} = createComputerSessionResources({
  get WATCH_RECOVERY_LIMIT() { return WATCH_RECOVERY_LIMIT; },
  get WATCH_RECOVERY_WINDOW_MS() { return WATCH_RECOVERY_WINDOW_MS; },
  get activeComputerAssist() { return activeComputerAssist; },
  get app() { return app; },
  get cancelComputerAssist() { return cancelComputerAssist; },
  get clearTimeout() { return clearTimeout; },
  get computerRequestIsCurrent() { return computerRequestIsCurrent; },
  get computerStepInputIssued() { return computerStepInputIssued; },
  get crypto() { return crypto; },
  get observeComputerApplicationLease() { return observeComputerApplicationLease; },
  get path() { return path; },
  get publishComputerTaskPreview() { return publishComputerTaskPreview; },
  get recordComputerTextObservation() { return recordComputerTextObservation; },
  get recoverLostComputerWindow() { return recoverLostComputerWindow; },
  get releaseComputerWindowLease() { return releaseComputerWindowLease; },
  get watchOverlayTarget() { return watchOverlayTarget; },
});

// 电脑输入支撑族（批次 4 第二十三刀）：可检查窗口枚举、销毁输入 worker、归一化 worker 结果、
// 坐标吸附、失效引用身份判定五个函数整段搬进 desktop/computer-input-support.js，
// 工厂 createComputerInputSupport 在文件头导入。原位置就地删空，不留空壳。
// 五段原文在 main.js 里互不相邻；其中坐标吸附与失效判定两段的原位置落在测试按源码文本锚点切出来、
// 整段送进 vm 执行的那段区间里（publishComputerTaskPreview 起到 registerIpc 止），
// 切片里只要出现一次工厂调用，加载期就会抛 ReferenceError（前二十二刀同型），
// 所以注入块放在文件末尾 —— 所有 vm 切片都止于 registerIpc 那一带，文件末尾不被任何切片覆盖。
// 17 个依赖全部惰性注入：工厂创建时一个都不取值 —— preferences / mainWindow / petWindow /
// computerOverlay / computerInputWorker 是主进程运行时状态，创建期取值会把当时的值拍死。
// 其中只有 computerInputWorker 在段内被赋值（销毁时置 null），getter + setter 成对；其余 16 个只读。
// clearTimeout 也注入：既有测试靠替换这个符号观察销毁路径，留在全局会让那条断言空转。
// 加载期引用 0 处：五段的消费点全在别的模块（经各自 deps 惰性取值）和本文件 before-quit 处理函数体内
// （运行期才调用），所以这块 const 与上面那些 getter 之间没有 TDZ 窗口。
// ⚠️ 这段注释里刻意不写任何「声明原文」（像 function 名字( 这种）：测试就是拿那种文本当锚点。
const { destroyComputerInputWorker, normalizeComputerInputWorkerResult, selectInspectableWindowSources, snapComputerPoint, staleRefIdentity } = createComputerInputSupport({
  get clearTimeout() { return clearTimeout; },
  get computerInputWorker() { return computerInputWorker; },
  set computerInputWorker(value) { computerInputWorker = value; },
  get computerNativeTarget() { return computerNativeTarget; },
  get computerOverlay() { return computerOverlay; },
  get findBlockedWindowSource() { return findBlockedWindowSource; },
  get getWindowHandleString() { return getWindowHandleString; },
  get log() { return log; },
  get mainWindow() { return mainWindow; },
  get normalizeNativeTargetDiagnostic() { return normalizeNativeTargetDiagnostic; },
  get normalizeNativeTextDiagnostic() { return normalizeNativeTextDiagnostic; },
  get parseWindowSourceHandle() { return parseWindowSourceHandle; },
  get petWindow() { return petWindow; },
  get preferences() { return preferences; },
  get readComputerHitMetadata() { return readComputerHitMetadata; },
  get refIdentityDrift() { return refIdentityDrift; },
  get runWindowsInputScript() { return runWindowsInputScript; },
});
