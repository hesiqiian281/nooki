'use strict';
// Fake application/frame + real fixed C4 launcher/native workers. Never the live QQ app.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createDevReadEntry } = require('../desktop/project-read-dev-entry');
const { launchBodyUI } = require('./lib/project-read-body-launch.cjs');
const ROOT = path.resolve(__dirname, '..');
if (process.argv.length !== 3 || process.argv[2] !== '--probe') {
  console.log('disabled: --probe required; fixed owned fixtures only'); process.exitCode = 2;
} else {
  (async () => {
    const rows = [];
    for (const scenario of ['idle', 'quit-during-start', 'audit-failure']) {
      const app = new EventEmitter(); app.isPackaged = false; let quits = 0;
      app.quit = () => { quits++; };
      const handlers = new Map(), ipcMain = { handle: (key, fn) => handlers.set(key, fn), removeHandler: key => handlers.delete(key) };
      const trusted = {}; let stage = null, realResult = null;
      const quit = () => { let prevented = false; app.emit('before-quit', { preventDefault() { prevented = true; } }); return prevented; };
      const host = createDevReadEntry({ enabled: true, app, ipcMain, isTrustedMainFrame: event => event === trusted,
        launch: async options => {
          realResult = await launchBodyUI({ ...options, scenario: scenario === 'audit-failure' ? 'audit-failure' : 'close-idle',
            onStage: name => { stage = name; options.onStage(name); if (scenario === 'quit-during-start') assert(quit()); },
          }); return realResult;
        },
      });
      assert.equal(handlers.get('project-read-dev:open')({}).ok, false);
      assert.equal(handlers.get('project-read-dev:open')(trusted).ok, true);
      assert.equal(handlers.get('project-read-dev:open')(trusted).error, 'already_open');
      const until = Date.now() + 30000;
      while (host.state().busy) { if (Date.now() >= until) throw Error('dev_joint_timeout'); await new Promise(r => setTimeout(r, 20)); }
      const state = host.state(), report = JSON.parse(fs.readFileSync(path.join(ROOT, '.runtime-cache', stage, 'report.json')));
      const witness = JSON.parse(fs.readFileSync(path.join(ROOT, '.runtime-cache', stage, 'exit-witness.json')));
      assert.equal(witness.ok, true); assert.equal(witness.openWitnessHandles, 0);
      if (scenario === 'audit-failure') {
        assert.equal(realResult.exitCode, 3); assert.equal(state.phase, 'failed'); assert.equal(state.evidenceComplete, false);
        assert.equal(handlers.get('project-read-dev:open')(trusted).error, 'cleanup_unverified'); assert(quit()); assert.equal(quits, 0);
      } else {
        assert.equal(state.phase, 'closed'); assert.equal(state.evidenceComplete, true); assert.equal(report.after.audit.started, false);
        assert.equal(report.after.parent.expiresAtMs, null);
        if (scenario === 'quit-during-start') { assert.equal(report.termination, 'launch_owner_stopped'); assert.equal(quits, 1); }
        assert(await host.dispose()); assert.equal(handlers.size, 0);
      }
      rows.push({ scenario, stage, state, realResult, termination: report.termination, witnessedProcesses: witness.processes.length,
        actualC4Child: true, fakeApplication: true, fakeFrame: true, fakeDialogs: true, productionReady: false });
    }
    const out = path.join(ROOT, '.runtime-cache/project-read-dev-entry-20261031/joint-result.json');
    fs.writeFileSync(out, JSON.stringify({ passed: true, rows }, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ passed: true, scenarios: rows.length, witnessedProcesses: rows.reduce((n, r) => n + r.witnessedProcesses, 0), output: path.relative(ROOT, out) }));
  })().catch(error => { console.error(error.stack); process.exitCode = 1; });
}
