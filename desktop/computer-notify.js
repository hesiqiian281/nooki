'use strict';

// 需要用户回答/确认时推到 Windows 右下角通知（2026-10-14 用户批准）。
//
// 设计要点：
// - 已经在前台时**不打扰**（调用方用 mainWindow.isFocused() 判断）。
// - 同一项（key）不重复推；换项时撤掉旧的，避免堆积。
// - 用户处理完调用 dismiss()，把通知从通知中心撤掉。
// - 专注助手/勿扰可能静默吞掉通知 → 调用方同时保留 flashFrame 兜底。
// - 不依赖 Electron：Notification 由调用方注入，便于离线单测。
function createComputerNotifier({ Notification = null, log = () => {} } = {}) {
  let current = null, currentKey = '';
  const supported = () => {
    try { return Boolean(Notification) && (typeof Notification.isSupported !== 'function' || Notification.isSupported() === true); }
    catch { return false; }
  };

  function dismiss() {
    const row = current; current = null; currentKey = '';
    try { row?.close(); } catch { /* 通知可能已被系统回收 */ }
  }

  function notify({ key = '', title = '', body = '', onActivate = null } = {}) {
    if (!supported()) return false;
    if (current && currentKey === key) return false; // 同一项已经提醒过，不重复打扰
    dismiss();
    let row;
    try {
      row = new Notification({ title: String(title).slice(0, 120),
        body: String(body).slice(0, 200), timeoutType: 'never' });
      row.on('click', () => {
        if (current !== row) return; // A late event from a replaced/dismissed notification is inert.
        dismiss(); // Clear this item before callbacks, which may create the next item.
        try { onActivate?.(); } catch { /* 聚焦失败不影响任务 */ }
      });
      row.on('close', () => { if (current === row) { current = null; currentKey = ''; } });
      row.on('failed', () => {
        if (current !== row) return;
        dismiss();
        try { log('Computer notification failed', 'native_failed'); } catch { /* diagnostics are not authority */ }
      });
      current = row; currentKey = key;
      row.show();
      return true;
    } catch {
      if (current === row) dismiss();
      try { log('Computer notification failed', 'notification_unavailable'); } catch { /* diagnostic failure cannot affect the task */ }
      return false;
    }
  }

  return { notify, dismiss, isActive: () => Boolean(current), activeKey: () => currentKey };
}

// 需要用户介入的状态：这些是最初"用户收不到消息"的场景。
const NOTIFY_STATUSES = Object.freeze(new Set(['needs_review', 'needs_answer', 'scan_required']));
// 已经不需要用户时的状态：撤掉残留通知。
const CLEAR_STATUSES = Object.freeze(new Set(['resolving', 'launching', 'activating', 'running', 'pause_requested',
  'paused', 'resume_pending', 'stopping', 'completed', 'business_verified', 'search_results', 'cancelled', 'partial', 'needs_user', 'blocked', 'failed', 'stopped', 'uncertain', 'idle']));

function notificationForStatus(status, message = '') {
  if (!NOTIFY_STATUSES.has(status)) return null;
  if (status === 'scan_required') return { key: status, title: '鲸鱼娘需要你完成扫码',
    body: String(message || '请在原应用扫码，完成后回到工作台继续；不要回传验证码。').slice(0, 200) };
  return status === 'needs_review'
    ? { key: 'needs_review', title: '鲸鱼娘在等你确认这一步',
      body: String(message || '回到工作台核对卡继续，或拒绝这一步。').slice(0, 200) }
    : { key: 'needs_answer', title: '鲸鱼娘有个问题要问你',
      body: String(message || '回到工作台回答问题，任务正在等待。').slice(0, 200) };
}

module.exports = { createComputerNotifier, notificationForStatus, NOTIFY_STATUSES, CLEAR_STATUSES };
