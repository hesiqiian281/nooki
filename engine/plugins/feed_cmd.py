"""订阅推送 —— 订阅一个网页 / RSS，它更新了她主动说一声。

    订阅 https://example.com/blog
    订阅列表 / 取消订阅 关键词 / 检查订阅

为什么做成「你订阅、我盯着」而不是让模型自己去搜：模型没有「记住上次看到哪儿」
的能力，每次问都是新的一次搜索，用户会收到一堆重复内容。
这里存的是**内容指纹**（`core.feed`），只有真的变了才说话。

⚠️ 这个功能**会主动发消息**（定时器里发的，没有 event），所以：
  · 只在用户自己订阅过的会话里发，群聊也是他自己订的，不主动扩散
  · 每个订阅最多 1 条推送/次，检查间隔默认 30 分钟（可在控制台改）
  · 单个 URL 连续 3 次抓不到就停用并告知 —— 死链不会自己好，一直重试只是打扰
"""
import asyncio
import re
import time

from nonebot import get_bots
from nonebot.log import logger

from core import feed, scheduler, send
from core.feature import ORDER_COMMAND, Setting, feature

_ADD = re.compile(r"^订阅\s*[:：,]?\s*(https?://\S*|www\.\S*)", re.I)
_LIST = re.compile(r"^(?:订阅列表|我的订阅|看订阅|订阅了什么)$")
_DEL = re.compile(r"^(?:取消订阅|删除订阅|退订|不订了)\s*[:：,]?\s*(.*)$", re.S)
_CHECK = re.compile(r"^(?:检查订阅|马上检查订阅|立即检查订阅|刷新订阅)$")

HELP = (
    "📡 订阅推送用法：\n"
    "· 订阅 https://example.com/blog（普通网页、RSS、Atom 都行）\n"
    "· 订阅列表\n"
    "· 取消订阅 关键词\n"
    "· 检查订阅（不想等的话立刻抓一次）"
)


def _claims(event) -> bool:
    """认领判定。

    `订阅 xxx` 必须确认 xxx **真的是链接**才认领 —— 不然「订阅列表」「订阅一下」
    甚至「订阅这个频道」都会被吃掉，而功能一旦认领就 stop_propagation，
    闲聊兜底再也接不到（速记/收藏那次踩过同款坑）。
    """
    text = (event.get_plaintext() or "").strip()
    if _LIST.match(text) or _CHECK.match(text) or _DEL.match(text):
        return True
    m = _ADD.match(text)
    return bool(m and feed.clean_url(m.group(1)))


FEATURE = feature(
    "feed",
    title="订阅推送",
    order=ORDER_COMMAND,
    help="订阅 https://xxx / 订阅列表 / 取消订阅 关键词",
    patterns=[_ADD, _LIST, _DEL, _CHECK],
    guard=_claims,
    settings=[
        Setting("INTERVAL", "number", 1800, "检查间隔（秒，默认半小时）",
                runtime_key="feed_interval"),
        Setting("MAX", "number", 20, "每个会话最多订阅几个", runtime_key="feed_max"),
        Setting("SNIPPET", "number", 120, "推送里带正文前多少字", runtime_key="feed_chars"),
        Setting("ENABLED", "bool", True, "定时检查开关", runtime_key="feed_on"),
    ],
    prompt_order=27,
    prompt_when=("订阅", "rss", "订阅更新"),
    prompt=(
        "【订阅推送】\n"
        "- 对方说「帮我盯着这个页面/RSS」时，让他发「订阅 链接」，你自己**不要**去抓网页。\n"
        "- 系统推送「📡 xxx 更新了」时，那就是真的更新了，可以顺着聊两句，别重复贴一遍全文。"
    ),
)


def _max_items() -> int:
    return int(FEATURE.setting("MAX") or feed.MAX_PER_SCOPE)


def _snippet_chars() -> int:
    return int(FEATURE.setting("SNIPPET") or feed.SNIPPET_DEFAULT)


async def _send_scope(scope: str, text: str) -> None:
    """主动往一个会话发（定时器里没有 event 可用）。"""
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
        logger.warning("订阅推送发送失败 {}: {}", scope, e)


def render_list(scope: str) -> str:
    mine = feed.items(scope)
    if not mine:
        return "📡 这个会话还没订阅任何东西。\n" + HELP
    lines = ["📡 这里订了 " + str(len(mine)) + " 个："]
    lines += ["· " + feed.describe(it) + "\n  " + (it.get("url") or "") for it in mine]
    lines.append("")
    lines.append("取消：发「取消订阅 关键词」")
    return "\n".join(lines)


def _push_text(item: dict, res: dict) -> str:
    name = res.get("title") or item.get("title") or item.get("url") or "订阅"
    body = feed.snippet(res.get("text") or "", _snippet_chars())
    lines = ["📡 《" + name + "》更新了", ""]
    if body:
        lines += [body, ""]
    lines.append(res.get("url") or item.get("url") or "")
    return "\n".join(lines)


async def check_all(scope: str = "", *, manual: bool = False) -> dict:
    """把所有（或某个会话的）订阅抓一遍。

    `manual=True` 是用户当场发的「检查订阅」，此时**不受间隔限制**，
    失败也不用等下一轮再报 —— 他就是想知道现在到底行不行。
    """
    picked = [i for i in feed.active_items() if not scope or i.get("scope") == scope]
    out = {"checked": 0, "changed": 0, "failed": 0, "disabled": 0, "first": 0}
    for it in picked:
        out["checked"] += 1
        try:
            res = await feed.fetch(it.get("url") or "", timeout=feed.TIMEOUT,
                                   max_bytes=feed.MAX_BYTES)
        except feed.FeedError as e:
            out["failed"] += 1
            disabled = feed.record_fail(it)
            logger.warning("订阅抓取失败 {}（第 {} 次）: {}",
                           it.get("url"), it.get("fail_count"), e)
            if disabled:
                out["disabled"] += 1
                await _send_scope(
                    it.get("scope") or "",
                    "⚠️ 订阅《" + (it.get("title") or it.get("url") or "?")
                    + "》连续 " + str(feed.FAIL_LIMIT) + " 次抓不到（" + str(e)[:60]
                    + "），已经自动停用。\n想再试：发「订阅 " + (it.get("url") or "") + "」。")
            elif manual:
                await _send_scope(it.get("scope") or "",
                                  "😵 这次没抓到《" + (it.get("title") or it.get("url") or "?")
                                  + "》：" + str(e)[:80]
                                  + "（已失败 " + str(it.get("fail_count")) + "/"
                                  + str(feed.FAIL_LIMIT) + " 次，连续失败会自动停用）")
            await asyncio.sleep(1)          # 出错更别连打，给对方站点喘息
            continue

        r = feed.apply_check(it, res.get("title") or "", res.get("hash") or "")
        if r["changed"]:
            out["changed"] += 1
            await _send_scope(it.get("scope") or "", _push_text(it, res))
            logger.info("订阅有更新 -> 已推送 [{}] {}", it.get("scope"), it.get("url"))
        elif r["first"]:
            # 第一次只是记基准，**不逐条发消息** —— 一口气订 20 个的话
            # 「已记下基准」这种提示会刷屏 20 条；最后汇总成一句（见 handle）
            out["first"] += 1
        await asyncio.sleep(0.5)            # 礼貌间隔：别把对方站点当 DDoS 打
    return out


@FEATURE.on_message
async def handle(ctx) -> None:
    text = ctx.text
    scope = ctx.key

    if _LIST.match(text):
        await ctx.finish(render_list(scope))

    if _CHECK.match(text):
        if not feed.items(scope):
            await ctx.finish("📡 还没订阅任何东西。\n" + HELP)
        await ctx.send("📡 现在去抓一遍，稍等……")
        r = await check_all(scope, manual=True)
        await ctx.finish("检查完了：看了 " + str(r["checked"]) + " 个，"
                         + str(r["changed"]) + " 个有更新，"
                         + str(r["first"]) + " 个是第一次抓（已记下基准），"
                         + str(r["failed"]) + " 个抓不到。")

    m = _DEL.match(text)
    if m:
        kw = (m.group(1) or "").strip()
        if not kw:
            await ctx.finish("取消哪个？发「取消订阅 关键词」。\n" + render_list(scope))
        n = feed.remove(scope, kw)
        if n:
            await ctx.finish("🗑 取消 " + str(n) + " 个订阅。\n" + render_list(scope))
        await ctx.finish("没找到匹配的订阅。\n" + render_list(scope))

    m = _ADD.match(text)
    if m:
        url = feed.clean_url(m.group(1))
        if not url:
            await ctx.finish("这不像一个链接：`" + (m.group(1) or "")[:60] + "`")
        try:
            await feed.validate_url(url)
        except feed.FeedError as e:
            await ctx.finish("📡 这个地址不能订阅：" + str(e)[:80])
        item = feed.add(scope, url, max_items=_max_items())
        if item is None:
            await ctx.finish("📡 这个会话最多订 " + str(_max_items())
                             + " 个，先取消几个再订吧。\n" + render_list(scope))
        await ctx.finish("✅ 订阅好了：" + url
                         + "\n我先抓一次记住当前内容，之后变了才提醒你。"
                         + "\n（现在想立刻抓就发「检查订阅」）")


@FEATURE.on_state
def snapshot() -> dict:
    allitems = feed.items()
    off = [i for i in allitems if not i.get("active", True)]
    rows = [["订阅总数", str(len(allitems)) + " 个"],
            ["覆盖会话", str(len(feed.stats())) + " 个"],
            ["已停用", str(len(off)) + " 个（连续抓不到）"]]
    lists = []
    if allitems:
        lists.append(["订阅列表（前 30 个）",
                      [feed.describe(i) + "　— " + str(i.get("scope") or "")
                       + "　" + (i.get("url") or "") for i in allitems[:30]]])
    return {"rows": rows, "lists": lists}


# --------------------------------------------------------------------------
# 定时检查
# --------------------------------------------------------------------------
_last_run = 0.0


def _interval() -> float:
    # 起码 1 分钟：把间隔调到 0 会变成「不停抓」，那是给自己和被订阅站点找麻烦
    return max(60.0, float(FEATURE.setting("INTERVAL") or 1800))


async def tick() -> None:
    global _last_run
    if not FEATURE.setting("ENABLED"):
        return
    now = time.time()
    if now - _last_run < _interval():
        return
    _last_run = now
    try:
        await check_all()
    finally:
        _last_run = time.time()


# 每 60 秒看一眼「到点没有」：scheduler.every 的秒数是注册时定死的，
# 而间隔是用户在控制台调的 —— 用固定心跳 + 自己判到期，改了立刻生效，不用重启。
scheduler.every(60, tick, delay=90, name="订阅推送检查")
