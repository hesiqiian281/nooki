# 栖隅 · Nooki

> 一座挂在电脑桌边、与现实天气和昼夜同频呼吸的桌面 AI 陪伴与微缩像素小镇。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## 核心特性

- **双界同频 · 隔屏陪伴**：本地运行的 Electron 桌面应用 + Python FastAPI + SQLite 事件溯源引擎（100% Append-Only 事件流），与你所在的真实城市天气、昼夜光影同频共振。
- **7 场景 2.5D 分层像素小镇**：
  - **栖隅温馨公寓**（48×32，阳光花房飘窗 8 态实时天气换景 + 番茄专注温室 + 跨屏传讯角 + 沙发可入座）
  - **溪畔慢街**（48×36，V6 动态水体瀑布/溪流/南湾海浪、鹈鹕喷泉、水鸟广场、漂流瓶沙滩）
  - **河西灯塔半岛**（36×27，星见灯塔、观星木露台、海角垂钓栈桥与两档涉水）
  - **山谷自由领地**（64×44，19 件高清蓝图 4 向旋转、自动铺路围栏荷花池与 Mod 统一纳管）
  - **Qwen 大小姐奶茶甜品店**（24×16，2 步零肝度手摇奶茶特调与反差吐槽）
  - **Claude 溪畔图书馆**（24×16，三大拟真胡桃木书架直连长期记忆、日记与《邻里羁绊与来往录》）
  - **Grok 黑胶电台屋**（24×16，Windows 原生本机音频中控台、4 张可解锁白噪音黑胶与 4 乐器摇滚舞台）
- **1+3 首发 AI 邻里、自发双人小剧场与 0-Token 跨屏联动**：鲸鱼娘（DeepSeek）与 Claude / Qwen / Grok 拥有 Soft Utility 兴趣区自主漫游、路过打招呼、自发双人偶遇闲聊（支持中途插话续演）、独立 1v1 迷你聊天窗，以及 0-Token 跨屏桌面状态响应（音乐联动、深夜亮灯、Agent 完工庆祝与离线足迹）。
- **三层长期记忆（L1/L2/L3）与双左栏解耦控制台**：核心画像 / 活跃事项 / 共同里程碑三层记忆与跨天自然关心钩子；桌面「角色与模型」与「QQ 与 NapCat」双左栏控制台彻底解耦、同风格水滴动效对齐。
- **可视化 Mod 创意工坊 & 只读 MCP / RSS 地标插座**：支持三页签 Mod 创作与纯内存试跑预览，以及图书馆 / 黑胶亭 / 时空邮局的只读实源绑定。
- **内置开源自动更新系统**：基于 GitHub Releases + `latest.json` 的 **SHA-512 校验自动更新**，支持设置国内 HTTPS 镜像加速前缀，覆盖升级 100% 保留本地记忆、存档与自定义头像。

## 快速开始（源码运行）

需要 **Node.js >= 22.12** 与 **Python 3.12+**（或直接使用内置便携 `runtime/`）：

```bash
git clone https://github.com/hesiqiian281/nooki.git
cd nooki
npm install
npm start
```

> 模型 API 密钥可在启动后通过应用内「角色与模型」控制台配置，或参考 `engine/.env.example`（切勿提交含真实密钥的 `.env`）。

## 打包与自动发版

```bash
# 构建 Windows NSIS 安装包
npm run dist:win

# 生成带 SHA-512 / SHA-256 校验码的 latest.json 与 SHA256SUMS.txt
npm run release:manifest
```

推送 `v*` 标签（如 `git tag v0.3.0 && git push origin v0.3.0`）将自动触发 `.github/workflows/release.yml` 完成 Windows 安装包构建并发布 GitHub Release，客户端「设置 → 软件更新」即可一键检测升级。

## 关于桌宠与第三方资源声明

- 为确保本仓库严格遵守 **MIT 开源协议** 且无第三方版权风险，本开源仓库**已刻意移除所有第三方闭源 Live2D Cubism SDK 与外购 Live2D 模型素材**。桌宠窗口在开源版中将自动进入轻量待机降级模式，后续计划推出完全原创的开源桌宠形象。
- 内置第三方运行环境与 Python 依赖许可详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 开源协议

本项目自有源码采用 [MIT License](LICENSE) 开源。
