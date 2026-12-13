"""搜图：从网上找一张图发出来（Bing 图片搜索，免 key）。

    搜图 猫
    来张猫的图
    找张图 风景
"""
import re

from nonebot.adapters.onebot.v11 import Message, MessageSegment
from nonebot.log import logger

from core import chatlog, pics
from core.feature import ORDER_ACTION, Setting, feature

_CMD = re.compile(r"^(?:搜图|搜图片|找图|找张图|来张图|来一张图|给我来一张|来张)\s*[:：,]?\s*(.+)$", re.S)
_SUFFIX = re.compile(r"^(?:来|给我来|找)\s*(?:一)?张\s*(.+?)\s*的(?:图片|照片|图)$")


def _short_enough(event) -> bool:
    return len(event.get_plaintext().strip()) <= 60


FEATURE = feature(
    "pic",
    title="搜图",
    order=ORDER_ACTION,
    help="搜图 猫",
    patterns=[_CMD, _SUFFIX],
    settings=[Setting("ENABLED", "bool", True, "开启搜图", env="PIC_SEARCH_ENABLED")],
    enabled=lambda: FEATURE.setting("ENABLED"),
    guard=_short_enough,
)


@FEATURE.on_message
async def handle(ctx) -> None:
    m = _CMD.search(ctx.text) or _SUFFIX.search(ctx.text)
    kw = (m.group(1) if m else "").strip()
    kw = re.sub(r"\s*的(?:图片|照片|图)$", "", kw).strip()
    if not kw or kw in {"图", "图片", "照片"}:
        await ctx.finish("想找什么图？比如「搜图 猫」")
    await ctx.send("🔍 找找「" + kw + "」…")
    results = await pics.search(kw, count=5)
    if not results:
        await ctx.finish("😅 没搜到，换个关键词试试？")
    url, _ = results[0]
    try:
        await ctx.bot.send(ctx.event, Message(MessageSegment.image(file=url)))
    except Exception as e:  # noqa: BLE001
        logger.warning("发图失败 {}: {}", url[:60], e)
        await ctx.finish("😵 图找到了但发不出去：" + str(e)[:80])
    # 搜图由命令功能接管，不经过聊天插件；把实际成功发出的图记到同一
    # 条历史线，后续引用追问才知道这张图是自己发出的。
    try:
        sender = getattr(ctx.event, "sender", None)
        name = str(getattr(sender, "card", "") or getattr(sender, "nickname", "")
                   or ctx.user_id) if ctx.is_group else ""
        chatlog.append(ctx.hist_key, "user", ctx.text, name=name, kind="pic", defer=True)
        chatlog.append(ctx.hist_key, "assistant",
                       "（按请求发出了一张与「" + kw + "」相关的图片）",
                       kind="pic", defer=True)
    except Exception as e:  # noqa: BLE001
        logger.warning("搜图已发出，但写入对话记录失败: {}", e)
