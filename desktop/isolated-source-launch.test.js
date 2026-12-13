'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const scriptPath = path.resolve(__dirname, '../scripts/start-isolated-test.ps1');
const ps = value => "'" + value.replace(/'/g, "''") + "'";

test('R3k real PowerShell child environment strips Node injection while preserving caller and isolated flags',
  { skip: process.platform !== 'win32', timeout: 20000 }, () => {
    const childCode = "process.stdout.write(JSON.stringify({nodeMode:!!process.env.ELECTRON_RUN_AS_NODE,nodeOptions:!!process.env.NODE_OPTIONS,nodePath:!!process.env.NODE_PATH,override:!!process.env.ELECTRON_OVERRIDE_DIST_PATH,profile:process.env.WHALE_ISOLATED_TEST_PROFILE,variant:process.env.WHALE_ISOLATED_TEST_VARIANT}));process.stderr.write('synthetic-stderr');";
    const body = `
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(${ps(scriptPath)}, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'Launcher parse failed' }
$definition = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'New-IsolatedElectronStartInfo' }, $true)
if (-not $definition) { throw 'Missing launcher environment builder' }
Invoke-Expression $definition.Extent.Text
$env:ELECTRON_RUN_AS_NODE = '1'
$env:NODE_OPTIONS = '--require=C:\\synthetic-must-not-execute.cjs'
$env:NODE_PATH = 'C:\\synthetic-no-import'
$env:ELECTRON_OVERRIDE_DIST_PATH = 'C:\\synthetic-no-electron'
$env:WHALE_ISOLATED_TEST_PROFILE = '1'
$env:WHALE_ISOLATED_TEST_VARIANT = 'personal-web'
$launchInfo = New-IsolatedElectronStartInfo -Executable ${ps(process.execPath)} -Arguments @('--eval', ${ps('"' + childCode + '"')}) -WorkingDirectory ${ps(path.resolve(__dirname, '..'))}
$launchInfo.RedirectStandardOutput = $true
$child = New-Object System.Diagnostics.Process
$child.StartInfo = $launchInfo
try {
  if (-not $child.Start()) { throw 'Fixture child did not start' }
  $stdout = $child.StandardOutput.ReadToEnd()
  $stderr = $child.StandardError.ReadToEnd()
  $child.WaitForExit()
  [ordered]@{ exitCode = $child.ExitCode; child = ($stdout | ConvertFrom-Json); stderr = $stderr;
    shell = $launchInfo.UseShellExecute; hidden = $launchInfo.CreateNoWindow;
    callerUnchanged = ($env:ELECTRON_RUN_AS_NODE -eq '1' -and $env:NODE_OPTIONS -eq '--require=C:\\synthetic-must-not-execute.cjs' -and $env:NODE_PATH -eq 'C:\\synthetic-no-import' -and $env:ELECTRON_OVERRIDE_DIST_PATH -eq 'C:\\synthetic-no-electron') } | ConvertTo-Json -Depth 4 -Compress
} finally { $child.Dispose() }
`;
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(body, 'utf16le').toString('base64')],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.equal(run.status, 0, run.stderr); const result = JSON.parse(run.stdout.trim());
    assert.equal(result.exitCode, 0); assert.equal(result.callerUnchanged, true);
    assert.equal(result.shell, false); assert.equal(result.hidden, true); assert.equal(result.stderr, 'synthetic-stderr');
    assert.deepEqual(result.child, { nodeMode: false, nodeOptions: false, nodePath: false, override: false, profile: '1', variant: 'personal-web' });
  });

test('R3k isolated source launcher uses sanitized preflight before profile writes and sanitized fixed Electron', () => {
  const source = fs.readFileSync(scriptPath, 'utf8');
  assert(source.indexOf('check-personal-web-runtime.cjs') < source.indexOf('New-Item'));
  assert(source.indexOf('Get-NetTCPConnection') < source.indexOf('New-Item'));
  assert.match(source, /New-IsolatedElectronStartInfo -Executable \$nodeCommand.Source/);
  assert.match(source, /New-IsolatedElectronStartInfo -Executable \$electronExe/);
  assert.match(source, /FileMode\]::CreateNew/); assert.match(source, /BaseStream.CopyTo\(\$stderrStream\)/);
  assert.match(source, /if \(\$exitCode -ne 0\) \{ throw/);
  assert.doesNotMatch(source, /\$process\.StandardError\.ReadToEnd|npx|--no-sandbox|UseNewEnvironment/);
});

test('R3k baseline/personal mode do not inherit the GPU diagnostic switch or enable production browser', () => {
  const source = fs.readFileSync(scriptPath, 'utf8');
  assert.match(source, /if \(\$Mode -eq 'gpu-sandbox-diagnostic'\) \{ \$electronArgs \+= '--disable-gpu-sandbox' \}/);
  assert.match(source, /if \(\$Mode -like 'personal-web\*'\) \{ \$electronArgs \+= '--personal-web-runtime-test' \}/);
  assert.match(source, /\$hadIsolatedProfile/); assert.match(source, /\$hadIsolatedVariant/);
  assert.match(source, /finally[\s\S]*Remove-Item Env:WHALE_ISOLATED_TEST_PROFILE/);
});
