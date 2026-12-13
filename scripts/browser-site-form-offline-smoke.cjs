'use strict';
// Installed Edge + OWNED synthetic documents. No real DNS/HTTP/model, desktop
// window scan/input, personal profile or actual site submit. Confirmation/send
// are explicitly test substitutes; the DOM input and form reader are real.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
const { ARGS } = require('../desktop/computer-web-runtime-loader');
const { createWebRequestAuthorizer } = require('../desktop/computer-web-request-scope');
const { createWebSiteAuthorizer, takeWebSiteHttpTicket } = require('../desktop/computer-web-site-scope');
const { createWebSiteTransport, attachWebSiteRelay, siteContextOptions } = require('../desktop/computer-web-site-relay');
const { createSiteInputScope, createSiteInputSession } = require('../desktop/computer-web-site-input');
const { describeDraftField } = require('../desktop/computer-web-form-draft');
const { createSiteFormReader } = require('../desktop/computer-web-site-form');
const { createSiteTransactionSession } = require('../desktop/computer-web-site-transaction');
const { createPageCreationLease } = require('../desktop/computer-browser-page-creation');
const root = 'https://example.com/';
const modes = ['normal', 'declined', 'changed-confirm', 'hidden', 'unknown-old', 'replacement', 'changed-action', 'disabled-fieldset', 'named-submitter', 'reparented', 'invalid-constraint'];
async function scenario(mode, overrides = {}) {
  const driver = createWebRuntimeBinding({ baseline: { ...fixedPersonalBaseline('edge') }, mode: 'personal-test',
    browserVisibility: 'background', current: () => true });
  const network = await createWebRequestAuthorizer({ confirm: async () => true, current: () => true, browserVisibility: 'background' })
    .authorize({ requestId: crypto.randomBytes(24).toString('hex'), task: 'Owned G2 form source ' + mode,
      url: root, search: null, maxSteps: 10, maxDurationSeconds: 60, expiresAtMs: Date.now() + 60000 });
  const scope = await createWebSiteAuthorizer({ confirm: async () => true, current: () => true })
    .authorize({ networkScope: network, resources: [{ url: root, type: 'document' }], automaticAssets: 'same-origin-bootstrap-v1', ordinaryInput: true });
  let requests = 0, confirms = 0, syntheticSends = 0, browser, context, lease, relay, input, reader, rootHandle, transaction, sender;
  const transport = createWebSiteTransport({ scope, resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
    resolveHost: async () => [{ address: '1.1.1.1', family: 4 }], openResponse: async args => {
      assert.equal(takeWebSiteHttpTicket(args.ticket, args.url), root); requests++;
      const body = '<!doctype html><meta charset=utf-8><title>Owned G2 form</title><form id=owned action=/records method=post>'
        + '<fieldset id=group><legend>Contact</legend><label>Title<input id=title name=title value=OLD_FIELD_VALUE_NOT_READ></label>'
        + '<label>Notes<textarea id=notes name=notes>OLD_FIELD_VALUE_NOT_READ</textarea></label>'
        + '<button id=save type=submit>Save</button></fieldset></form>';
      return { statusCode: 200, responseHeaders: { 'content-type': ['text/html; charset=utf-8'], 'content-length': [String(Buffer.byteLength(body))] },
        body: (async function* () { yield Buffer.from(body); })(), complete: () => true, close() {} };
    } });
  try {
    browser = await driver.launch({ headless: true, chromiumSandbox: true, timeout: 15000, args: [...ARGS] }, scope);
    context = await browser.newContext(siteContextOptions());
    lease = createPageCreationLease({ context });
    relay = await attachWebSiteRelay({ context, scope, transport });
    const page = await lease.create(); assert(relay.bindPage(page));
    await page.goto(root, { waitUntil: 'load', timeout: 8000 });
    const quietDeadline = Date.now() + 5000;
    while (relay.diagnostics().pending || Date.now() - relay.diagnostics().changedAt < 200) {
      assert(Date.now() < quietDeadline); await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert(relay.freezeBootstrap());
    rootHandle = await page.locator('html').elementHandle();
    const binding = { pageId: crypto.randomBytes(24).toString('hex'), documentId: crypto.randomBytes(24).toString('hex'), generation: 1, url: root };
    const readBinding = async () => scope.live() && page.url() === root && page.frames().length === 1
      && await rootHandle.evaluate(element => element === document.documentElement) ? { ...binding } : null;
    const inputScope = createSiteInputScope(scope, network);
    input = createSiteInputSession({ page, scope, networkScope: network, inputScope, readBinding, relay });
    reader = createSiteFormReader({ inputSession: input, page, scope, networkScope: network, inputScope, readBinding,
      contract: { action: root + 'records', effect: 'create-record' } });
    for (const [index, text] of [[1, 'Own notes\n第二行'], [0, 'Own title 🐳']]) {
      const locator = page.locator('input,textarea'), rows = [];
      for (let n = 0; n < await locator.count(); n++) {
        const handle = await locator.nth(n).elementHandle(); rows.push({ ref: n + 1, handle, descriptor: await handle.evaluate(describeDraftField) });
      }
      const snapshotRef = crypto.randomBytes(24).toString('hex');
      await input.capture({ snapshotRef, expiresAtMs: Math.min(Date.now() + 15000, readWebSiteDeadline()), binding, rows });
      assert((await input.fill({ snapshotRef, ref: index + 1, text })).ok);
    }
    function readWebSiteDeadline() { return Date.now() + scope.remainingMs(); }
    if (['hidden', 'unknown-old'].includes(mode)) await page.evaluate(type => {
      const element = document.createElement('input'); element.type = type; element.name = 'unowned';
      element.setAttribute('aria-label', 'Unowned'); element.setAttribute('value', 'PRIVATE_UNOWNED_SENTINEL');
      globalThis.__ownedFixtureValueReads = 0;
      Object.defineProperty(element, 'value', { get() { globalThis.__ownedFixtureValueReads++; throw Error('UNOWNED_VALUE_READ'); } });
      document.querySelector('#owned').append(element);
    }, mode === 'hidden' ? 'hidden' : 'text');
    if (mode === 'replacement') await page.evaluate(() => { const node = document.querySelector('#title'); node.replaceWith(node.cloneNode(true)); });
    if (mode === 'changed-action') await page.evaluate(() => { document.querySelector('#owned').action = '/other'; });
    if (mode === 'disabled-fieldset') await page.evaluate(() => { document.querySelector('#group').disabled = true; });
    if (mode === 'named-submitter') await page.evaluate(() => { document.querySelector('#save').name = 'unapproved_button_value'; });
    if (mode === 'invalid-constraint') await page.evaluate(() => { document.querySelector('#title').pattern = '[0-9]+';
      globalThis.__ownedInvalidEvents = 0; document.addEventListener('invalid', () => globalThis.__ownedInvalidEvents++, true); });
    if (mode === 'reparented') await page.evaluate(() => {
      const prior = document.querySelector('#owned'), other = document.createElement('form');
      other.action = prior.action; other.method = prior.method;
      while (prior.firstChild) other.append(prior.firstChild); prior.replaceWith(other);
    });
    sender = overrides.createTransport?.({ scope, networkScope: network, inputScope });
    transaction = createSiteTransactionSession({ scope, networkScope: network, inputScope, current: () => true,
      readTransaction: reader.readTransaction, confirm: async preview => {
        confirms++; assert(!JSON.stringify(preview).includes('OLD_FIELD_VALUE')); assert.equal(preview.fields[0].name, 'title');
        if (mode === 'changed-confirm') await page.evaluate(() => { document.querySelector('#title').value = 'changed after preview'; });
        return mode !== 'declined';
      }, send: async (request, sendContext) => {
        if (sender) return sender.send(request, sendContext);
        syntheticSends++;
        assert.equal(request.body, 'title=Own+title+%F0%9F%90%B3&notes=Own+notes%0A%E7%AC%AC%E4%BA%8C%E8%A1%8C');
        return { statusCode: 200, complete: true };
      } });
    if (['normal', 'declined', 'changed-confirm'].includes(mode)) {
      const preview = await transaction.prepare();
      const approval = await transaction.approve({ transactionId: preview.transactionId, revision: preview.revision });
      if (mode === 'normal') { assert(approval); const result = await transaction.execute(approval);
        assert.equal(result.status, 'response-received'); assert.equal(result.goalVerified, false);
        assert.equal((await transaction.execute(approval)).status, 'denied');
        if (sender) assert.equal(sender.diagnostics().httpAttempts, 1); else assert.equal(syntheticSends, 1);
      } else { assert.equal(approval, null); assert.equal(syntheticSends, 0); }
      assert.equal(confirms, 1);
    } else { await assert.rejects(transaction.prepare(), /site_transaction_denied/); assert.equal(confirms, 0); assert.equal(syntheticSends, 0); }
    if (['hidden', 'unknown-old'].includes(mode)) assert.equal(await page.evaluate(() => globalThis.__ownedFixtureValueReads), 0);
    if (mode === 'invalid-constraint') assert.equal(await page.evaluate(() => globalThis.__ownedInvalidEvents), 0);
    assert.equal(requests, 1); assert.equal(scope.canRequest(), false); assert.equal(relay.diagnostics().failure, null);
    return { status: 'passed', scenario: mode, actualDOMWrites: 2, syntheticDocumentRequests: requests,
      syntheticConfirms: confirms, syntheticSends, actualPOSTRequests: sender?.diagnostics().httpAttempts || 0, realSiteRequests: 0, realModelCalls: 0,
      desktopInputs: 0, businessGoalVerified: false };
  } finally {
    lease?.beginCleanup(); browser?.beginCleanup?.(); transaction?.cancel();
    try { await reader?.dispose(); await input?.dispose(); await rootHandle?.dispose(); }
    finally {
      try {
        sender?.close();
        const senderDeadline = Date.now() + 5000;
        while (sender?.diagnostics().busy && Date.now() < senderDeadline) await new Promise(resolve => setTimeout(resolve, 20));
        if (sender) assert.equal(sender.diagnostics().busy, false, JSON.stringify(sender.diagnostics()));
      } finally {
        try { await context?.close(); } finally { transport.close(); await browser?.close(); lease?.browserExitConfirmed();
          const closed = await driver.dispose(); scope.revoke(); network.revoke();
          assert.equal(closed.ok, true); assert.equal(driver.isBusy(), false); assert.equal(transport.diagnostics().nativePending, 0); }
      }
    }
  }
}
async function main(args) {
  assert(args[0] === '--authorized-offline-fixture' && (args.length === 1 || args.length === 3 && args[1] === '--scenario' && modes.includes(args[2])));
  const selected = args.length === 1 ? modes : [args[2]];
  for (const mode of selected) process.stdout.write(JSON.stringify(await scenario(mode)) + '\n');
  return { status: 'passed', scenarios: selected.length, actualSourceReader: true,
    productionEntryEnabled: false, businessGoalVerified: false, cleanupSettled: true };
}
if (require.main === module) {
  const keepAlive = setInterval(() => {}, 1000);
  main(process.argv.slice(2)).then(value => { process.stdout.write(JSON.stringify(value) + '\n'); clearInterval(keepAlive); },
    error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; clearInterval(keepAlive); });
}
module.exports = { main, scenario };
