'use strict';

// Own synthetic ports only. Not imported by application code.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFixtureUiHostForTest } = require('../lib/local-task-fixture-ui-host.contract');
const URL = 'file:///fixture/diagnostic.html';
const ledger = () => ({ used: 0, active: null, records: [] });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const success = () => ({ requestId: 'a'.repeat(32), code: 'completed', contractCode: 'completed', exitCode: 0,
  business: 'read_verified', audit: 'complete', cleanup: 'complete', delivery: 'local_ready', usedCalls: 1,
  view: { label: 'fixed-synthetic-fixture', byteCount: 439, truncated: false, content: 'PRIVATE-SENTINEL' } });
let nextToken = 0;

function fixture(t, settings = {}) {
  const env = { available: true, busy: false, revision: 'policy-v1', loading: false, destroyed: false, url: URL };
  const frame = { parent: null, detached: false, url: URL, processId: 11, routingId: 12 };
  const contents = { id: 10, mainFrame: frame, isDestroyed: () => false,
    isLoadingMainFrame: () => env.loading, getURL: () => env.url };
  const window = { webContents: contents, isDestroyed: () => env.destroyed };
  env.window = window;
  const event = { sender: contents, senderFrame: frame };
  const counts = { factories: 0, runs: 0, cancel: 0, config: 0, owner: 0, tokens: 0 };
  const directories = [];
  const options = { enabled: true, ownedProfileReady: true, expectedDocumentURL: URL, getWindow: () => env.window,
    available: () => env.available, busy: () => env.busy, getPolicyRevision: () => env.revision, ...settings.options };
  const ports = { ledger: settings.ledger || ledger(), tokenFactory() { counts.tokens++; return (++nextToken).toString(16).padStart(32, '0'); },
    createCaller(callerOptions) {
      counts.factories++;
      const actual = settings.real ? require('../lib/local-task-fixture-caller.contract').createFixtureCaller(callerOptions) : null;
      return {
        async run(...args) {
          counts.runs++;
          if (args.length) throw new Error('unexpected request data');
          const value = actual ? await actual.run() : settings.result ? settings.result() : success();
          if (actual?.evidenceDirectory()) directories.push(actual.evidenceDirectory());
          if (settings.wait) await settings.wait.promise;
          return value;
        },
        cancel() { counts.cancel++; actual?.cancel(); },
        configChanged() { counts.config++; actual?.configChanged(); },
        ownerGone() { counts.owner++; actual?.ownerGone(); },
      };
    }, ...settings.ports };
  const host = createFixtureUiHostForTest(options, ports);
  t.after(async () => {
    settings.wait?.resolve();
    await host.dispose();
    const parent = fs.realpathSync(os.tmpdir());
    for (const directory of directories) {
      if (path.dirname(path.resolve(directory)) !== parent || !/^whale-l0-c1-/.test(path.basename(directory))
          || fs.lstatSync(directory).isSymbolicLink()) throw new Error('refusing unknown test directory cleanup');
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  const start = intentId => host.start(event, { documentRef: host.state(event).documentRef, intentId: intentId || 'e'.repeat(32) });
  return { host, env, frame, contents, window, event, counts, directories, start,
    target: () => { const state = host.state(event); return { documentRef: state.documentRef, runId: state.runId }; } };
}
module.exports = { fixture, deferred, success, ledger, URL };
