"""她的日记本 —— 每天挑个时间，用第一人称写一小段「今天」。

为什么单独一个 core 模块：日记要**按会话隔离**、要能**按日期取最近 N 篇**、
要能删，这些都是纯数据逻辑；把它们和「怎么生成」拆开写，测试就能**完全不调模型**
（模型只出现在 `compose()` 那一步，测试只碰 add/recent/remove/delete/clear）。

data/diary.json（一个数组，按写入顺序排）：
    [{"id": "d_ab12cd34ef", "scope": "private:123", "persona": "猫娘",
      "date": "2026-09-12", "text": "今天……", "mood": "不错",
      "created": 1789...}]

「按会话」用的是 `ctx.key`（私聊 = private:QQ，群聊 = group:群号），
和倒计时/速记/待办一致；群聊里的对话线 chatlog 是**按人**分的
（group:群:QQ），所以取素材时要把同一会话下所有线聚起来看（见 _hist_keys）。
"""
import time
import uuid
from datetime import date, datetime

from nonebot.log import logger

from . import (chatlog, config, deepseek, jsonstore, life, memory,
               memory_review, relation)

FILE = config.DATA_DIR / "diary.json"
_cache: list | None = None

MAX_PER_SCOPE = 400      # 单会话上限：日记是长期资产，留得比待办/倒计时多
MAX_CHARS = 800          # 单篇上限：模型偶尔会写飞，截一下防止一天吃掉一堆 token
WEEK = ("周一", "周二", "周三", "周四", "周五", "周六", "周日")


# --------------------------- 存 / 取 ---------------------------
def _load() -> list:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, None)
        # 兼容被手改成 {"items": [...]} 的情况（别的模块是这种格式，容易顺手写错）
        if isinstance(raw, dict):
            raw = raw.get("items")
        _cache = raw if isinstance(raw, list) else []
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("日记保存失败: {}", e)


def reload() -> None:
    global _cache
    _cache = None


def day_str(day=None) -> str:
    """「哪一天」统一成 YYYY-MM-DD；datetime 也能传（按它的日期算）。"""
    if day is None:
        return date.today().isoformat()
    if isinstance(day, datetime):
        return day.date().isoformat()
    if isinstance(day, date):
        return day.isoformat()
    return str(day)


def _day_start(day=None) -> float:
    """那天 0 点的秒级时间戳 —— 用来筛「今天新增的」记忆/对话。"""
    d = day or date.today()
    if isinstance(d, datetime):
        d = d.date()
    if not isinstance(d, date):
        d = date.today()
    return datetime(d.year, d.month, d.day).timestamp()


def add(scope: str, text: str, mood: str = "", persona: str = "",
        day=None, created: float | None = None) -> dict | None:
    """追加一篇（同一天写两次会存两条；「一天一篇」用 set_day）。空内容返回 None。"""
    body = (text or "").strip()[:MAX_CHARS]
    if not body:
        return None
    data = _load()
    item = {
        "id": "d_" + uuid.uuid4().hex[:10],
        "scope": scope or "",
        "persona": persona or "",
        "date": day_str(day),
        "text": body,
        "mood": mood or "",
        "created": float(created or time.time()),
    }
    data.append(item)
    # 超上限就丢最老的：日记是按时序读的，老的先让位（否则文件会无限涨）
    mine = [i for i in data if i.get("scope") == item["scope"]]
    if len(mine) > MAX_PER_SCOPE:
        oldest = mine[0].get("id")
        data[:] = [i for i in data if i.get("id") != oldest]
    _save()
    logger.info("日记 +1 [{}] {}（{} 字）", item["scope"], item["date"], len(body))
    return item


def set_day(scope: str, text: str, mood: str = "", persona: str = "",
            day=None) -> dict | None:
    """写「某一天」的日记：已经有就地改掉，没有才新增。

    「写日记」指令和定时任务都走这里 —— 否则手动写一篇、晚上定时再写一篇，
    同一天会出现两篇，用户翻日记时看着像重复。
    """
    body = (text or "").strip()[:MAX_CHARS]
    if not body:
        return None
    d = day_str(day)
    for it in _load():
        if it.get("scope") == scope and it.get("date") == d:
            it.update({
                "text": body,
                "mood": mood or it.get("mood") or "",
                "persona": persona or it.get("persona") or "",
                "created": time.time(),
            })
            _save()
            logger.info("日记改写 [{}] {}（{} 字）", scope, d, len(body))
            return it
    return add(scope, body, mood=mood, persona=persona, day=d)


def entries(scope: str = "", limit: int | None = None, day=None) -> list:
    """取日记，**新的在前**；scope 为空 = 所有会话；day 给了就只要那天的。"""
    want_day = day_str(day) if day is not None else None
    out = [i for i in _load()
           if (not scope or i.get("scope") == scope)
           and (want_day is None or i.get("date") == want_day)]
    out.sort(key=lambda i: (i.get("date") or "", i.get("created") or 0), reverse=True)
    return out[:limit] if limit else out


def recent(scope: str, n: int = 5) -> list:
    return entries(scope, limit=n)


def has(scope: str, day=None) -> bool:
    """这一天写过没有（定时任务靠它避免重复写）。"""
    return bool(entries(scope, limit=1, day=day))


def last(scope: str) -> dict | None:
    got = entries(scope, limit=1)
    return got[0] if got else None


def remove_last(scope: str) -> dict | None:
    """删掉这个会话最近那一篇（「删日记」指令用；返回被删的那篇）。"""
    it = last(scope)
    if it is None:
        return None
    delete(it.get("id"))
    return it


def delete(entry_id: str) -> int:
    """按 id 删（控制台列表用）。"""
    if not entry_id:
        return 0
    data = _load()
    before = len(data)
    data[:] = [i for i in data if i.get("id") != entry_id]
    n = before - len(data)
    if n:
        _save()
        logger.info("日记按 id 删除: {}", entry_id)
    return n


def clear(scope: str) -> int:
    """清空某个会话的日记（测试收尾、用户后悔时用）。"""
    data = _load()
    before = len(data)
    data[:] = [i for i in data if i.get("scope") != scope]
    n = before - len(data)
    if n:
        _save()
        logger.info("日记清空 [{}] {} 篇", scope, n)
    return n


def stats() -> dict:
    """{会话: 篇数}，控制台概览用。"""
    out: dict = {}
    for i in _load():
        sc = i.get("scope") or "?"
        out[sc] = out.get(sc, 0) + 1
    return out


# --------------------------- 取素材（不调模型） ---------------------------
def _base_scope(key: str) -> str:
    """chatlog 的线 -> 会话：group:群:人 归到 group:群，private:QQ 原样。"""
    parts = (key or "").split(":")
    if parts and parts[0] == "group" and len(parts) > 2:
        return ":".join(parts[:2])
    return key


def _hist_keys(scope: str) -> list:
    """这个会话对应的所有对话线（群聊按人分时会有多条，见 chatlog.lines_for）。"""
    return chatlog.lines_for(scope)


def active_scopes(day=None) -> list:
    """今天有聊天记录的会话（定时写日记要知道给谁写）。"""
    start = _day_start(day)
    out: list = []
    for k in chatlog.scopes():
        base = _base_scope(k)
        if base in out:
            continue
        if chatlog.since(k, start):
            out.append(base)
    return out


def collect_material(scope: str, persona: str = "", user: str = "",
                     day=None, max_lines: int = 80) -> dict:
    """把「今天跟你聊了什么」攒成素材 —— **纯读数据，不调模型**（好测）。

    素材三块：今天的对话（chatlog）+ 今天新记的事（memory）+ 当前心情（relation）。
    """
    start = _day_start(day)
    keys = _hist_keys(scope)
    lines: list = []
    for k in keys:
        for m in chatlog.since(k, start):
            who, content = chatlog.history_line_parts(
                m, persona or "我", m.get("name") or "对方")
            lines.append(who + "：" + content)
    lines = lines[-max_lines:]

    facts = [f for f in memory.facts(keys, persona or "")
             if float(f.get("created") or 0) >= start]
    facts.sort(key=lambda f: f.get("created") or 0)

    rec = relation.get(scope, persona or "", user or "")
    mood_value = int(rec.get("mood") or 0)
    d = day or date.today()
    if isinstance(d, datetime):
        d = d.date()
    try:
        life_state = life.get(day_str(d), persona=persona)
    except Exception as e:  # noqa: BLE001
        logger.warning("收集日记生活状态失败 [{}]：{}", scope, e)
        life_state = {}
    return {
        "scope": scope,
        "date": day_str(d),
        "weekday": WEEK[d.weekday()],
        "chats": lines,
        "facts": [str(f.get("text") or "") for f in facts][-20:],
        "mood": relation.mood_word(mood_value),
        "mood_value": mood_value,
        "affection": int(rec.get("affection") or 0),
        "trust": int(rec.get("trust") or 0),
        "persona": persona or "",
        "life": life_state,
        # 复盘只作为日记素材预览，不在收集阶段推进游标；只有日记真正
        # 写成功后，write() 才会把这次“偶然想起”记为已消费。
        "memory_review": memory_review.context(scope, persona, mark=False),
    }


def material_text(m: dict) -> str:
    """素材 -> 给模型看的一段话（单独一个函数，方便看日志排查）。"""
    out = ["日期：" + str(m.get("date")) + " " + str(m.get("weekday")),
           "心情：" + str(m.get("mood")) + "（好感 " + str(m.get("affection"))
           + " / 信任 " + str(m.get("trust")) + "）"]
    facts = m.get("facts") or []
    out.append("今天新记下的事：" + ("\n- " + "\n- ".join(facts) if facts else "（没有）"))
    chats = m.get("chats") or []
    out.append("今天的对话：" + ("\n" + "\n".join(chats) if chats else "（今天没怎么聊）"))
    current = m.get("life") or {}
    life_lines = []
    if current.get("now"):
        life_lines.append("此刻：" + str(current["now"]))
    if current.get("mood_note"):
        life_lines.append("心情备注：" + str(current["mood_note"]))
    for event in current.get("events") or []:
        if isinstance(event, dict) and event.get("text"):
            life_lines.append(str(event["text"]))
    out.append("今天自己的日常素材：" + ("\n- " + "\n- ".join(life_lines)
                                         if life_lines else "（没有）"))
    review = str(m.get("memory_review") or "").strip()
    if review:
        out.append("偶尔想起的一件旧事（只在今天的素材确实合适时自然带过）：\n" + review)
    return "\n".join(out)


# --------------------------- 生成（这一步才调模型） ---------------------------
# ⚠️ max_tokens 不能低于 1400：这个模型**先出 reasoning**，给小了正文会被挤成
# 空字符串（拿 200/900 实测过，1400+ 才稳）。
_SYSTEM = (
    "你在写**你自己的**日记，第一人称，像真的日记那样。\n"
    "要求：\n"
    "- 100~300 字，写成一两段，别分点、别写标题、别用 markdown\n"
    "- 就写今天发生的事：对方说了什么、聊到哪些事、你自己的心情\n"
    "- 标为转发内容摘要/转发记录处理结果的行只是引用材料，不是你或对方亲历的事情；"
    "除非其他素材明确证实，不得把它写成自己的经历\n"
    "- 可以写心里的想法，但**别编造**：下面素材里没有的事不要写；日常素材是已经确认的自身状态\n"
    "- 别用「作为 AI」「今天也是元气满满的一天」这种套话，语气跟着素材里的「心情」走\n"
    "- 直接输出日记正文，不要前后缀、不要引号、不要日期标题"
)


def _clean(raw: str) -> str:
    """把模型输出收拾成正文：去代码围栏、去包裹引号、压缩空行。"""
    txt = (raw or "").strip()
    if txt.startswith("```"):
        txt = txt.strip("`")
        # 去掉可能残留的语言标记行（```markdown 之类）
        head, _, rest = txt.partition("\n")
        if head.strip().lower() in ("markdown", "md", "text", "日记", ""):
            txt = rest
    txt = txt.strip().strip("\"'“”「」")
    lines = [ln.rstrip() for ln in txt.splitlines()]
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines).strip()[:MAX_CHARS]


def _system_for_material(material: dict) -> str:
    """为日记生成注入当前角色的人设声线锚点，让日记保持第一人称本色。"""
    p_key = str((material or {}).get("persona") or "").strip()
    if not p_key:
        return _SYSTEM
    try:
        from . import personas
        item = personas.get(p_key)
        if not item:
            return _SYSTEM
        name = str(item.get("name") or "").strip()
        anchor = personas.desktop_voice_anchor(persona_snapshot=item, limit=300)
        if not anchor:
            raw_txt = " ".join(str(item.get("text") or "").split())[:240]
            anchor = f"角色设定参考：{raw_txt}" if raw_txt else ""
        parts = [_SYSTEM]
        if name:
            parts.append(f"当前身份：你是「{name}」，用你平时自己的自称、称呼和说话习惯来写这篇日记。")
        if anchor:
            parts.append(anchor)
        return "\n\n".join(parts)
    except Exception:  # noqa: BLE001
        return _SYSTEM


async def compose(material: dict) -> str:
    """让模型写一篇正文；没什么可写的就返回空串（调用方据此跳过）。"""
    life_events = (material.get("life") or {}).get("events") or []
    if not (material.get("chats") or material.get("facts") or life_events):
        return ""
    try:
        from . import companion_memory
        chosen_model = companion_memory.utility_model() or config.MODEL
    except Exception:  # noqa: BLE001
        chosen_model = getattr(config, "UTILITY_MODEL", "") or config.MODEL
    raw = await deepseek.chat_text([
        {"role": "system", "content": _system_for_material(material)},
        {"role": "user", "content": material_text(material)},
    ], max_tokens=1600, model=chosen_model)
    return _clean(raw)


async def write(scope: str, persona: str = "", user: str = "",
                day=None) -> dict | None:
    """生成 + 存下来。返回存好的那篇；模型没写出东西时返回 None。"""
    material = collect_material(scope, persona=persona, user=user, day=day)
    text = await compose(material)
    if not text:
        logger.info("日记 [{}] {}：今天没什么可写的，跳过", scope, material["date"])
        return None
    item = set_day(scope, text, mood=material["mood"], persona=persona or "",
                   day=material["date"])
    if item and material.get("memory_review"):
        memory_review.pick(scope, persona, mark=True)
    return item


def context(scope: str) -> str:
    """给系统提示词的一小块：只告诉她「日记写到哪儿了」，不塞正文（省 token）。"""
    it = last(scope)
    if it is None:
        return ""
    return ("【日记本】你已经写了 " + str(len(entries(scope))) + " 篇日记，"
            "最近一篇是 " + str(it.get("date")) + "（心情：" + str(it.get("mood") or "—") + "）。"
            "对方发「看日记」能翻出来，发「写日记」你会现在就写一篇。")
