"""她的一天：机器人自己的可持续日常与状态。

**按人设分档（2026-09-25）**：生活状态现在是"每个人设一份"，不再是全局一份。
- 存储与读写全在 `core/life.py`；本文件只负责**生成**与**QQ 命令**。
- 生成用的人设身份取人设**卡**（identity / voice / traits）——卡就是为提示词设计的，
  短且稳定；不把整篇人设正文塞进去（那有上万字）。
- 调度改成**每分钟 tick 一次**，逐个检查每个有资格的人设"按它自己的时刻该不该生成"。
  这么做顺带把"启动补跑"变成天然行为（第一次 tick 就会发现该时段还没生成），
  比原来 2 个 daily + 1 个 once_in 的组合更不容易漏。
- 功能级 Setting（`MORNING_TIME` / `EVENING_TIME` / `KEEP_DAYS` / `AUTO_ENABLED`）
  **降级成"新的人设的缺省模板"**；某个人设自己设过的值优先。
"""
from __future__ import annotations

import asyncio
import json
import re
from datetime import datetime

from nonebot.log import logger

from core import config, deepseek, life, scheduler, system_monitor
from core.feature import ORDER_COMMAND, Setting, feature

_SHOW = re.compile(r"^(?:她的一天|今天在干嘛|你的日常)[？?]?$", re.I)
_ADD = re.compile(r"^(?:记下今天|记录今天)\s*[：:，,]?\s*(.+)$", re.S)
_CLEAR = re.compile(r"^(?:清空今天(?:的)?生活|忘掉今天的日常)[。！!]?$", re.I)

# 触发原因 → 幂等标记用的时段名
_SLOT_OF_REASON = {"上午更新": "morning", "晚上更新": "evening", "定时自动": "scheduled"}


def _reason_slot_tag(reason: str) -> str:
    raw = str(reason or "").strip()
    if raw in _SLOT_OF_REASON:
        return _SLOT_OF_REASON[raw]
    if raw.startswith("时段推进:"):
        s = raw.split(":", 1)[1].strip()
        return f"slot:{s}" if s else ""
    return ""

FEATURE = feature(
    "life",
    title="她的一天",
    order=ORDER_COMMAND,
    help="她的一天 / 今天在干嘛 / 记下今天 xxx",
    patterns=[_SHOW, _ADD, _CLEAR],
    settings=[
        Setting("AUTO_ENABLED", "bool", True, "自动补充生活状态（新人设的默认值）",
                runtime_key="life_auto_enabled"),
        Setting("MORNING_TIME", "text", "09:00", "上午更新时刻 HH:MM（新人设的默认值）"),
        Setting("EVENING_TIME", "text", "20:30", "晚上更新时刻 HH:MM（新人设的默认值）"),
        Setting("KEEP_DAYS", "number", 7, "生活状态保留天数 1~60（新人设的默认值）"),
    ],
    prompt=(
        "【她的一天】你有一份自己的日常状态。只有状态块里明确写出的内容才算已经发生，"
        "问到你在做什么、今天怎么样时自然使用；没写的内容不要装作确定发生过。"
    ),
    prompt_when=("她的一天", "今天在干嘛", "你的日常", "你在做什么", "今天怎么样", "最近在忙什么"),
)


# --------------------------- 配置：功能级 Setting 当模板 ---------------------------

def _time(setting: str, fallback: str) -> str:
    """读功能级时刻设置。**保持两参签名**（`tools/test_new_features.py` 会 patch 它）。"""
    raw = str(FEATURE.setting(setting) or "").strip()
    if re.fullmatch(r"(?:[01]?\d|2[0-3]):[0-5]\d", raw):
        return raw
    return fallback


def _keep_days() -> int:
    try:
        return max(1, min(60, int(float(FEATURE.setting("KEEP_DAYS") or 7))))
    except (TypeError, ValueError):
        return 7


def _defaults() -> dict:
    """功能级 Setting → 每人设设置的缺省模板。"""
    return {"morning": _time("MORNING_TIME", "09:00"),
            "evening": _time("EVENING_TIME", "20:30"),
            "keep_days": _keep_days(),
            "auto": bool(FEATURE.setting("AUTO_ENABLED"))}


def _sync_defaults() -> None:
    d = _defaults()
    life.set_generation_defaults(morning=d["morning"], evening=d["evening"],
                                 auto=d["auto"], keep_days=d["keep_days"])


def _persona_times(persona) -> tuple[str, str]:
    """某人设自己的上午/晚上时刻；它没设过就用功能级 Setting 当模板。"""
    d = _defaults()
    got = life.settings(persona, defaults={"morning": d["morning"],
                                           "evening": d["evening"]})
    return (str(got.get("morning") or d["morning"]),
            str(got.get("evening") or d["evening"]))


# --------------------------- 时段判定 ---------------------------

def _due_slot(now: datetime, *, morning: str, evening: str) -> str:
    """今天最近一个**已经过了**的时段；都没过就返回空串。"""
    due = []
    for key, hhmm in (("上午更新", morning), ("晚上更新", evening)):
        hour, minute = map(int, str(hhmm).split(":"))
        if (now.hour, now.minute) >= (hour, minute):
            due.append(((hour, minute), key))
    return max(due)[1] if due else ""


def _latest_due_slot(now: datetime) -> str:
    """只补今天最近一个已过的时段；不把昨晚的状态当今天。

    用**功能级**时刻（缺省模板）。保留这个函数是兼容 `tools/test_new_features.py`。
    """
    return _due_slot(now, morning=_time("MORNING_TIME", "09:00"),
                     evening=_time("EVENING_TIME", "20:30"))


def _nominal_generation_time(reason: str, now: datetime, *,
                             persona=None) -> datetime:
    """补跑某个时段时用它原定的时刻，避免上午档生成出下午内容。

    `persona` 省略（或缺省人设）时用功能级时刻 —— 测试与"无人设"场景走这条。
    """
    slot = _SLOT_OF_REASON.get(str(reason or ""))
    if not slot:
        return now
    if persona:
        morning, evening = _persona_times(persona)
    else:
        morning = _time("MORNING_TIME", "09:00")
        evening = _time("EVENING_TIME", "20:30")
    hhmm = morning if slot == "morning" else evening
    hour, minute = map(int, str(hhmm).split(":"))
    return now.replace(hour=hour, minute=minute, second=0, microsecond=0)


# --------------------------- 生成 ---------------------------

def _persona_identity(persona) -> str:
    """给生成用的"你是谁"简报：优先用人设卡（卡就是为提示词设计的）。"""
    pid = str(persona or "").strip()
    if not pid:
        return ""
    try:
        from core import personas

        item = personas.get(pid)
        card = personas.card_of(item) or {}
        parts = []
        if card.get("identity"):
            parts.append(str(card["identity"]))
        if card.get("voice"):
            parts.append("说话方式：" + str(card["voice"]))
        traits = [str(x) for x in (card.get("traits") or []) if str(x).strip()]
        if traits:
            parts.append("性格：" + "；".join(traits[:4]))
        if parts:
            return "；".join(parts)
        name = str((item or {}).get("name") or "")
        return ("人设「" + name + "」") if name else ""
    except Exception as e:  # noqa: BLE001
        logger.debug("取人设简报失败: {}", e)
        return ""


def _system(persona=None) -> str:
    who = _persona_identity(persona)
    head = ("你在维护【" + who + "】这个角色的实时生活流，不是写工作报告或模板清单。\n"
            if who else
            "你在维护你自己的实时生活流，不是写工作报告或模板清单。\n")
    return (
        head +
        "只输出 JSON 对象，不要 markdown，不要解释。字段只能是："
        "wake、sleep、now、ate、mood_note、mood_delta、schedule、events_add。\n"
        "核心要求（做出真实活人感）：\n"
        "1. 严格符合上面角色的身份、说话口吻和生活习惯，写出具体有画面感的小细节（例如手边在喝/吃什么、刷到什么小事、此刻的真实小吐槽或心情），严禁「整理待办」「补充能量」「继续加油」这类万能模板套话；\n"
        "2. **空余时间也要有角色自己的生活**：如果当前时段没有和用户一起做事，请写出符合该角色性格与设定的自主空闲活动（如看书、听歌、喝饮品、整理小物、逛感兴趣的话题或小憩等），不要留白也不要用空话敷衍；\n"
        "3. **严禁剧透未来**：schedule 只能输出**截至当前时段（含）为止**已经发生或正在进行的时段（可填时段列表见用户输入里的「已到达时段」），绝对不要提前编造还没到来的下午/傍晚/深夜；\n"
        "4. 可以自然承接昨天日记或今天刚刚和用户的互动，但不能删除或篡改已有事实；**昨天聊天里出现过的临时电脑负载、风扇响、机箱热、打游戏等场景禁止直接延续到今天上午或当成今天正在发生**；没必要更新的字段省略；\n"
        "5. 若「今天和用户最近的双边对话」为空，请根据当前时间段与「此刻电脑实况」写角色此刻独立自主、贴近现实的新日常，不要照搬昨天梗；\n"
        "6. mood_delta 是 -3 到 3 的整数；schedule 每项形如 {\"slot\":\"noon\",\"plan\":\"15-35字有角色画面感的当前/已过时段生活片段\"}；\n"
        "7. events_add 宁缺毋滥（最多 2 条，可省略或留空数组）：只记录确实发生且有实质意义的事，**禁止**把随口玩梗、无厘头反问或没上下文的玩笑硬写成事件。"
    )


_GENERATE_LOCK = asyncio.Lock()


async def generate_today(reason: str = "定时更新", *, persona=None) -> dict | None:
    """更新某个人的"她的一天"。同进程内串行，避免定时 tick 与手动触发重复调用模型。"""
    async with _GENERATE_LOCK:
        return await _generate_today_locked(reason, persona)


async def _generate_today_locked(reason: str, persona=None) -> dict | None:
    _sync_defaults()
    wanted = life.settings(persona, defaults=_defaults())
    if not wanted.get("auto") or not config.API_KEY:
        return None
    current = life.get(persona=persona)
    # 上午和晚上是两个独立时段；重复 tick 只跳过当前时段，不能让上午
    # 的成功标记挡住晚上的更新。
    slot = _reason_slot_tag(reason)
    if slot and slot in (current.get("generated_slots") or []):
        return current
    # 兼容旧版本只写 generated_on 的数据：只把它视为上午更新的旧标记，
    # 这样升级当天仍然允许晚间更新补上。
    if slot == "morning" and not current.get("generated_slots") \
            and current.get("generated_on") == current.get("date"):
        return current
    from core import chatlog, companion_context
    yesterday_diary = companion_context.yesterday_diary_hint(persona)
    now_dt = _nominal_generation_time(reason, datetime.now(), persona=persona)
    cur_slot = life.current_slot(now_dt)
    cur_idx = life._SLOT_ORDER.get(cur_slot, 0)
    reached_slots = [k for k, *_ in life.SCHEDULE_SLOTS if life._SLOT_ORDER.get(k, 0) <= cur_idx]
    today_str = str(current.get("date") or datetime.now().date().isoformat())
    recent_chat_hints = []
    if persona:
        try:
            persona_name = life.persona_label(persona) or "她"
            dscope = "desktop:local-user:persona:" + life._resolve(persona)
            today_msgs = []
            for m in chatlog.recent(dscope, limit=12, for_model=False):
                raw_ts = m.get("ts")
                try:
                    msg_dt = datetime.fromtimestamp(float(raw_ts))
                except (TypeError, ValueError, OSError, OverflowError):
                    continue
                if msg_dt.date().isoformat() != today_str:
                    continue
                body = " ".join(str(m.get("content") or "").split())[:80]
                if not body:
                    continue
                role = "用户" if m.get("role") == "user" else persona_name
                today_msgs.append(f"[{msg_dt.strftime('%H:%M')}] {role}: {body}")
            recent_chat_hints = today_msgs[-4:]
        except Exception:  # noqa: BLE001
            pass
    reality_snap = system_monitor.brief_reality_snapshot()
    prompt = {
        "角色": life.persona_label(persona) or "（无人设）",
        "日期": current.get("date"),
        "当前时间": now_dt.strftime("%H:%M"),
        "当前时段": cur_slot,
        "已到达时段（只能写这些，禁止提前写未到的未来时段）": reached_slots,
        "此刻电脑实况": reality_snap or "（未采集）",
        "已有状态": current,
        "今天和用户最近的双边对话": recent_chat_hints or ["（暂无）"],
        "昨天日记衔接": yesterday_diary or "（无）",
        "更新原因": reason,
    }
    try:
        from core import companion_memory
        chosen_model = companion_memory.utility_model() or config.UTILITY_MODEL or config.MODEL
        raw = await deepseek.chat_text(
            [{"role": "system", "content": _system(persona)},
             {"role": "user", "content": json.dumps(prompt, ensure_ascii=False)}],
            max_tokens=1600, model=chosen_model,
        )
        text = (raw or "").strip()
        if text.startswith("```"):
            text = text.strip("`")
            first, sep, rest = text.partition("\n")
            if first.strip().lower() in {"json", "JSON", ""} and sep:
                text = rest
        patch = json.loads(text)
        if not isinstance(patch, dict):
            raise ValueError("模型返回的生活状态不是对象")
        result = life.merge_patch(patch, source="generated", persona=persona)
        return life.mark_generated(result.get("date"), slot=slot, persona=persona)
    except Exception as e:  # noqa: BLE001
        logger.warning("她的一天自动更新失败（{} / {}）：{}",
                       reason, life.persona_label(persona), e)
        return None


# --------------------------- 调度：每分钟 tick，逐人设判定 ---------------------------

async def _life_tick() -> None:
    """每分钟看一次：每个有人设的"她"，按它自己的时刻各生成各的。

    第一次 tick 就会把"今天已经过了、但还没生成"的时段补上，
    所以启动补跑不再需要单独的 job。
    """
    if not config.API_KEY:
        return
    _sync_defaults()
    now = datetime.now()
    for pid in life.persona_ids():
        try:
            morning, evening = _persona_times(pid)
            slot = _due_slot(now, morning=morning, evening=evening)
            if slot:
                await generate_today(slot, persona=pid)
            wanted = life.settings(pid, defaults=_defaults())
            cur_slot = life.current_slot(now)
            row = life.get(persona=pid)
            slot_tag = f"slot:{cur_slot}"
            sched_item = next((x for x in (row.get("schedule") or []) if x.get("slot") == cur_slot), None)
            needs_slot = sched_item is None or str(sched_item.get("source") or "") == "seed"
            if wanted.get("auto") and needs_slot and slot_tag not in (row.get("generated_slots") or []):
                await generate_today(f"时段推进:{cur_slot}", persona=pid)
        except Exception as e:  # noqa: BLE001
            logger.warning("她的一天定时处理失败（{}）：{}", life.persona_label(pid), e)


scheduler.every(60, _life_tick, delay=20, name="她的一天按时段更新")


# --------------------------- 控制台快照 / QQ 命令 ---------------------------

@FEATURE.on_state
def snapshot() -> dict:
    _sync_defaults()
    # 控制台没有"会话"概念，按全局默认人设显示（与 `persona_for_scope("")` 一致）。
    pid = life.persona_for_scope("")
    state = life.snapshot(pid)
    state["rows"].insert(0, ["自动更新", "开" if FEATURE.setting("AUTO_ENABLED") else "关"])
    ids = life.persona_ids()
    state["rows"].append(["人设份数", str(len(ids))])
    state["rows"].append(["状态文件", str(life.FILE)])
    if len(ids) > 1:
        state["lists"] = list(state.get("lists") or []) + [["各人设今天", [
            life.persona_label(p) + "：" + (life.get(persona=p)["now"] or "—")
            for p in ids[:12]]]]
    return state


def _ctx_persona(ctx) -> str:
    """这个会话实际生效的人设 id（绑定 → 全局默认 → 空）。"""
    return life.persona_for_scope(getattr(ctx, "key", "") or "")


@FEATURE.on_message
async def handle(ctx) -> None:
    _sync_defaults()
    pid = _ctx_persona(ctx)
    if _SHOW.search(ctx.text):
        row = life.get(persona=pid)
        lines = ["📅 今天（" + row["date"] + "）"]
        if pid:
            lines.append("角色：" + life.persona_label(pid))
        lines.append("现在：" + (row["now"] or "还没记下"))
        lines.append("心情：" + (row["mood_note"] or "还没记下"))
        if row["ate"]:
            lines.append("吃过：" + "、".join(row["ate"]))
        if row["events"]:
            lines.append("今天发生过：" + "；".join(x["text"] for x in row["events"][-5:]))
        await ctx.finish("\n".join(lines))
    if _ADD.search(ctx.text):
        life.add_event(_ADD.search(ctx.text).group(1), persona=pid)
        await ctx.finish("记下了，今天这件事不会丢。")
    if _CLEAR.search(ctx.text):
        life.clear(persona=pid)
        await ctx.finish("好，今天的日常清空了。")
