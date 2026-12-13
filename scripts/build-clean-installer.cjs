'use strict';
// Selected source trees only. Never enumerates unrelated root directories or
// stages real engine data/credentials; independent NSIS installer, no install/launch.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { forbiddenResource } = require('./audit-b7-package.cjs');
const { buildArgs, buildEnv, buildSummary, signRequested, signingPfxPath } = require('./installer-args.cjs');
const { auditSignedTree } = require('./audit-installer-signatures.cjs');
const root = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const sign = signRequested({ argv, env: process.env });
const outputName = argv.find(arg => !arg.startsWith('--')) || 'release-installer-g5-2';
assert(/^release-[a-z0-9-]+$/.test(outputName), 'Output directory name refused: ' + outputName);
const output = path.join(root, outputName);
assert(!fs.existsSync(output), 'Do not overwrite existing installer output: ' + output);
const electronVersion = fs.readFileSync(path.join(root, 'node_modules/electron/dist/version'), 'utf8').trim();
assert(/^\d+\.\d+\.\d+$/.test(electronVersion), 'Installed Electron version required');
const stage = fs.mkdtempSync(path.join(root, '.runtime-cache/clean-installer-'));
let staged = 0;
function copy(relative) {
  const resource = relative.replaceAll('\\', '/');
  if (forbiddenResource(resource)) return;
  // Check directory itself before descent, so real data/env never staged.
  if (forbiddenResource(resource + '/')) return;
  const source = path.join(root, relative), destination = path.join(stage, relative);
  const stat = fs.lstatSync(source);
  assert(!stat.isSymbolicLink(), 'Installer source symlink refused: ' + relative);
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, { recursive: true });
    for (const file of fs.readdirSync(source)) copy(path.join(relative, file));
  } else { fs.copyFileSync(source, destination); staged += 1; }
}
for (const directory of ['desktop', 'ui', 'engine', 'runtime']) copy(directory);
// extraResources resolves against the staged project root, so the licence and the third-party
// notices ship only when staging carries them - electron-builder warns and drops them otherwise.
for (const file of ['package.json', 'package-lock.json', 'LICENSE', 'THIRD-PARTY-NOTICES.md']) copy(file);
// Verify the copy on disk, not the intent: the forbidden filter must have held.
const leaked = [];
(function verify(directory) {
  for (const row of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, row.name);
    assert(!row.isSymbolicLink(), 'Staged symlink refused: ' + full);
    if (row.isDirectory()) verify(full);
    else {
      const relative = path.relative(stage, full).replaceAll('\\', '/');
      if (forbiddenResource(relative)) leaked.push(relative);
    }
  }
})(stage);
assert.deepEqual(leaked, [], 'Forbidden development artifact staged');
for (const root_ of ['desktop', 'ui', 'engine', 'runtime']) assert(fs.statSync(path.join(stage, root_)).isDirectory(), 'Staged tree missing: ' + root_);
const args = buildArgs({ output, stage, electronVersion, root, sign });
const env = buildEnv({ sign, env: process.env, root });
if (sign) {
  const pfx = signingPfxPath(root);
  assert(fs.existsSync(pfx), 'Signing certificate missing: ' + pfx + ' (run scripts/make-signing-cert.ps1 -OutDir ' + path.dirname(pfx) + ')');
  assert(fs.statSync(pfx).size > 0, 'Signing certificate is empty: ' + pfx);
}
// Signed mode captures stderr so a failed winCodeSign download stays visible and fails the
// build; it must never degrade into an unsigned artefact. Unsigned mode is unchanged.
const spawnArgs = process.platform === 'win32'
  ? ['-r', path.join(root, 'scripts', 'nsis-uninstaller-reader-fallback.cjs'), ...args]
  : args;
const result = sign
  ? spawnSync(process.execPath, spawnArgs, { cwd: stage, stdio: ['ignore', 'inherit', 'pipe'], encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true, env })
  : spawnSync(process.execPath, spawnArgs, { cwd: stage, stdio: 'inherit', windowsHide: true, env });
if (sign && result.stderr) process.stderr.write(result.stderr);
assert.equal(result.status, 0, (sign ? 'Signed installer packaging failed (electron-builder stderr preserved above, a winCodeSign download failure is reported not downgraded); staging retained: ' : 'Installer packaging failed; staging retained: ') + stage);
const installers = fs.readdirSync(output).filter(name => name.endsWith('.exe'));
assert(installers.length > 0, 'No installer .exe produced in ' + output);
if (sign) {
  // 「签上了」不够，还得是那只证书签的：换错 pfx 要当场失败，而不是等发布后审计才发现。
  // 只看每层根目录的 .exe —— win-unpacked/resources 下的第三方运行时不该由我们的证书背书。
  const gates = [
    auditSignedTree({ dir: output, recursive: false }),
    auditSignedTree({ dir: path.join(output, 'win-unpacked'), recursive: false }),
  ];
  const bad = gates
    .filter(gate => !gate.ok)
    .map(gate => ({ checked: gate.checked, violations: gate.violations.map(item => ({ name: item.name, reasons: item.reasons })) }));
  assert.equal(bad.length, 0, 'Signature self-check failed (wrong certificate, unsigned, or untimestamped; staging retained: ' + stage + '): ' + JSON.stringify(bad));
}
process.stdout.write(JSON.stringify(buildSummary({ output, stage, stagedFiles: staged, installers, sign })) + '\n');
