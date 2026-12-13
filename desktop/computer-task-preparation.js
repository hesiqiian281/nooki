'use strict';

// Trusted main-process preparation only. Each wait uses the ORIGINAL task
// deadline (including an earlier choice deadline), never a new per-step budget.
const stops = new WeakSet();
// 三种真实成因（期限到 / 任务已取消 / 授权或作用域变了）以前被压成两种 message：日志只能
// 读到「准备已停止」，复跑台没法知道是谁停的。message 的取值是既有合同，继续只分两种；
// 成因以只读属性挂在错误对象上，由调用方写一条机器可读诊断。
function stopped(reason) {
  const error = Error(reason === 'expired' ? 'preparation_expired' : 'preparation_cancelled');
  Object.defineProperty(error, 'preparationReason', { value: reason, enumerable: true });
  stops.add(error); return error;
}
function isComputerPreparationStop(error) { return stops.has(error); }
async function waitForComputerPreparation(operation, { controller, expiresAtMs, current,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (typeof operation !== 'function' || !controller?.signal || typeof current !== 'function'
      || !Number.isFinite(expiresAtMs)) throw Error('invalid_preparation_scope');
  const signal = controller.signal;
  // 期限优先，和 message 的判据逐字一致：成因是 expired 当且仅当 message 是
  // preparation_expired，另外两种情况各自有名有姓，不再共用一条 preparation_cancelled。
  const stopCause = () => now() >= expiresAtMs ? 'expired' : signal.aborted ? 'aborted' : 'scope_changed';
  const check = () => {
    if (signal.aborted || now() >= expiresAtMs || current() !== true) throw stopped(stopCause());
  };
  check();
  let timer, off;
  try {
    const cancelled = new Promise((_, reject) => {
      const abort = () => reject(stopped(stopCause()));
      signal.addEventListener('abort', abort, { once: true });
      off = () => signal.removeEventListener('abort', abort);
      timer = setTimer(() => { controller.abort(); reject(stopped('expired')); }, Math.max(1, expiresAtMs - now()));
      timer?.unref?.();
      if (signal.aborted) abort();
    });
    const result = await Promise.race([cancelled, Promise.resolve().then(() => { check(); return operation(signal); })]);
    check(); return result;
  } finally { clearTimer(timer); off?.(); }
}
module.exports = { waitForComputerPreparation, isComputerPreparationStop };
