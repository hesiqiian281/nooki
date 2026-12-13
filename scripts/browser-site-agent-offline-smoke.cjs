'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { createWebCoordinator } = require('../desktop/computer-web-coordinator');
const { scenario } = require('./browser-site-host-offline-smoke.cjs');
const PLAN_FAILURES = Object.freeze({ goal: 'web_plan_goal_mismatch', route: 'web_plan_route_mismatch',
  revision: 'web_plan_revision_denied', tool: 'web_plan_tool_denied', criterion: 'web_plan_criterion_denied', missing: 'web_plan_missing' });
async function main(args, { reviewTransportDependencies = null, scenarioRunner = null,
  fixturePage = 'dynamic', searchFixture = false, expectedModelCalls = null } = {}) {
  assert(['dynamic', 'launcher'].includes(fixturePage));
  assert(scenarioRunner === null || typeof scenarioRunner === 'function');
  assert(args.length === 1 && args[0] === '--authorized-offline-fixture'
    || args.length === 3 && args[0] === '--authorized-offline-fixture' && args[1] === '--scenario'
      && ['input', 'submit', 'submit-approved', 'submit-early-prose', 'submit-information-prose', 'submit-review-declined', 'submit-response-lost',
        'submit-receipt-bad-digest', 'submit-receipt-empty', 'submit-receipt-duplicate', 'submit-receipt-escaped-duplicate', 'submit-receipt-notjson',
        'submit-content-changed', ...Object.keys(PLAN_FAILURES).map(key => 'submit-plan-' + key)].includes(args[2]));
  const selected = args.length === 3 ? args[2] : 'observe';
  const reviewing = selected.startsWith('submit-');
  const planFailure = selected.startsWith('submit-plan-') ? selected.slice('submit-plan-'.length) : '';
  const mode = searchFixture ? 'search' : reviewing ? 'submit' : selected;
  const informationProse = selected === 'submit-information-prose';
  const earlyProse = informationProse || selected === 'submit-early-prose';
  const expectedCalls = expectedModelCalls ?? (informationProse ? 10 : earlyProse ? 9 : searchFixture ? 2 : planFailure ? 1 : mode === 'submit' ? 8 : mode === 'input' ? 6 : 3);
  assert(Number.isInteger(expectedCalls) && expectedCalls >= 0 && expectedCalls <= 11);
  const repo = path.resolve(__dirname, '..'), temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-site-agent-fixture-'));
  const token = 'owned-synthetic-site-fixture-token';
  const child = spawn(path.join(repo, 'engine', '.venv', 'Scripts', 'python.exe'),
    ['-u', path.join(__dirname, 'browser-site-agent-fixture.py'), '--authorized-offline-fixture'], {
      cwd: repo, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONPATH: path.join(repo, 'engine'),
        BOT_DATA_DIR: path.join(temporary, 'data'), BOT_ENV_FILE: path.join(temporary, '.env'), WHALE_SITE_FIXTURE_TOKEN: token,
        WHALE_SITE_FIXTURE_MODE: mode, WHALE_SITE_FIXTURE_PLAN_FAILURE: planFailure, WHALE_SITE_FIXTURE_PAGE: fixturePage,
        WHALE_SITE_FIXTURE_EARLY_PROSE: earlyProse ? '1' : '0',
        WHALE_SITE_FIXTURE_INFORMATION_PROSE: informationProse ? '1' : '0' },
    });
  let output = '', errors = '', workflowRevisionSeen = false, workflowInformationSeen = false;
  child.stdout.on('data', part => { output = (output + part.toString()).slice(-65536); });
  child.stderr.on('data', part => {
    errors = (errors + part.toString()).slice(-4096);
    workflowRevisionSeen ||= errors.includes('"workflow_revision":"site-completion-v3"');
    workflowInformationSeen ||= errors.includes('"reason":"information_pending"');
  });
  const exited = new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  let coordinator, originalError;
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(Error('owned fixture startup timed out')); }, 10000);
      const read = () => { const found = /\{"fixturePort":\s*(\d+)\}/.exec(output); if (found) { cleanup(); resolve(Number(found[1])); } };
      const stopped = () => { cleanup(); reject(Error('owned fixture exited before startup')); };
      function cleanup() { clearTimeout(timer); child.stdout.off('data', read); child.off('exit', stopped); }
      child.stdout.on('data', read); child.once('exit', stopped); read();
    });
    coordinator = createWebCoordinator({ getBackend: () => ({ origin: 'http://127.0.0.1:' + port, token, epoch: String(child.pid) }) });
    // G2-H4-D：receipt 表达本题的响应形态（valid = 合法 v2 回执；其余为非法回执反例）。
    const result = scenarioRunner ? await scenarioRunner(coordinator, { origin: 'http://127.0.0.1:' + port, token, epoch: String(child.pid) }) : await scenario(mode, coordinator, reviewing ? {
      decision: selected === 'submit-review-declined' ? 'decline' : selected === 'submit-response-lost' ? 'lost' : 'approve',
      receipt: selected.startsWith('submit-receipt-') ? selected.slice('submit-receipt-'.length) : 'valid',
      // G2-H4-D 情形"核对中内容变化"：填写后、核对前页面内容被改动 → kernel 的 unchanged() 必须失败、0 出站。
      contentChanged: selected === 'submit-content-changed',
      planFailure: PLAN_FAILURES[planFailure] || null,
      dependencies: reviewTransportDependencies } : null);
    assert.equal(result.status, 'passed'); assert.equal(coordinator.isBusy(), false);
    if (earlyProse && !scenarioRunner) {
      assert.equal(result.code, 'site_transaction_business_verified', 'continuation probe requires a delivered verified result, not cleanup-pending');
      assert.equal(result.businessVerified, true);
      assert(workflowRevisionSeen);
      if (informationProse) assert(workflowInformationSeen);
    }
    if (!scenarioRunner) assert.equal(result.observations, planFailure ? 0 : mode === 'submit' ? 3 : mode === 'input' ? 2 : 1);
    if (!scenarioRunner && planFailure) {
      assert.equal(result.writes, 0); assert.equal(result.transactionConsents, 0); assert.equal(result.syntheticPOSTRequests, 0);
      assert(errors.includes('"phase":"' + PLAN_FAILURES[planFailure] + '"'), 'finite Python plan diagnostic is missing');
    } else if (!scenarioRunner && ['input', 'submit'].includes(mode)) assert.equal(result.writes, 2);
    if (!scenarioRunner && mode === 'submit' && !reviewing) assert.equal(result.code, 'site_transaction_prepared');
    return { ...result, scenario: scenarioRunner ? result.scenario : selected, actualPythonBridge: true, syntheticModelCalls: expectedCalls, realModelCalls: 0 };
  } catch (error) { originalError = error;
    // This executable only runs the fixed synthetic model/server above. Keep
    // its bounded finite stages so assertion failures are not mistaken for a
    // business/provider failure; never add this to production diagnostics.
    process.stderr.write(output.slice(-3000) + '\n' + errors.slice(-1000) + '\n'); throw error;
  } finally {
    child.stdin.end(); const code = await exited;
    if (!originalError) {
      assert.equal(code, 0, 'owned Python fixture failed: ' + errors);
      assert(output.includes('"syntheticModelCalls": ' + expectedCalls) && output.includes('"fixtureStopped": true'), 'fixture did not complete its exact synthetic loop');
    }
  }
}
if (require.main === module) {
  const keepAlive = setInterval(() => {}, 1000);
  main(process.argv.slice(2)).then(result => process.stdout.write(JSON.stringify(result) + '\n'),
    error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; }).finally(() => clearInterval(keepAlive));
}
module.exports = { main };
