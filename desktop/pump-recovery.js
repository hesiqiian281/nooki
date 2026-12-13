'use strict';

const DEFAULT_RETRY_DELAYS_MS = Object.freeze([1000, 3000, 8000, 15000, 30000]);

function createPumpRecovery({
  shouldStop = () => false,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  onRetry = () => {},
} = {}) {
  const delays = Array.isArray(retryDelaysMs) && retryDelaysMs.length
    ? retryDelaysMs.filter((value) => Number.isInteger(value) && value > 0 && value <= 60_000)
    : [...DEFAULT_RETRY_DELAYS_MS];
  const safeDelays = delays.length ? delays : [...DEFAULT_RETRY_DELAYS_MS];
  let failures = 0;
  let timer = null;

  return Object.freeze({
    schedule(run, error) {
      if (timer || shouldStop()) return false;
      failures += 1;
      const delayMs = safeDelays[Math.min(failures - 1, safeDelays.length - 1)];
      onRetry({ attempt: failures, delayMs, error });
      timer = setTimer(() => {
        timer = null;
        if (shouldStop()) return;
        Promise.resolve().then(run).catch((nextError) => {
          this.schedule(run, nextError);
        });
      }, delayMs);
      timer?.unref?.();
      return true;
    },
    reset() {
      failures = 0;
    },
    cancel() {
      if (timer) clearTimer(timer);
      timer = null;
    },
    get failures() {
      return failures;
    },
    get scheduled() {
      return timer !== null;
    },
  });
}

module.exports = { createPumpRecovery };
