'use strict';

const crypto = require('node:crypto');

function createUiaSnapshotStore({ now = Date.now, ttlMs = 180_000 } = {}) {
  let active = null;
  const lifetime = Number.isFinite(ttlMs) ? Math.max(1, Math.min(300_000, Math.floor(ttlMs))) : 180_000;

  return Object.freeze({
    issue(snapshot) {
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return '';
      active = {
        ...snapshot,
        id: crypto.randomBytes(24).toString('hex'),
        expiresAt: now() + lifetime,
      };
      return active.id;
    },
    peek(id) {
      if (!active || typeof id !== 'string' || id !== active.id || active.expiresAt <= now()) {
        if (active?.expiresAt <= now()) active = null;
        return null;
      }
      return active;
    },
    consume(id) {
      if (!active || typeof id !== 'string' || id !== active.id) return null;
      const snapshot = active;
      active = null;
      if (snapshot.expiresAt <= now()) return null;
      return snapshot;
    },
    clear() {
      active = null;
    },
  });
}

module.exports = { createUiaSnapshotStore };
