"""背单词 / 间隔重复复习。

    背单词 add abandon 放弃     也可以 `abandon=放弃`
    今天背什么 / 该复习了       列出到期的（最多 5 张）
    背单词                     看单词本
    开始复习                   交互式：她一张一张问，你答，她判对错
    删除单词 abandon / 清空单词

复习状态放**进程内字典**（跟 `core/state.py` 一个路子）：重启就丢，
反正丢的只是「问到第几张」这点进度，卡片和 ease 都在 data/srs.json 里，不心疼。
为什么不落盘：写文件要处理并发和清理，收益只是「重启还能接着问」，不值。

⚠️ 私聊复习中需要接管自然语言答案；群聊则只接明确的复习控制词，或 @/回复机器人的答案，
避免把其他群友的正常聊天误吞。两种情况都只在有效复习会话内处理，10 分钟无活动自动失效。
"""
import asyncio
import re
import time

from nonebot import get_bots
from nonebot.adapters.onebot.v11 import GroupMessageEvent
from nonebot.log import logger

from core import scheduler, send, srs
from core.feature import ORDER_CHAT, Setting, feature

_ADD = re.compile(r"^(?:背单词|记单词|加单词|加个单词|存单词)\s*[:：,]?\s*"
                  r"(?:add|加|添加|记)?\s*(.+)$", re.S)
_LIST = re.compile(r"^(?:背单词|记单词|单词本|我的单词|单词列表)\s*(?:列表)?$")
_DUE = re.compile(r"^(?:今天背什么|今天要背什么|该复习了|要复习了|复习什么|"
                  r"今天要复习什么|看今天该背的|有什么要复习的?)$")
_REVIEW = re.compile(r"^(?:开始复习|开始背单词|开始背|来复习|复习吧|背单词吧)$")
_DEL = re.compile(r"^(?:删除单词|删单词|删除背单词)\s*[:：,]?\s*(.*)$", re.S)
_CLEAR = re.compile(r"^(?:清空单词|清空单词本|删除所有单词|清空我的单词)$")

# 复习中的口令
_R_YES = re.compile(r"^(?:答对|对了|答对了|会|会了|知道|认识|对|✓|√)$")
_R_NO = re.compile(r"^(?:答错|错了|答错了|不会|忘了|不记得|不知道|不认识|错|✗|×)$")
_R_SKIP = re.compile(r"^(?:跳过|过|下一个|换一个|skip)$")
_R_STOP = re.compile(r"^(?:结束复习|结束背单词|不背了|退出复习|停止复习|结束|算了|退出)$")
_R_DEFER = re.compile(r"^(?:等(?:我)?一下|稍等|等等|等会儿?|待会儿?|回头|先暂停|暂停一下|"
                      r"马上回来|我马上回来|我先忙|我在忙|接个电话|接电话|有人找我|"
                      r"我去(?:倒杯水|拿个东西|一下|接电话|开个门))")

HELP = (
    "📚 背单词（间隔重复）用法：\n"
    "· 背单词 add abandon 放弃（也可以写 abandon=放弃）\n"
    "· 今天背什么 / 该复习了\n"
    "· 开始复习（我一张一张问你）\n"
    "· 背单词（看单词本）/ 删除单词 abandon / 清空单词"
)

# scope -> {"queue": [card_id], "idx": n, "right": n, "wrong": n, "skip": n, "ts": ts}
_SESSIONS: dict = {}
_REVIEW_TTL = 600.0          # 10 分钟没动静就当这次复习结束了

def _scope_of(event) -> str:
    if isinstance(event, GroupMessageEvent):
        return "group:" + str(event.group_id)
    return "private:" + str(getattr(event, "user_id", ""))


def _session_scope_of(event) -> str:
    """复习会话按人隔离；单词本仍沿用原会话范围，避免旧数据丢失。"""
    if isinstance(event, GroupMessageEvent):
        return "group:" + str(event.group_id) + ":" + str(event.user_id)
    return _scope_of(event)


def _active(scope: str):
    """这个会话是不是正在复习（过期自动清掉）。"""
    st = _SESSIONS.get(scope)
    if not st:
        return None
    if time.time() - float(st.get("ts") or 0) > _REVIEW_TTL:
        _SESSIONS.pop(scope, None)
        return None
    return st


def _continuation(event) -> bool:
    """只放行有效且明确属于复习的续答，不在认领阶段修改状态。"""
    st = _SESSIONS.get(_session_scope_of(event))
    text = (event.get_plaintext() or "").strip()
    if not (st and text and not _R_DEFER.match(text) and len(text) <= 200
            and 0 <= time.time() - float(st.get("ts") or 0) <= _REVIEW_TTL):
        return False
    if not isinstance(event, GroupMessageEvent):
        return True
    # 群内自由文本可能是正常群聊。只允许明确的复习按钮词，或 @/回复机器人
    # 的自然语言答案；否则交还给正常群聊路由。
    if any(rx.fullmatch(text) for rx in (_R_YES, _R_NO, _R_SKIP, _R_STOP)):
        return True
    try:
        from core import rule

        return rule.is_to_me(event)
    except Exception as e:  # noqa: BLE001
        logger.debug("判断群内复习续答目标失败: {}", e)
        return False


def _claims(event) -> bool:
    """认领判定。

    普通情况看指令正则；复习中的自然语言答案由 `_continuation()` 决定是否接管：
    私聊允许直接答，群聊要求明确控制词或 @/回复机器人。用有效会话与 TTL 限制范围。
    """
    text = (event.get_plaintext() or "").strip()
    if not text:
        return False
    t = text[:120]
    if _LIST.match(t) or _REVIEW.match(t) or _DUE.match(t) or _CLEAR.match(t) \
            or _DEL.match(t) or _ADD.match(t):
        return True
    return (_active(_session_scope_of(event)) is not None
            and _continuation(event))


FEATURE = feature(
    "srs",
    title="间隔重复",
    # ⚠️ 故意排在所有指令功能**之后**（ORDER_CHAT 之前）：
    # 私聊复习要接管自然语言答案，排前面会把「提醒我」「我的待办」这些指令抢走；
    # 群聊则由 _continuation 限制为控制词或明确 @/回复，普通群聊仍交给聊天路由。
    order=ORDER_CHAT - 2,
    help="背单词 add abandon 放弃 / 今天背什么 / 开始复习",
    patterns=[_ADD, _LIST, _DUE, _REVIEW, _DEL, _CLEAR],
    settings=[
        Setting("TIME", "text", "20:00", "每天提醒复习的时刻（留空 = 不提醒）",
                runtime_key="srs_time"),
        Setting("DAILY_LIMIT", "number", 20, "一次复习最多问几张", runtime_key="srs_limit"),
        Setting("ENABLED", "bool", True, "到点提醒开关", runtime_key="srs_on"),
    ],
    guard=_claims,
    trigger_bypass=_continuation,
    # 复习中的私聊自然语言答案可直接续接；群聊必须是明确控制词、@ 或回复机器人。
    catch_all=True,
    prompt_order=26,
    prompt_when=("背单词", "记单词", "单词本", "复习", "记成单词"),
    prompt=(
        "【背单词 / 间隔重复】\n"
        "- 系统会告诉你这个会话存了几张卡、几张到期；问到就直接用这个数字，别反问。\n"
        "- 到期了可以提醒一句「该复习了」，并让他发「开始复习」。\n"
        "- 对方说「把 xxx 记成单词」时，告诉他发「背单词 add 单词 释义」（你不用自己写标记）。"
    ),
)


# --------------------------------------------------------------------------
# 复习
# --------------------------------------------------------------------------
def _norm(text: str) -> str:
    """比对答案前的归一化：去空白、去首尾标点、统一小写。

    为什么要做：用户会打「放弃。」「 放弃 」「Abandon」，字面比对会全判错 ——
    判错一次就会把 ease 降 0.2 并把间隔打回 1 天，代价比宽容一点大得多。
    """
    t = (text or "").strip().lower()
    t = re.sub(r"[\s\u3000]+", "", t)
    return t.strip("。，,.;；:：!！?？、\"'“”‘’()（）[]【】")


def _judge(card: dict, answer: str) -> bool:
    """自动判对错：完全一样，或者互相包含（「放弃」vs「放弃；抛弃」）。

    单字答案不做包含判断 —— 「的」这种字几乎出现在任何释义里，
    那会让用户随便打一个字就算对，复习就白做了。
    """
    a, b = _norm(answer), _norm(card.get("back") or "")
    if not a or not b:
        return False
    if a == b:
        return True
    return len(a) >= 2 and (a in b or b in a)


def _question(st: dict) -> str:
    idx = st["idx"]
    total = len(st["queue"])
    card = srs.by_id(st["queue"][idx]) if idx < total else None
    if card is None:
        return ""
    return ("📖 第 " + str(idx + 1) + "/" + str(total) + " 张：\n\n"
            + (card.get("front") or "?") + "\n\n"
            "想好意思发给我（也可以发「跳过」「结束复习」）")


def _summary(st: dict) -> str:
    left = srs.remaining(st["scope"]) if st.get("scope") else 0
    line = ("🎉 复习结束：答对 " + str(st.get("right", 0))
            + "，答错 " + str(st.get("wrong", 0))
            + "，跳过 " + str(st.get("skip", 0)) + "。")
    if left:
        line += "\n还有 " + str(left) + " 张到期，想接着背就再发一次「开始复习」。"
    else:
        line += "\n今天的卡清完了，剩下的按间隔到点再见。"
    return line


async def _advance(ctx, st: dict, prefix: str = "") -> None:
    """记完一次就往下走；问完了就收尾。

    每张都从 queue 里现取（用 id）而不是存卡对象：交互过程中用户可能在
    另一个窗口把卡删了，存对象会拿到幽灵卡。
    """
    while st["idx"] < len(st["queue"]) and srs.by_id(st["queue"][st["idx"]]) is None:
        st["idx"] += 1                      # 卡被删了，跳过
    st["ts"] = time.time()
    if st["idx"] >= len(st["queue"]):
        _SESSIONS.pop(st.get("session_scope", st["scope"]), None)
        await ctx.finish((prefix + "\n\n" if prefix else "") + _summary(st))
    q = _question(st)
    await ctx.finish((prefix + "\n\n" if prefix else "") + q)


async def _start_review(ctx, scope: str, session_scope: str) -> None:
    pend = srs.due(scope, limit=int(FEATURE.setting("DAILY_LIMIT") or 20))
    if not pend:
        await ctx.finish("🎉 今天没有到期的卡片。\n想加新的：发「背单词 add 单词 释义」。")
    st = {"scope": scope, "session_scope": session_scope,
          "queue": [c["id"] for c in pend], "idx": 0,
          "right": 0, "wrong": 0, "skip": 0, "ts": time.time()}
    _SESSIONS[session_scope] = st
    await _advance(ctx, st, "开始复习，共 " + str(len(pend)) + " 张。")


async def _answer(ctx, st: dict, text: str) -> None:
    """复习中收到任何一句话都走这里。"""
    if _R_STOP.match(text):
        _SESSIONS.pop(st.get("session_scope", st["scope"]), None)
        await ctx.finish(_summary(st))
    if _REVIEW.match(text):
        await ctx.finish("已经在复习了 😌\n\n" + _question(st))

    card = srs.by_id(st["queue"][st["idx"]]) if st["idx"] < len(st["queue"]) else None
    if card is None:
        await _advance(ctx, st)
        return

    if _R_SKIP.match(text):
        st["skip"] = st.get("skip", 0) + 1
        st["idx"] += 1
        # 跳过**不改卡**：没答就是没答，硬记成答错会把 ease 打下去
        await _advance(ctx, st, "⏭ 跳过：" + (card.get("front") or "") + " = "
                       + (card.get("back") or ""))
    if _R_YES.match(text):
        correct = True
    elif _R_NO.match(text):
        correct = False
    else:
        correct = _judge(card, text)

    srs.grade(card, correct)
    if correct:
        st["right"] = st.get("right", 0) + 1
    else:
        st["wrong"] = st.get("wrong", 0) + 1
    head = ("✅ 对了！" if correct else "❌ 记错了，这个的意思是：")
    detail = (card.get("front") or "") + " = " + (card.get("back") or "")
    st["idx"] += 1
    await _advance(ctx, st, head + detail)


# --------------------------------------------------------------------------
# 指令
# --------------------------------------------------------------------------
@FEATURE.on_message
async def handle(ctx) -> None:
    text = ctx.text
    scope = ctx.key
    session_scope = _session_scope_of(ctx.event)

    st = _active(session_scope)
    if st is not None:                      # 复习进行中，任何话都当回答
        await _answer(ctx, st, text)

    if _LIST.match(text):
        mine = srs.cards(scope)
        if not mine:
            await ctx.finish("📚 单词本是空的。\n" + HELP)
        lines = ["📚 这个会话有 " + str(len(mine)) + " 张卡："]
        lines += ["· " + srs.describe(c) for c in mine[:30]]
        lines.append("")
        lines.append("删掉：发「删除单词 关键词」；开始背：发「开始复习」")
        await ctx.finish("\n".join(lines))

    if _DUE.match(text):
        pend = srs.due(scope, limit=5)
        if not pend:
            await ctx.finish("🎉 今天没有到期的卡。\n背完了就等间隔到点，或者发「背单词 add 单词 释义」加新的。")
        lines = ["📖 现在该复习 " + str(srs.remaining(scope)) + " 张，先看前 "
                 + str(len(pend)) + " 张（只给正面，答案发「开始复习」时对）："]
        lines += ["· " + (c.get("front") or "?") for c in pend]
        lines.append("")
        lines.append("发「开始复习」我一张一张问你。")
        await ctx.finish("\n".join(lines))

    if _REVIEW.match(text):
        await _start_review(ctx, scope, session_scope)

    if _CLEAR.match(text):
        n = srs.remove(scope, "")
        await ctx.finish("🧹 清掉了 " + str(n) + " 张卡。")

    m = _DEL.match(text)
    if m:
        kw = (m.group(1) or "").strip()
        if not kw:
            # ⚠️ 不能把空关键词直接丢给 remove()：那等于「清空单词」，
            # 用户发一句没写关键词的「删除单词」就会把整个单词本删光。
            await ctx.finish("删哪个？发「删除单词 关键词」。\n" + HELP)
        n = srs.remove(scope, kw)
        if n:
            await ctx.finish("🗑 删掉了 " + str(n) + " 张卡。")
        await ctx.finish("没找到含「" + kw + "」的卡，发「背单词」看看单词本。")

    m = _ADD.match(text)
    if m:
        front, back = srs.parse_card(m.group(1))
        card = srs.add(scope, front, back)
        if card is None:
            await ctx.finish("没看懂，这样写：`背单词 add abandon 放弃`（也支持 `abandon=放弃`）")
        await ctx.finish("✅ 记下了：" + srs.describe(card)
                         + "\n现在就能背：发「开始复习」。")


@FEATURE.on_state
def snapshot() -> dict:
    now = time.time()
    allcards = srs.cards()
    pend = srs.due("", now)
    rows = [["卡片总数", str(len(allcards)) + " 张"],
            ["现在到期", str(len(pend)) + " 张"],
            ["覆盖会话", str(len(srs.stats())) + " 个"]]
    lists = []
    if pend:
        lists.append(["现在到期的（前 20 张）",
                      [(c.get("front") or "?") + " = " + (c.get("back") or "?")
                       + "　— " + str(c.get("scope") or "") for c in pend[:20]]])
    return {"rows": rows, "lists": lists}


# --------------------------------------------------------------------------
# 到点提醒
# --------------------------------------------------------------------------
def _remind_time() -> str:
    """每轮现读（控制台改了立刻生效，不用重启）。"""
    return (FEATURE.setting("TIME") or "").strip() or "00:00"


async def _send_scope(scope: str, text: str) -> None:
    """主动往一个会话发（没有 event 可用）。"""
    bots = get_bots()
    if not bots:
        return
    bot = next(iter(bots.values()))
    kind, _, tid = str(scope).partition(":")
    if not tid.isdigit():
        return
    try:
        if kind == "group":
            await bot.send_group_msg(group_id=int(tid), message=send.qq_text(text))
        else:
            await bot.send_private_msg(user_id=int(tid), message=send.qq_text(text))
    except Exception as e:  # noqa: BLE001
        logger.warning("背单词提醒发送失败 {}: {}", scope, e)


async def remind_due() -> None:
    """到点提醒「今天有 N 张卡该复习了」。"""
    if not FEATURE.setting("ENABLED"):
        return
    if not (FEATURE.setting("TIME") or "").strip():
        return                              # 留空 = 用户不想被提醒（调度器还会到点叫，这里直接退）
    now = time.time()
    for scope in list(srs.stats()):
        if any(st.get("scope") == scope for st in _SESSIONS.values()):
            continue                        # 正在复习就别再催
        n = srs.remaining(scope, now)
        if not n:
            continue
        await _send_scope(scope, "⏰ 今天有 " + str(n) + " 张单词卡该复习了。\n发「开始复习」我来问你。")
        await asyncio.sleep(1)              # 会话多了别一瞬间全轰出去


scheduler.daily(_remind_time, remind_due, name="背单词到点提醒")
