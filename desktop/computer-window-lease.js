'use strict';
const { sameAppIdentity } = require('./windows-app-identity');
const { isSensitiveComputerTarget } = require('./computer-assist-policy');
const MAX_REANCHORS = 16;
function windowKey(window) { return JSON.stringify([window.handle, window.processId, window.className, window.runtimeId]); }
// 窗口身份 = handle/pid/class/runtimeId + 几何 + ownerChain，标题只是显示文本，不进帧键：
// 记事本、Word 这类编辑器一输入就把标题改成 "*文件名 - 记事本"，窗口本身一个字没变，
// 标题进键就等于"每写一次字都算目标窗口面变了"，直接暂停 + 重锁，产品不可用。
// 标题仍参与判定，但用的是当前快照的标题（evaluate 里的敏感目标检查），不靠键。
function frameKey(snapshot) { const t = snapshot.target; return JSON.stringify([windowKey(snapshot.root), windowKey(t), t.dpi,
  ...['x','y','width','height'].map(k => t.windowRect[k]), ...['x','y','width','height'].map(k => t.clientRect[k]), snapshot.ownerChain]); }
function createComputerWindowLease({ root, identity, expiresAtMs, now = Date.now, allowPopups = false }) {
  let alive = true, current = root, renewals = 0, reanchors = 0, version = 0, eventSequence = 0, ownerChain = [];
  const approved = new Map(), created = new Map();
  let currentKey = root ? frameKey({ root, target: root, ownerChain: [] }) : '';
  if (!root || !identity || !Number.isFinite(expiresAtMs) || expiresAtMs <= now()) return null;
  function live() { return alive && now() < expiresAtMs; }
  function evaluate(snapshot, actualIdentity, { inputStartedAtMs, requireForeground = true } = {}) {
    if (!live() || snapshot?.ok !== true || !sameAppIdentity(identity, actualIdentity) || windowKey(snapshot.root) !== windowKey(root)
        || snapshot.root.processId !== identity.processId || snapshot.target.processId !== identity.processId) return { ok: false, status: 'lease_identity_changed' };
    const target = snapshot.target, popup = target.handle !== root.handle;
    if (popup && !allowPopups) return { ok: false, status: 'popup_not_enabled' };
    if (!target.visible || (requireForeground && !target.foreground)) return { ok: false, status: 'target_not_foreground' };
    // A lease grants screenshot/input permission to a whole window surface; there is no
    // per-step dialog here, so both policy tiers (irreversible AND sensitive) must refuse
    // an unapproved surface. This is deliberately stricter than the action gate.
    if (isSensitiveComputerTarget({ label: target.title }) || (popup && (snapshot.password || snapshot.truncated
        || snapshot.labels.some(label => isSensitiveComputerTarget({ label }))))) return { ok: false, status: 'sensitive_popup' };
    if (popup && (target.className !== '#32770' || snapshot.ownerChain.at(-1) !== root.handle || snapshot.ownerChain.length !== 1
        || !snapshot.ownerChain.length || snapshot.ownerChain.includes(target.handle))) return { ok: false, status: 'unknown_popup' };
    // File pickers/resource grants belong to B5, not a generic popup approval.
    if (popup && [target.title, ...snapshot.labels].some(s => /\b(save as|file name|file type|folder|overwrite)\b|另存为|文件名|文件夹|覆盖文件/i.test(s))) return { ok: false, status: 'resource_scope_required' };
    const prior = approved.get(target.handle);
    if (prior && prior !== windowKey(target)) return { ok: false, status: 'lease_identity_changed' };
    const event = created.get(target.handle);
    if (popup && !prior && (!Number.isFinite(inputStartedAtMs) || !event || event.atMs < inputStartedAtMs
        || event.atMs > inputStartedAtMs + 5000 || event.atMs > now())) return { ok: false, status: 'popup_not_causal' };
    return { ok: true, popup, confirmationRequired: popup && !prior, creationSequence: event?.sequence, key: frameKey(snapshot) };
  }
  return Object.freeze({ root, identity, expiresAtMs,
    // Identity/surface validation only; not screenshot/input permission. commit
    // and matches still demand foreground. Never focus an unapproved popup.
    focusCandidate(snapshot, actualIdentity) {
      if (snapshot?.target?.enabled !== true) return { ok: false, status: 'target_not_visible' };
      const check = evaluate(snapshot, actualIdentity, { requireForeground: false });
      return check.ok && !check.confirmationRequired ? { ok: true } : { ok: false, status: check.status || 'lease_confirmation_required' };
    },
    live, invalidate() { alive = false; approved.clear(); created.clear(); }, get: () => ({ live: live(), current, renewals, version }), evaluate,
    observeEvents(events) {
      if (!live() || !Array.isArray(events) || events.length > 64) return false;
      for (const event of events) {
        if (event.sequence !== eventSequence + 1 || !/^\d{1,20}$/.test(event.handle)
            || !['create', 'destroy'].includes(event.kind) || !Number.isSafeInteger(event.atMs)) { alive = false; return false; }
        eventSequence = event.sequence; approved.delete(event.handle); created.delete(event.handle);
        if (event.kind === 'destroy' && event.handle === root.handle) alive = false;
        if (event.kind === 'create') created.set(event.handle, event);
        if (created.size > 64) { alive = false; return false; }
      }
      return live();
    },
    commit(snapshot, actualIdentity, { inputStartedAtMs, confirmed = false, expectedCreationSequence } = {}) {
      const check = evaluate(snapshot, actualIdentity, { inputStartedAtMs });
      if (!check.ok) return check;
      if (check.confirmationRequired && !confirmed) return { ok: false, status: 'lease_confirmation_required' };
      if (check.confirmationRequired && expectedCreationSequence !== check.creationSequence) return { ok: false, status: 'lease_identity_changed' };
      if (renewals >= 8) return { ok: false, status: 'lease_renewal_limit' };
      if (check.popup) approved.set(snapshot.target.handle, windowKey(snapshot.target));
      current = snapshot.target; ownerChain = [...snapshot.ownerChain]; currentKey = check.key; renewals++; version++;
      return { ok: true, version, key: check.key };
    },
    // 用户拖动同一个窗口不该作废待执行的提案：重锚只重算帧键，不换窗口、不动续约预算。
    reanchor(snapshot, actualIdentity, { allowResize = false } = {}) {
      if (!snapshot || snapshot.ok !== true || !snapshot.root || !snapshot.target || !actualIdentity
          || !Array.isArray(snapshot.ownerChain)) return { ok: false, status: 'lease_identity_changed' };
      if (!live()) return { ok: false, status: 'lease_expired' };
      const target = snapshot.target;
      if (!sameAppIdentity(identity, actualIdentity) || windowKey(snapshot.root) !== windowKey(root)
          || snapshot.root.processId !== identity.processId || target.processId !== identity.processId) return { ok: false, status: 'lease_identity_changed' };
      if (target.handle !== root.handle && !allowPopups) return { ok: false, status: 'popup_not_enabled' };
      // 重锚永远不许把许可挪到另一个窗口（含弹出窗），target 一换就是身份变化，不是移动。
      if (target.handle !== current.handle) return { ok: false, status: 'lease_identity_changed' };
      if (!target.visible) return { ok: false, status: 'target_not_visible' };
      if (!target.foreground) return { ok: false, status: 'target_not_foreground' };
      // dpi 变化是缩放/渲染面变了，不是位置移动，按身份变化处理。
      if (target.dpi !== current.dpi) return { ok: false, status: 'lease_identity_changed' };
      const prior = current.clientRect, resized = target.clientRect;
      if (!allowResize && (!prior || !resized || prior.width !== resized.width || prior.height !== resized.height)) return { ok: false, status: 'target_resized' };
      if (reanchors >= MAX_REANCHORS) return { ok: false, status: 'lease_reanchor_limit' };
      ownerChain = [...snapshot.ownerChain];
      const key = frameKey({ root, target, ownerChain }), moved = key !== currentKey;
      current = target; currentKey = key; reanchors++; version++;
      return { ok: true, version, key, moved };
    },
    matches(snapshot, actualIdentity) { const check = evaluate(snapshot, actualIdentity); return check.ok && !check.confirmationRequired && check.key === currentKey; },
    inputProof() { return live() && (current.handle === root.handle || approved.has(current.handle))
      ? { rootHandle: root.handle, targetHandle: current.handle, targetClass: current.className, ownerChain: [...ownerChain],
        rootRuntimeId: [...root.runtimeId], targetRuntimeId: [...current.runtimeId], processStarted: identity.processStarted } : null; },
  });
}
module.exports = { createComputerWindowLease, frameKey, windowKey };
