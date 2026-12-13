'use strict';
// Explicit synthetic parent ledger; never an adapter for real Agent state.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const api = require('../lib/local-task-parent-binding.contract');
function createParentHarness(test, options = {}) {
  let mono = 0, wall = 1000000, live = true;
  const owner = {}, controller = new AbortController(), timers = new Set();
  const state = { owner, runId: 'a'.repeat(48), generation: 0, backendRevision: 'backend-v1', policyRevision: 'policy-v1',
    recipientRevision: 'recipient-v1', expiresAtMs: wall + 10000, remainingSteps: 1, remainingModelRequests: 2,
    usageValid: true, localReadAllowed: true, modelMetadataAllowed: true, ...options.state };
  let consumes = 0, modelReserves = 0;
  const parent = { snapshot: () => ({ ...state }), live: () => live, signal: controller.signal,
    consumeStep() { consumes++; options.onConsume?.(); if (state.remainingSteps < 1) return false; state.remainingSteps--; return true; },
    reserveModel() { modelReserves++; if (state.remainingModelRequests < 1) return false; state.remainingModelRequests--; return true; } };
  const binding = api.createLocalParentBindingForTest(parent, { now: () => mono, wallNow: () => wall, ...options.ports });
  const clockPorts = { setTimer(fn, ms) { const timer = { fn, at: mono + ms }; timers.add(timer); return timer; }, clearTimer(timer) { timers.delete(timer); } };
  function advance(ms) { mono += ms; wall += ms; for (const timer of [...timers]) if (timer.at <= mono) { timers.delete(timer); timer.fn(); } }
  test.after(() => {
    const result = api.closeParent(binding);
    if (result.cleanup === 'pending') throw new Error('owned_parent_still_pending');
    const directory = api.parentAuditDirectory(binding);
    if (directory) {
      const temporary = fs.realpathSync(os.tmpdir());
      if (path.dirname(directory) !== temporary || !path.basename(directory).startsWith('whale-local-agent-audit-')
          || fs.realpathSync(directory) !== directory || fs.lstatSync(directory).isSymbolicLink()) throw new Error('not_owned_test_directory');
      fs.rmSync(directory, { recursive: true });
    }
  });
  return { binding, parent, state, controller, clockPorts, advance, timers,
    setClock: (m, w) => { mono = m; wall = w; }, unavailable: () => { live = false; },
    counters: () => ({ consumes, modelReserves }),
    audit: () => fs.readFileSync(path.join(api.parentAuditDirectory(binding), 'audit.jsonl'), 'utf8') };
}
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
module.exports = { createParentHarness, deferred };
