'use strict';
// Review evidence only: synthetic STRINGS/manifests against existing pure contracts.
// No filesystem/native/picker/child/model port, no source issuer or runtime permit.
const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== '--check') {
  console.log('disabled: --check required; synthetic lexical review only, no source permission'); process.exitCode = 2;
} else {
  const contract = require('../desktop/project-read-copy-contract');
  const { selectedRootSyntax } = require('../desktop/project-read-authority');
  const rows = [];
  function observe(id, input, expected, operation, note) {
    let accepted = false, code = null;
    try { const result = operation(); accepted = result !== false && result !== null; }
    catch (error) { code = error.code || error.message; }
    rows.push({ id, input, expectedCurrentAccepted: expected, actualCurrentAccepted: accepted, code, note });
    if (accepted !== expected) throw Error('review_baseline_mismatch:' + id);
  }
  const files = ['README.md', 'src/main.js', 'src/math.py', 'notes.txt'];
  observe('F01', files, true, () => contract.freezeFiles(files), 'Proposed first trial fits the existing finite syntax; not permission.');
  for (const [id, value] of [['F02', []], ['F03', Array.from({ length: 17 }, (_, i) => `f${i}.md`)],
    ['F04', ['README.md', 'readme.md']], ['F05', ['a.js', 'a.js/b.md']], ['F06', ['../other.md']], ['F07', ['/outside.md']],
    ['F08', ['R:/outside.md']], ['F09', ['.env']], ['F10', ['.git/config.md']], ['F11', ['data/chat.json']],
    ['F12', ['logs/a.txt']], ['F13', ['node_modules/a.js']], ['F14', ['secret-key.txt']], ['F15', ['id_rsa.txt']],
    ['F16', ['a.txt:stream']], ['F17', ['a\\b.js']], ['F18', ['a./b.md']], ['F19', ['con.txt']],
    ['F20', ['中文.md']], ['F21', ['a.exe']], ['F22', ['a/b/c/d/e/f/g/h/i.md']], ['F23', ['a//b.md']]])
    observe(id, value, false, () => contract.freezeFiles(value), 'Existing lexical rejection; no target was opened.');
  observe('G01', ['config.json'], true, () => contract.freezeFiles(['config.json']), 'Known gap: extension/name acceptance is not a non-sensitive content proof; proposed first R3 trial excludes configuration JSON.');
  observe('G02', ['token.json'], true, () => contract.freezeFiles(['token.json']), 'Known gap: current syntax is not a complete secret-filename classifier.');
  observe('G03', ['a.md', 'b.md', 'c.md', 'd.md', 'e.md'], true, () => contract.freezeFiles(['a.md', 'b.md', 'c.md', 'd.md', 'e.md']), 'Existing limit is 16; proposed first R3 source gate must separately restrict selection to four.');
  // Existing original-parent construction normalizes its private deny list first.
  const root = 'R:\\SyntheticReview\\copy-001', denied = ['R:\\Windows', 'R:\\LiveProject'].map(value => value.toLowerCase());
  observe('R01', root, true, () => contract.rootAllowed(root, denied), 'Synthetic string only; does not prove existence, local NTFS or independence.');
  for (const [id, value] of [['R02', 'R:\\'], ['R03', '\\\\server\\share\\copy'], ['R04', '\\\\?\\R:\\copy'],
    ['R05', 'R:\\copy:stream'], ['R06', 'R:\\a\\..\\b'], ['R07', 'R:\\Windows\\copy'],
    ['R08', 'R:\\LiveProject'], ['R09', 'R:\\copy.'], ['R10', 'R:\\profiles\\copy']])
    observe(id, value, false, () => contract.rootAllowed(value, denied), 'Existing lexical/root-deny rejection only.');
  observe('G04', 'R:\\用户副本', true, () => selectedRootSyntax('R:\\用户副本'), 'Existing syntax permits a Unicode root; first R3 trial proposes ASCII roots to narrow new equivalence work.');
  observe('G05', 'R:\\Users\\Person\\AppData\\copy', true, () => contract.rootAllowed('R:\\Users\\Person\\AppData\\copy', denied), 'Known gap: host must provide exact protected-root exclusions; a small example deny list does not establish sensitivity.');
  observe('G06', { root: 'R:\\Windows\\copy', unpreparedDeny: ['R:\\Windows'] }, true, () => contract.rootAllowed('R:\\Windows\\copy', ['R:\\Windows']), 'Leaf helper precondition: prepared lowercase deny list required. Existing original parent already does this; not a production bypass finding.');
  const identity = (id, volumeId = 'review-volume') => ({ volumeId, fileId: id, generation: 'review-generation' });
  const limits = contract.freezeLimits(), selected = contract.freezeFiles(['a.md', 'b.js']);
  const manifest = () => ({ rootIdentity: identity('root'), selectionComplete: true,
    files: [{ relative: 'a.md', byteCount: 10, identity: identity('a') }, { relative: 'b.js', byteCount: 20, identity: identity('b') }] });
  observe('M01', { files: selected, sizes: [10, 20] }, true, () => contract.freezeManifest(manifest(), selected, limits), 'Shape/digest only; identities are synthetic, not native attestations.');
  for (const [id, change] of [['M02', m => { m.files.pop(); }], ['M03', m => { m.files.push({ ...m.files[0] }); }],
    ['M04', m => { m.files[0].byteCount = 65537; }], ['M05', m => { m.files[0].identity = identity('b'); }],
    ['M06', m => { m.files[0].identity = identity('a', 'other-volume'); }], ['M07', m => { m.files[0].relative = 'not-selected.md'; }],
    ['M08', m => { m.selectionComplete = false; }], ['M09', m => { m.files[0].content = 'synthetic only'; }]]) {
    const m = manifest(); change(m); observe(id, { syntheticMutation: id }, false, () => contract.freezeManifest(m, selected, limits), 'Existing finite manifest rejection; no content/OS access.');
  }
  console.log(JSON.stringify({ schema: 'r3-source-admission-review-observations-v1', passed: true, checks: rows.length,
    reviewOnly: true, syntheticOnly: true, nativeEvidence: false, sourceAuthorityIssued: false, realRootAuthorized: false,
    filesystemTargetReads: 0, modelCalls: 0, formalAgentAttached: false, runtimeR3GateImplemented: false,
    proposedFirstTrial: { maxSelectedFiles: 4, relativeNamesASCII: true, rootASCII: true, extensions: ['.md', '.txt', '.js', '.py'], jsonInFirstTrial: false },
    existingLimits: contract.LIMITS, rows }, null, 2));
}
