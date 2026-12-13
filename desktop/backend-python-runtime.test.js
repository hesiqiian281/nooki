'use strict';
// 2026-10-22 实测：把 resources/runtime/python.exe 改名后，程序静默退到系统 python 3.12.10，
// 三次重试后只报「机器人服务意外退出（1）… ModuleNotFoundError: dotenv」，用户看到的却是
// 「本机聊天服务尚未就绪」—— 真实原因被盖住。这里钉住打包后的候选链：只能来自自带运行时。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { selectPythonCandidate } = require('./python-runtime');
const { createBackendLifecycle } = require('./backend-lifecycle');
const { sliceBetween } = require('../scripts/test-slice.cjs');

// Python 运行时解析已整段搬进 backend-lifecycle.js（批次 4 第十九刀），直接从工厂取；
// 后端启动本体仍用 backend-bridge.js 迁移函数的声明当 to 锚点。
const bridgeSource = fs.readFileSync(path.join(__dirname, 'backend-bridge.js'), 'utf8');

function run({ packaged, bundledExists }) {
  const probes = [];
  // resolvePython 里的 process 是运行时全局（和 backend-bridge.js 一样不注入），
  // 所以这里临时改真 process 的 resourcesPath / APP_PYTHON，finally 里原样还原。
  const savedResourcesPath = process.resourcesPath;
  const savedAppPython = process.env.APP_PYTHON;
  process.resourcesPath = path.join('C:', 'res');
  delete process.env.APP_PYTHON;
  try {
    const { resolvePython } = createBackendLifecycle({
      app: { isPackaged: packaged },
      path,
      fs: { existsSync: target => (String(target).includes(path.join('runtime', 'python.exe')) ? bundledExists : true) },
      spawnSync: (command, args) => {
        probes.push([command, ...args]);
        // 系统解释器报 3.12（开发态允许），自带运行时目录里的报 3.13（embedded 只收 3.13）。
        const reported = command === 'py' || command === 'python' ? '3.12.9' : '3.13.5';
        return { status: 0, stdout: reported };
      },
      engineDir: () => path.join('C:', 'engine'),
      selectPythonCandidate,
    });
    return { python: resolvePython(), probes };
  } finally {
    if (savedResourcesPath === undefined) delete process.resourcesPath;
    else process.resourcesPath = savedResourcesPath;
    if (savedAppPython === undefined) delete process.env.APP_PYTHON;
    else process.env.APP_PYTHON = savedAppPython;
  }
}

test('打包后自带运行时装好：直接选它，且 probes 指向 resources/runtime/python.exe', () => {
  const { python, probes } = run({ packaged: true, bundledExists: true });
  assert.ok(python, '应该选出候选');
  assert.equal(python.launchMode, 'embedded');
  assert.ok(String(python.command).includes(path.join('runtime', 'python.exe')), python.command);
  assert.deepEqual(probes.map(([c]) => c), [python.command]);
});

test('打包后自带运行时缺失：绝不退到系统 python（返回 null 且一次都不探测 py/python）', () => {
  const { python, probes } = run({ packaged: true, bundledExists: false });
  assert.equal(python, null);
  assert.deepEqual(probes, [], '打包后不允许探测 py/python 这些系统解释器');
});

test('开发态保留系统 python 回退：venv 不在时仍会探测 py 3.12', () => {
  const { python, probes } = run({ packaged: false, bundledExists: false });
  assert.ok(python);
  assert.ok(probes.some(([command]) => command === 'py'), '开发态应探测 py');
});

test('打包后缺运行时的报错要说得具体（不再是一句「没有找到可用的运行环境」）', () => {
  const launch = sliceBetween(bridgeSource, 'function launchBackend() {', '\nasync function migrateAppDataDirectory(');
  assert.match(launch, /安装包缺少自带的 Python 运行时/, '必须点名安装包缺运行时');
  assert.match(launch, /app\.isPackaged === true/);
  assert.match(launch, /missingBundled/);
});
