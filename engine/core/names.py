"""把 QQ 号 / 群号换成看得懂的名字（带缓存，避免每次都问 QQ）。"""
import time

from nonebot.log import logger

_cache: dict = {}
TTL = 600  # 十分钟；群名片可能随时改，避免控制台和上下文长期显示旧名字


def _cached(key: str):
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < TTL:
        return hit[1]
    return None


def _put(key: str, value: str) -> str:
    _cache[key] = (time.time(), value)
    return value


async def _call(bot, api: str, **kw) -> dict:
    try:
        return dict(await bot.call_api(api, **kw) or {})
    except Exception as e:
        logger.debug("{} 调用失败: {}", api, e)
        return {}


async def friend_name(bot, uid) -> str:
    key = "u:" + str(uid)
    hit = _cached(key)
    if hit is not None:
        return hit
    info = await _call(bot, "get_stranger_info", user_id=int(uid), no_cache=False)
    name = str(info.get("nickname") or info.get("nick") or "")
    if not name:
        # 陌生人也拿不到就退回好友列表里找
        try:
            for f in await bot.call_api("get_friend_list") or []:
                if str(f.get("user_id")) == str(uid):
                    name = str(f.get("nickname") or f.get("remark") or "")
                    break
        except Exception:
            pass
    return _put(key, name or str(uid))


async def bot_name(bot) -> str:
    """机器人自己的昵称。"""
    key = "self:" + str(getattr(bot, "self_id", "?"))
    hit = _cached(key)
    if hit is not None:
        return hit
    info = await _call(bot, "get_login_info")
    return _put(key, str(info.get("nickname") or "机器人"))


async def group_name(bot, gid) -> str:
    key = "g:" + str(gid)
    hit = _cached(key)
    if hit is not None:
        return hit
    info = await _call(bot, "get_group_info", group_id=int(gid), no_cache=False)
    name = str(info.get("group_name") or "")
    return _put(key, name or str(gid))


async def member_name(bot, gid, uid) -> str:
    """群里某个人的名字（**群名片优先** —— 群里大家都认名片，不认昵称）。

    先查我们自己拉的群成员名单（`core/known.py` 里现成的，零 API 调用），
    没有再问 QQ。这个名字有个很实际的用途：**群聊历史里每句话都要标是谁说的**，
    不然后面多人一起聊，模型分不清哪句是谁的。
    """
    key = "m:" + str(gid) + ":" + str(uid)
    hit = _cached(key)
    if hit is not None:
        return hit
    try:
        from . import known

        m = known.member("group:" + str(gid), str(uid))
        if m.get("name"):
            return _put(key, str(m["name"]))
    except Exception as e:  # noqa: BLE001
        logger.debug("查群成员名单失败: {}", e)
    info = await _call(bot, "get_group_member_info", group_id=int(gid), user_id=int(uid),
                       no_cache=False)
    name = str(info.get("card") or info.get("nickname") or "")
    if not name:
        name = await friend_name(bot, uid)
    return _put(key, name or str(uid))


def forget(prefix: str | None = None) -> None:
    """清缓存；prefix 传 'u:' / 'g:' 可只清一类。"""
    if prefix is None:
        _cache.clear()
        return
    for k in [k for k in _cache if k.startswith(prefix)]:
        _cache.pop(k, None)
