<#
  Offline text locator: OCR one PNG and report where a piece of text sits in it.
  Called by desktop/main.js only after a UI Automation name lookup came up empty. The
  caller maps the box back to screen coordinates and re-tests that point before any
  input is issued, so this file never decides to click anything itself.
  Prints exactly one JSON object. The recognised text never leaves this process - only
  the matched box and counters - because a window full of chat lines is user content.
#>
param([string]$Image, [string]$Text)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Write-OcrResult($value) {
  [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress -Depth 6))
  return
}

# OCR splits Chinese into one word per glyph, so its line text arrives as "登 山 小 分 队".
# Comparing after dropping every kind of space is what makes a label match a recognised line.
function ConvertTo-OcrKey([string]$value) {
  if ([string]::IsNullOrEmpty($value)) { return '' }
  return ($value -replace '[\s\u00a0\u3000]+', '')
}

function Select-OcrTextMatch($lines, [string]$needle) {
  $key = ConvertTo-OcrKey $needle
  if ($key.Length -lt 1) { return @{ status = 'invalid_argument'; rule = 'none'; matches = 0; box = $null } }
  $exact = @($lines | Where-Object { $_.key -ceq $key })
  if ($exact.Count -eq 1) { return @{ status = 'text_found'; rule = 'exact'; matches = 1; box = $exact[0].box } }
  if ($exact.Count -gt 1) { return @{ status = 'text_ambiguous'; rule = 'exact'; matches = $exact.Count; box = $null } }
  # A single glyph would match half the window; "contains" needs a real fragment.
  if ($key.Length -lt 2) { return @{ status = 'text_missing'; rule = 'none'; matches = 0; box = $null } }
  $loose = @($lines | Where-Object { $_.key.Length -ge $key.Length -and $_.key.IndexOf($key, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 })
  if ($loose.Count -eq 1) { return @{ status = 'text_found'; rule = 'contains'; matches = 1; box = $loose[0].box } }
  if ($loose.Count -gt 1) { return @{ status = 'text_ambiguous'; rule = 'contains'; matches = $loose.Count; box = $null } }
  return @{ status = 'text_missing'; rule = 'none'; matches = 0; box = $null }
}

try {
  if ([string]::IsNullOrWhiteSpace($Image) -or -not (Test-Path -LiteralPath $Image -PathType Leaf)) {
    Write-OcrResult @{ ok = $false; status = 'image_missing' }
    return
  }
  if ([string]::IsNullOrWhiteSpace($Text) -or $Text.Length -gt 80) {
    Write-OcrResult @{ ok = $false; status = 'text_invalid' }
    return
  }
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]0x60 + '1')
  })[0]
  if (-not $asTaskGeneric) { Write-OcrResult @{ ok = $false; status = 'ocr_unavailable'; error = 'asTask' }; return }
  function Await($operation, $resultType) {
    $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($operation))
    [void]$task.Wait(-1)
    return $task.Result
  }

  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

  # The Chinese pack is the only recogniser that reads these windows; the profile list is
  # a fallback for a machine where zh-Hans-CN is not installed at all.
  $engine = $null
  try {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language 'zh-Hans-CN'))
  } catch { $engine = $null }
  if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
  if (-not $engine) { Write-OcrResult @{ ok = $false; status = 'ocr_unavailable'; error = 'engine' }; return }

  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Image)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $watch = [System.Diagnostics.Stopwatch]::StartNew()
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $watch.Stop()

  $lines = @()
  foreach ($line in @($result.Lines)) {
    $words = @($line.Words)
    if ($words.Count -lt 1) { continue }
    $first = $words[0].BoundingRect
    $last = $words[$words.Count - 1].BoundingRect
    $left = [double]$first.X
    $top = [double]$first.Y
    $width = ($last.X + $last.Width) - $first.X
    $height = [Math]::Max([double]$first.Height, [double]$last.Height)
    if ($width -le 0 -or $height -le 0) { continue }
    $lines += @{
      key = (ConvertTo-OcrKey ([string]$line.Text))
      box = @{
        left = [int][Math]::Round($left)
        top = [int][Math]::Round($top)
        width = [int][Math]::Round($width)
        height = [int][Math]::Round($height)
        centerX = [int][Math]::Round($left + $width / 2)
        centerY = [int][Math]::Round($top + $height / 2)
      }
    }
  }

  $match = Select-OcrTextMatch $lines $Text
  [void]$stream.Dispose()
  Write-OcrResult @{
    ok = [bool]($match.status -eq 'text_found')
    status = $match.status
    rule = $match.rule
    matches = [int]$match.matches
    box = $match.box
    imageWidth = [int]$bitmap.PixelWidth
    imageHeight = [int]$bitmap.PixelHeight
    lines = [int]$lines.Count
    engine = [string]$engine.RecognizerLanguage.LanguageTag
    ms = [int]$watch.ElapsedMilliseconds
  }
} catch {
  Write-OcrResult @{ ok = $false; status = 'ocr_unavailable'; error = [string]$_.Exception.GetType().Name }
}
