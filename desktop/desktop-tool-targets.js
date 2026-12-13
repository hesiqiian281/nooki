'use strict';

const TARGET_TOKEN_PATTERN = /^[a-f0-9]{48}$/;
const DEFAULT_TARGET_TTL_MS = 30_000;
const MAX_TARGETS = 100;

function filterSourcesToDisplay(sources, displayId) {
  if (!Array.isArray(sources) || typeof displayId !== 'string' || !displayId) return [];
  return sources.filter((source) => source && source.displayId === displayId);
}

function createDesktopToolTargetStore({
  createToken,
  now = () => Date.now(),
  ttlMs = DEFAULT_TARGET_TTL_MS,
} = {}) {
  if (typeof createToken !== 'function') throw new TypeError('A target-token generator is required.');
  const entries = new Map();
  const safeTtlMs = Number.isFinite(ttlMs) ? Math.max(1000, Math.min(ttlMs, 60_000)) : DEFAULT_TARGET_TTL_MS;

  function issue(sources) {
    entries.clear();
    if (!Array.isArray(sources)) return [];
    return sources.flatMap((source) => {
      if (!source || typeof source.id !== 'string' || source.id.length > 100
          || typeof source.name !== 'string' || !source.name.trim()) return [];
      const token = createToken();
      if (typeof token !== 'string' || !TARGET_TOKEN_PATTERN.test(token)) return [];
      const target = {
        id: source.id,
        name: source.name.slice(0, 240),
        displayId: typeof source.displayId === 'string' ? source.displayId.slice(0, 80) : '',
      };
      entries.set(token, { target, expiresAt: now() + safeTtlMs });
      return [{ target_token: token, name: target.name.slice(0, 120), display_id: target.displayId }];
    }).slice(0, MAX_TARGETS);
  }

  function consume(token) {
    if (typeof token !== 'string' || !TARGET_TOKEN_PATTERN.test(token)) return null;
    const entry = entries.get(token);
    entries.delete(token);
    if (!entry || entry.expiresAt <= now()) return null;
    return { ...entry.target };
  }

  function clear() {
    entries.clear();
  }

  return Object.freeze({ clear, consume, issue });
}

module.exports = {
  DEFAULT_TARGET_TTL_MS,
  MAX_TARGETS,
  createDesktopToolTargetStore,
  filterSourcesToDisplay,
};
