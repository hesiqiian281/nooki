"""Small, crash-safe JSON persistence helpers.

The bot is intentionally still file based for compatibility, but all state
files should use the same atomic write path.  A temp file + replace prevents a
power loss from leaving a half-written JSON document, while the process lock
prevents concurrent async handlers from interleaving writes.
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Any

_LOCKS: dict[str, threading.RLock] = {}
_LOCKS_GUARD = threading.Lock()
# 同一进程里主文件和备份都损坏后，后续 load 不能因为文件被隔离就静默
# 返回默认空值；否则上层随即 dump 会把“数据已丢失”伪装成“从来没有数据”。
_CORRUPT_PATHS: set[str] = set()


class DataCorruptionError(RuntimeError):
    """主文件和备份都无法读取时，阻止系统把数据伪装成空状态。"""


def _quarantine(path: Path) -> Path | None:
    """把损坏文件改名留证，返回新路径。"""
    if not path.exists():
        return None
    base = path.with_name(path.name + ".corrupt-" + str(int(time.time())))
    target = base
    index = 1
    while target.exists():
        target = path.with_name(base.name + "-" + str(index))
        index += 1
    try:
        os.replace(path, target)
        return target
    except OSError:
        return None


def _marker(path: Path) -> Path:
    return path.with_name(path.name + ".corrupt")


def _deleted_marker(path: Path) -> Path:
    return path.with_name(path.name + ".deleted")


def _atomic_write_text(path: Path, payload: str) -> None:
    """Publish text with a same-directory replace, leaving the old file intact."""
    tmp = path.with_name(path.name + ".tmp")
    try:
        with tmp.open("w", encoding="utf-8", newline="") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass


def lock_for(path: Path) -> threading.RLock:
    key = str(path.resolve())
    with _LOCKS_GUARD:
        return _LOCKS.setdefault(key, threading.RLock())


def dump(path: Path, value: Any, *, indent: int | None = 2) -> None:
    """Atomically write JSON and keep the last valid main file as a backup."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(value, ensure_ascii=False, indent=indent)
    backup = path.with_name(path.name + ".bak")
    with lock_for(path):
        if path.exists():
            try:
                previous = path.read_text(encoding="utf-8")
                json.loads(previous)
            except (OSError, UnicodeError, json.JSONDecodeError):
                # Never replace a known-good backup with a corrupt main file.
                pass
            else:
                # Repeated saves of an unchanged snapshot don't advance the
                # recovery point; avoid rewriting and fsyncing the same backup.
                # A changed primary still becomes the backup before replacement.
                if previous != payload:
                    _atomic_write_text(backup, previous)
        _atomic_write_text(path, payload)
        _CORRUPT_PATHS.discard(str(path.resolve()))
        try:
            _marker(path).unlink()
        except FileNotFoundError:
            pass
        try:
            _deleted_marker(path).unlink()
        except FileNotFoundError:
            pass


def delete(path: Path) -> None:
    """Explicitly reset a store without allowing a stale backup to resurrect it."""
    path = Path(path)
    with lock_for(path):
        _atomic_write_text(_deleted_marker(path), "explicitly deleted\n")
        for candidate in (
            path, path.with_name(path.name + ".tmp"),
            path.with_name(path.name + ".bak"),
            path.with_name(path.name + ".bak.tmp"), _marker(path),
        ):
            try:
                candidate.unlink()
            except FileNotFoundError:
                pass
        _CORRUPT_PATHS.discard(str(path.resolve()))


def clear_corrupt(path: Path) -> None:
    """在人工恢复/成功写回后解除本进程的隔离标记。"""
    path = Path(path)
    _CORRUPT_PATHS.discard(str(path.resolve()))
    try:
        _marker(path).unlink()
    except FileNotFoundError:
        pass


def load(path: Path, default: Any) -> Any:
    """Read JSON, falling back to the last atomic backup if needed."""
    path = Path(path)
    resolved = str(path.resolve())
    if resolved in _CORRUPT_PATHS or _marker(path).exists():
        raise DataCorruptionError("数据文件已隔离，需人工确认后恢复：" + str(path))
    with lock_for(path):
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            # An explicit delete has a tombstone; otherwise recover a valid
            # interrupted publication before deciding this is a first-run store.
            if _deleted_marker(path).exists():
                return default
            tmp = path.with_name(path.name + ".tmp")
            backup = path.with_name(path.name + ".bak")
            invalid = []
            for candidate in (tmp, backup):
                try:
                    raw = candidate.read_text(encoding="utf-8")
                    recovered = json.loads(raw)
                except FileNotFoundError:
                    continue
                except (OSError, UnicodeError, json.JSONDecodeError):
                    invalid.append(candidate)
                    continue
                if candidate == tmp:
                    os.replace(tmp, path)
                else:
                    _atomic_write_text(path, raw)
                from nonebot.log import logger

                logger.error("JSON 主文件缺失，已从恢复副本恢复：{} ({})", path, candidate)
                return recovered
            if invalid:
                from nonebot.log import logger

                logger.critical("JSON 主文件缺失且恢复副本损坏：{}；副本={}", path, invalid)
                raise DataCorruptionError("数据文件缺失且恢复副本损坏：" + str(path))
            return default
        except (json.JSONDecodeError, UnicodeError, OSError) as main_error:
            backup = path.with_name(path.name + ".bak")
            try:
                recovered = json.loads(backup.read_text(encoding="utf-8"))
                # 主文件坏了但备份可用：留下错误日志，继续使用可恢复副本。
                from nonebot.log import logger

                logger.error("JSON 文件损坏，已使用备份：{} ({})", path, main_error)
                return recovered
            except (FileNotFoundError, json.JSONDecodeError, UnicodeError, OSError) as backup_error:
                from nonebot.log import logger

                bad_main = _quarantine(path)
                bad_backup = _quarantine(backup)
                _CORRUPT_PATHS.add(resolved)
                try:
                    _marker(path).write_text(
                        "主文件与备份均无法读取，请从控制台备份或人工确认后恢复。\n",
                        encoding="utf-8")
                except OSError:
                    pass
                logger.critical(
                    "JSON 文件和备份都无法读取：{}；主文件={}，备份={}。"
                    "数据已隔离，停止静默使用默认值。",
                    path, bad_main or path, bad_backup or backup,
                )
                raise DataCorruptionError(
                    "数据文件损坏且备份不可用：" + str(path)
                ) from backup_error
