'use strict';
// Synthetic own NTFS directory only. Real read-only helper + actual host/ledger;
// fake picker and fake local confirmation. No UI/user window/model/input or file publication.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { createComputerOwnedDraftHost } = require('../desktop/computer-owned-draft-host');
const { inspectWindowsTextDestination } = require('../desktop/windows-text-destination');
const profile = path.resolve(__dirname, '..', '.runtime-cache', `owned-draft-destination-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
fs.mkdirSync(profile, { recursive: true });
const destination = path.join(profile, 'never-created.txt'), event = { senderFrame: {} };
const receipts = [];
const host = createComputerOwnedDraftHost({ trusted: value => value === event, available: () => true, busy: () => false,
  confirm: () => true, selectDestination: () => destination, confirmSave: () => true, publish: () => {},
  inspectDestination: async args => { const receipt = await inspectWindowsTextDestination(args); receipts.push(receipt); return receipt; } });
const deadline = setTimeout(() => { host.cancel(); process.stderr.write('own NTFS probe timeout\n'); process.exitCode = 1; }, 25000);
(async () => {
  let result;
  try {
    const made = await host.start(event, { maxSteps: 10, maxDurationSeconds: 120 });
    if (!made.ok) throw Error('create_failed');
    const edited = host.edit(event, { requestId: crypto.randomBytes(24).toString('hex'), draftRef: made.draft.draftRef,
      expectedVersion: 0, text: '仅内存合成草稿🐳\n不会写入目标文件。' });
    if (!edited.ok) throw Error('edit_failed');
    const review = await host.selectSave(event, { draftRef: edited.draft.draftRef, expectedVersion: edited.draft.version });
    if (!review.ok) throw Error('destination_unverified');
    const checked = await host.confirmCheck(event, { draftRef: edited.draft.draftRef, saveRef: review.saveRef, expectedVersion: review.draft.version });
    result = { kind: 'own-ntfs-readonly-only', checked: checked.ok === true && checked.status === 'checked', saved: checked.saved,
      preflights: receipts.length, stableParent: receipts.length === 4 && receipts.every(row => row?.parentIdentity === receipts[0]?.parentIdentity),
      newFileStillAbsent: !fs.existsSync(destination), bodyRemains: host.preview(event, { draftRef: edited.draft.draftRef }).draft?.version === 1 };
    result.ok = result.checked && result.saved === false && result.stableParent && result.newFileStillAbsent && result.bodyRemains;
  } catch { result = { kind: 'own-ntfs-readonly-only', ok: false, status: 'probe_failed', preflights: receipts.length }; }
  finally { clearTimeout(deadline); host.cancel(); }
  fs.writeFileSync(path.join(profile, 'result.json'), JSON.stringify(result, null, 2));
  process.stdout.write(JSON.stringify({ ...result, profile }) + '\n'); process.exitCode = result.ok ? 0 : 1;
})().catch(() => { clearTimeout(deadline); host.cancel(); process.exitCode = 1; });
