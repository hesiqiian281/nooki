'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { completeReplacementDiff: diff } = require('./local-code-diff');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

test('shared formatter retains full old/new text and terminal newline facts', () => {
  const value = diff({ relativePath: 'src/a.js', operation: 'modify' }, Buffer.from('\ufeff旧\r\nlast'), Buffer.from('新🐳\n'));
  assert.equal(value, 'diff --git "a/src/a.js" "b/src/a.js"\n--- "a/src/a.js"\n+++ "b/src/a.js"\n@@ -1,2 +1,1 @@\n-\ufeff旧\r\n-last\n\\ No newline at end of file\n+新🐳\n');
});
test('empty, create and replacement-to-empty retain old formatting', () => {
  assert.match(diff({ relativePath: 'a.md', operation: 'create' }, Buffer.alloc(0), Buffer.from('x')), /--- \/dev\/null\n.*\n@@ -0,0 \+1,1 @@/);
  assert.match(diff({ relativePath: 'a.md', operation: 'modify' }, Buffer.from('x\n'), Buffer.alloc(0)), /@@ -1,1 \+0,0 @@\n-x\n$/);
});
test('formatter rejects invalid shape but offers no source/store/command port', () => {
  for (const args of [[null, Buffer.alloc(0), Buffer.alloc(0)], [{ relativePath: 'a', operation: 'delete' }, Buffer.alloc(0), Buffer.alloc(0)],
    [{ relativePath: 'a', operation: 'modify' }, 'text', Buffer.alloc(0)]]) assert.throws(() => diff(...args), /diff_invalid/);
  const source = fs.readFileSync(path.join(__dirname, 'local-code-diff.js'), 'utf8');
  assert(!source.includes('require('));
});
test('fixed preview worker stays inert without the exact explicit flag', () => {
  const module = { exports: {} }, process = { argv: ['node', 'worker'], exitCode: null };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../scripts/fixtures/model-read-preview-worker.cjs'), 'utf8'), {
    process, module, require: () => { throw Error('must not import or read input'); } });
  assert.equal(process.exitCode, 2);
});
