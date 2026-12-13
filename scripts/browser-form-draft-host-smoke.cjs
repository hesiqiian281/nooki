'use strict';
// Real reviewed SDK and installed headless Edge, real host/coordinator; fake
// private backend/model events and synthetic HTML transport. No real site/model.
const assert = require('node:assert/strict');
const { fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { createWebTaskHost } = require('../desktop/computer-web-task-host');
const { createWebCoordinator } = require('../desktop/computer-web-coordinator');
const { resolveComputerIntent } = require('../desktop/computer-intent-router');
const { normalize } = require('../ui/computer-public-plan-ui');
const { waitForOwnedBrowserExit } = require('./browser-cleanup-fixture.cjs');
const token = n => n.toString(16).padStart(48, '0');
const response = raw => {
  const bytes = Buffer.from(JSON.stringify(raw)); let done = false;
  return { status: 200, body: { getReader: () => ({ read: async () => done ? { done: true } : (done = true, { done: false, value: bytes }), cancel: async () => {} }) } };
};
async function main(args) {
  assert.deepEqual(args, ['--authorized-offline-fixture']);
  const task = '在独立受控浏览器制作本地表单草稿 https://example.com/ 标题填写合成内容';
  const intent = resolveComputerIntent(task); assert.equal(intent.formDraft, true);
  const recipient = { configured: true, recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64) };
  let initial, observed, filled, event = 0, requests = 0, submits = 0, originalError;
  const plan = { goal: task, route: 'browser-semantic', planRevision: 1, missingInformation: [], nextDecision: 'act', subgoals: [
    { id: 'load', title: '取得副本', tool: 'web_navigate', successCriteria: 'document_loaded' },
    { id: 'fields', title: '观察字段', tool: 'web_observe_draft', successCriteria: 'draft_fields_observed' },
    { id: 'fill', title: '填写草稿', tool: 'web_fill_draft', successCriteria: 'local_draft_filled' },
  ] };
  const coordination = () => ({ version: 1, outcome: 'partial', goalVerified: false, plan,
    facts: [initial, observed, filled].filter(Boolean).map(packet => packet.hostReceipt),
    subgoals: plan.subgoals.map((row, index) => ({ id: row.id, evidenceRefs: [initial, observed, filled][index] ? [[initial, observed, filled][index].hostReceipt.ref] : [] })) });
  const coordinator = createWebCoordinator({ getBackend: () => ({ origin: 'http://127.0.0.1:18181', token: 'synthetic-fixture-token', epoch: 'offline-form-fixture' }),
    fetchImpl: async (url, options) => {
      const operation = url.split('/').at(-1), body = options.body && JSON.parse(options.body);
      if (operation === 'recipient') return response({ ok: true, recipient });
      if (operation === 'start') { assert.equal(body.formDraft, true); initial = body.initial; return response({ ok: true }); }
      if (operation === 'respond') {
        if (body.result.tool === 'web_observe_draft') observed = body.result;
        if (body.result.tool === 'web_fill_draft') filled = body.result;
        return response({ ok: true });
      }
      if (operation === 'next') {
        const n = event++;
        if (n === 6) return response({ ok: true, known: true, settling: false, event: null, result: { ok: true, coordination: coordination() } });
        const base = { requestId: token(10 + n), generation: 1, thinking: '合成公开步骤' };
        const next = n === 0 || n === 5 ? { ...base, kind: 'progress', sequence: n === 0 ? 1 : 2, tool: '', args: { coordination: coordination() } }
          : n === 1 || n === 3 ? { ...base, kind: 'permit', sequence: n === 1 ? 1 : 2, tool: '', args: {} }
            : { ...base, kind: 'tool', sequence: n === 2 ? 2 : 3, tool: n === 2 ? 'web_observe_draft' : 'web_fill_draft',
              args: n === 2 ? {} : { snapshotRef: observed.snapshotRef, ref: observed.elements[0].ref, text: '合成草稿🐳' } };
        return response({ ok: true, known: true, settling: true, event: next, result: null });
      }
      throw Error('unexpected_fixture_operation');
    } });
  const driver = createWebRuntimeBinding({ baseline: { ...fixedPersonalBaseline('edge') }, mode: 'personal-test',
    browserVisibility: 'background', current: () => true });
  const proposals = [], views = [];
  const host = createWebTaskHost({ driver, coordinator, current: () => true, browserVisibility: 'background',
    confirm: async p => { proposals.push(p.operation); return true; }, confirmDraft: async p => { proposals.push(p.operation); return true; },
    confirmModel: async p => { assert.equal(p.formDraft, true); proposals.push(p.operation); return true; },
    publishView: view => { views.push(view); },
    transportDependencies: { resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
      resolveHost: async () => [{ address: '1.1.1.1', family: 4 }], openResponse: async request => {
        requests++; if (request?.method === 'POST') submits++;
        const body = Buffer.from('<!doctype html><meta charset="utf-8"><label>标题<input value="private-existing-value"></label>');
        return { statusCode: 200, responseHeaders: { 'content-type': ['text/html; charset=utf-8'], 'content-length': [String(body.length)] },
          body: { async *[Symbol.asyncIterator]() { yield body; } }, complete: () => true, close() {} };
      } } });
  try {
    const result = await host.run({ requestId: token(1), url: intent.url, formDraft: true, expiresAtMs: Date.now() + 60000,
      request: { protocolVersion: 2, mode: 'operate', task, maxSteps: 10, maxDurationSeconds: 60 } });
    const exitPending = result.code === 'browser_cleanup_pending';
    if (exitPending) {
      assert.equal(result.ok, false); assert.equal(views.at(-1), null); assert.equal(host.isBusy(), true);
      await waitForOwnedBrowserExit(host);
      assert.equal(host.publicState()?.phase, 'stopped'); assert.equal(host.publicState()?.draft, undefined);
    } else { assert.equal(result.ok, true, JSON.stringify(result)); assert.match(result.text, /未同步网站、未提交/); }
    assert.equal(filled.draft.textUnits, '合成草稿🐳'.length); assert.equal(filled.hostReceipt.kind, 'local_draft_filled');
    assert(views.some(view => view?.draft?.rows?.[0]?.text === '合成草稿🐳'));
    if (!exitPending) assert.ok(views.at(-1), JSON.stringify(host.diagnostics()));
    for (const view of views) if (view) assert.ok(normalize(view), JSON.stringify(view));
    if (!exitPending) assert.equal(views.at(-1).draft.rows[0].text, '合成草稿🐳');
    assert.equal(host.isBusy(), false);
    assert.doesNotMatch(JSON.stringify([views, result, observed, filled]), /private-existing-value|selector|documentId|pageId/);
    assert.deepEqual(proposals, ['web-document-requests', 'web-local-form-draft', 'web-semantic-model-upload']);
    assert.equal(requests, 1); assert.equal(submits, 0); host.cancel(); assert.equal(host.publicState(), null);
    return { status: 'passed', engine: 'installed Edge headless', hostCoordinatorAndRuntime: true,
      syntheticDocumentRequests: requests, verifiedDraftWrites: 1, rendererViewValidated: true, cleanupSettled: true,
      taskOutcome: exitPending ? 'browser_cleanup_pending' : 'partial', noResultResurrection: true,
      realModelCalls: 0, realSiteRequests: 0, desktopInputs: 0,
      boundary: 'Backend/model events are synthetic; not live-model/site/installed-build acceptance.' };
  } catch (error) { originalError = error; throw error; }
  finally { const closed = await host.dispose(); if (!closed.ok && !originalError) throw Error('host_cleanup_failed'); }
}
if (require.main === module) main(process.argv.slice(2)).then(value => process.stdout.write(JSON.stringify(value) + '\n'),
  error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
module.exports = { main };
