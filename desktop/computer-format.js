'use strict';
// 电脑协助里只做「入参到出参」换算的小函数：目标投影、矩形拼字、失败码到中文提示。
// 它们不读 main.js 的模块级状态，不碰 electron/fs/spawn/log，所以能单独 require 做单测，
// 不必把 main.js 整段切进 vm 沙箱。main.js 在自己的调用点保持原名，只从文件顶部的解构 require 取用。
function computerNativeTarget(binding) {
  return {
    handle: binding.handle,
    processId: binding.processId,
    title: binding.title,
  };
}

function computerRectText(rect) {
  return rect.x + ',' + rect.y + ' ' + rect.width + 'x' + rect.height;
}

// capture_failed 其实是三种事：窗口缩略图是空的、屏幕裁剪失败、画面压不进 512 KB。
// 一句话把三件事说成一件，用户不知道该动窗口、重新开始，还是把窗口调小。
function computerCaptureFailureText(reason) {
  if (reason === 'outside_display' || reason === 'no_window_rect') {
    return '目标窗口整个在屏幕外，取景只能覆盖屏幕里的画布；请把它拖回屏幕后重新开始。';
  }
  if (reason === 'source_empty' || reason === 'crop_failed' || reason === 'pad_failed') {
    return '屏幕取景这次没有返回画面（可能正在切换显示器）；请重新开始取景。';
  }
  if (reason === 'window_too_small' || reason === 'crop_too_small') {
    return '目标窗口太小，取景取不到可用画面；请把窗口放大后重新开始。';
  }
  if (reason === 'capture_stale' || reason === 'display_missing') {
    return '显示器状态刚发生变化，这次取景已作废；请重新开始。';
  }
  if (reason === 'encode_failed') {
    return '目标窗口的画面压不进 512 KB 安全上限；请把窗口调小一点后重新开始。';
  }
  return '所选窗口截图为空或无法压缩到 512 KB 安全上限。';
}

// 控件矩形中心换算成 0-1000 点时可能失败的子条件。主机按 ref 瞄准（main.js）和发布控件行
// （tool-dispatcher.js 的 ref_aimable）必须是同一份判据，否则模型看到的可瞄准标记会和主机
// 真正算点时的结论分叉。能算出点返回 null，否则返回闭集里的一个短码。
// 真机 run 54843844ae8e：一个码 element_ref_offscreen 盖了「被禁用」与「矩形算不出点」两种
// 完全不同的原因，拒绝那一行也没写矩形，于是「Edit 的 UIA 矩形是不是 0×0」无从查证。
const COMPUTER_POINT_FAILURES = Object.freeze(['rect_missing', 'client_invalid', 'image_invalid',
  'rect_not_finite', 'rect_not_positive', 'outside_client', 'outside_image']);

function computerElementPointFailure(element, clientRect, imageRect) {
  const rect = element && element.rect && typeof element.rect === 'object' && !Array.isArray(element.rect)
    ? element.rect : null;
  if (!rect) return 'rect_missing';
  const validClient = Boolean(clientRect) && [clientRect.x, clientRect.y, clientRect.width, clientRect.height]
    .every(Number.isInteger) && clientRect.width > 0 && clientRect.height > 0;
  if (!validClient) return 'client_invalid';
  const validImage = Boolean(imageRect) && [imageRect.x, imageRect.y, imageRect.width, imageRect.height]
    .every(Number.isInteger) && imageRect.width > 1 && imageRect.height > 1;
  if (!validImage) return 'image_invalid';
  if (![rect.x, rect.y, rect.width, rect.height]
    .every(value => typeof value === 'number' && Number.isFinite(value))) return 'rect_not_finite';
  if (!(rect.width > 0) || !(rect.height > 0)) return 'rect_not_positive';
  const centreX = rect.x + rect.width / 2;
  const centreY = rect.y + rect.height / 2;
  const inside = area => centreX >= area.x && centreY >= area.y
    && centreX < area.x + area.width && centreY < area.y + area.height;
  if (!inside(clientRect)) return 'outside_client';
  if (!inside(imageRect)) return 'outside_image';
  return null;
}

module.exports = { COMPUTER_POINT_FAILURES, computerCaptureFailureText, computerElementPointFailure, computerNativeTarget, computerRectText };
