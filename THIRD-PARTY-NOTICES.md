# 第三方许可通知（栖隅 · Nooki）

本文件由脚本从仓库里的**真实组件元数据**生成，不是手写清单。文中所有路径都是仓库相对路径。

## 1. 这份文件是什么

- 这是「鲸鱼娘工作台」（下称「本产品」）随发行包提供的**第三方组件许可通知**：内置了哪些第三方组件、各自版本、各自许可证，以及许可证全文在这棵树里的位置。
- **本产品自有源代码采用 MIT 协议开源**（见仓库根目录 `LICENSE`）。这份文件仅列出随发行包附带的第三方组件及其各自许可证。
- 再生成（离线，只用 Node 内置模块，不联网、不安装任何东西）：

```bash
node scripts/generate-third-party-notices.cjs               # 重新生成并覆盖本文件
node scripts/generate-third-party-notices.cjs --check       # 只比对、不写盘，内容不是最新时 exit 1
node scripts/generate-third-party-notices.cjs --out <path>  # 写到其它路径（同样支持配合 --check）
```

- 本文件不含时间戳、不含绝对路径：同一份元数据必然生成逐字节相同的内容，`--check` 才有意义。
- 分类审计（weak / strong copyleft）另见 `scripts/audit-python-licenses.cjs` 与 `docs/许可审计记录_2026-10-20.md`；覆盖范围说明见 `docs/许可通知_第三方_2026-10-21.md`。

## 2. Electron 与 Chromium

| 组件 | 版本 | 许可证 | 许可证全文位置 |
| --- | --- | --- | --- |
| Electron | 44.4.5 | MIT | node_modules/electron/dist/LICENSE |
| Chromium（Electron 内置） | 未在安装包内声明（运行时可用 process.versions.chrome 读取） | 逐组件，见全文 | node_modules/electron/dist/LICENSES.chromium.html |

- Electron 与 Chromium 都跑在本产品进程内，是安装包体积的最大来源；它们的许可证全文随安装包一起分发，位置见上表。
- `node_modules/electron/dist/LICENSE`：1,096 字节，版权行原文为 「Copyright (c) Electron contributors」 / 「Copyright (c) 2013-2020 GitHub Inc.」。
- `node_modules/electron/dist/LICENSES.chromium.html`：20,472,830 字节，逐组件列出 Chromium 全部第三方代码的许可证正文。体量太大，本文件只给位置、不转贴内容。
- electron-builder 会把这两份全文复制到安装包根目录（`LICENSE.electron.txt` 与 `LICENSES.chromium.html`），实测记录见 `docs/许可审计记录_2026-10-20.md` 第 5 节。
- Chromium 的版本号没有被 Electron 写进安装包，本文件不猜：需要精确版本时在运行时读 `process.versions.chrome`。

## 3. Node 运行时依赖（npm）

**无。**

- `package.json` 里**没有 `dependencies` 字段**，所以安装包中不存在任何 npm 运行时第三方包。这不是漏写，而是事实。
- 只有 5 个开发期依赖（`@eslint/js ^10.0.1`、`electron ^44.4.3`、`electron-builder ^26.0.12`、`eslint ^10.13.0`、`vite ^7.3.6`）：它们只在构建机上说 `npm install`，`build.files` 只打包 `desktop/**/*`、`ui/**/*` 与 `package.json` 本身，`node_modules` 不进安装包。
- 因此第 4、5 节才是本产品真正内置的第三方代码；Electron 与 Chromium 由第 2 节覆盖。

## 4. 内置 Python 运行时（CPython）

| 组件 | 版本 | 许可证 | 许可证全文位置 |
| --- | --- | --- | --- |
| CPython | 3.13.15 | PSF-2.0（Python Software Foundation License） | runtime/LICENSE.txt |

- 版本取自运行时目录里的解释器文件名 `python313.dll`（主次版本 3.13），补丁号取自该文件的版本资源（3.13.15）。
- `runtime/LICENSE.txt` 是 CPython 发行版附带的完整 PSF 许可证与历史声明，随 `runtime` 目录原样进入安装包。
- 该运行时由 `scripts/build-portable-python.ps1` 产出的嵌入式发行版构成，未做代码改动。

## 5. 引擎随附的 Python 包

- 共 **41** 个包，全部来自 `runtime/Lib/site-packages/*.dist-info/METADATA`，随 `build.extraResources` 的 `runtime` 目录进入安装包。
- 许可证取值顺序：`License` 字段 → `License-Expression` 字段 → `Classifier: License ::`；三处都读不到时写「METADATA 未声明」，**不猜测**。
- 许可证列把常见写法归一成稳定的分组名（例如 `Apache 2.0` 与 `Apache-2.0` 都记作 Apache-2.0，`PSFL` 记作 PSF-2.0）：归一只影响展示，原文以各包的 METADATA 为准。

### 5.1 许可证分组

| 许可证 | 包数 |
| --- | --- |
| MIT | 15 |
| BSD-3-Clause | 10 |
| Apache-2.0 | 7 |
| PSF-2.0 | 3 |
| BSD | 2 |
| Apache-2.0 AND MIT | 1 |
| LGPL-3.0 | 1 |
| MIT-CMU | 1 |
| MPL-2.0 | 1 |

### 5.2 逐个组件（按包名排序）

| 包名 | 版本 | 许可证 |
| --- | --- | --- |
| aiohappyeyeballs | 2.7.1 | PSF-2.0 |
| aiohttp | 3.14.3 | Apache-2.0 AND MIT |
| aiosignal | 1.4.0 | Apache-2.0 |
| annotated-doc | 0.0.5 | MIT |
| annotated-types | 0.8.0 | MIT |
| anyio | 4.15.1 | MIT |
| attrs | 26.1.0 | MIT |
| certifi | 2026.7.22 | MPL-2.0 |
| click | 8.5.0 | BSD-3-Clause |
| colorama | 0.4.6 | BSD |
| defusedxml | 0.7.1 | PSF-2.0 |
| edge-tts | 7.2.8 | LGPL-3.0 |
| exceptiongroup | 1.3.1 | MIT |
| fastapi | 0.141.1 | MIT |
| frozenlist | 1.8.0 | Apache-2.0 |
| h11 | 0.16.0 | MIT |
| httpcore | 1.0.9 | BSD-3-Clause |
| httpx | 0.28.1 | BSD-3-Clause |
| idna | 3.20 | BSD-3-Clause |
| loguru | 0.7.3 | MIT |
| msgpack | 1.2.2 | Apache-2.0 |
| multidict | 6.9.1 | Apache-2.0 |
| nonebot-adapter-onebot | 2.4.6 | MIT |
| nonebot2 | 2.5.0 | MIT |
| pillow | 12.3.0 | MIT-CMU |
| propcache | 0.5.4 | Apache-2.0 |
| psutil | 7.2.2 | BSD-3-Clause |
| pydantic | 2.13.5 | MIT |
| pydantic_core | 2.46.5 | MIT |
| pygtrie | 2.6.2 | Apache-2.0 |
| pypdf | 6.19.0 | BSD-3-Clause |
| python-dotenv | 1.2.3 | BSD-3-Clause |
| segno | 1.6.6 | BSD |
| starlette | 1.7.0 | BSD-3-Clause |
| tabulate | 0.10.0 | MIT |
| typing-inspection | 0.4.4 | MIT |
| typing_extensions | 4.16.0 | PSF-2.0 |
| uvicorn | 0.54.0 | BSD-3-Clause |
| websockets | 17.1 | BSD-3-Clause |
| win32_setctime | 1.2.0 | MIT |
| yarl | 1.25.1 | Apache-2.0 |

### 5.3 上表许可证的分发义务速览

| 许可证分组 | 分发时的义务（概要） |
| --- | --- |
| MIT | 保留版权声明与许可声明；可闭源分发。Electron 也是 MIT。 |
| BSD-3-Clause / BSD-2-Clause / BSD | 保留版权声明、许可声明与免责声明；BSD-3-Clause 另含「不得以作者名义背书」条款。来源只写 BSD License 的包未标注条款数。 |
| Apache-2.0 | 保留声明、随附许可证副本、标注改动过的文件；不授予商标权。 |
| Apache-2.0 AND MIT | 上述两种义务同时适用。 |
| PSF-2.0 | 保留 PSF 许可证与版权声明；不得暗示 PSF 背书。CPython 本身也是 PSF-2.0。 |
| MPL-2.0 | 文件级 copyleft：保留声明，改动过的 MPL 文件需开放；可与闭源代码组合。 |
| LGPL-3.0 | 弱 copyleft：保留声明，并允许用户替换该库；Python 包以源码形式分发，替换义务可直接满足。 |

上表没列出的写法（例如 MIT-CMU），以该包自带的许可证文本为准。41 个包里有 39 个在自己的 `.dist-info` 内随带许可证正文，其余 2 个只有 METADATA 里的声明（见第 7 节的补充清单）。

### 5.4 弱 copyleft 依赖（义务比 MIT/BSD 重，单独列出）

| 包名 | 版本 | 许可证 | 许可证正文位置 |
| --- | --- | --- | --- |
| certifi | 2026.7.22 | MPL-2.0 | runtime/Lib/site-packages/certifi-2026.7.22.dist-info/licenses/LICENSE |
| edge-tts | 7.2.8 | LGPL-3.0 | runtime/Lib/site-packages/edge_tts-7.2.8.dist-info/licenses/LICENSE |

- 弱 copyleft 的义务是「保留声明」+「允许用户替换」：不改它们的源码、并让用户能换掉，即算履行；不必开放本产品自身的代码。
- Python 包以 `.py` 源码形式落在 `runtime/Lib/site-packages/` 下，随 `build.extraResources` 复制到安装包的 `resources/runtime`（不在 asar 内），替换义务可以直接满足。
- 若将来把这些包塞进 asar 或其它不可直接替换的容器，这条结论就不再成立，需要重新评估。

## 6. 仅开发期使用、不进安装包的 Python 包

- 位置：`engine/.venv/Lib/site-packages`，共 42 个 `*.dist-info`。
- 它只在开发机上使用，`build.extraResources` 对 `engine` 目录有 `!**/.venv/**` 排除规则，因此**不会**进入安装包，本文件不逐个列出。
- 若把引擎的虚拟环境改成随包分发，就必须把这一节展开成与第 5 节同构的表格，并重新核对许可证义务。

## 7. 未确认清单

无。第 5 节 41 个包全部读到了许可证声明；Electron、Chromium、CPython 也都读到了声明或全文。

补充：下列 2 个包在 METADATA 里声明了许可证，但自己的 `.dist-info` 内没有随带许可证正文，装机用户看不到对应条款：

| 包名 | 版本 | 已声明许可证 |
| --- | --- | --- |
| loguru | 0.7.3 | MIT |
| nonebot2 | 2.5.0 | MIT |

- 处理办法：把上游发行版里的许可证正文补进对应的 `.dist-info/licenses/`，或在本文件里补一条指向上游项目仓库的说明。

## 8. 复现命令

```bash
node scripts/generate-third-party-notices.cjs --check   # 本条应 return 0，可放进发版前检查
node scripts/generate-third-party-notices.cjs           # 元数据变了就重新生成并提交本文件
node scripts/audit-python-licenses.cjs                  # 许可分类审计（weak / strong copyleft）
```

- 以上命令都只读本地文件：不联网、不 npm/pip 安装、不读用户目录。
- `--check` 失败说明组件元数据与本文件不一致（升级了 Python 包或 Electron），按输出的行差异重新生成并提交即可。
