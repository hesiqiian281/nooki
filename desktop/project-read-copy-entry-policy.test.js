'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { freezeCopyEntryPolicy } = require('./project-read-copy-entry-policy');
const { VERSION } = require('./project-read-source-candidate');
const options = () => ({ enabled: true, isPackaged: false, projectRoot: 'R:\\Application',
  maximumScope: { rootPath: 'R:\\IndependentCopy\\sample', relativeFiles: ['README.md', 'src/hello.js'],
    candidateRevision: VERSION, policyRevision: 'p', recipientRevision: 'r' }, deniedRoots: ['C:\\Users', 'C:\\Windows'] });
test('copy entry policy is inert while disabled; packaged rejects before reading root', () => {
  assert.equal(freezeCopyEntryPolicy(), null);
  assert.equal(freezeCopyEntryPolicy({ enabled: false, get projectRoot() { throw Error('accessed'); } }), null);
  assert.throws(() => freezeCopyEntryPolicy({ enabled: true, isPackaged: true, get maximumScope() { throw Error('accessed'); } }), /copy_entry_configuration_invalid/);
});
for (const root of ['R:\\Application', 'r:\\application\\docs', 'R:\\Application\\docs\\examples\\r3-copy-sample',
  'R:\\Application\\owned-copy-fixtures\\test', 'R:\\Application\\engine', 'R:\\Application\\.runtime-cache', 'R:\\Application\\new-not-in-deny-list', 'R:\\']) {
  test('real-copy branch excludes live project and all descendants/ancestors: ' + root, () => {
    const o = options(); o.maximumScope.rootPath = root; assert.throws(() => freezeCopyEntryPolicy(o));
  });
}
test('copy entry preserves host protection and freezes caller data; prefix sibling stays independent', () => {
  const o = options(); o.maximumScope.rootPath = 'R:\\Application-copy';
  const result = freezeCopyEntryPolicy(o);
  assert(Object.isFrozen(result)); assert(Object.isFrozen(result.maximumScope)); assert(Object.isFrozen(result.maximumScope.relativeFiles));
  assert.deepEqual(result.deniedRoots, ['c:\\users', 'c:\\windows', 'r:\\application']);
  o.deniedRoots.push('R:\\IndependentCopy'); o.maximumScope.relativeFiles.push('extra.py');
  assert.equal(result.maximumScope.relativeFiles.length, 2);
  assert(!Object.hasOwn(result, 'permit')); assert(!Object.hasOwn(result, 'approved'));
});
for (const kind of ['home', 'old-version', 'short-project', 'extra-approved', 'extra-override', 'root-getter', 'nonboolean']) {
  test('copy entry refuses invalid or widened host data: ' + kind, () => {
    const o = options();
    if (kind === 'home') o.maximumScope.rootPath = 'C:\\Users\\Public\\copy';
    if (kind === 'old-version') o.maximumScope.candidateRevision = 'r3d-source-candidate-v1';
    if (kind === 'short-project') o.projectRoot = 'R:\\APPLIC~1';
    if (kind === 'extra-approved') o.approved = true;
    if (kind === 'extra-override') o.allowOwnedFixture = true;
    if (kind === 'root-getter') Object.defineProperty(o, 'projectRoot', { enumerable: true, get() { throw Error('accessor ran'); } });
    if (kind === 'nonboolean') o.enabled = 'true';
    assert.throws(() => freezeCopyEntryPolicy(o), /(?:copy_entry_configuration|source_scope)_invalid/);
  });
}
