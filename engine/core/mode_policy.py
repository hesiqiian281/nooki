"""会话模式与能力策略。

关系模块保存的是「陪伴 / 干活 / 工作+陪伴 / 关闭」状态，但不能让每个插件各自猜模式。
这里把模式解析和能力边界集中起来，调度器与聊天路径共用同一套判断。
"""
from __future__ import annotations

from nonebot.adapters.onebot.v11 import GroupMessageEvent, MessageEvent

from . import config, personas, relation, state, triggers

# 纯陪伴模式只保留拟人化对话、图片/表情回应和模式切换；
# 文件/工具仍然隔离，其它功能在工作或混合模式使用。
COMPANION_ALLOWED = frozenset({"chat", "relation", "sticker"})
COMPANION_ACTIONS = frozenset({"sticker", "affection", "trust", "mood", "arousal"})


def scope_of(event: MessageEvent) -> str:
    if isinstance(event, GroupMessageEvent):
        return "group:" + str(getattr(event, "group_id", "") or "")
    return "private:" + str(getattr(event, "user_id", "") or "")


def resolve(event: MessageEvent, text: str = "") -> tuple[str, str, str]:
    """返回 (mode, scope, persona_name)。纯本地读取，不联网。"""
    scope = scope_of(event)
    persona_name = personas.scope_name(scope, text=text or event.get_plaintext())
    return relation.mode_of(scope, persona_name), scope, persona_name


def allows(mode: str, feature_name: str) -> bool:
    """判断某功能能否在当前模式被调度。"""
    if mode != "companion":
        return True
    return feature_name in COMPANION_ALLOWED


def allows_action(mode: str, action: str) -> bool:
    """陪伴模式允许关系状态动作与轻量表情，不允许工具/提醒等副作用。"""
    return mode != "companion" or action in COMPANION_ACTIONS


def social(mode: str) -> bool:
    """保留陪伴语气、关系上下文和多模态聊天能力。"""
    return mode in ("companion", "hybrid")


def work(mode: str) -> bool:
    """允许工作/工具上下文；混合模式同时拥有两类能力。"""
    return mode in ("work", "hybrid")


_EXPLICIT_TOOL_FEATURES = {
    "dsh": ("DSH_TRIGGERS", "dsh_waiting_attach"),
    "teleagent": ("TELEAGENT_TRIGGERS", "agent_waiting_attach"),
    "codex": ("CODEX_TRIGGERS", "codex_waiting_attach"),
}

_STOP_WORDS = frozenset({
    "停止", "停下", "停下来", "停", "取消", "算了", "别做了", "不用了", "停一下",
    "停止dsh", "停止dsh项目", "停dsh", "取消dsh", "dsh停止", "/stop", "stop", "别跑了",
    "停止agent", "停agent", "agent停止", "取消agent", "叫停agent", "/agstop", "别agent了",
})


def _private_key(event: MessageEvent) -> str:
    if isinstance(event, GroupMessageEvent):
        return "group:" + str(getattr(event, "group_id", "") or "")
    return "private:" + str(getattr(event, "user_id", "") or "")


def allows_event(mode: str, feature_name: str, event: MessageEvent) -> bool:
    """判断当前事件能否突破陪伴模式的工具边界。

    陪伴模式限制的是“普通消息自动触发工具”，不是用户明确发出的
    「问DSH / 问Agent / 问Codex」。QQ 还会把文字和图片拆成两条消息，
    因此刚进入附件等待窗口的图片/文件也必须放行，否则附件会被聊天路径
    先吃掉，桥接层永远拿不到。
    """
    if mode != "companion" or allows(mode, feature_name):
        return True
    spec = _EXPLICIT_TOOL_FEATURES.get(feature_name)
    text = (event.get_plaintext() or "").strip()
    normalized = text.casefold().replace(" ", "")
    if feature_name == "dsh_stop" and normalized in _STOP_WORDS:
        return True
    if feature_name == "dsh_progress" and normalized in {
        "dsh进度", "dsh状态", "dsh在干嘛", "看看dsh在干嘛", "看看dsh进度",
    }:
        return True
    if feature_name == "teleagent_progress" and normalized in {
        "agent进度", "agent状态", "agent在干嘛", "看看agent在干嘛", "看看agent进度",
    }:
        return True

    if not spec:
        return False

    trigger_name, _waiting_name = spec
    trigger_words = getattr(config, trigger_name, ())
    if text and triggers.strip_with(text, trigger_words)[0]:
        return True

    # 只放行真正的附件补发，且窗口不能超过 30 秒；避免普通图片事件
    # 在陪伴模式下意外进入工具链。
    has_attachment = any(
        getattr(seg, "type", "") in ("image", "file")
        for seg in (getattr(event, "message", None) or ())
    )
    if not has_attachment:
        return False
    # 三条桥接共用附件路由。谁先发出触发词，后续拆出来的图片/文件就只
    # 放行给谁，避免 DSH 的兜底规则把 Agent/Codex 的附件抢走。
    return state.attachment_waiting_owner(_private_key(event)) == feature_name


def companion(mode: str) -> bool:
    # 旧调用方把 companion() 当作“是否是陪伴侧行为”判断，扩展为
    # 社交模式可以避免逐个插件硬编码 hybrid；严格的工具拦截仍只在
    # allows_event() 的 mode == companion 分支生效。
    return social(mode)
