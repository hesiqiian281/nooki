'use strict';
const path = require('node:path'), { EventEmitter } = require('node:events');
const wire = require('./local-code-channel');
const { createSourceCandidate } = require('./project-read-source-candidate');
const { freezeCopyEntryPolicy } = require('./project-read-copy-entry-policy');
const { freezeSourceProtection } = require('./project-read-source-policy');
const { freezeConfiguration } = require('./project-read-copy-source-contract');
const { createBodyReadUI } = require('./project-read-body-ui');
const ROOT = path.resolve(__dirname, '..');
async function createCopySourceHost(options = {}) {
  const enabled = options.enabled ?? false;
  if (typeof enabled !== 'boolean') throw Error('copy_host_invalid');
  if (!enabled) return null;
  if (Object.getOwnPropertyDescriptor(options, 'isPackaged')?.value !== false) throw Error('copy_host_invalid');
  if (!wire.exact(options, ['enabled', 'isPackaged', 'window', 'pageURL', 'ipcMain', 'app', 'powerMonitor', 'dialog', 'configuration', 'codeCurrent', 'systemRoot'])
      || typeof options.codeCurrent !== 'function') throw Error('copy_host_invalid');
  const { window, pageURL, ipcMain, app, powerMonitor, dialog, codeCurrent } = options;
  if (app?.isPackaged !== false) throw Error('copy_host_invalid');
  const configuration = freezeConfiguration(options.configuration);
  if (codeCurrent() !== configuration.codeDigest) throw Error('copy_code_changed');
  const deniedRoots = freezeSourceProtection({ enabled: true, projectRoot: ROOT, homeRoot: app.getPath('home'),
    systemRoot: options.systemRoot, profileRoots: [app.getPath('userData'), app.getPath('sessionData')] });
  const scope = freezeCopyEntryPolicy({ enabled: true, isPackaged: false, projectRoot: ROOT, maximumScope: configuration.maximumScope, deniedRoots });
  const maximum = scope.maximumScope;
  if (typeof dialog?.showMessageBox !== 'function' || typeof dialog?.showOpenDialog !== 'function') throw Error('copy_host_invalid');
  const message = dialog.showMessageBox.bind(dialog), open = dialog.showOpenDialog.bind(dialog);
  const scopedDialog = { showOpenDialog: open, showMessageBox: (parent, detail) => message(parent, {
    ...detail, detail: detail.detail + '\n系统目录选择器自身没有导航隔离保证；请仅选择本次约定位置。主机只使用固定根和精确文件清单。'
  }) };
  const revision = { candidateRevision: maximum.candidateRevision, policyRevision: maximum.policyRevision, recipientRevision: maximum.recipientRevision, enabled: true };
  const candidate = createSourceCandidate({ enabled: true, isPackaged: false, window, dialog: scopedDialog, maximumScope: maximum,
    deniedRoots: scope.deniedRoots, currentRevision: revision });
  // A local host identity only; never loads the real backend or model.
  const backend = new EventEmitter(), recipient = { kind: 'local-only', revision: maximum.recipientRevision };
  const current = candidate.guardCurrent(() => {
    let valid = false; try { valid = codeCurrent() === configuration.codeDigest; } catch { /* original parent retires */ }
    return { backend, recipient, policyRevision: maximum.policyRevision, enabled: valid, locked: false, active: true };
  });
  try {
    const host = await createBodyReadUI({ enabled: true, window, pageURL, ipcMain, app, powerMonitor, backend, recipient,
      policy: { revision: maximum.policyRevision, contractVersion: candidate.describe().contractVersion, deniedRoots: scope.deniedRoots, limits: {} },
      current, sourceGate: candidate.sourceGate, confirmMetadata: candidate.confirmMetadata, confirmBody: candidate.confirmBody });
    return Object.freeze({ state: host.state, inspect: host.inspect, close: host.close, describe: candidate.describe });
  } catch (error) { candidate.sourceGate.dispose(); await candidate.sourceGate.settled(); throw error; }
}
module.exports = Object.freeze({ createCopySourceHost });
