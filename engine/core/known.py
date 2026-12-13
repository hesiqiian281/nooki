"""自我识别：她见过哪些群、哪些人。

**为什么需要**：控制台"已知会话"原来是**凑出来的** ——
记忆里出现过的 ∪ 绑过人设的 ∪ 冒泡白名单。于是新加的群**根本不显示**：
三样都没有，用户在控制台里既看不到它、也没法给它绑人设
（用户报的原话：「我又给她加了一个新群好像没有识别到」）。

现在改成：**每条进来的消息都在这里登记一笔**（谁、什么时候、说了几句），
于是"她认识哪些会话"变成事实，而不是靠别处的侧漏凑。

顺手做两件事：
- **第一次见到某个群** → 主动私聊告诉管理员（群里默认要 @，他不知道就会以为"没反应"）
- 群名/昵称**异步补一次**（要调 QQ 接口，不能堵住消息处理）

⚠️ 登记必须**极便宜且绝不抛异常** —— 它在所有功能之前跑，每条消息都走。
"""
import atexit
import copy
import threading
import time

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "known.json"
KEEP_MAX = 200          # 最多记多少个会话（超了丢最早见到的）
NAME_TTL = 7 * 86400    # 群名/昵称多久重新拉一次

_cache = None
_SAVE_LOCK = threading.RLock()
_WRITE_LOCK = threading.Lock()
_SAVE_INTERVAL = 2.0
_last_saved_at = 0.0
_dirty = False
_SAVE_TIMER: threading.Timer | None = None
_SAVE_PENDING = False
_GENERATION = 0
_RESTORE_IN_PROGRESS = False


def _load() -> dict:
    global _cache
    with _SAVE_LOCK:
        if _cache is None:
            raw = jsonstore.load(FILE, {})
            _cache = raw if isinstance(raw, dict) else {}
        _cache.setdefault("scopes", {})
        for _r in _cache["scopes"].values():
            if isinstance(_r, dict):
                _r.pop("is_new", None)      # 老数据里可能存过，清掉
        return _cache


def _trim_locked(data: dict) -> None:
    scopes = data["scopes"]
    if len(scopes) <= KEEP_MAX:
        return
    # 丢最早的（按 last 排，最近聊过的留着）
    keep = sorted(scopes.items(), key=lambda kv: float(kv[1].get("last") or 0),
                  reverse=True)[:KEEP_MAX]
    data["scopes"] = dict(keep)


def _persist_current() -> bool:
    """在调用线程（通常是后台 Timer）安全地快照并写入最新缓存。"""
    global _last_saved_at, _dirty
    try:
        # 所有写盘先串行化，再在缓存锁内快照；避免旧快照晚到后覆盖新数据。
        with _WRITE_LOCK:
            with _SAVE_LOCK:
                if _RESTORE_IN_PROGRESS or not _dirty:
                    return True
                data = _load()
                _trim_locked(data)
                payload = copy.deepcopy(data)
                generation = _GENERATION
            FILE.parent.mkdir(parents=True, exist_ok=True)
            jsonstore.dump(FILE, payload, indent=1)
            with _SAVE_LOCK:
                _last_saved_at = time.monotonic()
                if _GENERATION == generation:
                    _dirty = False
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning("会话登记表写不进去: {}", e)
        return False


def _save_deferred() -> None:
    global _SAVE_TIMER, _SAVE_PENDING
    with _SAVE_LOCK:
        _SAVE_TIMER = None
        if not _SAVE_PENDING or _RESTORE_IN_PROGRESS:
            _SAVE_PENDING = False
            return
        _SAVE_PENDING = False
    _persist_current()


def _save(*, defer: bool = False) -> None:
    """Persist immediately for structural edits; defer hot-path counters to a worker."""
    global _SAVE_TIMER, _SAVE_PENDING, _GENERATION, _dirty
    timer = None
    with _SAVE_LOCK:
        if _RESTORE_IN_PROGRESS:
            return
        data = _load()
        _trim_locked(data)
        _dirty = True
        _GENERATION += 1
        if defer:
            _SAVE_PENDING = True
            if _SAVE_TIMER is None:
                wait = max(0.1, _SAVE_INTERVAL - (time.monotonic() - _last_saved_at))
                _SAVE_TIMER = threading.Timer(wait, _save_deferred)
                _SAVE_TIMER.daemon = True
                _SAVE_TIMER.start()
            return
        timer = _SAVE_TIMER
        _SAVE_TIMER = None
        _SAVE_PENDING = False
    if timer is not None:
        timer.cancel()
    _persist_current()


def flush() -> None:
    """Flush any coalesced counters before a graceful process exit."""
    global _SAVE_TIMER, _SAVE_PENDING
    with _SAVE_LOCK:
        timer = _SAVE_TIMER
        _SAVE_TIMER = None
        _SAVE_PENDING = False
        dirty = _dirty and not _RESTORE_IN_PROGRESS
    if timer is not None:
        timer.cancel()
        if timer is not threading.current_thread():
            timer.join()
    if dirty:
        _persist_current()


atexit.register(flush)


def reload() -> None:
    global _cache, _RESTORE_IN_PROGRESS
    prepare_restore()
    with _SAVE_LOCK:
        _cache = None
        _RESTORE_IN_PROGRESS = False


def prepare_restore() -> None:
    """Stop delayed writes before backup replacement; discard the pre-restore cache."""
    global _SAVE_TIMER, _SAVE_PENDING, _dirty, _GENERATION, _last_saved_at
    global _RESTORE_IN_PROGRESS
    with _SAVE_LOCK:
        _RESTORE_IN_PROGRESS = True
        timer = _SAVE_TIMER
        _SAVE_TIMER = None
        _SAVE_PENDING = False
        _dirty = False
        _GENERATION += 1
        _last_saved_at = 0.0
    if timer is not None:
        timer.cancel()
        if timer is not threading.current_thread():
            timer.join()
    # Also wait for a timer that already cleared _SAVE_TIMER before it began writing.
    with _WRITE_LOCK:
        pass


# ---------- 登记 ----------

def scope_of(group_id: str = "", user_id: str = "") -> str:
    return ("group:" + str(group_id)) if group_id else ("private:" + str(user_id))


def touch(scope: str, *, now: float | None = None, count: bool = True) -> dict:
    """记一笔。**返回这条记录**（带 is_new 标记，调用方据此决定要不要提示）。

    `count=False` 用于"被拉进群"这类**没有消息**的登记 —— 消息数要如实反映
    真的说了几句，不然控制台上那个数字会骗人。
    """
    now = now if now is not None else time.time()
    with _SAVE_LOCK:
        d = _load()
        rec = d["scopes"].get(scope)
        fresh = rec is None
        if fresh:
            rec = {"scope": scope, "kind": "group" if scope.startswith("group:") else "private",
                   "id": scope.partition(":")[2], "name": "", "first": now, "last": now,
                   "msgs": 0, "replies": 0, "greeted": False, "name_ts": 0}
            d["scopes"][scope] = rec
        rec["last"] = now
        if count:
            rec["msgs"] = int(rec.get("msgs") or 0) + 1
        out = dict(rec)
    _save(defer=not fresh)
    # ⚠️ `is_new` 是**这一次调用**的属性，绝不能写进记录里 ——
    # 写进去的话每次 touch 都会读到 True，管理员会被每一条群消息刷屏
    # （测试当场抓到：「第二次就不再是新的」没过）。
    out["is_new"] = fresh
    return out


def note_reply(scope: str, *, now: float | None = None) -> None:
    """她在某个会话里说过话（控制台用它区分"只收到"和"真的在聊"）。"""
    with _SAVE_LOCK:
        rec = _load()["scopes"].get(scope)
        if rec is None:
            return
        rec["replies"] = int(rec.get("replies") or 0) + 1
        rec["last_reply"] = now if now is not None else time.time()
    _save(defer=True)


def set_name(scope: str, name: str, *, now: float | None = None) -> None:
    """补上群名/昵称（拿到之后就不要再反复拉）。"""
    with _SAVE_LOCK:
        rec = _load()["scopes"].get(scope)
        if rec is None:
            return
        rec["name"] = str(name or "")[:40]
        rec["name_ts"] = now if now is not None else time.time()
    _save()


def mark_greeted(scope: str) -> None:
    """已经把"我进了一个新群"告诉过管理员了（只说一次）。"""
    with _SAVE_LOCK:
        rec = _load()["scopes"].get(scope)
        if rec is None:
            return
        rec["greeted"] = True
    _save()


def needs_name(scope: str, *, now: float | None = None) -> bool:
    rec = (_load()["scopes"].get(scope) or {})
    if not rec:
        return False
    if not rec.get("name"):
        return True
    now = now if now is not None else time.time()
    return (now - float(rec.get("name_ts") or 0)) > NAME_TTL


def ungreeted_groups() -> list:
    with _SAVE_LOCK:
        return [dict(r) for r in _load()["scopes"].values()
                if r.get("kind") == "group" and not r.get("greeted")]


# ---------- 查 ----------

# ---------- 群成员（养成系统要按人算，得先认识人）----------

MEMBERS_MAX = 80            # 一个群最多记多少人（大群只记前 N 个，够用就行）
MEMBERS_TTL = 3600          # 成员名单多久重拉一次；群名片变更不应滞后半天
PROFILE_TTL = 90 * 86400    # 管理员备注过期后不再注入模型
AUTO_PROFILE_TTL = 30 * 86400  # 自动互动线索只保留近 30 天


def set_members(scope: str, members: list, *, now: float | None = None) -> int:
    """存一份群成员名单（调用方从 get_group_member_list 拿）。"""
    with _SAVE_LOCK:
        d = _load()
        rec = d["scopes"].get(scope)
        if rec is None:
            return 0
        old = {str(x.get("id")): x for x in (rec.get("members") or [])
               if isinstance(x, dict) and x.get("id")}
        out = []
        for m in (members or [])[:MEMBERS_MAX]:
            if not isinstance(m, dict):
                continue
            uid = str(m.get("user_id") or m.get("id") or "").strip()
            if not uid:
                continue
            previous = old.get(uid) or {}
            auto_stats = dict(previous.get("auto_stats") or {})
            if (now or time.time()) - float(auto_stats.get("last") or 0) > AUTO_PROFILE_TTL:
                auto_stats = {}
            out.append({"id": uid, "name": str(m.get("card") or m.get("nickname") or "")[:24],
                        "role": str(m.get("role") or "member"),
                        "label": str(previous.get("label") or "")[:40],
                        "profile": str(previous.get("profile") or "")[:240],
                        "profile_ts": float(previous.get("profile_ts") or (now or time.time())),
                        "auto_stats": auto_stats})
        rec["members"] = out
        rec["member_count"] = len(out)
        rec["members_ts"] = now if now is not None else time.time()
    _save()
    return len(out)


def members(scope: str) -> list:
    with _SAVE_LOCK:
        return copy.deepcopy((_load()["scopes"].get(scope) or {}).get("members") or [])


def member(scope: str, uid: str) -> dict:
    for m in members(scope):
        if str(m.get("id")) == str(uid):
            return m
    return {}


def set_member_label(scope: str, uid: str, label_text: str) -> dict | None:
    """给群成员加一个本地轻标签，不改变 QQ 资料和养成数值。"""
    uid = str(uid or "").strip()
    if not uid:
        return None
    label_text = " ".join(str(label_text or "").split())[:40]
    result = None
    with _SAVE_LOCK:
        rec = _load()["scopes"].get(scope)
        if not isinstance(rec, dict):
            return None
        for row in rec.get("members") or []:
            if str(row.get("id")) == uid:
                row["label"] = label_text
                result = dict(row)
                break
    if result is not None:
        _save()
        return result
    return None


def set_member_profile(scope: str, uid: str, profile_text: str) -> dict | None:
    """Set a short, local-only group member note used as optional chat context."""
    uid = str(uid or "").strip()
    if not uid:
        return None
    profile_text = " ".join(str(profile_text or "").split())[:240]
    result = None
    with _SAVE_LOCK:
        rec = _load()["scopes"].get(scope)
        if not isinstance(rec, dict):
            return None
        for row in rec.get("members") or []:
            if str(row.get("id")) == uid:
                row["profile"] = profile_text
                row["profile_ts"] = time.time() if profile_text else 0
                result = dict(row)
                break
    if result is not None:
        _save()
        return result
    return None


def profile_enabled(scope: str) -> bool:
    """Explicit opt-in per group; no profile text is inferred from chat logs."""
    from . import runtime
    return bool(scope.startswith("group:") and runtime.get("group_profile:" + scope, False))


def set_profile_enabled(scope: str, enabled: bool) -> bool:
    if not scope.startswith("group:"):
        raise ValueError("画像只支持群聊")
    from . import runtime
    return runtime.put("group_profile:" + scope, bool(enabled))


def auto_profile_enabled(scope: str) -> bool:
    """Separate, per-group opt-in. Never mine free-form chat text."""
    from . import runtime
    return bool(scope.startswith("group:")
                and runtime.get("group_auto_profile:" + scope, False))


def active_member_stats(scope: str, uid: str, *, now: float | None = None) -> dict:
    stats = member(scope, uid).get("auto_stats") or {}
    if (stats.get("replies") and (now or time.time()) - float(stats.get("last") or 0)
            <= AUTO_PROFILE_TTL):
        return dict(stats)
    return {}


def set_auto_profile_enabled(scope: str, enabled: bool) -> bool:
    if not scope.startswith("group:"):
        raise ValueError("自动互动线索只支持群聊")
    from . import runtime
    return runtime.put("group_auto_profile:" + scope, bool(enabled))


def note_member_interaction(scope: str, uid: str, *, now: float | None = None) -> bool:
    """Store only a capped count and timestamp after a successful group reply."""
    if not auto_profile_enabled(scope) or not str(uid or "").isdigit():
        return False
    stamp = time.time() if now is None else now
    changed = False
    with _SAVE_LOCK:
        rec = _load()["scopes"].get(scope) or {}
        for row in rec.get("members") or []:
            if str(row.get("id")) != str(uid):
                continue
            old = row.get("auto_stats") or {}
            if stamp - float(old.get("last") or 0) > AUTO_PROFILE_TTL:
                old = {}
            row["auto_stats"] = {"replies": min(100, int(old.get("replies") or 0) + 1),
                                 "last": stamp}
            changed = True
            break
    if changed:
        _save(defer=True)
    return changed


def clear_member_auto(scope: str, uid: str = "") -> int:
    """Erase one member's derived data, or all derived data in a group."""
    if not scope.startswith("group:"):
        return 0
    count = 0
    with _SAVE_LOCK:
        rec = _load()["scopes"].get(scope) or {}
        for row in rec.get("members") or []:
            if (not uid or str(row.get("id")) == str(uid)) and row.pop("auto_stats", None):
                count += 1
    if count:
        _save()
    return count


def active_member_profile(scope: str, uid: str, *, now: float | None = None) -> str:
    if not profile_enabled(scope):
        return ""
    row = member(scope, uid)
    value = str(row.get("profile") or "").strip()
    stamp = float(row.get("profile_ts") or 0)
    parts = []
    if value and stamp and (now or time.time()) - stamp <= PROFILE_TTL:
        parts.append(value[:240])
    stats = active_member_stats(scope, uid, now=now)
    if (auto_profile_enabled(scope) and stats.get("replies")
            and (now or time.time()) - float(stats.get("last") or 0) <= AUTO_PROFILE_TTL):
        parts.append("最近和你在本群聊过；不要据此猜测个人喜好或关系。")
    return " ".join(parts)


def needs_members(scope: str, *, now: float | None = None) -> bool:
    """该不该去拉一次成员名单：群、且有名单但过期了（或者压根没有）。"""
    rec = _load()["scopes"].get(scope)
    if not rec or rec.get("kind") != "group":
        return False
    if not rec.get("members"):
        return True
    now = now if now is not None else time.time()
    return (now - float(rec.get("members_ts") or 0)) > MEMBERS_TTL


def name_collisions(scope: str) -> dict:
    """群里**重名**的人：{名字: [QQ, QQ]}。

    为什么要它：群名片谁都能改。有人把自己改成管理员（或别人）的昵称，
    模型看到熟悉的称呼就可能认错人（用户报的："只要有人改成我的昵称发信息就会认成我"）。
    认人必须只看 QQ 号；这里把重名挑出来，好在提示词里点名警告。
    """
    by_name = {}
    for m in members(scope):
        name = str(m.get("name") or "").strip()
        if name:
            by_name.setdefault(name, []).append(str(m.get("id")))
    return {n: ids for n, ids in by_name.items() if len(ids) > 1}


def suspect_bots(scope: str) -> list:
    """只给控制台看的疑似机器人清单，不自动参与路由判断。"""
    out = []
    for m in members(scope):
        uid = str(m.get("id") or "").strip()
        name = str(m.get("name") or "").strip()
        low = name.casefold()
        reasons = []
        if any(x in low for x in ("bot", "机器人", "助手", "小助手")):
            reasons.append("昵称含 Bot/助手")
        if name.endswith(".") or name.endswith("。"):
            reasons.append("昵称以句点结尾")
        if uid and reasons:
            out.append({"id": uid, "name": name, "reasons": reasons})
    return out


def items() -> list:
    """全部已知会话（最近活跃的排前面）。"""
    with _SAVE_LOCK:
        out = [dict(row) for row in _load()["scopes"].values()]
    for r in out:
        r.pop("is_new", None)
    return sorted(out, key=lambda r: float(r.get("last") or 0), reverse=True)


def get(scope: str) -> dict:
    with _SAVE_LOCK:
        return copy.deepcopy(_load()["scopes"].get(scope) or {})


def forget(scope: str) -> bool:
    with _SAVE_LOCK:
        d = _load()
        row = d["scopes"].get(scope)
        if row is None:
            return False
        from . import trash

        trash.put("known", {scope: copy.deepcopy(row)}, scope=scope, size=1,
                  note="从认识的会话里删掉")
        d["scopes"].pop(scope)
    _save()
    return True


def restore_records(records: dict) -> int:
    """Restore missing rows atomically with respect to the deferred writer."""
    restored = 0
    with _SAVE_LOCK:
        scopes = _load()["scopes"]
        for scope, rec in (records or {}).items():
            if scope not in scopes:
                scopes[scope] = copy.deepcopy(rec)
                restored += 1
    if restored:
        _save()
    return restored


def label(rec: dict) -> str:
    """控制台/QQ 里显示的名字：优先群名/昵称，没有就退回号码。"""
    kind = "群" if rec.get("kind") == "group" else "私聊"
    name = str(rec.get("name") or "").strip()
    return kind + " · " + (name or str(rec.get("id") or "?"))


def summary(rec: dict) -> str:
    """一行摘要（给列表用）。"""
    ago = time.time() - float(rec.get("last") or 0)
    if ago < 3600:
        when = str(int(ago / 60)) + " 分钟前"
    elif ago < 86400:
        when = str(int(ago / 3600)) + " 小时前"
    else:
        when = str(int(ago / 86400)) + " 天前"
    extra = ""
    if rec.get("kind") == "group" and rec.get("member_count"):
        extra = "　群里 " + str(rec.get("member_count")) + " 人"
    return (label(rec) + "（" + str(rec.get("id")) + "）　最后 " + when
            + "　消息 " + str(rec.get("msgs") or 0)
            + "／她说了 " + str(rec.get("replies") or 0) + extra)

# ---------- 探针：补名字 / 拉成员 / 告诉管理员 ----------

async def probe(bot, scope: str) -> None:
    """异步补群名/昵称 + 拉群成员名单；**第一次见到某个群**就私聊告诉管理员。

    为什么要有它：
    - 群名和成员名单要调 QQ 接口，不能堵在消息处理路径上（所以是后台任务）
    - 管理员必须知道"她进了一个新群"，否则会以为"加进去了但没反应"
      （用户就是这么报的）

    **两条路都会调它**：① 收到消息时（core/feature.py 的分发器）
    ② 刚被拉进群时（proactive 的入群通知）—— 后者能让她**不用等有人说话**就认识这个群。
    """
    rec = get(scope)
    if not rec:
        return
    kind = rec.get("kind")
    tid = rec.get("id") or ""
    name = ""
    try:
        if kind == "group":
            info = await bot.call_api("get_group_info", group_id=int(tid))
            name = str((info or {}).get("group_name") or "")
        else:
            info = await bot.call_api("get_stranger_info", user_id=int(tid))
            name = str((info or {}).get("nickname") or "")
    except Exception as e:  # noqa: BLE001
        logger.debug("取会话名字失败（{}）: {}", scope, e)
    if name:
        set_name(scope, name)
    if kind != "group":
        return
    # 群成员名单：养成/关系是**按人**算的，得先认识这个群里有谁
    if needs_members(scope):
        try:
            rows = await bot.call_api("get_group_member_list", group_id=int(tid))
            logger.info("记下了群 {} 的 {} 个成员", tid, set_members(scope, rows or []))
        except Exception as e:  # noqa: BLE001
            logger.debug("拉群成员名单失败（{}）: {}", scope, e)
    if rec.get("greeted"):
        return
    from . import config

    tip = ("👀 我进了一个新群：" + (name or tid) + "（" + str(tid) + "）" + "\n"
           + "群里现在有 " + str(rec.get("member_count") or len(members(scope))) + " 个人。"
           + "\n"
           + "**这个群的聊天我先关着** —— 我不说话，也不花你的 token。" + "\n"
           + "要我开口，二选一：" + "\n"
           + "· 在这儿发「开启群 " + str(tid) + "」" + "\n"
           + "· 或者控制台「会话」页点那个群的「💬 聊天：关」" + "\n"
           + "（以后想关掉别的群：发「关闭群 群号」，或者发「群列表」看哪些群开着）")
    for admin in sorted(config.BOT_ADMINS):
        try:
            await bot.send_private_msg(user_id=int(admin), message=tip)
            mark_greeted(scope)
        except Exception as e:  # noqa: BLE001
            logger.debug("新群提示发不出去（{}）: {}", admin, e)


# ---------- 群失效自检（群解散了 / 被踢了，数据还留着怎么办）----------

async def sync_groups(bot) -> dict:
    """问 QQ「我现在还在哪些群」，把**不在了的**标成 gone。

    只**标记**，绝不自动删数据：群可能是真解散了，也可能只是 NapCat 掉了，
    自动删就等于"一次接口故障清空用户数据"。标出来由人决定，
    清理也进回收站，能还原。
    """
    try:
        rows = await bot.call_api("get_group_list")
    except Exception as e:  # noqa: BLE001
        logger.debug("取群列表失败（不标记任何东西）: {}", e)
        return {"ok": False, "error": str(e)[:80], "marked": [], "revived": []}
    ids = {str(r.get("group_id")) for r in (rows or []) if r.get("group_id")}
    if not ids:
        return {"ok": False, "error": "群列表是空的（接口有问题？不标记）", "marked": [], "revived": []}
    import time as _t

    with _SAVE_LOCK:
        d = _load()
        marked, revived = [], []
        for scope, rec in d["scopes"].items():
            if not isinstance(rec, dict) or rec.get("kind") != "group":
                continue
            gid = str(rec.get("id") or "")
            if not gid:
                continue
            if gid not in ids and not rec.get("gone"):
                rec["gone"] = _t.time()
                marked.append(gid)
            elif gid in ids and rec.get("gone"):
                rec.pop("gone", None)
                revived.append(gid)
    if marked or revived:
        _save()
    return {"ok": True, "marked": marked, "revived": revived, "total": len(ids)}


def gone_groups() -> list:
    """已经不在的群（可能解散/被踢）。"""
    return [r for r in items() if r.get("kind") == "group" and r.get("gone")]


def clear_scope_data(scope: str) -> dict:
    """把一个会话的数据**全清掉**（记忆/养成/对话记录/会话登记）。

    四份数据都会先进回收站（core/trash.py）—— 删错了一键还原。
    返回每类删了多少。
    """
    out = {}
    try:
        from . import memory

        out["memory"] = memory.clear(scope)
    except Exception as e:  # noqa: BLE001
        out["memory"] = "失败：" + str(e)[:40]
    try:
        from . import relation

        out["relation"] = relation.reset_conv(scope)
    except Exception as e:  # noqa: BLE001
        out["relation"] = "失败：" + str(e)[:40]
    try:
        from . import chatlog

        out["chatlog"] = 1 if chatlog.drop(scope) else 0
    except Exception as e:  # noqa: BLE001
        out["chatlog"] = "失败：" + str(e)[:40]
    try:
        out["known"] = 1 if forget(scope) else 0
    except Exception as e:  # noqa: BLE001
        out["known"] = "失败：" + str(e)[:40]
    try:
        # 人设绑定也要解掉 —— 群都解散了，留着就是条悬空记录，
        # 在控制台「会话绑定」里显示成一条永远用不上的幽灵会话
        from . import personas

        out["persona"] = 1 if personas.unbind(scope) else 0
    except Exception as e:  # noqa: BLE001
        out["persona"] = "失败：" + str(e)[:40]
    try:
        # 学到的表达/黑话也要清 —— 群都解散了，那些梗留着也没人用了
        from . import culture

        d = culture._load()
        gone = d.pop(scope, None)
        if gone:
            culture._save()
        culture._buf.pop(scope, None)
        out["culture"] = 1 if gone else 0
    except Exception as e:  # noqa: BLE001
        out["culture"] = "失败：" + str(e)[:40]
    logger.info("清理会话数据 {}：{}", scope, out)
    return out

