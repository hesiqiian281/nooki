'use strict';
// Native MAIN adapter only. No IPC/renderer approval API. The kernel supplies
// its own immutable preview and independently rechecks it before/after this.
function createSiteTransactionConfirmer({ show, parent, current, activity = () => {}, now = Date.now } = {}) {
  if (![show, parent, current, activity, now].every(fn => typeof fn === 'function')) throw Error('invalid_site_transaction_confirmer');
  return async (preview, { signal, onDeclined } = {}) => {
    if (!signal || signal.aborted || current() !== true || preview?.operation !== 'web-exact-site-transaction'
        || preview.method !== 'POST' || preview.singleUse !== true || preview.bootstrapRemainsFrozen !== true
        || preview.cookies !== false || preview.redirects !== false || preview.retries !== false || preview.modelUpload !== false
        || !['create-record', 'update-record'].includes(preview.effect)
        || !Number.isSafeInteger(preview.expiresAtMs) || now() >= preview.expiresAtMs
        || !Array.isArray(preview.fields) || preview.fields.length < 1 || preview.fields.length > 16) return false;
    const window = parent();
    if (!window || window.isDestroyed()) return false;
    activity(1);
    try {
      if (window.isMinimized?.()) window.restore();
      window.show(); window.focus(); // only the single native review raises the workbench
      if (signal.aborted || current() !== true || now() >= preview.expiresAtMs) return false;
      const fields = preview.fields.map((field, i) => `${i + 1}. ${field.label} (${field.name})\n${field.text}`).join('\n\n');
      const answer = await show(window, { signal, type: 'warning', noLink: true,
        title: '核对本次精确提交', message: '将以下内容一次性发送到这个地址？',
        detail: `任务：${preview.task}\n来源页面：${preview.binding.url}\n实际去向：${preview.url}\n方法：${preview.method}\n后果：${preview.effect === 'create-record' ? '创建一条新记录' : '更新记录'}\n文档代次：${preview.binding.generation}；表单编辑版本：${preview.formVersion}\n本次核对截止：${new Date(preview.expiresAtMs).toLocaleTimeString()}（不延长原任务）\n\n完整拟提交字段：\n${fields}\n\n正文SHA-256：${preview.bodyDigest}\n内容版本：${preview.revision}\n只批准这一个精确事务；确认后会重新核验内容、目标与网络。页面网络仍冻结，不带Cookie/登录资料，不跟跳转、不重试。提交可能改变服务器状态；请求已发出不能撤回，响应不等于业务成功。不确定请取消。此核对正文不发模型，不写聊天历史或记忆。`,
        buttons: ['确认发送这一次', '取消，不发送'], defaultId: 1, cancelId: 1 });
      const live = !signal.aborted && current() === true && !window.isDestroyed() && now() < preview.expiresAtMs;
      // A boolean remains the only grant. This finite, MAIN-only note explains an
      // actual cancel button; a stale dialog/error must never impersonate the user.
      if (live && answer?.response === 1 && typeof onDeclined === 'function') onDeclined('user_cancelled');
      return live && answer?.response === 0;
    } catch { return false; }
    finally { activity(-1); }
  };
}
module.exports = { createSiteTransactionConfirmer };
