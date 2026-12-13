'use strict';
const { normalizeWebResource } = require('./computer-resource-authorization');
const { waitForComputerPreparation } = require('./computer-task-preparation');
const SCOPES = new WeakSet(), TOKEN = /^[a-f0-9]{48}$/;
const isSemanticBrowserScope = scope => Boolean(scope && SCOPES.has(scope));

// Main-only offline prototype consent. Not page/network/model/input permission.
// No caller-provided boolean, JSON clone, existing window or browser profile is a grant.
function createSemanticBrowserAuthorizer({ confirm, current, now = Date.now } = {}) {
  if (typeof confirm !== 'function' || typeof current !== 'function') throw Error('invalid_browser_authorizer');
  let active = null; const used = new Set();
  async function authorize(raw) {
    const fields = ['requestId', 'task', 'url', 'maxSteps', 'maxDurationSeconds', 'expiresAtMs'];
    if (active || !raw || Array.isArray(raw) || Object.keys(raw).length !== fields.length
        || fields.some(key => !Object.hasOwn(raw, key)) || typeof raw.requestId !== 'string'
        || !TOKEN.test(raw.requestId) || used.has(raw.requestId) || used.size >= 4096
        || typeof raw.task !== 'string' || !raw.task.trim() || raw.task.length > 1000
        || normalizeWebResource(raw.url) !== raw.url || !raw.url
        || !Number.isInteger(raw.maxSteps) || raw.maxSteps < 1 || raw.maxSteps > 40
        || !Number.isInteger(raw.maxDurationSeconds) || raw.maxDurationSeconds < 1 || raw.maxDurationSeconds > 600
        || !Number.isFinite(raw.expiresAtMs) || raw.expiresAtMs <= now()
        || raw.expiresAtMs > now() + raw.maxDurationSeconds * 1000 || current() !== true) return null;
    used.add(raw.requestId);
    const data = Object.freeze({ ...raw, task: raw.task.trim() }), controller = new AbortController();
    const live = () => !controller.signal.aborted && current() === true && now() < data.expiresAtMs;
    const run = { controller }; active = run;
    try {
      const approved = await waitForComputerPreparation(signal => confirm(Object.freeze({
        operation: 'browser-offline-prepare', ...data, browser: 'playwright-isolated',
        network: false, modelUpload: false, input: false }), { signal }), {
        controller, expiresAtMs: data.expiresAtMs, current: live, now });
      if (approved !== true || !live()) { controller.abort(); return null; }
      let claimed = false;
      const scope = Object.freeze({ requestId: data.requestId, expiresAtMs: data.expiresAtMs,
        live, remainingMs: () => live() ? Math.max(0, data.expiresAtMs - now()) : 0,
        claim: () => { if (claimed || !live()) return false; claimed = true; return true; },
        revoke: () => controller.abort(),
        onRevoked: listener => { controller.signal.addEventListener('abort', listener, { once: true });
          return () => controller.signal.removeEventListener('abort', listener); } });
      SCOPES.add(scope); return scope;
    } catch { controller.abort(); return null; }
    finally { if (active === run) active = null; }
  }
  return Object.freeze({ authorize, cancel: () => { active?.controller.abort(); }, isBusy: () => active !== null });
}
module.exports = { createSemanticBrowserAuthorizer, isSemanticBrowserScope };
