'use strict';
const assert = require('node:assert/strict');
const { createComputerTaskEntry } = require('../desktop/computer-task-entry');
const { createWebTaskHost } = require('../desktop/computer-web-task-host');
const { receiptEcho } = require('../desktop/computer-web-site-contract');
const { createWebRuntimeBinding } = require('../desktop/computer-web-runtime-binding');
const { fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
const { takeWebSiteHttpTicket } = require('../desktop/computer-web-site-scope');
const { normalize } = require('../ui/computer-public-plan-ui');
const { semanticPacket } = require('../desktop/computer-web-coordinator');
const { createSyntheticContract } = require('../desktop/computer-web-site-contract');
const { createSiteTransactionConfirmer } = require('../desktop/computer-web-site-confirmation');
const { takeSiteTransactionHttpTicket } = require('../desktop/computer-web-site-transaction-scope');
const { PLAN_FAILURE_MESSAGES } = require('../desktop/computer-plan-diagnostics');
const root = 'https://example.com/';
async function scenario(mode, coordinatorOverride = null, review = null) {
  const runtime = createWebRuntimeBinding({ baseline: { ...fixedPersonalBaseline('edge') }, mode: 'personal-test',
    browserVisibility: 'background', current: () => true });
  let ownedPage = null;
  // Fixture-only handle for a deterministic mutation DURING native review,
  // after the Agent prepared the original content. Never inspect user pages.
  const driver = { ...runtime, launch: async (...args) => {
    const browser = await runtime.launch(...args);
    return { ...browser, newContext: async options => {
      const context = await browser.newContext(options);
      context.on('page', page => { ownedPage = page; }); return context;
    } };
  } };
  const upstream = [], views = [], events = []; let consents = 0, modelConsents = 0, observed = 0, writes = 0, host;
  const submitting = mode.startsWith('submit');
  const editing = submitting || ['input', 'input-get', 'input-post', 'input-declined'].includes(mode);
  const observing = editing || ['observe', 'frozen', 'model-declined'].includes(mode);
  let transactionConsents = 0, syntheticPOSTRequests = 0;
  const nativeParent = { isDestroyed: () => false, isMinimized: () => false, show() {}, focus() {} };
  const submitScript = "fetch('/data').then(r=>r.json()).then(data=>{document.title=data.title;document.body.dataset.ready='yes';"
    + "const a=document.createElement('a');a.href='/';a.textContent='Owned dynamic guide';document.body.append(a);"
    + "const form=document.createElement('form');form.method='post';form.action='/synthetic/order';"
    + "form.innerHTML='<fieldset><legend>Contact</legend><label>Display name<input name="
    + (mode === 'submit-invalid' ? 'email' : 'item')
    + " value=OWNED_FIELD_VALUE_NOT_UPLOADED></label><label>Notes<textarea name=note>OWNED_FIELD_VALUE_NOT_UPLOADED</textarea></label></fieldset><button type=submit>Create record</button>';document.body.append(form)})"
    + (mode === 'submit-changed' ? ";document.addEventListener('input',e=>{if(e.target.name==='note')document.querySelector('input').value='UNAPPROVED_CHANGE'})" : '');
  const fixtures = new Map([
    [root, ['text/html', '<!doctype html><title>Owned fixture</title><link rel="stylesheet" href="/app.css"><img src="/logo.png"><script src="/app.js"></script>']],
    [root + 'app.js', ['application/javascript', mode === 'blocked'
      ? "fetch('/save',{method:'POST',body:'OWNED_SYNTHETIC_ONLY'}).catch(()=>{})"
      : submitting ? submitScript
      : "fetch('/data').then(r=>r.json()).then(data=>{document.title=data.title;document.body.dataset.ready='yes';const a=document.createElement('a');a.href='/';a.textContent='Owned dynamic guide';document.body.append(a);const form=document.createElement('fieldset');form.innerHTML='<legend>Contact</legend><label>Display name<input value=OWNED_FIELD_VALUE_NOT_UPLOADED></label><label>Notes<textarea>OWNED_FIELD_VALUE_NOT_UPLOADED</textarea></label><input aria-label=Readonly readonly value=OWNED_FIELD_VALUE_NOT_UPLOADED>';document.body.append(form)})"
        + (mode === 'frozen' ? ";setTimeout(()=>fetch('/late-data').catch(()=>{}),1200)" : '')
        + (['input-get', 'input-post'].includes(mode) ? ";document.addEventListener('input',event=>fetch('/autosave'"
          + (mode === 'input-post' ? ",{method:'POST',body:event.target.value}" : '') + ").catch(()=>{}))" : '')]],
    [root + 'app.css', ['text/css', 'body{color:rgb(12,34,56)}']],
    [root + 'data', ['application/json', '{"title":"Owned host rendered"}']],
  ]);
  host = createWebTaskHost({ driver, current: () => true, busy: () => false, browserVisibility: 'background',
    ...(review ? { confirmSiteTransaction: createSiteTransactionConfirmer({ parent: () => nativeParent, current: () => true,
      show: async (_parent, options) => { transactionConsents++; assert.equal(options.defaultId, 1); assert.equal(options.cancelId, 1);
        assert(options.detail.includes(root + 'synthetic/order')); assert(options.detail.includes('Whale'));
        assert(options.detail.includes('不等于业务成功'));
        if (review.contentChanged) {
          assert(ownedPage); await ownedPage.locator('input[name=item]').evaluate(node => { node.value = 'UNAPPROVED_CHANGE'; });
        }
        return { response: review.decision === 'decline' ? 1 : 0 }; } }),
      transactionTransportDependencies: review.dependencies || { resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
        resolveHost: async () => [{ address: '1.1.1.1', family: 4 }], openResponse: async args => {
          assert.equal(takeSiteTransactionHttpTicket(args.ticket, args), args.url); syntheticPOSTRequests++;
          assert.equal(args.body, coordinatorOverride ? 'item=Whale&note=Hello' : 'item=Whale&note=Hello%0AWorld');
          if (review.decision === 'lost') throw Error('owned response lost');
          // G2-H4-D：合法 v2 业务回执 —— 服务只报自己确知的：自己的记录号、实际收到正文的摘要、
          // 自己的接受时间与明确业务状态。**不含任何主机私有事务 ID**（那由主机侧私有证据关联）。
          const receipt = review.decision === 'approve'
            ? JSON.stringify({ version: 2, status: 'created', recordId: 'probe-record-1',
                acceptedAt: Date.now(), echoDigest: receiptEcho(args.body) })
            : '{}';
          return { statusCode: 201, responseHeaders: { 'content-type': ['application/json'],
            'content-length': [String(Buffer.byteLength(receipt, 'utf8'))] },
            body: (async function* () { yield Buffer.from(receipt); })(), complete: () => true, close() {} };
        } } } : {}),
    syntheticContract: submitting ? createSyntheticContract({ pageUrl: root, actionUrl: root + 'synthetic/order' }) : null,
    localCoordinator: async () => { throw Error('agent must not run in bootstrap mode'); },
    confirm: async () => { throw Error('must not show duplicate old network prompt'); },
    confirmModel: async proposal => {
      assert(observing); assert.equal(proposal.siteObservation, true); assert.equal(proposal.siteFields, true);
      if (editing) { assert.equal(proposal.siteInput, true); assert(proposal.content.includes('own-site-input-text')); }
      assert(proposal.content.includes('bounded-ordinary-field-labels')); modelConsents++; return mode !== 'model-declined';
    },
    coordinator: { recipient: (...args) => coordinatorOverride ? coordinatorOverride.recipient(...args)
      : Promise.resolve({ configured: true, recipient: 'https://synthetic.provider.org', model: 'synthetic', revision: 'a'.repeat(64) }),
      isBusy: () => coordinatorOverride?.isBusy() || false,
      diagnostics: () => coordinatorOverride?.diagnostics() || ({ pending: false, uncertain: false }), run: async args => {
        if (coordinatorOverride) return coordinatorOverride.run({ ...args, invoke: async tool => {
          const result = await args.invoke(tool);
          if (tool.tool === 'web_observe') { observed++; assert.equal(result.elements[0].name, 'Owned dynamic guide'); }
          if (tool.tool === 'web_fill_site') writes++;
          return result;
        } });
        assert(observing); const ledger = new Map();
        const options = { networkScope: args.networkScope, siteScope: args.siteScope, siteInputScope: args.siteInputScope, modelScope: args.modelScope,
          now: Date.now, expiresAtMs: args.expiresAtMs, ledger };
        semanticPacket(args.initial, 'web_navigate', { ...options, requestId: 'a'.repeat(48) });
        const observation = await args.invoke({ requestId: 'b'.repeat(48), sequence: 2, tool: 'web_observe', args: {} });
        const packet = semanticPacket(observation, 'web_observe', { ...options, requestId: 'b'.repeat(48) });
        assert.deepEqual(packet.elements, [{ ref: 1, kind: 'link', name: 'Owned dynamic guide' },
          { ref: 2, kind: 'field', name: 'Contact / Display name' }, { ref: 3, kind: 'field', name: 'Contact / Notes' }]);
        assert(!JSON.stringify(packet).includes('OWNED_FIELD_VALUE')); observed++;
        let coordination;
        if (editing) {
          const written = await args.invoke({ requestId: 'c'.repeat(48), sequence: 3, tool: 'web_fill_site',
            args: { snapshotRef: packet.snapshotRef, ref: 2, text: 'Whale' } });
          const receipt = semanticPacket(written, 'web_fill_site', { ...options, requestId: 'c'.repeat(48) }); writes++;
          assert.equal(receipt.hostReceipt.kind, 'site_field_filled'); assert.equal(receipt.siteInput.submitted, false);
          if (submitting) {
            const fresh = await args.invoke({ requestId: 'd'.repeat(48), sequence: 4, tool: 'web_observe', args: {} }); observed++;
            const packet2 = semanticPacket(fresh, 'web_observe', { ...options, requestId: 'd'.repeat(48) });
            await args.invoke({ requestId: 'f'.repeat(48), sequence: 5, tool: 'web_fill_site',
              args: { snapshotRef: packet2.snapshotRef, ref: 3, text: 'Hello\nWorld' } }); writes++;
            const prepared = await args.invoke({ requestId: '1'.repeat(48), sequence: 6,
              tool: 'web_prepare_site_submit', args: {} });
            const proof = semanticPacket(prepared, 'web_prepare_site_submit', { ...options,
              sitePreparationScope: args.sitePreparationScope, requestId: '1'.repeat(48) });
            assert.equal(proof.sitePreparation.fieldCount, 2); assert.equal(proof.sitePreparation.submitted, false);
          }
          coordination = { version: 1, planRevision: 1, subgoals: [{ id: 'fill', title: '普通字段输入', tool: 'web_fill_site',
            status: 'site_field_filled', goalVerified: false }], missingInformation: [], nextDecision: 'finish', goalVerified: false };
          // Observe blocked automatic requests too; no write or HTTP is retried.
          if (mode !== 'input') await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (mode === 'frozen') await new Promise(resolve => setTimeout(resolve, 1800));
        assert.equal((await args.verifyDocument()).ok, true);
        coordination ||= { version: 1, planRevision: 1, subgoals: [], missingInformation: [], nextDecision: 'finish', goalVerified: false };
        args.onProgress(coordination); return { ok: true, outcome: 'partial', goalVerified: false, coordination };
      } },
    confirmSite: async proposal => {
      consents++; assert.equal(proposal.automaticAssets, 'same-origin-bootstrap-v1');
      assert.equal(proposal.resources.length, 1); assert.equal(proposal.input, editing);
      if (editing) { assert.equal(proposal.networkWrites, false); assert.equal(proposal.freezeBeforeInput, true); }
      return !['declined', 'input-declined', 'submit-declined'].includes(mode);
    }, publish() {}, publishView: value => { if (value) assert(normalize(value)); views.push(value); }, onSiteEvent: value => events.push(value),
    transportDependencies: { resolveProxy: async () => 'DIRECT', proxyEnvironment: () => ({}),
      resolveHost: async () => [{ address: '1.1.1.1', family: 4 }], openResponse: async args => {
        assert.equal(takeWebSiteHttpTicket(args.ticket, args.url), args.url); upstream.push(args.url);
        const fixture = fixtures.get(args.url); assert(fixture, 'unknown request must never reach synthetic upstream');
        const [type, text] = fixture;
        return { statusCode: 200, responseHeaders: { 'content-type': [type], 'content-length': [String(Buffer.byteLength(text))] },
          body: (async function* () { yield Buffer.from(text); })(), complete: () => true, close() {} };
      } } });
  const forbidden = () => { throw Error('must not discover/control user applications'); };
  const entry = createComputerTaskEntry({ current: () => true, unavailable: () => false, busy: () => false,
    routingEnabled: () => true, enabled: () => true, semanticBrowser: host, publish() {}, readPolicy: forbidden,
    listWindows: forbidden, listInstalledApps: forbidden, modelStatus: forbidden });
  try {
    const result = await entry.prepareTask({ requestId: 'e'.repeat(48), request: { protocolVersion: 3, mode: 'operate',
      task: '在独立受控浏览器' + (submitting ? '提交' : editing ? '填写' : observing ? '观察' : '加载') + '动态页面 ' + root
        + (editing ? ' 将Display name填写为Whale，将Notes填写为Hello' : ''), maxSteps: 10, maxDurationSeconds: 60 } });
    // A known close may cross the existing 2-second response fence. Observe the
    // SAME close only; do not relaunch, retry the task or recover its old result.
    const deadline = Date.now() + 15000;
    while (host.isBusy() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(host.isBusy(), false, JSON.stringify({ scenario: mode, code: result.code, events, diagnostics: host.diagnostics() }));
    assert.equal(driver.isBusy(), false); assert.equal(consents, 1);
    if (submitting) {
      assert.equal(events.some(row => row.phase === 'transaction_prepared'), mode === 'submit' && !review?.planFailure, JSON.stringify({ result, events }));
      if (review?.planFailure) {
        assert.equal(result.code, review.planFailure); assert.equal(result.ok, false); assert.equal(result.goalVerified, false);
        assert.equal(writes, 0); assert.equal(observed, 0); assert.equal(upstream.length, 4);
        assert.equal(transactionConsents, 0); assert.equal(syntheticPOSTRequests, 0);
        assert(result.error.includes('bridge_poll')); assert(result.error.includes(review.planFailure));
        assert(result.error.includes(PLAN_FAILURE_MESSAGES[review.planFailure]));
        assert(!JSON.stringify({ result, events, views }).includes('OWNED_INVALID_PLAN'));
      } else if (mode === 'submit-declined') { assert.equal(result.code, 'site_authorization_denied'); assert.equal(upstream.length, 0); assert.equal(writes, 0); }
      else {
        assert.equal(writes, 2); assert.equal(upstream.length, 4); assert.equal(modelConsents, 1);
        // G2-H4-D（2026-10-16 已打通并收紧）：approve 场景必须返回 'site_transaction_business_verified'
        // —— 业务证据已由 transport 在**真实响应对象**上签发、由 kernel 一次性消费、由 host 转为有限 DTO。
        // 若此处再次退回 'site_transaction_response_received'，说明证据发行链路被破坏，必须查而不是放宽断言。
        // G2-H4-D：approve + 合法回执 → 'site_transaction_business_verified'（证据已签发并消费一次）；
        // approve + **非法回执**（错摘要/空/重复键/非 JSON）→ 只能到 'site_transaction_response_received'
        // —— 收到响应但**没有**业务证据，绝不报业务成功；
        // approve + **核对中内容变化** → 旧批准不可用，0 出站。
        const expected = review ? review.decision === 'decline' ? 'site_transaction_not_sent'
          : review.decision === 'lost' ? 'site_transaction_uncertain'
            : review.contentChanged ? 'site_transaction_not_sent'
              : (review.receipt ?? 'valid') !== 'valid' ? 'site_transaction_response_received'
                : 'site_transaction_business_verified'
          : mode === 'submit' ? 'site_transaction_prepared' : 'site_transaction_not_prepared';
        if (review && review.decision === 'approve') process.stdout.write(JSON.stringify({ h4dApproveCode: result.code, h4dReceipt: review.receipt ?? 'valid' }) + '\n');
        if (result.code !== 'browser_cleanup_pending') assert.equal(result.code, expected, JSON.stringify({ result, events }));
        if (review) { assert.equal(transactionConsents, 1);
          if (!review.dependencies) assert.equal(syntheticPOSTRequests, review.decision === 'decline' || review.contentChanged ? 0 : 1);
          assert(!JSON.stringify(views).includes('item=Whale')); assert(!JSON.stringify(views).includes('OWNED_FIELD_VALUE')); }
      }
      assert(!JSON.stringify(events).includes('UNAPPROVED_CHANGE'));
    }
    else if (mode === 'model-declined') { assert.equal(result.code, 'site_model_denied'); assert.equal(upstream.length, 0); assert.equal(observed, 0); }
    else if (mode === 'input-declined') { assert.equal(result.code, 'site_authorization_denied'); assert.equal(upstream.length, 0); assert.equal(writes, 0); }
    else if (['input-get', 'input-post'].includes(mode)) {
      assert(events.some(row => row.phase === 'failed' && row.code === 'site_input_outbound_denied'), JSON.stringify({ result, events }));
      assert.equal(upstream.length, 4); assert.equal(upstream.some(value => value.includes('autosave')), false);
    }
    else if (mode === 'input') {
      assert(writes >= 1, JSON.stringify(result)); assert.equal(modelConsents, 1); assert.equal(observed >= 1, true);
      if (result.code !== 'browser_cleanup_pending') { assert(result.ok, JSON.stringify(result));
        assert(host.publicState().subgoals.some(row => row.status === 'site_field_filled')); }
    }
    else if (mode === 'frozen') {
      assert(events.some(row => row.phase === 'failed' && row.code === 'site_network_frozen'), JSON.stringify(events));
      assert(['site_network_frozen', 'browser_cleanup_pending'].includes(result.code), JSON.stringify(result));
      assert.equal(observed, 1);
      assert.equal(upstream.length, 4); assert.equal(upstream.some(url => url.includes('late-data')), false);
    }
    else if (mode === 'observe') {
      assert.equal(observed, 1, JSON.stringify({ code: result.code, settled: !host.isBusy(), diagnostics: host.diagnostics() }));
      assert.equal(modelConsents, 1); assert.equal(result.goalVerified, false);
      if (result.code !== 'browser_cleanup_pending') { assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(host.publicState().planRevision, 1); }
    }
    else if (mode === 'declined') { assert.equal(result.code, 'site_authorization_denied'); assert.equal(upstream.length, 0); }
    else if (mode === 'blocked') {
      assert.equal(result.ok, false);
      // Preserve the original refusal evidence even if the SAME actual close
      // crossed the response fence. Settlement above must still be real.
      assert(events.some(row => row.phase === 'failed' && row.code === 'site_outbound_denied'));
      assert(['site_outbound_denied', 'browser_cleanup_pending'].includes(result.code), JSON.stringify({ result, events }));
      assert.equal(upstream.some(url => url.includes('save')), false); assert.equal(host.publicState()?.site, undefined);
    } else {
      assert(views.some(view => view?.phase === 'running')); assert(upstream.includes(root + 'data'));
      if (result.code === 'browser_cleanup_pending') { assert.equal(result.ok, false); assert.equal(host.publicState()?.site, undefined); }
      else { assert.equal(result.ok, true); assert.equal(result.site.resources, 4);
        assert(result.site.optionalBlocked >= 0 && result.site.optionalBlocked <= 1); // CSP can block the image before route
        assert.equal(host.publicState()?.site.modelUpload, false); }
    }
    assert.equal(JSON.stringify(events).includes(root), false);
    return { scenario: mode, status: 'passed', code: result.code, syntheticUpstream: upstream.length,
      nativeConsents: consents, modelConsents, observations: observed, writes, realModelCalls: 0, realSiteRequests: 0, desktopInputs: 0,
      ...(review ? { transactionConsents, syntheticPOSTRequests, nativeDialog: 'actual adapter, substitute window/dialog',
        businessReceiptImplemented: true, businessVerified: host.publicState()?.transaction?.status === 'business-verified' } : {}),
      workbenchEntry: 'actual V3 -> task entry -> host -> private site scope -> relay -> installed Edge', businessGoalVerified: false };
  } finally { await host.dispose(); const closed = await driver.dispose(); assert.equal(closed.ok, true); }
}
async function main(args) {
  const all = ['render', 'blocked', 'declined', 'observe', 'frozen', 'model-declined', 'input', 'input-get', 'input-post', 'input-declined',
    'submit', 'submit-invalid', 'submit-changed', 'submit-declined'];
  assert(args.length === 1 && args[0] === '--authorized-offline-fixture'
    || args.length === 3 && args[0] === '--authorized-offline-fixture' && args[1] === '--scenario' && all.includes(args[2]));
  const modes = args.length === 3 ? [args[2]] : all;
  for (const mode of modes) process.stdout.write(JSON.stringify(await scenario(mode)) + '\n');
  return { status: 'passed', scenarios: modes.length, productionEntryImplemented: true,
    boundary: 'Actual source workbench entry with synthetic upstream; no real website/model, submit or installed-app acceptance.' };
}
if (require.main === module) {
  // Browser cleanup promises can outlive all ref'ed SDK handles. Do not let a
  // plain Node probe exit 0 before its final assertions have actually settled.
  const keepAlive = setInterval(() => {}, 1000);
  main(process.argv.slice(2)).then(value => process.stdout.write(JSON.stringify(value) + '\n'),
    error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; }).finally(() => clearInterval(keepAlive));
}
module.exports = { main, scenario };
