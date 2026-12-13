"""记忆驱动行为层。

它不负责生成正文，而是把「长期记忆 + 对话连续性 + 关系状态」整理成一份
很短的本轮行为状态，再交给聊天插件和模型使用。这样记忆不再只是被动地
塞进提示词，也不会因为一条旧记忆就强行改变整段回复。
"""

import re
import time
from collections import deque

from . import chatlog, expression_state, memory, relation

_QUESTION = re.compile(r"[?？]|吗$|呢$|怎么|为什么|能不能|可不可以|是不是")
_CONTINUITY_WORDS = ("刚才", "上次", "然后", "继续", "还记得", "你说", "之前")
_LAST_DECISIONS = deque(maxlen=40)


def classify_event(text: str = "", *, has_image: bool = False,
                   has_file: bool = False, has_voice: bool = False,
                   has_quote: bool = False, has_sticker: bool = False) -> str:
    """给回复策略一个轻量事件标签；不替代模型理解，只决定说话姿势。"""
    body = (text or "").strip()
    if has_quote and (has_image or not body):
        return "quoted_media"
    if has_image or has_sticker:
        return "media"
    if has_file:
        return "attachment"
    if has_voice:
        return "voice"
    if any(x in body for x in ("气死", "烦死", "无语", "崩了", "麻了", "受不了")):
        return "complaint"
    if any(x in body for x in ("哈哈", "笑死", "草", "绷不住", "破防")):
        return "joke"
    if _QUESTION.search(body):
        return "question"
    return "chat"


def response_plan(event_kind: str, *, mode: str = "work", is_group: bool = False,
                  to_me: bool = False, relevant: bool = False) -> dict:
    """事件标签只是表达提示，不能把问句或命令句直接认定为任务。"""
    kind = event_kind or "chat"
    plan = {"length": "short", "ask": False, "silence_ok": bool(is_group),
            "tone": "natural", "focus": "当前一句"}
    if is_group and (to_me or relevant):
        plan["silence_ok"] = False
    if kind in ("question", "attachment"):
        if mode == "work":
            plan.update(length="conclusion", ask=False, focus="结论和下一步")
        else:
            plan.update(length="adaptive", ask=False, focus="本轮真实意图")
    elif kind in ("media", "quoted_media"):
        plan.update(length="adaptive", ask=False, focus="本轮文字意图与图片或引用语境")
    elif kind == "complaint":
        plan.update(length="short", focus="对方刚说的事")
    elif kind == "joke":
        plan.update(length="tiny", tone="顺着接梗", focus="笑点本身")
    if mode == "work":
        plan["tone"] = "直接、克制" if kind not in ("complaint", "joke") else plan["tone"]
    elif mode == "companion":
        plan["tone"] = "熟人式、自然" if plan["tone"] == "natural" else plan["tone"]
    if mode in {"hybrid", "companion"}:
        # Topic/shape tags are not speech-act classification. A complaint can
        # request help and a question can be a joke; let the current request
        # and history determine this in the existing single generation.
        plan["length"] = "adaptive"
    return plan


def _grams(text: str) -> set:
    s = re.sub(r"\s+", "", text or "")
    return {s[i:i + 2] for i in range(max(0, len(s) - 1))}


def _overlap(a: str, b: str) -> float:
    x, y = _grams(a), _grams(b)
    if not x or not y:
        return 0.0
    return len(x & y) / max(1, len(x))


def _repetition_signal(scope: str) -> bool:
    """只给模型一个换句式信号，不在后处理中硬改自然语言。"""
    try:
        replies = [str(x.get("content") or "").strip()
                   for x in chatlog.recent(scope, limit=8, for_model=False)
                   if x.get("role") == "assistant"]
    except Exception:  # noqa: BLE001
        return False
    if len(replies) < 2:
        return False
    def shape(value: str) -> str:
        value = re.sub(r"\s+", "", value)
        return value[:10] if len(value) <= 20 else value[-10:]
    return len(shape(replies[-1])) >= 4 and shape(replies[-1]) == shape(replies[-2])


def continuity(scope: str, text: str, limit: int = 8) -> float:
    """当前消息和最近对话是否属于同一话题。只做本地轻量判断。"""
    if not text:
        return 0.0
    # 主动冒泡是机器人自己发起的辅助事件，不应被群聊接话评分当成
    # 群友正在追问的证据；真正生成回复的聊天链仍可读取完整时间线。
    rows = chatlog.timeline(scope, limit=limit, exclude_kinds={"proactive"})
    best = 0.0
    for row in rows:
        best = max(best, _overlap(text, str(row.get("content") or "")))
    if any(w in text for w in _CONTINUITY_WORDS):
        best = max(best, 0.28)
    return min(1.0, best)


def group_bonus(scope: str, text: str) -> tuple[int, str]:
    """给现有 selective 分数一个很小的行为层加成。

    这是确定性的本地信号，不调用模型：连续追问、未完话题和明确问题更容易
    被接住；单独一句无上下文的闲聊不会因为长期记忆而强行抢话。
    """
    if not text:
        return 0, "空消息"
    score = 0
    reasons = []
    c = continuity(scope, text)
    if c >= 0.45:
        score += 18
        reasons.append("延续刚才话题")
    elif c >= 0.25:
        score += 8
        reasons.append("可能是追问")
    if _QUESTION.search(text):
        score += 8
        reasons.append("明确问题")
    if len(text) >= 18:
        score += 4
    return min(30, score), "、".join(reasons) or "普通消息"


def _tone(affection: int, trust: int, mood: int, arousal: int) -> str:
    avg = (affection + trust) // 2
    emotion = expression_state.emotion_for(mood, arousal, "companion")
    if emotion == "angry":
        return "有点生气，直接但不要攻击人"
    if emotion == "sad":
        return "心情偏低，少一点卖萌，多一点体贴"
    if emotion == "joy":
        return "心情轻快，保持自然，不强加称呼或口癖"
    if avg >= 65:
        return "亲密自然，熟悉影响表达分寸，不代表对方此刻需要追问或帮忙"
    if avg >= 35:
        return "熟悉友好，按当前话题自然参与"
    if avg <= -30:
        return "关系偏冷，简短克制，不强行热络"
    return "自然友好，不要客服腔"


def build(scope: str, user_id: str, persona: str, text: str, *, is_group: bool,
          mem_scope=None, to_me: bool = False, relevant: bool = False,
          sender_name: str = "", memory_hits: list | None = None,
          from_other_bot: bool = False, event_kind: str = "chat",
          mode: str = "work") -> dict:
    """构造本轮行为状态；返回值可直接放进 ctx.state。"""
    query = text or "最近聊天"
    hits = memory_hits if memory_hits is not None else memory.search(
        mem_scope or scope, query, limit=6, persona=persona)
    if mode == "work":
        # 工作模式不让关系/心情数值改变语气，也避免为了生成一条工作回复
        # 额外读取和初始化关系状态。
        tone = "直接、准确，优先围绕项目和当前工作推进"
    else:
        rel = relation.get(scope, persona, user_id)
        mood_state = relation.effective_mood(scope, persona, user_id)
        tone = _tone(int(rel.get("affection") or 0), int(rel.get("trust") or 0),
                     int(mood_state["mood"]), int(mood_state["arousal"]))
    cont = continuity(scope, text)
    types = [str(x.get("memory_type") or "fact") for x in hits]
    has_task = any(t in ("task", "event") for t in types)
    boundaries = [str(x.get("text") or "") for x in hits if x.get("memory_type") == "boundary"]
    if is_group:
        should_reply = bool(to_me or relevant)
    else:
        should_reply = True
    return {
        "should_reply": should_reply,
        "continuity": round(cont, 2),
        "memory_count": len(hits),
        "memory_types": sorted(set(types)),
        "has_pending_topic": has_task or cont >= 0.28,
        "avoid_topics": boundaries[:3],
        "tone": tone,
        "sender": sender_name,
        "from_other_bot": bool(from_other_bot),
        "is_group": bool(is_group),
        "mode": mode or "work",
        "event_kind": event_kind or "chat",
        "reply_plan": response_plan(event_kind, mode=mode, is_group=is_group,
                                    to_me=to_me, relevant=relevant),
        "avoid_reuse": _repetition_signal(scope),
        "updated": time.time(),
    }


def decide(state: dict, fallback: bool, *, scope: str, text: str,
           is_group: bool, to_me: bool = False, relevant: bool = False,
           from_other_bot: bool = False) -> bool:
    """把行为层接到最终路由上。

    fallback 仍由 social_judge/selective 提供频率判断；行为层负责最后一层
    语义修正，尤其是机器人之间的自然追问。明确 @ 本机永远放行，明确无关
    的 @ 其他人永远跳过。
    """
    if not is_group:
        decision, reason = True, "私聊必回"
    elif to_me:
        decision, reason = True, "明确@本机"
    elif relevant:
        decision, reason = True, "群体问题/包含本机相关词"
    elif from_other_bot and (
            float(state.get("continuity") or 0) >= 0.28
            or bool(_QUESTION.search(text or ""))):
        decision, reason = True, "其他机器人发起了可接的对话"
    else:
        decision, reason = bool(fallback), "选择性接话评分" if fallback else "选择性评分未过线"
    state["should_reply"] = decision
    state["route_reason"] = reason
    state["fallback"] = bool(fallback)
    state["from_other_bot"] = bool(from_other_bot)
    row = {
        "scope": str(scope),
        "decision": decision,
        "reason": reason,
        "from_other_bot": bool(from_other_bot),
        "continuity": state.get("continuity", 0),
        "memory_count": state.get("memory_count", 0),
        "memory_types": list(state.get("memory_types") or []),
        "ts": time.time(),
    }
    _LAST_DECISIONS.appendleft(row)
    return decision


def snapshot(limit: int = 12) -> dict:
    """控制台显示最近的行为决策，不包含消息原文和私密记忆内容。"""
    rows = list(_LAST_DECISIONS)[:max(1, int(limit))]
    return {"recent": rows, "last": rows[0] if rows else None}


def prompt_block(state: dict) -> str:
    """把行为状态压缩成模型真正需要的几行。"""
    if not state:
        return ""
    lines = ["【本轮行为状态】"]
    lines.append("· 说话方式：" + str(state.get("tone") or "自然友好，不要客服腔"))
    if state.get("has_pending_topic"):
        lines.append("· 这句话可能在延续之前的话题；能自然接上就接，不要机械复述记忆。")
    if state.get("memory_types"):
        lines.append("· 本轮相关记忆类型：" + "、".join(state["memory_types"]))
    if state.get("avoid_topics"):
        # 不把私密偏好原文在行为块里复制一遍；原有长期记忆块仍按原规则注入。
        lines.append("· 本轮存在用户偏好/边界，回答前请遵守相关记忆，不要主动复述其内容。")
    if state.get("mode") == "work":
        lines.append("· 聚焦项目、代码或当前工作；先答问题，再给必要的可执行下一步。")
    elif state.get("is_group") or state.get("mode") in ("companion", "hybrid"):
        lines.append("· 事件标签只描述输入形态，不判断是否求助；回应目的以当前原话和对话语境为准。")
    else:
        lines.append("· 回复要像正在聊天的人：先回应当前一句，再决定是否补一句追问；没有必要不要硬找话题。")
    kind = str(state.get("event_kind") or "chat")
    hints = {
        "media": "这轮带图：结合当前文字和前文辨认分享、表态还是看图请求；有图本身不等于要解说画面或解决问题。",
        "quoted_media": "这轮带引用：结合补充文字理解引用用途，不自动认定是在追问或要求分析，不扩展成总结全群。",
        "attachment": "这轮有附件：先说明实际处理结果，缺什么只问一个关键问题。",
        "voice": "这轮是语音：根据转写内容回应，转写失败就直说，不要猜。",
        "complaint": "本地词形命中吐槽线索；它不等于需要安慰或办法，仍按原话判断是否认真求助。",
        "joke": "本地词形命中玩笑线索；按前文理解，不据此限制认真回答或规定回复长度。",
        "question": "这轮有问句；结合上下文辨认日常询问、调侃还是认真求助，不凭问号安排任务。认真求助给足必要解释，闲聊可以一句停住。",
    }
    if kind in hints:
        lines.append("· 当前事件：" + hints[kind])
    plan = state.get("reply_plan") or {}
    if plan:
        length_hints = {
            "tiny": "这轮可以很短，顺着眼前内容回应。",
            "short": "这轮简短直接地回应。",
            "conclusion": "先说结论，再补必要的下一步。",
            "reaction": "先回应看到的图片或引用内容，不扩成长分析。",
            "adaptive": "按这轮真实意图决定展开程度，不固定套用结论、建议或追问。",
        }
        hint = length_hints.get(str(plan.get("length") or "short"))
        if hint:
            lines.append("· " + hint)
    if state.get("avoid_reuse"):
        lines.append("· 最近两次回复的句式有点像，这次换一个自然的开头，别复用同一句收尾。")
    return "\n".join(lines)
