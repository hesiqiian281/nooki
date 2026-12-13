"""找表情（以图搜图，规范 H）。

用法：
    发一张图 + 一句「找找这个表情」（或者「找表情」「相似表情」）
    引用一张图回「找表情」
    → 用感知哈希（core/memes.py 的 dHash + 亮度）在本地图库里找最像的 3~5 张发回来

实现要点：
- 哈希缓存放 `data/meme_hash.json`，key 是「路径 + 修改时间」，图被换过会自动重算；
  算 269 张图实测 0.3 秒、命中缓存 0.01 秒，所以放在线程里算（别卡住别人的消息）。
- ⚠️ **绝不**把用户发的图或图库里的图塞给视觉模型：表情包相似度用哈希就够，
  送进模型纯属烧 token（规范里点名了）。
- 一张都不像就直说，不硬发；图库为空也给一句人话，而不是报错。
"""
import asyncio
import re
from pathlib import Path

from nonebot.log import logger

from core import files, images, memes
from core.feature import ORDER_ACTION, Setting, feature

# 「找表情」的几种说法。**别写太宽**：认领了就会 stop_propagation，
# 把「找图 xxx」（那是 pic_cmd 的搜图）之类的正常指令吃掉。
_FIND = re.compile(
    r"^(?:帮我|给我)?(?:找|搜|查)(?:一下|一找|个|张)?(?:这个|这张|这)?"
    r"(?:(?:相似|类似|差不多|像)的?)?(?:表情|表情包)$"
)
_FIND2 = re.compile(r"^(?:找找|搜搜)(?:这个|这张|这)?(?:表情|表情包)$")
_FIND3 = re.compile(r"^(?:以图搜图|相似表情|类似表情)$")
_STATS = re.compile(r"^(?:图库统计|表情统计|图库情况)$")


def match(text: str):
    t = (text or "").strip()
    if not t:
        return None
    if _STATS.match(t):
        return "stats"
    if _FIND.match(t) or _FIND2.match(t) or _FIND3.match(t):
        return "find"
    return None


FEATURE = feature(
    "memefind",
    title="找表情",
    order=ORDER_ACTION,
    help="找表情（发图或引用图 + 「找表情」）/ 图库统计",
    guard=lambda event: match(event.get_plaintext()) is not None,
    settings=[
        Setting("COUNT", "number", 3, "最多发几张（3~5 比较合适）"),
        Setting("MAX_DIST", "number", memes.MAX_DISTANCE, "像不像的阈值，越小越严"),
        Setting("CACHE", "text", "", "哈希缓存路径（留空=data/meme_hash.json）"),
    ],
)


def _cache_file():
    """缓存路径：设置里留空就用 core/memes.py 的默认值（data/meme_hash.json）。"""
    raw = str(FEATURE.setting("CACHE") or "").strip()
    return raw or None


def _count() -> int:
    try:
        return max(1, int(FEATURE.setting("COUNT")))
    except Exception:  # noqa: BLE001
        return 3


def _max_dist() -> int:
    try:
        return max(0, int(FEATURE.setting("MAX_DIST")))
    except Exception:  # noqa: BLE001
        return memes.MAX_DISTANCE


async def _user_image(ctx) -> bytes | None:
    """按「本条消息 -> 引用的那条消息 -> 刚发过来的附件缓存」顺序捞一张能用的图。"""
    for seg in ctx.event.message:
        if getattr(seg, "type", "") == "image":
            try:
                return await images.segment_to_bytes(dict(seg.data))
            except Exception as e:  # noqa: BLE001
                logger.warning("找表情：取本条消息里的图失败: {}", e)
    reply = getattr(ctx.event, "reply", None)
    mid = getattr(reply, "message_id", None) if reply is not None else None
    if mid:
        try:
            info = dict(await ctx.bot.call_api("get_msg", message_id=mid) or {})
            for seg in files.as_segments(info.get("message")):
                if getattr(seg, "type", "") == "image":
                    return await images.segment_to_bytes(dict(seg.data))
        except Exception as e:  # noqa: BLE001
            logger.warning("找表情：从引用的消息里取图失败: {}", e)
    # 兜底：QQ 有时把图和文字拆成两条消息发，附件短缓存里可能还留着
    for it in reversed(files.recent(ctx.key)):
        p = Path(str(it.get("path") or ""))
        if it.get("kind") == "image" and p.is_file():
            return p.read_bytes()
    return None


@FEATURE.on_state
def snapshot() -> dict:
    index = memes.load()
    info = memes.hash_cache_info(_cache_file())
    rows = [
        ["图库", str(len(index)) + " 个标签 / " + str(memes.total()) + " 张图"],
        ["哈希缓存", str(info["entries"]) + " 条（" + str(info["bytes"] // 1024) + " KB）"],
        ["缓存文件", info["file"]],
        ["阈值", "距离 ≤ " + str(_max_dist()) + " 才算像（越小越严）"],
        ["最多发", str(_count()) + " 张"],
    ]
    lists = []
    if index:
        lists.append(["标签", [t + "（" + str(len(v)) + " 张）" for t, v in sorted(index.items())]])
    return {"rows": rows, "lists": lists}


def _stats_text() -> str:
    index = memes.load()
    info = memes.hash_cache_info(_cache_file())
    if not index:
        return ("📚 图库还是空的。\n"
                "把表情包按「标签/图片」放进 stickers/ 目录，或者在 .env 的 MEME_DIRS 里配目录。")
    lines = ["📚 表情图库（" + str(len(index)) + " 个标签 / " + str(memes.total()) + " 张图）："]
    lines.append("、".join(t + "(" + str(len(v)) + ")" for t, v in sorted(index.items())))
    lines.append("")
    lines.append("🔍 哈希缓存：" + str(info["entries"]) + " 条（" + str(info["bytes"] // 1024) + " KB）")
    lines.append("用法：把图发给我 + 一句「找找这个表情」，或者引用一张图回「找表情」。")
    return "\n".join(lines)


@FEATURE.on_message
async def handle(ctx) -> None:
    if match(ctx.text) == "stats":
        await ctx.finish(_stats_text())

    raw = await _user_image(ctx)
    if not raw:
        await ctx.finish("📷 得先有图我才能找呀：\n"
                         "· 把图发给我，配上「找找这个表情」\n"
                         "· 或者引用那张图，回一句「找表情」")

    # 算哈希 / 比图库都是纯 CPU 活，丢线程里做 —— 269 张首次算要 0.3 秒左右，
    # 直接在事件循环里做会把别人的消息一起卡住
    sig = await asyncio.to_thread(memes.signature_from_bytes, raw)
    if sig is None:
        await ctx.finish("😵 这张图我读不出来（格式怪或者图坏了），换一张试试？")

    hits = await asyncio.to_thread(memes.find_similar, sig, _count(), _max_dist(), _cache_file())
    if not hits:
        if memes.total() == 0:
            await ctx.finish("😅 图库里还没有图，我没法比。\n" + _stats_text())
        await ctx.finish("🤔 图库里没找到像的（一共 " + str(memes.total()) + " 张，阈值 "
                         + str(_max_dist()) + "）。\n换个清楚点的表情，或者发「图库统计」看看都有啥。")

    logger.info("找表情：命中 {} 张，最近的距离 {}（图库共 {} 张）",
                len(hits), hits[0][0], memes.total())
    await ctx.send("🔍 图库里最像的 " + str(len(hits)) + " 张：")
    for i, (dist, path) in enumerate(hits):
        # 只给第一张加说明，后面几张让图自己说话（每张都带字太吵）
        await ctx.send_image(path, ("最像的是这张（差 " + str(dist) + "）") if i == 0 else "")
