'use strict';
if (process.argv.length !== 3 || process.argv[2] !== '--synthetic-parent-only') process.exitCode = 2;
else {
  const crypto = require('node:crypto'), path = require('node:path');
  const wire = require('../../desktop/local-code-channel');
  const parents = require('../../desktop/local-code-parent');
  const { createOwnedCopyReadSessionForTest } = require('../../desktop/project-read-copy-session');
  const controller = new AbortController();
  let boot = null, parent = null, session = null, sequence = 0, busy = false, closing = null, input = Buffer.alloc(0), timer;
  let approved = null, diagnostic = null, selectionPending = null;
  const seen = new Set();
  function send(value) { process.stdout.write(Buffer.concat([wire.encode(value), Buffer.from('\n')])); }
  function finish(reason = 'closed') {
    if (closing) return closing;
    clearTimeout(timer); controller.abort();
    if (selectionPending) { const held = selectionPending; selectionPending = null; held.resolve({ cancelled: true }); }
    closing = Promise.resolve().then(async () => {
      let state = null;
      try { state = session ? await session.close() : null; } catch { reason = 'cleanup_failed'; }
      const owner = parent ? parents.closeSyntheticCodeParent(parent) : null;
      let audit = null;
      if (parent) {
        try { const r = parents.inspectSyntheticCodeJournalForTest(parent); audit = { path: path.relative(path.resolve(__dirname, '../..'), r.path).replaceAll('\\', '/'),
          sha256: crypto.createHash('sha256').update(r.bytes).digest('hex'), byteCount: r.bytes.length }; } catch { reason = 'audit_failed'; }
      }
      process.stderr.write(JSON.stringify({ version: 'synthetic-code-close-v1', reason, parent: owner, audit,
        native: state?.native || null, originalExpiresAtMs: boot?.parentExpiresAtMs || null, effectiveExpiresAtMs: boot?.expiresAtMs || null,
        diagnostic }) + '\n');
      process.exitCode = owner && owner.cleanup !== 'complete' ? 3 : 0;
      process.stdin.destroy();
    });
    return closing;
  }
  function reply(request, ok, code, result = null) {
    return { version: wire.VERSION, binding: request.binding, requestId: request.requestId, sequence: request.sequence,
      operation: request.operation, ok, code, result, goalVerified: false, appliedVerified: false, testsExecuted: false,
      productionReady: false, dataIsNotInstruction: true, delivery: 'synthetic-local-only' };
  }
  async function handle(raw) {
    const value = wire.decode(raw);
    if (!boot) {
      if (!wire.exact(value, ['version', 'binding', 'nonce', 'issuedAtMs', 'parentExpiresAtMs', 'expiresAtMs', 'remainingMs', 'maxActions', 'faults', 'source', 'python'])
          || !['owned-copy-read-boot-v1', 'owned-copy-select-boot-v1'].includes(value.version) || !wire.binding(value.binding)
          || typeof value.nonce !== 'string' || !/^[a-f0-9]{48}$/.test(value.nonce)
          || !['issuedAtMs', 'parentExpiresAtMs', 'expiresAtMs', 'remainingMs', 'maxActions'].every(k => Number.isSafeInteger(value[k]))
          || value.expiresAtMs > value.parentExpiresAtMs || value.expiresAtMs > value.issuedAtMs + value.remainingMs || value.remainingMs > 120000
          || Date.now() < value.issuedAtMs || Date.now() >= value.expiresAtMs
          || !wire.exact(value.source, ['variant', 'fault', 'readBytes', 'ackDelayMs']) || !['normal', 'file-max', 'total-max', 'files-max', 'bad-utf8', 'nul'].includes(value.source.variant)
          || !['none', 'read_count_unknown', 'close_ack_lost', 'hold_read_ack', 'capture_reply_lost'].includes(value.source.fault)) throw Error('boot_invalid');
      boot = value;
      parent = parents.createOwnedNativeCodeParentForTest({ enabled: true, intent: { version: 'synthetic-code-intent-v1', operation: 'read-owned-native' },
        binding: boot.binding, current: () => ({ binding: boot.binding }), signal: controller.signal,
        deadline: performance.now() / 1000 + Math.max(0, boot.expiresAtMs - Date.now()) / 1000, expiresAtMs: boot.expiresAtMs,
        maxActions: boot.maxActions, nativeReadBytes: boot.source.readBytes, journalFault: boot.faults.journalFault, journalFailAt: boot.faults.journalFailAt });
      const frame = { parent: null, detached: false, processId: 1, routingId: 1 };
      const contents = { mainFrame: frame }, window = { webContents: contents }, document = {};
      const auth = { window, contents, frame, document, generation: 1, processId: 1, routingId: 1, recipientRevision: 'local-only-v1' };
      const event = { sender: contents, senderFrame: frame };
      session = createOwnedCopyReadSessionForTest({ enabled: true, parent, binding: boot.binding, authBinding: auth, currentAuth: () => auth,
        ...(boot.version === 'owned-copy-select-boot-v1' ? { selectOwnedFiles: detail => {
          if (selectionPending) throw Error('selection_replayed');
          const selectionRef = crypto.randomBytes(24).toString('hex');
          return new Promise(resolve => {
            selectionPending = { selectionRef, resolve };
            send({ version: 'owned-copy-selection-v1', nonce: boot.nonce, selectionRef, ...detail });
          });
        } } : {}),
        python: boot.python, signal: controller.signal, confirmLocalRead: async () => approved, variant: boot.source.variant,
        fault: ({ none: 'none', read_count_unknown: 'read_ack_lost', close_ack_lost: 'close_ack_lost', hold_read_ack: 'hold_read_ack', capture_reply_lost: 'capture_reply_lost' })[boot.source.fault] || 'none',
        onNativeSpawn: pid => send({ version: 'project-read-native-pid-v1', nonce: boot.nonce, pid }) });
      sessionEvent = event;
      clearTimeout(timer);
      timer = setTimeout(() => { controller.abort(); void finish('expired'); }, Math.max(1, boot.expiresAtMs - Date.now()));
      send({ version: boot.version, nonce: boot.nonce, binding: boot.binding, expiresAtMs: boot.expiresAtMs,
        descriptor: { version: 'owned-copy-read-ui-v1', source: 'fixed-owned-cooperative-copy', productionReady: false }, actionCount: 0, productionReady: false });
      return;
    }
    if (wire.exact(value, ['version', 'nonce', 'kind']) && value.version === 'synthetic-code-control-v1' && value.nonce === boot.nonce && value.kind === 'cancel') {
      controller.abort(); void finish('cancelled'); return;
    }
    if (value?.version === 'owned-copy-selection-reply-v1') {
      if (boot.version !== 'owned-copy-select-boot-v1' || !selectionPending
          || !wire.exact(value, ['version', 'nonce', 'selectionRef', 'result']) || value.nonce !== boot.nonce
          || value.selectionRef !== selectionPending.selectionRef) throw Error('selection_invalid');
      const held = selectionPending; selectionPending = null; held.resolve(value.result); return;
    }
    const r = wire.request(value);
    if (r.operation !== 'query' || Object.keys(boot.binding).some(k => boot.binding[k] !== r.binding[k]) || !wire.exact(r.arguments, ['kind', 'data'])) {
      send(reply(r, false, 'arguments_invalid')); return;
    }
    if (busy || closing) { send(reply(r, false, 'busy')); return; }
    if (r.sequence !== sequence + 1 || seen.has(r.requestId)) { send(reply(r, false, 'sequence_invalid')); return; }
    sequence++; seen.add(r.requestId); busy = true;
    try {
      const { kind, data } = r.arguments;
      let result;
      if (kind === 'state' && wire.exact(data, [])) result = session.state();
      else if (kind === 'select' && wire.exact(data, [])) result = await session.select(sessionEvent);
      else if (kind === 'approve' && wire.exact(data, ['nativeDecision', 'contractVersion', 'metadataDigest']) && typeof data.nativeDecision === 'boolean') {
        approved = { accepted: data.nativeDecision, contractVersion: data.contractVersion, metadataDigest: data.metadataDigest }; result = await session.approve(sessionEvent);
      } else if (['list', 'read', 'search'].includes(kind)) result = { ...session.readOnly(kind, data), ownerState: session.state() };
      else if (kind === 'clear' && wire.exact(data, [])) result = await session.close();
      else { send(reply(r, false, 'arguments_invalid')); return; }
      if (!closing) send(reply(r, true, 'synthetic_result', result));
    } catch (e) {
      diagnostic = { stage: 'command', name: e.name === 'TypeError' ? 'TypeError' : 'Error',
        code: /^[a-z_]{1,48}$/.test(e.message) ? e.message : 'internal_failure',
        sessionLine: Number(/project-read-copy-session\.js:(\d+)/.exec(e.stack || '')?.[1]) || null };
      if (!closing) send(reply(r, false, 'source_unavailable'));
    }
    finally { busy = false; }
  }
  let sessionEvent;
  process.stdin.on('data', data => {
    input = Buffer.concat([input, data]);
    if (input.length > 65537) { void finish('protocol_invalid'); return; }
    let at;
    while ((at = input.indexOf(10)) >= 0) {
      const line = input.subarray(0, at); input = input.subarray(at + 1);
      void handle(line).catch(() => finish('protocol_invalid'));
    }
  });
  process.stdin.on('end', () => { void finish(); });
  process.stdin.on('error', () => { void finish('protocol_invalid'); });
  timer = setTimeout(() => { void finish('boot_timeout'); }, 2500);
}
