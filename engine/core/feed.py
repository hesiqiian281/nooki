"""订阅推送 —— 盯着一个网页 / RSS，内容变了就主动说一声。

    订阅 https://example.com/blog
    订阅列表 / 取消订阅 关键词

存 data/feed.json：

    {"items": [{"id": "f_xxx", "scope": "private:123", "url": "...",
                "title": "...", "last_hash": "...", "last_check": 0.0,
                "last_change": 0.0, "fail_count": 0, "active": true}]}

**为什么这个功能里「判断内容变没变」必须写成纯函数**：真正的抓取要联网，
测试里不能跑；而这里出错的形式很隐蔽 —— 比如把导航栏的「登录/注册」也算进正文，
页面每个请求都被判成「变了」，用户就会被同一个订阅每小时轰炸一次。
把 `plain_text / content_of / content_hash / apply_check` 抽成纯函数，
拿离线样本就能把「同内容不同空白 = 没变」「404 壳子不算更新」钉死。

**防呆清单**（规范 F 点名）：
  · 超时 10 秒（`TIMEOUT`）—— 慢站点不能拖住整个检查循环
  · 单次响应超过 2MB 直接放弃（`MAX_BYTES`）—— 别把内存和带宽喂给一个大文件
  · 连续失败 3 次自动停用（`FAIL_LIMIT`）—— 免得对着一个死链每半小时抓一次
  · 每会话最多 20 个订阅（`MAX_PER_SCOPE`）
  · 4xx/5xx 直接算失败（`raise_for_status`），正文短于 60 字也算失败 ——
    这两条一起挡住「把 404 页面当成更新推给用户」
"""
import hashlib
import html as html_mod
import re
import time
import uuid
import asyncio
from urllib.parse import urljoin

try:
    from defusedxml import ElementTree as ET
    _SAFE_XML = True
except ImportError:  # 部署尚未重装依赖时仍能启动；下方会拒绝 DTD/实体输入
    import xml.etree.ElementTree as ET
    _SAFE_XML = False

import httpx
from nonebot.log import logger

from . import config, jsonstore
from .webread import check_public_url

FILE = config.DATA_DIR / "feed.json"
_cache: dict | None = None

MAX_PER_SCOPE = 20
TIMEOUT = 10.0
MAX_BYTES = 2 * 1024 * 1024
FAIL_LIMIT = 3
MIN_TEXT = 60              # 正文短于这个长度就当成「没抓到内容」（软 404 / 登录墙）
SNIPPET_DEFAULT = 120
MAX_TEXT = 20000           # 只 hash 前 2 万字：超长页面尾部通常是评论/推荐位，噪声大

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")

_SCRIPT = re.compile(r"<(script|style|noscript|svg)[^>]*>.*?</\1>", re.S | re.I)
_TAG = re.compile(r"<[^>]+>")
_TITLE = re.compile(r"<title[^>]*>(.*?)</title>", re.S | re.I)
_CHARSET = re.compile(rb'charset\s*=\s*["\']?([\w-]+)', re.I)
_WS = re.compile(r"\s+")


class FeedError(Exception):
    """抓取/解析失败（都归到「这次失败」里，交给 fail_count 计数）。"""


class TooLarge(FeedError):
    """响应超过 MAX_BYTES —— 单独一个类型，方便日志里一眼看出来是谁太大。"""


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    items = _cache.get("items")
    _cache["items"] = items if isinstance(items, list) else []
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("订阅保存失败: {}", e)


def reload() -> None:
    global _cache
    _cache = None


# --------------------------------------------------------------------------
# 纯函数：URL / 正文 / 指纹
# --------------------------------------------------------------------------
def clean_url(text: str) -> str:
    """把用户粘过来的链接收拾干净；不像链接就返回空串。

    要处理的是 QQ 里复制粘贴的真实形态：两边带引号、末尾跟着中文标点、
    或者只写了 www.xxx.com（补 https://）。不像链接必须返回空串 ——
    「订阅列表」这种指令词不能被当成 URL 存进去。
    """
    u = (text or "").strip().strip("<>《》「」\"'“”")
    u = u.rstrip("，,。.；;、）)】]》>")
    if u.lower().startswith("www."):
        u = "https://" + u
    if not u.lower().startswith(("http://", "https://")):
        return ""
    if len(u) < 12 or " " in u:      # 太短 / 中间有空格 -> 不是链接
        return ""
    return u[:500]


async def validate_url(url: str) -> None:
    """在保存订阅前先验证地址，避免把必然失败的内网链接写进状态。"""
    try:
        await check_public_url(url)
    except ValueError as e:
        raise FeedError(str(e)) from e


def _decode(raw: bytes, enc: str = "") -> str:
    """按响应头 → HTML 里的 meta → utf-8 的顺序解码。

    为什么要三级：国内不少站点只声明在 `<meta charset=gbk>` 里，响应头是空的，
    直接 utf-8 解出来全是乱码 —— 乱码也会变（不同请求长度不同），
    于是「内容变了」被误触发。
    """
    enc = (enc or "").strip()
    if not enc:
        m = _CHARSET.search(raw[:4096])
        enc = m.group(1).decode("ascii", "ignore") if m else "utf-8"
    try:
        return raw.decode(enc, errors="replace")
    except LookupError:
        return raw.decode("utf-8", errors="replace")


def plain_text(raw: str) -> str:
    """HTML -> 纯文本（去脚本、去标签、还原实体、压空白）。"""
    body = _SCRIPT.sub(" ", raw or "")
    body = _TAG.sub(" ", body)
    body = html_mod.unescape(body)
    return _WS.sub(" ", body).strip()


def page_title(raw: str) -> str:
    m = _TITLE.search(raw or "")
    if not m:
        return ""
    return html_mod.unescape(_TAG.sub("", m.group(1))).strip()[:120]


def looks_like_feed(raw: str) -> bool:
    """是不是 RSS/Atom/RDF。

    只看开头 2000 字：有些网页正文里会贴一段 XML 示例，整篇搜索会误判成 feed。
    """
    head = (raw or "")[:2000].lower()
    return ("<rss" in head) or ("<feed" in head) or ("<rdf:rdf" in head)


def _tag_name(el) -> str:
    """去掉 `{namespace}` 前缀，RSS/Atom/RDF 的标签名才比得动。"""
    t = getattr(el, "tag", "") or ""
    return t.split("}", 1)[-1].lower()


def feed_entries(raw: str) -> list:
    """解析 RSS/Atom，返回 [{"title","link","summary"}]（解析不了就空列表）。"""
    source = (raw or "").strip()
    # 即使旧环境还没装 defusedxml，也先挡住最危险的实体声明；正常部署会
    # 通过 requirements.txt 安装 defusedxml，继续使用安全解析器。
    lowered = source[:4096].lower()
    if "<!doctype" in lowered or "<!entity" in lowered:
        return []
    try:
        root = ET.fromstring(source)
    except ET.ParseError:
        return []
    out = []
    for el in root.iter():
        if _tag_name(el) not in ("item", "entry"):
            continue
        title, link, summary = "", "", ""
        for child in el:
            name = _tag_name(child)
            if name == "title" and not title:
                title = _WS.sub(" ", "".join(child.itertext())).strip()
            elif name == "link" and not link:
                # Atom 用 <link href="...">，RSS 用 <link>文本</link>
                link = (child.get("href") or "").strip() or \
                    _WS.sub(" ", "".join(child.itertext())).strip()
            elif name in ("description", "summary", "content") and not summary:
                summary = plain_text("".join(child.itertext()))[:400]
        if title or link:
            out.append({"title": title[:200], "link": link[:500], "summary": summary})
    return out


def feed_title(raw: str) -> str:
    source = (raw or "").strip()
    lowered = source[:4096].lower()
    if "<!doctype" in lowered or "<!entity" in lowered:
        return ""
    try:
        root = ET.fromstring(source)
    except ET.ParseError:
        return ""
    for el in root.iter():
        if _tag_name(el) == "title":
            return _WS.sub(" ", "".join(el.itertext())).strip()[:120]
    return ""


def content_of(raw: str) -> tuple:
    """从一份响应里提出 (标题, 用来算指纹的正文, 条目列表)。

    feed 的正文用**条目标题的拼串**：feed 页面本身每个小时带的时间戳都在变，
    拿整份 XML 算 hash 会「永远在更新」。条目标题变了才是真的更新。
    普通网页用剥完标签的正文。
    """
    if looks_like_feed(raw):
        entries = feed_entries(raw)
        text = "\n".join((e["title"] or e["link"]) for e in entries)
        return feed_title(raw), text[:MAX_TEXT], entries
    return page_title(raw), plain_text(raw)[:MAX_TEXT], []


def content_hash(text: str) -> str:
    """内容指纹。

    先压缩空白：页面里一个换行/缩进的差别不该算「更新」，
    否则带随机广告位的页面每次都会误报。
    """
    norm = _WS.sub(" ", (text or "")).strip()
    return hashlib.sha256(norm.encode("utf-8", "replace")).hexdigest()[:16]


def snippet(text: str, chars: int = SNIPPET_DEFAULT) -> str:
    """推送里带的那一小段（默认前 120 字）。"""
    norm = _WS.sub(" ", (text or "")).strip()
    n = max(20, int(chars or SNIPPET_DEFAULT))
    return norm[:n]


def should_accept(title: str, text: str, entries: list) -> bool:
    """这份内容值不值得当「一次成功的抓取」。

    feed 有条目就算成功（有的 feed 标题很长但正文是空的）；
    普通网页必须有 MIN_TEXT 以上的正文 —— 只有导航栏的登录墙/软 404 页
    通常就几十个字，放行的话第一次抓就把 last_hash 记成那个壳子，
    下一次真内容出现时用户会收到一条莫名其妙的「更新了」。
    """
    if entries:
        return True
    return len(_WS.sub(" ", text or "").strip()) >= MIN_TEXT


# --------------------------------------------------------------------------
# 纯函数：状态流转（增删查 + 变没变 + 失败计数）
# --------------------------------------------------------------------------
def add(scope: str, url: str, title: str = "", now: float | None = None,
        max_items: int = MAX_PER_SCOPE) -> dict | None:
    """加一个订阅。URL 不合法 / 超出上限返回 None。

    同一个会话里重复订阅同一个 URL 就地更新（不新增），
    不然「订阅一遍又一遍」会攒出一堆同样的条目、每次检查都抓好几遍同一个站。
    """
    u = clean_url(url)
    if not u:
        return None
    now = float(now if now is not None else time.time())
    data = _load()
    for it in data["items"]:
        if it.get("scope") == scope and it.get("url") == u:
            it["active"] = True
            it["fail_count"] = 0
            if title:
                it["title"] = title[:120]
            _save()
            logger.info("订阅已存在，重新启用 [{}] {}", scope, u)
            return it
    mine = [i for i in data["items"] if i.get("scope") == scope]
    if len(mine) >= max(1, int(max_items)):
        return None
    item = {"id": "f_" + uuid.uuid4().hex[:10], "scope": scope, "url": u,
            "title": (title or "")[:120], "last_hash": "", "last_check": 0.0,
            "last_change": 0.0, "fail_count": 0, "active": True, "created": now}
    data["items"].append(item)
    _save()
    logger.info("订阅 +1 [{}] {}", scope, u)
    return item


def items(scope: str = "") -> list:
    """某个会话的订阅（scope 为空 = 全部），按创建时间排。"""
    out = [i for i in _load()["items"] if not scope or i.get("scope") == scope]
    out.sort(key=lambda i: i.get("created") or 0)
    return out


def active_items() -> list:
    """还需要检查的订阅（被自动停用的不再抓，避免无谓的请求）。"""
    return [i for i in _load()["items"] if i.get("active", True)]


def get(scope: str, keyword: str) -> dict | None:
    """按 URL / 标题的关键词找。"""
    kw = (keyword or "").strip().lower()
    if not kw:
        return None
    for it in items(scope):
        if kw in (it.get("url") or "").lower() or kw in (it.get("title") or "").lower():
            return it
    return None


def remove(scope: str, keyword: str = "") -> int:
    kw = (keyword or "").strip().lower()
    data = _load()
    keep, n = [], 0
    for it in data["items"]:
        if it.get("scope") != scope:
            keep.append(it)
            continue
        if not kw or kw in (it.get("url") or "").lower() or kw in (it.get("title") or "").lower():
            n += 1
            continue
        keep.append(it)
    data["items"] = keep
    if n:
        _save()
        logger.info("订阅 -{} [{}] {}", n, scope, keyword or "全部")
    return n


def delete(item_id: str) -> int:
    """按 id 删一个（控制台列表用）。"""
    if not item_id:
        return 0
    data = _load()
    before = len(data["items"])
    data["items"] = [i for i in data["items"] if i.get("id") != item_id]
    n = before - len(data["items"])
    if n:
        _save()
    return n


def apply_check(item: dict, title: str, digest: str, now: float | None = None) -> dict:
    """抓成功一次：更新指纹，返回 {"changed": 有没有变, "first": 是不是第一次}。

    第一次（last_hash 为空）**不算变化** —— 那只是建立基线，
    不然刚订阅的人会立刻收到一条「更新了」，推的还是他自己刚看过的内容。
    """
    now = float(now if now is not None else time.time())
    first = not item.get("last_hash")
    changed = (not first) and digest != item.get("last_hash")
    if title:
        item["title"] = title[:120]
    item["last_hash"] = digest
    item["last_check"] = now
    item["fail_count"] = 0
    if changed:
        item["last_change"] = now
    _save()
    return {"changed": changed, "first": first}


def record_fail(item: dict, now: float | None = None,
                limit: int = FAIL_LIMIT) -> bool:
    """抓失败一次；返回**这次是不是刚刚被停用**（用于决定要不要通知用户）。

    连续失败就自动停用：死链不会自己好起来，一直重试只是每半小时白打一次请求，
    还会在日志里刷屏把真问题盖掉。
    「刚刚」很重要：返回值只看 `active` 从 True 变 False 的那一次，
    否则同一件事会被通知很多遍（被停用的条目虽然不再抓，但手动「检查订阅」还能碰到它）。
    """
    now = float(now if now is not None else time.time())
    was_active = bool(item.get("active", True))
    item["fail_count"] = int(item.get("fail_count") or 0) + 1
    item["last_check"] = now
    disabled = item["fail_count"] >= max(1, int(limit))
    item["active"] = not disabled
    _save()
    return disabled and was_active


def stats(scope: str = "") -> dict:
    """{会话: 订阅数}。"""
    out: dict = {}
    for it in _load()["items"]:
        if scope and it.get("scope") != scope:
            continue
        sc = it.get("scope") or "?"
        out[sc] = out.get(sc, 0) + 1
    return out


def describe(item: dict) -> str:
    """一行说人话。"""
    name = item.get("title") or item.get("url") or "?"
    if not item.get("active", True):
        state = "（连续抓不到，已停用）"
    elif not item.get("last_hash"):
        state = "（还没抓过）"
    elif item.get("last_change"):
        state = "（上次变化 " + time.strftime("%m-%d %H:%M",
                                              time.localtime(float(item["last_change"]))) + "）"
    else:
        state = "（还没变化过）"
    return name + " " + state


# --------------------------------------------------------------------------
# 联网部分（只有这里碰网络）
# --------------------------------------------------------------------------
async def fetch(url: str, *, timeout: float | None = None,
                max_bytes: int | None = None) -> dict:
    """抓一次，返回 {"title","text","entries","hash","url"}。失败抛 FeedError。

    用 stream 逐块读并在超限时**立刻断开**：直接 `r.text` 会先把整个响应读进内存，
    等看到长度时 2MB 的防线已经失效了（大文件能直接把进程撑爆）。
    """
    timeout = float(timeout or TIMEOUT)
    max_bytes = int(max_bytes or MAX_BYTES)
    headers = {"User-Agent": UA,
               "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"}
    current = url
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False,
                                     trust_env=False,
                                     headers=headers) as c:
            for _ in range(4):
                await validate_url(current)
                async with c.stream("GET", current) as r:
                    if 300 <= r.status_code < 400:
                        location = r.headers.get("location")
                        if not location:
                            raise FeedError("网页重定向缺少目标地址")
                        current = urljoin(current, location)
                        continue
                    # 4xx/5xx 直接算失败：这一步挡住「把 404 页面当更新」
                    r.raise_for_status()
                    cl = str(r.headers.get("content-length") or "").strip()
                    if cl.isdigit() and int(cl) > max_bytes:
                        raise TooLarge("响应 " + cl + " 字节，超过上限")
                    buf = bytearray()
                    async for chunk in r.aiter_bytes():
                        buf.extend(chunk)
                        if len(buf) > max_bytes:
                            raise TooLarge("响应超过 " + str(max_bytes) + " 字节")
                    enc = r.encoding or ""
                    break
            else:
                raise FeedError("网页重定向次数过多")
    except TooLarge:
        raise
    except httpx.HTTPStatusError as e:
        raise FeedError("HTTP " + str(e.response.status_code)) from e
    except Exception as e:  # noqa: BLE001  超时/连接错误/证书问题都归这里
        raise FeedError(type(e).__name__ + ": " + str(e)[:80]) from e

    raw = _decode(bytes(buf), enc)
    # XML 解析属于 CPU/输入规模相关工作，放到线程里，避免恶意或超复杂
    # feed 阻塞 NoneBot 事件循环；大小上限仍在网络读取阶段先挡住。
    title, text, entries = await asyncio.to_thread(content_of, raw)
    if not should_accept(title, text, entries):
        raise FeedError("页面没抓到内容（可能是 404 壳子或要登录）")
    return {"url": current, "title": title, "text": text, "entries": entries,
            "hash": content_hash(text or title)}
