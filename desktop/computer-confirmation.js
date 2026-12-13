'use strict';

// Main-only, one bounded confirmation. Its child signal is passed to Electron's
// native dialog; finishing/cancelling never extends the task or grants an action.
async function confirmComputerScope(callback, { signal, expiresAtMs,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (typeof callback !== 'function' || !signal || !Number.isFinite(expiresAtMs)) throw Error('invalid_scope');
  if (signal.aborted) throw Error('cancelled');
  if (now() >= expiresAtMs) throw Error('confirmation_expired');
  const controller = new AbortController();
  let reason = 'cancelled', timer, off;
  const parentAbort = () => { reason = 'cancelled'; controller.abort(); };
  signal.addEventListener('abort', parentAbort, { once: true });
  const current = () => !controller.signal.aborted && !signal.aborted && now() < expiresAtMs;
  try {
    const stopped = new Promise((_, reject) => {
      const abort = () => reject(Error(reason));
      controller.signal.addEventListener('abort', abort, { once: true });
      off = () => controller.signal.removeEventListener('abort', abort);
      timer = setTimer(() => { reason = 'confirmation_expired'; controller.abort(); }, Math.max(1, expiresAtMs - now()));
      timer?.unref?.();
      if (signal.aborted) parentAbort();
    });
    const result = await Promise.race([stopped, Promise.resolve().then(() => {
      if (!current()) throw Error(controller.signal.aborted ? reason : 'confirmation_expired');
      return callback(controller.signal);
    })]);
    if (!current()) throw Error(controller.signal.aborted ? reason : 'confirmation_expired');
    return result === true; // No truthy response or late native approval is a grant.
  } finally {
    clearTimer(timer); signal.removeEventListener('abort', parentAbort); off?.(); controller.abort();
  }
}
module.exports = { confirmComputerScope };
