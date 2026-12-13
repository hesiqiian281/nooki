"""四维关系档案与语义里程碑（Plan B + Plan C）：
1. 熟络度 / 信任默契 / 共同经历权重 / 温和情绪余波（摩擦与修复，不随意扣除长期好感/信任）；
2. 由模型语义提炼与 Agent 协作自然解锁关系里程碑与相处默契，告别僵化关键词正则；
3. 支持在 UI 查看与手动删除误记里程碑，不破坏现有 relation.json 兼容与数值护栏。
"""
from __future__ import annotations

import copy
import hashlib
import math
import re
import time
import uuid
from typing import Any

MILESTONE_KINDS: dict[str, str] = {
    "deep_talk": "走心长谈",
    "collab_win": "并肩完成任务",
    "support": "明确支持与肯定",
    "repair": "化解摩擦与和好",
    "boundary_respected": "尊重彼此边界",
}

MAX_MILESTONES = 32
MAX_UNLOCKED = 16
MAX_ACTIVE_DAYS = 30
DAILY_AUTO_MILESTONE_CAP = 2
FRICTION_HALF_LIFE_H = 24.0

_SECRET_RE = re.compile(
    r"(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}"
    r"|密码|验证码|密钥|token|身份证|银行卡|\d{7,})",
    re.I,
)


def _clamp100(val: Any) -> int:
    try:
        return max(0, min(100, int(val)))
    except (TypeError, ValueError, OverflowError):
        return 0


def _clean_text(raw: Any, limit: int) -> str:
    text = " ".join(str(raw or "").strip().split())
    if not text or _SECRET_RE.search(text):
        return ""
    if any(0xD800 <= ord(ch) <= 0xDFFF for ch in text):
        return ""
    return text[:limit]


def _default_profile() -> dict[str, Any]:
    return {
        "familiarity": 0,
        "rapport": 0,
        "shared_weight": 0,
        "friction": 0,
        "friction_note": "",
        "friction_ts": 0.0,
        "repaired_count": 0,
        "active_days": [],
        "milestones": [],
        "unlocked_details": [],
        "daily_milestone_day": "",
        "daily_milestone_count": 0,
    }


def _ensure_profile(row: dict) -> dict[str, Any]:
    raw = row.get("bond_profile")
    prof = _default_profile()
    if isinstance(raw, dict):
        for k in ("familiarity", "rapport", "shared_weight", "friction"):
            prof[k] = _clamp100(raw.get(k, 0))
        prof["friction_note"] = str(raw.get("friction_note") or "")[:60]
        try:
            prof["friction_ts"] = max(0.0, float(raw.get("friction_ts") or 0.0))
        except (TypeError, ValueError):
            prof["friction_ts"] = 0.0
        prof["repaired_count"] = max(0, int(raw.get("repaired_count") or 0))
        if isinstance(raw.get("active_days"), list):
            prof["active_days"] = [str(d)[:10] for d in raw["active_days"] if str(d).strip()][-MAX_ACTIVE_DAYS:]
        if isinstance(raw.get("milestones"), list):
            prof["milestones"] = [copy.deepcopy(m) for m in raw["milestones"] if isinstance(m, dict)][-MAX_MILESTONES:]
        if isinstance(raw.get("unlocked_details"), list):
            prof["unlocked_details"] = [str(u)[:48] for u in raw["unlocked_details"] if str(u).strip()][-MAX_UNLOCKED:]
        prof["daily_milestone_day"] = str(raw.get("daily_milestone_day") or "")[:10]
        prof["daily_milestone_count"] = max(0, int(raw.get("daily_milestone_count") or 0))
    row["bond_profile"] = prof
    return prof


def decayed_friction(profile: dict | None, now: float | None = None) -> int:
    """温和摩擦的指数回落（半衰期 24 小时，低至 3 自动归零）。"""
    if not isinstance(profile, dict):
        return 0
    val = _clamp100(profile.get("friction", 0))
    if val <= 0:
        return 0
    ts_now = time.time() if now is None else float(now)
    anchor = float(profile.get("friction_ts") or 0.0)
    if anchor > 0.0 and ts_now > anchor:
        hours = (ts_now - anchor) / 3600.0
        val = int(round(val * math.pow(0.5, hours / FRICTION_HALF_LIFE_H)))
    return 0 if val <= 3 else min(100, val)


def bond_tier(familiarity: int, rapport: int, shared_weight: int) -> str:
    """四维综合羁绊档位（中性自然，不强行恋爱化）。"""
    score = 0.40 * familiarity + 0.40 * rapport + 0.20 * shared_weight
    if score >= 80:
        return "羁绊"
    if score >= 58:
        return "深交"
    if score >= 36:
        return "默契"
    if score >= 14:
        return "渐熟"
    return "初识"


def view(row: dict | None, *, affection: int = 0, trust: int = 0, now: float | None = None) -> dict[str, Any]:
    """纯只读投影，不写入磁盘或修改输入 row。"""
    ts_now = time.time() if now is None else float(now)
    raw = (row or {}).get("bond_profile")
    prof = raw if isinstance(raw, dict) else {}
    fam = max(_clamp100(prof.get("familiarity", 0)), max(0, _clamp100(affection)))
    rap = max(_clamp100(prof.get("rapport", 0)), max(0, _clamp100(trust)))
    shared = _clamp100(prof.get("shared_weight", 0))
    friction = decayed_friction(prof, ts_now)
    f_note = str(prof.get("friction_note") or "")[:60] if friction > 0 else ""
    milestones = [
        copy.deepcopy(m)
        for m in (prof.get("milestones") or [])
        if isinstance(m, dict)
    ]
    milestones_recent = list(reversed(milestones[-8:]))
    unlocked = [str(u)[:48] for u in (prof.get("unlocked_details") or []) if str(u).strip()][-6:]
    active_days = [str(d) for d in (prof.get("active_days") or []) if str(d).strip()]
    return {
        "familiarity": fam,
        "rapport": rap,
        "shared_weight": shared,
        "friction": friction,
        "friction_note": f_note,
        "repaired_count": max(0, int(prof.get("repaired_count") or 0)),
        "bond_tier": bond_tier(fam, rap, shared),
        "active_days_count": len(active_days),
        "milestones": milestones_recent,
        "unlocked_details": unlocked,
    }


def on_chat_turn(
    row: dict,
    raw_deltas: dict[str, int],
    applied_deltas: dict[str, int],
    *,
    now: float | None = None,
) -> None:
    """同步每轮有效对话后的四维变化与温和摩擦/安抚修复（原子随 commit 一起落盘）。"""
    ts_now = time.time() if now is None else float(now)
    prof = _ensure_profile(row)

    # 先基于旧记录做基底对齐，避免历史老用户从 0 重新算
    aff_cur = max(0, int(row.get("affection", 0) or 0))
    tru_cur = max(0, int(row.get("trust", 0) or 0))
    prof["familiarity"] = _clamp100(max(prof["familiarity"], aff_cur) + max(0, int(applied_deltas.get("affection", 0))))
    prof["rapport"] = _clamp100(max(prof["rapport"], tru_cur) + max(0, int(applied_deltas.get("trust", 0))))

    day = time.strftime("%Y-%m-%d", time.localtime(ts_now))
    days = prof["active_days"]
    if day not in days:
        days.append(day)
        prof["active_days"] = days[-MAX_ACTIVE_DAYS:]
        prof["familiarity"] = _clamp100(prof["familiarity"] + 2)

    cur_friction = decayed_friction(prof, ts_now)
    raw_a = int(raw_deltas.get("affection", 0) or 0)
    raw_t = int(raw_deltas.get("trust", 0) or 0)
    raw_m = int(raw_deltas.get("mood", 0) or 0)

    if raw_a < 0 or raw_t < 0 or raw_m <= -2:
        bump = 12 + min(12, abs(min(0, raw_a)) * 4 + abs(min(0, raw_t)) * 5)
        prof["friction"] = min(70, cur_friction + bump)
        prof["friction_ts"] = ts_now
        if not prof["friction_note"]:
            prof["friction_note"] = "刚才对话有点小别扭，情绪还没完全散去"
    elif cur_friction > 0:
        # 温和安抚、心情回暖或积极互动时顺着台阶慢慢化解余波
        app_a = int(applied_deltas.get("affection", 0) or 0)
        app_t = int(applied_deltas.get("trust", 0) or 0)
        app_m = int(applied_deltas.get("mood", 0) or 0)
        if app_m >= 1 or app_a >= 1 or app_t >= 1:
            step = 24 if (app_m >= 2 or app_a >= 2 or app_t >= 1) else 10
            rem = max(0, cur_friction - step)
            if rem <= 5:
                prof["friction"] = 0
                prof["friction_note"] = ""
                prof["friction_ts"] = 0.0
                prof["repaired_count"] += 1
                prof["rapport"] = _clamp100(prof["rapport"] + 2)
                prof["shared_weight"] = _clamp100(prof["shared_weight"] + 2)
            else:
                prof["friction"] = rem
                prof["friction_ts"] = ts_now
        elif cur_friction != prof["friction"]:
            prof["friction"] = cur_friction
            prof["friction_ts"] = ts_now
    elif prof["friction"] > 0:
        prof["friction"] = 0
        prof["friction_note"] = ""
        prof["friction_ts"] = 0.0


def note_friction(
    row: dict,
    note: str = "",
    *,
    intensity: int = 20,
    now: float | None = None,
) -> int:
    """记录一次温和摩擦（不扣减长期好感与信任）。"""
    ts_now = time.time() if now is None else float(now)
    prof = _ensure_profile(row)
    cur = decayed_friction(prof, ts_now)
    add = max(8, min(30, int(intensity or 20)))
    prof["friction"] = min(75, cur + add)
    prof["friction_ts"] = ts_now
    cleaned = _clean_text(note, 60)
    if cleaned:
        prof["friction_note"] = cleaned
    elif not prof["friction_note"]:
        prof["friction_note"] = "对话里有点小误会，情绪还需要一点缓冲"
    return prof["friction"]


def record_milestone(
    row: dict,
    *,
    kind: str,
    title: str,
    summary: str = "",
    unlocked_detail: str = "",
    now: float | None = None,
    bypass_daily_cap: bool = False,
) -> dict[str, Any] | None:
    """登记语义里程碑与记忆解锁；同标题去重且每日自动最多 2 条。"""
    if kind not in MILESTONE_KINDS:
        return None
    clean_title = _clean_text(title, 32)
    if len(clean_title) < 3:
        return None
    clean_summary = _clean_text(summary, 80)
    clean_unlock = _clean_text(unlocked_detail, 48)
    ts_now = time.time() if now is None else float(now)
    prof = _ensure_profile(row)

    day = time.strftime("%Y-%m-%d", time.localtime(ts_now))
    if prof["daily_milestone_day"] != day:
        prof["daily_milestone_day"] = day
        prof["daily_milestone_count"] = 0
    if not bypass_daily_cap and prof["daily_milestone_count"] >= DAILY_AUTO_MILESTONE_CAP:
        return None

    norm_key = clean_title.lower()
    if any(str(m.get("title") or "").strip().lower() == norm_key for m in prof["milestones"]):
        return None

    mid = "m_" + hashlib.sha256(f"{kind}\0{clean_title}\0{ts_now}\0{uuid.uuid4().hex}".encode()).hexdigest()[:12]
    entry = {
        "id": mid,
        "kind": kind,
        "label": MILESTONE_KINDS[kind],
        "title": clean_title,
        "summary": clean_summary,
        "unlocked_detail": clean_unlock,
        "ts": ts_now,
    }
    prof["milestones"].append(entry)
    prof["milestones"] = prof["milestones"][-MAX_MILESTONES:]
    prof["daily_milestone_count"] += 1

    weight_gain = 10 if kind in {"repair", "collab_win"} else 8
    prof["shared_weight"] = _clamp100(prof["shared_weight"] + weight_gain)
    prof["familiarity"] = _clamp100(prof["familiarity"] + 3)
    prof["rapport"] = _clamp100(prof["rapport"] + 4)

    if kind == "repair":
        prof["friction"] = 0
        prof["friction_note"] = ""
        prof["friction_ts"] = 0.0
        prof["repaired_count"] += 1

    if clean_unlock and clean_unlock not in prof["unlocked_details"]:
        prof["unlocked_details"].append(clean_unlock)
        prof["unlocked_details"] = prof["unlocked_details"][-MAX_UNLOCKED:]

    return copy.deepcopy(entry)


def delete_milestone(row: dict, milestone_id: str) -> bool:
    """移除误记的关系里程碑，不影响已有基础对话与长期分数。"""
    if not isinstance(row, dict) or not milestone_id:
        return False
    prof = _ensure_profile(row)
    target = str(milestone_id).strip()
    removed = [m for m in prof["milestones"] if str(m.get("id") or "") == target]
    if not removed:
        return False
    prof["milestones"] = [m for m in prof["milestones"] if str(m.get("id") or "") != target]
    for item in removed:
        unlock = str(item.get("unlocked_detail") or "").strip()
        if unlock and unlock in prof["unlocked_details"]:
            prof["unlocked_details"] = [u for u in prof["unlocked_details"] if u != unlock]
    prof["shared_weight"] = _clamp100(max(0, prof["shared_weight"] - 6 * len(removed)))
    return True


def prompt_block(bond: dict | None) -> str:
    """生成紧致的关系维度与记忆锚点提示块（严格控制在 ~240 字内，不挤占 recall 预算）。"""
    if not isinstance(bond, dict) or not bond:
        return ""
    lines = [
        f"【四维关系档案】熟络 {bond.get('familiarity', 0)} · 默契 {bond.get('rapport', 0)} · "
        f"共同经历 {bond.get('shared_weight', 0)}（当前羁绊：{bond.get('bond_tier', '初识')}）"
    ]
    anchors = [str(m.get("title") or "").strip() for m in (bond.get("milestones") or [])[:2] if m.get("title")]
    unlocks = [str(u).strip() for u in (bond.get("unlocked_details") or [])[:2] if str(u).strip()]
    if anchors or unlocks:
        bits = []
        if anchors:
            bits.append("共同记忆锚点：" + "、".join(anchors))
        if unlocks:
            bits.append("相处默契：" + "；".join(unlocks))
        lines.append("；".join(bits)[:120])
    friction = int(bond.get("friction", 0) or 0)
    if friction >= 15:
        note = str(bond.get("friction_note") or "还有点小别扭")[:36]
        lines.append(
            f"情绪余波（温和摩擦 {friction}/100）：{note}；可按人设略带真实小情绪，对方认真安抚或解释后顺着台阶和好；严禁冷暴力、辱骂或拒绝已授权工作。"
        )
    return "\n".join(lines)[:240]
