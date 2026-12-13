'use strict';
const crypto = require('node:crypto');
const { normalizeDraftEvidence } = require('./computer-draft-authorization');
const { createComputerResourceLifecycle } = require('./computer-resource-lifecycle');
const REF = /^[a-f0-9]{48}$/, HASH = /^[a-f0-9]{64}$/, ID = /^[1-9]\d{0,19}$/;
const STATE = ['taskRef','appRef','policyRevision','recipientRevision','generation','snapshotToken'];
const REQUEST = ['requestId','appRef','generation','snapshotToken'];
const RECEIPT = ['taskRef','appRef','creationRef','rootHandle','processId','editorHandle','documentId','previousDocumentId'];
const INVENTORY = ['kind','rootHandle','processId','processStarted','rootRuntimeId','editorHandle','editorRuntimeId',
  'documentId','bufferId','documents'];
const ROOT = ['kind','rootHandle','processId','processStarted','editorHandle'];
const exact = (v, keys) => Boolean(v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === keys.length && Object.keys(v).every(k => keys.includes(k)));
const same = (a,b,keys) => Boolean(a && b && keys.every(k => a[k] === b[k]));
const validId = v => typeof v === 'string' && ID.test(v) && BigInt(v) <= 0xffffffffffffffffn;
const runtime = v => Array.isArray(v) && v.length > 0 && v.length <= 16
  && v.every(n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647);
const sameRuntime = (a,b) => a.length === b.length && a.every((n,i) => n === b[i]);
function normalizeDraftInventory(raw) {
  if (!exact(raw,INVENTORY) || raw.kind !== 'notepad++-scintilla'
      || !['rootHandle','editorHandle','documentId','bufferId'].every(k => validId(raw[k]))
      || raw.rootHandle === raw.editorHandle || BigInt(raw.rootHandle) > 0x7fffffffffffffffn || BigInt(raw.editorHandle) > 0x7fffffffffffffffn
      || !Number.isInteger(raw.processId) || raw.processId < 1 || raw.processId > 2147483647
      || typeof raw.processStarted !== 'string' || !/^\d{10,20}$/.test(raw.processStarted)
      || !runtime(raw.rootRuntimeId) || !runtime(raw.editorRuntimeId)
      || !Array.isArray(raw.documents) || raw.documents.length < 1 || raw.documents.length > 64
      || !raw.documents.every(d => exact(d,['documentId','bufferId']) && validId(d.documentId) && validId(d.bufferId))
      || new Set(raw.documents.map(d => d.documentId)).size !== raw.documents.length
      || new Set(raw.documents.map(d => d.bufferId)).size !== raw.documents.length
      || !raw.documents.some(d => d.documentId === raw.documentId && d.bufferId === raw.bufferId)) return null;
  return Object.freeze({ ...raw, rootRuntimeId:Object.freeze([...raw.rootRuntimeId]), editorRuntimeId:Object.freeze([...raw.editorRuntimeId]),
    documents:Object.freeze(raw.documents.map(d => Object.freeze({...d})).sort((a,b) => a.documentId < b.documentId ? -1 : a.documentId > b.documentId ? 1 : 0)) });
}
function sameRoot(a,b) {
  return same(a,b,ROOT) && sameRuntime(a.rootRuntimeId,b.rootRuntimeId) && sameRuntime(a.editorRuntimeId,b.editorRuntimeId);
}
function sameInventory(a,b) {
  return Boolean(a && b && sameRoot(a,b) && same(a,b,['documentId','bufferId'])
    && a.documents.length === b.documents.length && a.documents.every((d,i) => same(d,b.documents[i],['documentId','bufferId'])));
}

// Private, bounded transaction coordinator; NO production caller/default native
// adapter. Inventory deltas/blank buffers are NOT creation provenance. The main
// host must implement proveCreation for its exact issued transaction, and
// verifyAnonymous for the application's real anonymous-buffer identity. A fake
// adapter passing these contracts does not prove real OS/application ownership.
function createComputerDraftTransaction({ taskRef, appRef, expiresAtMs, signal, getContext, verifyScope, readInventory,
  authorizeCreate, consumeStep, createDraft, proveCreation, verifyAnonymous, readCreatedDraft,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (![taskRef,appRef].every(v => typeof v === 'string' && REF.test(v))
      || !signal || typeof signal.addEventListener !== 'function' || signal.aborted
      || ![getContext,verifyScope,readInventory,authorizeCreate,consumeStep,createDraft,proveCreation,verifyAnonymous,readCreatedDraft,
        now,setTimer,clearTimer].every(fn => typeof fn === 'function')
      || !Number.isFinite(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now()+600000) return null;
  let lifetime, baseline, closed = false, busy = false, attempted = false, issued = false;
  let phase = 'idle', receipt = null, ownedInventory = null, provenance = null;
  function close(reason = 'revoked') {
    if (closed) return;
    closed = true; phase = phase === 'creating' && issued ? 'uncertain' : reason;
    receipt = ownedInventory = provenance = null;
    lifetime?.signal.removeEventListener('abort', onEnd); lifetime?.dispose();
  }
  const onEnd = () => close();
  function context() {
    try {
      if (closed) return null;
      if (signal.aborted || now() >= expiresAtMs) { close(); return null; }
      const v = getContext();
      if (v?.active !== true || v.taskRef !== taskRef || v.appRef !== appRef
          || ![v.policyRevision,v.snapshotToken].every(x => typeof x === 'string' && REF.test(x))
          || typeof v.recipientRevision !== 'string' || !HASH.test(v.recipientRevision)
          || !Number.isSafeInteger(v.generation) || v.generation < 0
          || (baseline && !same(v,baseline,['policyRevision','recipientRevision']))) { close(); return null; }
      return Object.freeze(Object.fromEntries(STATE.map(k => [k,v[k]])));
    } catch { close(); return null; }
  }
  baseline = context(); if (!baseline) return null;
  try {
    lifetime = createComputerResourceLifecycle({ signal, expiresAtMs, current:() => context() !== null, now,setTimer,clearTimer });
    lifetime.signal.addEventListener('abort',onEnd,{once:true});
    if (!lifetime.live()) { close(); return null; }
  } catch { close(); return null; }
  function operation(state, external, limit = 8000, parentDeadline = expiresAtMs) {
    const deadline = Math.min(expiresAtMs,parentDeadline,now()+limit);
    const f = createComputerResourceLifecycle({ signal:lifetime.signal, expiresAtMs:deadline,
      current:() => same(context(),state,STATE), now,setTimer,clearTimer });
    const stop = () => f.dispose();
    external?.addEventListener('abort',stop,{once:true}); if (external?.aborted) stop();
    return { f, expiresAtMs:deadline, dispose:() => { external?.removeEventListener('abort',stop); f.dispose(); } };
  }
  const failure = status => Object.freeze({ok:false,status});
  const failed = () => failure(issued ? 'uncertain' : signal.aborted || closed ? 'cancelled' : 'denied');
  async function scope(state,f) {
    if (await f.wait(child => verifyScope(state,{signal:child})) !== true) throw Error('scope_denied');
  }
  async function inventory(state,f) {
    await scope(state,f);
    const v = normalizeDraftInventory(await f.wait(child => readInventory(state,{signal:child})));
    if (!v) throw Error('inventory_unverified'); return v;
  }
  async function checkOwned(candidate,pinnedInventory,proof,state,f) {
    const before = await inventory(state,f);
    if (!sameInventory(before,pinnedInventory)) throw Error('draft_identity_changed');
    if (await f.wait(child => verifyAnonymous(proof,{signal:child,creation:candidate})) !== true) throw Error('anonymous_unverified');
    const after = await inventory(state,f);
    if (!sameInventory(after,pinnedInventory)) throw Error('draft_identity_changed');
    return f.live();
  }
  async function create(raw) {
    if (busy) return failure('busy');
    if (closed || attempted) return failure('denied');
    const state = context();
    if (!state || !exact(raw,REQUEST) || typeof raw.requestId !== 'string' || !REF.test(raw.requestId)
        || !same(raw,state,['appRef','generation','snapshotToken'])) return failure('denied');
    const request = Object.freeze({...raw});
    attempted = true; busy = true; phase = 'creating';
    let preparation, execution;
    try {
      // Local consent gets a fixed 60-second preparation window. Native issue
      // and all post-checks get their own fixed 8-second deadline, never renewed
      // by data/phase progress, and always inside the original task deadline.
      preparation = operation(state,undefined,60000); let f = preparation.f;
      const before = await inventory(state,f);
      if (before.documents.length >= 64) throw Error('inventory_limit');
      const detail = Object.freeze({operation:'create-new-text',request,context:state,before,expiresAtMs:preparation.expiresAtMs});
      if (await f.wait(child => authorizeCreate(detail,{signal:child})) !== true) throw Error('create_denied');
      if (!sameInventory(await inventory(state,f),before)) throw Error('inventory_changed');
      if (await f.wait(child => consumeStep(state,{signal:child})) !== true) throw Error('budget_denied');
      if (!sameInventory(await inventory(state,f),before)) throw Error('inventory_changed');
      execution = operation(state,preparation.f.signal,8000,preparation.expiresAtMs); f = execution.f;
      const operationRef = crypto.randomBytes(24).toString('hex');
      const command = Object.freeze({operation:'create-new-text',operationRef,request,context:state,before,expiresAtMs:execution.expiresAtMs});
      const result = await f.wait(child => {
        // Burn the transaction BEFORE entering the native dependency. A thrown
        // or cancelled callback after this point cannot prove zero input.
        issued = true; return createDraft(command,{signal:child});
      });
      const keys = ['ok','operationRef','rootHandle','processId','editorHandle','documentId','bufferId'];
      if (!exact(result,keys) || result.ok !== true || result.operationRef !== operationRef
          || !same(result,before,['rootHandle','processId','editorHandle']) || !validId(result.documentId) || !validId(result.bufferId)
          || before.documents.some(d => d.documentId === result.documentId || d.bufferId === result.bufferId)) throw Error('creation_unverified');
      const nativeResult = Object.freeze({...result});
      const after = await inventory(state,f);
      if (!sameRoot(after,before) || after.documents.length !== before.documents.length+1
          || !same(after,nativeResult,['documentId','bufferId'])
          || !before.documents.every(d => after.documents.some(n => same(n,d,['documentId','bufferId'])))) throw Error('creation_unverified');
      const proof = Object.freeze({operationRef,before,after,result:nativeResult,context:state});
      if (await f.wait(child => proveCreation(proof,{signal:child})) !== true) throw Error('provenance_unverified');
      const candidate = Object.freeze({taskRef,appRef,creationRef:crypto.randomBytes(24).toString('hex'),
        rootHandle:after.rootHandle,processId:after.processId,editorHandle:after.editorHandle,documentId:after.documentId,
        previousDocumentId:before.documentId});
      const pendingVerify = async (value,{signal:readSignal} = {}) => {
        if (!exact(value,RECEIPT) || !same(value,candidate,RECEIPT) || readSignal?.aborted || !f.live()) return false;
        try { return await checkOwned(candidate,after,proof,state,f) && !readSignal?.aborted; } catch { return false; }
      };
      if (!await pendingVerify(candidate)) throw Error('draft_unverified');
      const draft = normalizeDraftEvidence(await f.wait(child => readCreatedDraft(candidate,{signal:child,
        expiresAtMs:execution.expiresAtMs,verifyCreation:pendingVerify})));
      if (!draft || !same(draft,candidate,['rootHandle','processId','editorHandle','documentId'])
          || draft.modified !== false || draft.utf8Bytes !== 0 || draft.utf16Length !== 0) throw Error('draft_not_blank');
      if (!await pendingVerify(candidate)) throw Error('draft_unverified');
      if (!f.live()) throw Error('cancelled');
      receipt = candidate; ownedInventory = after; provenance = proof; phase = 'created';
      return Object.freeze({ok:true,creation:receipt}); // Private main ONLY, never renderer/model JSON.
    } catch {
      const result = failed(); close(issued?'uncertain':signal.aborted?'cancelled':'denied'); return result;
    } finally { execution?.dispose(); preparation?.dispose(); busy = false; }
  }
  async function verifyCreation(raw,{signal:external} = {}) {
    if (busy || closed || phase !== 'created' || !exact(raw,RECEIPT) || !same(raw,receipt,RECEIPT)
        || (external && typeof external.addEventListener !== 'function') || external?.aborted) return false;
    const state = context(); if (!state) return false;
    const candidate = receipt, pinnedInventory = ownedInventory, proof = provenance;
    busy = true; let op;
    try {
      op = operation(state,external);
      if (!await checkOwned(candidate,pinnedInventory,proof,state,op.f)) throw Error('draft_invalid');
      return op.f.live() && receipt === candidate;
    } catch { close(); return false; }
    finally { op?.dispose(); busy = false; }
  }
  function getStatus() {
    context(); return Object.freeze({state:phase,issued,hasReceipt:receipt !== null});
  }
  return Object.freeze({create,verifyCreation,revoke:() => close(),getStatus});
}
module.exports = {normalizeDraftInventory,createComputerDraftTransaction};
