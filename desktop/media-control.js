'use strict';

const { execFile } = require('node:child_process');

const VALID_ACTIONS = new Set(['toggle', 'play', 'pause', 'next', 'previous']);

const APP_FRIENDLY_NAMES = [
  [/cloudmusic/i, '网易云音乐'],
  [/qqmusic/i, 'QQ 音乐'],
  [/spotify/i, 'Spotify'],
  [/kugou/i, '酷狗音乐'],
  [/kuwo/i, '酷我音乐'],
  [/soda|qishui/i, '汽水音乐'],
  [/applemusic|itunes/i, 'Apple Music'],
  [/bilibili/i, '哔哩哔哩'],
  [/msedge/i, 'Microsoft Edge'],
  [/chrome/i, 'Google Chrome'],
  [/firefox/i, 'Firefox'],
  [/potplayer/i, 'PotPlayer'],
  [/foobar/i, 'foobar2000'],
  [/vlc/i, 'VLC'],
  [/music\.ui|zunemusic|mediaplayer/i, 'Windows 媒体播放器'],
];

function formatAppName(rawId) {
  const s = String(rawId || '').trim();
  if (!s) return '系统音频';
  for (const [re, label] of APP_FRIENDLY_NAMES) {
    if (re.test(s)) return label;
  }
  const base = s.split(/[\\/!]/).pop().replace(/\.exe$/i, '');
  return base.slice(0, 24) || '系统音频';
}

function normalizeStatus(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'playing' || s === '4') return 'playing';
  if (s === 'paused' || s === '5') return 'paused';
  if (s === 'stopped' || s === '3') return 'stopped';
  if (s === 'changing' || s === '2') return 'changing';
  return 'none';
}

function buildStatusPs() {
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
    "$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]",
    'function Await($WinRtTask, $ResultType) {',
    '  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)',
    '  $netTask = $asTask.Invoke($null, @($WinRtTask))',
    '  $netTask.Wait(2500) | Out-Null',
    '  $netTask.Result',
    '}',
    '[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null',
    '$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])',
    '$s = $mgr.GetCurrentSession()',
    'if ($null -eq $s) {',
    '  $all = $mgr.GetSessions()',
    '  if ($all -and $all.Count -gt 0) { $s = $all[0] }',
    '}',
    'if ($null -eq $s) {',
    '  Write-Output \'{"hasSession":false}\'',
    '} else {',
    '  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])',
    '  $info = $s.GetPlaybackInfo()',
    '  $ctrl = $info.Controls',
    '  @{',
    '    hasSession = $true',
    '    appId = [string]$s.SourceAppUserModelId',
    '    title = [string]$p.Title',
    '    artist = [string]$p.Artist',
    '    album = [string]$p.AlbumTitle',
    '    status = [string]$info.PlaybackStatus',
    '    canNext = [bool]($ctrl -and $ctrl.IsNextEnabled)',
    '    canPrevious = [bool]($ctrl -and $ctrl.IsPreviousEnabled)',
    '  } | ConvertTo-Json -Compress',
    '}',
  ].join('\n');
}

function buildControlPs(action) {
  const vkMap = {
    toggle: '0xB3',
    play: '0xB3',
    pause: '0xB3',
    next: '0xB0',
    previous: '0xB1',
  };
  const smtcMethod = {
    toggle: 'TryTogglePlayPauseAsync',
    play: 'TryPlayAsync',
    pause: 'TryPauseAsync',
    next: 'TrySkipNextAsync',
    previous: 'TrySkipPreviousAsync',
  }[action] || 'TryTogglePlayPauseAsync';
  const vkHex = vkMap[action] || '0xB3';

  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
    "$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]",
    'function Await($WinRtTask, $ResultType) {',
    '  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)',
    '  $netTask = $asTask.Invoke($null, @($WinRtTask))',
    '  $netTask.Wait(2500) | Out-Null',
    '  $netTask.Result',
    '}',
    '$handled = $false',
    'try {',
    '  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null',
    '  $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])',
    '  $s = $mgr.GetCurrentSession()',
    '  if ($null -eq $s) {',
    '    $all = $mgr.GetSessions()',
    '    if ($all -and $all.Count -gt 0) { $s = $all[0] }',
    '  }',
    '  if ($null -ne $s) {',
    `    $res = Await ($s.${smtcMethod}()) ([bool])`,
    '    if ($res) { $handled = $true }',
    '  }',
    '} catch {}',
    'if (-not $handled) {',
    '  $sig = "[DllImport(\\"user32.dll\\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);"',
    '  $k = Add-Type -MemberDefinition $sig -Name "NookiMediaKey" -Namespace "Win32" -PassThru',
    `  $k::keybd_event(${vkHex}, 0, 0, [UIntPtr]::Zero)`,
    `  $k::keybd_event(${vkHex}, 0, 2, [UIntPtr]::Zero)`,
    '}',
    'Start-Sleep -Milliseconds 140',
    'try {',
    '  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null',
    '  $mgr2 = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])',
    '  $s2 = $mgr2.GetCurrentSession()',
    '  if ($null -eq $s2) {',
    '    $all2 = $mgr2.GetSessions()',
    '    if ($all2 -and $all2.Count -gt 0) { $s2 = $all2[0] }',
    '  }',
    '  if ($null -eq $s2) {',
    '    Write-Output \'{"hasSession":false,"dispatched":true}\'',
    '  } else {',
    '    $p2 = Await ($s2.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])',
    '    $info2 = $s2.GetPlaybackInfo()',
    '    $ctrl2 = $info2.Controls',
    '    @{',
    '      hasSession = $true',
    '      dispatched = $true',
    '      appId = [string]$s2.SourceAppUserModelId',
    '      title = [string]$p2.Title',
    '      artist = [string]$p2.Artist',
    '      album = [string]$p2.AlbumTitle',
    '      status = [string]$info2.PlaybackStatus',
    '      canNext = [bool]($ctrl2 -and $ctrl2.IsNextEnabled)',
    '      canPrevious = [bool]($ctrl2 -and $ctrl2.IsPreviousEnabled)',
    '    } | ConvertTo-Json -Compress',
    '  }',
    '} catch {',
    '  Write-Output \'{"hasSession":false,"dispatched":true}\'',
    '}',
  ].join('\n');
}

function runPsEncoded(script, timeoutMs = 4500) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      resolve({ unsupported: true });
      return;
    }
    const b64 = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', b64],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 256 * 1024 },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        const text = String(stdout || '').trim();
        const lastLine = text.split(/\r?\n/).filter(Boolean).pop() || '';
        try {
          resolve(JSON.parse(lastLine));
        } catch {
          resolve({ hasSession: false });
        }
      },
    );
  });
}

function normalizePayload(raw) {
  if (!raw || raw.unsupported) {
    return {
      ok: false,
      supported: false,
      hasSession: false,
      status: 'none',
      title: '',
      artist: '',
      album: '',
      appName: '',
      error: '系统媒体控制仅支持 Windows 10/11。',
    };
  }
  const hasSession = Boolean(raw.hasSession);
  return {
    ok: true,
    supported: true,
    hasSession,
    status: hasSession ? normalizeStatus(raw.status) : 'none',
    title: hasSession ? String(raw.title || '').trim().slice(0, 120) : '',
    artist: hasSession ? String(raw.artist || '').trim().slice(0, 80) : '',
    album: hasSession ? String(raw.album || '').trim().slice(0, 80) : '',
    appName: hasSession ? formatAppName(raw.appId) : '',
    canNext: Boolean(raw.canNext),
    canPrevious: Boolean(raw.canPrevious),
  };
}

async function getMediaStatus() {
  try {
    const raw = await runPsEncoded(buildStatusPs(), 4500);
    return normalizePayload(raw);
  } catch {
    return {
      ok: true,
      supported: process.platform === 'win32',
      hasSession: false,
      status: 'none',
      title: '',
      artist: '',
      album: '',
      appName: '',
      canNext: false,
      canPrevious: false,
    };
  }
}

async function sendMediaCommand(action) {
  const act = String(action || '').trim().toLowerCase();
  if (!VALID_ACTIONS.has(act)) {
    return { ok: false, error: '不支持的媒体控制指令。' };
  }
  try {
    const raw = await runPsEncoded(buildControlPs(act), 5000);
    return normalizePayload(raw);
  } catch {
    return { ok: false, error: '发送系统媒体控制指令失败，请稍后重试。' };
  }
}

module.exports = {
  VALID_ACTIONS,
  formatAppName,
  normalizeStatus,
  getMediaStatus,
  sendMediaCommand,
};
