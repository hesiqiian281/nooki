'use strict';
const { DshAcpExecutor } = require('./acp-executor');
function createExecutor(options, request) {
  let grant;
  const executor = new DshAcpExecutor({ ...options, modelCall: async ({ task, messages, tools, permit }) => {
    if (!permit.check()) throw Error('work_not_authorized');
    if (!grant) {
      const response = await request('/work/grant', { taskId: task.id, deadline: task.deadline / 1000 }); grant = response.token;
    }
    if (!permit.check()) throw Error('work_cancelled_before_send');
    return request('/work/model', { token: grant, messages, tools });
  } });
  const run = executor.run.bind(executor);
  executor.run = async (...args) => {
    try { return await run(...args); }
    finally {
      if (grant) {
        try { await request('/work/revoke', { token: grant }); }
        catch { /* No silent recovery; backend process exit clears this memory capability. */ }
        grant = null;
      }
    }
  };
  return executor;
}
module.exports = { createExecutor };
