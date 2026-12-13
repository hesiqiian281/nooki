'use strict';
// 窗口租约/重钉/命中解码里的纯判断：只做入参到出参换算，可单独 require 单测，main.js 用顶部解构 require 取用。

// 失败时给可操作的原因，而不是统一一句"租约无法建立"——用户反复遇到的是"任务起不来、
// 但不知道该怎么办"（2026-10-14 两次真机失败）。原因码 → 中文自查提示；未知码保留通用兜底。
function computerLeaseFailureMessage(reason) {
  const messages = {
    window_lease_not_foreground: '目标窗口不在前台：请把它切到前台后重新发送任务。',
    window_lease_title_changed: '目标窗口标题已变化（例如未读消息数）：请重新选择窗口后重试。',
    window_lease_unreadable: '读不到目标窗口信息：窗口可能已关闭或应用无响应，请重新选择窗口。',
    window_lease_handle_changed: '目标窗口已重建：请重新选择窗口。',
    window_lease_rect_changed: '目标窗口尺寸或位置已变化：请先停止操作该窗口，再重新发送任务。',
    window_lease_client_changed: '目标窗口客户区已变化：请先停止操作该窗口，再重新发送任务。',
    window_lease_dpi_changed: '目标窗口所在显示器的缩放已变化：请重新选择窗口。',
    window_lease_watch_not_ready: '无法持续监视目标窗口：请重新选择窗口后重试。',
    window_lease_recheck_failed: '建立租约后复检失败：目标窗口状态不稳定，请重试。',
    window_lease_create_failed: '无法建立窗口租约：请重新选择窗口。',
    window_lease_scope_lost: '任务在建立租约期间已被停止或授权已变化：请重新发送任务。',
    apps_precondition: '两个应用的前提条件已变化（授权过期或任务已停止）：请重新选择两个应用。',
    apps_primary_mismatch: '主应用与已批准的窗口不一致：请重新选择两个应用。',
    apps_member_lease_unreadable: '读不到第二个应用的窗口信息：请确认它已打开且未最小化。',
    apps_member_window_mismatch: '第二个应用的窗口与选择时不是同一个：请重新选择。',
    apps_member_owned: '第二个应用选中的是弹窗而非主窗口：请选择它的主窗口。',
    apps_member_invisible: '第二个应用窗口不可见（可能被最小化）：请恢复它后重试。',
    apps_member_disabled: '第二个应用窗口当前不可用：请恢复它后重试。',
    apps_member_title_changed: '第二个应用的窗口标题变化过大：请重新选择两个应用。',
    apps_member_target_blocked: '第二个应用的窗口命中敏感目标策略：已按安全策略停止。',
    apps_member_identity_changed: '第二个应用的进程实例已变化（可能重启过）：请重新选择两个应用。',
    apps_member_lease_create_failed: '无法为第二个应用建立窗口租约：请重新选择。',
    apps_member_watch_not_ready: '无法持续监视第二个应用：请重新选择两个应用。',
    apps_text_flow_unavailable: '文字传输通道建立失败：请重新选择两个应用。',
  };
  return messages[reason] || '原窗口生命周期租约无法建立，没有请求模型或执行输入。';
}

// 租约钉的是「哪个窗口」，不是「它此刻在哪」：宽高没变就是同一次取景，x/y 变了只说明窗口被拖走了。
function isPureWindowMove(before, after) {
  return Boolean(before && after) && before.width === after.width && before.height === after.height;
}

function readComputerHitMetadata(result) {
  const decode = (value) => {
    if (typeof value !== 'string' || value.length > 512) return '';
    try { return Buffer.from(value, 'base64').toString('utf8').slice(0, 180); }
    catch { return ''; }
  };
  return {
    controlType: decode(result?.controlTypeBase64),
    label: decode(result?.labelBase64),
    isPassword: result?.isPassword === true,
  };
}

module.exports = { computerLeaseFailureMessage, isPureWindowMove, readComputerHitMetadata };
