"""读网页：丢个链接过来，它读完给你说重点。

    总结 https://example.com/xxx
    看看这个 https://...
    https://...            （直接发链接也行）

免 API Key：自己抓 HTML 剥标签，再交给 DeepSeek 总结。
"""
import re

from nonebot.log import logger

from core import usage, webread
from core.feature import ORDER_ACTION, Setting, feature

_PREFIX = re.compile(r"^(?:总结|看看|读一下|读读|分析|讲一下|说的是啥)\s*[:：,]?\s*", re.S)


def _looks_like_link(event) -> bool:
    t = event.get_plaintext().strip()
    if not webread.find_url(t):
        return False
    # 裸链接，或者「总结/看看 + 链接」都算
    return bool(_PREFIX.match(t)) or t.rstrip().startswith("http")


FEATURE = feature(
    "web",
    title="网页摘要",
    order=ORDER_ACTION,
    help="发链接给它，读完说重点",
    settings=[
        Setting("ENABLED", "bool", True, "开启网页摘要", env="WEB_SUMMARY_ENABLED"),
        Setting("CHARS", "number", 400, "摘要长度上限（字）", env="WEB_SUMMARY_CHARS"),
    ],
    enabled=lambda: FEATURE.setting("ENABLED"),
    guard=_looks_like_link,        # 没有 patterns，判定完全交给 guard
)


@FEATURE.on_message
async def handle(ctx) -> None:
    url = webread.find_url(ctx.text)
    if not url:
        await ctx.finish("没找到链接～发我一条 http 开头的网址就行。")
    if usage.over_budget():
        await ctx.finish("📖 今天模型额度用完了，网页摘要先歇一会（正经聊天不受影响）。\n"
                         "想恢复就把 .env 里的 DAILY_TOKEN_BUDGET 调大或设成 0。")
    logger.info("读网页: {}", url)
    await ctx.send("📖 正在读这个页面…")
    await ctx.send(await webread.summarize(url))
