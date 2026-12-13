"""Persistent, scope-isolated tracker for explicit character commitments."""
from __future__ import annotations

import re
import time
import uuid
from datetime import date

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "promises.json"
_cache = None


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
        _cache.setdefault("items", [])
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as exc:  # noqa: BLE001
        logger.warning("承诺清单保存失败: {}", exc)


def reload() -> None:
    global _cache
    _cache = None


def items(scope: str = "", *, include_done: bool = False) -> list[dict]:
    rows = list(_load().get("items") or [])
    if scope:
        rows = [x for x in rows if x.get("scope") == scope]
    if not include_done:
        rows = [x for x in rows if x.get("status", "open") == "open"]
    return sorted(rows, key=lambda x: float(x.get("created") or 0))


def add(scope: str, text: str) -> dict | None:
    value = " ".join(str(text or "").split())[:160]
    if not scope or len(value) < 2:
        return None
    data = _load()
    normalized = re.sub(r"\W+", "", value.casefold())
    for row in data["items"]:
        if (row.get("scope") == scope and row.get("status", "open") == "open"
                and re.sub(r"\W+", "", str(row.get("text") or "").casefold()) == normalized):
            return dict(row)
    item = {"id": "p_" + uuid.uuid4().hex[:8], "scope": scope,
            "text": value, "created": time.time(), "status": "open"}
    data["items"].append(item)
    # Keep every open commitment. Bound only the closed history so an old,
    # still-open item cannot disappear when new promises are added.
    open_items = [row for row in data["items"]
                  if row.get("status", "open") == "open"]
    closed_items = [row for row in data["items"]
                    if row.get("status", "open") != "open"]
    data["items"] = open_items + closed_items[-1000:]
    _save()
    return dict(item)


def complete(scope: str, item_id: str) -> dict | None:
    for row in _load().get("items") or []:
        if row.get("scope") == scope and row.get("id") == item_id and row.get("status", "open") == "open":
            row["status"] = "done"
            row["completed"] = time.time()
            _save()
            return dict(row)
    return None


def dismiss(scope: str, item_id: str) -> bool:
    data = _load()
    before = len(data.get("items") or [])
    data["items"] = [x for x in data.get("items") or []
                     if not (x.get("scope") == scope and x.get("id") == item_id)]
    if len(data["items"]) == before:
        return False
    _save()
    return True


def set_due(scope: str, item_id: str, due: str) -> dict | None:
    """Set an explicit calendar date; never infer a deadline from a vague promise."""
    day = date.fromisoformat(due)
    if day < date.today():
        raise ValueError("日期不能早于今天")
    for row in _load().get("items") or []:
        if (row.get("scope") == scope and row.get("id") == item_id
                and row.get("status", "open") == "open"):
            row["due"] = day.isoformat()
            _save()
            return dict(row)
    return None


def due_items(scope: str, *, day: str | None = None) -> list[dict]:
    """Only this person's due commitments; read-only, no unsolicited send."""
    today = day or date.today().isoformat()
    return [row for row in items(scope) if row.get("due") and row["due"] <= today]


def pending_proactive(scope: str, *, day: str | None = None) -> dict | None:
    """One explicit, due private commitment not yet nudged today."""
    if not scope.startswith("private:"):
        return None
    today = day or date.today().isoformat()
    return next((row for row in due_items(scope, day=today)
                 if row.get("last_proactive_day") != today), None)


def mark_proactive(scope: str, item_id: str, *, day: str | None = None) -> bool:
    """Mark only after QQ accepted the private send."""
    today = day or date.today().isoformat()
    for row in _load().get("items") or []:
        if (row.get("scope") == scope and row.get("id") == item_id
                and row.get("status", "open") == "open"
                and row.get("due") and row["due"] <= today):
            row["last_proactive_day"] = today
            _save()
            return True
    return False
