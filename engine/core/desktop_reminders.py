"""桌面端轻量定时提醒桥接：让桌面聊天自然创建 / 查询 / 删除单次与每日每周循环提醒，并在应用运行时准点推送。

复用成熟且已在控制台纳管的 core.reminders（reminders.json），补齐桌面端缺口：
1. 自然解析：「以后 10 点 55」「每天 22:55」「每周三 15:00」「10 分钟后」「明天 08:30」「半小时后」等；
2. 模型输出 <desktop_reminder>{...}</desktop_reminder> 时在代码块外安全解析并入库，附带真实回执；
3. 主进程后台 20 秒轮询 poll_due_desktop()，到点自动标记已触发、写入对应会话聊天记录并弹出桌面系统通知。
"""
from __future__ import annotations

import asyncio
import json
import math
import re
import time
import uuid
from datetime import datetime, timedelta
from typing import Any

from nonebot.log import logger

from . import chatlog, config, deepseek, jsonstore, life, personas, reminders

_CODE_FENCE_RE = re.compile(r"```.*?```", re.S)
_TAG_RE = re.compile(r"<desktop_reminder>\s*(\{.*?\})\s*</desktop_reminder>", re.S)

_CN_DIGITS = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_CN_RUN = r"[零〇一二两三四五六七八九十]+"
_MORNING_CUES = ("早", "上午", "清晨", "凌晨", "中午")
_EVENING_WORDS = ("下午", "晚上", "傍晚", "夜里", "晚点", "晚间", "睡前", "今晚", "明晚")
_NIGHT_ACTION_CUES = ("关灯", "睡觉", "停电", "断电", "晚安", "睡前", "熄灯")

PROMPT_INSTRUCTION = (
    "\n\n【本机定时提醒功能（已开启）】你具备在本应用运行时保存并准点弹窗/发消息提醒用户的能力"
    "（支持单次提醒，也支持「以后/每天/每周几」循环提醒；提醒会在应用运行期间准点弹出，关机或退出期间无法触发）。\n"
    "- 普通闲聊、吐槽、假设举例或时间/内容不明确时，先自然对话确认，**不要**输出标签。\n"
    "- 只有当用户**明确**要你记下定时提醒、查看现有提醒或取消提醒时，先自然口吻回复，并在末尾附上一行标记：\n"
    "  * 新建：<desktop_reminder>{\"action\":\"create\",\"when\":\"24小时制或清晰时间，如 每天 22:55 / 10分钟后 / 明天 08:30 / 每周三 15:00\",\"text\":\"具体提醒事项\"}</desktop_reminder>\n"
    "  * 查看：<desktop_reminder>{\"action\":\"list\"}</desktop_reminder>\n"
    "  * 取消：<desktop_reminder>{\"action\":\"remove\",\"keyword\":\"事项关键词或留空全部\"}</desktop_reminder>\n"
    "- 注意：像「以后10点55提醒我关灯」「晚上睡前…」请规范写成 24 小时制（如 \"每天 22:55\"），不要谎称自己没有提醒功能。"
)


def _parse_cn_or_int(raw: str) -> int | None:
    text = str(raw or "").strip()
    if not text:
        return None
    if re.fullmatch(r"\d+", text):
        return int(text)
    if len(text) == 1 and text in _CN_DIGITS:
        return _CN_DIGITS[text]
    m = re.fullmatch(r"([一二两三四五六七八九]?)十([一二三四五六七八九]?)", text)
    if not m:
        return None
    return _CN_DIGITS.get(m[1], 1) * 10 + _CN_DIGITS.get(m[2], 0)


def _apply_evening_cue(when_obj: dict | None, combined_hint: str) -> dict | None:
    """当用户说了「以后10点55去关灯」这类夜间语境且未加上午/早时，把 1..11 点规范为夜间 13..23 点。"""
    if not isinstance(when_obj, dict):
        return when_obj
    if any(w in combined_hint for w in _MORNING_CUES):
        return when_obj
    has_night = any(w in combined_hint for w in _EVENING_WORDS) or any(w in combined_hint for w in _NIGHT_ACTION_CUES)
    if not has_night:
        return when_obj
    kind = when_obj.get("kind")
    if kind in {"daily", "weekly"}:
        hm = str(when_obj.get("time") or "")
        parts = hm.split(":")
        if len(parts) == 2 and parts[0].isdigit():
            h = int(parts[0])
            if 1 <= h < 12 and (h >= 6 or any(w in combined_hint for w in _EVENING_WORDS)):
                return {**when_obj, "time": f"{h + 12:02d}:{parts[1]}"}
    elif kind == "once":
        at = str(when_obj.get("at") or "")
        m = re.fullmatch(r"(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})", at)
        if m:
            h = int(m.group(2))
            if 1 <= h < 12 and (h >= 6 or any(w in combined_hint for w in _EVENING_WORDS)):
                return {**when_obj, "at": f"{m.group(1)}T{h + 12:02d}:{m.group(3)}"}
    return when_obj


def parse_when_flexible(when_text: str, *, text_hint: str = "", now: datetime | None = None) -> dict | None:
    """宽容解析桌面提醒时间，支持单次相对/绝对时间与「以后/每天/每周」循环。"""
    raw = " ".join(str(when_text or "").strip().split())
    if not raw:
        return None
    cur = now or datetime.now()
    compact = raw.replace(" ", "")

    # 1. ISO / YYYY-MM-DD HH:MM 精确日期时间
    iso = re.fullmatch(r"(\d{4}-\d{2}-\d{2})[Tt\s](\d{1,2}):(\d{2})", raw)
    if iso:
        try:
            dt = datetime.strptime(f"{iso.group(1)}T{int(iso.group(2)):02d}:{iso.group(3)}", "%Y-%m-%dT%H:%M")
            return {"kind": "once", "at": dt.strftime("%Y-%m-%dT%H:%M")}
        except ValueError:
            return None

    # 2. 半小时后 / N 分钟后 / N 小时后
    if compact in {"半小时后", "半个小时后", "半小时以后"}:
        target = cur + timedelta(minutes=30)
        return {"kind": "once", "at": target.replace(second=0, microsecond=0).strftime("%Y-%m-%dT%H:%M")}
    rel = re.fullmatch(rf"(\d+|{_CN_RUN})个?(分钟|小时)(?:以?后)", compact)
    if rel:
        val = _parse_cn_or_int(rel.group(1))
        if val is None or val <= 0 or val > 24 * 365:
            return None
        secs = val * (60 if rel.group(2) == "分钟" else 3600)
        ts = math.ceil((cur.timestamp() + secs) / 60.0) * 60.0
        dt = datetime.fromtimestamp(ts)
        return {"kind": "once", "at": dt.strftime("%Y-%m-%dT%H:%M")}

    # 3. 含中文数字的时间先转成阿拉伯数字（「十点五十五」「七点半」）
    normalized = raw
    m_cn_hr = re.search(rf"({_CN_RUN})\s*点", normalized)
    if m_cn_hr:
        val = _parse_cn_or_int(m_cn_hr.group(1))
        if val is not None:
            normalized = normalized[:m_cn_hr.start()] + f"{val}点" + normalized[m_cn_hr.end():]

    # 4. 「以后…」口语若未写周几，视为每天循环（「以后10点55」「以后每天晚上10点半」）
    if ("以后" in normalized or "今后" in normalized) and not re.search(r"(?:每天|天天|每日|周[一二三四五六日天]|星期[一二三四五六日天])", normalized):
        normalized = "每天 " + normalized.replace("以后", "").replace("今后", "").strip()

    parsed = reminders.parse_when(normalized, now=cur)
    if parsed is None:
        return None
    return _apply_evening_cue(parsed, raw + " " + str(text_hint or ""))


def _code_ranges(text: str) -> list[tuple[int, int]]:
    return [(m.start(), m.end()) for m in _CODE_FENCE_RE.finditer(text)]


def _in_ranges(pos: int, ranges: list[tuple[int, int]]) -> bool:
    return any(s <= pos < e for s, e in ranges)


def extract_and_apply(scope: str, reply: str, *, now: datetime | None = None) -> tuple[str, dict[str, Any] | None]:
    """从模型回复提取 <desktop_reminder>{...}</desktop_reminder>（代码块外）并安全执行。"""
    text = str(reply or "")
    if "<desktop_reminder>" not in text:
        return text, None
    ranges = _code_ranges(text)
    found: dict[str, Any] | None = None
    spans: list[tuple[int, int]] = []
    for match in _TAG_RE.finditer(text):
        if _in_ranges(match.start(), ranges):
            continue
        spans.append((match.start(), match.end()))
        if found is None:
            try:
                raw = json.loads(match.group(1))
                if isinstance(raw, dict):
                    found = raw
            except (json.JSONDecodeError, TypeError, ValueError):
                found = {"action": "invalid"}

    if not spans:
        return text, None

    parts: list[str] = []
    cursor = 0
    for s, e in spans:
        parts.append(text[cursor:s])
        cursor = e
    cleaned = "".join(parts).strip()

    if not scope or not reminders.enabled():
        note = "（提醒功能当前在控制台中已关闭，未保存提醒。）"
        return (cleaned + "\n\n" + note).strip(), {"ok": False, "action": "disabled", "note": note}

    action = str((found or {}).get("action") or "").strip().lower()
    receipt: dict[str, Any] | None = None
    suffix = ""

    if action == "create":
        when_str = str((found or {}).get("when") or "").strip()[:80]
        body_text = str((found or {}).get("text") or "").strip()[:120]
        parsed = parse_when_flexible(when_str, text_hint=body_text, now=now)
        if parsed and body_text:
            try:
                with jsonstore.lock_for(reminders.FILE):
                    item = reminders.add(scope, body_text, parsed)
                desc = reminders.describe(item)
                receipt = {"ok": True, "action": "create", "id": item["id"], "desc": desc, "kind": item.get("kind")}
                suffix = f"⏰ 已登记本机提醒：{desc}（应用运行期间会准点弹窗/发消息提醒）"
            except Exception as exc:  # noqa: BLE001
                logger.warning("桌面提醒创建失败 [{}]: {}", scope, exc)
                receipt = {"ok": False, "action": "create", "error": str(exc)}
                suffix = "⚠️ 这次提醒时间解析或保存失败，未创建提醒，你可以换个清楚的时间再说一次。"
        else:
            receipt = {"ok": False, "action": "create", "error": "invalid_when_or_text"}
            suffix = "⚠️ 没能解析出清晰的提醒时间或内容，本次未登记提醒（不会假装成功）。"
    elif action == "list":
        rows = reminders.items(scope)
        lines = [f"- {reminders.describe(r)}" for r in rows[-12:]]
        receipt = {"ok": True, "action": "list", "count": len(rows)}
        suffix = "📋 当前已开启的提醒：\n" + "\n".join(lines) if lines else "📋 当前这个会话还没有生效中的定时提醒。"
    elif action == "remove":
        kw = str((found or {}).get("keyword") or "").strip()[:60]
        with jsonstore.lock_for(reminders.FILE):
            removed = reminders.remove(scope, kw)
        receipt = {"ok": True, "action": "remove", "removed": removed, "keyword": kw}
        suffix = f"🗑️ 已取消 {removed} 条提醒。" if removed else "📋 没有找到匹配的可取消提醒。"

    final_reply = "\n\n".join(x for x in (cleaned, suffix) if x)
    return final_reply, receipt


def _scope_persona_id(scope: str) -> str:
    if scope.startswith("desktop:local-user:persona:"):
        pid = scope.rsplit(":", 1)[-1]
        if personas.get(pid):
            return pid
    return ""


def _natural_fallback(task_text: str, schedule_desc: str, *, late: bool) -> str:
    if late and schedule_desc:
        return f"哎呀，原本 {schedule_desc} 该提醒你的事差点错过：{task_text}，现在记得快去弄一下～"
    if late:
        return f"差点忘了喊你：{task_text}，趁现在想起来快去处理一下吧～"
    return f"时间到啦，记得{task_text}～"


async def _compose_natural_reminder(
    scope: str,
    pid: str,
    task_text: str,
    schedule_desc: str,
    *,
    late: bool,
    now: datetime,
    model_call: Any = None,
) -> str:
    fallback = _natural_fallback(task_text, schedule_desc, late=late)
    persona_item = personas.get(pid) if pid else None
    if persona_item is None and scope:
        persona_item = personas.for_scope(scope)
    pname = str((persona_item or {}).get("name") or "鲸鱼娘")
    persona_prompt = personas.render(persona_item) if persona_item else ""
    mood = life.mood_signal(persona=pid or (persona_item or {}).get("id") or "") or {}
    mood_desc = f"{mood.get('label', '平稳')}（{mood.get('emotion', 'neutral')}）"

    sys_lines = [
        f"你现在就是「{pname}」。对方之前让你到点提醒他一件事，现在时间到了，请你用第一人称自然地开口喊他/提醒他。",
        "严格要求：",
        "1. 1~2 句话、不超过 80 字，完全符合你的性格、口癖和此刻情绪。",
        "2. 禁止出现任何「⏰」「到点提醒：」「(今天 xx:xx)」之类的系统通知模板或括号时间后缀。",
    ]
    if persona_prompt:
        sys_lines.append("【你的身份设定摘要】\n" + persona_prompt[:800])

    late_hint = f"（原本约的是 {schedule_desc or '刚才'}，刚才差点错过）" if late else ""
    user_prompt = (
        f"【当前时间】{now.strftime('%H:%M')}\n"
        f"【此刻情绪】{mood_desc}\n"
        f"【要提醒对方的事】{task_text}{late_hint}"
    )
    messages = [
        {"role": "system", "content": "\n".join(sys_lines)},
        {"role": "user", "content": user_prompt},
    ]
    try:
        if model_call is not None:
            raw = await model_call(messages)
        else:
            raw = await asyncio.wait_for(deepseek.chat_text(messages, max_tokens=140, temperature=0.8), timeout=10.0)
    except Exception:
        return fallback

    cleaned = re.sub(r"\s+", " ", str(raw or "")).strip().strip("「」\"'")[:180]
    cleaned = re.sub(r"^(?:⏰\s*)?到点提醒\s*[：:]\s*", "", cleaned).strip()
    return cleaned or fallback


def _collect_due_desktop_rows(cur: datetime) -> list[dict[str, Any]]:
    if not reminders.enabled():
        return []
    due_rows = reminders.due(now=cur)
    picked: list[dict[str, Any]] = []
    for row in due_rows:
        scope = str(row.get("scope") or "")
        if not scope.startswith("desktop:") or row.get("delivery_channel") == "desktop":
            continue
        item_id = str(row.get("id") or "")
        occ = str(row.get("occurrence") or "")
        if not item_id or not occ:
            continue
        if not reminders.mark_fired(item_id, occ, now=cur):
            continue
        picked.append(row)
    return picked


def _finalize_due_entry(row: dict[str, Any], msg_text: str) -> dict[str, Any]:
    scope = str(row.get("scope") or "")
    item_id = str(row.get("id") or "")
    pid = _scope_persona_id(scope)
    schedule_desc = reminders.describe_when(row)
    msg_id = uuid.uuid4().hex
    created_at = time.time()
    if config.CHATLOG_ENABLED:
        try:
            chatlog.append(
                scope,
                "assistant",
                msg_text,
                meta={"desktop_message_id": msg_id, "desktop_reminder_id": item_id},
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("桌面到点提醒写入 chatlog 失败: {}", exc)
    return {
        "reminder_id": item_id,
        "message_id": msg_id,
        "created_at": created_at,
        "persona_id": pid,
        "scope": scope,
        "text": msg_text,
        "schedule_desc": schedule_desc,
        "late": bool(row.get("late")),
    }


def poll_due_desktop(*, now: datetime | None = None) -> list[dict[str, Any]]:
    """同步检查并消费桌面会话的到期提醒（使用自然语言回退文案）。"""
    cur = now or datetime.now()
    delivered: list[dict[str, Any]] = []
    for row in _collect_due_desktop_rows(cur):
        schedule_desc = reminders.describe_when(row)
        task_text = str(row.get("text") or "做之前定好的事").strip()
        msg_text = _natural_fallback(task_text, schedule_desc, late=bool(row.get("late")))
        delivered.append(_finalize_due_entry(row, msg_text))
    return delivered


async def poll_due_desktop_async(*, now: datetime | None = None, model_call: Any = None) -> list[dict[str, Any]]:
    """异步检查并消费桌面会话的到期提醒：由当前人设用自然口吻开口提醒。"""
    cur = now or datetime.now()
    due_rows = _collect_due_desktop_rows(cur)
    delivered: list[dict[str, Any]] = []
    for row in due_rows:
        scope = str(row.get("scope") or "")
        pid = _scope_persona_id(scope)
        schedule_desc = reminders.describe_when(row)
        task_text = str(row.get("text") or "做之前定好的事").strip()
        msg_text = await _compose_natural_reminder(
            scope,
            pid,
            task_text,
            schedule_desc,
            late=bool(row.get("late")),
            now=cur,
            model_call=model_call,
        )
        delivered.append(_finalize_due_entry(row, msg_text))
    return delivered
