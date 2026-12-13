'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { normalReady, recoverReplay } = require('../scripts/replay-recovery.cjs');
const root = path.resolve(__dirname, '..');
const runId = 'fixture123';
const input = { runId, profile: 'isolated', launchAttempted: true, keepApp: false, stubPort: 40001, debugPort: 40002 };
const ready = { statusReadable: true, runId, profile: 'isolated', normalReady: true, normalIdentityVerified: true,
  normalAppPid: 100, listenerPid: 101, engineListening: true, electronCount: 1, repoProcesses: ['electron:100'] };
function deps(overrides = {}) {
  return { restore: async () => ({ code: 0, json: { ok: true, envRestored: true, normalStartRequired: true } }),
    sample: async () => ({ ...ready }), probe: async () => false, ...overrides };
}
test('one verified root with an owned backend is sufficient; process count is never a threshold', async () => {
  assert.equal(normalReady(ready, runId, 'isolated'), true);
  const result = await recoverReplay(input, deps());
  assert.equal(result.ok, true); assert.equal(result.code, 'restored'); assert.equal(result.electronProcesses, 1);
});
for (const patch of [{ statusReadable: false }, { runId: 'another' }, { profile: 'real' }, { normalIdentityVerified: false },
  { normalReady: false }, { engineListening: false }, { normalAppPid: 0 }, { listenerPid: 0 }]) {
  test('normal readiness refuses ' + JSON.stringify(patch) + ' even with many Electron processes', async () => {
    const sample = { ...ready, electronCount: 20, ...patch };
    assert.equal(normalReady(sample, runId, 'isolated'), false);
    const result = await recoverReplay(input, deps({ sample: async () => sample }));
    assert.equal(result.ok, false); assert.equal(result.code, 'normal_identity_unconfirmed');
    assert.match(result.manualStart, /scripts\/replay-launch.ps1/);
    assert.doesNotMatch(result.manualStart, /start-app\.ps1|stop-app\.ps1/);
  });
}
test('prelaunch failure restores no environment, samples no app and never starts an app', async () => {
  let sideEffects = 0;
  const result = await recoverReplay({ ...input, launchAttempted: false }, deps({
    restore: async () => sideEffects++, sample: async () => sideEffects++,
  }));
  assert.equal(sideEffects, 0); assert.equal(result.ok, true); assert.equal(result.code, 'app_untouched');
});
test('configuration-only failure does not manufacture a normal app restart', async () => {
  const result = await recoverReplay(input, deps({
    restore: async () => ({ code: 0, json: { ok: true, envRestored: true, normalStartRequired: false } }),
    sample: async () => assert.fail('no normal restart/sample required'),
  }));
  assert.equal(result.ok, true); assert.equal(result.productionRestored, null);
});
for (const restore of [{ code: 5, json: { ok: false, code: 'env_changed_after_replay' } },
  { code: 0, json: { ok: true, envRestored: false } }, { code: 0, json: null }]) {
  test('unconfirmed environment restoration never samples/restarts on faith: ' + JSON.stringify(restore), async () => {
    const result = await recoverReplay(input, deps({ restore: async () => restore,
      sample: async () => assert.fail('must stop on unconfirmed restore') }));
    assert.equal(result.ok, false); assert.equal(result.envRestored, false);
  });
}
test('keep-app permits its debug port to stay open but still requires env restoration and stopped stub', async () => {
  const result = await recoverReplay({ ...input, keepApp: true }, deps({ probe: async port => port === input.debugPort,
    sample: async () => assert.fail('kept debug app is not normal recovery') }));
  assert.equal(result.ok, true); assert.equal(result.code, 'debug_app_kept'); assert.equal(result.productionRestored, null);
  assert.equal((await recoverReplay({ ...input, keepApp: true }, deps({ restore: async () => ({ code: 5, json: null }) }))).ok, false);
});
test('remaining ports and exceptions fail recovery without a second start attempt', async () => {
  let restores = 0;
  const result = await recoverReplay(input, deps({ restore: async () => { restores++; throw Error('unknown delivery'); } }));
  assert.equal(restores, 1); assert.equal(result.code, 'recovery_probe_failed');
  for (const port of [input.stubPort, input.debugPort]) {
    assert.equal((await recoverReplay(input, deps({ probe: async value => value === port }))).ok, false);
  }
});
test('a normal-launch failure preserves the fact that the environment was restored, without claiming success', async () => {
  const result = await recoverReplay(input, deps({
    restore: async () => ({ code: 5, json: { ok: false, envRestored: true, code: 'normal_start_unconfirmed' } }),
    sample: async () => assert.fail('failed restore must not be replaced with unrelated app evidence'),
  }));
  assert.equal(result.ok, false); assert.equal(result.envRestored, true); assert.equal(result.code, 'normal_start_unconfirmed');
});

// Execute the actual orchestrator with in-memory state, fake stub/launcher/CDP/ports.
// Any unmocked spawn is an assertion failure; no native helper or app is executed.
function orchestrator(mode) {
  const files = new Map(), calls = { launch: 0, restore: 0, status: 0, released: 0 };
  const stub = new EventEmitter(); stub.stdout = new EventEmitter(); stub.stderr = new EventEmitter();
  const context = vm.createContext({ require(name) {
    if (name === 'node:fs') return { mkdirSync() {},
      readFileSync(file) {
        if (files.has(String(file))) return files.get(String(file));
        assert.equal(String(file), path.join(root, 'scripts/replay-scenarios.json'));
        return fs.readFileSync(file, 'utf8');
      },
      writeFileSync(file, body) { files.set(String(file), body); }, appendFileSync() {},
    };
    if (name === 'node:child_process') return { spawn(_file, argv) {
      assert.match(String(argv[0]), /replay-stub-model.cjs$/); return stub;
    } };
    if (name === 'node:net') return { Socket() { assert.fail('real socket'); } };
    if (name.startsWith('./')) return require(path.join(root, 'scripts', name));
    return require(name);
  }, module: { exports: {} }, __dirname: path.join(root, 'scripts'),
  process: { env: {}, argv: [], pid: 42, execPath: 'node-fixture' },
  console: { log() {}, error() {} }, setTimeout, clearTimeout, Buffer,
  fetch: async () => { stub.emit('exit', 0, null); return {}; }, AbortSignal });
  vm.runInContext(fs.readFileSync(path.join(root, 'scripts/replay.cjs'), 'utf8'), context);
  context.calls = calls; context.mode = mode; context.stateForTest = {};
  context.fixtureReady = ready;
  vm.runInContext(`
    acquireLock = () => ({ok:true}); releaseLock = () => {calls.released++};
    probeTcp = async port => mode === 'busy' && port === 18181;
    waitForHealth = async () => mode === 'stub_failed' ? null : {port:40001,scenario:'baseline'};
    cancelViaCdp = async () => ({ok:true});
    runScript = async (_file, argv) => {
      const action = argv[argv.indexOf('-Action') + 1];
      if (action === 'start') { calls.launch++; stateForTest.runId = argv[argv.indexOf('-RunId') + 1];
        return {code: mode==='partial_launch' ? 8 : 0, json:{ok:mode!=='partial_launch'},stdout:'',stderr:''}; }
      if (action === 'restore') { calls.restore++; return {code:mode==='env_changed'?5:0,
        json:{ok:mode!=='env_changed',envRestored:mode!=='env_changed',code:'env_changed_after_replay',normalStartRequired:true},stdout:'',stderr:''}; }
      if (action === 'status') { calls.status++; return {code:0,json:{...fixtureReady,runId:stateForTest.runId,
        normalIdentityVerified:mode!=='foreign_listener'},stdout:'',stderr:''}; }
      throw Error('unexpected action');
    };
    runNode = async (file) => {
      if (file.includes('verdict') && mode==='verdict_failed') throw Error('fixture verdict unavailable');
      return {code:0,json:{ok:true},stdout:'{}',stderr:''};
    };
  `, context);
  return { calls, files, run: () => context.module.exports.realRun(context.module.exports.parseArgs(['--stub-port','40001','--debug-port','40002'])) };
}
for (const [mode, expected, restores] of [['positive', 0, 1], ['partial_launch', 4, 1], ['stub_failed', 4, 0],
  ['busy', 6, 0], ['verdict_failed', 4, 1], ['foreign_listener', 5, 1], ['env_changed', 5, 1]]) {
  test('actual orchestrator cleanup and lock release: ' + mode, async () => {
    const h = orchestrator(mode), result = await h.run();
    assert.equal(result.exitCode, expected);
    assert.equal(h.calls.restore, restores); assert.equal(h.calls.released, 1);
    if (mode === 'partial_launch') assert.equal(h.calls.status, 1, 'partly failed launcher still recovers its journal');
    if (mode === 'stub_failed') assert.equal(h.calls.launch, 0);
  });
}
test('tracked recovery code has no executable cache-script dependency or fixed Electron threshold', () => {
  const source = fs.readFileSync(path.join(root, 'scripts/replay.cjs'), 'utf8');
  assert.equal(/start-app\.ps1|stop-app\.ps1|swap-to-packaged\.ps1|electronCount\s*[<>]=?\s*4/.test(source), false);
});

const powershell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
function ps(body) {
  const helper = path.join(root, 'scripts/replay-recovery.ps1').replace(/'/g, "''");
  const source = `$ErrorActionPreference='Stop'\n. '${helper}'\n${body}`;
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')],
    { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}
test('PowerShell ownership plan binds PID + creation + executable, includes verified descendants only', () => {
  const result = ps(`
$root=[pscustomobject]@{Id=10;ParentId=1;Started='2026-10-26T00:00:00.0000000Z';Exe='C:\\fixture\\electron.exe'}
$child=[pscustomobject]@{Id=11;ParentId=10;Started='2026-10-26T00:00:01.0000000Z';Exe='C:\\fixture\\python.exe';IsEngine=$true}
$foreign=[pscustomobject]@{Id=12;ParentId=9;Started='2026-10-26T00:00:01.0000000Z';Exe='C:\\other\\electron.exe'}
$business=[pscustomobject]@{Id=13;ParentId=10;Started='2026-10-26T00:00:01.0000000Z';Exe='C:\\business\\WeChat.exe'}
$state=[pscustomobject]@{appPid=10;ownedProcesses=@($root)}
$good=Get-ReplayOwnedProcessPlan $state @($root,$child,$foreign,$business)
$reused=[pscustomobject]@{Id=10;ParentId=1;Started='2026-10-26T01:00:00.0000000Z';Exe=$root.Exe}
$bad=Get-ReplayOwnedProcessPlan $state @($reused,$child)
$gone=Get-ReplayOwnedProcessPlan $state @($child,$foreign)
@{good=@($good.targets|ForEach-Object{$_.Id});bad=$bad;gone=@($gone.targets|ForEach-Object{$_.Id})}|ConvertTo-Json -Compress -Depth 6
`);
  assert.deepEqual(result.good, [10, 11]); assert.equal(result.bad.ok, false);
  assert.equal(result.bad.code, 'owner_identity_changed'); assert.deepEqual(result.gone, []);
});
test('PowerShell stop path rechecks identities and never kills a foreign listener', () => {
  const result = ps(`
$script:killed=@(); $script:rows=@([pscustomobject]@{Id=10;ParentId=1;Started='2026-10-26T00:00:00.0000000Z';Exe='C:\\fixture\\electron.exe'})
$state=[pscustomobject]@{appPid=10;ownedProcesses=@($script:rows)}
function Get-ReplayProcessRows {return @($script:rows)}
function Get-CimInstance {param($ClassName,$Filter,$ErrorAction) return [pscustomobject]@{CreationDate=[datetime]'2026-10-26T00:00:00Z';ExecutablePath='C:\\fixture\\electron.exe'}}
function Stop-Process {param($Id,[switch]$Force,$ErrorAction) $script:killed+= $Id; $script:rows=@()}
$stopped=@(Stop-ReplayOwnedProcesses $state)
@{killed=@($script:killed);stopped=$stopped}|ConvertTo-Json -Compress
`);
  assert.deepEqual(result.killed, [10]);
});
test('recorded backend can be cleaned after its Electron root exited without losing the root receipt', () => {
  const result = ps(`
$root=[pscustomobject]@{Id=10;ParentId=1;Started='2026-10-26T00:00:00.0000000Z';Exe='C:\\fixture\\electron.exe'}
$child=[pscustomobject]@{Id=11;ParentId=10;Started='2026-10-26T00:00:01.0000000Z';Exe='C:\\fixture\\python.exe';IsEngine=$true}
$state=[pscustomobject]@{appPid=10;ownedProcesses=@($root,$child)}
$script:rows=@($child);$script:killed=@()
function Get-ReplayProcessRows {return @($script:rows)}
function Get-CimInstance {param($ClassName,$Filter,$ErrorAction) return [pscustomobject]@{CreationDate=[datetime]'2026-10-26T00:00:01Z';ExecutablePath=$child.Exe}}
function Stop-Process {param($Id,[switch]$Force,$ErrorAction) $script:killed+=$Id;$script:rows=@()}
Stop-ReplayOwnedProcesses $state|Out-Null
@{killed=@($script:killed)}|ConvertTo-Json -Compress
`);
  assert.deepEqual(result.killed, [11]);
});
test('state validation refuses wrong run/profile/root/backup scope before any recovery side effect', () => {
  const result = ps(`
$base=[pscustomobject]@{recoveryVersion=1;runId='fixture';profile='isolated';repoRoot='C:\\repo';envFile='C:\\profile\\fixture.env';appPid=0;ownedProcesses=@()}
$positive=$false;Assert-ReplayRecoveryState $base 'C:\\repo' 'fixture' 'isolated' 'C:\\profile\\fixture.env';$positive=$true
$checks=@(foreach($field in @('runId','profile','repoRoot','envFile','recoveryVersion')) {
  $copy=$base|ConvertTo-Json|ConvertFrom-Json; $copy.$field='wrong'
  try{Assert-ReplayRecoveryState $copy 'C:\\repo' 'fixture' 'isolated' 'C:\\profile\\fixture.env'; $false}catch{$true}
})
@{positive=$positive;checks=$checks}|ConvertTo-Json -Compress
`);
  assert.equal(result.positive, true); assert.deepEqual(result.checks, [true, true, true, true, true]);
});
test('synthetic file restore is byte exact, idempotent and refuses edited target/backup', () => {
  const dir = fs.mkdtempSync(path.join(root, '.runtime-cache', 'recovery-files-'));
  const target = path.join(dir, 'target.bin'), backup = path.join(dir, 'backup.bin');
  const original = Buffer.from('fixture\r\n原始字节\n');
  fs.writeFileSync(backup, original); fs.writeFileSync(target, 'rewritten-fixture');
  const literal = value => value.replace(/'/g, "''");
  const result = ps(`
function Get-Sha256 {param($Path) return Get-ReplaySha256 $Path}
$target='${literal(target)}';$backup='${literal(backup)}'
$state=[pscustomobject]@{envRewrite=[pscustomobject]@{rewritten=$true;path=$target;backup=$backup;shaBefore=(Get-Sha256 $backup);shaAfter=(Get-Sha256 $target)}}
$first=Restore-ReplayEnvironment $state; $second=Restore-ReplayEnvironment $state
$restoredHash=Get-ReplaySha256 $target
[IO.File]::WriteAllText($target,'external-edit')
$targetDenied=$false;try{Restore-ReplayEnvironment $state|Out-Null}catch{$targetDenied=$_.Exception.Message -eq 'env_changed_after_replay'}
$targetUntouched=([IO.File]::ReadAllText($target) -eq 'external-edit')
[IO.File]::WriteAllText($backup,'changed-backup')
$backupDenied=$false;try{Restore-ReplayEnvironment $state|Out-Null}catch{$backupDenied=$_.Exception.Message -eq 'env_backup_missing_or_changed'}
@{first=$first;second=$second;restoredHash=$restoredHash;targetDenied=$targetDenied;targetUntouched=$targetUntouched;backupDenied=$backupDenied}|ConvertTo-Json -Compress -Depth 5
`);
  assert.equal(result.first.envRestored, true); assert.equal(result.second.alreadyRestored, true);
  assert.equal(result.restoredHash, createHash('sha256').update(original).digest('hex'));
  assert.equal(result.targetDenied, true); assert.equal(result.targetUntouched, true); assert.equal(result.backupDenied, true);
  // The first restoration was verified against shaBefore inside the actual helper; external edits above remain intact.
  assert.equal(fs.readFileSync(target, 'utf8'), 'external-edit');
});
test('actual env rewrite journals the byte-exact backup and expected hash before modifying its synthetic file', () => {
  const dir = fs.mkdtempSync(path.join(root, '.runtime-cache', 'recovery-journal-'));
  const target = path.join(dir, 'synthetic.bin'), backupDir = path.join(dir, 'backup');
  const original = Buffer.from('LLM_BASE_URL=http://127.0.0.1:1\r\nFIXTURE=value\r\n');
  fs.writeFileSync(target, original);
  const source = fs.readFileSync(path.join(root, 'scripts/replay-launch.ps1'), 'utf8');
  const block = source.slice(source.indexOf('function Update-EnvFileForStub {'), source.indexOf('function Write-Utf8NoBom {'));
  assert.ok(block.includes('Write-ReplayJournal'));
  const literal = value => value.replace(/'/g, "''");
  const result = ps(`
function Get-Sha256 {param($Path) return Get-ReplaySha256 $Path}
$target='${literal(target)}';$backupDir='${literal(backupDir)}'
$originalHash=Get-ReplaySha256 $target
$script:replayState=[pscustomobject]@{envRewrite=$null};$script:beforeMutation=$false
function Write-ReplayJournal {
  $script:beforeMutation=((Get-ReplaySha256 $target) -ceq $originalHash -and (Get-ReplaySha256 $script:replayState.envRewrite.backup) -ceq $originalHash -and $script:replayState.envRewrite.shaAfter.Length -eq 64)
}
${block}
$evidence=Update-EnvFileForStub -EnvFile $target -StubBaseUrl 'http://127.0.0.1:40001' -BackupDir $backupDir -Port 40001
@{beforeMutation=$script:beforeMutation;expected=$evidence.shaAfter;actual=(Get-ReplaySha256 $target)}|ConvertTo-Json -Compress
`);
  assert.equal(result.beforeMutation, true); assert.equal(result.expected, result.actual);
  assert.deepEqual(fs.readFileSync(path.join(backupDir, '.env')), original);
});
test('normal launcher request is persisted before WMI and a repeated call never creates another worker', () => {
  const result = ps(`
$script:events=@();$script:starts=0
$state=[pscustomobject]@{normalStartRequested=$false;runId='fixture';profile='isolated'}
function Test-EngineListening {return $false}
function Write-Utf8NoBom {param($Path,$Text) $script:events+='journal'}
function Invoke-CimMethod {param($ClassName,$MethodName,$Arguments,$ErrorAction) $script:events+='create';$script:starts++;return @{ReturnValue=0;ProcessId=123}}
function Get-ReplayNormalStatus {param($State,$ReceiptPath) return @{normalReady=$true;normalAppPid=99}}
$one=Start-ReplayNormal $state 'C:\\fixture\\journal.json' 'C:\\fixture' 0
$two=Start-ReplayNormal $state 'C:\\fixture\\journal.json' 'C:\\fixture' 0
@{starts=$script:starts;events=@($script:events);requested=$state.normalStartRequested}|ConvertTo-Json -Compress
`);
  assert.equal(result.starts, 1); assert.deepEqual(result.events, ['journal', 'create']); assert.equal(result.requested, true);
});
test('normal worker permit rejects expired, revoked, wrong-token and wrong-profile launches', () => {
  const result = ps(`
$state=[pscustomobject]@{recoveryVersion=1;runId='fixture';profile='isolated';repoRoot='C:\\fixture';normalToken='fixture-token';normalStartRequested=$true;recoveryEnvRestored=$true;normalLaunchCancelled=$false;normalExpiresAtMs=2000}
$positive=Test-ReplayNormalLaunchPermit $state 'fixture' 'isolated' 'C:\\fixture' 'fixture-token' 1000
$expired=Test-ReplayNormalLaunchPermit $state 'fixture' 'isolated' 'C:\\fixture' 'fixture-token' 2000
$wrongToken=Test-ReplayNormalLaunchPermit $state 'fixture' 'isolated' 'C:\\fixture' 'wrong' 1000
$wrongProfile=Test-ReplayNormalLaunchPermit $state 'fixture' 'real' 'C:\\fixture' 'fixture-token' 1000
$state.normalLaunchCancelled=$true
$revoked=Test-ReplayNormalLaunchPermit $state 'fixture' 'isolated' 'C:\\fixture' 'fixture-token' 1000
@($positive,$expired,$wrongToken,$wrongProfile,$revoked)|ConvertTo-Json -Compress
`);
  assert.deepEqual(result, [true, false, false, false, false]);
});
test('unknown worker launch result retains the one-shot marker and cannot be retried blindly', () => {
  const result = ps(`
$state=[pscustomobject]@{normalStartRequested=$false;runId='fixture';profile='isolated'}
$script:starts=0
function Test-EngineListening {return $false}
function Write-Utf8NoBom {param($Path,$Text)}
function Invoke-CimMethod {param($ClassName,$MethodName,$Arguments,$ErrorAction) $script:starts++;throw 'unknown delivery'}
function Get-ReplayNormalStatus {param($State,$ReceiptPath) return @{normalReady=$false;code='normal_receipt_missing'}}
function Start-Sleep {param($Milliseconds)}
try{Start-ReplayNormal $state 'C:\\fixture\\journal.json' 'C:\\fixture' 0|Out-Null}catch{}
try{Start-ReplayNormal $state 'C:\\fixture\\journal.json' 'C:\\fixture' 0|Out-Null}catch{}
@{starts=$script:starts;requested=$state.normalStartRequested}|ConvertTo-Json -Compress
`);
  assert.equal(result.starts, 1); assert.equal(result.requested, true);
});
test('normal start info is window-hidden, profile-explicit, has no debug switch and removes inherited stub markers', () => {
  const result = ps(`
$env:DEEPSEEK_API_KEY='replay-stub-key';$env:LLM_BASE_URL='http://127.0.0.1:40001';$env:ELECTRON_RUN_AS_NODE='1'
$env:WHALE_ISOLATED_TEST_PROFILE='1';$env:WHALE_ISOLATED_TEST_SYNTHETIC='1'
$isolated=New-ReplayNormalStartInfo 'C:\\fixture' 'isolated';$real=New-ReplayNormalStartInfo 'C:\\fixture' 'real'
@{args=$real.Arguments;hidden=$real.CreateNoWindow;window=[string]$real.WindowStyle;shell=$real.UseShellExecute;
 stubRemoved=(-not $real.EnvironmentVariables.ContainsKey('DEEPSEEK_API_KEY'));nodeRemoved=(-not $real.EnvironmentVariables.ContainsKey('ELECTRON_RUN_AS_NODE'));
 syntheticRemoved=(-not $isolated.EnvironmentVariables.ContainsKey('WHALE_ISOLATED_TEST_SYNTHETIC'));
 isolated=$isolated.EnvironmentVariables['WHALE_ISOLATED_TEST_PROFILE'];realRemoved=(-not $real.EnvironmentVariables.ContainsKey('WHALE_ISOLATED_TEST_PROFILE'))}|ConvertTo-Json -Compress
`);
  assert.equal(result.args, '.'); assert.equal(result.hidden, true); assert.equal(result.window, 'Hidden');
  assert.equal(result.shell, false); assert.equal(result.stubRemoved, true); assert.equal(result.nodeRemoved, true);
  assert.equal(result.syntheticRemoved, true); assert.equal(result.isolated, '1'); assert.equal(result.realRemoved, true);
});
test('normal status requires the recorded root and backend ancestry, not merely an open engine port', () => {
  const result = ps(`
$exe='C:\\fixture\\node_modules\\electron\\dist\\electron.exe'
$rootRow=[pscustomobject]@{Id=100;ParentId=1;Started='2026-10-26T00:00:00.0000000Z';Exe=$exe}
$backend=[pscustomobject]@{Id=101;ParentId=100;Started='2026-10-26T00:00:01.0000000Z';Exe='C:\\fixture\\python.exe';IsEngine=$true}
$script:receipt=[pscustomobject]@{runId='fixture';profile='isolated';token='fixture-token';appPid=100;identity=$rootRow}
$state=[pscustomobject]@{runId='fixture';profile='isolated';normalToken='fixture-token';repoRoot='C:\\fixture'}
function Read-State {param($Path) return $script:receipt}
function Get-ReplayProcessRows {return @($rootRow,$backend)}
$script:listener=101
function Get-EngineListenerPid {return $script:listener}
$good=Get-ReplayNormalStatus $state 'fixture'
$script:listener=999; $foreign=Get-ReplayNormalStatus $state 'fixture'
$script:receipt.profile='real'; $wrong=Get-ReplayNormalStatus $state 'fixture'
function Read-State {param($Path) throw 'partial fixture JSON'}
$partial=Get-ReplayNormalStatus $state 'fixture'
@{good=$good;foreign=$foreign;wrong=$wrong;partial=$partial}|ConvertTo-Json -Compress -Depth 5
`);
  assert.equal(result.good.normalReady, true); assert.equal(result.foreign.normalReady, false); assert.equal(result.wrong.normalReady, false);
  assert.equal(result.partial.normalReady, false); assert.equal(result.partial.code, 'normal_receipt_unreadable');
});
test('a PID reused between planning and stopping causes zero stop calls', () => {
  const result = ps(`
$row=[pscustomobject]@{Id=10;ParentId=1;Started='2026-10-26T00:00:00.0000000Z';Exe='C:\\fixture\\electron.exe'}
$state=[pscustomobject]@{appPid=10;ownedProcesses=@($row)}
function Get-ReplayProcessRows {return @($row)}
function Get-CimInstance {param($ClassName,$Filter,$ErrorAction) return [pscustomobject]@{CreationDate=[datetime]'2026-10-26T01:00:00Z';ExecutablePath=$row.Exe}}
$script:stops=0
function Stop-Process {param($Id,[switch]$Force,$ErrorAction) $script:stops++}
$code='';try{Stop-ReplayOwnedProcesses $state|Out-Null}catch{$code=$_.Exception.Message}
@{stops=$script:stops;code=$code}|ConvertTo-Json -Compress
`);
  assert.equal(result.stops, 0); assert.equal(result.code, 'owner_identity_changed');
});
