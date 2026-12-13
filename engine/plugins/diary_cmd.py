"""她的「日记本」—— 每天固定时间用第一人称写一小段今天，随时能翻出来看。

    看日记 / 她的日记      列最近 5 篇
    写日记                 现在就让模型写一篇（今天已经有了就改写）
    删日记                 删掉最近那一篇

为什么要「合上」每天的产出：聊天本身是流水账，日记是**她自己的视角**的沉淀
（今天聊了什么、心情怎么样），跟长期记忆是两回事 —— 记忆是「关于你的事实」，
日记是「她的这一天」。

生成和存储是分开的（`core/diary.py` 里 collect_material / compose / set_day）：
测试只碰存/取逻辑，**不调模型** —— 模型那条路只在 compose() 里。
"""
import re
from datetime import date

from nonebot.log import logger

from core import diary, personas, scheduler
from core.feature import ORDER_COMMAND, Setting, feature

_SHOW = re.compile(r"^(?:看日记|看看日记|她的日记|日记本|日记列表|翻日记|看她的日记)$")
_WRITE = re.compile(r"^(?:写日记|现在写日记|记日记|写一篇日记)$")
_DEL = re.compile(r"^(?:删日记|删除日记|删掉日记|删掉上次那篇日记)$")

HELP = (
    "📔 日记本：\n"
    "· 看日记（她的日记，列最近 5 篇）\n"
    "· 写日记（现在写一篇今天的）\n"
    "· 删日记（删掉最近那一篇）"
)

FEATURE = feature(
    "diary",
    title="日记本",
    order=ORDER_COMMAND,
    help="看日记 / 写日记 / 删日记",
    patterns=[_SHOW, _WRITE, _DEL],
    settings=[
        Setting("ENABLED", "bool", True, "每天自动写日记"),
        Setting("TIME", "text", "23:30", "每天几点写 HH:MM（留空 = 不自动写）"),
    ],
    # 提示词里只提「她有一本日记」，不要求模型自己写日记正文 ——
    # 日记必须由系统的 collect_material 提供真实素材，模型瞎编的「今天的日记」是假的。
    prompt_order=30,
    prompt_when=("日记", "记日记"),
    prompt=(
        "【日记本】\n"
        "- 你有一本自己的日记：每天固定时间你会写一篇（记今天聊了什么、心情怎么样）。\n"
        "- 对方想看就说「看日记」，想让你现在写就说「写日记」；不要凭空编造日记内容。"
    ),
)


def _fmt(it: dict, with_text: bool = True) -> str:
    head = "📅 " + str(it.get("date") or "?")
    if it.get("mood"):
        head += "（心情：" + str(it["mood"]) + "）"
    return (head + "\n" + str(it.get("text") or "")) if with_text else head


def _persona(ctx) -> str:
    """**这个会话**生效的人设 —— 心情/记忆都是按（会话×人设）分的，写日记也要带。"""
    return personas.scope_name(ctx.key)


@FEATURE.on_state
def snapshot() -> dict:
    """控制台卡片：概览 + 最近几篇（**用日期当小标题**，一眼看到写了哪些天）。"""
    allitems = diary.entries()
    by_scope = diary.stats()
    rows = [
        ["共写下", str(len(allitems)) + " 篇"],
        ["涉及", str(len(by_scope)) + " 个会话"],
        ["每天自动写", ("开｜" + str(FEATURE.setting("TIME")))
         if FEATURE.setting("ENABLED") and str(FEATURE.setting("TIME") or "").strip()
         else "关"],
    ]
    lists = []
    for it in allitems[:5]:
        lists.append([
            str(it.get("date") or "?") + "　" + str(it.get("scope") or ""),
            [str(it.get("text") or "")],
        ])
    return {"rows": rows, "lists": lists}


@FEATURE.on_message
async def handle(ctx) -> None:
    text = ctx.text
    scope = ctx.key

    if _SHOW.search(text):
        mine = diary.recent(scope, 5)
        if not mine:
            await ctx.finish("📔 这个会话我还一篇日记都没写。\n" + HELP)
        lines = ["📔 最近的 " + str(len(mine)) + " 篇（共 "
                 + str(len(diary.entries(scope))) + " 篇）："]
        for it in mine:
            lines.append("")
            lines.append(_fmt(it))
        lines.append("")
        lines.append("想让我现在写一篇：发「写日记」")
        await ctx.finish("\n".join(lines))

    if _DEL.search(text):
        gone = diary.remove_last(scope)
        if gone is None:
            await ctx.finish("📔 这个会话还没有日记可删。")
        await ctx.finish("🗑 删掉了 " + str(gone.get("date")) + " 那篇（心情："
                         + str(gone.get("mood") or "—") + "）。")

    if _WRITE.search(text):
        # 写日记要调模型（几秒到几十秒），先说一声，免得对方以为卡住了
        await ctx.send("✍️ 我这就写今天的日记，稍等…")
        # ⚠️ finish 不能放进 try：nonebot 的 finish 内部抛 FinishedException，
        # 会被 except Exception 接住，然后**再发一条**消息（踩过）。
        err = ""
        got = None
        try:
            got = await diary.write(scope, persona=_persona(ctx), user=ctx.user_id)
        except Exception as e:  # noqa: BLE001
            logger.warning("写日记失败 [{}]: {}", scope, e)
            err = str(e)[:80]
        if err:
            await ctx.finish("😵 日记没写成：" + err)
        if got is None:
            await ctx.finish("📔 今天还没聊什么，我都不知道写什么好…\n"
                             "（先聊两句，或者明天再让我写）")
        await ctx.finish("📔 写好了：\n\n" + _fmt(got))


# --------------------------- 每天定时写 ---------------------------
_HHMM = re.compile(r"^\d{1,2}:\d{2}$")


def _at() -> str:
    """自动写日记的时刻，**每轮现读**（控制台改了不用重启）。

    这里必须回一个合法 HH:MM：`scheduler.daily` 在 `_guard` **外面**解析时间，
    抛异常的话那个循环就永久死掉了（不是单次失败）。空/写错就走默认值，
    真正的开关判断放在回调里。
    """
    raw = str(FEATURE.setting("TIME") or "").strip()
    return raw if _HHMM.match(raw) else "23:30"


async def auto_write() -> None:
    """当天聊过的会话各写一篇；已经写过的跳过（手动写过就不再写第二篇）。

    自动写不带人设（用会话的共享层）：定时任务没有 ctx，硬猜一个人设反而会
    把别人的日记挂到它名下。想按人设写就在聊天里发「写日记」。
    """
    if not FEATURE.setting("ENABLED"):
        return
    if not str(FEATURE.setting("TIME") or "").strip():
        return                      # 空 = 明确不要自动写
    for scope in diary.active_scopes():
        try:
            if diary.has(scope, day=date.today()):
                continue
            got = await diary.write(scope)
            if got:
                logger.info("日记自动写完成 [{}] {} 字", scope, len(got.get("text") or ""))
        except Exception as e:  # noqa: BLE001
            # 一个会话失败不能连累后面的（可能只是那天的数据有问题）
            logger.warning("日记自动写失败 [{}]: {}", scope, e)


scheduler.daily(_at, auto_write, name="日记本自动写")
