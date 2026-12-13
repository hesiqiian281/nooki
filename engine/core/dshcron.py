"""定时 DSH 任务：到了点让家里的 DSH 自己干活，结果发回 QQ。

    每天 9:00   检查项目有没有报错，有问题总结给我
    每周五 18:00 跑一遍测试，把结果发我
    工作日 8:30  看看昨天的改动有没有留下 TODO

**为什么这个功能值得单独做**：DSH 桥接是我们唯一"别人抄不走"的能力
（麦麦、AstrBot 那些都摸不到你的机器）。但它以前只在你开口时才动 ——
加上定时，就等于**家里那台电脑每天替你干活**。

设计上的几个取舍：

- **只做"每天 / 每周几 / 工作日"三种**，不做 cron 表达式。个人用的东西，
  写 `0 9 * * 1-5` 是给自己找麻烦；`工作日 9:00` 一眼就懂。
- **补跑窗口**（`CATCHUP_MIN=120`）：机器人半夜重启过、9 点那会儿没开机，
  只要在 2 小时内起来就补跑一次，并在结果前面注明"（本该 9:00 跑的）"。
  跟提醒那套一个思路 —— 错过不等于没发生。
- **同一天只跑一次**（按日期记 last_run），重启、补跑、Tick 抖动都不会重复跑。
- **会话忙就跳过这一轮**（DSH 一个会话同时只跑一个任务），不要排队堆积。
"""
import re
import time
from datetime import datetime

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "dsh_cron.json"
CATCHUP_MIN = 120          # 错过多久之内还补跑（分钟）
MAX_ITEMS = 20             # 每个会话最多几条定时任务

_DAYS = {"一": 0, "二": 1, "三": 2, "四": 3, "五": 4, "六": 5, "日": 6, "天": 6}

_cache = None


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {"items": []})
        _cache = raw if isinstance(raw, dict) else {"items": []}
    _cache.setdefault("items", [])
    return _cache


def _save() -> None:
    d = _load()
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, d, indent=1)
    except Exception as e:  # noqa: BLE001
        logger.warning("定时任务写不进去: {}", e)


def reload() -> None:
    global _cache
    _cache = None


# ---------- 解析人话 ----------

_TIME_RE = re.compile(r"(\d{1,2})\s*[:：点]\s*(\d{1,2})?")


def parse(text: str):
    """把「每天 9:00 干点啥」解析成 (计划, 任务内容)。解析不了返回 (None, 原因)。

    支持：每天 / 每日 / 天天 / 每周X / 周X / 工作日 / 直接写时间（默认每天）。
    """
    t = (text or "").strip()
    if not t:
        return None, "说点具体的，比如「每天 9:00 检查项目报错」"
    kind, days = "daily", []

    m = re.match(r"^(工作日|每周|每星期|周)([一二三四五六日天]{0,7})\s*", t)
    if m:
        head, wd = m.group(1), m.group(2)
        if head == "工作日":
            days = [0, 1, 2, 3, 4]
            kind = "weekly"
        elif wd:
            days = sorted({_DAYS[c] for c in wd if c in _DAYS})
            kind = "weekly"
        t = t[m.end():]
    elif t.startswith(("每天", "每日", "天天")):
        t = re.sub(r"^(每天|每日|天天)\s*", "", t)

    tm = _TIME_RE.search(t)
    if not tm:
        return None, "没看到时间。要写成「每天 9:00 …」这样"
    hh, mm = int(tm.group(1)), int(tm.group(2) or 0)
    if not (0 <= hh <= 23 and 0 <= mm <= 59):
        return None, "时间不对：小时要 0~23、分钟要 0~59"
    hhmm = "{:02d}:{:02d}".format(hh, mm)
    task = (t[:tm.start()] + " " + t[tm.end():]).strip(" ：:，,、")
    task = re.sub(r"^(问\s*dsh|问问\s*dsh|让\s*dsh|叫\s*dsh|dsh)\s*[:：,]?\s*", "", task, flags=re.I)
    if len(task) < 2:
        return None, "时间有了，但没说让它干什么"
    return {"kind": kind, "days": days, "time": hhmm}, task


def describe(item: dict) -> str:
    kind, days, hhmm = item.get("kind"), item.get("days") or [], item.get("time") or ""
    if kind == "weekly":
        if sorted(days) == [0, 1, 2, 3, 4]:
            when = "工作日"
        else:
            when = "每周" + "".join("一二三四五六日"[d] for d in sorted(days) if 0 <= d <= 6)
    else:
        when = "每天"
    return when + " " + hhmm


# ---------- 增删改查 ----------

def items(scope: str = "") -> list:
    out = [x for x in _load()["items"] if not scope or x.get("scope") == scope]
    return sorted(out, key=lambda x: (x.get("time") or "", x.get("id") or 0))


def get(item_id: int):
    for x in _load()["items"]:
        if int(x.get("id") or 0) == int(item_id):
            return x
    return None


def add(scope: str, plan: dict, prompt: str) -> dict:
    d = _load()
    mine = [x for x in d["items"] if x.get("scope") == scope]
    if len(mine) >= MAX_ITEMS:
        raise RuntimeError("一个会话最多 " + str(MAX_ITEMS) + " 条定时任务，先删几条")
    nid = max([int(x.get("id") or 0) for x in d["items"]] or [0]) + 1
    item = {"id": nid, "scope": scope, "kind": plan["kind"], "days": plan["days"],
            "time": plan["time"], "prompt": prompt, "enabled": True,
            "last_run": "", "last_ok": None, "last_head": "", "created": time.time()}
    d["items"].append(item)
    _save()
    return item


def update(item_id: int, **kw) -> bool:
    it = get(item_id)
    if it is None:
        return False
    it.update(kw)
    _save()
    return True


def remove(item_id: int) -> bool:
    d = _load()
    n = len(d["items"])
    d["items"] = [x for x in d["items"] if int(x.get("id") or 0) != int(item_id)]
    if len(d["items"]) != n:
        _save()
        return True
    return False


# ---------- 到点判断 ----------

def _hm(text: str) -> int:
    try:
        h, m = (text or "99:99").split(":")
        return int(h) * 60 + int(m)
    except ValueError:
        return -1


def due_now(now: datetime | None = None) -> list:
    """现在该跑哪些（含补跑）。**不改状态**，调用方负责标记。"""
    now = now or datetime.now()
    today = now.strftime("%Y-%m-%d")
    cur = now.hour * 60 + now.minute
    out = []
    for it in _load()["items"]:
        if not it.get("enabled", True) or it.get("last_run") == today:
            continue
        if it.get("kind") == "weekly" and now.weekday() not in (it.get("days") or []):
            continue
        t = _hm(it.get("time"))
        if t < 0:
            continue
        late = cur - t
        if 0 <= late <= CATCHUP_MIN:
            out.append((it, late))
    return out


def mark_ran(item_id: int, *, ok: bool, head: str = "", when: datetime | None = None,
             mark_day: bool = True) -> None:
    """记下这次跑的结果。

    `mark_day=False` 用于**手动立刻跑**：只记结果，不占掉今天那次定时 ——
    不然早上八点手动跑一次，九点那个定时就不跑了（踩过这个逻辑）。
    """
    when = when or datetime.now()
    kw = {"last_ok": bool(ok), "last_head": (head or "")[:120], "last_ts": time.time()}
    if mark_day:
        kw["last_run"] = when.strftime("%Y-%m-%d")
    update(item_id, **kw)
