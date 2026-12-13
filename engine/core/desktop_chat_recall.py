"""Desktop-local recall of one user message.

This module never calls a model, QQ/OneBot, memory or relationship mutation.
A recall only rewrites the local desktop chatlog row: the user's visible text is
removed, the row keeps its stable ID/timestamp and is marked ``desktop_recalled``.
The original text is kept in a small, bounded, same-scope journal solely so an
explicit re-edit request can return it as ``edit_text``.  The journal is not a
message row: model context, history, quote resolution, memory source checks and
natural-memory capture all read only ``slot["messages"]`` and never that journal.

No file deletion is performed.  Attachments, already-confirmed memories,
relationship/API settlement and any QQ message are outside this operation.
"""
from __future__ import annotations

import copy
import math
import re
import time

from . import chatlog, jsonstore

MESSAGE_RE = re.compile(r"[a-f0-9]{32}")
SCOPE_RE = re.compile(r"desktop:local-user(?::persona:p_[a-f0-9]{8})?")
MODES = frozenset({"work", "companion", "hybrid"})
EDIT_SLOT = "desktop_recall_edits"
EDIT_TTL = 24 * 60 * 60
EDIT_MAX = 16
MAX_EDIT_CHARS = 8000

LOCAL_ONLY_NOTICE = (
    "仅从本机聊天记录撤回这条消息；不会撤回已经发给模型的请求、QQ 消息，"
    "也不会抹除已经确认的长期记忆、关系变化或附件文件。"
)

# Process-local only. Recall uses this to fail closed while a reply is being
# generated in the same scope instead of waiting for that reply and then
# recalling behind the user's back.
_ACTIVE_GENERATIONS: dict[str, int] = {}


class RecallError(ValueError):
    pass


class RecallNotFound(RecallError):
    pass


class RecallConflict(RecallError):
    pass


def reset_generations() -> None:
    """Test/process reset hook; never called by a request handler."""
    _ACTIVE_GENERATIONS.clear()


def generation_started(scope: str) -> None:
    key = str(scope or "")
    _ACTIVE_GENERATIONS[key] = _ACTIVE_GENERATIONS.get(key, 0) + 1


def generation_finished(scope: str) -> None:
    key = str(scope or "")
    count = _ACTIVE_GENERATIONS.get(key, 0)
    if count <= 1:
        _ACTIVE_GENERATIONS.pop(key, None)
    else:
        _ACTIVE_GENERATIONS[key] = count - 1


def generation_in_progress(scope: str) -> bool:
    return _ACTIVE_GENERATIONS.get(str(scope or ""), 0) > 0


def message_id_valid(value) -> bool:
    return type(value) is str and MESSAGE_RE.fullmatch(value) is not None


def _number(value, default=0.0):
    try:
        result = float(value)
        return result if math.isfinite(result) else default
    except (TypeError, ValueError):
        return default


def _row_meta(row: dict) -> dict:
    meta = row.get("meta")
    return meta if isinstance(meta, dict) else {}


def _find_user_row(slot: dict, message_id: str) -> dict | None:
    for row in slot.get("messages") or []:
        if not isinstance(row, dict):
            continue
        if str(_row_meta(row).get("desktop_message_id") or "") != message_id:
            continue
        if row.get("role") != "user":
            raise RecallConflict("只能撤回当前用户自己发送的消息。")
        return row
    return None


def _prune_edits(edits, now: float) -> dict:
    result = {}
    for key, value in (edits if isinstance(edits, dict) else {}).items():
        if not message_id_valid(key) or not isinstance(value, dict):
            continue
        text = value.get("text")
        expires = _number(value.get("expires"))
        if (type(text) is not str or not text or len(text) > MAX_EDIT_CHARS
                or expires <= now):
            continue
        result[key] = copy.deepcopy(value)
    if len(result) > EDIT_MAX:
        keep = sorted(result, key=lambda key: _number(result[key].get("at")))[-EDIT_MAX:]
        result = {key: result[key] for key in keep}
    return result


def _read_edit(slot: dict, message_id: str, now: float):
    edits = slot.get(EDIT_SLOT) if isinstance(slot, dict) else None
    entry = (edits or {}).get(message_id) if isinstance(edits, dict) else None
    if not isinstance(entry, dict):
        return None
    text = entry.get("text")
    expires = _number(entry.get("expires"))
    if (type(text) is not str or not text or len(text) > MAX_EDIT_CHARS
            or expires <= now):
        return None
    return entry


def _receipt(*, message_id: str, mode: str, row: dict, now: float, replayed: bool,
             edit: dict | None, summary_cleared: bool, summary_status: str) -> dict:
    text = str((edit or {}).get("text") or "")
    expires = _number((edit or {}).get("expires")) or None
    meta = _row_meta(row)
    recalled_at = _number(meta.get("desktop_recalled_ts"), now)
    return {
        "ok": True,
        "recalled": True,
        "local_only": True,
        "message_id": message_id,
        "role": "user",
        "mode": mode,
        "ts": row.get("ts"),
        "recalled_at": recalled_at,
        "replayed": replayed,
        "edit_text": text,
        "edit_text_available": bool(text),
        "edit_text_expires_at": expires,
        "summary_cleared": summary_cleared,
        "summary_status": summary_status,
        "notice": LOCAL_ONLY_NOTICE,
    }


def recall(scope: str, message_id: str, *, mode: str = "hybrid", now: float | None = None) -> dict:
    """Recall one local user message; never waits for or touches generation.

    Raises RecallNotFound for a message outside this scope, RecallConflict for
    an assistant/already-empty row (except an idempotent replay) or a busy
    operation, and propagates storage errors after restoring the in-memory row.
    """
    if type(scope) is not str or not SCOPE_RE.fullmatch(scope):
        raise RecallError("撤回作用域无效")
    if not message_id_valid(message_id):
        raise RecallError("撤回消息标识无效")
    if mode not in MODES:
        raise RecallError("当前模式无效")
    now = time.time() if now is None else now

    # A previous 80ms chatlog writer must finish before we take the snapshot;
    # otherwise it could publish the pre-recall row after this transaction.
    chatlog.flush()
    with chatlog._SAVE_LOCK:
        data = chatlog._load()
        slot = data.get(scope)
        if not isinstance(slot, dict):
            raise RecallNotFound("这条消息已不在当前聊天记录中。")
        row = _find_user_row(slot, message_id)
        if row is None:
            raise RecallNotFound("这条消息已不在当前聊天记录中。")
        old_slot = copy.deepcopy(slot)
        meta = row.setdefault("meta", {})
        if not isinstance(meta, dict):
            meta = row["meta"] = {}

        if chatlog.recalled(row):
            # Idempotent replay: no write, no relationship/memory/API effect.
            edit = _read_edit(slot, message_id, now)
            status = str((edit or {}).get("summary_status") or "")
            if not status:
                status = "cleared_exact_match" if (edit or {}).get("summary_cleared") else "unknown"
            return _receipt(message_id=message_id, mode=mode, row=row, now=now,
                            replayed=True, edit=edit,
                            summary_cleared=bool((edit or {}).get("summary_cleared")),
                            summary_status=status)

        original = str(row.get("content") or "")
        if not original:
            raise RecallConflict("这条消息已在本地撤回或没有可重新编辑的原文。")

        summary = str(slot.get("summary") or "")
        if not summary:
            summary_status = "none"
        elif original in summary:
            summary_status = "cleared_exact_match"
        else:
            summary_status = "kept_no_exact_match"
        summary_cleared = summary_status == "cleared_exact_match"
        edits = _prune_edits(slot.get(EDIT_SLOT), now)
        edits[message_id] = {
            "text": original,
            "at": now,
            "expires": now + EDIT_TTL,
            "summary_cleared": summary_cleared,
            "summary_status": summary_status,
        }

        edits = _prune_edits(edits, now)
        # Only this row changes.  In particular, do not touch other messages,
        # the assistant reply, memory facts, relationship records or media.
        row["content"] = ""
        meta.pop("desktop_input_pending", None)
        meta.pop("desktop_user_parts", None)
        meta["desktop_message_id"] = message_id
        meta["desktop_recalled"] = True
        meta["desktop_recalled_ts"] = now
        slot[EDIT_SLOT] = edits
        chatlog.record_recall_tombstone(slot, message_id, now)
        slot["updated"] = now
        if summary_cleared:
            # The current row is still in messages, so a stored summary cannot
            # normally cover it.  If the exact withdrawn text nevertheless
            # appears there (legacy/duplicate compaction), drop that derived
            # summary entirely rather than leave a model-context residual.
            slot["summary"] = ""

        try:
            jsonstore.dump(chatlog.FILE, data, indent=None)
        except Exception:
            # Atomic file writes leave the previous file intact; restore the
            # in-memory slot so this process does not claim a failed recall.
            data[scope] = old_slot
            raise

        return _receipt(message_id=message_id, mode=mode, row=row, now=now,
                        replayed=False, edit=edits[message_id],
                        summary_cleared=summary_cleared, summary_status=summary_status)
