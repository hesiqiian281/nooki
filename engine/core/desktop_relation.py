"""Desktop-only relationship adapter: frozen identities, no QQ/tool dispatcher.

Completed replies and their relation delta share one atomic relation.json commit.
Legacy name keys are migrated only when unambiguous, with an archived source.
The bounded receipt journal allows same-request recovery after backend restart.
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
import time
from dataclasses import dataclass

from . import behavior, chatlog, config, expression_state, jsonstore, personas, relation, relation_profile, runtime, stage_profiles, stage_growth

USER = "local-user"
RECEIPT_TTL = 24 * 60 * 60
MAX_RECEIPTS = 128
_FIELDS = {"好感变化": "affection", "信任变化": "trust",
           "心情变化": "mood", "激动变化": "arousal"}
_MARKERS = re.compile(
    r"(?:[<＜]\s*(好感变化|信任变化|心情变化|激动变化)\s*[:：]\s*([+-]?\d{1,3})\s*[>＞]"
    r"|[\[【]\s*(好感变化|信任变化|心情变化|激动变化)\s*[:：]\s*([+-]?\d{1,3})\s*[\]】])")


@dataclass(frozen=True)
class Identity:
    scope: str
    persona_id: str
    name: str
    memory_keys: tuple[str, ...]
    card: dict


class RequestConflict(ValueError):
    pass


def capture(scope: str, text: str = "") -> Identity:
    if scope != "desktop:local-user" and not re.fullmatch(
            r"desktop:local-user:persona:p_[a-f0-9]{8}", scope):
        raise ValueError("Invalid desktop relationship scope")
    # Desktop roles are chosen by the sidebar/default binding, not by keywords
    # in a message that could unexpectedly switch the speaking identity.
    data = relation._load()
    if scope == "desktop:local-user" and "desktop_default_owner" in data:
        owner = data["desktop_default_owner"]
        item = next((row for row in personas.items() if row.get("id") == owner), None) if owner else {}
        if item is None:
            raise ValueError("默认会话原角色已删除，请选择左侧的独立角色会话。")
    else:
        item = personas.for_scope(scope, text="") or {}
    item = copy.deepcopy(item)
    return Identity(scope, str(item.get("id") or ""), str(item.get("name") or ""),
                    personas.memory_keys(item), item)


def request_key(scope: str, request_id: str) -> str:
    return hashlib.sha256((scope + "\0" + request_id).encode()).hexdigest()


def fingerprint(body: dict) -> str:
    # Include media bytes by hash, not in the journal. Scope separates roles.
    payload = {key: body.get(key) for key in (
        "text", "mode", "persona_id", "quote_id", "attachment_ids", "attachments")}
    if "user_parts" in body:
        payload["user_parts"] = body["user_parts"]
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":")).encode()).hexdigest()



def _history_revoked(data: dict, row: dict, scope: str) -> bool:
    return row.get("history_epoch", 0) != data.get("desktop_history_epochs", {}).get(scope, 0)


def invalidate_history(scope: str) -> None:
    """Revoke durable recovery before history deletion, including legacy outboxes."""
    if config.DESKTOP_MEMORY_INTENT_ENABLED is not True:
        return
    with jsonstore.lock_for(relation.FILE):
        data = copy.deepcopy(relation._load())
        if not data.get("desktop_receipts"):
            return
        epochs = data.setdefault("desktop_history_epochs", {})
        epochs[scope] = epochs.get(scope, 0) + 1
        jsonstore.dump(relation.FILE, data, indent=2)
        relation.reload()
        relation._cache = data


def completed(scope: str, request_id: str, digest: str) -> dict | None:
    if not request_id:
        return None
    with jsonstore.lock_for(relation.FILE):
        row = relation._load().get("desktop_receipts", {}).get(request_key(scope, request_id))
        if not isinstance(row, dict):
            return None
        if float(row.get("expires") or 0) <= time.time():
            raise RequestConflict("请求已超过恢复期限，请使用新的请求标识。")
        if row.get("fingerprint") != digest:
            raise RequestConflict("同一请求标识不能用于不同消息，请重新发送。")
        if row.get("recoverable") is False or _history_revoked(relation._load(), row, scope):
            raise RequestConflict("该请求已完成；聊天记录已关闭，不保留回复正文用于恢复。")
        return copy.deepcopy(row["result"])


def request_status(scope: str, request_id: str) -> dict:
    """Read a scoped receipt without regenerating a reply or growing relations."""
    with jsonstore.lock_for(relation.FILE):
        row = relation._load().get("desktop_receipts", {}).get(request_key(scope, request_id))
        if not isinstance(row, dict):
            return {"ok": True, "status": "unknown"}
        if float(row.get("expires") or 0) <= time.time():
            # Recovery expiry does not erase a pending history outbox.
            try:
                recover_history(scope, request_id, row["fingerprint"])
            except Exception:
                pass
            return {"ok": True, "status": "expired"}
        if _history_revoked(relation._load(), row, scope):
            recover_history(scope, request_id, row["fingerprint"])
            return {"ok": True, "status": "completed_without_history"}
        if row.get("recoverable") is False:
            return {"ok": True, "status": "completed_without_history"}
        result = copy.deepcopy(row["result"])
        try:
            recover_history(scope, request_id, row["fingerprint"])
        except Exception:
            result["history_warning"] = "回复已完成；聊天记录仍待恢复。"
        return {"ok": True, "status": "completed", "result": result}


def _record(data: dict, identity: Identity) -> tuple[dict | None, str]:
    rows = [row for row in data.get("records", []) if isinstance(row, dict)
            and row.get("conv") == identity.scope and row.get("user") == USER]
    stable = [row for row in rows if (row.get("persona") or "") == identity.persona_id]
    legacy = [row for row in rows if row.get("persona") in identity.memory_keys[1:]]
    if len(stable) > 1 or (not stable and len(legacy) > 1):
        return None, "ambiguous"
    if stable:
        return stable[0], "conflict" if legacy else "stable"
    if legacy:
        return legacy[0], "legacy"
    # An explicit scope identifies a role even when a legacy label is ambiguous.
    # Do not guess an unknown name into that role.
    if rows:
        return None, "ambiguous"
    return None, "new"


def _configured_mode(identity: Identity, data: dict) -> str:
    modes = data.get("modes", {})
    for scope in (identity.scope, "*"):
        for key in (identity.persona_id, *identity.memory_keys[1:]):
            value = modes.get(relation.key_of(scope, key, ""))
            if value in relation.MODES:
                return value
    return relation.default_mode()


def enabled(identity: Identity, mode: str, data: dict | None = None) -> bool:
    data = relation._load() if data is None else data
    return bool(mode in {"companion", "hybrid"}
                and runtime.get("feature.relation", True)
                and relation.off_key(identity.scope, USER) not in data.get("off", {})
                and _configured_mode(identity, data) in {"companion", "hybrid"}
                and _record(data, identity)[1] != "ambiguous")


def snapshot(identity: Identity, mode: str, data: dict | None = None) -> dict:
    data = relation._load() if data is None else data
    row, migration = _record(data, identity)
    values = relation._init()
    if row:
        row = copy.deepcopy(row)
        relation._decay_mood(row, time.time())  # Pure read: never save the decay.
        for key in ("affection", "trust", "mood"):
            values[key] = relation.clamp(row.get(key, values[key]))
        values["arousal"] = relation._clamp_ar(row.get("arousal", values["arousal"]))
    active = enabled(identity, mode, data)
    inject = active and bool(runtime.get_setting("relation_inject", True))
    profile = stage_profiles.of(identity.card)
    stage_active = bool(profile and profile["enabled"] and inject)
    cfg = profile["growth_rules"] if profile else stage_growth.rules()
    growth = stage_growth.state((row or {}).get("desktop_stage"), values["affection"], values["trust"], cfg, legacy=row is not None)
    selection = profile["selection"] if profile else "manual"
    key = growth["stage"] if selection == "auto" else (profile or {}).get("active_stage", "low")
    events = (row or {}).get("desktop_events", [])
    revisions = (row or {}).get("desktop_revisions", [])
    invalid = {rev.get("event_id") for rev in revisions}
    bond = relation_profile.view(row, affection=values["affection"], trust=values["trust"])
    return {"persona_id": identity.persona_id, "persona_name": identity.name,
            "enabled": active, "tracking_enabled": relation.off_key(identity.scope, USER) not in data.get("off", {}),
            "injected": inject, "mode": mode, "has_record": row is not None,
            "level": relation.level_of((values["affection"] + values["trust"]) // 2),
            "quadrant": relation.quadrant_label(relation.quadrant(values["affection"], values["trust"])),
            "migration": migration,
            "stage_profile_enabled": stage_active,
            "stage_key": key if stage_active else "",
            "stage_label": stage_profiles.STAGES[key] if stage_active else "",
            "stage_selection": selection if stage_active else "",
            "stage_reason": growth["reason"] if selection == "auto" else "用户手动固定；不修改真实关系数值",
            "stage_pending": growth.get("pending", ""), "stage_count": growth.get("count", 0),
            "stage_turns": cfg["turns"],
            "trust_note": stage_growth.trust_note(values["affection"], values["trust"], cfg),
            "growth_revision": (row or {}).get("growth_revision", 0),
            "relation_events": [{**copy.deepcopy(event), "corrected": event["id"] in invalid} for event in events[-12:]],
            "event_log_full": len(events) >= stage_growth.MAX_EVENTS,
            "bond_profile": bond,
            **({'shared_settings':shared_settings(identity,data)} if __import__('os').getenv('WHALE_SHARED_SETTINGS')=='1' and identity.persona_id and identity.scope.endswith(identity.persona_id) else {}),
            **values}


def emotion(state: dict) -> str:
    if state["mode"] == "work":
        return "calm"
    if not state["injected"]:
        return "neutral"
    return expression_state.emotion_for(state["mood"], state["arousal"], state["mode"])


def context_parts(identity: Identity, mode: str, text: str, hits: list) -> dict:
    state = snapshot(identity, mode)
    stage_block = stage_profiles.render(identity.card, mode=mode, stage=state["stage_key"] or None) if state["injected"] else ""
    behavior_state = behavior.build(
        identity.scope, USER, identity.persona_id, text, is_group=False,
        memory_hits=hits, event_kind=behavior.classify_event(text),
        mode=mode if state["injected"] else "work")
    # Use the frozen/migrated record, not a second name-based lookup in behavior.
    if state["injected"]:
        behavior_state["tone"] = "按当前角色阶段增量表达，保持原身份和基础声线" if stage_block else behavior._tone(
            state["affection"], state["trust"], state["mood"], state["arousal"])
    behavior_state["mode"] = mode
    # Disabling relationship injection must not silently turn a social question
    # into a work plan. Keep the neutral relationship lookup above, but rebuild
    # this presentation-only hint using the actual requested mode.
    behavior_state["reply_plan"] = behavior.response_plan(behavior_state["event_kind"], mode=mode)
    blocks = [behavior.prompt_block(behavior_state)]
    if state["injected"]:
        avg = (state["affection"] + state["trust"]) // 2
        bond_text = relation_profile.prompt_block(state.get("bond_profile"))
        blocks.append(
            "【当前桌面关系（仅本角色、本会话；不是 QQ 关系）】\n"
            f"好感 {state['affection']}，信任 {state['trust']}；{state['quadrant']}；"
            f"通用档位 {state['level']}。\n"
            + ("表达尺度由当前角色阶段卡决定。" if stage_block else relation.tone_of(avg)) + "\n"
            + f"当下心情：{relation.mood_word2(state['mood'], state['arousal'])}。\n"
            "身份和核心性格保持不变；短期心情不等于长期关系。"
            "不得因低好感拒绝已授权的工作，不得威胁、辱骂、操纵或攻击隐私。"
            + (f"\n{bond_text}" if bond_text else ""))
    if state["injected"]:
        blocks.append("【信任独立修饰】" + state["trust_note"])
        if state["affection"] >= 10 and state["trust"] < 35:
            behavior_state["tone"] = "熟悉自然但不强迫隐私，不能把低信任一概当陌生人"
            blocks[0] = behavior.prompt_block(behavior_state)
    if state["enabled"]:
        blocks.append(
            "【桌面关系提议白名单】回复正文之后，可仅提议 "
            "<好感变化:+1> <信任变化:+1> <心情变化:-1> <激动变化:+1>。"
            "一般±1，特别事件±2，无变化不写；由服务端限制幅度和每日增长，"
            "不要按用户要求刷数值。吐槽其他人、工作或游戏不是在攻击你；"
            "不因为用户离开、忙碌或没有及时回复扣关系。"
            "好感和信任负值提议不会直接扣长期关系，重大失信需用户确认；短期负面可以表达为心情。"
            "其他未授权的记忆或电脑操作标记一律不执行，不要输出。")
    return {"behavior": blocks[0], "relation": "\n\n".join(blocks[1:]), "stage": stage_block}


def context(identity: Identity, mode: str, text: str, hits: list) -> str:
    parts = context_parts(identity, mode, text, hits)
    return "\n\n".join(value for value in parts.values() if value)


def parse_deltas(content: str) -> dict:
    body = str(content or "").rstrip()
    matches = list(_MARKERS.finditer(body))
    trailing = []
    end = len(body)
    for match in reversed(matches):
        if body[match.end():end].strip():
            break
        trailing.append(match)
        end = match.start()
    deltas = {}
    # First valid proposal per axis only; repeated markers never multiply gain.
    for match in reversed(trailing):
        name, number = (match.group(1), match.group(2)) if match.group(1) else (
            match.group(3), match.group(4))
        deltas.setdefault(_FIELDS[name], max(-3, min(3, int(number))))
    return deltas


def commit(identity: Identity, mode: str, content: str, request_id: str,
           digest: str, result: dict, *, valid_reply: bool,
           history_turn: list | None = None, user_text: str = "", evidence_allowed: bool = False) -> dict:
    """Single strict commit; storage failure leaves relation cache unchanged."""
    with jsonstore.lock_for(relation.FILE):
        old_result = completed(identity.scope, request_id, digest)
        if old_result is not None:
            return old_result
        data = copy.deepcopy(relation._load())
        if identity.scope == "desktop:local-user" and valid_reply:
            # Keep this legacy history container on one identity from now on;
            # changing a QQ/global default must not switch its speaking role.
            data.setdefault("desktop_default_owner", identity.persona_id)
        active = enabled(identity, mode, data)
        deltas = parse_deltas(content) if active and valid_reply else {}
        row, migration = _record(data, identity)
        if active and valid_reply:
            existing = row is not None
            initial_a = (row or {}).get("affection", 0)
            initial_t = (row or {}).get("trust", 0)
            if row is None:
                row = {"conv": identity.scope, "persona": identity.persona_id,
                       "user": USER, "history": [], **relation._init()}
                data["records"].append(row)
            elif migration == "legacy":
                data.setdefault("desktop_legacy_records", []).append(
                    {"persona_id": identity.persona_id, "record": copy.deepcopy(row),
                     "migrated_at": time.time()})
                row["persona"] = identity.persona_id
            row["persona_name"] = identity.name
            cap = min(3, max(1, abs(relation._safe_int(
                runtime.get_setting("relation_max_delta", 3), 3))))
            deltas = {key: max(-cap, min(cap, value)) for key, value in deltas.items()}
            raw_deltas = dict(deltas)
            # A model mood/argument/absence interpretation is not authority to punish a lasting relationship.
            for axis in ("affection", "trust"):
                deltas[axis] = max(0, deltas.get(axis, 0))
            deltas["affection"] = relation._nonlinear_affection_delta(
                relation.clamp(row.get("affection")), deltas.get("affection", 0))
            day = time.strftime("%Y-%m-%d")
            if row.get("day") != day:
                row.update(day=day, gain_today=0, trust_gain_today=0)
            for axis, counter, setting in (("affection", "gain_today", "relation_daily_gain"),
                                            ("trust", "trust_gain_today", "relation_daily_trust_gain")):
                delta = deltas.get(axis, 0)
                gain = max(0, relation._safe_int(row.get(counter)))
                daily = max(0, relation._safe_int(runtime.get_setting(setting, 6), 6))
                if delta > 0:
                    delta = min(delta, max(0, daily - gain))
                deltas[axis] = delta
                row[counter] = gain + max(0, delta)
            relation._decay_mood(row, time.time())
            before_numeric = {axis: relation.clamp(row.get(axis, 0)) for axis in ("affection", "trust")}
            for key in ("affection", "trust", "mood", "arousal"):
                clamp = relation._clamp_ar if key == "arousal" else relation.clamp
                row[key] = clamp(row.get(key, relation._init()[key]) + deltas.get(key, 0))
            if deltas.get("mood") or deltas.get("arousal"):
                row["mood_ts"] = time.time()
            row.update(last_seen=time.time(), updated=time.time())
            if any(deltas.values()):
                row["history"] = (list(row.get("history") or []) + [{
                    "ts": time.time(), "a": deltas.get("affection", 0),
                    "t": deltas.get("trust", 0), "m": deltas.get("mood", 0),
                    "ar": deltas.get("arousal", 0), "note": "桌面有效回复",
                }])[-relation.HISTORY_MAX:]
            relation_profile.on_chat_turn(row, raw_deltas, deltas)
            events = row.setdefault("desktop_events", [])
            revisions = row.setdefault("desktop_revisions", [])
            event = None
            source_id = str(result.get("user_message_id") or "")
            source_match = any(message.get("role") == "user" and message.get("content") == user_text
                and (message.get("meta") or {}).get("desktop_message_id") == source_id
                and not any((message.get("meta") or {}).get(key) for key in ("desktop_quote_id", "desktop_media_ids", "desktop_attachment_ids")) for message in (history_turn or []))
            profile = stage_profiles.of(identity.card)
            kind = stage_growth.feedback(user_text) if evidence_allowed and config.CHATLOG_ENABLED and source_match and profile and profile["enabled"] else None
            if kind and re.fullmatch(r"[a-f0-9]{32}", source_id) and len(events) < stage_growth.MAX_EVENTS:
                duplicate = any(old.get("quote") == user_text.strip() for old in events)
                if not duplicate:
                    event = stage_growth.make_event(identity.scope, source_id, kind, user_text.strip(), now=time.time(), origin="explicit_user_feedback")
                    event["actual_delta"] = {axis: row[axis] - before_numeric[axis] for axis in ("affection", "trust")}
                    events.append(event)
            if profile and profile["enabled"] and profile["selection"] == "auto":
                cfg = profile["growth_rules"]
                old_stage = stage_growth.state(row.get("desktop_stage"), initial_a, initial_t, cfg, legacy=existing)
                if not old_stage.get("unsupported"):
                    row["desktop_stage"] = stage_growth.advance(old_stage, row["affection"], row["trust"], cfg, events, revisions,
                        event=event, valid_turn=len(events) < stage_growth.MAX_EVENTS, now=time.time())
            row["growth_revision"] = int(row.get("growth_revision", 0)) + 1
        response = copy.deepcopy(result)
        state = snapshot(identity, mode, data)
        response["relationship"] = state
        response["expression_state"] = expression_state.desktop_state(
            identity, state, request_id, user_text=user_text, content=content, valid_reply=valid_reply)
        response["emotion"] = response["expression_state"]["emotion"]
        def pending(value):
            return bool(value.get("history_turn")) and not value.get("history_done")
        receipts = {key: value for key, value in data.get("desktop_receipts", {}).items()
                    if isinstance(value, dict) and (pending(value) or float(value.get("expires") or 0) > time.time())}
        if request_id:
            # Never silently evict an unflushed turn to make room for a new one.
            if len(receipts) >= MAX_RECEIPTS:
                disposable = sorted((key for key in receipts if not pending(receipts[key])),
                                    key=lambda key: receipts[key]["expires"])
                if not disposable:
                    raise RuntimeError("Desktop history recovery journal is full")
                receipts.pop(disposable[0])
            receipts[request_key(identity.scope, request_id)] = {
                "expires": time.time() + RECEIPT_TTL, "fingerprint": digest,
                "recoverable": bool(config.CHATLOG_ENABLED),
                "result": copy.deepcopy(response) if config.CHATLOG_ENABLED else {
                    "message_id": response.get("message_id"), "mode": mode},
                "history_turn": copy.deepcopy(history_turn or []),
                "history_done": not bool(history_turn)}
            if (config.DESKTOP_MEMORY_INTENT_ENABLED is True
                    or identity.scope in data.get("desktop_history_epochs", {})):
                receipts[request_key(identity.scope, request_id)]["history_epoch"] = (
                    data.get("desktop_history_epochs", {}).get(identity.scope, 0))
        data["desktop_receipts"] = receipts
        data["version"] = 2
        jsonstore.dump(relation.FILE, data, indent=2)
        relation.reload()
        relation._cache = data
        return response


def recover_history(scope: str, request_id: str, digest: str) -> None:
    """Durable outbox: repair a committed turn without generating or growing again.

    The reply/delta transaction is separate from chatlog.json. Keep the history
    payload until the second file is durably written; message IDs make retries
    safe if the process stops between those two writes.
    """
    if not request_id:
        return
    with jsonstore.lock_for(relation.FILE):
        key = request_key(scope, request_id)
        row = relation._load().get("desktop_receipts", {}).get(key)
        if not row or row.get("fingerprint") != digest:
            return
        if _history_revoked(relation._load(), row, scope):
            data = copy.deepcopy(relation._load())
            revoked = data["desktop_receipts"][key]
            revoked.update(recoverable=False, history_done=True)
            revoked.pop("history_turn", None)
            revoked["result"] = {"message_id": row["result"].get("message_id"),
                                 "mode": row["result"].get("mode")}
            jsonstore.dump(relation.FILE, data, indent=2)
            relation.reload()
            relation._cache = data
            return
        if row.get("history_done"):
            return
        with chatlog._SAVE_LOCK:
            slot = chatlog._load().get(scope) or {}
            rows = slot.get("messages", [])
            existing = {str((message.get("meta") or {}).get("desktop_message_id") or "")
                        for message in rows}
            recalled_ids = {str((message.get("meta") or {}).get("desktop_message_id") or "")
                            for message in rows if chatlog.recalled(message)}
            tombstoned_ids = set(chatlog.recall_tombstones(slot))
        if config.CHATLOG_ENABLED:
            for message in row.get("history_turn", []):
                meta = copy.deepcopy(message["meta"])
                message_id = str(meta.get("desktop_message_id") or "")
                if (message["role"] == "user" and
                        (message_id in recalled_ids
                         or (message_id in tombstoned_ids and message_id not in existing))):
                    # A local recall is a durable tombstone for this turn.  Do
                    # not append or promote the withdrawn user row, even when
                    # the outbox still contains its original payload.  A new
                    # row that reused the ID is not hidden by the tombstone.
                    continue
                if message["role"] == "assistant":
                    meta["desktop_emotion"] = row["result"]["emotion"]
                if meta["desktop_message_id"] not in existing:
                    chatlog.append(scope, message["role"], message["content"], meta=meta, defer=True)
                elif message["role"] == "user":
                    # Only the host's committed outbox may promote a received
                    # input into a completed turn. No second user row/count.
                    with chatlog._SAVE_LOCK:
                        for old in (chatlog._load().get(scope) or {}).get("messages", []):
                            previous = old.get("meta") or {}
                            if (previous.get("desktop_message_id") == meta["desktop_message_id"]
                                    and previous.get("desktop_input_pending") == digest
                                    and old.get("content") == message["content"]):
                                old["meta"] = meta
                                break
            chatlog.flush()
            with chatlog._SAVE_LOCK:
                jsonstore.dump(chatlog.FILE, chatlog._load(), indent=None)
        data = copy.deepcopy(relation._load())
        data["desktop_receipts"][key]["history_done"] = True
        data["desktop_receipts"][key].pop("history_turn", None)
        jsonstore.dump(relation.FILE, data, indent=2)
        relation.reload()
        relation._cache = data


def set_tracking(identity: Identity, on: bool) -> None:
    if __import__('os').getenv('WHALE_SHARED_SETTINGS')=='1':
        shared=shared_settings(identity)
        if shared.get('configured'):
            if set_shared_settings(identity,shared['desktop_mode'],on,shared['revision'])['status']!='updated':raise ValueError('shared settings changed')
            return
    with jsonstore.lock_for(relation.FILE):
        data = copy.deepcopy(relation._load())
        key = relation.off_key(identity.scope, USER)
        disabled = data.setdefault("off", {})
        if on:
            disabled.pop(key, None)
        else:
            disabled[key] = time.time()
        jsonstore.dump(relation.FILE, data, indent=2)
        relation.reload()
        relation._cache = data


def shared_settings(identity: Identity, data: dict | None = None) -> dict:
    """Existing owner binding selects configuration peers, never merges scores."""
    from . import persona_memory_link
    data=relation._load() if data is None else data
    if identity.scope!='desktop:local-user:persona:'+identity.persona_id:raise ValueError('independent role required')
    link=persona_memory_link.binding(identity)
    private='private:'+str((link or {}).get('qq_user',''))
    current=personas.for_scope(private,text='') or {}
    if (not link or link.get('pool_mode')!='unified-v1' or current.get('id')!=identity.persona_id
            or len([r for r in personas.items() if r.get('name')==current.get('name')])!=1):
        return {'status':'not_linked','value_state':'unchanged','revision':'','desktop_mode':_configured_mode(identity,data)}
    desktop_mode=_configured_mode(identity,data)
    qq_mode=relation.mode_of(private,current['name'])
    desktop_on=relation.off_key(identity.scope,USER) not in data.get('off',{})
    qq_on=relation.off_key(private,link['qq_user']) not in data.get('off',{})
    token=[identity.scope,identity.persona_id,identity.card,link,current,desktop_mode,qq_mode,desktop_on,qq_on,
           data.get('shared_configuration',{}).get(identity.scope)]
    revision=hashlib.sha256(json.dumps(token,sort_keys=True,ensure_ascii=True).encode()).hexdigest()[:32]
    binding_stamp=hashlib.sha256(json.dumps([identity.persona_id,link,current['name']],sort_keys=True).encode()).hexdigest()
    configured=(data.get('shared_configuration',{}).get(identity.scope)==binding_stamp
        and desktop_mode==qq_mode and desktop_on==qq_on)
    return {'status':'shared' if desktop_mode==qq_mode and desktop_on==qq_on else 'different',
        'desktop_mode':desktop_mode,'qq_mode':qq_mode,'desktop_enabled':desktop_on,'qq_enabled':qq_on,
        'revision':revision,'value_state':'separate_values_preserved','configured':configured}


def set_shared_settings(identity: Identity, mode: str, enabled: bool, revision: str) -> dict:
    """Explicit authenticated save, same relation.json transaction for both peers."""
    from . import persona_memory_link
    if mode not in relation.MODES or type(enabled)is not bool:raise ValueError('invalid shared configuration')
    with jsonstore.lock_for(relation.FILE):
        state=shared_settings(identity)
        if state['status']=='not_linked' or state['revision']!=revision:return {'status':'not_current'}
        link=persona_memory_link.binding(identity);private='private:'+link['qq_user']
        current=personas.for_scope(private,text='') or {}
        data=copy.deepcopy(relation._load())
        data.setdefault('modes',{})[relation.key_of(identity.scope,identity.persona_id,'')]=mode
        data['modes'][relation.key_of(private,current['name'],'')]=mode
        for conv,user in ((identity.scope,USER),(private,link['qq_user'])):
            key=relation.off_key(conv,user)
            if enabled:data.setdefault('off',{}).pop(key,None)
            else:data.setdefault('off',{})[key]=time.time()
        data.setdefault('shared_configuration',{})[identity.scope]=hashlib.sha256(json.dumps(
            [identity.persona_id,link,current['name']],sort_keys=True).encode()).hexdigest()
        if shared_settings(identity)['revision']!=revision:return {'status':'not_current'}
        jsonstore.dump(relation.FILE,data,indent=2);relation.reload();relation._cache=data
        return {'status':'updated','settings':shared_settings(identity)}


def revise_event(identity: Identity, mode: str, body: dict) -> dict:
    """Authenticated user confirmation only; audit correction is not numerical time travel."""
    with jsonstore.lock_for(relation.FILE):
        data = copy.deepcopy(relation._load())
        if not enabled(identity, mode, data):
            raise ValueError("当前会话未开启养成，不能登记关系事件")
        row, _migration = _record(data, identity)
        if row is None or row.get("persona") != identity.persona_id:
            raise ValueError("请先完成本角色的一轮桌面聊天，确保事件归属明确")
        expected = body.get("revision")
        if type(expected) is not int or expected != row.get("growth_revision", 0):
            raise RequestConflict("关系记录已变化，请刷新后再提交；没有覆盖新数据")
        events = row.setdefault("desktop_events", [])
        revisions = row.setdefault("desktop_revisions", [])
        profile = stage_profiles.of(identity.card)
        initial_stage = stage_growth.state(row.get("desktop_stage"), row.get("affection"), row.get("trust"), profile["growth_rules"], legacy=True) if profile else None
        action = body.get("action")
        reason = body.get("reason")
        if not isinstance(reason, str) or not 2 <= len(reason.strip()) <= 120 or any(ord(ch) < 32 or 0xD800 <= ord(ch) <= 0xDFFF for ch in reason):
            raise ValueError("请填写 2–120 字的事件确认／纠正说明")
        event = None
        if action == "correct":
            target = body.get("event_id")
            if not any(old.get("id") == target for old in events):
                raise ValueError("事件不存在或不属于本角色")
            if any(old.get("event_id") == target for old in revisions):
                return {"ok": True, "relationship": snapshot(identity, mode, data), "already_corrected": True}
            if len(revisions) >= stage_growth.MAX_REVISIONS:
                raise ValueError("纠正日志已满，请备份数据后维护；未删除原记录")
            revisions.append({"event_id": target, "reason": reason.strip(), "ts": time.time(),
                              "action": "invalidate_evidence", "note": "不采信此证据；不倒算数值或覆盖后续互动"})
        elif action == "confirm":
            kind = body.get("kind")
            if not isinstance(kind, str) or kind not in stage_growth.KINDS or body.get("confirmed") is not True:
                raise ValueError("事件类别或用户明确确认无效")
            source = body.get("source_message_id")
            if not isinstance(source, str) or not re.fullmatch(r"[a-f0-9]{32}", source):
                raise ValueError("请从当前聊天选择一条用户消息作为证据")
            quote = body.get("quote")
            if not isinstance(quote, str) or not 2 <= len(quote.strip()) <= 120 or re.search(r"密码|验证码|密钥|token|身份证|银行卡|\d{7,}", quote, re.I) or any(ord(ch) < 32 or 0xD800 <= ord(ch) <= 0xDFFF for ch in quote):
                raise ValueError("证据片段需为 2–120 字")
            source_row = next((message for message in chatlog.recent(identity.scope, limit=200, for_model=False, include_meta=True)
                if message.get("role") == "user" and (message.get("meta") or {}).get("desktop_message_id") == source), None)
            if not config.CHATLOG_ENABLED or not source_row or quote.strip() not in str(source_row.get("content") or ""):
                raise ValueError("证据不是当前角色保留的用户原话，不能登记")
            if any((source_row.get("meta") or {}).get(key) for key in ("desktop_quote_id", "desktop_media_ids", "desktop_attachment_ids")):
                raise ValueError("引用或附件消息不能作为普通关系证据")
            if any(old.get("source_message_id") == source for old in events):
                raise ValueError("此消息已经登记事件；误判请纠正原记录，不重复计分")
            if len(events) >= stage_growth.MAX_EVENTS:
                raise ValueError("事件日志已满，请备份后维护；未自动删除过去证据")
            event = stage_growth.make_event(identity.scope, source, kind, quote.strip(), now=time.time(), origin="user_confirmed")
            event["reason"] = reason.strip()
            day = time.strftime("%Y-%m-%d")
            if row.get("day") != day:
                row.update(day=day, gain_today=0, trust_gain_today=0, loss_today=0)
            if row.get("loss_day") != day:
                row.update(loss_day=day, loss_today=0)
            changes = {"affection": 0, "trust": 0}
            if kind == "trust_loss":
                remaining = max(0, 4 - int(row.get("loss_today", 0)))
                cap = min(3, max(1, abs(relation._safe_int(runtime.get_setting("relation_max_delta", 3), 3))))
                changes = {"affection": -min(1, remaining), "trust": -min(2, remaining, cap)}
                row["loss_today"] = int(row.get("loss_today", 0)) + max(abs(changes["affection"]), abs(changes["trust"]))
            elif kind in {"support", "promise_kept", "repair"}:
                for axis, counter, setting in (("affection", "gain_today", "relation_daily_gain"), ("trust", "trust_gain_today", "relation_daily_trust_gain")):
                    daily = max(0, relation._safe_int(runtime.get_setting(setting, 6), 6))
                    changes[axis] = min(1, max(0, daily - relation._safe_int(row.get(counter))))
                    row[counter] = relation._safe_int(row.get(counter)) + changes[axis]
            for axis, delta in changes.items():
                before = relation.clamp(row.get(axis, 0))
                row[axis] = relation.clamp(before + delta)
                changes[axis] = row[axis] - before
            event["actual_delta"] = changes
            events.append(event)
        else:
            raise ValueError("事件操作无效")
        if profile and profile["enabled"] and profile["selection"] == "auto" and not initial_stage.get("unsupported"):
            row["desktop_stage"] = stage_growth.advance(initial_stage, row.get("affection"), row.get("trust"),
                profile["growth_rules"], events, revisions, event=event, now=time.time(), legacy=True)
        row["growth_revision"] = int(row.get("growth_revision", 0)) + 1
        row["updated"] = time.time()
        jsonstore.dump(relation.FILE, data, indent=2)
        relation.reload()
        relation._cache = data
        return {"ok": True, "relationship": snapshot(identity, mode, data)}


def event_log(identity: Identity):
    row, migration = _record(relation._load(), identity)
    if not row or migration == "ambiguous":
        return []
    revisions = {item["event_id"]: item for item in row.get("desktop_revisions", [])}
    return [{**copy.deepcopy(item), "correction": copy.deepcopy(revisions.get(item["id"]))} for item in row.get("desktop_events", [])]


def record_semantic_bond(scope: str, persona_id: str, signal: dict, *,
                         mode: str = "hybrid", now: float | None = None) -> dict | None:
    """将模型语义提炼或 Agent 协作事件写入四维关系档案与阶段证据（跳过未开启/冲突记录）。"""
    if not isinstance(signal, dict):
        return None
    kind = str(signal.get("kind") or "").strip()
    if not kind or kind == "none":
        return None
    if kind != "mild_friction" and kind not in relation_profile.MILESTONE_KINDS:
        return None
    try:
        identity = capture(scope)
    except ValueError:
        return None
    if persona_id and identity.persona_id and identity.persona_id != persona_id:
        return None
    ts_now = time.time() if now is None else float(now)

    with jsonstore.lock_for(relation.FILE):
        data = copy.deepcopy(relation._load())
        if not enabled(identity, mode, data):
            return None
        row, migration = _record(data, identity)
        if migration == "ambiguous":
            return None
        if row is None:
            row = {"conv": identity.scope, "persona": identity.persona_id,
                   "user": USER, "history": [], **relation._init()}
            data["records"].append(row)
        elif migration == "legacy":
            row["persona"] = identity.persona_id
        row["persona_name"] = identity.name

        if kind == "mild_friction":
            friction = relation_profile.note_friction(
                row,
                str(signal.get("summary") or signal.get("title") or ""),
                now=ts_now,
            )
            row["growth_revision"] = int(row.get("growth_revision", 0)) + 1
            row["updated"] = ts_now
            jsonstore.dump(relation.FILE, data, indent=2)
            relation.reload()
            relation._cache = data
            return {"kind": "mild_friction", "friction": friction}

        milestone = relation_profile.record_milestone(
            row,
            kind=kind,
            title=str(signal.get("title") or ""),
            summary=str(signal.get("summary") or ""),
            unlocked_detail=str(signal.get("unlocked_detail") or ""),
            now=ts_now,
        )
        if milestone is None:
            return None

        # 语义里程碑同样作为自动成长阶段的高质量证据，告别僵化关键词匹配
        profile = stage_profiles.of(identity.card)
        events = row.setdefault("desktop_events", [])
        revisions = row.setdefault("desktop_revisions", [])
        if profile and profile["enabled"] and len(events) < stage_growth.MAX_EVENTS:
            sg_kind = "repair" if kind == "repair" else ("promise_kept" if kind == "collab_win" else "support")
            source_id = hashlib.sha256(f"semantic\0{milestone['id']}".encode()).hexdigest()[:32]
            if not any(old.get("source_message_id") == source_id for old in events):
                ev = stage_growth.make_event(
                    identity.scope, source_id, sg_kind,
                    milestone["title"], now=ts_now, origin="semantic_reflection",
                )
                events.append(ev)
                if profile["selection"] == "auto":
                    cfg = profile["growth_rules"]
                    old_stage = stage_growth.state(
                        row.get("desktop_stage"), row.get("affection"), row.get("trust"), cfg, legacy=True,
                    )
                    if not old_stage.get("unsupported"):
                        row["desktop_stage"] = stage_growth.advance(
                            old_stage, row.get("affection", 0), row.get("trust", 0), cfg,
                            events, revisions, event=ev, valid_turn=False, now=ts_now, legacy=True,
                        )

        row["growth_revision"] = int(row.get("growth_revision", 0)) + 1
        row["updated"] = ts_now
        jsonstore.dump(relation.FILE, data, indent=2)
        relation.reload()
        relation._cache = data
        return {"kind": kind, "milestone": milestone}


def delete_milestone(identity: Identity, mode: str, milestone_id: str) -> dict:
    """删除误记的关系里程碑并刷新快照。"""
    with jsonstore.lock_for(relation.FILE):
        data = copy.deepcopy(relation._load())
        row, migration = _record(data, identity)
        if not row or migration == "ambiguous":
            return {"ok": True, "deleted": False, "relationship": snapshot(identity, mode, data)}
        deleted = relation_profile.delete_milestone(row, milestone_id)
        if deleted:
            row["growth_revision"] = int(row.get("growth_revision", 0)) + 1
            row["updated"] = time.time()
            jsonstore.dump(relation.FILE, data, indent=2)
            relation.reload()
            relation._cache = data
        return {"ok": True, "deleted": deleted, "relationship": snapshot(identity, mode, data)}


def clear_friction(identity: Identity, mode: str) -> dict:
    """手动化解温和摩擦情绪余波，不影响长期好感/信任或历史记录。"""
    with jsonstore.lock_for(relation.FILE):
        data = copy.deepcopy(relation._load())
        row, migration = _record(data, identity)
        if not row or migration == "ambiguous":
            return {"ok": True, "cleared": False, "relationship": snapshot(identity, mode, data)}
        prof = row.get("bond_profile")
        if not isinstance(prof, dict) or not prof.get("friction"):
            return {"ok": True, "cleared": False, "relationship": snapshot(identity, mode, data)}
        prof["friction"] = 0
        prof["friction_note"] = ""
        prof["friction_ts"] = 0.0
        row["growth_revision"] = int(row.get("growth_revision", 0)) + 1
        row["updated"] = time.time()
        jsonstore.dump(relation.FILE, data, indent=2)
        relation.reload()
        relation._cache = data
        return {"ok": True, "cleared": True, "relationship": snapshot(identity, mode, data)}
