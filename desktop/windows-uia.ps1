param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^\d{1,20}$')]
    [string]$WindowHandle,

    [ValidateSet('inspect', 'invoke', 'setValue')]
    [string]$Mode = 'inspect',

    [string]$RuntimeId = '',
    [string]$ExpectedTitleBase64 = '',
    [string]$ExpectedNameBase64 = '',
    [int]$ExpectedProcessId = 0,
    [string]$ExpectedGeometryBase64 = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)

function Get-ElementRuntimeIdString($element) {
    return [string]::Join(',', [string[]]$element.GetRuntimeId())
}

function Test-SafeButtonLabel([string]$Name) {
    $safe = $Name -match '^(?i:open|view|browse|back|next|previous|refresh|search|expand|collapse|home|help)(\b|[\s,:;.!?()\-]|$)' `
        -or $Name -match '^(\u6253\u5f00|\u67e5\u770b|\u6d4f\u89c8|\u8fd4\u56de|\u4e0b\u4e00\u6b65|\u4e0a\u4e00\u6b65|\u5237\u65b0|\u641c\u7d22|\u5c55\u5f00|\u6536\u8d77|\u4e3b\u9875|\u5e2e\u52a9)'
    $blocked = $Name -match '(?i)delete|remove|submit|send|pay|purchase|buy|transfer|install|uninstall|approve|confirm|publish|post|checkout|logout|sign out|close|quit|reset|clear|erase|cancel|password|passcode|credential|secret|private|privacy|billing|account|\btoken\b|\bkey\b|\u5220\u9664|\u79fb\u9664|\u63d0\u4ea4|\u53d1\u9001|\u4ed8\u6b3e|\u652f\u4ed8|\u8d2d\u4e70|\u8f6c\u8d26|\u5b89\u88c5|\u5378\u8f7d|\u6279\u51c6|\u786e\u8ba4|\u53d1\u5e03|\u9000\u51fa|\u6ce8\u9500|\u5173\u95ed|\u91cd\u7f6e|\u6e05\u9664|\u64e6\u9664|\u53d6\u6d88|\u540c\u610f|\u6388\u6743|\u6267\u884c|\u8fd0\u884c|\u5bc6\u7801|\u53e3\u4ee4|\u51ed\u636e|\u5bc6\u94a5|\u4ee4\u724c|\u79d8\u5bc6|\u79c1\u5bc6|\u9690\u79c1|\u8d26\u5355|\u8d26\u6237|\u8d26\u53f7'
    return $safe -and -not $blocked
}

function Test-SafeTextFieldLabel([string]$Name) {
    if ([string]::IsNullOrWhiteSpace($Name) -or $Name.Length -gt 120 -or $Name -match '[\x00-\x1f\x7f]') {
        return $false
    }
    return -not ($Name -match '(?i)password|passcode|credential|secret|private|privacy|billing|account|email|e-mail|phone|mobile|\btoken\b|\bkey\b|payment|card number|security code|\u5bc6\u7801|\u53e3\u4ee4|\u51ed\u636e|\u5bc6\u94a5|\u4ee4\u724c|\u79d8\u5bc6|\u79c1\u5bc6|\u9690\u79c1|\u8d26\u5355|\u8d26\u6237|\u8d26\u53f7|\u90ae\u7bb1|\u90ae\u4ef6|\u624b\u673a|\u7535\u8bdd|\u652f\u4ed8|\u4ed8\u6b3e|\u94f6\u884c\u5361|\u5b89\u5168\u7801')
}

# Optional strict single-window guard for continuous tasks. Manual legacy UIA
# retains its existing confirmation flow. This adds no new input capability.
function Assert-ComputerWindow {
    if (-not $ExpectedGeometryBase64) { return }
    $geometry = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ExpectedGeometryBase64)) | ConvertFrom-Json
    $handle = [IntPtr]$handleValue
    if ($geometry.PSObject.Properties.Name -contains 'lease') {
        $proof=$geometry.lease
        if (-not $proof -or [string]$proof.rootHandle -notmatch '^\d{1,20}$' -or [string]$proof.targetHandle -cne $WindowHandle -or
            [string]$proof.processStarted -notmatch '^\d{10,20}$' -or
            (Get-Process -Id $ExpectedProcessId).StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne [string]$proof.processStarted) { throw 'lease_process_changed' }
        $root=[IntPtr]([int64]([uint64]$proof.rootHandle))
        if (-not [WhaleUiaWindowGuard]::IsWindow($root) -or [WhaleUiaWindowGuard]::Pid($root) -ne $ExpectedProcessId) { throw 'lease_process_changed' }
        $rootRuntime=[System.Windows.Automation.AutomationElement]::FromHandle($root).GetRuntimeId()
        $runtime=[System.Windows.Automation.AutomationElement]::FromHandle($handle).GetRuntimeId()
        if (-not $runtime -or -not $rootRuntime -or [string]::Join(',', $rootRuntime) -cne [string]::Join(',', $proof.rootRuntimeId) -or
            [string]::Join(',', $runtime) -cne [string]::Join(',', $proof.targetRuntimeId)) { throw 'lease_runtime_changed' }
        if ([WhaleUiaWindowGuard]::Class($handle) -cne [string]$proof.targetClass) { throw 'lease_owner_changed' }
        if ($root -ne $handle) {
            if ([string]$proof.targetClass -cne '#32770' -or @($proof.ownerChain).Count -ne 1 -or
                [string]$proof.ownerChain[0] -cne [string]$proof.rootHandle -or
                [WhaleUiaWindowGuard]::GetWindow($handle,4) -ne $root) { throw 'lease_owner_changed' }
        } elseif (@($proof.ownerChain).Count -ne 0) { throw 'lease_owner_changed' }
    }
    if ([WhaleUiaWindowGuard]::GetAncestor([WhaleUiaWindowGuard]::GetForegroundWindow(), 2) -ne $handle) { throw 'target_not_foreground' }
    $rect = New-Object WhaleUiaWindowGuard+RECT
    if (-not [WhaleUiaWindowGuard]::GetWindowRect($handle, [ref]$rect)) { throw 'target_geometry_unavailable' }
    $client = New-Object WhaleUiaWindowGuard+RECT
    $origin = New-Object WhaleUiaWindowGuard+POINT
    if (-not [WhaleUiaWindowGuard]::GetClientRect($handle, [ref]$client) -or
        -not [WhaleUiaWindowGuard]::ClientToScreen($handle, [ref]$origin)) { throw 'target_geometry_unavailable' }
    foreach ($pair in @(
        @{ actual=@{ x=$rect.Left; y=$rect.Top; width=($rect.Right-$rect.Left); height=($rect.Bottom-$rect.Top) }; expected=$geometry.windowRect },
        @{ actual=@{ x=$origin.X; y=$origin.Y; width=($client.Right-$client.Left); height=($client.Bottom-$client.Top) }; expected=$geometry.clientRect }
    )) {
        if (-not $pair.expected) { throw 'target_geometry_missing' }
        foreach ($key in @('x','y','width','height')) {
            if ([int]$pair.actual[$key] -ne [int]$pair.expected.$key) { throw 'target_geometry_changed' }
        }
    }
    if ([WhaleUiaWindowGuard]::GetDpiForWindow($handle) -ne [int]$geometry.dpi) { throw 'target_dpi_changed' }
}

$previousComputerDpiContext = [IntPtr]::Zero

try {
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type -AssemblyName UIAutomationClient
    if ($ExpectedGeometryBase64) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WhaleUiaWindowGuard {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h,uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,System.Text.StringBuilder s,int n);
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h,out p); return p; }
  public static string Class(IntPtr h) { var s=new System.Text.StringBuilder(128); GetClassName(h,s,128); return s.ToString(); }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
'@
        $previousComputerDpiContext = [WhaleUiaWindowGuard]::SetThreadDpiAwarenessContext([IntPtr](-4))
        if ($previousComputerDpiContext -eq [IntPtr]::Zero) { throw 'dpi_context_unavailable' }
    }

    [long]$handleValue = 0
    if (-not [long]::TryParse($WindowHandle, [ref]$handleValue) -or $handleValue -le 0) {
        throw 'Invalid window handle.'
    }
    Assert-ComputerWindow

    $element = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$handleValue)
    if ($null -eq $element) {
        throw 'Target window is unavailable.'
    }

    $window = $element.Current
    if ($window.ControlType.ProgrammaticName -ne 'ControlType.Window') {
        throw 'Target is not a top-level window.'
    }

    if ($Mode -eq 'invoke' -or $Mode -eq 'setValue') {
        try {
            $expectedTitle = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ExpectedTitleBase64))
            $expectedName = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ExpectedNameBase64))
        } catch {
            throw 'Invocation identity encoding is invalid.'
        }
        if ($ExpectedProcessId -le 0 -or [string]::IsNullOrWhiteSpace($expectedTitle) -or [string]::IsNullOrWhiteSpace($expectedName) -or $RuntimeId -notmatch '^-?\d+(,-?\d+){0,15}$') {
            throw 'Invocation selector is invalid.'
        }
        if ($window.ProcessId -ne $ExpectedProcessId -or $window.Name -cne $expectedTitle) {
            throw 'Target window identity changed.'
        }
        $text = ''
        if ($Mode -eq 'setValue') {
            $text = [Console]::In.ReadToEnd()
            if ($text.Length -lt 1 -or $text.Length -gt 280 -or $text -match '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]') {
                throw 'Text input is empty, too long, or contains disallowed control characters.'
            }
        }

        $all = $element.FindAll(
            [System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition
        )
        $runtimeMatches = New-Object 'System.Collections.Generic.List[object]'
        $limit = [Math]::Min(1200, $all.Count)
        for ($index = 0; $index -lt $limit; $index++) {
            try {
                $candidate = $all.Item($index)
                if ((Get-ElementRuntimeIdString $candidate) -ceq $RuntimeId) {
                    $null = $runtimeMatches.Add($candidate)
                }
            } catch {
                # A provider may disappear while the tree is being read.
            }
        }
        if ($runtimeMatches.Count -ne 1) {
            throw 'Target control is missing or ambiguous.'
        }

        $target = $runtimeMatches[0]
        $current = $target.Current
        if (-not $current.IsControlElement -or $current.IsOffscreen -or -not $current.IsEnabled) {
            throw 'Target control is no longer eligible.'
        }
        if ($Mode -eq 'invoke') {
            if ($current.ControlType.ProgrammaticName -ne 'ControlType.Button' -or $current.Name -cne $expectedName -or -not (Test-SafeButtonLabel ([string]$current.Name))) {
                throw 'Target button is no longer eligible.'
            }
            $invokePattern = $null
            if (-not $target.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invokePattern)) {
                throw 'Target control does not support InvokePattern.'
            }
            Assert-ComputerWindow
            $null = $invokePattern.Invoke()
            [pscustomobject]@{ ok = $true; invoked = $true } | ConvertTo-Json -Compress
            exit 0
        }

        if ($current.ControlType.ProgrammaticName -ne 'ControlType.Edit' -or $current.IsPassword) {
            throw 'Target is not a permitted non-password text field.'
        }
        $labelName = ''
        if ($null -ne $current.LabeledBy) {
            try { $labelName = [string]$current.LabeledBy.Current.Name } catch { $labelName = '' }
        }
        if ($labelName -cne $expectedName -or -not (Test-SafeTextFieldLabel $labelName)) {
            throw 'Target field label is missing, changed, or sensitive.'
        }
        $valuePattern = $null
        if (-not $target.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern) -or $valuePattern.Current.IsReadOnly) {
            throw 'Target text field is not writable.'
        }
        Assert-ComputerWindow
        $null = $valuePattern.SetValue($text)
        [pscustomobject]@{ ok = $true; set = $true } | ConvertTo-Json -Compress
        exit 0
    }

    $all = $element.FindAll(
        [System.Windows.Automation.TreeScope]::Descendants,
        [System.Windows.Automation.Condition]::TrueCondition
    )
    $items = New-Object 'System.Collections.Generic.List[object]'
    $limit = [Math]::Min(1200, $all.Count)
    for ($index = 0; $index -lt $limit -and $items.Count -lt 250; $index++) {
        try {
            $candidate = $all.Item($index)
            $current = $candidate.Current
            if (-not $current.IsControlElement -or $current.IsOffscreen) { continue }

            $controlType = [string]$current.ControlType.ProgrammaticName
            if ($controlType -notmatch 'Button|Edit|Text|Document|CheckBox|RadioButton|ComboBox|ListItem|TabItem|MenuItem|Hyperlink|DataItem|TreeItem|Slider|Spinner') {
                continue
            }

            # Never request ValuePattern.Value. For Edit fields, only use the separate
            # LabeledBy element as the displayed label; never read the field Name.
            $name = ''
            $isPassword = $false
            $canSetValue = $false
            if ($controlType -eq 'ControlType.Edit') {
                $isPassword = [bool]$current.IsPassword
                if (-not $isPassword -and $null -ne $current.LabeledBy) {
                    try { $name = [string]$current.LabeledBy.Current.Name } catch { $name = '' }
                }
                if ($current.IsEnabled -and -not $isPassword -and (Test-SafeTextFieldLabel $name)) {
                    $valuePattern = $null
                    if ($candidate.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)) {
                        $canSetValue = -not [bool]$valuePattern.Current.IsReadOnly
                    }
                }
            } elseif ($controlType -notmatch 'Document|Password') {
                $name = [string]$current.Name
                if ($name.Length -gt 180) { $name = $name.Substring(0, 180) }
            }
            $rect = $current.BoundingRectangle
            # The param block declares [string]$RuntimeId, and PowerShell variable names are
            # case-insensitive: a loop variable named $runtimeId is the same constrained slot and
            # every assignment is coerced to a space-joined String. That silently cost the host
            # the identity evidence it needs to re-find this control. Keep a separate name.
            $elementRuntimeId = [int[]]@($candidate.GetRuntimeId())
            $canInvoke = $false
            if ($controlType -eq 'ControlType.Button' -and $current.IsEnabled -and (Test-SafeButtonLabel $name)) {
                $invokePattern = $null
                $canInvoke = [bool]$candidate.TryGetCurrentPattern(
                    [System.Windows.Automation.InvokePattern]::Pattern,
                    [ref]$invokePattern
                )
            }
            $null = $items.Add([pscustomobject]@{
                controlType = $controlType
                name = $name
                automationId = [string]$current.AutomationId
                className = [string]$current.ClassName
                enabled = [bool]$current.IsEnabled
                canInvoke = $canInvoke
                isPassword = $isPassword
                canSetValue = $canSetValue
                runtimeId = $elementRuntimeId
                rect = @{
                    x = [double]$rect.X
                    y = [double]$rect.Y
                    width = [double]$rect.Width
                    height = [double]$rect.Height
                }
            })
        } catch {
            # Individual providers can disappear while the tree is read; skip that node.
        }
    }

    $processName = ''
    try { $processName = (Get-Process -Id $window.ProcessId -ErrorAction Stop).ProcessName } catch { }
    [pscustomobject]@{
        window = @{ title = [string]$window.Name; process = [string]$processName; processId = [int]$window.ProcessId }
        elements = @($items.ToArray())
    } | ConvertTo-Json -Depth 6 -Compress
} catch {
    [Console]::Error.WriteLine('UIA operation failed: ' + $_.Exception.GetType().Name)
    exit 2
} finally {
    if ($previousComputerDpiContext -ne [IntPtr]::Zero) {
        [void][WhaleUiaWindowGuard]::SetThreadDpiAwarenessContext($previousComputerDpiContext)
    }
}
