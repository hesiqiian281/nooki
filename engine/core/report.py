"""工作日报：把「今天干了什么」按模板拼成一份汇总，定时发到登记过的会话。

**为什么先用模板拼**：汇总里的数字必须准，让模型自由发挥容易把「3 条」说成
「好几条」；所以默认走模板，只有 `POLISH` 打开时才让模型把这份日报润色成人话
（润色提示词里明确要求「数字一个都不能改」）。

数据来源全是别的模块的**只读**口子：
  · DSH    core/dsh.py    —— 历史结果不落盘，只能拿「今天提交过几次 + 现在有几个在跑」
                             当近似，别硬编内容（文档里写明了这一点）
  · 待办   core/todos.py     今天完成几条、还剩几条
  · 记忆   core/memory.py    今天新增几条
  · 聊天   core/chatlog.py   今天说了多少条
  · 关系   core/relation.py  好感/信任/心情今天的变化
  · 倒计时 core/countdown.py 最近要到的那条

状态文件 data/report.json 只记「上次什么时候发的、发了什么」（控制台看板用）。
"""
import time
from datetime import date, datetime

from nonebot.log import logger

from . import chatlog, config, countdown, deepseek, dshlog, jsonstore, memory, relation, todos

FILE = config.DATA_DIR / "report.json"
_cache: dict | None = None
WEEK = ("周一", "周二", "周三", "周四", "周五", "周六", "周日")
TODO_SHOW = 3           # 报告里最多列几条没做完的（列多了刷屏）


# --------------------------- 状态（上次发了什么） ---------------------------
def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("日报状态保存失败: {}", e)


def reload() -> None:
    global _cache
    _cache = None


def mark_sent(text: str, day=None) -> None:
    data = _load()
    data["last_date"] = day_str(day)
    data["last_ts"] = time.time()
    data["last_text"] = (text or "")[:4000]
    _save()


def last_sent() -> tuple:
    """(日期, 正文)；没发过返回 ("", "")。"""
    d = _load()
    return str(d.get("last_date") or ""), str(d.get("last_text") or "")


# --------------------------- 时间工具 ---------------------------
def day_str(day=None) -> str:
    if day is None:
        return date.today().isoformat()
    if isinstance(day, datetime):
        return day.date().isoformat()
    if isinstance(day, date):
        return day.isoformat()
    return str(day)


def day_start(day=None) -> float:
    """那天 0 点的时间戳 —— 所有「今天」都是按这个筛的（本地时区）。"""
    d = day or date.today()
    if isinstance(d, datetime):
        d = d.date()
    if not isinstance(d, date):
        d = date.today()
    return datetime(d.year, d.month, d.day).timestamp()


# --------------------------- 汇总（纯读，不调模型） ---------------------------
def _agent_today(start: float, kind: str = "dsh") -> dict:
    """今天跑过几次 + 现在几个在跑 + 最近一次结果的开头。

    ⚠️ 走 `core/dshlog`（**每跑一次记一条**），不要用 `dsh.pending()` ——
    那是「结果还没送达」的补发名单，正常发完就清空了，
    拿它统计会永远显示「今天没跑任务」（用户就是这么发现的）。

    kind 区分通道：`"dsh"` = 问DSH，`"teleagent"` = 问Agent（TeleAgent）。
    """
    runs, running, preview, head, failed = 0, 0, "", "", 0
    try:
        today = dshlog.since(start, kind=kind)
        runs = len(today)
        ok = sum(1 for i in today if i.get("ok"))
        failed = runs - ok
        if today:
            # dshlog.prompt 可能包含内部提示词、附件本地路径和系统脚手架，
            # 日报会被转发到 QQ/群聊，不能直接把它当用户可见摘要。
            preview = ""
            head = str(today[0].get("head") or "")[:60]
    except Exception as e:  # noqa: BLE001
        logger.debug("日报：读 {} 流水账失败 {}", kind, e)
    try:
        running = len(dshlog.running(kind=kind))
    except Exception as e:  # noqa: BLE001
        logger.debug("日报：读在跑的 {} 失败 {}", kind, e)
    return {"runs": runs, "running": running, "failed": failed,
            "last_preview": preview, "last_head": head}


def _dsh_today(start: float) -> dict:
    return _agent_today(start, "dsh")


def collect(scope: str, day=None) -> dict:
    """把某个会话「今天」的账算出来。**不调模型、不发消息**（所以能离线测）。"""
    start = day_start(day)
    d = day or date.today()
    if isinstance(d, datetime):
        d = d.date()

    # 待办：完成看 doneAt（今天打勾的），还剩看没打勾的
    all_todos = todos.items(scope, include_done=True)
    done_today = [i for i in all_todos
                  if i.get("done") and float(i.get("doneAt") or 0) >= start]
    left = [i for i in all_todos if not i.get("done")]

    # 记忆：按 created 筛今天新增的
    facts = [f for f in memory.facts(scope) if float(f.get("created") or 0) >= start]

    # 聊天：chatlog 里的对话线可能是按人分的（group:群:QQ），按会话归并
    msgs: list = []
    for k in chatlog.lines_for(scope):
        msgs.extend(chatlog.since(k, start))
    mine = [m for m in msgs if m.get("role") == "user"]

    # 关系：今天的增减 = history 里今天那些记录的增量之和
    rec = relation.get(scope)
    hist = [h for h in relation.history(scope, "", "", 60)
            if float(h.get("ts") or 0) >= start]
    rel = {
        "affection": int(rec.get("affection") or 0),
        "trust": int(rec.get("trust") or 0),
        "mood": int(rec.get("mood") or 0),
        "d_affection": sum(int(h.get("a") or 0) for h in hist),
        "d_trust": sum(int(h.get("t") or 0) for h in hist),
        "d_mood": sum(int(h.get("m") or 0) for h in hist),
    }

    soon = countdown.upcoming(scope, limit=1)

    return {
        "scope": scope,
        "date": d.isoformat(),
        "weekday": WEEK[d.weekday()],
        "dsh": _dsh_today(start),
        "todos": {
            "done": len(done_today),
            "left": len(left),
            "items": [str(i.get("text") or "") for i in left[:TODO_SHOW]],
        },
        "memory": {"added": len(facts)},
        "chat": {"total": len(msgs), "user": len(mine)},
        "relation": rel,
        "countdown": (countdown.describe(soon[0]) if soon else ""),
    }


def _delta(v: int) -> str:
    return ("{:+d}".format(v)) if v else "0"


def render(d: dict) -> str:
    """模板拼装。空数据也必须出一份完整的（不能报错、不能空消息）。"""
    rel = d.get("relation") or {}
    dsh = d.get("dsh") or {}
    agent = d.get("agent") or {}
    td = d.get("todos") or {}
    chat = d.get("chat") or {}

    lines = ["📋 工作日报 · " + str(d.get("date")) + " " + str(d.get("weekday"))]

    if dsh.get("runs") or dsh.get("running"):
        head = "🖥 DSH：今天跑了 " + str(dsh.get("runs") or 0) + " 次"
        if dsh.get("failed"):
            head += "（失败 " + str(dsh["failed"]) + " 次）"
        if dsh.get("running"):
            head += "，现在还有 " + str(dsh["running"]) + " 个在跑"
        if dsh.get("last_preview"):
            head += "\n　　最近一次问它：" + str(dsh["last_preview"])
        if dsh.get("last_head"):
            head += "\n　　它说：" + str(dsh["last_head"])
    else:
        head = "🖥 DSH：今天没跑任务"
    lines.append(head)

    if agent.get("runs") or agent.get("running"):
        aline = "🤖 Agent：今天跑了 " + str(agent.get("runs") or 0) + " 次"
        if agent.get("failed"):
            aline += "（失败 " + str(agent["failed"]) + " 次）"
        if agent.get("running"):
            aline += "，现在还有 " + str(agent["running"]) + " 个在跑"
        if agent.get("last_preview"):
            aline += "\n　　最近一次问它：" + str(agent["last_preview"])
        if agent.get("last_head"):
            aline += "\n　　它说：" + str(agent["last_head"])
        lines.append(aline)

    lines.append("📝 待办：完成 " + str(td.get("done") or 0) + " 条，还剩 "
                 + str(td.get("left") or 0) + " 条")
    if td.get("items"):
        lines.append("　　还没做完：" + "、".join(td["items"]))

    lines.append("🧠 记忆：今天新增 " + str((d.get("memory") or {}).get("added") or 0) + " 条")

    if chat.get("total"):
        lines.append("💬 聊天：今天 " + str(chat["total"]) + " 条（你说了 "
                     + str(chat.get("user") or 0) + " 句）")
    else:
        lines.append("💬 聊天：今天没说话")

    rel_line = ("💗 关系：好感 " + str(rel.get("affection") or 0)
                + " / 信任 " + str(rel.get("trust") or 0))
    mood = relation.mood_word(int(rel.get("mood") or 0))
    rel_line += " / 心情 " + mood
    if rel.get("d_affection") or rel.get("d_trust") or rel.get("d_mood"):
        rel_line += ("　（今天 好感 " + _delta(int(rel.get("d_affection") or 0))
                     + " / 信任 " + _delta(int(rel.get("d_trust") or 0))
                     + " / 心情 " + _delta(int(rel.get("d_mood") or 0)) + "）")
    lines.append(rel_line)

    if d.get("countdown"):
        lines.append("⏳ 倒计时：" + str(d["countdown"]))
    return "\n".join(lines)


# --------------------------- 可选润色（这一步才调模型） ---------------------------
# ⚠️ max_tokens 不能低于 1400：这个模型**先出 reasoning**，给小了正文会被挤成
# 空字符串（踩过）。
_POLISH_SYSTEM = (
    "你在帮一个 QQ 机器人把「今天的工作日报」润色成人话。\n"
    "要求：\n"
    "- **数字和事实一个都不能改**，也不能添油加醋；只改说法\n"
    "- 保持原来的分行结构（每行一个主题，行首 emoji 保留）\n"
    "- 语气自然一点，像在跟人汇报，别写成公文，也别来「总的来说」这种总结腔\n"
    "- 直接输出润色后的整份日报，不要解释、不要代码围栏"
)


async def polish_report(text: str) -> str:
    """把模板日报交给模型润色；失败或返回空就原样返回（日报不能变成空消息）。"""
    try:
        raw = await deepseek.chat_text([
            {"role": "system", "content": _POLISH_SYSTEM},
            {"role": "user", "content": text},
        ], max_tokens=1600)
    except Exception as e:  # noqa: BLE001
        logger.warning("日报润色失败（用原稿）: {}", e)
        return text
    out = (raw or "").strip().strip("`").strip()
    return out or text


async def build(scope: str, use_polish: bool = False, day=None) -> str:
    """某个会话今天的一份日报（use_polish 时才调模型）。"""
    text = render(collect(scope, day=day))
    if use_polish:
        text = await polish_report(text)
    return text


# --------------------------- 发给谁 ---------------------------
def targets(raw: str = "", admins=None) -> list:
    """把设置串归一化成 ["private:QQ", "group:群号"]。

    · 留空 = 默认发给管理员私聊（`config.BOT_ADMINS`）
    · 只写号码没写前缀时按私聊处理（用户不用记格式；群要显式写 group:）
    · 号码不是数字的直接丢掉 —— 否则发送时 int() 抛异常，整轮日报都发不出去
    """
    items = [x.strip() for x in str(raw or "").replace("，", ",").split(",") if x.strip()]
    if not items:
        return ["private:" + str(a).strip() for a in sorted(admins or []) if str(a).strip()]
    out: list = []
    for it in items:
        kind, sep, num = it.partition(":")
        if not sep:
            kind, num = "private", it
        kind = kind.strip().lower()
        num = num.strip()
        if kind not in ("private", "group") or not num.isdigit():
            logger.warning("日报目标写法不认识，跳过：{}", it)
            continue
        out.append(kind + ":" + num)
    return out
