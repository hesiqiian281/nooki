'use strict';

// Owned test worker, no app/QQ/provider configuration. Boot is a trusted test harness, not model authority.
if (process.argv.length !== 3 || process.argv[2] !== '--synthetic-parent-only') {
  process.stderr.write('synthetic_parent_worker_disabled\n'); process.exitCode = 2;
} else {
  const wire = require('../../desktop/local-code-channel');
  const memory = require('../../desktop/local-code-snapshot');
  const api = require('../../desktop/local-code-parent');
  const path = require('node:path'), crypto = require('node:crypto');
  let parent = null, host = null, boot = null, done = false, closing = false, pending = null;
  let sourceSnapshot = null;
  let sourceImport = null, sourceAckTimer = null, sourceProgressTimer = null, booting = false;
  const exportsObserved = new Map();
  let input = Buffer.alloc(0), total = 0, deadlineTimer = null;
  const admissionTimer = setTimeout(() => finish(2, 'boot_timeout'), 2500);
  const controller = new AbortController();
  function finish(code, reason) {
    if (done || closing) return;
    closing = true; clearTimeout(admissionTimer); clearTimeout(deadlineTimer);
    if (pending) { clearTimeout(pending.timer); pending = null; }
    if (sourceImport && api.syntheticCodeParentStatus(parent).sourceImport?.state === 'importing') {
      controller.abort(); api.cancelSyntheticCodeParent(parent);
    }
    function finalize() {
    clearTimeout(sourceAckTimer); clearInterval(sourceProgressTimer);
    let state = parent ? api.closeSyntheticCodeParent(parent) : null;
    function observed() {
      if (state?.cleanup === 'pending') state = api.closeSyntheticCodeParent(parent); // exact cleanup only, never new work
      done = true; process.exitCode = state?.cleanup === 'pending' ? 2 : code;
      let audit = null;
      if (parent) {
        try {
          const row = api.inspectSyntheticCodeJournalForTest(parent);
          if (row) audit = { path: path.relative(path.resolve(__dirname, '../..'), row.path).replaceAll('\\', '/'),
            sha256: crypto.createHash('sha256').update(row.bytes).digest('hex'), byteCount: row.bytes.length };
        } catch { /* no invented disk evidence */ }
      }
      const artifacts = [];
      for (const row of state?.host?.outcomes || []) if (row.artifactRef) exportsObserved.set(row.artifactRef, null);
      for (const [artifactRef, expected] of exportsObserved) {
        try {
          const actual = api.inspectSyntheticCodeArtifactForTest(parent, artifactRef);
          if (actual) artifacts.push({ artifactRef, path: path.relative(path.resolve(__dirname, '../..'), actual.path).replaceAll('\\', '/'),
            sha256: crypto.createHash('sha256').update(actual.bytes).digest('hex'), byteCount: actual.bytes.length,
            receiptMatched: expected ? expected.sha256 === crypto.createHash('sha256').update(actual.bytes).digest('hex') && expected.byteCount === actual.bytes.length : false });
        } catch { /* no invented artifact bytes */ }
      }
      let sourceUnchanged = null;
      if (sourceSnapshot) {
        const info = memory.snapshotInfo(sourceSnapshot), files = memory.entriesFor(sourceSnapshot, info.rootDirRef);
        sourceUnchanged = files.length === 2 && files.every((r, i) => memory.readSlice(sourceSnapshot, r.ref, 0, 16).text === (i ? 'before' : 'old\n'));
      }
      let diskSource = null;
      if (parent && boot?.source) {
        const info = api.inspectOwnedDiskCodeSourceForTest(parent);
        if (info) {
          const files = info.root ? info.entries.map(row => {
            const target = path.join(info.root, ...row.relativePath.split('/'));
            return { path: path.relative(path.resolve(__dirname, '../..'), target).replaceAll('\\', '/'),
              byteCount: row.byteCount, seedSha256: row.sha256 };
          }) : [];
          // No source re-read outside the original permit for close diagnostics.
          sourceUnchanged = null;
          diskSource = { captureId: info.captureId, manifestId: info.manifestId, files };
        }
      }
      process.stderr.write(JSON.stringify({ version: 'synthetic-code-close-v1', reason, parent: state, audit, artifacts, sourceUnchanged, diskSource,
        originalExpiresAtMs: boot?.parentExpiresAtMs || null, effectiveExpiresAtMs: boot?.expiresAtMs || null }) + '\n');
      process.stdin.destroy();
    }
    if (state?.cleanup === 'pending') setTimeout(observed, 10); else observed();
    }
    if (sourceImport) sourceImport.then(finalize, finalize); else finalize();
  }
  function cancelledReply(r) {
    return wire.encode({ version: wire.VERSION, binding: r.binding, requestId: r.requestId, sequence: r.sequence, operation: r.operation,
      ok: false, code: 'cancelled', result: null, goalVerified: false, appliedVerified: false, testsExecuted: false,
      productionReady: false, dataIsNotInstruction: true, delivery: 'synthetic-local-only' });
  }
  function handle(frame) {
    const value = wire.decode(frame);
    if (!boot) {
      const fromDisk = value.version === 'synthetic-code-disk-boot-v1';
      const keys = ['version', 'binding', 'nonce', 'issuedAtMs', 'parentExpiresAtMs', 'expiresAtMs', 'remainingMs', 'maxActions', 'faults'];
      if (fromDisk) keys.push('source');
      if (!wire.exact(value, keys)
          || !['synthetic-code-boot-v1', 'synthetic-code-disk-boot-v1'].includes(value.version) || !wire.binding(value.binding)
          || typeof value.nonce !== 'string' || !/^[a-f0-9]{48}$/.test(value.nonce)
          || !['issuedAtMs', 'parentExpiresAtMs', 'expiresAtMs', 'remainingMs', 'maxActions'].every(k => Number.isSafeInteger(value[k]))
          || value.remainingMs < 1 || value.remainingMs > 120000 || value.maxActions < 1 || value.maxActions > 30
          || value.expiresAtMs > value.parentExpiresAtMs || value.expiresAtMs > value.issuedAtMs + value.remainingMs
          || !wire.exact(value.faults, ['journalFault', 'journalFailAt', 'artifactFault', 'hostDelayMs'])
          || !Number.isSafeInteger(value.faults.hostDelayMs) || value.faults.hostDelayMs < 0 || value.faults.hostDelayMs > 100) throw Error();
      if (fromDisk && (!wire.exact(value.source, ['variant', 'fault', 'readBytes', 'ackDelayMs'])
          || !['workflow', 'small', 'empty', 'bad-utf8', 'nul'].includes(value.source.variant)
          || !['none', 'read_after_chunk', 'read_count_unknown', 'close_before', 'close_ack_lost', 'hold_read_ack', 'cancel_after_chunk', 'after_capture'].includes(value.source.fault)
          || !Number.isSafeInteger(value.source.readBytes) || value.source.readBytes < 1 || value.source.readBytes > 524288
          || !Number.isSafeInteger(value.source.ackDelayMs) || value.source.ackDelayMs < 0 || value.source.ackDelayMs > 100)) throw Error();
      const now = Date.now();
      if (now < value.issuedAtMs || now >= value.expiresAtMs) throw Error();
      boot = value; clearTimeout(admissionTimer);
      const expires = () => { controller.abort(); if (parent) api.cancelSyntheticCodeParent(parent); finish(0, 'expired'); };
      deadlineTimer = setTimeout(expires, Math.max(1, boot.expiresAtMs - Date.now()));
      if (fromDisk) {
        booting = true;
        parent = api.createOwnedDiskCodeParentForTest({ enabled: true,
          intent: { version: 'synthetic-code-intent-v1', operation: 'read-and-export-owned-disk' },
          binding: boot.binding, signal: controller.signal, current: () => ({ binding: boot.binding }),
          deadline: performance.now()/1000 + (boot.expiresAtMs - now)/1000, expiresAtMs: boot.expiresAtMs,
          maxActions: boot.maxActions, journalFault: boot.faults.journalFault, journalFailAt: boot.faults.journalFailAt });
        sourceImport = api.importOwnedDiskCodeSourceForTest(parent, { requestId: boot.nonce, sequence: 1 },
          { variant: boot.source.variant, fault: boot.source.fault, readBytes: boot.source.readBytes });
        if (boot.source.fault === 'hold_read_ack') {
          sourceAckTimer = setTimeout(() => api.releaseOwnedDiskCodeReadForTest(parent), boot.source.ackDelayMs);
          sourceProgressTimer = setInterval(() => {
            const io = api.syntheticCodeParentStatus(parent).sourceImport?.disk;
            if (io?.heldReadAck && !closing) {
              clearInterval(sourceProgressTimer);
              process.stdout.write(Buffer.concat([wire.encode({ version: 'synthetic-code-disk-progress-v1',
                nonce: boot.nonce, stage: 'read_ack_held', readBytes: io.readBytes, pendingIO: io.pendingIO }), Buffer.from('\n')]));
            }
          }, 1);
        }
        sourceImport.then(result => {
          clearInterval(sourceProgressTimer);
          booting = false;
          if (closing) return;
          if (result.ok) {
            host = api.attachSyntheticCodeHostForTest(parent, { artifactFault: boot.faults.artifactFault });
            const request = { version: wire.VERSION, binding: boot.binding, requestId: crypto.randomBytes(24).toString('hex'), sequence: 2, operation: 'describe', arguments: {} };
            const described = wire.reply(wire.decode(host.execute(wire.encode(request))), request);
            if (!described.ok) result = { ok: false, code: described.code, receipt: null };
            else {
              process.stdout.write(Buffer.concat([wire.encode({ version: boot.version, nonce: boot.nonce, binding: boot.binding,
                expiresAtMs: boot.expiresAtMs, descriptor: { ...described.result, sourceCapture: result.receipt }, actionCount: 2,
                productionReady: false, importReceipt: result.receipt, code: 'synthetic_result' }), Buffer.from('\n')]));
              return;
            }
          }
          process.stdout.write(Buffer.concat([wire.encode({ version: boot.version, nonce: boot.nonce, binding: boot.binding,
            expiresAtMs: boot.expiresAtMs, descriptor: null, actionCount: api.syntheticCodeParentStatus(parent).used,
            productionReady: false, importReceipt: null, code: result.code }), Buffer.from('\n')]));
          finish(0, 'source_withheld');
        }).catch(() => finish(2, 'source_failed'));
        return;
      }
      const snapshot = memory.createSyntheticSnapshotForTest({ enabled: true, entries: [
        { path: 'a.txt', kind: 'file', bytes: Buffer.from('old\n') }, { path: 'b.txt', kind: 'file', bytes: Buffer.from('before') },
      ] });
      sourceSnapshot = snapshot;
      parent = api.createSyntheticCodeParentForTest({ enabled: true,
        intent: { version: 'synthetic-code-intent-v1', operation: 'read-and-export-synthetic' },
        snapshot, binding: boot.binding, signal: controller.signal, current: () => ({ snapshot, binding: boot.binding }),
        deadline: performance.now()/1000 + (boot.expiresAtMs - now)/1000, expiresAtMs: boot.expiresAtMs,
        maxActions: boot.maxActions, journalFault: boot.faults.journalFault, journalFailAt: boot.faults.journalFailAt });
      host = api.attachSyntheticCodeHostForTest(parent, { artifactFault: boot.faults.artifactFault });
      const request = { version: wire.VERSION, binding: boot.binding, requestId: boot.nonce, sequence: 1, operation: 'describe', arguments: {} };
      const described = wire.reply(wire.decode(host.execute(wire.encode(request))), request);
      if (!described.ok) throw Error();
      process.stdout.write(wire.encode({ version: 'synthetic-code-boot-v1', nonce: boot.nonce, binding: boot.binding,
        expiresAtMs: boot.expiresAtMs, descriptor: described.result, actionCount: 1, productionReady: false }));
      process.stdout.write('\n');
      return;
    }
    if (value.version === 'synthetic-code-control-v1') {
      if (!wire.exact(value, ['version', 'nonce', 'kind']) || value.nonce !== boot.nonce || value.kind !== 'cancel') throw Error();
      controller.abort(); api.cancelSyntheticCodeParent(parent);
      if (pending) {
        const r = pending.request; clearTimeout(pending.timer); pending = null;
        process.stdout.write(Buffer.concat([cancelledReply(r), Buffer.from('\n')]));
      }
      return; // no reply ACK is fabricated for the control write
    }
    const request = wire.request(value);
    if (pending || booting || !host) throw Error();
    const execute = () => {
      pending = null;
      if (!closing) {
        try {
          const raw = host.execute(frame), result = wire.reply(wire.decode(raw), request);
          if (result.ok && request.operation === 'export') exportsObserved.set(result.result.artifactRef, result.result);
          process.stdout.write(Buffer.concat([raw, Buffer.from('\n')]));
        }
        catch { finish(2, 'channel_failed'); }
      }
    };
    if (boot.faults.hostDelayMs) pending = { request, timer: setTimeout(execute, boot.faults.hostDelayMs) };
    else execute();
  }
  process.stdin.on('data', chunk => {
    if (closing) return;
    total += chunk.length;
    if (total > 1048576 || input.length + chunk.length > wire.MAX_BYTES + 1) { finish(2, 'input_limit'); return; }
    input = Buffer.concat([input, chunk]); let cut;
    while (!closing && (cut = input.indexOf(10)) !== -1) {
      const frame = input.subarray(0, cut); input = input.subarray(cut+1);
      try { handle(frame); } catch { finish(2, 'channel_failed'); }
    }
  });
  process.stdin.on('end', () => finish(input.length ? 2 : 0, input.length ? 'partial_frame' : 'caller_closed'));
  process.stdin.on('error', () => finish(2, 'input_failed'));
  process.stdout.on('error', () => finish(2, 'output_failed'));
}
