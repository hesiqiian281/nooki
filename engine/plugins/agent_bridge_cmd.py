"""预留入口：未来 QQ 等外部渠道统一接入工作台内置托管 Agent。

替代旧版外部桥接（问DSH / 问Agent / 问Codex / 定时DSH）。默认关闭；
桌面端聊天与右侧 Agent 抽屉不受此开关影响，始终可用。
"""
from __future__ import annotations

from core.feature import ORDER_DSH, Setting, feature

FEATURE = feature(
    "builtin_agent_qq",
    title="内置 Agent 通道（QQ 预留）",
    order=ORDER_DSH,
    default_enabled=False,
    help="预留给未来 QQ 接入的统一入口：开启后可将外部渠道消息直接派发到工作台内置托管 DSH Agent（桌面端无需开启）",
    settings=[
        Setting(
            "BUILTIN_AGENT_QQ_ENABLED",
            "bool",
            False,
            "允许未来 QQ 等外部渠道调用工作台内置 Agent（默认关闭；桌面端右侧 Agent 抽屉始终独立运行）",
            env="BUILTIN_AGENT_QQ_ENABLED",
        ),
        Setting(
            "BUILTIN_AGENT_QQ_TRIGGERS",
            "text",
            "问agent,叫agent,帮我做",
            "未来 QQ 接入时触发内置 Agent 的前缀词（逗号分隔）",
            env="BUILTIN_AGENT_QQ_TRIGGERS",
        ),
    ],
)
