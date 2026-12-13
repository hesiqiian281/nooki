"""群聊触发判定。

NoneBot 的 GroupMessageEvent.is_tome() 直接读协议端给的 to_me 字段，
但 NapCat 的事件里并没有这个字段（默认 False），会导致群里 @ 机器人也不回复。
这里自己判断：@ 了机器人 或 回复了机器人的消息 都算。
"""
from nonebot.adapters.onebot.v11 import GroupMessageEvent, MessageEvent

from . import runtime

_GROUP_INVITES = ("你们", "大家", "各位", "有人吗", "有没有人", "谁知道", "谁能", "谁来")
_FOLLOWUP_WORDS = ("这个", "那个", "上面", "刚才", "然后", "所以", "为什么", "怎么", "怎么办", "继续")


def _field(obj, key: str, default=""):
    """兼容 OneBot 对象和 get_msg 返回的 dict。"""
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def configured_bot_qqs() -> set[str]:
    """当前群聊里需要隔离的其他机器人 QQ 号。"""
    from . import config

    values = list(getattr(config, "GROUP_BOT_QQS", []) or [])
    extra = runtime.get("group_bot_qqs")
    if isinstance(extra, str):
        values.extend(extra.split(","))
    elif isinstance(extra, (list, tuple, set)):
        values.extend(extra)
    return {str(x).strip() for x in values if str(x).strip()}


def _at_targets(event: MessageEvent) -> list[str]:
    if not isinstance(event, GroupMessageEvent):
        return []
    result = [
        str(_field(_field(seg, "data", {}) or {}, "qq", ""))
        for seg in (getattr(event, "message", []) or [])
        if _field(seg, "type", None) == "at"
    ]
    # 某些 NapCat 版本的 Pydantic event 会保留 raw CQ 码，但 message
    # 段里没有生成 at 段；只在没有结构化目标时做这个兼容兜底。
    if not result:
        import re
        raw = str(getattr(event, "raw_message", "") or "")
        result = re.findall(r"\[CQ:at,qq=([^,\]]+)", raw)
    return result


def _reply_sender_id(event: MessageEvent) -> str:
    reply = getattr(event, "reply", None)
    sender = _field(reply, "sender", None) if reply is not None else None
    return str(_field(sender, "user_id", "") or "") if sender else ""


def is_at_other(event: MessageEvent) -> bool:
    """是否明确 @ 了别人（且没有同时 @ 机器人）。"""
    ats = _at_targets(event)
    if not ats:
        return False
    if _reply_sender_id(event) == str(getattr(event, "self_id", "") or ""):
        return False
    self_id = str(getattr(event, "self_id", "") or "")
    return not any(qq and qq == self_id for qq in ats)


def is_from_other_bot(event: MessageEvent) -> bool:
    """消息发送者是否是配置过的其他机器人。"""
    if not isinstance(event, GroupMessageEvent):
        return False
    uid = str(getattr(event, "user_id", "") or "")
    self_id = str(getattr(event, "self_id", "") or "")
    return bool(uid and uid != self_id and uid in configured_bot_qqs())


def is_self_relevant(event: MessageEvent) -> bool:
    """@别人时，判断消息是否仍明显在邀请/询问机器人。"""
    if is_to_me(event):
        return True
    if not isinstance(event, GroupMessageEvent) or not is_at_other(event):
        return False
    try:
        text = event.get_plaintext().strip().casefold()
    except Exception:  # noqa: BLE001
        text = ""
    if not text:
        return False

    # 这些是群体提问，不因为前面 @ 了某个人就拦掉。
    if any(word in text for word in _GROUP_INVITES):
        return True

    if is_recent_followup(event, text=text):
        return True

    markers = {"机器人", "bot", "dsh", "agent"}
    try:
        from . import config, known, names, personas

        for key in ("GROUP_BOT_NAMES", "GROUP_RELEVANCE_WORDS"):
            configured = getattr(config, key, []) or []
            if isinstance(configured, str):
                configured = configured.split(",")
            markers.update(str(x).strip() for x in configured if str(x).strip())
        cached = getattr(names, "_cache", {}).get("self:" + str(getattr(event, "self_id", "")))
        if cached and len(cached) > 1 and cached[1]:
            markers.add(str(cached[1]))
        scope = ("group:" + str(getattr(event, "group_id", "")))
        member = known.member(scope, str(getattr(event, "self_id", "") or ""))
        if member.get("name"):
            markers.add(str(member["name"]))
        persona = personas.for_scope(scope, text=text)
        if persona:
            markers.add(str(persona.get("name") or ""))
            # 人设 keywords 是话题/黑话，不是正式呼叫词；否则“@别人 + 群梗”
            # 会被误判成在邀请本机器人。正式名字仍然保留在 markers 中。
    except Exception:  # noqa: BLE001
        pass
    return any(marker and marker.casefold() in text for marker in markers)


def is_recent_followup(event: MessageEvent, *, text: str = "", window: float = 90.0) -> bool:
    """有限时间窗口内判断是否在续接本机刚刚说过的话。

    这是关键词判断失败后的第二阶段，只对明确 @ 了别人且文本像追问时生效，
    不会让所有「@别人」都变成机器人的触发器。
    """
    if not isinstance(event, GroupMessageEvent) or not is_at_other(event):
        return False
    from . import state
    import time
    focus = state.group_focus.get(str(getattr(event, "group_id", "") or ""))
    if not isinstance(focus, dict) or time.time() - float(focus.get("ts") or 0) > window:
        return False
    text = (text or event.get_plaintext() or "").strip().casefold()
    if not text:
        return False
    if any(word in text for word in _FOLLOWUP_WORDS):
        return True

    previous = str(focus.get("text") or "").casefold()
    # 只用长度 >= 2 的连续词做轻量重叠判断，避免“的/了/是”造成误接。
    import re
    current_terms = set(re.findall(r"[a-z0-9\u4e00-\u9fff]{2,}", text))
    previous_terms = set(re.findall(r"[a-z0-9\u4e00-\u9fff]{2,}", previous))
    return bool(current_terms & previous_terms) and bool(
        any(w in text for w in ("吗", "呢", "吧", "？", "?", "帮", "解释", "看看")))


def relevance_reason(event: MessageEvent) -> str:
    """返回可写入路由诊断的原因。"""
    if is_to_me(event):
        return "explicit_at_self_or_reply"
    if is_recent_followup(event):
        return "recent_topic_followup"
    if is_self_relevant(event):
        return "group_invite_or_formal_bot_name"
    if is_at_other(event):
        return "at_other_unrelated"
    return "no_direct_target"


def is_to_me(event: MessageEvent) -> bool:
    """这条消息是不是冲着机器人来的。"""
    self_id = str(getattr(event, "self_id", "") or "")

    # 群消息里不要直接相信 NoneBot/NapCat 的 to_me：部分事件会把
    # 「@别人」也标成 True。只要消息里明确出现了 @，就严格按目标 QQ 号判断。
    ats = _at_targets(event)

    # 1) @ 机器人（@全体 不算）
    if any(qq and qq != "all" and qq == self_id for qq in ats):
        return True

    # 2) 回复机器人的消息
    if _reply_sender_id(event) == self_id:
        return True

    # 没有明确 @ 目标时，才使用协议提供的 to_me（兼容私聊和昵称唤醒）。
    # 群里带了 @ 别人的消息到这里必须返回 False，不能误接话。
    if not ats and getattr(event, "to_me", False):
        return True

    return False


def is_explicit_at_self(event: MessageEvent) -> bool:
    """Only a real @ segment (or raw CQ @), never reply/nickname/to_me."""
    self_id = str(getattr(event, "self_id", "") or "")
    return bool(isinstance(event, GroupMessageEvent) and self_id
                and self_id in _at_targets(event))


def triggered(event: MessageEvent) -> bool:
    """私聊直接触发；群聊看是否需要 @（可在 QQ 里用指令实时切换）。"""
    if not isinstance(event, GroupMessageEvent):
        return True

    # 其他机器人消息允许进入 chat 功能，最终是否接话由行为层判断。
    # 非聊天功能在 core.feature.Feature.claim 里单独拦截，避免命令误触发。
    if is_from_other_bot(event) and not is_to_me(event):
        return True

    # 只要消息明确 @ 了别人，就不能因为「群聊免@」而让所有命令
    # 仅凭正文抢答。否则「@Lumi 给我算一卦」会被本机器人的 fortune
    # 功能看成自己的命令；天气、提醒等同类命令也会遇到同样的问题。
    # 仍然保留 is_self_relevant：例如「@Lumi 你们怎么看」属于群体
    # 提问，可以交给机器人分析；真正无关的 @ 他人消息直接跳过。
    if is_to_me(event):
        return True
    if is_at_other(event):
        return is_self_relevant(event)
    if not runtime.group_need_at():
        return True
    return is_self_relevant(event)
