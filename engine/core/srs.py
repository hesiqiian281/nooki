"""间隔重复记忆（背单词）—— 用 SM-2 简化版安排「下次什么时候再来一遍」。

    背单词 add abandon 放弃
    今天背什么 / 该复习了
    开始复习                一张一张问，你答她判

存 data/srs.json：

    {"cards": [{"id": "s_xxx", "scope": "private:123", "front": "abandon",
                "back": "放弃", "ease": 2.5, "interval": 0.0, "due": 0.0,
                "reps": 0, "lapses": 0, "created": 0.0, "updated": 0.0}]}

**为什么按会话存**（scope）：私聊里背的单词跑到群里去很尴尬，控制台也是按会话列。

**为什么把算法单独抽成 sm2()**：这是整个功能里唯一「算错了会毁掉学习节奏」的地方 ——
间隔该涨不涨就永远在背同一张；答错不重置就是假装记住了；ease 不设下限会一路掉到负数，
间隔永远卡在 1 天、每张卡天天见。抽成**不碰磁盘、不读系统时间**的纯函数，
离线测试才能把边界钉死（时间也是参数，不用 sleep 一整天）。
"""
import re
import time
import uuid

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "srs.json"
_cache: dict | None = None

EASE_START = 2.5
EASE_MIN = 1.3
EASE_STEP = 0.2
DAY = 86400.0
MAX_CARDS = 500          # 每个会话最多存几张（防手滑灌爆 json）
MAX_FRONT = 60
MAX_BACK = 200


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    cards = _cache.get("cards")
    _cache["cards"] = cards if isinstance(cards, list) else []
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("背单词保存失败: {}", e)


def reload() -> None:
    """让内存缓存失效（控制台/备份恢复后要用）。"""
    global _cache
    _cache = None


# --------------------------------------------------------------------------
# 输入解析
# --------------------------------------------------------------------------
_RE_EQ = re.compile(r"^\s*(.+?)\s*[=＝]\s*(.+)$", re.S)
_RE_COLON = re.compile(r"^\s*([^:：\s]+)\s*[:：]\s*(.+)$", re.S)
_RE_SPACE = re.compile(r"^\s*(\S+)\s+(.+)$", re.S)


def parse_card(text: str) -> tuple:
    """把用户写的一行拆成 (正面, 背面)。

    三种写法都认：`abandon 放弃`、`abandon=放弃`、`abandon: 放弃`。
    为什么先试 `=` 再试空格：`take off=起飞` 这种词组用空格切会切错
    （前半截只剩 `take`），而 `=` 是用户明确给的分隔符，优先级必须更高。

    认不出来返回 (None, None)。
    """
    raw = (text or "").strip()
    if not raw:
        return None, None
    m = _RE_EQ.match(raw) or _RE_COLON.match(raw) or _RE_SPACE.match(raw)
    if not m:
        return None, None
    front = m.group(1).strip()
    back = m.group(2).strip()
    if not front or not back:
        return None, None
    return front[:MAX_FRONT], back[:MAX_BACK]


# --------------------------------------------------------------------------
# 调度算法（纯函数，重点测这个）
# --------------------------------------------------------------------------
def sm2(ease, interval, reps, lapses, correct: bool, now: float) -> dict:
    """SM-2 简化版。输入当前状态 + 这次答对没有，返回新的一整套调度字段。

    规则（照《新功能规范》E）：
      · 答对：`interval = max(1, interval * ease)`；但**新一轮的第一次**只给 1 天
      · 答错：`interval = 1`，`ease -= 0.2`（下限 1.3），连续答对清零
      · `due = now + interval 天`

    为什么「第一次答对」用 `reps <= 0` 判断而不是「interval == 0」：
    答错后 interval 被重置成 1，但那张卡同样属于「新一轮」，也该从 1 天重新爬 ——
    拿 interval 判断会漏掉这种情况，表现成「答错一次之后间隔反而继续暴涨」。
    """
    ease = float(ease or EASE_START)
    interval = float(interval or 0)
    reps = int(reps or 0)
    lapses = int(lapses or 0)

    if correct:
        new_interval = 1.0 if reps <= 0 else max(1.0, interval * ease)
        new_ease = max(EASE_MIN, ease)      # 答对不调整 ease，但别让历史脏数据突破下限
        reps += 1
    else:
        new_interval = 1.0
        new_ease = max(EASE_MIN, ease - EASE_STEP)
        reps = 0
        lapses += 1

    return {
        "ease": round(new_ease, 3),
        "interval": round(new_interval, 3),
        "reps": reps,
        "lapses": lapses,
        "due": float(now) + new_interval * DAY,
    }


def apply(card: dict, correct: bool, now: float | None = None) -> dict:
    """把一次判分落到卡片上（就地改，**不落盘**）。

    拆成两步是为了让测试和插件都能「先算再看」，也方便交互式复习里
    回滚一张卡（跳过时不该改它）。
    """
    now = float(now if now is not None else time.time())
    card.update(sm2(card.get("ease", EASE_START), card.get("interval", 0),
                    card.get("reps", 0), card.get("lapses", 0), correct, now))
    card["updated"] = now
    return card


def grade(card: dict, correct: bool, now: float | None = None) -> dict:
    """判分并落盘。"""
    apply(card, correct, now)
    _save()
    logger.info("背单词判分 [{}] {} -> {}（{}）", card.get("scope"), card.get("front"),
                "对" if correct else "错", _interval_text(card))
    return card


# --------------------------------------------------------------------------
# 增删查
# --------------------------------------------------------------------------
def add(scope: str, front: str, back: str, now: float | None = None) -> dict | None:
    """加一张卡。正面/背面缺一返回 None（调用方好提示）。

    同一个会话里正面重复的**就地更新背面**，不新增 —— 用户改释义时不该攒出两张
    「abandon」，不然复习时会连着问两遍同一个词（跟倒计时的做法一致）。
    """
    front = (front or "").strip()[:MAX_FRONT]
    back = (back or "").strip()[:MAX_BACK]
    if not front or not back:
        return None
    now = float(now if now is not None else time.time())
    data = _load()
    for c in data["cards"]:
        if c.get("scope") == scope and (c.get("front") or "") == front:
            c["back"] = back
            c["updated"] = now
            _save()
            logger.info("背单词 更新 [{}] {} = {}", scope, front, back)
            return c
    mine = [c for c in data["cards"] if c.get("scope") == scope]
    if len(mine) >= MAX_CARDS:
        # 超了先扔「最久没动过」的那张，而不是直接拒绝新卡
        data["cards"].remove(min(mine, key=lambda c: c.get("updated") or 0))
    card = {"id": "s_" + uuid.uuid4().hex[:10], "scope": scope, "front": front,
            "back": back, "ease": EASE_START, "interval": 0.0,
            "due": now,                 # 新卡马上可以背，不用等到明天
            "reps": 0, "lapses": 0, "created": now, "updated": now}
    data["cards"].append(card)
    _save()
    logger.info("背单词 +1 [{}] {} = {}", scope, front, back)
    return card


def cards(scope: str = "") -> list:
    """某个会话的全部卡片（scope 为空 = 全部）。按正面排序，控制台列着整齐。"""
    out = [c for c in _load()["cards"] if not scope or c.get("scope") == scope]
    out.sort(key=lambda c: (c.get("front") or ""))
    return out


def get(scope: str, keyword: str) -> dict | None:
    """按正面/背面的关键词找一张卡。"""
    kw = (keyword or "").strip()
    if not kw:
        return None
    k = kw.lower()
    for c in cards(scope):
        if k in (c.get("front") or "").lower() or k in (c.get("back") or "").lower():
            return c
    return None


def by_id(card_id: str) -> dict | None:
    for c in _load()["cards"]:
        if c.get("id") == card_id:
            return c
    return None


def due(scope: str, now: float | None = None, limit: int | None = None) -> list:
    """到期待复习的卡（due <= now），按到期时间早的排前面。

    新卡的 due 就是创建时刻，所以「刚加的」立刻出现在这里 —— 这是有意的：
    用户加完就想背，让他等一天才等到提醒是最劝退的。
    """
    now = float(now if now is not None else time.time())
    out = [c for c in cards(scope) if float(c.get("due") or 0) <= now]
    out.sort(key=lambda c: (float(c.get("due") or 0), c.get("front") or ""))
    return out[:limit] if limit else out


def remaining(scope: str, now: float | None = None) -> int:
    return len(due(scope, now))


def remove(scope: str, keyword: str = "") -> int:
    """删卡；不给关键词 = 清空这个会话。返回删掉几张。"""
    kw = (keyword or "").strip().lower()
    data = _load()
    keep, n = [], 0
    for c in data["cards"]:
        if c.get("scope") != scope:
            keep.append(c)
            continue
        if not kw or kw in (c.get("front") or "").lower() or kw in (c.get("back") or "").lower():
            n += 1
            continue
        keep.append(c)
    data["cards"] = keep
    if n:
        _save()
        logger.info("背单词 -{} [{}] {}", n, scope, keyword or "全部")
    return n


def delete(card_id: str) -> int:
    """按 id 删（控制台列表里的删除按钮用）。"""
    if not card_id:
        return 0
    data = _load()
    before = len(data["cards"])
    data["cards"] = [c for c in data["cards"] if c.get("id") != card_id]
    n = before - len(data["cards"])
    if n:
        _save()
    return n


def stats(scope: str = "") -> dict:
    """{会话: 卡片数}；给了 scope 就只看这个会话。"""
    out: dict = {}
    for c in _load()["cards"]:
        if scope and c.get("scope") != scope:
            continue
        sc = c.get("scope") or "?"
        out[sc] = out.get(sc, 0) + 1
    return out


# --------------------------------------------------------------------------
# 说法 / 提示词
# --------------------------------------------------------------------------
def _interval_text(card: dict) -> str:
    """间隔说人话：不足 1 天说「今天」，否则说几天。"""
    days = float(card.get("interval") or 0)
    if days <= 0:
        return "现在"
    if days < 1:
        return "今天"
    if days < 2:
        return "1 天后"
    return ("%.0f" % days) + " 天后"


def describe(card: dict, now: float | None = None) -> str:
    """一张卡的一句话：正面 = 背面（什么时候再见）。"""
    now = float(now if now is not None else time.time())
    due_at = float(card.get("due") or 0)
    left = due_at - now
    if left <= 0:
        when = "该复习了"
    elif left < DAY:
        when = "今天晚些时候"
    else:
        when = ("%.0f" % (left / DAY)) + " 天后"
    return (card.get("front") or "?") + " = " + (card.get("back") or "?") + "（" + when + "）"


def context(scope: str, now: float | None = None) -> str:
    """给系统提示词的块；一张卡都没有就返回空串（别白占 token）。"""
    mine = cards(scope)
    if not mine:
        return ""
    now = float(now if now is not None else time.time())
    pend = due(scope, now)
    lines = ["【背单词 / 间隔重复】",
             "- 这个会话存了 " + str(len(mine)) + " 张卡，现在有 " + str(len(pend)) + " 张到期。"]
    if pend:
        lines.append("- 到期的：" + "、".join((c.get("front") or "?") for c in pend[:3]))
        lines.append("- 可以主动提一句「该复习了」，但对方在忙正事时别打断。")
    return "\n".join(lines)
