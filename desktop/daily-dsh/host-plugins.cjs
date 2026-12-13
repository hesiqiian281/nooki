'use strict';
// Pure projection of a native Cordis loader inventory into the rows the daily-DSH
// panel may show. No I/O, no loader and no permission live here: the caller keeps
// the real Loader inside the worker, reads through @deepseek-ai/dsh-host-plugin-inventory,
// and hands only the read snapshot to this function.
//
// Rules carried over from the packaged worker (r47-dsh-daily-turns-plugin-status):
//  - rows are the appBoot Include mounts, addressed as "include:<id>"; a nested
//    same-named entry therefore cannot substitute for a real root mount;
//  - every row must be observed exactly once, with the same module name, a real
//    boolean enable bit and a known fiber phase;
//  - any violation rejects the whole snapshot (null) instead of showing a partial
//    or guessed list; a read failure is never reported as a plugin failure.
const HOST_PLUGIN_PHASES = Object.freeze([null, 'pending', 'loading', 'active', 'failed', 'unloading']);
const MAX_ROWS = 24;
const PHASES = new Set(HOST_PLUGIN_PHASES);

function projectHostPlugins(input) {
  try {
    const rows = input && input.rows;
    const entries = input && input.snapshot && input.snapshot.entries;
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_ROWS) return null;
    if (!Array.isArray(entries)) return null;
    if (rows.some(row => !row || typeof row.id !== 'string' || !row.id || typeof row.name !== 'string' || !row.name)) return null;
    const expected = new Map(rows.map(row => ['include:' + row.id, row]));
    if (expected.size !== rows.length) return null;
    const observed = new Map();
    for (const entry of entries) {
      if (!entry || typeof entry.entryId !== 'string') continue;
      const row = expected.get(entry.entryId);
      if (!row) continue;
      if (observed.has(entry.entryId)) return null;
      if (entry.moduleName !== row.name) return null;
      if (typeof entry.enabled !== 'boolean') return null;
      if (!PHASES.has(entry.fiberPhase)) return null;
      observed.set(entry.entryId, Object.freeze({
        entryId: row.id, moduleName: row.name, enabled: entry.enabled, fiberPhase: entry.fiberPhase,
      }));
    }
    if (observed.size !== rows.length) return null;
    return Object.freeze([...expected.keys()].map(key => observed.get(key)));
  } catch {
    return null;
  }
}

module.exports = Object.freeze({ projectHostPlugins, HOST_PLUGIN_PHASES, MAX_ROWS });
