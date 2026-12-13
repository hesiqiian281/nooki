$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
# Read only. No ShellExecute, process launch, shortcut arguments or URI support.
$rows = [Collections.Generic.List[object]]::new()
$seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$count = 0
function Add-Candidate([string]$name, [string]$image, [string]$source) {
  if (-not $name -or $name.Length -gt 120 -or $name -match '[\x00-\x1F\x7F]' -or
      -not $image -or $image.Length -gt 2048 -or $image -notmatch '^[a-zA-Z]:\\' -or
      $image -match '[\x00-\x1F\x7F"<>|?*]' -or $image.Substring(2).Contains(':') -or $image -notmatch '(?i)\.exe$') { return }
  $full = [IO.Path]::GetFullPath($image)
  if (-not $full.Equals($image,[StringComparison]::OrdinalIgnoreCase)) { return }
  if ([IO.Path]::GetFileName($full) -match '(?i)^(cmd|powershell|pwsh|wt|windowsterminal|wscript|cscript|mshta|rundll32|regsvr32|explorer|regedit|mmc|control|taskmgr|chrome|msedge|firefox|brave|opera|msiexec|setup|install|installer|uninstall|uninstaller|reg|schtasks|shutdown|bcdedit|diskpart|net|netsh|sc|wmic|wsl|bash|python(w|[0-9.]+)?|node|javaw?|conhost)\.exe$') { return }
  # A recorded path that no longer exists (uninstall residue, moved install) must
  # never be offered: approving it would only fail identity verification later.
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { return }
  if ($seen.Add($full)) {
    $rows.Add([pscustomobject]@{ name=$name.Trim(); imagePath=$full; source=$source })
    if ($rows.Count -gt 256) { throw 'catalog_limit' }
  }
}
try {
  foreach ($root in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths',
      'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths',
      'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths')) {
    if (-not (Test-Path -LiteralPath $root)) { continue }
    foreach ($key in Get-ChildItem -LiteralPath $root) {
      $count++; if ($count -gt 2048) { throw 'catalog_limit' }
      $image = $key.GetValue('', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      if ($image -is [string]) { Add-Candidate ([IO.Path]::GetFileNameWithoutExtension($key.PSChildName)) $image 'app-paths' }
    }
  }
  $shell = New-Object -ComObject WScript.Shell
  # Uninstall entries record the vendor's own explicit executable path. Only a
  # DisplayIcon that already ends in .exe is used - a bare install directory is
  # never enumerated or guessed (WeChat-class apps have no App Paths entry and
  # often no Start menu shortcut, so this is their only recorded path).
  foreach ($root in @('HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
      'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
      'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall')) {
    if (-not (Test-Path -LiteralPath $root)) { continue }
    foreach ($key in Get-ChildItem -LiteralPath $root) {
      $count++; if ($count -gt 2048) { throw 'catalog_limit' }
      $properties = $null
      try { $properties = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction Stop } catch { continue }
      $uninstallName = [string]$properties.DisplayName
      $icon = [string]$properties.DisplayIcon
      if (-not $uninstallName -or -not $icon) { continue }
      # DisplayIcon may carry quotes and a ",0" icon-index suffix.
      $image = $icon.Trim().Trim('"')
      if ($image -match ',\s*-?\d+\s*$') { $image = ($image -replace ',\s*-?\d+\s*$', '').Trim().Trim('"') }
      if ($image -notmatch '(?i)^[a-zA-Z]:\\.+\.exe$') { continue }
      Add-Candidate $uninstallName $image 'uninstall-icon'
    }
  }
  # Desktop links are the only recorded path for some apps (for example a vendor
  # version that registers no Uninstall entry and no Start menu shortcut).
  foreach ($desktopFolder in (@([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory')) | Select-Object -Unique)) {
    if (-not $desktopFolder -or -not (Test-Path -LiteralPath $desktopFolder)) { continue }
    $desktopQueue = [Collections.Generic.Queue[string]]::new(); $desktopQueue.Enqueue($desktopFolder)
    while ($desktopQueue.Count) {
      $desktopDir = $desktopQueue.Dequeue()
      $desktopInfo = [IO.DirectoryInfo]::new($desktopDir)
      if ($desktopInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
      foreach ($desktopItem in $desktopInfo.EnumerateFileSystemInfos()) {
        $count++; if ($count -gt 2048) { throw 'catalog_limit' }
        if ($desktopItem.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        if ($desktopItem -is [IO.DirectoryInfo]) { $desktopQueue.Enqueue($desktopItem.FullName); continue }
        if ($desktopItem.Extension -ine '.lnk') { continue }
        $desktopShortcut = $shell.CreateShortcut($desktopItem.FullName)
        try {
          # Argument policy: no-argument links always pass; a link whose arguments are
          # ONLY benign --flag / --flag=value switches (e.g. WeChat's --scene=desktop)
          # is accepted because the launch itself is still the bare exe. Anything with
          # paths, quotes, URLs or shell metacharacters is refused.
          $desktopArgs = [string]$desktopShortcut.Arguments
          if (-not [string]::IsNullOrWhiteSpace($desktopArgs) -and
              $desktopArgs -notmatch '^(?:--[A-Za-z0-9_\-]+(?:=[A-Za-z0-9_\-]{1,32})?)(?:\s+--[A-Za-z0-9_\-]+(?:=[A-Za-z0-9_\-]{1,32})?)*$') { continue }
          Add-Candidate $desktopItem.BaseName $desktopShortcut.TargetPath 'desktop-shortcut'
        } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($desktopShortcut) }
      }
    }
  }
  try {
    foreach ($folder in (@([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms')) | Select-Object -Unique)) {
      if (-not $folder -or -not (Test-Path -LiteralPath $folder)) { continue }
      $queue = [Collections.Generic.Queue[string]]::new(); $queue.Enqueue($folder)
      while ($queue.Count) {
        $directory = $queue.Dequeue()
        $info = [IO.DirectoryInfo]::new($directory)
        if ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        foreach ($item in $info.EnumerateFileSystemInfos()) {
          $count++; if ($count -gt 2048) { throw 'catalog_limit' }
          if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
          if ($item -is [IO.DirectoryInfo]) { $queue.Enqueue($item.FullName); continue }
          if ($item.Extension -ine '.lnk') { continue }
          $shortcut = $shell.CreateShortcut($item.FullName)
          try {
            # Existing links are only read, never saved or invoked. Only benign
            # --flag / --flag=value switches may accompany the target; anything that
            # would be lost by a bare GUI launch (paths, URLs, quotes, metachars) is
            # refused.
            $linkArgs = [string]$shortcut.Arguments
            if (-not [string]::IsNullOrWhiteSpace($linkArgs) -and
                $linkArgs -notmatch '^(?:--[A-Za-z0-9_\-]+(?:=[A-Za-z0-9_\-]{1,32})?)(?:\s+--[A-Za-z0-9_\-]+(?:=[A-Za-z0-9_\-]{1,32})?)*$') { continue }
            Add-Candidate $item.BaseName $shortcut.TargetPath 'start-menu'
          } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut) }
        }
      }
    }
  } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) }
  [pscustomobject]@{ ok=$true; truncated=$false; apps=@($rows.ToArray()) } | ConvertTo-Json -Depth 4 -Compress
} catch {
  # Never publish a partial or failed enumeration as a unique choice.
  [pscustomobject]@{ ok=$false; apps=@(); status= $(if ($_.Exception.Message -eq 'catalog_limit') { 'catalog_limit' } else { 'catalog_failed' });
    errorType=$_.Exception.GetType().Name; line=$_.InvocationInfo.ScriptLineNumber } | ConvertTo-Json -Compress
  exit 1
}
