'use strict';

// Explicit test worker. Fixed synthetic bytes only; never opens a caller pathname.
if (process.argv.length !== 3 || process.argv[2] !== '--synthetic-only') {
  process.stderr.write('synthetic_worker_disabled\n'); process.exitCode = 2;
} else {
  const wire = require('../../desktop/local-code-channel');
  const memory = require('../../desktop/local-code-snapshot');
  const { createOwnedArtifactStoreForTest } = require('../../desktop/local-code-artifact');
  const { createSyntheticCodeHostForTest } = require('../../desktop/local-code-host');
  const binding = { runId: 'a'.repeat(48), parentRef: 'b'.repeat(48), rootRef: 'c'.repeat(48),
    rootVersion: 'synthetic-v1', recipientVersion: 'local-only', generation: 1 };
  const snapshot = memory.createSyntheticSnapshotForTest({ enabled: true, entries: [
    { path: 'a.txt', kind: 'file', bytes: Buffer.from('old\n') },
    { path: 'b.txt', kind: 'file', bytes: Buffer.from('before') },
  ] });
  const store = createOwnedArtifactStoreForTest({ enabled: true });
  let consumed = 0, input = Buffer.alloc(0), total = 0, done = false;
  const host = createSyntheticCodeHostForTest({ enabled: true, snapshot, binding, store,
    current: () => ({ snapshot, binding }), deadline: performance.now() / 1000 + 10, expiresAtMs: Date.now() + 10000,
    take: () => ++consumed <= 30, audit: () => true }); // explicitly fake shared counter/ACK
  const timer = setTimeout(() => finish(2), 10000);
  function finish(code) {
    if (done) return;
    done = true; clearTimeout(timer); process.exitCode = code;
    const status = host.close();
    process.stderr.write(JSON.stringify({ code: 'synthetic_worker_closed', consumed, cleanup: status.cleanup,
      pendingPorts: status.pendingPorts, sourceModified: false, originalParentLedgerBound: false }) + '\n');
    process.stdin.destroy();
  }
  process.stdout.on('error', () => finish(2));
  process.stdin.on('error', () => finish(2));
  process.stdin.on('data', chunk => {
    if (done) return;
    total += chunk.length;
    if (total > 1048576 || input.length + chunk.length > wire.MAX_BYTES + 1) { finish(2); return; }
    input = Buffer.concat([input, chunk]);
    let cut;
    while (!done && (cut = input.indexOf(10)) !== -1) {
      const frame = input.subarray(0, cut); input = input.subarray(cut + 1);
      try { process.stdout.write(Buffer.concat([host.execute(frame), Buffer.from('\n')])); }
      catch { finish(2); }
    }
  });
  process.stdin.on('end', () => finish(input.length ? 2 : 0));
}
