"""人设库：可以存很多个人设，随时切换。

以前只有一个人设，存在 data/persona.txt。现在是一个库：

    data/personas.json
    {
      "current": "p_ab12cd",          # **全局默认**人设（空串 = 不加额外人设）
      "items": [
        {"id": "p_ab12cd", "name": "猫娘", "text": "你是一只猫娘…",
         "keywords": ["猫娘", "小猫"],  # 可选：消息里出现任一关键词时临时启用
         "created": 1789..., "updated": 1789...,
         "card": {                        # 可选：结构化人设卡（2026-09-15 加）
           "identity": "你是谁",  "traits": ["慢热", "护食"],
           "voice": "声线/必须遵守的说话规则",
           "verbal_tics": ["……嗯", "有点麻烦呢"],   # 口癖：她确实会说的原话
           "never_say": ["作为一个 AI", "让我们来"], # 负例：绝不会说的句子
           "examples": [{"user": "今天好累", "her": "那就趴着别动了咩。"}],
           "scenario": "对话开始时的情境",
           "style_contract": "短回复风格约束",
           "group_style": "只在群聊生效的行为"
         }}
      ],
      "bindings": {                   # 按会话单独指定（2026-09-11 加）
        "group:1101447118": "p_ab12cd",   # 这个群用猫娘
        "private:2810690754": ""          # 这个人私聊明确**不要**人设
      }
    }

会话（群 / 私聊）用哪个人设，三级回落：

    ① bindings[会话]  有就用它（空串 = 这个会话明确不附加人设）
    ② current         全局默认
    ③ 都没有          → None，只用默认提示词

没有单独绑定的人设会话，还会按本轮消息里的 `keywords` 临时选人设；
显式会话绑定优先于关键词，关键词不会偷偷改掉固定绑定。

关键在于：**没绑过的会话自动跟随全局默认**，所以老用法（只设 current）
行为完全不变，绑定是纯增量。

老文件 data/persona.txt 会在第一次读取时自动迁移进来（名字叫「自定义」），
不会丢东西。

人设是**附加**在 system 提示词上的，优先级最高（见 core/prompt.py）。

## 结构化人设卡（`card`，2026-09-15 加）

`text` 是一整块自由文本，模型只能"悟"；`card` 把其中几样**必须精确**的东西
拆成字段：身份 / 性格 / 声线 / 口癖 / **绝不会说的话** / 说话样例 / 场景 /
短回复风格 / 群聊行为。

- **`card` 是可选的、纯增量**：没有 `card`（老数据、老用法）→ 渲染结果就是
  `text` 原文，**逐字不变**；有 `card` → 按固定模板渲染，`text` 非空时
  挂在后面当「补充设定」（不丢东西）。
- 为什么要负例（`never_say`）：模型会朝"它说过的话的质心"漂移，
  泛泛地写「要冷淡」没用，写「绝不会说『作为一个 AI』」才有锚。
- 为什么要样例（`examples`）：社区经验是「示例对话决定第 200 轮还立不立得住」。
- 渲染入口统一是 `render()`，`scope_text()` / `current_text()` 都走它 ——
  调用方（`core/prompt.py`）不用关心用的是卡还是自由文本。
- 控制台「人设」页有结构化编辑区；QQ 指令 `改人设` 仍然只改 `text`。
"""
import re
import time
import uuid

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "personas.json"
LEGACY = config.DATA_DIR / "persona.txt"

_cache: dict | None = None

# 结构化人设卡认识的字段（写进卡里的其它键会被忽略，不会污染提示词）
CARD_FIELDS = ("identity", "traits", "voice", "verbal_tics", "never_say",
               "examples", "scenario", "style_contract", "reply_length_mix", "group_style",
               "error_model", "error_empty", "error_voice", "error_file")
CARD_LABELS = {
    "identity": "你是谁",
    "traits": "性格",
    "voice": "声线（必须遵守）",
    "verbal_tics": "可选口头素材",
    "never_say": "你绝不会说这些",
    "examples": "说话样例",
    "scenario": "场景",
    "style_contract": "短回复风格约束",
    "reply_length_mix": "回复长度节奏",
    "group_style": "群聊行为",
    "error_model": "模型连接失败时的说法",
    "error_empty": "模型没有生成回复时的说法",
    "error_voice": "语音无法转写时的说法",
    "error_file": "文件暂时无法读取时的说法",
}
# 锚定块的正文上限（不含「（角色提醒…）你还是「XX」：」那截固定前缀）
ANCHOR_MAX = 110


def _load() -> dict:
    global _cache
    if _cache is not None:
        return _cache
    raw = jsonstore.load(FILE, {})
    data = raw if isinstance(raw, dict) else {}
    data.setdefault("current", "")
    items = data.get("items")
    data["items"] = items if isinstance(items, list) else []
    binds = data.get("bindings")
    data["bindings"] = binds if isinstance(binds, dict) else {}
    _cache = data
    _migrate_legacy()
    return _cache


def _migrate_legacy() -> None:
    """把老的 data/persona.txt 收编成一个人设。"""
    if _cache is None or _cache["items"]:
        return
    try:
        text = LEGACY.read_text(encoding="utf-8").strip()
    except OSError:
        return
    if not text:
        return
    item = _new_item("自定义", text)
    _cache["items"].append(item)
    _cache["current"] = item["id"]
    _save()
    try:
        LEGACY.rename(LEGACY.with_suffix(".txt.bak"))
    except OSError:
        pass
    logger.info("已把 data/persona.txt 迁移成人设「自定义」")


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _cache, indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("人设库保存失败: {}", e)


def _new_item(name: str, text: str, card: dict | None = None, keywords=None) -> dict:
    now = time.time()
    item = {"id": "p_" + uuid.uuid4().hex[:8], "name": name.strip()[:20] or "未命名",
            "text": text.strip(), "created": now, "updated": now}
    norm = normalize_card(card)
    if norm:
        item["card"] = norm
    kws = normalize_keywords(keywords)
    if kws:
        item["keywords"] = kws
    return item


# --------------------- 结构化人设卡：解析 / 渲染 ---------------------
_SEP = re.compile(r"[\n、,，;；|]+")
_EX_HEAD = re.compile(r"^(?:对方|用户|user|她|你|her)\s*[:：]\s*")


def _as_list(v) -> list:
    """把「列表」或「一行一条 / 顿号分隔的一段文本」统一成字符串列表。"""
    if isinstance(v, (list, tuple)):
        out = []
        for x in v:
            s = str(x or "").strip()
            if s:
                out.append(s)
        return out
    if isinstance(v, str):
        return [p.strip() for p in _SEP.split(v) if p.strip()]
    return []


def normalize_keywords(raw) -> list:
    """把人设触发词洗成去重后的短字符串列表。"""
    out = []
    seen = set()
    for x in _as_list(raw):
        s = str(x or "").strip()[:30]
        key = s.casefold()
        if s and key not in seen:
            seen.add(key)
            out.append(s)
        if len(out) >= 20:
            break
    return out


def keywords_of(item: dict | None) -> list:
    """这个人设的触发关键词（老数据没有时返回空列表）。"""
    return normalize_keywords((item or {}).get("keywords"))


def match_keyword(text: str) -> dict | None:
    """按本轮消息命中一个人设；关键词越长优先，避免短词抢走长词。"""
    hay = str(text or "").casefold()
    if not hay:
        return None
    data = _load()
    current_id = str(data.get("current") or "")
    hits = []
    for it in data["items"]:
        for kw in keywords_of(it):
            if kw.casefold() in hay:
                hits.append((len(kw), int(it.get("id") == current_id),
                             float(it.get("updated") or 0), it))
    if not hits:
        return None
    return max(hits, key=lambda x: (x[0], x[1], x[2]))[-1]


def _as_examples(v) -> list:
    """样例统一成 `[{"user": 对方说的, "her": 她说的}]`。

    控制台/接口传进来的可能是 `list[dict]`，也可能是一段文本，两种都认：
        - "今天好累 => 那就趴着别动了咩"
        - "对方：今天好累　你：那就趴着别动了咩"
        - "你：那就趴着别动了咩"
    解析不出来的整行会落在「对方」那一栏，宁可留下也不丢内容。
    """
    if not v:
        return []
    raw = list(v) if isinstance(v, (list, tuple)) else str(v).splitlines()
    out = []
    for item in raw:
        if isinstance(item, dict):
            u = re.sub(r"\s+", " ", str(item.get("user") or item.get("q") or "")).strip()[:60]
            h = re.sub(r"\s+", " ", str(item.get("her") or item.get("a") or "")).strip()[:60]
            if u or h:
                out.append({"user": u, "her": h})
            if len(out) >= 6:
                break
            continue
        s = str(item or "").strip().lstrip("-·*—").strip()
        if not s:
            continue
        parts = re.split(r"\s*(?:=>|->|→|｜|\|)\s*", s, maxsplit=1)
        if len(parts) == 1:
            # 没有分隔符 → 再找「你：」把两半切开
            m = re.search(r"(?:^|\s)[（(]?你[）)]?\s*[:：]\s*", s)
            parts = [s[:m.start()], s[m.end():]] if m else [s, ""]
        u = re.sub(r"\s+", " ", _EX_HEAD.sub("", parts[0])).strip()[:60]
        h = re.sub(r"\s+", " ", _EX_HEAD.sub("", parts[1])).strip()[:60] if len(parts) > 1 else ""
        if u or h:
            out.append({"user": u, "her": h})
        if len(out) >= 6:
            break
    return out


def normalize_card(raw) -> dict:
    """把外部传进来的卡洗成规范形状，只留认识的字段、丢掉空值。

    反过来说：**全空的卡会被洗成 `{}`** —— 调用方据此把 `card` 整个删掉，
    让这个人设回到"纯自由文本"模式（存储不会留一个空壳）。
    """
    if not isinstance(raw, dict):
        return {}
    out = {}
    for k in ("identity", "voice", "scenario", "style_contract", "reply_length_mix", "group_style",
              "error_model", "error_empty", "error_voice", "error_file"):
        s = str(raw.get(k) or "").strip()
        if s:
            out[k] = s[:160] if k.startswith("error_") else (s[:180] if k == "reply_length_mix" else s)
    for k in ("traits", "verbal_tics", "never_say"):
        lst = _as_list(raw.get(k))
        if lst:
            out[k] = lst
    ex = _as_examples(raw.get("examples"))
    if ex:
        out["examples"] = ex
    return out


def card_of(item: dict | None) -> dict:
    """这个人设的卡（没有/全空 → `{}`）。**不改数据**，只在读的时候洗。"""
    return normalize_card((item or {}).get("card"))


def has_card(item: dict | None) -> bool:
    return bool(card_of(item))


def render(item: dict | None) -> str:
    """这个人设**最终拼进提示词**的正文。

    ⚠️ 没有卡（老数据）时必须**逐字返回 `text`** —— 这是向后兼容的硬契约，
    有专门的单测钉着（改了就等于把所有老人设的性格改了）。
    """
    if not item:
        return ""
    # 允许在保留旧版原文的同时，为模型使用一份经过整理的新版提示词。
    # 这样编辑人设时不必破坏旧数据，也能避免旧示例继续把模型带回固定口头禅。
    source = item.get("prompt_text")
    if source is None:
        source = item.get("text") or ""
    text = str(source)
    card = card_of(item)
    if not card:
        return text
    lines = []
    if card.get("examples"):
        lines.append("· 说话样例：")
        for ex in card["examples"]:
            if ex.get("user"):
                lines.append("  对方：" + ex["user"])
            if ex.get("her"):
                lines.append("  你：" + ex["her"])
    if card.get("identity"):
        lines.append("· 你是谁：" + card["identity"])
    if card.get("traits"):
        lines.append("· 性格：" + "、".join(card["traits"]))
    if card.get("voice"):
        lines.append("· 声线（必须遵守）：" + card["voice"])
    if card.get("style_contract"):
        lines.append("· 短回复风格约束：" + card["style_contract"][:200])
    if card.get("reply_length_mix"):
        lines.append("· 回复长度节奏（参考）：" + card["reply_length_mix"][:180])
    if card.get("verbal_tics"):
        # 口癖是可选素材，不要把一长串固定短语渲染成逐轮任务。
        lines.append("· 可选口头素材（自然时最多用一个）：" +
                     "、".join(card["verbal_tics"][:6]))
    if card.get("never_say"):
        lines.append("· 你绝不会说这些：" + "、".join(card["never_say"]))
    if card.get("scenario"):
        lines.append("· 场景：" + card["scenario"])
    body = text.strip()
    if not lines:
        # Operational-only fields (group/error wording) do not rewrite an
        # otherwise free-text persona or silently trim its formatting.
        return text
    out = "\n".join(lines)
    if body:
        out += "\n\n【补充设定】\n" + body
    return out


# --------------------------- 读 ---------------------------
def items() -> list:
    return list(_load()["items"])


def get(id_or_name: str) -> dict | None:
    """按 id 或名字找（名字支持部分匹配）。"""
    key = (id_or_name or "").strip()
    if not key:
        return None
    data = _load()
    for it in data["items"]:
        if it["id"] == key:
            return it
    low = key.lower()
    for it in data["items"]:                       # 先精确
        if it["name"].lower() == low:
            return it
    for it in data["items"]:                       # 再包含
        if low in it["name"].lower():
            return it
    return None


def current() -> dict | None:
    data = _load()
    cid = data.get("current") or ""
    if not cid:
        return None
    for it in data["items"]:
        if it["id"] == cid:
            return it
    return None


def current_text() -> str:
    """当前启用的人设正文（**过 render()**：有卡用卡，没卡就是 text 原文）。"""
    return render(current())


def current_name() -> str:
    cur = current()
    return (cur or {}).get("name", "") or ""


# --------------------- 按会话取人设（群 / 私聊各一份） ---------------------
def _by_id(pid: str) -> dict | None:
    if not pid:
        return None
    for it in _load()["items"]:
        if it["id"] == pid:
            return it
    return None


def for_scope(scope: str, text: str = "") -> dict | None:
    """这个会话**实际生效**的人设（群 / 私聊分开）。

    就是扫码顺序：本会话绑定 -> 全局默认 -> 没有。
    """
    data = _load()
    key = (scope or "").strip()
    if key and key in data["bindings"]:
        pid = str(data["bindings"][key] or "")
        if not pid:
            return None                  # 显式设成「不用人设」
        it = _by_id(pid)
        if it is not None:
            return it
        logger.warning("会话 {} 绑定的人设 {} 已不存在，回落到全局默认", key, pid)
    hit = match_keyword(text)
    return hit if hit is not None else current()


def scope_text(scope: str, text: str = "") -> str:
    """这个会话生效的人设正文（同样过 `render()`）。"""
    return render(for_scope(scope, text))


def scope_name(scope: str, text: str = "") -> str:
    return (for_scope(scope, text) or {}).get("name", "") or ""


def _legacy_names(item: dict) -> list[str]:
    previous = item.get("previous_names")
    previous = previous if isinstance(previous, (list, tuple)) else []
    return list(dict.fromkeys(name for name in [item.get("name"), *previous]
                              if isinstance(name, str) and name))


def memory_keys(item: dict | None) -> tuple[str, ...]:
    """Stable ID plus unambiguous legacy names, without rewriting QQ data."""
    if not item or not item.get("id"):
        return ()
    pid = str(item["id"])
    names = _legacy_names(item)
    roles = items()
    ids = {str(row.get("id")) for row in roles}
    retired = _load().get("retired_aliases", {})
    retired = retired if isinstance(retired, dict) else {}
    safe = []
    for name in names:
        if name in ids or name in safe:
            continue
        owners = {str(row.get("id")) for row in roles if name in _legacy_names(row)}
        old_owners = retired.get(name, [])
        if isinstance(old_owners, list):
            owners.update(owner for owner in old_owners if isinstance(owner, str))
        if owners == {pid}:
            safe.append(name)
    return (pid, *safe)


# --------------------- 角色锚定（抗漂移，2026-09-15） ---------------------
#
# 为什么要它：人设拼在系统提示词**最前面**，而模型对 system 的注意力**随轮次几何衰减**
# （Kim et al., COLM 2024：LLaMA2-70B 8 轮内就明显漂；模型越大漂越多）。
# 长对话里她就开始"变回通用助手"。主流解法是"隔几轮把最容易漂的那几条约束
# 在**贴近当前这一轮**的位置重申一次"—— 实测 K=20 能降 47% 漂移、只多 8% token。
#
# 两条经验照着做了：
#   ① **不要**逐字重注整段人设（大段重复反而触发注意力抑制）→ 只取 60~120 字
#   ② 口吻是"继续你的角色"而不是"纠正"→ 别让它把这段当成一条新指令

def anchor_text(scope: str = "", limit: int = ANCHOR_MAX, text: str = "") -> str:
    """这个会话的「角色锚定」短句（没启用人设 → 空串）。

    优先从结构化卡里抽最抗漂的三样：声线、口癖、**绝不会说的话**；
    没有卡就从自由文本里截一段（老人的设也照样受益）。
    """
    it = for_scope(scope, text)
    if not it:
        return ""
    name = str(it.get("name") or "").strip() or "（无人设名）"
    card = card_of(it)
    bits = []
    if card.get("voice"):
        bits.append("说话" + card["voice"])
    if card.get("style_contract"):
        bits.append("风格「" + card["style_contract"][:200] + "」")
    if card.get("verbal_tics"):
        bits.append("可选口吻「" + "」「".join(card["verbal_tics"][:2]) + "」")
    if card.get("never_say"):
        bits.append("绝不说「" + "」「".join(card["never_say"][:3]) + "」")
    if not bits:
        bits.append(" ".join(str(it.get("text") or "").split()))
    body = "；".join(b for b in bits if b).strip()
    if limit and limit > 0 and len(body) > limit:
        body = body[:limit].rstrip(" 　，,；;、。.!！") + "…"
    head = "（角色提醒：继续你的角色，别变回通用助手）你还是「" + name + "」"
    return (head + "：" + body) if body else head


def group_style(scope: str = "", text: str = "") -> str:
    """只取当前人设的群聊行为，不把群规则泄漏到私聊。"""
    card = card_of(for_scope(scope, text))
    return str(card.get("group_style") or "").strip()[:500]


def error_line(scope: str, kind: str, text: str = "") -> str:
    """Optional one-line persona wording for a truthful, non-model error path."""
    if kind not in {"model", "empty", "voice", "file"}:
        return ""
    card = card_of(for_scope(scope, text))
    line = str(card.get("error_" + kind) or "")
    return re.sub(r"\s+", " ", line).strip()[:160]


def _extract_free_text_voice_anchor(item: dict | None, text: str = "", limit: int = 340) -> str:
    """为纯自由文本人设（未填结构化卡）自动提取精炼的「末尾角色声线与说话样例锚点」。"""
    if not item:
        return ""
    raw = str(item.get("prompt_text") if item.get("prompt_text") is not None else (item.get("text") or "")).strip()
    if not raw:
        return ""
    name = str(item.get("name") or "").strip()

    # 1. 提取身份/称呼/声线关键句（跳过规则禁令行与 Markdown 标题）
    voice_bits: list[str] = []
    in_examples = False
    example_lines: list[str] = []
    for raw_line in raw.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if re.match(r"^#{1,4}\s*.*(?:示例|样例|对话)", line):
            in_examples = True
            continue
        if re.match(r"^#{1,4}\s+", line):
            in_examples = False
            continue
        if in_examples:
            example_lines.append(line)
            continue
        if line.startswith(("-", "*", "•", "·")):
            continue
        if len(voice_bits) < 2 and len(line) >= 8:
            if any(k in line for k in ("自称", "叫对方", "嘴硬", "性格", "声线", "清醒", "口吻")) or not voice_bits:
                voice_bits.append(re.sub(r"\*\*", "", line)[:90])

    # 2. 解析纯文本中的「对方/主人：... / 角色：...」示例对
    pairs: list[tuple[str, str]] = []
    pending_u = ""
    for line in example_lines:
        m_u = re.match(r"^(?:主人|对方|用户)\s*[:：]\s*(.+)$", line)
        if m_u:
            pending_u = m_u.group(1).strip()
            continue
        m_h = re.match(r"^(?:你|她|" + (re.escape(name) if name else r"[\u4e00-\u9fffA-Za-z0-9_]{1,12}") + r")\s*[:：]\s*(.+)$", line)
        if m_h and pending_u:
            pairs.append((pending_u[:60], m_h.group(1).strip()[:100]))
            pending_u = ""
            continue
        if "=>" in line:
            left, right = line.split("=>", 1)
            u = re.sub(r"^(?:主人|对方|用户)\s*[:：]\s*", "", left.strip())
            h = re.sub(r"^(?:你|她|" + (re.escape(name) if name else r"[\u4e00-\u9fffA-Za-z0-9_]{1,12}") + r")\s*[:：]\s*", "", right.strip())
            if u and h:
                pairs.append((u[:60], h[:100]))

    def _terms(value: str) -> set[str]:
        v = re.sub(r"你|我|本鲸|主人|怎么|什么|这个|那个|是不是|有没有|能不能|可以|一下", "", value.lower())
        ws = set(re.findall(r"[a-z0-9_]{2,}", v))
        for run in re.findall(r"[\u3400-\u9fff]+", v):
            ws.update(run[i:i + 2] for i in range(len(run) - 1))
        return ws

    chosen_pairs: list[tuple[str, str]] = []
    if pairs:
        q = _terms(str(text or ""))
        ranked = sorted(
            enumerate(pairs),
            key=lambda it: (-(len(q & _terms(it[1][0]))), -(1 if len(str(text or "")) >= 22 and len(it[1][1]) >= 28 else 0), it[0]),
        )
        chosen_pairs = [p for _, p in ranked[:2]]

    header = f"【末尾声线锚点：记住你是「{name}」，就算解答正经问题也保持此熟人聊天口吻，别切回分点加粗 AI 百科体】" if name else "【末尾声线锚点：保持当前角色口吻，别切回分点加粗 AI 百科体】"
    out = [header]
    if voice_bits:
        out.append("声线基准：" + " ".join(voice_bits))
    for u, h in chosen_pairs:
        candidate = f"样例（只学语气）：对方：{u} → 你：{h}"
        if len("\n".join([*out, candidate])) <= max(120, min(460, int(limit))):
            out.append(candidate)
    return "\n".join(out) if len(out) > 1 else ""


def example_reminder(scope: str = "", text: str = "", limit: int = 260,
                     *, persona_snapshot: dict | None = None) -> str:
    """Reinforce relevant card examples, not the same first two every turn."""
    item = persona_snapshot if persona_snapshot is not None else for_scope(scope, text)
    card = card_of(item)
    samples = card.get("examples") or []
    if not samples:
        return ""
    def terms(value):
        value = re.sub(r"你|我|本鲸|主人|怎么|什么|这个|那个|是不是|有没有|能不能", "", value.lower())
        words = set(re.findall(r"[a-z0-9_]{2,}", value))
        for run in re.findall(r"[\u3400-\u9fff]+", value):
            words.update(run[index:index + 2] for index in range(len(run) - 1))
        return words
    query = terms(str(text or ''))
    ranked = [(len(query & terms(str(sample.get('user') or ''))) +
               int(bool(str(text or '').strip()) and str(text).strip() == str(sample.get('user') or '').strip()), index, sample)
              for index, sample in enumerate(samples)]
    selected = [sample for score, _, sample in sorted(ranked, key=lambda row: (-row[0], row[1])) if score > 0][:2]
    if not selected:
        return ""
    lines = ["【当前人设的说话样例（只学语气，不把样例当成本轮事实）】"]
    for sample in selected:
        user = str(sample.get("user") or "").replace("\n", " ").strip()[:70]
        her = str(sample.get("her") or "").replace("\n", " ").strip()[:90]
        if user and her:
            line = "对方：" + user + " → 你：" + her
            if len('\n'.join([*lines, line])) <= max(0, min(400, int(limit))):
                lines.append(line)
    return "\n".join(lines) if len(lines) > 1 else ""


def desktop_voice_anchor(scope: str = "", text: str = "", limit: int = 340,
                         *, persona_snapshot: dict | None = None) -> str:
    """桌面端贴近末尾的角色声线锚：优先用结构化卡样例，纯文本人设自动提取声线与样例。"""
    item = persona_snapshot if persona_snapshot is not None else for_scope(scope, text)
    if not item:
        return ""
    card_ex = example_reminder(scope, text, limit=limit, persona_snapshot=item)
    card = card_of(item)
    if card:
        name = str(item.get("name") or "").strip()
        voice = str(card.get("voice") or "").strip()[:120]
        parts = []
        if name or voice:
            parts.append(
                f"【末尾声线锚点：记住你是「{name or '当前角色'}」"
                + (f"（{voice}）" if voice else "")
                + "，就算解答正经问题也用熟人聊天口吻说清楚，别切回分点加粗 AI 百科体】"
            )
        if card_ex:
            parts.append(card_ex)
        return "\n".join(parts)[:max(120, min(460, int(limit)))]
    return _extract_free_text_voice_anchor(item, text=text, limit=limit)


def reply_length_limit(scope: str = "", text: str = "") -> int:
    """Largest explicit character-count band in an optional persona length mix."""
    card = card_of(for_scope(scope, text))
    mix = str(card.get("reply_length_mix") or "")
    values = [int(value) for value in re.findall(r"(\d{1,3})\s*(?:个字|字)", mix)]
    return min(1200, max(values, default=0))


def anchor_block(scope: str, total_msgs: int, every: int, text: str = "") -> str:
    """**该不该在这一轮插锚定块**；插就返回要贴的那段文本，否则空串。

    纯函数（不读盘、不写盘），就是为了好测。规则：

      · `every <= 0`          → 关（开关关掉，永远不插）
      · `total_msgs <= 0`     → 新会话，不插（**第一轮不该出现**）
      · 轮数 = `total_msgs // 2`（一问一答算一轮），不是 `every` 的整数倍 → 不插
      · 没启用人设            → 不插（没人设就别提醒"你还是 XX"）

    `total_msgs` 由调用方给 **本轮开始前** 的条数（`chatlog.count(key)`）——
    所以"第 K 轮插一次"是确定的：历史攒到 2K 条时，接下来那一轮会插。
    """
    try:
        k = int(every)
        total = int(total_msgs)
    except (TypeError, ValueError):
        return ""
    if k <= 0 or total <= 0:
        return ""
    turns = total // 2
    if turns <= 0 or turns % k:
        return ""
    return anchor_text(scope, text=text)


def binding_of(scope: str) -> dict:
    """给控制台看的：这个会话是「自己绑的」还是「跟着全局」的。"""
    data = _load()
    key = (scope or "").strip()
    bound = key in data["bindings"]
    pid = str(data["bindings"].get(key) or "") if bound else ""
    return {"scope": key, "bound": bound, "id": pid,
            "name": (_by_id(pid) or {}).get("name", "") if pid else "",
            "effective": scope_name(key)}


def bindings() -> dict:
    """所有会话绑定（原样返回副本）。"""
    return dict(_load()["bindings"])


# --------------------------- 写 ---------------------------
def _apply_card(item: dict, card) -> None:
    """写卡：`None` = 不动；给了值（哪怕全空）= **整体替换**，全空则删掉 `card` 键。

    "全空就删键"是有意的：卡清干净了就该回到纯自由文本模式，
    别在 JSON 里留一个 `"card": {}` 的空壳让人以为还有东西。
    """
    if card is None:
        return
    norm = normalize_card(card)
    if norm:
        item["card"] = norm
    else:
        item.pop("card", None)


def _apply_keywords(item: dict, keywords) -> None:
    """写关键词：None = 不动；空列表/空文本 = 清空。"""
    if keywords is None:
        return
    norm = normalize_keywords(keywords)
    if norm:
        item["keywords"] = norm
    else:
        item.pop("keywords", None)


def add(name: str, text: str, *, activate: bool = True, card=None, keywords=None) -> dict:
    data = _load()
    # 同名就覆盖内容，避免「新建了三个猫娘」
    old = get(name)
    if old is not None and old["name"] == name.strip():
        old["text"] = text.strip()
        # 用户明确重写正文时，放弃内置的整理版覆盖，让新正文真正生效。
        old.pop("prompt_text", None)
        _apply_card(old, card)
        _apply_keywords(old, keywords)
        old["updated"] = time.time()
        if activate:
            data["current"] = old["id"]
        _save()
        logger.info("人设「{}」已更新", old["name"])
        return old
    item = _new_item(name, text, card, keywords)
    data["items"].append(item)
    if activate:
        data["current"] = item["id"]
    _save()
    logger.info("新建人设「{}」（共 {} 个）{}", item["name"], len(data["items"]),
                "（带结构化人设卡）" if has_card(item) else "")
    return item


def update(id_or_name: str, *, name: str | None = None, text: str | None = None,
           card=None, keywords=None) -> dict | None:
    """改人设。`card=None` 表示不动卡；给了（哪怕全空）表示整体替换。

    ⚠️ `text` 是 `None` 才不动 —— 传空串是**真的清空**（控制台清空文本框就是这个意思）。
    """
    it = get(id_or_name)
    if it is None:
        return None
    if name is not None and name.strip():
        new_name = name.strip()[:20]
        old_name = str(it.get("name") or "")
        if old_name and new_name != old_name:
            it["previous_names"] = _legacy_names(it)
        it["name"] = new_name
    if text is not None:
        it["text"] = text.strip()
        # 显式改正文优先级最高，不再继续使用旧的 prompt_text 覆盖。
        it.pop("prompt_text", None)
    _apply_card(it, card)
    _apply_keywords(it, keywords)
    it["updated"] = time.time()
    _save()
    return it


def delete(id_or_name: str) -> bool:
    it = get(id_or_name)
    if it is None:
        return False
    data = _load()
    # Preserve ownership only, not the deleted role's text. Reusing its name
    # must not let a new role inherit name-keyed private memories.
    retired = data.get("retired_aliases")
    if not isinstance(retired, dict):
        retired = data["retired_aliases"] = {}
    for name in _legacy_names(it):
        owners = retired.get(name)
        owners = owners if isinstance(owners, list) else []
        retired[name] = list(dict.fromkeys(
            [owner for owner in owners if isinstance(owner, str)] + [it["id"]]))
    data["items"] = [x for x in data["items"] if x["id"] != it["id"]]
    if data.get("current") == it["id"]:
        data["current"] = ""
    # 绑过这个人设的会话一起清掉，别留一堆指向空气的绑定
    stale = [s for s, pid in data["bindings"].items() if pid == it["id"]]
    for s in stale:
        data["bindings"].pop(s, None)
    _save()
    logger.info("删除人设「{}」{}", it["name"],
                ("，连带解除 " + str(len(stale)) + " 个会话绑定") if stale else "")
    return True


def set_current(id_or_name: str) -> dict | None:
    it = get(id_or_name)
    if it is None:
        return None
    data = _load()
    data["current"] = it["id"]
    _save()
    logger.info("切换人设 -> 「{}」", it["name"])
    return it


def clear_current() -> None:
    data = _load()
    data["current"] = ""
    _save()


def _drop_history(key: str) -> int:
    """换人设时把这个会话的历史清掉。

    不清的话旧人设的语气会继续被模型模仿 —— 实测给新群绑鲸鱼娘（14:02）之后，
    它还照着绑定前（13:52 起）的妹妹腔叫「哥哥」；群里历史是按人分开存的，
    所以要按 "group:群号:" 前缀把各人的槽一起清。
    """
    try:
        from . import chatlog
    except Exception:  # noqa: BLE001
        return 0
    scopes = [key]
    if key.startswith("group:"):
        scopes += [s for s in chatlog.scopes() if s.startswith(key + ":")]
    cleared = 0
    for s in scopes:
        try:
            cleared += chatlog.clear(s)
        except Exception as e:  # noqa: BLE001
            logger.warning("换人设清历史失败 [{}]: {}", s, e)
    if cleared:
        logger.info("换人设顺手清掉旧历史 {} 条（{} 个会话）", cleared, len(scopes))
    return cleared


# 测试用的假会话不写进真实绑定表（不然跑一次测试就多几条幽灵会话挂在控制台
# 「会话绑定」里，而且因为「快照→还原」的机制会越跑越多 —— 真踩到：5 条）。
# 做成**模块级开关**是为了测试能临时关掉：测绑定行为的测试自己造的就是假会话。
TEST_GUARD = True


def bind(scope: str, id_or_name: str, *, drop_history: bool = True) -> dict | None:
    """把这个会话绑到某个人设，**只影响这一个群 / 这个私聊**。

    传空串 = 这个会话不要人设（哪怕全局默认是有的）。
    人设名找不到返回 None（调用方好提示）。

    ⚠️ `drop_history`（默认 True）会**清空这个会话的对话记录** —— "换人设"就该这样，
    不清的话新角色会接着模仿旧角色的语气。但它是**破坏性**的，
    任何"只是改绑定"的程序性调用都必须传 `False`。
    踩过：三个测试的还原循环拿**真实会话**重新 bind，于是每跑一次 check_all
    就把用户当天的聊天记录清一遍，回收站里堆了一片「清空对话记录」。
    """
    key = (scope or "").strip()
    if not key:
        return None
    if TEST_GUARD and "test_" in key:
        return None
    want = (id_or_name or "").strip()
    it = get(want) if want else None
    if want and it is None:
        return None
    data = _load()
    data["bindings"][key] = it["id"] if it else ""
    _save()
    logger.info("人设绑定 [{}] -> {}", key, it["name"] if it else "（不附加人设）")
    if drop_history:
        _drop_history(key)
    return it


def unbind(scope: str, *, drop_history: bool = True) -> bool:
    """解除绑定，这个会话回到「跟随全局默认」。

    `drop_history` 同 `bind`：默认清历史（换人设该清），程序性还原要传 `False`。
    """
    key = (scope or "").strip()
    data = _load()
    if key and key in data["bindings"]:
        data["bindings"].pop(key, None)
        _save()
        logger.info("人设绑定已解除 [{}]（回到全局默认）", key)
        if drop_history:
            _drop_history(key)
        return True
    return False


def reload() -> None:
    """丢掉缓存，下次重新读盘（控制台改完调用）。"""
    global _cache
    _cache = None
