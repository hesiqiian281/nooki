"""群内表达学习 + 黑话学习 —— 让她慢慢像"这个群的人"。

用户要的（原话）：**群聊两样都要**（这个群怎么说话 + 黑话），**私聊只留黑话**。

- **表达学习**（只在群聊）：看这群人平时怎么说话 —— 口癖、梗、缩写、语气词。
  学到的用来让她在这个群里说话更像大家，而不是"客服腔"。
- **黑话学习**（群聊和私聊都学）：新词/缩写/小圈子用语 + **从上下文推断的意思**。
  比如群里反复出现"我测"，她得知道那是在骂人不是在做实验。

两条设计上的关键取舍：

1. **必须攒批**。每条消息调一次模型会把 token 烧光（用户专门问过成本）。
   所以攒够 `every` 条（默认 60）**且**距上次学习超过 `min_gap`（默认 6 小时）才学一次。
   —— 一晚上聊 300 句也就学 1~2 次。
2. **只提取真实出现过的**。提示词里明确要求"必须有原话证据、只挑重复出现的"，
   并让它给出 count。不这么做模型会**编一套风格**出来（"这个群爱用 emoji"这种废话），
   而她一旦照着编的风格说话，反而更不像这个群。

⚠️ 提取出来的东西会注入提示词，所以有条数上限（免得越攒越长、白烧 token）。
"""
import json
import os
import time
from collections import deque

from nonebot.log import logger

from . import config, deepseek, jsonstore, runtime

FILE = config.DATA_DIR / "culture.json"
BUFFER_FILE = config.DATA_DIR / "culture_buffer.json"

MAX_EXPRESSIONS = 12        # 每个会话最多留几条表达
MAX_SLANG = 15              # 最多留几个黑话
MAX_BUFFER = 120            # 每个会话最多攒多少条待学
BUFFER_FLUSH_EVERY = 10     # 不每条消息写盘；最多丢这几条就会再次落盘
MAX_INJECT = 260            # 注入提示词的字符上限（这个数是钱）

_cache = None
# 还没学的一批：scope -> deque[(ts, text)]；每 10 条同步到 culture_buffer.json，
# 重启后能接着攒，不会因为频繁重启永远达不到学习门槛。
_buf: dict = {}
_buf_loaded = False
_buf_dirty = False
# 已经观察过多少条（决定什么时候该学）
_seen: dict = {}
_stats = {"attempts": 0, "success": 0, "skipped": 0, "errors": 0,
          "last": "", "last_scope": "", "last_time": 0.0}


def _note(status: str, scope: str) -> None:
    _stats["last"] = status
    _stats["last_scope"] = str(scope)
    _stats["last_time"] = time.time()
    if status == "success":
        _stats["success"] += 1
    elif status == "skipped":
        _stats["skipped"] += 1
    elif status == "error":
        _stats["errors"] += 1


def stats() -> dict:
    """只返回运行期统计，帮助区分未触发、跳过和模型/落盘失败。"""
    _load_buffer()
    return {**_stats, "scopes": len(all_scopes()),
            "buffered": sum(len(q) for q in _buf.values())}


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    return _cache


def _save() -> bool:
    """保存黑话库，并把落盘失败传给控制台。"""
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=1)
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning("表达/黑话库写不进去: {}", e)
        return False


def _load_buffer() -> None:
    """恢复尚未学习的消息，避免机器人频繁重启把学习门槛永远清零。"""
    global _buf_loaded
    if _buf_loaded:
        return
    raw = jsonstore.load(BUFFER_FILE, {})
    if isinstance(raw, dict):
        for scope, rows in raw.items():
            if not isinstance(rows, list):
                continue
            q = deque(maxlen=MAX_BUFFER)
            for item in rows[-MAX_BUFFER:]:
                if isinstance(item, (list, tuple)) and len(item) >= 2:
                    try:
                        q.append((float(item[0]), str(item[1])[:200]))
                    except (TypeError, ValueError):
                        continue
            if q:
                _buf[str(scope)] = q
    _buf_loaded = True


def _save_buffer() -> bool:
    global _buf_dirty
    if not _buf_dirty:
        return True
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        payload = {scope: [[ts, text] for ts, text in q]
                   for scope, q in _buf.items() if q}
        jsonstore.dump(BUFFER_FILE, payload, indent=1)
        _buf_dirty = False
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning("表达/黑话待学习缓冲保存失败: {}", e)
        return False


def flush() -> None:
    """定时任务退出前把内存缓冲落盘。"""
    _load_buffer()
    _save_buffer()


def reload() -> None:
    """恢复备份后要清缓存。"""
    global _cache, _buf_loaded, _buf_dirty
    _cache = None
    _buf.clear()
    _seen.clear()
    _buf_loaded = False
    _buf_dirty = False


# ---------- 开关 ----------

def group_expression_on() -> bool:
    return bool(runtime.get_setting("culture_group_expr", True))


def slang_on(is_group: bool = False) -> bool:
    """黑话学习开关 —— **群聊和私聊分开**（用户明确要求）。

    为什么不公用一个：群里的黑话是"这个圈子的梗"（绷不住了、我测），
    私聊里是"这个人的用词习惯"，两者该能分别关掉。
    老配置只有一个 `culture_slang`，没设过新键就沿用它 —— 不让用户白改一遍。
    """
    key = "culture_slang_group" if is_group else "culture_slang_private"
    # runtime 覆盖 > 新版分流环境变量 > 旧版总开关 > 新版默认值。
    v = runtime.get(key)
    if v is None:
        for env_name in ("CULTURE_" + key.upper(), key.upper()):
            raw = os.getenv(env_name)
            if raw is not None:
                return _bool_value(raw)
        legacy = runtime.get("culture_slang")
        if legacy is not None:
            return _bool_value(legacy)
        legacy_env = os.getenv("CULTURE_SLANG")
        if legacy_env is not None:
            return _bool_value(legacy_env)
        v = runtime.get_setting(key, True)
    return _bool_value(v)


def _bool_value(value) -> bool:
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on", "开", "是"}
    return bool(value)


def learn_every() -> int:
    try:
        return max(10, int(float(runtime.get_setting("culture_every", 30))))
    except (TypeError, ValueError):
        return 30


def min_gap_hours() -> float:
    try:
        return max(0.0, float(runtime.get_setting("culture_min_gap", 3)))
    except (TypeError, ValueError):
        return 3.0


# ---------- 观察 ----------

def observe(scope: str, text: str, *, is_group: bool, now: float | None = None) -> None:
    """记一条消息（**每条消息都会走这里，必须便宜**）。

    只往内存 deque 里塞，不落盘、不调模型。真正学的时候才写文件。
    """
    _load_buffer()
    # 群聊：表达学习和黑话学习任一开着就观察；私聊：只看黑话开关
    if is_group:
        if not group_expression_on() and not slang_on(True):
            return
    elif not slang_on(False):
        return
    t = (text or "").strip().replace("\n", " ")
    if len(t) < 2 or len(t) > 200:
        return
    now = now if now is not None else time.time()
    q = _buf.setdefault(scope, deque(maxlen=MAX_BUFFER))
    q.append((now, t))
    _seen[scope] = _seen.get(scope, 0) + 1
    global _buf_dirty
    _buf_dirty = True
    if _seen[scope] % BUFFER_FLUSH_EVERY == 0 or len(q) >= MAX_BUFFER:
        _save_buffer()
    return None


def should_learn(scope: str, now: float | None = None) -> bool:
    """够不够条件学一次。"""
    _load_buffer()
    if len(_buf.get(scope) or ()) < learn_every():
        return False
    last = float((_load().get(scope) or {}).get("learned_at") or 0)
    now = now if now is not None else time.time()
    return (now - last) >= min_gap_hours() * 3600


def buffered(scope: str) -> int:
    _load_buffer()
    return len(_buf.get(scope) or ())


# ---------- 学习 ----------

_SYS_GROUP = """你在帮一个 QQ 机器人「观察一个群怎么说话」，好让她在这个群里说话更像大家。

只做两件事，都**必须有原话证据**：
1. slang：这个群里出现的**黑话/缩写/梗/新词**，以及从上下文推断的意思。
   只收「外人看不懂、群内反复出现」的；普通话、常见词、人名不要。
2. expressions：这群人说话的**习惯/口癖/风格**，写成一句可执行的建议
   （比如「常把'笑死'说成'绷不住了'」「句子很短，很少用标点」）。
   不要写"这个群很友好"这种废话，要写**能照着做**的。

规矩：
- 只挑**确实重复出现**的，宁少勿多；每条都要短。
- 不确定意思的黑话就写「意思不确定」。
- 没有就返回空数组，**不要编**。
- 只输出 JSON，不要解释、不要 markdown 代码块：
{"slang":[{"word":"","meaning":"","count":2}],"expressions":[{"text":"","count":2}]}"""

_SYS_PRIVATE = """你在帮一个 QQ 机器人「观察用户怎么说话」，好让她更懂这个人的用词习惯。

只做一件事：找出**黑话/缩写/梗/新词**，以及从上下文推断的意思。
只收「外人看不懂、反复出现」的；普通话、常见词不要。

规矩：
- 只挑确实重复出现的，宁少勿多，每条都要短。
- 不确定意思就写「意思不确定」。
- 没有就返回空数组，**不要编**。
- 只输出 JSON，不要解释、不要 markdown 代码块：
{"slang":[{"word":"","meaning":"","count":2}]}"""


def _parse(raw: str) -> dict:
    """从模型输出里抠 JSON（它经常裹一层 ```json 或前面说两句）。"""
    t = (raw or "").strip()
    if "```" in t:
        parts = t.split("```")
        for p in parts:
            p = p.strip()
            if p.startswith("json"):
                p = p[4:].strip()
            if p.startswith("{"):
                t = p
                break
    i, j = t.find("{"), t.rfind("}")
    if i < 0 or j <= i:
        return {}
    try:
        return json.loads(t[i:j + 1])
    except Exception as e:  # noqa: BLE001
        logger.warning("表达/黑话：模型给的 JSON 解析不了: {}", e)
        return {}


def _merge(old: list, new: list, key: str, cap: int) -> list:
    """合并去重（同一词/同一句只留一条，count 累加，最近学的排前面）。"""
    out, seen = [], {}
    for it in list(new) + list(old):
        if not isinstance(it, dict):
            continue
        k = str(it.get(key) or "").strip()
        if not k:
            continue
        if k in seen:
            seen[k]["count"] = int(seen[k].get("count") or 0) + int(it.get("count") or 1)
            continue
        rec = dict(it)
        rec[k] = k
        rec["count"] = int(rec.get("count") or 1)
        seen[k] = rec
        out.append(rec)
    return out[:cap]


def _learning_token_limits(value) -> tuple[int, int]:
    """Return initial/retry budgets; malformed overrides fall back safely."""
    try:
        configured = int(value)
    except (TypeError, ValueError, OverflowError):
        configured = 8000
    configured = max(1200, min(8000, configured))
    # Keep both attempts even when the ceiling is <=3000. The second call is also
    # a transient-empty-body retry; de-duplicating equal budgets removed it for
    # lower configured ceilings.
    return min(3000, configured), configured


async def learn(scope: str, *, is_group: bool, force: bool = False) -> dict:
    """学一次。返回 {"slang": n, "expressions": n, "skipped": 原因}。"""
    _stats["attempts"] += 1
    if not force and not should_learn(scope):
        _note("skipped", scope)
        return {"skipped": "还没攒够或刚学过"}
    batch = list(_buf.get(scope) or ())
    if len(batch) < 5:
        _note("skipped", scope)
        return {"skipped": "消息太少"}
    want_expr = bool(is_group and group_expression_on())
    want_slang = slang_on(is_group)      # 群聊/私聊各自的黑话开关
    if not want_expr and not want_slang:
        _note("skipped", scope)
        return {"skipped": "两个学习开关都关着"}

    lines = "\n".join(t for _, t in batch[-MAX_BUFFER:])
    sys_prompt = _SYS_GROUP if want_expr else _SYS_PRIVATE
    # ⚠️ max_tokens 必须给够：这个模型**先出 reasoning**，而 reasoning 的长度随输入变长。
    #    实测同一个提示词：1600 返回**空正文**、3000 正常 —— 短输入时 1600 够，
    #    攒到十几条就不够了。这是本项目第三次踩它，所以不光给大，**空正文还自动重试一次**。
    raw = ""
    _load_buffer()
    limits = _learning_token_limits(getattr(config, "CULTURE_MAX_TOKENS", 8000))
    for mt in limits:
        try:
            raw = await deepseek.chat_text([
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": lines},
            ], model=(getattr(config, "UTILITY_MODEL", "") or config.MODEL),
                max_tokens=mt)
        except Exception as e:  # noqa: BLE001
            _note("error", scope)
            logger.warning("表达/黑话学习失败: {}", e)
            return {"skipped": "调模型失败：" + str(e)[:60]}
        if (raw or "").strip():
            break
        logger.warning("表达/黑话学习：模型返回空正文（max_tokens={} 被 reasoning 吃光了？）"
                       "—— 加大额度重试一次", mt)
    if not (raw or "").strip():
        _note("skipped", scope)
        return {"skipped": "模型两次都返回空正文（reasoning 吃光了额度）"}

    got = _parse(raw)
    if not got:
        _note("skipped", scope)
        _buf[scope] = deque(maxlen=MAX_BUFFER)   # 这批学不出来就别反复喂了
        global _buf_dirty
        _buf_dirty = True
        _save_buffer()
        return {"skipped": "模型没给出可用 JSON"}

    d = _load()
    cur = d.setdefault(scope, {})
    n_slang = n_expr = 0
    if want_slang and isinstance(got.get("slang"), list):
        cur["slang"] = _merge(cur.get("slang") or [], got["slang"], "word", MAX_SLANG)
        n_slang = len(got["slang"])
    if want_expr and isinstance(got.get("expressions"), list):
        cur["expressions"] = _merge(cur.get("expressions") or [], got["expressions"],
                                    "text", MAX_EXPRESSIONS)
        n_expr = len(got["expressions"])
    cur["learned_at"] = time.time()
    cur["seen"] = _seen.get(scope, 0)
    if not _save():
        _note("error", scope)
        raise RuntimeError("黑话库保存失败，请检查 data/culture.json 和目录权限")
    _buf[scope] = deque(maxlen=MAX_BUFFER)
    _buf_dirty = True
    _save_buffer()
    logger.info("表达/黑话学习 [{}]：黑话 +{}，表达 +{}（本批 {} 条消息）",
                scope, n_slang, n_expr, len(batch))
    _note("success", scope)
    return {"slang": n_slang, "expressions": n_expr, "batch": len(batch)}


# ---------- 注入 ----------

def context(scope: str, *, is_group: bool = True) -> str:
    """给提示词的一小段。**有字数上限** —— 这段每轮都要带上，是要花钱的。"""
    d = (_load().get(scope) or {})
    bits = []
    if is_group and group_expression_on():
        expr = [str(x.get("text") or "").strip() for x in (d.get("expressions") or [])]
        expr = [x for x in expr if x][:6]
        if expr:
            bits.append("这群人说话的习惯：" + "；".join(expr))
    if slang_on(is_group):
        sl = []
        for x in (d.get("slang") or [])[:8]:
            w = str(x.get("word") or "").strip()
            m = str(x.get("meaning") or "").strip()
            if w:
                sl.append(w + "=" + (m or "意思不确定"))
        if sl:
            bits.append("他们爱说的词：" + "；".join(sl))
    if not bits:
        return ""
    text = "【" + ("这个群的" if is_group else "他平时用的") + "表达（学来的，只影响用词，不覆盖人设）】\n· " \
        + "\n· ".join(bits)
    return text[:MAX_INJECT]


# ---------- 给控制台 ----------

def items(scope: str) -> dict:
    _load_buffer()
    d = (_load().get(scope) or {})
    return {"expressions": d.get("expressions") or [], "slang": d.get("slang") or [],
            "learned_at": d.get("learned_at") or 0, "buffered": buffered(scope),
            "seen": _seen.get(scope) or d.get("seen") or 0}


def all_scopes() -> list:
    _load_buffer()
    scopes = set(_load().keys()) | set(_buf.keys())
    return sorted(scopes)


def forget(scope: str) -> None:
    """清掉某个会话学到的（控制台按钮用）。"""
    _load().pop(scope, None)
    _buf.pop(scope, None)
    _seen.pop(scope, None)
    global _buf_dirty
    _buf_dirty = True
    _save_buffer()
    _save()


def drop(scope: str, kind: str, index: int) -> bool:
    """删掉一条（控制台改错的时候用）。"""
    d = _load().get(scope) or {}
    lst = d.get(kind)
    if not isinstance(lst, list) or not (0 <= index < len(lst)):
        return False
    lst.pop(index)
    _save()
    return True


def replace(scope: str, *, slang=None, expressions=None) -> dict:
    """从控制台整体保存一个会话学到的内容。

    这是有意做成整批替换：控制台编辑的是「我现在学会了什么」，
    不让前端为了改一条词而拼一串脆弱的 index 操作。
    """
    scope = str(scope or "").strip()
    if not scope:
        return items("")
    data = _load()
    cur = data.setdefault(scope, {})

    def count_of(value) -> int:
        try:
            return max(1, int(value or 1))
        except (TypeError, ValueError):
            return 1

    if slang is not None:
        out = []
        seen = set()
        for item in slang if isinstance(slang, list) else []:
            if not isinstance(item, dict):
                continue
            word = str(item.get("word") or "").strip()[:40]
            if not word or word in seen:
                continue
            seen.add(word)
            out.append({
                "word": word,
                "meaning": str(item.get("meaning") or "意思不确定").strip()[:120],
                "count": count_of(item.get("count")),
            })
        cur["slang"] = out[:MAX_SLANG]

    if expressions is not None:
        out = []
        seen = set()
        for item in expressions if isinstance(expressions, list) else []:
            if isinstance(item, dict):
                text = str(item.get("text") or "").strip()[:120]
                count = count_of(item.get("count"))
            else:
                text = str(item or "").strip()[:120]
                count = 1
            if not text or text in seen:
                continue
            seen.add(text)
            out.append({"text": text, "count": count})
        cur["expressions"] = out[:MAX_EXPRESSIONS]

    cur["edited_at"] = time.time()
    if not _save():
        raise RuntimeError("黑话库保存失败，请检查 data/culture.json 和目录权限")
    # 返回刚刚规范化并落盘的内容，避免前端显示未保存的旧状态。
    return items(scope)
