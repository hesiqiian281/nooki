"""把 QQ 消息里的附件（文件/图片）落到本地，供 DSH agent 读取。

两个现实约束（都是实测踩出来的）：
1. DSH 的 session.prompt 只吃文本和图片块，读不了 xlsx/docx/pdf，所以文件统一存到
   data/inbox/，再把本地路径写进给 agent 的提示词里。
2. QQ 会把「文字」和「文件」拆成两条独立消息发出来，顺序还不固定。所以这里维护一个
   短时效的附件缓存：附件一到就先落盘并记住，随后带触发词的那条消息再把它们带上。
   引用（回复）某条带附件的消息时，也会通过 get_msg 把附件捞出来。
"""
import asyncio
import re
import threading
import time
from pathlib import Path

from nonebot.adapters.onebot.v11 import GroupMessageEvent, PrivateMessageEvent
from nonebot.log import logger

from . import config, images, jsonstore, local_files, runtime
from .images import fetch_bytes

_BAD = re.compile(r"[^\w\u4e00-\u9fff.\-]+")


def _include_stickers_for_vision() -> bool:
    """表情包视觉输入必须由控制台显式打开，默认不外发。"""
    return bool(runtime.get_setting("sticker_vision_in_chat", False))


def _field(obj, key: str, default=None):
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)

# 最近收到的附件缓存：chat_key -> [{path, name, kind, ts}]
_RECENT_FILE = config.DATA_DIR / "attachment_cache.json"
_RECENT_LOCK = threading.RLock()
_recent: dict = {}
try:
    _raw_recent = jsonstore.load(_RECENT_FILE, {})
    if isinstance(_raw_recent, dict):
        _recent.update({str(k): list(v) for k, v in _raw_recent.items() if isinstance(v, list)})
except Exception as e:  # noqa: BLE001
    # 附件索引只是缓存，损坏时记录并从空缓存降级，不能拖垮整个机器人启动。
    logger.warning("附件缓存读取失败，按空缓存启动: {}", e)
RECENT_TTL = 900  # 15 分钟内有效
RECENT_MAX = 64   # 转发记录一次可能有几十张图，缓存别太小


def channel_key(chat_key: str, channel: str) -> str:
    """把附件缓存按通道隔离，避免 DSH/Agent/Codex 互相捡到旧附件。"""
    return str(chat_key) + "|attachment:" + str(channel or "unknown")


def reload() -> None:
    """备份恢复后重新读取最近附件索引。"""
    with _RECENT_LOCK:
        _recent.clear()
        raw = jsonstore.load(_RECENT_FILE, {})
        if isinstance(raw, dict):
            _recent.update({str(k): list(v) for k, v in raw.items() if isinstance(v, list)})


def _save_recent() -> None:
    try:
        with _RECENT_LOCK:
            snapshot = {key: list(items) for key, items in _recent.items()}
        jsonstore.dump(_RECENT_FILE, snapshot, indent=None)
    except Exception as e:  # noqa: BLE001
        logger.debug("附件缓存保存失败: {}", e)


class Seg:
    """把 get_msg 返回的 dict 包成有 .type / .data 的小对象，方便复用同一套取文件逻辑。"""

    __slots__ = ("type", "data")

    def __init__(self, seg_type, data):
        self.type = seg_type
        self.data = data


def as_segments(raw) -> list:
    """归一化消息段列表（dict 或 MessageSegment 都吃）。"""
    if isinstance(raw, dict):
        # 某些 NapCat/测试接口在只有一个段时直接返回 dict；
        # 不能直接遍历 dict，否则遍历出来的是 "type" / "data" 这些键名。
        raw = [raw]
    out = []
    for seg in raw or []:
        if isinstance(seg, dict):
            out.append(Seg(str(seg.get("type") or ""), dict(seg.get("data") or {})))
        else:
            out.append(seg)
    return out


def safe_name(name: str, fallback: str = "file") -> str:
    base = Path(str(name or "")).name
    base = _BAD.sub("_", base).strip("._") or fallback
    return base[:80]


def save_inbox(raw: bytes, name: str):
    config.INBOX_DIR.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d_%H%M%S")
    out = config.INBOX_DIR / (stamp + "_" + safe_name(name))
    n = 1
    while out.exists():
        out = config.INBOX_DIR / (stamp + "_" + str(n) + "_" + safe_name(name))
        n += 1
    out.write_bytes(raw)
    return out


def save_data_url(data_url: str, name: str = "image.jpg", max_bytes: int | None = None):
    import base64
    head, _, payload = (data_url or "").partition(",")
    if not payload:
        return None
    ext = "png" if "png" in head else ("gif" if "gif" in head else "jpg")
    if not name.lower().endswith((".jpg", ".jpeg", ".png", ".gif", ".webp")):
        name = name.rsplit(".", 1)[0] + "." + ext
    try:
        # Reject oversized base64 before decoding it into a second full copy in memory.
        if max_bytes and len(payload) > ((int(max_bytes) + 2) * 4 // 3 + 16):
            return None
        raw = base64.b64decode(payload, validate=True)
        if max_bytes and len(raw) > int(max_bytes):
            return None
        return save_inbox(raw, name)
    except Exception as e:
        logger.warning("图片落盘失败: {}", e)
        return None


# --------------------------- 附件缓存 ---------------------------
def remember(chat_key: str, items: list) -> None:
    now = time.time()
    with _RECENT_LOCK:
        kept = []
        for x in _recent.get(chat_key, []):
            try:
                if now - float(x.get("ts") or 0) < RECENT_TTL:
                    kept.append(x)
            except (AttributeError, TypeError, ValueError):
                continue
        kept.extend(x for x in (items or []) if isinstance(x, dict))
        _recent[chat_key] = kept[-RECENT_MAX:]
    _save_recent()


def recent(chat_key: str) -> list:
    now = time.time()
    with _RECENT_LOCK:
        before = list(_recent.get(chat_key, []))
        kept = []
        for x in before:
            try:
                if now - float(x.get("ts") or 0) < RECENT_TTL:
                    kept.append(x)
            except (AttributeError, TypeError, ValueError):
                continue
        if kept:
            _recent[chat_key] = kept
        else:
            _recent.pop(chat_key, None)
    if len(kept) != len(before):
        _save_recent()
    return kept


def forget(chat_key: str) -> None:
    with _RECENT_LOCK:
        _recent.pop(chat_key, None)
    _save_recent()


async def wait_for_recent(chat_key: str, waiting: dict, timeout: float,
                          poll: float = 0.25, *, cache_key: str | None = None) -> tuple[list, float]:
    """在附件等待窗口里等待缓存变化，返回 (附件, 实际等待秒数)。

    ``chat_key`` 是等待归属用的会话 key，``cache_key`` 是实际轮询的
    附件缓存 key。两者分开是必要的：路由要看裸会话 key，DSH/Agent/Codex
    的附件缓存则按通道隔离。未传 ``cache_key`` 时保持旧行为。

    waiting 是对应桥接的共享状态字典。状态从进入等待开始到 finally
    才清掉，保证 QQ 拆出来的后续图片/文件能被路由器准确交给原通道；
    用短轮询代替整秒睡眠，也让用户把附件发来后不用再白等一秒。
    """
    cache_key = cache_key or chat_key
    try:
        seconds = max(0.0, float(timeout or 0))
    except (TypeError, ValueError):
        seconds = 0.0
    started = time.time()
    waiting[chat_key] = started
    try:
        if seconds <= 0:
            return recent(cache_key), 0.0
        deadline = started + seconds
        while True:
            items = recent(cache_key)
            if items:
                return items, max(0.0, time.time() - started)
            remaining = deadline - time.time()
            if remaining <= 0:
                return recent(cache_key), max(0.0, time.time() - started)
            await asyncio.sleep(min(max(0.05, float(poll)), remaining))
    finally:
        waiting.pop(chat_key, None)


# --------------------------- 引用消息 ---------------------------
async def quoted_segments(bot, event) -> list:
    """取出回复/引用的原消息段。

    OneBot 有的实现会把原消息直接放在 event.reply.message，
    有的只保留 message_id。两种都要支持；不能只依赖 get_msg，
    否则引用图片在协议端已经随 reply 一起给出时仍会被漏掉。
    """
    reply = getattr(event, "reply", None)
    # NapCat/OneBot 的不同版本有两种形态：标准 reply 字段，或把 reply
    # 作为正文里的一个消息段。两种都要归一化，否则“引用 + @机器人”
    # 会出现路由知道有引用、模型却拿不到原文的断链。
    reply_segment = next(
        (seg for seg in as_segments(getattr(event, "message", None))
         if getattr(seg, "type", None) == "reply"),
        None,
    )
    if reply is None and reply_segment is None:
        return []
    inline = as_segments(_field(reply, "message", None)) if reply is not None else []
    if inline:
        return inline
    msg_id = _field(reply, "message_id", None) if reply is not None else None
    if not msg_id and reply_segment is not None:
        data = _field(reply_segment, "data", {}) or {}
        msg_id = data.get("id") or data.get("message_id")
    if not msg_id or bot is None:
        return []
    try:
        info = dict(await bot.call_api("get_msg", message_id=msg_id) or {})
    except Exception as e:  # noqa: BLE001
        logger.warning("读取引用消息失败: {}", e)
        return []
    return as_segments(info.get("message"))


async def quoted_image_data_urls(bot, event, limit=None) -> tuple[list, list]:
    """把引用消息里的图片转成视觉模型可用的 data URL。

    返回 (urls, problems)，和本条消息图片的接口保持一致，
    这样聊天、转发、DSH 三条路径不会各自漏一种协议格式。
    """
    limit = limit or config.VISION_MAX_IMAGES
    segs = await quoted_segments(bot, event)
    image_segs = [s for s in segs if images.is_visual_segment(
        s, include_stickers=_include_stickers_for_vision())]
    if not image_segs:
        return [], []
    return await images.segments_to_data_urls_with_errors(
        image_segs, limit=limit, bot=bot,
        include_stickers=_include_stickers_for_vision())


# --------------------------- 取文件 ---------------------------
async def fetch_file(bot, seg, event):
    """尽最大努力把 file 段的原始字节取回来。"""
    data = dict(getattr(seg, "data", None) or {})
    name = str(data.get("file") or data.get("file_name") or data.get("name") or "file")

    # 1) url / file 字段直接给了可用地址
    for key in ("url", "file"):
        cand = str(data.get(key) or "")
        if cand.startswith(("http://", "https://", "file://", "base64://")):
            try:
                return await fetch_bytes(cand), name
            except Exception as e:
                logger.warning("附件 {} 读取失败: {}", key, e)

    # 2) file 字段就是本地绝对路径
    raw_file = str(data.get("file") or "")
    if raw_file and Path(raw_file).is_file():
        return await asyncio.to_thread(
            local_files.read_allowed_file, raw_file, max_bytes=config.FILE_MAX_BYTES,
        ), name

    # 3) get_file：NapCat 会返回本地下载路径，参数是 file / file_id
    file_id = str(data.get("file_id") or raw_file or "")
    if file_id:
        try:
            info = dict(await bot.call_api("get_file", file=file_id) or {})
            got = await asyncio.to_thread(_from_info, info)
            if got:
                return got, str(info.get("file_name") or name)
            # NapCat/OneBot 版本不同，get_file 可能返回 URL 而不是本地路径。
            # 之前只检查 Path.is_file()，这种返回会被直接丢掉，表现为“文件收到了
            # 但 DSH 看不到”。这里沿用图片链路的 URL 下载兜底。
            returned_url = str(info.get("url") or "")
            if returned_url.startswith(("http://", "https://", "file://", "base64://")):
                return await fetch_bytes(returned_url), str(info.get("file_name") or name)
        except Exception as e:
            logger.warning("get_file 失败: {}", e)

    # 4) 群文件
    if isinstance(event, GroupMessageEvent) and file_id:
        try:
            info = dict(await bot.call_api(
                "get_group_file_url", group_id=event.group_id,
                file_id=file_id, busid=int(data.get("busid") or 102),
            ) or {})
            u = str(info.get("url") or "")
            if u.startswith(("http", "file://")):
                return await fetch_bytes(u), name
        except Exception as e:
            logger.warning("get_group_file_url 失败: {}", e)

    # 5) 私聊文件
    if isinstance(event, PrivateMessageEvent) and file_id:
        try:
            info = dict(await bot.call_api("get_private_file_url", file_id=file_id) or {})
            u = str(info.get("url") or "")
            if u.startswith(("http", "file://")):
                return await fetch_bytes(u), name
        except Exception as e:
            logger.warning("get_private_file_url 失败: {}", e)

    raise RuntimeError("取不到文件内容")


def _from_info(info: dict):
    """从 get_file 的返回里挑出可读的本地路径。"""
    import base64
    for key in ("file", "url"):
        cand = str(info.get(key) or "")
        if cand.startswith("file://"):
            cand = str(local_files.path_from_file_uri(cand))
        if cand and Path(cand).is_file():
            return local_files.read_allowed_file(cand, max_bytes=config.FILE_MAX_BYTES)
        if cand.startswith(("http://", "https://")):
            return None  # 交给调用方再用 fetch_bytes
    b64 = str(info.get("base64") or "")
    if b64:
        try:
            return base64.b64decode(b64)
        except Exception:
            return None
    return None


async def save_segments(bot, event, segments) -> tuple:
    """把给定消息段里的 file 段全部落盘。

    返回 (items, problems)：items 是 [{path, name, kind, ts}]。
    """
    items, problems = [], []
    for seg in as_segments(segments):
        if getattr(seg, "type", None) != "file":
            continue
        data = dict(getattr(seg, "data", None) or {})
        shown = str(data.get("file") or data.get("file_name") or "文件")
        size = int(data.get("file_size") or 0)
        if size and size > config.FILE_MAX_BYTES:
            problems.append(shown + "（" + str(size // 1024 // 1024) + "MB，超过上限没下载）")
            continue
        try:
            raw, name = await fetch_file(bot, seg, event)
            if len(raw) > config.FILE_MAX_BYTES:
                problems.append(shown + "（太大，超过上限没保存）")
                continue
            path = await asyncio.to_thread(save_inbox, raw, name)
            items.append({"path": path, "name": Path(path).name, "kind": "file", "ts": time.time()})
            logger.info("附件已保存: {} ({} KB)", path.name, len(raw) // 1024)
        except Exception as e:
            logger.warning("附件保存失败 ({}): {} | 原始字段={}", shown, e, data)
            problems.append(shown + "（下载失败）")
    return items, problems


async def save_images(event, bot=None, *, include_stickers=None) -> list:
    """把消息里的图片段落盘并返回 items（kind=image）。

    图片本来会作为图片块直接喂给视觉模型，但缓存一份路径给之后的 DSH 转发用。
    """
    segments = as_segments(getattr(event, "message", None))
    if include_stickers is None:
        include_stickers = _include_stickers_for_vision()
    if not any(images.is_visual_segment(seg, include_stickers=include_stickers)
               for seg in segments):
        return []
    items, _ = await save_images_with_problems(
        event, bot=bot, include_stickers=include_stickers)
    return items


async def save_images_with_problems(event, bot=None, *, include_stickers=None) -> tuple[list, list]:
    """保存图片，同时返回可展示给用户的失败原因。"""
    items = []
    if include_stickers is None:
        include_stickers = _include_stickers_for_vision()
    try:
        urls, problems = await images.segments_to_data_urls_with_errors(
            event.message, bot=bot, include_stickers=include_stickers)
    except Exception as e:
        logger.warning("图片转 data URL 失败: {}", e)
        return [], ["图片（处理失败）"]
    for i, url in enumerate(urls):
        p = await asyncio.to_thread(save_data_url, url,
                                    "qq_image_" + str(i + 1) + ".jpg")
        if p:
            items.append({"path": p, "name": p.name, "kind": "image", "ts": time.time()})
        else:
            problems.append("图片（保存失败）")
    logger.info("图片附件处理完成：成功 {} 张，失败 {} 张", len(items), len(problems))
    return items, problems


async def save_quoted(bot, event) -> tuple:
    """把「引用/回复」的那条消息里的附件也捞出来。"""
    segs = await quoted_segments(bot, event)
    if not segs:
        return [], []
    items, problems = await save_segments(bot, event, segs)
    image_segs = [s for s in segs if images.is_visual_segment(
        s, include_stickers=_include_stickers_for_vision())]
    if image_segs:
        urls, image_problems = await images.segments_to_data_urls_with_errors(
            image_segs, bot=bot, include_stickers=_include_stickers_for_vision())
        problems += image_problems
        for i, url in enumerate(urls):
            path = await asyncio.to_thread(
                save_data_url, url, "qq_quoted_image_" + str(i + 1) + ".jpg")
            if path:
                items.append({"path": path, "name": path.name,
                              "kind": "image", "ts": time.time()})
            else:
                problems.append("引用图片（保存失败）")
    return items, problems
