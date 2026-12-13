"""Codex 完整工作记录。

`dshlog` 只适合统计摘要；这里保存 QQ 发给 Codex 的完整请求、结果和错误，
让机器人重启后仍能在控制台查看工作历史。
"""
from __future__ import annotations

import re
import time
import uuid
from datetime import datetime

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "codex_records.json"
MAX_KEEP = 500
MAX_TEXT = 120_000
_cache = None


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {"items": []})
        _cache = raw if isinstance(raw, dict) else {"items": []}
    _cache.setdefault("items", [])
    return _cache


def _save() -> None:
    data = _load()
    data["items"] = data["items"][-MAX_KEEP:]
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, data, indent=1)
    except Exception as e:  # noqa: BLE001
        logger.warning("Codex 工作记录写不进去: {}", e)


def reload() -> None:
    global _cache
    _cache = None


_SECRET = re.compile(
    r"(?i)((?:api[_ -]?key|access[_ -]?token|secret|password)\s*[:=]\s*)[^\s,;]+|sk-[a-z0-9_-]{20,}")


def _clip(value: str, limit: int = MAX_TEXT) -> str:
    text = _SECRET.sub(lambda m: (m.group(1) or "") + "[REDACTED]", str(value or ""))
    return text if len(text) <= limit else text[:limit] + "\n…（已截断）"


def begin(scope: str, prompt: str, thread_id: str = "") -> str:
    record_id = uuid.uuid4().hex
    item = {
        "id": record_id,
        "ts": time.time(),
        "when": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "scope": str(scope),
        "thread_id": str(thread_id or ""),
        "turn_id": "",
        "status": "running",
        "ok": None,
        "prompt": _clip(prompt),
        "answer": "",
        "images": [],
        "elapsed": 0.0,
        "error": "",
    }
    _load()["items"].append(item)
    _save()
    return record_id


def finish(record_id: str, *, thread_id: str = "", turn_id: str = "",
           answer: str = "", images: list | None = None, ok: bool = True,
           elapsed: float = 0.0, error: str = "") -> dict | None:
    for item in reversed(_load()["items"]):
        if item.get("id") != record_id:
            continue
        item.update({
            "thread_id": str(thread_id or item.get("thread_id") or ""),
            "turn_id": str(turn_id or item.get("turn_id") or ""),
            "status": "done" if ok else "failed",
            "ok": bool(ok),
            "answer": _clip(answer),
            "images": [str(x) for x in (images or [])],
            "elapsed": round(float(elapsed or 0), 1),
            "error": _clip(error, 500),
        })
        _save()
        return dict(item)
    return None


def items(scope: str = "") -> list:
    rows = [x for x in _load()["items"] if not scope or x.get("scope") == scope]
    return list(reversed(rows))
