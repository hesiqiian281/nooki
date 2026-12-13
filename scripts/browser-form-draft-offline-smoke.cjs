'use strict';
// Reviewed SDK + installed headless Edge, synthetic document/transport only.
// No real DNS/site/model/profile, window capture, or native desktop input.
const assert = require('node:assert/strict');
const { fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { createWebRequestAuthorizer } = require('../desktop/computer-web-request-scope');
const { createWebFormDraftAuthorizer } = require('../desktop/computer-web-form-draft');
const { createSemanticNavigationBrowser } = require('../desktop/computer-web-navigation');
const { waitForOwnedBrowserExit } = require('./browser-cleanup-fixture.cjs');

async function main(args) {
  assert.deepEqual(args, ['--authorized-offline-fixture']);
  const driver = createWebRuntimeBinding({ baseline: { ...fixedPersonalBaseline('edge') },
    mode: 'personal-test', browserVisibility: 'background', current: () => true });
  let requests = 0, originalError, session, network, draft;
  const manager = createSemanticNavigationBrowser({ driver, current: () => true,
    transportDependencies: { resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
      resolveHost: async () => [{ address: '1.1.1.1', family: 4 }],
      openResponse: async () => {
        requests++;
        const body = Buffer.from('<!doctype html><meta charset="utf-8"><title>Synthetic form</title>'
          + '<main><form action="https://example.com/submit" method="post">'
          + '<label>Draft title<input name="title" autocomplete="off" value="fixture-existing-value"></label>'
          + '<label>Draft notes<textarea name="notes" autocomplete="off">fixture-existing-notes</textarea></label>'
          + '<button type="submit">Submit</button></form></main>'
          + '<script>fetch("https://example.com/autosave",{method:"POST",body:"script-must-not-run"})</script>');
        return { statusCode: 200, responseHeaders: { 'content-type': ['text/html; charset=utf-8'], 'content-length': [String(body.length)] },
          body: { async *[Symbol.asyncIterator]() { yield body; } }, complete: () => true, close() {} };
      } } });
  try {
    network = await createWebRequestAuthorizer({ browserVisibility: 'background', current: () => true,
      confirm: async p => { assert.equal(p.visibleBrowser, false); assert.equal(p.input, false); return true; } }).authorize({
      requestId: 'f'.repeat(48), task: 'Synthetic local form draft, no submit', url: 'https://example.com/', search: null,
      maxSteps: 10, maxDurationSeconds: 60, expiresAtMs: Date.now() + 60000 });
    draft = await createWebFormDraftAuthorizer({ current: () => true, confirm: async p => {
      assert.equal(p.localDraftOnly, true); assert.equal(p.networkWrites, false); assert.equal(p.submit, false);
      assert.equal(p.pageScripts, false); assert.equal(p.existingFieldValues, false); return true;
    } }).authorize(network);
    assert.ok(draft);
    session = await manager.prepare(network, { draftScope: draft }); assert.ok(session, 'reviewed runtime must prepare');
    assert.equal((await session.navigate({ mode: 'navigate', url: 'https://example.com/' })).ok, true);
    const start = performance.now();
    const cases = [['Draft title', 'Synthetic title 🐳'], ['Draft notes', 'Line one\nLine two'], ['Draft title', '']];
    for (const [label, text] of cases) {
      const snapshot = await session.observeDraft(); assert.equal(snapshot.ok, true);
      assert.doesNotMatch(JSON.stringify(snapshot), /fixture-existing|identity|selector|handle/);
      const field = snapshot.elements.find(row => row.name === label); assert.ok(field?.actionAvailable);
      const result = await session.fillDraft({ snapshotRef: snapshot.snapshotRef, ref: field.ref, text });
      assert.equal(result.ok, true); assert.equal(result.status, 'draft_filled'); assert.equal(result.textUnits, text.length);
      assert.equal(result.localDraftOnly, true); assert.equal(result.networkWrites, false);
      assert.equal(result.submitted, false); assert.equal(result.goalVerified, false);
      assert.doesNotMatch(JSON.stringify(result), /fixture-existing|Synthetic title|Line one/);
    }
    assert.equal(requests, 1);
    const closed = await session.close();
    if (closed.pending) await waitForOwnedBrowserExit(manager);
    else assert.equal(closed.ok, true, JSON.stringify(manager.diagnostics()));
    assert.equal(driver.isBusy(), false); assert.equal(manager.diagnostics().reason, 'ready');
    return { status: 'passed', engine: 'installed Edge headless', syntheticDocumentRequests: requests,
      verifiedDraftWrites: cases.length, durationMs: Math.round(performance.now() - start), cleanupSettled: true,
      realSiteRequests: 0, realModelCalls: 0, desktopInputs: 0, distributionApproved: false,
      boundary: 'Local offline DOM draft only; no site synchronization, submit, model or chat/UI acceptance.' };
  } catch (error) { originalError = error; throw error; }
  finally {
    const closed = await manager.dispose(); draft?.revoke(); network?.revoke();
    if (!closed.ok && !originalError) throw Error('manager_cleanup_failed');
  }
}
if (require.main === module) main(process.argv.slice(2)).then(value => process.stdout.write(JSON.stringify(value) + '\n'),
  error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
module.exports = { main };
