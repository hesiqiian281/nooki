"""倒计时 / 纪念日。

    倒计时 期末考 2026-01-10
    纪念日 在一起 2025-09-01
    生日 03-15
    倒计时列表 / 还有几天 期末考 / 删除倒计时 期末考

跟「定时提醒」的区别：提醒是**到点喊你一声**，这里是**一直知道还剩几天**。
每次聊天会把最近要到的几条拼进系统提示词，所以她能直接答「还有几天考试」，
也会自己提「快到了」。

日期写法：2026-01-10 / 2026/1/10 / 1月10日 / 03-15（每年）/ 明天 / 3天后
"""
import re

from core import countdown
from core.feature import ORDER_COMMAND, Setting, feature

_ADD = re.compile(r"^(?:倒计时|纪念日|生日|倒数|倒数日)\s*[:：,]?\s*(.+)$", re.S)
_LIST = re.compile(r"^(?:倒计时列表|纪念日列表|我的倒计时|我的纪念日|倒数日列表|看倒计时)$")
_LEFT = re.compile(r"^(?:还有几天|还剩几天|还有多久)\s*[:：,]?\s*(.+)$", re.S)
_DEL = re.compile(r"^(?:删除倒计时|删倒计时|删除纪念日|删纪念日|删除倒数)\s*[:：,]?\s*(.*)$", re.S)

# 关键字本身可以当名字用（「生日 03-15」→ 名字就叫「生日」）
_KW = ("纪念日", "生日", "倒计时", "倒数日", "倒数", "距离")

HELP = (
    "⏳ 倒计时 / 纪念日：\n"
    "· 倒计时 期末考 2026-01-10\n"
    "· 纪念日 在一起 2025-09-01（每年重复，还会算「已经多少天」）\n"
    "· 生日 03-15\n"
    "· 倒计时列表 / 还有几天 期末考 / 删除倒计时 期末考"
)

FEATURE = feature(
    "countdown",
    title="倒计时纪念日",
    order=ORDER_COMMAND,
    help="倒计时 期末考 2026-01-10 / 倒计时列表",
    patterns=[_ADD, _LIST, _LEFT, _DEL],
    settings=[Setting("MAX_SHOW", "number", 6, "每次带上最近几条", runtime_key="countdown_show")],
    prompt_order=22,
    prompt=(
        "【倒计时 / 纪念日】\n"
        "- 系统会告诉你「距离某件事还有几天」，问到就直接用这个数字回答，别反问。\n"
        "- 对方说「下个月要去旅行」「还有个考试」这类**有确定日期**的事，可以主动建议记下来：\n"
        "  告诉对方发「倒计时 旅行 2026-02-01」就行（你不用自己写标记）。\n"
        "- 快到了（7 天内）可以主动提一句，但别每句都提。"
    ),
)


def _split(arg: str) -> tuple:
    """把「名字 + 日期」拆开。只有一个词时当日期，名字用关键字兜底。"""
    body = (arg or "").strip()
    m = re.match(r"^(.+?)\s*[,，:：]?\s+(\S+)$", body)
    if m:
        return m.group(1).strip(), m.group(2).strip()
    return "", body


def _fallback_name(prefix: str) -> str:
    for kw in _KW:
        if kw in prefix:
            return "生日" if kw == "生日" else kw
    return "这件事"


@FEATURE.on_state
def snapshot() -> dict:
    allitems = countdown.items()
    rows = [["共记下", str(len(allitems)) + " 条"],
            ["涉及", str(len(countdown.stats())) + " 个会话"]]
    lists = []
    soon = [i for i in allitems if 0 <= countdown.days_left(i) <= 30]
    if soon:
        lists.append(["30 天内", [countdown.describe(i) for i in soon[:12]]])
    return {"rows": rows, "lists": lists}


@FEATURE.on_message
async def handle(ctx) -> None:
    text = ctx.text
    scope = ctx.key

    if _LIST.search(text):
        mine = countdown.items(scope)
        if not mine:
            await ctx.finish("⏳ 还没记任何倒计时/纪念日。\n" + HELP)
        lines = ["⏳ 这个会话记着 " + str(len(mine)) + " 条："]
        lines += ["· " + countdown.describe(i) for i in mine[:20]]
        lines.append("")
        lines.append("删掉：发「删除倒计时 关键词」")
        await ctx.finish("\n".join(lines))

    m = _LEFT.search(text)
    if m:
        kw = m.group(1).strip()
        hit = countdown.get(scope, kw)
        if hit is None:
            await ctx.finish("我没记过跟「" + kw + "」有关的倒计时。\n" + HELP)
        await ctx.finish("⏳ " + countdown.describe(hit))

    m = _DEL.search(text)
    if m:
        kw = (m.group(1) or "").strip()
        n = countdown.remove(scope, kw)
        if n:
            await ctx.finish("✅ 删掉 " + str(n) + " 条倒计时。")
        await ctx.finish("没找到匹配的，发「倒计时列表」看看有哪些。")

    m = _ADD.search(text)
    if m:
        name, date_text = _split(m.group(1))
        kind = "annual" if any(k in text[:4] for k in ("纪念日", "生日")) else None
        item = countdown.add(scope, name or _fallback_name(text[:4]), date_text, kind=kind)
        if item is None:
            await ctx.finish(
                "日期没看懂：`" + date_text + "`\n"
                "支持的写法：2026-01-10 / 2026/1/10 / 1月10日 / 03-15（每年）/ 明天 / 3天后")
        await ctx.finish("✅ 记下了：" + countdown.describe(item))
