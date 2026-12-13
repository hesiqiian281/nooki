"""定时提醒：把「明早 7:20 提醒我上早课」这类话解析成可调度的任务。

支持的说法（尽量宽容）：
    7:20 / 7点20 / 早上7点半 / 下午3点 / 晚上8点
    明天早上7:20 提醒我上早课
    每天 7:30 叫我起床
    每周三 下午3点 交作业
    后天 9:00 去机房

存 data/reminders.json，由 proactive 的循环每 30 秒检查一次有没有到点。
"""
import re
import time
import uuid
import copy
import hashlib
import json
import os
from datetime import datetime, timedelta

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "reminders.json"
_cache: dict | None = None


def reload() -> None:
    """备份恢复后重新读取提醒。"""
    global _cache
    _cache = None

_CN = {"零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5,
       "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}
_WEEK = {"一": 0, "二": 1, "三": 2, "四": 3, "五": 4, "六": 5, "日": 6, "天": 6}
WEEK_CN = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]

_TIME_RE = re.compile(r"(\d{1,2})\s*(?:[:：]\s*(\d{1,2})|点\s*(半|\d{1,2})?\s*分?)")


# 错过的提醒还能补发多久（小时）。太久了就别补了 —— 三天前让你「起床」很怪。
LATE_WINDOW_H = 12


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
        _cache.setdefault("items", [])
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:
        logger.warning("提醒保存失败: {}", e)


def parse_time(text: str):
    """从文字里抠出 (时, 分)；认不出返回 None。"""
    m = _TIME_RE.search(text or "")
    if not m:
        return None
    h = int(m.group(1))
    if m.group(2) is not None:
        mi = int(m.group(2))
    elif m.group(3) == "半":
        mi = 30
    elif m.group(3):
        mi = int(m.group(3))
    else:
        mi = 0
    if h > 23 or mi > 59:
        return None
    # 下午/晚上/夜里 + 小于12 → 加 12
    if any(w in text for w in ("下午", "晚上", "傍晚", "夜里", "晚点")):
        if h < 12:
            h += 12
    elif "中午" in text and h < 12:
        h = 12
    return h, mi


def parse_when(text: str, now: datetime | None = None):
    """解析提醒时间，返回调度描述或 None。"""
    now = now or datetime.now()
    t = parse_time(text)
    if not t:
        return None
    h, mi = t
    hm = "%02d:%02d" % (h, mi)

    if any(w in text for w in ("每天", "天天", "每日")):
        return {"kind": "daily", "time": hm}

    wd = None
    m = re.search(r"(?:每)?周([一二三四五六日天])", text)
    if m:
        wd = _WEEK[m.group(1)]
    elif "每星期" in text:
        m = re.search(r"每星期([一二三四五六日天])", text)
        if m:
            wd = _WEEK[m.group(1)]
    if wd is not None:
        return {"kind": "weekly", "days": [wd], "time": hm}

    offset = None
    if "后天" in text:
        offset = 2
    elif any(w in text for w in ("明天", "明早", "明晚", "明日")):
        offset = 1
    elif any(w in text for w in ("今天", "今晚", "今早", "今日")):
        offset = 0

    target = (now + timedelta(days=offset or 0)).replace(hour=h, minute=mi, second=0, microsecond=0)
    if offset is None and target <= now:
        target += timedelta(days=1)   # 只说时间、已经过了 → 算明天
    return {"kind": "once", "at": target.strftime("%Y-%m-%dT%H:%M")}


# 一个「时间说法」长什么样（今天/明天/每周几/下午… + 几点几分）。
# 单独拎出来是因为它有两个用处：① 从内容里剥掉开头的时间（_TIME_WORDS）；
# ② 认出「时间说在前面」的语序 —— 比如「下午2点10分提醒我」，
# 这里要的正是「句首必须整段都是时间」，所以别在别处再抄一份（抄了迟早走样）。
TIME_PHRASE = (
    r"(?:今天|明天|明早|明晚|明日|后天|每天|天天|每日|每)?\s*"
    r"(?:周[一二三四五六日天]|星期[一二三四五六日天])?\s*"
    r"(?:早上|上午|中午|下午|晚上|傍晚|夜里|凌晨)?\s*"
    r"\d{1,2}\s*(?:[:：]\s*\d{1,2}|点\s*(?:半|\d{1,2})?\s*分?)"
)

_TIME_WORDS = re.compile(r"^" + TIME_PHRASE + r"\s*")


def strip_time(text: str) -> str:
    """把开头的时间说法去掉，剩下的当提醒内容。"""
    out = _TIME_WORDS.sub("", text or "").strip(" ，,、:：-—")
    out = re.sub(r"^(?:提醒我?|叫我)\s*", "", out).strip(" ，,、:：-—")
    return out


def describe_when(when: dict) -> str:
    """把「什么时候」说成人话（「今天 14:10」/「每天 23:00」/「周三 15:00」）。

    只读 kind/time/at/days，所以**既能传整条提醒，也能传 parse_when() 刚解析出来、
    还没入库的 when** —— 这正是「只说了时间还没说事项」时要回问用户的东西。
    认不出就返回空串（调用方自己兜底），别在这里编一个时间出来。
    """
    kind = (when or {}).get("kind")
    if kind == "once":
        try:
            dt = datetime.strptime(when["at"], "%Y-%m-%dT%H:%M")
        except Exception:
            return ""
        days = (dt.date() - datetime.now().date()).days
        prefix = {0: "今天", 1: "明天", 2: "后天"}.get(days)
        return (prefix + " " if prefix is not None else dt.strftime("%m-%d ")) + dt.strftime("%H:%M")
    if kind == "daily":
        return "每天 " + str(when.get("time") or "")
    if kind == "weekly":
        days = "、".join(WEEK_CN[d] for d in sorted(when.get("days") or []) if 0 <= d < 7)
        return days + " " + str(when.get("time") or "")
    return ""


def describe(item: dict) -> str:
    when = describe_when(item)
    text = item.get("text") or ""
    return (when + "  " + text).strip() if when else text


def validate_when(when: dict) -> dict:
    """校验并规范提醒计划，控制台和 QQ 命令共用同一规则。"""
    if not isinstance(when, dict):
        raise ValueError("提醒时间格式不正确")
    kind = str(when.get("kind") or "")
    if kind == "once":
        value = str(when.get("at") or "")
        try:
            parsed = datetime.strptime(value, "%Y-%m-%dT%H:%M")
        except (TypeError, ValueError):
            raise ValueError("单次提醒时间需为 YYYY-MM-DDTHH:MM") from None
        if parsed.strftime("%Y-%m-%dT%H:%M") != value:
            raise ValueError("单次提醒时间格式不正确")
        return {"kind": "once", "at": value}
    if kind not in {"daily", "weekly"}:
        raise ValueError("提醒类型只能是 once、daily 或 weekly")
    value = str(when.get("time") or "")
    try:
        parsed_time = datetime.strptime(value, "%H:%M")
    except (TypeError, ValueError):
        raise ValueError("重复提醒时间需为 HH:MM") from None
    if parsed_time.strftime("%H:%M") != value:
        raise ValueError("重复提醒时间格式不正确")
    if kind == "daily":
        return {"kind": "daily", "time": value}
    raw_days = when.get("days")
    if not isinstance(raw_days, (list, tuple, set)) or not raw_days:
        raise ValueError("每周提醒至少选择一天")
    try:
        days = sorted({int(day) for day in raw_days})
    except (TypeError, ValueError):
        raise ValueError("每周日期必须是 0 到 6") from None
    if any(day < 0 or day > 6 for day in days):
        raise ValueError("每周日期必须是 0 到 6")
    return {"kind": "weekly", "days": days, "time": value}


def _norm_text(value: str) -> str:
    """用于判断重复提醒的稳定文本，不改变实际显示内容。"""
    return re.sub(r"\s+", "", str(value or "")).strip("，,。.!！?？")[:120].lower()


def fingerprint(item: dict) -> str:
    """同一目标、同一计划、同一事项的唯一指纹。

    只用于去重，不把相近但不同的提醒合并，避免误删用户刻意设置的多条提醒。
    """
    kind = str(item.get("kind") or "")
    if kind == "once":
        schedule = str(item.get("at") or "")
    else:
        schedule = str(item.get("time") or "") + ":" + ",".join(
            str(x) for x in sorted(item.get("days") or []))
    return "|".join((str(item.get("scope") or ""), kind, schedule,
                     _norm_text(item.get("text"))))


def all_items(scope: str = "") -> list:
    """返回包括暂停/过期记录的提醒，供控制台管理使用。"""
    rows = list(_load().get("items") or [])
    if scope:
        rows = [i for i in rows if i.get("scope") == scope]
    return rows


def get(item_id: str) -> dict | None:
    for item in _load().get("items") or []:
        if str(item.get("id") or "") == str(item_id or ""):
            return item
    return None


def deduplicate() -> list[str]:
    """合并完全重复的提醒，返回被移除的 ID。

    只处理仍然有效的重复项；历史的一次性提醒和不同内容不动，方便追溯。
    """
    data = _load()
    seen: dict[str, dict] = {}
    removed: list[str] = []
    keep = []
    changed = False
    for item in data.get("items") or []:
        # Host request IDs and durable send attempts are not interchangeable
        # duplicate configuration. Keep their original identity and evidence.
        if item.get('delivery_channel')=='desktop' or item.get('delivery_state'):
            keep.append(item)
            continue
        if not item.get("enabled", True):
            keep.append(item)
            continue
        key = fingerprint(item)
        old = seen.get(key)
        if old is None:
            seen[key] = item
            keep.append(item)
            continue
        # 保留更早创建的记录，但把最新的触发时间带过来，避免去重后重复补发。
        if int(item.get("lastFired") or 0) > int(old.get("lastFired") or 0):
            old["lastFired"] = item.get("lastFired")
        removed.append(str(item.get("id") or ""))
        changed = True
    if changed:
        data["items"] = keep
        _save()
        logger.warning("已合并重复提醒 {} 条", len(removed))
    return removed


def update(item_id: str, *, text=None, when=None, enabled=None, expected_revision=None) -> dict | None:
    """编辑提醒；控制台和管理命令共用，避免两套修改逻辑越走越偏。"""
    if shared_enabled():
        normalized=validate_when(when) if when is not None else None
        def change(data):
            item=next((r for r in data['items'] if r.get('id')==item_id),None)
            if item is None:return None,False
            if expected_revision is not None and _revision(item)!=expected_revision:raise ValueError('reminder changed')
            if item.get('delivery_channel')=='desktop':raise ValueError('use current local task revision')
            if text is not None:
                value=str(text or '').strip()
                if not value:raise ValueError('提醒内容不能为空')
                item['text']=value[:120]
            if normalized is not None:
                for key in ('at','time','days'):item.pop(key,None)
                item.update(copy.deepcopy(normalized));item['expired']=False
            if enabled is not None:item['enabled']=bool(enabled)
            return item,True
        return _transaction(change)
    item = get(item_id)
    if item is None:
        return None
    if text is not None:
        value = str(text or "").strip()
        if not value:
            raise ValueError("提醒内容不能为空")
        item["text"] = value[:120]
    if when is not None:
        when = validate_when(when)
        item.pop("at", None)
        item.pop("time", None)
        item.pop("days", None)
        item.update(copy.deepcopy(when))
        item["expired"] = False
    if enabled is not None:
        item["enabled"] = bool(enabled)
        if enabled:
            item.pop("expired", None)
    _save()
    deduplicate()
    updated = get(item_id)
    if updated is not None:
        return updated
    # 编辑后如果和已有提醒完全相同，去重会保留更早的那条；把保留下来的
    # 记录返回给调用方，控制台/QQ 不会把“已合并”误报成“修改失败”。
    key = fingerprint(item)
    return next((candidate for candidate in _load().get("items") or []
                 if candidate.get("enabled", True) and fingerprint(candidate) == key), None)


def remove_id(item_id: str, *, expected_revision=None) -> bool:
    if shared_enabled():
        def change(data):
            item=next((r for r in data['items'] if str(r.get('id',''))==str(item_id)),None)
            if item is None:return False,False
            if expected_revision is not None and _revision(item)!=expected_revision:raise ValueError('reminder changed')
            if item.get('delivery_state'):item.update(enabled=False,cancelled=True)
            else:data['items'].remove(item)
            return True,True
        return _transaction(change)
    data = _load()
    before = len(data.get("items") or [])
    data["items"] = [i for i in data.get("items") or []
                     if str(i.get("id") or "") != str(item_id or "")]
    if len(data["items"]) == before:
        return False
    _save()
    return True


def add(scope: str, text: str, when: dict) -> dict:
    when = validate_when(when)
    item = {
        "id": "r_" + uuid.uuid4().hex[:10],
        "scope": scope,
        "text": (text or "该做点什么了").strip()[:120],
        "created": time.time(),
        "lastFired": 0,
        "enabled": True,
    }
    item.update(when)
    data = _load()
    key = fingerprint(item)
    if shared_enabled():
        def change(data):
            old=next((r for r in data['items'] if r.get('enabled',True) and fingerprint(r)==key),None)
            if old:return old,False
            data['items'].append(item)
            return item,True
        return _transaction(change)
    for existing in data["items"]:
        if existing.get("enabled", True) and fingerprint(existing) == key:
            # 重复登记不创建第二条，返回原记录让上层仍可正常回执。
            logger.info("忽略重复提醒 [{}] {}", scope, describe(existing))
            return existing
    data["items"].append(item)
    _save()
    logger.info("新提醒 [{}] {}", scope, describe(item))
    return item


def items(scope: str = "") -> list:
    allit = _load()["items"]
    if not scope:
        return [i for i in allit if i.get("enabled", True)]
    return [i for i in allit if i.get("enabled", True) and i.get("scope") == scope]


def remove(scope: str, keyword: str) -> int:
    kw = (keyword or "").strip()
    if shared_enabled():
        def change(data):
            count=0;keep=[]
            for row in data['items']:
                if row.get('scope')==scope and row.get('enabled',True) and (not kw or kw in row.get('text','')):
                    count+=1
                    if row.get('delivery_state'):row.update(enabled=False,cancelled=True);keep.append(row)
                else:keep.append(row)
            data['items']=keep
            return count,bool(count)
        return _transaction(change)
    data = _load()
    n = 0
    keep = []
    for it in data["items"]:
        if it.get("scope") == scope and it.get("enabled", True) and (not kw or kw in (it.get("text") or "")):
            n += 1
            continue
        keep.append(it)
    data["items"] = keep
    if n:
        _save()
    return n


def due(now: datetime | None = None, *, scope: str = "") -> list:
    """返回当前应发送的提醒；仅本函数不消费触发机会。

    **错过也会补发**（带说明）：以前 `once` 只认「到点后 30 分钟内」，
    电脑关着 / 机器人在重启，过了这半小时这条提醒就**永远不会响**，
    还一直躺在列表里（用户被坑过：早上 7:25 的起床提醒一次都没发）。
    现在窗口放宽到 `LATE_WINDOW_H` 小时，并打上 `late` 标记，发的时候说明
    「本该几点提醒你」；超出窗口才算真过期（自动停用，不留僵尸）。
    """
    now = now or datetime.now()
    out = []
    changed = False

    def disable_invalid(item: dict, reason: str) -> None:
        nonlocal changed
        item["enabled"] = False
        item["expired"] = True
        item["error_reason"] = reason[:120]
        changed = True
        logger.warning("损坏提醒已停用: id={} kind={} reason={}",
                       item.get("id") or "?", item.get("kind") or "?", reason)

    for it in _load()["items"]:
        if scope and it.get('scope') != scope:
            continue
        if not it.get("enabled", True):
            continue
        kind = it.get("kind")
        target = None
        if kind == "once":
            try:
                target = datetime.strptime(it["at"], "%Y-%m-%dT%H:%M")
            except (KeyError, TypeError, ValueError) as e:
                disable_invalid(it, "非法 at: " + str(e))
                continue
            if now >= target + timedelta(hours=LATE_WINDOW_H):
                it["enabled"] = False          # 过期就停用，别留僵尸
                it["expired"] = True
                changed = True
                logger.info("提醒已过期，自动停用: {} {}", it.get("at"), it.get("text"))
                continue
            if target > now:
                continue
        elif kind == "daily":
            hm = it.get("time") or ""
            try:
                parts = hm.split(":")
                if len(parts) != 2:
                    raise ValueError("time 必须是 HH:MM")
                hour, minute = (int(part) for part in parts)
                if not (0 <= hour <= 23 and 0 <= minute <= 59):
                    raise ValueError("time 超出 00:00–23:59")
                target = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
            except (TypeError, ValueError) as e:
                disable_invalid(it, "非法 daily time: " + str(e))
                continue
            if target > now:
                target -= timedelta(days=1)
        elif kind == "weekly":
            hm = it.get("time") or ""
            try:
                parts = hm.split(":")
                if len(parts) != 2:
                    raise ValueError("time 必须是 HH:MM")
                hour, minute = (int(part) for part in parts)
                if not (0 <= hour <= 23 and 0 <= minute <= 59):
                    raise ValueError("time 超出 00:00–23:59")
                days = {int(day) for day in it.get("days") or [] if 0 <= int(day) <= 6}
                if not days:
                    raise ValueError("weekly days 为空或无效")
                for back in range(8):
                    candidate = (now - timedelta(days=back)).replace(
                        hour=hour, minute=minute, second=0, microsecond=0)
                    if candidate.weekday() in days and candidate <= now:
                        target = candidate
                        break
            except (TypeError, ValueError) as e:
                disable_invalid(it, "非法 weekly schedule: " + str(e))
                continue
        else:
            disable_invalid(it, "未知提醒类型")
            continue
        if target is None or now - target >= timedelta(hours=LATE_WINDOW_H):
            continue
        occurrence = target.strftime("%Y-%m-%dT%H:%M")
        if (it.get('delivery_occurrence') == occurrence
                and it.get('delivery_state') in {'sending','unknown'}):
            continue
        if str(it.get("lastFiredOccurrence") or "") == occurrence:
            continue
        # 老版本只记了 lastFired 而没有成功/失败状态。不要让旧的“尝试时间”
        # 永久挡住本次新规则的重试；新版本只在发送成功后写 lastFiredOccurrence。
        if int(now.timestamp()) - int(it.get("lastFired") or 0) <= 60:
            continue
        late = now - target >= timedelta(minutes=30)
        item = dict(it)
        item["late"] = late
        item["occurrence"] = occurrence
        out.append(item)
    if changed:
        _save()
    return out


def mark_fired(item_id: str, occurrence: str, now: datetime | None = None) -> bool:
    """只在消息发送成功后消费某一次提醒。失败时不调用，巡检可安全重试。"""
    def change(data):
        for item in data.get('items') or []:
            if item.get('id') != item_id or not item.get('enabled',True):continue
            if not occurrence or item.get('lastFiredOccurrence') == occurrence:return False,False
            item.update(lastFiredOccurrence=occurrence,lastFired=int((now or datetime.now()).timestamp()),
                        delivery_state='presented' if item.get('delivery_channel')=='desktop' else 'accepted')
            if item.get('kind')=='once':item['enabled']=False
            return True,True
        return False,False
    return _transaction(change)


def shared_enabled():
    """Build-owned switch, not a second user setting or sending permission."""
    return os.getenv('WHALE_SHARED_SETTINGS') == '1'


def enabled():
    """Both adapters obey the original reminder feature's one global switch."""
    from . import runtime
    return runtime.get('feature.reminder',True) is True


def _transaction(change):
    """Original reminders.json and jsonstore, strict publication and cache rollback."""
    global _cache
    with jsonstore.lock_for(FILE):
        data=copy.deepcopy(_load())
        result,changed=change(data)
        if changed:
            jsonstore.dump(FILE,data,indent=2)
            _cache=data
        return copy.deepcopy(result)


def _revision(item):
    return hashlib.sha256(json.dumps([item['id'],item.get('scope'),item.get('text'),item.get('at'),
        item.get('time'),item.get('days'),item.get('enabled',True),item.get('delivery_state'),
        item.get('lastFiredOccurrence'),item.get('edit_revision',0)],ensure_ascii=True,sort_keys=True).encode()).hexdigest()[:32]


def create_local(principal,when,content,operation_id,*,now,due_snapshot=None):
    """Called by the existing authorized Host, never by a model or QQ binding."""
    from .desktop_daily_delivery import _text,_stamp,preview_reminder
    scope=principal.key();now=_stamp(now);content=_text(content)
    if not shared_enabled() or not enabled() or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}',operation_id or ''):raise ValueError('host operation unavailable')
    frozen=preview_reminder(when,now=now) if due_snapshot is None else dict(due_snapshot)
    if set(frozen)!={'due_at','occurrence'}:raise ValueError('frozen time invalid')
    due_at=_stamp(frozen['due_at'])
    if (datetime.strptime(frozen['occurrence'],'%Y-%m-%dT%H:%M').timestamp()!=due_at
            or not now<due_at<=now+366*86400):raise ValueError('frozen time expired')
    source='r_'+hashlib.sha256(('shared-reminder:'+scope+'|'+operation_id).encode()).hexdigest()[:24]
    fingerprint=hashlib.sha256(json.dumps([scope,when,content,frozen],sort_keys=True).encode()).hexdigest()
    def change(data):
        old=next((r for r in data['items'] if r.get('id')==source),None)
        if old:
            if old.get('request_hash')!=fingerprint:raise ValueError('operation changed')
            existing=local_row(old)
            return {'status':existing['status'],'source':source,'due_at':existing['due_at']},False
        if len(data['items'])>=4096:raise ValueError('reminder capacity')
        data['items'].append({'id':source,'scope':scope,'persona_id':principal.persona,'delivery_channel':'desktop',
            'text':content,'kind':'once','at':frozen['occurrence'],'created':now,'lastFired':0,'enabled':True,
            'request_hash':fingerprint,'edit_revision':0})
        return {'status':'scheduled','source':source,'due_at':due_at},True
    return _transaction(change)


def local_row(item):
    status=('cancelled' if item.get('cancelled') else 'expired' if item.get('expired') else
        'presented' if item.get('lastFiredOccurrence') else item.get('delivery_state') or
        ('scheduled' if item.get('enabled',True) else 'cancelled'))
    return {'source':item['id'],'text':item['text'],'scope':item['scope'],'persona_id':item['persona_id'],
        'due_at':datetime.strptime(item['at'],'%Y-%m-%dT%H:%M').timestamp(),'status':status,'revision':_revision(item),
        'creation_channel':'desktop','store':'reminders'}


def local_rows(principal):
    scope=principal.key()
    return [local_row(r) for r in all_items(scope) if r.get('delivery_channel')=='desktop' and r.get('persona_id')==principal.persona][-200:]


def edit_local(principal,source,*,when=None,text=None,revision=None,cancel=False,now=None):
    from .desktop_daily_delivery import preview_reminder,_text
    scope=principal.key();now=time.time() if now is None else now
    due=preview_reminder(when,now=now) if when is not None else None
    def change(data):
        item=next((r for r in data['items'] if r.get('id')==source and r.get('scope')==scope
            and r.get('persona_id')==principal.persona and r.get('delivery_channel')=='desktop'),None)
        if (not item or not item.get('enabled',True) or item.get('lastFiredOccurrence') or item.get('delivery_state')
                or datetime.strptime(item['at'],'%Y-%m-%dT%H:%M').timestamp()<=now
                or revision is not None and revision!=_revision(item)):
            return {'status':'not_found' if cancel else 'not_current'},False
        if cancel:item.update(enabled=False,cancelled=True)
        else:
            if due:item['at']=due['occurrence']
            if text is not None:item['text']=_text(text)
            item['edit_revision']=item.get('edit_revision',0)+1
        return {'status':'cancelled' if cancel else 'updated','source':source},True
    return _transaction(change)


def claim_occurrence(item_id,occurrence,*,expected_revision=None,presentation=None):
    """One durable QQ send attempt; uncertainty cannot silently requeue."""
    def change(data):
        item=next((r for r in data['items'] if r.get('id')==item_id),None)
        if (not item or not item.get('enabled',True) or item.get('delivery_channel')=='desktop'
                or not re.fullmatch(r'(?:private:[1-9][0-9]{4,11}|group:[1-9][0-9]{4,11}(?::[1-9][0-9]{4,11})?)',item.get('scope',''))
                or expected_revision is not None and _revision(item)!=expected_revision
                or item.get('lastFiredOccurrence')==occurrence
                or item.get('delivery_occurrence')==occurrence and item.get('delivery_state') in {'sending','unknown','accepted'}):return False,False
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}',occurrence or ''):raise ValueError('invalid occurrence')
        if presentation is not None:
            if type(presentation)is not str or not 0<len(presentation)<=1200:raise ValueError('invalid presentation')
            item['delivery_text']=presentation
        item.update(delivery_occurrence=occurrence,delivery_state='sending')
        return True,True
    return _transaction(change)


def management_items():
    """Original console is the single manager; old SQLite tasks stay in place."""
    public=('id','scope','text','kind','time','days','at','enabled','expired','lastFired','created','persona_id','delivery_channel','delivery_state','cancelled')
    rows=[{**{k:copy.deepcopy(r[k]) for k in public if k in r},'store':'reminders','revision':_revision(r)} for r in all_items()]
    if not shared_enabled():return rows
    from . import r26_capability_host,desktop_relation,personas
    host=r26_capability_host.get_host()
    if not hasattr(host.inbox,'coordinator'):return rows
    for card in personas.items():
        pid=card.get('id')
        if not re.fullmatch(r'p_[a-f0-9]{8}',pid or ''):continue
        identity=desktop_relation.capture('desktop:local-user:persona:'+pid)
        p=r26_capability_host.principal(identity)
        for r in host.inbox.coordinator.list_tasks(host.inbox.context(p)):
            rows.append({'id':r['source'],'scope':p.scope,'persona_id':pid,'text':r['text'],'kind':'once',
                'at':datetime.fromtimestamp(r['due_at']).strftime('%Y-%m-%dT%H:%M'),'store':'legacy_desktop',
                'revision':r['revision'],'enabled':r['status']=='scheduled','delivery_state':r['status'],'expired':r['status']=='expired'})
    return rows


def manage(action,item_id,*,store='reminders',revision=None,text=None,when=None,enabled=None):
    """Same authenticated console action for both stores; no migration or sends."""
    if store not in {'reminders','legacy_desktop'}:raise ValueError('unknown reminder source')
    if not isinstance(revision,str) or not re.fullmatch(r'[a-f0-9]{32}',revision):raise ValueError('current revision required')
    if store=='reminders':
        item=get(item_id)
        if not item:return None
        if item.get('delivery_channel')=='desktop':
            from .desktop_daily_delivery import Principal
            p=Principal('local-user',item['persona_id'],item['scope']);p.key()
            if action=='delete' or action=='toggle' and enabled is False:
                return edit_local(p,item_id,cancel=True,revision=revision)
            if action=='toggle':raise ValueError('已停止的本机提醒不自动重发；请新建明确请求')
            if validate_when(when)['kind']!='once':raise ValueError('当前桌面只支持一次性本机提醒')
            return edit_local(p,item_id,when=when['at'],text=text,revision=revision)
        # Existing QQ commands and console retain their original recurrence rules.
        if action=='delete':return {'status':'cancelled' if item.get('delivery_state') else 'deleted'} if remove_id(item_id,expected_revision=revision) else None
        row=update(item_id,text=text if action=='update' else None,when=when if action=='update' else None,enabled=enabled,expected_revision=revision)
        return {'status':'updated','item':row} if row else None
    row=next((r for r in management_items() if r['store']==store and r['id']==item_id),None)
    if not row:return None
    from . import r26_capability_host,desktop_relation
    host=r26_capability_host.get_host();identity=desktop_relation.capture(row['scope']);p=r26_capability_host.principal(identity)
    if revision!=row['revision']:return {'status':'not_current'}
    if action=='delete' or action=='toggle' and enabled is False:return host.inbox.coordinator.cancel(host.inbox.context(p),item_id)
    if action=='toggle':raise ValueError('旧本机任务不自动重发')
    if validate_when(when)['kind']!='once':raise ValueError('旧本机任务只支持一次性时间')
    return host.inbox.coordinator.edit(host.inbox.context(p),item_id,when['at'],text,revision)
