'use strict';

// 窗口自身画面快路（只读）。常驻 windows-input worker 新增的 capture 动作把目标窗口请到自己
// 的离屏位图画一遍，帧数据落在一个调用方命名的临时文件里，worker 的响应行只回几何与字节数。
// 之所以走文件而不是把 base64 塞进响应：desktop/computer-script-bridge.js 的单行上限是128KB。
//
// 这个模块只做一件事：把一次 capture 请求变成「要么可用的 PNG 字节，要么一个闭集状态码」。
// 任何无法确认的情况都 fail closed 到非 ok 码，绝不产出静默成功分支。

const nodeFs = require('node:fs');
const nodePath = require('node:path');
const nodeCrypto = require('node:crypto');

const CAPTURE_MODE = 'capture';
const MAX_PNG_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 4000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// 闭集：调用方只可能依据这些码决定下一步，未知情况一律落到 worker_failed。
const CAPTURE_STATUS = Object.freeze({
  ok: 'ok',
  no_window: 'no_window',
  window_gone: 'window_gone',
  print_failed: 'print_failed',
  empty_bitmap: 'empty_bitmap',
  too_large: 'too_large',
  not_ready: 'not_ready',
  worker_failed: 'worker_failed',
});

const CAPTURE_FAILURE_TEXT = Object.freeze({
  no_window: '没有可抓取的目标窗口句柄，本次没有读取任何画面。',
  window_gone: '目标窗口已关闭、隐藏或身份发生变化，本次没有读取画面。',
  print_failed: '窗口没有交出自身画面，本次抓帧失败。',
  empty_bitmap: '抓到的画面是黑图，按失败处理，没有返回任何像素。',
  too_large: '窗口画面超过尺寸上限，没有分配位图，也没有读取画面。',
  not_ready: '独立抓帧助手尚未就绪，本次没有读取画面。',
  worker_failed: '抓帧助手返回了无法确认的结果，已按失败处理。',
});

// worker 自己的失败码映射到闭集。target_changed 是同一个句柄换了进程或窗口类，它的画面不再
// 属于被许可的那个窗口，按 window_gone 处理。未列出的码不猜，统一 worker_failed。
const WORKER_STATUS_MAP = Object.freeze({
  target_invalid: CAPTURE_STATUS.no_window,
  target_closed: CAPTURE_STATUS.window_gone,
  target_not_visible: CAPTURE_STATUS.window_gone,
  target_changed: CAPTURE_STATUS.window_gone,
  print_failed: CAPTURE_STATUS.print_failed,
  empty_bitmap: CAPTURE_STATUS.empty_bitmap,
  too_large: CAPTURE_STATUS.too_large,
  helper_unavailable: CAPTURE_STATUS.not_ready,
});

function captureFailure(status) {
  if (status === CAPTURE_STATUS.ok || !Object.prototype.hasOwnProperty.call(CAPTURE_FAILURE_TEXT, status)) {
    throw new Error('capture_failure_status_invalid');
  }
  return { ok: false, status, error: CAPTURE_FAILURE_TEXT[status] };
}

function readRect(value) {
  if (!value || typeof value !== 'object') { return null; }
  const x = value.x;
  const y = value.y;
  const width = value.width;
  const height = value.height;
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(width) || !Number.isInteger(height)) { return null; }
  if (width < 1 || height < 1) { return null; }
  return { x, y, width, height };
}

// 只认 PNG 签名与 IHDR 里的真实尺寸：字节数对得上但头里写的是别的尺寸，同样视为无法确认。
function pngMatches(buffer, width, height) {
  if (buffer.length < 33) { return false; }
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) { return false; }
  if (buffer.readUInt32BE(8) !== 13 || buffer.toString('latin1', 12, 16) !== 'IHDR') { return false; }
  return buffer.readUInt32BE(16) === width && buffer.readUInt32BE(20) === height;
}

function createComputerWindowCaptureNative(deps = {}) {
  const fs = deps.fs || nodeFs;
  const path = deps.path || nodePath;
  const randomBytes = deps.randomBytes || nodeCrypto.randomBytes;
  const workerRequest = deps.workerRequest;
  if (typeof workerRequest !== 'function') { throw new TypeError('computer_window_capture_native_requires_worker_request'); }

  // 返回给调用方的字段是固定的：不含窗口标题、进程命令行、路径或任何原文。sink 目录只是
  // 一个临时落点，绝不出现在结果里。
  async function captureWindowFrame(options = {}) {
    const rawHandle = options.windowHandle;
    const handle = typeof rawHandle === 'number' ? String(rawHandle) : rawHandle;
    const expectedProcessId = options.expectedProcessId === undefined ? 0 : options.expectedProcessId;
    const sinkDir = options.sinkDir;
    const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
    if (typeof handle !== 'string' || !/^[0-9]{1,20}$/.test(handle) || handle === '0') { return captureFailure(CAPTURE_STATUS.no_window); }
    if (!Number.isInteger(expectedProcessId) || expectedProcessId < 0 || expectedProcessId > 2147483647) { return captureFailure(CAPTURE_STATUS.no_window); }
    if (typeof sinkDir !== 'string' || !path.isAbsolute(sinkDir)) { return captureFailure(CAPTURE_STATUS.worker_failed); }

    const sinkPath = path.join(sinkDir, randomBytes(16).toString('hex') + '.png');
    let receipt = null;
    try {
      receipt = await workerRequest(
        { mode: CAPTURE_MODE, windowHandle: handle, expectedProcessId, capturePath: sinkPath },
        { timeoutMs, isInputAction: false },
      );
    } catch {
      try { fs.rmSync(sinkPath, { force: true }); } catch { }
      return captureFailure(CAPTURE_STATUS.worker_failed);
    }
    try {
      return readReceipt(receipt, sinkPath);
    } finally {
      // 落点是本次请求的一次性产物：成功时字节已经读进内存，失败时不留残片。
      try { fs.rmSync(sinkPath, { force: true }); } catch { }
    }
  }

  function readReceipt(receipt, sinkPath) {
    if (!receipt || typeof receipt !== 'object') { return captureFailure(CAPTURE_STATUS.worker_failed); }
    const status = typeof receipt.status === 'string' ? receipt.status : '';
    if (receipt.ok !== true) {
      const mapped = WORKER_STATUS_MAP[status]
        || (status === 'rejected' ? WORKER_STATUS_MAP[String(receipt.error || '')] : undefined)
        || CAPTURE_STATUS.worker_failed;
      return captureFailure(mapped);
    }
    // ok:true 只有在状态码就是 ok 时才被接受：ok 加任何别的码都是协议内的矛盾。
    if (status !== CAPTURE_STATUS.ok) { return captureFailure(CAPTURE_STATUS.worker_failed); }
    const width = receipt.width;
    const height = receipt.height;
    const bytes = receipt.bytes;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) { return captureFailure(CAPTURE_STATUS.worker_failed); }
    if (!Number.isInteger(bytes) || bytes < 1) { return captureFailure(CAPTURE_STATUS.worker_failed); }
    if (bytes > MAX_PNG_BYTES) { return captureFailure(CAPTURE_STATUS.too_large); }
    const windowRect = readRect(receipt.windowRect);
    const clientRect = readRect(receipt.clientRect);
    if (!windowRect || !clientRect) { return captureFailure(CAPTURE_STATUS.worker_failed); }
    if (clientRect.width !== width || clientRect.height !== height) { return captureFailure(CAPTURE_STATUS.worker_failed); }
    if (clientRect.x < windowRect.x || clientRect.y < windowRect.y
      || clientRect.x + clientRect.width > windowRect.x + windowRect.width
      || clientRect.y + clientRect.height > windowRect.y + windowRect.height) {
      return captureFailure(CAPTURE_STATUS.worker_failed);
    }

    let frame = null;
    try {
      frame = fs.readFileSync(sinkPath);
    } catch {
      return captureFailure(CAPTURE_STATUS.worker_failed);
    }
    if (frame.length !== bytes) { return captureFailure(CAPTURE_STATUS.worker_failed); }
    if (!pngMatches(frame, width, height)) { return captureFailure(CAPTURE_STATUS.worker_failed); }
    return {
      ok: true,
      status: CAPTURE_STATUS.ok,
      width,
      height,
      windowRect,
      clientRect,
      bytes,
      base64: frame.toString('base64'),
    };
  }

  return { captureWindowFrame, capture: captureWindowFrame };
}

module.exports = {
  CAPTURE_STATUS,
  CAPTURE_MODE,
  MAX_PNG_BYTES,
  createComputerWindowCaptureNative,
};
