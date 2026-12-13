'use strict';
// Actual window admission + trusted picker, LIMITED TO freshly issued own fixtures.
// No filesystem reads, arbitrary roots, production permit, model or Node exposure.
const path = require('node:path');
const contract = require('./project-read-copy-contract'), wire = require('./local-code-channel');
const GRANTS = new WeakMap(), BASE = path.resolve(__dirname, '..', 'owned-copy-fixtures');
const ID = /^[a-f0-9]{48}$/;
function fail(code) { const e = new Error(code); e.code = code; throw e; }
function ownedRoot(value) {
  if (typeof value !== 'string' || value.length > 2048 || path.win32.normalize(value) !== value
      || !contract.rootAllowed(value, ['C:\\Users'])) return false;
  const relative = path.win32.relative(BASE, value);
  return /^project-read-t2b-owned-[A-Za-z0-9_-]{1,64}\\project$/.test(relative);
}
function createOwnedCopySourceSelection({ enabled = false, window, pageURL, task, expiresAtMs, current,
  chooseFiles, onStop = () => {}, now = Date.now, clock = () => performance.now() } = {}) {
  if (typeof enabled !== 'boolean') fail('enablement_invalid');
  if (!enabled) return null;
  if (!window?.webContents || typeof pageURL !== 'string' || !task || typeof task !== 'object'
      || !Number.isSafeInteger(expiresAtMs) || ![current, chooseFiles, onStop, now, clock].every(f => typeof f === 'function')) fail('configuration_invalid');
  const contents = window.webContents, frame = contents.mainFrame, pid = frame.processId, route = frame.routingId, owner = {};
  const initialWall = now(), initialMono = clock(), deadline = initialMono + expiresAtMs-initialWall;
  let lastWall = initialWall, lastMono = initialMono, used = false, admitted = false, grant = null;
  let phase = 'idle', reason = null, selectedFiles = 0, timer = null;
  const jobs = new Set();
  function state() { return Object.freeze({ phase, reason: reason || 'none', admitted, selectedFiles,
    pending: jobs.size > 0, cleanup: jobs.size ? 'pending' : 'complete', expiresAtMs,
    ownFixtureOnly: true, arbitraryUserRootsSupported: false, productionReady: false }); }
  function revoke(code = 'cancelled', notify = true) {
    if (!reason) { reason = code; phase = 'stopped'; clearTimeout(timer); grant = null; }
    if (notify) { try { Promise.resolve(onStop(reason)).catch(() => {}); } catch { /* no permission follows */ } }
    return state();
  }
  function guard(requestExpiry = expiresAtMs) {
    if (reason) fail(reason);
    const wall = now(), mono = clock();
    if (!Number.isSafeInteger(wall) || !Number.isFinite(mono) || wall < lastWall || mono < lastMono) { revoke('clock_invalid'); fail('clock_invalid'); }
    lastWall = wall; lastMono = mono;
    if (wall >= Math.min(expiresAtMs, requestExpiry) || mono >= deadline) { revoke('expired'); fail('expired'); }
    let ctx;
    try { ctx = current(); } catch { revoke('task_changed'); fail('task_changed'); }
    if (!wire.exact(ctx, ['task', 'expiresAtMs', 'active']) || ctx.task !== task || ctx.expiresAtMs !== expiresAtMs || ctx.active !== true) {
      revoke('task_changed'); fail('task_changed');
    }
    if (window.isDestroyed() || contents.isDestroyed() || window.webContents !== contents || contents.mainFrame !== frame
        || frame.parent !== null || frame.detached === true || frame.processId !== pid || frame.routingId !== route || frame.url !== pageURL) {
      revoke('document_changed'); fail('document_changed');
    }
    const after = now(), afterMono = clock();
    if (!Number.isSafeInteger(after) || !Number.isFinite(afterMono) || after < wall || afterMono < mono) { revoke('clock_invalid'); fail('clock_invalid'); }
    lastWall = after; lastMono = afterMono;
    if (after >= Math.min(expiresAtMs, requestExpiry) || afterMono >= deadline) { revoke('expired'); fail('expired'); }
  }
  function admit(event) {
    guard();
    if (used || event?.sender !== contents || event?.senderFrame !== frame) fail('admission_denied');
    used = admitted = true; phase = 'admitted';
    grant = Object.freeze({}); GRANTS.set(grant, owner); return grant;
  }
  async function select(permit, detail) {
    const owned = permit === grant && GRANTS.get(permit) === owner;
    grant = null;
    if (owned) GRANTS.delete(permit);
    if (!owned) { revoke('admission_denied'); fail('admission_denied'); }
    guard();
    if (!wire.exact(detail, ['selectionRef', 'rootPath', 'relativeFiles', 'expiresAtMs']) || !ID.test(detail.selectionRef)
        || !Number.isSafeInteger(detail.expiresAtMs) || detail.expiresAtMs > expiresAtMs || !ownedRoot(detail.rootPath)) {
      revoke('selection_invalid'); fail('selection_invalid');
    }
    let allowed;
    try { allowed = contract.freezeFiles(detail.relativeFiles); } catch { revoke('selection_invalid'); fail('selection_invalid'); }
    const allowedByCase = new Map(allowed.map(p => [p.toLowerCase(),p]));
    const frozen = Object.freeze({ ...detail, relativeFiles: allowed });
    phase = 'picking';
    const job = Promise.resolve().then(() => { guard(frozen.expiresAtMs); return chooseFiles(frozen); });
    jobs.add(job);
    try {
      const picked = await job; guard(frozen.expiresAtMs);
      if (!wire.exact(picked, ['canceled', 'filePaths']) || typeof picked.canceled !== 'boolean' || !Array.isArray(picked.filePaths)) fail('selection_invalid');
      if (picked.canceled) {
        if (picked.filePaths.length) fail('selection_invalid');
        reason = 'selection_cancelled'; phase = 'cancelled'; clearTimeout(timer); return { cancelled: true };
      }
      if (!picked.filePaths.length || picked.filePaths.length > contract.LIMITS.files) fail('selection_invalid');
      const names = picked.filePaths.map(file => {
        if (typeof file !== 'string' || file.length > 2048 || !path.win32.isAbsolute(file) || path.win32.normalize(file) !== file) fail('selection_invalid');
        const rel = path.win32.relative(frozen.rootPath, file).replaceAll('\\', '/');
        contract.relativeFile(rel);
        const name = allowedByCase.get(rel.toLowerCase()); if (!name) fail('selection_invalid'); return name;
      });
      const selected = contract.freezeFiles(names); guard(frozen.expiresAtMs);
      selectedFiles = selected.length; phase = 'selected'; clearTimeout(timer);
      return Object.freeze({ cancelled: false, relativeFiles: selected });
    } catch (e) {
      const observed = e.code || e.message;
      const code = ['cancelled','expired','clock_invalid','document_changed','task_changed','admission_denied',
        'selection_invalid','owner_gone','locked','released','hidden'].includes(observed) ? observed : 'selection_invalid';
      revoke(code); fail(code);
    } finally { jobs.delete(job); }
  }
  guard();
  timer = setTimeout(() => revoke('expired'), Math.max(1, Math.min(expiresAtMs-lastWall, deadline-lastMono))); timer.unref?.();
  return Object.freeze({ admit, select, state, revoke,
    async settled() { await Promise.allSettled([...jobs]); return state(); } });
}
module.exports = Object.freeze({ createOwnedCopySourceSelection, ownedRoot });
