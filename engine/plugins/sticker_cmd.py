"""斗图指令：别人发表情包，图回图 / 两三个字 / 干脆不回。

以前不管发来的是文字还是表情，都走聊天那条路（调视觉模型 + 生成一段话），
所以"你发个表情她回三句话"，很不像人。这里接管**纯表情**的情况：

    p=0.45 不回（默认）      ← 群里斗图大部分时候是不回的
    p=0.36 回一张表情
    p=0.19 回两三个字（优先用学到的黑话）

**不调模型**（选图/选短句都是规则）—— 斗图每条都过模型又慢又费钱，
而且模型多半写一整句人话，那又不是斗图了。

⚠️ 只在**纯表情**时接管：他只要认真打字了，就走正常聊天（那是真在说话）。
"""
import re

from nonebot.adapters.onebot.v11 import GroupMessageEvent
from nonebot.log import logger

from core import dsh, runtime, state, sticker_vision, stickers
from core.feature import ORDER_ACTION, Setting, feature

_CHATTER = stickers._CHATTER


def _is_group_event(event) -> bool:
    return isinstance(event, GroupMessageEvent)


def _claims(event) -> bool:
    """只在"斗图"时认领：有图/表情 + 几乎没打字。

    **但不看接话分数线** —— 分数线管的是"群里的文字闲聊要不要插嘴"，
    别人直接甩个表情过来是明确在互动，是另一回事（用户要的就是这个）。
    只有"被无视退避中"才安静：都没人搭理她了，还接着发表情很讨厌。
    """
    t = (event.get_plaintext() or "").strip()
    if not stickers.is_sticker_only(event, t):
        return False
    # 普通图片（type=image, sub_type=0）不是斗图输入。这个判定必须对
    # 私聊和群聊都生效，否则私聊纯图片会在这里 finish，后面的视觉/附件
    # 链路永远收不到；明确的动画表情仍由 stickers.is_sticker_segment 认领。
    if not any(stickers.is_sticker_segment(seg)
               for seg in stickers.image_segments(event)):
        return False
    is_group = _is_group_event(event)
    # 纯图片在 DSH 等附件/跑任务时属于工作输入，不能被 ORDER_ACTION=50
    # 的斗图插件提前 finish 掉。否则图片既不会进附件缓存，也不会进 DSH。
    if not is_group:
        chat_key = "private:" + str(getattr(event, "user_id", ""))
        if state.attachment_waiting_owner(chat_key):
            return False
        try:
            if dsh.session_for(chat_key).busy:
                return False
        except Exception:  # noqa: BLE001
            pass
    try:
        from core import attention

        gid = str(getattr(event, "group_id", "") or "") if is_group else ""
        if gid and attention.FLOW.in_backoff("group:" + gid):
            return False
    except Exception:  # noqa: BLE001
        pass
    return True


def _num(key: str, default: float) -> float:
    try:
        return max(0.0, min(1.0, float(runtime.get_setting(key, default))))
    except (TypeError, ValueError):
        return default


FEATURE = feature(
    "sticker",
    title="斗图",
    order=ORDER_ACTION,
    help="（自动）别人发纯表情时图回图，不会长回复",
    patterns=[re.compile(r"^.*$", re.S)],
    guard=_claims,
    settings=[
        Setting("CHANCE", "number", 0.55, "收到纯表情时回一句的概率 0~1（0=永远不回）",
                runtime_key="sticker_chance"),
        Setting("STICKER_SHARE", "number", 0.65,
                "回的时候有多少比例是回表情 0~1（其余回两三个字）",
                runtime_key="sticker_share"),
        Setting("VISION_ENABLED", "bool", False,
                "看不出摘要时调用视觉模型猜斗图标签（默认关；失败会回退随机图）",
                runtime_key="sticker_vision_enabled"),
        Setting("VISION_IN_CHAT", "bool", False,
                "文字聊天中是否把 mface/sticker 图片送入视觉模型（默认关；涉及图片外发）",
                runtime_key="sticker_vision_in_chat"),
        Setting("VISION_TIMEOUT", "number", 7,
                "斗图视觉识别超时秒数（2~15）",
                runtime_key="sticker_vision_timeout"),
        Setting("VISION_CONCURRENCY", "number", 1,
                "同时进行的斗图视觉识别数（1~2）",
                runtime_key="sticker_vision_concurrency"),
    ],
    prompt=(
        "【斗图】\n"
        "- 对方只发了一张表情包、几乎没写字时，系统会自己决定回不回（多半回个表情或两三个字），"
        "**根本不会叫到你**，所以别惦记这件事。\n"
        "- 他只要认真打字了，就是你的事，正常聊。"
    ),
)


@FEATURE.on_state
def snapshot() -> dict:
    from core import culture

    # ⚠️ 原来这里写死 culture.items("private:2810690754")，标题却写"这个会话学到的黑话" ——
    #    面板显示的是**某个特定私聊**学的词，跟"这个会话"没关系（换个会话还是显示它）。
    #    改成把真学到词的那几个会话列出来，标题带上会话名。
    langs = []
    for _s in culture.all_scopes():
        _w = [str(x.get("word")) for x in (culture.items(_s).get("slang") or [])]
        if _w:
            langs.append((_s, _w[:8]))
    langs.sort(key=lambda kv: not kv[0].startswith("group:"))
    learned = [["学到的黑话 " + _s, _w] for _s, _w in langs[:3]]

    vision = sticker_vision.snapshot()
    return {"rows": [
        ["回一句的概率", str(round(_num("sticker_chance", 0.55), 2))
         + "（其余时候不回）"],
        ["回表情的比例", str(round(_num("sticker_share", 0.65), 2))
         + "（其余回两三个字）"],
        ["大概的分布", "不回 " + str(round((1 - _num("sticker_chance", 0.55)) * 100))
         + "%　表情 " + str(round(_num("sticker_chance", 0.55)
                                * _num("sticker_share", 0.65) * 100))
         + "%　短句 " + str(round(_num("sticker_chance", 0.55)
                                * (1 - _num("sticker_share", 0.65)) * 100)) + "%"],
        ["短句来源", "本轮语境命中时用学到的词，否则用通用短句"],
        ["视觉识别", "开" if vision["enabled"] else "关（标签猜不到时回退随机图）"],
        ["聊天内表情包视觉", "开" if bool(runtime.get_setting("sticker_vision_in_chat", False))
         else "关（只使用 QQ 摘要，不外发图片）"],
        ["视觉识别统计", "调用 {}，识别成功 {}，超时 {}，失败/回退 {}，缓存命中 {}".format(
            vision["calls"], vision["success"], vision["timeout"],
            vision["fallback"], vision["hits"])],
    ], "lists": learned or [["学到的黑话", ["（还没学到 —— 多聊几句，攒够 60 条自动学）"]]]}


@FEATURE.on_message
async def handle(ctx) -> None:
    scope = ctx.key
    text = ctx.text or ""
    d = stickers.decide(scope, ctx.event, text,
                        reply_chance=_num("sticker_chance", 0.55),
                        sticker_share=_num("sticker_share", 0.65))
    if d["action"] == "silence":
        logger.debug("斗图：不回（{}）", scope)
        await ctx.finish("")            # 什么都不发，结束这条消息的处理
    if d["action"] == "sticker":
        from core import memes

        tag = d.get("tag") or None
        source = "summary" if tag else "random"
        if tag is None and sticker_vision.enabled(scope):
            tag, reason = await sticker_vision.recognize(
                ctx.event, bot=ctx.bot, scope=scope)
            source = reason
        path = memes.pick(tag)
        if path is None:                # 图库空了/取不到 → 退回短句，别装死
            await ctx.finish(stickers.short_line(scope, text))
        logger.info("斗图：回表情 {}（标签：{}，来源：{}）", path.name, tag or "随机", source)
        try:
            await ctx.send_sticker(path)
        except Exception as e:  # noqa: BLE001
            logger.warning("斗图发表情失败: {}", e)
            await ctx.finish(stickers.short_line(scope, text))
        await ctx.finish("")
    # 短句
    line = d.get("line") or stickers.short_line(scope, text)
    logger.info("斗图：回短句「{}」（{}）", line, scope)
    await ctx.finish(line)
