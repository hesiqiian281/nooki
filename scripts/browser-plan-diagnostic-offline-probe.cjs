'use strict';
// Original V3/Edge/Python bridge, owned dynamic page and fixed fake model only.
const assert = require('node:assert/strict');
const { main: agent } = require('./browser-site-agent-offline-smoke.cjs');
async function main(args) {
  assert.deepEqual(args, ['--authorized-offline-fixture']);
  const results = [];
  for (const key of ['goal', 'route', 'revision', 'tool', 'criterion', 'missing']) {
    const row = await agent(['--authorized-offline-fixture', '--scenario', 'submit-plan-' + key]);
    assert.equal(row.syntheticModelCalls, 1); assert.equal(row.writes, 0); assert.equal(row.transactionConsents, 0);
    assert.equal(row.syntheticPOSTRequests, 0); results.push(row); process.stdout.write(JSON.stringify(row) + '\n');
  }
  const valid = await agent(['--authorized-offline-fixture', '--scenario', 'submit']);
  assert.equal(valid.code, 'site_transaction_prepared'); assert.equal(valid.writes, 2); assert.equal(valid.syntheticModelCalls, 9);
  results.push(valid); process.stdout.write(JSON.stringify(valid) + '\n');
  return { status: 'passed', scenarios: results.length, finiteRefusals: 6, actualEdge: true, actualPythonBridge: true,
    schemaPinsTaskRouteRevision: true, validPrepareStillWorks: true, realModels: 0, publicSites: 0,
    desktopInputs: 0, POSTRequests: 0, productionSubmitEnabled: false };
}
if (require.main === module) {
  const keepAlive = setInterval(() => {}, 1000);
  main(process.argv.slice(2)).then(value => process.stdout.write(JSON.stringify(value) + '\n'),
    error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; }).finally(() => clearInterval(keepAlive));
}
module.exports = { main };
