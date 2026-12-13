'use strict';
// Exact reviewed source list, never expands a user directory or loads modules.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const FILES = Object.freeze([
  "desktop/local-code-channel.js",
  "desktop/local-code-scope.js",
  "desktop/local-code-snapshot.js",
  "desktop/project-read-authority.js",
  "desktop/project-read-body-contract.js",
  "desktop/project-read-body-review.js",
  "desktop/project-read-body-ui.js",
  "desktop/project-read-captured-view.js",
  "desktop/project-read-close-evidence.js",
  "desktop/project-read-copy-audit-port.js",
  "desktop/project-read-copy-contract.js",
  "desktop/project-read-copy-entry-policy.js",
  "desktop/project-read-copy-source-admission.js",
  "desktop/project-read-copy-source-contract.js",
  "desktop/project-read-copy-source-host.js",
  "desktop/project-read-copy-source-integrity.js",
  "desktop/project-read-local-parent.js",
  "desktop/project-read-native-consent.js",
  "desktop/project-read-native-port.js",
  "desktop/project-read-owned-preload.cjs",
  "desktop/project-read-r3-probe-contract.js",
  "desktop/project-read-selected-metadata-port.js",
  "desktop/project-read-source-candidate.js",
  "desktop/project-read-source-gate.js",
  "desktop/project-read-source-policy.js",
  "desktop/project-read-source-result.js",
  "desktop/project-read-view-contract.js",
  "desktop/project-read-workbench-verdict.js",
  "engine/core/__init__.py",
  "engine/core/local_agent_audit_windows.py",
  "engine/core/project_read_copy_audit.py",
  "engine/core/project_read_copy_source.py",
  "engine/core/project_read_copy_windows.py",
  "engine/core/project_read_owned_fixture.py",
  "engine/core/project_read_process.py",
  "engine/core/project_read_selected_body.py",
  "engine/core/project_read_selected_metadata.py",
  "engine/core/project_read_windows.py",
  "scripts/fixtures/project-read-copy-audit-worker.py",
  "scripts/fixtures/project-read-copy-source-owned.cjs",
  "scripts/fixtures/project-read-selected-body-worker.py",
  "scripts/fixtures/project-read-ui-exit-witness.py",
  "scripts/lib/project-read-body-launch.cjs",
  "scripts/project-read-copy-source-electron.cjs",
  "scripts/start-project-read-copy-source.cjs",
  "ui/project-read-body-diagnostic.js",
  "ui/project-read-copy-source.html",
  "ui/project-read-owned.css"
]);
function fileDigest(relative) {
  const file = path.join(ROOT, relative), st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || fs.realpathSync(file) !== file) throw Error('copy_code_changed');
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function codeDigest() {
  if (!FILES.length) throw Error('copy_integrity_manifest_missing');
  const rows = FILES.map(relative => {
    return [relative, fileDigest(relative)];
  });
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}
// Kept separate: a reviewed config contains its expected code digest, so it
// cannot be included in that digest without creating a self-reference.
const configurationDigest = () => fileDigest('desktop/project-read-copy-source-config.js');
module.exports = Object.freeze({ FILES, codeDigest, configurationDigest });
