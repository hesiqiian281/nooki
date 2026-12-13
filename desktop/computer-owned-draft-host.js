'use strict';
const crypto = require('node:crypto');
const { createComputerOwnedDrafts } = require('./computer-owned-drafts');
const { createComputerOwnedDraftAuthorizer } = require('./computer-owned-draft-authorization');
const { createComputerOwnedDraftPublisher } = require('./computer-owned-draft-publisher');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const { createComputerOwnedDraftAgent } = require('./computer-owned-draft-agent');
const { validText, normalizeOwnedDraftRecipient } = require('./computer-owned-draft-model-protocol');

const exact = (row, keys) => Boolean(row && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key)));
const ref = () => crypto.randomBytes(24).toString('hex');
const denied = () => ({ ok: false, status: 'denied' });
// MAIN singleton. Only dedicated, authenticated human IPC calls these methods.
// Human IPC never exposes model append or write grants. Agent is MAIN-private.
function createComputerOwnedDraftHost({ trusted, available, busy, confirm, publish,
  selectDestination, inspectDestination, confirmSave, selectWriteDestination, confirmWrite, write,
  getModelRecipient, confirmModel, callModel, modelBusy = () => false,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (![trusted, available, busy, confirm, publish, now, setTimer, clearTimer].every(fn => typeof fn === 'function')) throw Error('invalid_host');
  let active = null, epoch = ref(), pendingWrites = 0, lastSaveStatus = '';
  const saveEnabled = [selectDestination, inspectDestination, confirmSave].every(fn => typeof fn === 'function');
  const writeEnabled = [selectWriteDestination, inspectDestination, confirmWrite, write].every(fn => typeof fn === 'function');
  // Bounded terminal ledger. Never evict a retired task to permit recreation.
  const retired = new Set();
  const agents = new Set(); let pendingModelCalls = 0;
  const modelEnabled = [getModelRecipient, confirmModel, callModel].every(fn => typeof fn === 'function');
  function modelPending() {
    for (const agent of agents) if (!agent.isBusy()) agents.delete(agent);
    try { return pendingModelCalls > 0 || agents.size > 0 || modelBusy() !== false; } catch { return true; }
  }
  async function trackedModel(fn) { pendingModelCalls++; try { return await fn(); } finally { pendingModelCalls--; } }
  function authorized(event, row = active) {
    try { return trusted(event) === true && (!row || row.owner === event.senderFrame); } catch { return false; }
  }
  function notify() { try { publish({ active: Boolean(active), state: active ? active.phase : 'closed', saveStatus: lastSaveStatus }); } catch { /* no body/log fallback */ } }
  function close(reason = 'cancelled') {
    const row = active; if (!row) return false;
    if (row.publisher?.getStatus().issued && row.saveState !== 'saved') lastSaveStatus = 'uncertain';
    active = null; retired.add(row.taskRef);
    clearTimer(row.timer); row.agent?.cancel(); row.controller.abort(); row.saveAbort?.abort(); row.authorizer?.revoke(); row.writeAuthorizer?.revoke(); row.publisher?.revoke();
    row.saveCandidate = null; row.store?.revoke(reason); row.store = null;
    notify(); return true;
  }
  function current(row) {
    if (active !== row || retired.has(row.taskRef)) return false;
    let valid = false;
    try { valid = available() === true && epoch === row.policyRevision && now() < row.expiresAtMs && !row.controller.signal.aborted; } catch { /* fail closed */ }
    if (!valid) close('revoked');
    return valid;
  }
  function state(event) {
    if (!authorized(event)) return denied();
    if (active) current(active);
    if (!active) return { ok: true, active: false, saveStatus: lastSaveStatus, settling: pendingWrites > 0 || modelPending() };
    const candidateAuthor = active.saveMode === 'write' ? active.writeAuthorizer : active.authorizer;
    if (candidateAuthor && active.saveCandidate && !candidateAuthor.getStatus().hasCandidate) clearSave(active);
    return { ok: true, active: true, state: active.phase, expiresAtMs: active.expiresAtMs,
      saveAvailable: saveEnabled && active.authorizer?.getStatus().closed !== true,
      writeAvailable: writeEnabled && active.publisher?.getStatus().closed !== true,
      saveState: active.saveState || 'idle', saveExpiresAtMs: active.saveCandidate?.expiresAtMs || 0,
      mode: active.mode, generationStatus: active.generationStatus || 'idle', generating: active.phase === 'generating',
      modelSettling: modelPending(),
      maxSteps: active.maxSteps, steps: active.steps, remainingSeconds: Math.max(0, Math.ceil((active.expiresAtMs - now()) / 1000)) };
  }
  async function start(event, raw, mode = 'local') {
    if (!authorized(event) || !exact(raw, mode === 'model' ? ['maxSteps', 'maxDurationSeconds', 'task'] : ['maxSteps', 'maxDurationSeconds'])
      || (mode === 'model' && (!modelEnabled || !validText(raw.task, 1000, true)))
      || !Number.isSafeInteger(raw.maxSteps) || raw.maxSteps < 1 || raw.maxSteps > 40
      || !Number.isSafeInteger(raw.maxDurationSeconds) || raw.maxDurationSeconds < 1 || raw.maxDurationSeconds > 600) return denied();
    if (active && current(active)) return { ok: false, status: 'busy' };
    if (pendingWrites || modelPending()) return { ok: false, status: 'busy' };
    try {
      if (available() !== true) return denied();
      if (busy() !== false) return { ok: false, status: 'busy' };
      if (retired.size >= 128) return { ok: false, status: 'task_limit' };
    } catch { return denied(); }
    const row = { taskRef: ref(), appRef: ref(), owner: event.senderFrame, policyRevision: epoch,
      recipientRevision: crypto.createHash('sha256').update('A2-local-only-no-model').digest('hex'),
      expiresAtMs: now() + raw.maxDurationSeconds * 1000, maxSteps: raw.maxSteps, steps: 0,
      mode, task: mode === 'model' ? raw.task : '', phase: 'creating', controller: new AbortController(), store: null, timer: null };
    active = row; lastSaveStatus = ''; notify(); // Claim before first await; no parallel/reconstructed task.
    try {
      row.timer = setTimer(() => { if (active === row) close('expired'); }, Math.max(1, row.expiresAtMs - now())); row.timer?.unref?.();
      if (mode === 'model') {
        const fence = createComputerResourceLifecycle({ signal: row.controller.signal,
          expiresAtMs: Math.min(row.expiresAtMs, now() + 8000), now, setTimer, clearTimer, current: () => current(row) });
        try { row.recipient = await fence.wait(signal => trackedModel(() => getModelRecipient({ signal }))); }
        finally { fence.dispose(); }
        const pinned = normalizeOwnedDraftRecipient(row.recipient);
        if (!pinned || !current(row)) throw Error('model_unavailable');
        row.recipient = Object.freeze({ configured: true, ...pinned }); row.recipientRevision = pinned.revision;
      }
      row.store = createComputerOwnedDrafts({ taskRef: row.taskRef, appRef: row.appRef,
        expiresAtMs: row.expiresAtMs, signal: row.controller.signal, now, setTimer, clearTimer,
        getContext: () => ({ active: current(row), taskRef: row.taskRef, appRef: row.appRef,
          policyRevision: row.policyRevision, recipientRevision: row.recipientRevision }),
        verifyScope: () => current(row),
        authorizeCreate: (scope, { signal }) => confirm({ maxSteps: row.maxSteps,
          expiresAtMs: scope.expiresAtMs, taskExpiresAtMs: row.expiresAtMs, mode: row.mode,
          task: row.task, recipient: row.recipient, signal }),
        consumeStep: () => { if (!current(row) || row.steps >= row.maxSteps) return false; row.steps++; return true; },
      });
      if (!row.store) throw Error('unavailable');
      const result = await row.store.create({ requestId: ref() });
      if (!result.ok || !current(row) || !authorized(event, row)) { if (active === row) close('cancelled'); return { ok: false, status: 'cancelled' }; }
      row.draftRef = result.draft.draftRef; row.phase = 'ready'; notify();
      if (saveEnabled) {
        row.authorizer = createComputerOwnedDraftAuthorizer({ taskRef: row.taskRef, appRef: row.appRef, draftRef: row.draftRef,
          expiresAtMs: row.expiresAtMs, signal: row.controller.signal, now, setTimer, clearTimer,
          getContext: () => ({ active: current(row), taskRef: row.taskRef, appRef: row.appRef,
            policyRevision: row.policyRevision, recipientRevision: row.recipientRevision }),
          verifyScope: () => current(row) && row.phase === 'ready',
          readDraft: () => row.store?.preview({ draftRef: row.draftRef }),
          inspectDestination: (filePath, { signal }) => inspectDestination({ filePath, signal,
            expiresAtMs: row.expiresAtMs, current: () => current(row) }),
          confirm: (proposal, { signal }) => confirmSave({ ...proposal, signal }),
        });
        if (!row.authorizer) throw Error('save_unavailable');
      }
      if (writeEnabled) {
        const context = () => ({ active: current(row), taskRef: row.taskRef, appRef: row.appRef,
          policyRevision: row.policyRevision, recipientRevision: row.recipientRevision });
        row.writeAuthorizer = createComputerOwnedDraftAuthorizer({ taskRef: row.taskRef, appRef: row.appRef, draftRef: row.draftRef,
          expiresAtMs: row.expiresAtMs, signal: row.controller.signal, now, setTimer, clearTimer,
          getContext: context, verifyScope: () => current(row), readDraft: () => row.store?.preview({ draftRef: row.draftRef }),
          inspectDestination: (filePath, { signal }) => inspectDestination({ filePath, signal, expiresAtMs: row.expiresAtMs, current: () => current(row) }),
          confirm: () => false }); // Candidate reader only, NEVER issues a check/write grant.
        const writingCurrent = () => current(row) && row.writeGuard?.() === true;
        row.publisher = createComputerOwnedDraftPublisher({ taskRef: row.taskRef, appRef: row.appRef, draftRef: row.draftRef,
          expiresAtMs: row.expiresAtMs, signal: row.controller.signal, now, setTimer, clearTimer,
          getContext: () => ({ ...context(), active: writingCurrent() }), verifyScope: writingCurrent,
          readDraft: () => row.store?.preview({ draftRef: row.draftRef }), inspectDestination,
          confirmWrite: (proposal, { signal }) => confirmWrite({ ...proposal, signal }),
          consumeStep: () => { if (!writingCurrent() || row.steps >= row.maxSteps) return false; row.steps++; return true; },
          write: async args => { pendingWrites++; try { return await write(args); } finally { pendingWrites--; } } });
        if (!row.writeAuthorizer || !row.publisher) throw Error('write_unavailable');
      }
      return { ok: true, ...state(event), draft: row.store.preview({ draftRef: row.draftRef }) };
    } catch { if (active === row) close('cancelled'); return { ok: false, status: 'cancelled' }; }
  }
  function preview(event, raw) {
    const row = active;
    if (!authorized(event, row) || !row || !current(row) || !['ready', 'generating'].includes(row.phase)
        || !exact(raw, ['draftRef']) || raw.draftRef !== row.draftRef) return denied();
    const draft = row.store.preview(raw);
    if (!draft) { close('revoked'); return denied(); }
    return { ok: true, ...state(event), draft };
  }
  function edit(event, raw) {
    const row = active;
    if (!authorized(event, row) || !row || !current(row) || !['ready', 'generating'].includes(row.phase)
        || !exact(raw, ['requestId', 'draftRef', 'expectedVersion', 'text']) || raw.draftRef !== row.draftRef) return denied();
    row.agent?.cancel();
    const result = row.store.editUser(raw);
    if (result.ok) { clearSave(row); notify(); }
    // Metadata only: full content travels solely via start/preview, not broadcasts.
    return result;
  }
  function end(event, raw) {
    if (!authorized(event) || !exact(raw, ['draftRef']) || !active
      || (active.phase === 'creating' ? raw.draftRef !== '' : raw.draftRef !== active.draftRef)) return denied();
    close(); return { ok: true, active: false };
  }
  function invalidate() { epoch = ref(); close('revoked'); }
  async function generate(event, raw) {
    const row = active;
    if (!authorized(event, row) || !row || !current(row) || row.mode !== 'model' || row.phase !== 'ready'
        || row.agent || !exact(raw, ['draftRef']) || raw.draftRef !== row.draftRef || modelPending() || row.saveBusy) return denied();
    const initial = row.store.preview({ draftRef: row.draftRef });
    if (!initial || initial.version !== 0 || initial.text !== '') return { ok: false, status: 'conflict' };
    try {
      if (busy() !== false) return { ok: false, status: 'busy' };
      const context = () => ({ active: current(row), taskRef: row.taskRef, appRef: row.appRef,
        policyRevision: row.policyRevision, recipientRevision: row.recipientRevision });
      row.agent = createComputerOwnedDraftAgent({ taskRef: row.taskRef, appRef: row.appRef, draftRef: row.draftRef,
        recipient: row.recipient, expiresAtMs: row.expiresAtMs, signal: row.controller.signal, now, setTimer, clearTimer,
        getContext: context, verifyScope: () => current(row) && authorized(event, row),
        getRecipient: args => trackedModel(() => getModelRecipient(args)),
        confirmModel: (proposal, args) => trackedModel(() => confirmModel(proposal, args)),
        readDraft: () => row.store?.preview({ draftRef: row.draftRef }), readBudget: () => ({ maxSteps: row.maxSteps, steps: row.steps }),
        appendModel: (request, options) => row.store.appendModel(request, options), callModel: (request, options) => trackedModel(() => callModel(request, options)),
        onMutation: () => { clearSave(row); notify(); }, onStop: reason => { row.generationStatus = reason; notify(); } });
      if (!row.agent) throw Error('model_unavailable');
      clearSave(row); row.phase = 'generating'; row.generationStatus = 'generating'; agents.add(row.agent); notify();
      const result = await row.agent.run({ task: row.task });
      if (current(row) && authorized(event, row)) { row.phase = 'ready'; row.generationStatus = result.status; notify(); }
      return result;
    } catch { row.agent?.cancel(); if (active === row) close('revoked'); return denied(); }
  }
  function stopGeneration(event, raw) {
    const row = active;
    if (!authorized(event, row) || !row || !current(row) || !exact(raw, ['draftRef']) || raw.draftRef !== row.draftRef || !row.agent) return denied();
    row.agent.cancel(); row.generationStatus = 'cancelled'; clearSave(row); notify();
    return { ok: true, settling: modelPending() };
  }
  function clearSave(row) {
    row.saveRevision = (row.saveRevision || 0) + 1; row.saveCandidate = null;
    row.saveAbort?.abort(); row.authorizer?.invalidateCandidate();
    row.writeAuthorizer?.invalidateCandidate();
    if (row.publisher?.getStatus().attempted) row.publisher.revoke();
    if (!['checked', 'saved', 'uncertain'].includes(row.saveState)) row.saveState = 'invalid';
  }
  function saveRow(event, raw, keys) {
    const row = active;
    return authorized(event, row) && row && current(row) && row.phase === 'ready' && exact(raw, keys)
      && raw.draftRef === row.draftRef ? row : null;
  }
  function saveBusy(row) { try { return row.saveBusy || modelPending() || busy() !== false; } catch { return true; } }
  async function selectSave(event, raw, mode = 'check') {
    const row = saveRow(event, raw, ['draftRef', 'expectedVersion']);
    if (!row) return denied();
    const author = mode === 'write' ? row.writeAuthorizer : row.authorizer;
    if (!author || author.getStatus().closed || (mode === 'write' && row.publisher?.getStatus().closed)) return { ok: false, status: 'unavailable' };
    if (saveBusy(row)) return { ok: false, status: 'busy' };
    if (!Number.isSafeInteger(raw.expectedVersion) || raw.expectedVersion !== row.store.readEvidence({ draftRef: row.draftRef })?.version)
      return { ok: false, status: 'conflict' };
    const version = raw.expectedVersion;
    clearSave(row); row.saveMode = mode; row.saveBusy = true; row.saveState = 'picking'; row.saveAbort = new AbortController();
    const revision = row.saveRevision, cancelled = () => row.saveAbort?.abort(); let fence;
    row.controller.signal.addEventListener('abort', cancelled, { once: true });
    try {
      const deadline = Math.min(row.expiresAtMs, now() + 60000);
      fence = createComputerResourceLifecycle({ signal: row.saveAbort.signal, expiresAtMs: deadline, now, setTimer, clearTimer,
        current: () => current(row) && row.saveRevision === revision && authorized(event, row) });
      const picker = mode === 'write' ? selectWriteDestination : selectDestination;
      const filePath = await fence.wait(signal => picker({ signal, expiresAtMs: deadline }));
      if (typeof filePath !== 'string' || !fence.live()) return { ok: false, status: 'cancelled' };
      if (row.store.readEvidence({ draftRef: row.draftRef })?.version !== version) return { ok: false, status: 'conflict' };
      const candidate = await fence.wait(() => author.prepareDestination(filePath));
      const preview = candidate && author.previewCandidate({ saveRef: candidate.saveRef });
      if (!preview || preview.draft.version !== version || !fence.live()) return denied();
      row.saveCandidate = preview; row.saveState = 'review';
      const { parentIdentity: privateParent, ...ownerPreview } = preview;
      return { ok: true, saved: false, ...ownerPreview, ...(mode === 'write' ? { mode: 'write' } : {}) }; // Owner only.
    } catch { return { ok: false, status: 'cancelled' }; }
    finally {
      fence?.dispose(); row.controller.signal.removeEventListener('abort', cancelled); row.saveAbort = null;
      row.saveBusy = false; if (row.saveState === 'picking') clearSave(row);
    }
  }
  async function confirmCheck(event, raw) {
    const row = saveRow(event, raw, ['draftRef', 'saveRef', 'expectedVersion']);
    if (!row) return denied();
    if (saveBusy(row)) return { ok: false, status: 'busy' };
    const preview = row.saveCandidate;
    if (row.saveMode === 'write' || !preview || raw.saveRef !== preview.saveRef || raw.expectedVersion !== preview.draft.version
        || now() >= preview.expiresAtMs) return denied();
    row.saveBusy = true; row.saveState = 'confirming';
    try {
      const grant = await row.authorizer.authorize({ saveRef: preview.saveRef });
      if (!grant || !current(row) || !authorized(event, row) || row.saveCandidate !== preview) return denied();
      const intent = await row.authorizer.take(grant);
      if (!intent || !current(row) || !authorized(event, row) || row.saveCandidate !== preview) return denied();
      // A3b deliberately consumes/discards the private intent. NO executor or
      // retained write grant. A4 WRITE uses the separate publisher/saveFile path.
      row.saveCandidate = null; row.saveState = 'checked';
      return { ok: true, status: 'checked', saved: false };
    } catch { return denied(); }
    finally { row.saveBusy = false; if (row.saveState === 'confirming') clearSave(row); }
  }
  function discardCheck(event, raw) {
    const row = saveRow(event, raw, ['draftRef']); if (!row) return denied();
    clearSave(row); return { ok: true, saved: false };
  }
  async function saveFile(event, raw) {
    const row = saveRow(event, raw, ['draftRef', 'saveRef', 'expectedVersion']);
    if (!row) return denied();
    if (saveBusy(row)) return { ok: false, status: 'busy' };
    const preview = row.saveCandidate;
    if (row.saveMode !== 'write' || !row.publisher || row.publisher.getStatus().closed || !preview
        || preview.saveRef !== raw.saveRef || preview.draft.version !== raw.expectedVersion
        || now() >= preview.expiresAtMs || row.store.readEvidence({ draftRef: row.draftRef })?.version !== raw.expectedVersion) return denied();
    const revision = row.saveRevision;
    row.writeGuard = () => row.saveCandidate === preview && row.saveRevision === revision && authorized(event, row)
      && now() < preview.expiresAtMs && row.phase === 'ready';
    row.saveBusy = true; row.saveState = 'writing';
    try {
      const result = await row.publisher.publish({ filePath: preview.path }, { expiresAtMs: preview.expiresAtMs, parentIdentity: preview.parentIdentity });
      if (result.status === 'saved' && result.saved === true && current(row) && row.writeGuard()) {
        row.saveCandidate = null; row.saveState = 'saved'; lastSaveStatus = 'saved';
        return { ok: true, ...result }; // Receipt metadata only, never an executable grant.
      }
      if (row.publisher.getStatus().issued) {
        row.saveState = 'uncertain'; lastSaveStatus = 'uncertain';
        if (active === row) close('uncertain');
        return { ok: false, status: 'uncertain', saved: false };
      }
      row.saveCandidate = null; row.saveState = 'invalid';
      return { ok: false, status: 'rejected', saved: false };
    } catch {
      if (row.publisher.getStatus().issued) { lastSaveStatus = 'uncertain'; if (active === row) close('uncertain'); }
      return { ok: false, status: row.publisher.getStatus().issued ? 'uncertain' : 'rejected', saved: false };
    } finally { row.writeGuard = null; row.saveBusy = false; }
  }
  function isBusy() { if (active) current(active); return Boolean(active || pendingWrites || modelPending()); }
  return Object.freeze({ start, startModel: (event, raw) => start(event, raw, 'model'), generate, stopGeneration,
    state, preview, edit, end, selectSave, selectWrite: (event, raw) => selectSave(event, raw, 'write'),
    confirmCheck, discardCheck, saveFile, invalidate, isBusy, cancel: close });
}
module.exports = { createComputerOwnedDraftHost };
