'use strict';
// R4 acceptance fixture launcher. Compiles and launches ONLY our own harmless fixture
// (scripts/computer-app-r4-fixture.cs). It never activates a user application, never captures a
// screen, never connects to a model and never injects input. The fixture self-exits after
// 10 minutes; Ctrl+C here just exits this launcher and leaves the window to close itself.
const fs = require('node:fs'), path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const directory = path.resolve(__dirname, '..', '.runtime-cache', 'r4-fixture');
fs.mkdirSync(directory, { recursive: true });
const executable = path.join(directory, 'whale-r4-fixture.exe');
const source = path.resolve(__dirname, 'computer-app-r4-fixture.cs');
const quoted = value => `'${value.replace(/'/g, "''")}'`;
const built = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
  `$ErrorActionPreference='Stop'; Add-Type -Path ${quoted(source)} -ReferencedAssemblies System.Windows.Forms,System.Drawing -OutputAssembly ${quoted(executable)} -OutputType WindowsApplication`],
{ encoding: 'utf8', timeout: 20000, windowsHide: true });
if (built.status !== 0) { console.error('fixture compilation failed (' + built.status + '): ' + (built.stderr || '')); process.exit(1); }
console.log('compiled: ' + executable);
// --build-only lets automation verify the fixture still compiles without ever opening a window.
if (process.argv.includes('--build-only')) { console.log('build-only mode: no window launched.'); process.exit(0); }
console.log('launching the harmless R4 fixture (self-closes after 10 minutes)...');
const child = spawn(executable, [], { detached: false, stdio: 'ignore' });
child.on('exit', code => { console.log('fixture window closed (exit ' + code + ')'); process.exit(0); });
child.on('error', error => { console.error('launch failed: ' + error.message); process.exit(1); });
console.log('now operate on that window from the 操控电脑 workspace; Ctrl+C ends this launcher only.');
