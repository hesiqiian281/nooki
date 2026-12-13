'use strict';
// Selected source trees only. Never enumerates unrelated root directories or
// stages real engine data/credentials; independent output, no install/launch.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { forbiddenResource } = require('./audit-b7-package.cjs');
const root = path.resolve(__dirname, '..');
const name = process.argv[2];
assert(/^release-b7-candidate-[a-zA-Z0-9-]+$/.test(name || ''), 'Explicit candidate name required');
const output = path.join(root, name);
assert(!fs.existsSync(output), 'Do not overwrite existing candidate');
const electronVersion = fs.readFileSync(path.join(root, 'node_modules/electron/dist/version'), 'utf8').trim();
assert(/^\d+\.\d+\.\d+$/.test(electronVersion), 'Installed Electron version required');
const stage = fs.mkdtempSync(path.join(root, '.runtime-cache/clean-candidate-'));
function copy(relative) {
  const resource = relative.replaceAll('\\', '/');
  if (forbiddenResource(resource)) return;
  // Check directory itself before descent, so real data/env never staged.
  if (forbiddenResource(resource + '/')) return;
  const source = path.join(root, relative), destination = path.join(stage, relative);
  const stat = fs.lstatSync(source);
  assert(!stat.isSymbolicLink(), 'Candidate source symlink refused: ' + relative);
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, { recursive: true });
    for (const file of fs.readdirSync(source)) copy(path.join(relative, file));
  } else fs.copyFileSync(source, destination);
}
for (const directory of ['desktop', 'ui', 'engine', 'runtime']) copy(directory);
for (const file of ['package.json', 'package-lock.json']) copy(file);
const result = spawnSync(process.execPath, [path.join(root, 'node_modules/electron-builder/out/cli/cli.js'),
  '--projectDir', stage, '--dir', '--win', '--x64', '--publish', 'never',
  '--config.electronVersion=' + electronVersion,
  '--config.npmRebuild=false', '--config.electronDist=' + path.join(root, 'node_modules/electron/dist'),
  '--config.directories.output=' + output, '--config.win.signAndEditExecutable=false'],
  { cwd: stage, stdio: 'inherit', windowsHide: true });
assert.equal(result.status, 0, 'Candidate packaging failed; staging retained: ' + stage);
process.stdout.write(JSON.stringify({ output, stage, boundary: 'Unsigned independent directory candidate; no install or launch.' }) + '\n');
