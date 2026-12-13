'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), { spawnSync } = require('node:child_process');

test('production Unicode scalar packets preserve Chinese, punctuation and surrogate pairs; pacing never retries or writes after focus/key interference', () => {
  const source = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
  const start = source.indexOf('  public static INPUT[][] UnicodePackets(');
  const end = source.indexOf('  public static void Sleep(', start);
  assert(start > 0 && end > start);
  const text = '测试A123：你好，鲸鱼娘。🙂';
  const script = `
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class WhaleWin32 {
 public static IntPtr InputMarker = new IntPtr(123);
 public struct KEYBDINPUT { public ushort wVk,wScan; public uint dwFlags; public IntPtr dwExtraInfo; }
 public struct INPUTUNION { public KEYBDINPUT ki; }
 public struct INPUT { public int type; public INPUTUNION U; }
 public struct GUITHREADINFO { public uint cbSize; public IntPtr hwndFocus; }
 public static int Calls,Sleeps,MaxPacket; public static bool Busy,Lose,Fail; public static string Sent="";
 public static IntPtr GetForegroundWindow() { return new IntPtr(1); }
 public static bool GetGUIThreadInfo(uint id, ref GUITHREADINFO info) { info.hwndFocus=new IntPtr(Lose && Calls>0 ? 3 : 2); return true; }
 public static short GetAsyncKeyState(int key) { return (short)(Busy ? -32768 : 0); }
 public static uint SendInput(uint n, INPUT[] packet, int size) {
  Calls++; MaxPacket=Math.Max(MaxPacket,packet.Length); if(Fail) return 0;
  if(packet.Length!=2 && packet.Length!=4) throw new Exception("unbounded_packet");
  for(int i=0;i<packet.Length;i+=2) {
   if(packet[i].U.ki.dwFlags!=4 || packet[i+1].U.ki.dwFlags!=6 || packet[i].U.ki.wScan!=packet[i+1].U.ki.wScan
     || packet[i].U.ki.dwExtraInfo!=InputMarker) throw new Exception("bad_pair");
   Sent+=(char)packet[i].U.ki.wScan;
  }
  return n;
 }
 public static void Sleep(int ms) { if(ms!=12) throw new Exception("unbounded_delay"); Sleeps++; }
 ${source.slice(start, end)}
}
'@
$text=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(text).toString('base64')}'))
foreach($mode in @('valid','surrogate','busy','focus','incomplete','limit')) {
 [WhaleWin32]::Calls=0; [WhaleWin32]::Sleeps=0; [WhaleWin32]::MaxPacket=0; [WhaleWin32]::Sent=''
 [WhaleWin32]::Busy=($mode -eq 'busy'); [WhaleWin32]::Lose=($mode -eq 'focus'); [WhaleWin32]::Fail=($mode -eq 'incomplete')
 $value=$text
 if($mode -eq 'surrogate') { $value='A'+[char]0xd800 }
 if($mode -eq 'limit') { $value='x'*281 }
 $failed=$false
 try { [WhaleWin32]::SendUnicode($value) } catch { $failed=$true }
 @{mode=$mode;failed=$failed;calls=[WhaleWin32]::Calls;sleeps=[WhaleWin32]::Sleeps;maxPacket=[WhaleWin32]::MaxPacket;
  textBase64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([WhaleWin32]::Sent))} | ConvertTo-Json -Compress
}
`;
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const rows = result.stdout.trim().split(/\r?\n/).filter(s => s.startsWith('{')).map(s => JSON.parse(s));
  assert.equal(rows.length, 6);
  const valid = rows[0]; assert.equal(valid.failed, false);
  assert.equal(Buffer.from(valid.textBase64, 'base64').toString('utf8'), text);
  assert.equal(valid.calls, [...text].length); assert.equal(valid.sleeps, valid.calls); assert.equal(valid.maxPacket, 4);
  for (const row of rows.slice(1)) {
    assert.equal(row.failed, true, row.mode);
    assert.equal(row.calls, ['focus', 'incomplete'].includes(row.mode) ? 1 : 0, row.mode);
    assert.equal(row.sleeps, row.mode === 'focus' ? 1 : 0, row.mode);
  }
  assert.doesNotMatch(source, /Clipboard|SendKeys/);
});
