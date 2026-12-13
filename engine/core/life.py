"""她的一天：可持续、可编辑的机器人自身生活状态。

这不是用户记忆，也不是群聊流水，而是机器人自己的轻量状态。所有写入都走
jsonstore，避免控制台、定时任务和聊天请求互相覆盖。

**按人设分档（2026-09-25）**：状态从"全局一份"改成"每个人设一份"。
- 存储：`data/life.json` 的 `personas.<人设 id>.days`；旧版本写在顶层的 `days`
  会被原样保留成 `legacy_days`（**只备份、不读取、不迁移**，用户明确要求重开）。
- 所有对外函数都接受 `persona` 关键字（人设 id）。**不传就进"无人设"桶**；
  "没绑定人设的会话回退到全局默认人设"由调用方用 `persona_for_scope(scope)` 显式解析
  （注入侧都走它），这样底层 API 的默认值不会随"当前人设"漂移。
- 每个 ID 的生成时刻 / 保留天数 / 是否自动生成可各自调整，存在
  `personas.<id>.settings`。**功能级 Setting 只作为缺省模板**，由
  `plugins/life_cmd.py` 通过 `set_generation_defaults()` 传进来。
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
import hashlib
import math
from functools import wraps
from typing import Any

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "life.json"
MAX_TEXT = 160
MAX_EVENTS = 24
_RETENTION_DAYS = 7

# 6 时段动态日程骨架（借鉴 Stanford Generative Agents 分段日程 + 响应式重排）
SCHEDULE_SLOTS: tuple[tuple[str, str, str, int, int], ...] = (
    ("dawn", "晨间", "06:00-09:00", 6, 9),
    ("morning", "上午", "09:00-12:00", 9, 12),
    ("noon", "午间", "12:00-14:00", 12, 14),
    ("afternoon", "下午", "14:00-18:00", 14, 18),
    ("evening", "傍晚", "18:00-22:00", 18, 22),
    ("night", "深夜", "22:00-06:00", 22, 6),
)
_SLOT_META = {
    key: {"slot": key, "label": label, "time": span, "start": start, "end": end}
    for key, label, span, start, end in SCHEDULE_SLOTS
}
_SLOT_ORDER = {key: idx for idx, (key, *_rest) in enumerate(SCHEDULE_SLOTS)}

# 轻量 2D Valence-Arousal 情绪稳态机参数（带自然回落 + 防永久低落底线）
MOOD_BASELINE_VALENCE = 0.15
MOOD_BASELINE_AROUSAL = 0.45
MOOD_VALENCE_FLOOR = -0.75
MOOD_HALF_LIFE_HOURS = 6.0

_FALLBACK_SLOT_PLANS: dict[str, tuple[str, ...]] = {
    "dawn": ("刚醒来伸个懒腰，看看今天的安排", "边喝温水边清醒一下，准备开始今天"),
    "morning": ("在桌边整理今天的待办和灵感", "精神不错，看看有没有什么可以一起折腾的"),
    "noon": ("午间歇口气，顺便想想午饭吃什么", "稍微放空一会儿，补充点能量"),
    "afternoon": ("窝在桌边摸鱼兼随时待命，有活喊我", "下午泡杯热饮，顺手翻翻之前的记录"),
    "evening": ("傍晚收收心，复盘一下今天折腾的事", "天色暗下来了，边听点轻音乐边闲晃"),
    "night": ("夜深了，安静陪在屏幕边，提醒别熬太晚", "准备慢慢收尾休息，保持轻声待命"),
}

# 每人设可独立调整的四项。这里是**出厂兜底**；控制台上的功能级 Setting
# 会经 set_generation_defaults() 覆盖它，变成"新的人设默认长这样"。
DEFAULT_SETTINGS = {"morning": "09:00", "evening": "20:30",
                    "keep_days": 7, "auto": True}
_SETTING_KEYS = tuple(DEFAULT_SETTINGS)
_GENERATION_DEFAULTS = dict(DEFAULT_SETTINGS)


def _locked_update(fn):
    """Protect load-mutate-save as one operation for concurrent writers."""
    @wraps(fn)
    def wrapped(*args, **kwargs):
        with jsonstore.lock_for(FILE):
            return fn(*args, **kwargs)
    return wrapped

_POSITIVE_WORDS = ("开心", "高兴", "顺利", "完成", "搞定", "满意", "期待", "惊喜", "好消息", "被夸")
_NEGATIVE_WORDS = ("累", "困", "烦", "难受", "失败", "出错", "生气", "焦虑", "压力", "糟", "崩")


# --------------------------- 人设维度 ---------------------------

def _resolve(persona: Any) -> str:
    """把"人设标识"规范成存储用的桶名。

    项目里有两套写法：`core.relation` / `plugins.proactive` 习惯用**人设名**
    （`personas.scope_name()`），而绑定表、控制台用的是 **id**。这里两种都收：
    先用 `personas.get()` 试一次（它 id 和名字都认），解析成 id；
    解不出来（例如测试里随便造的名字）就按原样当桶名，保证调用方怎么写都一致。

    **不做隐式回退**：不传就进空串桶（"无人设 / 沿用旧的全局一份"）。
    "没绑定会话回退到全局默认人设"由调用方用 `persona_for_scope()` 显式解析。
    """
    raw = str(persona or "").strip()
    if not raw:
        return ""
    try:
        from . import personas  # 延迟导入，避免模块级循环依赖
        pid = str((personas.get(raw) or {}).get("id") or "")
        return pid or raw
    except Exception as e:  # noqa: BLE001
        logger.debug("解析人设标识失败（按原样使用）: {}", e)
        return raw


def persona_for_scope(scope: str = "", text: str = "") -> str:
    """这个会话实际生效的人设 id：本会话绑定 → 全局默认 → 空串。

    给注入侧（提示词 / 冒泡 / 命令 / 控制台）用，把"回退"这件事收在一个地方。
    """
    try:
        from . import personas  # 延迟导入，避免模块级循环依赖
        item = personas.for_scope(str(scope or ""), str(text or ""))
        return str((item or {}).get("id") or "")
    except Exception as e:  # noqa: BLE001
        logger.debug("解析会话人设失败（按无人设处理）: {}", e)
        return ""


def _registered_personas() -> list[dict]:
    try:
        from . import personas  # 延迟导入，避免模块级循环依赖
        return list(personas.items() or [])
    except Exception as e:  # noqa: BLE001
        logger.debug("列人设注册表失败: {}", e)
        return []


def persona_ids() -> list[str]:
    """所有"有资格拥有生活"的人设：注册表里的 + 已存过数据的（去重保序）。

    生成任务和控制台选择器都用它，避免出现"注册了但从不生成"的人设。
    """
    ids = [str(x.get("id") or "") for x in _registered_personas()]
    ids.extend(str(k) for k in (_load().get("personas") or {}))
    out = []
    for pid in ids:
        if pid and pid not in out:
            out.append(pid)
    return out


def persona_label(persona: Any) -> str:
    """给人看的人设名；查不到就退回 id，控制台和日志都用它。"""
    pid = _resolve(persona)
    for item in _registered_personas():
        if str(item.get("id") or "") == pid:
            return str(item.get("name") or pid)
    return pid or "（无人设）"


def _looks_like_hhmm(value: Any) -> bool:
    try:
        hour, minute = str(value).split(":")
        return 0 <= int(hour) <= 23 and 0 <= int(minute) <= 59
    except (TypeError, ValueError):
        return False


def _settings_from(value: Any, defaults: dict | None = None) -> dict:
    """把存下来的设置洗成合法值；缺项用 defaults（再缺用当前缺省模板）。"""
    base = dict(_GENERATION_DEFAULTS)
    base["keep_days"] = _RETENTION_DAYS
    if isinstance(defaults, dict):
        base.update({k: v for k, v in defaults.items() if k in _SETTING_KEYS})
    src = value if isinstance(value, dict) else {}
    out = {}
    for key in _SETTING_KEYS:
        raw = src.get(key, base.get(key))
        if key == "keep_days":
            try:
                out[key] = max(1, min(60, int(float(raw))))
            except (TypeError, ValueError):
                out[key] = int(base.get(key) or 7)
        elif key == "auto":
            out[key] = bool(base.get(key)) if raw is None else bool(raw)
        else:  # morning / evening
            text = str(raw or "").strip()
            out[key] = text if _looks_like_hhmm(text) else str(base.get(key) or "")
    return out


def settings(persona: Any = None, *, defaults: dict | None = None) -> dict:
    """读某个人设的生活生成设置（缺项自动用 defaults / 缺省模板补齐）。"""
    pid = _resolve(persona)
    bucket = (_load().get("personas") or {}).get(pid) or {}
    return _settings_from(bucket.get("settings"), defaults)


@_locked_update
def set_settings(persona: Any, patch: dict, *, defaults: dict | None = None) -> dict:
    """改某个人设的设置；只接受 DEFAULT_SETTINGS 里认识的键。"""
    pid = _resolve(persona)
    data = _load()
    bucket = data.setdefault("personas", {}).setdefault(pid, {})
    bucket.setdefault("days", {})
    merged = _settings_from(bucket.get("settings"), defaults)
    for key in _SETTING_KEYS:
        if key in (patch or {}):
            merged[key] = patch[key]
    bucket["settings"] = _settings_from(merged, defaults)
    _save(data)
    return dict(bucket["settings"])


def set_generation_defaults(*, morning: Any = None, evening: Any = None,
                            auto: Any = None, keep_days: Any = None) -> None:
    """功能级 Setting → 每人设设置的**缺省模板**（`life_cmd` 在用到之前调用）。

    只影响"该人设没有自己设过这一项"的情况；人设自己设过的值优先。
    """
    global _RETENTION_DAYS
    if morning is not None and _looks_like_hhmm(morning):
        _GENERATION_DEFAULTS["morning"] = str(morning).strip()
    if evening is not None and _looks_like_hhmm(evening):
        _GENERATION_DEFAULTS["evening"] = str(evening).strip()
    if auto is not None:
        _GENERATION_DEFAULTS["auto"] = bool(auto)
    if keep_days is not None:
        try:
            _RETENTION_DAYS = max(1, min(60, int(float(keep_days))))
        except (TypeError, ValueError):
            _RETENTION_DAYS = 7
        _GENERATION_DEFAULTS["keep_days"] = _RETENTION_DAYS


def set_retention(days: Any) -> None:
    """保留天数：等价于 set_generation_defaults(keep_days=...)，保留旧签名。"""
    set_generation_defaults(keep_days=days)


# --------------------------- 基础行操作 ---------------------------

def _today() -> str:
    return date.today().isoformat()


def _date_from_key(value: str) -> date:
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        return date.today()


def current_slot(dt: datetime | None = None) -> str:
    """根据小时映射到 6 个动态日程时段之一。"""
    now = dt or datetime.now()
    hour = int(now.hour)
    for key, _label, _span, start, end in SCHEDULE_SLOTS:
        if start < end:
            if start <= hour < end:
                return key
        else:
            if hour >= start or hour < end:
                return key
    return "afternoon"


def slot_meta(slot: str) -> dict:
    return dict(_SLOT_META.get(str(slot or ""), _SLOT_META["afternoon"]))


def _clamp(value: Any, lo: float, hi: float, fallback: float) -> float:
    try:
        num = float(value)
        if not math.isfinite(num):
            return fallback
        return max(lo, min(hi, num))
    except (TypeError, ValueError):
        return fallback


def mood_label(valence: float, arousal: float) -> str:
    """把 2D (愉悦度, 活力值) 映射成自然中文状态，不暴露冷冰冰的数字。"""
    v = _clamp(valence, MOOD_VALENCE_FLOOR, 1.0, MOOD_BASELINE_VALENCE)
    a = _clamp(arousal, 0.0, 1.0, MOOD_BASELINE_AROUSAL)
    if v >= 0.45:
        return "元气满满" if a >= 0.58 else "心情很好"
    if v >= 0.12:
        return "兴致不错" if a >= 0.62 else ("惬意放松" if a <= 0.35 else "状态平稳")
    if v >= -0.15:
        return "专注忙碌" if a >= 0.62 else ("有点犯困" if a <= 0.30 else "平静待命")
    if v >= -0.45:
        return "有点小烦躁" if a >= 0.58 else "稍微有点累"
    return "有点委屈烦闷" if a >= 0.55 else "情绪偏低落"


def mood_emotion(valence: float, arousal: float) -> str:
    """映射到桌面/桌宠统一表情标签（joy / calm / neutral / sad / angry）。"""
    v = _clamp(valence, MOOD_VALENCE_FLOOR, 1.0, MOOD_BASELINE_VALENCE)
    a = _clamp(arousal, 0.0, 1.0, MOOD_BASELINE_AROUSAL)
    if v >= 0.32:
        return "joy"
    if v <= -0.35:
        return "angry" if a >= 0.62 else "sad"
    if a <= 0.38:
        return "calm"
    return "neutral"


def decay_mood_state(state: dict | None, dt: datetime | None = None) -> dict:
    """情绪稳态自然回落：随时间平滑回归基线，避免一次波动锁死一整天。"""
    now = dt or datetime.now()
    src = state if isinstance(state, dict) else {}
    raw_v = _clamp(src.get("valence"), MOOD_VALENCE_FLOOR, 1.0, MOOD_BASELINE_VALENCE)
    raw_a = _clamp(src.get("arousal"), 0.0, 1.0, MOOD_BASELINE_AROUSAL)
    updated_raw = str(src.get("updated_at") or "").strip()
    hours = 0.0
    if updated_raw:
        try:
            prev = datetime.fromisoformat(updated_raw)
            hours = max(0.0, (now - prev).total_seconds() / 3600.0)
        except ValueError:
            hours = 0.0
    factor = math.pow(0.5, hours / MOOD_HALF_LIFE_HOURS) if hours > 0 else 1.0
    v = round(MOOD_BASELINE_VALENCE + (raw_v - MOOD_BASELINE_VALENCE) * factor, 3)
    a = round(MOOD_BASELINE_AROUSAL + (raw_a - MOOD_BASELINE_AROUSAL) * factor, 3)
    v = max(MOOD_VALENCE_FLOOR, min(1.0, v))
    a = max(0.0, min(1.0, a))
    return {
        "valence": v,
        "arousal": a,
        "label": mood_label(v, a),
        "emotion": mood_emotion(v, a),
        "updated_at": updated_raw or now.isoformat(timespec="seconds"),
    }


def _normal_schedule(value: Any) -> list[dict]:
    items = value if isinstance(value, list) else []
    by_slot: dict[str, dict] = {}
    for raw in items:
        if not isinstance(raw, dict):
            continue
        slot = _clean(raw.get("slot"), 16).lower()
        if slot not in _SLOT_META:
            continue
        plan = _clean(raw.get("plan") or raw.get("text"), 120)
        if not plan:
            continue
        meta = _SLOT_META[slot]
        status = _clean(raw.get("status"), 16).lower()
        if status not in {"planned", "active", "done", "replanned"}:
            status = "planned"
        source = _clean(raw.get("source"), 24) or "generated"
        by_slot[slot] = {
            "slot": slot,
            "label": meta["label"],
            "time": meta["time"],
            "plan": plan,
            "status": status,
            "source": source,
            "updated_at": _clean(raw.get("updated_at"), 32),
        }
    return [by_slot[key] for key, *_ in SCHEDULE_SLOTS if key in by_slot]


def _normal_mood_state(value: Any) -> dict:
    if not isinstance(value, dict) or (
        value.get("valence") is None and value.get("arousal") is None
    ):
        return {}
    v = round(_clamp(value.get("valence"), MOOD_VALENCE_FLOOR, 1.0, MOOD_BASELINE_VALENCE), 3)
    a = round(_clamp(value.get("arousal"), 0.0, 1.0, MOOD_BASELINE_AROUSAL), 3)
    return {
        "valence": v,
        "arousal": a,
        "label": _clean(value.get("label"), 24) or mood_label(v, a),
        "updated_at": _clean(value.get("updated_at"), 32),
    }


def _blank(day: str | None = None) -> dict:
    return {
        "date": day or _today(),
        "wake": "",
        "sleep": "",
        "now": "",
        "ate": [],
        "mood_note": "",
        "mood_delta": None,
        "mood_state": {},
        "schedule": [],
        "events": [],
        "updated": "",
        "generated_on": "",
        "generated_slots": [],
        "field_sources": {},
    }


def _clean(value: Any, limit: int = MAX_TEXT) -> str:
    return " ".join(str(value or "").strip().split())[:limit]


def _normal_day(value: Any, day: str) -> dict:
    src = value if isinstance(value, dict) else {}
    out = _blank(day)
    for key in ("wake", "sleep", "now", "mood_note"):
        out[key] = _clean(src.get(key))
    try:
        raw_delta = src.get("mood_delta")
        out["mood_delta"] = (
            max(-3, min(3, int(raw_delta)))
            if raw_delta is not None and str(raw_delta).strip() else None
        )
    except (TypeError, ValueError):
        out["mood_delta"] = None
    ate = src.get("ate") or []
    if isinstance(ate, str):
        ate = [ate]
    out["ate"] = [_clean(x, 80) for x in ate if _clean(x, 80)][-8:]
    events = src.get("events") or []
    if not isinstance(events, list):
        events = []
    for item in events[-MAX_EVENTS:]:
        if isinstance(item, str):
            text, source, at = _clean(item), "manual", ""
        elif isinstance(item, dict):
            text = _clean(item.get("text"))
            source = _clean(item.get("source"), 24) or "manual"
            at = _clean(item.get("time"), 12)
        else:
            continue
        if text:
            out["events"].append({"text": text, "source": source, "time": at})
    out["mood_state"] = _normal_mood_state(src.get("mood_state"))
    out["schedule"] = _normal_schedule(src.get("schedule"))
    out["updated"] = _clean(src.get("updated"), 40)
    out["generated_on"] = _clean(src.get("generated_on"), 40)
    slots = src.get("generated_slots") or []
    if isinstance(slots, str):
        slots = [slots]
    out["generated_slots"] = [_clean(x, 24) for x in slots if _clean(x, 24)][:8]
    sources = src.get("field_sources") or {}
    out["field_sources"] = {
        str(k): _clean(v, 24) for k, v in sources.items()
        if str(k) in {"wake", "sleep", "now", "mood_note", "ate", "schedule"}
        and _clean(v, 24)
    } if isinstance(sources, dict) else {}
    return out


def _normal_days(value: Any) -> dict:
    days = value if isinstance(value, dict) else {}
    return {str(day): _normal_day(row, str(day))
            for day, row in days.items() if str(day)}


def _load() -> dict:
    """读盘 → 统一成 v3 结构。

    兼容两种历史形态：
    - 旧版（`{"days": {...}}` 是**全局**生活）：**不迁移、不读取**，原样搬进
      `legacy_days` 当备份（用户要求"重开"，但不要把旧数据删掉）。
    - v3：`{"personas": {"<id>": {"days": {...}, "settings": {...}}}}`。
    """
    raw = jsonstore.load(FILE, {})
    if not isinstance(raw, dict):
        raw = {}
    buckets = raw.get("personas")
    out = {"version": 3, "personas": {}, "legacy_days": {}}
    if isinstance(buckets, dict):
        for pid, bucket in buckets.items():
            # ⚠️ 空串是**合法桶名**（"无人设 / 沿用旧的全局一份"），不能跳过。
            pid = str(pid or "")
            if not isinstance(bucket, dict):
                continue
            out["personas"][pid] = {
                "days": _normal_days(bucket.get("days")),
                "settings": (bucket.get("settings")
                             if isinstance(bucket.get("settings"), dict) else {}),
            }
        if isinstance(raw.get("legacy_days"), dict):
            out["legacy_days"] = _normal_days(raw.get("legacy_days"))
    elif isinstance(raw.get("days"), dict):
        out["legacy_days"] = _normal_days(raw.get("days"))
    return out


def _days_of(data: dict, pid: str) -> dict:
    bucket = data.setdefault("personas", {}).setdefault(pid, {})
    bucket.setdefault("days", {})
    bucket.setdefault("settings", {})
    return bucket["days"]


def _save(data: dict) -> None:
    jsonstore.dump(FILE, data, indent=2)


def _keep_days_of(pid: str, data: dict | None = None) -> int:
    """该人设的保留天数；没设过就用当前缺省模板。"""
    bucket = ((data or {}).get("personas") or {}).get(pid) or {}
    return int(_settings_from(bucket.get("settings")).get("keep_days")
               or _RETENTION_DAYS)


def _prune(data: dict, pid: str, keep_days: int | None = None) -> None:
    """只裁这个人设的桶。`legacy_days` 是备份，永不裁。"""
    keep = max(1, min(60, int(keep_days or _keep_days_of(pid, data))))
    cutoff = date.today() - timedelta(days=keep - 1)
    days = _days_of(data, pid)
    for key in list(days):
        try:
            if date.fromisoformat(key) < cutoff:
                days.pop(key, None)
        except ValueError:
            days.pop(key, None)


# --------------------------- 对外读 ---------------------------

def get(day: str | None = None, *, persona: Any = None) -> dict:
    key = day or _today()
    pid = _resolve(persona)
    data = _load()
    return _normal_day((data.get("personas") or {}).get(pid, {}).get("days", {}).get(key), key)


def recent(limit: int = 7, *, persona: Any = None) -> list[dict]:
    pid = _resolve(persona)
    days = (_load().get("personas") or {}).get(pid, {}).get("days", {}) or {}
    rows = []
    for key, value in days.items():
        row = _normal_day(value, key)
        if row["now"] or row["mood_note"] or row["ate"] or row["events"]:
            rows.append(row)
    rows.sort(key=lambda x: x["date"], reverse=True)
    return rows[:max(1, min(60, int(limit or 7)))]


def legacy_days() -> dict:
    """旧版全局生活（只读备份）：控制台可以用它提示"这些是迁移前的数据"。"""
    return dict(_load().get("legacy_days") or {})


# --------------------------- 对外写 ---------------------------

@_locked_update
def update(day: str | None = None, *, wake: Any = None, sleep: Any = None,
           now: Any = None, ate: Any = None, mood_note: Any = None,
           mood_delta: Any = None, mood_state: dict | None = None,
           schedule: list | None = None,
           events: list | None = None, source: str = "manual",
           persona: Any = None) -> dict:
    key = day or _today()
    pid = _resolve(persona)
    data = _load()
    days = _days_of(data, pid)
    row = _normal_day(days.get(key), key)
    changes = {"wake": wake, "sleep": sleep, "now": now,
               "ate": ate, "mood_note": mood_note, "mood_delta": mood_delta}
    for field, value in changes.items():
        if value is None:
            continue
        if field == "ate":
            values = value if isinstance(value, list) else [value]
            row[field] = [_clean(x, 80) for x in values if _clean(x, 80)][-8:]
        elif field == "mood_delta":
            try:
                row[field] = max(-3, min(3, int(value)))
            except (TypeError, ValueError):
                continue
        else:
            row[field] = _clean(value)
        row.setdefault("field_sources", {})[field] = (
            _clean(source, 24) or "manual")
    if schedule is not None:
        row["schedule"] = _normal_schedule(schedule)
        row.setdefault("field_sources", {})["schedule"] = (
            _clean(source, 24) or "manual")
    if mood_state is not None:
        row["mood_state"] = _normal_mood_state(mood_state)
    elif mood_delta is not None and row.get("mood_delta") is not None:
        decayed = decay_mood_state(row.get("mood_state"))
        delta_v = float(row["mood_delta"]) * 0.14
        delta_a = abs(float(row["mood_delta"])) * 0.08
        new_v = round(max(MOOD_VALENCE_FLOOR, min(1.0, decayed["valence"] + delta_v)), 3)
        new_a = round(max(0.0, min(1.0, decayed["arousal"] + delta_a)), 3)
        row["mood_state"] = {
            "valence": new_v,
            "arousal": new_a,
            "label": mood_label(new_v, new_a),
            "updated_at": datetime.now().isoformat(timespec="seconds"),
        }
    if events is not None:
        row["events"] = []
        for item in events:
            text = item.get("text") if isinstance(item, dict) else item
            if _clean(text):
                row["events"].append({
                    "text": _clean(text),
                    "source": (_clean(item.get("source"), 24) if isinstance(item, dict)
                               else source) or source,
                    "time": (_clean(item.get("time"), 12) if isinstance(item, dict) else ""),
                })
        row["events"] = row["events"][-MAX_EVENTS:]
    row["updated"] = datetime.now().isoformat(timespec="seconds")
    days[key] = row
    _prune(data, pid)
    _save(data)
    return row


@_locked_update
def add_event(text: Any, *, day: str | None = None, source: str = "manual",
              event_time: str = "", persona: Any = None) -> dict:
    row = get(day, persona=persona)
    row.setdefault("events", []).append({
        "text": _clean(text), "source": _clean(source, 24) or "manual",
        "time": _clean(event_time, 12),
    })
    return update(day, events=row["events"], source=source, persona=persona)


@_locked_update
def delete_event(index: int, *, day: str | None = None, persona: Any = None) -> dict:
    """按索引删除指定日期的一条事件（控制台一键纠错误记事件用）。"""
    row = get(day, persona=persona)
    events = list(row.get("events") or [])
    try:
        idx = int(index)
    except (TypeError, ValueError):
        return row
    if 0 <= idx < len(events):
        events.pop(idx)
        return update(day, events=events, source="console", persona=persona)
    return row


@_locked_update
def merge_patch(patch: dict, *, day: str | None = None, source: str = "generated",
                persona: Any = None) -> dict:
    """合并模型生成的安全补丁，不允许模型删除已有状态。"""
    if not isinstance(patch, dict):
        raise ValueError("生活状态补丁必须是 JSON 对象")
    patch = dict(patch)
    row = get(day, persona=persona)
    events = list(row.get("events") or [])
    additions = patch.get("events_add") or patch.get("events") or []
    if isinstance(additions, str):
        additions = [additions]
    for item in additions if isinstance(additions, list) else []:
        text = item.get("text") if isinstance(item, dict) else item
        text = _clean(text)
        if not text or any(x.get("text") == text for x in events):
            continue
        events.append({"text": text, "source": source,
                       "time": _clean(item.get("time"), 12)
                       if isinstance(item, dict) else ""})
    # 自动生成只负责补充当天状态，不允许一次模型输出把已经人工记录的
    # 事实覆盖掉。now/心情如果是自动生成的可以继续刷新；人工编辑过则保留，
    # 避免模型把用户刚改的状态悄悄改回去。
    generated = str(source or "") == "generated"
    wake = patch.get("wake")
    sleep = patch.get("sleep")
    ate = patch.get("ate")
    if generated:
        if row.get("wake"):
            wake = None
        if row.get("sleep"):
            sleep = None
        sources = row.get("field_sources") or {}
        if sources.get("now") in {"manual", "console", "user"}:
            patch["now"] = None
        if sources.get("mood_note") in {"manual", "console", "user"}:
            patch["mood_note"] = None
        if sources.get("ate") in {"manual", "console", "user"}:
            ate = None
        elif ate:
            additions = ate if isinstance(ate, list) else [ate]
            combined = list(row.get("ate") or [])
            for value in additions:
                value = _clean(value, 80)
                if value and value not in combined:
                    combined.append(value)
            # Keep the newest entries; retaining the first eight makes later
            # generated meal notes disappear silently once the list fills up.
            ate = combined[-8:]
    try:
        mood_delta = (
            max(-3, min(3, int(patch.get("mood_delta"))))
            if patch.get("mood_delta") is not None else None
        )
    except (TypeError, ValueError):
        mood_delta = None
    merged_schedule = None
    raw_schedule = patch.get("schedule")
    if isinstance(raw_schedule, list) and raw_schedule:
        existing_map = {item["slot"]: dict(item) for item in (row.get("schedule") or [])}
        incoming = _normal_schedule(raw_schedule)
        now_idx = _SLOT_ORDER.get(current_slot(), 0)
        for item in incoming:
            # 渐进式防剧透：自动生成不允许提前写死还没到来的未来时段（人工手动编辑除外）
            if generated and _SLOT_ORDER.get(item["slot"], 0) > now_idx:
                continue
            prev = existing_map.get(item["slot"])
            # 保留已由真实事件/人工重排的时段，只补齐或刷新计划态/兜底态时段
            if prev and prev.get("source") in {"manual", "console", "user", "agent"}:
                continue
            item["source"] = _clean(source, 24) or "generated"
            item["updated_at"] = datetime.now().isoformat(timespec="seconds")
            existing_map[item["slot"]] = item
        merged_schedule = [existing_map[key] for key, *_ in SCHEDULE_SLOTS if key in existing_map]
    return update(day, wake=wake, sleep=sleep,
                  now=patch.get("now"), ate=ate,
                  mood_note=patch.get("mood_note"), mood_delta=mood_delta,
                  mood_state=patch.get("mood_state") if isinstance(patch.get("mood_state"), dict) else None,
                  schedule=merged_schedule,
                  events=events, source=source, persona=persona)


@_locked_update
def mark_generated(day: str | None = None, *, slot: str = "",
                   persona: Any = None) -> dict:
    """标记自动生成已完成，按**人设 + 日期 + 时段**做幂等保护。"""
    key = day or _today()
    pid = _resolve(persona)
    data = _load()
    days = _days_of(data, pid)
    row = _normal_day(days.get(key), key)
    row["generated_on"] = key
    slot = _clean(slot, 24)
    if slot and slot not in row["generated_slots"]:
        row["generated_slots"].append(slot)
        row["generated_slots"] = row["generated_slots"][-8:]
    row["updated"] = datetime.now().isoformat(timespec="seconds")
    days[key] = row
    _prune(data, pid)
    _save(data)
    return row


@_locked_update
def clear(day: str | None = None, *, persona: Any = None) -> None:
    pid = _resolve(persona)
    data = _load()
    _days_of(data, pid).pop(day or _today(), None)
    _save(data)


# --------------------------- 动态日程推进与响应式重排 ---------------------------

def _schedule_with_runtime_status(row: dict, dt: datetime | None = None, *,
                                  include_future: bool = False) -> list[dict]:
    """渐进式生活流：默认只展开截至当前时段（含）为止的真实经历，不剧透还没到的晚上/深夜。"""
    now_dt = dt or datetime.now()
    slot_now = current_slot(now_dt)
    now_idx = _SLOT_ORDER.get(slot_now, 0)
    out = []
    for item in (row.get("schedule") or []):
        entry = dict(item)
        idx = _SLOT_ORDER.get(entry["slot"], 0)
        if not include_future and idx > now_idx and entry.get("source") not in {"manual", "console", "user"}:
            continue
        if entry["slot"] == slot_now:
            if entry.get("status") != "replanned":
                entry["status"] = "active"
        elif idx < now_idx and entry.get("status") in {"planned", "active"}:
            entry["status"] = "done"
        out.append(entry)
    return out


def upcoming_slot_labels(dt: datetime | None = None) -> list[str]:
    """返回今天尚未到来的时段中文名（给前端轻提示，不提前编造内容）。"""
    now_dt = dt or datetime.now()
    now_idx = _SLOT_ORDER.get(current_slot(now_dt), 0)
    return [label for key, label, *_ in SCHEDULE_SLOTS if _SLOT_ORDER.get(key, 0) > now_idx]


def needs_live_refresh(row: dict, dt: datetime | None = None) -> bool:
    """判断当前时段是否仍缺失或仅停留在离线兜底骨架，需要后台快模型用角色口吻润色。"""
    slot_now = current_slot(dt)
    cur = next((x for x in (row.get("schedule") or []) if x.get("slot") == slot_now), None)
    if cur is None:
        return True
    return str(cur.get("source") or "") == "seed"


def effective_now(row: dict, dt: datetime | None = None) -> str:
    """此刻实际在做什么：人工编辑优先，否则顺着当前时段自然推进。"""
    sources = row.get("field_sources") or {}
    if sources.get("now") in {"manual", "console", "user", "agent"} and row.get("now"):
        return str(row["now"])
    slot_now = current_slot(dt)
    for item in (row.get("schedule") or []):
        if item.get("slot") == slot_now and item.get("plan"):
            return str(item["plan"])
    return str(row.get("now") or "")


@_locked_update
def seed_default_schedule(persona: Any = None, *, day: str | None = None,
                          dt: datetime | None = None) -> dict:
    """渐进式补齐截至当前时段（含）为止的轻量骨架（绝不提前写出还没到的未来时段）。"""
    key = day or _today()
    pid = _resolve(persona)
    row = get(key, persona=pid)
    now_dt = dt or datetime.now()
    slot_now = current_slot(now_dt)
    now_idx = _SLOT_ORDER.get(slot_now, 0)
    existing_map = {item["slot"]: dict(item) for item in (row.get("schedule") or [])}
    # 清理早期版本遗留的未来兜底占位，避免还没到晚上就剧透晚上
    for s_key in list(existing_map):
        if _SLOT_ORDER.get(s_key, 0) > now_idx and existing_map[s_key].get("source") in {"seed", "generated"}:
            existing_map.pop(s_key, None)

    stamp = now_dt.isoformat(timespec="seconds")
    seed_hash = int(hashlib.sha1(f"{pid}|{key}".encode("utf-8", "ignore")).hexdigest()[:8], 16)
    changed = len(existing_map) != len(row.get("schedule") or [])
    for idx, (slot_key, label, span, _s, _e) in enumerate(SCHEDULE_SLOTS):
        if idx > now_idx:
            break
        if slot_key in existing_map:
            continue
        choices = _FALLBACK_SLOT_PLANS[slot_key]
        plan = choices[(seed_hash + idx) % len(choices)]
        existing_map[slot_key] = {
            "slot": slot_key,
            "label": label,
            "time": span,
            "plan": plan,
            "status": "active" if slot_key == slot_now else "done",
            "source": "seed",
            "updated_at": stamp,
        }
        changed = True
    if not changed and row.get("mood_state"):
        return row
    items = [existing_map[k] for k, *_ in SCHEDULE_SLOTS if k in existing_map]
    active_plan = existing_map.get(slot_now, {}).get("plan", "")
    return update(
        key,
        now=row.get("now") or active_plan,
        schedule=items,
        mood_state=row.get("mood_state") or {
            "valence": MOOD_BASELINE_VALENCE,
            "arousal": MOOD_BASELINE_AROUSAL,
            "label": mood_label(MOOD_BASELINE_VALENCE, MOOD_BASELINE_AROUSAL),
            "updated_at": stamp,
        },
        source="seed",
        persona=pid,
    )


@_locked_update
def record_agent_milestone(persona: Any = None, *, title: str = "",
                           status: str = "completed", summary: str = "",
                           cwd: str = "", step_count: int | None = None,
                           day: str | None = None,
                           dt: datetime | None = None) -> dict:
    """响应式重排：仅当内置 Agent 完成有效任务（或执行了实际步骤后受阻）才轻量同步日常与情绪。"""
    key = day or _today()
    pid = _resolve(persona)
    now_dt = dt or datetime.now()
    stamp = now_dt.isoformat(timespec="seconds")
    hhmm = now_dt.strftime("%H:%M")
    row = get(key, persona=pid)
    status_low = str(status or "").strip().lower()
    ok = status_low in {"completed", "done", "ok", "success"}
    if status_low in {"cancelled", "canceled"}:
        return row
    if not ok and step_count is not None and step_count <= 0:
        # 误触发或尚未执行任何步骤就失败的任务，绝不写入她的一天，也不覆盖当前日常
        return row

    label_title = _clean(title or summary or cwd, 60) or "一个电脑任务"
    if ok:
        event_text = f"一起用 Agent 完成了「{label_title}」"
        replan_text = f"刚一起搞定「{label_title}」，顺手歇口气待命"
        dv, da = 0.18, 0.12
    else:
        event_text = f"用 Agent 排查「{label_title}」时遇到点小问题"
        replan_text = None
        dv, da = -0.05, 0.06

    events = list(row.get("events") or [])
    if not events or events[-1].get("text") != event_text:
        events.append({"text": event_text, "source": "agent", "time": hhmm})

    new_schedule = None
    if ok:
        slot_now = current_slot(now_dt)
        meta = slot_meta(slot_now)
        sched_map = {item["slot"]: dict(item) for item in (row.get("schedule") or [])}
        sched_map[slot_now] = {
            "slot": slot_now,
            "label": meta["label"],
            "time": meta["time"],
            "plan": replan_text,
            "status": "replanned",
            "source": "agent",
            "updated_at": stamp,
        }
        new_schedule = [sched_map[k] for k, *_ in SCHEDULE_SLOTS if k in sched_map]

    decayed = decay_mood_state(row.get("mood_state"), now_dt)
    new_v = round(max(MOOD_VALENCE_FLOOR, min(1.0, decayed["valence"] + dv)), 3)
    new_a = round(max(0.0, min(1.0, decayed["arousal"] + da)), 3)
    new_mood = {
        "valence": new_v,
        "arousal": new_a,
        "label": mood_label(new_v, new_a),
        "updated_at": stamp,
    }
    sources = row.get("field_sources") or {}
    next_now = (
        None
        if (not ok or sources.get("now") in {"manual", "console", "user"})
        else replan_text
    )
    return update(
        key,
        now=next_now,
        mood_state=new_mood,
        schedule=new_schedule,
        events=events,
        source="agent",
        persona=pid,
    )


@_locked_update
def record_chat_turn(persona: Any = None, *, user_text: str = "",
                     assistant_emotion: str = "", channel: str = "desktop",
                     day: str | None = None, dt: datetime | None = None) -> dict:
    """零模型开销的轻量情绪脉冲：日常对话自然推动情绪稳态机，不刷屏 events。"""
    key = day or _today()
    pid = _resolve(persona)
    now_dt = dt or datetime.now()
    stamp = now_dt.isoformat(timespec="seconds")
    row = get(key, persona=pid)
    decayed = decay_mood_state(row.get("mood_state"), now_dt)
    emo = str(assistant_emotion or "").strip().lower()
    deltas = {
        "joy": (0.10, 0.08),
        "calm": (0.04, -0.05),
        "neutral": (0.02, 0.01),
        "sad": (-0.08, -0.04),
        "angry": (-0.10, 0.12),
    }
    dv, da = deltas.get(emo, (0.02, 0.02))
    new_v = round(max(MOOD_VALENCE_FLOOR, min(1.0, decayed["valence"] + dv)), 3)
    new_a = round(max(0.0, min(1.0, decayed["arousal"] + da)), 3)
    new_mood = {
        "valence": new_v,
        "arousal": new_a,
        "label": mood_label(new_v, new_a),
        "updated_at": stamp,
    }
    return update(
        key,
        mood_state=new_mood,
        source=_clean(channel, 24) or "desktop",
        persona=pid,
    )


def status_badge(persona: Any = None, *, day: str | None = None,
                 dt: datetime | None = None, auto_seed: bool = True) -> dict:
    """供桌面聊天顶栏、Live2D 桌宠与控制台复用的实时陪伴状态徽章（渐进式不剧透未来）。"""
    pid = _resolve(persona)
    now_dt = dt or datetime.now()
    row = get(day, persona=pid)
    slot_now = current_slot(now_dt)
    if auto_seed and not day and not any(x.get("slot") == slot_now for x in (row.get("schedule") or [])):
        row = seed_default_schedule(pid, dt=now_dt)
    sched = _schedule_with_runtime_status(row, now_dt, include_future=False)
    meta = slot_meta(slot_now)
    mood = decay_mood_state(row.get("mood_state"), now_dt)
    now_text = effective_now(row, now_dt)
    recent_events = [
        {"text": x.get("text", ""), "time": x.get("time", ""), "source": x.get("source", "")}
        for x in (row.get("events") or [])[-5:] if x.get("text")
    ]
    return {
        "persona": pid,
        "persona_name": persona_label(pid),
        "date": row["date"],
        "slot": slot_now,
        "slot_label": meta["label"],
        "slot_time": meta["time"],
        "now": now_text,
        "mood_label": row.get("mood_note") or mood["label"],
        "mood_state": mood,
        "emotion": mood["emotion"],
        "resting": is_resting_now(day, persona=pid),
        "schedule": sched,
        "upcoming_slots": upcoming_slot_labels(now_dt),
        "needs_refresh": needs_live_refresh(row, now_dt),
        "recent_events": recent_events,
        "updated": row.get("updated") or "",
    }


# --------------------------- 上下文注入 ---------------------------

def context(day: str | None = None, *, persona: Any = None,
            dt: datetime | None = None) -> str:
    key = day or _today()
    now_dt = dt or datetime.now()
    row = get(key, persona=persona)
    carry = ""
    # 今天还没记录时，允许对话自然延续昨天的状态；控制台的 today 仍然
    # 保持为空，避免把昨天显示成今天。
    has_today = any((row.get("now"), row.get("mood_note"), row.get("ate"),
                     row.get("events"), row.get("schedule")))
    if not day and not has_today:
        previous = get((_date_from_key(key) - timedelta(days=1)).isoformat(),
                       persona=persona)
        if any((previous.get("now"), previous.get("mood_note"), previous.get("ate"),
                previous.get("events"), previous.get("schedule"))):
            row = previous
            carry = "（延续昨天的状态，仅供自然接话，不要把日期说错）\n"
    parts = []
    slot_now = current_slot(now_dt)
    meta = slot_meta(slot_now)
    now_text = effective_now(row, now_dt)
    if now_text:
        parts.append(f"现在（{meta['label']}）：{now_text}")
    mood = decay_mood_state(row.get("mood_state"), now_dt) if row.get("mood_state") else None
    if row.get("mood_note"):
        parts.append("心情备注：" + row["mood_note"])
    elif mood:
        parts.append("当前状态基调：" + mood["label"] + "（自然体现在语气里，不要报数值）")
    sched = _schedule_with_runtime_status(row, now_dt)
    if sched and not carry:
        cur_idx = _SLOT_ORDER.get(slot_now, 0)
        next_items = [x for x in sched if _SLOT_ORDER.get(x["slot"], 0) > cur_idx][:2]
        if next_items:
            parts.append("稍后安排：" + "；".join(f"{x['label']}{x['plan']}" for x in next_items))
    if row.get("ate"):
        parts.append("吃过：" + "、".join(row["ate"]))
    events = [x.get("text") for x in row.get("events") or [] if x.get("text")]
    if events:
        parts.append("今天发生过：" + "；".join(events[-5:]))
    if not parts:
        return ""
    return "【她今天的状态】\n" + carry + "\n".join(parts) + "\n只把这些当作已经发生的自身日常，不要擅自扩写或与之矛盾。"


def compact_context(limit: int = 200, *, persona: Any = None,
                    dt: datetime | None = None) -> str:
    """给私聊/桌面常驻注入的短版生活状态，避免每轮塞完整状态块。"""
    text = context(persona=persona, dt=dt)
    if not text:
        return ""
    return text[:max(60, int(limit or 200))]


# --------------------------- 派生信号 ---------------------------

def _mood_signal_from_row(row: dict) -> dict | None:
    """把当天明确写下的生活状态转换成一次性、很小的情绪信号。

    这是行为层的输入，不是把日记直接当成关系变化。信号只看已有文本，
    最多影响 ±3 心情和 0~3 唤醒度，调用方还必须用 fingerprint 做幂等。
    """
    explicit = row.get("mood_delta")
    if explicit is not None:
        try:
            balance = max(-3, min(3, int(explicit)))
        except (TypeError, ValueError):
            balance = 0
        if balance:
            text = " ".join(str(x or "") for x in
                             (row.get("mood_note"), row.get("now"))).strip()
            key = (row["date"] + "|explicit|" + str(balance) + "|" + text).encode(
                "utf-8", "ignore")
            return {
                "day": row["date"], "mood": balance,
                "arousal": min(3, abs(balance)),
                "fingerprint": hashlib.sha1(key).hexdigest()[:12],
                "reason": "日常状态明确标记",
            }
    texts = [row.get("mood_note"), row.get("now")]
    texts.extend(row.get("ate") or [])
    texts.extend(x.get("text", "") for x in row.get("events") or [])
    text = " ".join(str(x or "") for x in texts).strip()
    if not text:
        return None
    positive = sum(text.count(word) for word in _POSITIVE_WORDS)
    negative = sum(text.count(word) for word in _NEGATIVE_WORDS)
    if not positive and not negative:
        return None
    balance = max(-3, min(3, (positive - negative) * 2))
    intensity = max(0, min(3, positive + negative))
    key = (row["date"] + "|" + text).encode("utf-8", "ignore")
    return {
        "day": row["date"],
        "mood": balance,
        "arousal": intensity,
        "fingerprint": hashlib.sha1(key).hexdigest()[:12],
        "reason": ("顺利/开心" if balance > 0 else "累/压力" if balance < 0 else "事情较多"),
    }


def mood_signal(day: str | None = None, *, persona: Any = None) -> dict | None:
    return _mood_signal_from_row(get(day, persona=persona))


def timeline(limit: int = 7, *, persona: Any = None) -> list[dict]:
    """返回连续的最近几天，包含没有记录的空白日，供控制台画趋势。"""
    count = max(1, min(60, int(limit or 7)))
    pid = _resolve(persona)
    days = (_load().get("personas") or {}).get(pid, {}).get("days", {}) or {}
    today = date.today()
    rows = []
    for offset in range(count - 1, -1, -1):
        key = (today - timedelta(days=offset)).isoformat()
        row = _normal_day(days.get(key), key)
        row["signal"] = _mood_signal_from_row(row)
        rows.append(row)
    return rows


def is_resting_now(day: str | None = None, *, persona: Any = None) -> bool:
    """根据显式起床/睡觉时间判断当前是否处于休息时段；信息不足时返回 False。"""
    row = get(day, persona=persona)
    if not row.get("wake") or not row.get("sleep"):
        return False
    try:
        wake = datetime.strptime(row["wake"], "%H:%M").time()
        sleep = datetime.strptime(row["sleep"], "%H:%M").time()
    except ValueError:
        return False
    now = datetime.now().time()
    if wake == sleep:
        return False
    if wake < sleep:
        return now < wake or now >= sleep
    return sleep <= now < wake


def share_signal(*, persona: Any = None) -> float:
    """给主动冒泡一个轻量的生活状态加成，不改变白名单和静默规则。"""
    row = get(persona=persona)
    if row.get("events") or row.get("mood_note"):
        return 0.90
    if row.get("now"):
        return 0.96
    return 1.0


def relevant(text: str) -> bool:
    words = ("你在干嘛", "今天在干嘛", "你在做什么", "今天干嘛", "今天怎么样", "今天吃",
             "吃饭了吗", "刚才去哪", "今天忙不忙", "你忙吗", "最近在忙", "她的一天",
             "你的日常", "今日日程", "今天安排")
    return any(x in str(text or "") for x in words)


def view(persona: Any = None) -> dict:
    pid = _resolve(persona)
    today = get(persona=pid)
    badge = status_badge(pid, auto_seed=False)
    return {"persona": pid, "persona_name": persona_label(pid),
            "settings": settings(pid),
            "today": today, "recent": recent(7, persona=pid),
            "signal": mood_signal(persona=pid),
            "mood_state": badge["mood_state"],
            "current_slot": badge["slot"],
            "schedule": badge["schedule"],
            "upcoming_slots": badge["upcoming_slots"],
            "badge": badge,
            "timeline": timeline(7, persona=pid),
            "resting": is_resting_now(persona=pid),
            "file": str(FILE),
            "warnings": consistency_warnings(today)}


def consistency_warnings(row: dict) -> list[str]:
    """只给控制台软提示；不篡改模型写的生活状态或历史事件。"""
    if (row.get("field_sources") or {}).get("now") != "generated":
        return []
    slots = row.get("generated_slots") or []
    slot = str(slots[-1]) if slots else ""
    current = str(row.get("now") or "")
    if slot == "morning" and any(word in current for word in ("今晚", "晚上", "夜里", "深夜")):
        return ["上午更新的「现在」却像在描述夜晚；请确认是否需要手动改正。"]
    if slot == "evening" and any(word in current for word in ("今早", "早上", "上午")):
        return ["晚上更新的「现在」却像在描述早晨；请确认是否需要手动改正。"]
    return []


def snapshot(persona: Any = None) -> dict:
    pid = _resolve(persona)
    row = get(persona=pid)
    events = [
        (str(x.get("time") or "").strip() + " " + str(x.get("text") or "")).strip()
        for x in row.get("events") or []
    ]
    return {
        "rows": [["人设", persona_label(pid)], ["日期", row["date"]],
                 ["现在", row["now"] or "—"],
                 ["心情", row["mood_note"] or "—"],
                 ["吃过", "、".join(row["ate"]) or "—"],
                 ["最近更新", row["updated"] or "—"]],
        "lists": [["今天发生过", events[-8:]]] if events else [],
    }


def reset_runtime_cache() -> None:
    """供控制台保存后调用；当前文件存储无内存缓存，保留统一接口。"""
    logger.debug("她的一天状态已重新读取")
