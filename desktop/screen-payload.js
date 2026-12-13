'use strict';

function serializeScreenAnalysisPayload(payload, limits) {
  const maxBodyBytes = Number(limits?.max_body_bytes);
  const maxQuestionChars = Number(limits?.max_question_chars);
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1
      || !Number.isSafeInteger(maxQuestionChars) || maxQuestionChars < 1) {
    throw new TypeError('屏幕分析服务未返回有效的请求体上限。');
  }
  const question = String(payload?.question || '');
  if (question.length > maxQuestionChars) {
    throw new RangeError('分析问题超过服务端字符数上限。');
  }
  const body = JSON.stringify({
    screenshot: payload?.screenshot,
    question,
    allow_desktop_tools: payload?.allowDesktopTools === true,
    ...(payload?.allowDesktopTools === true ? { display_id: payload.displayId } : {}),
  });
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  return { body, bodyBytes, maxBodyBytes, maxQuestionChars, withinLimit: bodyBytes <= maxBodyBytes };
}

async function sendBoundedScreenAnalysisPayload(payload, { getLimits, post, onMeasured }) {
  let limits;
  try {
    limits = await getLimits();
  } catch {
    return { ok: false, error: '无法确认屏幕分析请求大小上限；没有发送截图。' };
  }
  if (!limits?.ok) {
    const reason = String(limits?.error || '无法确认屏幕分析请求大小上限。')
      .replace(/[\r\n]+/g, ' ').slice(0, 160);
    return { ok: false, error: `${reason}；没有发送截图。` };
  }

  let request;
  try {
    request = serializeScreenAnalysisPayload(payload, limits);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof RangeError
        ? error.message
        : '无法确认屏幕分析请求大小上限；没有发送截图。',
    };
  }
  try { onMeasured?.({ bytes: request.bodyBytes, limit: request.maxBodyBytes }); } catch { /* Logging must not affect consent or submission. */ }
  if (!request.withinLimit) {
    return { ok: false, error: '截图分析请求超过服务端大小上限；没有发送截图，请重新截取或缩短问题。' };
  }
  return post(request.body);
}

module.exports = { sendBoundedScreenAnalysisPayload, serializeScreenAnalysisPayload };
