"""Desktop-only time annotations; never permission or a scheduler."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import math
import re
import time

_RELATIVE = re.compile(r"今天|明天|后天|昨天|前天")
_RECURRING = re.compile(r"每天|每日|每晚|每早|每周|每星期|每月|每年|每隔|每逢|工作日|周末")
_AMBIGUOUS = re.compile(r"""不|没|未|别|取消|如果|假如|可能|也许|或者|还是|要么|然后|并|同时|及|顺便|接着|接下来|但|却|和|或|、|，|,|；|;|[。.!！]|\n|[（）()]|吗|么|大后天|大前天|之前|之后|以前|以后|左右|大概|周[一二三四五六日天]|星期|礼拜|月底|月初|年底|年初|本周|这周|下周|上周|下个月|上个月|今年|明年|去年|[一二两三四五六七八九十]{1,3}[年月日号]|[？?"'“”‘’「」『』《》`〈〉]|\d{1,4}[-/年]\d|\d{1,2}[月日号]""")
_ABSOLUTE = re.compile(r"(?<!\d)(\d{4})(?:-(\d{1,2})-(\d{1,2})|/(\d{1,2})/(\d{1,2})|年(\d{1,2})月(\d{1,2})[日号])(?!\d)")
_DATE_HINT = re.compile(r"\d{4}(?:年|[-/.])|\d{1,2}月\d{1,2}|\d{1,2}[-/]\d{1,2}|[一二两三四五六七八九十]{1,3}月|今年|明年|去年|下周|上周|周[一二三四五六日天]|星期|礼拜")
_OFFSETS = {"前天": -2, "昨天": -1, "今天": 0, "明天": 1, "后天": 2}
UNKNOWN = "相对日期未确认，不可当成今天安排；可在面板修正原话日期。"


def _local(value):
    if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
        return None
    try:
        result = datetime.fromtimestamp(value).astimezone()
        return result if 1 <= result.year <= 9999 else None
    except (ValueError, OverflowError, OSError):
        return None


def local_day(value):
    local = _local(value)
    return local.date() if local else None


def _analysis_text(text):
    return text.rstrip().rstrip("。.!！").rstrip() if isinstance(text, str) else ""


def metadata(text, source_at):
    local = _local(source_at)
    result = {"version": 2, "source_at": source_at if local else None,
              "source_date": local.date().isoformat() if local else "",
              "source_utc_offset_seconds": int(local.utcoffset().total_seconds()) if local else None,
              "kind": "none", "event_date": ""}
    analysis = _analysis_text(text)
    words = _RELATIVE.findall(analysis)
    if _RECURRING.search(analysis):
        result["kind"] = "recurring"
    elif words:
        result["kind"] = "unknown"
        if len(words) == 1 and not _AMBIGUOUS.search(analysis) and local:
            try:
                result.update(kind="relative", event_date=(local.date() + timedelta(days=_OFFSETS[words[0]])).isoformat())
            except (ValueError, OverflowError):
                pass
    return result


def _trusted(row):
    value = row.get("desktop_time")
    if not isinstance(value, dict) or type(value.get("version")) is not int or value["version"] not in (1, 2):
        return None
    if not local_day(value.get("source_at")) or value.get("kind") not in ("none", "unknown", "recurring", "relative"):
        return None
    try:
        source_day = date.fromisoformat(value["source_date"])
        if source_day.isoformat() != value["source_date"]:
            return None
        if value["version"] == 2:
            offset = value.get("source_utc_offset_seconds")
            if type(offset) is not int or not -86400 < offset < 86400:
                return None
            original = datetime.fromtimestamp(value["source_at"], timezone.utc) + timedelta(seconds=offset)
            if original.date() != source_day:
                return None
    except (KeyError, TypeError, ValueError, OverflowError, OSError):
        return None
    analysis = _analysis_text(row.get("text", ""))
    expected = metadata(analysis, value["source_at"])
    if value["kind"] == "relative":
        words = _RELATIVE.findall(analysis)
        if len(words) != 1 or _AMBIGUOUS.search(analysis) or _RECURRING.search(analysis):
            return None
        try:
            if value.get("event_date") != (source_day + timedelta(days=_OFFSETS[words[0]])).isoformat():
                return None
        except (ValueError, OverflowError):
            return None
    elif value["kind"] != expected["kind"]:
        return None
    return value


def date_key(row):
    text = row.get("text", "")
    if not _RELATIVE.search(text) or _RECURRING.search(text):
        return ""
    value = _trusted(row)
    return (value.get("event_date") or "unknown:" + value["source_date"]) if value else "legacy-unknown"


def _absolute_day(text):
    matches = list(_ABSOLUTE.finditer(text))
    if not matches:
        return None, bool(_DATE_HINT.search(text))
    if len(matches) != 1:
        return None, True
    match = matches[0]
    remainder = text[:match.start()] + text[match.end():]
    if _AMBIGUOUS.search(remainder) or _DATE_HINT.search(remainder) or _RELATIVE.search(remainder):
        return None, True
    try:
        parts = [int(value) for value in match.groups() if value is not None]
        return date(*parts).isoformat(), True
    except ValueError:
        return None, True


def _day_note(target, now, label):
    today = local_day(time.time() if now is None else now)
    state = "今日" if today and target == today.isoformat() else "将来" if today and target > today.isoformat() else "对应日期已过去" if today else "与当前日期关系未知"
    return f"{label}{target}（{state}）；不代表事项已完成，未设置定时提醒。"


def note(row, *, now=None):
    recorded = _local(row.get("created"))
    saved = recorded.strftime("%Y-%m-%d %H:%M") if recorded else "未知"
    prefix = f"记录于{saved}（记录时间，非事件日期）；"
    analysis = _analysis_text(row.get("text", ""))
    if _RECURRING.search(analysis):
        return prefix + "周期表达，不作一次性日期；未创建定时提醒。"
    if _RELATIVE.search(analysis):
        value = _trusted(row)
        if not value or value["kind"] != "relative":
            return prefix + UNKNOWN
        return prefix + _day_note(value["event_date"], now, "原话相对日期对应 ")
    target, hinted = _absolute_day(analysis)
    if target:
        return prefix + _day_note(target, now, "事件日期对应 ")
    return prefix + ("事件日期未确认；不当成今天安排，未设置定时提醒。" if hinted else "")


def presentation(row, *, now=None):
    result = dict(row, desktop_time_notice=note(row, now=now))
    value = _trusted(row)
    result["desktop_time"] = value if value else None
    return result
