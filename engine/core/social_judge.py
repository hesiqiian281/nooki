"""本地群聊语义接话判断。

只做本地路由，不把群消息发送给外部模型。
启发式评分负责“多久说一次”，这里负责“这句话是不是在和我说话”。
返回 None 表示证据不足，由旧的 selective 评分接管。
"""
import asyncio
import re
import time

from nonebot.log import logger
from nonebot.adapters.onebot.v11 import GroupMessageEvent

from . import config, rule, runtime


def _enabled() -> bool:
    value = runtime.get_setting("social_judge")
    return bool(getattr(config, "SOCIAL_JUDGE_ENABLED", True) if value is None else value)


def _at_targets(event) -> list[str]:
    return [
        str((rule._field(seg, "data", None) or {}).get("qq", ""))
        for seg in (getattr(event, "message", []) or [])
        if rule._field(seg, "type", None) == "at"
    ]


def _persona_words(event, text: str, *, include_keywords: bool = True) -> set[str]:
    """返回本轮能识别到的称呼。

    配置的群呼词和人设正式名称是“叫我”的强信号；人设 keywords 更多是
    话题词（例如“肥鱼”既可能是在叫机器人，也可能只是群友的梗），不能
    单独把每条消息送进模型。调用方可用 ``include_keywords=False`` 取强信号。
    """
    words = {
        str(x).strip().casefold()
        for x in (getattr(config, "GROUP_BOT_NAMES", []) or [])
        if str(x).strip()
    }
    # 不要求用户手填 .env：群名片和登录昵称都是正式的“叫我”通道。
    # 只读本地缓存/名册，不在路由热路径发 QQ API 请求。
    try:
        from . import known, names

        self_id = str(getattr(event, "self_id", "") or "")
        member = known.member("group:" + str(getattr(event, "group_id", "")), self_id)
        if member.get("name"):
            words.add(str(member["name"]).strip().casefold())
        cached = getattr(names, "_cache", {}).get("self:" + self_id)
        if isinstance(cached, tuple) and len(cached) > 1 and cached[1]:
            words.add(str(cached[1]).strip().casefold())
    except Exception as e:  # noqa: BLE001
        logger.debug("读取机器人群呼词失败：{}", e)
    try:
        from . import personas

        persona = personas.for_scope(
            "group:" + str(getattr(event, "group_id", "")), text=text)
        if persona:
            words.add(str(persona.get("name") or "").strip().casefold())
            if include_keywords:
                words.update(str(x).strip().casefold()
                             for x in personas.keywords_of(persona))
    except Exception as e:  # noqa: BLE001
        logger.debug("读取人设触发词失败：{}", e)
    return {x for x in words if x}


def _question(text: str) -> bool:
    return bool(re.search(
        # “吧/呢/么”只是语气词，不能单独证明是在问机器人。
        r"[?？]|吗|谁|怎么|为什么|哪|是不是|能不能|有没有",
        text or "",
    ))


def _has_group_invite(text: str) -> bool:
    return any(x in (text or "") for x in (
        "你们", "大家", "各位", "有人吗", "有没有人", "谁知道", "谁能", "谁来",
    ))


def _last_bot_message(event) -> bool:
    """只检查当前事件自带的 reply；没有引用时不猜测。"""
    reply = getattr(event, "reply", None)
    sender = rule._field(reply, "sender", None) if reply is not None else None
    return bool(sender is not None and str(rule._field(sender, "user_id", "") or "")
                == str(getattr(event, "self_id", "") or ""))


def _recent_bot_followup(event, text: str) -> bool:
    """没有 QQ reply 元数据时，用本地时间线识别紧跟着的自然追问。"""
    if not isinstance(text, str) or not text.strip():
        return False
    followup = (
        "刚才", "你说", "你刚", "上面", "那然后", "然后呢", "所以呢",
        "真的吗", "真的假的", "怎么说", "怎么办", "为什么", "啥意思",
    )
    compact = re.sub(r"\s+", "", text)
    # 只有很短的自然追问才走这个兜底；长句必须有明确追问词，避免
    # “机器人刚说过话，所以接下来任何人一句话都算是在问它”。
    if len(compact) > 12 and not any(x in compact for x in followup):
        return False
    try:
        from . import chatlog

        rows = chatlog.timeline("group:" + str(getattr(event, "group_id", "")), limit=4,
                                exclude_kinds={"proactive"})
        if not rows:
            return False
        last = rows[-1]
        age = time.time() - float(last.get("ts") or 0)
        last_uid = str(last.get("uid") or "").strip()
        current_uid = str(getattr(event, "user_id", "") or "").strip()
        # 没有发送者归属的旧共享记录不能拿来猜“这个人是在追问”。
        if not last_uid or not current_uid or last_uid != current_uid:
            return False
        return last.get("role") == "assistant" and 0 <= age <= 60
    except Exception:  # noqa: BLE001
        return False


def judge(event, *, text: str = "") -> bool | None:
    """本地判断当前消息是否值得交给聊天功能。"""
    # 群里才有社交接话判断；私聊临时会话即使带 group_id 也不能
    # 被这里误当成群，更不能去读一个空的 group: 记忆池。
    if not isinstance(event, GroupMessageEvent):
        return None
    if not _enabled():
        return None
    text = (text or event.get_plaintext() or "").strip()
    if not text:
        return False
    if rule.is_to_me(event):
        return True

    targets = set(_at_targets(event))
    self_id = str(getattr(event, "self_id", "") or "")
    # 明确 @ 了其他人/机器人时，只有群体提问、角色关键词或“你们怎么看”
    # 这类证据才继续；单纯命中“算卦/天气”等功能词不算相关。
    if targets and self_id not in targets:
        words = _persona_words(event, text)
        if _has_group_invite(text) or any(w in text.casefold() for w in words):
            return None
        logger.info("群 {} 本地语义判断：跳过，明确 @ 了其他成员/机器人",
                    getattr(event, "group_id", ""))
        return False

    # 回复本机器人，或者明确叫了人设名/关键词，优先交给聊天模型。
    if _last_bot_message(event):
        return True
    # 只有正式群呼词/人设名才是硬触发；普通人设关键词只作为上下文证据，
    # 避免群友说一个梗就被机器人自动对号入座。
    hard_words = _persona_words(event, text, include_keywords=False)
    if any(w in text.casefold() for w in hard_words):
        return True
    if _recent_bot_followup(event, text):
        return True

    other_names = {
        str(x).strip().casefold()
        for x in (getattr(config, "GROUP_OTHER_BOT_NAMES", []) or [])
        if str(x).strip()
    }
    if any(name in text.casefold() for name in other_names):
        logger.info("群 {} 本地语义判断：跳过，正文点名其他机器人",
                    getattr(event, "group_id", ""))
        return False

    # 没有明确对象时，只对明显的群体问题/追问给一个“相关”信号；
    # 普通闲聊返回 None，让原有频率评分决定是否偶尔插话。
    if _has_group_invite(text):
        return True
    # 问句也要有明确的第二人称指向；“大家呢”“这个吧”之类不算。
    if (_question(text) and re.search(
            r"(?:你(?:呢|的|觉得|怎么看|怎么|能不能|可以|帮我|告诉我|是不是)|"
            r"问你|帮我|告诉我|机器人)", text or "")):
        return True
    return None


async def judge_async(event, *, text: str = "") -> bool | None:
    """异步兼容入口；当前保持本地判断，避免外发群聊内容。"""
    await asyncio.sleep(0)
    return judge(event, text=text)
