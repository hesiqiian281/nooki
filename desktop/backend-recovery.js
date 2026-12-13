'use strict';

const DEFAULT_RETRY_DELAYS_MS = Object.freeze([1000, 3000, 8000]);
const DEFAULT_STABLE_UPTIME_MS = 60_000;

function createBackendRecoveryPolicy(options = {}) {
  const configuredDelays = Array.isArray(options.retryDelaysMs)
    ? options.retryDelaysMs.filter((delay) => Number.isInteger(delay) && delay > 0 && delay <= 60_000).slice(0, 5)
    : DEFAULT_RETRY_DELAYS_MS;
  const retryDelaysMs = configuredDelays.length ? configuredDelays : DEFAULT_RETRY_DELAYS_MS;
  const stableUptimeMs = Number.isInteger(options.stableUptimeMs) && options.stableUptimeMs > 0
    ? Math.min(options.stableUptimeMs, 60 * 60 * 1000)
    : DEFAULT_STABLE_UPTIME_MS;
  let attempts = 0;

  return Object.freeze({
    onUnexpectedExit(uptimeMs) {
      if (Number.isFinite(uptimeMs) && uptimeMs >= stableUptimeMs) attempts = 0;
      if (attempts >= retryDelaysMs.length) return null;
      attempts += 1;
      return Object.freeze({
        attempt: attempts,
        maxAttempts: retryDelaysMs.length,
        delayMs: retryDelaysMs[attempts - 1],
      });
    },
    reset() {
      attempts = 0;
    },
    get attempts() {
      return attempts;
    },
    get maxAttempts() {
      return retryDelaysMs.length;
    },
  });
}

module.exports = { createBackendRecoveryPolicy };
