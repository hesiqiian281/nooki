"""读写 .env，保留注释和原有顺序（控制台保存设置用）。"""
import re
import os
import threading
from pathlib import Path

from nonebot.log import logger

from . import config

FILE = Path(os.getenv("BOT_ENV_FILE") or config.PROJECT_ROOT / ".env").expanduser().resolve()
_LINE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)\s*=")
_LOCK = threading.RLock()


def read_raw() -> str:
    try:
        return FILE.read_text(encoding="utf-8")
    except OSError:
        return ""


def _read_for_update() -> str:
    """Do not turn an unreadable existing file into an empty replacement."""
    try:
        return FILE.read_text(encoding="utf-8")
    except FileNotFoundError:
        return ""


def _atomic_write(text: str) -> None:
    """Atomically replace .env; do not create another long-lived secrets backup."""
    FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = FILE.with_name(FILE.name + ".tmp")
    try:
        with tmp.open("w", encoding="utf-8", newline="") as stream:
            stream.write(text)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp, FILE)
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass


def values() -> dict:
    """把 .env 解析成 {KEY: value}（跳过注释和空行）。"""
    out = {}
    for line in read_raw().splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if "=" in s:
            k, _, v = s.partition("=")
            out[k.strip()] = v.strip()
    return out


def write(updates: dict, *, strict: bool = False) -> list:
    """就地更新若干键；不存在的追加到文件末尾。返回实际改动的键。"""
    with _LOCK:
        try:
            lines = _read_for_update().splitlines()
            done = set()
            changed = []
            for i, line in enumerate(lines):
                m = _LINE.match(line)
                if not m:
                    continue
                key = m.group(1)
                if key in updates:
                    new = str(updates[key])
                    old = line.split("=", 1)[1] if "=" in line else ""
                    if old.strip() != new.strip():
                        changed.append(key)
                    lines[i] = key + "=" + new
                    done.add(key)
            for key, val in updates.items():
                if key not in done:
                    lines.append(key + "=" + str(val))
                    changed.append(key)
            _atomic_write("\n".join(lines) + "\n")
            return changed
        except OSError as e:
            logger.warning("写 .env 失败，原文件保持不变: {}", e)
            if strict:
                raise
            return []


def remove(keys, *, strict: bool = False) -> list:
    """删除指定键，恢复配置层对缺省值的默认语义。"""
    wanted = {str(key).strip() for key in (keys or ()) if str(key).strip()}
    if not wanted:
        return []
    with _LOCK:
        try:
            lines = _read_for_update().splitlines()
            kept = []
            removed = []
            for line in lines:
                match = _LINE.match(line)
                if match and match.group(1) in wanted:
                    removed.append(match.group(1))
                    continue
                kept.append(line)
            if not removed:
                return []
            _atomic_write("\n".join(kept) + "\n")
            return list(dict.fromkeys(removed))
        except OSError as e:
            logger.warning("删除 .env 配置失败，原文件保持不变: {}", e)
            if strict:
                raise
            return []
