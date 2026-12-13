$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$helper = Join-Path $PSScriptRoot '..\desktop\windows-document-read.ps1'
$tokens = $null
$errors = $null
[System.Management.Automation.Language.Parser]::ParseFile($helper, [ref]$tokens, [ref]$errors) | Out-Null
if ($errors.Count -gt 0) { throw 'helper_parse_failed' }
$source = [IO.File]::ReadAllText($helper)
$match = [regex]::Match($source, "(?s)Add-Type -TypeDefinition @'\r?\n(?<source>.*?)\r?\n'@")
if (-not $match.Success) { throw 'helper_source_missing' }
# Compile the exact production reader; never enumerate or read user windows here.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition $match.Groups['source'].Value
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;
// Self-owned invisible message-only fixture, not an editor launched against user data.
public sealed class WhaleDocumentGetterFixture : NativeWindow, IDisposable {
  public string Text="\u4f60\u597d\r\n\ud83d\ude42";
  public long Document=123, ReadOnly=1, Modified=0, CodePage=65001;
  public int GetterCalls=0;
  public WhaleDocumentGetterFixture() { CreateHandle(new CreateParams { Parent=new IntPtr(-3), Caption="WhaleGetterFixture" }); }
  protected override void WndProc(ref Message m) {
    switch(m.Msg) {
      case 14: GetterCalls++; m.Result=new IntPtr(Text.Length); return;
      case 2006: GetterCalls++; m.Result=new IntPtr(Encoding.UTF8.GetByteCount(Text)); return;
      case 2137: GetterCalls++; m.Result=new IntPtr(CodePage); return;
      case 2140: GetterCalls++; m.Result=new IntPtr(ReadOnly); return;
      case 2159: GetterCalls++; m.Result=new IntPtr(Modified); return;
      case 2357: GetterCalls++; m.Result=new IntPtr(Document); return;
      case 13:
        GetterCalls++; int count=Math.Min(Text.Length,Math.Max(0,(int)m.WParam.ToInt64()-1));
        char[] chars=new char[count+1]; Text.CopyTo(0,chars,0,count);
        // Reply to the getter's buffer inside this process, never touch remote process memory.
        Marshal.Copy(chars,0,m.LParam,chars.Length); m.Result=new IntPtr(count); return;
      default: base.WndProc(ref m); return;
    }
  }
  public void Dispose() { DestroyHandle(); }
}
'@
$fixture = [WhaleDocumentGetterFixture]::new()
try {
  $evidence = [WhaleDocumentRead]::Evidence($fixture.Handle)
  $utf8 = [Text.Encoding]::UTF8.GetBytes($fixture.Text)
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $expected = ([BitConverter]::ToString($sha.ComputeHash($utf8))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
  if ($evidence[0] -cne '123' -or $evidence[1] -cne $expected -or [int]$evidence[2] -ne $utf8.Length -or
      [int]$evidence[3] -ne $fixture.Text.Length) { throw 'getter_evidence_mismatch' }
  $messagesBefore = $fixture.GetterCalls
  $deniedMessage = $false
  try { [WhaleDocumentRead]::ReadScalar($fixture.Handle,12) | Out-Null } catch { $deniedMessage = $true }
  if (-not $deniedMessage -or $fixture.GetterCalls -ne $messagesBefore) { throw 'getter_allowlist_failed' }
  $deniedStates = 0
  foreach ($name in @('ReadOnly','Modified','CodePage')) {
    $original = $fixture.$name
    $fixture.$name = if ($name -ceq 'Modified') { 1 } else { 0 }
    try { [WhaleDocumentRead]::Evidence($fixture.Handle) | Out-Null } catch { $deniedStates++ }
    $fixture.$name = $original
  }
  if ($deniedStates -ne 3) { throw 'getter_state_failed' }
  @{ passed=$true; parser=$true; productionCSharpCompiled=$true; nativeGetterFixture=$true;
    getterAllowlist=$true; deniedStates=$deniedStates; fixtureOnly=$true; productionEndToEnd=$false;
    userWindowsRead=0; userFilesRead=0; appsLaunched=0; screenshots=0; inputs=0; modelCalls=0 } | ConvertTo-Json -Compress
} finally { $fixture.Dispose() }
