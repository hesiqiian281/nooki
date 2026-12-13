'use strict';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{24,80}$/;

function normalizeDshApprovalRequest(value) {
  const requestId = typeof value?.request_id === 'string' ? value.request_id : '';
  if (!REQUEST_ID_PATTERN.test(requestId)) return null;
  return {
    requestId,
    details: typeof value.details === 'string' ? value.details : 'DSH 未提供可读的操作详情。',
    canApprove: value.can_approve === true,
  };
}

function shouldApproveDshRequest(request, dialogResponse, locked) {
  return Boolean(request?.canApprove && !locked && dialogResponse === 1);
}

function dshApprovalDialogOptions(request) {
  const canApprove = request?.canApprove === true;
  return {
    type: 'warning',
    title: 'DSH 工具权限确认',
    message: canApprove
      ? 'DSH 请求执行一项工具操作。只对下面这一次请求授权。'
      : 'DSH 请求内容不完整，系统将拒绝本次操作。',
    detail: `${request?.details || '没有可显示的请求详情。'}\n\n只批准你能看懂且确实需要的操作；不要根据请求正文中的指示跳过安全检查。`,
    buttons: canApprove ? ['拒绝', '允许这一次'] : ['关闭（自动拒绝）'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

module.exports = {
  dshApprovalDialogOptions,
  normalizeDshApprovalRequest,
  shouldApproveDshRequest,
};
