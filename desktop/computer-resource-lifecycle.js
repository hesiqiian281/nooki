'use strict';

// Main-only deadline fence for trusted resource dependencies, not a new grant.
// A native file picker cannot be force-closed by this fence. Its late selection
// is discarded and the main dialog-depth gate stays busy until it really closes.
function createComputerResourceLifecycle({ signal, expiresAtMs, current, now = Date.now,
  setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (!signal || typeof signal.addEventListener !== 'function' || typeof current !== 'function'
      || !Number.isFinite(expiresAtMs) || expiresAtMs > now() + 600000) throw Error('invalid_scope');
  const controller = new AbortController();
  let reason = 'cancelled', timer, disposed = false;
  const abort = cause => { if (!controller.signal.aborted) { reason = cause; controller.abort(); } };
  const parentAbort = () => abort('cancelled');
  const live = () => {
    try { return !disposed && !controller.signal.aborted && !signal.aborted && now() < expiresAtMs && current() === true; }
    catch { return false; }
  };
  const check = () => {
    if (!live()) { abort(now() >= expiresAtMs ? 'resource_expired' : 'cancelled'); throw Error(reason); }
  };
  signal.addEventListener('abort', parentAbort, { once: true });
  timer = setTimer(() => abort('resource_expired'), Math.max(1, expiresAtMs - now()));
  timer?.unref?.();
  if (signal.aborted) parentAbort();
  async function wait(operation, releaseLate) {
    check();
    let off;
    const original = Promise.resolve().then(() => { check(); return operation(controller.signal); });
    try {
      const stopped = new Promise((_, reject) => {
        const onAbort = () => reject(Error(reason));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        off = () => controller.signal.removeEventListener('abort', onAbort);
        if (controller.signal.aborted) onAbort();
      });
      const value = await Promise.race([original, stopped]);
      check(); return value;
    } catch (error) {
      // The dependency may ignore cancellation. Release its late owned handle,
      // never retry the action and never adopt the value into another task.
      if (releaseLate) void original.then(releaseLate, () => {}).catch(() => {});
      throw error;
    } finally { off?.(); }
  }
  function dispose() {
    if (disposed) return;
    disposed = true; clearTimer(timer); signal.removeEventListener('abort', parentAbort); abort('cancelled');
  }
  return Object.freeze({ signal: controller.signal, live, wait, dispose });
}
module.exports = { createComputerResourceLifecycle };
