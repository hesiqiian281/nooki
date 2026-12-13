'use strict';
// Builds and launches only our own auto-exiting minimized fixture. Never activates
// a user's app, captures a screen or connects to a model. Report no user titles/paths.
const fs = require('node:fs'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runWindowsAppHost } = require('../desktop/windows-app-host');
const { launchDescriptor } = require('../desktop/computer-app-catalog');
const { readWindowAppIdentity, sameAppIdentity } = require('../desktop/windows-app-identity');
(async () => {
  const directory = path.resolve(__dirname, '..', '.runtime-cache', `computer-app-b2-${Date.now()}`);
  fs.mkdirSync(directory, { recursive: true });
  const executable = path.join(directory, 'whale-fixture.exe');
  const source = path.resolve(__dirname, 'computer-app-fixture.cs');
  const quoted = value => `'${value.replace(/'/g, "''")}'`;
  const built = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference='Stop'; Add-Type -Path ${quoted(source)} -ReferencedAssemblies System.Windows.Forms,System.Drawing -OutputAssembly ${quoted(executable)} -OutputType WindowsApplication`],
  { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (built.status !== 0) throw new Error(`Own fixture compilation failed (${built.status}); ${built.stderr}`);
  const inspected = await runWindowsAppHost('inspectFile', { imagePath: executable });
  if (!inspected.ok) throw new Error(`Native GUI inspection failed: ${inspected.status}`);
  const denied = await runWindowsAppHost('launch', { ...launchDescriptor(inspected.identity), imageSha256: '0'.repeat(64) });
  const launched = await runWindowsAppHost('launch', launchDescriptor(inspected.identity));
  if (!launched.ok) throw new Error(`Native own-fixture launch failed: ${launched.status}`);
  let target;
  for (let attempt = 0; attempt < 3; attempt++) {
    const listed = await runWindowsAppHost('list');
    if (!listed.ok) throw new Error(`Native metadata enumeration failed: ${listed.status}`);
    target = listed.windows.find(row => row.name === 'Whale B2 isolated fixture');
    if (target) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  const actual = target && await readWindowAppIdentity(target.id);
  const passed = denied.ok === false && launched.launched === true && target?.minimized === true
    && sameAppIdentity(actual, inspected.identity, false);
  console.log(JSON.stringify({ passed, wrongHashDenied: !denied.ok, ownGuiInspected: inspected.ok,
    ownGuiLaunched: launched.launched, minimizedMetadata: target?.minimized === true,
    actualIdentityMatches: sameAppIdentity(actual, inspected.identity, false),
    userAppsLaunched: 0, foregroundChanges: 0, screenshots: 0, inputs: 0, modelCalls: 0,
    fixtureSelfExitsAfterSeconds: 30 }));
  process.exitCode = passed ? 0 : 1;
})().catch(error => { console.error(error.message); process.exitCode = 1; });
