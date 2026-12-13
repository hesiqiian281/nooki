[CmdletBinding()]
param(
    [string]$BuildPython = "",
    [switch]$VerifyExisting
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$CacheDir = Join-Path $ProjectRoot ".runtime-cache"
$WheelDir = Join-Path $CacheDir "wheels-313"
$Archive = Join-Path $CacheDir "python-3.13.15-embed-amd64.zip"
$OutputRuntime = Join-Path $ProjectRoot "runtime"
$LockFile = Join-Path $ProjectRoot "engine\requirements-runtime-313.lock"
$ArchiveUrl = "https://www.python.org/ftp/python/3.13.15/python-3.13.15-embed-amd64.zip"
$ArchiveSha256 = "d1f04d990aee1253d8569e8e5104e30fa9f5fa830899f14843448872d936a2cf"

function Assert-ExitCode([string]$Message) {
    if ($LASTEXITCODE -ne 0) { throw $Message }
}

function Test-Runtime([string]$RuntimePath) {
    $Python = Join-Path $RuntimePath "python.exe"
    if (-not (Test-Path -LiteralPath $Python)) { throw "缺少运行时解释器：$Python" }
    $Version = & $Python -c "import sys; print('.'.join(map(str, sys.version_info[:3])))"
    Assert-ExitCode "无法启动内嵌 Python。"
    if ($Version.Trim() -ne "3.13.15") { throw "运行时版本不匹配：$Version" }
    & $Python -c "import nonebot, fastapi, uvicorn, httpx, PIL, pydantic, edge_tts, websockets, psutil, nonebot.adapters.onebot.v11"
    Assert-ExitCode "内嵌运行时依赖导入失败。"
    Push-Location (Join-Path $ProjectRoot "engine")
    try {
        & $Python -m unittest discover -s . -p "test_*.py" -q
        Assert-ExitCode "内嵌 Python 回归测试失败。"
    } finally {
        Pop-Location
    }
    Write-Host "Python 3.13.15 运行时导入与项目回归测试通过。"
}

New-Item -ItemType Directory -Path $CacheDir -Force | Out-Null

if ($VerifyExisting) {
    if (-not (Test-Path -LiteralPath $OutputRuntime)) { throw "找不到待验证运行时：$OutputRuntime" }
    Test-Runtime $OutputRuntime
    exit 0
}

if (Test-Path -LiteralPath $OutputRuntime) {
    throw "目标目录已存在，为避免覆盖用户文件已停止：$OutputRuntime。验证现有运行时请使用 -VerifyExisting。"
}
if (Test-Path -LiteralPath $Archive) {
    $archiveHash = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($archiveHash -ne $ArchiveSha256) { throw "Python 嵌入包 SHA-256 不匹配：$archiveHash" }
} else {
    Invoke-WebRequest -Uri $ArchiveUrl -OutFile $Archive -TimeoutSec 180
    $archiveHash = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($archiveHash -ne $ArchiveSha256) { throw "Python 嵌入包 SHA-256 不匹配：$archiveHash" }
}

if (-not $BuildPython) {
    $candidate = Join-Path $ProjectRoot "engine\.venv\Scripts\python.exe"
    if (Test-Path -LiteralPath $candidate) { $BuildPython = $candidate }
}
if (-not $BuildPython -or -not (Test-Path -LiteralPath $BuildPython)) {
    throw "需要一个可运行 pip 的 Python 来下载目标 wheel；请用 -BuildPython 指定解释器。"
}

New-Item -ItemType Directory -Path $WheelDir -Force | Out-Null
$downloadArgs = @(
    "-m", "pip", "download", "--require-hashes", "--dest", $WheelDir,
    "--only-binary=:all:", "--python-version", "3.13", "--implementation", "cp",
    "--abi", "cp313", "--abi", "abi3", "--abi", "none", "--platform", "win_amd64",
    "-r", $LockFile
)
& $BuildPython @downloadArgs
Assert-ExitCode "下载/哈希校验 Python 3.13 wheels 失败。"

$lockEntries = @{}
foreach ($line in Get-Content -LiteralPath $LockFile) {
    if ($line.TrimStart().StartsWith("#") -or -not $line.Trim()) { continue }
    if ($line -notmatch '^([A-Za-z0-9_.-]+)==([A-Za-z0-9_.+-]+)\s+--hash=sha256:([a-fA-F0-9]{64})$') {
        throw "锁文件行格式错误：$line"
    }
    $key = ($Matches[1].ToLowerInvariant() -replace '[-_.]+', '-') + "==" + $Matches[2]
    $lockEntries[$key] = $Matches[3].ToLowerInvariant()
}

$stage = Join-Path $CacheDir ("runtime-stage-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    Expand-Archive -LiteralPath $Archive -DestinationPath $stage
    $pthPath = Join-Path $stage "python313._pth"
    $pthText = [IO.File]::ReadAllText($pthPath)
    if ($pthText -notmatch '(?im)^\s*Lib\\site-packages\s*$') {
        $pthText = $pthText.TrimEnd() + "`r`nLib\site-packages`r`n"
    }
    if ($pthText -notmatch '(?im)^\s*import\s+site\s*$') {
        $pthText = $pthText.TrimEnd() + "`r`nimport site`r`n"
    }
    [IO.File]::WriteAllText($pthPath, $pthText, [Text.UTF8Encoding]::new($false))

    $sitePackages = Join-Path $stage "Lib\site-packages"
    New-Item -ItemType Directory -Path $sitePackages -Force | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $wheelCount = 0
    foreach ($entry in $lockEntries.GetEnumerator()) {
        $parts = $entry.Key -split '==', 2
        $wheelPattern = ($parts[0] -replace '-', '_') + "-$($parts[1])-*.whl"
        $wheel = Get-ChildItem -LiteralPath $WheelDir -File -Filter $wheelPattern | Select-Object -First 1
        if (-not $wheel) { throw "wheelhouse 缺少 $($entry.Key)" }
        $wheelHash = (Get-FileHash -LiteralPath $wheel.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($wheelHash -ne $entry.Value) { throw "wheel SHA-256 不匹配：$($wheel.Name)" }
        [System.IO.Compression.ZipFile]::ExtractToDirectory($wheel.FullName, $sitePackages)
        $wheelCount++
    }
    if ($wheelCount -ne $lockEntries.Count) { throw "解包数量错误：$wheelCount/$($lockEntries.Count)" }

    Test-Runtime $stage
    Move-Item -LiteralPath $stage -Destination $OutputRuntime
} catch {
    Write-Warning "运行时构建失败；诊断暂存目录保留在：$stage"
    throw
}

Write-Host "独立 Python 运行时已生成：$OutputRuntime"
