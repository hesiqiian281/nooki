param(
    [string]$PythonExe = "",
    [ValidateRange(0,32)][int]$NodeTestConcurrency = 0
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path

if (-not $PythonExe) {
    $venvPython = Join-Path $repoRoot "engine\.venv\Scripts\python.exe"
    $runtimePython = Join-Path $repoRoot "runtime\python.exe"
    if (Test-Path -LiteralPath $venvPython) {
        $PythonExe = $venvPython
    } elseif (Test-Path -LiteralPath $runtimePython) {
        $PythonExe = $runtimePython
    } else {
        $pythonCommand = Get-Command python.exe -ErrorAction SilentlyContinue
        if (-not $pythonCommand) {
            throw "Python was not found. Pass its path with -PythonExe."
        }
        $PythonExe = $pythonCommand.Source
    }
}

# Refuse to run while the app is up: a live instance holds port 18181 and its engine, so the
# Python suite fails for reasons that have nothing to do with the change under test (seen as 4
# bogus AttributeError failures in test_desktop_napcat, and as 76 red checks in the desktop suite).
$runningElectron = @(Get-Process -Name "electron" -ErrorAction SilentlyContinue)
. (Join-Path $PSScriptRoot 'check-workbench-processes.ps1')
$workbenchProcessState = Get-WorkbenchGateProcessState -RepoRoot $repoRoot -Processes $runningElectron
$portBusy = $false
try {
    $portBusy = [bool](Get-NetTCPConnection -LocalPort 18181 -State Listen -ErrorAction SilentlyContinue)
} catch {
    # Get-NetTCPConnection is missing on some minimal hosts; fall back to a plain connect probe.
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $portBusy = $client.ConnectAsync("127.0.0.1", 18181).Wait(400)
        $client.Close()
    } catch { $portBusy = $false }
}
if ($workbenchProcessState.Busy -or $portBusy) {
    Write-Host ""
    Write-Host "WhaleBuddy may still be running (checkout Electron: $($workbenchProcessState.WorkbenchCount), unknown: $($workbenchProcessState.UnknownCount), port 18181 busy: $portBusy)." -ForegroundColor Red
    Write-Host "Stop it first, then run the gate again:" -ForegroundColor Yellow
    Write-Host "  Exit the Workbench from its tray menu, then rerun this same check command." -ForegroundColor Yellow
    Write-Host "Running the gate against a live instance produces failures that do not belong to your change." -ForegroundColor Yellow
    exit 1
}
$script:failedChecks = New-Object System.Collections.Generic.List[string]

function Invoke-Check {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$Arguments
    )

    Write-Host ""
    Write-Host ("=== {0} ===" -f $Name) -ForegroundColor Cyan
    Push-Location $repoRoot
    try {
        & $FilePath @Arguments
        if ($LASTEXITCODE -ne 0) {
            $script:failedChecks.Add(("{0} (exit code {1})" -f $Name, $LASTEXITCODE)) | Out-Null
        }
    } catch {
        $script:failedChecks.Add(("{0} ({1})" -f $Name, $_.Exception.Message)) | Out-Null
    } finally {
        Pop-Location
    }
}

$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npm) {
    throw "npm.cmd was not found. Install Node.js and ensure npm is on PATH."
}

Invoke-Check -Name "Node tests" -FilePath $npm.Source -Arguments @(Get-GateNodeTestArguments -Concurrency $NodeTestConcurrency)
Invoke-Check -Name "ESLint (undef / unused / dupe-keys / unreachable)" -FilePath $npm.Source -Arguments @("run", "lint")
Invoke-Check -Name "Python static check (ruff F)" -FilePath $PythonExe -Arguments @("-m", "ruff", "check", "--select", "F", "engine/")
Invoke-Check -Name "D2 offline source boundary (not production readiness)" -FilePath $PythonExe -Arguments @("scripts/local-agent-domain-readiness.py", "--check-invariants")
Invoke-Check -Name "Electron main syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/main.js")
foreach ($replayModule in @("scripts/replay.cjs", "scripts/replay-preflight.cjs", "scripts/replay-verdict.cjs", "scripts/replay-recovery.cjs")) {
    Invoke-Check -Name ("Replay offline syntax: " + $replayModule) -FilePath "node.exe" -Arguments @("--check", $replayModule)
}
foreach ($dnsProbeModule in @("desktop/computer-web-bing-doh-wire.js", "desktop/computer-web-bing-answer-policy.js", "desktop/computer-web-tls-diagnostic.js", "desktop/computer-web-response-diagnostic.js", "desktop/computer-web-redirect-policy.js", "scripts/browser-alidns-only-probe.cjs", "scripts/browser-alidns-electron-probe.cjs", "scripts/test-bing-dns-wire.cjs")) {
    Invoke-Check -Name ("Fixed DNS probe syntax: " + $dnsProbeModule) -FilePath "node.exe" -Arguments @("--check", $dnsProbeModule)
}
Invoke-Check -Name "Electron preload syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/preload.js")
Invoke-Check -Name "Renderer syntax" -FilePath "node.exe" -Arguments @("--check", "ui/app.js")
Invoke-Check -Name "Computer task UI syntax" -FilePath "node.exe" -Arguments @("--check", "ui/computer-task-ui.js")
Invoke-Check -Name "Conversation renderer probe syntax only" -FilePath "node.exe" -Arguments @("--check", "scripts/computer-conversation-ui-smoke.cjs")
foreach ($workspaceProbe in @("ui/computer-workspace-ui.js", "desktop/computer-web-form-draft.js", "scripts/browser-script-relay-offline-probe.cjs", "scripts/browser-cleanup-fixture.cjs", "scripts/browser-form-draft-matrix.cjs", "scripts/browser-form-draft-ui-smoke.cjs", "scripts/browser-form-draft-host-smoke.cjs", "scripts/browser-form-draft-offline-smoke.cjs", "scripts/browser-background-offline-smoke.cjs", "scripts/computer-workspace-layout-smoke.cjs")) {
    Invoke-Check -Name ("Browser/workspace syntax: " + $workspaceProbe) -FilePath "node.exe" -Arguments @("--check", $workspaceProbe)
}
Invoke-Check -Name "Computer public plan UI syntax" -FilePath "node.exe" -Arguments @("--check", "ui/computer-public-plan-ui.js")
Invoke-Check -Name "Isolated G2 transaction kernel syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-web-site-transaction.js")
Invoke-Check -Name "G2 verified own-edit form reader syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-web-site-form.js")
foreach ($transactionModule in @("desktop/computer-web-site-transaction-scope.js", "desktop/computer-web-site-transaction-transport.js")) {
    Invoke-Check -Name ("G2 exact POST syntax: " + $transactionModule) -FilePath "node.exe" -Arguments @("--check", $transactionModule)
}
Invoke-Check -Name "G2 owned Edge form source probe syntax only" -FilePath "node.exe" -Arguments @("--check", "scripts/browser-site-form-offline-smoke.cjs")
Invoke-Check -Name "G2 owned Edge TLS POST probe syntax only" -FilePath "node.exe" -Arguments @("--check", "scripts/browser-site-post-offline-smoke.cjs")
foreach ($h4Module in @("desktop/computer-web-site-receipt.js", "scripts/synthetic-business-record-store.cjs", "scripts/synthetic-business-fixture-server.cjs", "scripts/synthetic-business-lifecycle-probe.cjs", "scripts/browser-site-review-offline-smoke.cjs", "desktop/computer-plan-diagnostics.js", "scripts/browser-plan-diagnostic-offline-probe.cjs")) {
    # Syntax only: native/Edge probes keep their explicit fixture authorization.
    Invoke-Check -Name ("H4 receipt/owned fixture syntax: " + $h4Module) -FilePath "node.exe" -Arguments @("--check", $h4Module)
}
foreach ($lifecycleModule in @("desktop/computer-browser-page-creation.js", "desktop/computer-web-site-input.js", "scripts/browser-page-lifecycle-probe.cjs", "scripts/browser-site-host-offline-smoke.cjs", "scripts/browser-site-agent-offline-smoke.cjs")) {
    # Syntax ONLY. Native browser/model fixtures require their explicit flags
    # and the appropriate execution environment; never launch them in check-all.
    Invoke-Check -Name ("Browser lifecycle syntax: " + $lifecycleModule) -FilePath "node.exe" -Arguments @("--check", $lifecycleModule)
}
Invoke-Check -Name "Synthetic browser Agent fixture syntax only" -FilePath $PythonExe -Arguments @("-c", "import ast,pathlib; ast.parse(pathlib.Path('scripts/browser-site-agent-fixture.py').read_text(encoding='utf-8'))")
foreach ($mainOwnedModule in @("scripts/browser-main-owned-fixture.cjs", "scripts/browser-main-owned-offline-probe.cjs")) {
    Invoke-Check -Name ("G3 actual main owned fixture syntax only: " + $mainOwnedModule) -FilePath "node.exe" -Arguments @("--check", $mainOwnedModule)
}
Invoke-Check -Name "Computer bounded confirmation syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-confirmation.js")
Invoke-Check -Name "Computer resource lifecycle syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-resource-lifecycle.js")
Invoke-Check -Name "Computer task preparation syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-task-preparation.js")
Invoke-Check -Name "Computer task telemetry syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-task-telemetry.js")
Invoke-Check -Name "Computer input source foundation syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-input-source.js")
Invoke-Check -Name "Computer draft authorization foundation syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-draft-authorization.js")
Invoke-Check -Name "Computer draft transaction foundation syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-draft-transaction.contract.js")
Invoke-Check -Name "Computer app-owned draft ledger syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-owned-drafts.js")
Invoke-Check -Name "Computer owned draft save intent contract syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-owned-draft-authorization.js")
foreach ($draftAgentModule in @("desktop/computer-owned-draft-model-protocol.js", "desktop/computer-owned-draft-agent.js", "desktop/computer-owned-draft-transport.js")) {
    Invoke-Check -Name ("Computer owned draft agent syntax: " + $draftAgentModule) -FilePath "node.exe" -Arguments @("--check", $draftAgentModule)
}
foreach ($ownedDraftModule in @("desktop/computer-owned-draft-host.js", "desktop/computer-owned-draft-ipc.js", "ui/computer-owned-draft-ui.js", "scripts/owned-draft-ui-probe.cjs", "scripts/owned-draft-destination-probe.cjs")) {
    Invoke-Check -Name ("Computer owned draft host/UI syntax: " + $ownedDraftModule) -FilePath "node.exe" -Arguments @("--check", $ownedDraftModule)
}
Invoke-Check -Name "Computer text destination read-only adapter syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/windows-text-destination.js")
foreach ($writeModule in @("desktop/computer-owned-draft-publisher.js", "desktop/windows-owned-text-write.js", "scripts/owned-draft-write-probe.cjs", "scripts/owned-draft-write-host-probe.cjs")) {
    Invoke-Check -Name ("Computer owned text writer syntax: " + $writeModule) -FilePath "node.exe" -Arguments @("--check", $writeModule)
}
Invoke-Check -Name "Computer draft evidence read-only adapter syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/windows-draft-read.js")
foreach ($entryModule in @("desktop/computer-task-entry.js", "desktop/computer-task-onboarding.js", "desktop/computer-runtime-resources.js", "desktop/computer-text-open-workflow.js", "desktop/computer-browser-workflow.js", "desktop/computer-capabilities.js", "desktop/computer-intent-router.js", "desktop/computer-browser-open.js", "desktop/computer-goal-evidence.js", "desktop/computer-web-task-host.js")) {
    Invoke-Check -Name ("Computer entry telemetry syntax: " + $entryModule) -FilePath "node.exe" -Arguments @("--check", $entryModule)
}
foreach ($questionModule in @("desktop/computer-clarification.js", "ui/computer-clarification-ui.js", "desktop/computer-action-review.js", "ui/computer-action-review-ui.js", "desktop/computer-submit-evidence.js", "desktop/computer-submit-adapters.js")) {
    Invoke-Check -Name ("Computer clarification syntax: " + $questionModule) -FilePath "node.exe" -Arguments @("--check", $questionModule)
}
foreach ($documentModule in @("desktop/computer-document-scope.js", "desktop/windows-document-read.js", "desktop/windows-submit-body-read.js", "scripts/computer-document-read-probe.cjs")) {
    Invoke-Check -Name ("Computer document syntax: " + $documentModule) -FilePath "node.exe" -Arguments @("--check", $documentModule)
}
Invoke-Check -Name "Computer geometry syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-geometry.js")
Invoke-Check -Name "Computer geometry diagnosis syntax" -FilePath "node.exe" -Arguments @("--check", "desktop/computer-geometry-diagnostics.js")
foreach ($browserModule in @("desktop/computer-browser-scope.js", "desktop/computer-browser-isolation.js", "desktop/computer-browser-network.js", "desktop/computer-browser-http.js", "desktop/computer-browser-transport.js", "desktop/computer-browser-resources.js", "desktop/computer-browser-observation.js", "desktop/computer-browser-page.js", "desktop/computer-browser-workflow.js", "scripts/computer-browser-isolation-probe.cjs", "scripts/computer-browser-transport-probe.cjs", "scripts/computer-browser-page-probe.cjs")) {
    Invoke-Check -Name ("Computer browser foundation syntax: " + $browserModule) -FilePath "node.exe" -Arguments @("--check", $browserModule)
}
foreach ($semanticModule in @("desktop/computer-web-semantic-scope.js", "desktop/computer-web-playwright.js", "desktop/computer-web-runtime.js", "desktop/computer-web-runtime-loader.js", "desktop/computer-web-runtime-binding.js", "desktop/computer-web-runtime-personal.js", "scripts/check-personal-web-runtime.cjs", "scripts/audit-browser-runtime.cjs", "scripts/browser-runtime-stage.cjs", "scripts/browser-runtime-local-probe.cjs", "scripts/browser-runtime-electron-probe.cjs", "scripts/browser-bing-personal-probe.cjs", "desktop/computer-web-semantic-refs.js", "desktop/computer-web-semantic-reader.js")) {
    Invoke-Check -Name ("Offline semantic browser syntax: " + $semanticModule) -FilePath "node.exe" -Arguments @("--check", $semanticModule)
}
foreach ($requestModule in @("desktop/computer-web-site-task-host.js", "desktop/computer-web-site-scope.js", "desktop/computer-web-site-relay.js", "scripts/browser-site-relay-offline-smoke.cjs", "desktop/computer-web-request-scope.js", "desktop/computer-web-request-transport.js", "desktop/computer-web-bing-dns.js", "desktop/computer-web-bing-lease.js", "desktop/computer-web-navigation.js", "desktop/computer-web-model-scope.js", "desktop/computer-web-coordinator.js", "desktop/computer-web-public-content.js", "desktop/computer-web-bing-search.js")) {
    Invoke-Check -Name ("Semantic document request syntax: " + $requestModule) -FilePath "node.exe" -Arguments @("--check", $requestModule)
}
Invoke-Check -Name "Site bootstrap workbench probe syntax" -FilePath "node.exe" -Arguments @("--check", "scripts/browser-site-host-offline-smoke.cjs")
foreach ($b3Module in @("desktop/computer-popup-capture.js", "desktop/computer-window-lease.js", "desktop/windows-window-lease.js", "desktop/computer-overlay.js", "desktop/computer-overlay-preload.js", "desktop/computer-task-preview.js", "desktop/windows-overlay-watch.js", "ui/computer-overlay-ui.js", "ui/computer-preview-ui.js")) {
    Invoke-Check -Name ("Computer decoration syntax: " + $b3Module) -FilePath "node.exe" -Arguments @("--check", $b3Module)
}
Invoke-Check -Name "Stage editor syntax" -FilePath "node.exe" -Arguments @("--check", "ui/stage-profile-editor.js")
Invoke-Check -Name "Console stage editor syntax" -FilePath "node.exe" -Arguments @("--check", "engine/webadmin/desktop/stage-profile-editor.js")
Invoke-Check -Name "Console relations syntax" -FilePath "node.exe" -Arguments @("--check", "engine/webadmin/desktop/relation-events.js")
Invoke-Check -Name "Console management syntax" -FilePath "node.exe" -Arguments @("--check", "engine/webadmin/desktop/management.js")
Invoke-Check -Name "Console adapter syntax" -FilePath "node.exe" -Arguments @("--check", "engine/webadmin/desktop/api.js")
Invoke-Check -Name "Relation events syntax" -FilePath "node.exe" -Arguments @("--check", "ui/relation-events.js")
Invoke-Check -Name "Memory panel syntax" -FilePath "node.exe" -Arguments @("--check", "ui/memory-panel.js")
Invoke-Check -Name "Expression scheduler syntax" -FilePath "node.exe" -Arguments @("--check", "ui/expression-scheduler.js")
Invoke-Check -Name "Pet renderer syntax" -FilePath "node.exe" -Arguments @("--check", "ui/pet.js")
foreach ($scriptName in @("windows-uia.ps1", "windows-input.ps1", "windows-app-identity.ps1", "windows-app-host.ps1", "windows-installed-apps.ps1", "windows-overlay-watch.ps1", "windows-window-lease.ps1", "windows-resource-host.ps1", "windows-document-read.ps1", "windows-submit-body-read.ps1", "windows-text-destination.ps1", "windows-draft-read.ps1", "windows-owned-text-write.ps1", "../scripts/owned-draft-write-native-probe.ps1", "../scripts/acquire-browser-runtime.ps1", "../scripts/start-isolated-test.ps1", "../scripts/replay-launch.ps1", "../scripts/replay-launch-preflight.ps1", "../scripts/replay-recovery.ps1", "../scripts/replay-normal-start.ps1")) {
    $helperScript = Join-Path $repoRoot ("desktop\" + $scriptName)
    $parseTokens = $null
    $parseErrors = $null
    [System.Management.Automation.Language.Parser]::ParseFile($helperScript, [ref]$parseTokens, [ref]$parseErrors) | Out-Null
    if ($parseErrors.Count -gt 0) {
        throw ("{0} has PowerShell syntax errors: {1}" -f $scriptName, ($parseErrors -join "; "))
    }
}
Write-Host "Windows helper PowerShell syntax: OK" -ForegroundColor Green
Invoke-Check -Name "Live2D build" -FilePath $npm.Source -Arguments @("run", "build:pet")
$auditTestRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("qq-desktop-check-" + [guid]::NewGuid().ToString("N"))
$previousBotDataDir = $env:BOT_DATA_DIR
$hadBotDataDir = Test-Path Env:BOT_DATA_DIR
$previousBotEnvFile = $env:BOT_ENV_FILE
$hadBotEnvFile = Test-Path Env:BOT_ENV_FILE
New-Item -ItemType Directory -Path $auditTestRoot | Out-Null
try {
    # A careless test must never inherit a developer's real data or .env paths.
    $env:BOT_DATA_DIR = Join-Path $auditTestRoot "data"
    $env:BOT_ENV_FILE = Join-Path $auditTestRoot ".env"
    Invoke-Check -Name "Python tests (isolated data, product suite)" -FilePath $PythonExe -Arguments @("scripts/run-python-tests.py", "--suite", "product")
} finally {
    if ($hadBotDataDir) { $env:BOT_DATA_DIR = $previousBotDataDir }
    else { Remove-Item Env:BOT_DATA_DIR -ErrorAction SilentlyContinue }
    if ($hadBotEnvFile) { $env:BOT_ENV_FILE = $previousBotEnvFile }
    else { Remove-Item Env:BOT_ENV_FILE -ErrorAction SilentlyContinue }

    $fullTempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
    $fullAuditTestRoot = [System.IO.Path]::GetFullPath($auditTestRoot)
    if ($fullAuditTestRoot.StartsWith($fullTempRoot, [System.StringComparison]::OrdinalIgnoreCase) -and
        (Split-Path -Leaf $fullAuditTestRoot).StartsWith("qq-desktop-check-")) {
        Remove-Item -LiteralPath $fullAuditTestRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
Invoke-Check -Name "Undefined call check" -FilePath "node.exe" -Arguments @("scripts/check-undefined-calls.cjs")
Invoke-Check -Name "Third-party notices up to date" -FilePath "node.exe" -Arguments @("scripts/generate-third-party-notices.cjs", "--check")
Invoke-Check -Name "Installer signature audit" -FilePath "node.exe" -Arguments @("scripts/audit-installer-signatures.cjs")
# The archive manifest is a claim: re-hash every archived setup and compare. No release-archive/ = explicit skip, exit 0.
# Keep this file pure ASCII: PowerShell 5.1 decodes a BOM-less file as ANSI, and a UTF-8 Chinese comment can swallow the next line.
Invoke-Check -Name "Archive readback" -FilePath "node.exe" -Arguments @("scripts/verify-archive.cjs")
Invoke-Check -Name "Git whitespace check" -FilePath "git.exe" -Arguments @("diff", "--check")

Write-Host ""
if ($script:failedChecks.Count -gt 0) {
    Write-Host ("{0} check(s) failed:" -f $script:failedChecks.Count) -ForegroundColor Red
    foreach ($failure in $script:failedChecks) { Write-Host ("  - " + $failure) -ForegroundColor Red }
    exit 1
}
Write-Host "All checks passed." -ForegroundColor Green
