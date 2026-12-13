'use strict';

const { parseWindowSourceHandle } = require('./windows-uia');
const { validRect, validateCaptureDimensions } = require('./computer-geometry');
const { normalizeDisplayFingerprint } = require('./computer-observation');

function resolveNativeDisplayId(monitorRect, displays, dipToScreenRect, sourceDisplayId = '') {
  if (!validRect(monitorRect) || !normalizeDisplayFingerprint(displays) || typeof dipToScreenRect !== 'function') return null;
  const matches = displays.filter((display) => {
    try {
      const physical = dipToScreenRect(display.bounds);
      // DIP round trips may round a monitor edge by one physical pixel.
      return validRect(physical) && ['x', 'y', 'width', 'height'].every((key) => Math.abs(physical[key] - monitorRect[key]) <= 2);
    } catch { return false; }
  });
  if (matches.length !== 1) return null;
  const id = String(matches[0].id);
  return !sourceDisplayId || sourceDisplayId === id ? id : null;
}

function createComputerTargetBinding({ source, inspection, imageWidth, imageHeight, displays } = {}) {
  const sourceId = typeof source?.id === 'string' ? source.id : '';
  const handle = parseWindowSourceHandle(sourceId);
  const title = typeof source?.name === 'string' ? source.name.trim().slice(0, 240) : '';
  const processId = Number(inspection?.processId);
  const displayId = String(source?.displayId || '');
  const windowRect = inspection?.windowRect;
  const clientRect = inspection?.clientRect;
  const dpi = Number(inspection?.dpi);
  const monitorRect = inspection?.display?.rect;
  const monitorDevice = String(inspection?.display?.device || '').slice(0, 80);
  const displayFingerprint = normalizeDisplayFingerprint(displays);
  if (!handle || !title || !Number.isInteger(processId) || processId <= 0
      || !displayId || displayId.length > 80
      || !validRect(windowRect) || !validRect(clientRect)
      || !Number.isInteger(dpi) || dpi < 48 || dpi > 768
      || !monitorDevice || !validRect(monitorRect)
      || !validateCaptureDimensions(imageWidth, imageHeight) || !displayFingerprint) return null;
  return Object.freeze({
    sourceId,
    handle,
    title,
    processId,
    displayId,
    windowRect: Object.freeze({ ...windowRect }),
    clientRect: Object.freeze({ ...clientRect }),
    dpi,
    monitorDevice,
    monitorRect: Object.freeze({ ...monitorRect }),
    imageWidth,
    imageHeight,
    displayFingerprint,
  });
}

function sameComputerTargetBinding(expected, current) {
  if (!expected || !current) return false;
  return expected.sourceId === current.sourceId
    && expected.handle === current.handle
    && expected.title === current.title
    && expected.processId === current.processId
    && expected.displayId === current.displayId
    && expected.dpi === current.dpi
    && expected.monitorDevice === current.monitorDevice
    && sameRect(expected.windowRect, current.windowRect)
    && sameRect(expected.clientRect, current.clientRect)
    && sameRect(expected.monitorRect, current.monitorRect)
    && expected.imageWidth === current.imageWidth
    && expected.imageHeight === current.imageHeight
    && JSON.stringify(expected.displayFingerprint) === JSON.stringify(current.displayFingerprint);
}
function sameRect(a, b) { return Boolean(a && b && ['x', 'y', 'width', 'height'].every(key => a[key] === b[key])); }

// Window titles change on their own: WeChat goes "微信" -> "微信(3)" when unread messages
// arrive, and QQ / mail clients behave the same way. Comparing the title recorded when the
// user picked the window against the title read at execution time with strict equality
// therefore kills perfectly healthy tasks - it is the top suspect for the two failed
// two-app runs on 2026-10-14. Strip a trailing bracketed counter before comparing. Every
// stronger identity signal (handle, process id, process start time, exe path + hash,
// window/client rects, DPI, owner chain) is still required unchanged; the title is only
// one auxiliary field.
function normalizeWindowTitle(value) {
  return typeof value === 'string' ? value.trim().replace(/[（(]\s*\d+\s*[)）]\s*$/, '').trim() : '';
}
function sameWindowTitle(actual, expected) {
  return normalizeWindowTitle(actual) === normalizeWindowTitle(expected);
}

// 窗口被拖动时整轮失败的原因是全等比较：只要位置动了，sameComputerTargetBinding 就为假。
// 但截图坐标到实时窗口的映射是按 clientRect 算的，客户区尺寸、DPI、显示器都不变时，同一块
// 客户区只是平移，旧截图里的图像坐标仍然落在同一个控件上，重锚即可继续。会影响映射的字段
// 才进判定；显示器身份由 displayId 表达，monitorRect / monitorDevice 只是它的冗余描述。
const TARGET_IDENTITY_FIELDS = ['sourceId', 'handle', 'processId', 'className', 'runtimeId'];

function validTargetSide(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && typeof value.title === 'string' && typeof value.displayId === 'string'
    && Number.isInteger(value.dpi) && validRect(value.windowRect) && validRect(value.clientRect));
}

// 客户区尺寸只有按 DIP 比才跨得动显示器：Windows 换到缩放不同的屏时会按新 DPI 重新栅格化窗口，
// 像素尺寸跟着变，逻辑尺寸不变（真机 1516x1011@144dpi 与 1009x673@96dpi 相差 2 DIP）。
// 容差 4 DIP 吸收取整；用户真把窗口拉大拉小远不止 4 DIP。
const CLIENT_DIP_TOLERANCE = 4;
function sameClientDipSize(a, dpiA, b, dpiB) {
  const dip = (rect, dpi) => {
    const scale = 96 / Number(dpi || 0);
    if (!rect || !Number.isFinite(scale) || scale <= 0) return null;
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return null;
    return { width: rect.width * scale, height: rect.height * scale };
  };
  const left = dip(a, dpiA), right = dip(b, dpiB);
  if (!left || !right) return false;
  return Math.abs(left.width - right.width) <= CLIENT_DIP_TOLERANCE
    && Math.abs(left.height - right.height) <= CLIENT_DIP_TOLERANCE;
}

function describeComputerTargetDrift(expected, current, { allowDisplayMove = false } = {}) {
  if (!validTargetSide(expected) || !validTargetSide(current)) {
    return { ok: false, drift: 'invalid', error: '窗口绑定信息不完整，无法判断是否只是位置漂移；请重新选择窗口并截取。' };
  }
  if (!TARGET_IDENTITY_FIELDS.every((key) => expected[key] === current[key])) {
    return { ok: false, drift: 'identity', error: '窗口身份已发生变化；请重新选择窗口并截取。' };
  }
  // 标题不是窗口表面：handle/processId/className/runtimeId 已在上面全等比较过，标题只是显示文本
  // （编辑器未保存加 "*"，微信收消息加 "(3)"）。把标题当身份就是每写一次字都要重选窗口；
  // 文档窗口的从严语义在 computer-assist-observe.js 的 documentScope 分支，不经过这里。
  const displayMoved = expected.displayId !== current.displayId;
  const dpiChanged = expected.dpi !== current.dpi;
  // 跨屏拖动不是换窗：身份、标题、客户区像素尺寸一个都没变，只是所在显示器与 DPI 变了。
  // 但旧截图的坐标只对旧显示器成立，所以只有调用方马上就要重抓一帧时才允许放行
  // （allowDisplayMove），默认路径的行为保持原样，一律拒绝。
  if ((displayMoved || dpiChanged) && allowDisplayMove !== true) {
    if (displayMoved) return { ok: false, drift: 'display', error: '窗口已移动到其它显示器；请重新选择窗口并截取。' };
    return { ok: false, drift: 'dpi', error: '窗口所在显示器的 DPI 已变化；请重新选择窗口并截取。' };
  }
  // 不跨 DPI 时尺寸仍按像素严格相等（行为不变）；放行跨屏时改按 DIP 比 —— 同一块窗口从 144dpi
  // 屏拖到 96dpi 屏，客户区像素尺寸必然变，按像素比会把每一次跨屏都误判成用户改了窗口大小。
  const sizeKept = allowDisplayMove === true && dpiChanged
    ? sameClientDipSize(expected.clientRect, expected.dpi, current.clientRect, current.dpi)
    : expected.clientRect.width === current.clientRect.width && expected.clientRect.height === current.clientRect.height;
  if (!sizeKept) {
    return { ok: false, drift: 'size', error: '窗口客户区尺寸已变化；请重新选择窗口并截取。' };
  }
  if (displayMoved || dpiChanged) {
    return { ok: true, drift: 'display', displayChanged: true,
      fromDisplayId: expected.displayId, toDisplayId: current.displayId,
      fromDpi: expected.dpi, toDpi: current.dpi };
  }
  if (sameRect(expected.windowRect, current.windowRect) && sameRect(expected.clientRect, current.clientRect)) {
    return { ok: true, drift: 'none' };
  }
  return { ok: true, drift: 'geometry' };
}

module.exports = { createComputerTargetBinding, sameComputerTargetBinding, describeComputerTargetDrift, sameClientDipSize,
  resolveNativeDisplayId, sameRect, normalizeWindowTitle, sameWindowTitle };
