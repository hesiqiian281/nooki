'use strict';

// The engine port is the one thing two instances of this app cannot share, so the packaged build
// (which always uses the default) and a development instance started with WHALE_ENGINE_PORT can
// run side by side. Anything that is not a plain port number falls back instead of failing launch.
const DEFAULT_ENGINE_PORT = 18181;

function resolveEnginePort(raw, fallback = DEFAULT_ENGINE_PORT) {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^[0-9]+$/.test(text)) return fallback;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : fallback;
}

module.exports = { DEFAULT_ENGINE_PORT, resolveEnginePort };
