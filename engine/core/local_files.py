"""Restrict local files accepted from untrusted OneBot message metadata."""
from __future__ import annotations

from pathlib import Path
from urllib.parse import unquote

from nonebot.log import logger

from . import config

_NAPCAT_ROOT_WARNING_EMITTED = False


def _allowed_roots() -> tuple[Path, ...]:
    global _NAPCAT_ROOT_WARNING_EMITTED
    roots = [config.STICKER_DIR, config.BUILTIN_STICKER_DIR]
    try:
        from . import napcat

        base = napcat.config_directory()
        # NapCat's WebUI credentials live under config/, which is deliberately
        # excluded. Only directories used for downloaded media are eligible.
        roots.extend(base / relative for relative in (
            "cache", "temp", "data/cache", "data/images", "data/files",
        ))
    except Exception as exc:  # noqa: BLE001
        if not _NAPCAT_ROOT_WARNING_EMITTED:
            logger.warning("NapCat 媒体目录暂不可用（{}）；仅使用应用自带的媒体目录。",
                           type(exc).__name__)
            _NAPCAT_ROOT_WARNING_EMITTED = True
    normalized = []
    for root in roots:
        try:
            normalized.append(Path(root).expanduser().resolve())
        except (OSError, RuntimeError, ValueError):
            continue
    return tuple(normalized)


def path_from_file_uri(uri: str) -> Path:
    if not isinstance(uri, str) or not uri.lower().startswith("file://"):
        raise ValueError("不是有效的 file URI")
    value = unquote(uri[7:])
    # NapCat emits file:///C:/...; pathlib on Windows expects C:/... .
    if len(value) > 2 and value[0] == "/" and value[2] == ":":
        value = value[1:]
    candidate = Path(value).expanduser()
    if not candidate.is_absolute():
        raise ValueError("拒绝相对本地文件路径")
    return candidate


def read_allowed_file(path: str | Path, *, max_bytes: int) -> bytes:
    """Read only regular files below approved media roots, with a size bound."""
    candidate = Path(path).expanduser()
    if not candidate.is_absolute():
        raise ValueError("拒绝相对本地文件路径")
    try:
        resolved = candidate.resolve(strict=True)
        stat = resolved.stat()
    except (OSError, RuntimeError, ValueError) as exc:
        raise ValueError("本地附件不存在或无法访问") from exc
    if not resolved.is_file() or stat.st_size > max_bytes:
        raise ValueError("本地附件类型无效或超过大小上限")

    allowed = False
    roots = _allowed_roots()
    for root in roots:
        try:
            resolved.relative_to(root)
            allowed = True
            break
        except ValueError:
            continue
    if not allowed:
        # Do not log user filenames or absolute paths: only enough information
        # to distinguish a missing media-root configuration from an invalid
        # file type, without leaking private local paths into bot logs.
        logger.warning("拒绝读取白名单外本地附件：扩展名={}，已配置媒体根目录={}",
                       resolved.suffix.lower()[:16] or "(none)",
                       [root.name for root in roots])
        raise ValueError("拒绝读取允许目录之外的本地文件")

    data = resolved.read_bytes()
    if len(data) > max_bytes:
        raise ValueError("本地附件超过大小上限")
    return data
