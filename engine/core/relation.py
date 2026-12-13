"""关系养成：好感 / 信任 / 心情，**按（会话 × 人设 × 对方）**各记一份。

为什么是三元组：
- **会话**：群里和私聊不是一回事（群:1101 和 private:2810 各记各的）
- **人设**：猫娘和鲸鱼娘对同一个人的好感本来就该不一样，切换人设不该串味
- **对方**：群聊里每个人对你态度不同 —— A 是老朋友、B 是刚进群的陌生人

所以一个群里 N 个人 = N 套成员关系；但群聊当天的心情/激动是整群共享的一套，
避免同一时刻对不同人表现出互相冲突的公共氛围。私聊仍按个人保存全部四项。
数据量很小（一条记录几百字节），行为上仍保持：**机器人对不同的人说话态度应该不一样**。

存 data/relation.json：

    {"version": 2,
     "records": [{"conv": "group:1101", "persona": "鲸鱼娘", "user": "2810",
                  "affection": 42, "trust": 30, "mood": 0, "arousal": 25,
                  "updated": 1789..., "history": [{"ts":.., "a":1, "t":0, "m":0}]}],
     "modes": {"group:1101|鲸鱼娘": "companion", "*|工具人": "work"}}

数值范围 **-100 ~ +100**（负值是认真的：冷处理、嫌弃、罢工都用得到）。

    好感   -100 仇视 …… -30 冷淡 …… 0 陌生 …… +35 亲近 …… +85 挚爱 +100
    信任   同上（撒谎/敷衍掉得比好感快）
    心情   -100 崩溃 …… 0 平静 …… +100 高涨（短期的，会回落）

**模式**（每个「会话 × 人设」可以单独设）：

    companion  陪伴（默认）：有感情、有关系数值、会撒娇会主动；图片可自然回应
    work       干活：工具人模式 —— 专注任务、不撒娇、不注入关系、不记数值
    hybrid     工作+陪伴：既能处理项目、工具、图片，也保留自然的陪伴互动
    off        关闭：这个组合完全不记关系（等于回到没有这个功能）

解析顺序：`modes["会话|人设"]` → `modes["*|人设"]`（按人设统一设） → 全局默认。

给模型的用法：提示词里会写清当前数值和「这个档位该怎么说话」，
模型在回复末尾写 `<好感变化:+1>` 来推动（见 plugins/relation_cmd.py）。
"""
import time

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "relation.json"
_cache: dict | None = None
_record_index: dict[tuple[str, str, str], dict] = {}
_record_index_source: list | None = None
_record_index_size = -1

RANGE = 100                       # 数值上下限：-100 ~ +100
HISTORY_MAX = 60
MODES = ("companion", "work", "hybrid", "off")
MODE_LABELS = {"companion": "陪伴", "work": "干活", "hybrid": "工作+陪伴", "off": "关闭"}

# 分档：(下限, 名字, 该档位怎么说话)。从高到低排，第一个命中的就是。
LEVELS = (
    (85, "挚爱",
     "你把对方当成最重要的人：愿意说心里话，想念和偏爱可以更直白，"
     "也能放下平时的防备；亲密影响表达分寸，不要求每轮延长话题或替对方安排事情。"),
    (65, "亲密",
     "关系很好：表达更放松，可以撒娇、开玩笑或分享自己的想法；按眼前话题参与，不把亲密当成需要指导对方的依据。"),
    (35, "亲近",
     "熟悉又友好：轻松自然，不必客套，但还不到掏心掏肺的程度。"),
    (10, "熟悉",
     "认识、聊得来：正常友好地回应，别过分亲昵。"),
    (-10, "陌生",
     "刚认识或者谈不上熟：礼貌、克制，别自来熟，也别装得很熟。"),
    (-30, "冷淡",
     "对方让你不太舒服：回复短、语气淡，能少说就少说，但别直接骂人。"),
    (-60, "厌恶",
     "你挺讨厌对方：嫌弃、敷衍、阴阳怪气都可以；不情愿的时候可以**罢工**"
     "（「这个我不太想弄」）。**不许**辱骂、不许报复或威胁、不许情绪操纵、"
     "不许拿对方的隐私或痛处攻击，也不许说自伤自弃的话。"),
    (-999, "仇视",
     "极度反感：明确表示不想理他，极简回复甚至冷处理（可以只回一个「。」）。"
     "阴阳两句可以，**仍然不许**辱骂、报复、威胁、情绪操纵或攻击隐私；"
     "真不想理就少说话，而不是说狠话。"),
)

MOOD_TAU_H = 3.0        # 心情的指数衰减时间常数（小时）：约 3 小时回到一半
NOTICE_BANDS = (65, -30)   # 跨过这些线时给用户一句提示（升到亲密 / 掉到冷淡以下）

MOOD_WORDS = ((60, "高涨"), (20, "不错"), (-20, "平静"), (-60, "低落"), (-999, "糟糕"))

# 心情拆成**两轴**（2026-09-13）：
#   mood    = 效价 valence（-100 难受 ~ +100 好受）—— 名字没变，老的代码全兼容
#   arousal = 唤醒 arousal（0 平静 ~ 100 激动）
# 为什么必须两轴：单值分不清"生气"和"难过"，而这两个的回话方式完全不同
# （生气=难受+激动，难过=难受+平静）。这是情感计算里的经典二维模型（Russell 环状模型）。
AROUSAL_BASE = 25          # 平静时的基准（不激动，也不是完全死水）
AROUSAL_WORDS = ((75, "非常激动"), (50, "挺激动"), (30, "有点波动"), (-999, "平静"))


# --------------------------- 存 / 取 ---------------------------
def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    if not isinstance(_cache.get("records"), list):
        _cache["records"] = _migrate_v1(_cache)
    if not isinstance(_cache.get("modes"), dict):
        _cache["modes"] = {}
    if not isinstance(_cache.get("group_moods"), dict):
        _cache["group_moods"] = {}
    return _cache


def _safe_int(value, default: int = 0) -> int:
    """旧数据或运行时设置损坏时回落，不让整个关系模块无法读取。"""
    try:
        return int(value) if value is not None and value != "" else default
    except (TypeError, ValueError, OverflowError):
        return default


def _migrate_v1(data: dict) -> list:
    """老格式 {"scopes": {"会话": {affection:...}}} → 记录列表。

    老的 0~100 数值直接搬过来（不减 50）：老数据里 10 分就是「刚认识」，
    搬到 -100~100 依然是「刚认识」，语义没变，不用换算。
    """
    old = data.get("scopes")
    if not isinstance(old, dict):
        return []
    out = []
    for conv, v in old.items():
        if not isinstance(v, dict):
            continue
        out.append({
            "conv": conv, "persona": "", "user": "",
            "affection": _safe_int(v.get("affection")),
            "trust": _safe_int(v.get("trust")),
            "mood": _safe_int(v.get("mood"), 50) - 50,  # 老的 50 是中性 → 新的 0
            "arousal": AROUSAL_BASE,                      # 老数据没有唤醒，给个平静
            "updated": v.get("updated") or time.time(),
            "history": list(v.get("history") or [])[-HISTORY_MAX:],
        })
    if out:
        logger.info("关系数据已从旧格式迁移：{} 条", len(out))
    return out


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        _load()["version"] = 2
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("关系数据保存失败: {}", e)


def reload() -> None:
    global _cache, _record_index, _record_index_source, _record_index_size
    _cache = None
    _record_index = {}
    _record_index_source = None
    _record_index_size = -1


def _clamp(v) -> int:
    try:
        return max(-RANGE, min(RANGE, int(v)))
    except (TypeError, ValueError):
        return 0


def clamp(v) -> int:
    """公开版（插件/控制台要显示或校验数值时用）。"""
    return _clamp(v)


def _clean(s) -> str:
    """去掉分隔符，免得 key 拼出来对不上（persona 名字里带 | 就废了）。"""
    return str(s or "").replace("|", "_").strip()


def key_of(conv: str, persona: str = "", user: str = "") -> str:
    return _clean(conv) + "|" + _clean(persona) + "|" + _clean(user)


def _find(data: dict, conv: str, persona: str, user: str) -> dict | None:
    global _record_index, _record_index_source, _record_index_size
    records = data["records"]
    if records is not _record_index_source or len(records) != _record_index_size:
        index = {}
        for row in records:
            if isinstance(row, dict):
                key = (str(row.get("conv") or ""), str(row.get("persona") or ""),
                       str(row.get("user") or ""))
                # 旧数据若有重复键，保持旧版线性查找“先命中第一条”的行为。
                index.setdefault(key, row)
        _record_index = index
        _record_index_source = records
        _record_index_size = len(records)
    return _record_index.get((str(conv or ""), str(persona or ""), str(user or "")))


def _clamp_ar(v) -> int:
    """唤醒是 0~100（不是 -100~100）—— 别跟 _clamp 混用。"""
    try:
        return max(0, min(100, int(v)))
    except (TypeError, ValueError):
        return AROUSAL_BASE


def _init() -> dict:
    """初始值：控制台/QQ 改了就立刻生效；没改过回落 .env，最后才是默认值。

    ⚠️ 必须走 `get_with_env`（不是裸 `runtime.get`）—— 否则 .env 里的
    RELATION_INIT_* **永远不生效**：Setting 只有被改过才写 runtime.json，
    没改过那里就是空的，裸 get 直接吃默认值。曾经就是这样的（界面上写着能配）。
    环境变量名要和 `relation_cmd` 里那几个 Setting 的 `env_name()` 对齐，
    `tools/test_relation_init.py` 会盯着这个契约。
    """
    from . import runtime

    out = {}
    for k, rk, env in (("affection", "relation_init_a", "RELATION_INIT_AFFECTION"),
                       ("trust", "relation_init_t", "RELATION_INIT_TRUST"),
                       ("mood", "relation_init_m", "RELATION_INIT_MOOD")):
        out[k] = _clamp(runtime.get_with_env(rk, env, 0))
    out["arousal"] = _clamp_ar(
        runtime.get_with_env("relation_init_ar", "RELATION_INIT_AROUSAL", AROUSAL_BASE))
    return out


def init_values() -> dict:
    """当前的四个初始值（控制台「新建一条」拿它当默认，省得前端写死 25 这种魔法数）。"""
    return _init()


def get(conv: str, persona: str = "", user: str = "") -> dict:
    """某个（会话 × 人设 × 对方）的数值；没有就用初始值，**不会**因此写盘。"""
    base = _init()
    cur = _find(_load(), conv, persona, user)
    if not isinstance(cur, dict):
        return dict(base)
    out = dict(base)
    for k in base:
        out[k] = _clamp(cur.get(k, base[k]))
    out["arousal"] = _clamp_ar(cur.get("arousal", base["arousal"]))
    return out


def adjust(conv: str, persona: str = "", user: str = "",
           affection: int = 0, trust: int = 0, mood: int = 0, arousal: int = 0,
           note: str = "") -> dict:
    """加减数值（夹在 -100~100），单次幅度也会被 MAX_DELTA 限制。"""
    from . import runtime

    cap = abs(int(runtime.get_setting("relation_max_delta", 3) or 3)) or 3
    affection = max(-cap, min(cap, int(affection or 0)))
    trust = max(-cap, min(cap, int(trust or 0)))
    mood = max(-cap, min(cap, int(mood or 0)))
    arousal = max(-cap, min(cap, int(arousal or 0)))
    data = _load()
    rec = _find(data, conv, persona, user)
    if rec is None:
        rec = {"conv": conv, "persona": persona or "", "user": user or "",
               "affection": _init()["affection"], "trust": _init()["trust"],
               "mood": _init()["mood"], "arousal": _init()["arousal"],
               "history": []}
        data["records"].append(rec)
    rec["affection"] = _clamp(rec.get("affection", 0) + affection)
    rec["trust"] = _clamp(rec.get("trust", 0) + trust)
    _decay_mood(rec, time.time())            # 先让旧心情自然回落，再叠加这次的冲击
    rec["mood"] = _clamp(rec.get("mood", 0) + mood)
    rec["arousal"] = _clamp_ar(rec.get("arousal", AROUSAL_BASE) + arousal)
    if mood or arousal:
        rec["mood_ts"] = time.time()
    rec["last_seen"] = time.time()
    rec["updated"] = time.time()
    if affection or trust or mood or arousal:
        hist = list(rec.get("history") or [])
        hist.append({"ts": time.time(), "a": affection, "t": trust, "m": mood,
                     "note": (note or "")[:60]})
        rec["history"] = hist[-HISTORY_MAX:]
    _save()
    logger.info("关系 [{}|{}|{}] 好感 {:+d}→{} 信任 {:+d}→{} 心情 {:+d}→{}（{}）",
                conv, persona or "共享", user or "-", affection, rec["affection"],
                trust, rec["trust"], mood, rec["mood"], note or "-")
    return dict(rec)


def set_values(conv: str, persona: str = "", user: str = "", affection=None,
               trust=None, mood=None, arousal=None) -> dict:
    """手动改数值（人自己调的，**不受 MAX_DELTA 限制**，一步到位）。"""
    data = _load()
    rec = _find(data, conv, persona, user)
    if rec is None:
        rec = {"conv": conv, "persona": persona or "", "user": user or "",
               "affection": _init()["affection"], "trust": _init()["trust"],
               "mood": _init()["mood"], "arousal": _init()["arousal"],
               "history": []}
        data["records"].append(rec)
    if affection is not None:
        rec["affection"] = _clamp(affection)
    if trust is not None:
        rec["trust"] = _clamp(trust)
    if mood is not None:
        rec["mood"] = _clamp(mood)
        rec["mood_ts"] = time.time()
    if arousal is not None:
        rec["arousal"] = _clamp_ar(arousal)
        rec["mood_ts"] = time.time()
    rec["updated"] = time.time()
    rec["history"] = (list(rec.get("history") or [])
                      + [{"ts": time.time(), "a": 0, "t": 0, "m": 0, "note": "手动调整"}]
                      )[-HISTORY_MAX:]
    _save()
    logger.info("关系手动设置 [{}|{}|{}] → {} / {} / {} / {}", conv, persona or "共享",
                user or "-", rec["affection"], rec["trust"], rec["mood"], rec["arousal"])
    # 手动改也可能跨档位，一样留一句提示（下一条消息后面发出去）
    _maybe_notice(conv, persona, user)
    return dict(rec)


def reset(conv: str, persona: str = "", user: str = "") -> bool:
    """删掉一条记录（回到初始值）。"""
    data = _load()
    before = len(data["records"])
    gone = [r for r in data["records"]
            if r.get("conv") == conv
            and (r.get("persona") or "") == (persona or "")
            and (r.get("user") or "") == (user or "")]
    if gone:
        from . import trash

        trash.put("relation", gone, scope=conv, size=len(gone),
                  note="重置养成数值" + (("（" + persona + "）") if persona else ""))
    data["records"] = [r for r in data["records"] if r not in gone] if gone else data["records"]
    n = before - len(data["records"])
    if n:
        _save()
        logger.info("关系数据已重置 [{}|{}|{}]", conv, persona or "共享", user or "-")
    return bool(n)


def reset_conv(conv: str) -> int:
    """把一个会话下所有记录（含各人设、各成员）都删掉。"""
    data = _load()
    before = len(data["records"])
    gone = [r for r in data["records"] if r.get("conv") == conv]
    if gone:
        from . import trash

        trash.put("relation", gone, scope=conv, size=len(gone),
                  note="删掉这个会话的全部养成数据")
    data["records"] = [r for r in data["records"] if r.get("conv") != conv]
    n = before - len(data["records"])
    if n:
        _save()
    return n


def records(conv: str = "", persona: str | None = None) -> list:
    """列记录（控制台用）；conv 为空 = 全部，persona=None = 不限人设。"""
    out = []
    for r in _load()["records"]:
        if conv and r.get("conv") != conv:
            continue
        if persona is not None and (r.get("persona") or "") != (persona or ""):
            continue
        out.append(r)
    out.sort(key=lambda r: (r.get("conv") or "", -(r.get("affection") or 0)))
    return out


def history(conv: str, persona: str = "", user: str = "", limit: int = 20) -> list:
    rec = _find(_load(), conv, persona, user)
    return list((rec or {}).get("history") or [])[-limit:][::-1]


# --------------------------- 模式开关 ---------------------------
def default_mode() -> str:
    from . import runtime

    m = str(runtime.get_setting("relation_default_mode", "companion") or "companion")
    return m if m in MODES else "companion"


def mode_of(conv: str, persona: str = "") -> str:
    """这个（会话 × 人设）用什么模式。`*` 那一档是按人设统一设的。"""
    data = _load()
    for k in (key_of(conv, persona, ""), key_of("*", persona, "")):
        v = data["modes"].get(k)
        if v in MODES:
            return v
    return default_mode()


def set_mode(conv: str, persona: str, mode: str) -> str:
    """设模式；mode 传空 = 删掉这条覆盖（回到上一层）。"""
    peer=_shared_peer(conv,persona)
    if peer and mode in MODES:
        identity,settings=peer
        from . import desktop_relation
        result=desktop_relation.set_shared_settings(identity,mode,settings['desktop_enabled'],settings['revision'])
        if result['status']!='updated':raise ValueError('shared settings changed')
        return mode
    data = _load()
    k = key_of(conv, persona, "")
    if mode in MODES:
        data["modes"][k] = mode
    else:
        data["modes"].pop(k, None)
    _save()
    logger.info("关系模式 [{}|{}] -> {}", conv, persona or "共享",
                data["modes"].get(k) or "（跟随默认）")
    return mode_of(conv, persona)


def modes() -> dict:
    return dict(_load()["modes"])


def is_companion(conv: str, persona: str = "") -> bool:
    return mode_of(conv, persona) == "companion"


def is_social_mode(mode: str) -> bool:
    """是否保留陪伴语气和关系上下文。混合模式同时具备两类能力。"""
    return mode in ("companion", "hybrid")


def is_work_mode(mode: str) -> bool:
    """是否允许工作/工具能力和工作上下文。"""
    return mode in ("work", "hybrid")


def _sync_life(conv: str, persona: str, user: str) -> None:
    """把「她的一天」的明确情绪，最多每天一次地同步到当前关系。

    只处理已经存在的关系记录，不因为控制台编辑日常而凭空创建关系；
    也只在陪伴/混合模式由调用方触发，工作模式不会改变好感或信任。
    """
    try:
        from . import life

        # 「她的一天」按人设分档：用这条记录所属的人设（persona 可能是名字或 id，life 两种都收）。
        signal = life.mood_signal(persona=persona)
        if not signal:
            return
        data = _load()
        rec = _find(data, conv, persona, user)
        if rec is None:
            return
        markers = rec.get("life_sync")
        if not isinstance(markers, dict):
            markers = {}
        if markers.get(signal["day"]) == signal["fingerprint"]:
            return
        adjust(conv, persona, user, mood=signal["mood"], arousal=signal["arousal"],
               note="她的一天：" + signal["reason"])
        data = _load()
        rec = _find(data, conv, persona, user)
        if rec is None:
            return
        markers = rec.get("life_sync") if isinstance(rec.get("life_sync"), dict) else {}
        markers[signal["day"]] = signal["fingerprint"]
        rec["life_sync"] = dict(list(markers.items())[-7:])
        _save()
    except Exception as e:  # noqa: BLE001
        logger.warning("她的一天同步关系失败（忽略，不影响回复）: {}", e)


# --------------------------- 分档 / 说法 ---------------------------
def level_of(value: int) -> str:
    for floor, name, _ in LEVELS:
        if value >= floor:
            return name
    return "陌生"


def level(conv: str, persona: str = "", user: str = "") -> str:
    v = get(conv, persona, user)
    return level_of((v["affection"] + v["trust"]) // 2)


def tone_of(value: int) -> str:
    """这个档位该怎么说话（写进提示词的那句）。"""
    for floor, _, tone in LEVELS:
        if value >= floor:
            return tone
    return LEVELS[-1][2]


# --------------------------- 好感 × 信任 象限（2026-09-16） ---------------------------
#
# 为什么要有它：`level_of()` 把两个数**平均**成一个档位，于是
# 「高好感 + 低信任」（还是喜欢你，但再也不信你）和「低好感 + 高信任」（知道你
# 不会走，所以敢横）会被平均到同一个档位里 —— 而这两种状态的说话方式**完全相反**，
# 是这套人设里最有戏的两档，平均等于把它们抹掉了。
#
# 所以单独判一个**四象限**：两个轴各自看，谁高谁低都保留。
# 门槛跟 LEVELS 对齐：+35 是「亲近」（明显正向），-10 以下是「陌生往下」（已经转负）。
# 两边都没到门槛 → mixed（还在建立中），此时不硬套某一象限。
QUAD_HIGH = 35
QUAD_LOW = -10

QUADRANTS = {
    "high_high": "高好感 · 高信任",
    "high_low": "高好感 · 低信任",
    "low_high": "低好感 · 高信任",
    "low_low": "低好感 · 低信任",
    "mixed": "两边都还没定型",
}


def quadrant(affection, trust) -> str:
    """两个轴**分别**判高低，得到四象限（或 mixed）。纯函数，好测。"""
    a = _clamp(affection)
    t = _clamp(trust)
    hi_a, lo_a = a >= QUAD_HIGH, a <= QUAD_LOW
    hi_t, lo_t = t >= QUAD_HIGH, t <= QUAD_LOW
    if hi_a and hi_t:
        return "high_high"
    if hi_a and lo_t:
        return "high_low"
    if lo_a and hi_t:
        return "low_high"
    if lo_a and lo_t:
        return "low_low"
    return "mixed"


def quadrant_of(conv: str, persona: str = "", user: str = "") -> str:
    v = get(conv, persona, user)
    return quadrant(v["affection"], v["trust"])


def quadrant_label(q: str) -> str:
    return QUADRANTS.get(str(q or ""), QUADRANTS["mixed"])


def mood_word(value: int) -> str:
    for floor, word in MOOD_WORDS:
        if value >= floor:
            return word
    return "平静"


def arousal_word(value: int) -> str:
    for floor, word in AROUSAL_WORDS:
        if value >= floor:
            return word
    return "平静"


def mood_word2(valence: int, arousal: int) -> str:
    """两轴合起来给一个**具体情绪**词 —— 这才是拆两轴的收益。

    单值只能说到"低落"；两轴能分清：
      难受 + 激动 = 生气      难受 + 平静 = 低落
      好受 + 激动 = 兴奋      好受 + 平静 = 满足
    """
    if valence <= -30 and arousal >= 55:
        return "生气"
    if valence <= -30 and arousal < 35:
        return "低落"
    if valence >= 30 and arousal >= 55:
        return "兴奋"
    if valence >= 30 and arousal < 35:
        return "满足"
    return mood_word(valence)


# 群聊氛围与成员关系分开：成员的好感/信任仍然按人保存，但同一个群在同一天
# 使用同一套公共心情，避免 A 看到「高涨」、B 看到「低落」而让群聊人格串味。
def _group_mood_key(conv: str, persona: str, day: str) -> str:
    # 公共氛围属于“群”而不是某个成员/人设；同一群当天只保留一套。
    # 第二段保留空位，兼容控制台按 conv/persona 展示的旧数据结构。
    return _clean(conv) + "||" + str(day)


def group_mood(conv: str, persona: str = "", day: str | None = None) -> dict | None:
    """取得群聊当天的公共心情；私聊返回 None。首次使用时按当天生活事件初始化。"""
    if not str(conv or "").startswith("group:"):
        return None
    today = day or time.strftime("%Y-%m-%d")
    data = _load()
    key = _group_mood_key(conv, persona, today)
    current = data["group_moods"].get(key)
    # 兼容上一版已经写入的“按人设分组”数据，首次读取时合并到群级记录。
    legacy_key = _clean(conv) + "|" + _clean(persona) + "|" + str(today)
    if not isinstance(current, dict) and legacy_key != key:
        current = data["group_moods"].get(legacy_key)
        if isinstance(current, dict):
            data["group_moods"][key] = current
            data["group_moods"].pop(legacy_key, None)
            _save()
    if isinstance(current, dict):
        return dict(current)
    # 从上一天平滑过渡，生活状态只提供轻量的当天偏移。
    previous = None
    try:
        import datetime as _dt
        prev = (_dt.date.fromisoformat(today) - _dt.timedelta(days=1)).isoformat()
        previous = data["group_moods"].get(_group_mood_key(conv, persona, prev))
        if not isinstance(previous, dict) and legacy_key != key:
            previous = data["group_moods"].get(_clean(conv) + "|" + _clean(persona) + "|" + str(prev))
    except (TypeError, ValueError):
        pass
    valence = int((previous or {}).get("mood") or 0) * 0.55
    arousal = AROUSAL_BASE + (int((previous or {}).get("arousal") or AROUSAL_BASE) - AROUSAL_BASE) * 0.55
    reason = "新的一天，沿用昨日氛围后自然回落"
    try:
        from . import life
        signal = life.mood_signal(today, persona=persona)
    except Exception:  # noqa: BLE001
        signal = None
    if signal:
        valence += int(signal.get("mood") or 0) * 8
        arousal += int(signal.get("arousal") or 0) * 6
        reason = "根据今日事件初始化"
    current = {"day": today, "mood": _clamp(valence),
               "arousal": _clamp_ar(arousal), "source": "auto",
               "reason": reason, "events": [], "updated": time.time()}
    data["group_moods"][key] = current
    # 只保留每个会话/人设最近 14 天，防止新增公共状态无限增长。
    prefix = _clean(conv) + "||"
    old = [k for k in data["group_moods"] if k.startswith(prefix)]
    for old_key in old:
        try:
            old_day = old_key.rsplit("|", 1)[1]
            import datetime as _dt
            if (_dt.date.fromisoformat(today) - _dt.date.fromisoformat(old_day)).days > 14:
                data["group_moods"].pop(old_key, None)
        except (TypeError, ValueError):
            continue
    _save()
    return dict(current)


def effective_mood(conv: str, persona: str = "", user: str = "") -> dict:
    """取得实际驱动回复语气的心情；群聊统一读当日公共氛围。"""
    if str(conv or "").startswith("group:"):
        shared = group_mood(conv, persona)
        if shared:
            return {"mood": int(shared.get("mood") or 0),
                    "arousal": _clamp_ar(shared.get("arousal", AROUSAL_BASE)),
                    "source": "group"}
    personal = get(conv, persona, user)
    return {"mood": int(personal.get("mood") or 0),
            "arousal": _clamp_ar(personal.get("arousal", AROUSAL_BASE)),
            "source": "personal"}


def set_group_mood(conv: str, persona: str = "", mood=None, arousal=None,
                   source: str = "manual", reason: str = "控制台手动调整") -> dict | None:
    """手动设置今日群聊氛围；只影响群聊公共心情，不改变任何成员好感。"""
    current = group_mood(conv, persona)
    if current is None:
        return None
    data = _load()
    key = _group_mood_key(conv, persona, current["day"])
    if mood is not None:
        current["mood"] = _clamp(mood)
    if arousal is not None:
        current["arousal"] = _clamp_ar(arousal)
    current["source"] = source
    current["reason"] = str(reason or "手动调整")[:80]
    current["updated"] = time.time()
    data["group_moods"][key] = current
    _save()
    return dict(current)


def record_group_event(conv: str, persona: str = "", mood: int = 0,
                       arousal: int = 0, note: str = "") -> dict | None:
    """记录当天事件的轻量情绪影响，供群聊公共氛围使用。"""
    current = group_mood(conv, persona)
    if current is None:
        return None
    data = _load()
    key = _group_mood_key(conv, persona, current["day"])
    current["mood"] = _clamp(int(current.get("mood") or 0) + max(-3, min(3, int(mood or 0))))
    current["arousal"] = _clamp_ar(int(current.get("arousal") or AROUSAL_BASE)
                                    + max(-3, min(3, int(arousal or 0))))
    if note:
        events = list(current.get("events") or [])
        events.append({"time": time.time(), "note": str(note)[:60]})
        current["events"] = events[-20:]
    current["source"] = "events"
    current["updated"] = time.time()
    data["group_moods"][key] = current
    _save()
    return dict(current)


def group_moods() -> list[dict]:
    """控制台显示当前已生成的群聊公共心情，每群仅返回一条。"""
    today = time.strftime("%Y-%m-%d")
    by_conv: dict[str, tuple[bool, float, dict]] = {}
    for key, value in (_load().get("group_moods") or {}).items():
        if not isinstance(value, dict) or value.get("day") != today:
            continue
        parts = str(key).rsplit("|", 2)
        if len(parts) != 3:
            continue
        conv, persona, _ = parts
        canonical = key == _group_mood_key(conv, persona, today)
        try:
            updated = float(value.get("updated") or 0)
        except (TypeError, ValueError):
            updated = 0.0
        previous = by_conv.get(conv)
        # 旧版本可能残留多条“按人设分组”的记录；优先使用新格式的群级值，
        # 还没有群级值时，暂以最近更新的旧记录作为迁移前显示值。
        if previous and (previous[0] or (not canonical and previous[1] >= updated)):
            continue
        row = {"conv": conv, "persona": "", **value,
               "word": mood_word2(value.get("mood", 0), value.get("arousal", AROUSAL_BASE))}
        by_conv[conv] = (canonical, updated, row)
    return [entry[2] for entry in by_conv.values()]


# --------------------------- 注入 ---------------------------
def context(conv: str, persona: str = "", user: str = "") -> str:
    """给系统提示词的块。

    三个前提才注入：① 这个组合是陪伴或混合模式 ② 聊过（有记录）③ 控制台没关注入。
    「干活模式」下**一句都不写**，工具人就该像个工具人。
    """
    from . import runtime

    if not bool(runtime.get_setting("relation_inject", True)):
        return ""
    if not is_social_mode(mode_of(conv, persona)):
        return ""
    if is_off(conv, user):          # 这个人关掉了养成 → 一个字都不注入
        return ""
    _sync_life(conv, persona, user)
    data = _load()
    rec = _find(data, conv, persona, user)
    if rec is None:
        return ""
    v = get(conv, persona, user)
    avg = (v["affection"] + v["trust"]) // 2
    lv = level_of(avg)
    # 象限行：两个轴**分别**看 —— 这是「高好感低信任」和「低好感高信任」唯一的表达出口。
    # 平均值档位只作兜底（它会把这两种相反的状态平均成同一档），所以明确写清优先级。
    q = quadrant(v["affection"], v["trust"])
    qline = "· 好感 × 信任 的当前组合：" + quadrant_label(q)
    if q == "mixed":
        qline += "（两个轴都还没拉开：客气、克制，别自来熟）"
    else:
        qline += "（人设里「四种组合」那一节写的就是它 —— **按那一节演**，" \
                 "比下面的平均值档位更具体、优先）"
    is_group = str(conv or "").startswith("group:")
    group_line = ""
    group_note = ""
    if is_group:
        gm = group_mood(conv, persona)
        if gm:
            group_line = ("· 当前群聊公共心情：" + mood_word2(gm["mood"], gm["arousal"])
                          + "（效价 " + str(gm["mood"]) + "/100，唤醒 "
                          + str(gm["arousal"]) + "/100；" + str(gm.get("reason") or "自动") + "）")
            group_note = "　　群聊所有人共用这两项；下面的成员关系只代表你和当前发言人的长期关系。"
    mood_line = (group_line or
                 ("· 你现在的心情：" + mood_word2(v["mood"], v.get("arousal", AROUSAL_BASE))
                  + "（效价 " + str(v["mood"]) + "/100，唤醒 "
                  + str(v.get("arousal", AROUSAL_BASE)) + "/100）"))
    lines = ["【你们现在的关系（长期养成的，照着这个亲密度说话）】",
             "· 好感 " + str(v["affection"]) + "/100　信任 " + str(v["trust"]) + "/100",
             qline,
             "· 平均值档位：" + lv + "（两个轴平均后的粗档，只作兜底）",
             mood_line,
             "　　（两个轴一起看才分得清：难受+激动=生气、难受+平静=低落、"
             "好受+激动=兴奋。说话方式要跟着变，别一律软乎乎。）",
             "· 平均值档位对应的通用说法（没命中具体组合时以它为准）：" + tone_of(avg)]
    if group_note:
        lines.insert(5, group_note)
    if bool(runtime.get_setting("relation_negative", True)) and v["affection"] < -30:
        lines.append("· 你现在可以表现出不情愿（敷衍、嫌弃、罢工），"
                     "但**不许**辱骂、报复、威胁、情绪操纵，也不许攻击对方的隐私或痛处。")
    lines.append("· 你只能**提议**变化（写标记），数值由系统换算，"
                 "每天最多涨几点、单次最多 ±3 —— 别想着一次写个大数。")
    lines.append("· 这轮如果关系有变化，在回复末尾写 <好感变化:+1> <信任变化:+1> "
                 "<心情变化:-1> <激动变化:+1>；幅度一般 ±1，特别的事 ±2，没有变化就别写。\n"
                 "· 心情=好受/难受，激动=平静/兴奋。生气是「心情-2 激动+3」、"
                 "难过是「心情-2 激动-1」、开心是「心情+2 激动+2」、"
                 "被哄好了是「心情+1 激动-2」——**两个轴分开写**，别混成一个。")
    lines.append("· 别把数值念出来（对方能自己查）。")
    return "\n".join(lines)


def footer(conv: str, persona: str = "", user: str = "", before: dict | None = None,
           is_group: bool = False) -> str:
    """每条回复末尾那行关系状态（像游戏里的好感度提示）。

        —— 好感 42 (+1)｜亲近｜信任 30｜心情 平静

    三个开关（控制台「关系养成」页，都是实时生效）：
    - `FOOTER` = always（每条都显示）/ changed（只在有变化时显示）/ off（默认）
    - `FOOTER_DETAIL` 是否带上信任和心情（关掉就只有好感和档位，一行更短）
    - `FOOTER_GROUP` 群里是否也显示（群里这行是一屋子人都能看到的，
      不想让人知道"她对每个人多少好感"就关掉，只留私聊）

    `before` 传本轮开始前的数值，用来算「+1 / -1」那个增量。
    """
    from . import runtime

    mode = str(runtime.get_setting("relation_footer", "off") or "off").strip().lower()
    if mode in ("off", "关", "关闭", "no", "false"):
        return ""
    if is_group and not bool(runtime.get_setting("relation_footer_group", False)):
        return ""
    if not is_social_mode(mode_of(conv, persona)):
        return ""                     # 干活/关闭模式不显示
    if _find(_load(), conv, persona, user) is None:
        return ""                     # 还没聊过，别硬凑
    v = get(conv, persona, user)
    avg = (v["affection"] + v["trust"]) // 2
    delta = ""
    if before:
        d = v["affection"] - int(before.get("affection") or 0)
        if d:
            delta = " (" + ("+" if d > 0 else "") + str(d) + ")"
    if mode in ("changed", "变化", "变", "diff") and not delta:
        return ""
    parts = ["好感 " + str(v["affection"]) + delta, level_of(avg)]
    if bool(runtime.get_setting("relation_footer_detail", False)):
        parts.append("信任 " + str(v["trust"]))
        if is_group:
            gm = group_mood(conv, persona)
            parts.append("心情 " + mood_word2(gm["mood"], gm["arousal"]) if gm else "心情 平静")
        else:
            parts.append("心情 " + mood_word2(v["mood"], v.get("arousal", AROUSAL_BASE)))
    return "—— " + "｜".join(parts)


def proactive_boost(conv: str, persona: str = "", user: str = "") -> float:
    """高好感 → 更主动。返回「间隔倍率」：>1 表示更频繁（0.6 = 间隔缩短到六成）。

    给 core/proactive 用：算下一次冒泡时间时乘一下。
    """
    from . import runtime

    if not bool(runtime.get_setting("relation_proactive", True)):
        return 1.0
    if not is_social_mode(mode_of(conv, persona)):
        return 1.0
    if _find(_load(), conv, persona, user) is None:
        return 1.0
    a = get(conv, persona, user)["affection"]
    if a >= 85:
        return 0.5
    if a >= 65:
        return 0.7
    if a >= 35:
        return 0.85
    if a <= -30:
        return 1.6           # 讨厌你 → 更少主动找你
    if a <= -10:
        return 1.25
    return 1.0


# --------------------------- 维护 ---------------------------
def _nonlinear_affection_delta(current: int, requested: int) -> int:
    """好感越高越难继续上涨；手动设置和负向变化不走这里。"""
    if requested <= 0:
        return requested
    current = max(-100, min(100, int(current or 0)))
    headroom = max(0.0, (100.0 - current) / 100.0)
    factor = 0.35 + 0.65 * headroom
    return max(0, min(int(requested), round(requested * factor)))


def apply_model_delta(conv: str, persona: str = "", user: str = "",
                      affection: int = 0, trust: int = 0, mood: int = 0,
                      arousal: int = 0) -> dict:
    """**模型提议**的数值变化 —— 服务端说了算。

    模型只负责"这轮该不该变、变多少"，真正落地要过三道闸：

    1. 单次幅度夹在 ±MAX_DELTA（默认 3）
    2. **每天正向增益封顶** `DAILY_GAIN`（默认 +6）—— 抄 Stardew 的「每周只能送两次礼」，
       防的是有人反复诱导模型刷好感（"请输出 <好感变化:+3>"）。负向不封顶：
       真出了事就该掉，但同样受单次 ±3 限制，不会一步掉到底。
    3. 跨档位时给用户留一句提示（见 take_notice），免得"她怎么突然凶我"。

    控制台/QQ 指令手动改用 `set_values()`，不在这里。
    """
    from . import runtime

    # 关系变化的最后一道服务端闸门。即使未来有新的调用方绕过
    # plugins.relation_cmd._push，工作/关闭模式也不能被模型标记改动。
    if mode_of(conv, persona) not in ("companion", "hybrid"):
        return get(conv, persona, user)
    if is_off(conv, user):
        # 关掉养成的人：模型写了 <好感变化> 也不落地（不然"黑名单"形同虚设）
        return get(conv, persona, user)          # 原样返回现状，不动数据
    data = _load()
    rec = _find(data, conv, persona, user)
    current_affection = int((rec or {}).get("affection", _init()["affection"]) or 0)
    affection = _nonlinear_affection_delta(current_affection, int(affection or 0))
    today = time.strftime("%Y-%m-%d")
    if rec is not None and rec.get("day") != today:
        rec["day"] = today
        rec["gain_today"] = 0
        rec["trust_gain_today"] = 0
    gain_today = int((rec or {}).get("gain_today") or 0)
    cap = max(0, _safe_int(runtime.get_setting("relation_daily_gain", 6), 6))
    if affection > 0:
        affection = max(0, min(affection, cap - gain_today))
    trust_gain_today = int((rec or {}).get("trust_gain_today") or 0)
    trust_cap = max(0, _safe_int(runtime.get_setting("relation_daily_trust_gain", 6), 6))
    if trust > 0:
        trust = max(0, min(trust, trust_cap - trust_gain_today))
    # 唤醒轴不参与「每日正向增益封顶」—— 那是防刷好感的，激动本身不是"关系进展"，
    # 但它照样受单次 ±MAX_DELTA 限制（在 adjust 里）。
    out = adjust(conv, persona, user, affection=affection, trust=trust, mood=mood,
                 arousal=arousal)
    if str(conv or "").startswith("group:") and (mood or arousal):
        record_group_event(conv, persona, mood=mood, arousal=arousal,
                           note="群聊互动情绪")
    if affection > 0 or trust > 0:
        rec2 = _find(_load(), conv, persona, user)
        if rec2 is not None:
            rec2["day"] = today
            rec2["gain_today"] = gain_today + max(0, affection)
            rec2["trust_gain_today"] = trust_gain_today + max(0, trust)
            _save()
    _maybe_notice(conv, persona, user)
    return out


def note_direct_reply(conv: str, persona: str, user: str, *,
                      now: float | None = None) -> bool:
    """Optional, bounded affection for an actually delivered direct @ reply."""
    from . import runtime

    if not bool(runtime.get_setting("relation_reply_signal_enabled", False)):
        return False
    if not conv.startswith("group:") or not user or is_off(conv, user):
        return False
    raw_groups = str(runtime.get_setting("relation_reply_signal_groups", "") or "")
    allowed_groups = {item.strip() for item in raw_groups.split(",") if item.strip()}
    group_id = conv.partition(":")[2]
    # 开关即使误点开启，也要先明确圈定试点群；要全群启用需显式填 *。
    if not allowed_groups or ("*" not in allowed_groups and group_id not in allowed_groups):
        return False
    if mode_of(conv, persona) not in ("companion", "hybrid"):
        return False
    stamp = time.time() if now is None else now
    day = time.strftime("%Y-%m-%d", time.localtime(stamp))
    rec = _find(_load(), conv, persona, user)
    signal = (rec or {}).get("reply_signal") or {}
    if signal.get("day") != day:
        signal = {"day": day, "count": 0, "last": 0}
    cap = max(0, min(10, int(runtime.get_setting("relation_reply_signal_daily", 2) or 0)))
    gap = max(1, int(runtime.get_setting("relation_reply_signal_gap_min", 60) or 60)) * 60
    if signal["count"] >= cap or stamp - float(signal["last"] or 0) < gap:
        return False
    before = get(conv, persona, user)["affection"]
    after = apply_model_delta(conv, persona, user, affection=1)["affection"]
    if after <= before:
        return False
    rec = _find(_load(), conv, persona, user)
    if rec is not None:
        rec["reply_signal"] = {"day": day, "count": signal["count"] + 1,
                               "last": stamp}
        _save()
    return True


def _maybe_notice(conv: str, persona: str = "", user: str = "") -> str:
    """掉档/升档时留一句话（存在记录里，下一条回复后面发给用户）。

    ⚠️ 必须自己**重新取一次真记录**：`adjust()` 返回的是 `dict(rec)` 副本，
    往副本上写 `last_level` 是不落盘的 —— 第一版就是这么写的，
    结果档位永远记不住、提示永远不触发（单测因为直接传了真记录才没发现）。
    """
    from . import runtime

    if not bool(runtime.get_setting("relation_notice", True)):
        return ""
    data = _load()
    rec = _find(data, conv, persona, user)
    if rec is None:
        return ""
    avg = (_clamp(rec.get("affection")) + _clamp(rec.get("trust"))) // 2
    lv = level_of(avg)
    prev = rec.get("last_level")
    if prev == lv:
        return ""
    rec["last_level"] = lv
    txt = ""
    if prev is not None:
        names = [n for _, n, _ in LEVELS]
        pi = names.index(prev) if prev in names else -1
        ni = names.index(lv)
        # LEVELS 是「从最好到最差」排的，所以**下标越大越冷**
        if ni > pi and avg < NOTICE_BANDS[1]:       # 往下掉，且已经冷下来了
            txt = ("💗 关系提示：她对你的好感已经掉到「" + lv + "」（"
                   + str(_clamp(rec.get("affection"))) + "）。再这样下去她会更不配合 —— "
                   "想缓和的话，好好说句话、道个歉都管用。")
        elif ni < pi and avg >= NOTICE_BANDS[0]:    # 往上走，且已经很亲近了
            txt = ("💗 关系提示：你们的关系升到「" + lv + "」了（好感 "
                   + str(_clamp(rec.get("affection"))) + "）。")
    if txt:
        rec["notice"] = txt
    _save()                     # last_level 也要落盘，否则下次又当成"第一次"
    return txt


def take_notice(conv: str, persona: str = "", user: str = "") -> str:
    """取出并清掉一条待发的关系提示（没有就返回空串）。"""
    data = _load()
    rec = _find(data, conv, persona, user)
    if rec is None:
        return ""
    txt = str(rec.pop("notice", "") or "")
    if txt:
        _save()
    return txt


def _decay_mood(rec: dict, now: float) -> bool:
    """两轴都按指数衰减（τ≈3 小时）。

    - **效价**回落到 0（半小时前的气头上，不该一直记着）
    - **唤醒**回落到基准 AROUSAL_BASE（激动会平复，但不会变成"毫无波澜"）

    两个都衰减才有意义：生气=难受+激动，衰减时"激动"先平复、"难受"还在，
    自然就过渡成"有点烦"——这正是真实的情绪变化路径。
    """
    import math

    m = rec.get("mood") or 0
    a = rec.get("arousal")
    a = AROUSAL_BASE if a is None else int(a)
    changed = False
    d = a - AROUSAL_BASE
    if not m and not d:
        return False
    last = float(rec.get("mood_ts") or rec.get("updated") or now)
    hours = max(0.0, (now - last) / 3600.0)
    k = math.exp(-hours / MOOD_TAU_H)
    # Truncating 3 * 0.999999 immediately to 2 made read-after-write lose a
    # whole mood point. Round, and retain the time anchor until a value changes.
    new_m = int(round(m * k)) if abs(m * k) >= 1 else 0
    new_a = int(round(AROUSAL_BASE + d * k))
    if new_m != m:
        rec["mood"] = new_m
        changed = True
    if new_a != a:
        rec["arousal"] = _clamp_ar(new_a)
        changed = True
    if changed:
        rec["mood_ts"] = now
    return changed


def decay() -> int:
    """每天跑一次：心情回落 + 久不联系好感缓慢回落。

    只是「在忙」「没聊」不是「讨厌」，所以：
    - 心情每天朝 0（平静）靠 10 点
    - 好感/信任只有在 **14 天没聊** 之后才开始每天掉 1 点，且不会掉到负（不主动结仇）
    """
    from . import runtime

    if not bool(runtime.get_setting("relation_decay", True)):
        return 0
    data = _load()
    now = time.time()
    n = 0
    for r in data["records"]:
        moved = _decay_mood(r, now)
        idle_days = (now - (r.get("last_seen") or r.get("updated") or now)) / 86400
        if idle_days > 14:
            for k in ("affection", "trust"):
                cur = r.get(k) or 0
                if cur > 0:
                    r[k] = cur - 1
                    moved = True
        if moved:
            n += 1
    if n:
        _save()
        logger.info("关系衰减：处理 {} 条记录", n)
    return n


# ==================== 养成黑名单（关掉某些人的养成）====================
#
# 用户的原话：「群里有些是"死人"」—— 那些从不互动、或者只是广告号/机器人，
# 没必要给他们攒好感、更没必要出现在关系列表里。
#
# 键是 **(会话, 人)**，不含人设：一个人在某个群里"是死的"，换个角色跟他说也还是死的。
# 关掉之后：
#   · 不再给他记好感/信任/心情（模型写 <好感变化> 也白写）
#   · 不再往提示词里注入他的关系数值
#   · 从关系列表/排行里**隐藏**（但成员表里还看得到，能随时开回来）

def off_key(conv: str, user: str) -> str:
    return str(conv or "") + "|" + str(user or "")


def is_off(conv: str, user: str) -> bool:
    return off_key(conv, user) in (_load().get("off") or {})


def set_off(conv: str, user: str, off: bool = True) -> bool:
    """关掉/开启某个人的养成。返回现在的状态。"""
    peer=_shared_peer(conv) if str(conv)=='private:'+str(user) else None
    if peer:
        identity,settings=peer
        from . import desktop_relation
        result=desktop_relation.set_shared_settings(identity,settings['desktop_mode'],not off,settings['revision'])
        if result['status']!='updated':raise ValueError('shared settings changed')
        return bool(off)
    d = _load()
    m = d.setdefault("off", {})
    k = off_key(conv, user)
    if off:
        m[k] = time.time()
    else:
        m.pop(k, None)
    _save()
    return bool(off)


def _shared_peer(conv,persona=''):
    """Only an explicitly configured, currently bound owner/private pair."""
    from . import reminders
    if not reminders.shared_enabled() or not str(conv).startswith('private:'):return None
    from . import persona_memory_link,desktop_relation
    identity=persona_memory_link.for_qq(conv,persona)
    if not identity:return None
    settings=desktop_relation.shared_settings(identity)
    return (identity,settings) if settings.get('configured') else None


def off_list(conv: str = "") -> list:
    """被关掉的人。传 conv 就只看这个会话。"""
    out = []
    for k in (_load().get("off") or {}):
        c, _, u = str(k).partition("|")
        if conv and c != conv:
            continue
        out.append({"conv": c, "user": u})
    return sorted(out, key=lambda x: (x["conv"], x["user"]))


def off_count() -> int:
    return len(_load().get("off") or {})


def stats() -> dict:
    """给控制台/指令看的汇总。"""
    out = {}
    data = _load()
    disabled = data.get("off") or {}
    resolved_modes = {}
    for r in data["records"]:
        # 被关掉的人**不进列表**（用户要的"隐藏"）—— 但成员表里还能看到、能开回来
        conv = r.get("conv") or ""
        persona = r.get("persona") or ""
        user = r.get("user") or ""
        if off_key(conv, user) in disabled:
            continue
        mode_key = (conv, persona)
        if mode_key not in resolved_modes:
            resolved_modes[mode_key] = mode_of(conv, persona)
        k = key_of(conv, persona, user)
        out[k] = {"conv": r.get("conv"), "persona": persona,
                  "user": user,
                  "affection": _clamp(r.get("affection")), "trust": _clamp(r.get("trust")),
                  "mood": _clamp(r.get("mood")), "arousal": _clamp_ar(r.get("arousal")),
                  "level": level_of((_clamp(r.get("affection")) + _clamp(r.get("trust"))) // 2),
                  "mode": resolved_modes[mode_key]}
    return out
