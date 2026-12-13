"""「这条要不要回、什么时候回」的决策 —— **纯规则，一次模型都不调**。

为什么单独一个模块：以前群聊是**掷骰子**（`random() < 0.18`，问句 ×2.2、长句 ×1.25
这些系数是拍脑袋定的）。掷骰子的问题不是不准，是**说不清** —— 用户问"她怎么不回我"
或者"她怎么又插话了"，你没法解释，也没法调。

现在改成算分：每个输入（被 @ 了没、像不像问句、攒了几条、自己刚才说了多少）
各有一个明确的加减，分数过线才接。日志里能打出**每一分是怎么来的**。

参考 Maibot 的 reply_necessity，但按我们的结构重写过：它是"一条消息进来 → 评分 → 进决策"，
我们是"功能注册表先认领 → 群聊分支再决定要不要接"。

⚠️ 设计上的两条硬约束：
1. **群聊和私聊分开**。私聊是"你找我说话"，默认**必回**（个人 bot 不该在私聊里挑三拣四）；
   群聊才需要判断。所以 `decide()` 对私聊直接短路。
2. **纯函数**：不读盘、不联网、不看时钟（时间都从参数进），这样才能离线把每个边界钉死。
   状态（消息环、退避计数）另放在本模块的 `ChatFlow` 里，进程内保存 —— 重启丢了没关系，
   反正消息也丢了。
"""
import time
from collections import deque

# ---------- 强相关：谁在跟你说话 ----------
# 被 @ 就是明着叫你，必须回；被提及次之；私聊低一档（私聊另有短路）
REL_AT = 100
REL_MENTION = 80
REL_PRIVATE = 40
REL_FOCUS = 40          # 关注模式生效时也算"直接上下文"
REL_NONE = 0

# ---------- 内容分：这句话本身值不值得接 ----------
C_QUESTION = 15         # 像问句
C_REQUEST = 20          # 请求帮忙
C_ADVICE = 20           # 在征询意见
C_LONG40 = 5            # 说了 40 字以上
C_LONG120 = 10          # 再长再加
C_CHATTER = -25         # 整批都是"哈哈/草/6/嗯"这种短反应 → 别接

# ---------- 压力分：攒了多少没处理 ----------
PRESSURE_STD = 50       # 到阈值时的标准分
PRESSURE_MAX = 100
IDLE_BONUS = 15         # 空闲超过平时间隔，说明"冷场了"，加一点
PRESSURE_FULL_RATIO = 5.0   # ratio 到 5 倍就封顶
MAX_SCOPES = 1000           # 进程内群/会话状态上限，防止长期运行无限增长

# ---------- 存在感惩罚：自己刚才说太多了就少说 ----------
# 这是防霸屏的关键：群里话最多的人不是你。
PRESENCE_WINDOW = 300.0     # 看最近 5 分钟
PRESENCE_FREE = 0.25        # 自己占比 ≤25% 不罚
PRESENCE_FULL = 0.60        # ≥60% 罚满
PRESENCE_MAX = 25

# ---------- 触发线 ----------
DEFAULT_THRESHOLD = 85      # 群聊默认过 85 分才接（可配；直接@仍然优先）

_QUESTION_WORDS = (
    "怎么", "如何", "为什么", "为啥", "什么", "多少", "谁", "哪", "有没有",
    "是不是", "能不能", "可以吗", "要不要", "求", "帮忙", "帮我", "请教", "推荐",
    "你觉得", "你认为", "咋看", "建议",
)
_REQUEST_WORDS = ("帮我", "帮忙", "能不能", "可以吗", "要不要", "麻烦", "求")
_ADVICE_WORDS = ("你觉得", "你认为", "咋看", "有什么建议", "怎么选", "选哪个")
# 整批都是这种短反应 → 说明大家在闲聊打岔，别插嘴
_SHORT_REACTIONS = {
    "哈哈", "哈哈哈", "草", "笑死", "好", "嗯", "哦", "6", "666", "？", "?", "行",
    "在吗", "收到", "好的", "ok", "okay",
}


def is_low_signal(text: str) -> bool:
    """判断一条消息是否只是低信息量的接话。"""
    compact = "".join(str(text or "").split()).lower()
    if not compact:
        return True
    return len(compact) <= 8 and compact in _SHORT_REACTIONS


# ==================== 评分 ====================

def relevant(*, is_group: bool, has_at: bool = False, has_mention: bool = False,
             focus: bool = False) -> int:
    """强相关分。私聊直接给 40（但私聊另有短路，见 decide）。"""
    if has_at:
        return REL_AT
    if has_mention:
        return REL_MENTION
    if focus:
        return REL_FOCUS
    return REL_NONE if is_group else REL_PRIVATE


def content(texts, *, direct: bool = False, bot_names=()) -> int:
    """内容分：这句话像不像在跟人说话、值不值得接。

    `direct=True` 表示"已经确定跟 bot 有关"（@了/叫名字了），
    这时一些弱信号（"看看"、"试试"）也算数；否则只认强信号，
    免得群里别人互相说"你能不能帮我"被误判成在找 bot。
    """
    t = " ".join(str(x or "") for x in texts).strip()
    if not t:
        return 0
    score = 0
    low = t.lower()

    # 整批都是短反应 → 减分（大家在打岔，这时候插嘴最招人烦）
    parts = [p.strip() for p in t.split() if p.strip()]
    if parts and all(len(p) <= 8 and p in _SHORT_REACTIONS for p in parts):
        # 已经 @ 到机器人时，这句就是明确给它的输入；不能再按群里
        # 别人之间的“哈哈/在吗”打岔处理，否则 relevant=100 会被无端扣 25。
        return 0 if direct else C_CHATTER

    if any(w in t for w in ("怎么", "如何", "为什么", "为啥", "多少", "谁", "哪", "有没有")):
        score += C_QUESTION
    elif t.endswith(("吗", "呢", "?", "？")) and 4 <= len(t) <= 120:
        score += C_QUESTION
    elif "什么" in t:
        score += C_QUESTION

    if direct:
        if any(w in t for w in _REQUEST_WORDS) or any(w in t for w in ("需要", "求", "看看", "试试")):
            score += C_REQUEST
        if any(w in t for w in _ADVICE_WORDS):
            score += C_ADVICE
    else:
        # 没 @ 没叫名字：只认"帮我/麻烦"这种明确求助，而且"能不能"必须在开头
        if any(w in t for w in ("帮我", "帮忙", "麻烦")):
            score += C_REQUEST
        elif low.startswith("能不能") or low.startswith("可以") or low.startswith("要不要"):
            score += C_REQUEST
        if any(w in t for w in _ADVICE_WORDS) and any(
                str(n).lower() in low for n in bot_names if n):
            score += C_ADVICE

    if len(t) >= 120:
        score += C_LONG40 + C_LONG120
    elif len(t) >= 40:
        score += C_LONG40
    return score


def pressure(pending: int, threshold: int, *, idle: float = 0.0,
             avg_gap: float = 0.0) -> int:
    """压力分：攒得越多越想说话；冷场太久也加一点。

    低段用平方（涨得慢，避免刚攒两条就抢话），超阈值后对数逼近满分
    （再多也只是"想说"，不该无限膨胀）。
    """
    if pending <= 0:
        return 0
    th = max(1, int(threshold))
    ratio = pending / th
    if ratio <= 1:
        val = PRESSURE_STD * ratio * ratio
        if avg_gap > 0 and idle > avg_gap:
            val += IDLE_BONUS
        return int(min(PRESSURE_STD, round(val)))
    import math

    val = PRESSURE_STD + PRESSURE_STD * math.log1p(ratio - 1) / math.log1p(PRESSURE_FULL_RATIO - 1)
    return int(min(PRESSURE_MAX, round(val)))


def presence_penalty(own: int, total: int) -> int:
    """存在感惩罚：最近窗口里自己发言占比越高，罚得越狠（0~25）。

    这是"别霸屏"的正解 —— 靠冷却时间是拍脑袋，靠占比才是真的看气氛。
    """
    if total <= 0 or own <= 0:
        return 0
    ratio = own / float(total)
    if ratio <= PRESENCE_FREE:
        return 0
    if ratio >= PRESENCE_FULL:
        return PRESENCE_MAX
    span = (ratio - PRESENCE_FREE) / (PRESENCE_FULL - PRESENCE_FREE)
    return int(round(PRESENCE_MAX * span))


def score(*, is_group: bool, texts, has_at: bool = False, has_mention: bool = False,
          focus: bool = False, pending: int = 0, threshold: int = 3,
          own_recent: int = 0, total_recent: int = 0, idle: float = 0.0,
          avg_gap: float = 0.0, freq: float = 1.0, bot_names=()) -> dict:
    """算出这条该不该接。返回每一分的来源（日志/控制台要用）。

    final ≥ 触发线才接。`freq`（话痨度 0~1）作为总倍率：0 = 完全闭嘴。
    """
    direct = bool(has_at or has_mention) or not is_group
    rel = relevant(is_group=is_group, has_at=has_at, has_mention=has_mention, focus=focus)
    con = content(texts, direct=direct, bot_names=bot_names)
    pre = pressure(pending, threshold, idle=idle, avg_gap=avg_gap)
    pen = presence_penalty(own_recent, total_recent)
    raw = rel + con + pre - pen
    multiplier = 0.5 + 0.5 * max(0.0, min(1.0, float(freq)))
    final = max(0, int(round(raw * multiplier)))
    return {"final": final, "raw": raw, "relevant": rel, "content": con,
            "pressure": pre, "presence": pen, "freq": round(float(freq), 2),
            "multiplier": round(multiplier, 2)}


def fmt(s: dict, threshold: int) -> str:
    """一行日志：说清楚为什么接/不接。"""
    return ("判定 {}/{} 原始{} 强相关{:+d} 内容{:+d} 压力{:+d} 存在感{:+d} "
            "话痨{}×{:.2f}".format(
                s.get("final"), threshold, s.get("raw"), s.get("relevant"),
                s.get("content"), s.get("pressure"), -int(s.get("presence") or 0),
                s.get("freq"), s.get("multiplier") or 1.0))


# ==================== 话痨度：按时段 / 看课表 ====================

DEFAULT_BUSY_FACTOR = 0.3   # 上课时段把话痨度乘这个数（她上课时别在群里刷屏）


def parse_rules(text: str) -> list:
    """解析时段规则：`23:00-08:00=0.2, 09:00-12:00=0.5`。

    支持跨夜（23:00-08:00 算一整晚）。写错的行直接跳过 —— 配置写歪了不该让机器人崩，
    顶多那条规则不生效。
    """
    out = []
    for piece in (text or "").replace("；", ",").replace("，", ",").split(","):
        piece = piece.strip()
        if not piece or "=" not in piece:
            continue
        span, _, val = piece.partition("=")
        span = span.strip()
        try:
            v = max(0.0, min(1.0, float(val.strip())))
        except ValueError:
            continue
        if "-" not in span:
            continue
        a, _, b = span.partition("-")
        try:
            ah, am = (a.strip().split(":") + ["0"])[:2]
            bh, bm = (b.strip().split(":") + ["0"])[:2]
            start = int(ah) * 60 + int(am)
            end = int(bh) * 60 + int(bm)
        except ValueError:
            continue
        if not (0 <= start < 1440 and 0 <= end <= 1440):
            continue
        out.append((start, end, v))
    return out


def rule_value(rules: list, now=None) -> float | None:
    """现在命中哪条时段规则（没命中返回 None）。跨夜用 start > end 表示。"""
    if not rules:
        return None
    now = now if now is not None else time.localtime()
    cur = now.tm_hour * 60 + now.tm_min
    for start, end, v in rules:
        if start <= end:
            if start <= cur < end:
                return v
        elif cur >= start or cur < end:      # 跨夜：23:00-08:00
            return v
    return None


def talk_value_for(base: float, *, rules: str = "", busy: bool = False,
                   busy_factor: float = DEFAULT_BUSY_FACTOR, now=None) -> float:
    """算出此刻该多话痨。

    优先级：**课表 > 时段规则 > 基础值**。
    课表排最高，是因为它真的知道"你现在在上课"，比手写时段准得多 ——
    而且课表每周还不一样（单双周），手写规则根本写不出来。
    """
    v = float(base)
    hit = rule_value(parse_rules(rules), now)
    if hit is not None:
        v = hit
    if busy:
        v *= max(0.0, float(busy_factor))
    return max(0.0, min(1.0, round(v, 3)))


# ==================== 退避 ====================

class Backoff:
    """连续几次插话没人理 → 拉长等待；群里重新热闹起来立刻恢复。

    为什么要它：现在两个极端都会出现 —— 要么她一直插话（烦），
    要么一整晚不说话（像坏了）。指数退避 + "攒够 N 条打断"正好卡在中间。
    """

    def __init__(self, base: float = 15.0, cap: float = 300.0,
                 start: int = 2, bypass: int = 6):
        self.base = base
        self.cap = cap
        self.start = max(1, int(start))      # 第几次没回才开始退避
        self.bypass = int(bypass)            # 攒够这么多条新消息立刻解除（0=关掉）
        self.count = 0
        self.until = 0.0

    def reset(self) -> None:
        self.count = 0
        self.until = 0.0

    def wait_seconds(self) -> float:
        """当前该等多少秒（0 = 不用等）。序列：0,15,30,60,120,240,300…"""
        if self.count < self.start:
            return 0.0
        step = self.count - self.start
        return float(min(self.cap, self.base * (2 ** step)))

    def note_silence(self, now: float | None = None) -> float:
        """这一轮决定不说话 —— 计数 +1 并返回要等多久。"""
        self.count += 1
        w = self.wait_seconds()
        if w:
            self.until = (now if now is not None else time.time()) + w
        return w

    def note_replying(self) -> None:
        """回过了 —— 清零（能说话说明没被无视）。"""
        self.reset()

    def should_delay(self, pending: int, now: float | None = None) -> float:
        """还要等几秒（0 = 可以进决策）。攒够 bypass 条直接解除。"""
        if self.bypass and pending >= self.bypass:
            self.reset()
            return 0.0
        left = self.until - (now if now is not None else time.time())
        return max(0.0, left)


# ==================== 会话状态 ====================

class ChatFlow:
    """每个会话的消息环：待处理计数 + 自己的发言时间戳（算存在感）。

    只放进程内：重启后消息本来就没了，没必要落盘给自己找麻烦。
    """

    def __init__(self, keep: int = 200):
        self.keep = keep
        self.msg = {}        # scope -> deque[(ts, is_self)]
        self.texts = {}      # scope -> deque[str]，与 msg 保持同一条消息环
        self.handled = {}    # scope -> 已处理到的绝对消息序号
        self.added = {}      # scope -> 已加入过的绝对消息序号
        self.marks = {}      # scope -> 自己最近发言时间
        self.backoff = {}    # scope -> Backoff

    def _q(self, scope: str):
        if scope not in self.msg:
            self.msg[scope] = deque(maxlen=self.keep)
        self.handled.setdefault(scope, 0)
        # 兼容热重载/旧测试手动注入 msg 的情况。added 用绝对序号，不能
        # 再拿 deque 当前长度当游标，否则满环淘汰后会把未处理消息算成 0。
        self.added.setdefault(scope, self.handled[scope] + len(self.msg[scope]))
        # 兼容热重载/旧测试手动注入 msg 的情况，始终保证两个环成对存在。
        if scope not in self.texts:
            self.texts[scope] = deque(maxlen=self.keep)
        return self.msg[scope]

    def add(self, scope: str, *, is_self: bool = False, now: float | None = None,
            text: str = "") -> None:
        """把一条消息放进环里。

        ``msg`` 继续只保存时间和是否机器人消息，避免影响存在感/平均间隔的
        旧逻辑；文本单独保存，供群聊注意力评分使用。过去这里误把
        ``is_self`` 当成文本返回，导致评分拿到的是 ``True/False``。
        """
        timestamp = now if now is not None else time.time()
        self._q(scope).append((timestamp, bool(is_self)))
        self.texts[scope].append(str(text or "").strip())
        self.added[scope] = self.added.get(scope, 0) + 1
        if is_self:
            self.marks.setdefault(scope, deque(maxlen=50)).append(
                timestamp)
        self._evict_old_scopes(scope)

    def _evict_old_scopes(self, current: str) -> None:
        """淘汰长期没有新消息的会话状态，避免机器人加入大量群后内存增长。"""
        if len(self.msg) <= MAX_SCOPES:
            return
        candidates = [key for key in self.msg if key != current]
        if not candidates:
            return
        def last_seen(key):
            q = self.msg.get(key) or ()
            return q[-1][0] if q else 0.0
        victim = min(candidates, key=last_seen)
        self.msg.pop(victim, None)
        self.texts.pop(victim, None)
        self.handled.pop(victim, None)
        self.added.pop(victim, None)
        self.marks.pop(victim, None)
        self.backoff.pop(victim, None)

    def pending(self, scope: str) -> int:
        q = self._q(scope)
        unseen = max(0, self.added.get(scope, 0) - self.handled.get(scope, 0))
        # deque 可能已经淘汰更早的消息；那些消息虽未被 consume，但已经
        # 不可再取，pending 只能报告当前环里实际还拿得到的数量。
        return min(len(q), unseen)

    def in_backoff(self, scope: str, now: float | None = None) -> bool:
        """这个会话现在是不是"被无视中"。

        斗图要用：**没人理她的时候不该继续发表情**（越刷越讨厌）。
        但**不看分数线** —— 分数线管的是"文字闲聊要不要接"，
        别人直接甩个表情过来是明确在跟她互动，那是另一回事。
        """
        bo = self.backoff.get(scope)
        if bo is None:
            return False
        return bo.should_delay(self.pending(scope), now) > 0

    def consume(self, scope: str) -> None:
        """这批处理完了（回或者不回都算处理过）。"""
        self.handled[scope] = self.added.get(scope, 0)

    def pending_texts(self, scope: str, limit: int = 6) -> list:
        """待处理的那些消息文本（进决策时看内容用）。"""
        q = self._q(scope)
        start = max(0, len(q) - self.pending(scope))
        texts = list(self.texts[scope])
        # 两个 deque 使用相同 maxlen，按同一个消息下标切片，保持文本与
        # presence/pressure 的消息边界一致。空文本（图片、语音等）不参与
        # 关键词评分；调用方会在整批没有文本时补一个媒体占位符。
        return [t for t in texts[start:] if t][-limit:]

    def presence(self, scope: str, window: float = PRESENCE_WINDOW,
                 now: float | None = None) -> tuple:
        """(自己说了几条, 最近窗口内总共几条)。"""
        now = now if now is not None else time.time()
        own = sum(1 for t in self.marks.get(scope, ()) if now - t <= window)
        total = sum(1 for (ts, _) in self._q(scope) if now - ts <= window)
        return own, total

    def idle_seconds(self, scope: str, now: float | None = None) -> float:
        """距离上一条消息过了多久。"""
        q = self._q(scope)
        if not q:
            return 0.0
        now = now if now is not None else time.time()
        return max(0.0, now - q[-1][0])

    def avg_gap(self, scope: str, window: float = 1800.0) -> float:
        """近期平均消息间隔（判断"是不是冷场了"）。下限 30 秒，太少样本返回 0。"""
        q = list(self._q(scope))
        if len(q) < 3:
            return 0.0
        gaps = [q[i][0] - q[i - 1][0] for i in range(1, len(q)) if q[i][0] - q[i - 1][0] < window]
        if len(gaps) < 2:
            return 0.0
        return max(30.0, sum(gaps) / len(gaps))

    def bo(self, scope: str) -> Backoff:
        if scope not in self.backoff:
            self.backoff[scope] = Backoff()
        return self.backoff[scope]


FLOW = ChatFlow()
