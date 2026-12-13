'use strict';
const { RUNTIME_VERSION } = require('./policy.contract');
const { createResourceResolver } = require('./resources.contract');
const { createPrivateParentFactory } = require('./parent.contract');
const { createTextSession } = require('./text-session.contract');
const { createBudgetExecutor } = require('./budget-executor.contract');
function createCandidate(host) {
  if (!host || typeof host.getDeployment !== 'function') throw new TypeError('host_ports_invalid');
  const resources = createResourceResolver(() => host.getDeployment());
  // Explicit enablement is necessary but insufficient: fixed assets must also be admitted.
  try { resources.resolve(); } catch {
    return Object.freeze({ enabled: false, code: 'resources_unavailable', version: RUNTIME_VERSION, capabilities: Object.freeze([]) });
  }
  const parents = createPrivateParentFactory(host, resources), sessions = new WeakSet(), executors = new WeakSet();
  return Object.freeze({ enabled: true, code: 'isolated_candidate', version: RUNTIME_VERSION, capabilities: Object.freeze([]),
    parents, resources: resources.status,
    createBudgetExecutor(owner, ports) {
      if (executors.has(owner)) throw new Error('executor_exists');
      const executor = createBudgetExecutor(parents, owner, ports); executors.add(owner); return executor;
    },
    createTextSession(owner, ports) {
      if (!parents.authority(owner).ok) throw new Error('owner_invalid');
      if (sessions.has(owner)) throw new Error('session_exists');
      const session = createTextSession(parents, resources, owner, ports); sessions.add(owner); return session;
    } });
}
module.exports = { createCandidate };
