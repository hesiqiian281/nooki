'use strict';
// Only creates a fresh owned sibling. Never accepts a caller-selected root.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { VERSION } = require('../../desktop/project-read-source-candidate');
const ROOT = path.resolve(__dirname, '../..'), BASE = path.dirname(ROOT), PREFIX = 'project-read-entry-owned-';
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function createOwnedCopy(codeDigest) {
  const root = fs.mkdtempSync(path.join(BASE, PREFIX));
  if (path.dirname(root) !== BASE || fs.realpathSync(root) !== root || fs.lstatSync(root).isSymbolicLink()) throw Error('owned_copy_invalid');
  const initial = fs.statSync(root, { bigint: true }), files = ['README.md', 'notes.txt', 'not-selected.txt'];
  const text = '# 自有独立副本\n鲸鱼娘 R3_ENTRY_MARKER 🐳\n<img src=x onerror="window.injected=1">\n';
  for (const [name, data] of [['README.md', text], ['notes.txt', 'R3_ENTRY_MARKER 普通文本\n'], ['not-selected.txt', 'not selected\n']]) fs.writeFileSync(path.join(root, name), data, { flag: 'wx' });
  const baseline = files.map(name => ({ name, sha256: hash(path.join(root, name)), mtimeMs: fs.statSync(path.join(root, name)).mtimeMs }));
  let closed = false;
  function close() {
    if (closed) return { removed: true, sourceUnchanged: true };
    const st = fs.lstatSync(root, { bigint: true });
    if (path.dirname(root) !== BASE || !path.basename(root).startsWith(PREFIX) || st.isSymbolicLink() || fs.realpathSync(root) !== root
        || st.dev !== initial.dev || st.ino !== initial.ino) throw Error('owned_copy_changed');
    for (const row of baseline) if (hash(path.join(root, row.name)) !== row.sha256 || fs.statSync(path.join(root, row.name)).mtimeMs !== row.mtimeMs) throw Error('owned_source_modified');
    // Absolute parent/prefix/identity checked above. Remove only this newly owned root.
    fs.rmSync(root, { recursive: true }); closed = true;
    return { removed: true, sourceUnchanged: true };
  }
  return Object.freeze({ root, text, close, configuration: Object.freeze({ codeDigest, maximumScope: Object.freeze({ rootPath: root,
    relativeFiles: Object.freeze(['README.md', 'notes.txt']), candidateRevision: VERSION, policyRevision: 'copy-entry-v1', recipientRevision: 'local-copy-entry-v1' }) }) });
}
module.exports = Object.freeze({ createOwnedCopy });
