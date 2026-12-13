'use strict';

// Pure parameter contracts: importing this module does not inspect the machine or write files.
const ENGINE_PORT = 18181;
const VALUE_FLAGS = {
  '--scenario': 'scenario', '--profile': 'profile', '--stub-port': 'stubPort',
  '--debug-port': 'debugPort', '--main-inspect-port': 'mainInspectPort',
  '--ready-timeout': 'readyTimeoutSeconds', '--timeout': 'timeoutSeconds',
  '--approval-proof-ms': 'approvalProofMs', '--display-preflight-json': 'displayPreflightJson',
};
const SWITCH_FLAGS = {
  '--dry-run': 'dryRun', '--preflight-only': 'preflightOnly', '--keep-app': 'keepApp',
  '--take-over': 'takeOver', '--approval-proof': 'approvalProof', '--json': 'json',
  '--help': 'help', '-h': 'help',
};
const NUMBERS = {
  stubPort: [0, 65535], debugPort: [0, 65535], mainInspectPort: [0, 65535],
  readyTimeoutSeconds: [1, 3600], timeoutSeconds: [1, 3600], approvalProofMs: [1, 60000],
};
function issue(code, field, message) { return { code, field, message }; }
function bad(code, field, message) { throw Object.assign(new Error(message), issue(code, field, message)); }

function parseArgs(argv, environment = {}) {
  const out = { scenario: 'baseline', dryRun: false, preflightOnly: false, stubPort: 0, debugPort: 0,
    keepApp: false, takeOver: false, json: false, readyTimeoutSeconds: 180, profile: 'isolated',
    timeoutSeconds: 300, mainInspectPort: 0, displayPreflightJson: '',
    approvalProof: environment.WHALE_REPLAY_APPROVAL_PROOF === '1', approvalProofMs: 8000 };
  const seen = new Set();
  for (let at = 0; at < argv.length; at += 1) {
    const flag = argv[at];
    const field = Object.hasOwn(VALUE_FLAGS, flag) ? VALUE_FLAGS[flag]
      : Object.hasOwn(SWITCH_FLAGS, flag) ? SWITCH_FLAGS[flag] : '';
    if (!field) bad('unknown_argument', 'arguments', '未知参数；请用 --help 查看支持的选项。');
    if (seen.has(field)) bad('duplicate_argument', field, '参数重复：' + flag + '；请只指定一次。');
    seen.add(field);
    if (Object.hasOwn(SWITCH_FLAGS, flag)) { out[field] = true; continue; }
    const value = argv[at + 1];
    if (typeof value !== 'string' || !value.trim() || value.startsWith('--') || value === '-h') {
      bad('missing_value', field, flag + ' 缺少参数值。');
    }
    at += 1;
    if (Object.hasOwn(NUMBERS, field)) {
      if (!/^\d+$/.test(value)) bad('invalid_integer', field, flag + ' 必须是十进制整数，不能是小数、NaN或无限值。');
      out[field] = Number(value);
    } else out[field] = value;
  }
  if (out.scenario === 'dry-run') { out.dryRun = true; out.scenario = 'baseline'; }
  return out;
}

function validatePorts(options) {
  const used = new Set();
  for (const field of ['stubPort', 'debugPort', 'mainInspectPort']) {
    const value = options[field];
    if (!Number.isInteger(value) || value < 0 || value > 65535) {
      return issue('port_out_of_range', field, field + ' 必须为0（自动/关闭）或1–65535。');
    }
    if (value === ENGINE_PORT) return issue('engine_port_reserved', field, '18181是复跑引擎固定端口，不能作为桩模型、CDP或主进程调试端口。');
    if (value && used.has(value)) return issue('port_collision', field, '桩模型、CDP与主进程调试端口不能相同。');
    if (value) used.add(value);
  }
  return null;
}

function validateArgs(args, table, environment = {}) {
  for (const [field, [min, max]] of Object.entries(NUMBERS)) {
    if (!Number.isSafeInteger(args[field]) || args[field] < min || args[field] > max) {
      return issue('number_out_of_range', field, field + ' 必须是' + min + '–' + max + '之间的整数。');
    }
  }
  const ports = validatePorts(args);
  if (ports) return ports;
  if (!['isolated', 'real'].includes(args.profile)) return issue('invalid_profile', 'profile', '--profile 只接受 isolated 或 real；默认使用隔离档。');
  const enginePort = environment.WHALE_ENGINE_PORT;
  if (enginePort !== undefined && enginePort !== '' && String(enginePort).trim() !== String(ENGINE_PORT)) {
    return issue('engine_port_mismatch', 'WHALE_ENGINE_PORT', '复跑器固定使用18181；请在复跑终端移除WHALE_ENGINE_PORT覆盖或明确设为18181。不会替你修改系统或其他应用。');
  }
  if (args.dryRun && args.preflightOnly) return issue('mode_conflict', 'mode', '--dry-run 会读取本机状态；纯离线检查请仅用 --preflight-only。');
  if (!table || !table.scenarios || !Object.hasOwn(table.scenarios, args.scenario)) {
    return issue('unknown_scenario', 'scenario', '场景不存在；请从场景表选择，不会启动或清理应用。');
  }
  const scenario = table.scenarios[args.scenario];
  if (!scenario || !scenario.task || typeof scenario.task.template !== 'string' || !scenario.task.template.trim()
    || !Number.isSafeInteger(scenario.invariants && scenario.invariants.maxSteps) || scenario.invariants.maxSteps < 1) {
    return issue('invalid_scenario', 'scenario', '场景缺少任务正文或有效的invariants.maxSteps；请修正场景表。');
  }
  if (scenario.moveWindow && (!Number.isSafeInteger(scenario.moveWindow.displayIndex) || scenario.moveWindow.displayIndex < 1)) {
    return issue('invalid_display_index', 'moveWindow.displayIndex', '场景目标屏序号必须是大于0的整数。');
  }
  if (args.displayPreflightJson && !scenario.moveWindow) return issue('display_fixture_unused', 'displayPreflightJson', '该场景没有跨屏步骤，不应传显示器夹具。');
  if (args.displayPreflightJson && !args.dryRun && !args.preflightOnly) {
    return issue('synthetic_display_for_live_run', 'displayPreflightJson', '显示器JSON仅供 --preflight-only 或 --dry-run演练；真跑必须读取本机显示器，不能使用夹具放行。');
  }
  return null;
}

// Check the selected display, not unconditionally displays[1]. The caller supplies the same
// evalDisplayPreflight used by the verdict. No live window/source display is inferred here.
function evaluateDisplayPlan(raw, moveWindow, evaluate) {
  const displays = raw && Array.isArray(raw.displays) ? raw.displays : [];
  const targetIndex = moveWindow.displayIndex;
  if (raw && (raw.ok === false || raw.enumerated === false)) {
    return { ok: false, reason: 'unreadable', detail: '显示器枚举明确报错，不能用残留清单放行。', displays };
  }
  const declaredCount = Number(raw && raw.displayCount);
  const count = Number.isInteger(declaredCount) && declaredCount > 0 ? Math.min(declaredCount, displays.length) : displays.length;
  if (displays.length >= 2 && targetIndex > count) {
    return { ok: false, reason: 'target_display_missing', detail: '场景目标屏序号超出本次显示器清单。', displays };
  }
  const selected = displays[targetIndex - 1];
  const other = displays.slice(0, count).find((_, index) => index !== targetIndex - 1);
  const input = selected && other ? { ...raw, displays: [other, selected] } : raw;
  const result = evaluate(input);
  return { ...result, displays, targetDisplayIndex: targetIndex, sourceDisplayChecked: false };
}

async function resolvePorts(args, deps) {
  const invalid = validatePorts(args);
  if (invalid) return { ok: false, error: invalid };
  const used = [ENGINE_PORT];
  // Reserve every explicit port before allocating either automatic port.
  for (const field of ['stubPort', 'debugPort', 'mainInspectPort']) if (args[field]) used.push(args[field]);
  const chosen = { stubPort: args.stubPort, debugPort: args.debugPort, mainInspectPort: args.mainInspectPort };
  try {
    for (const field of ['stubPort', 'debugPort']) {
      if (!chosen[field]) {
        const value = await deps.freePortExcept(used.slice());
        if (!Number.isInteger(value) || value < 1 || value > 65535 || used.includes(value)) {
          return { ok: false, error: issue('port_allocation_failed', field, '自动端口分配无效；尚未启动应用或取得复跑锁。') };
        }
        chosen[field] = value;
        used.push(value);
      }
    }
    for (const field of ['stubPort', 'debugPort', 'mainInspectPort']) {
      if (chosen[field] && await deps.probeTcp(chosen[field], 400)) {
        return { ok: false, error: issue('port_in_use', field, field + ' 已被监听；请另选端口，不会关闭占用它的进程。') };
      }
    }
  } catch {
    return { ok: false, error: issue('port_probe_failed', 'ports', '无法分配或检查本地端口；检查权限后重试，尚未启动应用或取得复跑锁。') };
  }
  return { ok: true, ports: chosen };
}

module.exports = { ENGINE_PORT, parseArgs, validateArgs, validatePorts, evaluateDisplayPlan, resolvePorts };
