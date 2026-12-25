"""长期记忆：把值得记住的事存下来，下次聊天自动带上。

存成 data/memory.json。**两种条目**（对应业界说的「语义记忆 / 情景记忆」）：

    {"id": "m_xxx", "scope": "private:2810690754", "kind": "fact",
     "text": "他叫鹤肆迁", "tags": ["称呼"],
     "created": 1789..., "updated": 1789..., "hits": 3, "source": "manual" | "auto"}

    kind="fact"   一句话的事实（默认，短，便于精确检索）
    kind="diary"  日记条目：一段时间里发生的事，**更长**，
                  由 `整理` 把一堆零散事实用 AI 合成（灵感来自 Generative Agents 的 reflection）

作用域（scope）：
- "private:<QQ号>"   只在这个私聊里用
- "group:<群号>"     只在这个群里用
- "group:<群号>:<QQ号>"  群里按人分开时（GROUP_MEMORY_PER_USER）每个人自己的池子
- "global"           哪儿都用（机器人自己的设定 / 手动提上去的）

**四层记忆**（会话在外层当隔离桶，人设在内层；2026-09-11 按业界做法定的）：

    ① 本会话 × 本人设   最具体。角色在这个群/私聊里聊出来的事，只它自己看得到。
    ② 本会话 共享层     persona=""，这个会话里的人设都看得到（关于用户的客观事实）。
    ③ 全局   × 本人设   scope="global" 但限某个角色。
    ④ 全局   共享层     scope="global" 且不限角色 —— 所有群、所有私聊、所有人设都看得到。

读取时按 ①→②→③→④ 合并（相关度接近时更具体的层优先，见 _LAYER_BONUS）。
**写入默认只落 ①/②**：③④ 只能手动（控制台「提到全局」）或显式指令，
绝不让自动记忆自己跨会话 —— 私聊里说的话不该出现在群里。
（业界同款：mem0 的 entity-scoped memory、LangGraph 的命名空间前缀合并、
  SillyTavern 的 Chat→Persona→Character→Global 注入顺序；见
  qq_bot_memory_scoping_research.md。）

和「对话记忆」的区别：对话记忆是最近 N 轮上下文，重启就没；
这里是长期记忆，重启、清空对话都还在，只有明确「忘记」才删。
"""
import re
import time
from datetime import datetime
import uuid
from functools import wraps

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "memory.json"
_cache: dict | None = None
_RECALL_STATE: dict = {}
_RECALL_TTL = 30 * 60
# 召回去重状态按「会话 × 人设」分桶，会话一多就一直涨。超了先扔过期的，
# 再按「最久没用」（也就是最早过期的那条）淘汰，不让它无限长大。
_RECALL_MAX_ENTRIES = 256


def _recall_dead(entry, now: float) -> bool:
    """这条召回状态是不是已经过期了（过期就等于没有）。"""
    return (now - float((entry or {}).get("ts") or 0)) > _RECALL_TTL


def _recall_prune(now: float | None = None) -> None:
    """清过期 + 收容量。读路径也走这里，不起线程、不碰磁盘。"""
    now = time.time() if now is None else now
    for key in [k for k, v in _RECALL_STATE.items() if _recall_dead(v, now)]:
        _RECALL_STATE.pop(key, None)
    over = len(_RECALL_STATE) - _RECALL_MAX_ENTRIES
    if over > 0:
        # 淘汰看 ts（最后一次用它的时间），不是插入顺序：旧键被重新用过后会变新。
        stale = sorted(_RECALL_STATE,
                       key=lambda k: float((_RECALL_STATE[k] or {}).get("ts") or 0))
        for key in stale[:over]:
            _RECALL_STATE.pop(key, None)


def _recall_live(key: str, now: float | None = None) -> dict:
    """取一条召回状态：过期的读不到，顺手清掉。"""
    now = time.time() if now is None else now
    _recall_prune(now)
    return _RECALL_STATE.get(key) or {}


def _locked_update(fn):
    """Serialize a whole read-modify-write operation on the memory file."""
    @wraps(fn)
    def wrapped(*args, **kwargs):
        with jsonstore.lock_for(FILE):
            return fn(*args, **kwargs)
    return wrapped

_WS = re.compile(r"\s+")

# 单个条目的长度上限：事实短、日记长（都能在 .env 里改）
FACT_MAX_CHARS = 400
DIARY_MAX_CHARS = 2000

# 记忆驱动行为层使用的轻量元数据。旧版 memory.json 没有这些字段，
# 读取时会自动补默认值，不需要迁移或删除旧记忆。
MEMORY_TYPES = ("fact", "preference", "boundary", "event", "task", "relationship", "diary")
MEMORY_TIERS = ("L1_core", "L2_arc", "L3_milestone")
_TYPE_WORDS = {
    "preference": ("喜欢", "爱吃", "爱看", "偏好", "习惯", "想要", "不想"),
    "boundary": ("不要", "别", "讨厌", "不能", "不喜欢", "禁忌", "避开"),
    "event": ("今天", "昨天", "明天", "最近", "正在", "刚刚", "考试", "项目"),
    "task": ("提醒", "记得", "待办", "要做", "截止", "之后问", "下次问"),
    "relationship": ("我们", "关系", "信任", "好感", "喜欢我", "讨厌我"),
}


def infer_type(text: str, kind: str = "fact", tags=None) -> str:
    """从记忆内容保守推断行为类型；手动/模型写入仍可显式覆盖。"""
    if kind == "diary":
        return "diary"
    raw = (text or "").strip()
    tag_text = " ".join(str(x) for x in (tags or []))
    for typ, words in _TYPE_WORDS.items():
        if any(w in raw or w in tag_text for w in words):
            return typ
    return "fact"


def infer_tier(text: str = "", memory_type: str = "fact", kind: str = "fact", *,
               arc_key: str = "", status: str = "") -> str:
    """将条目保守归类为 L1_core（稳定画像） / L2_arc（活跃脉络） / L3_milestone（里程碑）。"""
    if kind == "diary" or memory_type == "diary" or status == "resolved":
        return "L3_milestone"
    if arc_key or memory_type in {"task", "event"}:
        return "L2_arc"
    raw = str(text or "")
    if any(w in raw for w in ("正在开发", "正在做", "在做", "最近在玩", "备考", "推进", "项目", "毕业设计", "这周要", "近期目标")):
        return "L2_arc"
    return "L1_core"


def _ensure_meta(f: dict) -> bool:
    """给旧记忆补行为元数据与 v0.3.0 三层字段，返回是否发生变化。"""
    changed = False
    if not f.get("memory_type"):
        f["memory_type"] = infer_type(f.get("text", ""), f.get("kind", "fact"), f.get("tags"))
        changed = True
    if f.get("tier") not in MEMORY_TIERS:
        f["tier"] = infer_tier(
            f.get("text", ""),
            str(f.get("memory_type") or "fact"),
            str(f.get("kind") or "fact"),
            arc_key=str(f.get("arc_key") or ""),
            status=str(f.get("status") or ""),
        )
        changed = True
    if "arc_key" not in f or f.get("arc_key") is None:
        f["arc_key"] = ""
        changed = True
    if f.get("status") not in {"active", "paused", "resolved"}:
        f["status"] = "resolved" if f.get("tier") == "L3_milestone" else "active"
        changed = True
    if "follow_up_due" not in f:
        f["follow_up_due"] = None
        changed = True
    if "confidence" not in f:
        f["confidence"] = {
            "confirmed": 0.95, "manual": 0.95, "accepted": 0.82,
            "reported": 0.60,
        }.get(str(f.get("evidence") or _evidence_for(f.get("source"))), 0.72)
        changed = True
    if "evidence" not in f:
        f["evidence"] = _evidence_for(f.get("source"))
        changed = True
    if "strength" not in f:
        f["strength"] = 1.0 if f.get("important") else 0.65
        changed = True
    if "last_used" not in f:
        f["last_used"] = f.get("updated") or f.get("created") or time.time()
        changed = True
    if "expires_at" not in f:
        f["expires_at"] = None
        changed = True
    return changed


def _evidence_for(source: str | None) -> str:
    """把旧的 source 映射成稳定的证据等级。"""
    value = str(source or "").strip().lower()
    if value in {"manual", "confirmed"}:
        return "confirmed"
    if value in {"promoted", "accepted", "consolidated"}:
        return "accepted"
    return "reported"


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
        _cache.setdefault("facts", [])
        changed = False
        for fact in _cache["facts"]:
            if isinstance(fact, dict):
                changed = _ensure_meta(fact) or changed
        # 只在首次加载旧格式时回写一次，后续读取不产生额外磁盘写入。
        if changed:
            try:
                config.DATA_DIR.mkdir(parents=True, exist_ok=True)
                jsonstore.dump(FILE, _cache, indent=2)
            except Exception as e:
                logger.debug("长期记忆元数据补全失败: {}", e)
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:
        logger.warning("长期记忆保存失败: {}", e)


def _norm(text: str) -> str:
    return _WS.sub("", (text or "").strip().lower())


def _grams(text: str) -> set:
    """中文按 2 字滑窗，英文数字按词，用来做粗略的相关度匹配。"""
    s = _WS.sub("", text or "")
    out = {s[i:i + 2] for i in range(max(0, len(s) - 1))}
    out.update(w.lower() for w in re.findall(r"[A-Za-z0-9_]{2,}", text or ""))
    return out


def _jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / float(len(a | b))


# 近乎同一件事的两种说法，超过这个相似度就当是「改口」而不是「新事实」
NEAR_DUP = 0.72
MIN_LEN_FOR_MERGE = 6


def _similar_existing(data: dict, scope: str, clean: str, persona: str | None = None):
    """在本作用域（且同一人设层）里找一条和 clean 说的几乎是同一件事的旧记忆。"""
    if len(clean) < MIN_LEN_FOR_MERGE:
        return None
    g = _grams(clean)
    best, best_score = None, 0.0
    for f in data["facts"]:
        if f.get("scope") != scope:
            continue
        if f.get("active", True) is False:
            continue
        if persona is not None and (f.get("persona") or "") != persona:
            continue
        score = _jaccard(g, _grams(f.get("text")))
        if score > best_score:
            best, best_score = f, score
    return best if best is not None and best_score >= NEAR_DUP else None


_POLARITY = (
    ("不喜欢", "喜欢"), ("讨厌", "喜欢"), ("不要", "要"),
    ("不会", "会"), ("不是", "是"), ("不能", "能"),
)


def _polarity(text: str) -> tuple[str, set]:
    """取出简单的正负表达和主题片段，用于拦截明显的新旧冲突。"""
    raw = text or ""
    negative = any(a in raw for a, _ in _POLARITY)
    # Negative phrases contain the positive word (for example, "不喜欢"
    # contains "喜欢"). Remove negative phrases before checking positives.
    stripped = raw
    for a, _ in _POLARITY:
        stripped = stripped.replace(a, "")
    positive = any(b in stripped for _, b in _POLARITY)
    marker = ""
    for a, b in _POLARITY:
        if a in raw:
            marker = a
            break
        if b in raw:
            marker = b
            break
    topic = raw.replace(marker, "") if marker else raw
    topic = topic.replace("现在", "").replace("以前", "").replace("原来", "")
    return ("negative" if negative and not positive else
            "positive" if positive and not negative else "mixed"), _grams(topic)


def _conflicting_existing(data: dict, scope: str, clean: str, persona: str):
    """只处理证据很强的极性冲突，不擅自合并两个不同偏好。"""
    new_pol, new_topic = _polarity(clean)
    if new_pol not in ("negative", "positive") or len(new_topic) < 2:
        return None
    best, best_score = None, 0.0
    for f in data["facts"]:
        if f.get("scope") != scope or f.get("active", True) is False:
            continue
        if (f.get("persona") or "") != (persona or ""):
            continue
        if f.get("memory_type") not in ("preference", "boundary", "fact"):
            continue
        old_pol, old_topic = _polarity(f.get("text", ""))
        if old_pol == new_pol or old_pol not in ("negative", "positive"):
            continue
        score = _jaccard(new_topic, old_topic)
        if score > best_score:
            best, best_score = f, score
    return best if best is not None and best_score >= 0.30 else None


def _scope_set(scope) -> set | None:
    """把 scope 归一成集合；空集合/空串 = 不限作用域。

    scope 可以是单个字符串，也可以是**列表**（读的时候同时看自己的池子 + 群公共池）。
    """
    if isinstance(scope, (list, tuple, set, frozenset)):
        want = {str(s) for s in scope if s}
        if any(s.startswith("desktop:local-user") for s in want):
            want.add("desktop:local-user:shared")
        return want or None
    if scope and str(scope).startswith("desktop:local-user"):
        return {str(scope), "desktop:local-user:shared"}
    return {str(scope)} if scope else None


def _persona_keys(persona) -> set[str] | None:
    if persona is None:
        return None
    if isinstance(persona, (list, tuple, set, frozenset)):
        return {str(key) for key in persona if key}
    return {str(persona)} if persona else set()


def _recall_key(scopes, persona) -> str:
    keys = _persona_keys(persona)
    return "|".join(sorted(scopes or set())) + "|" + "|".join(sorted(keys or set()))


def facts(scope="", persona: str | None = None) -> list:
    """取某个作用域的事实（含 global）。

    scope 为空则不限作用域；也可以传列表，比如群里按人记的时候
    同时取 `["group:群:人", "group:群"]`（自己的 + 群公共的）。

    persona 参数控制**人设分层**（2026-09-11 加）：
    - `None`  = 不过滤，全部返回（控制台、导出用）
    - `""`    = 只要**共享层**（所有人设都能看到的那些）
    - `"猫娘"` = 共享层 + 猫娘自己的私有层

    分层的意思：人设日常聊出来的东西默认只属于那个人设（越聊越丰满），
    只有「关于真实用户本人的、跨人设都成立」的事实才提升到共享层（`persona=""`）。
    """
    allf = _load()["facts"]
    want = _scope_set(scope)
    persona_keys = _persona_keys(persona)
    out = []
    for f in allf:
        if f.get("active", True) is False:
            continue
        sc = f.get("scope") or ""
        if want is not None and sc not in want and sc != "global":
            continue
        if persona_keys is not None:
            p = f.get("persona") or ""
            if p and p not in persona_keys:
                continue          # 别人设的私有记忆，看不见
        out.append(f)
    # 最后一道闸：只允许读到「要的那几个池子」和 global。
    # 结构上上面的过滤已经保证了，这行是**防跨会话泄漏的断言** —— 万一以后有人
    # 改了过滤条件，这里会立刻告警（而不是静默把别的群/别人的记忆串进来）。
    if want is not None:
        for f in out:
            sc = f.get("scope") or ""
            if sc != "global" and sc not in want:
                logger.warning("记忆越界读取被拦下（不该发生）: scope={} 不在 {}", sc, sorted(want))
    return out


def max_chars(kind: str = "fact") -> int:
    """单条长度上限（fact 短、diary 长），可以在 .env 里调。"""
    if kind == "diary":
        return int(getattr(config, "MEMORY_DIARY_MAX_CHARS", 0) or DIARY_MAX_CHARS)
    return int(getattr(config, "MEMORY_MAX_CHARS", 0) or FACT_MAX_CHARS)


def _recent_assistant_echo(scope: str, text: str) -> bool:
    """自动记忆不要把机器人刚说过的话再次写成用户事实。"""
    try:
        from . import chatlog

        candidate = _norm(text)
        if len(candidate) < MIN_LEN_FOR_MERGE:
            return False
        grams = _grams(text)
        for row in chatlog.recent(scope, limit=5, for_model=False) or []:
            if row.get("role") != "assistant":
                continue
            if row.get("kind") not in (None, "", "text", "reply", "proactive"):
                continue
            if _jaccard(grams, _grams(str(row.get("content") or ""))) >= 0.86:
                return True
    except Exception as e:  # noqa: BLE001
        logger.debug("检查机器人自我复读失败: {}", e)
    return False


@_locked_update
def add(scope: str, text: str, tags=None, source: str = "auto", kind: str = "fact",
        important: bool = False, persona: str = "", memory_type: str | None = None,
        confidence: float | None = None, strength: float | None = None,
        expires_at: float | None = None, evidence: str | None = None):
    """记一条。

    kind="fact"  普通事实（默认），重复/换句话说的会合并
    kind="diary" 日记条目（长），**不做相似度合并** —— 每天的日记本来就像，合了就没了
    """
    clean = (text or "").strip()
    if not clean:
        return None
    clean = clean[:max_chars(kind)]
    if not config.MEMORY_ENABLED:
        return None
    if source in {"auto", "reported", "model"} and _recent_assistant_echo(scope, clean):
        logger.info("长期记忆跳过机器人自我复读 [{}] {}", scope, clean[:40])
        return None
    data = _load()
    same = [f for f in data["facts"]
            if f.get("scope") == scope and f.get("kind", "fact") == kind
            and f.get("active", True) is not False
            and (f.get("persona") or "") == (persona or "")
            and _norm(f.get("text")) == _norm(clean)]
    if same:
        same[0]["updated"] = time.time()
        _save()
        return same[0]
    if kind == "fact":
        # 说的是同一件事、只是换了句话 -> 改那条旧的，别越攒越多
        #（以前只比对「一模一样」，所以「他11点睡」和「他一般晚上11点睡」会并存两条）
        near = _similar_existing(data, scope, clean, persona or "")
        if near is not None:
            if (source != "manual"
                    and (near.get("source") == "manual" or near.get("important"))):
                # 自动抽取可以确认这条记录仍相关，但不能改写手工校正/标重要的原文。
                near["updated"] = time.time()
                _save()
                return near
            logger.info("长期记忆 ~ 合并（原：{}）", (near.get("text") or "")[:30])
            near["text"] = clean
            near["updated"] = time.time()
            if source == "manual":
                near["source"] = "manual"
            _save()
            return near
    memory_type_value = memory_type if memory_type in MEMORY_TYPES else infer_type(clean, kind, tags)
    fact_id = "m_" + uuid.uuid4().hex[:10]
    conflict = _conflicting_existing(data, scope, clean, persona or "")
    if (source != "manual" and conflict is not None
            and (conflict.get("source") == "manual" or conflict.get("important"))):
        # 低优先级自动推断不能让手工/重要事实失效。
        conflict = None
    mine = [f for f in data["facts"] if f.get("scope") == scope
            and f.get("kind", "fact") == kind
            and f.get("active", True) is not False
            and (f.get("persona") or "") == (persona or "")]
    effective_count = len(mine) - (1 if conflict is not None else 0)
    if effective_count >= config.MEMORY_MAX_FACTS:
        evictable = [f for f in mine if f is not conflict
                     and f.get("source") != "manual" and not f.get("important")]
        if evictable:
            data["facts"].remove(min(evictable, key=lambda f: f.get("updated") or 0))
        elif source != "manual":
            logger.warning("长期记忆已满且现有条目均为手动/重要，跳过新自动记忆 [{}]", scope)
            return None
    if conflict is not None:
        conflict["active"] = False
        conflict["superseded_by"] = fact_id
        conflict["superseded_at"] = time.time()
        logger.info("长期记忆冲突：{} 被新记忆替代", (conflict.get("text") or "")[:40])
    fact = {
        "id": fact_id,
        "scope": scope,
        "kind": kind,
        "text": clean,
        "tags": [str(t)[:16] for t in (tags or [])][:5],
        "created": time.time(),
        "updated": time.time(),
        "hits": 0,
        "source": source,
        "important": bool(important),
        "persona": (persona or ""),      # "" = 共享层（所有人设都看得到）
        "memory_type": memory_type_value,
        "confidence": max(0.0, min(1.0, float(
            confidence if confidence is not None else {
                "confirmed": 0.95, "manual": 0.95, "accepted": 0.82,
                "reported": 0.60,
            }.get(evidence or _evidence_for(source), 0.72)))),
        "evidence": evidence if evidence in {"confirmed", "accepted", "reported"}
        else _evidence_for(source),
        "strength": max(0.0, min(1.0, float(
            strength if strength is not None else (1.0 if important else 0.65)))),
        "last_used": time.time(),
        "expires_at": expires_at,
        "active": True,
    }
    if conflict is not None:
        fact["supersedes"] = conflict.get("id")
    data["facts"].append(fact)
    _save()
    logger.info("长期记忆 +1 [{}] {} {}", scope, kind, clean[:40])
    return fact


# --------------------------- 整理（把零散事实合成日记）---------------------------
def pending_consolidation(scope: str, keep_recent: int = 12, min_items: int = 10,
                          persona: str | None = None) -> list:
    """挑出「可以拿去做成日记」的旧事实。

    只挑 fact、带 source 记录、按时间正序；最近 keep_recent 条留着不动
    （还在聊的事，先原样留着更准）。
    """
    # facts() 为聊天召回会顺带读 global/共享层；整理是写操作，来源必须
    # 严格限定为当前会话和当前人设层，不能把别层内容概括进私有日记。
    layer = str(persona or "")
    items = [f for f in facts(scope, persona)
             if f.get("scope") == scope and (f.get("persona") or "") == layer
             and f.get("kind", "fact") == "fact" and not f.get("desktop_owner")]
    items.sort(key=lambda f: f.get("created") or 0)
    old = items[:-keep_recent] if keep_recent > 0 else items
    return old if len(old) >= min_items else []


@_locked_update
def consolidate(scope: str, groups: list, *, persona: str = "") -> int:
    """把若干条旧事实替换成日记条目。

    groups: [{"title": "3月上旬", "text": "…长文…", "from": [id, ...]}, ...]
    返回删掉的旧条目数。**旧的 source 会记进 diary 的 sources 字段**，方便追溯。
    """
    if not groups:
        return 0
    data = _load()
    layer = str(persona or "")
    # 只替换本会话、本层的事实；模型输出或并发修改中的陌生 id 不能删掉
    # 别人的记忆，也不能凭空生成一篇没有来源的日记。
    available = {
        f.get("id") for f in data["facts"]
        if f.get("scope") == scope and (f.get("persona") or "") == layer
        and f.get("kind", "fact") == "fact" and f.get("active", True) and not f.get("desktop_owner")
    }
    valid_groups = []
    consumed = set()
    for g in groups:
        if not isinstance(g, dict):
            continue
        ids = list(dict.fromkeys(i for i in (g.get("from") or [])
                                 if i in available and i not in consumed))
        text = str(g.get("text") or "").strip()
        if ids and text:
            valid_groups.append((g, ids, text))
            consumed.update(ids)
    if not consumed:
        return 0
    before = len(data["facts"])
    data["facts"] = [f for f in data["facts"] if f["id"] not in consumed]
    removed = before - len(data["facts"])
    now = time.time()
    for g, ids, text in valid_groups:
        data["facts"].append({
            "id": "m_" + uuid.uuid4().hex[:10],
            "scope": scope,
            "persona": layer,
            "kind": "diary",
            "text": text[:max_chars("diary")],
            "tags": [str(g.get("title") or "日记")[:16]],
            "created": float(g.get("created") or now),
            "updated": now,
            "hits": 0,
            "source": "consolidated",
            "sources": ids[:60],
        })
    _save()
    logger.info("记忆整理 [{}]：{} 条旧事实 -> {} 条日记", scope, removed, len(valid_groups))
    return removed


@_locked_update
def forget(scope: str, keyword: str) -> int:
    """按关键词删（只删本作用域的，global 要显式传 scope='global'）。"""
    kw = _norm(keyword)
    if not kw:
        return 0
    data = _load()
    keep, gone = [], []
    for f in data["facts"]:
        if f.get("scope") == scope and (kw in _norm(f.get("text")) or any(kw in _norm(t) for t in f.get("tags") or [])):
            gone.append(f)
            continue
        keep.append(f)
    # 进回收站（删错了能原样还原；"群解散自动清理"那种更需要它兜底）
    if gone:
        from . import trash

        trash.put("memory", gone, scope=scope, size=len(gone), note="按关键词删除：" + str(keyword)[:40])
    removed = len(gone)
    data["facts"] = keep
    if removed:
        _save()
        logger.info("长期记忆 -{} [{}] {}", removed, scope, keyword[:30])
    return removed


@_locked_update
def clear(scope: str) -> int:
    data = _load()
    before = len(data["facts"])
    gone = [f for f in data["facts"] if f.get("scope") == scope]
    if gone:
        from . import trash

        trash.put("memory", gone, scope=scope, size=len(gone), note="清空这个会话的记忆")
    data["facts"] = [f for f in data["facts"] if f.get("scope") != scope]
    n = before - len(data["facts"])
    if n:
        _save()
    return n


@_locked_update
def delete(fact_id: str) -> int:
    """按 id 删一条（控制台「记忆内容」页的删除按钮用）。

    以前控制台直接摸 _load()/_save() 私有函数，改内部实现就会炸，补个公开入口。
    """
    if not fact_id:
        return 0
    data = _load()
    before = len(data["facts"])
    data["facts"] = [f for f in data["facts"] if f.get("id") != fact_id]
    n = before - len(data["facts"])
    if n:
        _save()
        logger.info("长期记忆按 id 删除: {}", fact_id)
    return n


@_locked_update
def update(fact_id: str, text: str | None = None, tags=None) -> dict | None:
    """按 id 改一条（控制台直接手改记忆用）。

    改完 updated 会刷新，但 created 保留 —— 「日记」里要看到它最初是什么时候记下的。
    """
    if not fact_id:
        return None
    data = _load()
    for f in data["facts"]:
        if f.get("id") != fact_id:
            continue
        if text is not None:
            clean = (text or "").strip()[:max_chars(f.get("kind", "fact"))]
            if not clean:
                return None
            f["text"] = clean
        if tags is not None:
            f["tags"] = [str(t)[:16] for t in tags][:5]
        if text is not None:
            f["memory_type"] = infer_type(f.get("text", ""), f.get("kind", "fact"), f.get("tags"))
            f["confidence"] = max(float(f.get("confidence", 0.72)), 0.9)
            f["strength"] = max(float(f.get("strength", 0.65)), 0.8)
            f["review_status"] = "confirmed"
            f["reviewed_at"] = time.time()
        f["updated"] = time.time()
        f["source"] = "manual"      # 手动改过的就标成手动，别再显示「自动」
        _save()
        logger.info("长期记忆已修改 [{}] {}", f.get("scope"), f["text"][:40])
        return f
    return None


def review_queue(*, limit: int = 100) -> list[dict]:
    """Return active, unresolved low-confidence or superseding memory facts."""
    rows = []
    for fact in _load().get("facts", []):
        if not isinstance(fact, dict) or fact.get("active", True) is False:
            continue
        if fact.get("review_status") in {"confirmed", "dismissed"}:
            continue
        if fact.get("source") == "manual":
            continue
        try:
            confidence = float(fact.get("confidence", 0.72))
        except (TypeError, ValueError):
            confidence = 0.0
        evidence = str(fact.get("evidence") or _evidence_for(fact.get("source")))
        if evidence != "reported" and confidence > 0.66 and not fact.get("supersedes"):
            continue
        rows.append(fact)
    rows.sort(key=lambda x: (float(x.get("updated") or x.get("created") or 0),
                             float(x.get("confidence") or 0)))
    return [dict(x) for x in rows[-max(1, min(int(limit or 100), 500)):]][::-1]


@_locked_update
def review_fact(fact_id: str, action: str) -> dict | None:
    """Confirm or dismiss a queued fact without changing its scope or owner."""
    if action not in {"confirm", "dismiss"}:
        raise ValueError("复核操作只能是 confirm 或 dismiss")
    for fact in _load().get("facts", []):
        if not isinstance(fact, dict) or str(fact.get("id") or "") != str(fact_id or ""):
            continue
        fact["review_status"] = "confirmed" if action == "confirm" else "dismissed"
        fact["reviewed_at"] = time.time()
        if action == "confirm":
            fact["evidence"] = "accepted"
            fact["confidence"] = max(0.82, float(fact.get("confidence") or 0))
        _save()
        return dict(fact)
    return None


@_locked_update
def correct(scope: str, keyword: str, new_text: str, source: str = "auto",
            persona: str = "") -> dict | None:
    """更正一条：按关键词找旧的，把内容换成新的（保留 created，像日记上的修订）。

    这是「改口」的正路：用户说「我现在不喝美式了，改喝拿铁」时，
    模型写 [更正: 美式 => 他改喝拿铁了]，这里把旧那条就地改掉，而不是再存一条。
    找不到能对上的旧条目就当成新事实记下来。
    """
    new = (new_text or "").strip()[:max_chars("fact")]
    if not new:
        return None
    kw = _norm(keyword)
    data = _load()
    best, best_score = None, 0.0
    if kw:
        g = _grams(kw)
        for f in data["facts"]:
            if f.get("scope") != scope:
                continue
            if (f.get("persona") or "") != (persona or ""):
                continue          # 只在本层内更正，别改到别的人设头上
            score = _jaccard(g, _grams(f.get("text")))
            if kw and kw in _norm(f.get("text")):      # 关键词原样出现，权重给满
                score = 1.0
            if score > best_score:
                best, best_score = f, score
    if best is not None and best_score >= 0.25:
        logger.info("长期记忆 更正（{} -> {}）", (best.get("text") or "")[:24], new[:24])
        best["text"] = new
        best["updated"] = time.time()
        best["source"] = source
        _save()
        return best
    logger.info("更正时没找到对应的旧记忆，当成新事实记下")
    return add(scope, new, source=source, persona=persona)


@_locked_update
def set_important(fact_id: str, on: bool = True) -> dict | None:
    """标一条为「重要」——重要的事实**每次都注入**，不管这次聊的是什么。

    为什么要这个：名字、称呼这类是「地基」，纯靠相关度检索的话，
    你聊别的话题时它就想不起来你叫啥了。
    """
    for f in _load()["facts"]:
        if f.get("id") == fact_id:
            f["important"] = bool(on)
            f["updated"] = time.time()
            _save()
            logger.info("长期记忆标记重要={} [{}] {}", on, f.get("scope"), (f.get("text") or "")[:30])
            return f
    return None


def importants(scope: str = "", persona: str | None = None) -> list:
    """所有标了重要的（含 global）。"""
    return [f for f in facts(scope, persona) if f.get("important")]


@_locked_update
def set_persona(fact_id: str, persona: str) -> dict | None:
    """把一条记忆移到某个人设层（persona="" 就是共享层）。"""
    for f in _load()["facts"]:
        if f.get("id") == fact_id:
            f["persona"] = (persona or "").strip()
            f["updated"] = time.time()
            _save()
            logger.info("记忆层已切换 -> {} [{}] {}",
                        f["persona"] or "共享", f.get("scope"), (f.get("text") or "")[:30])
            return f
    return None


@_locked_update
def set_scope(fact_id: str, scope: str) -> dict | None:
    """把一条记忆搬到别的作用域（控制台「提到全局 / 收回本会话」用）。

    scope="global" 就是**哪儿都用**：所有群、所有私聊都看得到。
    默认只有手动才会这么干 —— 自动记忆永远只写进「记这件事的那个会话」，
    免得私聊里说的话跑到群里去。
    """
    if not fact_id or not (scope or "").strip():
        return None
    for f in _load()["facts"]:
        if f.get("id") == fact_id:
            if f.get("desktop_owner"):
                raise ValueError("桌面记忆请通过聊天记忆面板共享或撤销共享，不支持直接提升到 QQ 全局")
            f["scope"] = scope.strip()
            f["updated"] = time.time()
            f["source"] = "manual"
            _save()
            logger.info("记忆作用域已切换 -> {} {}", f["scope"], (f.get("text") or "")[:30])
            return f
    return None


def reload() -> None:
    """丢掉缓存，下次重新读盘（从备份恢复后调用）。"""
    global _cache, _RECALL_STATE
    _cache = None
    _RECALL_STATE = {}


def similar(scope: str, text: str, persona: str | None = None):
    """找一条「几乎是同一件事」的已有记忆（给 [重要:] 复用，避免重复建条目）。"""
    return _similar_existing(_load(), scope, (text or "").strip(), persona)


# --------------------------- 分层优先级 ---------------------------
# 读到的一条记忆属于哪一层，越具体越优先。这就是「会话放外层、人设放内层」的落地：
#
#    0  本会话 × 本人设   private:鹤肆迁 里的「猫娘」私有记忆（最具体）
#    1  本会话 共享层     private:鹤肆迁 里所有人设都看得到的
#    2  全局   × 本人设   scope="global" 但限这个角色
#    3  全局   共享层     scope="global" 且不限角色（最泛）
#
# 检索时给具体层一点**小加权**：相关度差不多时，本会话的压过全局的，
# 免得存多了以后「本群的事」被「到处都成立的老事实」挤掉。
# （SillyTavern 的 Chat → Persona → Character → Global 注入顺序是这个意思；
#   mem0 的教训是「一次查询只解析一个边界」，所以分层要靠权重而不是靠 AND。）
_LAYER_BONUS = (0.12, 0.08, 0.04, 0.0)


def layer_rank(f: dict, scopes=None, persona: str | None = None) -> int:
    """这条记忆属于第几层（0 最具体，3 最泛）。控制台也用它打标签。"""
    sc = f.get("scope") or ""
    p = f.get("persona") or ""
    mine = sc != "global" and (scopes is None or sc in scopes)
    if persona is None:                 # 不按人设过滤（控制台/导出）：只分会话/全局
        return 0 if mine else 3
    keys = _persona_keys(persona) or set()
    if mine and p and p in keys:
        return 0
    if mine and not p:
        return 1
    if sc == "global" and p and p in keys:
        return 2
    return 3


LAYER_LABELS = ("本会话・本人设", "本会话・共享", "全局・本人设", "全局・共享")
LAYER_ICONS = ("🎭", "💬", "🎭🌍", "🌍")


def layer_label(f: dict) -> str:
    """给一条记忆打个「哪一层」的标签（控制台显示用）。

    判定只用这条记录自己的 scope + persona，所以不用传会话上下文。
    """
    return LAYER_LABELS[layer_rank(f, None, f.get("persona") or "")]


def layer_icon(f: dict) -> str:
    return LAYER_ICONS[layer_rank(f, None, f.get("persona") or "")]


def search(scope, query: str, limit: int = 8, persona: str | None = None) -> list:
    """按相关度挑最该带上的几条（同分时更具体的层优先）。"""
    pool = facts(scope, persona)
    if not pool:
        return []
    scopes = _scope_set(scope)
    q = _grams(query)
    now = time.time()
    recall_key = _recall_key(scopes, persona)
    recall = _recall_live(recall_key, now)
    if (_recall_dead(recall, now)
            or (recall.get("query") and _jaccard(q, recall.get("query")) < 0.15)):
        recall = {"ts": now, "query": set(), "history": []}
    recent_ids = {}
    for batch in recall.get("history") or []:
        for fact_id in batch:
            recent_ids[fact_id] = recent_ids.get(fact_id, 0) + 1
    scored = []
    for f in pool:
        if f.get("expires_at") and float(f.get("expires_at") or 0) <= now:
            continue
        fg = _grams(f.get("text", "")) | _grams(" ".join(f.get("tags") or []))
        overlap = len(q & fg) / max(1, len(q)) if q else 0.0
        # 很久没提过的稍微降权，但别让老的直接消失
        age_days = (now - (f.get("updated") or f.get("created") or now)) / 86400
        strength = effective_strength(f, now)
        confidence = max(0.0, min(1.0, float(f.get("confidence", 0.72))))
        evidence = str(f.get("evidence") or _evidence_for(f.get("source")))
        evidence_bonus = {"confirmed": 0.05, "accepted": 0.025}.get(evidence, 0.0)
        recall_penalty = min(0.24, 0.08 * int(recent_ids.get(f.get("id"), 0)))
        # 相关度仍是主因素；强度/置信度只做温和加权，避免一条重要旧记忆霸占所有话题。
        score = (overlap + 0.15 * (1.0 / (1.0 + age_days / 30.0))
                 + 0.10 * strength + 0.05 * confidence + evidence_bonus - recall_penalty
                 + _LAYER_BONUS[layer_rank(f, scopes, persona)])
        if score > 0.01:
            scored.append((score, f))
    scored.sort(key=lambda x: x[0], reverse=True)
    picked = [f for _, f in scored[:limit]]
    # 检索保持只读。只有回复成功交付后 mark_used() 才会强化记忆，避免
    # 模型失败、选择沉默或消息被路由拦截时仍把候选记成“反复准确召回”。
    return picked


def effective_strength(f: dict, now: float | None = None) -> float:
    """按最后使用时间计算当前强度；重要记忆不衰减。"""
    if f.get("important"):
        return 1.0
    now = now or time.time()
    raw = max(0.0, min(1.0, float(f.get("strength", 0.65))))
    typ = str(f.get("memory_type") or f.get("kind") or "fact")
    # 偏好和事实需要较长时间才淡忘，事件/待办过得更快。
    half_life = {"preference": 120.0, "boundary": 180.0, "event": 21.0,
                 "task": 14.0, "relationship": 180.0, "diary": 240.0}.get(typ, 365.0)
    anchor = f.get("last_used") or f.get("updated") or f.get("created") or now
    age_days = max(0.0, (now - float(anchor)) / 86400.0)
    return max(0.05, raw * (0.5 ** (age_days / half_life)))


@_locked_update
def decay(now: float | None = None) -> int:
    """每日维护记忆强度，并隐藏长期未使用的事件/待办。

    不删除数据：被淘汰的条目仍可在备份/回收站或人工恢复逻辑里追溯。
    """
    if not config.MEMORY_ENABLED:
        return 0
    now = now or time.time()
    changed = 0
    for f in _load()["facts"]:
        if f.get("active", True) is False or f.get("important"):
            continue
        old = float(f.get("strength", 0.65))
        new = effective_strength(f, now)
        typ = str(f.get("memory_type") or f.get("kind") or "fact")
        age_days = max(0.0, (now - float(f.get("last_used") or f.get("updated") or now)) / 86400.0)
        if f.get("expires_at") and float(f.get("expires_at") or 0) <= now:
            f["active"] = False
            f["expired_at"] = now
            changed += 1
        elif typ in ("event", "task") and age_days > 120 and new < 0.18:
            f["active"] = False
            f["expired_at"] = now
            changed += 1
        elif abs(old - new) >= 0.01:
            f["strength"] = round(new, 4)
            changed += 1
    if changed:
        _save()
    return changed


@_locked_update
def mark_used(items: list | None, *, scope=None, query: str = "",
              persona: str | None = None) -> None:
    """回复成功后确认本轮带入上下文的记忆，并更新召回去重状态。"""
    if not items:
        return
    now = time.time()
    ids = {str(f.get("id")) for f in items
           if isinstance(f, dict) and f.get("id")}
    changed = False
    for fact in _load()["facts"]:
        if str(fact.get("id") or "") not in ids:
            continue
        fact["last_used"] = now
        fact["hits"] = int(fact.get("hits") or 0) + 1
        # 只有成功交付后才逐步提高强度。
        fact["strength"] = min(1.0, float(fact.get("strength", 0.65)) + 0.02)
        changed = True
    if changed:
        _save()
    if scope is not None and ids:
        scopes = _scope_set(scope) or set()
        recall_key = _recall_key(scopes, persona)
        recall = _RECALL_STATE.get(recall_key) or {}
        recall["ts"] = now
        recall["query"] = _grams(query)
        recall["history"] = (list(recall.get("history") or [])
                             + [sorted(ids)])[-3:]
        _RECALL_STATE[recall_key] = recall
        _recall_prune(now)


def stats() -> dict:
    """给控制台看的统计（各作用域各多少条）。"""
    out: dict = {}
    for f in _load()["facts"]:
        sc = f.get("scope") or "?"
        out[sc] = out.get(sc, 0) + 1
    return out


def count(scope="") -> int:
    return len(facts(scope))



_DATE_FULL = re.compile(r"(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?")
_DATE_MD = re.compile(r"(?<![\d:])(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?![\d:])")
_TIME = re.compile(r"(上午|早上|中午|下午|晚上|凌晨)?\s*(\d{1,2})\s*[:：点]\s*(\d{2})?")


def _event_time(text: str):
    """抠出「这条记忆说的是什么时候的事」，返回 datetime 或 None。

    **保守优先**：必须有明确日期（2026-09-12 / 9月12日 / 09-12）才算，
    时间抠得到就一起用。宁可不标，也别把「他2020年开始工作」这类
    当成待办标错。
    """
    t = text or ""
    when = None
    m = _DATE_FULL.search(t)
    if m:
        try:
            when = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            when = None
    if when is None:
        m = _DATE_MD.search(t)
        if m:
            try:
                when = datetime(datetime.now().year, int(m.group(1)), int(m.group(2)))
            except ValueError:
                when = None
    if when is None:
        return None
    m = _TIME.search(t)
    hh, mm = 9, 0
    if m:
        hh = int(m.group(2))
        mm = int(m.group(3) or 0)
        if m.group(1) in ("下午", "晚上", "中午") and hh < 12:
            hh += 12
    if not (0 <= hh <= 23 and 0 <= mm <= 59):
        hh, mm = 9, 0
    return when.replace(hour=hh, minute=mm)


def _event_note(text: str, now: datetime | None = None) -> str:
    """给「带日期的记忆」补一句「这事已经过去了 / 还有几天」。

    为什么必须补：记忆是死文本，写的是「09-12 上午8:30 要体检」，
    到了 09-12 下午模型还容易当成「要发生的事」—— 用户就撞上过：
    上午刚说完「体检回来了」，别处又说「明天要体检」。
    这跟业界做法是一回事（Zep/Graphiti 的 bi-temporal：事实有
    valid_at / expired_at，过期的要标出来），这里是最轻量的版本：
    不建字段，注入的时候现算一句。
    """
    when = _event_time(text)
    if when is None:
        return ""
    now = now or datetime.now()
    days = (when.date() - now.date()).days
    stamp = str(when.month) + "月" + str(when.day) + "日"
    if when.hour or when.minute:
        stamp += " " + when.strftime("%H:%M")
    # 比的是**具体时刻**、不是日期：今天 8:30 的体检，下午就该说「已经过去了」
    if when < now:
        return "（这条里的 " + stamp + " 已经过去了，别当成还没发生）"
    if days == 0:
        return "（这条里的 " + stamp + " 就是今天，还没到）"
    if days <= 30:
        return "（这条里的 " + stamp + " 还有 " + str(days) + " 天）"
    return "（这条里的 " + stamp + " 是将来的事）"


def _when_tag(f: dict) -> str:
    """这条记忆是**什么时候记的**，写成给模型看的短标记。

    为什么必须带：记忆只说了事、没说时间，模型就会把「过去记下的事」当成
    「现在还在发生的事」。用户就撞上过 —— 记忆里是「09-12 上午8:30 要体检」，
    09-12 上午她刚说完「体检回来了」，别的地方又像体检还没做。
    （今天的就不标了，免得每行都啰嗦。）
    """
    ts = f.get("created") or f.get("updated") or 0
    if not ts:
        return ""
    d = time.localtime(ts)
    today = time.localtime()
    if (d.tm_year, d.tm_yday) == (today.tm_year, today.tm_yday):
        return ""
    days = (time.time() - ts) / 86400.0
    if days < 2:
        return "（昨天记的）"
    if days < 330:
        return "（" + str(d.tm_mon) + "月" + str(d.tm_mday) + "日记的）"
    return "（" + str(d.tm_year) + "年" + str(d.tm_mon) + "月" + str(d.tm_mday) + "日记的）"


def context(scope: str, query: str, limit: int | None = None,
            persona: str | None = None, picked: list | None = None) -> str:
    """给系统提示词用的记忆块；没有就返回空串。

    有**字符预算**：日记条目可以有 2000 字，光按条数取 8 条能塞进去一万多字，
    提示词会被撑爆。所以按相关度顺序往里放，超预算就停（至少放一条）。

    每条前面会带「记下的时间」（今天的不标）—— 见 `_when_tag()`：
    不带时间的话，模型分不清「以前发生的事」和「还没发生的事」。
    """
    if not config.MEMORY_ENABLED:
        return ""
    if picked is None:
        picked = search(scope, query, limit or config.MEMORY_MAX_INJECT, persona)
    budget = int(getattr(config, "MEMORY_INJECT_CHARS", 0) or 1500)
    lines = ["【你记得关于对方的事（以前聊天里知道的，可以自然用上，别生硬复述）】",
             "（括号里是**记下这条的时间**；和【时间】里的当前时间比一比，"
             "别把早就过去的事说成还没发生）",
             # ⚠️ 这条是踩出来的：群会话里存着「哥哥会问我今日消费…」这种记忆，
             # 那是**上一个人设**（义妹）写的。群后来换成鲸鱼娘，模型看到记忆里的
             # "哥哥"，就照着叫了 —— 用户看到的是"群聊里还在串人设"。
             # 根因不是人设串了，是**记忆文本里带着上一个人设的称呼**。
             "（**称呼以你现在的人设为准**：记忆里可能写着「哥哥/妹妹/主人」这类旧称呼，"
             "那是当时那个角色说的，别照抄，按你现在的身份重新措辞）"]
    used = 0
    # 所有手动标记的重要记忆都优先于相关度检索结果；检索结果里重复出现的
    # important 记录只保留一份。以前只取前 4 条，之后再过滤检索结果中的
    # important，导致第 5 条起永远进不了提示词。
    important_rows = sorted(
        importants(scope, persona),
        key=lambda f: float(f.get("updated") or f.get("created") or 0),
        reverse=True,
    )
    ordered = []
    seen = set()
    for fact in important_rows + [f for f in (picked or []) if isinstance(f, dict)]:
        if not isinstance(fact, dict):
            continue
        fact_id = str(fact.get("id") or "")
        identity = ("id", fact_id) if fact_id else ("object", id(fact))
        if identity in seen:
            continue
        seen.add(identity)
        ordered.append(fact)
    picked = ordered
    if not picked:
        return ""
    for f in picked:
        raw_text = (f.get("text") or "").strip()
        t = _when_tag(f) + _event_note(raw_text) + raw_text
        if not t:
            continue
        if used and used + len(t) > budget:
            continue
        if not used and len(t) > budget:    # 第一条就超预算 -> 截断，别一条不放
            t = t[:budget] + "…"
        lines.append("- " + t)
        used += len(t)
    if not used:
        return ""
    return "\n".join(lines)
