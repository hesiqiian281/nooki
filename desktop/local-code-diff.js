'use strict';
// Pure full-file replacement formatter shared with CA3. No store or authority.
function lines(bytes) {
  if (!bytes.length) return [];
  const parts = bytes.toString('utf8').split('\n'), terminated = parts.at(-1) === '';
  if (terminated) parts.pop();
  return parts.map((text, i) => ({ text, ended: i < parts.length - 1 || terminated }));
}
function completeReplacementDiff(row, before, after) {
  if (typeof row?.relativePath !== 'string' || !['create', 'modify'].includes(row.operation)
      || !Buffer.isBuffer(before) || !Buffer.isBuffer(after)) throw Error('diff_invalid');
  const old = lines(before), next = lines(after), name = row.relativePath;
  const side = (prefix, rows) => rows.map(r => prefix + r.text + '\n' + (r.ended ? '' : '\\ No newline at end of file\n')).join('');
  return `diff --git ${JSON.stringify('a/' + name)} ${JSON.stringify('b/' + name)}\n`
    + `--- ${row.operation === 'create' ? '/dev/null' : JSON.stringify('a/' + name)}\n+++ ${JSON.stringify('b/' + name)}\n`
    + `@@ -${old.length ? 1 : 0},${old.length} +${next.length ? 1 : 0},${next.length} @@\n`
    + side('-', old) + side('+', next);
}
module.exports = Object.freeze({ completeReplacementDiff });
