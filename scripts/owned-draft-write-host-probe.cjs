'use strict';
// Actual IPC/sole host/ledger/publisher/native read+writer in fresh private dirs.
// Synthetic consent/picker only; never user paths, models, captures or input.
const fs = require('node:fs/promises'), path = require('node:path');
const { createComputerOwnedDraftHost } = require('../desktop/computer-owned-draft-host');
const { registerComputerOwnedDraftIpc } = require('../desktop/computer-owned-draft-ipc');
const { inspectWindowsTextDestination } = require('../desktop/windows-text-destination');
const { writeWindowsOwnedText } = require('../desktop/windows-owned-text-write');
(async () => {
  const root = await fs.mkdtemp(path.join(__dirname, '..', '.runtime-cache', 'owned-write-host-')), results = [];
  for (const mode of ['saved', 'deny', 'existing', 'cancel-at-commit']) {
    const directory = path.join(root, mode); await fs.mkdir(directory); const filePath = path.join(directory, 'new.txt');
    const event = { senderFrame: {} }, handlers = new Map(); let nativeBusy = false, releaseChild, childClosed;
    const text = '真实自建测试文稿 <b> & 😀\r\n';
    const host = createComputerOwnedDraftHost({ trusted: e => e === event, available: () => true, busy: () => nativeBusy,
      confirm: () => true, publish: () => {}, selectWriteDestination: () => filePath,
      inspectDestination: args => inspectWindowsTextDestination(args), confirmWrite: () => mode !== 'deny',
      write: args => {
        nativeBusy = true; childClosed = new Promise(r => { releaseChild = r; });
        return writeWindowsOwnedText(mode === 'cancel-at-commit' ? { ...args, authorizeCommit: () => { host.cancel(); return false; } } : args,
          { onSettled: () => { nativeBusy = false; releaseChild(); } });
      } });
    registerComputerOwnedDraftIpc({ handle: (k, fn) => handlers.set(k, fn) }, host);
    const call = (name, raw) => handlers.get('computer:owned-draft-' + name)(event, raw);
    try {
      const d = (await call('start', { maxSteps: 10, maxDurationSeconds: 120 })).draft;
      const edit = await call('edit', { requestId: 'e'.repeat(48), draftRef: d.draftRef, expectedVersion: 0, text });
      const review = await call('select-write', { draftRef: d.draftRef, expectedVersion: edit.draft.version });
      if (!review.ok || review.mode !== 'write' || review.draft.text !== text) throw Error('review');
      if (mode === 'existing') await fs.writeFile(filePath, 'keep-existing', { flag: 'wx' });
      const request = { draftRef: d.draftRef, saveRef: review.saveRef, expectedVersion: review.draft.version };
      const result = await call('save-file', request);
      if (result.status !== (mode === 'saved' ? 'saved' : mode === 'cancel-at-commit' ? 'uncertain' : 'rejected')) throw Error('status');
      if (nativeBusy && (await call('start', { maxSteps: 10, maxDurationSeconds: 120 })).status !== 'busy') throw Error('native_gate');
      if (childClosed) await childClosed;
      const content = await fs.readFile(filePath, 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
      if (content !== (mode === 'saved' ? text : mode === 'existing' ? 'keep-existing' : null)) throw Error('file_contents');
      if ((await call('save-file', request)).ok) throw Error('replay');
      const state = call('state'); if (mode === 'saved' && state.steps !== 2) throw Error('budget');
      results.push({ mode, ok: true, status: result.status, saved: result.saved, metadataOnly: !JSON.stringify(state).includes(filePath),
        retainedStages: (await fs.readdir(directory)).filter(s => s.startsWith('.whale-owned-')).length });
    } finally { host.cancel(); }
  }
  const result = { ok: true, root, cases: results }; await fs.writeFile(path.join(root, 'result.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
  process.stdout.write(JSON.stringify(result) + '\n');
})().catch(error => { process.stderr.write('owned_write_host_fixture_failed: ' + error.message + '\n'); process.exitCode = 1; });
