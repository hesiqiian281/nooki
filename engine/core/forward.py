"""读取 QQ 合并转发（聊天记录）。

用户转发一段聊天记录时，协议端**只给一个 id**（`[forward:id=xxx]`），
内容得再调 `get_forward_msg` 去取。以前不取，所以机器人只能说
「我只看到一行字」—— 它确实只收到一个 id。

这里负责：找出消息里（含被引用那条）的转发 id → 取回节点 → 拍平成可读文本。

**嵌套转发也会展开**（2026-09-12）：QQ 的聊天记录里可以再套一层聊天记录，
以前只显示 `[嵌套转发]`，等于里面的内容读不到（用户问「嵌套多层就读不了？」）。
现在递归取，但有三层限制：最多钻 `MAX_DEPTH` 层、一次最多展开 `MAX_NESTED` 条、
每层最多显示 `NESTED_SHOW` 条 —— 防止被人用套娃把机器人和 token 拖死。

用法：
    from core import forward
    text = await forward.expand_event(bot, event)   # 没有转发就返回 ""
"""

from datetime import datetime

from nonebot.log import logger

from . import files

# 各家协议端放 id 的字段名不一样，都试一遍
_ID_KEYS = ("id", "message_id", "resid", "file")
_FORWARD_TYPES = ("forward", "node")

MAX_MSGS = 200
MAX_CHARS = 6000
MAX_DEPTH = 3            # 嵌套转发最多往里钻几层
MAX_NESTED = 20          # 一次最多展开多少条嵌套转发（总预算）
NESTED_SHOW = 40         # 每层最多显示几条


def find_ids(segments) -> list:
    """从消息段里找出所有转发记录 id。"""
    out = []
    for seg in files.as_segments(segments):
        if getattr(seg, "type", None) not in _FORWARD_TYPES:
            continue
        data = getattr(seg, "data", None) or {}
        for k in _ID_KEYS:
            v = data.get(k)
            if v:
                out.append(str(v))
                break
    return out


def _seg_to_text(seg) -> str:
    kind = getattr(seg, "type", None)
    data = getattr(seg, "data", None) or {}
    if kind == "text":
        return str(data.get("text") or "")
    if kind == "image":
        return "[图片]"
    if kind == "face":
        return "[表情]"
    if kind == "record":
        return "[语音]"
    if kind == "video":
        return "[视频；当前无法读取画面和声音]"
    if kind == "file":
        return "[文件 " + str(data.get("name") or "") + "]"
    if kind == "at":
        qq = str(data.get("qq") or "")
        return "@全体成员" if qq == "all" else ("@" + qq)
    if kind in _FORWARD_TYPES:
        return "[嵌套转发]"
    return "[" + str(kind) + "]"


def segments_to_text(raw) -> str:
    # content 直接是字符串的情况（有些协议端就这么给）
    if isinstance(raw, str):
        return raw.strip()
    return "".join(_seg_to_text(s) for s in files.as_segments(raw)).strip()


def segments_to_images(raw) -> list:
    """把 content 里的 image 段挑出来（转发记录里的图要自己下载才能看）。"""
    if isinstance(raw, str):
        return []
    return [dict(getattr(s, "data", None) or {})
            for s in files.as_segments(raw) if getattr(s, "type", None) == "image"]


def _extract(raw) -> list:
    """把 get_forward_msg 的返回归一化成 [{name, text, images, forwards}]。

    各家格式有出入（外面可能包一层 data、列表键可能叫 messages/message、
    正文可能叫 content/message、还可能直接是字符串），这里都兜住 ——
    宁可多试几种，也别因为字段名不同就读不出来。
    """
    if isinstance(raw, list):
        msgs = raw
    elif isinstance(raw, dict):
        msgs = raw.get("messages") or raw.get("message")
        if msgs is None and isinstance(raw.get("data"), (dict, list)):
            return _extract(raw["data"])          # 外面还包了一层 data
        msgs = msgs or []
    else:
        msgs = []
    if isinstance(msgs, dict):
        msgs = [msgs]
    out = []
    for m in msgs:
        d = m.get("data") if isinstance(m, dict) and isinstance(m.get("data"), dict) else m
        if not isinstance(d, dict):
            continue
        sender = d.get("sender") if isinstance(d.get("sender"), dict) else {}
        name = (d.get("nickname") or sender.get("card") or sender.get("nickname")
                or d.get("user_id") or sender.get("user_id") or "?")
        content = d.get("content")
        if content is None:
            content = d.get("message") or []
        out.append({
            "name": str(name),
            "text": segments_to_text(content),
            "images": segments_to_images(content),
            "forwards": find_ids(content),      # 里面还套着转发的话，id 在这
        })
    return out


def render_nested(nodes: list, depth: int) -> str:
    """嵌套转发怎么显示：缩进 + 竖线，跟外面那层的消息区分开。"""
    pad = "\u3000" * depth                    # 全角空格缩进
    out = [pad + "┌ 这里面还套了一段转发（" + str(len(nodes)) + " 条）"]
    shown = 0
    for n in nodes:
        t = (n.get("text") or "").replace("\n", " ").strip()
        if not t:
            continue
        if shown >= NESTED_SHOW:
            out.append(pad + "│ …（还有 " + str(len(nodes) - shown) + " 条）")
            break
        out.append(pad + "│ " + str(n.get("name", "?")) + "：" + t)
        shown += 1
    out.append(pad + "└")
    return "\n".join(out)


async def _expand_nested(bot, nodes: list, depth: int, seen: set) -> list:
    """把节点里的嵌套转发展开，就地拼进那一条的文本里。

    - `seen` 防套娃（同一条转发重复出现、甚至自己引用自己）
    - 展开出来的图也并进这一条，后面 collect_images 才拿得到
    """
    if depth >= MAX_DEPTH:
        return nodes
    for n in nodes:
        subs = [x for x in (n.get("forwards") or []) if x and x not in seen]
        if not subs:
            continue
        chunks = []
        for fid in subs[:2]:
            if len(seen) >= MAX_NESTED:
                logger.info("嵌套转发太多，剩下的不展开了（上限 {}）", MAX_NESTED)
                break
            seen.add(fid)
            got = await fetch(bot, fid, depth + 1, seen)
            if got:
                logger.info("展开嵌套转发（第 {} 层）：{} 条", depth + 1, len(got))
                chunks.append(render_nested(got, depth + 1))
                for g in got:
                    n.setdefault("images", []).extend(g.get("images") or [])
        if chunks:
            n["text"] = ((n.get("text") or "") + "\n" + "\n".join(chunks)).strip()
    return nodes


async def fetch(bot, forward_id: str, depth: int = 0, seen: set | None = None) -> list:
    """取一条合并转发的内容（嵌套的也会展开）。返回 [{name, text, images, forwards}]。"""
    seen = seen if seen is not None else set()
    last = None
    for params in ({"message_id": forward_id}, {"id": forward_id}):
        try:
            raw = await bot.call_api("get_forward_msg", **params)
        except Exception as e:  # noqa: BLE001
            last = e
            continue
        nodes = _extract(raw)
        if nodes:
            return await _expand_nested(bot, nodes, depth, seen)
        # 接口通了但解析不出东西：把原始返回记下来，方便对着协议端调
        logger.warning("get_forward_msg 返回了但解析不出内容，原始返回: {}", str(raw)[:400])
    if last is not None:
        logger.warning("get_forward_msg 失败: {}", last)
    return []


def collect_images(nodes: list, limit: int = 4) -> list:
    """把各条消息里的图片段摊平（给视觉模型用）。"""
    out = []
    for n in nodes:
        for img in n.get("images") or []:
            if len(out) >= limit:
                return out
            out.append(img)
    return out


async def save_images(segs: list, prefix: str = "forward", limit: int = 60) -> list:
    """把转发记录里的图片落到 data/inbox/，返回落盘路径。

    转发里的图协议端只给 url，模型看完就没了；落盘之后「问DSH」也能直接读这些文件，
    也方便按标签整理进表情包图库。
    """
    from . import images

    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    saved = []
    for i, seg in enumerate(list(segs)[:limit], 1):
        try:
            url = await images.segment_to_data_url(seg)
            path = files.save_data_url(url, "%s_%s_%02d.jpg" % (prefix, stamp, i))
            if path:
                saved.append(str(path))
        except Exception as e:  # noqa: BLE001
            logger.warning("转发图片落盘失败: {}", e)
    if saved:
        logger.info("转发记录里的 {} 张图已落盘: {}", len(saved), saved[0])
    return saved


def render(nodes: list, max_msgs: int = MAX_MSGS, max_chars: int = MAX_CHARS) -> str:
    """拍成「昵称: 内容」的多行文本。"""
    lines = []
    for n in nodes[:max_msgs]:
        t = (n.get("text") or "").rstrip()
        if not t:
            continue
        # 嵌套展开出来的内容自带换行和缩进，就别压成一行了
        lines.append(n.get("name", "?") + "：" + t)
    if len(nodes) > max_msgs:
        lines.append("…（还有 " + str(len(nodes) - max_msgs) + " 条没展示）")
    text = "\n".join(lines)
    if len(text) > max_chars:
        text = text[:max_chars] + "\n…（内容太长，后面截断了）"
    return text


async def _collect_ids(bot, event) -> list:
    """这条消息（含被引用那条）里的转发 id。"""
    ids = find_ids(getattr(event, "message", None))
    if not ids:
        reply = getattr(event, "reply", None)
        mid = getattr(reply, "message_id", None) if reply is not None else None
        if mid:
            try:
                info = dict(await bot.call_api("get_msg", message_id=mid) or {})
                ids = find_ids(info.get("message"))
            except Exception as e:  # noqa: BLE001
                logger.debug("查引用消息里的转发失败: {}", e)
    return ids


async def collect_ids(bot, event) -> list:
    """公开给统一路由器的轻量预解析入口。"""
    return await _collect_ids(bot, event)


async def read_event(bot, event, max_msgs: int = MAX_MSGS, max_chars: int = MAX_CHARS,
                     ids: list | None = None) -> dict:
    """读转发记录：返回 {"text": 文本, "images": [image 段], "count": 条数}。

    没有转发就返回空 text。
    """
    ids = ids if ids is not None else await _collect_ids(bot, event)
    if not ids:
        return {"text": "", "images": [], "count": 0, "saved": []}
    blocks, images, count = [], [], 0
    seen: set = set()
    for fid in ids[:3]:                       # 一次最多展开 3 条转发
        seen.add(fid)
        nodes = await fetch(bot, fid, 0, seen)
        if not nodes:
            continue
        logger.info("展开转发记录 {}：{} 条，其中图片 {} 张",
                    fid, len(nodes), sum(len(n.get("images") or []) for n in nodes))
        count += len(nodes)
        images += collect_images(nodes, 99)
        blocks.append(render(nodes, max_msgs, max_chars))
    # 图落盘：文件名带转发 id，重复展开同一条会覆盖，不会越存越多
    saved = await save_images(images, prefix="fwd_" + str(ids[0])[-10:])
    return {"text": "\n\n".join(b for b in blocks if b), "images": images,
            "count": count, "saved": saved}


async def expand_event(bot, event, max_msgs: int = MAX_MSGS, max_chars: int = MAX_CHARS) -> str:
    """只要文本（聊天兜底用）。"""
    return (await read_event(bot, event, max_msgs, max_chars))["text"]
