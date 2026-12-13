# Synthetic hidden UI only. Result JSON is authoritative, not GUI exit code.
param([string]$Candidate = '')
$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$probeId = [guid]::NewGuid().ToString('N')
$profile = Join-Path $repoRoot ('.runtime-cache\owned-draft-probe-' + $probeId)
$null = New-Item -ItemType Directory -Path $profile
$oldId = $env:WHALE_OWNED_DRAFT_PROBE_ID
$oldCandidate = $env:WHALE_OWNED_DRAFT_CANDIDATE
try {
    $env:WHALE_OWNED_DRAFT_PROBE_ID = $probeId
    $env:WHALE_OWNED_DRAFT_CANDIDATE = $Candidate
    $process = Start-Process -FilePath (Join-Path $repoRoot 'node_modules\electron\dist\electron.exe') `
        -ArgumentList 'scripts/owned-draft-ui-probe.cjs' -WorkingDirectory $repoRoot -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $profile 'stdout.txt') `
        -RedirectStandardError (Join-Path $profile 'stderr.txt') -PassThru
    if (-not $process.WaitForExit(45000)) {
        $process.Kill()
        throw ('Owned draft renderer timed out. Diagnostics: ' + $profile)
    }
    $resultFile = Join-Path $profile 'result.json'
    if (-not (Test-Path -LiteralPath $resultFile)) { throw ('Missing renderer result: ' + $profile) }
    $result = Get-Content -LiteralPath $resultFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($result.ok -ne $true -or $result.kind -ne 'synthetic-owned-draft-only' -or @($result.rows).Count -ne 2) {
        throw ('Renderer checks failed. Result: ' + $resultFile)
    }
    Write-Output ('Synthetic renderer passed. Result: ' + $resultFile)
} finally {
    $env:WHALE_OWNED_DRAFT_PROBE_ID = $oldId
    $env:WHALE_OWNED_DRAFT_CANDIDATE = $oldCandidate
}
