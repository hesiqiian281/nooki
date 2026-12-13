"""回收站：删掉的东西先放这儿，能一键还原。

**为什么要它**：用户的原话是两个需求，其实是一个东西的两面：
① 有人（陌生人）跟她聊过的记录想清掉
② 「大肥鱼测试」**群已经解散了**，但她的记忆/好感/对话记录还留着，
   希望能自己检测出来再删

删数据这件事，**最怕的是删错了找不回来**（尤其"群解散了"这种自动清理 ——
万一是 NapCat 掉线导致的误判，自动删就把数据毁了）。所以：

    **所有删除先进回收站，能原样还原；确认不要了再「彻底删除」。**

支持的几类（按删除入口分）：
    memory    长期记忆（记忆内容页的删除 / 清空）
    relation  养成数值（好感/信任/心情）
    chatlog   对话记录（含按人分的槽）
    known     会话登记（"她认识哪些群/人"）

还原是**原样写回**（直接塞回各自的 JSON），不走 add/append 那套 ——
省得字段被"重新构造"时丢掉（created/hits/source 这些细节都要保真）。
"""
import time

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "trash.json"
MAX_ITEMS = 300          # 最多留多少条（超了丢最老的）
KEEP_DAYS = 30           # 超过这么多天的自动清掉

_cache = None


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {"items": []})
        _cache = raw if isinstance(raw, dict) else {"items": []}
    _cache.setdefault("items", [])
    return _cache


def _save() -> None:
    d = _load()
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, d, indent=1)
    except Exception as e:  # noqa: BLE001
        logger.warning("回收站写不进去: {}", e)


def reload() -> None:
    global _cache
    _cache = None


KIND_LABEL = {"memory": "记忆", "relation": "养成", "chatlog": "对话记录", "known": "会话登记"}


def _is_test(scope: str, note: str = "") -> bool:
    """测试用的假会话不进用户的回收站。

    不挡的话，跑一次 check_all 就往里塞几十条垃圾（真踩到：一次 72 条）。
    抽成函数是为了**测试能临时替换掉它**（测试自己造的就是假会话）。
    """
    return "test_" in str(scope) or "test_" in str(note)


def put(kind: str, payload, *, scope: str = "", note: str = "",
        size: int = 0, now: float | None = None) -> int:
    """扔进回收站。返回条目 id（0 = 没放进，比如 payload 是空的）。"""
    if payload is None:
        return 0
    if isinstance(payload, (list, dict)) and not payload:
        return 0
    if _is_test(scope, note):
        return 0
    d = _load()
    nid = max([int(x.get("id") or 0) for x in d["items"]] or [0]) + 1
    d["items"].append({"id": nid, "at": now if now is not None else time.time(),
                       "kind": kind, "scope": str(scope or ""),
                       "note": str(note or "")[:120], "size": int(size or 0),
                       "payload": payload})
    prune()
    _save()
    logger.info("回收站 +1 [{}] {} {} 条", kind, scope or "-", size or "")
    return nid


def prune(now: float | None = None) -> int:
    """按时间和条数裁剪（在 put 里自动调）。"""
    now = now if now is not None else time.time()
    d = _load()
    before = len(d["items"])
    keep = [x for x in d["items"]
            if (now - float(x.get("at") or 0)) <= KEEP_DAYS * 86400]
    if len(keep) > MAX_ITEMS:
        keep = keep[-MAX_ITEMS:]
    d["items"] = keep
    return before - len(keep)


def items(kind: str = "", scope: str = "") -> list:
    out = [x for x in _load()["items"]
           if (not kind or x.get("kind") == kind) and (not scope or x.get("scope") == scope)]
    return sorted(out, key=lambda x: int(x.get("id") or 0), reverse=True)


def get(item_id: int) -> dict:
    for x in _load()["items"]:
        if int(x.get("id") or 0) == int(item_id):
            return x
    return {}


def purge(item_id: int) -> bool:
    """彻底删除（不可恢复）。"""
    d = _load()
    n = len(d["items"])
    d["items"] = [x for x in d["items"] if int(x.get("id") or 0) != int(item_id)]
    if len(d["items"]) != n:
        _save()
        return True
    return False


def empty() -> int:
    d = _load()
    n = len(d["items"])
    d["items"] = []
    if n:
        _save()
    return n


def restore(item_id: int) -> tuple:
    """还原一条。返回 (成功?, 给人看的话)。"""
    it = get(item_id)
    if not it:
        return False, "回收站里没有这条"
    kind = str(it.get("kind") or "")
    scope = str(it.get("scope") or "")
    payload = it.get("payload")
    try:
        if kind == "memory":
            from . import memory

            with jsonstore.lock_for(memory.FILE):
                data = memory._load()
                have = {f.get("id") for f in data["facts"]}
                n = 0
                for f in (payload or []):
                    if f.get("id") not in have:
                        data["facts"].append(f)
                        n += 1
                memory._save()
            msg = "记忆还原 " + str(n) + " 条"
        elif kind == "relation":
            from . import relation

            data = relation._load()
            have = {relation.key_of(r.get("conv") or "", r.get("persona") or "", r.get("user") or "")
                    for r in data["records"]}
            n = 0
            for r in (payload or []):
                k = relation.key_of(r.get("conv") or "", r.get("persona") or "", r.get("user") or "")
                if k not in have:
                    data["records"].append(r)
                    n += 1
            relation._save()
            msg = "养成数值还原 " + str(n) + " 组"
        elif kind == "chatlog":
            from . import chatlog

            data = chatlog._load()
            n = 0
            for sc, slot in (payload or {}).items():
                if sc not in data:
                    data[sc] = slot
                    n += 1
                    continue
                # ⚠️ 会话**还在**、只是 messages 空了（"清空记忆"就是这样：槽位不删）
                #    —— 原来这里直接跳过，于是"还原成功"但一条都没回来（实测 n=0）。
                #    现在改成**合并**：只补缺的（按 ts+内容 去重），按时间排好。
                cur = data[sc]
                have = {(m.get("ts"), m.get("content")) for m in (cur.get("messages") or [])}
                add = [m for m in (slot.get("messages") or [])
                       if (m.get("ts"), m.get("content")) not in have]
                if add:
                    cur["messages"] = sorted(list(cur.get("messages") or []) + add,
                                             key=lambda m: float(m.get("ts") or 0))
                    n += 1
                if not (cur.get("summary") or "") and (slot.get("summary") or ""):
                    cur["summary"] = slot["summary"]
            chatlog._save()
            msg = "对话记录还原 " + str(n) + " 个会话"
        elif kind == "known":
            from . import known

            n = known.restore_records(payload)
            msg = "会话登记还原 " + str(n) + " 个"
        else:
            return False, "不认识的类型：" + kind
    except Exception as e:  # noqa: BLE001
        logger.warning("回收站还原失败（#{}）: {}", item_id, e)
        return False, "还原失败：" + str(e)[:80]
    purge(item_id)
    logger.info("回收站还原 #{} [{}] {}", item_id, kind, scope)
    return True, msg + "（" + (scope or "-") + "）"


def stats() -> dict:
    its = _load()["items"]
    by_kind = {}
    for x in its:
        by_kind[x.get("kind")] = by_kind.get(x.get("kind"), 0) + 1
    return {"total": len(its), "by_kind": by_kind,
            "keep_days": KEEP_DAYS, "max": MAX_ITEMS}
