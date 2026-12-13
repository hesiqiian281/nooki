"""群内表达 / 黑话学习（指令 + 定时学习 + 控制台）。

用户要的：**群聊两样都要**（这群怎么说话 + 黑话），**私聊只留黑话**，都要开关。

学习本身在 `core/culture.py`；这个插件负责：
- 定期检查"攒够了没"，够了就调一次模型学（**攒批**是关键，见那边的说明）
- 提供指令看一眼学到了什么 / 手动学一次 / 清掉
- 把开关挂到控制台
"""
import asyncio

from nonebot.log import logger

from core import culture, scheduler
from core.feature import ORDER_COMMAND, Setting, feature

_help = "学过什么 / 现在学一下 / 别学这个"
_RE = None


def _patterns():
    """延迟编译正则（模块导入顺序上更稳）。"""
    global _RE
    if _RE is None:
        import re

        _RE = [
            re.compile(r"^(?:学过什么|学了什么|表达学习|黑话列表|这一群怎么说话)$"),
            re.compile(r"^(?:现在学一下|立刻学一下|学一下表达|学一下黑话)$"),
            re.compile(r"^(?:别学这个|清掉表达|清空表达|忘掉表达)$"),
        ]
    return _RE


FEATURE = feature(
    "culture",
    title="群内表达",
    order=ORDER_COMMAND,
    help=_help,
    patterns=_patterns(),
    settings=[
        Setting("CULTURE_GROUP_EXPR", "bool", True,
                "学群里的说话习惯（只群聊有效；关了群里就不学表达，只学黑话）",
                runtime_key="culture_group_expr"),
        Setting("CULTURE_SLANG_GROUP", "bool", True,
                "群里学黑话/新词（这个圈子的梗）", runtime_key="culture_slang_group"),
        Setting("CULTURE_SLANG_PRIVATE", "bool", True,
                "私聊学黑话/新词（这个人的用词习惯）", runtime_key="culture_slang_private"),
        Setting("CULTURE_EVERY", "number", 60,
                "攒够多少条消息才学一次（攒批是为了省 token）",
                runtime_key="culture_every"),
        Setting("CULTURE_MIN_GAP", "number", 6,
                "两次学习至少隔几小时", runtime_key="culture_min_gap"),
        Setting("UTILITY_MODEL", "text", "",
                "黑话学习使用的轻量模型（留空=跟随主模型；建议填非 reasoning 模型）",
                env="LLM_UTILITY_MODEL"),
    ],
    prompt=(
        "【这个群/这个人怎么说话】\n"
        "如果你看到提示里有「学来的表达」，那是**真的在这个会话里出现过**的用法，"
        "照着这个语气说话会更自然 —— 但**别生硬复述**，也别每条都套用。"
    ),
)


async def _tick() -> None:
    """定时检查：有没有会话攒够了该学一次。"""
    culture.flush()
    for scope in culture.all_scopes():
        try:
            if not culture.should_learn(scope):
                continue
            is_group = scope.startswith("group:")
            r = await culture.learn(scope, is_group=is_group)
            if r.get("skipped"):
                logger.debug("表达学习 [{}] 跳过：{}", scope, r["skipped"])
        except Exception as e:  # noqa: BLE001
            logger.warning("表达学习 [{}] 出错: {}", scope, e)
        await asyncio.sleep(0.5)      # 别连着打模型


@FEATURE.on_message
async def handle(ctx) -> None:
    text = (ctx.text or "").strip()

    if _patterns()[2].match(text):
        culture.forget(ctx.key)
        await ctx.finish("🗑 这个会话学到的表达/黑话清掉了。之后会重新慢慢学。")

    if _patterns()[1].match(text):
        if culture.buffered(ctx.key) < 5:
            await ctx.finish("📭 现在攒的还太少（{} 条），多聊几句我再学。".format(
                culture.buffered(ctx.key)))
        await ctx.send("📖 好，我看看你们最近怎么说话的…")
        r = await culture.learn(ctx.key, is_group=ctx.is_group, force=True)
        if r.get("skipped"):
            await ctx.finish("🤔 " + str(r["skipped"]))
        await ctx.finish(
            "📖 学完了这一批（{} 条消息）：\n".format(r.get("batch") or 0)
            + "· 新词/黑话 " + str(r.get("slang") or 0) + " 个\n"
            + ("· 说话习惯 " + str(r.get("expressions") or 0) + " 条\n" if ctx.is_group else "")
            + "发「学过什么」看我现在知道的。")

    # 看学到了什么
    it = culture.items(ctx.key)
    lines = ["📖 我在这个会话学到的（{}）".format(
        "群聊：表达 + 黑话" if ctx.is_group else "私聊：只学黑话")]
    if it["expressions"]:
        lines.append("")
        lines.append("【这群人说话的习惯】")
        for x in it["expressions"][:8]:
            lines.append("· " + str(x.get("text")))
    if it["slang"]:
        lines.append("")
        lines.append("【爱说的词】")
        for x in it["slang"][:10]:
            lines.append("· " + str(x.get("word")) + " —— " + str(x.get("meaning") or "?"))
    if len(lines) == 1:
        lines.append("")
        lines.append("（还没学到什么。多聊几句，攒够 "
                     + str(culture.learn_every()) + " 条我就学一次）")
    lines.append("")
    lines.append("开关（控制台可改）：")
    if ctx.is_group:
        lines.append("· 群里学说话习惯：" + ("开" if culture.group_expression_on() else "关"))
        lines.append("· 群里学黑话：" + ("开" if culture.slang_on(True) else "关"))
    else:
        lines.append("· 私聊学黑话：" + ("开" if culture.slang_on(False) else "关"))
    await ctx.finish("\n".join(lines))


@FEATURE.on_state
def snapshot() -> dict:
    """控制台看：学了什么、攒了多少、开关状态。"""
    rows = [
        ["学群里的说话习惯", "开" if culture.group_expression_on() else "关"],
        ["群里学黑话", "开" if culture.slang_on(True) else "关"],
        ["私聊学黑话", "开" if culture.slang_on(False) else "关"],
        ["攒够多少条学一次", str(culture.learn_every()) + " 条"],
        ["两次学习至少隔", str(culture.min_gap_hours()) + " 小时"],
        ["私聊", "只学黑话（不学说话习惯）"],
    ]
    stat = culture.stats()
    rows.extend([
        ["学习运行统计", "尝试 {}，成功 {}，跳过 {}，失败 {}".format(
            stat["attempts"], stat["success"], stat["skipped"], stat["errors"])],
        ["最近学习状态", (stat["last"] + "（" + str(stat["last_scope"]) + "）")
         if stat["last"] else "尚未运行"],
        ["内存中待学习", str(stat["buffered"]) + " 条 / " + str(stat["scopes"]) + " 个会话"],
    ])
    lists = []
    for scope in culture.all_scopes()[-4:]:
        it = culture.items(scope)
        items = []
        for x in (it["expressions"] or [])[:4]:
            items.append("习惯 · " + str(x.get("text")))
        for x in (it["slang"] or [])[:6]:
            items.append("黑话 · " + str(x.get("word")) + " = " + str(x.get("meaning") or "?"))
        items.append("（攒着 {} 条没学，累计看过 {} 条）".format(it["buffered"], it["seen"]))
        lists.append([scope, items])
    return {"rows": rows, "lists": lists}


scheduler.every(1800, _tick, name="表达黑话学习")
logger.info("群内表达/黑话学习已挂载（每 30 分钟检查一次该不该学）")
