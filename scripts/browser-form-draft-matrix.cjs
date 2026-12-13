'use strict';
// Real installed headless Edge, synthetic documents/transport only. Any DOM
// mutation is fixed fixture code operating on this script's own synthetic page.
const assert = require('node:assert/strict');
const { fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { createWebRequestAuthorizer } = require('../desktop/computer-web-request-scope');
const { createWebFormDraftAuthorizer } = require('../desktop/computer-web-form-draft');
const { createSemanticNavigationBrowser } = require('../desktop/computer-web-navigation');
const { waitForOwnedBrowserExit } = require('./browser-cleanup-fixture.cjs');
async function main(args) {
  assert.deepEqual(args, ['--authorized-offline-fixture']);
  let page, html, requests = 0, offset = 0, originalError;
  const now = () => Date.now() + offset;
  const binding = createWebRuntimeBinding({ baseline: { ...fixedPersonalBaseline('edge') }, mode: 'personal-test', browserVisibility: 'background', current: () => true });
  const driver = { status: binding.status, isBusy: binding.isBusy, launch: async (...fields) => {
    const browser = await binding.launch(...fields);
    return { ...browser, newContext: async options => {
      const context = await browser.newContext(options), newPage = context.newPage.bind(context);
      context.newPage = async () => { page = await newPage(); return page; }; return context;
    } };
  } };
  const manager = createSemanticNavigationBrowser({ driver, now, current: () => true,
    transportDependencies: { resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}), resolveHost: async () => [{ address: '1.1.1.1', family: 4 }],
      openResponse: async () => { requests++; const body = Buffer.from('<!doctype html><meta charset="utf-8">' + html);
        return { statusCode: 200, responseHeaders: { 'content-type': ['text/html; charset=utf-8'], 'content-length': [String(body.length)] },
          body: { async *[Symbol.asyncIterator]() { yield body; } }, complete: () => true, close() {} };
      } } });
  const scenarios = [
    ['grouped', '<fieldset><legend>联系人</legend><label>姓名<input value="private-old-first"></label></fieldset><fieldset><legend>备用联系人</legend><label>姓名<input value="private-old-second"></label></fieldset>'],
    ['duplicate', '<label>标题<input></label><label>标题<input></label>'],
    ['readonly', '<label>标题<input readonly value="private-old"></label>'],
    ['empty', '<p>合成只读页面，没有输入框</p>'],
    ['replacement', '<label>标题<input value="private-old"></label>'],
    ['expiry', '<label>标题<input value="private-old"></label>'],
  ];
  const results = [];
  try {
    for (const [index, [name, documentHTML]] of scenarios.entries()) {
      html = documentHTML; offset = 0;
      const network = await createWebRequestAuthorizer({ browserVisibility: 'background', now, current: () => true, confirm: async () => true }).authorize({
        requestId: (index + 1).toString(16).padStart(48, '0'), task: 'Synthetic offline draft matrix', url: 'https://example.com/', search: null,
        maxSteps: 10, maxDurationSeconds: 60, expiresAtMs: now() + 60000 });
      const draft = await createWebFormDraftAuthorizer({ now, current: () => true, confirm: async () => true }).authorize(network);
      const session = await manager.prepare(network, { draftScope: draft }); assert.ok(session, name + ': prepare');
      try {
        assert.equal((await session.navigate({ mode: 'navigate', url: 'https://example.com/' })).ok, true);
        let snapshot = await session.observeDraft(); assert.doesNotMatch(JSON.stringify(snapshot), /private-old/);
        if (['duplicate', 'readonly', 'empty'].includes(name)) {
          assert.equal(snapshot.ok, false);
          assert.equal(snapshot.code, name === 'duplicate' ? 'draft_fields_ambiguous' : 'draft_no_writable_fields');
        } else {
          assert.equal(snapshot.ok, true); assert.equal(manager.diagnostics().retainedHandles, name === 'grouped' ? 2 : 1);
          if (name === 'grouped') {
            assert.deepEqual(snapshot.elements.map(row => row.name), ['联系人 / 姓名', '备用联系人 / 姓名']);
            for (let ref = 1; ref <= 2; ref++) {
              if (ref === 2) snapshot = await session.observeDraft();
              const result = await session.fillDraft({ snapshotRef: snapshot.snapshotRef, ref, text: 'Synthetic name ' + ref });
              assert.equal(result.ok, true); assert.equal(result.submitted, false); assert.equal(result.goalVerified, false);
            }
          } else {
            if (name === 'replacement') await page.evaluate(() => { const old = document.querySelector('input'); old.replaceWith(old.cloneNode(true)); });
            else offset = 60001;
            const result = await session.fillDraft({ snapshotRef: snapshot.snapshotRef, ref: 1, text: 'must-not-write' });
            assert.equal(result.ok, false); assert.equal(result.uncertain === true, false);
          }
        }
      } finally {
        const closeStart = performance.now(), closed = await session.close();
        process.stdout.write(JSON.stringify({ event: 'cleanup-response', scenario: name, elapsedMs: Math.round(performance.now() - closeStart),
          ok: closed.ok, pending: closed.pending === true, stage: manager.diagnostics().cleanupStage }) + '\n');
        if (closed.pending) {
          // Verified wait on this manager's known original browser.close only.
          // No task/action is retried or extended, and no successor is launched.
          await waitForOwnedBrowserExit(manager);
        } else assert.equal(closed.ok, true, JSON.stringify(manager.diagnostics()));
        network.revoke(); draft.revoke(); offset = 0;
      }
      assert.equal(manager.diagnostics().retainedHandles, 0); assert.equal(binding.isBusy(), false);
      const scenario = { scenario: name, passed: true, handlesReleased: true };
      results.push(scenario); process.stdout.write(JSON.stringify({ event: 'scenario-settled', ...scenario }) + '\n');
    }
    assert.equal(requests, scenarios.length);
    return { status: 'passed', engine: 'installed Edge headless', scenarios: results, syntheticRequests: requests,
      verifiedDraftWrites: 2, realSiteRequests: 0, realModelCalls: 0, desktopInputs: 0,
      boundary: 'Synthetic DOM/task-expiry matrix; no live website, installed build, load-stability or real-model acceptance.' };
  } catch (error) { originalError = error; throw error; }
  finally { const closed = await manager.dispose(); if (!closed.ok && !originalError) throw Error('matrix_cleanup_failed'); }
}
if (require.main === module) main(process.argv.slice(2)).then(value => process.stdout.write(JSON.stringify(value) + '\n'),
  error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
module.exports = { main };
