param(
    [Parameter(Mandatory=$true)][ValidateRange(1,2147483647)][int]$RootProcessId,
    [Parameter(Mandatory=$true)][string]$StopFile,
    [ValidateRange(500,5000)][int]$IntervalMs = 500,
    [ValidateRange(10,300)][int]$DurationSeconds = 180
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$cacheRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\.runtime-cache'))
$stopPath = [IO.Path]::GetFullPath($StopFile)
if (-not $stopPath.StartsWith($cacheRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -or
    [IO.Path]::GetFileName($stopPath) -ne 'stop-sampling') { throw 'invalid_owned_stop_file' }
Add-Type -Namespace OwnedCurve -Name Gui -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll", SetLastError=true)] public static extern uint GetGuiResources(System.IntPtr h, uint f); [System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern void SetLastError(uint n);' | Out-Null
$known = @{}
function Emit($value) { [Console]::Out.WriteLine((ConvertTo-Json -InputObject $value -Depth 5 -Compress)); [Console]::Out.Flush() }
function Identity($process) { return $process.CreationDate.ToUniversalTime().Ticks.ToString() }
function Read-NativeProcess([int]$processNumber) {
    return Get-CimInstance Win32_Process -Filter ("ProcessId = {0}" -f $processNumber) -Property ProcessId,ParentProcessId,CreationDate,Name
}
function Register($process) {
    $number = [int]$process.ProcessId
    if ($known.ContainsKey($number)) { return }
    if ($known.Count -ge 128) { throw 'owned_tree_limit' }
    $known[$number] = @{ pid=$number; parentPid=[int]$process.ParentProcessId; started=(Identity $process); name=[string]$process.Name }
}
$root = Read-NativeProcess $RootProcessId
if ($null -eq $root) { throw 'owned_root_missing' }
Register $root
Emit @{ event='ready'; rootPid=$RootProcessId; started=(Identity $root) }
$deadline = [DateTime]::UtcNow.AddSeconds($DurationSeconds)
$tick = 0
do {
    $tick++
    # One bounded WMI request for known identities and their direct children, not two per PID.
    # Newly discovered parents contribute their children on the next sample.
    $filter = (@($known.Keys) | ForEach-Object { "ProcessId = $_ OR ParentProcessId = $_" }) -join ' OR '
    $nativeRows = @(Get-CimInstance Win32_Process -Filter $filter -Property ProcessId,ParentProcessId,CreationDate,Name)
    $byId = @{}
    foreach ($native in $nativeRows) { $byId[[int]$native.ProcessId]=$native }
    foreach ($candidate in $nativeRows) {
        $parentNumber=[int]$candidate.ParentProcessId
        if ($known.ContainsKey($parentNumber) -and $byId.ContainsKey($parentNumber) -and
            (Identity $byId[$parentNumber]) -eq $known[$parentNumber].started -and
            $candidate.CreationDate -ge $byId[$parentNumber].CreationDate) { Register $candidate }
    }
    foreach ($number in @($known.Keys)) {
        $owned = $known[$number]
        $row = @{ event='sample'; tick=$tick; ts=[DateTime]::UtcNow.ToString('o'); pid=$number; parentPid=$owned.parentPid;
            started=$owned.started; name=$owned.name; state='unavailable'; cpuSeconds=$null; workingSetMB=$null; handleCount=$null; gdiObjects=$null }
        $counter=$null
        try {
            $native = $byId[$number]
            if ($null -eq $native) { $row.state='exited' }
            elseif ((Identity $native) -ne $owned.started) { $row.state='identity_changed' }
            else {
                $counter = Get-Process -Id $number -ErrorAction Stop
                if ([Math]::Abs($counter.StartTime.ToUniversalTime().Ticks - $native.CreationDate.ToUniversalTime().Ticks) -gt 10000) {
                    $row.state='identity_changed'
                } else {
                    $row.cpuSeconds = [Math]::Round($counter.TotalProcessorTime.TotalSeconds, 6)
                    $row.workingSetMB = [Math]::Round($counter.WorkingSet64 / 1MB, 3)
                    $row.handleCount = $counter.HandleCount
                    [OwnedCurve.Gui]::SetLastError(0)
                    $gdi = [OwnedCurve.Gui]::GetGuiResources($counter.Handle, 0)
                    if ($gdi -ne 0 -or [Runtime.InteropServices.Marshal]::GetLastWin32Error() -eq 0) { $row.gdiObjects=[int]$gdi }
                    $row.state='running'
                }
            }
        } catch {
            # Missing metrics are not zero usage. A query failure never proves cleanup.
            $row.state='unavailable'
            if ($_.FullyQualifiedErrorId -like 'NoProcessFoundForGivenId*' -or ($null -ne $counter -and $counter.HasExited)) { $row.state='exiting' }
        } finally { if ($null -ne $counter) { $counter.Dispose() } }
        if ($row.state -ne 'running') { $row.cpuSeconds=$null; $row.workingSetMB=$null; $row.handleCount=$null; $row.gdiObjects=$null }
        Emit $row
    }
    Emit @{ event='tick'; tick=$tick; ts=[DateTime]::UtcNow.ToString('o'); identities=$known.Count }
    if (Test-Path -LiteralPath $stopPath) { break }
    Start-Sleep -Milliseconds $IntervalMs
} while ([DateTime]::UtcNow -lt $deadline)
Emit @{ event='end'; ticks=$tick; identities=$known.Count; deadlineReached=([DateTime]::UtcNow -ge $deadline) }
