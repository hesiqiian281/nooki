const SCREEN_QUESTION_MAX_LENGTH = 1000;

async function analyzeScreenCapture({
  captureId,
  question,
  allowDesktopTools = false,
  getCapture,
  isLocked,
  isBackendReady,
  confirm,
  clearCapture,
  notifySubmitted,
  send,
  onState,
  getActionStatus = () => '',
  captureVerification,
}) {
  const setState = (value) => {
    try { onState?.(value); } catch { /* UI status updates must not change consent behavior. */ }
  };
  const requestedCaptureId = String(captureId || '').trim();
  const normalizedQuestion = String(question || '').trim();
  const capture = getCapture();

  if (!requestedCaptureId || capture?.captureId !== requestedCaptureId
      || typeof capture?.dataUrl !== 'string' || !capture.dataUrl) {
    return { ok: false, error: '这张截图已过期或被清除，请重新截取。' };
  }
  if (isLocked()) return { ok: false, error: '系统已锁屏，不能发送截图。' };
  if (!isBackendReady()) return { ok: false, error: '机器人服务还没有启动完成。' };
  if (normalizedQuestion.length > SCREEN_QUESTION_MAX_LENGTH) {
    return { ok: false, error: `分析问题最多 ${SCREEN_QUESTION_MAX_LENGTH} 个字符。` };
  }
  const allowTools = allowDesktopTools === true;

  setState('WAIT_SCREEN_CONSENT');
  let confirmed;
  try {
    confirmed = await confirm(capture, { allowDesktopTools: allowTools });
  } catch (error) {
    setState('FAILED');
    throw error;
  }
  if (!confirmed) {
    setState('ABORTED');
    return { ok: false, cancelled: true };
  }

  // Re-read state after the native dialog: lock/display changes or expiry can
  // invalidate the preview while the user is deciding.
  const confirmedCapture = getCapture();
  if (isLocked() || confirmedCapture?.captureId !== requestedCaptureId
      || typeof confirmedCapture?.dataUrl !== 'string' || !confirmedCapture.dataUrl) {
    setState('FAILED');
    return { ok: false, error: '截图在确认期间已失效；没有发送，请重新截取。' };
  }

  const screenshot = confirmedCapture.dataUrl;
  clearCapture();
  notifySubmitted(confirmedCapture);
  setState('MODEL_TURN');
  let result;
  let sendError = null;
  try {
    result = await send({
      screenshot,
      question: normalizedQuestion,
      allowDesktopTools: allowTools,
      displayId: confirmedCapture.displayId,
    });
  } catch (error) {
    sendError = error;
    if (!['executed_unverified', 'uncertain'].includes(getActionStatus())) {
      setState('FAILED');
      throw error;
    }
  }

  const actionStatus = getActionStatus();
  if (['executed_unverified', 'uncertain'].includes(actionStatus)) {
    setState('VERIFY_CAPTURE');
    let verificationCapture;
    try {
      verificationCapture = await captureVerification?.(confirmedCapture.displayId);
    } catch (error) {
      verificationCapture = { ok: false, error: error?.message || '操作后截图失败。' };
    }
    const sameDisplay = verificationCapture?.displayId === confirmedCapture.displayId;
    if (verificationCapture?.ok === true && sameDisplay
        && typeof verificationCapture.captureId === 'string' && verificationCapture.captureId
        && typeof verificationCapture.previewDataUrl === 'string' && verificationCapture.previewDataUrl) {
      setState(actionStatus === 'uncertain' ? 'VERIFY_PREVIEW_UNCERTAIN' : 'VERIFY_PREVIEW');
      return {
        ...(result || {}),
        ...(sendError ? { ok: false, error: '操作已尝试，但模型回复中断；请先检查新截图。' } : {}),
        submitted: true,
        actionStatus,
        verificationPreview: {
          captureId: verificationCapture.captureId,
          displayId: verificationCapture.displayId,
          displayLabel: verificationCapture.displayLabel,
          previewDataUrl: verificationCapture.previewDataUrl,
          expiresInSeconds: verificationCapture.expiresInSeconds,
        },
      };
    }
    setState('FAILED');
    return {
      ...(result || {}),
      submitted: true,
      actionStatus,
      verificationError: verificationCapture?.error || '操作后截图无法确认仍来自原显示器；请手动检查当前画面。',
      ...(sendError ? { ok: false, error: '操作已尝试，但模型回复中断；请手动检查当前画面。' } : {}),
    };
  }

  if (sendError) {
    setState('FAILED');
    throw sendError;
  }
  setState(result?.ok ? 'DONE' : 'FAILED');
  return { ...(result || {}), submitted: true };
}

module.exports = { SCREEN_QUESTION_MAX_LENGTH, analyzeScreenCapture };
