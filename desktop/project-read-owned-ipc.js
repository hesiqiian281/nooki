'use strict';
const crypto = require('node:crypto');
const wire = require('./local-code-channel');
const STATE = 'project-read-owned:state', ACTION = 'project-read-owned:action';
function installIPC({ enabled = false, window, ipcMain, host, confirmRead, pageURL, copyMode = false, admitSelection = null, sourceState = null, revokeSource = null } = {}) {
  if (typeof enabled !== 'boolean') throw Error('enablement_invalid');
  if (!enabled) return null;
  if (!window || !ipcMain || !host || typeof confirmRead !== 'function' || typeof pageURL !== 'string') throw Error('configuration_invalid');
  if ([admitSelection, sourceState, revokeSource].some(f => f !== null && typeof f !== 'function')) throw Error('configuration_invalid');
  const contents = window.webContents, frame = contents.mainFrame;
  const pid = frame.processId, route = frame.routingId, documentRef = crypto.randomBytes(24).toString('hex');
  let revoked = false, busy = false, reason = null;
  const valid = e => !revoked && !window.isDestroyed() && !contents.isDestroyed() && e.sender === contents && e.senderFrame === frame
    && frame === contents.mainFrame && frame.parent === null && frame.processId === pid && frame.routingId === route && frame.url === pageURL;
  const state = () => ({ ...host.state(), ...(sourceState ? { sourceSelection: sourceState() } : {}), documentRef, revoked, uiReason: reason, localReadOnly: true, arbitraryRootsSupported: false });
  async function revoke(code = 'document_changed') { revoked = true; reason ||= code; revokeSource?.(code); await host.close(); return state(); }
  function deny() { return { ok: false, code: 'document_denied' }; }
  const onNavigation = (_e, _url, _inPlace, main) => { if (main) void revoke(); };
  const onGone = () => { void revoke('owner_gone'); };
  contents.on('did-start-navigation', onNavigation); contents.on('render-process-gone', onGone); contents.on('destroyed', onGone);
  ipcMain.handle(STATE, (e, args) => valid(e) && wire.exact(args, []) ? { ok: true, state: state() } : deny());
  ipcMain.handle(ACTION, async (e, request) => {
    if (!valid(e) || !wire.exact(request, ['documentRef', 'operation', 'arguments']) || request.documentRef !== documentRef
        || !['select', 'confirm', 'list', 'read', 'search', 'clear', 'cancel'].includes(request.operation)
        || !wire.exact(request.arguments, Object.keys(request.arguments || {}))) return deny();
    const { operation, arguments: args } = request;
    if (['select', 'confirm', 'clear', 'cancel'].includes(operation) && !wire.exact(args, [])) return deny();
    if (operation === 'cancel') return { ok: true, state: await revoke('cancelled') }; // priority, including late native dialog
    if (busy) return { ok: false, code: 'busy' };
    busy = true;
    try {
      let result;
      if (operation === 'select' && admitSelection && admitSelection(e) !== true) throw Error('admission_denied');
      if (operation === 'confirm') {
        if (host.state().phase !== 'awaiting_confirmation') return { ok: false, code: 'not_selected' };
        const before = host.state();
        const detail = copyMode ? { expiresAtMs: before.expiresAtMs, source: before.source, ...before.confirmation }
          : { expiresAtMs: before.expiresAtMs, source: 'fixed-owned-native-fixture' };
        if (copyMode && (detail.contractVersion !== 'cooperative-local-copy-v1' || !/^[a-f0-9]{64}$/.test(detail.metadataDigest))) throw Error('metadata_invalid');
        const decision = await confirmRead(Object.freeze(detail));
        if (!valid(e)) return deny();
        if (copyMode) {
          if (!wire.exact(decision, ['accepted', 'contractVersion', 'metadataDigest']) || typeof decision.accepted !== 'boolean'
              || decision.contractVersion !== detail.contractVersion || decision.metadataDigest !== detail.metadataDigest
              || host.state().confirmation?.metadataDigest !== detail.metadataDigest) throw Error('approval_invalid');
          result = await host.command('approve', { nativeDecision: decision.accepted, contractVersion: decision.contractVersion, metadataDigest: decision.metadataDigest });
        } else result = await host.command('approve', { nativeDecision: decision === true });
      } else if (operation === 'clear') result = await host.close();
      else result = await host.command(operation, args);
      if (!valid(e)) return deny();
      return ['list', 'read', 'search'].includes(operation) ? { ok: true, result, state: state() } : { ok: true, state: state() };
    } catch (e) {
      const sourceReason = sourceState?.().reason;
      const code = sourceReason && sourceReason !== 'none' ? sourceReason : e.code || e.message;
      reason ||= copyMode && /^[a-z_]{1,48}$/.test(code) ? code : 'parent_stopped';
      await host.close(); return { ok: false, code: reason, state: state() };
    }
    finally { busy = false; }
  });
  return Object.freeze({ state, revoke, async close() {
    await revoke('released');
    ipcMain.removeHandler(STATE); ipcMain.removeHandler(ACTION);
    contents.removeListener('did-start-navigation', onNavigation); contents.removeListener('render-process-gone', onGone); contents.removeListener('destroyed', onGone);
    return state();
  } });
}
function installOwnedProjectReadIPCForTest(options = {}) {
  if (Object.hasOwn(options, 'copyMode')) throw Error('configuration_invalid');
  return installIPC(options);
}
function installOwnedCopyReadIPCForTest(options = {}) {
  if (Object.hasOwn(options, 'copyMode')) throw Error('configuration_invalid');
  return installIPC({ ...options, copyMode: true });
}
module.exports = Object.freeze({ installOwnedProjectReadIPCForTest, installOwnedCopyReadIPCForTest, STATE, ACTION });
