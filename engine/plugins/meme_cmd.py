"""表情包指令插件。

- 发个表情 / 来张表情 / 表情        -> 随机一张
- 表情 开心 / 发个开心的表情         -> 按标签挑
- 表情列表                          -> 列出所有标签和数量
"""
import re

from nonebot.log import logger

from core import memes
from core.feature import ORDER_ACTION, Setting, feature

_RANDOM_WORDS = {
    "发个表情", "来张表情", "来一个表情", "来个表情", "发张表情", "随机表情",
    "发个表情包", "来个表情包", "表情", "表情包", "斗图", "来斗图",
}
_LIST_WORDS = {"表情列表", "表情包列表", "有哪些表情", "表情有哪些", "看表情"}

_PREFIX_RE = re.compile(r"^(?:表情|表情包)\s*(\S+)$")
_SUFFIX_RE = re.compile(r"^(?:发|来|整|搞)(?:个|张|一张)?(.+?)(?:的)?(?:表情|表情包)$")
_HELP_RE = re.compile(r"^(表情|表情包)(帮助|怎么用)$")


def match(text: str):
    """返回 (动作, 参数) 或 None。"""
    t = (text or "").strip()
    if not t:
        return None
    if t in _LIST_WORDS:
        return ("list", None)
    if t in _RANDOM_WORDS:
        return ("random", None)
    m = _PREFIX_RE.match(t)
    if m and m.group(1) not in _LIST_WORDS:
        return ("tag", m.group(1).strip())
    m = _SUFFIX_RE.match(t)
    if m and m.group(1).strip() and m.group(1).strip() not in ("个", "张"):
        return ("tag", m.group(1).strip())
    return None


FEATURE = feature(
    "meme",
    title="表情包",
    order=ORDER_ACTION,
    help="发个表情 / 表情 开心 / 表情列表",
    settings=[
        Setting("MAX_PER_REPLY", "number", 1, "一条回复最多发几张", env="MEME_MAX_PER_REPLY"),
        Setting("DIRS", "text", "", "图库目录（; 分隔，留空自动扫描）", env="MEME_DIRS"),
    ],
    guard=lambda event: match(event.get_plaintext()) is not None,
)


@FEATURE.on_state
def snapshot() -> dict:
    index = memes.load()
    lists = []
    if index:
        lists.append(["标签", [t + "（" + str(len(v)) + " 张）" for t, v in sorted(index.items())]])
    return {
        "rows": [["图库", str(len(index)) + " 个标签 / " + str(memes.total()) + " 张图"]],
        "lists": lists,
    }


@FEATURE.on_message
async def handle(ctx) -> None:
    action, arg = match(ctx.text) or (None, None)

    if action == "list":
        index = memes.load()
        if not index:
            await ctx.finish("😅 图库里还没图，把表情包按「标签/图片」放进 stickers/ 目录就行。")
        lines = ["📚 表情包图库（共 " + str(memes.total()) + " 张）："]
        lines.append("、".join(t + "(" + str(len(v)) + ")" for t, v in sorted(index.items())))
        lines.append("用法：发「表情 标签」，或者直接说「发个表情」随机来一张。")
        await ctx.finish("\n".join(lines))

    tag = arg if action == "tag" else None
    path = memes.pick(tag)
    if not path:
        await ctx.finish("😅 图库里没找到合适的表情，先放点图进去吧。")

    resolved = memes.resolve_tag(tag) if tag else None
    if tag and not resolved:
        logger.info("标签 {} 没匹配到，随机发了一张", tag)
    await ctx.send_sticker(path)
