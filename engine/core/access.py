"""访问隔离：除了管理员，谁都不许用她（省 token）。

**用户的原话**：「假如有人加这个 QQ 号就可以直接聊天，那我 token 怎么办。
除了我这个管理员全部隔离。」

他说得对 —— 在这之前**完全没有访问控制**：任何人加好友私聊、任何人把她拉进群
（甚至只是 @ 她一下），都会真的调一次模型。一条消息几厘钱，被人拉进一个热闹的群
一晚能烧掉一顿饭。

三种模式（控制台可切）：

    admin_only  只有管理员能用（最省）
    whitelist   管理员 + 名单里的群/人（**默认**）
    public      谁都能用（回到以前的行为）

⚠️ **默认白名单 + 自动播种**：第一次启用时把**已经认识的会话**（`core/known.py`
里登记过的群和私聊）全部放进名单。这样"现在能用的照旧能用"，
而**以后新出现的**（新加的好友、被拉进的新群）默认**隔离** —— 这才是安全的默认值。

被隔离的人发消息时：
- **一个字的模型调用都不会发生**（在所有功能之前就拦掉）
- 私聊里回一句**写死的**话（不花钱），告诉他去找主人
- 群里**完全不说话**（没必要让整个群看见）
- 同时**私聊提醒管理员**："有人想用我，要放行吗？"（同一个会话 6 小时只提醒一次）
"""
import time
from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "access.json"
MODES = ("admin_only", "whitelist", "public")
DEFAULT_MODE = "whitelist"
NOTIFY_GAP = 6 * 3600          # 同一个会话最多多久提醒管理员一次

_cache = None


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    _cache.setdefault("groups", [])
    _cache.setdefault("users", [])
    _cache.setdefault("pending", {})
    if "mode" not in _cache:
        _cache["mode"] = DEFAULT_MODE
    if not _cache.get("seeded"):
        _seed(_cache)
    return _cache


def _save() -> None:
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=1)
    except Exception as e:  # noqa: BLE001
        logger.warning("访问名单写不进去: {}", e)


def reload() -> None:
    global _cache
    _cache = None


def _seed(d: dict) -> None:
    """第一次启用：把**现在已经认识的**会话放进白名单。

    不这么做的话，装上这个功能那一刻所有群和私聊都会被隔离 ——
    她会突然对所有人都不理，用户会以为坏了（而且没法判断是不是 bug）。
    播种只做一次；之后新出现的会话都默认隔离。
    """
    try:
        from . import known

        for r in known.items():
            tid = str(r.get("id") or "")
            if not tid:
                continue
            if r.get("kind") == "group" and tid not in d["groups"]:
                d["groups"].append(tid)
            elif r.get("kind") == "private" and tid not in d["users"]:
                d["users"].append(tid)
    except Exception as e:  # noqa: BLE001
        logger.debug("播种访问名单失败: {}", e)
    for a in config.BOT_ADMINS:                 # 管理员永远在名单里
        if str(a) not in d["users"]:
            d["users"].append(str(a))
    d["seeded"] = True
    _save()
    logger.info("访问名单已播种：群 {} 个、私聊 {} 个（之后新增的默认隔离）",
                len(d["groups"]), len(d["users"]))


# ---------- 模式 ----------

def enforce() -> bool:
    from . import runtime

    v = runtime.get_setting("access_enforce")
    return True if v is None else bool(v)


def mode() -> str:
    from . import runtime

    m = str(runtime.get_setting("access_mode", "") or _load().get("mode") or DEFAULT_MODE).strip()
    return m if m in MODES else DEFAULT_MODE


def group_policy() -> str:
    """群里按什么放行（**私聊和群聊是两套规则**）：

        group   群放行了，群里**谁都能用**（默认 —— 用户要的是"私聊隔离，群聊不隔离"）
        person  群里也只认名单里的人（更省，但群里别人跟她说话她不理，
                在热闹的群里会显得"只理你一个"）
    """
    from . import runtime

    v = str(runtime.get_setting("access_group_policy", "") or "group").strip().lower()
    return v if v in ("person", "group") else "group"


def stranger_reply() -> bool:
    from . import runtime

    v = runtime.get_setting("access_stranger_reply")
    # **默认不回** —— 用户要的是全部隔离，回一句也是她给陌生人发信息
    return False if v is None else bool(v)


def set_mode(m: str) -> str:
    d = _load()
    d["mode"] = m if m in MODES else DEFAULT_MODE
    _save()
    return d["mode"]


def is_admin(uid) -> bool:
    return str(uid) in {str(a) for a in config.BOT_ADMINS}


# ---------- 名单 ----------

def allowed(*, uid: str = "", is_group: bool = False, gid: str = "") -> bool:
    """这个人/这个群现在能不能用她。

    ⚠️ **两件事要分开**（这里踩过）：
    - **私聊**：管理员永远能用（就算不在名单里）；
    - **群聊**：开关**对所有人都生效，包括管理员**。不然"新群默认关闭"就是假的 ——
      管理员在那个群说一句话，她照样回（真机测出来的）。
    """
    if not enforce():
        return True
    m = mode()
    if m == "public":
        return True
    d = _load()
    if is_group:
        if m == "admin_only":
            return False                     # 只有管理员能用的模式 → 群里全关
        if str(gid) not in {str(x) for x in d["groups"]}:
            return False                     # 这个群的聊天开关是「关」
        if group_policy() == "group":
            return True                      # 群开着，群里谁都能用
        # person 规则：群里也只认名单里的人
        return str(uid) in {str(x) for x in d["users"]}
    # ---- 私聊 ----
    if uid and is_admin(uid):
        return True                          # 管理员私聊永远能用
    if m == "admin_only":
        return False
    return str(uid) in {str(x) for x in d["users"]}


def allow_group(gid: str, ok: bool = True) -> bool:
    d = _load()
    gid = str(gid)
    if ok and gid not in d["groups"]:
        d["groups"].append(gid)
    if not ok and gid in d["groups"]:
        d["groups"].remove(gid)
    d.get("pending", {}).pop("group:" + gid, None)
    _save()
    return ok


def allow_user(uid: str, ok: bool = True) -> bool:
    d = _load()
    uid = str(uid)
    if ok and uid not in d["users"]:
        d["users"].append(uid)
    if not ok and uid in d["users"]:
        d["users"].remove(uid)
    d.get("pending", {}).pop("private:" + uid, None)
    _save()
    return ok


def is_allowed_id(tid: str, is_group: bool) -> bool:
    d = _load()
    return str(tid) in {str(x) for x in (d["groups"] if is_group else d["users"])}


def groups() -> list:
    return sorted(str(x) for x in _load()["groups"])


def users() -> list:
    return sorted(str(x) for x in _load()["users"])


# ---------- 提醒管理员（同一个会话别刷屏）----------

def should_notify(scope: str, now: float | None = None) -> bool:
    now = now if now is not None else time.time()
    last = float((_load().get("pending") or {}).get(scope) or 0)
    return (now - last) > NOTIFY_GAP


def note_notified(scope: str, now: float | None = None) -> None:
    d = _load()
    d.setdefault("pending", {})[scope] = now if now is not None else time.time()
    _save()


STRANGER_TEXT = ("你好～我是主人养的私人助理，只服务他一个人，不接外人的聊天。\n"
                 "（我已经把「有人找我」告诉主人了，他看到会处理的）")


def stats() -> dict:
    return {"enforce": enforce(), "mode": mode(), "groups": len(groups()),
            "users": len(users()), "stranger_reply": stranger_reply(),
            "group_policy": group_policy(),
            "mode_label": {"admin_only": "只有管理员", "whitelist": "白名单",
                           "public": "谁都能用"}.get(mode(), mode()),
            "policy_label": {"person": "群里也只认名单里的人",
                             "group": "群里谁都能用（私聊仍然只认名单）"}.get(group_policy(), "")}


def describe_mode() -> str:
    return {"admin_only": "只有管理员能用（谁说话都不理）",
            "whitelist": "白名单：只有名单里的群/人能用（默认）",
            "public": "谁都能用（不隔离）"}.get(mode(), mode())


