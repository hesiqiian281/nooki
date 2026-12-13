"""好感度成就：把养成路上的里程碑攒成一面勋章墙。

存 `data/achievements.json`：

    {"<scope>|<persona>|<user>": {
        "unlocked": {"a_first": 1789123456.7, ...},
        "stat": {"chats": 12, "days": ["2026-09-11", ...], "first_seen": 1789...,
                 "affection_peak": 42, "mood_peak": 60, ...}}}

为什么按「会话 × 人设 × 人」记：和关系养成同一套口径 —— 换个群、换个人设就是
另一条养成线，否则群里 A 聊出来的勋章会挂在 B 头上（群里 N 个人 = N 套进度）。

为什么 `stat` 只增不减（check() 用 max 合并、unlocked 一旦写就不撤）：
成就是「**达到过**」的里程碑。心情会衰减、好感会掉，要是勋章跟着收回去，
用户会觉得被耍了 —— 所以这里记的是峰值和累计量。

**拉模式**：这个模块只有纯逻辑 + 一份声明式表，谁想检查谁调 `check()`。
不去钩 `plugins/relation_cmd.py` 的标记处理 —— 那是共享文件，不能改。
"""
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "achievements.json"
_cache: dict | None = None

# 每天聊天的日期只留最近这么多天：算连续天数够用了，又不会越攒越大
DAYS_KEEP = 60


@dataclass(frozen=True)
class Achievement:
    """一个成就 = 一行声明：看哪个 stat、到多少算解锁。

    条件故意做成「stat >= need」这种最笨的形式 —— 可读、可测边界（刚好达标/差一点），
    加新成就只要往 ACHIEVEMENTS 里加一行，不用碰任何逻辑。
    """

    id: str
    name: str
    desc: str
    stat: str
    need: int
    icon: str = "🏆"


# 12 个里程碑。stat 的语义：
#   chats        累计说过几句话（观察器每条消息 +1）
#   streak       当前连续聊天天数（由 days 现算，不落盘）
#   *_peak       达到过的峰值（_check 用 max 合并）
#   praised      被夸的次数（关键词粗判，宁可少算）
#   memes        对方发来的表情包/图片数
#   memories     长期记忆条数（从 core.memory 现读）
#   days_known   认识天数（从 first_seen 现算）
ACHIEVEMENTS: tuple = (
    Achievement("a_first", "初次相遇", "第一次和她说话", "chats", 1, "👋"),
    Achievement("a_chat50", "聊得来", "累计聊满 50 句", "chats", 50, "💬"),
    Achievement("a_streak3", "三日不断", "连续 3 天找她说话", "streak", 3, "📅"),
    Achievement("a_streak7", "一周相伴", "连续 7 天找她说话", "streak", 7, "🗓️"),
    Achievement("a_bond50", "关系升温", "关系值（好感与信任的均值）到 50", "bond_peak", 50, "🌡️"),
    Achievement("a_bond65", "亲密无间", "关系档位到「亲密」（65）", "bond_peak", 65, "💞"),
    Achievement("a_aff80", "情深意重", "好感达到 80", "affection_peak", 80, "💗"),
    Achievement("a_trust50", "推心置腹", "信任达到 50", "trust_peak", 50, "🤝"),
    Achievement("a_mood60", "眉开眼笑", "心情到过「高涨」（60）", "mood_peak", 60, "☀️"),
    Achievement("a_praise10", "被夸十次", "被你夸了 10 次", "praised", 10, "🌸"),
    Achievement("a_meme5", "表情包之交", "收到 5 个表情包 / 图片", "memes", 5, "🖼️"),
    Achievement("a_memory10", "记性很好", "长期记忆攒到 10 条", "memories", 10, "📚"),
    Achievement("a_known30", "认识满月", "认识满 30 天", "days_known", 30, "🎂"),
)

TOTAL = len(ACHIEVEMENTS)


# --------------------------- 存 / 取 ---------------------------
def _clean(s) -> str:
    """分隔符不能出现在字段里，否则 key 拼出来对不上（和 relation 同一套规则）。"""
    return str(s if s is not None else "").replace("|", "_").strip()


def key_of(scope: str, persona: str = "", user: str = "") -> str:
    return _clean(scope) + "|" + _clean(persona) + "|" + _clean(user)


def split_key(key: str) -> tuple:
    """把 key 反解成 (scope, persona, user)，定时检查要用。"""
    parts = (str(key or "").split("|") + ["", "", ""])[:3]
    return parts[0], parts[1], parts[2]


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    # 数据可能是手改过的：缺字段就补上，别让一次坏数据炸掉所有检查
    for k, v in list(_cache.items()):
        if not isinstance(v, dict):
            _cache[k] = {"unlocked": {}, "stat": {}}
            continue
        if not isinstance(v.get("unlocked"), dict):
            v["unlocked"] = {}
        if not isinstance(v.get("stat"), dict):
            v["stat"] = {}
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("成就数据保存失败: {}", e)


def reload() -> None:
    global _cache
    _cache = None


def _ensure(scope: str, persona: str = "", user: str = "") -> dict:
    data = _load()
    k = key_of(scope, persona, user)
    rec = data.get(k)
    if not isinstance(rec, dict):
        rec = {"unlocked": {}, "stat": {}}
        data[k] = rec
    return rec


def _find(scope: str, persona: str = "", user: str = ""):
    rec = _load().get(key_of(scope, persona, user))
    return rec if isinstance(rec, dict) else None


def stat_of(scope: str, persona: str = "", user: str = "") -> dict:
    """这个组合现在的累计量 / 峰值（副本，别拿去改）。"""
    rec = _find(scope, persona, user)
    return dict(rec["stat"]) if rec else {}


def unlocked(scope: str, persona: str = "", user: str = "") -> dict:
    """{成就id: 解锁时间戳}。"""
    rec = _find(scope, persona, user)
    return dict(rec["unlocked"]) if rec else {}


def _int(v) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


# --------------------------- 记录（写） ---------------------------
def touch(scope: str, persona: str = "", user: str = "", day: date | None = None,
          save: bool = True) -> dict:
    """记一次「今天说过话」：累计句数 +1、今天进 days、第一次说话记 first_seen。

    save=False 是给「一条消息里要连着 touch + bump + check」用的 —— 只让最后
    那一步落盘，不然观察器每条消息要写三次小文件（群里消息密的时候没必要）。
    """
    day = day or date.today()
    rec = _ensure(scope, persona, user)
    st = rec["stat"]
    st["chats"] = _int(st.get("chats")) + 1
    if not st.get("first_seen"):
        st["first_seen"] = time.time()
    days = [d for d in (st.get("days") or []) if isinstance(d, str)]
    if day.isoformat() not in days:
        days.append(day.isoformat())
    st["days"] = sorted(days)[-DAYS_KEEP:]
    if save:
        _save()
    return dict(st)


def bump(scope: str, persona: str = "", user: str = "", save: bool = True,
         **deltas) -> dict:
    """累计类计数 +N（被夸、表情包…）。峰值请走 check()，那里会取 max。"""
    rec = _ensure(scope, persona, user)
    st = rec["stat"]
    for k, v in deltas.items():
        st[k] = _int(st.get(k)) + _int(v)
    if save:
        _save()
    return dict(st)


# --------------------------- 纯计算 ---------------------------
def streak_of(days, today: date | None = None) -> int:
    """连续聊天天数。

    今天还没说话时从**昨天**往前数（不然「连续 3 天」会在第 3 天凌晨莫名其妙清零）。
    """
    today = today or date.today()
    have = set()
    for d in days or ():
        try:
            have.add(date.fromisoformat(str(d)))
        except ValueError:
            continue
    cur = today if today in have else today - timedelta(days=1)
    n = 0
    while cur in have:
        n += 1
        cur -= timedelta(days=1)
    return n


def current_streak(scope: str, persona: str = "", user: str = "",
                   today: date | None = None) -> int:
    return streak_of(stat_of(scope, persona, user).get("days"), today)


def days_known(scope: str, persona: str = "", user: str = "",
               today: date | None = None) -> int:
    """认识几天了（第一次说话的日期到今天的天数差）。"""
    first = stat_of(scope, persona, user).get("first_seen")
    if not first:
        return 0
    today = today or date.today()
    try:
        return max(0, (today - datetime.fromtimestamp(float(first)).date()).days)
    except (TypeError, ValueError, OSError):
        return 0


# --------------------------- 检查（读 + 解锁） ---------------------------
def check(scope: str, persona: str = "", user: str = "", **stats) -> list:
    """**这是整个系统的入口**（拉模式）：把这次的统计并进来，返回本次新解锁的成就。

    `stats` 里的是「当前值」，同名键取历史最大值 —— 所以调用方可以放心地
    每次把好感/心情/记忆条数整份传进来，掉下去也不会覆盖掉峰值。
    返回的是 `Achievement` 列表（按 ACHIEVEMENTS 的声明顺序）。
    """
    rec = _ensure(scope, persona, user)
    st = rec["stat"]
    for k, v in (stats or {}).items():
        if not isinstance(k, str):
            continue
        # 所有 stat 都单调不减（成就是「达到过」），所以统一取 max
        if _int(v) > _int(st.get(k)):
            st[k] = _int(v)
    new = []
    for a in ACHIEVEMENTS:
        if a.id in rec["unlocked"]:
            continue                          # 同一个成就只解锁一次
        if _int(st.get(a.stat)) >= a.need:
            rec["unlocked"][a.id] = time.time()
            new.append(a)
    # 不管这次有没有解锁都落盘：调用方可能用 save=False 做了 touch/bump，
    # 这里是「一条消息只写一次盘」的落点。
    _save()
    if new:
        logger.info("成就解锁 [{}] {}: {}", key_of(scope, persona, user),
                    len(new), "、".join(a.name for a in new))
    return new


def listing(scope: str, persona: str = "", user: str = "") -> list:
    """成就墙（已解锁 + 未解锁进度），给指令和控制台用。"""
    st = stat_of(scope, persona, user)
    un = unlocked(scope, persona, user)
    out = []
    for a in ACHIEVEMENTS:
        have = _int(st.get(a.stat))
        out.append({
            "id": a.id, "name": a.name, "desc": a.desc, "icon": a.icon,
            "need": a.need, "have": min(have, a.need), "raw": have,
            "unlocked_at": un.get(a.id),
        })
    return out


def keys() -> list:
    """所有记过的 (scope, persona, user) —— 每定时检查要挨个跑一遍。"""
    return [split_key(k) for k in _load()]


def forget(scope: str = "", persona: str | None = None, user: str | None = None) -> int:
    """删记录：scope 为空 = 全删；persona/user 传 None = 不限。测试和控制台用。"""
    data = _load()
    before = len(data)
    for k in list(data):
        sc, pe, us = split_key(k)
        if scope and sc != scope:
            continue
        if persona is not None and pe != persona:
            continue
        if user is not None and us != user:
            continue
        data.pop(k, None)
    n = before - len(data)
    if n:
        _save()
        logger.info("成就数据已清理 {} 条（scope={}）", n, scope or "全部")
    return n


def stats() -> dict:
    """给控制台看的汇总：每个组合解锁了几个。"""
    out = {}
    for k in _load():
        sc, pe, us = split_key(k)
        rec = _find(sc, pe, us) or {}
        out[k] = {"scope": sc, "persona": pe, "user": us,
                  "unlocked": len(rec.get("unlocked") or {}),
                  "chats": _int((rec.get("stat") or {}).get("chats"))}
    return out
