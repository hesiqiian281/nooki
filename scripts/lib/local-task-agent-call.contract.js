'use strict';
const crypto = require('node:crypto');
const { createLocalTaskScope, createLocalTaskRequest } = require('../../desktop/local-task-scope.contract');
const { MAX_BYTES } = require('../../desktop/local-task-host-read.contract');
const parent = require('./local-task-parent-binding.contract');
const { exact, portOptions, CONTRACT_CODES, fault, errorCode } = require('./local-task-agent-policy.contract');
const DEFAULTS = { createScope: createLocalTaskScope, setTimer: setTimeout, clearTimer: clearTimeout };
function verified(result, requestId) {
  if (!exact(result, ['ok', 'code', 'evidence', 'output', 'remainingCalls']) || result.ok !== true
      || result.code !== 'completed' || result.remainingCalls !== 0
      || !exact(result.evidence, ['kind', 'reference']) || result.evidence.kind !== 'host-observation'
      || result.evidence.reference !== requestId || !exact(result.output, ['bytes', 'sha256', 'dev', 'ino', 'mtimeMs'])) return null;
  const v = result.output;
  if (typeof v.bytes !== 'string' || !v.bytes.isWellFormed() || Buffer.byteLength(v.bytes, 'utf8') > MAX_BYTES
      || typeof v.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(v.sha256)
      || crypto.createHash('sha256').update(v.bytes, 'utf8').digest('hex') !== v.sha256
      || !['dev', 'ino', 'mtimeMs'].every(k => typeof v[k] === 'number' && Number.isFinite(v[k]))) return null;
  return Buffer.byteLength(v.bytes, 'utf8');
}
function build(binding, ports) {
  parent.parentStatus(binding); let started = false, pending = false;
  return Object.freeze({
    status: () => Object.freeze({ started, pending }),
    async run(intent = { capability: 'local_read', arguments: {} }) {
      if (started) return Object.freeze({ code: 'already_used', hostRead: 'not_dispatched', stepConsumed: false });
      started = true; pending = true;
      let ticket = null, scope = null, timer = null, off = null, claim = null;
      let code = 'arguments_invalid', contractCode = null, hostRead = 'not_dispatched', scopeCleanup = true, bytes = null;
      let published = null;
      try {
        if (!exact(intent, ['capability', 'arguments']) || intent.capability !== 'local_read' || !exact(intent.arguments, [])) throw fault('arguments_invalid');
        ticket = parent.reserveLocalRead(binding); claim = parent.claimLocalRead(binding, ticket);
        off = parent.subscribeParent(binding, () => scope?.cancel());
        timer = ports.setTimer(() => parent.revokeParent(binding, 'expired'),
          Math.max(1, Math.ceil(Math.min(parent.parentRemaining(binding), claim.expiresAtMs - claim.now()))));
        scope = ports.createScope({ rootVersion: 'fixed-fixture-v1', recipientVersion: 'local-agent-metadata-v1',
          now: claim.now, expiresAtMs: claim.expiresAtMs, callBudget: 1 });
        if (ports.beforeHost) await ports.beforeHost();
        parent.guardLocalRead(binding, ticket);
        hostRead = 'may_have_read';
        const result = await scope.dispatch(createLocalTaskRequest(scope, { requestId: claim.requestId, capability: 'local_read', arguments: {} }));
        parent.parentRemaining(binding);
        const descriptor = result && Object.getOwnPropertyDescriptor(result, 'code');
        contractCode = descriptor && Object.hasOwn(descriptor, 'value') && CONTRACT_CODES.includes(descriptor.value) ? descriptor.value : null;
        bytes = verified(result, claim.requestId);
        code = bytes !== null ? 'completed' : contractCode && contractCode !== 'completed' ? contractCode : 'result_invalid';
        parent.recordReadResult(binding, ticket, code);
        if (bytes !== null) hostRead = 'read_verified';
        if (ports.beforePublish) await ports.beforePublish();
        parent.parentRemaining(binding);
      } catch (error) { code = errorCode(error); }
      finally {
        if (timer !== null) { try { ports.clearTimer(timer); } catch { scopeCleanup = false; } }
        try { scope?.close(); } catch { scopeCleanup = false; }
        try { off?.(); } catch { scopeCleanup = false; }
        if (ticket) parent.finishLocalRead(binding, ticket, scopeCleanup);
        if (!scopeCleanup) code = 'cleanup_failed';
        if (code === 'completed') {
          try { published = parent.publishReadMetadata(binding, ticket, bytes); }
          catch (error) { code = errorCode(error); }
        }
        pending = false;
      }
      const p = parent.parentStatus(binding);
      return Object.freeze({ code, contractCode, hostRead, stepConsumed: p.localSteps === 1,
        audit: p.audit, cleanup: scopeCleanup ? 'scope_complete' : 'failed', modelDelivery: 'not_sent',
        ...(published ? { projection: published.projection, view: published.view } : {}) });
    },
  });
}
function createLocalAgentCall(binding) { if (arguments.length !== 1) throw fault('parent_invalid'); return build(binding, DEFAULTS); }
function createLocalAgentCallForTest(binding, ports = {}) {
  if (!portOptions(ports, [...Object.keys(DEFAULTS), 'beforeHost', 'beforePublish'])) throw fault('parent_invalid');
  return build(binding, { ...DEFAULTS, ...ports });
}
module.exports = { createLocalAgentCall, createLocalAgentCallForTest };
