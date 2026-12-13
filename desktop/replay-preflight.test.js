'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { parseArgs, validateArgs, resolvePorts, evaluateDisplayPlan } = require('../scripts/replay-preflight.cjs');
const { evalDisplayPreflight } = require('../scripts/replay-verdict.cjs');
const root = path.resolve(__dirname, '..');
const table = JSON.parse(fs.readFileSync(path.join(root, 'scripts/replay-scenarios.json'), 'utf8'));
const displays = JSON.parse(fs.readFileSync(path.join(root, 'scripts/replay-display-preflight.sample.json'), 'utf8'));
const powershell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const options = (...argv) => parseArgs(argv);

for (const flag of ['--scenario', '--profile', '--stub-port', '--debug-port', '--main-inspect-port',
  '--timeout', '--ready-timeout', '--approval-proof-ms', '--display-preflight-json']) {
  test(flag + ' requires a value and cannot consume the following switch', () => {
    for (const suffix of [[], ['--json'], [''], ['   ']]) {
      assert.throws(() => options(flag, ...suffix), error => error.code === 'missing_value');
    }
  });
}
for (const value of ['NaN', 'Infinity', '1.2', '-1', '1e3', '0x123', ' 123 ']) {
  test('numeric argument rejects ' + JSON.stringify(value), () => {
    assert.throws(() => options('--debug-port', value), error => error.code === 'invalid_integer');
  });
}
test('defaults and historical dry-run alias remain available; importing parser has no side effects', () => {
  assert.equal(options().profile, 'isolated');
  assert.equal(options().readyTimeoutSeconds, 180);
  assert.equal(options().timeoutSeconds, 300);
  assert.equal(options().approvalProof, false);
  assert.equal(parseArgs([], { WHALE_REPLAY_APPROVAL_PROOF: '1' }).approvalProof, true);
  assert.equal(options('--scenario', 'dry-run').dryRun, true);
  assert.equal(options('--scenario', 'dry-run').scenario, 'baseline');
});
test('unknown and duplicate arguments are explicit failures, including help aliases', () => {
  for (const argv of [['--unknown'], ['baseline'], ['--profile', 'real', '--profile', 'isolated'], ['-h', '--help']]) {
    assert.throws(() => parseArgs(argv), error => ['unknown_argument', 'duplicate_argument'].includes(error.code));
  }
});
for (const [argv, code] of [
  [['--debug-port', '65536'], 'number_out_of_range'],
  [['--debug-port', '999999999999999999'], 'number_out_of_range'],
  [['--timeout', '0'], 'number_out_of_range'],
  [['--ready-timeout', '3601'], 'number_out_of_range'],
  [['--approval-proof-ms', '60001'], 'number_out_of_range'],
  [['--stub-port', '18181'], 'engine_port_reserved'],
  [['--debug-port', '18181'], 'engine_port_reserved'],
  [['--main-inspect-port', '18181'], 'engine_port_reserved'],
  [['--stub-port', '9222', '--debug-port', '9222'], 'port_collision'],
  [['--debug-port', '9222', '--main-inspect-port', '9222'], 'port_collision'],
  [['--profile', 'unknown'], 'invalid_profile'],
  [['--scenario', 'constructor'], 'unknown_scenario'],
  [['--dry-run', '--preflight-only'], 'mode_conflict'],
  [['--display-preflight-json', 'unused.json'], 'display_fixture_unused'],
  [['--scenario', 'cross_display', '--display-preflight-json', 'synthetic.json'], 'synthetic_display_for_live_run'],
]) {
  test('parameter contract rejects ' + argv.join(' '), () => {
    assert.equal(validateArgs(parseArgs(argv), table).code, code);
  });
}
test('declared numeric boundaries and explicit real profile validate without reading profile data', () => {
  assert.equal(validateArgs(options('--debug-port', '65535', '--stub-port', '1', '--timeout', '3600',
    '--ready-timeout', '1', '--approval-proof-ms', '60000', '--profile', 'real'), table), null);
  assert.equal(validateArgs(options(), table, { WHALE_ENGINE_PORT: '18333' }).code, 'engine_port_mismatch');
  assert.equal(validateArgs(options(), table, { WHALE_ENGINE_PORT: '18181' }), null);
});
test('invalid scenario shape and target index are rejected before execution', () => {
  const local = structuredClone(table);
  local.scenarios.baseline.task.template = '';
  assert.equal(validateArgs(options(), local).code, 'invalid_scenario');
  local.scenarios.baseline = structuredClone(table.scenarios.baseline);
  local.scenarios.baseline.moveWindow = { displayIndex: 0 };
  assert.equal(validateArgs(options(), local).code, 'invalid_display_index');
});

function harness(environment = {}) {
  const calls = { writes: 0, spawns: 0, sockets: 0, reads: [], output: [], error: [] };
  const fixtures = new Map();
  const forbidden = name => function () { calls[name] += 1; throw Error('forbidden ' + name); };
  const fakeFs = { ...fs,
    readFileSync(file, encoding) {
      calls.reads.push(String(file));
      if (fixtures.has(String(file))) {
        const fixture = fixtures.get(String(file));
        if (fixture instanceof Error) throw fixture;
        return fixture;
      }
      assert.equal(String(file), path.join(root, 'scripts/replay-scenarios.json'), 'no profile, .env, user log or other file read');
      return fs.readFileSync(file, encoding);
    },
    mkdirSync: forbidden('writes'), writeFileSync: forbidden('writes'),
    appendFileSync: forbidden('writes'), unlinkSync: forbidden('writes'),
  };
  const context = vm.createContext({
    require(name) {
      if (name === 'node:fs') return fakeFs;
      if (name === 'node:net') return { Socket: forbidden('sockets'), createServer: forbidden('sockets') };
      if (name === 'node:child_process') return { spawn: forbidden('spawns') };
      if (name.startsWith('./')) return require(path.join(root, 'scripts', name));
      return require(name);
    },
    module: { exports: {} }, __dirname: path.join(root, 'scripts'),
    process: { env: environment, argv: [], exit: () => assert.fail('import must not run main or exit') },
    console: { log: text => calls.output.push(String(text)), error: text => calls.error.push(String(text)) },
    setTimeout, clearTimeout, Buffer, URL, AbortSignal,
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'scripts/replay.cjs'), 'utf8'), context, { timeout: 1000 });
  return { calls, fixtures, context, api: context.module.exports,
    result: () => JSON.parse(calls.output.at(-1)),
    assertUntouched() {
      assert.equal(calls.writes, 0); assert.equal(calls.spawns, 0); assert.equal(calls.sockets, 0);
    } };
}
for (const argv of [
  ['--stub-port'], ['--profile', 'oops'], ['--debug-port', '18181'], ['--scenario', 'missing'],
  ['--debug-port', 'abc'], ['--stub-port', '4444', '--debug-port', '4444'],
  ['--scenario', 'cross_display', '--display-preflight-json', 'synthetic.json'],
]) {
  test('actual main rejects with JSON before all effects: ' + argv.join(' '), async () => {
    const h = harness();
    assert.equal(await h.api.main([...argv, '--json']), 2);
    assert.equal(h.result().ok, false);
    assert.equal(h.result().startedNothing, true);
    assert.equal(h.result().stage, 'parameter_preflight');
    h.assertUntouched();
  });
}
test('help and offline positive plan start no child/socket, write nothing and do not read a profile', async () => {
  const h = harness();
  assert.equal(await h.api.main(['--help']), 0);
  assert.equal(h.calls.reads.length, 0);
  assert.equal(await h.api.main(['--preflight-only', '--profile', 'real', '--json']), 0);
  const result = h.result();
  assert.equal(result.ok, true); assert.equal(result.machineChecked, false);
  assert.equal(result.profile, 'real'); assert.match(result.warnings.join(' '), /真实档案/);
  h.assertUntouched();
});
test('actual main rejects incompatible engine override without printing arbitrary environment values', async () => {
  const secret = 'fixture-value-not-for-output';
  const h = harness({ WHALE_ENGINE_PORT: secret });
  assert.equal(await h.api.main(['--preflight-only', '--json']), 2);
  assert.equal(h.result().failure.code, 'engine_port_mismatch');
  assert.ok(!h.calls.output.join().includes(secret));
  h.assertUntouched();
});
test('cross-display offline mode without a fixture is explicitly unmeasured', async () => {
  const h = harness();
  assert.equal(await h.api.main(['--scenario', 'cross_display', '--preflight-only', '--json']), 0);
  assert.equal(h.result().machineChecked, false);
  assert.equal(h.result().displayPreflight, undefined);
  assert.match(h.result().warnings.join(' '), /起始屏.*未核验/);
  h.assertUntouched();
});
for (const mode of ['positive', 'same-scale', 'single', 'unreadable', 'missing-file', 'bad-json', 'missing-target']) {
  test('offline actual main evaluates synthetic display ' + mode + ' without host access', async () => {
    const h = harness();
    const raw = structuredClone(displays);
    if (mode === 'same-scale') raw.displays[1].dpi = raw.displays[0].dpi;
    if (mode === 'single') raw.displays = raw.displays.slice(0, 1);
    if (mode === 'unreadable') raw.displays[1].dpiReadable = false;
    if (mode === 'missing-target') {
      const local = structuredClone(table);
      local.scenarios.cross_display.moveWindow.displayIndex = 3;
      h.fixtures.set(path.join(root, 'scripts/replay-scenarios.json'), JSON.stringify(local));
    }
    const file = path.join(root, 'fixture-displays.json');
    if (mode !== 'missing-file') h.fixtures.set(file, mode === 'bad-json' ? '{' : JSON.stringify(raw));
    // A missing fixture is the only additional read permitted; emulate ENOENT without touching disk.
    else h.fixtures.set(file, Object.assign(new Error('fixture missing'), { code: 'ENOENT' }));
    const code = await h.api.main(['--scenario', 'cross_display', '--preflight-only', '--display-preflight-json', file, '--json']);
    assert.equal(code, mode === 'positive' ? 0 : 19);
    assert.equal(h.result().ok, mode === 'positive');
    assert.equal(h.result().displayPreflight.injected, true);
    assert.equal(h.result().displayPreflight.sourceDisplayChecked, false);
    h.assertUntouched();
  });
}
test('display plan evaluates the selected monitor rather than always monitors 1 and 2', () => {
  const raw = structuredClone(displays);
  raw.displays.push({ ...raw.displays[0], deviceName: 'third' });
  raw.displayCount = 3;
  const result = evaluateDisplayPlan(raw, { displayIndex: 3 }, evalDisplayPreflight);
  assert.equal(result.reason, 'same_scale_ratio');
});
test('reported enumeration failure or declared count cannot be replaced by stale display entries', () => {
  assert.equal(evaluateDisplayPlan({ ...displays, ok: false }, { displayIndex: 2 }, evalDisplayPreflight).reason, 'unreadable');
  assert.equal(evaluateDisplayPlan({ ...displays, enumerated: false }, { displayIndex: 2 }, evalDisplayPreflight).reason, 'unreadable');
  const raw = structuredClone(displays);
  raw.displays.push({ ...raw.displays[1] });
  assert.equal(evaluateDisplayPlan(raw, { displayIndex: 3 }, evalDisplayPreflight).reason, 'target_display_missing');
});
test('actual realRun detects an occupied requested port before cache writes, lock or child startup', async () => {
  const h = harness();
  vm.runInContext('probeTcp = async port => port === 40003;', h.context);
  assert.equal(await h.api.main(['--stub-port', '40001', '--debug-port', '40002', '--main-inspect-port', '40003', '--json']), 2);
  assert.equal(h.result().failure.code, 'port_in_use');
  assert.equal(h.result().failure.field, 'mainInspectPort');
  h.assertUntouched();
});
test('actual live display preflight rejects a failed reader even if it printed positive JSON', async () => {
  const h = harness();
  h.context.fixtureReading = structuredClone(displays);
  vm.runInContext('runScript = async () => ({ code: 1, json: fixtureReading, stderr: "fixture failure" });', h.context);
  const result = await h.api.displayPreflight(options('--scenario', 'cross_display'));
  assert.equal(result.ok, false); assert.equal(result.reason, 'unreadable');
  assert.equal(result.injected, false); assert.equal(result.scriptExit, 1);
  h.assertUntouched();
});
test('dry-run uses the selected profile for both samples and rejects unreadable state', async () => {
  const h = harness();
  vm.runInContext("globalThis.sampleArgs = []; runScript = async (_script, argv) => { sampleArgs.push(argv); return { code: -1, json: null }; }; sampleApp = async () => ({ engineListening: false, repoProcesses: [], listenerPid: 0 });", h.context);
  assert.equal(await h.api.main(['--dry-run', '--profile', 'real', '--json']), 2);
  assert.equal(h.result().ok, false);
  assert.deepEqual(JSON.parse(JSON.stringify(h.context.sampleArgs)), [
    ['-Action', 'status', '-Profile', 'real'], ['-Action', 'status', '-Profile', 'real'],
  ]);
  h.assertUntouched();
});

test('automatic port allocation excludes every explicit port and engine port before allocating', async () => {
  const exclusions = [], probes = [];
  const result = await resolvePorts(options('--debug-port', '40001', '--main-inspect-port', '40002'), {
    freePortExcept: async used => { exclusions.push(used); return 40003; },
    probeTcp: async port => { probes.push(port); return false; },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(exclusions, [[18181, 40001, 40002]]);
  assert.deepEqual(probes, [40003, 40001, 40002]);
});
test('two automatic ports are distinct; allocated collision and thrown probes fail closed', async () => {
  let calls = 0;
  const result = await resolvePorts(options(), { freePortExcept: async () => ++calls + 40000, probeTcp: async () => false });
  assert.deepEqual(result.ports, { stubPort: 40001, debugPort: 40002, mainInspectPort: 0 });
  assert.equal((await resolvePorts(options(), { freePortExcept: async () => 18181 })).error.code, 'port_allocation_failed');
  assert.equal((await resolvePorts(options(), { freePortExcept: async () => { throw Error('denied'); } })).error.code, 'port_probe_failed');
});
test('invalid or occupied ports refuse without replacing listeners or taking a lock', async () => {
  let calls = 0;
  assert.equal((await resolvePorts(options('--stub-port', '18181'), { freePortExcept: async () => { calls++; } })).ok, false);
  assert.equal(calls, 0);
  const result = await resolvePorts(options('--stub-port', '40001', '--debug-port', '40002', '--main-inspect-port', '40003'), {
    freePortExcept: async () => assert.fail('no auto allocation expected'), probeTcp: async port => port === 40003,
  });
  assert.equal(result.error.code, 'port_in_use'); assert.equal(result.error.field, 'mainInspectPort');
});

function purePowerShell(script) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  assert.equal(result.error, undefined, String(result.error));
  return result;
}
test('launcher pure parameter contract rejects invalid input; positive/default/restore still work on PowerShell 5.1', () => {
  const helper = path.join(root, 'scripts/replay-launch-preflight.ps1').replace(/'/g, "''");
  const script = `
. '${helper}'
$base = @{ Action='start'; DebugPort=40001; StubPort=40002; MainInspectPort=0; Profile='isolated'; RunId='fixture-run'; ReadyTimeoutSeconds=180; EnginePortOverride='' }
$cases = @(@{}, @{DebugPort=18181}, @{DebugPort=40002}, @{MainInspectPort=40001}, @{StubPort=0}, @{DebugPort=65536}, @{Profile='bad'}, @{RunId='../bad'}, @{RunId=''}, @{ReadyTimeoutSeconds=0}, @{EnginePortOverride='18888'}, @{Action='restore'; RunId=''; StubPort=0}, @{Profile='real'})
$results = @(foreach ($case in $cases) { $argsCopy=$base.Clone(); foreach ($key in $case.Keys) { $argsCopy[$key]=$case[$key] }; Test-ReplayLaunchParameters @argsCopy })
ConvertTo-Json -InputObject $results -Compress
`;
  const result = purePowerShell(script);
  assert.equal(result.status, 0, result.stderr);
  const rows = JSON.parse(result.stdout.trim());
  assert.deepEqual(rows.map(row => row.ok), [true, false, false, false, false, false, false, false, false, false, false, false, true]);
  assert.deepEqual(rows.slice(1, 11).map(row => row.code), ['engine_port_reserved', 'port_collision', 'port_collision',
    'stub_port_required', 'port_out_of_range', 'invalid_profile', 'invalid_run_id', 'run_id_required', 'number_out_of_range', 'engine_port_mismatch']);
});
for (const argv of [
  ['-StubPort', '18181', '-RunId', 'fixture'], ['-StubPort', '40001', '-DebugPort', '40001', '-RunId', 'fixture'],
  ['-StubPort', '40001', '-Profile', 'bad', '-RunId', 'fixture'], ['-StubPort', '0', '-RunId', 'fixture'],
]) {
  test('actual launcher rejects before filesystem/stop even with StopExisting: ' + argv.join(' '), () => {
    const absent = path.join(root, '.runtime-cache', 'must-not-create-preflight-' + process.pid);
    assert.equal(fs.existsSync(absent), false);
    const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-File', path.join(root, 'scripts/replay-launch.ps1'),
      '-Action', 'start', '-StopExisting', '-RepoRoot', absent, ...argv], {
      encoding: 'utf8', windowsHide: true, timeout: 15000,
    });
    assert.equal(result.status, 2, result.stderr);
    const row = JSON.parse(result.stdout.trim());
    assert.equal(row.ok, false); assert.equal(row.startedNothing, true);
    assert.equal(fs.existsSync(absent), false);
  });
}
test('real profile explicitly clears inherited isolated flags; isolated profile pins both flags', () => {
  const source = fs.readFileSync(path.join(root, 'scripts/replay-launch.ps1'), 'utf8');
  const block = source.slice(source.indexOf("if ($Profile -eq 'isolated') {", source.indexOf('$launchInfo =')), source.indexOf('# Engine injection:'));
  assert.ok(block.includes("else {"));
  const result = purePowerShell(`
$rows=@(foreach ($Profile in @('isolated', 'real')) {
  $launchInfo=[pscustomobject]@{ EnvironmentVariables=@{ WHALE_ISOLATED_TEST_PROFILE='inherited'; WHALE_ISOLATED_TEST_VARIANT='inherited' } }
  ${block}
  [pscustomobject]@{ Profile=$Profile; Values=$launchInfo.EnvironmentVariables }
})
ConvertTo-Json -InputObject $rows -Compress -Depth 4
`);
  assert.equal(result.status, 0, result.stderr);
  const rows = JSON.parse(result.stdout.trim());
  assert.deepEqual(rows[0].Values, { WHALE_ISOLATED_TEST_PROFILE: '1', WHALE_ISOLATED_TEST_VARIANT: 'baseline' });
  assert.deepEqual(rows[1].Values, {});
});
test('launcher checks missing Electron and occupied debug port before reaching stop logic', () => {
  const source = fs.readFileSync(path.join(root, 'scripts/replay-launch.ps1'), 'utf8');
  const start = source.indexOf('# ---- start ----');
  const end = source.indexOf('$previousPids =', start);
  assert.ok(start > 0 && end > start);
  const block = source.slice(start, end);
  for (const [present, expected, code] of [[false, 6, 'electron_missing'], [true, 2, 'port_in_use']]) {
    const result = purePowerShell(`
$RepoRoot='C:\\synthetic-replay'; $DebugPort=40001; $MainInspectPort=40002
function Test-Path { param($LiteralPath, $PathType) return $${present} }
function Test-ReplayDebugPortAvailable { param($Port) return $false }
${block}
throw 'preflight incorrectly reached stop boundary'
`);
    assert.equal(result.status, expected, result.stderr);
    assert.equal(JSON.parse(result.stdout.trim()).code, code);
  }
});
