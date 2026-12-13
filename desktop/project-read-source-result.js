'use strict';
// Closed public reason table. Never copy an exception or pathname into UI state.
const MESSAGES = Object.freeze({
  binding_invalid: '来源与原任务身份不匹配，未继续读取。',
  parent_invalidated: '原任务已取消、到期或页面身份已变化，未重试。',
  revision_changed: '候选版本或授权范围已变化，未继续读取。',
  detail_invalid: '选源请求与原期限、额度或许可不匹配。',
  source_not_approved: '本次来源范围未获批准，没有打开目录选择器或读取正文。',
  source_confirmation_failed: '来源确认未正常结束，没有打开目录选择器或自动重试。',
  picker_result_invalid: '选择结果无效，没有扩大读取范围。',
  root_mismatch: '所选根与本次固定范围不一致，未读取正文。',
  selection_cancelled: '本次选源已取消，未读取正文。',
  selection_failed: '选源未正常结束，未自动重试。',
  released: '来源已回收。'
});
function sourceResult(state) {
  const code = Object.hasOwn(MESSAGES, state?.reason) ? state.reason : null;
  return code ? Object.freeze({ code, message: MESSAGES[code] }) : null;
}
module.exports = Object.freeze({ sourceResult });
