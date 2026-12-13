'use strict';
// 生成面向用户的第三方许可通知。只读仓库里真实的组件元数据：不联网、不安装、只用 Node 内置模块。
// 内容必须逐字节可复现（不写时间戳、不写绝对路径），--check 才有意义。
//
//   node scripts/generate-third-party-notices.cjs                写入 THIRD-PARTY-NOTICES.md
//   node scripts/generate-third-party-notices.cjs --check        只比对，不一致 exit 1
//   node scripts/generate-third-party-notices.cjs --out <path>   写到指定路径
const fs = require('node:fs');
const path = require('node:path');

// 反引号只该出现在输出里（markdown 内联代码与围栏），源码里不写它，省得层层转义。
const TICK = String.fromCharCode(96);
const FENCE = TICK + TICK + TICK;
function code(value) { return TICK + value + TICK; }

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT = path.join(REPO_ROOT, 'THIRD-PARTY-NOTICES.md');
const RUNTIME_DIR = path.join(REPO_ROOT, 'runtime');
const RUNTIME_SITE_PACKAGES = path.join(RUNTIME_DIR, 'Lib', 'site-packages');
const VENV_SITE_PACKAGES = path.join(REPO_ROOT, 'engine', '.venv', 'Lib', 'site-packages');
const ELECTRON_DIR = path.join(REPO_ROOT, 'node_modules', 'electron');
const UNDECLARED = 'METADATA 未声明';

const USAGE = [
  '用法:',
  '  node scripts/generate-third-party-notices.cjs                写入 THIRD-PARTY-NOTICES.md',
  '  node scripts/generate-third-party-notices.cjs --check        只比对，不一致 exit 1',
  '  node scripts/generate-third-party-notices.cjs --out <path>   写到指定路径',
].join('\n');

// ---------------------------------------------------------------- 基础读取

function repoRelative(target) {
  return path.relative(REPO_ROOT, target).split(path.sep).join('/');
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch { return null; }
}

// 表格单元格：一行、不夹竖线，空值留空。
function cell(value) {
  return String(value == null ? '' : value)
    .replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|').trim();
}

function thousands(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// 不用 localeCompare：不同 ICU 断言的顺序可能不同，--check 会因此抖动。
function compareNames(a, b) {
  const left = String(a == null ? '' : a).toLowerCase();
  const right = String(b == null ? '' : b).toLowerCase();
  if (left < right) return -1;
  if (left > right) return 1;
  const rawLeft = String(a == null ? '' : a);
  const rawRight = String(b == null ? '' : b);
  if (rawLeft < rawRight) return -1;
  return rawLeft > rawRight ? 1 : 0;
}

// ---------------------------------------------------------------- 许可证归一

// 归一只把常见写法收敛成稳定的分组名，不改变任何义务；认不出的值原样保留。
function mapSingleLicense(raw) {
  const value = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!value) return '';
  const bare = value.replace(/\s*\(([^)]{1,24})\)\s*$/, '').trim().toLowerCase();
  if (bare === 'mit' || bare === 'mit license' || bare === 'mit licence' || bare === 'the mit license') return 'MIT';
  if (/^bsd[- ]?3[- ]clause$/.test(bare)) return 'BSD-3-Clause';
  if (/^bsd[- ]?2[- ]clause$/.test(bare)) return 'BSD-2-Clause';
  if (bare === 'bsd' || bare === 'bsd license' || bare === 'bsd licence') return 'BSD';
  if (/^apache[- ]?(?:license[- ])?2(?:\.0)?$/.test(bare)) return 'Apache-2.0';
  if (/^psf[- ]?2(?:\.0)?$/.test(bare) || bare === 'psfl' || bare === 'python software foundation license') return 'PSF-2.0';
  if (/^mpl[- ]?2(?:\.0)?$/.test(bare) || bare === 'mozilla public license 2.0') return 'MPL-2.0';
  if (/^lgpl[- ]?3(?:\.0)?$/.test(bare) || bare === 'gnu lesser general public license v3') return 'LGPL-3.0';
  return value;
}

function normalizeLicense(raw) {
  const value = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!value) return '';
  const parts = value.split(/\s+(and|or)\s+/i);
  if (parts.length === 1) return mapSingleLicense(value);
  return parts.map(function (part, index) { return index % 2 === 1 ? part.toUpperCase() : mapSingleLicense(part); }).join(' ');
}

// ---------------------------------------------------------------- Python 包

const PLACEHOLDER = /^(unknown|unknown license|none|null|n\/a|no license|unlicensed|see below|see license|todo)/i;

// 能当许可证标识符用吗：非空、不是占位符、不是整段正文。
function usableLicenseValue(raw) {
  const value = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!value) return false;
  if (PLACEHOLDER.test(value)) return false;
  return value.length <= 80;
}

function classifierLicense(raw) {
  return String(raw == null ? '' : raw).replace(/^OSI Approved\s*::\s*/, '').trim();
}

// License → License-Expression → Classifier；都没有就如实写「未声明」，绝不猜成 MIT。
function readMetadata(metaPath) {
  const meta = { name: '', version: '', license: '', source: '' };
  const text = readText(metaPath);
  if (!text) return meta;
  let plain = '';
  let expression = '';
  const classifiers = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (!meta.name && line.startsWith('Name: ')) meta.name = line.slice(6).trim();
    else if (!meta.version && line.startsWith('Version: ')) meta.version = line.slice(9).trim();
    else if (!expression && line.startsWith('License-Expression:')) expression = line.slice(19).trim();
    else if (!plain && line.startsWith('License:')) plain = line.slice(8).trim();
    else {
      const classifier = line.match(/^Classifier:\s*License\s*::\s*(.+)$/);
      if (classifier) classifiers.push(classifier[1].trim());
    }
  }
  let declared = '';
  if (usableLicenseValue(plain)) { declared = plain; meta.source = 'License'; }
  else if (usableLicenseValue(expression)) { declared = expression; meta.source = 'License-Expression'; }
  else {
    const fromClassifier = classifiers.map(classifierLicense).find(usableLicenseValue);
    if (fromClassifier) { declared = fromClassifier; meta.source = 'Classifier'; }
  }
  meta.license = declared ? normalizeLicense(declared) : UNDECLARED;
  return meta;
}

// 许可证正文是否随包带着：只看 dist-info 内部（跨包目录名不可靠，不猜）。
const LICENSE_TEXT_NAMES = ['licenses', 'LICENSE', 'LICENSE.txt', 'LICENSE.md', 'LICENCE', 'COPYING', 'COPYING.txt'];

function findLicenseText(sitePackages, distInfoName) {
  for (const name of LICENSE_TEXT_NAMES) {
    const candidate = path.join(sitePackages, distInfoName, name);
    let stat = null;
    try { stat = fs.statSync(candidate); } catch { stat = null; }
    if (!stat) continue;
    if (!stat.isDirectory()) return repoRelative(candidate);
    // licenses/ 目录里装的就是许可证本体：能定位到文件就精确到文件
    let entries = [];
    try { entries = fs.readdirSync(candidate).sort(); } catch { entries = []; }
    const inner = entries.find(function (entry) { return /^(licen[cs]e|copying)/i.test(entry); });
    return repoRelative(inner ? path.join(candidate, inner) : candidate);
  }
  return '';
}

function listDistInfo(root) {
  try { return fs.readdirSync(root).filter(function (name) { return name.endsWith('.dist-info'); }).sort(); } catch { return null; }
}

function scanPythonPackages(root) {
  const entries = listDistInfo(root);
  if (!entries) return null;
  const packages = [];
  for (const entry of entries) {
    const meta = readMetadata(path.join(root, entry, 'METADATA'));
    if (!meta.name) continue;
    packages.push({ name: meta.name, version: meta.version || '未声明', license: meta.license, source: meta.source,
      licenseText: findLicenseText(root, entry) });
  }
  packages.sort(function (a, b) { return compareNames(a.name, b.name) || compareNames(a.version, b.version); });
  return packages;
}

function countDistInfo(root) {
  const entries = listDistInfo(root);
  return entries ? entries.length : null;
}

// ---------------------------------------------------------------- Electron / CPython

function readElectron() {
  const pkg = readJson(path.join(ELECTRON_DIR, 'package.json')) || {};
  const licenseFile = path.join(ELECTRON_DIR, 'dist', 'LICENSE');
  const chromiumFile = path.join(ELECTRON_DIR, 'dist', 'LICENSES.chromium.html');
  const versionFile = path.join(ELECTRON_DIR, 'dist', 'version');
  const copyrights = readText(licenseFile).split('\n')
    .map(function (line) { return line.trim(); })
    .filter(function (line) { return /^copyright/i.test(line); })
    .slice(0, 2);
  return {
    version: String(pkg.version || readText(versionFile).trim() || '未找到'),
    license: normalizeLicense(pkg.license) || '未找到',
    licenseFile: licenseFile,
    chromiumFile: chromiumFile,
    licenseExists: fs.existsSync(licenseFile),
    chromiumExists: fs.existsSync(chromiumFile),
    licenseBytes: fileSize(licenseFile),
    chromiumBytes: fileSize(chromiumFile),
    copyrights: copyrights,
  };
}

// 解释器的补丁号不在任何许可证文件里：从 python3XX.dll 的版本资源读，且只在
// 「全文件只匹配到一个版本号」时才采用，有歧义就退回只报主次版本。
function readCpython() {
  const result = { minor: '', patch: '', dll: '', licenseFile: path.join(RUNTIME_DIR, 'LICENSE.txt') };
  let entries = [];
  try { entries = fs.readdirSync(RUNTIME_DIR); } catch { return result; }
  const dll = entries.filter(function (name) { return /^python3\d+\.dll$/i.test(name); }).sort()[0];
  if (!dll) return result;
  result.dll = dll;
  const minorMatch = dll.match(/^python3(\d+)/i);
  if (!minorMatch) return result;
  result.minor = '3.' + minorMatch[1];
  let buffer = null;
  try { buffer = fs.readFileSync(path.join(RUNTIME_DIR, dll)); } catch { buffer = null; }
  if (!buffer) return result;
  const pattern = new RegExp(result.minor.replace('.', '\\.') + '\\.[0-9]{1,2}', 'g');
  const found = new Set(buffer.toString('utf16le').match(pattern) || []);
  if (found.size === 1) result.patch = Array.from(found)[0];
  return result;
}

// ---------------------------------------------------------------- 汇总

function licenseGroups(packages) {
  const counts = new Map();
  for (const item of packages) counts.set(item.license, (counts.get(item.license) || 0) + 1);
  return Array.from(counts.entries())
    .map(function (entry) { return { license: entry[0], count: entry[1] }; })
    .sort(function (a, b) { return b.count - a.count || compareNames(a.license, b.license); });
}

function collect() {
  const packageJson = readJson(path.join(REPO_ROOT, 'package.json')) || {};
  const electron = readElectron();
  const cpython = readCpython();
  const packages = scanPythonPackages(RUNTIME_SITE_PACKAGES);
  const venvCount = countDistInfo(VENV_SITE_PACKAGES);
  const list = packages || [];
  const undeclared = list.filter(function (item) { return item.license === UNDECLARED; });
  const packagesWithoutText = list.filter(function (item) { return !item.licenseText; });
  const declaredDependencies = packageJson.dependencies || {};
  const runtimeDependencies = Object.keys(declaredDependencies).sort(compareNames).map(function (name) {
    let license = '';
    try {
      license = String((readJson(path.join(REPO_ROOT, 'node_modules', name, 'package.json')) || {}).license || '');
    } catch {
      license = '';
    }
    return { name: name, range: declaredDependencies[name], license: license || '待核对' };
  });
  const groupNames = new Set();
  if (electron.license) groupNames.add(electron.license);
  groupNames.add('PSF-2.0');
  for (const item of list) groupNames.add(item.license);
  return {
    packageJson: packageJson,
    electron: electron,
    cpython: cpython,
    packages: packages,
    venvCount: venvCount,
    undeclared: undeclared,
    packagesWithoutText: packagesWithoutText,
    runtimeDependencies: runtimeDependencies,
    components: 3 + list.length + runtimeDependencies.length,
    groups: groupNames.size,
  };
}

// ---------------------------------------------------------------- 渲染

function table(headers, rows) {
  const lines = [];
  lines.push('| ' + headers.join(' | ') + ' |');
  lines.push('| ' + headers.map(function () { return '---'; }).join(' | ') + ' |');
  for (const row of rows) lines.push('| ' + row.map(cell).join(' | ') + ' |');
  return lines;
}

function render(report) {
  const electron = report.electron;
  const cpython = report.cpython;
  const packages = report.packages;
  const lines = [];

  lines.push('# 第三方许可通知（鲸鱼娘工作台）');
  lines.push('');
  lines.push('本文件由脚本从仓库里的**真实组件元数据**生成，不是手写清单。文中所有路径都是仓库相对路径。');
  lines.push('');

  // 1 -----------------------------------------------------------------
  lines.push('## 1. 这份文件是什么');
  lines.push('');
  lines.push('- 这是「鲸鱼娘工作台」（下称「本产品」）随发行包提供的**第三方组件许可通知**：内置了哪些第三方组件、各自版本、各自许可证，以及许可证全文在这棵树里的位置。');
  lines.push('- **本产品自身保留所有权利**，使用条件见仓库根 LICENSE（该文件随安装包作为 resources/LICENSE 分发）；本仓库不对自有代码授予开源许可。这份文件只覆盖第三方组件，既不授予、也不限制本产品自身代码的任何权利。');
  lines.push('- 再生成（离线，只用 Node 内置模块，不联网、不安装任何东西）：');
  lines.push('');
  lines.push(FENCE + 'bash');
  lines.push('node scripts/generate-third-party-notices.cjs               # 重新生成并覆盖本文件');
  lines.push('node scripts/generate-third-party-notices.cjs --check       # 只比对、不写盘，内容不是最新时 exit 1');
  lines.push('node scripts/generate-third-party-notices.cjs --out <path>  # 写到其它路径（同样支持配合 --check）');
  lines.push(FENCE);
  lines.push('');
  lines.push('- 本文件不含时间戳、不含绝对路径：同一份元数据必然生成逐字节相同的内容，' + code('--check') + ' 才有意义。');
  lines.push('- 分类审计（weak / strong copyleft）另见 ' + code('scripts/audit-python-licenses.cjs') + ' 与 ' + code('docs/许可审计记录_2026-10-20.md') + '；覆盖范围说明见 ' + code('docs/许可通知_第三方_2026-10-21.md') + '。');
  lines.push('');

  // 2 -----------------------------------------------------------------
  lines.push('## 2. Electron 与 Chromium');
  lines.push('');
  const electronRow = [electron.licenseExists ? 'Electron' : 'Electron（许可证全文未找到）', electron.version, electron.license,
    electron.licenseExists ? repoRelative(electron.licenseFile) : '未找到'];
  const chromiumRow = ['Chromium（Electron 内置）', '未在安装包内声明（运行时可用 process.versions.chrome 读取）', '逐组件，见全文',
    electron.chromiumExists ? repoRelative(electron.chromiumFile) : '未找到'];
  lines.push.apply(lines, table(['组件', '版本', '许可证', '许可证全文位置'], [electronRow, chromiumRow]));
  lines.push('');
  if (electron.licenseExists) {
    const size = electron.licenseBytes === null ? '大小未读到' : thousands(electron.licenseBytes) + ' 字节';
    lines.push('- Electron 与 Chromium 都跑在本产品进程内，是安装包体积的最大来源；它们的许可证全文随安装包一起分发，位置见上表。');
    lines.push('- ' + code(repoRelative(electron.licenseFile)) + '：' + size + (electron.copyrights.length ? '，版权行原文为 ' + electron.copyrights.map(function (line) { return '「' + line + '」'; }).join(' / ') : '') + '。');
  } else {
    lines.push('- 未找到 ' + code(repoRelative(electron.licenseFile)) + '：当前工作副本没有安装依赖（' + code('npm ci') + ' 之后才会有），此时无法核对 Electron 的许可证全文。');
  }
  if (electron.chromiumExists) {
    const size = electron.chromiumBytes === null ? '大小未读到' : thousands(electron.chromiumBytes) + ' 字节';
    lines.push('- ' + code(repoRelative(electron.chromiumFile)) + '：' + size + '，逐组件列出 Chromium 全部第三方代码的许可证正文。体量太大，本文件只给位置、不转贴内容。');
  } else {
    lines.push('- 未找到 ' + code(repoRelative(electron.chromiumFile)) + '：当前工作副本没有安装依赖，Chromium 侧的逐组件清单无法核对。');
  }
  lines.push('- electron-builder 会把这两份全文复制到安装包根目录（' + code('LICENSE.electron.txt') + ' 与 ' + code('LICENSES.chromium.html') + '），实测记录见 ' + code('docs/许可审计记录_2026-10-20.md') + ' 第 5 节。');
  lines.push('- Chromium 的版本号没有被 Electron 写进安装包，本文件不猜：需要精确版本时在运行时读 ' + code('process.versions.chrome') + '。');
  lines.push('');

  // 3 -----------------------------------------------------------------
  lines.push('## 3. Node 运行时依赖（npm）');
  lines.push('');
  const runtimeDependencies = report.runtimeDependencies;
  const hasDependencyField = Object.prototype.hasOwnProperty.call(report.packageJson, 'dependencies');
  if (runtimeDependencies.length) {
    lines.push.apply(lines, table(['包名', 'package.json 里声明的版本范围', '许可证'], runtimeDependencies.map(function (item) {
      return [item.name, item.range, item.license];
    })));
    lines.push('');
    lines.push('- 这些包会被打进安装包的 ' + code('node_modules') + '，许可证读自各自 ' + code('node_modules/<包名>/package.json') + ' 的 ' + code('license') + ' 字段；读不到时写「待核对」，不猜。');
  } else {
    lines.push('**无。**');
    lines.push('');
    lines.push('- ' + code('package.json') + (hasDependencyField ? ' 的 ' + code('dependencies') + ' 是空对象' : ' 里**没有 ' + code('dependencies') + ' 字段**') + '，所以安装包中不存在任何 npm 运行时第三方包。这不是漏写，而是事实。');
  }
  const devDependencies = report.packageJson.devDependencies || {};
  const devNames = Object.keys(devDependencies).sort(compareNames);
  if (devNames.length) {
    lines.push('- 只有 ' + devNames.length + ' 个开发期依赖（' + devNames.map(function (name) { return code(name + ' ' + devDependencies[name]); }).join('、') + '）：它们只在构建机上说 ' + code('npm install') + '，' + code('build.files') + ' 只打包 ' + code('desktop/**/*') + '、' + code('ui/**/*') + ' 与 ' + code('package.json') + ' 本身，' + code('node_modules') + ' 不进安装包。');
  } else {
    lines.push('- 也没有开发期依赖。');
  }
  lines.push('- 因此第 4、5 节才是本产品真正内置的第三方代码；Electron 与 Chromium 由第 2 节覆盖。');
  lines.push('');

  // 4 -----------------------------------------------------------------
  lines.push('## 4. 内置 Python 运行时（CPython）');
  lines.push('');
  const cpythonVersion = cpython.minor ? (cpython.patch || cpython.minor) : '未找到';
  const cpythonRow = ['CPython', cpythonVersion, 'PSF-2.0（Python Software Foundation License）',
    fs.existsSync(cpython.licenseFile) ? repoRelative(cpython.licenseFile) : '未找到'];
  lines.push.apply(lines, table(['组件', '版本', '许可证', '许可证全文位置'], [cpythonRow]));
  lines.push('');
  if (cpython.minor) {
    lines.push('- 版本取自运行时目录里的解释器文件名 ' + code(cpython.dll) + '（主次版本 ' + cpython.minor + '）' + (cpython.patch ? '，补丁号取自该文件的版本资源（' + cpython.patch + '）' : '；补丁号在运行时目录里没有声明，故只报主次版本') + '。');
  } else {
    lines.push('- 未找到运行时解释器（' + code('runtime/python3XX.dll') + '），当前工作副本可能没有内置 Python 运行时。');
  }
  if (fs.existsSync(cpython.licenseFile)) {
    lines.push('- ' + code(repoRelative(cpython.licenseFile)) + ' 是 CPython 发行版附带的完整 PSF 许可证与历史声明，随 ' + code('runtime') + ' 目录原样进入安装包。');
  } else {
    lines.push('- 未找到 ' + code(repoRelative(cpython.licenseFile)) + '：无法核对 CPython 的许可证全文。');
  }
  lines.push('- 该运行时由 ' + code('scripts/build-portable-python.ps1') + ' 产出的嵌入式发行版构成，未做代码改动。');
  lines.push('');

  // 5 -----------------------------------------------------------------
  lines.push('## 5. 引擎随附的 Python 包');
  lines.push('');
  if (packages === null) {
    lines.push('未找到 ' + code(repoRelative(RUNTIME_SITE_PACKAGES)) + '：当前工作副本没有内置 Python 运行时，无法生成这一节的清单。请在有 ' + code('runtime') + ' 目录的完整工作副本上重新生成。');
    lines.push('');
  } else {
    lines.push('- 共 **' + packages.length + '** 个包，全部来自 ' + code(repoRelative(RUNTIME_SITE_PACKAGES) + '/*.dist-info/METADATA') + '，随 ' + code('build.extraResources') + ' 的 ' + code('runtime') + ' 目录进入安装包。');
    lines.push('- 许可证取值顺序：' + code('License') + ' 字段 → ' + code('License-Expression') + ' 字段 → ' + code('Classifier: License ::') + '；三处都读不到时写「' + UNDECLARED + '」，**不猜测**。');
    lines.push('- 许可证列把常见写法归一成稳定的分组名（例如 ' + code('Apache 2.0') + ' 与 ' + code('Apache-2.0') + ' 都记作 Apache-2.0，' + code('PSFL') + ' 记作 PSF-2.0）：归一只影响展示，原文以各包的 METADATA 为准。');
    lines.push('');
    lines.push('### 5.1 许可证分组');
    lines.push('');
    lines.push.apply(lines, table(['许可证', '包数'], licenseGroups(packages).map(function (group) { return [group.license, group.count]; })));
    lines.push('');
    lines.push('### 5.2 逐个组件（按包名排序）');
    lines.push('');
    lines.push.apply(lines, table(['包名', '版本', '许可证'], packages.map(function (item) { return [item.name, item.version, item.license]; })));
    lines.push('');
    lines.push('### 5.3 上表许可证的分发义务速览');
    lines.push('');
    lines.push.apply(lines, table(['许可证分组', '分发时的义务（概要）'], [
      ['MIT', '保留版权声明与许可声明；可闭源分发。Electron 也是 MIT。'],
      ['BSD-3-Clause / BSD-2-Clause / BSD', '保留版权声明、许可声明与免责声明；BSD-3-Clause 另含「不得以作者名义背书」条款。来源只写 BSD License 的包未标注条款数。'],
      ['Apache-2.0', '保留声明、随附许可证副本、标注改动过的文件；不授予商标权。'],
      ['Apache-2.0 AND MIT', '上述两种义务同时适用。'],
      ['PSF-2.0', '保留 PSF 许可证与版权声明；不得暗示 PSF 背书。CPython 本身也是 PSF-2.0。'],
      ['MPL-2.0', '文件级 copyleft：保留声明，改动过的 MPL 文件需开放；可与闭源代码组合。'],
      ['LGPL-3.0', '弱 copyleft：保留声明，并允许用户替换该库；Python 包以源码形式分发，替换义务可直接满足。'],
    ]));
    lines.push('');
    lines.push('上表没列出的写法（例如 MIT-CMU），以该包自带的许可证文本为准。' + packages.length + ' 个包里有 ' + packages.filter(function (item) { return Boolean(item.licenseText); }).length + ' 个在自己的 ' + code('.dist-info') + ' 内随带许可证正文' + (report.packagesWithoutText.length ? '，其余 ' + report.packagesWithoutText.length + ' 个只有 METADATA 里的声明（见第 7 节的补充清单）' : '') + '。');
    lines.push('');
    const weakCopyleft = packages.filter(function (item) { return /MPL|LGPL|EPL|CDDL|GPL/i.test(item.license); });
    if (weakCopyleft.length) {
      lines.push('### 5.4 弱 copyleft 依赖（义务比 MIT/BSD 重，单独列出）');
      lines.push('');
      lines.push.apply(lines, table(['包名', '版本', '许可证', '许可证正文位置'], weakCopyleft.map(function (item) {
        return [item.name, item.version, item.license, item.licenseText || '未随带（见第 7 节补充清单）'];
      })));
      lines.push('');
      lines.push('- 弱 copyleft 的义务是「保留声明」+「允许用户替换」：不改它们的源码、并让用户能换掉，即算履行；不必开放本产品自身的代码。');
      lines.push('- Python 包以 ' + code('.py') + ' 源码形式落在 ' + code(repoRelative(RUNTIME_SITE_PACKAGES) + '/') + ' 下，随 ' + code('build.extraResources') + ' 复制到安装包的 ' + code('resources/runtime') + '（不在 asar 内），替换义务可以直接满足。');
      lines.push('- 若将来把这些包塞进 asar 或其它不可直接替换的容器，这条结论就不再成立，需要重新评估。');
      lines.push('');
    }
  }

  // 6 -----------------------------------------------------------------
  lines.push('## 6. 仅开发期使用、不进安装包的 Python 包');
  lines.push('');
  if (report.venvCount === null) {
    lines.push('- 未找到 ' + code(repoRelative(VENV_SITE_PACKAGES)) + '：这份工作副本没有开发用虚拟环境（' + code('scripts/setup-dev.ps1') + ' 之后才会有）。');
  } else {
    const sameAsRuntime = packages !== null && report.venvCount === packages.length;
    lines.push('- 位置：' + code(repoRelative(VENV_SITE_PACKAGES)) + '，共 ' + report.venvCount + ' 个 ' + code('*.dist-info') + (sameAsRuntime ? '（与第 5 节的包数相同）' : '') + '。');
    lines.push('- 它只在开发机上使用，' + code('build.extraResources') + ' 对 ' + code('engine') + ' 目录有 ' + code('!**/.venv/**') + ' 排除规则，因此**不会**进入安装包，本文件不逐个列出。');
    lines.push('- 若把引擎的虚拟环境改成随包分发，就必须把这一节展开成与第 5 节同构的表格，并重新核对许可证义务。');
  }
  lines.push('');

  // 7 -----------------------------------------------------------------
  lines.push('## 7. 未确认清单');
  lines.push('');
  const undeclared = report.undeclared;
  if (packages === null) {
    lines.push('无（第 5 节无法生成，因此没有可核对的清单）。');
    lines.push('');
  } else if (!undeclared.length) {
    lines.push('无。第 5 节 ' + packages.length + ' 个包全部读到了许可证声明；Electron、Chromium、CPython 也都读到了声明或全文。');
    lines.push('');
  } else {
    lines.push('第 5 节里所有「' + UNDECLARED + '」的包（' + undeclared.length + ' 个）。它们的 METADATA 没有可用声明，需要人工向作者或包仓库确认后再补。');
    lines.push('');
    lines.push.apply(lines, table(['包名', '版本', '已知信息'], undeclared.map(function (item) {
      return [item.name, item.version, 'METADATA 的 License / License-Expression / Classifier 三处均无可用声明'];
    })));
    lines.push('');
  }

  if (report.packagesWithoutText.length) {
    lines.push('补充：下列 ' + report.packagesWithoutText.length + ' 个包在 METADATA 里声明了许可证，但自己的 ' + code('.dist-info') + ' 内没有随带许可证正文，装机用户看不到对应条款：');
    lines.push('');
    lines.push.apply(lines, table(['包名', '版本', '已声明许可证'], report.packagesWithoutText.map(function (item) {
      return [item.name, item.version, item.license];
    })));
    lines.push('');
    lines.push('- 处理办法：把上游发行版里的许可证正文补进对应的 ' + code('.dist-info/licenses/') + '，或在本文件里补一条指向上游项目仓库的说明。');
    lines.push('');
  }

  // 8 -----------------------------------------------------------------
  lines.push('## 8. 复现命令');
  lines.push('');
  lines.push(FENCE + 'bash');
  lines.push('node scripts/generate-third-party-notices.cjs --check   # 本条应 return 0，可放进发版前检查');
  lines.push('node scripts/generate-third-party-notices.cjs           # 元数据变了就重新生成并提交本文件');
  lines.push('node scripts/audit-python-licenses.cjs                  # 许可分类审计（weak / strong copyleft）');
  lines.push(FENCE);
  lines.push('');
  lines.push('- 以上命令都只读本地文件：不联网、不 npm/pip 安装、不读用户目录。');
  lines.push('- ' + code('--check') + ' 失败说明组件元数据与本文件不一致（升级了 Python 包或 Electron），按输出的行差异重新生成并提交即可。');
  lines.push('');

  return lines.join('\n').replace(/\n+$/, '\n');
}

// ---------------------------------------------------------------- 命令行

function parseArgs(argv) {
  const options = { check: false, out: DEFAULT_OUT, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') options.check = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--out') {
      const value = argv[index + 1];
      if (!value) throw new Error('--out 需要一个路径');
      options.out = path.resolve(process.cwd(), value);
      index += 1;
    } else if (arg.indexOf('--out=') === 0) {
      options.out = path.resolve(process.cwd(), arg.slice(6));
    } else throw new Error('未知参数: ' + arg);
  }
  return options;
}

function diffLines(expected, actual) {
  const left = expected.split('\n');
  const right = actual.split('\n');
  const lines = [];
  const total = Math.max(left.length, right.length);
  for (let index = 0; index < total; index += 1) {
    if (left[index] === right[index]) continue;
    if (lines.length >= 40) { lines.push('（差异超过 40 行，已截断）'); break; }
    lines.push('- 磁盘第 ' + (index + 1) + ' 行: ' + JSON.stringify(right[index] === undefined ? '（文件结束）' : right[index]));
    lines.push('+ 生成第 ' + (index + 1) + ' 行: ' + JSON.stringify(left[index] === undefined ? '（生成内容结束）' : left[index]));
  }
  if (!lines.length) lines.push('（行内容相同，但字节不同：检查行尾与编码）');
  return lines.slice(0, 41);
}

function main() {
  let options;
  try { options = parseArgs(process.argv.slice(2)); } catch (error) { console.error(String(error && error.message)); return 2; }
  if (options.help) { console.log(USAGE); return 0; }

  const report = collect();
  const content = render(report);

  if (options.check) {
    let current = null;
    try { current = fs.readFileSync(options.out, 'utf8'); } catch { current = null; }
    if (current === null) {
      console.error('缺少文件: ' + repoRelative(options.out) + '，请先跑 node scripts/generate-third-party-notices.cjs');
      return 1;
    }
    if (current !== content) {
      console.error('不一致: ' + repoRelative(options.out) + ' 与当前组件元数据对不上');
      for (const line of diffLines(content, current)) console.error(line);
      return 1;
    }
    console.log('一致: ' + repoRelative(options.out) + '（组件 ' + report.components + '，分组 ' + report.groups + '，未声明 ' + report.undeclared.length + '）');
    return 0;
  }

  fs.mkdirSync(path.dirname(options.out), { recursive: true });
  fs.writeFileSync(options.out, content, 'utf8');
  console.log('已写入: ' + repoRelative(options.out));
  console.log('组件数: ' + report.components);
  console.log('分组数: ' + report.groups);
  console.log('未声明: ' + report.undeclared.length);
  return 0;
}

process.exitCode = main();
