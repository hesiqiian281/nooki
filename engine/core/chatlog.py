"""按会话持久化的对话历史 —— 像 DSH 的 session 日志那样。

之前对话上下文只存在内存里（deque，最多 12 轮），进程一重启就全忘。
现在改成落盘 + 自动压缩：

    data/chatlog.json
    {
      "private:2810690754": {
        "messages": [{"role": "user"|"assistant", "content": "...", "ts": 1789...}, ...],
        "summary": "更早的对话被压缩成的摘要",
        "updated": 1789...
      }
    }

策略（对应 DSH 的 session log + compaction）：
- 每次对话都追加落盘，重启不丢
- 发给模型时只带最近 SEND_TURNS 轮（省 token），不是全量
- 积到 COMPACT_AT 条就把最老的一批交给模型压成摘要存进 summary
- 磁盘上只保留 KEEP 条原始消息

和 core/memory.py 的分工：
- chatlog  = 「我们聊过什么」（流水账 + 摘要）
- memory   = 「关于你的事实」（称呼、偏好、作息），精炼、跨会话可用
"""
import atexit
import math
import re
import threading
import time
from typing import Any

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "chatlog.json"
_cache: dict | None = None
_SAVE_LOCK = threading.RLock()
_SAVE_TIMER: threading.Timer | None = None
_SAVE_PENDING = False


def prepare_restore() -> None:
    """覆盖状态文件前停止延迟写入，但不把旧缓存再落盘。"""
    global _SAVE_TIMER, _SAVE_PENDING
    timer = _SAVE_TIMER
    if timer is not None and timer is not threading.current_thread():
        timer.cancel()
        timer.join(timeout=2.0)
    with _SAVE_LOCK:
        _SAVE_TIMER = None
        _SAVE_PENDING = False


def reload() -> None:
    """备份恢复后丢弃内存日志，避免下一次追加覆盖恢复结果。"""
    global _cache
    prepare_restore()
    with _SAVE_LOCK:
        _cache = None


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    return _cache


def _save_now() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        with _SAVE_LOCK:
            jsonstore.dump(FILE, _load(), indent=None)
    except Exception as e:
        logger.warning("对话日志保存失败: {}", e)


def _deferred_save() -> None:
    global _SAVE_TIMER, _SAVE_PENDING
    # 如果写盘期间又追加了消息，循环再写一次，避免高并发下最后一条
    # 记录只留在内存、下一次重启后消失。
    while True:
        with _SAVE_LOCK:
            if not _SAVE_PENDING:
                _SAVE_TIMER = None
                return
            _SAVE_PENDING = False
        _save_now()


def _save(defer: bool = False) -> None:
    """保存聊天记录。

    聊天主链可以把连续的 user/assistant 两次写入合并到后台线程，避免
    fsync 阻塞 NoneBot 事件循环；清空、删除、摘要等关键操作仍然同步保存。
    """
    global _SAVE_TIMER, _SAVE_PENDING
    if not defer:
        flush()
        _save_now()
        return
    with _SAVE_LOCK:
        _SAVE_PENDING = True
        if _SAVE_TIMER is None:
            _SAVE_TIMER = threading.Timer(0.08, _deferred_save)
            _SAVE_TIMER.daemon = True
            _SAVE_TIMER.start()


def flush() -> None:
    """等待后台写入完成；供关机、测试和需要立刻读文件的场景使用。"""
    timer = _SAVE_TIMER
    if timer is not None and timer is not threading.current_thread():
        timer.join(timeout=2.0)


# 正常退出时把 80ms 合并窗口里的最后一批记录落盘；断电等硬中断仍只能
# 依靠每轮请求结束后的后台写入，不能伪装成可恢复的事务。
atexit.register(flush)


def recalled(row: dict) -> bool:
    """True for a locally recalled user row; content must not be recovered."""
    if not isinstance(row, dict):
        return False
    meta = row.get("meta") if isinstance(row.get("meta"), dict) else {}
    value = meta.get("desktop_recalled", row.get("recalled", False))
    return value is True or value == "True"


RECALL_TOMBSTONE_SLOT = "desktop_recall_tombstones"
RECALL_TOMBSTONE_TTL = 24 * 60 * 60
RECALL_TOMBSTONE_MAX = 128


def recall_tombstones(slot: dict, now: float | None = None) -> dict:
    """IDs (never text) of recalled rows that must not be restored by an outbox.

    The tombstone survives ``clear`` so a late history-outbox recovery cannot
    reinsert a withdrawn user turn.  It is bounded by the same one-day window as
    the desktop recovery receipts.
    """
    if not isinstance(slot, dict):
        return {}
    now = time.time() if now is None else now
    result = {}
    for key, value in (slot.get(RECALL_TOMBSTONE_SLOT) or {}).items():
        if not isinstance(key, str) or not valid_message_id(key):
            continue
        try:
            at = float(value)
        except (TypeError, ValueError):
            continue
        if not 0 <= now - at <= RECALL_TOMBSTONE_TTL:
            continue
        result[key] = at
    if len(result) > RECALL_TOMBSTONE_MAX:
        keep = sorted(result, key=lambda key: result[key])[-RECALL_TOMBSTONE_MAX:]
        result = {key: result[key] for key in keep}
    return result


def valid_message_id(value) -> bool:
    return type(value) is str and re.fullmatch(r"[a-f0-9]{32}", value) is not None


def record_recall_tombstone(slot: dict, message_id: str, now: float | None = None) -> None:
    if not isinstance(slot, dict) or not valid_message_id(message_id):
        return
    # Conservatively invalidate all derived cross-channel extracts on recall.
    slot.pop('cross_channel_archive_v1', None)
    now = time.time() if now is None else now
    values = recall_tombstones(slot, now)
    values[message_id] = now
    slot[RECALL_TOMBSTONE_SLOT] = recall_tombstones({RECALL_TOMBSTONE_SLOT: values}, now)


def _slot(scope: str) -> dict:
    data = _load()
    if scope not in data:
        data[scope] = {"messages": [], "summary": "", "updated": time.time()}
    return data[scope]


def _user_turns(slot: dict) -> int:
    """读取单调轮数；损坏或旧格式值回退到当前可见的用户消息数。"""
    try:
        if "user_turns" in slot:
            return max(0, int(slot.get("user_turns") or 0))
    except (TypeError, ValueError):
        pass
    return sum(1 for row in slot.get("messages") or []
               if isinstance(row, dict) and row.get("role") == "user")


_META_VALUE_LIMITS = {
    "desktop_web_lookup": 8000,
    "desktop_surf_card": 4000,
    "desktop_system_alert": 2000,
    "desktop_agent_receipt": 400,
    "desktop_media_ids": 512,
    "desktop_attachment_ids": 512,
}


def _meta_value_limit(key: str) -> int:
    return _META_VALUE_LIMITS.get(key, 120)


def append(scope: str, role: str, content: str, name: str = "", *,
           kind: str = "text", meta: dict | None = None,
           defer: bool = False, source_ts: float | None = None) -> None:
    """追加一条。空内容不记。

    `name` 是**谁说的**（群聊里必须记）—— 不然多人一起聊的时候，
    模型只能看到一串 role=user，分不清哪句是谁的
    （机器人自己也意识到这个问题了：用户截图里它说"怕的是多人一起聊的时候"）。
    """
    text = (content or "").strip()
    if not config.CHATLOG_ENABLED or not text:
        return
    with _SAVE_LOCK:
        slot = _slot(scope)
        # Only new, host-tagged OneBot inputs have this identity. Legacy rows
        # remain untouched; matching text alone never deduplicates a message.
        source_fields = ("qq_message_id", "qq_self_id", "qq_actor_id", "qq_scope")
        source = tuple(str((meta or {}).get(k) or "") for k in source_fields)
        if role == "user" and all(source):
            pid = str((meta or {}).get("persona_id") or "")
            for row in reversed(slot["messages"]):
                old = row.get("meta") or {}
                if (row.get("role") == "user" and isinstance(old, dict)
                        and tuple(str(old.get(k) or "") for k in source_fields) == source
                        and str(old.get("persona_id") or "") == pid):
                    return
        slot["user_turns"] = _user_turns(slot)
        if role == "user":
            slot["user_turns"] += 1
        stamp = (source_ts if type(source_ts) in (int, float)
                 and math.isfinite(source_ts) and source_ts > 0 else time.time())
        rec = {"role": role, "content": text[:4000], "ts": stamp}
        if name:
            rec["name"] = str(name)[:24]
        if kind and kind != "text":
            rec["kind"] = str(kind)[:24]
        if isinstance(meta, dict) and meta:
            rec["meta"] = {str(k): str(v)[:_meta_value_limit(str(k))]
                           for k, v in list(meta.items())[:8]}
        slot["messages"].append(rec)
        slot["updated"] = time.time()
    _save(defer=defer)


def timeline(scope: str, limit: int = 20, *, exclude_kinds=None) -> list:
    """**群聊时间线**：把同一会话下所有人的线并起来，按时间排，带名字。

    为什么要它：群聊的对话历史是按人分开存的（`group:群:QQ`），
    为的是"别把 A 说的话当成 B 的"。但那只解决了"不串"
    （读一个人的线只有他一个人），代价是**她看不到群里别人在聊什么** ——
    没法接话、也接不上茬。

    现在每条都记了说话人名字，于是可以安全地合并成一条时间线：
    谁说的、什么时候说的都清楚，也就不会再搞混。
    """
    excluded = {str(x) for x in (exclude_kinds or ())}
    lines = lines_for(scope)
    rows = []
    for line in lines:
        # 槽的 key 里带着说话人（group:群:QQ）—— 把 QQ 号一并带上，
        # 这样重名的时候能把两个人区分开（认人只看 QQ 号）
        uid = line.split(":")[2] if line.count(":") >= 2 else ""
        for m in (_load().get(line) or {}).get("messages") or []:
            if str(m.get("kind") or "text") in excluded:
                continue
            if uid:
                m = dict(m, uid=uid)
            rows.append(m)
    rows.sort(key=lambda m: float(m.get("ts") or 0))
    return rows[-max(1, int(limit)):]


def _human_when(ts: float, now: float | None = None) -> str:
    """只在跨天时给模型一个人话时间标签，避免把历史排成审计日志。"""
    try:
        stamp = float(ts or 0)
    except (TypeError, ValueError):
        return ""
    if stamp <= 0:
        return ""
    current = time.localtime(now or time.time())
    moment = time.localtime(stamp)
    current_day = (current.tm_year, current.tm_yday)
    moment_day = (moment.tm_year, moment.tm_yday)
    if current_day == moment_day:
        return ""
    day_gap = (time.mktime(current[:3] + (0, 0, 0, 0, 0, -1))
               - time.mktime(moment[:3] + (0, 0, 0, 0, 0, -1))) / 86400
    clock = time.strftime("%H:%M", moment)
    if 0.5 <= day_gap < 1.5:
        return "（昨天 " + clock + "） "
    if 1.5 <= day_gap < 7:
        weekdays = ("周一", "周二", "周三", "周四", "周五", "周六", "周日")
        return "（" + weekdays[moment.tm_wday] + " " + clock + "） "
    return "（" + time.strftime("%m月%d日 %H:%M", moment) + "） "


def history_line_parts(row: dict, self_name: str, user_name: str, *, preserve_format: bool = False) -> tuple[str, str]:
    """区分真实发言、转发摘要与发送侧记录，供时间线和压缩共用。"""
    content = str(row.get("content") or "")
    if not preserve_format:
        content = content.replace("\n", " ").strip()
    kind = str(row.get("kind") or "reply")
    if kind == "forward":
        label = "转发内容摘要（非本人经历）" if row.get("role") != "assistant" \
            else "转发记录处理结果（非本人经历）"
        return label, content
    if row.get("role") != "assistant":
        return user_name, content
    if kind == "pic":
        # 旧记录里也有 Bing 字样；展示时一并去掉，避免工程实现泄漏给模型。
        return "发送记录", content.replace("通过 Bing 图片搜索发出", "按请求发出")
    if kind == "sticker":
        return "发送记录", content
    if kind == "proactive":
        return self_name + "（主动）", content
    if kind == "care":
        return self_name + "（主动关心）", content
    if kind in {"reply", "text"}:
        return self_name, content
    # 新增 assistant 来源若未明确分类，默认不伪装成她的口头发言。
    return "系统记录", content


def render_timeline(rows: list, self_name: str = "我", ambiguous=None,
                    bot_qqs=None) -> str:
    """把时间线拍成给模型看的文本，**每行带说话人**。

    `ambiguous` 是**重名的名字集合** —— 这些名字的行会带上 QQ 号，
    因为光看名字分不清是哪一个（群名片谁都能改）。
    """
    ambiguous = ambiguous or set()
    bot_qqs = {str(x) for x in (bot_qqs or [])}
    out = []
    now = time.time()
    for m in rows or []:
        who, text = history_line_parts(m, self_name, m.get("name") or "某人")
        if m.get("role") != "assistant" and m.get("uid") in bot_qqs:
            who = who + "[其他机器人]"
        if m.get("role") != "assistant" and who in ambiguous and m.get("uid"):
            who = who + "(QQ" + str(m["uid"]) + ")"
        if text:
            # 同一天不贴时间，跨天才用“昨天/周几/日期”标识，既不串天也不像审计日志。
            out.append(_human_when(m.get("ts"), now) + who + "：" + text[:200])
    return "\n".join(out)


def _desktop_model_row(scope: str, row: dict) -> dict:
    """Keep the stored transcript; inject model-only agent receipts & redact vetoed turns."""
    if not scope.startswith("desktop:local-user"):
        return row
    meta = row.get("meta") or {}
    if not isinstance(meta, dict):
        return row
    if row.get("role") == "assistant":
        receipt = str(meta.get("desktop_agent_receipt") or "").strip()
        if receipt and receipt not in str(row.get("content") or ""):
            return {**row, "content": f"{str(row.get('content') or '').rstrip()}\n{receipt}"}
        return row
    if row.get("role") != "user":
        return row
    if row.get("kind") not in {None, "", "chat", "reply", "text"}:
        return row
    if any(meta.get(key) for key in ("desktop_quote_id", "desktop_media_ids", "desktop_attachment_ids")):
        return row
    from . import desktop_memory
    if meta.get("desktop_memory_veto") in (True, "True") or desktop_memory.is_memory_veto(row.get("content")):
        return {**row, "content": "（用户要求本条内容不保存为长期记忆；本条不是个人事实，也不删除或更改已有记忆。）"}
    return row


def recent(scope: str, limit: int | None = None, *, for_model: bool = True,
           include_meta: bool = False, exclude_desktop_message_id: str = "",
           include_recalled: bool = False) -> list:
    """取最近若干条。模型视图带来源/跨天标签；算法与导出取原文。

    Recalled rows are omitted by default.  The desktop history endpoint asks for
    ``include_recalled=True`` so it can render an empty placeholder; model
    context, memories, quotes and natural-memory source checks never receive the
    withdrawn text.
    """
    n = limit if limit is not None else max(1, int(config.MAX_HISTORY) * 2)
    slot = _load().get(scope) or {}
    indexed = [(position, row) for position, row in enumerate(slot.get("messages") or [])
               if (not exclude_desktop_message_id or
                   (row.get("meta") or {}).get("desktop_message_id") != exclude_desktop_message_id)
               and not (recalled(row) and (for_model or not include_recalled))]
    msgs = indexed[-max(1, int(n)):]
    now = time.time()
    out = []
    for position, m in msgs:
        content = str(m.get("content") or "")
        if not for_model:
            row = {"role": m["role"], "content": content,
                   "ts": m.get("ts"), "kind": m.get("kind")}
            if include_meta and isinstance(m.get("meta"), dict):
                row["meta"] = dict(m["meta"])
                row["position"] = position
            out.append(row)
            continue
        out.append(model_history_message(_desktop_model_row(scope, m), now=now))
    return out


def model_history_message(row: dict, *, self_name: str = "我", user_name: str = "用户",
                          now: float | None = None, include_time: bool = True) -> dict:
    """把单条原始记录变成带时间/来源标记的模型上下文行。"""
    role = str(row.get("role") or "user")
    # Full history keeps stored line boundaries/indentation; compact timeline callers keep their default.
    label, content = history_line_parts(row, self_name, user_name, preserve_format=True)
    if row.get("kind") == "forward" or (role == "assistant" and label != self_name):
        content = "【" + label + "；仅供理解上下文】" + content
    timestamp = time.time() if now is None else now
    return {"role": role, "content": (_human_when(row.get("ts"), timestamp) if include_time else "") + content}


def format_elapsed(seconds: float) -> str:
    """把秒数转成直观相对时长（分钟/小时/天）。"""
    sec = max(0, int(seconds))
    if sec < 60:
        return "不到 1 分钟"
    if sec < 3600:
        return f"{int(round(sec / 60))} 分钟"
    if sec < 86400:
        hrs = sec // 3600
        mins = (sec % 3600) // 60
        return f"{hrs} 小时" + (f" {mins} 分钟" if mins > 0 else "")
    days = sec // 86400
    hrs = (sec % 86400) // 3600
    return f"{days} 天" + (f" {hrs} 小时" if hrs > 0 else "")


def _same_local_day(ts_a: float, ts_b: float) -> bool:
    """判断两个 Unix 时间戳是否处于本地同一自然日。"""
    a = time.localtime(ts_a)
    b = time.localtime(ts_b)
    return (a.tm_year, a.tm_yday) == (b.tm_year, b.tm_yday)


def _valid_ts(raw: Any) -> float | None:
    try:
        val = float(raw)
        return val if val > 0 else None
    except (TypeError, ValueError):
        return None


def build_desktop_history_messages(
    scope: str,
    rows: list,
    *,
    now: float | None = None,
    gap_sec: float = 3600.0,
) -> tuple[list[dict], str]:
    """构建桌面对话历史并内联时间边界，防止快模型把隔夜旧对话当成刚才发生。"""
    current_now = time.time() if now is None else float(now)
    out: list[dict] = []
    prev_ts: float | None = None
    for row in rows or []:
        msg = model_history_message(_desktop_model_row(scope, row), now=current_now, include_time=True)
        cur_ts = _valid_ts(row.get("ts"))
        if prev_ts is not None and cur_ts is not None:
            gap = cur_ts - prev_ts
            crossed = not _same_local_day(prev_ts, cur_ts)
            if gap >= gap_sec or crossed:
                elapsed = format_elapsed(max(0.0, gap))
                moment_str = time.strftime("%Y-%m-%d %H:%M", time.localtime(cur_ts))
                divider = (
                    f"[时间分隔：距上一条已过 {elapsed}"
                    f"{'（已跨天）' if crossed else ''}，以下为 {moment_str}"
                    f"{'；上方旧对话中的临时状态已过期' if crossed else ''}]\n"
                )
                msg = {**msg, "content": divider + str(msg.get("content") or "")}
        if cur_ts is not None:
            prev_ts = cur_ts
        out.append(msg)

    tail_gap_note = ""
    if prev_ts is not None:
        gap = current_now - prev_ts
        crossed = not _same_local_day(prev_ts, current_now)
        if gap >= gap_sec or crossed:
            elapsed = format_elapsed(max(0.0, gap))
            now_str = time.strftime("%Y-%m-%d %H:%M", time.localtime(current_now))
            tail_gap_note = (
                f"[时间分隔：距上一条消息已过 {elapsed}"
                f"{'（已跨天）' if crossed else ''}，现在是 {now_str}；"
                "上方旧对话里提到的游戏、电脑负载、风扇等临时状态均已过期，请勿当成此刻正在发生]"
            )
    return out, tail_gap_note


def history_time_context(rows: list, *, channel: str = "") -> str:
    """Host chronology is context, not example dialogue or a status refresh."""
    if not rows:
        return ""
    lines = ["【历史来源索引（宿主元数据，不是角色台词）】",
             "序号为原始历史顺序，系统回执可能被省略；时间是当时发言时间，不是事项持续有效期。"
             "旧近况只证明当时说过，未重新确认的进度不自动成为当前状态；"
             "历史助手回答用于理解经过，不作为本轮措辞或建议的示范。"]
    # Host-owned label, never interpolated from a user/card/model field.
    if channel in {"桌面", "QQ 私聊"}:
        lines.append("以下索引仅对应本次请求的" + channel + "历史消息，不包含当前输入；另一通道见单独的跨端对话块。")
    for index, row in enumerate(rows):
        stamp = row.get('ts')
        try:
            stamp = float(stamp)
            when = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(stamp)) if stamp > 0 else '未知'
        except (TypeError, ValueError, OverflowError, OSError):
            when = '未知'
        role = '助手' if row.get('role') == 'assistant' else '用户'
        meta = row.get('meta') or {}
        pending = isinstance(meta, dict) and bool(meta.get('desktop_input_pending'))
        lines.append(f'{index + 1}. {role}；发言于 {when}；现状未复核'
                     + ('；未收到回复，仅保留用户原话' if pending else ''))
    return '\n'.join(lines)


def summary(scope: str) -> str:
    return str((_load().get(scope) or {}).get("summary") or "")


def set_summary(scope: str, text: str) -> None:
    flush()
    with _SAVE_LOCK:
        _slot(scope)["summary"] = (text or "").strip()
        _save_now()


def clear(scope: str) -> int:
    """Clear this endpoint; revoke old cross-endpoint context, retaining facts."""
    from . import persona_memory_link
    persona_memory_link.context_cleared(scope)
    flush()
    if scope.startswith("desktop:local-user"):
        from . import desktop_memory
        desktop_memory.on_history_clear(scope)
        from . import desktop_relation
        desktop_relation.invalidate_history(scope)
    with _SAVE_LOCK:
        data = _load()
        slot = data.get(scope)
        n = len(slot.get("messages") or []) if slot else 0
        has_state = bool(slot and (n or slot.get("summary") or _user_turns(slot)
                                   or slot.get("desktop_recall_edits") or slot.get("cross_channel_archive_v1")))
        if slot and has_state:
            from . import trash

            trash.put("chatlog", {scope: {"messages": list(slot.get("messages") or []),
                                          "summary": slot.get("summary") or "",
                                          "user_turns": _user_turns(slot)}},
                      scope=scope, size=n, note="清空对话记录（清空记忆）")
            slot.pop("cross_channel_archive_v1", None)
            slot["messages"] = []
            slot["summary"] = ""
            slot["user_turns"] = 0
            # The re-edit journal is part of this scope's recalled text; clear
            # it with the history instead of retaining withdrawn originals, but
            # keep content-free tombstones so a late outbox cannot restore the
            # recalled user turn after this clear.
            now = time.time()
            tombstones = recall_tombstones(slot, now)
            for message_id in (slot.get("desktop_recall_edits") or {}):
                if valid_message_id(message_id):
                    tombstones[message_id] = now
            if tombstones:
                slot[RECALL_TOMBSTONE_SLOT] = recall_tombstones(
                    {RECALL_TOMBSTONE_SLOT: tombstones}, now)
            else:
                slot.pop(RECALL_TOMBSTONE_SLOT, None)
            slot.pop("desktop_recall_edits", None)
            _save_now()
        return n


def stats(scope: str) -> tuple:
    slot = _load().get(scope) or {}
    return len(slot.get("messages") or []), bool(slot.get("summary"))


def count(scope: str, *, exclude_kinds=None) -> int:
    """这个**会话**一共有多少条消息（群聊里把每个人的线一起算）。

    给「角色锚定」当相位用：一问一答算两轮，所以 `count//2` = 已经聊过几轮。
    **只读，不建空槽**（`_slot()` 会顺手造空壳，跑测试就会留下删不掉的会话）。
    """
    excluded = {str(x) for x in (exclude_kinds or ())}
    data = _load()
    return sum(sum(1 for m in ((data.get(k) or {}).get("messages") or [])
                   if str(m.get("kind") or "text") not in excluded)
               for k in lines_for(scope))


def turn_count(scope: str) -> int:
    """单调递增的用户轮数；摘要压缩后仍保持相位。"""
    slot = _load().get(scope) or {}
    return _user_turns(slot)


def overview() -> tuple:
    """(会话数, 总消息条数, 有摘要的会话数)"""
    data = _load()
    active = [v for v in data.values() if isinstance(v, dict)
              and ((v.get("messages") or []) or v.get("summary") or _user_turns(v))]
    total = sum(len(v.get("messages") or []) for v in active)
    with_sum = sum(1 for v in active if v.get("summary"))
    return len(active), total, with_sum


def scopes() -> list:
    """有内容的会话列表（日报/日记这类定时汇总要知道该给谁写）。

    只算「真有消息或摘要」的槽 —— `_slot()` 顺手建出来的空壳不算，
    否则测试跑一遍就会在文件里留下永远删不掉的空会话。
    """
    return [k for k, v in _load().items()
            if isinstance(v, dict) and ((v.get("messages") or []) or v.get("summary"))]


def lines_for(scope: str) -> list:
    """这个**会话**对应的所有对话线。

    群聊里对话是按人分开记的（group:群:QQ），可日报/日记是**会话级**的汇总，
    得把同一会话下每个人的线都算进来，否则群里谁都统计不到。
    没有任何记录时回 `[scope]`，让调用方照常走「查了但是空」这条路。
    """
    keys = [k for k in scopes() if k == scope or k.startswith(scope + ":")]
    return keys or [scope]


def since(scope: str, after: float) -> list:
    """取 after（时间戳）之后的**原始**消息（含 role/ts）。

    `recent()` 会把 ts 编进 content 留给模型用；「今天聊了多少」这种汇总仍需要
    原始数值时间，所以单独给一个口子；**不建空槽**（只是读）。
    """
    slot = _load().get(scope) or {}
    return [m for m in (slot.get("messages") or [])
            if float(m.get("ts") or 0) >= float(after or 0)]


def drop(scope: str) -> bool:
    """把整个会话连槽一起删掉（测试收尾用；clear() 会留个空壳）。

    删之前整槽扔进回收站 —— 对话记录删了就真没了。
    """
    from . import persona_memory_link
    persona_memory_link.context_cleared(scope)
    flush()
    if scope.startswith("desktop:local-user"):
        from . import desktop_memory
        desktop_memory.on_history_clear(scope)
        from . import desktop_relation
        desktop_relation.invalidate_history(scope)
    with _SAVE_LOCK:
        data = _load()
        if scope in data:
            from . import trash

            payload = dict(data[scope]) if isinstance(data[scope], dict) else data[scope]
            if isinstance(payload, dict):
                # Never copy the explicit re-edit journal into the trash.
                payload.pop("desktop_recall_edits", None)
            trash.put("chatlog", {scope: payload}, scope=scope,
                      size=len((data[scope] or {}).get("messages") or []),
                      note="删掉整个会话的记录")
            data.pop(scope)
            _save_now()
            return True
        return False


def needs_compact(scope: str) -> bool:
    with _SAVE_LOCK:
        slot = _load().get(scope)
        if not isinstance(slot, dict):
            return False
        return len(slot.get("messages") or []) >= config.CHATLOG_COMPACT_AT


def compaction_snapshot(scope: str) -> dict:
    """只读地准备一份压缩快照；摘要成功前绝不裁剪原始聊天记录。"""
    with _SAVE_LOCK:
        slot = _load().get(scope)
        if not isinstance(slot, dict):
            slot = {}
        msgs = slot.get("messages") or []
        keep = max(2, config.CHATLOG_KEEP)
        if len(msgs) <= keep:
            return {}
        old = [dict(m) for m in msgs[:-keep]]
        old_summary = str(slot.get("summary") or "")
    lines = []
    now = time.time()
    for m in old:
        if recalled(m):
            continue
        who, content = history_line_parts(_desktop_model_row(scope, m), "我", "用户")
        if content:
            lines.append(_human_when(m.get("ts"), now) + who + "：" + content)
    return {"messages": old, "summary": old_summary, "text": "\n".join(lines)}


def commit_compaction(scope: str, snapshot: dict, text: str) -> bool:
    """摘要生成成功后校验快照仍是前缀，再原子提交摘要和历史裁剪。"""
    old = snapshot.get("messages") if isinstance(snapshot, dict) else None
    summary_text = str(text or "").strip()
    if not old or not summary_text:
        return False
    flush()
    with _SAVE_LOCK:
        slot = _slot(scope)
        messages = slot.get("messages") or []
        if (str(slot.get("summary") or "") != str(snapshot.get("summary") or "")
                or messages[:len(old)] != old):
            return False
        # 保留压缩期间新追加的消息；只去掉本快照确实覆盖的前缀。
        from . import cross_channel_archive
        previous_archive = slot.get(cross_channel_archive.SLOT)
        new_archive = cross_channel_archive.capture(scope, old, previous_archive)
        previous_messages = messages
        previous_summary = slot.get("summary") or ""
        slot[cross_channel_archive.SLOT] = new_archive
        slot["messages"] = messages[len(old):]
        slot["summary"] = summary_text
        slot["updated"] = time.time()
        try:
            config.DATA_DIR.mkdir(parents=True, exist_ok=True)
            jsonstore.dump(FILE, _load(), indent=None)
        except Exception:
            # 摘要写盘失败时回滚内存，避免当前进程和磁盘出现互相矛盾的历史。
            if previous_archive is None:
                slot.pop(cross_channel_archive.SLOT, None)
            else:
                slot[cross_channel_archive.SLOT] = previous_archive
            slot["messages"] = previous_messages
            slot["summary"] = previous_summary
            raise
    return True


def take_for_compact(scope: str) -> str:
    """兼容旧调用方的只读快照接口；不再提前删除历史。"""
    return str(compaction_snapshot(scope).get("text") or "")
