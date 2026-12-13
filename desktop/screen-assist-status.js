'use strict';

const STATUS_COPY = Object.freeze({
  LOCAL_PREVIEW: Object.freeze({ label: '截图已就绪；仅保存在本机，尚未发送。', phase: 'local' }),
  WAIT_SCREEN_CONSENT: Object.freeze({ label: '等待本机确认；取消即可不发送。', phase: 'waiting' }),
  MODEL_TURN: Object.freeze({ label: '已确认发送这一张截图；正在等待模型分析。', phase: 'working' }),
  VERIFY_CAPTURE: Object.freeze({ label: '操作已尝试；正在本机重新截取同一显示器。', phase: 'working' }),
  VERIFY_PREVIEW: Object.freeze({ label: '操作已尝试；新截图仅在本机预览，结果尚未验证。', phase: 'local' }),
  VERIFY_PREVIEW_UNCERTAIN: Object.freeze({ label: '动作结果不确定；请先检查新截图，切勿直接重试。', phase: 'error' }),
  DONE: Object.freeze({ label: '分析完成；本流程没有执行电脑操作。', phase: 'success' }),
  ABORTED: Object.freeze({ label: '已取消发送；没有把截图交给模型。', phase: 'cancelled' }),
  FAILED: Object.freeze({ label: '截图分析失败；本流程没有执行电脑操作。', phase: 'error' }),
});

function createScreenAssistStatus(value) {
  if (value === 'IDLE') return { status: 'IDLE', label: '', phase: 'idle' };
  if (typeof value !== 'string' || !Object.hasOwn(STATUS_COPY, value)) return null;
  return { status: value, ...STATUS_COPY[value] };
}

module.exports = { createScreenAssistStatus };
