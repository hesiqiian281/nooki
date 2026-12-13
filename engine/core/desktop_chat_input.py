"""Received plain text survives model failure; receipt is NOT memory authority."""
import copy
import hashlib
import time

from . import chatlog, config, jsonstore


class InputConflict(ValueError):
    pass


def message_id(scope: str, request_id: str) -> str:
    return hashlib.sha256((scope + "\0" + request_id).encode()).hexdigest()[:32]


def validate_binding(scope: str, source_id: str, digest: str) -> None:
    # Applies before *all* routes, including switching a failed plain request
    # into a host memory command, quote or attachment with the same request ID.
    with chatlog._SAVE_LOCK:
        for row in (chatlog._load().get(scope) or {}).get("messages", []):
            meta = row.get("meta") or {}
            if (meta.get("desktop_message_id") == source_id and meta.get("desktop_input_pending")
                    and meta["desktop_input_pending"] != digest):
                raise InputConflict("请求编号已绑定其他输入，请发送一条新消息。")


def receive(scope: str, source_id: str, digest: str, text: str, *, style: str = "", source_at=None) -> dict | None:
    if not config.CHATLOG_ENABLED:
        return None
    # Persist before awaiting the model. A failed disk write stops admission and
    # rolls back the in-memory mutation; it must not falsely acknowledge storage.
    chatlog.flush()
    with chatlog._SAVE_LOCK:
        data = chatlog._load()
        slot = data.get(scope) or {}
        for row in slot.get("messages", []):
            meta = row.get("meta") or {}
            if meta.get("desktop_message_id") == source_id:
                if meta.get("desktop_input_pending") != digest or row.get("content") != text:
                    raise InputConflict("请求编号已绑定其他输入，请发送一条新消息。")
                return {"user_message_id": source_id, "input_recorded": True}
        old = copy.deepcopy(data.get(scope))
        slot = chatlog._slot(scope)
        meta = {"desktop_message_id": source_id, "desktop_input_pending": digest,
                "desktop_memory_source": "ineligible"}
        if style:
            meta["desktop_user_parts"] = style
        if source_at:
            meta["desktop_source_at"] = str(source_at)
        row = {"role": "user", "content": text, "ts": time.time(), "meta": meta}
        slot["user_turns"] = chatlog._user_turns(slot) + 1
        slot["messages"].append(row)
        slot["updated"] = row["ts"]
        try:
            jsonstore.dump(chatlog.FILE, data, indent=None)
        except Exception:
            if old is None:
                data.pop(scope, None)
            else:
                data[scope] = old
            raise
    return {"user_message_id": source_id, "input_recorded": True}


def current(scope: str, source_id: str, digest: str) -> bool:
    with chatlog._SAVE_LOCK:
        return any((row.get("meta") or {}).get("desktop_message_id") == source_id
                   and (row.get("meta") or {}).get("desktop_input_pending") == digest
                   for row in (chatlog._load().get(scope) or {}).get("messages", []))


def retained(scope: str, receipt, digest: str):
    return receipt if receipt and current(scope, receipt["user_message_id"], digest) else None
