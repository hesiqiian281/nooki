"""本地桌面聊天的文档/视频附件存储与安全校验。"""
from __future__ import annotations

import asyncio
import json
import re
import secrets
import threading
import time
from pathlib import Path
from urllib.parse import unquote

from . import config

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
MAX_MESSAGE_BYTES = 1024 * 1024 * 1024 + 40 * 1024 * 1024
MAX_ATTACHMENTS = 4
MAX_VIDEO_BYTES = 1024 * 1024 * 1024
MAX_VIDEOS_PER_MESSAGE = 1
MAX_STORED_FILES = 500
MAX_STORED_BYTES = 4 * 1024 * 1024 * 1024
RETENTION_SECONDS = 30 * 24 * 60 * 60
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{22}$")
_BAD_NAME = re.compile(r"[^\w\u4e00-\u9fff.\- ]+")
_DOCUMENT_EXTENSIONS = {
    ".txt", ".md", ".csv", ".tsv", ".json", ".jsonl", ".yaml", ".yml",
    ".log", ".xml", ".html", ".htm", ".docx", ".pptx", ".xlsx", ".pdf",
}
_VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"}
_STORE_LOCK = threading.RLock()


class AttachmentUploadError(ValueError):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def valid_attachment_id(value: str) -> bool:
    return bool(_ID_RE.fullmatch(str(value or "")))


def safe_name(value: str) -> str:
    # Treat both Windows and POSIX separators as untrusted path syntax.
    leaf = str(value or "").replace("\\", "/").split("/")[-1]
    cleaned = _BAD_NAME.sub("_", leaf).strip(" ._")[:100]
    return cleaned or "attachment.txt"


def _kind_for_name(name: str) -> str:
    suffix = Path(name).suffix.lower()
    if suffix in _VIDEO_EXTENSIONS:
        return "video"
    if suffix in _DOCUMENT_EXTENSIONS:
        return "document"
    raise AttachmentUploadError("暂不支持此文件类型；可发送常见文本、Office、PDF 或视频文件", 415)


def _validate_payload(name: str, raw: bytes, content_type: str) -> dict:
    if not raw:
        raise AttachmentUploadError("附件内容为空")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise AttachmentUploadError("单个附件不能超过 20 MB", 413)
    kind = _kind_for_name(name)
    if kind == "video" and len(raw) > MAX_VIDEO_BYTES:
        raise AttachmentUploadError("单个视频不能超过 20 MB", 413)
    suffix = Path(name).suffix.lower()
    if kind == "video":
        if suffix in {".mp4", ".mov", ".m4v"}:
            valid = len(raw) >= 12 and raw[4:8] == b"ftyp"
        elif suffix in {".webm", ".mkv"}:
            valid = raw.startswith(b"\x1a\x45\xdf\xa3")
        else:  # AVI
            valid = len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"AVI "
        if not valid:
            raise AttachmentUploadError("视频扩展名与实际文件内容不匹配")
    elif suffix == ".pdf" and not raw.lstrip().startswith(b"%PDF-"):
        raise AttachmentUploadError("PDF 扩展名与实际文件内容不匹配")
    elif suffix in {".docx", ".pptx", ".xlsx"} and not raw.startswith(b"PK\x03\x04"):
        raise AttachmentUploadError("Office 文档扩展名与实际文件内容不匹配")
    # Content-Type is advisory: desktop OSes frequently provide an empty or
    # generic value. The extension and content signatures above are authoritative.
    return {
        "name": name,
        "kind": kind,
        "size": len(raw),
        "content_type": str(content_type or "application/octet-stream")[:100],
    }


def validate_message_limits(files: list[dict], image_sizes: list[int] | None = None) -> None:
    """Enforce one cross-type message budget after stored files are resolved."""
    sizes = [int(item.get("size") or 0) for item in files]
    if any(size <= 0 or size > (MAX_VIDEO_BYTES if item.get("kind") == "video" else MAX_UPLOAD_BYTES)
           for size, item in zip(sizes, files)):
        raise AttachmentUploadError("单个附件为空或超出类型大小限制", 413)
    videos = [item for item in files if item.get("kind") == "video"]
    if len(videos) > MAX_VIDEOS_PER_MESSAGE:
        raise AttachmentUploadError("每条消息最多添加 1 个视频", 413)
    if any(int(item.get("size") or 0) > MAX_VIDEO_BYTES for item in videos):
        raise AttachmentUploadError("单个视频不能超过 1 GB", 413)

    images = [int(size) for size in (image_sizes or [])]
    if any(size <= 0 for size in images):
        raise AttachmentUploadError("图片内容不能为空", 400)
    if sum(sizes) + sum(images) > MAX_MESSAGE_BYTES or sum(images) + sum(
        int(item["size"]) for item in files if item.get("kind") != "video"
    ) > 40 * 1024 * 1024:
        raise AttachmentUploadError("视频最多 1 GB，其他附件合计最多 40 MB", 413)


def _directory() -> Path:
    return config.DATA_DIR / "desktop_attachments"


def _paths(attachment_id: str) -> tuple[Path, Path]:
    if not valid_attachment_id(attachment_id):
        raise FileNotFoundError
    directory = _directory()
    return directory / (attachment_id + ".data"), directory / (attachment_id + ".json")


def _unlink_pair(attachment_id: str) -> None:
    try:
        data_path, meta_path = _paths(attachment_id)
    except FileNotFoundError:
        return
    for path in (data_path, meta_path):
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass


def _cleanup_sync(now: float | None = None) -> int:
    with _STORE_LOCK:
        return _cleanup_locked(now)


def _cleanup_locked(now: float | None = None) -> int:
    directory = _directory()
    if not directory.is_dir():
        return 0
    current = time.time() if now is None else now
    entries = []
    removed = 0
    try:
        metadata_files = list(directory.glob("*.json"))
    except OSError:
        return 0
    for meta_path in metadata_files:
        attachment_id = meta_path.stem
        if not valid_attachment_id(attachment_id):
            continue
        data_path, _ = _paths(attachment_id)
        try:
            stat = meta_path.stat()
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            size = int(meta.get("size") or data_path.stat().st_size)
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            _unlink_pair(attachment_id)
            removed += 1
            continue
        if current - stat.st_mtime > RETENTION_SECONDS or not data_path.is_file():
            _unlink_pair(attachment_id)
            removed += 1
        else:
            entries.append((stat.st_mtime, max(0, size), attachment_id))
    entries.sort(reverse=True)
    total = 0
    kept = 0
    for _, size, attachment_id in entries:
        if kept >= MAX_STORED_FILES or total + size > MAX_STORED_BYTES:
            _unlink_pair(attachment_id)
            removed += 1
            continue
        kept += 1
        total += size
    # Remove interrupted uploads and stale temporary sidecars after one hour.
    for path in directory.iterdir():
        if path.suffix not in {".data", ".tmp"}:
            continue
        if not valid_attachment_id(path.stem.split(".", 1)[0]):
            continue
        try:
            if current - path.stat().st_mtime > 3600:
                path.unlink(missing_ok=True)
        except OSError:
            pass
    return removed


async def cleanup() -> int:
    return await asyncio.to_thread(_cleanup_sync)


def _write_upload_sync(name: str, raw: bytes, content_type: str) -> dict:
    with _STORE_LOCK:
        return _write_upload_locked(name, raw, content_type)


def _write_upload_locked(name: str, raw: bytes, content_type: str) -> dict:
    metadata = _validate_payload(name, raw, content_type)
    directory = _directory()
    directory.mkdir(parents=True, exist_ok=True)
    attachment_id = secrets.token_urlsafe(16)
    data_path, meta_path = _paths(attachment_id)
    metadata["attachment_id"] = attachment_id
    metadata["created_at"] = time.time()
    data_created = False
    meta_created = False
    try:
        with data_path.open("xb") as stream:
            data_created = True
            stream.write(raw)
        with meta_path.open("x", encoding="utf-8") as stream:
            meta_created = True
            json.dump(metadata, stream, ensure_ascii=False, separators=(",", ":"))
    except Exception:
        for path, created in ((data_path, data_created), (meta_path, meta_created)):
            if created:
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    pass
        raise
    return metadata


async def store_upload(raw: bytes, encoded_name: str, content_type: str = "") -> dict:
    name = safe_name(unquote(str(encoded_name or "")))
    # Validate before creating a file and before scheduling any larger work.
    _validate_payload(name, raw, content_type)
    await cleanup()
    metadata = await asyncio.to_thread(_write_upload_sync, name, bytes(raw), content_type)
    # Enforce the aggregate quota after insertion, retaining newest items first.
    await cleanup()
    return metadata


async def store_stream_video(chunks, encoded_name: str, content_type: str = "", declared_size: int = 0) -> dict:
    """Bounded one-pass video upload; never buffer the full file in the API process."""
    name = safe_name(unquote(str(encoded_name or "")))
    if _kind_for_name(name) != "video":
        raise AttachmentUploadError("流式上传只接受视频", 415)
    if declared_size <= 0 or declared_size > MAX_VIDEO_BYTES:
        raise AttachmentUploadError("单个视频不能超过 1 GB", 413)
    await cleanup()
    directory = _directory()
    await asyncio.to_thread(directory.mkdir, parents=True, exist_ok=True)
    attachment_id = secrets.token_urlsafe(16)
    data_path, meta_path = _paths(attachment_id)
    temp_path = directory / (attachment_id + ".tmp")
    size = 0
    head = bytearray()
    published = False
    try:
        with temp_path.open("xb") as output:
            async for chunk in chunks:
                if not chunk:
                    continue
                size += len(chunk)
                if size > MAX_VIDEO_BYTES or size > declared_size:
                    raise AttachmentUploadError("单个视频不能超过 1 GB", 413)
                if len(head) < 12:
                    head.extend(chunk[:12 - len(head)])
                await asyncio.to_thread(output.write, chunk)
            await asyncio.to_thread(output.flush)
        if size != declared_size:
            raise AttachmentUploadError("视频上传不完整，请重试", 400)
        suffix = Path(name).suffix.lower()
        valid = (len(head) >= 12 and head[4:8] == b"ftyp") if suffix in {".mp4", ".mov", ".m4v"} else (
            head.startswith(b"\x1a\x45\xdf\xa3") if suffix in {".webm", ".mkv"}
            else len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"AVI "
        )
        if not valid:
            raise AttachmentUploadError("视频扩展名与实际文件内容不匹配", 415)
        metadata = {
            "attachment_id": attachment_id, "name": name, "kind": "video", "size": size,
            "content_type": str(content_type or "application/octet-stream")[:100],
            "created_at": time.time(),
        }
        with _STORE_LOCK:
            temp_path.replace(data_path)
            published = True
            with meta_path.open("x", encoding="utf-8") as stream:
                json.dump(metadata, stream, ensure_ascii=False, separators=(",", ":"))
        await cleanup()
        return metadata
    except BaseException:
        temp_path.unlink(missing_ok=True)
        if published:
            _unlink_pair(attachment_id)
        raise


def _metadata_sync(attachment_id: str) -> dict:
    _, meta_path = _paths(attachment_id)
    try:
        if meta_path.stat().st_size > 4096:
            raise FileNotFoundError
        value = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        raise FileNotFoundError from exc
    if not isinstance(value, dict) or value.get("attachment_id") != attachment_id:
        raise FileNotFoundError
    return value


async def get_metadata(attachment_id: str) -> dict:
    value = await asyncio.to_thread(_metadata_sync, attachment_id)
    data_path, _ = _paths(attachment_id)
    try:
        if data_path.stat().st_size != int(value.get("size") or -1):
            raise FileNotFoundError
    except (OSError, ValueError) as exc:
        raise FileNotFoundError from exc
    return {key: value[key] for key in ("attachment_id", "name", "kind", "size", "content_type")}


async def resolve_download(attachment_id: str) -> tuple[Path, dict]:
    metadata = await get_metadata(attachment_id)
    data_path, _ = _paths(attachment_id)
    return data_path, metadata


def history_metadata(attachment_id: str) -> dict:
    """轻量同步读取聊天历史卡片所需的元信息，不向 UI 暴露磁盘路径。"""
    try:
        value = _metadata_sync(attachment_id)
        data_path, _ = _paths(attachment_id)
        if data_path.stat().st_size != int(value.get("size") or -1):
            raise FileNotFoundError
        return {key: value[key] for key in ("attachment_id", "name", "kind", "size")}
    except (FileNotFoundError, OSError, ValueError, TypeError):
        return {"attachment_id": attachment_id, "name": "附件已过期", "kind": "document", "missing": True}


async def resolve_for_chat(attachment_ids) -> list[dict]:
    if not isinstance(attachment_ids, list):
        raise AttachmentUploadError("附件列表格式无效")
    if len(attachment_ids) > MAX_ATTACHMENTS:
        raise AttachmentUploadError(f"一次最多发送 {MAX_ATTACHMENTS} 个附件", 413)
    if len(set(map(str, attachment_ids))) != len(attachment_ids):
        raise AttachmentUploadError("附件列表中有重复项")
    resolved = []
    total = 0
    for value in attachment_ids:
        attachment_id = str(value or "")
        metadata = await get_metadata(attachment_id)
        data_path, _ = _paths(attachment_id)
        total += int(metadata["size"])
        if total > MAX_MESSAGE_BYTES:
            raise AttachmentUploadError("一条消息的附件总大小超过限制", 413)
        resolved.append({**metadata, "path": data_path})
    return resolved


async def delete_many(attachment_ids) -> None:
    for attachment_id in attachment_ids or ():
        if valid_attachment_id(str(attachment_id)):
            await asyncio.to_thread(_unlink_pair, str(attachment_id))
