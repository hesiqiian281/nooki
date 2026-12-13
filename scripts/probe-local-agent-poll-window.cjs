'use strict';
// Review-only characterization: owned Promise ports, no app/backend/model/network/window.
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createLocalAgentCandidate } = require('../desktop/local-agent-candidate');
const recipe = require('../desktop/local-agent-runtime/messages.contract');
const fixture = require('./fixtures/local-agent-session.fixture.json');
async function runPollWindowReview() {
  const root = path.resolve(__dirname, '..'), config = structuredClone(fixture.configuration), recipient = recipe.configuration(config);
  const context = { frame: {}, backend: {}, recipient: { kind: 'text-metadata', ...recipient }, policyRevision: config.policyRevision,
    networkRevision: config.networkRevision, locked: false, visible: true, backendReady: true, busy: false, quitting: false, migrating: false };
  const candidate = createLocalAgentCandidate({ enabled: true, host: { getContext: () => context,
    getDeployment: () => ({ packaged: false, appPath: root, resourcesPath: root }), subscribeSafety: () => () => {},
    confirm: () => Promise.resolve({ response: 0 }) } });
  const owner = (await candidate.parents.begin({ intentVersion: 'local-fixture-intent-v1', operation: 'run-fixed-fixture' })).owner;
  let releaseOwnedExit, callId, executePosts = 0, stateQueries = 0;
  const ownerExit = new Promise(resolve => { releaseOwnedExit = resolve; });
  const executor = candidate.createBudgetExecutor(owner, { binding: { runId: 'a'.repeat(48), bootRef: 'b'.repeat(48), generation: 1 },
    ownerExit, request: async raw => {
      const frame = JSON.parse(raw); let code, payload;
      if (frame.operation === 'execute') { executePosts++; callId = frame.payload.callId; code = 'accepted'; payload = { callId }; }
      else if (frame.operation === 'state') { stateQueries++; code = 'state'; payload = { callId, stage: 'running', code: 'pending',
        usageState: 'unknown', busy: true, budgetRequest: 1, deliveryUnknown: false }; }
      else { code = frame.operation === 'close' ? 'closed' : 'pending'; payload = {}; }
      return recipe.canonical({ ...frame, code, payload });
    } });
  const session = candidate.createTextSession(owner, { configuration: () => config, execute: executor.execute });
  const started = performance.now();
  const running = session.dispatch(session.prepare(recipe.message(recipient, 64, 'initial')).ticket);
  let beforeCleanup, logicalResult;
  try {
    while (!executor.status().deliveryUnknown && performance.now() - started < 5000) await new Promise(resolve => setTimeout(resolve, 20));
    const authority = candidate.parents.authority(owner);
    beforeCleanup = { elapsedMs: Math.round(performance.now() - started), originalParentAuthorized: authority.ok,
      remainingMs: authority.remainingMs || 0, parent: candidate.parents.status(), executor: executor.status(), executePosts, stateQueries };
    candidate.parents.cancel(owner);
    logicalResult = await running;
  } finally {
    // This is only the fixture's private Promise, not a claim that any real process exited.
    releaseOwnedExit();
    for (let i = 0; i < 30 && executor.status().active; i++) await new Promise(resolve => setTimeout(resolve, 10));
    candidate.parents.close();
  }
  const premature = beforeCleanup.executor.deliveryUnknown && beforeCleanup.originalParentAuthorized && beforeCleanup.remainingMs > 10000;
  return { scope: 'owned Promise substitutes only; no network/provider/process/window/user configuration',
    verdict: premature ? 'premature_unknown_reproduced' : 'not_reproduced_within_5_seconds', beforeCleanup, logicalResult,
    cleanup: { executorClosed: await executor.close(), parent: candidate.parents.status(), executor: executor.status(),
      ownerExitEvidence: 'fixture Promise substitute only, no actual OS process' },
    exitCode: premature ? 1 : 0 };
}
if (require.main === module) {
  if (process.argv.length !== 3 || process.argv[2] !== '--owned-review-only') process.exitCode = 2;
  else runPollWindowReview().then(result => {
    const directory = path.resolve(__dirname, '../.runtime-cache/l0-c3-4b2d-20261027');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'poll-window-repro.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result)); process.exitCode = result.exitCode;
  }).catch(() => { console.error('owned_poll_window_review_failed'); process.exitCode = 2; });
}
module.exports = { runPollWindowReview };
