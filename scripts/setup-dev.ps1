[CmdletBinding()]
param(
    [string]$PythonExe = "",
    [switch]$IncludeSpeechRecognition
)

$ErrorActionPreference = "Stop"
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$VenvDir = Join-Path $ProjectRoot "engine\.venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"

if (-not $PythonExe) {
    $Candidates = @(
        $env:APP_PYTHON,
        (Join-Path $ProjectRoot "engine\.venv\Scripts\python.exe"),
        (Join-Path (Split-Path $ProjectRoot -Parent) "qq-deepseek-bot\.venv\Scripts\python.exe")
    )
    $PythonExe = $Candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
}

if (-not $PythonExe) {
    $PythonCommand = Get-Command py -ErrorAction SilentlyContinue
    if ($PythonCommand) {
        & $PythonCommand.Source -3.12 -m venv $VenvDir
        if ($LASTEXITCODE -ne 0) {
            throw "无法使用 Python Launcher 创建环境。请安装 Python 3.12，或用 -PythonExe 指定 python.exe。"
        }
    } else {
        $PythonCommand = Get-Command python -ErrorAction SilentlyContinue
        if (-not $PythonCommand) {
            throw "没有找到 Python 3.12。请安装 Python 3.12，或用 -PythonExe 指定 python.exe。"
        }
        & $PythonCommand.Source -m venv $VenvDir
        if ($LASTEXITCODE -ne 0) { throw "创建独立 Python 环境失败。" }
    }
} elseif (-not (Test-Path -LiteralPath $VenvPython)) {
    & $PythonExe -m venv $VenvDir
    if ($LASTEXITCODE -ne 0) { throw "创建独立 Python 环境失败。" }
}

if (-not (Test-Path -LiteralPath $VenvPython)) {
    throw "虚拟环境创建后仍找不到 $VenvPython"
}

$PythonVersion = & $VenvPython -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"
if ($LASTEXITCODE -ne 0 -or $PythonVersion -ne "3.12") {
    throw "当前应用运行环境必须是 Python 3.12，检测到：$PythonVersion"
}

Write-Host "[1/2] 安装桌面应用所需 Python 依赖..."
& $VenvPython -m pip install -r (Join-Path $ProjectRoot "engine\requirements-desktop.txt")
if ($LASTEXITCODE -ne 0) { throw "桌面依赖安装失败；原机器人目录和环境未被修改。" }

if ($IncludeSpeechRecognition) {
    Write-Host "[2/2] 安装可选语音识别依赖（体积较大）..."
    & $VenvPython -m pip install -r (Join-Path $ProjectRoot "engine\requirements-speech.txt")
    if ($LASTEXITCODE -ne 0) { throw "语音识别依赖安装失败；桌面聊天基础依赖仍已保留。" }
} else {
    Write-Host "[2/2] 跳过可选 Whisper 语音识别依赖。"
}

Write-Host ""
Write-Host "Python 环境已准备好：$VenvPython"
Write-Host "下一步：在项目根目录运行 npm install，然后 npm run dev。"
