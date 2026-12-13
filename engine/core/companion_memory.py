"""Mem0 / Zep 风格的后台异步原子记忆流（桌面与未来 QQ 共用）。

核心特性：
1. **热路径零延迟**：聊天结束后仅做轻量计数；达到阈值（默认 4 轮有效用户消息）或
   用户主动点击「从近期对话提炼记忆」时，在后台异步调用快模型提取原子事实。
2. **噪声过滤 + 敏感凭据硬拦截**：寒暄废话不入库；密码、密钥、验证码、证件/银行卡号
   硬性拒绝写入长期记忆。
3. **非破坏性时效管理（Temporal Validity）**：新事实与旧事实语义更新或极性冲突时，
   将旧事实标记为 ``active=False, superseded_by=<new_id>, superseded_at=<ts>``，
   而不是互相打架或粗暴删除。
4. **快模型分层**：优先使用 ``runtime.companion_utility_model`` 或 ``config.UTILITY_MODEL``，
   留空则回落主模型 ``config.MODEL``。
"""
from __future__ import annotations

import asyncio
import json
import math
import os
import re
import time
import uuid
from typing import Any

from nonebot.log import logger

from . import chatlog, config, deepseek, desktop_memory as dm, jsonstore, memory, personas, runtime

BATCH_MIN_TURNS = 4
SCAN_RECENT_MESSAGES = 36
MAX_EXTRACT_PER_RUN = 6
_RUNTIME_AUTO_KEY = "companion_auto_memory"
_RUNTIME_MODEL_KEY = "companion_utility_model"
_STATE_FILE = config.DATA_DIR / "companion_memory_state.json"

_CHITCHAT_ONLY = re.compile(
    r"^(?:嗯+|哦+|好(?:的|呀|吧|啦|嘞)?|行|可以|收到|明白|了解|知道了|谢谢(?:你|啦)?|"
    r"哈+|嘿+|嘻+|ok|okay|yes|no|thx|thanks|666|牛|草|汗|泪|赞|[。，、！？!?.~\s]+)$",
    re.I,
)
_SECRET_RE = re.compile(
    r"密码|验证码|密钥|口令|token|api[ _-]?key|secret|sk-[a-z0-9]{8,}|AIza[0-9A-Za-z_-]{10,}|"
    r"身份证|银行卡|支付密码|\b\d{15,19}\b",
    re.I,
)
_VALID_TYPES = frozenset({"fact", "preference", "boundary", "event", "task", "relationship"})

_INFLIGHT: dict[str, asyncio.Task] = {}


def utility_model() -> str:
    """后台轻任务（记忆提炼 / 反思 / 日记 / 日程）使用的快模型；留空回落主模型。"""
    try:
        override = str(runtime.get(_RUNTIME_MODEL_KEY) or "").strip()
        if override:
            return override
    except Exception:  # noqa: BLE001
        pass
    configured = str(getattr(config, "UTILITY_MODEL", "") or "").strip()
    return configured or str(getattr(config, "MODEL", "") or "")


def auto_extract_enabled() -> bool:
    """是否开启桌面聊天后台无感原子记忆提取（默认开启，可随时在记忆页关闭）。"""
    if str(os.getenv("WHALE_DISABLE_BG_MEMORY") or "").strip().lower() in {"1", "true", "yes"}:
        return False
    try:
        val = runtime.get(_RUNTIME_AUTO_KEY)
        if val is not None:
            return bool(val)
    except Exception:  # noqa: BLE001
        pass
    return True


def get_settings() -> dict:
    """返回当前后台记忆与快模型配置。"""
    raw_model = ""
    try:
        raw_model = str(runtime.get(_RUNTIME_MODEL_KEY) or "").strip()
    except Exception:  # noqa: BLE001
        raw_model = ""
    if not raw_model:
        raw_model = str(getattr(config, "UTILITY_MODEL", "") or "").strip()
    return {
        "auto_memory": auto_extract_enabled(),
        "utility_model": raw_model,
        "effective_model": utility_model(),
        "main_model": str(getattr(config, "MODEL", "") or ""),
    }


def save_settings(*, auto_memory: Any = None, utility_model_name: Any = None) -> dict:
    """持久化后台自动记忆开关与快模型选择（无需重启）。"""
    if auto_memory is not None:
        runtime.put(_RUNTIME_AUTO_KEY, bool(auto_memory))
    if utility_model_name is not None:
        clean_model = str(utility_model_name or "").strip()[:120]
        runtime.put(_RUNTIME_MODEL_KEY, clean_model)
    return get_settings()


def _state_file():
    return _STATE_FILE


def _load_state() -> dict:
    raw = jsonstore.load(_state_file(), {})
    return raw if isinstance(raw, dict) else {}


def _save_state(state: dict) -> None:
    try:
        _state_file().parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(_state_file(), state, indent=2)
    except Exception as exc:  # noqa: BLE001
        logger.debug("保存记忆游标状态失败（忽略）: {}", exc)


def _is_meaningful_user_line(text: str) -> bool:
    clean = " ".join(str(text or "").strip().split())
    if len(clean) < 4:
        return False
    if _CHITCHAT_ONLY.fullmatch(clean):
        return False
    if _SECRET_RE.search(clean):
        return False
    if dm.is_memory_veto(clean) or dm.parse_command(clean):
        return False
    return True


def unextracted_messages(scope: str, *, limit: int = SCAN_RECENT_MESSAGES) -> list[dict]:
    """取出本会话自上次提取游标之后的普通聊天消息（自动过滤媒体/撤回/记忆指令/寒暄）。"""
    state = _load_state()
    cursor_ts = float((state.get("scopes") or {}).get(scope, {}).get("last_ts") or 0.0)
    rows = chatlog.recent(scope, limit=limit, for_model=False, include_meta=True)
    out = []
    for row in rows:
        if not isinstance(row, dict) or chatlog.recalled(row):
            continue
        ts = float(row.get("ts") or 0.0)
        if ts <= cursor_ts:
            continue
        role = str(row.get("role") or "")
        if role not in {"user", "assistant"}:
            continue
        meta = row.get("meta") or {}
        if any(meta.get(k) for k in ("desktop_memory_veto", "desktop_memory_command", "desktop_chat_failure")):
            continue
        content = " ".join(str(row.get("content") or "").strip().split())
        if not content:
            continue
        if role == "user" and not _is_meaningful_user_line(content):
            continue
        if role == "assistant" and _SECRET_RE.search(content):
            continue
        out.append({"role": role, "content": content[:320], "ts": ts})
    return out


def count_unextracted_user_turns(scope: str) -> int:
    return sum(1 for row in unextracted_messages(scope) if row["role"] == "user")


def _active_persona_facts(scope: str, persona_id: str) -> list[dict]:
    data = memory._load()
    out = []
    for row in data.get("facts") or []:
        if not isinstance(row, dict) or row.get("active", True) is False:
            continue
        if row.get("review_status") in {"pending", "dismissed"}:
            continue
        if row.get("scope") == scope or (
            persona_id and row.get("desktop_owner") == persona_id
        ):
            out.append(row)
    return out


def ranked_facts(persona_id: str, scope: str, *, query: str = "",
                 limit: int = 10, now: float | None = None) -> list[dict]:
    """按 Stanford Generative Agents 三维度（近因 × 重要度 × 相关性）排序记忆条目。"""
    ts_now = time.time() if now is None else float(now)
    facts = _active_persona_facts(scope, persona_id)
    if not facts:
        return []
    q_grams = memory._grams(query) if query else set()
    scored = []
    for row in facts:
        updated = float(row.get("updated") or row.get("created") or ts_now)
        age_days = max(0.0, (ts_now - updated) / 86400.0)
        recency = math.exp(-age_days / 14.0)  # 14 天半衰尺度
        raw_imp = row.get("importance")
        if raw_imp is None:
            raw_imp = 4.5 if row.get("important") else 3.0
        importance = max(0.2, min(1.0, float(raw_imp) / 5.0))
        if q_grams:
            relevance = memory._jaccard(q_grams, memory._grams(str(row.get("text") or "")))
            score = 0.30 * recency + 0.30 * importance + 0.40 * relevance
        else:
            score = 0.45 * recency + 0.55 * importance
        scored.append((score, updated, row))
    scored.sort(key=lambda pair: (pair[0], pair[1]), reverse=True)
    return [row for _, _, row in scored[:max(1, int(limit or 10))]]


def _parse_json_object(raw: str) -> dict:
    text = str(raw or "").strip()
    if text.startswith("```"):
        text = text.strip("`")
        head, sep, rest = text.partition("\n")
        if sep and head.strip().lower() in {"json", ""}:
            text = rest.strip()
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        text = text[start:end + 1]
    obj = json.loads(text)
    return obj if isinstance(obj, dict) else {}


def _extract_system_prompt(persona_name: str) -> str:
    return (
        f"你是「{persona_name or '鲸鱼娘'}」的后台记忆整理器（参考 Mem0 / Zep 原子记忆原则）。\n"
        "任务：从最近一段对话中，只提炼真正值得长期记住的**关于用户的原子事实**（偏好、习惯、身份、正在做的项目、重要边界、明确经历），以及是否发生了值得记入关系档案的情感里程碑。\n"
        "严格规则：\n"
        "1. 寒暄、附和、临时闲聊、一次性问题、假设/举例/玩梗一律忽略；没值得记的就返回 {\"facts\": []}。\n"
        "2. 严禁记录密码、API Key、验证码、身份证、银行卡、手机号或敏感隐私凭据。\n"
        "3. 每条 fact 用简洁中文第三人称或「用户…」陈述，8–80 字，一条只说一件事。\n"
        "4. 如果用户的新说法**推翻或更新**了「已有记忆」里的某条旧信息（例如从工具 A 改用工具 B），"
        "请在 supersedes 里填上被替代的那条旧记忆原文（或关键短语），系统会把旧条标为过期而不是重复并存。\n"
        "5. 只输出 JSON 对象，格式：\n"
        "{\"facts\":[{\"text\":\"...\",\"type\":\"fact|preference|boundary|event|task|relationship\","
        "\"importance\":1-5,\"supersedes\":\"可选旧记忆原文\"}],"
        "\"bond_signal\":{\"kind\":\"none|deep_talk|collab_win|support|repair|boundary_respected|mild_friction\","
        "\"title\":\"4-16字简短标题\",\"summary\":\"20-60字概括\",\"unlocked_detail\":\"可选相处小默契(8-24字)\"}}\n"
        "6. bond_signal 极度克制：普通闲聊、问答或单句感谢务必设为 kind=\"none\"；只有明确出现走心长谈、共同完成复杂事项、真诚支持、摩擦后的和好、明确边界确认，或明显敷衍/冒犯造成的小摩擦（mild_friction）时才填写。"
    )


def apply_extracted_facts(scope: str, persona_id: str, items: list[dict], *,
                          now: float | None = None) -> dict:
    """将提炼出的原子事实安全写入 memory.json，带去重、凭据过滤与非破坏性时效替代。"""
    ts = time.time() if now is None else float(now)
    added: list[dict] = []
    updated: list[dict] = []
    superseded_ids: list[str] = []
    skipped = 0

    with jsonstore.lock_for(memory.FILE):
        data = memory._load()
        facts = data.setdefault("facts", [])
        changed = False

        for raw in (items or [])[:MAX_EXTRACT_PER_RUN]:
            if not isinstance(raw, dict):
                skipped += 1
                continue
            text = " ".join(str(raw.get("text") or "").strip().split())[:240]
            if len(text) < 4 or _SECRET_RE.search(text) or _CHITCHAT_ONLY.fullmatch(text):
                skipped += 1
                continue
            mem_type = str(raw.get("type") or "").strip().lower()
            if mem_type not in _VALID_TYPES:
                mem_type = memory.infer_type(text, "fact")
            try:
                importance = max(1, min(5, int(round(float(raw.get("importance") or 3)))))
            except (TypeError, ValueError):
                importance = 3
            supersedes_hint = " ".join(str(raw.get("supersedes") or "").strip().split())

            # 1) 查精确或近重复：刷新时间戳和强度，不制造重复条目
            norm_new = memory._norm(text)
            dup = next(
                (
                    row for row in facts
                    if row.get("active", True) is not False
                    and row.get("scope") == scope
                    and (row.get("persona") or "") == (persona_id or "")
                    and (
                        memory._norm(row.get("text")) == norm_new
                        or (
                            len(text) >= memory.MIN_LEN_FOR_MERGE
                            and memory._jaccard(memory._grams(text), memory._grams(row.get("text"))) >= memory.NEAR_DUP
                        )
                    )
                ),
                None,
            )
            if dup is not None:
                dup["updated"] = ts
                dup["last_used"] = ts
                dup["importance"] = max(int(dup.get("importance") or 3), importance)
                if len(text) > len(str(dup.get("text") or "")) and dup.get("source") != "manual":
                    dup["text"] = text
                dup["strength"] = min(1.0, float(dup.get("strength") or 0.7) + 0.08)
                updated.append(dup)
                changed = True
                continue

            new_id = "m_" + uuid.uuid4().hex[:10]

            # 2) 非破坏性时效替代：处理模型明确指出的 supersedes 或极性冲突
            if supersedes_hint:
                hint_grams = memory._grams(supersedes_hint)
                for old in facts:
                    if (
                        old.get("active", True) is False
                        or old.get("scope") != scope
                        or (old.get("persona") or "") != (persona_id or "")
                    ):
                        continue
                    old_text = str(old.get("text") or "")
                    if (
                        supersedes_hint in old_text
                        or old_text in supersedes_hint
                        or (hint_grams and memory._jaccard(hint_grams, memory._grams(old_text)) >= 0.45)
                    ):
                        old["active"] = False
                        old["superseded_by"] = new_id
                        old["superseded_at"] = ts
                        old["updated"] = ts
                        superseded_ids.append(str(old.get("id") or ""))
                        changed = True

            conflict = memory._conflicting_existing(data, scope, text, persona_id or "")
            if conflict is not None and conflict.get("active", True) is not False:
                conflict["active"] = False
                conflict["superseded_by"] = new_id
                conflict["superseded_at"] = ts
                conflict["updated"] = ts
                superseded_ids.append(str(conflict.get("id") or ""))
                changed = True

            # 3) 写入新原子事实（与 desktop_recall / Console 100% 兼容）
            new_row = {
                "id": new_id,
                "scope": scope,
                "persona": persona_id or "",
                "desktop_owner": persona_id or "",
                "kind": "fact",
                "text": text,
                "tags": [mem_type],
                "created": ts,
                "updated": ts,
                "last_used": ts,
                "hits": 0,
                "source": "auto_companion",
                "evidence": "accepted",
                "review_status": "accepted",
                "memory_type": mem_type,
                "importance": importance,
                "important": importance >= 5,
                "confidence": round(0.75 + 0.04 * importance, 2),
                "strength": round(0.60 + 0.08 * importance, 2),
                "expires_at": None,
                "active": True,
            }
            facts.append(new_row)
            added.append(new_row)
            changed = True

        if changed:
            memory._save()
            memory._RECALL_STATE.clear()

    return {
        "added": added,
        "updated": updated,
        "superseded": superseded_ids,
        "skipped": skipped,
    }


def _advance_cursor(scope: str, last_ts: float, *, extracted_count: int = 0) -> None:
    if last_ts <= 0:
        return
    with jsonstore.lock_for(_state_file()):
        state = _load_state()
        scopes = state.setdefault("scopes", {})
        bucket = scopes.setdefault(scope, {})
        bucket["last_ts"] = max(float(bucket.get("last_ts") or 0.0), float(last_ts))
        bucket["last_run_at"] = time.time()
        bucket["since_reflect_added"] = int(bucket.get("since_reflect_added") or 0) + int(extracted_count)
        _save_state(state)


async def extract_recent(scope: str, persona_id: str, *,
                         force: bool = False,
                         model_call=None) -> dict:
    """从最近未提取的聊天记录中异步提炼原子事实。"""
    if not force and not auto_extract_enabled():
        return {"ok": True, "skipped": True, "reason": "disabled", "added": 0, "updated": 0, "superseded": 0}
    if not config.API_KEY and model_call is None:
        return {"ok": False, "error": "尚未配置模型密钥，无法提炼长期记忆"}

    messages = unextracted_messages(scope)
    if force and not messages:
        # 强制提取时允许回头扫最近 30 条（例如用户刚刚升级上来，想从老聊天补提炼）
        rows = chatlog.recent(scope, limit=30, for_model=False, include_meta=True)
        for row in rows:
            if not isinstance(row, dict) or chatlog.recalled(row):
                continue
            role = str(row.get("role") or "")
            if role not in {"user", "assistant"}:
                continue
            content = " ".join(str(row.get("content") or "").strip().split())
            if not content or _SECRET_RE.search(content):
                continue
            if role == "user" and not _is_meaningful_user_line(content):
                continue
            messages.append({"role": role, "content": content[:320], "ts": float(row.get("ts") or 0.0)})

    user_turns = [m for m in messages if m["role"] == "user"]
    if not user_turns:
        return {"ok": True, "skipped": True, "reason": "no_new_messages", "added": 0, "updated": 0, "superseded": 0}
    if not force and len(user_turns) < BATCH_MIN_TURNS:
        return {"ok": True, "skipped": True, "reason": "below_batch_threshold", "added": 0, "updated": 0, "superseded": 0}

    persona_obj = personas.get(persona_id) if persona_id else None
    persona_name = str((persona_obj or {}).get("name") or "鲸鱼娘")
    existing = ranked_facts(persona_id, scope, limit=15)
    existing_lines = [str(f.get("text") or "") for f in existing if f.get("text")]
    dialog_lines = [
        ("用户：" if m["role"] == "user" else f"{persona_name}：") + m["content"]
        for m in messages[-24:]
    ]
    user_payload = (
        "【已有记忆（用于去重和检测新旧替代）】\n"
        + ("\n".join(f"- {x}" for x in existing_lines) if existing_lines else "（暂无）")
        + "\n\n【最近对话片段】\n"
        + "\n".join(dialog_lines)
    )
    chosen_model = utility_model()
    try:
        if model_call is not None:
            raw = await model_call(
                [
                    {"role": "system", "content": _extract_system_prompt(persona_name)},
                    {"role": "user", "content": user_payload},
                ],
                model=chosen_model,
            )
        else:
            raw = await deepseek.chat_text(
                [
                    {"role": "system", "content": _extract_system_prompt(persona_name)},
                    {"role": "user", "content": user_payload},
                ],
                max_tokens=1200,
                model=chosen_model,
            )
        parsed = _parse_json_object(raw)
        items = parsed.get("facts") if isinstance(parsed.get("facts"), list) else []
    except Exception as exc:  # noqa: BLE001
        logger.warning("后台原子记忆提炼失败 [{}]：{}", scope, type(exc).__name__)
        return {"ok": False, "error": f"记忆提炼调用失败：{type(exc).__name__}"}

    result = apply_extracted_facts(scope, persona_id, items)
    max_ts = max(float(m.get("ts") or 0.0) for m in messages)
    _advance_cursor(scope, max_ts, extracted_count=len(result["added"]))

    bond_recorded = None
    bond_raw = parsed.get("bond_signal")
    if isinstance(bond_raw, dict) and str(bond_raw.get("kind") or "") not in {"", "none"}:
        try:
            from . import desktop_relation
            bond_recorded = desktop_relation.record_semantic_bond(scope, persona_id, bond_raw)
        except Exception as exc:  # noqa: BLE001
            logger.debug("语义关系里程碑写入跳过（忽略）: {}", exc)

    # 达到反思阈值（累计新增 >= 3 条）时后台顺手刷新「她眼中的你」
    try:
        state = _load_state()
        since_reflect = int((state.get("scopes") or {}).get(scope, {}).get("since_reflect_added") or 0)
        if since_reflect >= 3:
            from . import companion_reflection
            await companion_reflection.reflect_persona(persona_id, scope, model_call=model_call)
            with jsonstore.lock_for(_state_file()):
                st2 = _load_state()
                st2.setdefault("scopes", {}).setdefault(scope, {})["since_reflect_added"] = 0
                _save_state(st2)
    except Exception as exc:  # noqa: BLE001
        logger.debug("记忆后置反思刷新失败（忽略）: {}", exc)

    logger.info(
        "后台原子记忆提炼完成 [{}]：新增 {} / 刷新 {} / 替代过期 {}（模型：{}）",
        scope, len(result["added"]), len(result["updated"]), len(result["superseded"]), chosen_model,
    )
    return {
        "ok": True,
        "skipped": False,
        "model": chosen_model,
        "added": len(result["added"]),
        "updated": len(result["updated"]),
        "superseded": len(result["superseded"]),
        "items": [x["text"] for x in result["added"]],
        **({"bond_signal": bond_recorded} if bond_recorded else {}),
    }


def maybe_schedule(scope: str, persona_id: str) -> bool:
    """聊天后零阻塞调度：达到批次阈值且无在途任务时起一个后台协程。"""
    if not auto_extract_enabled() or not config.API_KEY:
        return False
    existing = _INFLIGHT.get(scope)
    if existing is not None and not existing.done():
        return False
    try:
        if count_unextracted_user_turns(scope) < BATCH_MIN_TURNS:
            return False
        loop = asyncio.get_running_loop()
    except Exception:  # noqa: BLE001
        return False

    async def _runner():
        try:
            await extract_recent(scope, persona_id, force=False)
        except Exception as exc:  # noqa: BLE001
            logger.debug("后台异步记忆任务异常（忽略）: {}", exc)
        finally:
            _INFLIGHT.pop(scope, None)

    _INFLIGHT[scope] = loop.create_task(_runner())
    return True


def stats(scope: str, persona_id: str) -> dict:
    """返回记忆页概览计数。"""
    data = memory._load()
    active_count = 0
    superseded_count = 0
    for row in data.get("facts") or []:
        if not isinstance(row, dict):
            continue
        owned = row.get("scope") == scope or (persona_id and row.get("desktop_owner") == persona_id)
        if not owned:
            continue
        if row.get("active", True) is False:
            if row.get("superseded_by"):
                superseded_count += 1
        elif row.get("review_status") not in {"pending", "dismissed"}:
            active_count += 1
    return {
        "active_facts": active_count,
        "superseded_facts": superseded_count,
        "unextracted_turns": count_unextracted_user_turns(scope),
    }
