'use strict';
// Main-only dormant assembly. No fs, environment, process, IPC or boot entry.
// A descriptor/hash is review data, NEVER user consent or a native read permit.
const crypto = require('node:crypto'), wire = require('./local-code-channel');
const { createSourceGate, freezeSourceMaximum } = require('./project-read-source-gate');
const { createNativeCopyConfirmations } = require('./project-read-native-consent');
const { VERSION: CONTRACT } = require('./project-read-copy-contract');
const VERSION = 'r3d-source-candidate-v2';
function invalid() { throw Error('source_candidate_invalid'); }
function createSourceCandidate(options = {}) {
  const enabled = options.enabled ?? false;
  if (typeof enabled !== 'boolean') invalid();
  if (!enabled) return null; // Do not inspect paths, dialog ports or host getters.
  if (Object.getOwnPropertyDescriptor(options, 'isPackaged')?.value !== false) invalid(); // Reject before any source path inspection.
  if (!wire.exact(options, ['enabled', 'isPackaged', 'window', 'dialog', 'maximumScope', 'deniedRoots', 'currentRevision'])) invalid();
  const { window, dialog, currentRevision } = options;
  if (typeof window?.isDestroyed !== 'function' || !window.webContents?.mainFrame || window.isDestroyed()
      || typeof dialog?.showOpenDialog !== 'function' || typeof dialog?.showMessageBox !== 'function') invalid();
  const { maximumScope, deniedRoots } = freezeSourceMaximum(options.maximumScope, options.deniedRoots);
  // Do not accept a user-supplied 8.3-looking spelling as the reviewed root.
  // This is lexical rejection, NOT a proof against all native path aliases.
  if (maximumScope.rootPath.includes('~') || maximumScope.candidateRevision !== VERSION
      || !wire.exact(currentRevision, ['candidateRevision', 'policyRevision', 'recipientRevision', 'enabled'])
      || currentRevision.enabled !== true
      || ['candidateRevision', 'policyRevision', 'recipientRevision'].some(k => currentRevision[k] !== maximumScope[k])) invalid();
  const scopeDigest = crypto.createHash('sha256').update(wire.encode({ version: VERSION, contractVersion: CONTRACT,
    maximumScope, deniedRoots })).digest('hex');
  // Capture the trusted Electron methods once; later replacement cannot retarget them.
  const open = dialog.showOpenDialog.bind(dialog), message = dialog.showMessageBox.bind(dialog);
  const notice = `候选版本：${VERSION}\n来源配置摘要：${scopeDigest}\n独立非敏感副本，仅本地只读；不回传模型、不写入、不执行。\n不保证并发链接/移动时全局零物理读取，也不保证多文件原子快照。`;
  const sourceGate = createSourceGate({ enabled: true, window, maximumScope, deniedRoots, currentRevision,
    confirmSource: async detail => {
      if (window.isDestroyed() || detail.signal.aborted || Date.now() >= detail.expiresAtMs) return false;
      const result = await message(window, { type: 'question', title: '本次副本来源范围',
        message: '允许展示本次副本位置并选择已约定的根？',
        detail: `${notice}\n根：${maximumScope.rootPath}\n文件：${maximumScope.relativeFiles.join('\n')}\n目录选择器可能展示或访问目录信息；后续还需分别确认元数据和正文。\n仅授权最小卷、祖先、根及所列文件身份核对；不读取正文、不扫描其他文件。`,
        buttons: ['取消', '允许核对来源并选根'], defaultId: 0, cancelId: 0, noLink: true, signal: detail.signal });
      return !window.isDestroyed() && !detail.signal.aborted && Date.now() < detail.expiresAtMs
        && wire.exact(result, ['response', 'checkboxChecked']) && result.response === 1 && result.checkboxChecked === false;
    },
    pickRoot: async detail => {
      if (window.isDestroyed() || detail.signal.aborted || Date.now() >= detail.expiresAtMs) throw Error('selection_invalid');
      // Gate alone invokes this during the SAME original select action. This
      // native picker has no cancellation signal; its actual Promise remains
      // tracked by the gate after cancel/close, with no retry or budget renewal.
      return open(window, { title: `选择已约定的独立副本 (${scopeDigest.slice(0, 12)})`, buttonLabel: '选择此副本',
        defaultPath: maximumScope.rootPath, properties: ['openDirectory', 'dontAddToRecent'] });
    } });
  const confirmations = createNativeCopyConfirmations({ enabled: true, window,
    dialog: { showMessageBox: (parent, detail) => message(parent, { ...detail, title: '本次独立副本只读', detail: notice + '\n\n' + detail.detail }) } });
  const descriptor = Object.freeze({ version: VERSION, contractVersion: CONTRACT, scopeDigest,
    selectedFiles: maximumScope.relativeFiles.length, modelSlots: 0, realRootAuthorized: false,
    modelForwardingAllowed: false, sourceWriteAllowed: false, codeExecutionAllowed: false, productionReady: false });
  const revisionCurrent = () => wire.exact(currentRevision, ['candidateRevision', 'policyRevision', 'recipientRevision', 'enabled'])
    && currentRevision.enabled === true && ['candidateRevision', 'policyRevision', 'recipientRevision'].every(k => currentRevision[k] === maximumScope[k]);
  function guardCurrent(current) {
    if (typeof current !== 'function') invalid();
    return () => {
      const state = current();
      // During selection the original gate retains its precise failure. After
      // selection the original parent must also reject body/read/search if the
      // main-owned candidate changed. Never repair malformed or async state.
      if (sourceGate.status().phase === 'selected' && !revisionCurrent()
          && wire.exact(state, ['backend', 'recipient', 'policyRevision', 'enabled', 'locked', 'active'])) return { ...state, enabled: false };
      return state;
    };
  }
  const confirmMetadata = async d => {
    if (!revisionCurrent()) return { accepted: false, contractVersion: d.contractVersion, scopeDigest: d.scopeDigest };
    const result = await confirmations.confirmMetadata(d); return { ...result, accepted: result.accepted && revisionCurrent() };
  };
  const confirmBody = async d => {
    if (!revisionCurrent()) return { accepted: false, version: d.version, bodyDigest: d.bodyDigest };
    const result = await confirmations.confirmBody(d); return { ...result, accepted: result.accepted && revisionCurrent() };
  };
  return Object.freeze({ sourceGate, confirmMetadata, confirmBody, guardCurrent, describe: () => descriptor });
}
module.exports = Object.freeze({ createSourceCandidate, VERSION });
