"""图片获取与预处理：把 QQ 消息里的图片变成视觉模型能吃的 data URL。

视觉模型限制：单图像素预算 60 万、字节数 1MB，所以统一缩放 + 转 JPEG 压缩。
"""
import asyncio
import base64
import hashlib
import io
import ipaddress
import socket
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx
from nonebot.log import logger
from PIL import Image

from . import config, local_files

_cache: dict = {}
_CACHE_MAX = 128
_HTTP = httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=5.0),
                          follow_redirects=False, trust_env=False)
_FETCH_LIMIT = 20 * 1024 * 1024
VISUAL_SEGMENT_TYPES = frozenset(("image", "mface", "sticker"))


def _field(obj, key: str, default=None):
    """兼容 OneBot 的 MessageSegment 和原始 dict。"""
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def is_visual_segment(seg, *, include_stickers: bool = False) -> bool:
    """能尝试取出图像数据的消息段；表情包必须显式 opt-in。"""
    typ = str(_field(seg, "type", "") or "")
    return typ == "image" or (include_stickers and typ in VISUAL_SEGMENT_TYPES)


async def close() -> None:
    """Release the shared downloader during an orderly bot shutdown."""
    if not _HTTP.is_closed:
        await _HTTP.aclose()


async def _safe_remote_url(url: str) -> None:
    """检查 URL 和 DNS 结果，避免 DNS rebinding 绕过私网拦截。"""
    parsed = urlsplit(url)
    host = (parsed.hostname or "").strip().lower()
    if (parsed.scheme not in {"http", "https"} or not host
            or parsed.username or parsed.password):
        raise ValueError("不支持的图片地址")
    if host in {"localhost", "localhost.localdomain", "metadata.google.internal"}:
        raise ValueError("拒绝访问本机地址")
    try:
        addresses = [ipaddress.ip_address(host)]
    except ValueError:
        try:
            infos = await asyncio.to_thread(
                socket.getaddrinfo, host, parsed.port or (443 if parsed.scheme == "https" else 80),
                socket.AF_UNSPEC, socket.SOCK_STREAM,
            )
        except OSError as exc:
            raise ValueError("图片地址无法解析") from exc
        addresses = []
        for item in infos:
            if item[4]:
                try:
                    addresses.append(ipaddress.ip_address(item[4][0]))
                except ValueError as exc:
                    raise ValueError("图片地址解析异常") from exc
    for ip in set(addresses):
        if (ip.is_private or ip.is_loopback or ip.is_link_local
                or ip.is_reserved or ip.is_multicast or ip.is_unspecified):
            raise ValueError("拒绝访问内网地址")


async def _fetch(url_or_file: str) -> bytes:
    raw = url_or_file.strip()
    if raw.startswith("base64://"):
        data = base64.b64decode(raw[len("base64://"):], validate=True)
        if len(data) > _FETCH_LIMIT:
            raise ValueError("图片超过下载上限")
        return data
    if raw.startswith("file://"):
        path = local_files.path_from_file_uri(raw)
        return await asyncio.to_thread(local_files.read_allowed_file, path, max_bytes=_FETCH_LIMIT)
    if raw.startswith("http://") or raw.startswith("https://"):
        current = raw
        for _ in range(4):
            await _safe_remote_url(current)
            resp = await _HTTP.get(current)
            if 300 <= resp.status_code < 400:
                location = resp.headers.get("location")
                if not location:
                    break
                current = urljoin(current, location)
                continue
            resp.raise_for_status()
            declared = int(resp.headers.get("content-length") or 0)
            if declared > _FETCH_LIMIT:
                raise ValueError("图片超过下载上限")
            if len(resp.content) > _FETCH_LIMIT:
                raise ValueError("图片超过下载上限")
            return resp.content
        raise ValueError("图片重定向次数过多")
    # 消息字段中的裸路径可能被伪造，不能直接当成本地文件读取。
    raise ValueError("不支持的图片地址，请使用 http(s)、file://、base64:// 或文件 ID")


async def path_to_data_url(path) -> str:
    """本地图片文件 -> data URL（用于把前面收到的图再喂给视觉模型）。"""
    raw = await asyncio.to_thread(Path(path).read_bytes)
    return await asyncio.to_thread(_to_data_url, raw)


async def bytes_to_data_url(raw: bytes) -> str:
    """不落盘地规范化一份图片字节，供桌面上传等非 OneBot 入口复用。"""
    data = bytes(raw or b"")
    if not data or len(data) > _FETCH_LIMIT:
        raise ValueError("图片为空或超过处理上限")
    return await asyncio.to_thread(normalize_bytes, data)


def normalize_bytes(raw: bytes) -> str:
    """同步规范化图片字节；调用方若在事件循环中应使用 bytes_to_data_url。"""
    data = bytes(raw or b"")
    if not data or len(data) > _FETCH_LIMIT:
        raise ValueError("图片为空或超过处理上限")
    return _to_data_url(data)


async def fetch_bytes(url_or_file: str) -> bytes:
    """下载 / 读取一个 http(s)、file:// 或 base64:// 资源。"""
    return await _fetch(url_or_file)


async def _api_image_bytes(bot, data: dict) -> bytes | None:
    """用 NapCat 的文件 API 兜底取图。

    图片段的 ``file`` 在不同 NapCat 版本里可能是本地路径、URL 或文件 ID，
    不能把它一律交给 Path.read_bytes()。
    """
    if bot is None:
        return None
    file_id = str(data.get("file_id") or data.get("file") or "").strip()
    if not file_id:
        return None
    for api in ("get_image", "get_file"):
        try:
            info = dict(await bot.call_api(api, file=file_id) or {})
        except Exception as e:  # noqa: BLE001
            logger.debug("{} 取图失败: {}", api, e)
            continue
        for key in ("file", "url", "path"):
            value = str(info.get(key) or "").strip()
            if not value:
                continue
            try:
                return await _fetch(value)
            except Exception as e:  # noqa: BLE001
                logger.debug("{} 返回的 {} 读取失败: {}", api, key, e)
        encoded = str(info.get("base64") or "").strip()
        if encoded:
            try:
                return base64.b64decode(encoded)
            except Exception as e:  # noqa: BLE001
                logger.debug("{} 返回 base64 读取失败: {}", api, e)
    return None


async def segment_to_bytes(data: dict, bot=None) -> bytes:
    """从 OneBot 的 image 段里取出原始字节。"""
    last_err = None
    # 直接地址优先；NapCat 有时同时给出 url 和 file_id，避免先走失效 ID。
    for key in ("url", "path", "file"):
        cand = (data.get(key) or "").strip()
        if not cand:
            continue
        if key == "file" and not cand.startswith(("http://", "https://", "file://", "base64://")):
            # 这是 file_id 的可能性很高，交给下面的 OneBot API 处理。
            if not Path(cand).is_file():
                continue
        try:
            return await _fetch(cand)
        except Exception as e:
            last_err = e
            logger.debug("取图失败({}={}): {}", key, cand[:60], e)
    api_raw = await _api_image_bytes(bot, data)
    if api_raw:
        return api_raw
    raise RuntimeError("拿不到图片数据") from last_err


async def segment_to_data_url(data: dict, bot=None) -> str:
    """image 段 -> 模型能吃的 data URL（下载 + 缩放 + 压缩）。

    聊天记录里的图片要用这个：转发过来的图只给了 url/file，得自己取。
    """
    return _to_data_url(await segment_to_bytes(data, bot=bot))


def _to_data_url(raw: bytes) -> str:
    """缩放 + 压缩成 JPEG data URL，控制在模型限制内。"""
    key = hashlib.sha256(raw).hexdigest()
    if key in _cache:
        return _cache[key]

    img = Image.open(io.BytesIO(raw))
    if img.width * img.height > max(1, int(config.VISION_MAX_PIXELS)) * 16:
        raise ValueError("图片像素过大")
    if getattr(img, "is_animated", False):
        img.seek(0)
    img = img.convert("RGBA")
    # 透明背景铺白，避免转 JPEG 后发黑
    canvas = Image.new("RGB", img.size, (255, 255, 255))
    canvas.paste(img, mask=img.split()[-1])
    img = canvas

    # 按像素预算缩放
    pixels = img.width * img.height
    if pixels > config.VISION_MAX_PIXELS:
        scale = (config.VISION_MAX_PIXELS / float(pixels)) ** 0.5
        new_size = (max(1, int(img.width * scale)), max(1, int(img.height * scale)))
        img = img.resize(new_size, Image.LANCZOS)

    # 逐级降质量直到字节数达标。起始 90：模型看到的 JPEG 质量直接影响小控件/小字的
    # 辨认与点击准确率，而图像 token 只由像素数决定——更高的 q 几乎零成本。
    quality = 90
    while True:
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=quality, optimize=True)
        data = buf.getvalue()
        if len(data) <= config.VISION_MAX_BYTES or quality <= 35:
            break
        quality -= 10

    url = "data:image/jpeg;base64," + base64.b64encode(data).decode()
    _cache[key] = url
    # 图片缓存只服务于短时间内的重复引用；无限增长会把机器人进程的内存
    # 慢慢吃满，尤其是群里频繁转发大图时。
    while len(_cache) > _CACHE_MAX:
        _cache.pop(next(iter(_cache)), None)
    logger.info("图片已压缩: {}x{} -> {} KB (q={})", img.width, img.height, len(data) // 1024, quality)
    return url


def data_url_to_file(data_url: str, name: str = "avatar.jpg"):
    """data URL 落盘成临时文件，返回路径（NapCat 换头像只吃路径/URL/Base64）。"""
    import base64 as _b64
    import time as _time
    head, _, payload = (data_url or "").partition(",")
    if not payload:
        raise ValueError("不是有效的 data URL")
    ext = "png" if "png" in head else "jpg"
    config.IMG_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    out = config.IMG_CACHE_DIR / (name.rsplit(".", 1)[0] + "_" + str(int(_time.time())) + "." + ext)
    out.write_bytes(_b64.b64decode(payload))
    return out


async def segments_to_data_urls(message, limit=None, bot=None, *, include_stickers=False) -> list:
    """把消息里所有图片段转成 data URL 列表。"""
    limit = limit or config.VISION_MAX_IMAGES
    urls, _ = await segments_to_data_urls_with_errors(
        message, limit=limit, bot=bot, include_stickers=include_stickers)
    return urls


async def segments_to_data_urls_with_errors(message, limit=None, bot=None, *,
                                            include_stickers=False) -> tuple[list, list]:
    """转换图片并保留失败原因，供附件回执和诊断日志使用。"""
    limit = limit or config.VISION_MAX_IMAGES
    urls, problems = [], []
    for seg in message:
        if not is_visual_segment(seg, include_stickers=include_stickers):
            continue
        try:
            raw = await segment_to_bytes(dict(_field(seg, "data", {}) or {}), bot=bot)
            urls.append(await asyncio.to_thread(_to_data_url, raw))
        except Exception as e:
            logger.warning("处理图片失败: {}", e)
            shown = str((_field(seg, "data", {}) or {}).get("file") or "图片")
            problems.append(shown + "（下载失败）")
        if len(urls) >= limit:
            break
    return urls, problems
