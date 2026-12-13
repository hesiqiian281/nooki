'use strict';
// Actual publisher + readonly preflight + native two-phase writer. All paths
// are freshly created fixture directories, never destinations supplied by users.
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
const { createComputerOwnedDraftPublisher } = require('../desktop/computer-owned-draft-publisher');
const { inspectWindowsTextDestination } = require('../desktop/windows-text-destination');
const { writeWindowsOwnedText } = require('../desktop/windows-owned-text-write');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
(async () => {
  const root = await fs.mkdtemp(path.join(__dirname, '..', '.runtime-cache', 'owned-write-protocol-'));
  const results = [];
  for (const mode of ['unicode', 'empty', 'maximum', 'denied', 'changed-after-confirm', 'replay', 'cancel-at-commit']) {
    const directory = path.join(root, mode); await fs.mkdir(directory);
    const filePath = path.join(directory, 'new.txt'), text = mode === 'empty' ? '' : mode === 'maximum' ? 'x'.repeat(65536) : '鲸鱼娘 <b> & 😀\r\n';
    const taskRef = crypto.randomBytes(24).toString('hex'), appRef = crypto.randomBytes(24).toString('hex'), draftRef = crypto.randomBytes(24).toString('hex');
    const controller = new AbortController(); let version = 1, steps = 0, writes = 0;
    const publisher = createComputerOwnedDraftPublisher({ taskRef, appRef, draftRef, signal: controller.signal, expiresAtMs: Date.now() + 60000,
      getContext: () => ({ active: true, taskRef, appRef, policyRevision: 'd'.repeat(48), recipientRevision: hash('fixture-local') }),
      readDraft: () => ({ kind: 'app-owned-text', taskRef, appRef, draftRef, version, modified: true, text,
        textSha256: hash(text), utf8Bytes: Buffer.byteLength(text), utf16Length: text.length }),
      verifyScope: () => true, inspectDestination: args => inspectWindowsTextDestination(args),
      confirmWrite: () => { if (mode === 'changed-after-confirm') version++; return mode !== 'denied'; },
      consumeStep: () => { steps++; return true; }, write: args => {
        writes++;
        if (mode === 'cancel-at-commit') return writeWindowsOwnedText({ ...args, authorizeCommit: () => { controller.abort(); return true; } });
        return writeWindowsOwnedText(args);
      } });
    const result = await publisher.publish({ filePath });
    const expected = !['denied', 'changed-after-confirm', 'cancel-at-commit'].includes(mode);
    if (result.saved !== expected) throw Error(`fixture_failed_${mode}_${result.status}`);
    if (expected && (await fs.readFile(filePath)).toString('base64') !== Buffer.from(text).toString('base64')) throw Error('readback');
    if (!expected && await fs.stat(filePath).then(() => true, () => false)) throw Error('unexpected_file');
    if (mode === 'replay' && (await publisher.publish({ filePath })).status !== 'rejected') throw Error('replay');
    const issued = expected || mode === 'cancel-at-commit';
    if (steps !== (issued ? 1 : 0) || writes !== (issued ? 1 : 0)) throw Error('budget_or_write');
    if (mode === 'cancel-at-commit' && result.status !== 'uncertain') throw Error('cancel_not_uncertain');
    const stages = (await fs.readdir(directory)).filter(name => /^\.whale-owned-[a-f0-9]{32}\.tmp$/.test(name)).length;
    // Killing a child cannot guarantee its finally ran. Report retained own
    // stages, do not sweep arbitrary paths or call cancellation a rollback.
    results.push({ mode, ok: true, saved: result.saved, status: result.status, steps, writes, retainedStages: stages });
  }
  await fs.writeFile(path.join(root, 'result.json'), JSON.stringify({ ok: true, root, cases: results }, null, 2), { flag: 'wx' });
  process.stdout.write(JSON.stringify({ ok: true, root, cases: results }) + '\n');
})().catch(() => { process.stderr.write('owned_write_fixture_failed\n'); process.exitCode = 1; });
