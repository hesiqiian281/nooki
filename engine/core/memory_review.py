"""Long-term memory review used by QQ commands, scheduled jobs and the console.

Keep the model-facing consolidation/promotion workflow below the plugin layer so
all three entry points use the same selection and persona-isolation rules.
"""
from __future__ import annotations

import json
import re
import time

from nonebot.log import logger

from . import config, deepseek, jsonstore, memory

# Low-frequency recall is separate from fact consolidation below. Keep the
# existing pick/context/mark_seen contract for chat, diary and proactive use.
FILE = config.DATA_DIR / "memory_review.json"
_cache: dict | None = None

_CONSOLIDATE_SYSTEM = (
    "你在帮一个 QQ 机器人整理它的长期记忆。\n"
    "下面是一堆零散的短事实（每行「序号 日期 内容」）。请按时间把它们**合并成几篇日记**。\n"
    "\n"
    "像写给未来的自己看的那种记录，不是干巴巴的条目罗列：\n"
    "- 同一段时间、同一件事的合成一篇；短事实之间可以自然地连成一段话\n"
    "- 除了「是什么」，尽量带上**什么时候、发生了什么变化、为什么值得记住**\n"
    "  （例：不要只写「他爱喝美式」，写成「那阵子他每天靠美式续命，后来改喝拿铁了」）\n"
    "- **保留所有具体信息**：称呼、数字、时间、地点、偏好、没做完的事\n"
    "- 互相矛盾时以**最新的**为准，别把过时说法也写进去\n"
    "- 每篇 3~8 句话；宁可长一点，也别把信息压没了\n"
    "- 不要客套话、不要「以上」之类的总结、不要标题党\n"
    "\n"
    "输出必须是 JSON 数组，每项：\n"
    "{\"title\": \"时间范围，如 3月上旬\", \"from\": [这条用到的序号...], \"text\": \"整理后的日记\"}\n"
    "只输出 JSON，不要代码围栏、不要解释。"
)

_PROMOTE_SYSTEM = (
    "你在做记忆分层。下面是一个角色扮演人设的**私有记忆**（它对用户说过的 / 用户对它说过的）。\n"
    "\n"
    "把这些内容分成两类：\n"
    "A. **关于真实用户本人的、跨人设都成立的事实** —— 名字/称呼、作息、工作学习、\n"
    "   偏好习惯、正在做的事、重要日期、明确说过的事实。\n"
    "B. 只属于这个角色剧情的东西 —— 角色自己的性格/外貌/口头禅、亲密度好感度、\n"
    "   角色之间的关系、剧情事件、撒娇对话。\n"
    "\n"
    "只输出 A 类，改写成**中立、不带角色口吻**的陈述句（第三人称「他/她」）。\n"
    "不要输出 B 类，也不要复述剧情。\n"
    "\n"
    "输出必须是 JSON 数组，每项 {\"text\": \"一句话的事实\", \"from\": [用到的序号...]}\n"
    "没有 A 类就输出 []。只输出 JSON，不要代码围栏、不要解释。"
)


def _fmt_lines(items: list) -> str:
    lines = []
    for i, f in enumerate(items):
        ts = time.strftime("%m-%d", time.localtime(f.get("created") or 0))
        lines.append("[" + str(i) + "] " + ts + " " + (f.get("text") or ""))
    return "\n".join(lines)


def _parse_groups(raw: str, items: list) -> list:
    """Map model row indexes to real IDs; retain any omitted source facts."""
    txt = (raw or "").strip()
    m = re.search(r"\[.*\]", txt, re.S)
    if not m:
        return []
    try:
        data = json.loads(m.group(0))
    except Exception as e:  # noqa: BLE001
        logger.warning("记忆整理：JSON 解析失败（{}）：{}", e, txt[:200])
        return []
    if not isinstance(data, list):
        return []
    out = []
    for g in data:
        if not isinstance(g, dict) or not (g.get("text") or "").strip():
            continue
        ids, created = [], 0.0
        for i in (g.get("from") or []):
            try:
                f = items[int(i)]
            except Exception:  # noqa: BLE001
                continue
            ids.append(f["id"])
            created = min(created or 1e18, f.get("created") or 1e18)
        if not ids:
            ids = [f["id"] for f in items]
            created = min((f.get("created") or 0) for f in items)
        out.append({"title": g.get("title") or "日记", "text": g["text"],
                    "from": ids, "created": created})
    used = {i for g in out for i in g["from"]}
    leftover = [f["id"] for f in items if f["id"] not in used]
    if leftover and out:
        out[0]["from"] = list(dict.fromkeys(out[0]["from"] + leftover))
    return out


async def consolidate(scope: str, limit: int | None = None, min_items: int = 2,
                      persona: str | None = None) -> dict:
    """Merge old facts within one scope/persona into diary entries."""
    keep = int(config.MEMORY_CONSOLIDATE_KEEP)
    batch = int(limit or config.MEMORY_CONSOLIDATE_BATCH)
    items = memory.pending_consolidation(scope, keep_recent=keep, min_items=min_items,
                                         persona=persona)[:batch]
    if not items:
        logger.info("记忆整理 [{}]：可整理的旧事实不足 {} 条，跳过", scope, min_items)
        return {"removed": 0, "added": 0, "groups": []}
    raw = await deepseek.chat_text([
        {"role": "system", "content": _CONSOLIDATE_SYSTEM},
        {"role": "user", "content": _fmt_lines(items)},
    ], max_tokens=3000)
    groups = _parse_groups(raw, items)
    if not groups:
        logger.warning("记忆整理：模型没给出可用的 JSON，跳过")
        return {"removed": 0, "added": 0, "groups": []}
    layer = persona if persona is not None else ""
    removed = memory.consolidate(scope, groups, persona=layer)
    return {"removed": removed, "added": len(groups) if removed else 0,
            "groups": groups if removed else []}


def _parse_facts(raw: str) -> list:
    txt = (raw or "").strip()
    m = re.search(r"\[.*\]", txt, re.S)
    if not m:
        return []
    try:
        data = json.loads(m.group(0))
    except Exception as e:  # noqa: BLE001
        logger.warning("记忆提升：JSON 解析失败（{}）：{}", e, txt[:200])
        return []
    out = []
    for d in (data if isinstance(data, list) else []):
        if isinstance(d, dict) and (d.get("text") or "").strip():
            out.append(d["text"].strip()[:memory.max_chars("fact")])
        elif isinstance(d, str) and d.strip():
            out.append(d.strip()[:memory.max_chars("fact")])
    return out


async def promote(scope: str, persona: str, min_items: int = 3) -> dict:
    """Promote only neutral user facts from an exact private persona layer."""
    items = [f for f in memory.facts(scope, persona)
             if f.get("scope") == scope and (f.get("persona") or "") == persona
             and f.get("kind", "fact") == "fact" and not f.get("desktop_owner")]
    items = sorted(items, key=lambda f: f.get("created") or 0)[-60:]
    if len(items) < min_items:
        return {"promoted": 0, "kept": len(items)}
    raw = await deepseek.chat_text([
        {"role": "system", "content": _PROMOTE_SYSTEM},
        {"role": "user", "content": _fmt_lines(items)},
    ], max_tokens=2000)
    texts = _parse_facts(raw)
    n = 0
    for text in texts:
        if memory.similar(scope, text, persona="") is not None:
            continue
        memory.add(scope, text, source="promoted", persona="")
        n += 1
    if n:
        logger.info("记忆提升 [{}] 人设「{}」：新增 {} 条共享事实", scope, persona, n)
    return {"promoted": n, "kept": len(items)}


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    if not isinstance(_cache.get("last"), dict):
        _cache["last"] = {}
    return _cache


def _save() -> None:
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:  # noqa: BLE001
        logger.debug("保存记忆复盘状态失败: {}", e)


def reload() -> None:
    global _cache
    _cache = None


def _days() -> float:
    try:
        return max(1.0, float(getattr(config, "MEMORY_REVIEW_DAYS", 7) or 7))
    except (TypeError, ValueError):
        return 7.0


def _cursor_key(scope, persona: str | None) -> str:
    if isinstance(scope, (list, tuple, set, frozenset)):
        base = "|".join(sorted(str(s).strip() for s in scope if str(s).strip()))
    else:
        base = str(scope or "").strip()
    return base + "||" + str(persona or "")


def pick(scope, persona: str | None = None, *, mark: bool = True) -> dict | None:
    """Select one old, low-frequency fact; preview never advances its cursor."""
    key = _cursor_key(scope, persona)
    if not key or not bool(getattr(config, "MEMORY_REVIEW_ENABLED", True)):
        return None
    now = time.time()
    previous = _load()["last"].get(key) or _load()["last"].get(str(scope)) or {}
    if not isinstance(previous, dict):
        previous = {}
    try:
        if now - float(previous.get("at") or 0) < _days() * 86400:
            return None
    except (TypeError, ValueError, OverflowError):
        pass
    seen = str(previous.get("id") or "")
    candidates = []
    try:
        rows = memory.facts(scope, persona)
        for row in rows:
            text = str(row.get("text") or "").strip()
            if (not text or row.get("active", True) is False
                    or row.get("kind") == "diary" or row.get("important")):
                continue
            if str(row.get("id") or "") == seen:
                continue
            try:
                strength = float(row.get("strength") or 0.65)
                confidence = float(row.get("confidence") or 0.72)
                age = max(0.0, (now - float(row.get("updated") or row.get("created") or now))
                          / 86400)
            except (TypeError, ValueError, OverflowError):
                continue
            try:
                min_age = max(0.0, float(getattr(config, "MEMORY_REVIEW_MIN_AGE_DAYS", 14) or 14))
            except (TypeError, ValueError):
                min_age = 14.0
            if age < min_age:
                continue
            score = strength * 0.55 + confidence * 0.35
            score += min(age / 90.0, 0.25)
            candidates.append((score, row))
    except Exception as e:  # noqa: BLE001
        logger.debug("挑选记忆复盘候选失败: {}", e)
        return None
    if not candidates:
        return None
    candidates.sort(key=lambda pair: pair[0], reverse=True)
    row = dict(candidates[0][1])
    if mark:
        mark_seen(scope, persona, str(row.get("id") or ""), now=now)
    return row


def mark_seen(scope, persona: str | None, fact_id: str, *, now: float | None = None) -> None:
    if not fact_id:
        return
    _load()["last"][_cursor_key(scope, persona)] = {
        "id": str(fact_id), "at": now if now is not None else time.time()}
    _save()


def render(row: dict | None) -> str:
    if not row:
        return ""
    text = str(row.get("text") or "").strip()[:300]
    if not text:
        return ""
    return ("【偶然想起的一件旧事】\n" + text
            + "\n只在当前话题合适时自然提一句；别说‘记忆复盘’或做总结，也不要硬把话拽到旧话题。")


def context(scope: str, persona: str | None = None, *, mark: bool = True) -> str:
    return render(pick(scope, persona, mark=mark))


def snapshot() -> dict:
    rows = []
    for scope, row in sorted((_load().get("last") or {}).items()):
        if isinstance(row, dict):
            rows.append({"scope": scope, "id": row.get("id", ""), "at": row.get("at", 0)})
    return {"enabled": bool(getattr(config, "MEMORY_REVIEW_ENABLED", True)),
            "days": _days(),
            "min_age_days": float(getattr(config, "MEMORY_REVIEW_MIN_AGE_DAYS", 14) or 14),
            "last": rows}
