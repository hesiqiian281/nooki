'use strict';
// R3-B main-private candidate. No fs, dialog, worker, IPC, model or application boot.
// The injected maximum scope is DATA, not permission. Original parent + two
// native confirmations must still issue their own scopes/grants downstream.
const wire = require('./local-code-channel');
const contract = require('./project-read-copy-contract');
const parents = require('./project-read-local-parent');
const { selectedRootSyntax } = require('./project-read-authority');
const VERSION = 'selected-copy-source-gate-v1', MAX_FILES = 4;
const GATES = new WeakSet();
const ROOT_PARTS = /^(?:appdata|programdata|windows|program files(?: \(x86\))?)$/i;
const SENSITIVE = /^(?:config|configuration|credentials?|tokens?|passwords?|cookies?|sessions?|auth|settings|accounts?)(?:[._-]|$)/i;
function fail(code) { const error = new Error(code); error.code = code; throw error; }
function deniedRoots(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 32 || Reflect.ownKeys(raw).length !== raw.length + 1) fail('source_configuration_invalid');
  const result = [];
  for (let i = 0; i < raw.length; i++) {
    const d = Object.getOwnPropertyDescriptor(raw, String(i));
    if (!d || !d.enumerable || !Object.hasOwn(d, 'value') || !selectedRootSyntax(d.value)) fail('source_configuration_invalid');
    result.push(d.value.toLowerCase());
  }
  return Object.freeze(result);
}
function maximumScope(raw, denied) {
  if (!wire.exact(raw, ['rootPath', 'relativeFiles', 'candidateRevision', 'policyRevision', 'recipientRevision'])
      || !['candidateRevision', 'policyRevision', 'recipientRevision'].every(k => contract.revision(raw[k]))
      || typeof raw.rootPath !== 'string' || /[^\x20-\x7e]/.test(raw.rootPath)
      || !contract.rootAllowed(raw.rootPath, denied) || raw.rootPath.slice(3).split('\\').some(p => ROOT_PARTS.test(p))) fail('source_scope_invalid');
  let files;
  try { files = contract.freezeFiles(raw.relativeFiles); } catch { fail('source_scope_invalid'); }
  if (files.length > MAX_FILES || files.some(f => !/\.(?:md|txt|js|py)$/i.test(f)
      || f.split('/').some(p => SENSITIVE.test(p)))) fail('source_scope_invalid');
  return Object.freeze({ ...raw, relativeFiles: files });
}
// Pure data freezing shared by trusted main assembly. This issues no scope or permit.
function freezeSourceMaximum(raw, exclusions) {
  const denied = deniedRoots(exclusions);
  return Object.freeze({ maximumScope: maximumScope(raw, denied), deniedRoots: denied });
}
function createSourceGate(options = {}) {
  const enabled = options.enabled ?? false;
  if (typeof enabled !== 'boolean') fail('source_configuration_invalid');
  if (!enabled) return null; // do not read host getters, paths or current/picker ports
  const hasSourceConfirmation = Object.hasOwn(options, 'confirmSource');
  if (!wire.exact(options, ['enabled', 'window', 'maximumScope', 'deniedRoots', 'currentRevision', 'pickRoot', ...(hasSourceConfirmation ? ['confirmSource'] : [])])
      || !options.window?.webContents || !wire.exact(options.currentRevision, ['candidateRevision', 'policyRevision', 'recipientRevision', 'enabled'])
      || typeof options.pickRoot !== 'function' || hasSourceConfirmation && typeof options.confirmSource !== 'function') fail('source_configuration_invalid');
  const denied = deniedRoots(options.deniedRoots), maximum = maximumScope(options.maximumScope, denied);
  const contents = options.window.webContents, frame = contents.mainFrame;
  if (!frame) fail('source_configuration_invalid');
  const { currentRevision, pickRoot, confirmSource } = options;
  let bound = null, bindAttempted = false, selectionAttempted = false, phase = 'unbound', reason = 'none', closed = false;
  const jobs = new Set();
  function retire(code) {
    if (reason === 'none') reason = code;
    closed = true; phase = 'closed';
    if (bound) {
      try {
        if (code === 'released') bound.parent.cancel(bound.owner);
        else bound.parent.dispose('selection_invalid'); // a source failure is not user cancellation
      } catch { /* original reason retained */ }
    }
  }
  function deny(code) { retire(code); fail('selection_invalid'); }
  function context(expectedPhase) {
    if (closed || !bound) fail('selection_invalid');
    let value;
    try { value = parents.sourceSelectionContext(bound.parent, bound.owner, bound.event); }
    catch { deny('parent_invalidated'); }
    if (value.phase !== expectedPhase || value.documentRef !== bound.documentRef || value.signal !== bound.signal
        || value.expiresAtMs !== bound.expiresAtMs || value.signal.aborted) deny('parent_invalidated');
    // Main-owned synchronous data, never an async callback outside the parent ledger.
    const current = currentRevision;
    if (!wire.exact(current, ['candidateRevision', 'policyRevision', 'recipientRevision', 'enabled'])
        || current.enabled !== true || current.candidateRevision !== maximum.candidateRevision
        || current.policyRevision !== maximum.policyRevision || current.recipientRevision !== maximum.recipientRevision
        || value.policyRevision !== maximum.policyRevision || value.recipientRevision !== maximum.recipientRevision
        || value.contractVersion !== contract.VERSION || value.deniedRoots.some(p => !denied.includes(p))) deny('revision_changed');
    return value;
  }
  function bind(request) {
    if (bindAttempted || closed) fail('selection_invalid');
    bindAttempted = true;
    try {
      if (!wire.exact(request, ['parent', 'owner', 'event']) || !parents.isBodyCopyParent(request.parent)
          || request.event?.sender !== contents || request.event?.senderFrame !== frame) fail('selection_invalid');
      const event = Object.freeze({ sender: contents, senderFrame: frame });
      const c = parents.sourceSelectionContext(request.parent, request.owner, event);
      if (c.phase !== 'active') fail('selection_invalid');
      bound = Object.freeze({ parent: request.parent, owner: request.owner, event,
        documentRef: c.documentRef, signal: c.signal, expiresAtMs: c.expiresAtMs });
      context('active'); phase = 'bound'; return true;
    } catch { retire('binding_invalid'); fail('selection_invalid'); }
  }
  async function chooseSource(detail) {
    if (selectionAttempted || closed) fail('selection_invalid');
    selectionAttempted = true; // burn before parse/picker; failure never permits another choice
    try {
      const c = context('choosing');
      if (!wire.exact(detail, ['signal', 'expiresAtMs', 'maxFiles']) || detail.signal !== c.signal
          || detail.expiresAtMs !== c.expiresAtMs || detail.maxFiles !== contract.LIMITS.files) deny('detail_invalid');
      const job = Promise.resolve().then(async () => {
        context('choosing');
        const detail = Object.freeze({ signal: c.signal, expiresAtMs: c.expiresAtMs });
        if (hasSourceConfirmation) {
          phase = 'confirming_source';
          let accepted;
          try { accepted = await confirmSource(detail); }
          catch { deny('source_confirmation_failed'); }
          // Recheck the ORIGINAL parent, including its monotonic deadline,
          // before even opening a picker that may inspect the source directory.
          context('choosing');
          if (accepted !== true) deny('source_not_approved');
        }
        phase = 'picking';
        return pickRoot(detail);
      });
      jobs.add(job);
      let result;
      try { result = await job; } finally { jobs.delete(job); }
      context('choosing');
      if (!wire.exact(result, ['canceled', 'filePaths']) || typeof result.canceled !== 'boolean'
          || !Array.isArray(result.filePaths) || Reflect.ownKeys(result.filePaths).length !== result.filePaths.length + 1) deny('picker_result_invalid');
      if (result.canceled) {
        if (result.filePaths.length !== 0) deny('picker_result_invalid');
        phase = 'cancelled'; reason = 'selection_cancelled'; closed = true;
        return Object.freeze({ cancelled: true });
      }
      const first = Object.getOwnPropertyDescriptor(result.filePaths, '0');
      if (result.filePaths.length !== 1 || !first?.enumerable || !Object.hasOwn(first, 'value')
          || typeof first.value !== 'string' || /[^\x20-\x7e]/.test(first.value) || !contract.rootAllowed(first.value, denied)
          || first.value.toLowerCase() !== maximum.rootPath.toLowerCase()) deny('root_mismatch');
      // Return the frozen spelling/list, not mutable picker/caller-owned data.
      phase = 'selected'; return Object.freeze({ rootPath: maximum.rootPath, relativeFiles: maximum.relativeFiles });
    } catch {
      retire(reason === 'none' ? 'selection_failed' : reason); fail('selection_invalid');
    }
  }
  const api = Object.freeze({ bind, chooseSource,
    status: () => Object.freeze({ version: VERSION, phase, reason, closed, bindAttempted, selectionAttempted,
      pendingJobs: jobs.size, cleanup: jobs.size ? 'pending' : 'complete', maxSelectedFiles: MAX_FILES,
      modelSlots: 0, nativeSourceIssued: false, realRootAuthorized: false, productionReady: false }),
    dispose: () => { retire('released'); },
    settled: async () => { while (jobs.size) await Promise.allSettled([...jobs]); }
  });
  GATES.add(api); return api;
}
module.exports = Object.freeze({ createSourceGate, freezeSourceMaximum, isSourceGate: value => GATES.has(value), VERSION, MAX_FILES });
