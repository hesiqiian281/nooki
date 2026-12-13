'use strict';

// Main-only fixed-fixture confirmation. Disabled construction reads no host ports.
function createLocalAgentAppConfirmation(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, code: 'disabled' });
  const { window, dialog, current } = options;
  if (!window || typeof window.isDestroyed !== 'function' || !dialog || typeof dialog.showMessageBox !== 'function'
      || typeof current !== 'function') throw Error('confirmation_ports_invalid');
  const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === expected.slice().sort().join(',');
  function live(signal) {
    try { return !signal.aborted && !window.isDestroyed() && current() === true; }
    catch { return false; }
  }
  async function confirm(proposal, { signal } = {}) {
    if (!keys(proposal, ['intentVersion', 'operation', 'lifetimeMs', 'localSteps', 'modelSlots', 'recipient'])
        || proposal.intentVersion !== 'local-fixture-intent-v1' || proposal.operation !== 'run-fixed-fixture'
        || proposal.lifetimeMs !== 30000 || proposal.localSteps !== 1 || proposal.modelSlots !== 2
        || !keys(proposal.recipient, ['kind', 'origin', 'model', 'revision'])
        || proposal.recipient.kind !== 'text-metadata'
        || typeof proposal.recipient.origin !== 'string' || !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(proposal.recipient.origin)
        || typeof proposal.recipient.model !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(proposal.recipient.model)
        || typeof proposal.recipient.revision !== 'string' || !/^[a-f0-9]{64}$/.test(proposal.recipient.revision)
        || !signal || typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function') {
      throw Error('confirmation_proposal_invalid');
    }
    if (!live(signal)) return Object.freeze({ response: 1 });
    const pending = dialog.showMessageBox(window, {
      type: 'question', title: '核对本地合成测试任务',
      message: '允许本次读取固定合成夹具的元数据，并向指定文本模型发起有限调用？',
      detail: `资源：应用自有合成夹具，仅元数据；接收方：${proposal.recipient.origin}；模型：${proposal.recipient.model}。最多读取1次、模型调用2次，总期限30秒；不读取用户目录，不执行代码。`,
      buttons: ['取消', '允许本次'], defaultId: 0, cancelId: 0, noLink: true, signal,
    });
    if (!(pending instanceof Promise)) throw Error('confirmation_result_invalid');
    const result = await pending;
    if (!live(signal)) return Object.freeze({ response: 1 });
    if (!result || !Number.isInteger(result.response) || ![0, 1].includes(result.response)) throw Error('confirmation_result_invalid');
    // Candidate parent uses 0=approve; the UI intentionally uses 0=cancel.
    return Object.freeze({ response: result.response === 1 ? 0 : 1 });
  }
  return Object.freeze({ enabled: true, confirm });
}
module.exports = { createLocalAgentAppConfirmation };
