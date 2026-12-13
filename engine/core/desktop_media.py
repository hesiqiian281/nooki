"""桌面聊天图片附件：校验、缩放、私有落盘与有限期清理。"""
import asyncio
import base64
import binascii
import io
import re
import secrets
import time
from pathlib import Path

from PIL import Image, UnidentifiedImageError

from . import config, images

MAX_IMAGES = 4
MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_TOTAL_BYTES = 40 * 1024 * 1024
# 40 MiB of binary images expands to about 53.4 MiB as base64 JSON.
MAX_BODY_BYTES = 56 * 1024 * 1024
RETENTION_SECONDS = 30 * 24 * 60 * 60
MAX_STORED_FILES = 500
MAX_STORED_BYTES = 256 * 1024 * 1024
MAX_ANIMATED_FRAMES = 120
MAX_ANIMATED_TOTAL_PIXELS = 80_000_000
_MEDIA_ID_RE = re.compile(r"^[A-Za-z0-9_-]{16}$")
_MIME_FORMATS = {
    "image/jpeg": {"JPEG", "MPO"},
    "image/png": {"PNG"},
    "image/webp": {"WEBP"},
    "image/gif": {"GIF"},
}


class MediaUploadError(ValueError):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def valid_media_id(value: str) -> bool:
    return bool(_MEDIA_ID_RE.fullmatch(str(value or "")))


def _normalize(raw: bytes, declared_mime: str) -> str:
    try:
        with Image.open(io.BytesIO(raw)) as source:
            if source.format not in _MIME_FORMATS.get(declared_mime, set()):
                raise MediaUploadError("图片格式与文件内容不匹配")
            source.verify()
    except MediaUploadError:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise MediaUploadError("图片无法读取或已损坏") from exc
    try:
        return images.normalize_bytes(raw)
    except (ValueError, OSError, Image.DecompressionBombError) as exc:
        raise MediaUploadError("图片过大或无法安全处理") from exc


def _bounded_animation_data_url(raw: bytes) -> str | None:
    """只保留尺寸/帧数受限的 GIF 原件；视觉模型仍使用压缩后的首帧。"""
    try:
        with Image.open(io.BytesIO(raw)) as source:
            if source.format != "GIF" or not getattr(source, "is_animated", False):
                return None
            frame_pixels = max(0, int(source.width)) * max(0, int(source.height))
            if not frame_pixels:
                return None
            frame_count = 1
            for frame_index in range(1, MAX_ANIMATED_FRAMES + 1):
                try:
                    source.seek(frame_index)
                except EOFError:
                    break
                frame_count += 1
                if frame_count * frame_pixels > MAX_ANIMATED_TOTAL_PIXELS:
                    return None
            else:
                # A frame at index MAX_ANIMATED_FRAMES means the GIF exceeds the cap.
                return None
            if frame_count < 2:
                return None
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, ValueError):
        return None
    return "data:image/gif;base64," + base64.b64encode(raw).decode("ascii")


async def prepare_uploads(items) -> list[dict]:
    if not isinstance(items, list):
        raise MediaUploadError("图片附件格式无效")
    if len(items) > MAX_IMAGES:
        raise MediaUploadError(f"一次最多发送 {MAX_IMAGES} 张图片", 413)
    total = 0
    prepared = []
    for item in items:
        if not isinstance(item, dict):
            raise MediaUploadError("图片附件格式无效")
        data_url = str(item.get("data_url") or "")
        header, separator, encoded = data_url.partition(",")
        mime = header[5:].split(";", 1)[0].lower() if header.startswith("data:") else ""
        if not separator or not header.lower().endswith(";base64") or mime not in _MIME_FORMATS:
            raise MediaUploadError("仅支持 PNG、JPEG、WebP 或 GIF 图片")
        # Bound decoded size before allocating the byte array.
        if len(encoded) > ((MAX_IMAGE_BYTES + 2) // 3) * 4 + 8:
            raise MediaUploadError("单张图片不能超过 20 MB", 413)
        try:
            raw = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as exc:
            raise MediaUploadError("图片数据编码无效") from exc
        if not raw:
            raise MediaUploadError("图片内容为空")
        if len(raw) > MAX_IMAGE_BYTES:
            raise MediaUploadError("单张图片不能超过 20 MB", 413)
        total += len(raw)
        if total > MAX_TOTAL_BYTES:
            raise MediaUploadError("图片总大小不能超过 40 MB", 413)
        try:
            normalized = await asyncio.to_thread(_normalize, raw, mime)
            animated_data_url = (
                await asyncio.to_thread(_bounded_animation_data_url, raw)
                if mime == "image/gif" else None
            )
        except MediaUploadError:
            raise
        except Exception as exc:
            raise MediaUploadError("图片无法安全处理") from exc
        prepared.append({
            "data_url": normalized,
            "animated_data_url": animated_data_url,
            "raw_size": len(raw),
        })
    return prepared


def _media_directory() -> Path:
    return config.DATA_DIR / "desktop_media"


def _cleanup_sync(now: float | None = None) -> int:
    directory = _media_directory()
    if not directory.is_dir():
        return 0
    current = now or time.time()
    files = []
    removed = 0
    for path in directory.iterdir():
        if not path.is_file() or path.suffix.lower() != ".jpg" or not valid_media_id(path.stem):
            continue
        try:
            stat = path.stat()
            animation_path = path.with_suffix(".gif")
            size = stat.st_size + (animation_path.stat().st_size if animation_path.is_file() else 0)
        except OSError:
            continue
        if current - stat.st_mtime > RETENTION_SECONDS:
            removed += _delete_media_files(path.stem)
        else:
            files.append((stat.st_mtime, size, path))
    files.sort(reverse=True)
    total = 0
    kept = 0
    for _, size, path in files:
        if kept >= MAX_STORED_FILES or total + size > MAX_STORED_BYTES:
            try:
                removed += _delete_media_files(path.stem)
            except OSError:
                pass
            continue
        kept += 1
        total += size
    for path in directory.glob("*.gif"):
        if valid_media_id(path.stem) and not (directory / (path.stem + ".jpg")).is_file():
            try:
                path.unlink(missing_ok=True)
                removed += 1
            except OSError:
                pass
    return removed


def _delete_media_files(media_id: str) -> int:
    if not valid_media_id(media_id):
        return 0
    removed = 0
    directory = _media_directory()
    for suffix in (".jpg", ".gif"):
        try:
            path = directory / (media_id + suffix)
            existed = path.exists()
            path.unlink(missing_ok=True)
            removed += int(existed)
        except OSError:
            pass
    return removed


async def cleanup() -> int:
    return await asyncio.to_thread(_cleanup_sync)


async def save_prepared(items: list[dict]) -> list[dict]:
    await cleanup()
    directory = _media_directory()
    await asyncio.to_thread(directory.mkdir, parents=True, exist_ok=True)
    saved: list[Path] = []
    results = []
    try:
        for item in items:
            _, _, encoded = str(item.get("data_url") or "").partition(",")
            try:
                raw = base64.b64decode(encoded, validate=True)
            except (ValueError, binascii.Error) as exc:
                raise MediaUploadError("规范化图片数据无效", 500) from exc
            media_id = secrets.token_urlsafe(12)
            path = directory / (media_id + ".jpg")
            await asyncio.to_thread(_write_new_file, path, raw)
            saved.append(path)
            animated_data_url = str(item.get("animated_data_url") or "")
            animated = False
            if animated_data_url:
                header, separator, encoded_gif = animated_data_url.partition(",")
                if header.lower() != "data:image/gif;base64" or not separator:
                    raise MediaUploadError("规范化动图数据无效", 500)
                try:
                    gif_raw = base64.b64decode(encoded_gif, validate=True)
                except (ValueError, binascii.Error) as exc:
                    raise MediaUploadError("规范化动图数据无效", 500) from exc
                if not gif_raw or len(gif_raw) > MAX_IMAGE_BYTES:
                    raise MediaUploadError("动图超过存储上限", 413)
                gif_path = directory / (media_id + ".gif")
                await asyncio.to_thread(_write_new_file, gif_path, gif_raw)
                saved.append(gif_path)
                animated = True
            results.append({"media_id": media_id, "data_url": item["data_url"], "animated": animated})
    except Exception:
        for path in saved:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass
        raise
    return results


def _write_new_file(path: Path, raw: bytes) -> None:
    """以独占创建落盘，避免极低概率 ID 冲突时覆盖既有附件。"""
    created = False
    try:
        with path.open("xb") as stream:
            created = True
            stream.write(raw)
    except Exception:
        if created:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass
        raise


async def read_data_url(media_id: str) -> str:
    if not valid_media_id(media_id):
        raise FileNotFoundError
    directory = _media_directory()
    animation_path = directory / (media_id + ".gif")
    if animation_path.is_file():
        try:
            animated_raw = await asyncio.to_thread(animation_path.read_bytes)
            if animated_raw and len(animated_raw) <= MAX_IMAGE_BYTES:
                return "data:image/gif;base64," + base64.b64encode(animated_raw).decode("ascii")
        except OSError:
            pass
    path = directory / (media_id + ".jpg")
    try:
        raw = await asyncio.to_thread(path.read_bytes)
    except OSError as exc:
        raise FileNotFoundError from exc
    if not raw or len(raw) > config.VISION_MAX_BYTES + 128 * 1024:
        raise FileNotFoundError
    return "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")


def is_animated(media_id: str) -> bool:
    return valid_media_id(media_id) and (_media_directory() / (media_id + ".gif")).is_file()


async def delete_many(media_ids) -> None:
    for media_id in media_ids or ():
        if valid_media_id(media_id):
            await asyncio.to_thread(_delete_media_files, media_id)
