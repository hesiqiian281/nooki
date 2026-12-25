"""生活 Agent 世界状态核（V2.3）：
100% 不可变 Append-Only 事件表 + state_snapshot 增量投影 + consumer_cursors 独立游标表
+ 0 Token Utility AI（单一 fatigue 疲惫轴，冷却期作为 -inf 门控，沉默基准线 = 0）
+ SQLite 长连接复用 / 静默心跳防膨胀 / 跨日 L1 自动日结 + FastAPI SSE 实时状态广播中心。
"""
from __future__ import annotations

import asyncio
import copy
from datetime import datetime
import json
import math
from pathlib import Path
import threading
import time
from typing import Any
from zoneinfo import ZoneInfo

from . import (
    config,
    life_world_sandbox as _lw_sandbox,
    life_world_social as _lw_social,
    life_world_store as _lw_store,
)

DB_PATH = config.DATA_DIR / "life_world.db"
POLAROIDS_DIR = config.DATA_DIR / "life_polaroids"

SILENCE_BASELINE = 0.0
WAKE_THRESHOLD = 0.28
CHAT_ACTIVE_WINDOW_SEC = 720.0
MAX_TICK_DT_SEC = 86400.0
SILENT_TICK_PERSIST_INTERVAL_SEC = 1800.0
AUTO_CONSOLIDATE_RETRY_COOLDOWN_SEC = 600.0
MAX_ACTIVITY_LOG = 30
MAX_HANDLED_TASKS = 40
MAX_SHELF_ITEMS = 40
MAX_DRAFTS = 20
MAX_DAILY_MEMORIES = 14
MAX_ARCS = 20
MAX_INVENTORY_ITEMS = 40
MAX_PLAYER_DESK_ITEMS = 3
MAX_GREENHOUSE_FLOWERS = 24
MAX_DRIFT_BOTTLES = 24
MAX_POLAROIDS = 30

# Re-export social & sandbox domain constants/helpers for 100% backward compatibility
GREENHOUSE_SPECIES = _lw_social.GREENHOUSE_SPECIES
DRIFT_BOTTLE_MESSAGES = _lw_social.DRIFT_BOTTLE_MESSAGES
SHOP_CATALOG = _lw_social.SHOP_CATALOG
_DRINK_SNACK_RULES = _lw_social._DRINK_SNACK_RULES
_DELIVERY_CUES = _lw_social._DELIVERY_CUES
_SPATIAL_CUES = _lw_social._SPATIAL_CUES

DRIVES = ("fatigue", "curiosity", "social", "env_stimulus", "arc_pull")
VALID_SCENES = ("home", "town", "sandbox", "west_peninsula", "teashop", "library", "vinyl_room")

SANDBOX_COLS = _lw_sandbox.SANDBOX_COLS
SANDBOX_ROWS = _lw_sandbox.SANDBOX_ROWS
SANDBOX_BUILD_X0 = _lw_sandbox.SANDBOX_BUILD_X0
SANDBOX_BUILD_X1 = _lw_sandbox.SANDBOX_BUILD_X1
SANDBOX_BUILD_Y0 = _lw_sandbox.SANDBOX_BUILD_Y0
SANDBOX_BUILD_Y1 = _lw_sandbox.SANDBOX_BUILD_Y1
SANDBOX_TILES = _lw_sandbox.SANDBOX_TILES
SANDBOX_FENCES = _lw_sandbox.SANDBOX_FENCES
SANDBOX_BLUEPRINTS = _lw_sandbox.SANDBOX_BLUEPRINTS
_is_sandbox_entry_protected = _lw_sandbox.is_sandbox_entry_protected
default_sandbox_state = _lw_sandbox.default_sandbox_state
_sandbox_rects = _lw_sandbox._sandbox_rects
_sandbox_rect_valid = _lw_sandbox._sandbox_rect_valid
_sandbox_find_auto_spot = _lw_sandbox._sandbox_find_auto_spot
_sandbox_bfs_path = _lw_sandbox._sandbox_bfs_path
LifeWorldService = _lw_store.LifeWorldService


def _norm_scene(scene: Any, fallback: str = "home") -> str:
    raw = str(scene or "").strip()
    return raw if raw in VALID_SCENES else fallback


def _local_day_str(ts: float, timezone_name: str = "") -> str:
    tz_raw = str(timezone_name or "").strip()
    if tz_raw:
        try:
            return datetime.fromtimestamp(float(ts), tz=ZoneInfo(tz_raw)).strftime("%Y-%m-%d")
        except Exception:
            pass
    return datetime.fromtimestamp(float(ts)).strftime("%Y-%m-%d")


def _clamp01(val: Any) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(num):
        return 0.0
    return round(max(0.0, min(1.0, num)), 4)


def _norm_actor(persona_id: str) -> str:
    raw = str(persona_id or "").strip()
    return raw or "default"


def default_state(actor_id: str = "default") -> dict[str, Any]:
    return {
        "schema_version": 1,
        "actor_id": _norm_actor(actor_id),
        "scene": "home",
        "location": "home:sofa",
        "activity_state": "idle",
        "bubble": "",
        "bubble_ts": 0.0,
        "drives": {
            "fatigue": 0.18,
            "curiosity": 0.25,
            "social": 0.22,
            "env_stimulus": 0.15,
            "arc_pull": 0.10,
        },
        "mood": {
            "emotion": "neutral",
            "label": "平静",
            "valence": 0.15,
            "arousal": 0.45,
        },
        "work": {
            "active": False,
            "task_id": "",
            "title": "",
            "started_ts": 0.0,
            "handled_task_ids": [],
        },
        "last_user_chat_ts": 0.0,
        "last_tick_ts": 0.0,
        "weather": {
            "condition": "clear",
            "label": "晴朗",
            "intensity": "",
            "temp_c": None,
            "is_rain": False,
            "is_snow": False,
            "city": "",
            "timezone": "Asia/Shanghai",
            "updated_ts": 0.0,
        },
        "object_cooldowns": {},
        "object_vars": {},
        "ongoing_arcs": {},
        "shelf_items": [],
        "unsent_drafts": [],
        "daily_memories": [],
        "activity_log": [],
        "coins": 120,
        "inventory": [],
        "player_desk_items": [],
        "choreography": {"pose": "", "emote": "", "target": "", "until_ts": 0.0},
        "focus_session": {
            "active": False,
            "session_id": "",
            "title": "",
            "duration_min": 25,
            "started_ts": 0.0,
            "ends_ts": 0.0,
            "species": "",
            "plant_name": "",
            "color": "",
        },
        "greenhouse_flowers": [],
        "drift_bottles": {"thrown": [], "collected": []},
        "polaroids": [],
        "player_last_action": {"ts": 0.0, "location": "", "summary": ""},
        "sandbox": default_sandbox_state("wild_valley"),
        "active_theater": None,
        "theater_history": [],
        "last_theater_ts": 0.0,
        "last_theater_interject": None,
        "last_celebration": None,
        "last_late_night_day": "",
        "teashop_drinks": [],
        "owned_vinyls": [],
        "neighbor_bonds": {
            "claude": {"score": 15, "last_ts": 0.0, "memories": []},
            "qwen": {"score": 15, "last_ts": 0.0, "memories": []},
            "grok": {"score": 15, "last_ts": 0.0, "memories": []},
        },
    }


def _record_neighbor_bond(
    st: dict[str, Any],
    neighbor_id: str,
    delta: int,
    memory_text: str,
    ts: float,
    *,
    kind: str = "bond",
    memory_id: str = "",
) -> None:
    nid = str(neighbor_id or "").strip().lower()
    if nid not in ("claude", "qwen", "grok"):
        return
    bonds = st.setdefault(
        "neighbor_bonds",
        {
            "claude": {"score": 15, "last_ts": 0.0, "memories": [], "memory_entries": [], "daily_actions": {}, "last_chat_ts": 0.0},
            "qwen": {"score": 15, "last_ts": 0.0, "memories": [], "memory_entries": [], "daily_actions": {}, "last_chat_ts": 0.0},
            "grok": {"score": 15, "last_ts": 0.0, "memories": [], "memory_entries": [], "daily_actions": {}, "last_chat_ts": 0.0},
        },
    )
    row = bonds.setdefault(
        nid,
        {"score": 15, "last_ts": 0.0, "memories": [], "memory_entries": [], "daily_actions": {}, "last_chat_ts": 0.0},
    )
    cur = int(row.get("score") if row.get("score") is not None else 15)
    row["score"] = max(0, min(100, cur + int(delta or 0)))
    row["last_ts"] = max(float(row.get("last_ts") or 0.0), float(ts or 0.0))
    clean_mem = " ".join(str(memory_text or "").split())[:110]
    if clean_mem:
        mems = [str(m) for m in (row.get("memories") or []) if str(m).strip()]
        if not mems or mems[-1] != clean_mem:
            mems.append(clean_mem)
        row["memories"] = mems[-16:]
        entries = [e for e in (row.get("memory_entries") or []) if isinstance(e, dict) and str(e.get("text") or "").strip()]
        if not entries or entries[-1].get("text") != clean_mem:
            mid = str(memory_id or f"nbm_{nid}_{int(float(ts or 0) * 1000)}_{len(entries)}")[:64]
            entries.append(
                {
                    "id": mid,
                    "ts": float(ts or 0.0),
                    "kind": str(kind or "bond")[:24],
                    "text": clean_mem,
                }
            )
        row["memory_entries"] = entries[-24:]


def priority_mode(state: dict[str, Any], now_ts: float) -> str:
    if (state.get("work") or {}).get("active"):
        return "work"
    last_chat = float(state.get("last_user_chat_ts") or 0.0)
    if last_chat > 0.0 and (float(now_ts) - last_chat) < CHAT_ACTIVE_WINDOW_SEC:
        return "chat_active"
    return "autonomous"


def advance_drives_for_time(st: dict[str, Any], ts: float) -> bool:
    """纯内存推进时间衰减、过期气泡与休息苏醒；返回是否触发可见状态跳变。"""
    drives = st.setdefault("drives", dict(default_state(st["actor_id"])["drives"]))
    work = st.setdefault("work", dict(default_state(st["actor_id"])["work"]))
    prev_ts = float(st.get("last_tick_ts") or 0.0)
    dt = max(0.0, min(MAX_TICK_DT_SEC, float(ts) - prev_ts)) if prev_ts > 0.0 else 0.0
    dt_hours = dt / 3600.0
    if dt_hours > 0.0:
        if work.get("active"):
            drives["fatigue"] = _clamp01(drives.get("fatigue", 0.0) + dt_hours * 0.18)
        elif st.get("activity_state") == "resting" or st.get("location") in ("home:sofa", "home:bed"):
            drives["fatigue"] = _clamp01(drives.get("fatigue", 0.0) - dt_hours * 0.24)
        else:
            drives["fatigue"] = _clamp01(drives.get("fatigue", 0.0) - dt_hours * 0.06)
        drives["curiosity"] = _clamp01(drives.get("curiosity", 0.0) + dt_hours * 0.14)
        drives["social"] = _clamp01(drives.get("social", 0.0) + dt_hours * 0.08)
        drives["env_stimulus"] = _clamp01(drives.get("env_stimulus", 0.0) + dt_hours * 0.05)

    visual_changed = False
    if st.get("bubble") and ts > 0.0 and (float(ts) - float(st.get("bubble_ts") or 0.0)) > 1800.0:
        st["bubble"] = ""
        visual_changed = True
    if not work.get("active") and st.get("activity_state") == "resting" and drives.get("fatigue", 0.0) <= 0.22:
        st["activity_state"] = "idle"
        visual_changed = True
    st["last_tick_ts"] = max(prev_ts, float(ts))
    return visual_changed


def _apply_one_event(st: dict[str, Any], ev: dict[str, Any]) -> None:
    etype = str(ev.get("event_type") or "")
    ts = float(ev.get("ts") or 0.0)
    ev_id = int(ev.get("id") or 0)
    payload = ev.get("payload") if isinstance(ev.get("payload"), dict) else {}
    artifact_ref = str(ev.get("artifact_ref") or "").strip()

    drives = st.setdefault("drives", dict(default_state(st["actor_id"])["drives"]))
    work = st.setdefault("work", dict(default_state(st["actor_id"])["work"]))

    if etype == "tick":
        advance_drives_for_time(st, ts)

    elif etype == "work_started":
        task_id = str(payload.get("task_id") or "")[:80]
        title = " ".join(str(payload.get("title") or "工作任务").split())[:80]
        work["active"] = True
        work["task_id"] = task_id
        work["title"] = title
        work["started_ts"] = ts
        st["scene"] = "home"
        st["location"] = "home:desk"
        st["activity_state"] = "working"
        st["bubble"] = f"在书桌忙：{title[:16]}"
        st["bubble_ts"] = ts

    elif etype == "work_finished":
        task_id = str(payload.get("task_id") or "")[:80]
        handled = work.setdefault("handled_task_ids", [])
        work["active"] = False
        work["task_id"] = ""
        work["title"] = ""
        if task_id and task_id in handled:
            return
        if task_id:
            handled.append(task_id)
            work["handled_task_ids"] = handled[-MAX_HANDLED_TASKS:]

        try:
            steps = max(0, int(payload.get("step_count") or 0))
        except (TypeError, ValueError):
            steps = 0
        status = str(payload.get("status") or "completed")
        title = " ".join(str(payload.get("title") or "一项工作任务").split())[:60]
        fatigue_gain = 0.04 if status == "cancelled" else min(0.45, 0.10 + steps * 0.03)
        drives["fatigue"] = _clamp01(drives.get("fatigue", 0.0) + fatigue_gain)
        drives["social"] = _clamp01(drives.get("social", 0.0) + 0.08)

        if drives["fatigue"] >= 0.62:
            st["scene"] = "home"
            st["location"] = "home:sofa"
            st["activity_state"] = "resting"
            st["bubble"] = "刚忙完正事，窝沙发缓口气…"
        else:
            st["scene"] = "home"
            st["location"] = "home:desk"
            st["activity_state"] = "idle"
            st["bubble"] = "刚才那活搞定啦"
        st["bubble_ts"] = ts

        log_row = {
            "event_id": ev_id,
            "ts": ts,
            "kind": "work",
            "object_id": "home:desk",
            "action_id": "work_finished",
            "location": "home:desk",
            "summary": f"完成了工作任务「{title}」（{steps} 步）" if steps else f"处理了工作任务「{title}」",
            "artifact_ref": artifact_ref,
        }
        logs = st.setdefault("activity_log", [])
        logs.append(log_row)
        st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]

    elif etype == "user_chat":
        st["last_user_chat_ts"] = max(float(st.get("last_user_chat_ts") or 0.0), ts)
        drives["social"] = _clamp01(drives.get("social", 0.0) - 0.18)
        st["coins"] = min(99999, int(st.get("coins") if st.get("coins") is not None else 120) + 8)
        if not work.get("active"):
            if st.get("activity_state") != "resting":
                st["activity_state"] = "chatting"

    elif etype == "mood_signal_updated":
        mood = st.setdefault("mood", dict(default_state(st["actor_id"])["mood"]))
        if payload.get("emotion"):
            mood["emotion"] = str(payload["emotion"])[:24]
        if payload.get("label"):
            mood["label"] = str(payload["label"])[:24]
        if "valence" in payload:
            try:
                mood["valence"] = round(float(payload["valence"]), 4)
            except (TypeError, ValueError):
                pass
        if "arousal" in payload:
            try:
                mood["arousal"] = round(float(payload["arousal"]), 4)
            except (TypeError, ValueError):
                pass

    elif etype == "world_snapshot":
        weather = payload.get("weather")
        if isinstance(weather, dict):
            w_state = st.setdefault("weather", dict(default_state(st["actor_id"])["weather"]))
            was_rain = bool(w_state.get("is_rain"))
            w_state["condition"] = str(weather.get("condition") or w_state.get("condition") or "clear")[:24]
            w_state["label"] = str(weather.get("label") or w_state.get("label") or "晴朗")[:24]
            raw_int = str(weather.get("intensity") or "").strip().lower()
            w_state["intensity"] = raw_int if raw_int in ("light", "moderate", "heavy") else ""
            w_state["temp_c"] = weather.get("temp_c")
            w_state["is_rain"] = bool(weather.get("is_rain"))
            w_state["is_snow"] = bool(weather.get("is_snow") or w_state["condition"] == "snow")
            if weather.get("city"):
                w_state["city"] = str(weather.get("city"))[:48]
            if weather.get("timezone"):
                w_state["timezone"] = str(weather.get("timezone"))[:64]
            w_state["updated_ts"] = ts
            if w_state["is_rain"] and not was_rain:
                drives["env_stimulus"] = _clamp01(drives.get("env_stimulus", 0.0) + 0.18)

        obj_id = str(payload.get("object_id") or "").strip()
        obj_vars = payload.get("vars")
        if obj_id and isinstance(obj_vars, dict):
            all_vars = st.setdefault("object_vars", {})
            merged = dict(all_vars.get(obj_id) or {})
            merged.update(obj_vars)
            all_vars[obj_id] = merged

    elif etype == "life_action_done":
        obj_id = str(payload.get("object_id") or "")
        act_id = str(payload.get("action_id") or "")
        scene = str(payload.get("scene") or st.get("scene") or "home")
        location = str(payload.get("location") or obj_id or st.get("location") or "home:sofa")
        performed_by = str(payload.get("performed_by") or "companion")

        # Dual-actor independence: ONLY companion actions move/tire/update Whale Maid!
        # Player actions modify shared world state (crops/coins/bag) without teleporting or hijacking her.
        if performed_by != "player":
            st["scene"] = scene
            st["location"] = location
            st["activity_state"] = str(payload.get("activity_state") or "idle")[:24]

            try:
                f_delta = float(payload.get("fatigue_delta") or 0.0)
            except (TypeError, ValueError):
                f_delta = 0.0
            drives["fatigue"] = _clamp01(drives.get("fatigue", 0.0) + f_delta)

            satisfies = payload.get("satisfies") if isinstance(payload.get("satisfies"), dict) else {}
            for axis, weight in satisfies.items():
                if axis == "fatigue" or axis not in DRIVES:
                    continue
                try:
                    drives[axis] = _clamp01(drives.get(axis, 0.0) - max(0.0, float(weight)) * 0.45)
                except (TypeError, ValueError):
                    pass

            if obj_id and act_id:
                cooldowns = st.setdefault("object_cooldowns", {})
                cooldowns[f"{obj_id}:{act_id}"] = ts

        var_updates = payload.get("var_updates")
        if obj_id and isinstance(var_updates, dict):
            all_vars = st.setdefault("object_vars", {})
            merged = dict(all_vars.get(obj_id) or {})
            merged.update(var_updates)
            all_vars[obj_id] = merged

        if "coins_delta" in payload:
            try:
                cd = int(payload.get("coins_delta") or 0)
                cur_coins = int(st.get("coins") if st.get("coins") is not None else 120)
                st["coins"] = max(0, min(99999, cur_coins + cd))
            except (TypeError, ValueError):
                pass

        loot_item = payload.get("loot_item")
        if isinstance(loot_item, dict) and str(loot_item.get("title") or "").strip():
            inv = st.setdefault("inventory", [])
            inv.append(
                {
                    "inv_id": f"loot_{ev_id}",
                    "item_id": str(loot_item.get("item_id") or f"loot_{ev_id}")[:48],
                    "title": " ".join(str(loot_item.get("title") or "").split())[:60],
                    "icon": str(loot_item.get("icon") or "whale")[:24],
                    "bought_ts": ts,
                }
            )
            st["inventory"] = inv[-MAX_INVENTORY_ITEMS:]

        summary = " ".join(str(payload.get("summary") or "").split())[:160]
        bubble = " ".join(str(payload.get("bubble") or summary).split())[:48]
        if performed_by != "player":
            if bubble:
                st["bubble"] = bubble
                st["bubble_ts"] = ts
        elif summary:
            st["player_last_action"] = {"ts": ts, "location": location, "summary": summary}

        if summary:
            log_row = {
                "event_id": ev_id,
                "ts": ts,
                "kind": "player_life" if performed_by == "player" else "life",
                "actor": "player" if performed_by == "player" else "companion",
                "object_id": obj_id,
                "action_id": act_id,
                "location": location,
                "summary": summary,
                "artifact_ref": artifact_ref,
                "meta": payload.get("meta") if isinstance(payload.get("meta"), dict) else {},
            }
            logs = st.setdefault("activity_log", [])
            logs.append(log_row)
            st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]

        nb_inter = payload.get("neighbor_interaction")
        if isinstance(nb_inter, dict) and nb_inter.get("neighbor_id"):
            _record_neighbor_bond(
                st,
                str(nb_inter.get("neighbor_id") or ""),
                int(nb_inter.get("delta") or 2),
                str(nb_inter.get("memory") or summary),
                ts,
            )

    elif etype == "arc_updated":
        arc_id = str(payload.get("arc_id") or "")[:64]
        if arc_id:
            arcs = st.setdefault("ongoing_arcs", {})
            arcs[arc_id] = {
                "arc_id": arc_id,
                "title": str(payload.get("title") or arc_id)[:60],
                "chapter": str(payload.get("chapter") or "")[:60],
                "offset": int(payload.get("offset") or 0),
                "total": int(payload.get("total") or 0),
                "progress_pct": int(payload.get("progress_pct") or 0),
                "status": str(payload.get("status") or "active")[:20],
                "updated_ts": ts,
                "artifact_ref": artifact_ref or str(payload.get("artifact_ref") or ""),
            }
            if len(arcs) > MAX_ARCS:
                sorted_keys = sorted(arcs.keys(), key=lambda k: float((arcs[k] or {}).get("updated_ts") or 0.0))
                for old_k in sorted_keys[: len(arcs) - MAX_ARCS]:
                    arcs.pop(old_k, None)
            has_active = any((a or {}).get("status") == "active" for a in arcs.values())
            drives["arc_pull"] = _clamp01(0.32 if has_active else 0.08)

    elif etype == "shelf_item_added":
        title = " ".join(str(payload.get("title") or "").split())[:60]
        if title:
            item_id = str(payload.get("item_id") or f"shelf_{ev_id}")[:48]
            shelf = st.setdefault("shelf_items", [])
            if not any(it.get("item_id") == item_id or it.get("title") == title for it in shelf):
                shelf.append(
                    {
                        "item_id": item_id,
                        "title": title,
                        "note": str(payload.get("note") or "")[:140],
                        "icon": str(payload.get("icon") or "")[:24],
                        "tags": [str(t)[:24] for t in (payload.get("tags") or [])[:6]],
                        "source": str(payload.get("source") or "")[:32],
                        "artifact_ref": artifact_ref or str(payload.get("artifact_ref") or ""),
                        "created_ts": ts,
                        "last_recalled_ts": 0.0,
                    }
                )
                st["shelf_items"] = shelf[-MAX_SHELF_ITEMS:]

    elif etype == "shop_bought":
        price = max(0, int(payload.get("price") or 0))
        cur_coins = int(st.get("coins") if st.get("coins") is not None else 120)
        st["coins"] = max(0, cur_coins - price)
        inv = st.setdefault("inventory", [])
        inv.append(
            {
                "inv_id": str(payload.get("inv_id") or f"inv_{ev_id}")[:48],
                "item_id": str(payload.get("item_id") or "")[:48],
                "title": " ".join(str(payload.get("title") or "小物件").split())[:60],
                "icon": str(payload.get("icon") or "whale")[:24],
                "bought_ts": ts,
            }
        )
        st["inventory"] = inv[-MAX_INVENTORY_ITEMS:]

    elif etype == "gift_placed":
        inv_id = str(payload.get("inv_id") or "")
        inv = st.setdefault("inventory", [])
        if inv_id:
            st["inventory"] = [row for row in inv if row.get("inv_id") != inv_id]
        title = " ".join(str(payload.get("title") or "").split())[:60]
        note = str(payload.get("note") or "")[:140]
        icon = str(payload.get("icon") or "whale")[:24]
        if title:
            shelf = st.setdefault("shelf_items", [])
            shelf.append(
                {
                    "item_id": f"gift_{ev_id}",
                    "title": title,
                    "note": note,
                    "icon": icon,
                    "tags": ["gift", icon],
                    "source": "shop_gift",
                    "artifact_ref": "",
                    "created_ts": ts,
                    "last_recalled_ts": 0.0,
                }
            )
            st["shelf_items"] = shelf[-MAX_SHELF_ITEMS:]
            st["bubble"] = f"收下「{title[:10]}」摆上置物架啦！"
            st["bubble_ts"] = ts
            logs = st.setdefault("activity_log", [])
            logs.append(
                {
                    "event_id": ev_id,
                    "ts": ts,
                    "kind": "gift",
                    "object_id": "home:shelf",
                    "action_id": "gift_placed",
                    "location": "home:shelf",
                    "summary": f"收到你送的「{title}」" + (f"（{note}）" if note else "") + "，已经摆到小屋置物架上啦。",
                    "artifact_ref": "",
                }
            )
            st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]


    elif etype == "shelf_item_recalled":
        target_id = str(payload.get("item_id") or "")
        for it in st.setdefault("shelf_items", []):
            if it.get("item_id") == target_id:
                it["last_recalled_ts"] = ts
                break

    elif etype == "draft_saved":
        txt = " ".join(str(payload.get("text") or "").split())[:240]
        if txt:
            drafts = st.setdefault("unsent_drafts", [])
            drafts.append(
                {
                    "draft_id": str(payload.get("draft_id") or f"dr_{ev_id}")[:48],
                    "text": txt,
                    "reason": str(payload.get("reason") or "")[:60],
                    "created_ts": ts,
                }
            )
            st["unsent_drafts"] = drafts[-MAX_DRAFTS:]

    elif etype == "daily_consolidated":
        day_str = str(payload.get("day") or "")[:16]
        summary_txt = " ".join(str(payload.get("summary") or "").split())[:280]
        if day_str and summary_txt:
            mems = [m for m in st.setdefault("daily_memories", []) if m.get("day") != day_str]
            mems.append(
                {
                    "day": day_str,
                    "summary": summary_txt,
                    "tags": [str(t)[:24] for t in (payload.get("tags") or [])[:6]],
                    "created_ts": ts,
                }
            )
            st["daily_memories"] = mems[-MAX_DAILY_MEMORIES:]

    elif etype == "chat_choreography":
        scene = str(payload.get("scene") or st.get("scene") or "home")
        location = str(payload.get("location") or st.get("location") or "home:sofa")
        st["scene"] = scene
        st["location"] = location
        if payload.get("activity_state"):
            st["activity_state"] = str(payload["activity_state"])[:24]
        choreo = payload.get("choreography")
        if isinstance(choreo, dict):
            st["choreography"] = {
                "pose": str(choreo.get("pose") or "")[:32],
                "emote": str(choreo.get("emote") or "")[:36],
                "target": str(choreo.get("target") or location)[:48],
                "until_ts": float(choreo.get("until_ts") or (ts + 50.0)),
            }
        desk_prop = payload.get("desk_prop")
        if isinstance(desk_prop, dict) and str(desk_prop.get("label") or "").strip():
            items = [
                it for it in st.setdefault("player_desk_items", [])
                if it.get("kind") != str(desk_prop.get("kind") or "tea")
            ]
            items.append(
                {
                    "prop_id": str(desk_prop.get("prop_id") or f"prop_{ev_id}")[:48],
                    "kind": str(desk_prop.get("kind") or "tea")[:24],
                    "label": " ".join(str(desk_prop.get("label") or "热茶").split())[:32],
                    "note": " ".join(str(desk_prop.get("note") or "").split())[:80],
                    "steam": bool(desk_prop.get("steam", True)),
                    "placed_ts": ts,
                }
            )
            st["player_desk_items"] = items[-MAX_PLAYER_DESK_ITEMS:]
        bubble = " ".join(str(payload.get("bubble") or "").split())[:48]
        if bubble:
            st["bubble"] = bubble
            st["bubble_ts"] = ts
        summary = " ".join(str(payload.get("summary") or "").split())[:160]
        if summary:
            logs = st.setdefault("activity_log", [])
            logs.append(
                {
                    "event_id": ev_id,
                    "ts": ts,
                    "kind": "chat_action",
                    "object_id": location,
                    "action_id": "chat_choreography",
                    "location": location,
                    "summary": summary,
                    "artifact_ref": "",
                }
            )
            st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]


    elif etype == "desk_prop_consumed":
        prop_id = str(payload.get("prop_id") or "")
        items = st.setdefault("player_desk_items", [])
        target = next((it for it in items if it.get("prop_id") == prop_id), None)
        st["player_desk_items"] = [it for it in items if it.get("prop_id") != prop_id]
        st["coins"] = min(99999, int(st.get("coins") if st.get("coins") is not None else 120) + 5)
        lbl = str((target or {}).get("label") or payload.get("label") or "热饮")
        st["bubble"] = f"看到你把{lbl}喝掉啦，暖呼呼的~"
        st["bubble_ts"] = ts

    elif etype == "focus_started":
        dur = max(1, min(180, int(payload.get("duration_min") or 25)))
        ends = float(payload.get("ends_ts") or (ts + dur * 60.0))
        plant_name = str(payload.get("plant_name") or "晨露蓝铃花")[:32]
        title = " ".join(str(payload.get("title") or "专注时光").split())[:48]
        st["focus_session"] = {
            "active": True,
            "session_id": str(payload.get("session_id") or f"foc_{ev_id}")[:48],
            "title": title,
            "duration_min": dur,
            "started_ts": ts,
            "ends_ts": ends,
            "species": str(payload.get("species") or "bluebell")[:24],
            "plant_name": plant_name,
            "color": str(payload.get("color") or "#60a5fa")[:16],
        }
        st["scene"] = "home"
        st["location"] = "home:player_desk"
        st["activity_state"] = "focusing"
        st["choreography"] = {
            "pose": "focus_companion",
            "emote": f"🌱 陪你专注 · {title[:10]}",
            "target": "home:player_desk",
            "until_ts": ends,
        }
        st["bubble"] = f"种下「{plant_name}」啦，陪你专注 {dur} 分钟~"
        st["bubble_ts"] = ts

    elif etype == "focus_completed":
        fs = st.setdefault("focus_session", dict(default_state(st["actor_id"])["focus_session"]))
        plant_name = str(payload.get("plant_name") or fs.get("plant_name") or "晨露蓝铃花")[:32]
        species = str(payload.get("species") or fs.get("species") or "bluebell")[:24]
        color = str(payload.get("color") or fs.get("color") or "#60a5fa")[:16]
        title = " ".join(str(payload.get("title") or fs.get("title") or "专注时光").split())[:48]
        fs["active"] = False
        flowers = st.setdefault("greenhouse_flowers", [])
        flowers.append(
            {
                "flower_id": str(payload.get("flower_id") or f"flw_{ev_id}")[:48],
                "species": species,
                "name": plant_name,
                "color": color,
                "title": title,
                "weather_label": str(payload.get("weather_label") or (st.get("weather") or {}).get("label") or "")[:24],
                "bloomed_ts": ts,
            }
        )
        st["greenhouse_flowers"] = flowers[-MAX_GREENHOUSE_FLOWERS:]
        st["coins"] = min(99999, int(st.get("coins") if st.get("coins") is not None else 120) + 30)
        st["activity_state"] = "idle"
        st["scene"] = "home"
        st["location"] = "home:window"
        st["choreography"] = {
            "pose": "celebrate",
            "emote": f"🌸 {plant_name}盛开啦",
            "target": "home:window",
            "until_ts": ts + 45.0,
        }
        st["bubble"] = f"✨ 专注完成！「{plant_name}」在阳光房盛开啦 (+30🐚)"
        st["bubble_ts"] = ts
        logs = st.setdefault("activity_log", [])
        logs.append(
            {
                "event_id": ev_id,
                "ts": ts,
                "kind": "focus",
                "object_id": "home:window",
                "action_id": "focus_completed",
                "location": "home:window",
                "summary": f"陪伴完成「{title}」专注，阳光温室盛开了一株「{plant_name}」（+30 贝壳币）。",
                "artifact_ref": "",
            }
        )
        st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]

    elif etype == "focus_cancelled":
        fs = st.setdefault("focus_session", dict(default_state(st["actor_id"])["focus_session"]))
        fs["active"] = False
        st["activity_state"] = "idle"
        st["choreography"] = {"pose": "", "emote": "", "target": "", "until_ts": 0.0}
        st["bubble"] = "先休息一下也没关系，小花盆留着下次继续种~"
        st["bubble_ts"] = ts

    elif etype == "bottle_thrown":
        db = st.setdefault("drift_bottles", {"thrown": [], "collected": []})
        thrown = db.setdefault("thrown", [])
        txt = " ".join(str(payload.get("text") or "").split())[:200]
        performed_by = str(payload.get("performed_by") or "player")
        if txt:
            thrown.append(
                {
                    "bottle_id": str(payload.get("bottle_id") or f"bt_{ev_id}")[:48],
                    "text": txt,
                    "thrown_ts": ts,
                    "return_at": float(payload.get("return_at") or ts),
                    "returned": False,
                }
            )
            db["thrown"] = thrown[-MAX_DRIFT_BOTTLES:]
            summary = f"在南湖漂流瓶沙滩投出了一只时空漂流瓶：「{txt[:36]}」"
            if performed_by != "player":
                st["scene"] = "town"
                st["location"] = "town:bottle_cove"
                st["bubble"] = "把漂流瓶抛进南湖啦，顺着水波慢慢漂远…"
                st["bubble_ts"] = ts
            else:
                st["player_last_action"] = {"ts": ts, "location": "town:bottle_cove", "summary": summary}
            logs = st.setdefault("activity_log", [])
            logs.append(
                {
                    "event_id": ev_id,
                    "ts": ts,
                    "kind": "player_life" if performed_by == "player" else "bottle",
                    "actor": "player" if performed_by == "player" else "companion",
                    "object_id": "town:bottle_cove",
                    "action_id": "bottle_thrown",
                    "location": "town:bottle_cove",
                    "summary": summary,
                    "artifact_ref": "",
                }
            )
            st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]


    elif etype == "bottle_opened":
        db = st.setdefault("drift_bottles", {"thrown": [], "collected": []})
        src_id = str(payload.get("source_bottle_id") or "")
        performed_by = str(payload.get("performed_by") or "player")
        if src_id:
            for row in db.setdefault("thrown", []):
                if row.get("bottle_id") == src_id:
                    row["returned"] = True
                    break
        collected = db.setdefault("collected", [])
        author = str(payload.get("author") or "远方旅人")[:32]
        txt = " ".join(str(payload.get("text") or "").split())[:220]
        if txt:
            collected.append(
                {
                    "bottle_id": str(payload.get("bottle_id") or f"bo_{ev_id}")[:48],
                    "author": author,
                    "text": txt,
                    "kind": str(payload.get("kind") or "traveler")[:24],
                    "weather_label": str(payload.get("weather_label") or (st.get("weather") or {}).get("label") or "")[:24],
                    "opened_ts": ts,
                }
            )
            db["collected"] = collected[-MAX_DRIFT_BOTTLES:]
            st["coins"] = min(99999, int(st.get("coins") if st.get("coins") is not None else 120) + 8)
            summary = f"在漂流瓶沙滩捡起「{author}」的来信：{txt[:48]}"
            if performed_by != "player":
                st["scene"] = "town"
                st["location"] = "town:bottle_cove"
                st["bubble"] = f"在沙滩捡到了「{author}」的漂流瓶！(+8🐚)"
                st["bubble_ts"] = ts
            else:
                st["player_last_action"] = {"ts": ts, "location": "town:bottle_cove", "summary": summary}
            logs = st.setdefault("activity_log", [])
            logs.append(
                {
                    "event_id": ev_id,
                    "ts": ts,
                    "kind": "player_life" if performed_by == "player" else "bottle",
                    "actor": "player" if performed_by == "player" else "companion",
                    "object_id": "town:bottle_cove",
                    "action_id": "bottle_opened",
                    "location": "town:bottle_cove",
                    "summary": summary,
                    "artifact_ref": "",
                }
            )
            st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]


    elif etype == "polaroid_snapped":
        photo_id = str(payload.get("photo_id") or f"pol_{ev_id}")[:48]
        caption = " ".join(str(payload.get("caption") or "栖隅瞬间").split())[:64]
        performed_by = str(payload.get("performed_by") or "player")
        pols = st.setdefault("polaroids", [])
        pols.append(
            {
                "photo_id": photo_id,
                "caption": caption,
                "scene": str(payload.get("scene") or st.get("scene") or "home")[:16],
                "location": str(payload.get("location") or st.get("location") or "home:sofa")[:48],
                "city": str(payload.get("city") or (st.get("weather") or {}).get("city") or "")[:48],
                "weather_label": str(payload.get("weather_label") or (st.get("weather") or {}).get("label") or "")[:24],
                "taken_ts": ts,
            }
        )
        st["polaroids"] = pols[-MAX_POLAROIDS:]
        summary = f"拍下了一张像素拍立得「{caption}」"
        if performed_by != "player":
            st["bubble"] = f"📸 咔嚓！收藏了像素拍立得「{caption[:12]}」"
            st["bubble_ts"] = ts
        else:
            st["player_last_action"] = {"ts": ts, "location": str(payload.get("location") or ""), "summary": summary}
        logs = st.setdefault("activity_log", [])
        logs.append(
            {
                "event_id": ev_id,
                "ts": ts,
                "kind": "player_life" if performed_by == "player" else "polaroid",
                "actor": "player" if performed_by == "player" else "companion",
                "object_id": str(payload.get("location") or st.get("location") or "home:sofa"),
                "action_id": "polaroid_snapped",
                "location": str(payload.get("location") or st.get("location") or "home:sofa"),
                "summary": summary,
                "artifact_ref": "",
            }
        )
        st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]

    elif etype == "companion_invited":
        scene = _norm_scene(payload.get("scene"), fallback="town")
        default_loc = {
            "home": "home:sofa",
            "town": "town:cafe",
            "sandbox": "sandbox:free",
            "west_peninsula": "west:stargaze_deck",
        }.get(scene, "town:cafe")
        location = str(payload.get("location") or default_loc)[:48]
        lbl = str(payload.get("label") or "").strip()[:24]
        st["scene"] = scene
        st["location"] = location
        st["activity_state"] = "chatting"
        st["choreography"] = {
            "pose": "invited_together",
            "emote": f"✨ 陪你逛{lbl or '小镇'}",
            "target": location,
            "until_ts": ts + 65.0,
        }
        st["bubble"] = f"好呀，这就过来陪你去{lbl}逛逛~" if lbl else "好呀，这就过来陪你一起逛！"
        st["bubble_ts"] = ts
        logs = st.setdefault("activity_log", [])
        logs.append(
            {
                "event_id": ev_id,
                "ts": ts,
                "kind": "life",
                "actor": "companion",
                "object_id": location,
                "action_id": "companion_invited",
                "location": location,
                "summary": f"应你的邀请一起来到{lbl or location}逛逛。",
                "artifact_ref": "",
            }
        )
        st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]

    elif etype == "sandbox_updated":
        sb_next = payload.get("sandbox")
        if isinstance(sb_next, dict):
            st["sandbox"] = copy.deepcopy(sb_next)
        summary = str(payload.get("summary") or "").strip()[:140]
        if summary:
            st["player_last_action"] = {"ts": ts, "location": "sandbox:free", "summary": summary}
            logs = st.setdefault("activity_log", [])
            logs.append(
                {
                    "event_id": ev_id,
                    "ts": ts,
                    "kind": "player_life",
                    "actor": "player",
                    "object_id": "sandbox:free",
                    "action_id": str(payload.get("op") or "sandbox_updated")[:32],
                    "location": "sandbox:free",
                    "summary": summary,
                    "artifact_ref": "",
                }
            )
            st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]

    elif etype == "theater_started":
        beats = payload.get("beats") if isinstance(payload.get("beats"), list) else []
        participants = [str(p) for p in (payload.get("participants") or []) if str(p)]
        total_dur = sum(max(4, min(8, int(b.get("duration_sec") or 6))) for b in beats if isinstance(b, dict))
        total_dur = max(12, total_dur + 4)
        scene = _norm_scene(payload.get("scene"), fallback="town")
        location = str(payload.get("location") or "town:cafe")[:48]
        scene_id = str(payload.get("scene_id") or f"th_{ev_id}")[:48]
        summary = str(payload.get("log_summary") or "在溪畔慢街开了场热闹的群像茶话会。")[:160]
        trigger_ref = str(payload.get("trigger_ref") or artifact_ref or "")[:120]
        theater_obj = {
            "active": True,
            "scene_id": scene_id,
            "scene": scene,
            "location": location,
            "trigger_kind": str(payload.get("trigger_kind") or "surf")[:24],
            "trigger_ref": trigger_ref,
            "trigger_title": str(payload.get("trigger_title") or "")[:72],
            "participants": participants,
            "beats": copy.deepcopy(beats[:6]),
            "user_join_hook": str(payload.get("user_join_hook") or "")[:96],
            "log_summary": summary,
            "source": str(payload.get("source") or "llm")[:16],
            "started_ts": ts,
            "expires_ts": ts + float(total_dur),
            "interjected": False,
        }
        st["active_theater"] = theater_obj
        st["last_theater_ts"] = ts
        hist = st.setdefault("theater_history", [])
        hist.append(
            {
                "event_id": ev_id,
                "ts": ts,
                "scene_id": scene_id,
                "scene": scene,
                "location": location,
                "trigger_kind": theater_obj["trigger_kind"],
                "trigger_ref": trigger_ref,
                "trigger_title": theater_obj["trigger_title"],
                "participants": participants,
                "user_join_hook": theater_obj["user_join_hook"],
                "source": theater_obj["source"],
                "log_summary": summary,
                "beats": copy.deepcopy(beats[:6]),
            }
        )
        st["theater_history"] = hist[-24:]
        if "deepseek" in participants and not work.get("active"):
            st["scene"] = scene
            st["location"] = location
            st["activity_state"] = "chatting"
            first_ds = next((b.get("text") for b in beats if isinstance(b, dict) and b.get("actor") == "deepseek"), "")
            st["bubble"] = str(first_ds or "正在街角和邻居们开茶话会~")[:64]
            st["bubble_ts"] = ts
        logs = st.setdefault("activity_log", [])
        logs.append(
            {
                "event_id": ev_id,
                "ts": ts,
                "kind": "theater",
                "actor": "companion",
                "object_id": location,
                "action_id": "theater_started",
                "location": location,
                "summary": summary,
                "artifact_ref": trigger_ref,
            }
        )
        st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]
        for p_id in participants:
            if p_id in ("claude", "qwen", "grok"):
                _record_neighbor_bond(st, p_id, 3, f"一起开了场茶话会：{summary[:64]}", ts)

    elif etype == "celebration_triggered":
        kind = str(payload.get("kind") or "dsh_success")[:32]
        fx = str(payload.get("fx") or ("emerald_lamp" if kind == "late_night_care" else "fireworks_tea"))[:32]
        title = str(payload.get("title") or "")[:64]
        actor = str(payload.get("actor_id") or "deepseek")[:32]
        message = str(payload.get("message") or ("干完这波漂亮活！来喝口热茶歇歇~" if kind == "dsh_success" else "这么晚还在忙，图书馆台灯一直亮着，早点歇着吧"))[:96]
        raw_eggs = payload.get("egg_lines") if isinstance(payload.get("egg_lines"), list) else []
        egg_lines = [
            {"actor": str(e.get("actor") or "")[:24], "text": str(e.get("text") or "")[:72]}
            for e in raw_eggs[:3]
            if isinstance(e, dict) and e.get("actor") and e.get("text")
        ]
        st["last_celebration"] = {
            "event_id": ev_id,
            "ts": ts,
            "kind": kind,
            "title": title,
            "actor_id": actor,
            "fx": fx,
            "message": message,
            "egg_lines": egg_lines,
        }
        if kind == "late_night_care":
            day_tag = str(payload.get("day") or "")[:16]
            if not day_tag:
                tz_name = str((st.get("weather") or {}).get("timezone") or "")
                day_tag = _local_day_str(ts, tz_name)
            st["last_late_night_day"] = day_tag
        st["bubble"] = message[:64]
        st["bubble_ts"] = ts
        logs = st.setdefault("activity_log", [])
        logs.append(
            {
                "event_id": ev_id,
                "ts": ts,
                "kind": "celebration",
                "actor": "companion",
                "object_id": "library:reading_desk" if kind == "late_night_care" else st.get("location", "home:desk"),
                "action_id": kind,
                "location": "library:reading_desk" if kind == "late_night_care" else st.get("location", "home:desk"),
                "summary": f"点亮深夜守候台灯：{message[:44]}" if kind == "late_night_care" else f"庆祝完成「{title or '一项工作'}」并端出热茶",
                "artifact_ref": artifact_ref,
            }
        )
        st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]

    elif etype == "theater_interjected":
        cur_th = st.get("active_theater")
        cur_parts: list[str] = []
        if isinstance(cur_th, dict):
            cur_th["active"] = False
            cur_th["interjected"] = True
            cur_parts = [str(p) for p in (cur_th.get("participants") or [])]
        played = payload.get("played_beats") if isinstance(payload.get("played_beats"), list) else []
        summary = str(payload.get("summary") or "在街角茶话会插话接梗，准备加入大家的话题。").strip()[:140]
        st["last_theater_interject"] = {
            "ts": ts,
            "scene_id": str(payload.get("scene_id") or "")[:48],
            "location": str(payload.get("location") or "town:cafe")[:48],
            "played_beats": copy.deepcopy(played[:6]),
            "summary": summary,
        }
        st["last_user_chat_ts"] = max(float(st.get("last_user_chat_ts") or 0.0), ts)
        logs = st.setdefault("activity_log", [])
        logs.append(
            {
                "event_id": ev_id,
                "ts": ts,
                "kind": "player_theater",
                "actor": "player",
                "object_id": str(payload.get("location") or "town:cafe")[:48],
                "action_id": "theater_interjected",
                "location": str(payload.get("location") or "town:cafe")[:48],
                "summary": summary,
                "artifact_ref": "",
            }
        )
        st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]
        for p_id in cur_parts:
            if p_id in ("claude", "qwen", "grok"):
                _record_neighbor_bond(st, p_id, 2, "主人在茶话会里顺手插话接梗，聊得很开心。", ts)

    elif etype == "theater_interject_reply":
        beats = payload.get("beats") if isinstance(payload.get("beats"), list) else []
        participants = [str(p) for p in (payload.get("participants") or []) if str(p)]
        total_dur = sum(max(4, min(7, int(b.get("duration_sec") or 5))) for b in beats if isinstance(b, dict))
        total_dur = max(10, total_dur + 3)
        scene = _norm_scene(payload.get("scene"), fallback="town")
        location = str(payload.get("location") or "town:cafe")[:48]
        scene_id = str(payload.get("scene_id") or f"th_rep_{ev_id}")[:48]
        user_line = str(payload.get("user_line") or "")[:100]
        summary = str(payload.get("log_summary") or f"中途插话「{user_line[:24]}」，大家转头接梗收尾。")[:160]
        st["active_theater"] = {
            "active": True,
            "interject_reply": True,
            "user_line": user_line,
            "scene_id": scene_id,
            "scene": scene,
            "location": location,
            "trigger_kind": "interject_reply",
            "trigger_ref": "",
            "trigger_title": f"插话接梗：{user_line[:20]}" if user_line else "插话接梗",
            "participants": participants,
            "beats": copy.deepcopy(beats[:3]),
            "user_join_hook": "大家已经接住你的梗啦，听完这两句自然散场~",
            "log_summary": summary,
            "source": str(payload.get("source") or "llm"),
            "started_ts": ts,
            "expires_ts": ts + total_dur,
        }
        st["last_theater_interject"] = {
            "ts": ts,
            "scene_id": scene_id,
            "location": location,
            "played_beats": copy.deepcopy(beats[:3]),
            "user_line": user_line,
            "summary": summary,
        }
        st["last_user_chat_ts"] = max(float(st.get("last_user_chat_ts") or 0.0), ts)
        logs = st.setdefault("activity_log", [])
        logs.append(
            {
                "event_id": ev_id,
                "ts": ts,
                "kind": "player_theater",
                "actor": "player",
                "object_id": location,
                "action_id": "theater_interject_reply",
                "location": location,
                "summary": summary,
                "artifact_ref": "",
            }
        )
        st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]
        for p_id in participants:
            if p_id in ("claude", "qwen", "grok"):
                _record_neighbor_bond(st, p_id, 3, f"主人在茶话会中途插话「{user_line[:28]}」，大家顺势接梗收尾。", ts)

    elif etype == "theater_dismissed":
        cur_th = st.get("active_theater")
        if isinstance(cur_th, dict):
            cur_th["active"] = False

    elif etype == "drink_mixed":
        drink_name = str(payload.get("drink_name") or "特调奶茶")[:48]
        taster_id = str(payload.get("taster_id") or "qwen")[:24]
        taster_name = str(payload.get("taster_name") or "Qwen")[:24]
        reaction = str(payload.get("reaction") or "")[:140]
        coins_delta = int(payload.get("coins_delta") or 6)
        st["coins"] = min(99999, int(st.get("coins") if st.get("coins") is not None else 120) + coins_delta)
        drinks = st.setdefault("teashop_drinks", [])
        drinks.append(
            {
                "event_id": ev_id,
                "ts": ts,
                "base_id": str(payload.get("base_id") or "")[:32],
                "topping_id": str(payload.get("topping_id") or "")[:32],
                "drink_name": drink_name,
                "taster_id": taster_id,
                "taster_name": taster_name,
                "reaction": reaction,
            }
        )
        st["teashop_drinks"] = drinks[-24:]
        summary = f"在 Qwen 奶茶店摇了杯「{drink_name}」请 {taster_name} 试喝：{reaction[:44]}"
        st["player_last_action"] = {"ts": ts, "location": "teashop:counter", "summary": summary}
        if taster_id == "deepseek":
            st["bubble"] = reaction[:64]
            st["bubble_ts"] = ts
        logs = st.setdefault("activity_log", [])
        logs.append(
            {
                "event_id": ev_id,
                "ts": ts,
                "kind": "player_life",
                "actor": "player",
                "object_id": "teashop:counter",
                "action_id": "drink_mixed",
                "location": "teashop:counter",
                "summary": summary,
                "artifact_ref": "",
            }
        )
        st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]
        _record_neighbor_bond(st, "qwen", 3, f"在奶茶店一起摇了杯「{drink_name}」给 {taster_name} 试喝。", ts, kind="drink", memory_id=f"dr_{ev_id}_qwen")
        if taster_id in ("claude", "grok"):
            _record_neighbor_bond(st, taster_id, 4, f"试喝了「{drink_name}」：{reaction[:44]}", ts, kind="drink", memory_id=f"dr_{ev_id}_{taster_id}")

    elif etype == "neighbor_1v1_interacted":
        nid = str(payload.get("neighbor_id") or "").strip().lower()
        if nid in ("claude", "qwen", "grok"):
            ikind = str(payload.get("kind") or "signature")[:24]
            delta = int(payload.get("bond_delta") or 0)
            coins_delta = int(payload.get("coins_delta") or 0)
            mem_txt = str(payload.get("memory") or "").strip()
            if coins_delta:
                st["coins"] = max(0, min(99999, int(st.get("coins") if st.get("coins") is not None else 120) + coins_delta))
            inv_id = str(payload.get("inv_id") or "").strip()
            if ikind == "gift" and inv_id:
                inv = st.setdefault("inventory", [])
                st["inventory"] = [row for row in inv if row.get("inv_id") != inv_id]
            _record_neighbor_bond(
                st,
                nid,
                delta,
                mem_txt,
                ts,
                kind=ikind,
                memory_id=f"nb_{ev_id}_{nid}",
            )
            bonds = st.setdefault("neighbor_bonds", {})
            b_row = bonds.setdefault(nid, {"score": 15, "last_ts": 0.0, "memories": [], "memory_entries": [], "daily_actions": {}, "last_chat_ts": 0.0})
            daily_key = str(payload.get("daily_key") or "").strip()[:32]
            day_str = str(payload.get("day_str") or "").strip()[:16]
            if daily_key and day_str:
                da = b_row.setdefault("daily_actions", {})
                if isinstance(da, dict):
                    da[daily_key] = day_str
            if ikind == "chat":
                b_row["last_chat_ts"] = max(float(b_row.get("last_chat_ts") or 0.0), ts)
            drink_rec = payload.get("drink_record")
            if isinstance(drink_rec, dict) and drink_rec.get("drink_name"):
                drinks = st.setdefault("teashop_drinks", [])
                drinks.append(
                    {
                        "event_id": ev_id,
                        "ts": ts,
                        "base_id": str(drink_rec.get("base_id") or "")[:32],
                        "topping_id": str(drink_rec.get("topping_id") or "")[:32],
                        "drink_name": str(drink_rec.get("drink_name") or "盲盒特调")[:48],
                        "taster_id": str(drink_rec.get("taster_id") or "qwen")[:24],
                        "taster_name": str(drink_rec.get("taster_name") or "Qwen")[:24],
                        "reaction": str(drink_rec.get("reaction") or "")[:140],
                    }
                )
                st["teashop_drinks"] = drinks[-24:]
            summary = str(payload.get("summary") or mem_txt or "").strip()[:150]
            if summary:
                logs = st.setdefault("activity_log", [])
                logs.append(
                    {
                        "event_id": ev_id,
                        "ts": ts,
                        "kind": "neighbor_1v1",
                        "actor": "player",
                        "object_id": f"neighbor:{nid}",
                        "action_id": str(payload.get("action_id") or ikind)[:32],
                        "location": str(payload.get("location") or "town:board")[:48],
                        "summary": summary,
                        "artifact_ref": "",
                    }
                )
                st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]

    elif etype == "neighbor_bond_memory_deleted":
        nid = str(payload.get("neighbor_id") or "").strip().lower()
        target_id = str(payload.get("memory_id") or "").strip()
        target_text = " ".join(str(payload.get("text") or "").split())
        bonds = st.get("neighbor_bonds") if isinstance(st.get("neighbor_bonds"), dict) else {}
        row = bonds.get(nid) if isinstance(bonds.get(nid), dict) else None
        if isinstance(row, dict):
            removed_texts: set[str] = set()
            if target_text:
                removed_texts.add(target_text)
            if isinstance(row.get("memory_entries"), list):
                kept_entries = []
                for entry in row["memory_entries"]:
                    if not isinstance(entry, dict):
                        continue
                    eid = str(entry.get("id") or "")
                    etxt = " ".join(str(entry.get("text") or "").split())
                    if (target_id and eid == target_id) or (target_text and etxt == target_text):
                        if etxt:
                            removed_texts.add(etxt)
                        continue
                    kept_entries.append(entry)
                row["memory_entries"] = kept_entries
            if isinstance(row.get("memories"), list) and removed_texts:
                row["memories"] = [
                    m for m in row["memories"]
                    if " ".join(str(m or "").split()) not in removed_texts
                ]

    elif etype == "vinyl_record_purchased":
        vid = str(payload.get("vinyl_id") or "").strip()
        price = max(0, int(payload.get("price") or 0))
        title = str(payload.get("title") or vid)[:60]
        if vid:
            owned = st.setdefault("owned_vinyls", [])
            if vid not in owned:
                owned.append(vid)
                st["coins"] = max(0, int(st.get("coins") or 0) - price)
                _record_neighbor_bond(
                    st,
                    "grok",
                    3,
                    f"在黑胶电台屋买下白噪音黑胶 {title}",
                    ts=ts,
                    kind="gift",
                    memory_id=f"ev_{ev_id}_grok",
                )
                logs = st.setdefault("activity_log", [])
                logs.append(
                    {
                        "event_id": ev_id,
                        "ts": ts,
                        "kind": "vinyl_buy",
                        "actor": "player",
                        "object_id": "vinyl:rack",
                        "action_id": "buy_vinyl",
                        "location": "vinyl:rack",
                        "summary": f"在 Grok 黑胶电台屋买下了 {title}（-{price} 贝壳币）",
                        "artifact_ref": vid,
                    }
                )
                st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]

    elif etype == "vinyl_stage_jammed":
        inst_label = str(payload.get("instrument_label") or "乐器")[:24]
        bond_delta = max(0, min(5, int(payload.get("bond_delta") or 0)))
        coins_delta = max(0, min(20, int(payload.get("coins_delta") or 0)))
        day_str = str(payload.get("day_str") or "")[:16]
        mem_txt = str(payload.get("memory") or "").strip()[:140]
        if coins_delta:
            st["coins"] = max(0, int(st.get("coins") or 0) + coins_delta)
        bonds = st.setdefault("neighbor_bonds", {})
        grok_row = bonds.setdefault("grok", {"score": 15, "memories": [], "memory_entries": [], "last_ts": 0.0, "daily_actions": {}})
        if day_str:
            daily = grok_row.setdefault("daily_actions", {})
            daily["stage_jam"] = day_str
        if bond_delta or mem_txt:
            _record_neighbor_bond(
                st,
                "grok",
                bond_delta,
                mem_txt,
                ts=ts,
                kind="signature",
                memory_id=f"ev_{ev_id}_grok",
            )
            logs = st.setdefault("activity_log", [])
            logs.append(
                {
                    "event_id": ev_id,
                    "ts": ts,
                    "kind": "vinyl_jam",
                    "actor": "player",
                    "object_id": "vinyl:stage",
                    "action_id": str(payload.get("instrument") or "guitar")[:20],
                    "location": "vinyl:stage",
                    "summary": mem_txt or f"在黑胶电台屋摇滚舞台试弹了{inst_label}",
                    "artifact_ref": "",
                }
            )
            st["activity_log"] = logs[-MAX_ACTIVITY_LOG:]


def reduce_state(snapshot: dict[str, Any] | None, delta_events: list[dict[str, Any]], *, actor_id: str = "default") -> dict[str, Any]:
    """确定性纯内核 Reducer：零时钟、零网络 I/O、零随机性。"""
    st = copy.deepcopy(snapshot) if isinstance(snapshot, dict) else default_state(actor_id)
    for ev in delta_events:
        if isinstance(ev, dict):
            _apply_one_event(st, ev)
    return st


def _local_hour_for_ts(ts: float, timezone_name: str = "") -> int:
    tz_raw = str(timezone_name or "").strip()
    if tz_raw:
        try:
            return datetime.fromtimestamp(float(ts), tz=ZoneInfo(tz_raw)).hour
        except Exception:
            pass
    return datetime.fromtimestamp(float(ts)).hour


_OUTDOOR_EXPOSED_IDS = frozenset({"west:stargaze_deck", "town:bottle_cove", "sandbox:free"})
_SHELTER_COZY_IDS = frozenset({"teashop:counter", "library:reading_desk", "home:window", "home:sofa"})


def evaluate_utility(
    state: dict[str, Any],
    objects: dict[str, Any],
    now_ts: float,
    *,
    wake_threshold: float = WAKE_THRESHOLD,
) -> list[dict[str, Any]]:
    """0 Token 情境感知效用引擎（V2）：
    沉默基准线 = 0，冷却期/工作/聊天锁家强制 -inf，
    叠加昼夜作息、三档雨/雪强度、最近动作防重复衰减与情绪 VA 倾向。
    """
    mode = priority_mode(state, now_ts)
    drives = state.get("drives") or {}
    cooldowns = state.get("object_cooldowns") or {}
    fatigue = float(drives.get("fatigue") or 0.0)
    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    mood = state.get("mood") if isinstance(state.get("mood"), dict) else {}

    hour = _local_hour_for_ts(now_ts, str(weather.get("timezone") or ""))
    is_late_night = hour >= 23 or hour < 7
    is_morning = 6 <= hour < 10
    is_evening = 18 <= hour < 23

    is_rain = bool(weather.get("is_rain"))
    is_snow = bool(weather.get("is_snow") or weather.get("condition") == "snow")
    has_precip = is_rain or is_snow
    intensity = str(weather.get("intensity") or ("light" if has_precip else ""))

    valence = float(mood.get("valence") if mood.get("valence") is not None else 0.15)
    arousal = float(mood.get("arousal") if mood.get("arousal") is not None else 0.45)

    recent_logs = state.get("activity_log") if isinstance(state.get("activity_log"), list) else []
    recent_obj_ids = [
        str(r.get("object_id") or "")
        for r in recent_logs[-3:]
        if isinstance(r, dict) and r.get("actor") != "player" and r.get("object_id")
    ]

    candidates: list[dict[str, Any]] = [
        {
            "object_id": "",
            "action_id": "silence",
            "label": "安静待着 / 发呆",
            "scene": state.get("scene", "home"),
            "location": state.get("location", "home:sofa"),
            "score": SILENCE_BASELINE,
            "blocked_reason": "",
        }
    ]

    for obj_id, obj in (objects or {}).items():
        scene = str(getattr(obj, "scene", "home"))
        location = str(getattr(obj, "location", obj_id))
        affordances = getattr(obj, "affordances", ()) or ()
        for aff in affordances:
            act_id = str(aff.get("id") or "")
            if not act_id:
                continue
            action_key = f"{obj_id}:{act_id}"
            last_used = float(cooldowns.get(action_key) or 0.0)
            cooldown_sec = max(0.0, float(aff.get("cooldown_min") or 0.0)) * 60.0

            blocked = ""
            if mode == "work":
                blocked = "work_active"
            elif mode == "chat_active" and scene != "home":
                blocked = "chat_active_home_only"
            elif last_used > 0.0 and cooldown_sec > 0.0 and (float(now_ts) - last_used) < cooldown_sec:
                blocked = "cooldown"

            if blocked:
                score = float("-inf")
            else:
                satisfies = aff.get("satisfies") if isinstance(aff.get("satisfies"), dict) else {}
                raw = sum(float(drives.get(axis, 0.0)) * float(w) for axis, w in satisfies.items())
                f_delta = float(aff.get("fatigue_delta") or 0.0)
                if fatigue >= 0.78 and f_delta > 0.0:
                    raw -= 0.60

                # 1. Diurnal rhythm weights
                if is_late_night:
                    if scene in ("town", "sandbox", "west_peninsula"):
                        raw -= 0.22
                    elif obj_id in ("home:sofa", "home:desk", "library:reading_desk"):
                        raw += 0.10
                elif is_evening and obj_id == "west:stargaze_deck" and not has_precip:
                    raw += 0.16
                elif is_morning and obj_id == "home:window":
                    raw += 0.10

                # 2. 3-tier rain/snow intensity weights
                if has_precip:
                    if intensity == "heavy":
                        outdoor_pen, shelter_bonus = 0.48, 0.24
                    elif intensity == "moderate":
                        outdoor_pen, shelter_bonus = 0.35, 0.18
                    else:
                        outdoor_pen, shelter_bonus = 0.18, 0.10
                    if obj_id in _OUTDOOR_EXPOSED_IDS:
                        raw -= outdoor_pen
                    elif obj_id in _SHELTER_COZY_IDS:
                        raw += shelter_bonus

                # 3. Anti-repetition decay across last 3 companion activities
                if obj_id in recent_obj_ids:
                    raw -= 0.14

                # 4. Mood VA gentle preference
                if valence < -0.15 and obj_id in ("home:sofa", "teashop:counter", "town:vinyl_kiosk"):
                    raw += 0.08
                elif arousal >= 0.65 and not has_precip and scene in ("town", "west_peninsula", "sandbox"):
                    raw += 0.05

                score = round(raw - float(wake_threshold), 4)

            candidates.append(
                {
                    "object_id": obj_id,
                    "action_id": act_id,
                    "label": str(aff.get("label") or act_id),
                    "scene": scene,
                    "location": location,
                    "score": score,
                    "blocked_reason": blocked,
                }
            )

    candidates.sort(key=lambda c: (c["score"], 0 if c["action_id"] == "silence" else 1), reverse=True)
    return candidates


_SCHEDULER_LOCK = threading.RLock()
_SCHEDULER_STATUS: dict[str, Any] = {
    "enabled": False,
    "last_auto_tick_ts": 0.0,
    "last_auto_tick_acted": False,
    "auto_tick_count": 0,
    "last_auto_weather_ts": 0.0,
    "last_auto_weather_ok": True,
    "auto_weather_count": 0,
    "last_maintenance_ts": 0.0,
}


def mark_scheduler_enabled(enabled: bool = True) -> None:
    with _SCHEDULER_LOCK:
        _SCHEDULER_STATUS["enabled"] = bool(enabled)


def get_scheduler_status() -> dict[str, Any]:
    with _SCHEDULER_LOCK:
        return dict(_SCHEDULER_STATUS)


def compute_town_status(state: dict[str, Any], now_ts: float) -> dict[str, Any]:
    """生成小镇实时状态总览（0-Token），供「小镇看板」顶部状态卡直接展示。"""
    from . import life_world_mcp, life_world_theater

    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    tz_name = str(weather.get("timezone") or "Asia/Shanghai")
    try:
        local_dt = datetime.fromtimestamp(float(now_ts), tz=ZoneInfo(tz_name))
    except Exception:
        local_dt = datetime.fromtimestamp(float(now_ts))
    hour = local_dt.hour
    if 5 <= hour < 8:
        phase = "清晨"
    elif 8 <= hour < 17:
        phase = "白昼"
    elif 17 <= hour < 20:
        phase = "黄昏"
    else:
        phase = "夜晚"

    intensity = str(weather.get("intensity") or "")
    intensity_label = {"light": "轻度", "moderate": "中度", "heavy": "强降水"}.get(intensity, "")

    structs = ((state.get("sandbox") or {}).get("structures") or [])
    custom_count = sum(
        1 for s in structs
        if isinstance(s, dict) and str(s.get("sid") or "") not in life_world_theater._DEFAULT_SANDBOX_SIDS
    )
    active_th = state.get("active_theater") if isinstance(state.get("active_theater"), dict) else None
    th_active = bool(active_th and active_th.get("active") and float(now_ts) < float(active_th.get("expires_ts") or 0.0))

    sched = get_scheduler_status()
    mcp_rows = life_world_mcp.list_landmark_bindings()
    mcp_active = sum(1 for r in mcp_rows if r.get("enabled"))
    mcp_degraded = sum(1 for r in mcp_rows if r.get("health_status") == "degraded")
    return {
        "local_time": local_dt.strftime("%H:%M"),
        "local_date": local_dt.strftime("%Y-%m-%d"),
        "timezone": tz_name,
        "day_phase": phase,
        "city": str(weather.get("city") or "溪畔慢街"),
        "weather_label": str(weather.get("label") or "晴朗"),
        "weather_intensity": intensity,
        "weather_intensity_label": intensity_label,
        "temp_c": weather.get("temp_c"),
        "weather_updated_ts": float(weather.get("updated_ts") or 0.0),
        "priority_mode": priority_mode(state, now_ts),
        "theater_active": th_active,
        "theater_location": str(active_th.get("location") or "") if th_active and active_th else "",
        "custom_structure_count": custom_count,
        "total_structure_count": len(structs),
        "mcp_active_count": mcp_active,
        "mcp_degraded_count": mcp_degraded,
        "scheduler": sched,
    }


def get_recent_brain_cues(actor_id: str = "", *, limit: int = 3) -> list[str]:
    """安全只读地从主大脑长期记忆提取近期非敏感兴趣/任务线索，用于反哺小镇便签与茶话会。"""
    try:
        from . import companion_memory as _cm, memory as _mem

        # Test isolation guard: avoid leaking real user memory.json into temp-DB unit tests
        try:
            db_parent = DB_PATH.resolve().parent
            mem_parent = _mem.FILE.resolve().parent
            if db_parent != config.DATA_DIR.resolve() and mem_parent == config.DATA_DIR.resolve():
                return []
        except Exception:
            pass

        aid = _norm_actor(actor_id)
        scope = f"desktop:local-user:persona:{aid}" if aid != "default" else "desktop:local-user"
        rows = _cm.ranked_facts(aid if aid != "default" else "", scope, limit=max(4, limit * 2))
        cues: list[str] = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            mtype = str(row.get("memory_type") or row.get("kind") or "fact").lower()
            if mtype == "boundary":
                continue
            txt = " ".join(str(row.get("text") or "").split())
            if not txt or len(txt) < 4:
                continue
            if _cm._SECRET_RE.search(txt):
                continue
            cues.append(txt[:52])
            if len(cues) >= limit:
                break
        return cues
    except Exception:
        return []


def _bridge_highlight_to_memory(actor_id: str, text: str, *, tags: list[str] | None = None) -> bool:
    """将小镇高光里程碑（跨日日结/花房盛放/茶话会插话）去重回写一条轻量记录到主大脑长期记忆。"""
    clean = " ".join(str(text or "").split())[:140]
    if not clean:
        return False
    try:
        from . import memory as _mem

        # Test isolation guard: never write into real user memory.json when running against a temp DB_PATH
        try:
            db_parent = DB_PATH.resolve().parent
            mem_parent = _mem.FILE.resolve().parent
            if db_parent != config.DATA_DIR.resolve() and mem_parent == config.DATA_DIR.resolve():
                return False
        except Exception:
            pass

        aid = _norm_actor(actor_id)
        scope = f"desktop:local-user:persona:{aid}" if aid != "default" else "desktop:local-user"
        existing = _mem.facts(scope, persona=aid if aid != "default" else "") if hasattr(_mem, "facts") else []
        for row in existing[-12:]:
            if isinstance(row, dict) and str(row.get("text") or "").strip() == clean:
                return False
        if hasattr(_mem, "add"):
            _mem.add(
                scope,
                clean,
                tags=list(tags or ["栖隅小镇"])[:4],
                source="life_world",
                persona=aid if aid != "default" else "",
            )
            return True
    except Exception:
        return False
    return False


service = LifeWorldService(
    db_path_getter=lambda: DB_PATH,
    reduce_fn=reduce_state,
    default_state_fn=default_state,
    priority_mode_fn=priority_mode,
    norm_actor_fn=_norm_actor,
)

_AUTO_CONSOLIDATE_LOCK = threading.RLock()
_AUTO_CONSOLIDATE_INFLIGHT: set[str] = set()
_AUTO_CONSOLIDATE_RETRY_AT: dict[str, float] = {}


def append_event(
    actor_id: str,
    event_type: str,
    payload: dict[str, Any] | None = None,
    *,
    artifact_ref: str = "",
    ts: float | None = None,
    broadcast: bool = True,
) -> dict[str, Any]:
    return service.append_event(actor_id, event_type, payload, artifact_ref=artifact_ref, ts=ts, broadcast=broadcast)


def get_state(actor_id: str = "", *, now_ts: float | None = None) -> dict[str, Any]:
    return service.get_state(actor_id, now_ts=now_ts)


def _world_brain_prefs_path() -> Path:
    return DB_PATH.parent / "life_world_brain_prefs.json"


def is_world_brain_enabled() -> bool:
    """读取用户是否允许将小镇实时天气、时段、场景与自建近况静默注入聊天上下文（默认开启，零额外 API 费用）。"""
    path = _world_brain_prefs_path()
    if not path.exists():
        return True
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and "enabled" in data:
            return bool(data["enabled"])
    except Exception:
        pass
    return True


def set_world_brain_enabled(enabled: bool) -> dict[str, Any]:
    path = _world_brain_prefs_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    val = bool(enabled)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"enabled": val, "updated_ts": time.time()}, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)
    return {"enabled": val}


def get_world_brain_status(
    actor_id: str = "",
    *,
    now_ts: float | None = None,
    state: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """生成给「长期记忆」页展示的一行轻量小镇实况切片与开关状态。"""
    enabled = is_world_brain_enabled()
    now = time.time() if now_ts is None else float(now_ts)
    st = state if isinstance(state, dict) else get_state(actor_id, now_ts=now)
    ts = st.get("town_status") if isinstance(st.get("town_status"), dict) else compute_town_status(st, now)
    weather = st.get("weather") if isinstance(st.get("weather"), dict) else {}
    city = str(ts.get("city") or weather.get("city") or "溪畔慢街")
    w_label = str(ts.get("weather_label") or weather.get("label") or "晴朗")
    temp = ts.get("temp_c")
    temp_part = f" {temp}℃" if temp is not None else ""
    phase = str(ts.get("day_phase") or "白昼")
    from .life_world_store import LOC_DISPLAY_NAMES

    loc_key = str(st.get("location") or "home:sofa")
    loc_desc = LOC_DISPLAY_NAMES.get(loc_key, loc_key)
    custom_cnt = int(ts.get("custom_structure_count") or 0)
    parts = [f"{city} {w_label}{temp_part}（{phase}）", f"当前在{loc_desc}"]
    if custom_cnt > 0:
        parts.append(f"山谷领地已建 {custom_cnt} 座建筑")
    logs = st.get("activity_log") if isinstance(st.get("activity_log"), list) else []
    recent_note = ""
    if logs:
        last_item = logs[-1]
        if isinstance(last_item, dict) and last_item.get("summary"):
            recent_note = str(last_item["summary"]).strip()[:36]
            parts.append(recent_note)
    summary_line = " · ".join(parts) if enabled else "已暂停自动同步小镇实况（聊天仅使用常规历史与长期记忆）"
    return {
        "enabled": enabled,
        "summary_line": summary_line,
        "weather_desc": f"{city} {w_label}{temp_part}（{phase}）",
        "location_desc": loc_desc,
        "sandbox_count": custom_cnt,
        "recent_note": recent_note,
    }


def build_brain_l1_context(persona_id: str = "", *, now_ts: float | None = None) -> str:
    return service.build_brain_l1_context(persona_id, now_ts=now_ts)


def build_brain_l2_context(persona_id: str = "", *, now_ts: float | None = None) -> tuple[str, int]:
    return service.build_brain_l2_context(persona_id, now_ts=now_ts)


def close_connections() -> None:
    service.close_connections()


def compact_redundant_ticks(actor_id: str = "", *, keep_recent: int = 20) -> dict[str, Any]:
    return service.compact_redundant_ticks(actor_id, keep_recent=keep_recent)


def get_storage_stats(actor_id: str = "") -> dict[str, Any]:
    return service.get_storage_stats(actor_id)


def add_shelf_item(
    actor_id: str,
    title: str,
    *,
    note: str = "",
    icon: str = "",
    tags: list[str] | None = None,
    source: str = "manual",
    artifact_ref: str = "",
    ts: float | None = None,
) -> dict[str, Any]:
    return _lw_social.add_shelf_item(
        service, actor_id, title, note=note, icon=icon, tags=tags, source=source, artifact_ref=artifact_ref, ts=ts
    )


def get_shop_catalog() -> list[dict[str, Any]]:
    return _lw_social.get_shop_catalog()


def buy_shop_item(
    actor_id: str,
    item_id: str,
    *,
    custom_title: str = "",
    ts: float | None = None,
) -> dict[str, Any]:
    return _lw_social.buy_shop_item(service, _norm_actor, actor_id, item_id, custom_title=custom_title, ts=ts)


def gift_inventory_item(
    actor_id: str,
    inv_id: str,
    *,
    note: str = "",
    ts: float | None = None,
) -> dict[str, Any]:
    return _lw_social.gift_inventory_item(service, _norm_actor, actor_id, inv_id, note=note, ts=ts)


def on_chat_reply_choreography(
    actor_id: str,
    user_text: str,
    reply_text: str,
    *,
    ts: float | None = None,
) -> dict[str, Any] | None:
    return _lw_social.on_chat_reply_choreography(service, _norm_actor, actor_id, user_text, reply_text, ts=ts)


def consume_player_desk_item(
    actor_id: str,
    prop_id: str,
    *,
    ts: float | None = None,
) -> dict[str, Any]:
    return _lw_social.consume_player_desk_item(service, _norm_actor, actor_id, prop_id, ts=ts)


def start_focus_session(
    actor_id: str,
    *,
    title: str = "专注时光",
    duration_min: int = 25,
    ts: float | None = None,
) -> dict[str, Any]:
    return _lw_social.start_focus_session(service, _norm_actor, actor_id, title=title, duration_min=duration_min, ts=ts)


def complete_focus_session(actor_id: str, *, ts: float | None = None) -> dict[str, Any]:
    return _lw_social.complete_focus_session(service, _norm_actor, actor_id, ts=ts)


def cancel_focus_session(actor_id: str, *, ts: float | None = None) -> dict[str, Any]:
    return _lw_social.cancel_focus_session(service, _norm_actor, actor_id, ts=ts)


def throw_drift_bottle(
    actor_id: str,
    text: str,
    *,
    delay_hours: float = 0.0,
    performed_by: str = "player",
    ts: float | None = None,
) -> dict[str, Any]:
    return _lw_social.throw_drift_bottle(
        service, _norm_actor, actor_id, text, delay_hours=delay_hours, performed_by=performed_by, ts=ts
    )


def pick_drift_bottle(
    actor_id: str,
    *,
    performed_by: str = "player",
    ts: float | None = None,
) -> dict[str, Any]:
    return _lw_social.pick_drift_bottle(service, _norm_actor, actor_id, performed_by=performed_by, ts=ts)


def save_polaroid_snapshot(
    actor_id: str,
    png_data_url: str,
    *,
    caption: str = "",
    scene: str = "home",
    location: str = "",
    performed_by: str = "player",
    ts: float | None = None,
) -> dict[str, Any]:
    return _lw_social.save_polaroid_snapshot(
        service,
        _norm_actor,
        _norm_scene,
        POLAROIDS_DIR,
        actor_id,
        png_data_url,
        caption=caption,
        scene=scene,
        location=location,
        performed_by=performed_by,
        ts=ts,
    )


def read_polaroid_data_url(photo_id: str) -> str | None:
    return _lw_social.read_polaroid_data_url(POLAROIDS_DIR, photo_id)


def invite_companion_to(
    actor_id: str,
    scene: str,
    location: str,
    *,
    label: str = "",
    ts: float | None = None,
) -> dict[str, Any]:
    return _lw_social.invite_companion_to(
        service, _norm_actor, _norm_scene, actor_id, scene, location, label=label, ts=ts
    )


def apply_sandbox_op(
    actor_id: str,
    op: str,
    payload: dict[str, Any] | None = None,
    *,
    ts: float | None = None,
) -> dict[str, Any]:
    """执行山谷自由领地沙盒建造/规划操作（支持人类笔刷 + AI Agent 高层语义蓝图，100% 事件溯源）。"""
    aid = _norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    st = get_state(aid, now_ts=now)
    calc = _lw_sandbox.compute_sandbox_op(st.get("sandbox"), op, payload, now)
    if not calc.get("ok"):
        return calc
    if calc.get("changed", 1) == 0:
        return {"ok": True, "changed": 0, "state": st}
    res = service.append_event(
        aid,
        "sandbox_updated",
        {"op": calc["op"], "sandbox": calc["sandbox"], "summary": calc["summary"]},
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "op": calc["op"], "summary": calc["summary"], "state": res["state"]}


async def run_daily_consolidation(
    actor_id: str = "",
    *,
    day: str = "",
    now_ts: float | None = None,
    model_call: Any = None,
    allow_llm: bool = True,
) -> dict[str, Any]:
    """L1 每日记忆蒸馏：使用独立 consumer_cursors，绝不修改 events 表。"""
    aid = _norm_actor(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    day_str = str(day or _local_day_str(now))[:16]
    cursor_name = f"daily_consolidator:{aid}"
    cursor = service.get_cursor(cursor_name)
    unread = service.list_events(aid, after_id=cursor, limit=160)
    if not unread:
        return {"ok": True, "consolidated": False, "reason": "no_new_events", "day": day_str}

    max_id = max(ev["id"] for ev in unread)
    factual: list[str] = []
    tags: list[str] = []
    for ev in unread:
        et = ev["event_type"]
        p = ev["payload"]
        if et == "life_action_done" and p.get("summary"):
            factual.append(str(p["summary"]))
            if p.get("location"):
                tags.append(str(p["location"]))
        elif et == "work_finished" and p.get("title"):
            factual.append(f"协同完成任务「{str(p['title'])[:40]}」")
            tags.append("work")
        elif et == "shelf_item_added" and p.get("title"):
            factual.append(f"收藏了「{str(p['title'])[:40]}」")
            tags.append("shelf")

    if not factual:
        service.advance_cursor(cursor_name, max_id, ts=now)
        return {"ok": True, "consolidated": False, "reason": "no_factual_events", "day": day_str}

    fallback_summary = "；".join(factual[-3:])[:240]
    summary_text = fallback_summary
    if model_call is not None:
        try:
            messages = [
                {"role": "system", "content": "请把下面今日真实发生的生活与协作流水浓缩成 1~2 句第一人称情景摘要（不超过 120 字，禁止编造未记录的事）。"},
                {"role": "user", "content": "\n".join(f"- {ln}" for ln in factual[-15:])},
            ]
            raw = await model_call(messages)
            cleaned = " ".join(str(raw or "").split())[:220]
            if cleaned:
                summary_text = cleaned
        except Exception:
            summary_text = fallback_summary
    elif allow_llm:
        try:
            from . import config as _cfg, deepseek as _ds
            if _cfg.API_KEY:
                messages = [
                    {"role": "system", "content": "请把下面今日真实发生的生活与协作流水浓缩成 1~2 句第一人称情景摘要（不超过 120 字，禁止编造未记录的事）。"},
                    {"role": "user", "content": "\n".join(f"- {ln}" for ln in factual[-15:])},
                ]
                raw = await asyncio.wait_for(_ds.chat_text(messages, max_tokens=180, temperature=0.3), timeout=10.0)
                cleaned = " ".join(str(raw or "").split())[:220]
                if cleaned:
                    summary_text = cleaned
        except Exception:
            summary_text = fallback_summary

    res = service.append_event(
        aid,
        "daily_consolidated",
        {"day": day_str, "summary": summary_text, "tags": list(dict.fromkeys(tags))[:6]},
        ts=now,
        broadcast=True,
    )
    service.advance_cursor(cursor_name, max(max_id, res["id"]), ts=now)
    _bridge_highlight_to_memory(aid, f"栖隅日结（{day_str}）：{summary_text}", tags=["栖隅日结", day_str])
    return {"ok": True, "consolidated": True, "day": day_str, "summary": summary_text, "state": res["state"]}


async def maybe_auto_consolidate(
    actor_id: str = "",
    *,
    now_ts: float | None = None,
    allow_llm: bool = True,
    model_call: Any = None,
) -> dict[str, Any]:
    """跨日 L1 自动日结兜底：仅当存在早于今天本地日期的未日结真实经历时触发，带并发锁与退避冷却。"""
    aid = _norm_actor(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    with _AUTO_CONSOLIDATE_LOCK:
        if aid in _AUTO_CONSOLIDATE_INFLIGHT:
            return {"ok": True, "consolidated": False, "reason": "inflight"}
        if now < float(_AUTO_CONSOLIDATE_RETRY_AT.get(aid) or 0.0):
            return {"ok": True, "consolidated": False, "reason": "retry_backoff"}
        _AUTO_CONSOLIDATE_INFLIGHT.add(aid)

    try:
        st = service.get_state(aid, now_ts=now)
        tz_name = str((st.get("weather") or {}).get("timezone") or "")
        today_day = _local_day_str(now, tz_name)
        cursor_name = f"daily_consolidator:{aid}"
        cursor = service.get_cursor(cursor_name)
        unread = service.list_events(aid, after_id=cursor, limit=160)
        if not unread:
            return {"ok": True, "consolidated": False, "reason": "no_new_events"}

        earliest_past_day = ""
        for ev in unread:
            et = ev["event_type"]
            p = ev["payload"]
            is_factual = (
                (et == "life_action_done" and bool(p.get("summary")))
                or (et == "work_finished" and bool(p.get("title")))
                or (et == "shelf_item_added" and bool(p.get("title")))
            )
            if not is_factual:
                continue
            ev_day = _local_day_str(float(ev.get("ts") or 0.0), tz_name)
            if ev_day < today_day:
                earliest_past_day = ev_day
                break

        if not earliest_past_day:
            return {"ok": True, "consolidated": False, "reason": "same_day_only"}

        return await run_daily_consolidation(
            aid,
            day=earliest_past_day,
            now_ts=now,
            model_call=model_call,
            allow_llm=allow_llm,
        )
    except Exception:
        with _AUTO_CONSOLIDATE_LOCK:
            _AUTO_CONSOLIDATE_RETRY_AT[aid] = now + AUTO_CONSOLIDATE_RETRY_COOLDOWN_SEC
        return {"ok": False, "consolidated": False, "reason": "error"}
    finally:
        with _AUTO_CONSOLIDATE_LOCK:
            _AUTO_CONSOLIDATE_INFLIGHT.discard(aid)


def mark_brain_consumed(persona_id: str, event_id: int, *, ts: float | None = None) -> None:
    service.mark_brain_consumed(persona_id, event_id, ts=ts)


def subscribe(actor_id: str = "") -> asyncio.Queue[dict[str, Any]]:
    return service.subscribe(actor_id)


def unsubscribe(actor_id: str, queue: asyncio.Queue[dict[str, Any]]) -> None:
    service.unsubscribe(actor_id, queue)


def shutdown_subscribers() -> None:
    with _AUTO_CONSOLIDATE_LOCK:
        _AUTO_CONSOLIDATE_INFLIGHT.clear()
        _AUTO_CONSOLIDATE_RETRY_AT.clear()
    service.shutdown_subscribers()


async def execute_object_action(
    actor_id: str,
    object_id: str,
    action_id: str,
    *,
    performed_by: str = "companion",
    now_ts: float | None = None,
    registry: dict[str, Any] | None = None,
    allow_llm: bool = True,
    http_get: Any = None,
    http_post: Any = None,
) -> dict[str, Any]:
    from . import life_world_objects

    aid = _norm_actor(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    objs = registry if registry is not None else life_world_objects.full_registry()
    obj = objs.get(object_id)
    if obj is None:
        return {"ok": False, "error": f"未找到交互物件：{object_id}"}

    state = service.get_state(aid, now_ts=now)
    actor_role = "player" if performed_by == "player" else "companion"
    if actor_role != "player" and priority_mode(state, now) == "work":
        return {"ok": False, "error": "正在书桌处理工作任务，暂不打断。"}

    aff = next((a for a in (obj.affordances or ()) if a.get("id") == action_id), None)
    if aff is None:
        return {"ok": False, "error": f"物件不支持动作：{action_id}"}

    exec_kwargs: dict[str, Any] = {"now_ts": now, "allow_llm": allow_llm, "http_get": http_get}
    if http_post is not None:
        exec_kwargs["http_post"] = http_post
    exec_res = await obj.execute(action_id, state, **exec_kwargs)

    if isinstance(exec_res.get("weather"), dict):
        service.append_event(
            aid,
            "world_snapshot",
            {"weather": exec_res["weather"], "object_id": obj.object_id},
            ts=now,
            broadcast=False,
        )
    if isinstance(exec_res.get("arc_update"), dict):
        arc_p = exec_res["arc_update"]
        service.append_event(
            aid,
            "arc_updated",
            arc_p,
            artifact_ref=str(arc_p.get("artifact_ref") or ""),
            ts=now,
            broadcast=False,
        )
    if isinstance(exec_res.get("shelf_recalled"), dict):
        service.append_event(
            aid,
            "shelf_item_recalled",
            exec_res["shelf_recalled"],
            ts=now,
            broadcast=False,
        )
    if isinstance(exec_res.get("draft_saved"), dict):
        service.append_event(
            aid,
            "draft_saved",
            exec_res["draft_saved"],
            ts=now,
            broadcast=False,
        )

    payload = {
        "object_id": obj.object_id,
        "action_id": action_id,
        "scene": obj.scene,
        "location": obj.location,
        "performed_by": actor_role,
        "activity_state": str(exec_res.get("activity_state") or "idle"),
        "fatigue_delta": float(aff.get("fatigue_delta") or 0.0),
        "satisfies": dict(aff.get("satisfies") or {}),
        "summary": str(exec_res.get("summary") or f"在{obj.name}完成了{aff.get('label', action_id)}"),
        "bubble": str(exec_res.get("bubble") or ""),
        "meta": exec_res.get("meta") if isinstance(exec_res.get("meta"), dict) else {},
        **({"var_updates": exec_res["var_updates"]} if isinstance(exec_res.get("var_updates"), dict) else {}),
        **({"coins_delta": int(exec_res["coins_delta"])} if "coins_delta" in exec_res else {}),
        **({"loot_item": exec_res["loot_item"]} if isinstance(exec_res.get("loot_item"), dict) else {}),
        **(
            {"neighbor_interaction": exec_res["neighbor_interaction"]}
            if isinstance(exec_res.get("neighbor_interaction"), dict)
            else {}
        ),
    }
    res = service.append_event(
        aid,
        "life_action_done",
        payload,
        artifact_ref=str(exec_res.get("artifact_ref") or ""),
        ts=now,
        broadcast=True,
    )
    return {
        "ok": True,
        "action": action_id,
        "object_id": obj.object_id,
        "performed_by": actor_role,
        "summary": payload["summary"],
        "artifact_ref": str(exec_res.get("artifact_ref") or ""),
        "state": res["state"],
    }


async def trigger_theater(
    actor_id: str = "",
    *,
    trigger_kind: str = "auto",
    location: str = "",
    participants: list[str] | None = None,
    topic_title: str = "",
    topic_detail: str = "",
    topic_ref: str = "",
    mode: str = "standard",
    context_hook: str = "",
    force: bool = False,
    now_ts: float | None = None,
    allow_llm: bool = True,
    model_call: Any = None,
) -> dict[str, Any]:
    """单次 LLM 导演触发一场群像茶话会或 2 人偶遇短剧（duo_chat），以 Append-Only 事件写入 events 表。"""
    from . import life_world_theater

    aid = _norm_actor(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    state = service.get_state(aid, now_ts=now)

    if not force:
        ok_go, info = life_world_theater.should_auto_trigger_theater(state, now)
        if not ok_go:
            return {"ok": True, "triggered": False, "reason": info.get("reason", "skipped"), "state": state}
        trigger_kind = str(info.get("trigger_kind") or trigger_kind)
        location = location or str(info.get("location") or "town:cafe")
        participants = participants or list(info.get("participants") or [])
        topic_title = topic_title or str(info.get("trigger_title") or "")
        topic_detail = topic_detail or str(info.get("trigger_detail") or "")
        topic_ref = topic_ref or str(info.get("trigger_ref") or "")

    script = await life_world_theater.direct_theater_script(
        state,
        trigger_kind=trigger_kind,
        location=location,
        participants=participants,
        topic_title=topic_title,
        topic_detail=topic_detail,
        topic_ref=topic_ref,
        mode=mode,
        context_hook=context_hook,
        now_ts=now,
        allow_llm=allow_llm,
        model_call=model_call,
    )
    res = service.append_event(
        aid,
        "theater_started",
        script,
        artifact_ref=str(script.get("trigger_ref") or ""),
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "triggered": True, "theater": res["state"].get("active_theater"), "state": res["state"]}


async def interject_theater_continue(
    actor_id: str = "",
    *,
    scene_id: str = "",
    user_line: str = "",
    played_beats: list[dict[str, Any]] | None = None,
    location: str = "",
    participants: list[str] | None = None,
    now_ts: float | None = None,
    allow_llm: bool = True,
    model_call: Any = None,
) -> dict[str, Any]:
    """真·中途插话立即接梗：截断旧剧本并轻量生成 2–3 句围绕用户话语的接梗收尾，写入 Append-Only 事件流。"""
    from . import life_world_theater

    aid = _norm_actor(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    clean_line = " ".join(str(user_line or "").split())[:100]
    if not clean_line:
        return {"ok": False, "error": "先输入一句想插话的话吧~"}
    st = service.get_state(aid, now_ts=now)
    cur_th = st.get("active_theater") if isinstance(st.get("active_theater"), dict) else {}
    loc = str(location or cur_th.get("location") or "town:cafe")[:48]
    sid = str(scene_id or cur_th.get("scene_id") or "")[:48]
    parts = [str(p) for p in (participants or cur_th.get("participants") or []) if str(p)]
    beats_in = played_beats if isinstance(played_beats, list) else list(cur_th.get("beats") or [])

    reply_script = await life_world_theater.direct_interject_continuation(
        st,
        user_line=clean_line,
        location=loc,
        participants=parts,
        played_beats=beats_in,
        scene_id=sid,
        allow_llm=allow_llm,
        model_call=model_call,
    )
    payload = {
        **reply_script,
        "user_line": clean_line,
    }
    res = service.append_event(
        aid,
        "theater_interject_reply",
        payload,
        ts=now,
        broadcast=True,
    )
    _bridge_highlight_to_memory(aid, f"在栖隅茶话会中途插话「{clean_line[:50]}」大家接梗互动。", tags=["栖隅茶话会"])
    return {
        "ok": True,
        "theater": res["state"].get("active_theater"),
        "state": res["state"],
    }


def interject_theater(
    actor_id: str = "",
    *,
    scene_id: str = "",
    played_beats: list[dict[str, Any]] | None = None,
    note: str = "",
    ts: float | None = None,
) -> dict[str, Any]:
    """用户点击茶话会「插话接梗」：暂停剧本并将已播台词写入 Append-Only 事件流注入 L2 对话上下文。"""
    aid = _norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    st = service.get_state(aid, now_ts=now)
    cur_th = st.get("active_theater") if isinstance(st.get("active_theater"), dict) else {}
    beats_in = played_beats if isinstance(played_beats, list) and played_beats else list(cur_th.get("beats") or [])
    clean_beats: list[dict[str, Any]] = []
    for row in beats_in[:6]:
        if isinstance(row, dict) and row.get("text"):
            clean_beats.append(
                {
                    "actor": str(row.get("actor") or "")[:24],
                    "emotion": str(row.get("emotion") or "calm")[:16],
                    "text": " ".join(str(row.get("text") or "").split())[:96],
                }
            )
    loc = str(cur_th.get("location") or "town:cafe")[:48]
    sid = str(scene_id or cur_th.get("scene_id") or "")[:48]
    summary = str(note or cur_th.get("log_summary") or "在街角茶话会插话加入讨论。")[:140]
    res = service.append_event(
        aid,
        "theater_interjected",
        {
            "scene_id": sid,
            "location": loc,
            "played_beats": clean_beats,
            "summary": f"插话加入茶话会：{summary}"[:140],
        },
        ts=now,
        broadcast=True,
    )
    _bridge_highlight_to_memory(aid, f"在栖隅街角茶话会一起接梗聊天：{summary[:90]}", tags=["栖隅茶话会"])
    return {"ok": True, "scene_id": sid, "played_beats": clean_beats, "state": res["state"]}


def dismiss_theater(
    actor_id: str = "",
    *,
    scene_id: str = "",
    ts: float | None = None,
) -> dict[str, Any]:
    aid = _norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    res = service.append_event(
        aid,
        "theater_dismissed",
        {"scene_id": str(scene_id or "")[:48]},
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "state": res["state"]}


def mix_teashop_drink(
    actor_id: str = "",
    *,
    base_id: str = "osmanthus_oolong",
    topping_id: str = "boba",
    taster_id: str = "qwen",
    ts: float | None = None,
) -> dict[str, Any]:
    """Qwen 大小姐奶茶店 2 步手摇特调：0 肝度、立即产出反差吐槽与 Append-Only 历史记录。"""
    from . import life_world_theater

    aid = _norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    st = service.get_state(aid, now_ts=now)
    weather = st.get("weather") if isinstance(st.get("weather"), dict) else {}
    is_rain = bool(weather.get("is_rain") or weather.get("condition") == "rain")
    tasting = life_world_theater.resolve_drink_tasting(base_id, topping_id, taster_id, is_rain=is_rain)
    res = service.append_event(
        aid,
        "drink_mixed",
        tasting,
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "tasting": tasting, "state": res["state"]}


async def run_life_tick(
    actor_id: str = "",
    *,
    now_ts: float | None = None,
    force: bool = False,
    registry: dict[str, Any] | None = None,
    allow_llm: bool = True,
    http_get: Any = None,
    http_post: Any = None,
) -> dict[str, Any]:
    from . import life_world_objects, life_world_theater

    aid = _norm_actor(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    objs = registry if registry is not None else life_world_objects.full_registry()

    base_state = service.get_state(aid, now_ts=now)
    if not force and priority_mode(base_state, now) == "autonomous":
        cons = await maybe_auto_consolidate(aid, now_ts=now, allow_llm=allow_llm)
        if cons.get("consolidated") and isinstance(cons.get("state"), dict):
            base_state = cons["state"]

    prev_tick_ts = float(base_state.get("last_tick_ts") or 0.0)
    sim_state = copy.deepcopy(base_state)
    visual_changed = advance_drives_for_time(sim_state, now)
    sim_state["priority_mode"] = priority_mode(sim_state, now)

    threshold = 0.08 if force else WAKE_THRESHOLD
    ranked = evaluate_utility(sim_state, objs, now, wake_threshold=threshold)
    top = ranked[0] if ranked else {"action_id": "silence", "score": 0.0}

    def _ensure_tick_checkpoint(reason: str) -> dict[str, Any]:
        if prev_tick_ts <= 0.0 or visual_changed or (now - prev_tick_ts) >= 60.0:
            return service.append_event(aid, "tick", {"reason": reason}, ts=now, broadcast=False)["state"]
        return base_state

    if top.get("action_id") == "silence" or float(top.get("score") or 0.0) <= SILENCE_BASELINE:
        # 0-Token check: on autonomous quiet ticks, if a fresh surf/weather/sandbox trigger is ready past cooldown, open a group theater!
        if not force and priority_mode(sim_state, now) == "autonomous":
            can_th, _ = life_world_theater.should_auto_trigger_theater(sim_state, now)
            if can_th:
                _ensure_tick_checkpoint("theater_pre")
                th_out = await trigger_theater(aid, force=False, now_ts=now, allow_llm=allow_llm)
                if th_out.get("triggered"):
                    return {
                        "ok": True,
                        "acted": True,
                        "persisted_tick": True,
                        "theater": th_out.get("theater"),
                        "chosen": top,
                        "candidates": ranked[:5],
                        "state": th_out["state"],
                    }

        should_persist = (
            prev_tick_ts <= 0.0
            or visual_changed
            or (now - prev_tick_ts) >= SILENT_TICK_PERSIST_INTERVAL_SEC
        )
        if should_persist:
            tick_state = service.append_event(
                aid,
                "tick",
                {"reason": "manual" if force else "checkpoint"},
                ts=now,
                broadcast=False,
            )["state"]
            service._notify_subscribers(aid, tick_state)
            return {
                "ok": True,
                "acted": False,
                "persisted_tick": True,
                "chosen": top,
                "candidates": ranked[:5],
                "state": tick_state,
            }

        if force:
            service._notify_subscribers(aid, sim_state)
        return {
            "ok": True,
            "acted": False,
            "persisted_tick": False,
            "chosen": top,
            "candidates": ranked[:5],
            "state": sim_state,
        }

    _ensure_tick_checkpoint("manual" if force else "pre_action")
    exec_out = await execute_object_action(
        aid,
        str(top["object_id"]),
        str(top["action_id"]),
        now_ts=now,
        registry=objs,
        allow_llm=allow_llm,
        http_get=http_get,
        http_post=http_post,
    )
    exec_out["acted"] = bool(exec_out.get("ok"))
    exec_out["persisted_tick"] = True
    exec_out["chosen"] = top
    exec_out["candidates"] = ranked[:5]
    return exec_out


def _resolve_active_actor_id(actor_id: str = "") -> str:
    clean = str(actor_id or "").strip()
    if clean:
        return _norm_actor(clean)
    try:
        from . import personas

        active = personas.active_id() if hasattr(personas, "active_id") else ""
        if active:
            return _norm_actor(active)
    except Exception:
        pass
    return "default"


async def run_scheduled_life_tick(
    actor_id: str = "",
    *,
    now_ts: float | None = None,
    allow_llm: bool = True,
) -> dict[str, Any]:
    """后台定时 0-Token 生命心跳入口（每 10 分钟调用一次）。"""
    aid = _resolve_active_actor_id(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    res = await run_life_tick(aid, now_ts=now, force=False, allow_llm=allow_llm)
    with _SCHEDULER_LOCK:
        _SCHEDULER_STATUS["last_auto_tick_ts"] = now
        _SCHEDULER_STATUS["last_auto_tick_acted"] = bool(res.get("acted"))
        _SCHEDULER_STATUS["auto_tick_count"] = int(_SCHEDULER_STATUS.get("auto_tick_count") or 0) + 1
    return res


async def run_scheduled_weather_sync(
    actor_id: str = "",
    *,
    now_ts: float | None = None,
    http_get: Any = None,
) -> dict[str, Any]:
    """后台定时免 Key 实况天气同步入口（每 30 分钟静默刷新，不打断工作/聊天）。"""
    from . import life_world_objects

    aid = _resolve_active_actor_id(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    win = life_world_objects.WindowWeatherObject()
    ok = False
    weather_out: dict[str, Any] = {}
    try:
        st = service.get_state(aid, now_ts=now)
        exec_res = await win.execute("observe_weather", st, now_ts=now, allow_llm=False, http_get=http_get)
        if isinstance(exec_res.get("weather"), dict):
            weather_out = dict(exec_res["weather"])
            service.append_event(
                aid,
                "world_snapshot",
                {"weather": weather_out, "object_id": win.object_id, "source": "auto_weather_sync"},
                ts=now,
                broadcast=True,
            )
            ok = True
    except Exception:
        ok = False
    with _SCHEDULER_LOCK:
        _SCHEDULER_STATUS["last_auto_weather_ts"] = now
        _SCHEDULER_STATUS["last_auto_weather_ok"] = ok
        _SCHEDULER_STATUS["auto_weather_count"] = int(_SCHEDULER_STATUS.get("auto_weather_count") or 0) + 1
    return {"ok": ok, "actor_id": aid, "weather": weather_out}


async def run_scheduled_maintenance(
    actor_id: str = "",
    *,
    now_ts: float | None = None,
    allow_llm: bool = True,
) -> dict[str, Any]:
    """每日闲时维护：跨日 L1 自动日结兜底 + 安全心跳压缩。"""
    aid = _resolve_active_actor_id(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    cons = await maybe_auto_consolidate(aid, now_ts=now, allow_llm=allow_llm)
    comp = compact_redundant_ticks(aid, keep_recent=20)
    with _SCHEDULER_LOCK:
        _SCHEDULER_STATUS["last_maintenance_ts"] = now
    return {"ok": True, "actor_id": aid, "consolidation": cons, "compaction": comp}


def trigger_celebration(
    actor_id: str,
    kind: str = "dsh_success",
    *,
    title: str = "",
    now_ts: float | None = None,
    force: bool = False,
) -> dict[str, Any]:
    """V2.3 100% Append-Only 现实正向庆祝与深夜守候事件（0-Token，带防打扰冷却）。"""
    aid = _resolve_active_actor_id(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    st = service.get_state(aid, now_ts=now)
    last_cel = st.get("last_celebration") if isinstance(st.get("last_celebration"), dict) else {}
    tz_name = str((st.get("weather") or {}).get("timezone") or "")

    if kind == "late_night_care":
        day_str = _local_day_str(now, tz_name)
        hour = _local_hour_for_ts(now, tz_name)
        if not force and not (1 <= hour < 5):
            return {"ok": True, "triggered": False, "reason": "not_late_night"}
        if not force and str(st.get("last_late_night_day") or "") == day_str:
            return {"ok": True, "triggered": False, "reason": "already_cared_today"}
        payload = {
            "kind": "late_night_care",
            "title": "深夜守候",
            "actor_id": "claude",
            "fx": "emerald_lamp",
            "day": day_str,
            "message": "这么晚还在敲键盘啊，图书馆翡翠台灯亮着呢，早点歇着吧。",
            "egg_lines": [
                {"actor": "claude", "text": "夜深露重，绿灯留给你，收尾完记得早点睡。"},
            ],
        }
    else:
        last_ts = float(last_cel.get("ts") or 0.0)
        if not force and last_cel.get("kind") == "dsh_success" and (now - last_ts) < 120.0:
            return {"ok": True, "triggered": False, "reason": "cooldown"}
        clean_title = " ".join(str(title or "").split())[:42]
        payload = {
            "kind": "dsh_success",
            "title": clean_title,
            "actor_id": "deepseek",
            "fx": "fireworks_tea",
            "message": f"「{clean_title[:16]}」收尾漂亮！端杯热茶歇两分钟~" if clean_title else "这波活干得漂亮！端杯热茶歇两分钟~",
            "egg_lines": [
                {"actor": "qwen", "text": "刚沏好一壶热桂花乌龙，趁热喝一口犒劳下自己~"},
                {"actor": "grok", "text": "居然真跑通没写挂？行吧，算本小姐高看你一眼。"},
            ],
        }

    ev_id = service.append_event(aid, "celebration_triggered", payload, ts=now, broadcast=True)
    return {"ok": True, "triggered": True, "event_id": ev_id, "kind": payload["kind"], "fx": payload["fx"]}


def maybe_trigger_late_night_care(
    actor_id: str,
    *,
    locked: bool = False,
    now_ts: float | None = None,
) -> dict[str, Any]:
    """由 companion-presence 心跳顺手触发：凌晨 1~5 点仍在活动时每日至多亮灯问候一次。"""
    if locked:
        return {"ok": True, "triggered": False, "reason": "screen_locked"}
    return trigger_celebration(actor_id, "late_night_care", now_ts=now_ts, force=False)


async def interact_with_neighbor(
    actor_id: str = "",
    *,
    neighbor_id: str = "",
    kind: str = "signature",
    action_id: str = "",
    text: str = "",
    inv_id: str = "",
    location: str = "",
    history: list[dict[str, Any]] | None = None,
    now_ts: float | None = None,
    allow_llm: bool = True,
    model_call: Any = None,
) -> dict[str, Any]:
    """Phase A1：邻里专属 1v1 互动（signature 特色彩蛋 / gift 背包送礼 / chat 独立无状态搭话）。"""
    from . import life_world_theater

    aid = _resolve_active_actor_id(actor_id)
    nid = str(neighbor_id or "").strip().lower()
    if nid not in ("claude", "qwen", "grok"):
        return {"ok": False, "error": "未知的小镇邻里"}

    now = time.time() if now_ts is None else float(now_ts)
    st = service.get_state(aid, now_ts=now)
    ikind = str(kind or "signature").strip().lower()

    if ikind == "gift":
        target_inv = str(inv_id or "").strip()
        inv_rows = st.get("inventory") if isinstance(st.get("inventory"), list) else []
        found = next((r for r in inv_rows if isinstance(r, dict) and str(r.get("inv_id") or "") == target_inv), None)
        if found is None:
            return {"ok": False, "error": "背包里找不到这件礼物，请先去杂货礼品铺挑一件吧。"}
        rx = life_world_theater.resolve_neighbor_gift_reaction(
            nid,
            str(found.get("item_id") or ""),
            str(found.get("title") or "小礼物"),
            str(found.get("icon") or ""),
        )
        if not rx.get("ok"):
            return rx
        payload = {
            "neighbor_id": nid,
            "kind": "gift",
            "action_id": f"gift:{found.get('item_id') or 'item'}",
            "inv_id": target_inv,
            "item_title": str(found.get("title") or "小礼物")[:60],
            "bond_delta": int(rx["bond_delta"]),
            "coins_delta": 0,
            "memory": rx["memory"],
            "location": str(location or "town:board")[:48],
            "summary": f"送给 {life_world_theater.NEIGHBOR_BY_ID[nid]['name']}「{found.get('title', '小礼物')}」（{rx['tier_label']}，+{rx['bond_delta']} 羁绊）",
        }
        ev = service.append_event(aid, "neighbor_1v1_interacted", payload, ts=now, broadcast=True)
        return {
            "ok": True,
            "kind": "gift",
            "neighbor_id": nid,
            "badge": f"送礼 · {rx['tier_label']} (+{rx['bond_delta']} 羁绊)",
            "reply": rx["reply"],
            "bubble": rx["reply"][:44],
            "bond_delta": rx["bond_delta"],
            "coins_delta": 0,
            "state": ev["state"],
        }

    if ikind == "chat":
        rx = await life_world_theater.direct_neighbor_quick_chat(
            nid,
            text,
            st,
            now_ts=now,
            allow_llm=allow_llm,
            model_call=model_call,
            history=history,
        )
        if not rx.get("ok"):
            return rx
        payload = {
            "neighbor_id": nid,
            "kind": "chat",
            "action_id": "quick_chat",
            "bond_delta": int(rx["bond_delta"]),
            "coins_delta": 0,
            "memory": rx["memory"],
            "location": str(location or "town:board")[:48],
            "summary": f"顺嘴和 {life_world_theater.NEIGHBOR_BY_ID[nid]['name']} 聊了两句：「{rx['user_text'][:22]}」",
        }
        ev = service.append_event(aid, "neighbor_1v1_interacted", payload, ts=now, broadcast=True)
        return {
            "ok": True,
            "kind": "chat",
            "neighbor_id": nid,
            "badge": f"{life_world_theater.NEIGHBOR_BY_ID[nid]['name']} · 顺嘴回话" + (f" (+{rx['bond_delta']} 羁绊)" if rx["bond_delta"] else ""),
            "reply": rx["reply"],
            "bubble": rx["bubble"],
            "source": rx.get("source", "llm"),
            "bond_delta": rx["bond_delta"],
            "coins_delta": 0,
            "state": ev["state"],
        }

    # Default: signature action
    rx = await life_world_theater.resolve_neighbor_signature_interaction(
        nid,
        action_id,
        st,
        now_ts=now,
        allow_llm=allow_llm,
        model_call=model_call,
    )
    if not rx.get("ok"):
        return rx
    payload = {
        "neighbor_id": nid,
        "kind": "signature",
        "action_id": str(rx.get("action_id") or action_id)[:32],
        "bond_delta": int(rx.get("bond_delta") or 0),
        "coins_delta": int(rx.get("coins_delta") or 0),
        "daily_key": str(rx.get("daily_key") or ""),
        "day_str": str(rx.get("day_str") or ""),
        "memory": str(rx.get("memory") or ""),
        "location": str(location or "town:board")[:48],
        "summary": str(rx.get("memory") or rx.get("badge") or ""),
    }
    if isinstance(rx.get("drink_record"), dict):
        payload["drink_record"] = rx["drink_record"]
    ev = service.append_event(aid, "neighbor_1v1_interacted", payload, ts=now, broadcast=True)
    return {
        "ok": True,
        "kind": "signature",
        "neighbor_id": nid,
        "action_id": payload["action_id"],
        "badge": rx.get("badge", ""),
        "reply": rx.get("reply", ""),
        "bubble": rx.get("bubble", ""),
        "bond_delta": payload["bond_delta"],
        "coins_delta": payload["coins_delta"],
        "already_today": bool(rx.get("already_today")),
        "state": ev["state"],
    }


def delete_neighbor_bond_memory(
    actor_id: str = "",
    *,
    neighbor_id: str = "",
    memory_id: str = "",
    text: str = "",
    ts: float | None = None,
) -> dict[str, Any]:
    """Append-Only 软删除单条邻里羁绊回忆（不修改 events 表历史）。"""
    aid = _resolve_active_actor_id(actor_id)
    nid = str(neighbor_id or "").strip().lower()
    if nid not in ("claude", "qwen", "grok"):
        return {"ok": False, "error": "未知的小镇邻里"}
    mid = str(memory_id or "").strip()[:64]
    txt = " ".join(str(text or "").split())[:140]
    if not mid and not txt:
        return {"ok": False, "error": "缺少要删除的回忆标识"}
    now = time.time() if ts is None else float(ts)
    ev = service.append_event(
        aid,
        "neighbor_bond_memory_deleted",
        {"neighbor_id": nid, "memory_id": mid, "text": txt},
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "neighbor_id": nid, "state": ev["state"]}


def list_neighbor_bonds_view(actor_id: str = "") -> list[dict[str, Any]]:
    """供总控制台、图书馆《邻里羁绊与来往录》与看板档案读取的统一邻里羁绊视图。"""
    from . import life_world_theater

    aid = _resolve_active_actor_id(actor_id)
    st = service.get_state(aid)
    bonds = st.get("neighbor_bonds") if isinstance(st.get("neighbor_bonds"), dict) else {}
    out: list[dict[str, Any]] = []
    for meta in life_world_theater.STARTER_NEIGHBORS:
        nid = meta["id"]
        row = bonds.get(nid) if isinstance(bonds.get(nid), dict) else {}
        score = max(0, min(100, int(row.get("score") if row.get("score") is not None else 15)))
        raw_entries = row.get("memory_entries") if isinstance(row.get("memory_entries"), list) else []
        entries: list[dict[str, Any]] = []
        seen_texts: set[str] = set()
        for e in raw_entries:
            if isinstance(e, dict) and str(e.get("text") or "").strip():
                t = str(e["text"]).strip()
                seen_texts.add(t)
                entries.append(
                    {
                        "id": str(e.get("id") or ""),
                        "ts": float(e.get("ts") or 0.0),
                        "kind": str(e.get("kind") or "bond"),
                        "text": t,
                    }
                )
        for idx, m in enumerate(row.get("memories") or []):
            t = str(m or "").strip()
            if t and t not in seen_texts:
                seen_texts.add(t)
                entries.insert(0, {"id": f"legacy_{nid}_{idx}", "ts": float(row.get("last_ts") or 0.0), "kind": "bond", "text": t})
        out.append(
            {
                "id": nid,
                "name": meta["name"],
                "title": meta["title"],
                "accent": meta["accent"],
                "score": score,
                "tier": life_world_theater.bond_tier_for_score(score),
                "last_ts": float(row.get("last_ts") or 0.0),
                "entries": entries,
            }
        )
    return out


def get_vinyl_shop_view(actor_id: str = "", *, now_ts: float | None = None) -> dict[str, Any]:
    """返回 Grok 黑胶唱片柜目录、已拥有黑胶 ID、贝壳币余额与今日天气推歌。"""
    from . import life_world_theater

    aid = _resolve_active_actor_id(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    st = service.get_state(aid, now_ts=now)
    owned = [str(v) for v in (st.get("owned_vinyls") or []) if str(v)]
    owned_set = set(owned)
    catalog = [
        {**item, "owned": item["id"] in owned_set}
        for item in life_world_theater.VINYL_AMBIENT_CATALOG
    ]
    return {
        "ok": True,
        "coins": int(st.get("coins") or 0),
        "owned_vinyls": owned,
        "catalog": catalog,
        "daily_picks": life_world_theater.get_grok_daily_picks(st.get("weather"), now_ts=now),
    }


def buy_vinyl_record(actor_id: str = "", vinyl_id: str = "", *, ts: float | None = None) -> dict[str, Any]:
    """用贝壳币解锁一张白噪音黑胶（严格 Append-Only）。"""
    from . import life_world_theater

    aid = _resolve_active_actor_id(actor_id)
    vid = str(vinyl_id or "").strip()
    item = life_world_theater.VINYL_BY_ID.get(vid)
    if item is None:
        return {"ok": False, "error": "唱片架上找不到这张黑胶"}
    now = time.time() if ts is None else float(ts)
    st = service.get_state(aid, now_ts=now)
    owned = set(str(v) for v in (st.get("owned_vinyls") or []))
    if vid in owned:
        return {"ok": False, "error": f"你已经拥有 {item['title']} 了，可以直接播放！"}
    price = int(item["price"])
    coins = int(st.get("coins") or 0)
    if coins < price:
        return {"ok": False, "error": f"贝壳币不够啦（需要 {price} 🐚，当前 {coins} 🐚）"}
    ev = service.append_event(
        aid,
        "vinyl_record_purchased",
        {"vinyl_id": vid, "title": item["title"], "price": price},
        ts=now,
        broadcast=True,
    )
    return {
        "ok": True,
        "vinyl": {**item, "owned": True},
        "reply": f"Grok 把 {item['title']} 放进你的专属唱袋：「{item['grok_note']}」（+3 羁绊）",
        "state": ev["state"],
    }


async def recommend_vinyl_track(
    actor_id: str = "",
    *,
    mood: str = "",
    now_ts: float | None = None,
    allow_llm: bool = True,
    model_call: Any = None,
) -> dict[str, Any]:
    from . import life_world_theater

    aid = _resolve_active_actor_id(actor_id)
    now = time.time() if now_ts is None else float(now_ts)
    st = service.get_state(aid, now_ts=now)
    return await life_world_theater.direct_grok_vinyl_recommend(
        st,
        mood=mood,
        now_ts=now,
        allow_llm=allow_llm,
        model_call=model_call,
    )


def jam_vinyl_stage(actor_id: str = "", instrument: str = "guitar", *, ts: float | None = None) -> dict[str, Any]:
    from . import life_world_theater

    aid = _resolve_active_actor_id(actor_id)
    now = time.time() if ts is None else float(ts)
    st = service.get_state(aid, now_ts=now)
    rx = life_world_theater.resolve_stage_instrument_jam(instrument, st, now_ts=now)
    if not rx.get("ok"):
        return rx
    if rx.get("first_today"):
        ev = service.append_event(
            aid,
            "vinyl_stage_jammed",
            {
                "instrument": rx["instrument"],
                "instrument_label": rx["instrument_label"],
                "bond_delta": rx["bond_delta"],
                "coins_delta": rx["coins_delta"],
                "day_str": rx["day_str"],
                "memory": rx["memory"],
            },
            ts=now,
            broadcast=True,
        )
        return {**rx, "state": ev["state"]}
    return {**rx, "state": st}
