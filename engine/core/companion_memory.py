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
from datetime import date, datetime, timedelta
from typing import Any

from nonebot.log import logger

from . import chatlog, config, deepseek, desktop_memory as dm, jsonstore, memory, personas, runtime

BATCH_MIN_TURNS = 4
SCAN_RECENT_MESSAGES = 36
MAX_EXTRACT_PER_RUN = 6
L1_CORE_CAP = 40
L2_ARC_ACTIVE_CAP = 10
L2_PAUSE_AFTER_DAYS = 14
L1_CONSOLIDATE_BATCH = 20
FOLLOW_UP_MAX_ACTIVE = 3
FOLLOW_UP_EXPIRE_HOURS = 48
SENSORY_GAME_THRESHOLD_MIN = 300
SENSORY_MUSIC_NIGHTS_THRESHOLD = 3
_RUNTIME_AUTO_KEY = "companion_auto_memory"
_RUNTIME_MODEL_KEY = "companion_utility_model"
_STATE_FILE = config.DATA_DIR / "companion_memory_state.json"

_VALID_TIERS = frozenset({"L1_core", "L2_arc", "L3_milestone"})
_VALID_STATUSES = frozenset({"active", "paused", "resolved"})
_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_ARC_RESOLVED_CUES = (
    "已完成", "做完了", "已解决", "修好了", "已修好", "上线了", "发布了", "已发布",
    "通关了", "已通关", "结束了", "收尾了", "完结", "告一段落", "搞定了", "通过了", "考完了",
)
_FOLLOW_UP_CUE_RE = re.compile(
    r"(明天(?:早上|上午|中午|下午|晚上)?|明早|明晚|后天(?:早上|上午|下午|晚上)?|大后天|今晚|今天晚上)"
    r"(?:要|得|会|准备|打算|有|去)?([^。！？!?；;\n]{2,26})",
)
_FOLLOW_UP_EVENT_WORDS = (
    "开会", "答辩", "面试", "考试", "测验", "汇报", "演示", "上线", "发布", "提交", "交作业",
    "体检", "看病", "复查", "出发", "出差", "演出", "比赛", "打完", "通关", "收尾", "签约", "约了", "见",
)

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


def _extract_system_prompt(persona_name: str, *, today_iso: str = "") -> str:
    today_hint = today_iso or date.today().isoformat()
    return (
        f"你是「{persona_name or '鲸鱼娘'}」的后台记忆整理器（三层零向量记忆架构：L1 核心画像 / L2 活跃脉络 / L3 里程碑）。\n"
        f"今天日期：{today_hint}。\n"
        "任务：从最近一段对话中，只提炼值得长期记住的原子事实、近期活跃事项脉络、近期可回访的轻伏笔，以及关系情感里程碑。\n"
        "严格规则：\n"
        "1. 寒暄、附和、临时闲聊、一次性问题、假设/举例/玩梗一律忽略；没值得记的就返回 {\"facts\": [], \"follow_ups\": []}。\n"
        "2. 严禁记录密码、API Key、验证码、身份证、银行卡、手机号或敏感隐私凭据。\n"
        "3. 每条 fact 用简洁中文陈述，8–80 字，一条只说一件事。\n"
        "4. 分层与脉络字段：\n"
        "   - tier: \"L1_core\"（长期偏好/雷区/身份/稳定习惯）| \"L2_arc\"（正在推进的项目/课程/游戏/近期目标）| \"L3_milestone\"（完结总结或高光瞬间）。\n"
        "   - arc_key: L2 事项给稳定的短英文键（如 \"arc:nooki\"、\"arc:db_course\"），同事项新进展复用同一个 arc_key，系统会自动替代旧阶段只留最新进度。\n"
        "   - status: \"active\" | \"paused\" | \"resolved\"（事项完结/修好/通关填 \"resolved\"，系统会自动压入 L3 里程碑）。\n"
        "   - follow_up_due: 若涉及明确近期节点可填 YYYY-MM-DD，否则 null。\n"
        "5. 若新说法推翻或更新已有记忆，在 supersedes 填被替代旧记忆原文或关键短语。\n"
        "6. 只输出 JSON 对象，格式：\n"
        "{\"facts\":[{\"text\":\"...\",\"type\":\"fact|preference|boundary|event|task|relationship\","
        "\"tier\":\"L1_core|L2_arc|L3_milestone\",\"arc_key\":\"\",\"status\":\"active|paused|resolved\","
        "\"follow_up_due\":null,\"importance\":1-5,\"supersedes\":\"可选旧记忆原文\"}],"
        "\"follow_ups\":[{\"topic\":\"简短事项(4-20字)\",\"due_date\":\"YYYY-MM-DD\"}],"
        "\"bond_signal\":{\"kind\":\"none|deep_talk|collab_win|support|repair|boundary_respected|mild_friction\","
        "\"title\":\"4-16字简短标题\",\"summary\":\"20-60字概括\",\"unlocked_detail\":\"可选相处小默契(8-24字)\"}}\n"
        "7. follow_ups 仅在用户明确提到近 7 天内具体节点（如明天下午开会、后天答辩、今晚打完这关）时填写，否则返回空数组；bond_signal 保持极度克制。"
    )


def _normalize_arc_key(raw: Any) -> str:
    s = re.sub(r"[^a-zA-Z0-9_\u4e00-\u9fff:-]+", "_", str(raw or "").strip().lower()).strip("_:")
    if not s:
        return ""
    if not s.startswith("arc:"):
        s = "arc:" + s
    return s[:48]


def _normalize_due_date(raw: Any) -> str | None:
    s = str(raw or "").strip()
    if not _ISO_DATE_RE.fullmatch(s):
        return None
    try:
        date.fromisoformat(s)
        return s
    except ValueError:
        return None


def _is_resolved_arc(text: str, explicit_status: str) -> bool:
    if explicit_status == "resolved":
        return True
    if explicit_status in {"active", "paused"}:
        return False
    return any(cue in str(text or "") for cue in _ARC_RESOLVED_CUES)


def _find_matching_active_arc(
    facts: list[dict],
    scope: str,
    persona_id: str,
    arc_key: str,
    text: str,
) -> list[dict]:
    """查找同一会话+角色下匹配同一活跃 L2 脉络的旧条目（优先精确 arc_key，次选高重合度同项目）。"""
    matches: list[dict] = []
    t_grams = memory._grams(text)
    for row in facts:
        if row.get("active", True) is False:
            continue
        if row.get("scope") != scope or (row.get("persona") or "") != (persona_id or ""):
            continue
        if row.get("tier") != "L2_arc":
            continue
        row_key = str(row.get("arc_key") or "")
        if arc_key and row_key and row_key == arc_key:
            matches.append(row)
            continue
        if not arc_key and t_grams:
            sim = memory._jaccard(t_grams, memory._grams(str(row.get("text") or "")))
            if sim >= 0.42:
                matches.append(row)
    return matches


def maintain_memory_tiers(scope: str, persona_id: str, *, now: float | None = None) -> dict:
    """维护三层记忆健康度：L2 超过 14 天未提自动转为 paused 降权，活跃 L2 维持上限 10 条。"""
    ts = time.time() if now is None else float(now)
    paused_ids: list[str] = []
    with jsonstore.lock_for(memory.FILE):
        data = memory._load()
        facts = data.setdefault("facts", [])
        changed = False
        active_arcs: list[dict] = []

        for row in facts:
            if not isinstance(row, dict) or row.get("active", True) is False:
                continue
            if row.get("scope") != scope or (row.get("persona") or "") != (persona_id or ""):
                continue
            memory._ensure_meta(row)
            if row.get("tier") != "L2_arc":
                continue
            if row.get("status") != "active":
                continue
            updated = float(row.get("updated") or row.get("created") or ts)
            age_days = max(0.0, (ts - updated) / 86400.0)
            if age_days > L2_PAUSE_AFTER_DAYS and not row.get("desktop_pinned"):
                row["status"] = "paused"
                row["paused_at"] = ts
                paused_ids.append(str(row.get("id") or ""))
                changed = True
            else:
                active_arcs.append(row)

        if len(active_arcs) > L2_ARC_ACTIVE_CAP:
            active_arcs.sort(
                key=lambda r: (
                    1 if r.get("desktop_pinned") else 0,
                    float(r.get("updated") or r.get("created") or 0.0),
                ),
                reverse=True,
            )
            for overflow in active_arcs[L2_ARC_ACTIVE_CAP:]:
                if overflow.get("desktop_pinned"):
                    continue
                overflow["status"] = "paused"
                overflow["paused_at"] = ts
                paused_ids.append(str(overflow.get("id") or ""))
                changed = True

        if changed:
            memory._save()
            memory._RECALL_STATE.clear()
    return {"paused": paused_ids, "active_l2_count": min(len(active_arcs), L2_ARC_ACTIVE_CAP)}


def apply_extracted_facts(scope: str, persona_id: str, items: list[dict], *,
                          now: float | None = None) -> dict:
    """将提炼出的原子事实安全写入 memory.json，支持三层分层、L2 同脉络单活推进、L3 完结沉淀与非破坏性替代。"""
    ts = time.time() if now is None else float(now)
    added: list[dict] = []
    updated: list[dict] = []
    superseded_ids: list[str] = []
    milestones: list[dict] = []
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
            arc_key = _normalize_arc_key(raw.get("arc_key"))
            explicit_status = str(raw.get("status") or raw.get("arc_status") or "").strip().lower()
            raw_status = explicit_status if explicit_status in _VALID_STATUSES else "active"
            follow_up_due = _normalize_due_date(raw.get("follow_up_due"))
            raw_tier = str(raw.get("tier") or "").strip()
            if raw_tier not in _VALID_TIERS:
                raw_tier = memory.infer_tier(text, mem_type, "fact", arc_key=arc_key, status=raw_status)
            if arc_key and raw_tier == "L1_core":
                raw_tier = "L2_arc"

            # 0) L2 活跃脉络同 arc_key 推进 / 完结沉淀 L3（保证同项目只留最新 1 条活跃脉络，绝不碎片打架）
            if raw_tier == "L2_arc" or arc_key:
                matching_arcs = _find_matching_active_arc(facts, scope, persona_id or "", arc_key, text)
                resolved_now = _is_resolved_arc(text, explicit_status if explicit_status in _VALID_STATUSES else "")
                if matching_arcs or resolved_now:
                    new_id = "m_" + uuid.uuid4().hex[:10]
                    effective_arc_key = arc_key or next((str(m.get("arc_key") or "") for m in matching_arcs if m.get("arc_key")), "")
                    # Exact duplicate text on an unresolved arc -> just bump timestamp
                    if not resolved_now and len(matching_arcs) == 1 and memory._norm(matching_arcs[0].get("text")) == memory._norm(text):
                        dup_arc = matching_arcs[0]
                        dup_arc["updated"] = ts
                        dup_arc["last_used"] = ts
                        dup_arc["status"] = "active"
                        dup_arc["importance"] = max(int(dup_arc.get("importance") or 3), importance)
                        if follow_up_due:
                            dup_arc["follow_up_due"] = follow_up_due
                        updated.append(dup_arc)
                        changed = True
                        continue

                    for old_arc in matching_arcs:
                        old_arc["active"] = False
                        old_arc["status"] = "resolved" if resolved_now else old_arc.get("status", "active")
                        old_arc["superseded_by"] = new_id
                        old_arc["superseded_at"] = ts
                        old_arc["updated"] = ts
                        superseded_ids.append(str(old_arc.get("id") or ""))
                        changed = True

                    target_tier = "L3_milestone" if resolved_now else "L2_arc"
                    target_status = "resolved" if resolved_now else ("paused" if raw_status == "paused" else "active")
                    new_row = {
                        "id": new_id,
                        "scope": scope,
                        "persona": persona_id or "",
                        "desktop_owner": persona_id or "",
                        "kind": "fact",
                        "text": text,
                        "tags": list(dict.fromkeys([mem_type, target_tier] + ([effective_arc_key] if effective_arc_key else []))),
                        "tier": target_tier,
                        "arc_key": effective_arc_key,
                        "status": target_status,
                        "follow_up_due": None if resolved_now else follow_up_due,
                        "created": ts,
                        "updated": ts,
                        "last_used": ts,
                        "hits": 0,
                        "source": "auto_companion",
                        "evidence": "accepted",
                        "review_status": "accepted",
                        "memory_type": mem_type,
                        "importance": max(importance, 4 if resolved_now else importance),
                        "important": importance >= 5,
                        "confidence": round(0.75 + 0.04 * importance, 2),
                        "strength": round(0.62 + 0.08 * importance, 2),
                        "expires_at": None,
                        "active": True,
                    }
                    facts.append(new_row)
                    added.append(new_row)
                    if resolved_now:
                        milestones.append(new_row)
                    changed = True
                    continue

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
                memory._ensure_meta(dup)
                if follow_up_due:
                    dup["follow_up_due"] = follow_up_due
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
                "tags": [mem_type, raw_tier],
                "tier": raw_tier,
                "arc_key": arc_key,
                "status": "resolved" if raw_tier == "L3_milestone" else raw_status,
                "follow_up_due": follow_up_due,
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
            if raw_tier == "L3_milestone":
                milestones.append(new_row)
            changed = True

        if changed:
            memory._save()
            memory._RECALL_STATE.clear()

    if added or updated:
        maintain_memory_tiers(scope, persona_id or "", now=ts)

    return {
        "added": added,
        "updated": updated,
        "superseded": superseded_ids,
        "milestones": milestones,
        "skipped": skipped,
    }


def _heuristic_merge_cluster(cluster: list[dict]) -> str:
    """无模型或离线兜底时的语义碎片合并：去重拼接核心表述并保留最新优先。"""
    ordered = sorted(cluster, key=lambda r: (int(r.get("importance") or 3), float(r.get("updated") or 0)), reverse=True)
    primary = str(ordered[0].get("text") or "").strip().rstrip("。；;")
    extras: list[str] = []
    base_grams = memory._grams(primary)
    for row in ordered[1:]:
        cand = str(row.get("text") or "").strip().rstrip("。；;")
        if not cand or cand in primary or primary in cand:
            continue
        if memory._jaccard(base_grams, memory._grams(cand)) >= 0.78:
            continue
        extras.append(cand)
        if len(primary) + sum(len(x) + 1 for x in extras) >= 110:
            break
    merged = "；".join([primary, *extras])[:140]
    return merged


async def consolidate_l1_core(
    scope: str,
    persona_id: str,
    *,
    force: bool = False,
    now: float | None = None,
    dt: datetime | None = None,
    model_call=None,
) -> dict:
    """L1 稳定画像定期蒸馏合并：每新增 20 条、超 40 条硬上限或周日空闲时合并重叠碎片。"""
    ts = time.time() if now is None else float(now)
    now_dt = dt or datetime.fromtimestamp(ts)
    state = _load_state()
    bucket = (state.get("scopes") or {}).get(scope, {})
    since_added = int(bucket.get("since_consolidate_added") or 0)
    last_consolidate = float(bucket.get("last_consolidate_at") or 0.0)
    sunday_due = now_dt.weekday() == 6 and (ts - last_consolidate) >= 6 * 86400

    with jsonstore.lock_for(memory.FILE):
        data = memory._load()
        facts = data.setdefault("facts", [])
        l1_rows = []
        for row in facts:
            if not isinstance(row, dict) or row.get("active", True) is False:
                continue
            if row.get("scope") != scope or (row.get("persona") or "") != (persona_id or ""):
                continue
            memory._ensure_meta(row)
            if row.get("tier") == "L1_core":
                l1_rows.append(row)

    over_cap = len(l1_rows) > L1_CORE_CAP
    if not force and not over_cap and since_added < L1_CONSOLIDATE_BATCH and not sunday_due:
        return {"ok": True, "skipped": True, "reason": "threshold_not_met", "merged_groups": 0, "superseded": 0}

    # Build overlapping clusters among non-pinned auto L1 facts (strip generic "用户" prefix before bigram check)
    def _topic_grams(row: dict) -> set:
        raw = str(row.get("text") or "").strip()
        if raw.startswith("用户的"):
            raw = raw[3:]
        elif raw.startswith("用户"):
            raw = raw[2:]
        return memory._grams(raw)

    mergeable = [r for r in l1_rows if not r.get("desktop_pinned")]
    used: set[str] = set()
    clusters: list[list[dict]] = []
    for i, a in enumerate(mergeable):
        aid = str(a.get("id") or "")
        if not aid or aid in used:
            continue
        ga = _topic_grams(a)
        group = [a]
        for b in mergeable[i + 1:]:
            bid = str(b.get("id") or "")
            if not bid or bid in used:
                continue
            if (a.get("memory_type") or "fact") != (b.get("memory_type") or "fact"):
                continue
            gb = _topic_grams(b)
            if ga and gb and len(ga & gb) >= 3 and memory._jaccard(ga, gb) >= 0.24:
                group.append(b)
                used.add(bid)
        if len(group) >= 2:
            used.add(aid)
            clusters.append(group)

    merged_texts: list[str] = []
    if clusters and (config.API_KEY or model_call is not None):
        chosen_model = utility_model()
        prompt_lines = []
        for idx, grp in enumerate(clusters[:6], 1):
            prompt_lines.append(f"组{idx}：\n" + "\n".join(f"- {r.get('text')}" for r in grp))
        sys_p = (
            "你是记忆蒸馏器。请把下面每一组语义重叠的用户碎片事实，各合并为 1 条精炼、准确、不丢失核心偏好的中文陈述（10–80 字）。\n"
            "只输出 JSON：{\"merged\": [\"组1合并后\", \"组2合并后\"]}"
        )
        try:
            if model_call is not None:
                raw = await model_call(
                    [{"role": "system", "content": sys_p}, {"role": "user", "content": "\n\n".join(prompt_lines)}],
                    model=chosen_model,
                )
            else:
                raw = await deepseek.chat_text(
                    [{"role": "system", "content": sys_p}, {"role": "user", "content": "\n\n".join(prompt_lines)}],
                    max_tokens=800,
                    model=chosen_model,
                )
            parsed = _parse_json_object(raw)
            arr = parsed.get("merged") if isinstance(parsed.get("merged"), list) else []
            merged_texts = [" ".join(str(x or "").strip().split())[:180] for x in arr]
        except Exception as exc:  # noqa: BLE001
            logger.debug("L1 蒸馏快模型调用失败，使用本地聚合兜底：{}", type(exc).__name__)
            merged_texts = []

    superseded_ids: list[str] = []
    created_ids: list[str] = []
    archived_cap_ids: list[str] = []

    with jsonstore.lock_for(memory.FILE):
        data = memory._load()
        facts = data.setdefault("facts", [])
        by_id = {str(r.get("id") or ""): r for r in facts if isinstance(r, dict)}
        changed = False

        for idx, grp in enumerate(clusters[:6]):
            live_grp = [by_id.get(str(r.get("id") or "")) for r in grp]
            live_grp = [r for r in live_grp if r is not None and r.get("active", True) is not False]
            if len(live_grp) < 2:
                continue
            distilled = merged_texts[idx] if idx < len(merged_texts) and len(merged_texts[idx]) >= 4 else _heuristic_merge_cluster(live_grp)
            if not distilled or _SECRET_RE.search(distilled):
                continue
            merged_id = "m_" + uuid.uuid4().hex[:10]
            max_imp = max(int(r.get("importance") or 3) for r in live_grp)
            mem_type = str(live_grp[0].get("memory_type") or "fact")
            for old in live_grp:
                old["active"] = False
                old["superseded_by"] = merged_id
                old["superseded_at"] = ts
                old["updated"] = ts
                superseded_ids.append(str(old.get("id") or ""))
            facts.append({
                "id": merged_id,
                "scope": scope,
                "persona": persona_id or "",
                "desktop_owner": persona_id or "",
                "kind": "fact",
                "text": distilled,
                "tags": [mem_type, "L1_core", "consolidated"],
                "tier": "L1_core",
                "arc_key": "",
                "status": "active",
                "follow_up_due": None,
                "created": ts,
                "updated": ts,
                "last_used": ts,
                "hits": sum(int(r.get("hits") or 0) for r in live_grp),
                "source": "consolidated",
                "evidence": "accepted",
                "review_status": "accepted",
                "memory_type": mem_type,
                "importance": max_imp,
                "important": max_imp >= 5,
                "confidence": 0.88,
                "strength": 0.90,
                "expires_at": None,
                "active": True,
            })
            created_ids.append(merged_id)
            changed = True

        # Enforce L1 hard cap 40 (prefer archiving lowest-importance oldest non-pinned auto facts)
        live_l1 = [
            r for r in facts
            if isinstance(r, dict)
            and r.get("active", True) is not False
            and r.get("scope") == scope
            and (r.get("persona") or "") == (persona_id or "")
            and r.get("tier") == "L1_core"
        ]
        if len(live_l1) > L1_CORE_CAP:
            live_l1.sort(
                key=lambda r: (
                    1 if r.get("desktop_pinned") else 0,
                    1 if r.get("source") in {"manual", "confirmed"} else 0,
                    int(r.get("importance") or 3),
                    float(r.get("updated") or r.get("created") or 0.0),
                ),
                reverse=True,
            )
            for extra in live_l1[L1_CORE_CAP:]:
                if extra.get("desktop_pinned"):
                    continue
                extra["active"] = False
                extra["status"] = "paused"
                extra["archived_reason"] = "l1_cap"
                extra["updated"] = ts
                archived_cap_ids.append(str(extra.get("id") or ""))
                changed = True

        if changed:
            memory._save()
            memory._RECALL_STATE.clear()

    with jsonstore.lock_for(_state_file()):
        st = _load_state()
        sb = st.setdefault("scopes", {}).setdefault(scope, {})
        sb["since_consolidate_added"] = 0
        sb["last_consolidate_at"] = ts
        _save_state(st)

    return {
        "ok": True,
        "skipped": False,
        "merged_groups": len(created_ids),
        "created_ids": created_ids,
        "superseded": len(superseded_ids),
        "superseded_ids": superseded_ids,
        "archived_for_cap": len(archived_cap_ids),
    }


def extract_follow_up_candidates(text: str, now_dt: datetime | None = None) -> list[dict]:
    """零模型开销从用户原话识别近期明确节点（如「明天下午要开会」「今晚打完这关」）。"""
    clean = " ".join(str(text or "").strip().split())
    if len(clean) < 4 or _SECRET_RE.search(clean):
        return []
    dt = now_dt or datetime.now()
    today = dt.date()
    out: list[dict] = []
    seen: set[str] = set()
    for match in _FOLLOW_UP_CUE_RE.finditer(clean):
        when_word = match.group(1)
        body = match.group(2).strip("，,、：:的了呀啊呢吧 ")
        if len(body) < 2 or not any(w in body for w in _FOLLOW_UP_EVENT_WORDS):
            continue
        if when_word.startswith("大后天"):
            due = today + timedelta(days=3)
        elif when_word.startswith("后天"):
            due = today + timedelta(days=2)
        elif when_word.startswith("明"):
            due = today + timedelta(days=1)
        else:
            due = today
        topic = body[:24]
        key = f"{due.isoformat()}:{memory._norm(topic)}"
        if key in seen:
            continue
        seen.add(key)
        out.append({"topic": topic, "due_date": due.isoformat(), "source_text": clean[:80]})
    return out


def _prune_follow_ups_in_place(items: list[dict], today: date) -> list[dict]:
    """清理超过到期日 48 小时未触发的过期钩子（绝不翻旧账），保留最近记录。"""
    kept: list[dict] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        due_str = _normalize_due_date(item.get("due_date"))
        if not due_str:
            continue
        due_d = date.fromisoformat(due_str)
        if not item.get("asked") and (today - due_d).days > (FOLLOW_UP_EXPIRE_HOURS // 24):
            item["expired"] = True
        kept.append(item)
    return kept[-24:]


def add_follow_up_hook(
    persona_id: str,
    topic: str,
    due_date: str,
    *,
    source_text: str = "",
    now_ts: float | None = None,
    dt: datetime | None = None,
) -> dict | None:
    """写入轻量伏笔钩子（单角色最多保留 3 条有效未问钩子，自动去重）。"""
    clean_topic = " ".join(str(topic or "").strip().split())[:36]
    due_str = _normalize_due_date(due_date)
    if len(clean_topic) < 2 or not due_str or _SECRET_RE.search(clean_topic):
        return None
    ts = time.time() if now_ts is None else float(now_ts)
    today = (dt or datetime.fromtimestamp(ts)).date()
    due_d = date.fromisoformat(due_str)
    if due_d < today or (due_d - today).days > 14:
        return None

    pid = str(persona_id or "").strip()
    with jsonstore.lock_for(_state_file()):
        st = _load_state()
        hooks_map = st.setdefault("follow_ups", {})
        items = _prune_follow_ups_in_place(list(hooks_map.get(pid) or []), today)
        t_grams = memory._grams(clean_topic)
        for existing in items:
            if existing.get("asked") or existing.get("expired"):
                continue
            if (
                existing.get("due_date") == due_str
                and (
                    memory._norm(existing.get("topic")) == memory._norm(clean_topic)
                    or (t_grams and memory._jaccard(t_grams, memory._grams(str(existing.get("topic") or ""))) >= 0.5)
                )
            ):
                hooks_map[pid] = items
                _save_state(st)
                return existing

        hook = {
            "id": "fu_" + uuid.uuid4().hex[:10],
            "topic": clean_topic,
            "due_date": due_str,
            "created_ts": ts,
            "asked": False,
            "asked_at": 0.0,
            "expired": False,
            "source_text": str(source_text or "")[:80],
        }
        items.append(hook)
        active = [x for x in items if not x.get("asked") and not x.get("expired")]
        if len(active) > FOLLOW_UP_MAX_ACTIVE:
            # Keep the 3 soonest/newest active hooks; expire the rest cleanly
            active.sort(key=lambda x: (str(x.get("due_date") or "9999-99-99"), -float(x.get("created_ts") or 0)))
            drop_ids = {x["id"] for x in active[FOLLOW_UP_MAX_ACTIVE:]}
            for item in items:
                if item.get("id") in drop_ids:
                    item["expired"] = True
        hooks_map[pid] = items[-24:]
        _save_state(st)
    return hook


def capture_turn_follow_ups(persona_id: str, user_text: str, *, now_ts: float | None = None, dt: datetime | None = None) -> list[dict]:
    """零开销捕捉单轮聊天中的明确近期伏笔节点。"""
    ts = time.time() if now_ts is None else float(now_ts)
    now_dt = dt or datetime.fromtimestamp(ts)
    created: list[dict] = []
    for cand in extract_follow_up_candidates(user_text, now_dt):
        h = add_follow_up_hook(
            persona_id,
            cand["topic"],
            cand["due_date"],
            source_text=cand.get("source_text", ""),
            now_ts=ts,
            dt=now_dt,
        )
        if h:
            created.append(h)
    return created


def list_follow_up_hooks(
    persona_id: str,
    *,
    include_inactive: bool = False,
    now_ts: float | None = None,
    dt: datetime | None = None,
) -> list[dict]:
    ts = time.time() if now_ts is None else float(now_ts)
    today = (dt or datetime.fromtimestamp(ts)).date()
    pid = str(persona_id or "").strip()
    with jsonstore.lock_for(_state_file()):
        st = _load_state()
        hooks_map = st.setdefault("follow_ups", {})
        raw = list(hooks_map.get(pid) or [])
        pruned = _prune_follow_ups_in_place(raw, today)
        if pruned != raw:
            hooks_map[pid] = pruned
            _save_state(st)
    if include_inactive:
        return pruned
    return [x for x in pruned if not x.get("asked") and not x.get("expired")]


def peek_due_follow_up(persona_id: str, *, now_ts: float | None = None, dt: datetime | None = None) -> dict | None:
    """非破坏性查看今天已到期（且未超过 48 小时过期窗口）的轻伏笔钩子。"""
    ts = time.time() if now_ts is None else float(now_ts)
    today = (dt or datetime.fromtimestamp(ts)).date()
    active = list_follow_up_hooks(persona_id, include_inactive=False, now_ts=ts, dt=dt)
    due = []
    for item in active:
        due_d = date.fromisoformat(item["due_date"])
        if due_d <= today and (today - due_d).days <= (FOLLOW_UP_EXPIRE_HOURS // 24):
            due.append(item)
    if not due:
        return None
    due.sort(key=lambda x: (str(x.get("due_date") or ""), float(x.get("created_ts") or 0)))
    return dict(due[0])


def consume_due_follow_up(
    persona_id: str,
    hook_id: str = "",
    *,
    now_ts: float | None = None,
    dt: datetime | None = None,
) -> dict | None:
    """消费到期伏笔钩子并立即标记 asked=True，绝不重复触发。"""
    ts = time.time() if now_ts is None else float(now_ts)
    today = (dt or datetime.fromtimestamp(ts)).date()
    pid = str(persona_id or "").strip()
    with jsonstore.lock_for(_state_file()):
        st = _load_state()
        hooks_map = st.setdefault("follow_ups", {})
        items = _prune_follow_ups_in_place(list(hooks_map.get(pid) or []), today)
        target = None
        for item in items:
            if item.get("asked") or item.get("expired"):
                continue
            due_d = date.fromisoformat(item["due_date"])
            if due_d > today or (today - due_d).days > (FOLLOW_UP_EXPIRE_HOURS // 24):
                continue
            if hook_id and item.get("id") != hook_id:
                continue
            target = item
            break
        if target is None:
            hooks_map[pid] = items
            _save_state(st)
            return None
        target["asked"] = True
        target["asked_at"] = ts
        hooks_map[pid] = items
        _save_state(st)
        return dict(target)


def record_sensory_signal(
    scope: str,
    persona_id: str,
    *,
    kind: str,
    label: str,
    minutes: float = 0.0,
    now_ts: float | None = None,
    dt: datetime | None = None,
) -> dict:
    """0-Token 感官偏好沉淀：某游戏累计 >= 5h 写入 L2_arc；连续 3 晚播同歌手/曲风写入 L1 偏好。"""
    ts = time.time() if now_ts is None else float(now_ts)
    now_dt = dt or datetime.fromtimestamp(ts)
    clean_label = " ".join(str(label or "").strip().split())[:36]
    if len(clean_label) < 2 or _SECRET_RE.search(clean_label):
        return {"ok": True, "promoted": False, "reason": "invalid_label"}
    norm_key = memory._norm(clean_label)[:32]
    if not norm_key:
        return {"ok": True, "promoted": False, "reason": "empty_key"}

    pid = str(persona_id or "").strip()
    promoted_fact = None

    with jsonstore.lock_for(_state_file()):
        st = _load_state()
        sensory = st.setdefault("sensory", {}).setdefault(pid or scope, {"games": {}, "music": {}})

        if kind == "game_session":
            add_min = max(0.0, min(600.0, float(minutes or 0.0)))
            entry = sensory.setdefault("games", {}).setdefault(
                norm_key,
                {"label": clean_label, "total_minutes": 0.0, "promoted": False, "updated_ts": ts},
            )
            entry["label"] = clean_label
            entry["total_minutes"] = round(float(entry.get("total_minutes") or 0.0) + add_min, 1)
            entry["updated_ts"] = ts
            should_promote = (not entry.get("promoted")) and entry["total_minutes"] >= SENSORY_GAME_THRESHOLD_MIN
            if should_promote:
                entry["promoted"] = True
            _save_state(st)
            if should_promote:
                res = apply_extracted_facts(
                    scope,
                    pid,
                    [{
                        "text": f"用户最近常玩《{clean_label}》（累计已玩满 5 小时）",
                        "type": "event",
                        "tier": "L2_arc",
                        "arc_key": f"arc:game_{norm_key[:20]}",
                        "status": "active",
                        "importance": 3,
                    }],
                    now=ts,
                )
                promoted_fact = (res.get("added") or res.get("updated") or [None])[0]
            return {
                "ok": True,
                "kind": kind,
                "total_minutes": entry["total_minutes"],
                "promoted": bool(promoted_fact),
                "fact_id": str((promoted_fact or {}).get("id") or ""),
            }

        if kind == "evening_music":
            is_evening = now_dt.hour >= 18 or now_dt.hour < 4
            if not is_evening:
                return {"ok": True, "kind": kind, "promoted": False, "reason": "not_evening"}
            night_day = (now_dt.date() - timedelta(days=1)).isoformat() if now_dt.hour < 4 else now_dt.date().isoformat()
            entry = sensory.setdefault("music", {}).setdefault(
                norm_key,
                {"label": clean_label, "nights": [], "promoted": False, "updated_ts": ts},
            )
            entry["label"] = clean_label
            nights = [str(d) for d in (entry.get("nights") or []) if str(d)]
            if night_day not in nights:
                nights.append(night_day)
            nights = nights[-10:]
            entry["nights"] = nights
            entry["updated_ts"] = ts
            should_promote = (not entry.get("promoted")) and len(nights) >= SENSORY_MUSIC_NIGHTS_THRESHOLD
            if should_promote:
                entry["promoted"] = True
            _save_state(st)
            if should_promote:
                res = apply_extracted_facts(
                    scope,
                    pid,
                    [{
                        "text": f"用户晚上听歌常循环 {clean_label}",
                        "type": "preference",
                        "tier": "L1_core",
                        "status": "active",
                        "importance": 3,
                    }],
                    now=ts,
                )
                promoted_fact = (res.get("added") or res.get("updated") or [None])[0]
            return {
                "ok": True,
                "kind": kind,
                "nights_count": len(nights),
                "promoted": bool(promoted_fact),
                "fact_id": str((promoted_fact or {}).get("id") or ""),
            }

    return {"ok": True, "promoted": False, "reason": "unknown_kind"}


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
        bucket["since_consolidate_added"] = int(bucket.get("since_consolidate_added") or 0) + int(extracted_count)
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

    # Phase 4: Collect both LLM-extracted follow_ups AND zero-LLM rule candidates from user turns
    follow_ups_added: list[dict] = []
    raw_fus = parsed.get("follow_ups") if isinstance(parsed.get("follow_ups"), list) else []
    for fu in raw_fus[:FOLLOW_UP_MAX_ACTIVE]:
        if not isinstance(fu, dict):
            continue
        h = add_follow_up_hook(persona_id, str(fu.get("topic") or ""), str(fu.get("due_date") or ""))
        if h:
            follow_ups_added.append(h)
    for item in items:
        if isinstance(item, dict) and item.get("follow_up_due"):
            h = add_follow_up_hook(persona_id, str(item.get("text") or "")[:24], str(item.get("follow_up_due") or ""))
            if h:
                follow_ups_added.append(h)
    for m in user_turns[-8:]:
        follow_ups_added.extend(capture_turn_follow_ups(persona_id, m.get("content", "")))

    # Auto L1 distillation when batch reaches 20 or L1 exceeds 40 or Sunday idle
    try:
        await consolidate_l1_core(scope, persona_id, force=False, model_call=model_call)
    except Exception as exc:  # noqa: BLE001
        logger.debug("L1 自动蒸馏跳过（忽略）: {}", exc)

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
        "milestones": len(result.get("milestones") or []),
        "follow_ups_added": len(follow_ups_added),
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
    """返回记忆页概览计数（含三层分层与活跃伏笔钩子）。"""
    data = memory._load()
    active_count = 0
    superseded_count = 0
    tiers = {"L1_core": 0, "L2_arc": 0, "L2_paused": 0, "L3_milestone": 0}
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
            t = str(row.get("tier") or memory.infer_tier(row.get("text", ""), row.get("memory_type", "fact"), row.get("kind", "fact")))
            if t == "L2_arc":
                if row.get("status") == "paused":
                    tiers["L2_paused"] += 1
                else:
                    tiers["L2_arc"] += 1
            elif t == "L3_milestone":
                tiers["L3_milestone"] += 1
            else:
                tiers["L1_core"] += 1
    return {
        "active_facts": active_count,
        "superseded_facts": superseded_count,
        "unextracted_turns": count_unextracted_user_turns(scope),
        "tiers": tiers,
        "follow_ups": list_follow_up_hooks(persona_id),
    }
