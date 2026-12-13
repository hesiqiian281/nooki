"""好感度成就：把你们之间的里程碑攒成一面勋章墙。

    成就 / 我的成就        看已解锁的和还差一点的（带进度）
    成就说明              这套成就算的是什么

数据来源：`core/relation`（好感 / 信任 / 心情）和 `core.memory`（长期记忆条数），
**不需要别的功能配合** —— 这里走「拉模式」：`core/achievements.check()` 谁想查谁调。

⚠️ 为什么观察器是**独立匹配器**而不是注册表里的 `catch_all` 功能：
注册表分发是「第一个认领的功能 stop_propagation 并 return」，一个 catch_all
排在 ORDER_CHAT-1(999) 会把**所有**消息都吃掉，兜底闲聊(order=1000)再也收不到话 ——
所以这里用 `on_message(priority=0, block=False)` 只「旁观」，绝不拦路。
priority=0 是为了比功能调度器(priority=2)先跑：NoneBot 里 `stop_propagation`
会连更低优先级的匹配器一起跳过，排在后面就看不到指令类消息了。
"""
import re
import time

from nonebot import on_message
from nonebot.adapters.onebot.v11 import Bot, GroupMessageEvent, MessageEvent
from nonebot.log import logger

from core import achievements, memory, personas, relation, rule, runtime, scheduler, send
from core.feature import ORDER_COMMAND, Setting, feature

_SHOW = re.compile(r"^(?:成就|我的成就|成就列表|勋章墙|成就墙|看看成就|看成就)$")
_HELP = re.compile(r"^(?:成就说明|成就怎么算|成就是什么)$")

# 「被夸」是**关键词粗判**（宁可少算，不能把「你好烦」算进去）。
# 想更准就得动模型，那要花钱又要等，成就不值得。
_PRAISE = re.compile(
    r"(好可爱|可爱死|喜欢你|爱你|最喜欢|好棒|真棒|太棒|好厉害|真厉害|厉害了|好强|"
    r"太强了|你最好了|抱抱|摸摸头|乖|亲亲|么么|辛苦了|谢谢你|真好|好贴心|好温柔)"
)
# 对方发来的表情包 / 图片（QQ 的各种图片类消息段）
_MEME_SEGS = ("image", "face", "mface", "bface", "dice", "rps")


def _enabled() -> bool:
    """关掉时让这句话掉回闲聊（claim 返回 False），而不是认领了不吭声。"""
    return bool(FEATURE.setting("ENABLED"))


FEATURE = feature(
    "achieve",
    title="好感成就",
    order=ORDER_COMMAND,
    help="成就 / 我的成就",
    patterns=[_SHOW, _HELP],
    enabled=_enabled,
    settings=[
        Setting("ENABLED", "bool", True, "开关（关掉后不再统计、不再解锁）",
                runtime_key="achieve_enabled"),
        Setting("NOTIFY", "bool", True, "解锁时在会话里主动报喜",
                runtime_key="achieve_notify"),
        Setting("PRAISE", "bool", True, "把「好可爱 / 喜欢你」这类话算作被夸（关键词粗判）",
                runtime_key="achieve_praise"),
    ],
    prompt_order=26,
    prompt_when=("成就", "勋章", "好感里程碑"),
    prompt=(
        "【好感成就】\n"
        "- 你和对方之间攒着一套成就（第一次说话、连续聊天、好感/信任/心情的里程碑…），\n"
        "  对方发「成就」就能看到进度；**解锁时系统会自己报喜**，你不用提。\n"
        "- 成就的进度和条件你别自己编、也别报数字；对方问就让他发「成就」。"
    ),
)


# --------------------------------------------------------------------------
# 统计与检查（纯逻辑，测试直接调这些）
# --------------------------------------------------------------------------
def _mem_key(scope: str, user: str) -> str:
    """长期记忆的池子：群里默认全群共用，开了 GROUP_MEMORY_PER_USER 才按人分。"""
    if scope.startswith("group:") and runtime.group_memory_per_user():
        return scope + ":" + user
    return scope


def collect(scope: str, persona: str, user: str, today=None) -> dict:
    """把「现在的状态」摊成成就表要的那几个数，交给 achievements.check()。

    这里读的是**真实数据**（关系数值、记忆条数），但只读不写。
    读不到就当 0 —— 成就检查绝不能因为别的模块报错而把聊天搞崩。
    """
    v = relation.get(scope, persona, user)
    try:
        mem = len(memory.facts(_mem_key(scope, user), persona))
    except Exception as e:  # noqa: BLE001
        logger.debug("成就：读记忆条数失败 {}", e)
        mem = 0
    return {
        "affection_peak": v["affection"],
        "trust_peak": v["trust"],
        "mood_peak": v["mood"],
        "bond_peak": (v["affection"] + v["trust"]) // 2,
        "streak": achievements.current_streak(scope, persona, user, today),
        "days_known": achievements.days_known(scope, persona, user, today),
        "memories": mem,
    }


def looks_like_praise(text: str) -> bool:
    if not bool(FEATURE.setting("PRAISE")):
        return False
    return bool(_PRAISE.search(text or ""))


def observe(scope: str, persona: str, user: str, *, text: str = "",
            has_meme: bool = False, today=None) -> list:
    """**拉模式的一次检查**：记一次互动 → 返回这次新解锁的成就。

    观察器和测试都走这个函数，所以「每条消息顺手 check 一次」的行为是可测的。
    """
    achievements.touch(scope, persona, user, day=today, save=False)
    deltas = {}
    if has_meme:
        deltas["memes"] = 1
    if looks_like_praise(text):
        deltas["praised"] = 1
    if deltas:
        achievements.bump(scope, persona, user, save=False, **deltas)
    return achievements.check(scope, persona, user, **collect(scope, persona, user, today))


def _has_meme(event) -> bool:
    return any(getattr(seg, "type", "") in _MEME_SEGS for seg in (event.message or []))


def _scope_of(event) -> str:
    if isinstance(event, GroupMessageEvent):
        return "group:" + str(getattr(event, "group_id", "") or "")
    return "private:" + str(getattr(event, "user_id", "") or "")


def _unlock_text(new: list) -> str:
    if len(new) == 1:
        a = new[0]
        return "🏆 解锁成就：" + a.icon + " " + a.name + " —— " + a.desc
    lines = ["🏆 一下解锁了 " + str(len(new)) + " 个成就："]
    lines += ["· " + a.icon + " " + a.name + " —— " + a.desc for a in new]
    return "\n".join(lines)


# --------------------------------------------------------------------------
# 每条消息顺手检查一次（旁观，不拦路）
# --------------------------------------------------------------------------
_observer = on_message(priority=0, block=False)


@_observer.handle()
async def _watch(bot: Bot, event: MessageEvent) -> None:
    if not _enabled() or not FEATURE.is_enabled():
        return
    # ⚠️ 这是个 **priority=0 的独立匹配器**，不经过 core/feature 的分发器，
    # 所以访问隔离得在这儿再判一次 —— 不然陌生人/没授权的群里，
    # 她还是会冒出一句"解锁成就"（真机踩到：隔离日志打了，群里却收到成就播报）。
    try:
        from core import access

        # 同样按事件类型判（临时会话带 group_id 但是私聊）
        from nonebot.adapters.onebot.v11 import GroupMessageEvent as _GME

        _g = isinstance(event, _GME)
        gid = str(getattr(event, "group_id", "") or "") if _g else ""
        if not access.allowed(uid=str(getattr(event, "user_id", "") or ""),
                              is_group=_g, gid=gid):
            return
    except Exception:  # noqa: BLE001
        pass
    if not rule.triggered(event):
        return                       # 群里没点她名字的闲聊不算「跟我聊天」
    scope = _scope_of(event)
    user = str(getattr(event, "user_id", "") or "")
    try:
        new = observe(scope, personas.scope_name(scope), user,
                      text=event.get_plaintext(), has_meme=_has_meme(event))
    except Exception as e:  # noqa: BLE001
        # 成就坏了不能连累聊天：吞掉，只留日志
        logger.warning("成就检查失败（不影响聊天）: {}", e)
        return
    if not new or not bool(FEATURE.setting("NOTIFY")):
        return
    try:
        await send.send_text(bot, event, _unlock_text(new))
    except Exception as e:  # noqa: BLE001
        logger.warning("成就报喜发送失败: {}", e)


# --------------------------------------------------------------------------
# 指令
# --------------------------------------------------------------------------
def _wall_text(scope: str, persona: str, user: str) -> str:
    rows = achievements.listing(scope, persona, user)
    done = [r for r in rows if r["unlocked_at"]]
    todo = [r for r in rows if not r["unlocked_at"]]
    head = "🏆 成就墙（" + str(len(done)) + "/" + str(len(rows)) + "）"
    if persona:
        head += "　人设：" + persona
    lines = [head]
    if done:
        lines.append("")
        lines.append("已解锁：")
        for r in done:
            when = time.strftime("%m-%d", time.localtime(r["unlocked_at"]))
            lines.append("· " + r["icon"] + " " + r["name"] + " —— " + r["desc"]
                         + "（" + when + "）")
    if todo:
        lines.append("")
        lines.append("还差一点：")
        for r in todo[:6]:
            lines.append("· ⬜ " + r["name"] + " —— " + r["desc"]
                         + "（" + str(r["have"]) + "/" + str(r["need"]) + "）")
        if len(todo) > 6:
            lines.append("· …还有 " + str(len(todo) - 6) + " 个（发「成就说明」看规则）")
    if not done:
        lines.append("")
        lines.append("随便聊两句，第一个成就马上就到。")
    return "\n".join(lines)


def _help_text() -> str:
    names = "、".join(a.name for a in achievements.ACHIEVEMENTS[:6])
    return (
        "🏆 成就怎么算：\n"
        "· 按「会话 × 人设 × 你」各记一套 —— 群里每个人、每个人设的进度都是分开的\n"
        "· 数值来自关系养成（好感/信任/心情）和长期记忆，**只看达到过的最高点**，\n"
        "  好感后来掉了也不会把已经拿到的成就收回去\n"
        "· 每说一句话系统都会顺手检查一次，解锁了会当场报喜；\n"
        "  「连续聊 N 天」「认识满 30 天」这种不聊天也会每天兜底检查\n"
        "· 共 " + str(achievements.TOTAL) + " 个：" + names + "…\n"
        "· 「被夸」是按关键词粗判的（好可爱/喜欢你/谢谢你…），偶尔会漏，不会多算\n"
        "· 发「成就」看现在到哪一步了"
    )


@FEATURE.on_state
def snapshot() -> dict:
    st = achievements.stats()
    started = sum(1 for v in st.values() if v["unlocked"] > 0)
    full = sum(1 for v in st.values() if v["unlocked"] >= achievements.TOTAL)
    rows = [
        ["成就总数", str(achievements.TOTAL) + " 个"],
        ["记录中的组合", str(len(st)) + " 组（会话 × 人设 × 人）"],
        ["有解锁的组合", str(started) + " 组"],
        ["全部拿满", str(full) + " 组"],
    ]
    lists = []
    top = sorted(st.values(), key=lambda v: (-v["unlocked"], v["scope"]))[:10]
    if top:
        lists.append(["解锁进度", [
            v["scope"] + ("／" + v["persona"] if v["persona"] else "")
            + ("／" + v["user"] if v["user"] else "")
            + "：" + str(v["unlocked"]) + "/" + str(achievements.TOTAL)
            for v in top
        ]])
    return {"rows": rows, "lists": lists}


@FEATURE.on_message
async def handle(ctx) -> None:
    text = ctx.text
    scope = ctx.key
    persona = personas.scope_name(scope)
    user = ctx.user_id

    if _HELP.search(text):
        await ctx.finish(_help_text())
    if _SHOW.search(text):
        await ctx.finish(_wall_text(scope, persona, user))


# --------------------------------------------------------------------------
# 每天兜底扫一遍
# --------------------------------------------------------------------------
def daily_check(today=None, keys=None) -> int:
    """「连续聊 7 天」「认识满 30 天」这类不聊天也该解锁 —— 每天扫一次补上。

    这里**不发消息**（没有消息事件，硬发会像骚扰）；解锁记录先落下，
    下一条消息时如果刚好又解锁新的，会一起报喜。
    `keys` 只是给测试指定范围用的（默认扫全部）。
    """
    n = 0
    for scope, persona, user in (keys if keys is not None else achievements.keys()):
        try:
            n += len(achievements.check(scope, persona, user,
                                        **collect(scope, persona, user, today)))
        except Exception as e:  # noqa: BLE001
            logger.warning("成就每日检查失败 [{}]: {}", scope, e)
    if n:
        logger.info("成就每日检查：新解锁 {} 个", n)
    return n


scheduler.daily("00:10", daily_check, name="成就每日检查")
