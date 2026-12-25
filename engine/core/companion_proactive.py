"""非侵入式桌面主动陪伴引擎：内心独白门控 + 微切换时机 + 软反馈冷却。

参考业界桌面宠物 UX 与 MaiBot `talk_value` 思路：
1. **内心独白先过门槛（Covert Inner Monologue -> Overt Gate）**：
   先算 `impulse = relevance + arousal_bonus + affinity_bonus - annoyance_penalty`，
   达不到阈值或处于冷却/专注/休息时段时，只留在耐心队列里憋着，不打扰用户。
2. **微切换时机（Micro-Transition Triggers）**：
   只响应自然空隙：`idle_return`（离开回来）、`agent_done`（刚一起做完事）、
   `late_night`（深夜轻提醒，每晚至多 1 次）、`gentle_lull`（连续操作后的轻停顿）。
3. **软反馈闭环（Soft Feedback Loop）**：
   用户点气泡互动 → 重置连续忽略并小幅提升亲近加成；
   气泡淡出未理会 → 自动拉长静默冷却（最多拉长至 4 倍），越少回应越安静。
"""
from __future__ import annotations

import random
import time
import uuid
from datetime import date, datetime
from typing import Any

from nonebot.log import logger

from . import chatlog, clock, companion_memory, config, deepseek, jsonstore, life, personas, runtime, system_monitor

STATE_FILE = config.DATA_DIR / "companion_proactive.json"
IMPULSE_THRESHOLD = 0.52
DEFAULT_COOLDOWN_MIN = 35
MAX_COOLDOWN_MULTIPLIER = 4.0

_RT_ENABLED = "companion_proactive_enabled"
_RT_FOCUS_MUTE = "companion_focus_mute"
_RT_COOLDOWN_MIN = "companion_proactive_cooldown_min"
_RT_QUIET_HOURS = "companion_quiet_hours"

_PROACTIVE_STYLES = {"auto", "quiet", "balanced", "lively"}
_STYLE_FACTORS = {"quiet": 1.45, "balanced": 1.0, "lively": 0.68}
_LIVELY_CUES = ("活泼", "粘人", "黏人", "话痨", "元气", "热情", "撒娇", "外向", "爱聊天")
_QUIET_CUES = ("慢热", "高冷", "安静", "话少", "克制", "冷静", "内向", "寡言", "社恐")


def _persona_pace_factor(persona_id: str = "", style: str = "auto") -> float:
    """按人设性格或显式风格返回节律系数（<1 更频繁，>1 更克制，不设每日硬上限）。"""
    st = str(style or "auto").strip().lower()
    if st in _STYLE_FACTORS:
        return _STYLE_FACTORS[st]
    pid = life._resolve(persona_id) if persona_id else ""
    item = personas.get(pid) if pid else None
    if not item:
        return 1.0
    card = personas.card_of(item) or {}
    parts = [str(card.get("identity") or ""), str(card.get("voice") or "")]
    parts.extend(str(x) for x in (card.get("traits") or []))
    parts.append(str(item.get("text") or "")[:400])
    blob = " ".join(parts)
    lively_hits = sum(1 for w in _LIVELY_CUES if w in blob)
    quiet_hits = sum(1 for w in _QUIET_CUES if w in blob)
    if lively_hits > quiet_hits:
        return 0.78
    if quiet_hits > lively_hits:
        return 1.35
    return 1.0

_TRIGGER_BASE_RELEVANCE: dict[str, float] = {
    "manual_test": 0.95,
    "agent_done": 0.86,
    "follow_up": 0.84,
    "late_night": 0.78,
    "idle_return": 0.74,
    "quiet_checkin": 0.62,
    "gentle_lull": 0.60,
}

_FALLBACK_LINES: dict[str, tuple[str, ...]] = {
    "idle_return": ("回来啦，歇会儿了没？", "刚回来啊，在桌边呢。"),
    "agent_done": ("刚才那件事收尾了，看看效果？", "活儿忙完了，喘口气再接着来。"),
    "late_night": ("有点晚了，忙完手头这段早点歇着。", "夜深了，喝口水早点睡。"),
    "quiet_checkin": ("忙啥呢，好一会儿没动静了。", "顺路过来冒个泡，在忙什么呢？"),
    "gentle_lull": ("忙了挺久了吧，活动下肩颈。", "我就在边上，有事直接叫我。"),
    "manual_test": ("在呢，状态正常。", "在边上待着呢，有事直接说。"),
}


def get_settings() -> dict:
    enabled = runtime.get(_RT_ENABLED, True)
    focus_mute = runtime.get(_RT_FOCUS_MUTE, True)
    raw_cd = runtime.get(_RT_COOLDOWN_MIN, DEFAULT_COOLDOWN_MIN)
    try:
        cooldown_min = max(5, min(240, int(float(raw_cd))))
    except (TypeError, ValueError):
        cooldown_min = DEFAULT_COOLDOWN_MIN
    quiet_hours = str(runtime.get(_RT_QUIET_HOURS, "00:00-08:00") or "00:00-08:00").strip()
    return {
        "enabled": bool(enabled),
        "focus_mute": bool(focus_mute),
        "cooldown_min": cooldown_min,
        "quiet_hours": quiet_hours,
    }


def save_settings(*, enabled: Any = None, focus_mute: Any = None,
                  cooldown_min: Any = None, quiet_hours: Any = None,
                  persona_id: str = "", style: Any = None) -> dict:
    if enabled is not None:
        runtime.put(_RT_ENABLED, bool(enabled))
    if focus_mute is not None:
        runtime.put(_RT_FOCUS_MUTE, bool(focus_mute))
    if cooldown_min is not None:
        try:
            val = max(5, min(240, int(float(cooldown_min))))
            runtime.put(_RT_COOLDOWN_MIN, val)
        except (TypeError, ValueError):
            pass
    if quiet_hours is not None:
        text = str(quiet_hours or "").strip()
        if len(text) <= 20:
            runtime.put(_RT_QUIET_HOURS, text)
    if style is not None:
        st = str(style or "auto").strip().lower()
        if st in _PROACTIVE_STYLES:
            pid = life._resolve(persona_id)
            with jsonstore.lock_for(STATE_FILE):
                data = _load()
                bucket = _bucket(data, pid)
                bucket["style"] = st
                bucket["next_speak_after"] = 0.0
                _save(data)
    return get_settings()


def _load() -> dict:
    raw = jsonstore.load(STATE_FILE, {})
    return raw if isinstance(raw, dict) else {}


def _save(data: dict) -> None:
    try:
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(STATE_FILE, data, indent=2)
    except Exception as exc:  # noqa: BLE001
        logger.debug("保存主动陪伴状态失败（忽略）: {}", exc)


def _bucket(data: dict, pid: str) -> dict:
    return data.setdefault("personas", {}).setdefault(pid or "", {
        "last_spoke_at": 0.0,
        "next_speak_after": 0.0,
        "last_spoke_slot": "",
        "style": "auto",
        "last_user_chat_at": 0.0,
        "consecutive_ignores": 0,
        "affinity_bonus": 0.0,
        "late_night_day": "",
        "recent_thoughts": [],
    })


def record_user_chat(persona_id: str = "", *, now_ts: float | None = None) -> None:
    """用户发来聊天消息：记录互动时间并清零连续忽略，让主动发起自然接轨。"""
    pid = life._resolve(persona_id)
    now = time.time() if now_ts is None else float(now_ts)
    with jsonstore.lock_for(STATE_FILE):
        data = _load()
        bucket = _bucket(data, pid)
        bucket["last_user_chat_at"] = now
        bucket["consecutive_ignores"] = 0
        for item in bucket.get("recent_thoughts") or []:
            if item.get("outcome") == "pending":
                item["outcome"] = "engaged"
        _save(data)


def record_assistant_spoke(
    persona_id: str = "",
    *,
    now_ts: float | None = None,
    cooldown_scale: float = 0.75,
) -> None:
    """角色刚做完主动/任务播报：顺手推后主动冒泡冷却，避免刚汇报完立刻重复搭话。"""
    pid = life._resolve(persona_id)
    now = time.time() if now_ts is None else float(now_ts)
    cfg = get_settings()
    scale = max(0.2, min(2.0, float(cooldown_scale)))
    with jsonstore.lock_for(STATE_FILE):
        data = _load()
        bucket = _bucket(data, pid)
        cooldown_sec = effective_cooldown_seconds(cfg, bucket, pid)
        bucket["last_spoke_at"] = max(float(bucket.get("last_spoke_at") or 0.0), now)
        bucket["next_speak_after"] = max(
            float(bucket.get("next_speak_after") or 0.0),
            now + cooldown_sec * scale,
        )
        _save(data)


def _format_agent_activity_note(agent_activity: dict | None) -> str:
    if not isinstance(agent_activity, dict) or not agent_activity.get("running"):
        return ""
    title = " ".join(
        str(agent_activity.get("projectTitle") or agent_activity.get("prompt") or "后台任务").split()
    )[:60]
    try:
        step_count = max(0, int(agent_activity.get("stepCount") or 0))
    except (TypeError, ValueError):
        step_count = 0
    try:
        elapsed_min = max(0, int(agent_activity.get("elapsedMin") or 0))
    except (TypeError, ValueError):
        elapsed_min = 0
    progress_bits = []
    if step_count > 0:
        progress_bits.append(f"目前第 {step_count} 步")
    if elapsed_min > 0:
        progress_bits.append(f"已运行约 {elapsed_min} 分钟")
    progress_text = "，".join(progress_bits) if progress_bits else "刚刚启动"
    if agent_activity.get("awaitingApproval"):
        approval = " ".join(str(agent_activity.get("approvalSummary") or "").split())[:50]
        approval_tail = f"，待确认：{approval}" if approval else ""
        return (
            f"当前后台 Agent 实况：正在等待用户确认审批（任务「{title}」，{progress_text}{approval_tail}）。"
            "任务尚未完成。"
        )
    return (
        f"当前后台 Agent 实况：后台 Agent 正在自动执行任务「{title}」（{progress_text}，尚未完成），"
        "电脑屏幕或键鼠可能正由 Agent 自动操作。"
    )


def _in_quiet_hours(quiet_spec: str, dt: datetime) -> bool:
    if not quiet_spec or "-" not in quiet_spec:
        return False
    try:
        a, b = quiet_spec.split("-", 1)
        sh, sm = map(int, a.strip().split(":"))
        eh, em = map(int, b.strip().split(":"))
    except ValueError:
        return False
    now_m = dt.hour * 60 + dt.minute
    start_m = sh * 60 + sm
    end_m = eh * 60 + em
    if start_m == end_m:
        return False
    if start_m < end_m:
        return start_m <= now_m < end_m
    return now_m >= start_m or now_m < end_m


def effective_cooldown_seconds(cfg: dict, bucket: dict, persona_id: str = "") -> float:
    base_sec = max(300.0, float(cfg.get("cooldown_min") or DEFAULT_COOLDOWN_MIN) * 60.0)
    ignores = max(0, int(bucket.get("consecutive_ignores") or 0))
    mult = min(MAX_COOLDOWN_MULTIPLIER, 1.0 + 0.65 * ignores)
    pace = _persona_pace_factor(persona_id, bucket.get("style", "auto"))
    return max(300.0, base_sec * pace * mult)


def evaluate_impulse(
    persona_id: str = "",
    *,
    trigger: str = "gentle_lull",
    focus_active: bool = False,
    locked: bool = False,
    agent_activity: dict | None = None,
    now_ts: float | None = None,
    dt: datetime | None = None,
    rng: Any = None,
) -> dict:
    """内心独白门控评分：人设节律 + 随机冷却窗 + 环境闲聊意愿门控（不设每日硬上限）。"""
    pid = life._resolve(persona_id)
    now = time.time() if now_ts is None else float(now_ts)
    now_dt = dt or datetime.fromtimestamp(now)
    cfg = get_settings()
    data = _load()
    bucket = _bucket(data, pid)
    trig = str(trigger or "gentle_lull").strip().lower()
    if trig not in _TRIGGER_BASE_RELEVANCE:
        trig = "gentle_lull"

    manual = trig == "manual_test"
    if not manual and isinstance(agent_activity, dict) and agent_activity.get("running") and trig in {"gentle_lull", "idle_return"}:
        return {"action": "suppress", "reason": "agent_running_lull_suppressed", "impulse": 0.0}
    if not manual and not cfg["enabled"]:
        return {"action": "suppress", "reason": "disabled", "impulse": 0.0}
    if not manual and locked:
        return {"action": "suppress", "reason": "screen_locked", "impulse": 0.0}
    if not manual and focus_active and cfg["focus_mute"]:
        return {"action": "suppress", "reason": "focus_muted", "impulse": 0.0}

    badge = life.status_badge(pid, dt=now_dt, auto_seed=False)
    today_str = now_dt.date().isoformat()
    if trig == "late_night" and bucket.get("late_night_day") == today_str:
        return {"action": "suppress", "reason": "late_night_already_sent", "impulse": 0.0}

    if not manual and trig != "late_night":
        if badge.get("resting") or _in_quiet_hours(cfg.get("quiet_hours", ""), now_dt):
            return {"action": "suppress", "reason": "quiet_or_resting", "impulse": 0.0}

    ignores = max(0, int(bucket.get("consecutive_ignores") or 0))
    pace = _persona_pace_factor(pid, bucket.get("style", "auto"))
    cooldown_sec = effective_cooldown_seconds(cfg, bucket, pid)
    last_spoke = float(bucket.get("last_spoke_at") or 0.0)
    next_after = float(bucket.get("next_speak_after") or 0.0)
    if not manual and trig != "agent_done":
        if last_spoke > 0:
            floor_sec = cooldown_sec if ignores > 0 else cooldown_sec * 0.75
            wait_until = max(last_spoke + floor_sec, next_after)
        else:
            wait_until = next_after
        if wait_until > 0 and now < wait_until:
            return {
                "action": "hold",
                "reason": "cooldown",
                "impulse": 0.0,
                "remaining_sec": round(wait_until - now, 1),
            }

    last_chat = float(bucket.get("last_user_chat_at") or 0.0)
    min_chat_gap = min(cooldown_sec, max(300.0, cooldown_sec * 0.5))
    if not manual and trig != "agent_done" and last_chat > 0 and (now - last_chat) < min_chat_gap:
        return {
            "action": "hold",
            "reason": "recent_chat",
            "impulse": 0.0,
            "remaining_sec": round(min_chat_gap - (now - last_chat), 1),
        }

    mood = badge.get("mood_state") or {}
    arousal = float(mood.get("arousal", 0.45))
    affinity = max(-0.1, min(0.15, float(bucket.get("affinity_bonus") or 0.0)))

    relevance = _TRIGGER_BASE_RELEVANCE[trig]
    arousal_bonus = (arousal - 0.45) * 0.20
    annoyance_penalty = ignores * 0.05
    impulse = round(max(0.0, min(1.0, relevance + arousal_bonus + affinity - annoyance_penalty)), 3)

    if not manual and impulse < IMPULSE_THRESHOLD:
        return {
            "action": "hold",
            "reason": "below_threshold",
            "impulse": impulse,
            "threshold": IMPULSE_THRESHOLD,
        }

    if not manual and trig in {"quiet_checkin", "gentle_lull"} and last_spoke > 0:
        prob = 0.55
        if badge.get("slot") and badge.get("slot") != bucket.get("last_spoke_slot"):
            prob += 0.25
        if pace < 0.9:
            prob += 0.15
        elif pace > 1.15:
            prob -= 0.15
        prob = max(0.25, min(0.92, prob))
        r = rng or random
        if r.random() > prob:
            return {
                "action": "hold",
                "reason": "spontaneous_defer",
                "impulse": impulse,
                "defer_sec": round(r.uniform(480.0, 1500.0), 1),
            }

    return {
        "action": "speak",
        "reason": trig,
        "impulse": impulse,
        "threshold": IMPULSE_THRESHOLD,
        "cooldown_min": round(cooldown_sec / 60.0, 1),
        "pace_factor": round(pace, 2),
        "badge": badge,
    }


def _fallback_bubble(
    trigger: str,
    badge: dict,
    context_note: str = "",
    agent_activity: dict | None = None,
) -> str:
    if isinstance(agent_activity, dict) and agent_activity.get("running"):
        if agent_activity.get("awaitingApproval"):
            return "Agent 那边卡在等你点确认呢，顺手瞄一眼？"
        return "后台那活儿还在跑着呢，先歇会儿陪本鲸聊两句？"
    if trigger == "agent_done" and context_note:
        short = " ".join(str(context_note).split())[:18]
        return f"刚一起把「{short}」收尾啦，要不要看看？"
    choices = _FALLBACK_LINES.get(trigger) or _FALLBACK_LINES["gentle_lull"]
    idx = int(date.today().toordinal() + len(badge.get("now") or "")) % len(choices)
    return choices[idx]


async def maybe_speak(
    persona_id: str = "",
    *,
    trigger: str = "gentle_lull",
    focus_active: bool = False,
    locked: bool = False,
    context_note: str = "",
    agent_activity: dict | None = None,
    scope: str = "",
    now_ts: float | None = None,
    dt: datetime | None = None,
    model_call=None,
    rng: Any = None,
) -> dict:
    """跑完整内心独白门控；通过时用快模型生成 1–2 句自然主动消息，否则安静返回。"""
    pid = life._resolve(persona_id)
    now = time.time() if now_ts is None else float(now_ts)
    now_dt = dt or datetime.fromtimestamp(now)
    cfg_pro = get_settings()
    agent_running = isinstance(agent_activity, dict) and bool(agent_activity.get("running"))
    if (
        cfg_pro.get("focus_mute")
        and not agent_running
        and trigger in {"quiet_checkin", "gentle_lull"}
        and bool(system_monitor.probe_foreground_activity().get("is_gaming"))
    ):
        return {"ok": True, "action": "skip", "reason": "gaming_focus_mute"}

    # Phase 4: Prioritize due Follow-up Hook on natural micro-transition windows (consumed strictly once!)
    due_hook = None
    if not agent_running and trigger in {"idle_return", "gentle_lull", "quiet_checkin", "follow_up", "manual_test"}:
        try:
            due_hook = companion_memory.peek_due_follow_up(pid, now_ts=now, dt=now_dt)
        except Exception:  # noqa: BLE001
            due_hook = None

    effective_trigger = "follow_up" if (due_hook and trigger in {"idle_return", "gentle_lull", "quiet_checkin"}) else trigger
    decision = evaluate_impulse(
        pid,
        trigger=effective_trigger,
        focus_active=focus_active,
        locked=locked,
        agent_activity=agent_activity,
        now_ts=now,
        dt=now_dt,
        rng=rng,
    )
    if decision["action"] != "speak":
        if decision.get("reason") == "spontaneous_defer" and decision.get("defer_sec"):
            with jsonstore.lock_for(STATE_FILE):
                data = _load()
                bucket = _bucket(data, pid)
                bucket["next_speak_after"] = now + float(decision["defer_sec"])
                _save(data)
        return {"ok": True, **decision}

    badge = decision["badge"]
    persona_obj = personas.get(pid) if pid else None
    persona_name = str((persona_obj or {}).get("name") or badge.get("persona_name") or "鲸鱼娘")
    persona_style = (
        personas.desktop_voice_anchor(persona_snapshot=persona_obj, limit=340)
        if persona_obj
        else ""
    ) or " ".join(str((persona_obj or {}).get("text") or "").split())[:300]
    text = ""
    chosen_model = companion_memory.utility_model()

    if config.API_KEY or model_call is not None:
        trigger_desc = {
            "idle_return": "用户离开电脑一阵子后刚刚回到屏幕前",
            "agent_done": f"刚才一起用 Agent 完成了一项任务（{context_note or '刚收尾'}）",
            "late_night": "已经深夜了，用户还在电脑前",
            "quiet_checkin": (
                "后台 Agent 正在替用户干活，你想顺口陪用户聊一句或一起等进度"
                if agent_running
                else "距离上次和用户聊天已经过去一阵子，想自然地主动找对方搭句话"
            ),
            "gentle_lull": "用户忙了一会儿刚停下手",
            "manual_test": "用户刚点了一下想听你随口主动搭句话",
        }.get(trigger, "用户刚停下手")
        recent_chat_snip = ""
        idle_note = ""
        if scope:
            try:
                rows = chatlog.recent(scope, limit=6, for_model=False) or []
                last_ts = None
                fresh_lines = []
                for r in rows:
                    r_ts = chatlog._valid_ts(r.get("ts"))
                    if r_ts is not None:
                        last_ts = r_ts
                    if r_ts is None or not chatlog._same_local_day(r_ts, now) or (now - r_ts) > 7200:
                        continue
                    role_label = "用户" if r.get("role") == "user" else persona_name
                    c = " ".join(str(r.get("content") or "").split())[:90]
                    if c:
                        hhmm = time.strftime("%H:%M", time.localtime(r_ts))
                        fresh_lines.append(f"[{hhmm}] {role_label}: {c}")
                if fresh_lines:
                    recent_chat_snip = "\n".join(fresh_lines[-4:])[:400]
                if last_ts is not None:
                    gap = max(0.0, now - last_ts)
                    crossed = not chatlog._same_local_day(last_ts, now)
                    if crossed:
                        idle_note = (
                            f"距离上次和用户对话已过去 {chatlog.format_elapsed(gap)}"
                            "（已跨天，这是新的一天首次搭话，禁止把昨天的游戏或电脑状态当成现在正在发生）"
                        )
                    elif gap >= 7200:
                        idle_note = (
                            f"距离上次和用户对话已过去 {chatlog.format_elapsed(gap)}"
                            "（已有较长间隔，按新话题自然开场）"
                        )
                    else:
                        idle_note = f"距离上次对话约 {chatlog.format_elapsed(gap)}"
            except Exception:  # noqa: BLE001
                recent_chat_snip = ""
                idle_note = ""

        data_snapshot = _load()
        recent_openers = [
            str(item.get("text") or "").strip()
            for item in (_bucket(data_snapshot, pid).get("recent_thoughts") or [])[-3:]
            if item.get("text")
        ]
        sys_prompt = (
            f"你是「{persona_name}」。现在你要用你自己的角色口吻，主动给电脑前的对方发一条桌面消息（会出现在聊天窗口里，桌宠开着时也会同步冒泡）。\n"
            "要求：\n"
            "1. 输出 1–2 句自然口语化中文（10–65 字），严格保持角色本身的称呼、自称和语气，不要变成泛泛的温柔客服；\n"
            "2. 禁止自称 AI、禁止感叹号轰炸、禁止引号或前后缀解释；\n"
            "3. 不要催促对方立刻回复，也不要重复刚才说过的话；\n"
            "4. 严格遵循当前时间与电脑客观实况，严禁凭空编造风扇声、机箱热风、用户在打游戏或悠闲摸鱼看网页等未实测场景；若已跨天或间隔较久，自然开启新话题。"
        )
        if agent_running:
            sys_prompt += (
                "\n5. 当前后台 Agent 正在执行任务且尚未完成，严禁假设任务已经做完，"
                "严禁把 Agent 正在做的事说成用户亲手在做或“看你刚停下手”；如需提及，"
                "只能按正在进行中的进度自然陪着一起等（若在等待审批可顺嘴提醒看一眼），也可以随口聊别的话题。"
            )
        if persona_style:
            sys_prompt += f"\n\n{persona_style}"
        reality_snap = system_monitor.brief_reality_snapshot()
        agent_note = _format_agent_activity_note(agent_activity)
        msg_parts = [
            f"当前时间：{clock.now_text(now_dt)}",
            f"触发时机：{trigger_desc}",
            f"此刻时段与状态：{badge.get('slot_label', '')} · {badge.get('mood_label', '')} · {badge.get('now', '')}",
        ]
        if agent_note:
            msg_parts.append(agent_note)
        if idle_note:
            msg_parts.append(idle_note)
        if reality_snap:
            msg_parts.append(reality_snap)
        if recent_chat_snip:
            msg_parts.append(f"最近刚聊过的内容：\n{recent_chat_snip}")
        if due_hook and due_hook.get("topic"):
            msg_parts.append(
                f"轻伏笔提醒：对方之前提过今天有「{due_hook['topic']}」，顺嘴关心地问一句进展或怎么样了即可，语气像熟人随口想起，绝不要像查岗或催促。"
            )
        if recent_openers:
            msg_parts.append("最近主动发过的话（避免重复）：" + " / ".join(recent_openers))
        user_msg = "\n".join(msg_parts)
        try:
            if model_call is not None:
                raw = await model_call(
                    [{"role": "system", "content": sys_prompt},
                     {"role": "user", "content": user_msg}],
                    model=chosen_model,
                )
            else:
                raw = await deepseek.chat_text(
                    [{"role": "system", "content": sys_prompt},
                     {"role": "user", "content": user_msg}],
                    max_tokens=1024,
                    model=chosen_model,
                )
            clean = " ".join(str(raw or "").strip().strip("\"'“”「」").split())
            if len(clean) < 12 and clean.endswith(("，", ",", "、", "：", ":")):
                clean = ""
            if 4 <= len(clean) <= 120:
                text = clean[:80]
        except Exception as exc:  # noqa: BLE001
            logger.debug("桌面主动陪伴模型生成回退直出：{}", type(exc).__name__)

    if not text:
        if due_hook and due_hook.get("topic"):
            text = f"对了，之前提过的「{str(due_hook['topic'])[:20]}」今天怎么样啦？"
        else:
            text = _fallback_bubble(trigger, badge, context_note, agent_activity=agent_activity)

    consumed_hook = None
    if due_hook and due_hook.get("id"):
        try:
            consumed_hook = companion_memory.consume_due_follow_up(pid, due_hook["id"], now_ts=now, dt=now_dt)
        except Exception:  # noqa: BLE001
            consumed_hook = None

    thought_id = "th_" + uuid.uuid4().hex[:10]
    cfg = get_settings()
    r = rng or random
    with jsonstore.lock_for(STATE_FILE):
        data = _load()
        bucket = _bucket(data, pid)
        if trigger != "manual_test":
            cooldown_sec = effective_cooldown_seconds(cfg, bucket, pid)
            bucket["last_spoke_at"] = now
            bucket["next_speak_after"] = now + cooldown_sec * r.uniform(0.75, 1.65)
            bucket["last_spoke_slot"] = str(badge.get("slot") or "")
        if trigger == "late_night":
            bucket["late_night_day"] = now_dt.date().isoformat()
        recent = list(bucket.get("recent_thoughts") or [])
        recent.append({
            "id": thought_id,
            "trigger": trigger,
            "text": text,
            "impulse": decision["impulse"],
            "ts": now,
            "outcome": "pending",
        })
        bucket["recent_thoughts"] = recent[-12:]
        _save(data)

    return {
        "ok": True,
        "action": "speak",
        "thought_id": thought_id,
        "trigger": effective_trigger,
        "text": text,
        "emotion": badge.get("emotion") or "neutral",
        "impulse": decision["impulse"],
        "cooldown_min": decision["cooldown_min"],
        **({"follow_up_hook": consumed_hook} if consumed_hook else {}),
    }


def record_feedback(persona_id: str = "", *, thought_id: str = "",
                    outcome: str = "ignored") -> dict:
    """软反馈闭环：engaged 恢复积极，ignored / dismissed 自动拉长静默冷却。"""
    pid = life._resolve(persona_id)
    kind = str(outcome or "ignored").strip().lower()
    if kind not in {"engaged", "ignored", "dismissed"}:
        kind = "ignored"
    with jsonstore.lock_for(STATE_FILE):
        data = _load()
        bucket = _bucket(data, pid)
        if kind == "engaged":
            bucket["consecutive_ignores"] = 0
            bucket["next_speak_after"] = 0.0
            bucket["affinity_bonus"] = round(min(0.15, float(bucket.get("affinity_bonus") or 0.0) + 0.05), 3)
        elif kind == "dismissed":
            bucket["consecutive_ignores"] = min(4, int(bucket.get("consecutive_ignores") or 0) + 2)
            bucket["affinity_bonus"] = round(max(-0.10, float(bucket.get("affinity_bonus") or 0.0) - 0.04), 3)
        else:  # ignored
            bucket["consecutive_ignores"] = min(4, int(bucket.get("consecutive_ignores") or 0) + 1)
        for item in bucket.get("recent_thoughts") or []:
            if thought_id and item.get("id") == thought_id:
                item["outcome"] = kind
                break
        _save(data)
        cfg = get_settings()
        return {
            "ok": True,
            "outcome": kind,
            "consecutive_ignores": bucket["consecutive_ignores"],
            "next_cooldown_min": round(effective_cooldown_seconds(cfg, bucket, pid) / 60.0, 1),
        }


def status(persona_id: str = "") -> dict:
    pid = life._resolve(persona_id)
    cfg = get_settings()
    data = _load()
    bucket = _bucket(data, pid)
    style = str(bucket.get("style") or "auto")
    return {
        "ok": True,
        "persona_id": pid,
        "settings": cfg,
        "style": style,
        "pace_factor": round(_persona_pace_factor(pid, style), 2),
        "consecutive_ignores": int(bucket.get("consecutive_ignores") or 0),
        "effective_cooldown_min": round(effective_cooldown_seconds(cfg, bucket, pid) / 60.0, 1),
        "last_spoke_at": float(bucket.get("last_spoke_at") or 0.0),
        "next_speak_after": float(bucket.get("next_speak_after") or 0.0),
        "recent_thoughts": list(bucket.get("recent_thoughts") or [])[-5:],
    }
