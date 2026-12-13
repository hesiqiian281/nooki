# Explicit maintenance download only. No installer, npm install, SDK require,
# browser launch, shared cache/profile access or automatic fallback.
$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$cacheRoot = Join-Path $repoRoot '.runtime-cache'
New-Item -ItemType Directory -Path $cacheRoot -Force | Out-Null
$stageRoot = Join-Path $cacheRoot ('browser-runtime-r3e2-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stageRoot | Out-Null
Write-Output ('Stage: ' + $stageRoot)
Add-Type -AssemblyName System.Net.Http
$handler = New-Object System.Net.Http.HttpClientHandler
$handler.AllowAutoRedirect = $false
$client = New-Object System.Net.Http.HttpClient($handler)
$client.Timeout = [TimeSpan]::FromMinutes(10)
$receipts = @()
function Receive-FixedArtifact {
    param([string]$Uri, [string]$Name, [long]$MaxBytes, [string]$ApprovedRedirect = '')
    if ([IO.Path]::GetFileName($Name) -ne $Name) { throw 'Invalid artifact name' }
    $target = Join-Path $stageRoot $Name
    $request = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Get, $Uri)
    $request.Headers.TryAddWithoutValidation('Accept-Encoding', 'identity') | Out-Null
    $request.Headers.TryAddWithoutValidation('User-Agent', 'WhaleBuddy-Runtime-Inventory/1') | Out-Null
    $cancellation = New-Object System.Threading.CancellationTokenSource
    $cancellation.CancelAfter([TimeSpan]::FromMinutes(10))
    $response = $null; $inputStream = $null; $outputStream = $null
    try {
        $response = $client.SendAsync($request, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead, $cancellation.Token).GetAwaiter().GetResult()
        $actualUri = $Uri
        if ([int]$response.StatusCode -eq 307 -and $ApprovedRedirect -and
            [string]$response.Headers.Location -ceq $ApprovedRedirect -and
            $response.RequestMessage.RequestUri.AbsoluteUri -ceq $Uri) {
            $response.Dispose(); $request.Dispose()
            $actualUri = $ApprovedRedirect
            $request = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Get, $actualUri)
            $request.Headers.TryAddWithoutValidation('Accept-Encoding', 'identity') | Out-Null
            $response = $client.SendAsync($request, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead, $cancellation.Token).GetAwaiter().GetResult()
        }
        if ([int]$response.StatusCode -ne 200 -or $response.RequestMessage.RequestUri.AbsoluteUri -cne $actualUri) {
            throw ('Fixed source refused; HTTP ' + [int]$response.StatusCode + '. Unknown redirects refused.')
        }
        if ($response.Content.Headers.ContentEncoding.Count -ne 0) { throw 'Unexpected transport content encoding' }
        $expectedBytes = $response.Content.Headers.ContentLength
        if ($null -eq $expectedBytes -or $expectedBytes -lt 1 -or $expectedBytes -gt $MaxBytes) { throw 'Missing or excessive content length' }
        $inputStream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
        $outputStream = [IO.File]::Open($target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        $buffer = New-Object byte[] 65536
        [long]$received = 0
        while ($true) {
            $read = $inputStream.ReadAsync($buffer, 0, $buffer.Length, $cancellation.Token).GetAwaiter().GetResult()
            if ($read -eq 0) { break }
            $received += $read
            if ($received -gt $expectedBytes -or $received -gt $MaxBytes) { throw 'Artifact exceeds declared boundary' }
            $outputStream.Write($buffer, 0, $read)
        }
        if ($received -ne $expectedBytes) { throw 'Truncated artifact' }
        $outputStream.Flush(); $outputStream.Dispose(); $outputStream = $null
        $storageHash = ''
        if ($response.Headers.Contains('x-goog-hash')) { $storageHash = [string]::Join(',', $response.Headers.GetValues('x-goog-hash')) }
        Write-Output ('Downloaded: ' + $Name + ' (' + $received + ' bytes)')
        return @{ name = $Name; url = $Uri; finalUrl = $actualUri; bytes = $received;
            sha256 = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant();
            storageHash = $storageHash; transport = 'HTTPS exact URL; automatic redirects disabled; at most one independently checked exact 307 destination';
            capturedAt = [DateTimeOffset]::UtcNow.ToString('o') }
    } finally {
        if ($outputStream) { $outputStream.Dispose() }
        if ($inputStream) { $inputStream.Dispose() }
        if ($response) { $response.Dispose() }
        $request.Dispose(); $cancellation.Dispose()
    }
}
try {
    # Write-Output progress is kept out of the receipt array by selecting hashtables.
    $rows = Receive-FixedArtifact -Uri 'https://registry.npmjs.org/playwright-core/1.63.0' -Name 'registry.json' -MaxBytes 1048576
    $rows | Where-Object { $_ -isnot [hashtable] } | Write-Output
    $receipts += @($rows | Where-Object { $_ -is [hashtable] })
    $metadata = Get-Content -LiteralPath (Join-Path $stageRoot 'registry.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $expectedIntegrity = 'sha512-rYCsBF/M5HjUch52bbtVONEFjv6Xu8sm8h72dNlR5bzIE1fvC/bxgspzkjSfU+MweEMmPM8KJebG6nnyxo5mCg=='
    $tarball = 'https://registry.npmjs.org/playwright-core/-/playwright-core-1.63.0.tgz'
    if ($metadata.name -cne 'playwright-core' -or $metadata.version -cne '1.63.0' -or
        $metadata.license -cne 'Apache-2.0' -or $metadata.dist.tarball -cne $tarball -or
        $metadata.dist.integrity -cne $expectedIntegrity) { throw 'Registry metadata differs from reviewed pin' }
    $rows = Receive-FixedArtifact -Uri $tarball -Name 'playwright-core-1.63.0.tgz' -MaxBytes 33554432
    $rows | Where-Object { $_ -isnot [hashtable] } | Write-Output
    $receipts += @($rows | Where-Object { $_ -is [hashtable] })
    $sha512 = (Get-FileHash -LiteralPath (Join-Path $stageRoot 'playwright-core-1.63.0.tgz') -Algorithm SHA512).Hash
    $hashBytes = New-Object byte[] 64
    for ($index = 0; $index -lt 64; $index++) { $hashBytes[$index] = [Convert]::ToByte($sha512.Substring($index * 2, 2), 16) }
    if ('sha512-' + [Convert]::ToBase64String($hashBytes) -cne $expectedIntegrity) { throw 'SDK tarball integrity mismatch' }
    $rows = Receive-FixedArtifact -Uri 'https://googlechromelabs.github.io/chrome-for-testing/153.0.8010.12.json' -Name 'cft-version.json' -MaxBytes 1048576
    $rows | Where-Object { $_ -isnot [hashtable] } | Write-Output
    $receipts += @($rows | Where-Object { $_ -is [hashtable] })
    $cft = Get-Content -LiteralPath (Join-Path $stageRoot 'cft-version.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $approvedBrowser = 'https://storage.googleapis.com/chrome-for-testing-public/153.0.8010.12/win64/chrome-win64.zip'
    $cftMatches = @($cft.downloads.chrome | Where-Object { $_.platform -ceq 'win64' -and $_.url -ceq $approvedBrowser })
    if ($cft.version -cne '153.0.8010.12' -or $cftMatches.Count -ne 1) { throw 'Google fixed-version metadata does not endorse the exact browser destination' }
    $rows = Receive-FixedArtifact -Uri 'https://cdn.playwright.dev/builds/cft/153.0.8010.12/win64/chrome-win64.zip' -Name 'chrome-win64.zip' -MaxBytes 536870912 -ApprovedRedirect $approvedBrowser
    $rows | Where-Object { $_ -isnot [hashtable] } | Write-Output
    $receipts += @($rows | Where-Object { $_ -is [hashtable] })
    $report = @{ schema = 1; acquiredAt = [DateTimeOffset]::UtcNow.ToString('o'); receipts = $receipts;
        available = $false; status = 'downloaded_not_executed';
        boundary = 'Exact official HTTPS sources; SDK SRI checked. Browser hashes are inventory/transport evidence, not independent authenticity or license approval.' }
    $json = $report | ConvertTo-Json -Depth 8
    [IO.File]::WriteAllText((Join-Path $stageRoot 'acquisition.json'), $json + [Environment]::NewLine, (New-Object Text.UTF8Encoding($false)))
    Write-Output ('Acquisition retained: ' + $stageRoot)
} finally {
    $client.Dispose(); $handler.Dispose()
}
